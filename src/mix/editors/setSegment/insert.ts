import React from 'react'
import * as ReactDOM from 'react-dom'
import { message } from 'antd'
import babelPlugin from '../../../utils/ai-code/plugins/babelPlugin'
import type { JSXElementDataAttributes } from '../../../utils/ai-code/plugins/babelPlugin'
import styleAnalysisPlugin from '../../../utils/ai-code/plugins/styleAnalysisPlugin'
import config from '../../context/config'
import type { SegmentContextProps } from './index'
import { randomUUID } from '../../utils/uuid'
import { getShadowRoot } from '../../../helpers/designer'
import { undoRedoManager } from '../undoRedo'
import { getElementLabel, indentText, buildElementInsertAiRequest } from './elementChip'
import {
  createDOMSourceLocationSnapshot,
  restoreDOMSourceLocationSnapshot,
  shiftDOMSourceLocationsAfterReplacement,
  type SourceReplacement,
} from './sourceLocation'

type InsertCode = {
  /** Imports required by the JSX fragment. */
  import?: string;
  /** JSX fragment to insert. */
  jsx: string;
}

interface InsertOptions {
  /** Target element. */
  toEle: HTMLElement | Node;
  /** Insert before, after, or into the target element. */
  type: 'before' | 'after' | 'child';
  /** Code to insert. */
  code: InsertCode | (() => InsertCode)
  mode?: 'wireframe'
  style?: {
    left: number
    top: number
    position?: React.CSSProperties['position']
  }
}

type ResolvedInsertOptions = Omit<InsertOptions, 'code'> & { code: InsertCode }

type ImportDeclaration = {
  text: string
  source: string
  named: string[]
}

type SourcePatch = SourceReplacement

type InsertPreview = {
  container: Element
}

type PreviewSourceLocation = {
  fileName: string
  source: string
  jsxInsertion: string
  jsxStart: number
  contextElement: HTMLElement
  dataAttributes: JSXElementDataAttributes[]
}

type LegacyReactDOM = typeof ReactDOM & {
  render(element: React.ReactNode, container: Element): void
}

const IMPORT_DECLARATION_RE = /\bimport\s+(?:(?:[\s\S]*?)\s+from\s+)?['"]([^'"]+)['"][ \t]*;?/g

const countLineBreaks = (value: string) => value.match(/\r\n|\r|\n/g)?.length ?? 0

const getBabelOptions = (fileName = 'inserted-segment.tsx') => ({
  filename: fileName,
  presets: [
    ['env', { modules: 'commonjs' }],
    ['react', { runtime: 'classic' }],
  ],
  plugins: [
    styleAnalysisPlugin(),
    ['transform-typescript', { isTSX: true, allExtensions: true }],
  ],
})

const getLineNumber = (source: string, position: number) => {
  return source.slice(0, position).split('\n').length
}

const getPreviewBabelOptions = (componentCode: string, jsxStart: number, location?: PreviewSourceLocation) => {
  if (!location) return getBabelOptions()

  return {
    ...getBabelOptions(location.fileName),
    plugins: [
      styleAnalysisPlugin({ sourceOffset: location.jsxStart - jsxStart }),
      babelPlugin({
        fileName: location.fileName,
        sourceOffset: location.jsxStart - jsxStart,
        lineOffset: getLineNumber(location.source, location.jsxStart) - getLineNumber(componentCode, jsxStart),
      }),
      ['transform-typescript', { isTSX: true, allExtensions: true }],
    ],
  }
}

const parseImportDeclarations = (source: string): ImportDeclaration[] => {
  const declarations: ImportDeclaration[] = []

  for (const match of source.matchAll(IMPORT_DECLARATION_RE)) {
    const text = match[0]
    const namedMatch = text.match(/\{([\s\S]*?)\}/)
    const named = namedMatch
      ? namedMatch[1]
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      : []

    declarations.push({
      text,
      source: match[1],
      named,
    })
  }

  return declarations
}

const normalizeImportSpecifier = (specifier: string) => specifier.replace(/\s+/g, ' ').trim()

const getImportInsertPosition = (source: string) => {
  const declarations = [...source.matchAll(IMPORT_DECLARATION_RE)]
  if (!declarations.length) return 0
  const last = declarations[declarations.length - 1]
  return last.index + last[0].length
}

