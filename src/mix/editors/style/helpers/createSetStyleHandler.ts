import { calculate, compare } from 'specificity';
import context, { config } from '../../../context'
import { debounce } from '../../../../helpers/debounce'
import { getShadowRoot } from '../../../../helpers/designer'
import { convertCamelToHyphen } from '../../../../utils/string'
import { parseLess, stringifyLess } from '../../../utils/transform/less';
import { undoRedoManager } from '../../undoRedo'
import { randomUUID } from '../../../utils/uuid'
import { getElementLabel, buildElementStyleUpdateAiRequest } from '../../setSegment/elementChip'
import {
  createDOMSourceLocationSnapshot,
  restoreDOMSourceLocationSnapshot,
  shiftDOMSourceLocationsAfterReplacement,
  type SourceReplacement,
} from '../../setSegment/sourceLocation'
import {
  appendToInlineStyleAttr,
  appendToInlineStyleAttrByTagRange,
  injectStyleAttrIntoJSX,
  patchJsxInlineStyle,
  StyleInfoEntry,
} from './patchJsxInlineStyle'
import { resolveLessFilePath } from './resolveLessFilePath'
import { getBoxShorthand, mergeBoxShorthand } from './boxShorthand'
import { getCrossFileFreeformRules } from './getCrossFileFreeformRules'

const getStyleActionTitle = (ele: HTMLElement) => {
  const label = getElementLabel(ele, '节点1')
  return `调整 ${label} 样式`
}

// gap 相关属性：由三方组件 size/gap prop 内部控制，无法通过 CSS 修改，需交 AI 处理
const GAP_KEYS = new Set(['gap', 'columnGap', 'rowGap'])

// gap 简写展开表（camelCase），用于检测平铺规则中与嵌套路径写入产生的级联冲突
const GAP_SHORTHAND_TO_LONGHANDS: Record<string, string[]> = {
  gap: ['rowGap', 'columnGap'],
}
const GAP_LONGHAND_TO_SHORTHAND: Record<string, string> = {
  rowGap: 'gap',
  columnGap: 'gap',
}

/**
 * 当编辑器将属性写入嵌套规则后，检查是否存在同选择器的平铺规则（源码靠后、CSS 级联优先级更高）。
 * 若平铺规则中存在与写入属性冲突的简写（如 gap 覆盖 column-gap），则展开该简写：
 *   - 删除简写属性
 *   - 将其余分量以原值写回平铺规则（避免 row-gap 等丢失）
 * 这样嵌套规则中刚写入的 longhand 就不再被平铺规则的 shorthand 覆盖。
 */
function clearFlatRuleConflicts(
  cssObj: Record<string, any>,
  classPath: string[],
  writtenProps: string[],
): void {
  if (classPath.length < 2) return
  const flatKey = classPath.join(' ')
  const flatRule = cssObj[flatKey]
  if (!flatRule || typeof flatRule !== 'object') return

  writtenProps.forEach(propKey => {
    // 情形 1：平铺规则直接含有与写入同名属性 → 直接删除，嵌套规则的值将生效
    // （相同选择器、相同特异性，嵌套规则在前、平铺规则在后，
    //  若平铺规则也有该属性会覆盖嵌套规则；删除后嵌套规则的值独立生效）
    // 注意：此处不删除，因为平铺规则靠后仍然胜出。
    // 正确做法是处理 情形 2（简写覆盖 longhand）。

    // 情形 2：平铺规则含有覆盖 propKey 的简写（如 gap 覆盖 columnGap）→ 展开简写
    const shorthand = GAP_LONGHAND_TO_SHORTHAND[propKey]
    if (shorthand && shorthand in flatRule) {
      const shorthandVal = flatRule[shorthand]
      delete flatRule[shorthand]
      // 将简写的其他分量以原值写回，避免 row-gap 等意外丢失
      GAP_SHORTHAND_TO_LONGHANDS[shorthand].forEach(lh => {
        if (lh !== propKey && flatRule[lh] == null) {
          flatRule[lh] = shorthandVal
        }
      })
    }

    // 情形 3：写入的是 gap 简写本身，平铺规则也有 gap → 直接删除平铺规则的 gap
    // （嵌套规则写入 gap 后，平铺规则同名 gap 靠后仍覆盖；删除后嵌套规则胜出）
    if (propKey === 'gap' && 'gap' in flatRule) {
      delete flatRule['gap']
    }
  })
}

type StyleKeyInfo = {
  kind: 'static' | 'dynamic';
  hasSpread?: boolean;
  duplicate?: boolean;
  propertyStart?: number;
  propertyEnd?: number;
  valueStart?: number;
  valueEnd?: number;
}
type InitialInlineStyleValue = {
  hadInitialValue: boolean;
  initialValue: string;
}
type InlineStyleSnapshot = {
  ele: HTMLElement;
  cssProp: string;
  hadInitialValue: boolean;
  initialValue: string;
  initialPriority: string;
  nextValue: string;
}
type CssRuleStyleSnapshot = {
  rule: CSSStyleRule;
  cssProp: string;
  hadInitialValue: boolean;
  initialValue: string;
  initialPriority: string;
}
type InlineSyncTarget = {
  ele: HTMLElement;
  fileName?: string;
  loc: { start: number; end: number };
  initialValue: number;
  initialInlineValue: string;
  hadInitialInlineValue: boolean;
  shorthandKey?: string;
}
type SelectorMatchStats = {
  /** selectorText 在当前 shadowRoot 下实际命中的 DOM 数量 */
  elementCount?: number;
  /** 命中 DOM 去重后的源码 JSX 位置数量；map 渲染出来的多个 DOM 通常只有 1 个源码位置 */
  sourceLocationCount?: number;
}
type StyleValue = string | number
type LessStyleMap = Map<string, Array<{ key: string; value: StyleValue }>>
type FileUpdate = {
  fileName: string;
  previousCode: string;
  newCode: string;
  /** JSX 源码替换范围，用于 noUpdateFileSystem 时同步画布 DOM 的绝对定位数据。 */
  sourceReplacements?: SourceReplacement[];
}

type StyleKeyRoute = {
  selector: string;
  /** Less 预览直接修改该 CSSOM 规则，保持原有 source order。 */
  cssRule?: CSSStyleRule;
  isJsx: boolean;
  loc?: { start: number; end: number };
  needsAI?: boolean;
  source?: 'jsx-inline' | 'less';
  /** selectorText 在当前 shadowRoot 下实际命中的 DOM 数量，用于调试/辅助判断 */
  matchedElementCount?: number;
  /** selectorText 命中的 DOM 去重后的源码 JSX 位置数量；相同代码位置的 map 实例视为 1 个 */
  matchedSourceLocationCount?: number;
  /** 普通优先级写入后未生效，需要在最终源码中保留 !important */
  needsImportant?: boolean;
  /** 拖拽开始前，当前 DOM 元素该属性的实际数值，用于计算 delta */
  initialValue?: number;
  /** 拖拽开始前，Less 规则里该属性的数值；inline + multiple 时 Less 按该值叠加 delta */
  lessInitialValue?: number;
  /** inline + multiple 时，除了写 Less，还需要保留并更新当前 JSX inline style */
  syncInline?: boolean;
  /** multiple 模式下，同选择器命中的其他静态 JSX inline style 也需要按 delta 同步，避免覆盖 Less */
  inlineSyncTargets?: InlineSyncTarget[];
  shorthandKey?: string;
}

export const getInitialInlineStyleSnapshot = (
  targetEle: HTMLElement,
  key: string,
  nextValue: string,
  initial?: InitialInlineStyleValue,
): InlineStyleSnapshot => {
  const cssProp = convertCamelToHyphen(key)
  const initialValue = initial?.initialValue ?? targetEle.style.getPropertyValue(cssProp)
  return {
    ele: targetEle,
    cssProp,
    hadInitialValue: initial?.hadInitialValue ?? initialValue !== '',
    initialValue,
    initialPriority: targetEle.style.getPropertyPriority(cssProp),
    nextValue,
  }
}

export const applyInlineStyleSnapshots = (snapshots: InlineStyleSnapshot[], phase: 'execute' | 'undo') => {
  snapshots.forEach((snapshot) => {
    if (phase === 'execute') {
      const nextValue = splitStyleValueAndPriority(snapshot.nextValue)
      snapshot.ele.style.setProperty(snapshot.cssProp, nextValue.value, nextValue.priority)
      return
    }

    if (snapshot.hadInitialValue) {
      snapshot.ele.style.setProperty(snapshot.cssProp, snapshot.initialValue, snapshot.initialPriority)
    } else {
      snapshot.ele.style.removeProperty(snapshot.cssProp)
    }
  })
}

