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
  const taskCalls = []
  mock('../editors/tasks-host', {
    editorTasksStore: {},
    createEditorTasksHost: () => { taskCalls.push('host'); return {} },
  })
  mock('../tasks/refer', { registerTaskReferResolver: () => taskCalls.push('refer') })
  mock('../tasks/verify-block', { createTasksManager: () => { taskCalls.push('manager'); return {} } })
  mock('../context/config', { default: { getFrontendMode: () => 'default' } })
  mock('../context/next', { Version: class {
    constructor(total) { this.total = total }
    addPromiseTask(task) { return task() }
  } })
  const shared = { agentId: 'canvas', events: { emit() {} }, notifyVersionsChange() {} }
  mock('../global-context', { default: shared })
  mock('./logger', { sandboxLogger: { log() {} } })
  mock('./agent-turn-lifecycle', { agentTurnLifecycle: { onStart() {}, onComplete() {} } })
  const commands = []
  mock('../editors/undoRedo', { undoRedoManager: { record: command => commands.push(command) } })
  mock('../understand-any', { createUnderstandAnyUI: (_id, _sandbox, subscribe) => ({ subscribe }) })
  // Use the actual task document parser as well.
  overrides.delete(resolve(dirname(filename), '../tasks/notify'))
  const registrations = []
  const versions = []
  const history = {
    listVersions: async () => ({ list: [{ id: 'previous', label: 'V2' }] }),
    addVersion: async (record, files) => versions.push({ record, files }),
  }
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
        getDesigner() { return this.designer ??= {} },
        refreshDesigner(id) { calls.push(['refreshDesigner', id]) },
        getCanvasList: () => [], notifyGraphDocuments() { calls.push(['graph']) },
        getSourceFiles() { return this.component.params.data.files },
        getSourceSnapshot() { return new Map(this.getSourceFiles().map(file => [file.fileName, file.source ?? ''])) },
        getTaskFileContent() { return null },
        setTasksContent(content) { calls.push(['tasks', content]) }, notifyUserTaskInfo() {},
      }
    }
    const load = createSourceLoader(overrides)
    const { createContextSandbox } = load(filename)
    const a = makeContext('A'), b = makeContext('B')
    const first = createContextSandbox({ context: a }), second = createContextSandbox({ context: b })
    const pending = first.registerSandbox('same')
    assert.equal(registrations.length, 1)
    await Promise.all([pending, first.registerSandbox('same'), second.registerSandbox('same')])
    assert.equal(registrations.length, 2)
    assert.equal(registrations[0].designer, a.getDesigner())
    assert.deepEqual(a.calls.filter(call => call[0] === 'refreshDesigner'), [['refreshDesigner', 'same']])
    assert.ok(registrations[0].tasksManager)
    assert.deepEqual(taskCalls, ['refer', 'host', 'manager', 'refer', 'host', 'manager'])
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

    // 聚合宿主没有 component.params.data，且每次返回新文件数组。
    // beforeTurn/afterTurn 的快照比较与任务版本关联仍应完整工作。
    let sourceFiles = [
      { fileName: 'a/App.tsx', source: encodeURIComponent('A') },
      { fileName: 'b/App.tsx', source: encodeURIComponent('B') },
    ]
    let taskContent = null
    const taskVersions = []
    const scope = {
      ...makeContext('unused'),
      getSourceFiles: () => sourceFiles.map(file => ({ ...file })),
      getSourceSnapshot() { return new Map(this.getSourceFiles().map(file => [file.fileName, file.source])) },
      getTaskFileContent: () => taskContent,
      setTaskVersionIds: (...args) => taskVersions.push(args),
      visualEditSession: { takePendingVisualAICommit: () => null },
      updateSourceFiles(files, options) {
        assert.equal(options.origin, 'test')
        for (const file of files) {
          sourceFiles = sourceFiles.filter(current => current.fileName !== file.fileName)
          if (file.language !== 'delete') sourceFiles.push({ fileName: file.fileName, source: encodeURIComponent(file.content) })
        }
      },
      updateFile({ fileName, content, type }) {
        sourceFiles = sourceFiles.filter(file => file.fileName !== fileName)
        if (type !== 'delete') sourceFiles.push({ fileName, source: encodeURIComponent(content) })
      },
      saveManualVersion() {},
    }
    scope.component.params = {}
    scope.component.actions.lock = () => () => {}
    scope.component.actions.unlock = () => {}
    const aggregated = createContextSandbox({ context: scope })
    await aggregated.registerSandbox('canvas')
    const registration = registrations.at(-1)
    await registration.hooks.beforeTurn()
    await registration.agentSandbox.files.writeFiles([{ path: 'b/App.tsx', content: 'B changed' }], { origin: 'test' })
    await registration.agentSandbox.files.removeFiles(['a/App.tsx'], { origin: 'test' })
    taskContent = '# 任务列表\n\n## T-001 新任务\n- **状态**：待验证\n'
    await registration.hooks.afterTurn({ id: 'turn' })
    assert.deepEqual(taskVersions, [[['T-001'], 'previous']])
    assert.equal(versions.length, 1)
    assert.deepEqual(versions[0].files, [{ path: 'b/App.tsx', content: 'B changed' }])
    assert.equal(commands.length, 1)
    commands[0].undo()
    assert.deepEqual(new Map(sourceFiles.map(file => [file.fileName, file.source])), new Map([
      ['a/App.tsx', encodeURIComponent('A')], ['b/App.tsx', encodeURIComponent('B')],
    ]))
    commands[0].execute()
    assert.deepEqual(sourceFiles, [{ fileName: 'b/App.tsx', source: encodeURIComponent('B changed') }])
    // 无源码变更的轮次不新增版本。
    await registration.hooks.beforeTurn()
    await registration.hooks.afterTurn({ id: 'unchanged' })
    assert.equal(versions.length, 1)

    const taskCallsBeforeDisable = [...taskCalls]
    const withoutTasks = { ...scope }
    for (const name of ['getTaskFileContent', 'setTaskVersionIds', 'setTasksContent', 'notifyUserTaskInfo']) {
      Object.defineProperty(withoutTasks, name, {
        get() { throw new Error(`关闭任务时不得读取 ${name}`) },
      })
    }
    const disabled = createContextSandbox({ context: withoutTasks, tasksEnabled: false })
    await disabled.registerSandbox('without-tasks')
    const disabledRegistration = registrations.at(-1)
    assert.equal('tasksManager' in disabledRegistration, false)
    await disabledRegistration.hooks.beforeTurn()
    await disabledRegistration.agentSandbox.files.writeFiles([
      { path: 'b/App.tsx', content: 'tasks disabled' },
      { path: 'temporary.txt', content: '' },
    ], { origin: 'test' })
    await disabledRegistration.agentSandbox.files.removeFiles(['temporary.txt'], { origin: 'test' })
    await disabledRegistration.hooks.afterTurn({ id: 'disabled' })
    assert.equal(versions.length, 2)
    assert.deepEqual(versions[1].files, [{ path: 'b/App.tsx', content: 'tasks disabled' }])
    assert.deepEqual(taskCalls, taskCallsBeforeDisable)
    assert.deepEqual(taskVersions, [[['T-001'], 'previous']])

  } finally {
    globalThis.window = oldWindow
  }
})