/**
 * Merge named imports from the inserted fragment into the target module.
 * Import syntax outside the supported static form is left to the AI fallback,
 * rather than risk producing an invalid or duplicate declaration.
 */
const mergeImports = (source: string, importCode?: string): { source: string; patches: SourcePatch[] } | null => {
  const normalizedImportCode = importCode?.trim()
  if (!normalizedImportCode) return { source, patches: [] }

  const incomingDeclarations = parseImportDeclarations(normalizedImportCode)
  const consumed = normalizedImportCode.replace(IMPORT_DECLARATION_RE, '').trim()
  if (!incomingDeclarations.length || consumed) return null

  let nextSource = source
  const patches: SourcePatch[] = []
  const pendingDeclarations: string[] = []

  incomingDeclarations.forEach((incoming) => {
    const existingDeclarations = parseImportDeclarations(nextSource)
    const exactExisting = existingDeclarations.some(
      (item) => normalizeImportSpecifier(item.text) === normalizeImportSpecifier(incoming.text),
    )
    if (exactExisting) return

    const mergeTarget = incoming.named.length
      ? existingDeclarations.find((item) => item.source === incoming.source && item.named.length)
      : undefined

    if (!mergeTarget) {
      pendingDeclarations.push(incoming.text.trim())
      return
    }

    const existingNames = new Set(mergeTarget.named.map(normalizeImportSpecifier))
    const namesToAdd = incoming.named.filter((name) => !existingNames.has(normalizeImportSpecifier(name)))
    if (!namesToAdd.length) return

    const nextNamed = [...mergeTarget.named, ...namesToAdd].join(', ')
    const replacement = mergeTarget.text.replace(/\{[\s\S]*?\}/, `{ ${nextNamed} }`)
    const start = nextSource.indexOf(mergeTarget.text)
    if (start < 0) {
      pendingDeclarations.push(incoming.text.trim())
      return
    }

    nextSource = nextSource.slice(0, start) + replacement + nextSource.slice(start + mergeTarget.text.length)
    patches.push({
      start,
      end: start + mergeTarget.text.length,
      newLength: replacement.length,
      lineDelta: countLineBreaks(replacement) - countLineBreaks(mergeTarget.text),
    })
  })

  if (pendingDeclarations.length) {
    const start = getImportInsertPosition(nextSource)
    const followedByNewline = nextSource[start] === '\n' || nextSource[start] === '\r'
    const insertion = `${start ? '\n' : ''}${pendingDeclarations.join('\n')}${followedByNewline ? '' : '\n'}`
    nextSource = nextSource.slice(0, start) + insertion + nextSource.slice(start)
    patches.push({
      start,
      end: start,
      newLength: insertion.length,
      lineDelta: countLineBreaks(insertion),
    })
  }

  return { source: nextSource, patches }
}

const getLineIndent = (source: string, position: number) => {
  const lineStart = source.lastIndexOf('\n', Math.max(0, position - 1)) + 1
  const linePrefix = source.slice(lineStart, position)
  return /^[ \t]*$/.test(linePrefix) ? linePrefix : ''
}

const isAtLineStart = (source: string, position: number) => {
  const lineStart = source.lastIndexOf('\n', Math.max(0, position - 1)) + 1
  return /^[ \t]*$/.test(source.slice(lineStart, position))
}

const getChildIndent = (source: string, position: number) => {
  const parentIndent = getLineIndent(source, position)
  const content = source.slice(0, position)
  const previousLineStart = content.lastIndexOf('\n', Math.max(0, content.length - 1)) + 1
  const childIndent = content.slice(previousLineStart).match(/^[ \t]+/)?.[0]
  return childIndent && childIndent.length > parentIndent.length
    ? childIndent
    : `${parentIndent}  `
}

const formatJsxInsertion = (
  source: string,
  position: number,
  jsx: string,
  type: 'before' | 'after' | 'child',
) => {
  const indent = type === 'child' ? getChildIndent(source, position) : getLineIndent(source, position)
  const formattedJsx = indentText(jsx.trim(), indent)
  return type === 'before'
    ? `${formattedJsx}\n${indent}`
    : type === 'after'
      ? `\n${indent}${formattedJsx}`
      : `${isAtLineStart(source, position) ? '' : '\n'}${formattedJsx}\n${getLineIndent(source, position)}`
}

