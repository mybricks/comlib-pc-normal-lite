import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'
import { projectRoot } from './helpers/source-loader.mjs'

test('Context 的运行时依赖不能回到自身，避免 ESM 默认导出初始化前被读取', () => {
  const entry = resolve(projectRoot, 'src/mix/context/next.ts')
  const visited = new Set()

  function visit(filename, chain) {
    assert.ok(filename !== entry || chain.length === 0,
      `Context 循环依赖：${[...chain, filename].join(' -> ')}`)
    if (visited.has(filename)) return
    visited.add(filename)
    // 转译后再读取 import，排除仅用于类型的依赖。
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    })
    const ast = ts.createSourceFile(filename, outputText, ts.ScriptTarget.Latest, true)
    for (const statement of ast.statements) {
      if (!statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const specifier = statement.moduleSpecifier.text
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) continue
      const base = specifier.startsWith('@/')
        ? resolve(projectRoot, 'src', specifier.slice(2))
        : resolve(dirname(filename), specifier)
      const dependency = ['', '.ts', '.tsx', '.js', '/index.ts', '/index.tsx']
        .map(extension => base + extension)
        .find(candidate => existsSync(candidate) && statSync(candidate).isFile())
      if (dependency && /\.[jt]sx?$/.test(dependency)) visit(dependency, [...chain, filename])
    }
  }

  visit(entry, [])
})
