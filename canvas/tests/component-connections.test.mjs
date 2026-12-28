import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

function setup(data = { files: [], components: {} }, apiSet, listen) {
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [resolve(projectRoot, 'canvas/global/sandbox/index.ts'), () => ({ registerSandbox() {} })],
  ]))
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  load(resolve(projectRoot, 'canvas/extensions/load/index.ts')).default({ data, apiSet, listen })
  return { registry, data, load }
}
const edge = (a, out, b, input) => ({ from: { comId: a, pinId: out }, to: { comId: b, pinId: input } })

test('完整端点数据在组件级连接及存档往返中保留', () => {
  const { registry, data } = setup()
  const connection = {
    from: { comId: 'a', metadata: { name: 'source' } },
    to: { comId: 'b', custom: ['target'] },
  }
  registry.createConnection(connection)
  registry.createConnection(edge('a', 'other', 'b', 'other'))
  assert.deepEqual(registry.getConnectedInputs('a'), [connection.to])
  assert.deepEqual(registry.getConnectedOutputs('b'), [connection.from])
  registry.setComponentDataSource(JSON.parse(JSON.stringify(data)))
  assert.deepEqual(registry.getConnectedInputs('a'), [connection.to])
  assert.deepEqual(registry.getConnectedOutputs('b'), [connection.from])
  registry.deleteConnection({ from: { comId: 'a' }, to: { comId: 'b' } })
  assert.deepEqual(registry.getConnectedInputs('a'), [])
  assert.deepEqual(registry.getConnectedOutputs('b'), [])
})

test('旧端口索引迁移保留两端的扩展字段', () => {
  const from = { comId: 'a', pinId: 'out', custom: 'source' }
  const to = { comId: 'b', pinId: 'in', custom: 'target' }
  const { registry, data } = setup({
    files: [],
    components: {
      a: { inputs: {}, outputs: { out: [to] } },
      b: { inputs: { in: [from] }, outputs: {} },
    },
  })
  assert.deepEqual(data.components.a.outputs, [to])
  assert.deepEqual(data.components.b.inputs, [from])
  assert.deepEqual(registry.getConnectedOutputs('b'), [from])
})

test('旧存档文件迁移到节点本身，节点数据引用及连接保留', () => {
  const ownData = { title: 'saved', files: [], _errors: [] }
  const { registry, data } = setup({
    files: [{ fileName: 'page/canvas.yaml', source: encodeURIComponent('id: canvas-a') }],
    componentCanvasIds: { a: 'canvas-a' }, componentDataSources: { a: ownData },
  })
  registry.ensureComponentCanvas('a', 'app.prototype', ownData)
  assert.equal(data.components.a.canvasId, 'canvas-a')
  assert.equal('componentCanvasIds' in data, false)
  assert.equal('componentDataSources' in data, false)
  assert.equal('files' in data, false)
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  ownData.files.push({ fileName: 'page/index.tsx', source: 'source' })
  assert.equal(registry.getSourceFiles().length, 2)
  assert.deepEqual(data.unassignedFiles, [])
  assert.deepEqual(data.components.a.outputs, [{ comId: 'b', pinId: 'in' }])
  assert.equal(JSON.parse(JSON.stringify(ownData)).files.length, 2)
})

test('扩展创建和删除双向连接，去重、分支、多来源、自连接和重复删除', () => {
  const { registry, data, load } = setup()
  const create = load(resolve(projectRoot, 'canvas/extensions/connectionCreate/index.ts')).default
  const remove = load(resolve(projectRoot, 'canvas/extensions/connectionDelete/index.ts')).default
  const ab = edge('a', 'out', 'b', 'in')
  assert.equal(create(ab), true)
  create(ab)
  create(edge('a', 'out', 'c', 'in'))
  create(edge('c', 'out', 'b', 'in'))
  create(edge('a', 'loop', 'a', 'loop'))
  ab.to.comId = 'changed'
  assert.equal(registry.getConnectedInputs('a').length, 3)
  assert.equal(registry.getConnectedOutputs('b').length, 2)
  registry.getConnectedInputs('a')[0].comId = 'changed'
  assert.equal(registry.getConnectedInputs('a')[0].comId, 'b')
  assert.equal(remove(edge('a', 'out', 'b', 'in')), true)
  remove(edge('a', 'out', 'b', 'in'))
  assert.deepEqual(registry.getConnectedOutputs('b'), [{ comId: 'c', pinId: 'out' }])
  registry.deleteComponent('a')
  assert.equal(data.components.a, undefined)
  assert.deepEqual(registry.getConnectedOutputs('c'), [])
  assert.deepEqual(data.components.c.inputs, [])
  assert.equal(registry.getConnectedOutputs('b').length, 1)
})