const parseJSON = <T = any>(raw?: string | null): T | null => {
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

const appendPropsToExistingInlineStyle = (
  source: string,
  loc: any,
  styleInfo: Record<string, StyleKeyInfo> | null | undefined,
  propsToAdd: Record<string, string>,
) => {
  const appendResult = styleInfo
    ? appendToInlineStyleAttr(source, styleInfo as Record<string, StyleInfoEntry>, propsToAdd)
    : null
  if (appendResult) return appendResult

  const jsxStart: number | undefined = loc?.jsx?.start
  const tagEnd: number | undefined = loc?.tag?.end
  if (jsxStart == null || tagEnd == null) return null
  return appendToInlineStyleAttrByTagRange(source, jsxStart, tagEnd, propsToAdd)
}

const getJsxFileInfo = (targetEle: HTMLElement) => {
  const loc = parseJSON<any>(targetEle.dataset.loc)
  const fileName: string | undefined = loc?.files?.jsx
  if (!fileName) return null
  const file = context.component!.params.data.files.find((f: any) => f.fileName === fileName)
  if (!file) return null
  return {
    fileName,
    loc,
    previousCode: decodeURIComponent(file.source),
  }
}

const stringifyStyleValue = (value: StyleValue) => typeof value === 'number' ? `${value}px` : value

const normalizeStyleValue = (value: string) => {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ')
  const shortHex = normalized.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/)
  if (shortHex) {
    return `rgb(${parseInt(shortHex[1] + shortHex[1], 16)}, ${parseInt(shortHex[2] + shortHex[2], 16)}, ${parseInt(shortHex[3] + shortHex[3], 16)})`
  }
  const hex = normalized.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/)
  if (hex) {
    return `rgb(${parseInt(hex[1], 16)}, ${parseInt(hex[2], 16)}, ${parseInt(hex[3], 16)})`
  }
  const rgba = normalized.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*1(?:\.0*)?\s*\)$/)
  if (rgba) return `rgb(${rgba[1]}, ${rgba[2]}, ${rgba[3]})`
  return normalized
}

const stripImportant = (value: string) => value.replace(/\s*!important\s*$/i, '').trim()

const isStyleValueEffective = (target: HTMLElement, cssProp: string, value: StyleValue) => {
  const expected = normalizeStyleValue(stripImportant(stringifyStyleValue(value)))
  const actual = normalizeStyleValue(getComputedStyle(target).getPropertyValue(cssProp))
  return expected === actual
}

const splitStyleValueAndPriority = (value: string): { value: string; priority: string } => {
  if (!/!important\s*$/i.test(value.trim())) {
    return { value, priority: '' }
  }
  return {
    value: value.replace(/\s*!important\s*$/i, '').trimEnd(),
    priority: 'important',
  }
}

const getStyleValueForRoute = (route: StyleKeyRoute | undefined, value: StyleValue): StyleValue => {
  if (!route?.needsImportant) return value
  return `${stringifyStyleValue(value)} !important`
}

const getJsxStyleValueLength = (value: StyleValue, asString = true) => {
  if (!asString) return String(value).length
  const escaped = String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  return escaped.length + 2
}

const getJsxEntryValue = (entry: { value: StyleValue; important?: boolean; asString?: boolean }): StyleValue => {
  if (!entry.asString) return entry.value
  const value = stringifyStyleValue(entry.value)
  return entry.important && !/\s*!important\s*$/i.test(value) ? `${value} !important` : value
}

/** Return the exact range for a source transformation that only inserts text. */
const getSingleInsertionReplacement = (previousCode: string, newCode: string): SourceReplacement | null => {
  if (newCode.length <= previousCode.length) return null

  let start = 0
  while (start < previousCode.length && previousCode[start] === newCode[start]) start += 1

  let previousEnd = previousCode.length
  let newEnd = newCode.length
  while (previousEnd > start && newEnd > start && previousCode[previousEnd - 1] === newCode[newEnd - 1]) {
    previousEnd -= 1
    newEnd -= 1
  }

  if (previousEnd !== start) return null
  return { start, end: start, newLength: newEnd - start }
}

const isJsxFile = (fileName: string) => ['jsx', 'tsx'].includes(fileName.split('.').pop() ?? '')

const parseNumericStyleValue = (value?: string | null): number | null => {
  if (!value) return null
  const matched = String(value).trim().match(/^-?\d+(?:\.\d+)?/)
  return matched ? Number(matched[0]) : null
}

const getElementNumericStyleValue = (targetEle: HTMLElement, key: string): number => {
  const cssProp = convertCamelToHyphen(key)
  return parseNumericStyleValue(targetEle.style.getPropertyValue(cssProp))
    ?? parseNumericStyleValue(getComputedStyle(targetEle).getPropertyValue(cssProp))
    ?? 0
}

const getRuleNumericStyleValue = (sheet: CSSStyleSheet, selector: string, key: string): number => {
  const cssProp = convertCamelToHyphen(key)
  for (const rule of sheet.cssRules) {
    if (!(rule instanceof CSSStyleRule)) continue
    if (rule.selectorText !== selector) continue
    const val = parseNumericStyleValue(rule.style.getPropertyValue(cssProp))
    if (val != null) return val
  }
  return 0
}

const getSelectorMatchedElements = (selector: string, shadowRoot: ShadowRoot): HTMLElement[] | null => {
  try {
    return Array.from(shadowRoot.querySelectorAll(selector)).filter((matchedEle): matchedEle is HTMLElement => matchedEle instanceof HTMLElement)
  } catch {
    return null
  }
}

const getSourceLocationKey = (targetEle: HTMLElement): string | null => {
  const loc = parseJSON<any>(targetEle.dataset.loc)
  const jsxFile = loc?.files?.jsx
  const jsxStart = loc?.jsx?.start
  const jsxEnd = loc?.jsx?.end

  if (jsxFile && typeof jsxStart === 'number' && typeof jsxEnd === 'number') {
    return `${jsxFile}:${jsxStart}:${jsxEnd}`
  }

  const lineStart = loc?.codeLine?.start
  const lineEnd = loc?.codeLine?.end
  if (jsxFile && typeof lineStart === 'number' && typeof lineEnd === 'number') {
    return `${jsxFile}:L${lineStart}:L${lineEnd}`
  }

  return null
}

const getSelectorMatchStats = (selector: string, shadowRoot: ShadowRoot): SelectorMatchStats => {
  const matchedElements = getSelectorMatchedElements(selector, shadowRoot)
  if (!matchedElements) return {}

  const sourceLocationKeys = new Set<string>()
  matchedElements.forEach((matchedEle, index) => {
    // 没有 data-loc 时退化为 DOM 实例粒度，避免错误地把未知来源的多个节点合并成 1 个。
    sourceLocationKeys.add(getSourceLocationKey(matchedEle) ?? `__dom_${index}`)
  })

  return {
    elementCount: matchedElements.length,
    sourceLocationCount: sourceLocationKeys.size,
  }
}

const isSingleDomLessRoute = (route?: StyleKeyRoute) => {
  return route?.source === 'less' && route.matchedSourceLocationCount === 1
}

const collectInlineSyncTargets = (
  selector: string,
  key: string,
  editedEle: HTMLElement,
  shadowRoot: ShadowRoot,
): InlineSyncTarget[] => {
  const targets: InlineSyncTarget[] = []
  let matchedElements: HTMLElement[] = []

  const queriedElements = getSelectorMatchedElements(selector, shadowRoot)
  if (!queriedElements) return targets
  matchedElements = queriedElements

  matchedElements.forEach((matchedEle) => {
    const styleInfo = parseJSON<Record<string, StyleKeyInfo>>(matchedEle.dataset.styleInfo)
    const shorthand = getBoxShorthand(key)
    const shorthandKey = !styleInfo?.[key] && shorthand && styleInfo?.[shorthand]?.kind === 'static' ? shorthand : undefined
    const info = styleInfo?.[key] ?? (shorthandKey ? styleInfo?.[shorthandKey] : undefined)
    if (info?.kind !== 'static' || info.valueStart == null || info.valueEnd == null) return

    const loc = parseJSON<any>(matchedEle.dataset.loc)
    const fileName: string | undefined = loc?.files?.jsx
    if (!fileName) return

    const initialInlineValue = matchedEle.style.getPropertyValue(convertCamelToHyphen(shorthandKey ?? key))
    targets.push({
      ele: matchedEle,
      fileName,
      loc: { start: info.valueStart, end: info.valueEnd },
      initialValue: getElementNumericStyleValue(matchedEle, key),
      initialInlineValue,
      hadInitialInlineValue: initialInlineValue !== '',
      shorthandKey,
    })
  })

  if (!targets.some(target => target.ele === editedEle)) {
    const editedStyleInfo = parseJSON<Record<string, StyleKeyInfo>>(editedEle.dataset.styleInfo)
    const shorthand = getBoxShorthand(key)
    const shorthandKey = !editedStyleInfo?.[key] && shorthand && editedStyleInfo?.[shorthand]?.kind === 'static' ? shorthand : undefined
    const editedInfo = editedStyleInfo?.[key] ?? (shorthandKey ? editedStyleInfo?.[shorthandKey] : undefined)
    const editedLoc = parseJSON<any>(editedEle.dataset.loc)
    const editedFileName: string | undefined = editedLoc?.files?.jsx

    if (editedInfo?.kind === 'static' && editedInfo.valueStart != null && editedInfo.valueEnd != null && editedFileName) {
      const initialInlineValue = editedEle.style.getPropertyValue(convertCamelToHyphen(shorthandKey ?? key))
      targets.push({
        ele: editedEle,
        fileName: editedFileName,
        loc: { start: editedInfo.valueStart, end: editedInfo.valueEnd },
        initialValue: getElementNumericStyleValue(editedEle, key),
        initialInlineValue,
        hadInitialInlineValue: initialInlineValue !== '',
        shorthandKey,
      })
    }
  }

  return targets
}

