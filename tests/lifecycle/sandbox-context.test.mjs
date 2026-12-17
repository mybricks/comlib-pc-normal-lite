import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import ts from 'typescript'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

test('sandbox 注入：同 ID 注册隔离、文件动态读取、订阅和 chips 绑定宿主，保留单实例入口', async () => {
  const filename = resolve(projectRoot, 'src/mix/sandbox/create-context-sandbox.ts')
  const ast = ts.createSourceFile(filename, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true)
  const overrides = new Map()
  const mock = (path, value) => overrides.set(resolve(dirname(filename), path), () => value)
  // 仅替换外部宿主和 UI；执行完整的生产注册、文件适配器、任务读取逻辑。
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) || node.importClause?.isTypeOnly) continue
    const specifier = node.moduleSpecifier.text
    if (['./create-designer-sandbox', './task-helpers'].includes(specifier)) continue
    const exports = {}
    if (node.importClause.name) exports.default = () => {}
    for (const binding of node.importClause.namedBindings?.elements ?? []) {
      exports[binding.propertyName?.text ?? binding.name.text] = () => {}
    }
    mock(specifier, exports)
  }
  mock('../context/config', { default: { getFrontendMode: () => 'default' } })
  mock('../context/next', { Version: class { constructor(total) { this.total = total } } })
  mock('../global-context', { default: { agentId: 'canvas', events: { emit() {} } } })
  mock('../understand-any', { createUnderstandAnyUI: (_id, _sandbox, subscribe) => ({ subscribe }) })
  // Use the actual task document parser as well.
  overrides.delete(resolve(dirname(filename), '../tasks/notify'))
  const registrations = []
  const history = { listVersions: async () => ({ list: [{ label: 'V2' }] }) }
  const oldWindow = globalThis.window
  globalThis.window = { _sandbox_: {
    config: {}, helpers: { createFileCommands: () => ({}) },
    connectToAI: (_id, options) => { registrations.push(options); return { history } },
  } }
  try {
    const makeContext = content => {
      const calls = []
      return {
        calls, component: { params: { data: { files: [{ fileName: 'a.ts', source: encodeURIComponent(content) }] } },
          actions: { promiseCancel: id => calls.push(['cancel', id]) },
          events: { on: name => { calls.push(['subscribe', name]); return () => calls.push(['unsubscribe', name]) } } },
        getCanvasList: () => [], notifyGraphDocuments() { calls.push(['graph']) },
        setTasksContent(content) { calls.push(['tasks', content]) }, notifyUserTaskInfo() {},
      }
    }
    const load = createSourceLoader(overrides)
    const { createContextSandbox } = load(filename)
    const a = makeContext('A'), b = makeContext('B')
    const first = createContextSandbox({ context: a }), second = createContextSandbox({ context: b })
    const pending = first.registerSandbox('same')
    await Promise.all([pending, first.registerSandbox('same'), second.registerSandbox('same')])
    assert.equal(registrations.length, 2)
    assert.equal((await registrations[0].agentSandbox.files.read('a.ts')).content, 'A')
    assert.equal((await registrations[1].agentSandbox.files.read('a.ts')).content, 'B')
    a.component.params.data.files[0].source = encodeURIComponent('updated')
    assert.equal((await registrations[0].agentSandbox.files.read('a.ts')).content, 'updated')
    registrations[0].chips['element-delete'].onRemove({ id: 'chip' })
    registrations[1].understandAnyUI.subscribe(() => {})()
    assert.ok(a.calls.some(call => call[0] === 'cancel'))
    assert.ok(!b.calls.some(call => call[0] === 'cancel'))
    assert.ok(b.calls.some(call => call[0] === 'unsubscribe'))
    mock('../context', { default: a })
    const legacy = load(resolve(dirname(filename), 'index.ts'))
    assert.equal(typeof legacy.createDesignerLoading, 'function')
    await legacy.registerSandbox('legacy')
    assert.equal(registrations.length, 3)
  } finally {
    globalThis.window = oldWindow
  }
})