test('存档往返重建双向连接，修复重复、悬空和过时的反向索引', () => {
  const { registry, data } = setup()
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  const restored = JSON.parse(JSON.stringify(data))
  restored.components.a.outputs.push({ comId: 'b', pinId: 'in' }, { comId: 'missing', pinId: 'in' })
  restored.components.b.inputs.push({ comId: 'missing', pinId: 'out' })
  registry.setComponentDataSource(restored)
  assert.deepEqual(restored.components.a.outputs, [{ comId: 'b', pinId: 'in' }])
  assert.deepEqual(restored.components.b.inputs, [{ comId: 'a', pinId: 'out' }])
})

test('清单删除同时清除其他组件上的连接，nodeCreate 同步初始化保留数据', () => {
  let registry
  const ownData = { initialized: true, files: [], _errors: [] }
  const result = setup({ unassignedFiles: [], components: {} }, {
    nodeCreate(slot) {
      assert.deepEqual(Object.keys(slot).sort(), ['comNS', 'title', 'type'])
      registry.ensureComponentCanvas('a', 'app.prototype', ownData)
      return { comId: 'a' }
    },
    nodeDelete({ comId }) { registry.deleteComponent(comId) },
  })
  registry = result.registry
  result.data.unassignedFiles.push({ fileName: 'page/canvas.yaml', source: encodeURIComponent('id: canvas-a\ntype: app.prototype') })
  registry.selectManifests()
  registry.createManifestComponents()
  assert.equal(ownData.initialized, true)
  assert.deepEqual(ownData.files.map(file => file.fileName), ['page/canvas.yaml'])
  assert.deepEqual(result.data.unassignedFiles, [])
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  const before = registry.snapshotManifests()
  ownData.files.length = 0
  registry.reconcileDeletedManifests(before)
  assert.equal(result.data.components.a, undefined)
  assert.deepEqual(result.data.components.b.inputs, [])
})

test('延迟注册组件时，文件仍可展示并在注册后转移', () => {
  const { registry, data } = setup({ unassignedFiles: [], components: {} }, {
    nodeCreate() { return { comId: 'a' } },
  })
  data.unassignedFiles.push({ fileName: 'page/canvas.yaml', source: encodeURIComponent('id: canvas-a\ntype: app.prototype') })
  registry.selectManifests()
  registry.createManifestComponents()
  assert.equal(registry.getSourceFiles().length, 1)
  const ownData = { saved: true, files: [], _errors: [] }
  registry.ensureComponentCanvas('a', 'app.prototype', ownData)
  assert.equal(ownData.saved, true)
  assert.equal(ownData.files.length, 1)
  assert.deepEqual(data.unassignedFiles, [])
  assert.equal(registry.getCanvasIdByComponentId('a'), 'canvas-a')
})

test('手动添加节点直接初始化自身清单，根目录文件保持无归属', () => {
  const { registry, data } = setup()
  const ownData = { files: [], _errors: [] }
  registry.ensureComponentCanvas('a', 'app.prototype', ownData)
  assert.equal(registry.getCanvasIdByComponentId('a'), 'a')
  assert.equal(ownData.files[0].fileName, 'untitled-a/canvas.yaml')
  data.unassignedFiles.push({ fileName: 'untitled-a', source: 'root' })
  registry.reconcileFileOwnership()
  assert.equal(data.unassignedFiles.length, 1)
  assert.equal(ownData.files.length, 1)
})


