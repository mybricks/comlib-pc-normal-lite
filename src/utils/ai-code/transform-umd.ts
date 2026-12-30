import babelPlugin from './plugins/babelPlugin'
import { getValidatorPlugins } from '../../mix/availableLibraries'
import functionPropsPlugin from './plugins/functionPropsPlugin'
import parentLocPlugin from './plugins/parentLocPlugin'
import collectJsDocPlugin from './plugins/collectJsDocPlugin'
import loggerPlugin from './plugins/loggerPlugin'
import styleAnalysisPlugin from './plugins/styleAnalysisPlugin'
import zoneIndexPlugin from './plugins/zoneIndexPlugin'
import zoneStatusPlugin from './plugins/zoneStatusPlugin'
import esmPreCheckPlugin from './plugins/esmPreCheckPlugin'
import wrapThirdPartyPlugin from './plugins/wrapThirdPartyPlugin'
import skillBoundaryPlugin from './render/mybricks/gui-card-next/skill-boundary-plugin'
import eslintCheckPlugin from './plugins/eslintCheckPlugin'
import appConfigCheckPlugin from './plugins/appConfigCheckPlugin'
import windowProxyPlugin from './plugins/windowProxyPlugin'
import config from '../../mix/context/config'
import { generate as generateCss, parse as parseCss, walk as walkCss } from 'css-tree'
import { getLessModulePrefix, isInteractionMediaQuery, normalizeContainerCondition } from './css'

export function transformTsx(code, ctx: import('../../mix/availableLibraries/types').ValidateContext & { files: Array<{ fileName: string }> }, runtimeConfig = config): { transformCode: string, jsDocMap: any } {
  let transformCode
  const errors: Error[] = []
  const onError = (error: Error) => {
    if (error) {
      errors.push(error)
    }
  }
  const { fileName } = ctx
  const jsDocMap = new Map()
  const frontendMode = runtimeConfig.getFrontendMode()
  const reactNative = frontendMode === 'react-native'

  try {
    const validatorPlugins = getValidatorPlugins({ ...ctx, fileName, onError }, runtimeConfig)

    const babelPlugins = window._sandbox_.config.componentRuntime?.babelPlugins?.map((babelPlugin) => {
      return babelPlugin({ filename: fileName, onError, reactNative })
    }) || []

    const options = {
      filename: fileName,
      presets: [
        [
          "env",
          {
            "modules": "commonjs"//umd->commonjs
          }
        ],
        'react'
      ],
      plugins: [
        eslintCheckPlugin(code, runtimeConfig.getESLint(), onError),
        esmPreCheckPlugin(onError),
        windowProxyPlugin,
        ['proposal-decorators', {legacy: true}],
        'proposal-class-properties',
        [
          'transform-typescript',
          {
            isTSX: true
          }
        ],
        ...babelPlugins,
        ...(frontendMode === 'prototype' ? [appConfigCheckPlugin(fileName, onError),] : []),
        babelPlugin({ fileName: ctx?.fileName, reactNative }),
        wrapThirdPartyPlugin({ reactNative }),
        styleAnalysisPlugin({ reactNative }),
        ...validatorPlugins,
        zoneStatusPlugin({ reactNative }),
        functionPropsPlugin(),
        parentLocPlugin({ reactNative }),
        [collectJsDocPlugin, { result: jsDocMap, fileName }],
        loggerPlugin({ fileName }),
        zoneIndexPlugin({ fileName, reactNative }),
        ...(frontendMode === 'gui_card' ? [skillBoundaryPlugin({ fileName, files: ctx.files, onError })] : [])
      ],
      retainLines: true,
    }

    if (!window.Babel) {
      loadBabel()
      throw new Error('当前环境 BaBel编译器 未准备好')
    } else {
      transformCode = window.Babel.transform(code, options).code
      if (errors.length > 0) {
        const detail = errors.map((e) => e.message).join('\n\n')
        throw new SyntaxError(`当前文件共发现 ${errors.length} 个错误：\n\n${detail}`)
      }
    }

  } catch (error) {
    console.error("[@transformTsx error]", error);
    throw error
  }

  return { transformCode, jsDocMap }
}

