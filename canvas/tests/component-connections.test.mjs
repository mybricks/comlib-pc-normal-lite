import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

function setup(data = { files: [], components: {} }, apiSet) {
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'canvas/global/sandbox/index.ts'), () => ({ registerSandbox() {} })],
  ]))
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  load(resolve(projectRoot, 'canvas/extensions/load/index.ts')).default({ data, apiSet })
  return { registry, data, load }
}
const edge = (a, out, b, input) => ({ from: { comId: a, pinId: out }, to: { comId: b, pinId: input } })

test('端口名与对象内置属性重名时，查询、创建、存档恢复和删除仍然有效', () => {
  const { registry, data } = setup()
  registry.setComponentData('a', {})
  registry.setComponentData('b', {})
  const names = ['toString', 'constructor', '__proto__', 'hasOwnProperty']
  for (const name of names) {
    const connection = edge('a', name, 'b', name)
    assert.deepEqual(registry.getConnectedInputs('a', name), [])
    assert.deepEqual(registry.getConnectedOutputs('b', name), [])
    registry.deleteConnection(connection)
    registry.createConnection(connection)
    registry.createConnection(connection)
    assert.deepEqual(registry.getConnectedInputs('a', name), [{ comId: 'b', pinId: name }])
    assert.deepEqual(registry.getConnectedOutputs('b', name), [{ comId: 'a', pinId: name }])
  }
  assert.equal(Object.getPrototypeOf(data.components.a.outputs), Object.prototype)
  const restored = JSON.parse(JSON.stringify(data))
  registry.setComponentDataSource(restored)
  for (const name of names) {
    assert.deepEqual(registry.getConnectedInputs('a', name), [{ comId: 'b', pinId: name }])
    assert.deepEqual(registry.getConnectedOutputs('b', name), [{ comId: 'a', pinId: name }])
    registry.deleteConnection(edge('a', name, 'b', name))
    assert.deepEqual(registry.getConnectedInputs('a', name), [])
    assert.deepEqual(registry.getConnectedOutputs('b', name), [])
  }
  assert.deepEqual(restored.components.a.outputs, {})
  assert.deepEqual(restored.components.b.inputs, {})
})

test('旧存档迁移保持数据引用，替换组件数据不影响归属和连接，文件视图仍可写', () => {
  const ownData = { title: 'saved' }
  const { registry, data } = setup({
    files: [{ fileName: 'page/canvas.yaml', source: encodeURIComponent('id: canvas-a') }],
    componentCanvasIds: { a: 'canvas-a' }, componentDataSources: { a: ownData, orphan: {} },
  })
  assert.equal(registry.getComponentData('a'), ownData)
  assert.equal(data.components.a.canvasId, 'canvas-a')
  assert.equal('componentCanvasIds' in data, false)
  assert.equal('componentDataSources' in data, false)
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  registry.setComponentData('a', { title: 'updated' })
  const componentData = registry.getComponentData('a')
  componentData.files.push({ fileName: 'page/index.tsx', source: 'source' })
  assert.equal(data.files.length, 2)
  assert.equal(data.components.a.canvasId, 'canvas-a')
  assert.deepEqual(registry.getConnectedInputs('a', 'out'), [{ comId: 'b', pinId: 'in' }])
  assert.equal('files' in JSON.parse(JSON.stringify(componentData)), false)
  assert.ok(data.components.orphan)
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
  assert.equal(registry.getConnectedInputs('a', 'out').length, 2)
  assert.equal(registry.getConnectedOutputs('b', 'in').length, 2)
  registry.getConnectedInputs('a', 'out')[0].comId = 'changed'
  assert.equal(registry.getConnectedInputs('a', 'out')[0].comId, 'b')
  assert.equal(remove(edge('a', 'out', 'b', 'in')), true)
  remove(edge('a', 'out', 'b', 'in'))
  assert.deepEqual(registry.getConnectedOutputs('b', 'in'), [{ comId: 'c', pinId: 'out' }])
  registry.deleteComponent('a')
  assert.equal(data.components.a, undefined)
  assert.deepEqual(registry.getConnectedOutputs('c', 'in'), [])
  assert.deepEqual(data.components.c.inputs, {})
  assert.equal(registry.getConnectedOutputs('b', 'in').length, 1)
})

