import test from 'node:test'
import assert from 'node:assert/strict'
import YAML from 'yaml'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

function setup(data = { unassignedFiles: [] }, apiSet, listen) {
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'src/utils/echarts-for-react.tsx'), () => ({ default: () => null })],
    [resolve(projectRoot, 'canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [resolve(projectRoot, 'canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [resolve(projectRoot, 'canvas/global/sandbox/index.ts'), () => ({ registerSandbox() {} })],
  ]))
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  load(resolve(projectRoot, 'canvas/extensions/load/index.ts')).default({ data, apiSet, listen })
  return { registry, data, load }
}
const edge = (a, out, b, input) => ({ from: { comId: a, pinId: out }, to: { comId: b, pinId: input } })

const manifest = (registry, id) => {
  const path = registry.getActiveManifestPath(id)
  const file = registry.getSourceFiles().find(file => file.fileName === path)
  return YAML.parse(decodeURIComponent(file.source))
}
const addNode = (registry, id) => {
  const data = { files: [], _errors: [] }
  registry.ensureComponentCanvas(id, 'app.prototype', data)
  return data
}

test('宿主事件写入双向清单，支持多连接、自连接及重复事件', () => {
  let emit
  const { registry, data } = setup(undefined, undefined, listener => { emit = listener })
  for (const id of ['a', 'b', 'c']) addNode(registry, id)
  const ab = edge('a', 'out', 'b', 'in')
  emit('connectionCreate', ab)
  emit('connectionCreate', ab)
  emit('connectionCreate', edge('a', 'out', 'c', 'in'))
  emit('connectionCreate', edge('c', 'out', 'b', 'in'))
  emit('connectionCreate', edge('a', 'loop', 'a', 'loop'))
  assert.deepEqual(manifest(registry, 'a').outputs, [{ canvasId: 'b' }, { canvasId: 'c' }, { canvasId: 'a' }])
  assert.deepEqual(manifest(registry, 'b').inputs, [{ canvasId: 'a' }, { canvasId: 'c' }])
  assert.deepEqual(registry.getConnectedInputs('a'), [{ comId: 'b' }, { comId: 'c' }, { comId: 'a' }])
  assert.equal('components' in data, false)
  emit('connectionDelete', ab)
  emit('connectionDelete', ab)
  assert.deepEqual(registry.getConnectedOutputs('b'), [{ comId: 'c' }])
  registry.deleteComponent('a')
  assert.deepEqual(manifest(registry, 'c').inputs, [])
})

test('宿主连接事件早于节点注册时，在节点清单就绪后补写', async () => {
  let emit
  const { registry } = setup(undefined, undefined, listener => { emit = listener })
  emit('connectionCreate', edge('a', 'out', 'b', 'in'))
  addNode(registry, 'a')
  addNode(registry, 'b')
  await Promise.resolve()
  assert.deepEqual(manifest(registry, 'a').outputs, [{ canvasId: 'b' }])
  assert.deepEqual(manifest(registry, 'b').inputs, [{ canvasId: 'a' }])
})

test('编辑任一端清单同步宿主及另一端，宿主回调不重复创建', () => {
  let emit, registry
  const calls = []
  const result = setup(undefined, {
    relationCreate(params) {
      calls.push(['create', params])
      emit('connectionCreate', { from: { comId: params.fromComId }, to: { comId: params.toComId } })
    },
    relationDelete(params) {
      calls.push(['delete', params])
      emit('connectionDelete', { from: { comId: params.fromComId }, to: { comId: params.toComId } })
    },
  }, listener => { emit = listener })
  registry = result.registry
  addNode(registry, 'a')
  addNode(registry, 'b')
  const { CanvasSourceFiles } = result.load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  router.updateFile({ fileName: 'untitled-a/canvas.yaml', content: 'id: a\noutputs:\n  - canvasId: b' })
  assert.deepEqual(manifest(registry, 'b').inputs, [{ canvasId: 'a' }])
  router.updateFile({ fileName: 'untitled-b/canvas.yaml', content: 'id: b\ninputs: []' })
  assert.deepEqual(manifest(registry, 'a').outputs, [])
  assert.deepEqual(calls, [
    ['create', { fromComId: 'a', toComId: 'b' }],
    ['delete', { fromComId: 'a', toComId: 'b' }],
  ])
})