interface LessTransformOptions {
  /** 读取项目内的原始 Less 源码，路径为规范化的项目相对路径。 */
  resolveImport?: (filename: string) => string | undefined
  onDependency?: (filename: string) => void
}

function normalizeLessPath(path: string): string {
  const segments: string[] = []
  for (const segment of path.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..' && segments.length && segments[segments.length - 1] !== '..') segments.pop()
    else segments.push(segment)
  }
  return segments.join('/')
}

function relativeLessPath(filename: string, target: string): string {
  const from = filename.split('/').slice(0, -1)
  const to = target.split('/')
  while (from.length && to.length && from[0] === to[0]) {
    from.shift()
    to.shift()
  }
  return from.length ? '../'.repeat(from.length) + to.join('/') : './' + to.join('/')
}

export function transformLess(code, filename: string, options: LessTransformOptions = {}) {
  const prefix = getLessModulePrefix(filename)
  const useCssModule = filename.endsWith('.module.less')
  const cssModule: any = {
    cssContent: "",
    classMap: {},
    imports: [],
    version: 2
  }

  if (!code || code.length === 0) {
    return cssModule
  }

  const externalLessPlugins = window._sandbox_?.config?.componentRuntime?.lessPlugins?.map((factory) => {
    return factory({ filename })
  }) || []

  let completed = false
  let compileError: Error | undefined
  window.less.render(code, {
    filename,
    syncImport: true,
    javascriptEnabled: true,
    plugins: [
      {
        install: function (less, pluginManager) {
          // All Less imports are resolved from project source, synchronously.
          // Returning an error prevents fallback to the browser HTTP file manager.
          class ProjectFileManager extends less.FileManager {
            supports() { return true }
            supportsSync() { return true }
            loadFileSync(path, currentDirectory, importOptions) {
              if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(path)) {
                return { type: 'File', message: `不支持的 Less 导入路径: ${path}` }
              }
              const resolved = normalizeLessPath(currentDirectory + path)
              const candidates = [resolved]
              if (importOptions.ext && !/\.[^/]+$/.test(resolved)) {
                candidates.push(resolved + importOptions.ext, resolved + '/index' + importOptions.ext)
              }
              for (const candidate of candidates) {
                options.onDependency?.(candidate)
                const contents = options.resolveImport?.(candidate)
                if (contents !== undefined) {
                  const relativePath = relativeLessPath(filename, candidate)
                  if (!cssModule.imports.includes(relativePath)) cssModule.imports.push(relativePath)
                  return { filename: candidate, contents }
                }
              }
              return { type: 'File', message: `找不到 Less 导入文件: ${resolved}` }
            }
          }
          pluginManager.addFileManager(new ProjectFileManager())
          pluginManager.addPreProcessor({
            process: function (src, _extra) {
              // Step 1: 保护所有不应被类名替换影响的内容（字符串、注释、url()），
              // 必须在 globalRanges 计算之前完成，确保偏移量基于同一字符串
              const placeholders: string[] = []
              const protect = (match: string) => {
                const idx = placeholders.length
                placeholders.push(match)
                return `__LESS_PLACEHOLDER_${idx}__`
              }
              // 保护顺序：块注释 → url()（含引号/无引号）→ 字符串（双引号/单引号）→ 行注释
              // 注意：行注释必须最后处理，否则会误匹配字符串内的 // (如 url("http://..."))
              let safeSrc = src
                // 块注释 /* ... */
                .replace(/\/\*[\s\S]*?\*\//g, protect)
                // url() 含引号形式（优先整体保护，避免内部引号或 // 被提前替换）
                .replace(/url\s*\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^)]*)\s*\)/gi, protect)
                // 双引号字符串
                .replace(/"(?:[^"\\]|\\.)*"/g, protect)
                // 单引号字符串
                .replace(/'(?:[^'\\]|\\.)*'/g, protect)
                // 行注释 //...（必须在字符串和 url() 保护之后）
                .replace(/\/\/[^\n]*/g, protect)

              // Step 2: 在保护后的字符串上计算 :global 范围（偏移量一致）
              const globalRanges: Array<[number, number]> = []

              // :global(.a .b) 形式
              const parenRegex = /:global\s*\(/g
              let pm: RegExpExecArray | null
              while ((pm = parenRegex.exec(safeSrc)) !== null) {
                let depth = 1
                let i = pm.index + pm[0].length
                while (i < safeSrc.length && depth > 0) {
                  if (safeSrc[i] === '(') depth++
                  else if (safeSrc[i] === ')') depth--
                  i++
                }
                globalRanges.push([pm.index, i])
              }

              // :global { ... } 形式
              const braceRegex = /:global\s*\{/g
              let bm: RegExpExecArray | null
              while ((bm = braceRegex.exec(safeSrc)) !== null) {
                let depth = 1
                let i = bm.index + bm[0].length
                while (i < safeSrc.length && depth > 0) {
                  if (safeSrc[i] === '{') depth++
                  else if (safeSrc[i] === '}') depth--
                  i++
                }
                globalRanges.push([bm.index, i])
              }

              const isInGlobal = (index: number) =>
                globalRanges.some(([start, end]) => index >= start && index < end)

              // Step 3: 类名替换（在 safeSrc 上操作，偏移量与 globalRanges 一致）
              let processed = safeSrc.replace(
                /\.([a-zA-Z][a-zA-Z0-9_-]*)/g,
                (match, className, offset) => {
                  if (!useCssModule) {
                    // *.less 文件：不做 CSS Module 转换，直接返回原始类名
                    return match
                  }
                  if (isInGlobal(offset)) {
                    cssModule.classMap[className] = className
                    return match
                  }
                  const hashedName = `${prefix ? `${prefix}--` : ""}${className}`;
                  cssModule.classMap[className] = hashedName;
                  return `.${hashedName}`;
                },
              )

              // 例：.pagination { :global { .ant-pagination-item { a { color: red; } }
              // .ant-pagination-next { border-radius: 0; } } } → 两条分页规则仍为同级，
              // next 不会多出 item 祖先。字符串、注释仍用占位符保护，只移除配对的外层括号。
              while ((bm = braceRegex.exec(processed)) !== null) {
                let depth = 1
                let i = bm.index + bm[0].length
                while (i < processed.length && depth > 0) {
                  if (processed[i] === '{') depth++
                  else if (processed[i] === '}') depth--
                  i++
                }
                // 未闭合的 :global 块保留原文，交给 Less 报语法错误。
                if (depth !== 0) break
                processed = processed.slice(0, bm.index)
                  + processed.slice(bm.index + bm[0].length, i - 1)
                  + processed.slice(i)
                // 从移除外壳的位置继续，处理块内部嵌套的 :global。
                braceRegex.lastIndex = bm.index
              }

              // Step 4: 还原所有占位符
              processed = processed.replace(/__LESS_PLACEHOLDER_(\d+)__/g, (_, idx) => placeholders[Number(idx)])

              // Remove :global(...) wrapper, keep inner content
              processed = processed.replace(/:global\s*\(([^)]*)\)/g, '$1')

              return processed
            },
          })
        },
      },
      ...externalLessPlugins,
    ],
  }, (error, result) => {
    completed = true
    if (error) {
      compileError = new Error(`Less 代码编译失败: ${error.message}`)
    } else {
      cssModule.cssContent = transformMediaQueriesToContainers(convertCssUnits(result?.css || ''))
    }
  })

  if (!completed) throw new Error('Less 编译未同步完成')
  if (compileError) throw compileError
  return cssModule;
}

