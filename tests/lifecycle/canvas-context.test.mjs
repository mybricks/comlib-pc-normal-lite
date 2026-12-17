import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

test('canvas context 动态读取 load 数据源，并按组件复用实例', () => {
  const overrides = new Map()
  overrides.set(resolve(projectRoot, 'canvas/global/sandbox/index.ts'), () => ({ registerSandbox() {} }))
  class Context {}
  overrides.set(resolve(projectRoot, 'src/mix/context/next.ts'), () => ({ Context }))
  overrides.set(resolve(projectRoot, 'src/mix/editors/index.tsx'), () => ({
    createContextEditors: context => (props, actions) => {
      context.component = { params: props, actions }
      return context
    },
  }))
  const load = createSourceLoader(overrides)
  const initialize = load(resolve(projectRoot, 'canvas/load.ts')).default
  const getEditors = load(resolve(projectRoot, 'canvas/mix/editors/index.ts')).default
  const reads = []
  const data = new Proxy({ a: { count: 1 }, b: { count: 2 } }, {
    get(target, key) { reads.push(key); return target[key] },
  })
  const sourceData = { componentCanvasIds: { a: 'canvas-a', b: 'canvas-a' }, componentDataSources: data }
  initialize({ data: sourceData })
  const props = { id: 'a', data: { count: -1 } }
  const actions = {}
  const a = getEditors(props, actions)
  const b = getEditors({ id: 'b' }, {})
  assert.notEqual(a, b)
  assert.equal(a.component.params.data, data.a)
  assert.equal(b.component.params.data, data.b)
  assert.equal(a.component.actions, actions)
  assert.equal(props.data.count, -1)

  const params = a.component.params
  data.a = { count: 3 }
  reads.length = 0
  assert.equal(params.data.count, 3)
  assert.deepEqual(reads, ['a'])
  params.data.count = 4
  assert.equal(data.a.count, 4)
  assert.equal(b.component.params.data.count, 2)
  assert.equal(getEditors(props, actions), a)

  const defaults = { count: 10 }
  const c = getEditors({ id: 'c', data: defaults }, {})
  assert.equal(data.c, defaults)
  assert.equal(c.component.params.data, defaults)
  getEditors({ id: 'c', data: { count: 20 } }, {})
  assert.equal(data.c, defaults)
  data.d = null
  getEditors({ id: 'd', data: defaults }, {})
  assert.equal(data.d, defaults)
  data.empty = {}
  const empty = data.empty
  getEditors({ id: 'empty', data: defaults }, {})
  assert.equal(data.empty, empty)

  sourceData.componentDataSources = { a: { count: 5 } }
  assert.equal(params.data.count, 5)
  sourceData.componentDataSources.a = { count: 6 }
  assert.equal(params.data.count, 6)
  const e = getEditors({ id: 'e', data: defaults }, {})
  assert.equal(sourceData.componentDataSources.e, defaults)
  assert.equal(e.component.params.data, defaults)
  assert.deepEqual(sourceData.componentCanvasIds, { a: 'canvas-a', b: 'canvas-a' })

  initialize({ data: { componentCanvasIds: {}, componentDataSources: { a: { count: 5 } } } })
  assert.equal(params.data.count, 5)
  assert.equal(a.component.params.data.count, 5)
})

test('canvas load 只接收 data：模块内部注入占位 context，关闭任务并复用注册实例', async () => {
  const overrides = new Map()
  const source = name => resolve(projectRoot, name)
  const creations = [], registrations = []
  const agent = { agentId: 'canvas-agent' }
  let canvasContext
  const ready = Promise.resolve()
  overrides.set(source('src/mix/context/next.ts'), () => ({ Context: class {} }))
  overrides.set(source('src/mix/global-context.ts'), () => ({ default: agent }))
  overrides.set(source('src/mix/sandbox/create-context-sandbox.ts'), () => ({
    createContextSandbox(dependencies) {
      creations.push(dependencies)
      return { registerSandbox(id) {
        registrations.push({ id, data: canvasContext.getComponentData('a') })
        return ready
      } }
    },
  }))
  const load = createSourceLoader(overrides)
  canvasContext = load(source('canvas/global/canvasContext/index.ts')).default
  const initialize = load(source('canvas/load.ts')).default
  const first = { files: [] }
  assert.equal(creations.length, 0)
  assert.equal(initialize({ data: { componentCanvasIds: {}, componentDataSources: { a: first } } }), ready)
  assert.equal(creations.length, 1)
  assert.equal(creations[0].tasksEnabled, false)
  assert.deepEqual(creations[0].context.getSourceFiles(), [])
  assert.equal(creations[0].context.getSourceSnapshot().size, 0)
  assert.throws(() => creations[0].context.updateFile({}), /尚未实现/)
  assert.equal(registrations[0].data, first)
  agent.agentId = 'changed-after-registration'
  const replacement = { files: [{ fileName: 'App.tsx' }] }
  await initialize({ data: { componentCanvasIds: {}, componentDataSources: { a: replacement } } })
  assert.equal(creations.length, 1)
  assert.deepEqual(registrations.map(call => call.id), ['canvas-agent', 'canvas-agent'])
  assert.equal(registrations[1].data, replacement)
})