test('同批创建两个清单并声明同一条连接，只调用一次宿主接口', () => {
  const calls = []
  let registry, serial = 0
  const result = setup(undefined, {
    nodeCreate() { return { comId: 'host-' + ++serial } },
    relationCreate(params) { calls.push(params) },
  })
  registry = result.registry
  const { CanvasSourceFiles } = result.load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  const update = router.updateSourceFiles([
    { fileName: 'a/canvas.yaml', language: 'write', content: 'id: a\ntype: app.prototype\noutputs:\n  - canvasId: b' },
    { fileName: 'b/canvas.yaml', language: 'write', content: 'id: b\ntype: app.prototype\ninputs:\n  - canvasId: a' },
  ])
  assert.equal(update.success, true)
  assert.deepEqual(calls, [{ fromComId: 'host-1', toComId: 'host-2' }])
  assert.deepEqual(manifest(registry, 'host-1').outputs, [{ canvasId: 'host-2' }])
  assert.deepEqual(manifest(registry, 'host-2').inputs, [{ canvasId: 'host-1' }])
})

test('先声明尚未创建的目标，目标清单创建后补齐连线', () => {
  const calls = []
  const { registry, load } = setup(undefined, {
    nodeCreate: () => ({ comId: 'b-host' }),
    relationCreate: params => calls.push(params),
  })
  addNode(registry, 'a')
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  router.updateFile({ fileName: 'untitled-a/canvas.yaml', content: 'id: a\noutputs:\n  - canvasId: b\n  - canvasId: b' })
  assert.deepEqual(calls, [])
  assert.deepEqual(manifest(registry, 'a').outputs, [{ canvasId: 'b' }])
  router.updateFile({ fileName: 'b/canvas.yaml', content: 'id: b\ntype: app.prototype' })
  assert.deepEqual(calls, [{ fromComId: 'a', toComId: 'b-host' }])
  assert.deepEqual(manifest(registry, 'b-host').inputs, [{ canvasId: 'a' }])
  assert.deepEqual(manifest(registry, 'a').outputs, [{ canvasId: 'b-host' }])
  assert.deepEqual(registry.getConnectedInputs('a'), [{ comId: 'b-host' }])
})

test('宿主创建连接失败时恢复清单，重复编辑可以重试', () => {
  let fail = true
  const { registry, load } = setup(undefined, {
    relationCreate() {
      if (fail) throw new Error('relation failed')
    },
  })
  addNode(registry, 'a')
  addNode(registry, 'b')
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  const update = { fileName: 'untitled-a/canvas.yaml', content: 'id: a\noutputs:\n  - canvasId: b' }
  assert.throws(() => router.updateFile(update), /relation failed/)
  assert.deepEqual(manifest(registry, 'a').outputs, [])
  assert.deepEqual(registry.getConnectedOutputs('b'), [])
  fail = false
  router.updateFile(update)
  assert.deepEqual(manifest(registry, 'b').inputs, [{ canvasId: 'a' }])
})

test('重新注册节点数据后从清单恢复查询', () => {
  const { registry, data } = setup()
  const a = addNode(registry, 'a')
  const b = addNode(registry, 'b')
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  registry.setComponentDataSource(JSON.parse(JSON.stringify(data)))
  registry.ensureComponentCanvas('a', 'app.prototype', JSON.parse(JSON.stringify(a)))
  registry.ensureComponentCanvas('b', 'app.prototype', JSON.parse(JSON.stringify(b)))
  assert.deepEqual(registry.getConnectedInputs('a'), [{ comId: 'b' }])
  assert.deepEqual(registry.getConnectedOutputs('b'), [{ comId: 'a' }])
})