test('slotDelete 监听清除组件、连接及所属文件，并通知源代码面板刷新', () => {
  let emit
  const { registry, data } = setup(undefined, undefined, listener => { emit = listener })
  const removed = { files: [], _errors: [] }
  const retained = { files: [], _errors: [] }
  registry.ensureComponentCanvas('a', 'app.prototype', removed)
  registry.ensureComponentCanvas('b', 'app.prototype', retained)
  registry.setComponentContext('a', {})
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  data.unassignedFiles.push(
    { fileName: 'duplicate/canvas.yaml', source: encodeURIComponent('id: a') },
    { fileName: 'duplicate/index.tsx', source: 'removed' },
    { fileName: 'README.md', source: 'retained' },
  )
  const snapshots = []
  const unsubscribe = registry.onSourceFilesChange(() => {
    snapshots.push(registry.getSourceFiles().map(file => file.fileName))
  })
  emit('slotDelete', { comId: 'a' })
  assert.equal(data.components.a, undefined)
  assert.deepEqual(data.components.b.inputs, [])
  assert.equal(registry.getComponentContext('a'), undefined)
  assert.deepEqual(snapshots, [['untitled-b/canvas.yaml', 'README.md']])
  assert.deepEqual(data.unassignedFiles.map(file => file.fileName), ['README.md'])
  emit('slotDelete', { comId: 'a' })
  assert.equal(snapshots.length, 1)
  unsubscribe()
  emit('slotDelete', { comId: 'b' })
  assert.equal(snapshots.length, 1)
})

test('undo 复用宿主缓存 editors 对应的 context，恢复节点数据和聚合状态', async () => {
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('src/mix/context/next.ts'), () => ({ Context: class {
      component = null
      events = { on() {} }
    } })],
    [source('src/mix/editors/index.tsx'), () => ({
      createContextEditors: context => (props, actions) => {
        context.component = { params: props, actions }
        return { getContext: () => context }
      },
    })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const getEditors = load(source('canvas/basic/editors/index.ts')).default
  const getBasicContext = load(source('canvas/basic/context.ts')).getBasicContext
  const deleteSlot = load(source('canvas/extensions/deleteSlot/index.ts')).default
  const env = { slot: { type: 'app.prototype' } }
  const props = { id: 'a', env, data: { files: [], _errors: [] } }
  const actions = { notifyChanged() {} }
  const editors = getEditors(props, actions)['[data-docs-type="web-page"]']
  const original = editors.getContext()
  assert.equal(getBasicContext(props), original)
  const restoredData = JSON.parse(JSON.stringify(props.data))
  const snapshots = []
  registry.onSourceFilesChange(() => snapshots.push(registry.getSourceFiles()))
  const cancelOldDirectory = registry.onDirectoryChange('a', () => assert.fail('deleted directory listener'))

  deleteSlot({ comId: 'a' })
  deleteSlot({ comId: 'a' })
  assert.deepEqual(registry.getComponentContexts(), [])
  assert.deepEqual(registry.getSourceFiles(), [])
  assert.equal(snapshots.length, 1)

  const restored = getBasicContext({ ...props, data: restoredData })
  assert.equal(restored, original)
  assert.equal(restored.component.actions, actions)
  assert.equal(restored.component.params.data, restoredData)
  assert.notEqual(props.data, restoredData)
  assert.deepEqual(registry.getComponentContexts(), [['a', original]])
  assert.deepEqual(registry.getSourceFiles(), restoredData.files)
  let directoryChanges = 0
  const cancelDirectory = registry.onDirectoryChange('a', () => directoryChanges++)
  cancelOldDirectory()
  registry.notifyDirectoryChange('a')
  assert.equal(directoryChanges, 1)
  cancelDirectory()
  await Promise.resolve()
  assert.equal(snapshots.length, 2)

  deleteSlot({ comId: 'a' })
  assert.equal(getBasicContext({ ...props, data: restoredData }), original)
  deleteSlot({ comId: 'a' })
  registry.setLoadParams({ data: { unassignedFiles: [], components: {} } })
  assert.notEqual(getBasicContext({ ...props, data: restoredData }), original)
})
