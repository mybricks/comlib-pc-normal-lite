type RuntimeFile = {
  fileName: string
  source?: string
  compiled?: string
  [key: string]: any
}

/** 无 key 的调用沿用原有 data；有 key 的调用持久化独立状态。 */
export function getRuntimeState(data: any, runtimeKey?: string) {
  if (runtimeKey === undefined) return data
  if (!runtimeKey.trim()) throw new Error('runtimeKey 不能为空')
  data.runtimes ??= {}
  if (!Object.prototype.hasOwnProperty.call(data.runtimes, runtimeKey)) {
    Object.defineProperty(data.runtimes, runtimeKey, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: {
        _canvas: {},
        _errors: [],
        _activeDebugEnv: 'prod',
        ...(data.gui_card ? { gui_card: JSON.parse(JSON.stringify(data.gui_card)) } : {}),
        ...(data.themes ? { themes: JSON.parse(JSON.stringify(data.themes)) } : {}),
        ...(data._themesModified ? { _themesModified: true } : {}),
      },
    })
  }
  const state = data.runtimes[runtimeKey]
  state._canvas ??= {}
  state._errors ??= []
  return state
}

/** files 始终读取节点文件系统，实例状态中不重复保存文件。 */
export function createRuntimeData(data: any, runtimeKey: string | undefined, getFiles: () => RuntimeFile[]) {
  const state = getRuntimeState(data, runtimeKey)
  if (runtimeKey === undefined) return state
  return new Proxy(state, {
    get(target, key, receiver) {
      return key === 'files' ? getFiles() : Reflect.get(target, key, receiver)
    },
    set(target, key, value, receiver) {
      if (key === 'files') throw new Error('RuntimeCard 文件由节点统一管理')
      return Reflect.set(target, key, value, receiver)
    },
  })
}

const extensions = ['.jsx', '.tsx', '.js', '.ts']

function resolveRelativePath(filename: string, specifier: string) {
  const segments = filename.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue
    if (part === '..' && segments.length && segments[segments.length - 1] !== '..') segments.pop()
    else segments.push(part)
  }
  return segments.join('/')
}

function getDependencies(file: RuntimeFile): string[] {
  // 编译失败时仍能从最新源码读取引用。
  const encoded = file.source || file.compiled || ''
  let source = encoded
  try { source = decodeURIComponent(encoded) } catch {}
  const dependencies = new Set<string>()
  const imports = /(?:\bfrom\s+|\bimport\s+|\b(?:require|import)\s*\(\s*|@import\s*(?:\([^)]*\)\s*)?)["']([^"']+)["']/g
  for (const match of source.matchAll(imports)) {
    if (match[1].startsWith('.') || (file.fileName.endsWith('.less') && !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(match[1]))) {
      dependencies.add(match[1])
    }
  }
  return Array.from(dependencies)
}

/** 从入口和额外根文件遍历静态相对引用，动态读取的资源可通过 fileNames 指定。 */
export function selectRuntimeFiles(files: RuntimeFile[], entryFile: string, fileNames: readonly string[] = []) {
  const fileMap = new Map(files.map(file => [file.fileName, file]))
  const selected = new Set<string>()
  const visit = (path: string, lessImport = false) => {
    const normalized = path.replace(/^\.\//, '').replace(/^\//, '')
    const candidates = lessImport ? ['.less'] : extensions
    const resolved = [normalized, ...candidates.flatMap(ext => [normalized + ext, normalized + '/index' + ext])]
      .find(candidate => fileMap.has(candidate))
    if (!resolved || selected.has(resolved)) return
    selected.add(resolved)
    const file = fileMap.get(resolved)!
    if (resolved.endsWith('.less') && Array.isArray(file.lessDependencies)) {
      // 编译器记录真实的源码依赖，包含无后缀和变量插值的导入。
      file.lessDependencies.forEach(path => visit(path, true))
    } else {
      for (const specifier of getDependencies(file)) {
        visit(resolveRelativePath(resolved, specifier), resolved.endsWith('.less'))
      }
    }
  }
  visit(entryFile)
  fileNames.forEach(path => visit(path))
  return files.filter(file => selected.has(file.fileName))
}
