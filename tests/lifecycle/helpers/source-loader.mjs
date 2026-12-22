import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve, extname } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const projectRoot = fileURLToPath(new URL('../../../', import.meta.url))
const nativeRequire = createRequire(import.meta.url)
const compiled = new Map()

// 只转译模块语法和类型，不裁剪生产实现、不替换 JSX 或 React hooks。
// 每个项目独立缓存模块，避免 Context 单例、依赖图和诊断跨用例污染。
export function createSourceLoader(overrides) {
  const modules = new Map()
  function load(filename) {
    filename = resolve(filename)
    if (overrides.has(filename)) {
      const exports = overrides.get(filename)()
      if ('default' in exports) exports.__esModule = true
      return exports
    }
    if (extname(filename) === ".md") return { default: readFileSync(filename, "utf8"), __esModule: true }
    if (modules.has(filename)) return modules.get(filename).exports
    if (!compiled.has(filename)) {
      compiled.set(filename, ts.transpileModule(readFileSync(filename, 'utf8'), {
        fileName: filename,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.React, esModuleInterop: true,
        },
      }).outputText)
    }
    const module = { exports: {} }
    modules.set(filename, module)
    const require = specifier => {
      if (!specifier.startsWith('.')) return nativeRequire(specifier)
      const target = resolve(dirname(filename), specifier)
      const candidate = [target, ...['.ts', '.tsx', '.js', '/index.ts', '/index.tsx'].map(s => target + s)]
        .find(path => overrides.has(path) || (extname(path) && existsSync(path)))
      if (!candidate) throw new Error(`测试模块无法解析：${specifier}，来源：${filename}`)
      return load(candidate)
    }
    new Function('require', 'module', 'exports', compiled.get(filename))(require, module, module.exports)
    return module.exports
  }
  return load
}