const applyCompiledDataAttributes = (container: HTMLDivElement, attributes: JSXElementDataAttributes[]) => {
  const elements = Array.from(container.querySelectorAll<HTMLElement>('[data-loc]'))
  if (elements.length !== attributes.length) return

  elements.forEach((element, index) => {
    Object.entries(attributes[index].attributes).forEach(([name, value]) => {
      element.setAttribute(name, value)
    })
  })
}

/**
 * AI 回退预览尚未回写源码并经过项目编译，因此没有源码定位信息。
 * 仅标记其渲染出的根节点为可选中的 AI 节点：点击子元素时可命中根节点，
 * 同时避免将组件库的内部 DOM 暴露为独立编辑目标。
 */
const markAIOnlyPreviewRoots = (container: HTMLDivElement) => {
  Array.from(container.children).forEach((element) => {
    const classList = Array.from(element.classList)
    element.setAttribute('data-zone-type', 'zone')
    if (classList.length) {
      element.setAttribute('data-zone-selector', `${JSON.stringify(classList.map((classname) => `.${classname}`))}`)
    } else {
      element.setAttribute('data-zone-noselector', 'true')
    }
  })
}

export const createPreview = (code: InsertCode, location?: PreviewSourceLocation): InsertPreview | null => {
  if (!window.Babel || !code.jsx.trim()) return null

  try {
    const imports = code.import?.trim()
    const jsxInsertion = location?.jsxInsertion ?? code.jsx.trim()
    const componentHeader = `${imports ? `${imports}\n` : ''}export default function InsertedSegment() {\n  return <>`
    const componentCode = `${componentHeader}${jsxInsertion}</>\n}`
    const compiled = window.Babel.transform(
      componentCode,
      getPreviewBabelOptions(componentCode, componentHeader.length, location),
    ).code
    const exports: Record<string, any> = {}
    const dependencies = {
      ...config.getAllDependencies(),
      react: React,
      'react-dom': ReactDOM,
    }
    const require = (moduleName: string) => {
      const dependency = dependencies[moduleName]
      if (dependency == null) throw new Error(`无法加载插入片段依赖：${moduleName}`)
      return dependency
    }
    const execute = new Function('exports', 'require', 'React', `"use strict";\n${compiled}`)
    execute(exports, require, React)

    const Component = exports.default
    if (typeof Component !== 'function') return null

    // display: contents keeps this bookkeeping node out of the page layout.
    const container = document.createElement('div')
    container.style.display = 'contents'
    ReactDOM.flushSync(() => {
      ;(ReactDOM as LegacyReactDOM).render(React.createElement(Component), container)
    })
    if (location) {
      applyCompiledDataAttributes(container, location.dataAttributes)
    } else {
      markAIOnlyPreviewRoots(container)
    }
    const root = container.firstElementChild
    return root ? { container: root } : null
  } catch (_) {
    console.error('Failed to create insert preview', _)
    return null
  }
}

const mountPreview = (preview: InsertPreview, toEle: HTMLElement | Node, type: 'before' | 'after' | 'child') => {
  if (toEle.nodeType === Node.ELEMENT_NODE && type === 'child') {
    ;(toEle as HTMLElement).appendChild(preview.container)
    return true
  }

  const parent = toEle.parentNode
  if (!parent) return false
  parent.insertBefore(preview.container, type === 'before' || type === 'child' ? toEle : toEle.nextSibling)
  return true
}

const removePreview = (preview: InsertPreview | null) => {
  preview?.container.remove()
}

const handlePreviewFailure = () => {
  const messageHack = window['@m-ui/react']?.message;
  (messageHack || message).warning('插入组件失败，请检查该组件配置');
  return { type: 'error' as const }
}

const validateSource = (source: string, fileName: string) => {
  if (!window.Babel) return false
  try {
    window.Babel.transform(source, getBabelOptions(fileName))
    return true
  } catch (_) {
    return false
  }
}