test('清单删除同时清除其他组件上的连接，nodeCreate 同步初始化保留数据', () => {
  let registry
  const ownData = { initialized: true, files: [], _errors: [] }
  const result = setup({ unassignedFiles: [] }, {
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
  addNode(registry, 'b')
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  const before = registry.snapshotManifests()
  ownData.files.length = 0
  registry.reconcileDeletedManifests(before)
  assert.equal(registry.hasComponent('a'), false)
  assert.deepEqual(manifest(registry, 'b').inputs, [])
})

test('延迟注册组件时，文件仍可展示并在注册后转移', () => {
  const { registry, data } = setup({ unassignedFiles: [] }, {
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
  assert.equal(manifest(registry, 'a').id, 'a')
})

test('手动添加节点直接初始化自身清单，根目录文件保持无归属', () => {
  const { registry, data } = setup()
  const ownData = { files: [], _errors: [] }
  registry.ensureComponentCanvas('a', 'app.prototype', ownData)
  assert.equal(manifest(registry, 'a').id, 'a')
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
  assert.equal(registry.hasComponent('a'), false)
  assert.deepEqual(manifest(registry, 'b').inputs, [])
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
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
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
  let emit
  registry.setLoadParams({ data: { unassignedFiles: [] }, listen: listener => { emit = listener } })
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

  emit('slotDelete', { comId: 'a' })
  emit('slotDelete', { comId: 'a' })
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

  emit('slotDelete', { comId: 'a' })
  assert.equal(getBasicContext({ ...props, data: restoredData }), original)
  emit('slotDelete', { comId: 'a' })
  registry.setLoadParams({ data: { unassignedFiles: [] } })
  assert.notEqual(getBasicContext({ ...props, data: restoredData }), original)
})

test('创建后重复写入和重载时，清单复用宿主 ID', () => {
  let serial = 0
  const apiSet = { nodeCreate() { return { comId: 'host-' + ++serial } } }
  const { registry, data, load } = setup(undefined, apiSet)
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  router.updateFile({ fileName: 'page/canvas.yaml', content: 'id: temporary\ntype: app.prototype' })
  assert.equal(manifest(registry, 'host-1').id, 'host-1')
  registry.createManifestComponents()
  assert.equal(serial, 1)
  const originalData = addNode(registry, 'host-1')
  router.updateFile({ fileName: 'new/canvas.yaml', content: 'id: host-1\ntype: app.prototype' })
  assert.equal(serial, 1)
  const restored = JSON.parse(JSON.stringify(data))
  load(resolve(projectRoot, 'canvas/extensions/load/index.ts')).default({ data: restored, apiSet })
  assert.equal(serial, 1)
  const ownData = JSON.parse(JSON.stringify(originalData))
  registry.ensureComponentCanvas('host-1', 'app.prototype', ownData)
  assert.equal(ownData.files.length, 1)
  assert.equal(restored.unassignedFiles.length, 1)
  assert.equal(registry.getActiveManifestPath('host-1'), 'new/canvas.yaml')
  assert.equal(registry.getCanvasId(ownData.files[0].fileName), 'host-1')
  assert.equal('components' in restored, false)
})

test('部分节点创建失败时，成功节点的清单与连接引用仍使用宿主 ID，失败节点可以重试', () => {
  let fail = true
  const calls = []
  const { registry, load } = setup(undefined, {
    nodeCreate({ title }) {
      if (title === 'B' && fail) throw new Error('creation failed')
      return { comId: 'host-' + title }
    },
    relationCreate(params) { calls.push(params) },
  })
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  const result = router.updateSourceFiles([
    { fileName: 'a/canvas.yaml', language: 'write', content: 'id: a\ntitle: A\ntype: app.prototype\noutputs:\n  - canvasId: b' },
    { fileName: 'b/canvas.yaml', language: 'write', content: 'id: b\ntitle: B\ntype: app.prototype\ninputs:\n  - canvasId: a' },
  ])
  assert.equal(result.success, false)
  assert.equal(manifest(registry, 'host-A').id, 'host-A')
  const failedManifest = YAML.parse(decodeURIComponent(registry.getSourceFiles().find(file => file.fileName === 'b/canvas.yaml').source))
  assert.equal(failedManifest.id, 'b')
  assert.deepEqual(failedManifest.inputs, [{ canvasId: 'host-A' }])
  assert.equal(registry.getActiveManifestPath('b'), undefined)
  assert.deepEqual(calls, [])
  fail = false
  router.updateFile({ fileName: 'b/canvas.yaml', content: YAML.stringify(failedManifest) })
  assert.deepEqual(calls, [{ fromComId: 'host-A', toComId: 'host-B' }])
  assert.deepEqual(manifest(registry, 'host-A').outputs, [{ canvasId: 'host-B' }])
})

test('同步创建时临时 ID 不进入生效目录，普通写入直接分发给宿主组件', () => {
  let registry, created = 0
  const deleted = [], writes = []
  const ownData = { files: [], _errors: [] }
  const result = setup(undefined, {
    nodeCreate() {
      created++
      assert.equal(registry.getActiveManifestPath('temporary'), undefined)
      assert.equal(registry.getActiveComponentId('page/index.tsx'), undefined)
      registry.ensureComponentCanvas('host', 'app.prototype', ownData)
      registry.setComponentContext('host', {
        component: { params: { id: 'host', data: ownData } },
        getSourceFiles: () => ownData.files,
        updateFile: file => writes.push(file),
      })
      return { comId: 'host' }
    },
    nodeDelete({ comId }) { deleted.push(comId) },
  })
  registry = result.registry
  const { CanvasSourceFiles } = result.load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  const original = 'id: temporary\ntype: app.prototype'
  assert.equal(router.updateSourceFiles([
    { fileName: 'page/index.tsx', language: 'write', content: 'first' },
    { fileName: 'page/canvas.yaml', language: 'write', content: original },
  ]).success, true)
  assert.equal(registry.getActiveManifestPath('temporary'), undefined)
  assert.equal(registry.getActiveComponentId('page/index.tsx'), 'host')
  assert.equal(YAML.parse(writes.find(file => file.fileName === 'page/canvas.yaml').content).id, 'host')
  writes.length = 0
  router.updateFile({ fileName: 'page/canvas.yaml', content: original + '\ntitle: new' })
  assert.equal(created, 1)
  assert.deepEqual(deleted, [])
  assert.equal(manifest(registry, 'host').id, 'host')
  assert.equal(YAML.parse(writes.find(file => file.fileName === 'page/canvas.yaml').content).id, 'host')
  // 普通文件写入根据已确认的目录归属分发，无需通过清单 ID 反查节点。
  const getCanvasId = registry.getCanvasId
  registry.getCanvasId = () => assert.fail('普通文件写入不应重新读取画布 ID')
  writes.length = 0
  try {
    router.updateFile({ fileName: 'page/index.tsx', content: 'second' })
    assert.deepEqual(writes.map(file => [file.fileName, file.content]), [['page/index.tsx', 'second']])
    assert.equal(decodeURIComponent(ownData.files.find(file => file.fileName === 'page/index.tsx').source), 'second')
  } finally {
    registry.getCanvasId = getCanvasId
  }
})

test('slotCreate 立即生成未命名清单，重复事件和 runtime 注册复用原文件', () => {
  let emit
  const { registry, data } = setup(undefined, undefined, listener => { emit = listener })
  let changes = 0
  registry.onSourceFilesChange(() => changes++)
  emit('slotCreate', { comId: 'a', type: 'app.prototype' })
  emit('slotCreate', { comId: 'a', type: 'app.prototype' })
  assert.equal(changes, 1)
  assert.equal(registry.hasComponent('a'), true)
  assert.equal(data.unassignedFiles[0].fileName, 'untitled-a/canvas.yaml')
  assert.deepEqual(manifest(registry, 'a'), { id: 'a', title: '未命名标题', type: 'app.prototype' })
  const ownData = addNode(registry, 'a')
  assert.equal(ownData.files.length, 1)
  assert.deepEqual(data.unassignedFiles, [])
  emit('slotCreate', { comId: 'b' })
  const otherData = addNode(registry, 'b')
  assert.equal(otherData.files.length, 1)
  assert.equal(manifest(registry, 'b').type, 'app.prototype')
})

test('技能开发节点初始化测试目录并同步双向关系', t => {
  const previousWindow = globalThis.window
  globalThis.window = { _sandbox_: { config: { componentRuntime: { mode: 'lingstyle-skill' } } } }
  t.after(() => { globalThis.window = previousWindow })
  let emit
  const calls = []
  const { registry, data, load } = setup(undefined, {
    nodeCreate() { throw new Error('测试清单不能创建节点') },
    relationCreate(params) { calls.push(['create', params]) },
    relationDelete(params) { calls.push(['delete', params]) },
  }, listener => { emit = listener })
  emit('slotCreate', { comId: 'a', type: 'skill.development' })
  emit('slotCreate', { comId: 'a', type: 'skill.development' })
  const paths = [
    'src/SKILL.md', 'src/ui/index.ts', 'src/ui/runtime.tsx',
    'src/ui/runtime.module.less',
  ]
  const testPath = 'skill-development-test/canvas.yaml'
  assert.deepEqual(data.unassignedFiles.map(file => file.fileName), [...paths, testPath])
  assert.deepEqual(manifest(registry, 'a'), { id: 'a', title: '技能测试', type: 'skill.development' })
  const skillContent = decodeURIComponent(data.unassignedFiles[0].source)
  assert.match(skillContent, /^---\nname: example-node\ndescription: .+\n---/)
  assert.match(decodeURIComponent(data.unassignedFiles[1].source), /type: 'example-node'/)
  assert.match(decodeURIComponent(data.unassignedFiles[2].source), /export default comRef\(/)
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  router.updateFile({ fileName: 'src/pre.ts', content: 'before runtime' })
  const nodeData = { files: [], _errors: [] }
  registry.ensureComponentCanvas('a', 'skill.development', nodeData)
  registry.ensureComponentCanvas('a', 'skill.development', nodeData)
  assert.equal(registry.hasComponent('a'), true)
  assert.equal(registry.getActiveManifestPath('a'), testPath)
  assert.equal(registry.getSourceDirectory('a'), 'src/')
  assert.equal(registry.isActiveFile('src/ui/index.ts'), true)
  assert.equal(registry.getActiveComponentId('src-other/index.ts'), undefined)
  assert.deepEqual(nodeData.files.map(file => file.fileName), [...paths, 'src/pre.ts'])
  assert.deepEqual(data.unassignedFiles.map(file => file.fileName), [testPath])
  const writes = []
  registry.setComponentContext('a', {
    component: { params: { id: 'a', data: nodeData }, events: { emit() {} } },
    getSourceFiles: () => nodeData.files,
    updateFile(file) { writes.push(file) },
  })
  registry.takePendingRefresh('a')
  router.updateFile({ fileName: 'src/ui/index.ts', content: 'updated' })
  router.updateFile({ fileName: 'src/new.ts', content: 'new file' })
  router.updateFile({ fileName: 'outside.ts', content: 'outside' })
  assert.deepEqual(writes.map(file => file.fileName), ['src/ui/index.ts', 'src/new.ts'])
  assert.equal(decodeURIComponent(nodeData.files.find(file => file.fileName === 'src/ui/index.ts').source), 'updated')
  router.updateFile({ fileName: 'skill-development-test/input.ts', content: 'test input' })
  assert.deepEqual(data.unassignedFiles.map(file => file.fileName), [testPath, 'outside.ts', 'skill-development-test/input.ts'])
  assert.equal(registry.getActiveComponentId('skill-development-test/input.ts'), undefined)
  const peer = addNode(registry, 'b')
  emit('connectionCreate', edge('a', 'out', 'b', 'in'))
  assert.deepEqual(manifest(registry, 'a').outputs, [{ canvasId: 'b' }])
  assert.deepEqual(manifest(registry, 'b').inputs, [{ canvasId: 'a' }])
  emit('connectionDelete', edge('a', 'out', 'b', 'in'))
  assert.deepEqual(manifest(registry, 'a').outputs, [])
  assert.deepEqual(manifest(registry, 'b').inputs, [])
  router.updateFile({ fileName: testPath, content: YAML.stringify({ ...manifest(registry, 'a'), outputs: [{ canvasId: 'b' }] }) })
  router.updateFile({ fileName: testPath, content: YAML.stringify({ ...manifest(registry, 'a'), outputs: [] }) })
  assert.deepEqual(calls, [['create', { fromComId: 'a', toComId: 'b' }], ['delete', { fromComId: 'a', toComId: 'b' }]])
  assert.deepEqual(registry.getFileDiagnostics(), [])
  const orphan = setup(undefined, { nodeCreate() { throw new Error('测试清单不能创建节点') } })
  const { CanvasSourceFiles: OrphanSourceFiles } = orphan.load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  new OrphanSourceFiles().updateFile({ fileName: testPath, content: 'id: missing\ntype: skill.development' })
  assert.deepEqual(orphan.registry.getFileDiagnostics(), [])
  assert.equal(orphan.registry.hasComponent('missing'), false)
  const ownData = { files: [...nodeData.files], _errors: [] }
  registry.setLoadParams({ data, canvas: { slots: [{ comId: 'a' }, { comId: 'b' }] } })
  registry.ensureComponentCanvas('b', 'app.prototype', peer)
  registry.ensureComponentCanvas('a', 'skill.development', ownData)
  assert.equal(registry.getActiveComponentId('src/ui/index.ts'), 'a')
  assert.equal(registry.getActiveManifestPath('a'), testPath)
  assert.equal(decodeURIComponent(ownData.files.find(file => file.fileName === 'src/ui/index.ts').source), 'updated')
})

test('节点创建配置初始化项目文件，支持宿主事件、runtime 和清单创建', () => {
  let emit
  const { registry, data, load } = setup(undefined, {
    nodeCreate() { return { comId: 'from-manifest' } },
  }, listener => { emit = listener })
  const { registerExtensionSkills } = load(resolve(projectRoot, 'canvas/global/extension-nodes.ts'))
  const calls = []
  const skill = {
    id: 'custom',
    files: [{ path: 'SKILL.md', content: '---\nname: custom\ndescription: 自定义节点\n---' }],
    ui: {
      type: 'custom', title: '自定义节点', runtime() {}, createDefaultCanvas: false,
      createFiles({ comId }) {
        calls.push(comId)
        return [
          { fileName: `skills/${comId}/SKILL.md`, content: '技能内容' },
          { fileName: 'README.md', content: '默认说明' },
        ]
      },
    },
  }
  registerExtensionSkills([skill])
  data.unassignedFiles.push({ fileName: 'README.md', source: encodeURIComponent('已有说明') })
  emit('slotCreate', { comId: 'event', type: 'custom' })
  emit('slotCreate', { comId: 'event', type: 'custom' })
  emit('slotCreate', { comId: 'unknown' })
  for (const id of ['event', 'unknown', 'runtime']) {
    const ownData = { files: [], _errors: [] }
    registry.ensureComponentCanvas(id, 'custom', ownData)
    registry.ensureComponentCanvas(id, 'custom', ownData)
  }
  data.unassignedFiles.push({ fileName: 'page/canvas.yaml', source: encodeURIComponent('id: temporary\ntype: custom') })
  registry.createManifestComponents()
  assert.deepEqual(calls, ['event', 'unknown', 'runtime', 'from-manifest'])
  for (const id of calls) {
    const file = registry.getSourceFiles().find(file => file.fileName === `skills/${id}/SKILL.md`)
    assert.equal(decodeURIComponent(file.source), '技能内容')
  }
  assert.equal(decodeURIComponent(data.unassignedFiles.find(file => file.fileName === 'README.md').source), '已有说明')
  assert.equal(registry.getSourceFiles().some(file => file.fileName.startsWith('untitled-')), false)
  registry.setLoadParams({ data, canvas: { slots: [{ comId: 'event' }] } })
  registry.ensureComponentCanvas('event', 'custom', { files: [], _errors: [] })
  assert.deepEqual(calls, ['event', 'unknown', 'runtime', 'from-manifest'])
})

test('文件创建节点时同步 slotCreate 不生成重复的未命名目录', () => {
  let emit
  const { registry, data } = setup(undefined, {
    nodeCreate() {
      emit('slotCreate', { comId: 'a', type: 'app.prototype' })
      return { comId: 'a' }
    },
  }, listener => { emit = listener })
  data.unassignedFiles.push({ fileName: 'page/canvas.yaml', source: encodeURIComponent('id: temporary\ntype: app.prototype') })
  registry.createManifestComponents()
  emit('slotCreate', { comId: 'a', type: 'app.prototype' })
  const ownData = addNode(registry, 'a')
  assert.deepEqual(ownData.files.map(file => file.fileName), ['page/canvas.yaml'])
  assert.deepEqual(data.unassignedFiles, [])
})