const REM_BASE_PX = 16
const VW_CSS_VARIABLE = '--mybricks-vw-unit'
const VH_CSS_VARIABLE = '--mybricks-vh-unit'

function convertCssUnits(css: string): string {
  const cssAst = parseCss(css, { context: 'stylesheet' })

  transformDimensions(cssAst)

  // css-tree intentionally preserves unsupported and custom-property values as
  // Raw nodes. Parse those values separately so their dimensions are not missed.
  walkCss(cssAst, {
    visit: 'Raw',
    enter: (node: any) => {
      try {
        const valueAst = parseCss(node.value, { context: 'value' })
        transformDimensions(valueAst)
        node.value = generateCss(valueAst)
      } catch {
        // Keep syntaxes that css-tree does not understand unchanged.
      }
    },
  })

  return generateCss(cssAst)
}

function transformDimensions(ast: any) {
  walkCss(ast, {
    visit: 'Dimension',
    enter: function (this: any, node: any) {
      const unit = node.unit.toLowerCase()
      if (unit === 'rem') {
        node.value = String(Number(node.value) * REM_BASE_PX)
        node.unit = 'px'
      } else if (!this.atrulePrelude && (unit === 'vw' || unit === 'vh')) {
        // Keep the compiled CSS responsive while allowing the host canvas to
        // override the effective viewport unit through a CSS custom property.
        node.type = 'Raw'
        const cssVariable = unit === 'vw' ? VW_CSS_VARIABLE : VH_CSS_VARIABLE
        const fallbackUnit = unit === 'vw' ? '1vw' : '1vh'
        node.value = `calc(${node.value} * var(${cssVariable}, ${fallbackUnit}))`
        delete node.unit
      }
    },
  })
}