const getPositionAfterPatches = (position: number, patches: SourcePatch[]) => {
  let nextPosition = position

  for (const patch of patches) {
    if (patch.end <= nextPosition) {
      nextPosition += patch.newLength - (patch.end - patch.start)
    } else if (patch.start < nextPosition) {
      return null
    }
  }

  return nextPosition
}

const collectCompiledDataAttributes = (
  source: string,
  fileName: string,
  jsxStart: number,
  jsxEnd: number,
) => {
  if (!window.Babel) return [] as JSXElementDataAttributes[]

  const attributes: JSXElementDataAttributes[] = []

  try {
    window.Babel.transform(source, {
      ...getBabelOptions(fileName),
      plugins: [
        styleAnalysisPlugin(),
        babelPlugin({
          fileName,
          onJSXElement(metadata) {
            if (metadata.start >= jsxStart && metadata.end <= jsxEnd) {
              attributes.push(metadata)
            }
          },
        }),
        ['transform-typescript', { isTSX: true, allExtensions: true }],
      ],
    })
  } catch (_) {
    return []
  }

  return attributes
}

/** `shiftDOMSourceLocationsAfterReplacement` retains a range beginning at an insertion point. */
const shiftTargetStartAtInsertionBoundary = (target: HTMLElement, patch: SourcePatch) => {
  if (patch.start !== patch.end) return
  const delta = patch.newLength
  if (!delta) return

  try {
    const loc = JSON.parse(target.dataset.loc || '')
    if (loc?.jsx?.start !== patch.start) return
    loc.jsx.start += delta
    if (patch.lineDelta && typeof loc.codeLine?.start === 'number') {
      loc.codeLine.start += patch.lineDelta
    }
    target.dataset.loc = JSON.stringify(loc)
  } catch (_) {
    // data-loc is runtime metadata; a malformed value should not break undo/redo.
  }
}

const runInsertByAI = (options: ResolvedInsertOptions, preview: InsertPreview | null, title: string, { context }: SegmentContextProps) => {
  if (!preview) return handlePreviewFailure()

  const actionId = randomUUID()

  undoRedoManager.executeBranch({
    aiRequest: buildElementInsertAiRequest({
      ele: options.toEle,
      jsx: options.code.jsx,
      placement: options.type,
      importCode: options.code.import
    }),
    execute() {
      mountPreview(preview, options.toEle, options.type)
      context.component!.actions.addUserAction({
        id: actionId,
        type: 'insert',
        title,
        refElement: preview.container,
      })
    },
    undo() {
      removePreview(preview)
      context.component!.actions.removeUserAction(actionId)
    },
  })

  return { type: 'success', actionId, refElement: preview.container }
}

/** Wireframe insertion always records an AI request and positions the rendered root. */
const insertWireframe = (options: ResolvedInsertOptions, title: string, { context }: SegmentContextProps) => {
  const preview = createPreview(options.code)
  if (preview && options.style) {
    const root = preview.container as HTMLElement | SVGElement
    root.style.left = `${options.style.left}px`
    root.style.top = `${options.style.top}px`
    root.style.position = options.style.position ?? 'absolute'
  }
  return runInsertByAI(options, preview, title, { context })
}

