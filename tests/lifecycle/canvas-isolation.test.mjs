import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createLifecycle } from './helpers/harness.mjs'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

test('Canvas 全局只注册一次，按 comId 初始化、编译、读写、删除及恢复版本', async t => {
  const harness = await createLifecycle(t)
  const overrides = new Map([
    [resolve(projectRoot, 'src/mix/context/index.ts'), () => ({
      Context: harness.context.constructor,
      Version: class { constructor(total) { this.total = total; this.list = [] } },
    })],
    [resolve(projectRoot, 'src/mix/agent/page-analysis.ts'), () => ({ createBabelPageAnalysis: () => ({}) })],
  ])
  const load = createSourceLoader(overrides)
  const sandbox = load(resolve(projectRoot, 'canvas/global/sandbox/index.ts'))
  const { createComponentContext, setComponentActions } = load(resolve(projectRoot, 'canvas/mix/context/index.ts'))
  let registered = 0, adapter
  const versions = []
  window._sandbox_ = {
    config: { componentRuntime: {} },
    helpers: { createFileCommands: () => ({}) },
    connectToAI(id, options) {
      registered++
      assert.equal(id, 'canvas')
      adapter = options
      return { history: {
        async listVersions() { return { list: [] } },
        async addVersion(record, files) { versions.push({ record, files }) },
        async updateVersion(id, update) { Object.assign(versions.find(v => v.record.id === id).record, update) },
        async getVersionFiles(id) { return versions.find(v => v.record.id === id)?.files },
      } }
    },
  }
  const data = { files: [
    { fileName: 'a/App.tsx', source: encodeURIComponent('export default () => <div>A</div>') },
    { fileName: 'ab/App.tsx', source: encodeURIComponent('export default () => <div>B</div>') },
  ] }
  const first = sandbox.registerSandbox(data)
  assert.equal(first, sandbox.registerSandbox(data))
  await first
  assert.equal(registered, 1)
  assert.equal(versions.length, 1)
  const loaded = () => {}
  setComponentActions({ id: 'a' }, { loaded })
  const a = createComponentContext({ id: 'a', data: {}, actions: {} })
  const b = createComponentContext({ id: 'ab', data: {}, actions: {} })
  assert.equal(a.component.actions.loaded, loaded)
  assert.equal(harness.context.component.params.data.files.length, 0)
  assert.notEqual(a.component.events, b.component.events)
  assert.deepEqual(a.component.params.data.files.map(f => f.fileName), ['App.tsx'])
  assert.match(decodeURIComponent(a.component.params.data.files[0].compiled), /A/)
  const loading = []
  const connect = (id, context) => sandbox.registerComponent(id, {
    writeFile: (fileName, content, options) => context.updateFile({ fileName, content }, options),
    deleteFile: (fileName, options) => context.updateFile({ fileName, type: 'delete' }, options),
    getProject: () => ({}), setLoading: value => loading.push([id, value]),
  })
  const dispose = connect('a', a)
  connect('ab', b)
  await adapter.hooks.beforeTurn()
  await adapter.agentSandbox.files.writeFiles([{ path: 'a/App.tsx', content: 'export default () => <div>Changed</div>' }])
  assert.match(decodeURIComponent(data.files.find(f => f.fileName === 'a/App.tsx').source), /Changed/)
  assert.match(decodeURIComponent(b.component.params.data.files[0].source), /B/)
  await adapter.agentSandbox.files.writeFiles([{ path: 'later/App.tsx', content: 'export default () => <div>Later</div>' }])
  const later = createComponentContext({ id: 'later', data: {} })
  assert.match(decodeURIComponent(later.component.params.data.files[0].compiled), /Later/)
  await assert.rejects(sandbox.updateFiles([{ path: 'a/../ab/App.tsx', content: '' }]), /无效/)
  await adapter.hooks.afterTurn({ id: 'turn-1' })
  assert.equal(versions.length, 2)
  assert.equal(versions[1].record.label, 'V1')
  await adapter.hooks.afterTurnSummary({ id: 'turn-1' }, 'Changed A')
  assert.equal(versions[1].record.summary, 'Changed A')
  await adapter.hooks.afterTurn({ id: 'unchanged' })
  assert.equal(versions.length, 2)
  assert.deepEqual(loading.slice(-2), [['a', false], ['ab', false]])
  await sandbox.deleteFiles(['a/App.tsx'])
  assert.equal(a.component.params.data.files.length, 0)
  assert.equal(b.component.params.data.files.length, 1)
  await window._sandbox_.helpers.rollback(versions[0].record.id)
  assert.match(decodeURIComponent(a.component.params.data.files[0].source), /A/)
  assert.equal(data.files.some(f => f.fileName.startsWith('later/')), false)
  dispose()
  await sandbox.updateFiles([{ path: 'a/new.ts', content: 'export default 123' }])
  assert.equal(a.component.params.data.files.some(f => f.fileName === 'new.ts'), false)
  const remounted = createComponentContext({ id: 'a', data: {} })
  assert.equal(remounted.component.params.data.files.some(f => f.fileName === 'new.ts'), true)
})