const buildCssModuleSelectorFromLoc = (targetEle: HTMLElement, loc: any, componentID: string) => {
  const lessFile: string | undefined = loc?.files?.less
  const className: string | undefined = loc?.cn
  if (!lessFile || !className) return null
  const fileToken = lessFile.replace(/\./g, '__').replace(/\//g, '_')
  const moduleClass = [...targetEle.classList].find(c => c === `${fileToken}--${className}` || c.endsWith(`--${className}`))
  return `:where(.${componentID}) .${moduleClass ?? `${fileToken}--${className}`}`
}

const applyStyleInfoOffset = (
  styleInfo: Record<string, StyleKeyInfo>,
  replacements: Array<{ valueStart: number; valueEnd: number; newLen: number }>,
): Record<string, StyleKeyInfo> => {
  const nextInfo: Record<string, StyleKeyInfo> = JSON.parse(JSON.stringify(styleInfo))
  const sorted = [...replacements].sort((a, b) => a.valueStart - b.valueStart)
  let delta = 0

  sorted.forEach(({ valueStart, valueEnd, newLen }) => {
    const adjustedStart = valueStart + delta
    const shift = newLen - (valueEnd - valueStart)

    Object.values(nextInfo).forEach((entry) => {
      if (entry.valueStart === adjustedStart && entry.valueEnd != null) {
        entry.valueEnd = adjustedStart + newLen
        if (entry.propertyEnd != null) entry.propertyEnd += shift
      } else if (
        (entry.propertyStart != null && entry.propertyStart > adjustedStart) ||
        (entry.propertyStart == null && entry.valueStart != null && entry.valueStart > adjustedStart)
      ) {
        if (entry.propertyStart != null) entry.propertyStart += shift
        if (entry.propertyEnd != null) entry.propertyEnd += shift
        if (entry.valueStart != null) entry.valueStart += shift
        if (entry.valueEnd != null) entry.valueEnd += shift
      }
    })
    delta += shift
  })

  return nextInfo
}

const pushLessStyle = (lessStyle: LessStyleMap, selector: string, key: string, value: StyleValue) => {
  const lessValue = { key, value }
  if (!lessStyle.has(selector)) {
    lessStyle.set(selector, [lessValue])
  } else {
    lessStyle.get(selector)!.push(lessValue)
  }
}

const encodeLessFileToken = (fileName: string) => fileName.replace(/\./g, '__').replace(/\//g, '_')

/**
 * CSS Modules 的文件路径编码不是可逆的：`/` 和源码中的 `_` 都会变成 `_`。
 * 优先根据组件文件列表做正向匹配，避免把 `FigmaAssets_1wrx2yyv` 错还原成两级目录。
 */
const resolveLessFileName = (fileRaw: string, files: Array<{ fileName: string }>) => {
  const matched = files.find(file => encodeLessFileToken(file.fileName) === fileRaw)
  if (matched) return matched.fileName

  // 兼容无法从当前组件文件列表中匹配的旧选择器。
  return fileRaw.replace(/__/g, '.').replace(/_/g, '/')
}

/**
 * 编译后的模块 token 会丢失选择器最前面的 "."，所以这里仅生成候选项。
 * 例如 ul.ant-menu 可能来自 ul.ant-menu，也可能来自 .ul.ant-menu。
 */
const normalizeLessSelectorPart = (value: string) => {
  const selectorPrefixes = ['.', '#', '[', ':', '&', '>', '+', '~', '*']
  if (selectorPrefixes.some(prefix => value.startsWith(prefix))) return [value]
  return [`.${value}`, value]
}

const findExistingLessSelectorPath = (cssObj: Record<string, any>, parts: string[]): string[] | null => {
  const candidates = parts.reduce<string[][]>(
    (paths, part) => paths.flatMap(path => normalizeLessSelectorPart(part).map(candidate => [...path, candidate])),
    [[]],
  )

  for (const path of candidates) {
    const flatRule = cssObj[path.join(' ')]
    if (flatRule && typeof flatRule === 'object') return path
    const nestedRule = path.reduce<any>((rule, part) => rule?.[part], cssObj)
    if (nestedRule && typeof nestedRule === 'object') return path
  }
  return null
}

const isHtmlTagSelector = (value: string) => {
  const tag = value.match(/^[a-z][a-z0-9-]*/i)?.[0]
  return !!tag && !(document.createElement(tag) instanceof HTMLUnknownElement)
}

const patchLessStyles = (lessStyle: LessStyleMap, fallbackLessFile?: string): FileUpdate[] => {
  const lesss: FileUpdate[] = []

  if (!lessStyle.size) return lesss

  lessStyle.forEach((value, selectorKey) => {
    // 移除 :where(...) 前缀，剩余部分由空格分隔的多个模块 class token 组成
    // 例：":where(.u_Dt_Si) .mod--gridCard .mod--topGrid" → ".mod--gridCard .mod--topGrid"
    const withoutWhere = selectorKey.replace(/^:where\([^)]*\)\s*/, '')
    const tokens = withoutWhere.split(/\s+/).filter(Boolean)
    if (!tokens.length) return

    // 每个 token 形如 ".pages_StoreDashboard_index__module__less--topGrid"
    // 去掉前导 dot，在 "--" 处分割，还原文件路径和 class 名
    const parsed = tokens.map(token => {
      const clean = token.replace(/^\./, '')
      const dashIdx = clean.indexOf('--')
      if (dashIdx === -1) {
        if (fallbackLessFile) {
          return {
            fileName: fallbackLessFile,
            className: clean
          }
        }
        return null
      }
      const fileRaw = clean.slice(0, dashIdx)
      const className = clean.slice(dashIdx + 2)
      const fileName = resolveLessFileName(fileRaw, context.component!.params.data.files)
      return { fileName, className }
    }).filter(Boolean) as { fileName: string; className: string }[]

    if (!parsed.length) return

    const fileName = parsed[0].fileName
    const lessFile = context.component!.params.data.files.find((f) => f.fileName === fileName)
    if (!lessFile) return
    const lessPreviousCode = decodeURIComponent(lessFile.source)
    const cssObj = parseLess(lessPreviousCode)
    // 优先使用源码中的选择器，避免把 ul.ant-menu 写成 .ul.ant-menu。
    const classPath = findExistingLessSelectorPath(cssObj, parsed.map(p => p.className))
      ?? parsed.map(({ className }) => {
        const candidates = normalizeLessSelectorPart(className)
        return candidates.length === 1 || !isHtmlTagSelector(className) ? candidates[0] : className
      })

    const flatSelector = classPath.join(' ')
    const flatRule = cssObj[flatSelector]
    let target: Record<string, any>

    if (flatRule && typeof flatRule === 'object') {
      // parseLess 会保留平铺选择器，优先更新已有规则，避免错误创建嵌套规则。
      target = flatRule
    } else {
      // 未命中平铺选择器时，按 classPath 创建或进入 Less 嵌套结构。
      target = cssObj
      for (let i = 0; i < classPath.length - 1; i++) {
        if (!target[classPath[i]] || typeof target[classPath[i]] !== 'object') {
          target[classPath[i]] = {}
        }
        target = target[classPath[i]]
      }
      const targetKey = classPath[classPath.length - 1]
      if (!target[targetKey] || typeof target[targetKey] !== 'object') {
        target[targetKey] = {}
      }
      target = target[targetKey]
    }

    value.forEach(({ key: propKey, value: propVal }) => {
      const shorthand = getBoxShorthand(propKey)
      if (shorthand && target[propKey] == null && typeof target[shorthand] === 'string') {
        const merged = mergeBoxShorthand(target[shorthand], propKey, stringifyStyleValue(propVal))
        if (merged != null) {
          target[shorthand] = merged
          return
        }
      }
      target[propKey] = stringifyStyleValue(propVal)
    })

    // 写入嵌套规则后，清理平铺规则中可能覆盖上述属性的简写冲突。
    if (!flatRule || typeof flatRule !== 'object') {
      clearFlatRuleConflicts(cssObj, classPath, value.map(v => v.key))
    }

    const lessNewCode = stringifyLess(cssObj)
    lesss.push({
      fileName,
      previousCode: lessPreviousCode,
      newCode: lessNewCode
    })
  })

  return lesss
}

/**
 * multiple 为否时，样式只写当前 JSX 标签 inline style，避免修改共享 class 对应的 Less 规则。
 */
export const patchSingleElementInlineStyle = (
  targetEle: HTMLElement,
  nextStyle: Record<string, StyleValue>,
  initialInlineCssText = '',
): {
  fileName: string;
  previousCode: string;
  newCode: string;
  nextStyleInfo: Record<string, StyleKeyInfo> | null;
  sourceReplacements: SourceReplacement[];
  writtenStyle: Record<string, string>;
} | null => {
  const jsxInfo = getJsxFileInfo(targetEle)
  if (!jsxInfo) return null

  const styleInfo = parseJSON<Record<string, StyleKeyInfo>>(targetEle.dataset.styleInfo)
  const existingEntries: Array<{ key: string; val: string; valueStart: number; valueEnd: number }> = []
  const propsToAdd: Record<string, string> = {}
  const writtenStyle: Record<string, string> = {}

  Object.entries(nextStyle).forEach(([key, value]) => {
    const val = stringifyStyleValue(value)
    const shorthand = getBoxShorthand(key)
    const shorthandInfo = shorthand && styleInfo?.[shorthand]
    if (!styleInfo?.[key] && shorthand && shorthandInfo?.kind === 'static' &&
      shorthandInfo.valueStart != null && shorthandInfo.valueEnd != null) {
      const initial = targetEle.style.getPropertyValue(shorthand)
      const previous = existingEntries.find(entry => entry.key === shorthand)
      const merged = mergeBoxShorthand(previous?.val ?? initial, key, val)
      if (merged != null) {
        if (previous) previous.val = merged
        else existingEntries.push({ key: shorthand, val: merged, valueStart: shorthandInfo.valueStart, valueEnd: shorthandInfo.valueEnd })
        writtenStyle[shorthand] = merged
        return
      }
    }
    const info = styleInfo?.[key]
    if (info?.kind === 'static' && info.valueStart != null && info.valueEnd != null) {
      existingEntries.push({ key, val, valueStart: info.valueStart, valueEnd: info.valueEnd })
    } else {
      propsToAdd[key] = val
    }
    writtenStyle[key] = val
  })

  let newCode = jsxInfo.previousCode
  let latestStyleInfo = styleInfo
  const sourceReplacements: SourceReplacement[] = []

  if (existingEntries.length > 0) {
    const patched = patchJsxInlineStyle(
      newCode,
      existingEntries.map(({ val, valueStart, valueEnd }) => ({
        val,
        valueStart,
        valueEnd,
        asString: true,
      })),
    )
    if (!patched) return null
    newCode = patched
    // patchJsxInlineStyle applies from right to left. Preserve that order so
    // each source range is interpreted against the corresponding intermediate source.
    sourceReplacements.push(...[...existingEntries]
      .sort((a, b) => b.valueStart - a.valueStart)
      .map(({ val, valueStart, valueEnd }) => ({
        start: valueStart,
        end: valueEnd,
        newLength: getJsxStyleValueLength(val),
      })))
    if (styleInfo) {
      latestStyleInfo = applyStyleInfoOffset(styleInfo, existingEntries.map(({ val, valueStart, valueEnd }) => {
        const escaped = val.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
        return { valueStart, valueEnd, newLen: `'${escaped}'`.length }
      }))
    }
  }

  const hasPropsToAdd = Object.keys(propsToAdd).length > 0
  if (hasPropsToAdd) {
    const codeBeforeAppend = newCode
    if (latestStyleInfo) {
      const appendResult = appendPropsToExistingInlineStyle(newCode, jsxInfo.loc, latestStyleInfo, propsToAdd)
      if (!appendResult) return null
      newCode = appendResult.newSource
      // Merge newly-appended prop offsets into latestStyleInfo so the return value reflects accurate positions.
      latestStyleInfo = { ...latestStyleInfo, ...appendResult.styleInfoUpdates }
    } else {
      // data-style-info 可能因其它编辑器只改了 DOM 而暂时缺失。此时仍先按开标签
      // 查找并追加已有的 style={{...}}；只有源码确实已有 style 属性但无法安全解析时才放弃。
      // 若源码没有 style 属性，运行时 cssText 可能只是此前编辑器留下的 DOM 状态，
      // 注入当前要保存的属性比直接丢弃本次更新更符合源码写回预期。
      const appendResult = appendPropsToExistingInlineStyle(newCode, jsxInfo.loc, null, propsToAdd)
      if (appendResult) {
        newCode = appendResult.newSource
        latestStyleInfo = appendResult.styleInfoUpdates
      }
      const jsxStart: number | undefined = jsxInfo.loc?.jsx?.start
      const tagEnd: number | undefined = jsxInfo.loc?.tag?.end
      const openingTag = jsxStart != null && tagEnd != null
        ? newCode.slice(jsxStart, tagEnd)
        : ''
      if (appendResult || /\sstyle\s*=/.test(openingTag)) {
        if (!appendResult) return null
      } else {
        // No source style attribute exists, so a DOM-only inline update can be
        // persisted by injecting the edited properties into the JSX tag.
        const tagEnd: number | undefined = jsxInfo.loc?.tag?.end
        if (tagEnd == null) return null
        const injectResult = injectStyleAttrIntoJSX(newCode, tagEnd, propsToAdd)
        if (!injectResult) return null
        newCode = injectResult.newSource
        // injectStyleAttrIntoJSX produced a brand-new style attr; capture the fresh offsets.
        latestStyleInfo = injectResult.styleInfo
      }
    }
    const insertion = getSingleInsertionReplacement(codeBeforeAppend, newCode)
    console.log('insertion', insertion)
    if (!insertion) return null
    sourceReplacements.push(insertion)
  }

  if (newCode === jsxInfo.previousCode) return null
  return {
    fileName: jsxInfo.fileName,
    previousCode: jsxInfo.previousCode,
    newCode,
    // Return the updated source-offset map so callers can write it back to data-style-info,
    // keeping subsequent edits (noUpdateFileSystem) aligned with the new source positions.
    nextStyleInfo: latestStyleInfo,
    sourceReplacements,
    writtenStyle,
  }
}


/**
 * 构造一个处理 start / ing / finish 三态的样式拖拽处理器。
 *
 * @param getEle       从调用参数中提取目标 DOM 元素
 * @param getStyle     从调用参数中提取当前样式对象
 */
export default function createSetStyleHandler(
  getEle: (ctx: any, params: any) => HTMLElement,
  getStyle: (ctx: any, params: any) => Record<string, number> | undefined,
) {
  // [引擎兼容处理] start、finish状态可能没有style，在ing阶段进行收集
  let style = {}
  let ele
  let lessFile = ''
  let initialInlineCssText = ''
  let initialInlineStyleValues: Record<string, InitialInlineStyleValue> = {}
  // state状态不靠谱，第一次ing认为是start
  let isStart = false

  /**
   * 记录每个 style key 在预览阶段应注入到哪个选择器。
   * - selector: 目标 CSS 选择器字符串
   * - isJsx: 是否为 JSX 内联 style（static），为 true 时用 !important 强制覆盖
   * - needsAI: 样式由三方组件 prop 控制（非 CSS/JSX style），需交由 AI 修改源码
   */
  let styleKeyRoutes: Record<string, StyleKeyRoute> = {}
  let previewStyleSheet: CSSStyleSheet | null = null
  let ruleStyleSnapshots: CssRuleStyleSnapshot[] = []
  let previewInlineSnapshots: InlineStyleSnapshot[] = []
  let temporaryPreviewRules: CSSStyleRule[] = []
  let pendingImplicitStyleUpdate: { ctx: any; params: any } | null = null
  let wireframeEdit: { ele: HTMLElement; initialCssText: string } | null = null

  const handleWireframeStyle = (ctx: any, params: any) => {
    const { state } = params
    if (!['start', 'ing', 'moving', 'finish'].includes(state)) return

    if (state === 'start' || !wireframeEdit) {
      const target = getEle(ctx, params)
      wireframeEdit = { ele: target, initialCssText: target.style.cssText }
    }
    if (state === 'start') return

    const { ele: target, initialCssText } = wireframeEdit
    const nextStyle = getStyle(ctx, params)
    Object.entries(nextStyle ?? {}).forEach(([key, value]) => {
      const cssProp = convertCamelToHyphen(key)
      const next = splitStyleValueAndPriority(stringifyStyleValue(value))
      target.style.setProperty(cssProp, next.value, next.priority || target.style.getPropertyPriority(cssProp))
    })
    if (state !== 'finish') return

    const nextCssText = target.style.cssText
    wireframeEdit = null
    if (nextCssText === initialCssText) return

    const actionId = randomUUID()
    const title = getStyleActionTitle(target)
    // 保存完整声明，撤销时同时恢复简写属性、声明顺序和 !important。
    undoRedoManager.executeBranch({
      execute() {
        target.style.cssText = nextCssText
        context.component!.actions.addUserAction({
          id: actionId,
          type: 'update-style',
          title,
          refElement: target,
        })
      },
      undo() {
        target.style.cssText = initialCssText
        context.component!.actions.removeUserAction(actionId)
      },
    })
  }

  const findStyleRule = (sheet: CSSStyleSheet, selector: string) => {
    return Array.from(sheet.cssRules).find((rule): rule is CSSStyleRule => {
      return rule instanceof CSSStyleRule && rule.selectorText === selector
    })
  }

  const getPreviewRule = (route: StyleKeyRoute) => {
    if (route.cssRule) return route.cssRule
    if (!previewStyleSheet || !route.selector) return null

    const existingRule = findStyleRule(previewStyleSheet, route.selector)
    if (existingRule) {
      route.cssRule = existingRule
      return existingRule
    }

    // Less 编译会省略空规则。预览期间创建一个空规则，完成时由源码更新接管。
    try {
      const index = previewStyleSheet.cssRules.length
      previewStyleSheet.insertRule(`${route.selector} {}`, index)
      const insertedRule = previewStyleSheet.cssRules[index]
      if (insertedRule instanceof CSSStyleRule) {
        route.cssRule = insertedRule
        temporaryPreviewRules.push(insertedRule)
        return insertedRule
      }
    } catch {
      // 无法插入的选择器不影响其它属性预览。
    }
    return null
  }

  const setRulePreviewStyle = (
    route: StyleKeyRoute,
    key: string,
    value: StyleValue,
    target: HTMLElement,
  ) => {
    const rule = getPreviewRule(route)
    if (!rule) return

    const cssProp = convertCamelToHyphen(key)
    let snapshot = ruleStyleSnapshots.find(item => item.rule === rule && item.cssProp === cssProp)
    if (!snapshot) {
      const initialValue = rule.style.getPropertyValue(cssProp)
      snapshot = {
        rule,
        cssProp,
        hadInitialValue: initialValue !== '',
        initialValue,
        initialPriority: rule.style.getPropertyPriority(cssProp),
      }
      ruleStyleSnapshots.push(snapshot)
    }

    // 继承原声明的 !important 语义；普通优先级写入后若未生效，再提升为 !important。
    const priority = route.needsImportant ? 'important' : snapshot.initialPriority
    rule.style.setProperty(cssProp, stringifyStyleValue(value), priority)
    if (!priority && !isStyleValueEffective(target, cssProp, value)) {
      route.needsImportant = true
      rule.style.setProperty(cssProp, stringifyStyleValue(value), 'important')
    }
  }

  const setInlinePreviewStyle = (
    target: HTMLElement,
    key: string,
    value: StyleValue,
    route?: StyleKeyRoute,
  ) => {
    const cssProp = convertCamelToHyphen(key)
    let snapshot = previewInlineSnapshots.find(item => item.ele === target && item.cssProp === cssProp)
    if (!snapshot) {
      snapshot = getInitialInlineStyleSnapshot(target, key, stringifyStyleValue(value))
      previewInlineSnapshots.push(snapshot)
    }
    const nextValue = stringifyStyleValue(value)
    const priority = route?.needsImportant ? 'important' : snapshot.initialPriority
    target.style.setProperty(cssProp, nextValue, priority)
    if (route && !priority && !isStyleValueEffective(target, cssProp, value)) {
      route.needsImportant = true
      target.style.setProperty(cssProp, nextValue, 'important')
    }
  }

  const clearPreviewStyles = () => {
    ruleStyleSnapshots.forEach((snapshot) => {
      if (snapshot.hadInitialValue) {
        snapshot.rule.style.setProperty(snapshot.cssProp, snapshot.initialValue, snapshot.initialPriority)
      } else {
        snapshot.rule.style.removeProperty(snapshot.cssProp)
      }
    })
    previewInlineSnapshots.forEach(snapshot => {
      if (snapshot.hadInitialValue) {
        snapshot.ele.style.setProperty(snapshot.cssProp, snapshot.initialValue, snapshot.initialPriority)
      } else {
        snapshot.ele.style.removeProperty(snapshot.cssProp)
      }
    })
    temporaryPreviewRules.forEach((rule) => {
      const sheet = rule.parentStyleSheet
      if (!sheet) return
      const index = Array.from(sheet.cssRules).indexOf(rule)
      if (index >= 0) sheet.deleteRule(index)
    })
    ruleStyleSnapshots = []
    previewInlineSnapshots = []
    temporaryPreviewRules = []
    previewStyleSheet = null
  }

  const finishImplicitStyleUpdate = debounce(() => {
    const pending = pendingImplicitStyleUpdate
    pendingImplicitStyleUpdate = null
    if (!pending) return

    handler(pending.ctx, {
      ...pending.params,
      state: 'finish',
      __implicitState: true,
    })
  }, 500)

  function handler(ctx: any, params: any) {
    const { state, multiple } = params
    // console.log('@setStyle:handle', params)
    const isImplicitState = params.__implicitState === true
    const hasState = state !== undefined && state !== null && state !== ''

    if (!hasState) {
      // 没有 state 时先复用 ing 的预览逻辑，保证样式立即生效；
      // finish 交给 trailing debounce，避免连续触发重复创建 undo/redo 分支。
      handler(ctx, {
        ...params,
        state: 'ing',
        __implicitState: true,
      })
      pendingImplicitStyleUpdate = { ctx, params }
      finishImplicitStyleUpdate()
      return
    }

    // 显式状态开始新的编辑流程时，丢弃尚未完成的隐式流程。
    pendingImplicitStyleUpdate = null

    /**
     * state
     *  有值的情况：'start' | 'ing' | 'moving' | 'finish'
     *  没有值的情况：样式仍然需要实时生效，但是需要加防抖，最终仅执行一次 undoRedoManager
     */

    /**
     * multiple
     *  - true 批量修改样式
     *  - 否则 只修改当前元素样式
     */
    try {
      if (params.mode === 'wireframe') {
        handleWireframeStyle(ctx, params)
        return
      }
      if (state === 'start') {
        clearPreviewStyles()
        isStart = false
        ele = getEle(ctx, params)
        initialInlineCssText = ele.style?.cssText ?? ''
        initialInlineStyleValues = {}
      } else if (state === 'ing' || state === 'moving') { // [引擎兼容处理] state传参未统一
        const nextStyle = getStyle(ctx, params)
        if (!nextStyle) return
        style = nextStyle

        // console.log('@setStyle:style', style)

        if (!isStart) {
          ele = getEle(ctx, params)
          if (isImplicitState) {
            initialInlineCssText = ele.style?.cssText ?? ''
            initialInlineStyleValues = {}
          }
          // initialInlineCssText = ele.style?.cssText ?? ''
          // initialInlineStyleValues = {}
          Object.keys(style as Record<string, number>).forEach((key) => {
            const initialValue = ele.style.getPropertyValue(convertCamelToHyphen(key))
            initialInlineStyleValues[key] = {
              hadInitialValue: initialValue !== '',
              initialValue,
            }
          })
          const componentID = context.component!.params.id
          const locRaw = ele.dataset?.loc
          const loc = locRaw ? (() => { try { return JSON.parse(locRaw) } catch { return null } })() : null
          lessFile = resolveLessFilePath(
            loc?.files?.less,
            context.component?.params?.data?.files,
            config.getEntryFile(),
          )
          // styleID 计算规则需与 index.tsx 中 canvas.css.set 保持一致：
          // prototype 模式下：`${componentID}_${path}_${lessFile}`.replace(/[^0-9a-zA-Z]/g, '_')
          // 其他模式下：`${componentID}_${lessFile}`.replace(/\./g, '__').replace(/\//g, '_')
          // const frontendMode = config.getFrontendMode()
          let styleID: string
          styleID = `${componentID}_${lessFile}`.replace(/\./g, '__').replace(/\//g, '_')
          const shadowRoot = getShadowRoot()
          const styleTag = shadowRoot.querySelector(`#${styleID}`) as HTMLStyleElement | null
          const sheet = styleTag?.sheet ?? null
          // styleTag 或 sheet 未就绪时跳过本次，等下次 ing 再试
          if (!sheet) return
          previewStyleSheet = sheet
          isStart = true
          const matchedRules: CSSStyleRule[] = [];
          for (const rule of sheet.cssRules) {
            if (rule instanceof CSSStyleRule) {
              try {
                // 用 el.matches() 判断选择器是否匹配当前元素
                if (ele.matches(rule.selectorText)) {
                  matchedRules.push(rule);
                }
              } catch {/** 某些伪类选择器 matches() 会报错，忽略 */}
            }
          }
          // 仅补充跨文件 freeform 子元素自身的定位规则，后续沿用原有调整链路。
          if (getComputedStyle(ele).getPropertyValue('--freeform-position').trim() === 'absolute') {
            matchedRules.push(...getCrossFileFreeformRules(ele, lessFile, shadowRoot))
          }
          const specificities = new Map<CSSStyleRule, ReturnType<typeof calculate>>()
          const sortableMatchedRules = matchedRules.filter((rule) => {
            try {
              specificities.set(rule, calculate(rule.selectorText))
              return true
            } catch (e) {
              return false
            }
          })
          matchedRules.splice(0, matchedRules.length, ...sortableMatchedRules)
          const sourceOrders = new Map(matchedRules.map((rule, index) => [rule, index]))
          matchedRules.sort((a, b) => {
            // b 在前，a 在后 → 权重高的排到索引 0
            const cmp = compare(specificities.get(b)!, specificities.get(a)!)
            if (cmp !== 0) return cmp
            // specificity 相同时，source order 靠后的优先（index 越大越靠后）
            return sourceOrders.get(b)! - sourceOrders.get(a)!
          })
          let winningRule: CSSStyleRule
          // 插入的普通 className（例如 `uhello`）不一定有对应的 Less 规则。
          // 这类节点不能凭空推断 Less 文件和选择器，应直接写回 JSX style 属性。
          let shouldWriteInlineStyle = false
          if (matchedRules[0]) {
            winningRule = matchedRules[0]
          } else {
            // Less 编译时空规则会被省略，sheet 里找不到该 class 的规则。
            // 回退：从 classList 里找 CSS Module 前缀类（含 '--'），构造合成选择器
            const moduleClass = [...ele.classList].find(c => c.includes('--'))
            if (!moduleClass) {
              shouldWriteInlineStyle = true
              winningRule = { selectorText: '', style: { getPropertyValue: () => '' } } as unknown as CSSStyleRule
            } else {
              const syntheticSelector = `:where(.${componentID}) .${moduleClass}`
              winningRule = { selectorText: syntheticSelector, style: { getPropertyValue: () => '' } } as unknown as CSSStyleRule
            }
          }

          // 拖入画布的根节点：强制写 JSX 内联，避免命中业务 class 后改 Less
          if (ele.hasAttribute('data-drag-insert')) {
            shouldWriteInlineStyle = true
          }

          // ── 解析 data-style-info，决定每个 key 路由到哪个选择器 ───────────────
          const styleInfoRaw = ele.dataset.styleInfo
          const styleInfo: Record<string, StyleKeyInfo> | null = styleInfoRaw
            ? (() => { try { return JSON.parse(styleInfoRaw) } catch { return null } })()
            : null

          // 目标元素是否来自三方库组件（data-library-source 由 babelPlugin 写入）
          const isLibraryElement = !!ele.dataset.librarySource

          styleKeyRoutes = {}
          const locForSelector = loc ?? parseJSON<any>(ele.dataset?.loc)
          const lessSelectorFromLoc = buildCssModuleSelectorFromLoc(ele, locForSelector, componentID)

          Object.keys(style).forEach((key) => {
            if (shouldWriteInlineStyle) {
              styleKeyRoutes[key] = {
                selector: '',
                isJsx: true,
                source: 'jsx-inline',
                initialValue: getElementNumericStyleValue(ele, key),
                needsAI: locForSelector ? false : true
              }
              return
            }

            const shorthand = getBoxShorthand(key)
            const shorthandKey = !styleInfo?.[key] && shorthand && styleInfo?.[shorthand]?.kind === 'static' ? shorthand : undefined
            const info = styleInfo?.[key] ?? (shorthandKey ? styleInfo?.[shorthandKey] : undefined)
            const inlineSyncTargets = multiple && lessSelectorFromLoc
              ? collectInlineSyncTargets(lessSelectorFromLoc, key, ele, shadowRoot)
              : []

            if (info) {
              if (info.kind === 'static' && info.valueStart != null && info.valueEnd != null) {
                const initialValue = getElementNumericStyleValue(ele, key)
                const lessInitialValue = lessSelectorFromLoc ? getRuleNumericStyleValue(sheet, lessSelectorFromLoc, key) : undefined
                const selector = lessSelectorFromLoc ?? winningRule.selectorText
                const cssRule = lessSelectorFromLoc ? findStyleRule(sheet, lessSelectorFromLoc) : undefined
                const matchStats = getSelectorMatchStats(selector, shadowRoot)
                // JSX 内联 style：单元素模式继续写当前 JSX；批量模式同时更新当前 JSX inline 与 Less。
                // 这样当前元素保留个性化值，其他同 class 元素通过 Less 按同一 delta 变化。
                styleKeyRoutes[key] = {
                  selector,
                  cssRule,
                  isJsx: !lessSelectorFromLoc,
                  loc: {
                    start: info.valueStart,
                    end: info.valueEnd
                  },
                  source: 'jsx-inline',
                  initialValue,
                  lessInitialValue,
                  matchedElementCount: matchStats.elementCount,
                  matchedSourceLocationCount: matchStats.sourceLocationCount,
                  syncInline: multiple && !!lessSelectorFromLoc,
                  inlineSyncTargets,
                  shorthandKey,
                }
              } else {
                // [TODO] 动态的，走 AI ?
              }
            } else {
              // CSS rule：从 matchedRules 中找第一个已声明该属性的 rule
              const cssProp = convertCamelToHyphen(key)
              const ownerCssRule = matchedRules.find(
                (rule) => rule.style.getPropertyValue(cssProp) !== '' ||
                  (!!shorthand && rule.style.getPropertyValue(shorthand) !== '')
              )
              // 若三方库组件 + 用户 Less 中无该属性的规则 + 属于 gap 属性，说明间距由组件 prop 控制，交给 AI
              if (isLibraryElement && !ownerCssRule && GAP_KEYS.has(key)) {
                styleKeyRoutes[key] = { selector: '', isJsx: false, needsAI: true }
              } else {
                const selector = (ownerCssRule ?? winningRule).selectorText
                const cssRule = ownerCssRule ?? (matchedRules[0] ? winningRule : undefined)
                const matchStats = getSelectorMatchStats(selector, shadowRoot)
                const routeInlineSyncTargets = multiple
                  ? (selector === lessSelectorFromLoc
                    ? inlineSyncTargets
                    : collectInlineSyncTargets(selector, key, ele, shadowRoot))
                  : []
                styleKeyRoutes[key] = {
                  selector,
                  cssRule,
                  isJsx: false,
                  source: 'less',
                  initialValue: getElementNumericStyleValue(ele, key),
                  matchedElementCount: matchStats.elementCount,
                  matchedSourceLocationCount: matchStats.sourceLocationCount,
                  inlineSyncTargets: routeInlineSyncTargets,
                }
              }
            }
          })
        }

        if (!multiple) {
          const inlineStyleEntries: Array<[string, number]> = []

          Object.entries(style as Record<string, number>).forEach(([key, val]) => {
            const route = styleKeyRoutes[key]
            if (isSingleDomLessRoute(route)) {
              setRulePreviewStyle(route!, key, val, ele)
            } else {
              inlineStyleEntries.push([key, val])
            }
          })

          inlineStyleEntries.forEach(([key, val]) => {
            setInlinePreviewStyle(ele, key, val, styleKeyRoutes[key])
          })
          return
        }

        Object.entries(style as Record<string, number>).forEach(([key, val]) => {
          const route = styleKeyRoutes[key]
          if (!route) return
          if (route.needsAI) {
            setInlinePreviewStyle(ele, key, val, route)
            return
          }
          let cssValue = val

          if (route.source === 'jsx-inline' && route.syncInline) {
            const delta = val - (route.initialValue ?? 0)
            cssValue = (route.lessInitialValue ?? 0) + delta
            ;(route.inlineSyncTargets?.length ? route.inlineSyncTargets : [{ ele, initialValue: route.initialValue ?? 0 }]).forEach((target) => {
              setInlinePreviewStyle(target.ele, key, (target.initialValue ?? 0) + delta, route)
            })
          } else if (route.source === 'less' && route.inlineSyncTargets?.length) {
            const delta = val - (route.initialValue ?? 0)
            route.inlineSyncTargets.forEach((target) => {
              setInlinePreviewStyle(target.ele, key, target.initialValue + delta, route)
            })
          }

          if (route.source === 'jsx-inline' && !route.syncInline) {
            if (!route.selector) {
              setInlinePreviewStyle(ele, key, cssValue, route)
              return
            }
            getSelectorMatchedElements(route.selector, getShadowRoot())?.forEach((target) => {
              setInlinePreviewStyle(target, key, cssValue, route)
            })
            return
          }

          setRulePreviewStyle(route, key, cssValue, ele)
        })
      } else if (state === 'finish') {
        // [引擎兼容处理] 单次调用直接 finish：未经历 start/ing，ele、styleKeyRoutes、
        // 初始值快照与 lessFile 均未收集。先补一次 ing 完成初始化与预览
        // （含 needsImportant 检测），再由下方流程还原预览并写回源码。
        if (!isStart) {
          handler(ctx, { ...params, state: 'ing', __implicitState: true })
        }
        isStart = false
        if (!ele) return
        style = getStyle(ctx, params) || style
        // 拖拽预览只改 CSSOM；源码写回前先还原，最终样式由重新编译的 Less 接管。
        clearPreviewStyles()
        const aiKeys = Object.entries(styleKeyRoutes)
          .filter(([, route]) => route.needsAI)
          .map(([key]) => ({ key, value: (style as Record<string, number>)[key] }))

        if (!multiple) {
          const lessStyle: LessStyleMap = new Map()
          const inlineStyle: Record<string, StyleValue> = {}

          Object.entries(style as Record<string, number>).forEach(([key, value]) => {
            const route = styleKeyRoutes[key]
            if (isSingleDomLessRoute(route)) {
              pushLessStyle(lessStyle, route!.selector, key, getStyleValueForRoute(route, value))
            } else if (!route?.needsAI) {
              inlineStyle[key] = getStyleValueForRoute(route, value)
            }
          })
          // Snapshot the current data-style-info BEFORE patching so undo can restore it.
          const prevStyleInfoStr = ele.dataset.styleInfo

          const inlineUpdate = Object.keys(inlineStyle).length
            ? patchSingleElementInlineStyle(ele, inlineStyle, initialInlineCssText)
            : null
          const lessUpdates = patchLessStyles(lessStyle, lessFile)
          const inlineUpdateAsFileUpdate: FileUpdate | null = inlineUpdate
            ? {
              fileName: inlineUpdate.fileName,
              previousCode: inlineUpdate.previousCode,
              newCode: inlineUpdate.newCode,
              sourceReplacements: inlineUpdate.sourceReplacements,
            }
            : null
          const updateFIles: FileUpdate[] = (inlineUpdateAsFileUpdate ? [inlineUpdateAsFileUpdate] : [] as FileUpdate[]).concat(lessUpdates)
          const inlineStyleSnapshots = inlineUpdate
            ? Object.entries(inlineUpdate.writtenStyle).map(([key, value]) => getInitialInlineStyleSnapshot(ele, key, value, initialInlineStyleValues[key]))
            : []
          // Pre-serialise the updated offset map so execute/undo closures don't hold a reference
          // to a mutable object.
          const nextStyleInfoStr = inlineUpdate?.nextStyleInfo
            ? JSON.stringify(inlineUpdate.nextStyleInfo)
            : null
          const shadowRoot = getShadowRoot()
          const sourceLocationSnapshots = new Map<string, ReturnType<typeof createDOMSourceLocationSnapshot>>()
          updateFIles.forEach(({ fileName, sourceReplacements }) => {
            if (isJsxFile(fileName) && sourceReplacements?.length && !sourceLocationSnapshots.has(fileName)) {
              sourceLocationSnapshots.set(fileName, createDOMSourceLocationSnapshot(shadowRoot, fileName))
            }
          })

          if (updateFIles.length) {
            const actionId = randomUUID()
            const title = getStyleActionTitle(ele)
            undoRedoManager.executeBranch({
              execute() {
                updateFIles.forEach(({ fileName, newCode }) => {
                  const suffix = fileName.split('.').pop()!;
                  context.updateFile({ fileName, content: newCode, type: undefined, noUpdateFileSystem: ['jsx', 'tsx'].includes(suffix) });
                })
                updateFIles.forEach(({ fileName, sourceReplacements }) => {
                  if (!isJsxFile(fileName)) return
                  sourceReplacements?.forEach((replacement) => {
                    shiftDOMSourceLocationsAfterReplacement(shadowRoot, fileName, replacement)
                  })
                })
                applyInlineStyleSnapshots(inlineStyleSnapshots, 'execute')
                // Keep data-style-info in sync with the (noUpdateFileSystem) source-file offsets
                // so that subsequent inline-style drags can locate values correctly.
                if (nextStyleInfoStr) ele.dataset.styleInfo = nextStyleInfoStr
                context.component!.actions.addUserAction({
                  id: actionId,
                  type: 'update-style',
                  title,
                  refElement: ele,
                })
              },
              undo() {
                updateFIles.forEach(({ fileName, previousCode }) => {
                  const suffix = fileName.split('.').pop()!;
                  context.updateFile({
                    fileName,
                    content: previousCode,
                    type: undefined,
                    noUpdateFileSystem: ['jsx', 'tsx'].includes(suffix),
                    updateSource: 'undo',
                  });
                })
                sourceLocationSnapshots.forEach((snapshot) => restoreDOMSourceLocationSnapshot(snapshot))
                applyInlineStyleSnapshots(inlineStyleSnapshots, 'undo')
                // Restore the pre-edit offset map so a redo / re-drag operates on correct offsets.
                if (nextStyleInfoStr) ele.dataset.styleInfo = prevStyleInfoStr ?? ''
                context.component!.actions.removeUserAction(actionId)
              },
            });
          }
          if (aiKeys.length) {
            // const label = getElementLabel(ele, '节点1')
            const title = getStyleActionTitle(ele)
            const actionId = randomUUID()
            const inlineStyleSnapshots = aiKeys.map(({ key, value }) => getInitialInlineStyleSnapshot(
              ele,
              key,
              stringifyStyleValue(value),
              initialInlineStyleValues[key],
            ))

            undoRedoManager.executeBranch({
              aiRequest: buildElementStyleUpdateAiRequest({ ele, styles: aiKeys }),
              execute() {
                applyInlineStyleSnapshots(inlineStyleSnapshots, 'execute')
                context.component!.actions.addUserAction({
                  id: actionId,
                  type: 'update-style',
                  title,
                  refElement: ele,
                })
              },
              undo() {
                applyInlineStyleSnapshots(inlineStyleSnapshots, 'undo')
                context.component!.actions.removeUserAction(actionId)
              },
            })
          }
          return
        }

        let jsxStyle: Array<{
          key: string;
          value: StyleValue;
          important?: boolean;
          loc: { start: number; end: number };
          asString?: boolean;
          fileName?: string;
          ele?: HTMLElement;
          initialInlineValue?: string;
          hadInitialInlineValue?: boolean;
        }> = []
        let lessStyle: LessStyleMap = new Map()
        const fallbackInlineStyle: Record<string, StyleValue> = {}

        const addInlineSyncStyle = (target: InlineSyncTarget, key: string, value: number, important?: boolean) => {
          const previous = target.shorthandKey && jsxStyle.find(entry =>
            entry.fileName === target.fileName && entry.loc.start === target.loc.start && entry.key === target.shorthandKey)
          const merged = target.shorthandKey
            ? mergeBoxShorthand(String(previous?.value ?? target.initialInlineValue), key, stringifyStyleValue(value))
            : null
          if (previous && merged != null) {
            previous.value = merged
            previous.important ||= important
            return
          }
          jsxStyle.push({
            key: merged != null ? target.shorthandKey! : key,
            value: merged ?? value,
            important,
            loc: target.loc,
            asString: true,
            fileName: target.fileName,
            ele: target.ele,
            initialInlineValue: target.initialInlineValue,
            hadInitialInlineValue: target.hadInitialInlineValue,
          })
        }

        Object.entries(styleKeyRoutes).forEach(([key, route]) => {
          const { isJsx, selector, loc, needsAI } = route
          if (needsAI) return  // 交给 AI，不写入 JSX/Less
          const value = style[key]
          if (route.source === 'jsx-inline' && !selector) {
            fallbackInlineStyle[key] = getStyleValueForRoute(route, value)
          } else if (route.source === 'jsx-inline' && route.syncInline) {
            const delta = value - (route.initialValue ?? 0)
            const inlineTargets = route.inlineSyncTargets?.length
              ? route.inlineSyncTargets
              : loc
                ? [{
                  ele,
                  fileName: undefined,
                  loc,
                  initialValue: route.initialValue ?? value,
                  initialInlineValue: ele.style.getPropertyValue(convertCamelToHyphen(route.shorthandKey ?? key)),
                  hadInitialInlineValue: ele.style.getPropertyValue(convertCamelToHyphen(route.shorthandKey ?? key)) !== '',
                  shorthandKey: route.shorthandKey,
                }]
                : []

            inlineTargets.forEach((target) => {
              addInlineSyncStyle(target, key, target.initialValue + delta, route.needsImportant)
            })
            pushLessStyle(
              lessStyle,
              selector,
              key,
              getStyleValueForRoute(route, (route.lessInitialValue ?? 0) + delta),
            )
          } else if (route.source === 'less' && route.inlineSyncTargets?.length) {
            const delta = value - (route.initialValue ?? 0)
            route.inlineSyncTargets.forEach((target) => {
              addInlineSyncStyle(target, key, target.initialValue + delta, route.needsImportant)
            })
            pushLessStyle(lessStyle, selector, key, getStyleValueForRoute(route, value))
          } else if (isJsx && loc) {
            const initialShorthand = route.shorthandKey
              ? ele.style.getPropertyValue(route.shorthandKey)
              : ''
            const merged = route.shorthandKey
              ? mergeBoxShorthand(initialShorthand, key, stringifyStyleValue(value))
              : null
            const previous = merged != null && jsxStyle.find(entry =>
              entry.loc.start === loc.start && entry.key === route.shorthandKey)
            if (previous) {
              previous.value = mergeBoxShorthand(String(previous.value), key, stringifyStyleValue(value)) ?? merged!
              previous.important ||= route.needsImportant
              return
            }
            jsxStyle.push({
              key: merged != null ? route.shorthandKey! : key,
              value: merged ?? value,
              important: route.needsImportant,
              loc,
              ele,
              asString: merged != null,
              initialInlineValue: merged != null ? initialShorthand : undefined,
              hadInitialInlineValue: merged != null ? initialShorthand !== '' : undefined,
            })
          } else {
            pushLessStyle(lessStyle, selector, key, getStyleValueForRoute(route, value))
          }
        })
        const jsxs: FileUpdate[] = []

        const pushJsxUpdate = (update: FileUpdate) => {
          const existing = jsxs.find(item => item.fileName === update.fileName)
          if (existing) {
            existing.newCode = update.newCode
            existing.sourceReplacements = update.sourceReplacements
          } else {
            jsxs.push(update)
          }
        }

        if (jsxStyle.length) {
          const fallbackJsxFileName = parseJSON<any>(ele.dataset.loc)?.files?.jsx
          const jsxStyleByFile = new Map<string, typeof jsxStyle>()

          jsxStyle.forEach((entry) => {
            const fileName = entry.fileName ?? fallbackJsxFileName
            if (!fileName) return
            if (!jsxStyleByFile.has(fileName)) jsxStyleByFile.set(fileName, [])
            jsxStyleByFile.get(fileName)!.push(entry)
          })

          jsxStyleByFile.forEach((entries, jsxFileName) => {
            const jsxFile = context.component!.params.data.files.find((f) => f.fileName === jsxFileName)
            if (!jsxFile) return
            const jsxPreviousCode = decodeURIComponent(jsxFile.source)
            const jsxNewCode = patchJsxInlineStyle(
              jsxPreviousCode,
              entries.map((entry) => {
                return {
                  key: entry.key,
                  val: getJsxEntryValue(entry),
                  valueStart: entry.loc.start,
                  valueEnd: entry.loc.end,
                  asString: entry.asString,
                }
              })
            )

            if (!jsxNewCode) return

            pushJsxUpdate({
              fileName: jsxFileName,
              previousCode: jsxPreviousCode,
              newCode: jsxNewCode,
              // patchJsxInlineStyle applies from right to left, so preserve its
              // replacement order when rebasing DOM source locations.
              sourceReplacements: [...entries]
                .sort((a, b) => b.loc.start - a.loc.start)
                .map((entry) => ({
                  start: entry.loc.start,
                  end: entry.loc.end,
                  newLength: getJsxStyleValueLength(
                    getJsxEntryValue(entry),
                    entry.asString,
                  ),
                })),
            })
          })
        }

        // 没有可匹配的 CSS class 时，直接把样式写进当前 JSX 节点。
        // patchSingleElementInlineStyle 同时支持更新已有静态 style 和注入新的 style 属性。
        const prevFallbackStyleInfoStr = ele.dataset.styleInfo
        const fallbackInlineUpdate = Object.keys(fallbackInlineStyle).length
          ? patchSingleElementInlineStyle(ele, fallbackInlineStyle, initialInlineCssText)
          : null
        if (fallbackInlineUpdate) {
          pushJsxUpdate(fallbackInlineUpdate)
        }

        const lesss = patchLessStyles(lessStyle, lessFile)
        const jsxInlineStyleSnapshots = jsxStyle
          .filter((entry): entry is typeof entry & { ele: HTMLElement } => !!entry.ele)
          .map((entry) => getInitialInlineStyleSnapshot(
            entry.ele,
            entry.key,
            stringifyStyleValue(getJsxEntryValue(entry)),
            entry.initialInlineValue !== undefined && entry.hadInitialInlineValue !== undefined
              ? {
                initialValue: entry.initialInlineValue,
                hadInitialValue: entry.hadInitialInlineValue,
              }
              : undefined,
          ))
          .concat(Object.entries(fallbackInlineUpdate?.writtenStyle ?? {}).map(([key, value]) => (
            getInitialInlineStyleSnapshot(ele, key, value, initialInlineStyleValues[key])
          )))
        const updateFIles = jsxs.concat(lesss)
        const nextFallbackStyleInfoStr = fallbackInlineUpdate?.nextStyleInfo
          ? JSON.stringify(fallbackInlineUpdate.nextStyleInfo)
          : null
        const shadowRoot = getShadowRoot()
        const sourceLocationSnapshots = new Map<string, ReturnType<typeof createDOMSourceLocationSnapshot>>()
        updateFIles.forEach(({ fileName, sourceReplacements }) => {
          if (isJsxFile(fileName) && sourceReplacements?.length && !sourceLocationSnapshots.has(fileName)) {
            sourceLocationSnapshots.set(fileName, createDOMSourceLocationSnapshot(shadowRoot, fileName))
          }
        })

        if (updateFIles.length) {
          const actionId = randomUUID()
          const title = getStyleActionTitle(ele)
          undoRedoManager.executeBranch({
            execute() {
              updateFIles.forEach(({ fileName, newCode }) => {
                const suffix = fileName.split('.').pop()!;
                context.updateFile({ fileName, content: newCode, type: undefined, noUpdateFileSystem: ['jsx', 'tsx'].includes(suffix) });
              })
              updateFIles.forEach(({ fileName, sourceReplacements }) => {
                if (!isJsxFile(fileName)) return
                sourceReplacements?.forEach((replacement) => {
                  shiftDOMSourceLocationsAfterReplacement(shadowRoot, fileName, replacement)
                })
              })
              applyInlineStyleSnapshots(jsxInlineStyleSnapshots, 'execute')
              if (nextFallbackStyleInfoStr) ele.dataset.styleInfo = nextFallbackStyleInfoStr
              context.component!.actions.addUserAction({
                id: actionId,
                type: 'update-style',
                title,
                refElement: ele,
              })
            },
            undo() {
              updateFIles.forEach(({ fileName, previousCode }) => {
                const suffix = fileName.split('.').pop()!;
                context.updateFile({
                  fileName,
                  content: previousCode,
                  type: undefined,
                  noUpdateFileSystem: ['jsx', 'tsx'].includes(suffix),
                  updateSource: 'undo',
                });
              })
              sourceLocationSnapshots.forEach((snapshot) => restoreDOMSourceLocationSnapshot(snapshot))
              applyInlineStyleSnapshots(jsxInlineStyleSnapshots, 'undo')
              if (nextFallbackStyleInfoStr) ele.dataset.styleInfo = prevFallbackStyleInfoStr ?? ''
              context.component!.actions.removeUserAction(actionId)
            },
          });
        }

        if (aiKeys.length > 0) {
          // const label = getElementLabel(ele, '节点1')
          const title = getStyleActionTitle(ele)
          const actionId = randomUUID()
          const inlineStyleSnapshots = aiKeys.map(({ key, value }) => getInitialInlineStyleSnapshot(
            ele,
            key,
            stringifyStyleValue(value),
            initialInlineStyleValues[key],
          ))

          undoRedoManager.executeBranch({
            aiRequest: buildElementStyleUpdateAiRequest({ ele, styles: aiKeys }),
            execute() {
              // AI 修改尚未写回源码，仅更新画布预览；不要修改 data-style-info 等源码定位数据。
              applyInlineStyleSnapshots(inlineStyleSnapshots, 'execute')
              context.component!.actions.addUserAction({
                id: actionId,
                type: 'update-style',
                title,
                refElement: ele,
              })
            },
            undo() {
              applyInlineStyleSnapshots(inlineStyleSnapshots, 'undo')
              context.component!.actions.removeUserAction(actionId)
            },
          })
        }
      }
    } catch (e) {
      clearPreviewStyles()
      console.error('@setStyle', e)
    }
  }

  return handler
}