function transformMediaQueriesToContainers(css: string): string {
  if (!css) {
    return ''
  }

  try {
    const cssAst = parseCss(css, { context: 'stylesheet' })
    walkCss(cssAst, {
      visit: 'Atrule',
      enter: (node: any) => {
        if (isMediaAtRule(node.name)) {
          // @media 按浏览器视口宽度判断断点。视口宽 1440px 时，即使把画布缩到 375px，
          // @media (max-width: 768px) 也不会生效，所以之前的逻辑，要转成 @container，让断点跟随画布宽度。
          // @container (max-width: 768px) {
          //   .btn { width: 100px; }
          // }
          
          // 而(hover: hover) 不会有画布尺寸的问题，所以保留 @media，return出去，编辑器就能通过 matchMedia 判断是否显示悬浮态。
          // @media (hover: hover) {
          //   .btn:hover { opacity: 0.7; }
          // }
          if (isInteractionMediaQuery(node.prelude)) return

          node.name = 'container'
          const condition = node.prelude ? generateCss(node.prelude).trim() : ''
          const normalizedCondition = normalizeContainerCondition(condition)
          if (normalizedCondition && normalizedCondition !== condition) {
            node.prelude = {
              type: 'Raw',
              value: normalizedCondition
            }
          }
        }
      }
    })
    return generateCss(cssAst)
  } catch {
    // Keep CSS that cannot be parsed unchanged instead of risking a partial rewrite.
    return css
  }
}

function isMediaAtRule(name: unknown): boolean {
  return typeof name === 'string' && decodeCssIdentifier(name).toLowerCase() === 'media'
}

function decodeCssIdentifier(value: string): string {
  return value.replace(/\\(?:([0-9a-fA-F]{1,6})[\t\n\f\r ]?|([\s\S]))/g, (_, hex, character) => {
    if (!hex) {
      return character
    }

    const codePoint = Number.parseInt(hex, 16)
    return codePoint === 0 || codePoint > 0x10FFFF ? '\uFFFD' : String.fromCodePoint(codePoint)
  })
}

async function requireFromCdn(cdnUrl) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = cdnUrl
    document.body.appendChild(el)
    el.onload = () => {
      resolve(true)
    }
    el.onerror = () => {
      reject(new Error(`加载${cdnUrl}失败`))
    }
  })
}

async function loadBabel() {
  if (window?.Babel) {
    return
  }

  await requireFromCdn('https://f2.beckwai.com/udata/pkg/eshop/fangzhou/asset/babel/standalone/7.24.7/babel.min.js')
}

export function uuid(pre = 'u_', len = 6) {
  const seed = 'abcdefhijkmnprstwxyz0123456789', maxPos = seed.length;
  let rtn = '';
  for (let i = 0; i < len; i++) {
    rtn += seed.charAt(Math.floor(Math.random() * maxPos));
  }
  return pre + rtn;
}
