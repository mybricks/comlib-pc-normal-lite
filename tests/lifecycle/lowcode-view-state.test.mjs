import { createLifecycle } from './helpers/harness.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

function loadGlobal(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  // 全局面板初始化不应加载组件 context 或 i18n。
  const overrides = new Map(['src/mix/context/next.ts', 'src/helpers/i18n/common/index.ts'].map(name => [
    resolve(projectRoot, name), () => { throw new Error(`Unexpected runtime dependency: ${name}`) },
  ]))
  const load = createSourceLoader(overrides)
  return { context: load(resolve(projectRoot, 'src/mix/global-context.ts')).default, load }
}

test('全局面板：调试切换控制台，恢复所选面板，清理日志并重置编号', t => {
  const { context } = loadGlobal(t)
  const state = context.lowcodeViewState
  const changes = []
  const logs = []
  const off = context.lowcodeViewStateEvents.on('change', value => changes.push(value.bottomTab), false)
  context.logEvents.on('log', log => logs.push(log), false)
  assert.equal(state.bottomTab, 'version')
  context.setBottomTab('source')
  context.setDebugging(true, 'Start Debugging')
  assert.equal(state.isDebugging, true)
  assert.equal(state.bottomTab, 'console')
  assert.equal(state.bottomTabBeforeDebug, 'source')
  assert.deepEqual(state.logs[0].data, ['Start Debugging'])
  const meta = { bindings: { source: 'page-A' } }
  context.pushLog('error', ['failed'], meta)
  assert.equal(state.logs[1].id, '1')
  assert.equal(state.logs[1].meta, meta)
  assert.equal(logs[0], state.logs[1])
  context.setBottomTab('console')
  assert.equal(state.bottomTabBeforeDebug, 'source')
  context.setDebugging(false, 'Start Debugging')
  assert.equal(state.bottomTab, 'source')
  assert.equal(state.isDebugging, false)
  assert.deepEqual(state.logs, [])
  assert.equal(state.logIdCounter, 0)
  context.setDebugging(true, '开始调试')
  context.setBottomTab('task')
  context.setBottomTab('console')
  context.setDebugging(false, '开始调试')
  assert.equal(state.bottomTab, 'task')
  context.pushLog('info', ['first'])
  assert.equal(state.logs[0].id, '1')
  context.clearLogs()
  assert.equal(state.isDebugging, false)
  assert.equal(state.bottomTab, 'task')
  assert.deepEqual(state.logs, [])
  context.pushLog('warn', ['after clear'])
  assert.equal(state.logs[0].id, '1')
  assert.ok(changes.length > 10)
  const count = changes.length
  off()
  context.setBottomTab('domain')
  assert.equal(changes.length, count)
})

test('全局面板：ready 支持晚订阅，版本通知保留原记录且可取消订阅', t => {
  const { context, load } = loadGlobal(t)
  context.events.emit('lowcodeViewReady', true)
  let ready = false
  const stopReady = context.events.on('lowcodeViewReady', value => { ready = value })
  assert.equal(ready, true)
  stopReady()
  const records = []
  const stop = context.versionStateEvents.on('change', value => records.push(value), false)
  const record = { id: 'v1', label: 'V1', type: 'manual', createdAt: 1 }
  context.notifyVersionsChange(record)
  assert.equal(records[0], record)
  stop()
  context.notifyVersionsChange({ ...record, id: 'v2' })
  assert.equal(records.length, 1)
  // 再次加载仍是同一个应用面板状态。
  assert.equal(load(resolve(projectRoot, 'src/mix/global-context.ts')).default.lowcodeViewState, context.lowcodeViewState)
})

test('组件调试事件和手动版本保存桥接到同一全局面板', async t => {
  const h = await createLifecycle(t)
  const global = h.globalContext
  global.setBottomTab('source')
  h.context.component.events.emit('debugTarget', { type: 'page' })
  assert.equal(global.lowcodeViewState.isDebugging, true)
  assert.equal(global.lowcodeViewState.bottomTab, 'console')
  assert.equal(global.lowcodeViewState.logs[0].id, 'start')
  h.context.component.events.emit('debugTarget', null)
  assert.equal(global.lowcodeViewState.isDebugging, false)
  assert.equal(global.lowcodeViewState.bottomTab, 'source')
  const records = []
  global.versionStateEvents.on('change', record => records.push(record), false)
  const pending = []
  global.history = {}
  global.version = { total: 2, addPromiseTask: task => pending.push(task) }
  const record = h.context.saveVisualEditVersion(['App.tsx'], 'manual')
  assert.equal(record.label, 'V2')
  assert.equal(global.version.total, 3)
  assert.equal(records[0].id, record.id)
  assert.equal(pending.length, 1)
})

test('聚合 context 保存手动版本时使用全部源码，不读取占位 component data', async t => {
  const h = await createLifecycle(t)
  const files = [
    { fileName: 'home/index.tsx', source: encodeURIComponent('首页') },
    { fileName: 'about/index.tsx', source: encodeURIComponent('关于') },
  ]
  h.context.getSourceFiles = () => files
  const pending = [], snapshots = [], syncs = []
  h.globalContext.history = {
    async addVersion(record, snapshot) { snapshots.push(snapshot) },
    async updateVersion() {},
  }
  h.globalContext.version = { total: 0, addPromiseTask: task => pending.push(task) }
  h.globalContext.syncManualFilesToRemoteFs = async (names, snapshot) => {
    syncs.push(snapshot)
    return true
  }
  await h.context.saveManualVersion(['home/index.tsx'])
  assert.equal(syncs[0], files)
  await pending[0]()
  assert.deepEqual(snapshots[0], [
    { path: 'home/index.tsx', content: '首页' },
    { path: 'about/index.tsx', content: '关于' },
  ])
})