test('存档往返重建双向连接，修复重复、悬空和过时的反向索引', () => {
  const { registry, data } = setup()
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  const restored = JSON.parse(JSON.stringify(data))
  restored.components.a.outputs.out.push({ comId: 'b', pinId: 'in' }, { comId: 'missing', pinId: 'in' })
  restored.components.b.inputs.stale = [{ comId: 'missing', pinId: 'out' }]
  registry.setComponentDataSource(restored)
  assert.deepEqual(restored.components.a.outputs.out, [{ comId: 'b', pinId: 'in' }])
  assert.deepEqual(restored.components.b.inputs, { in: [{ comId: 'a', pinId: 'out' }] })
})

test('清单删除同时清除其他组件上的连接，createSlot 同步初始化保留数据', () => {
  let registry
  const result = setup({ files: [], components: {} }, {
    createSlot() {
      registry.setComponentData('a', { initialized: true })
      return { comId: 'a' }
    },
    deleteSlot({ comId }) { registry.deleteComponent(comId) },
  })
  registry = result.registry
  result.data.files.push({ fileName: 'page/canvas.yaml', source: encodeURIComponent('id: canvas-a\ntype: app.prototype') })
  registry.selectManifests()
  registry.createManifestComponents()
  assert.equal(registry.getComponentData('a').initialized, true)
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  const before = registry.snapshotManifests()
  result.data.files.length = 0
  registry.reconcileDeletedManifests(before)
  assert.equal(result.data.components.a, undefined)
  assert.deepEqual(result.data.components.b.inputs, {})
})


test('先建立画布或连线不会提前覆盖宿主的初始化数据', () => {
  const { registry, data } = setup()
  registry.ensureComponentCanvas('a', 'app.prototype')
  registry.createConnection(edge('a', 'out', 'b', 'in'))
  assert.equal(registry.getComponentData('a'), undefined)
  assert.equal(registry.getComponentData('b'), undefined)
  const restored = JSON.parse(JSON.stringify(data))
  registry.setComponentDataSource(restored)
  assert.equal(registry.getComponentData('a'), undefined)
  registry.setComponentData('a', { saved: true })
  assert.equal(registry.getComponentData('a').saved, true)
  assert.equal(registry.getCanvasIdByComponentId('a'), 'a')
  assert.equal(registry.getConnectedInputs('a', 'out').length, 1)
})

test('组件 props 动态读取统一映射，替换组件数据或整个映射后继续生效', () => {
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'src/mix/context/next.ts'), () => ({
      Context: class { events = { on() {} } },
    })],
  ]))
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const { getComponentContext, getComponentProps } = load(resolve(projectRoot, 'canvas/global/component-context.ts'))
  const data = { files: [], components: {} }
  registry.setComponentDataSource(data)
  registry.ensureComponentCanvas('a', 'app.prototype')
  const initial = { count: 1 }
  const context = getComponentContext({ id: 'a', data: initial })
  const props = getComponentProps({ id: 'a' })
  assert.equal(props.data, initial)
  data.components.a.data = { count: 2 }
  assert.equal(props.data.count, 2)
  data.components = { a: { canvasId: 'a', data: { count: 3 }, inputs: {}, outputs: {} } }
  assert.equal(props.data.count, 3)
  assert.equal(getComponentContext({ id: 'a', data: { count: 99 } }), context)
  assert.equal(props.data.count, 3)
  registry.setComponentDataSource({ files: [], components: { a: { data: { count: 4 }, inputs: {}, outputs: {} } } })
  assert.equal(props.data.count, 4)
})