const insertBySource = (options: ResolvedInsertOptions, title: string, { context }: SegmentContextProps) => {
  const { code, type } = options
  const elementTarget = options.toEle as HTMLElement

  try {
    const locValue = elementTarget.dataset.loc
    if (!locValue) return runInsertByAI(options, createPreview(code), title, { context })

    const shadowRoot = getShadowRoot()
    const sameLocationElements = Array.from(shadowRoot.querySelectorAll<HTMLElement>('[data-loc]'))
      .filter((element) => element.dataset.loc === locValue)
    if (sameLocationElements.length !== 1) return runInsertByAI(options, createPreview(code), title, { context })

    const loc = JSON.parse(locValue)
    const fileName = loc?.files?.jsx
    const start = loc?.jsx?.start
    const end = loc?.jsx?.end
    const file = context.component?.params?.data?.files?.find((item) => item.fileName === fileName)
    const source = file?.source ? decodeURIComponent(file.source) : ''
    if (
      !fileName ||
      !file ||
      loc?.swappable !== true ||
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      start < 0 ||
      end <= start ||
      end > source.length
    ) {
      return runInsertByAI(options, createPreview(code), title, { context })
    }

    let insertPosition: number
    if (type === 'before') {
      insertPosition = start
    } else if (type === 'after') {
      insertPosition = end
    } else {
      // A child is inserted immediately before the target's closing tag.
      // Self-closing JSX cannot safely receive children without changing its
      // source shape, so leave that case to the AI fallback.
      const targetSource = source.slice(start, end)
      if (/\/\s*>$/.test(targetSource)) {
        return runInsertByAI(options, createPreview(code), title, { context })
      }
      const closingTagOffset = targetSource.lastIndexOf('</')
      if (closingTagOffset < 0) {
        return runInsertByAI(options, createPreview(code), title, { context })
      }
      insertPosition = start + closingTagOffset
    }
    const jsxInsertion = formatJsxInsertion(source, insertPosition, code.jsx, type)
    const sourceWithJsx = source.slice(0, insertPosition) + jsxInsertion + source.slice(insertPosition)
    const imports = mergeImports(sourceWithJsx, code.import)
    if (!imports || !validateSource(imports.source, fileName)) {
      return runInsertByAI(options, createPreview(code), title, { context })
    }

    const finalJsxStart = getPositionAfterPatches(insertPosition, imports.patches)
    if (finalJsxStart == null) return runInsertByAI(options, createPreview(code), title, { context })
    const dataAttributes = collectCompiledDataAttributes(
      imports.source,
      fileName,
      finalJsxStart,
      finalJsxStart + jsxInsertion.length,
    )
    const preview = createPreview(code, {
      fileName,
      source: imports.source,
      jsxInsertion,
      jsxStart: finalJsxStart,
      contextElement: elementTarget,
      dataAttributes,
    })
    if (!preview) return handlePreviewFailure()

    const sourcePatches: SourcePatch[] = [
      {
        start: insertPosition,
        end: insertPosition,
        newLength: jsxInsertion.length,
        lineDelta: countLineBreaks(jsxInsertion),
      },
      ...imports.patches,
    ]
    const sourceLocationSnapshot = createDOMSourceLocationSnapshot(shadowRoot, fileName)
    const actionId = randomUUID()

    undoRedoManager.executeBranch({
      execute() {
        context.updateFile({ fileName, content: imports.source, type: undefined, noUpdateFileSystem: true })
        sourcePatches.forEach((patch) => {
          shiftDOMSourceLocationsAfterReplacement(shadowRoot, fileName, patch)
          shiftTargetStartAtInsertionBoundary(elementTarget, patch)
        })
        mountPreview(preview, elementTarget, type)
        context.component!.actions.addUserAction({
          id: actionId,
          type: 'insert',
          title,
          refElement: preview.container,
        })
      },
      undo() {
        context.updateFile({ fileName, content: source, type: undefined, noUpdateFileSystem: true, updateSource: 'undo' })
        removePreview(preview)
        restoreDOMSourceLocationSnapshot(sourceLocationSnapshot)
        context.component!.actions.removeUserAction(actionId)
      },
    })

    return { type: 'success', actionId, refElement: preview.container }
  } catch (_) {
    console.error("insert:", _)
    return runInsertByAI(options, createPreview(code), title, { context })
  }
}

const insert = (options: InsertOptions, { context }: SegmentContextProps) => {
  const { toEle, type } = options
  if (!toEle || (type !== 'before' && type !== 'after' && type !== 'child') || !options.code) return

  const code = typeof options.code === 'function' ? options.code() : options.code
  if (!code?.jsx?.trim()) return

  const resolvedOptions: ResolvedInsertOptions = { ...options, code }
  const targetLabel = getElementLabel(toEle, '节点')
  const title = `在 ${targetLabel}${type === 'before' ? '前' : type === 'after' ? '后' : '内部'}插入内容`

  if (options.mode === 'wireframe') return insertWireframe(resolvedOptions, title, { context })

  if (toEle.nodeType !== Node.ELEMENT_NODE) {
    // 文本节点没有可安全映射到 JSX 元素范围的 data-loc，交给 AI 按文本上下文定位。
    return runInsertByAI(resolvedOptions, createPreview(code), title, { context })
  }

  return insertBySource(resolvedOptions, title, { context })
}

export default insert
