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
  const { getMixContext, getMixProps } = load(resolve(projectRoot, 'canvas/mix/context.ts'))
  const props = { id: 'a', data: { count: -1 } }
  const runtimeContext = getMixContext(props)
  const runtimeProps = getMixProps(props)
  const actions = {}
  const a = getEditors(props, actions)
  assert.equal(a, runtimeContext)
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
  assert.equal(runtimeProps.data.count, 3)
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
  assert.deepEqual(sourceData.componentCanvasIds, {
    a: 'canvas-a', b: 'canvas-a', c: 'c', d: 'd', empty: 'empty', e: 'e',
  })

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
  assert.throws(() => creations[0].context.updateFile({}), /文件路径不能为空/)
  assert.equal(registrations[0].data, first)
  agent.agentId = 'changed-after-registration'
  const replacement = { files: [{ fileName: 'App.tsx' }] }
  await initialize({ data: { componentCanvasIds: {}, componentDataSources: { a: replacement } } })
  assert.equal(creations.length, 1)
  assert.deepEqual(registrations.map(call => call.id), ['canvas-agent', 'canvas-agent'])
  assert.equal(registrations[1].data, replacement)
  assert.deepEqual(creations[0].context.getSourceFiles(), [])
})

test('canvas 完整源码包含清单、恢复目录，并跟随组件数据和持久化数据替换', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const first = { fileName: 'index.tsx', source: 'home' }
  const data = {
    componentCanvasIds: { a: 'u_abc12' },
    componentDataSources: { a: { files: [first] } },
    sourceManifests: { 'home/canvas.yaml': { id: 'u_abc12', content: 'id: u_abc12' } },
  }
  registry.setComponentDataSource(data)
  assert.equal(registry.getComponentContext('a'), undefined)
  const names = () => registry.getSourceFiles().map(file => file.fileName)
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/index.tsx'])
  assert.equal(first.fileName, 'index.tsx')
  data.componentDataSources.a.files = [{ fileName: 'pages/About.tsx', source: 'about' }]
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/pages/About.tsx'])
  const restored = JSON.parse(JSON.stringify(data))
  restored.sourceManifests['home/canvas.yaml'].content += '\ntitle: 首页'
  registry.setComponentDataSource(restored)
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/pages/About.tsx'])
  assert.equal(decodeURIComponent(registry.getSourceFiles()[0].source), 'id: u_abc12\ntitle: 首页')
})


test('canvas 文件按清单 ID 分发，后续更新保留归属且读回带目录', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  registry.setComponentDataSource({
    componentCanvasIds: { a: 'u_abc12', b: 'u_def34' },
    componentDataSources: {
      a: { files: [{ fileName: 'index.tsx', source: 'a' }] },
      b: { files: [{ fileName: 'index.tsx', source: 'b' }] },
    },
  })
  const writes = [], singles = []
  for (const id of ['a', 'b']) registry.setComponentContext(id, {
    updateSourceFiles(files, options) {
      writes.push({ id, files, options })
      return { fileResults: [], compileErrors: [], success: true, mergeSuccess: true, compileSuccess: true }
    },
    updateFile(file, options) { singles.push({ id, file, options }) },
    getSourceFiles() { return [{ fileName: 'index.tsx', source: encodeURIComponent(id) }] },
  })
  const router = new CanvasSourceFiles()
  const options = { source: 'test' }
  router.updateSourceFiles([
    { fileName: 'test/pages/Home/index.tsx', content: 'home', language: 'write' },
    { fileName: 'hello/index.tsx', content: 'hello', language: 'write' },
    { fileName: 'hello/canvas.yaml', content: 'id: u_def34\ntitle: 产品应用\ntype: app', language: 'write' },
    { fileName: 'test/canvas.yaml', content: 'id: u_abc12 # 注释', language: 'write' },
  ], options)
  assert.deepEqual(writes.map(x => [x.id, x.files[0].fileName]), [['a', 'pages/Home/index.tsx'], ['b', 'index.tsx']])
  assert.equal(writes[0].options, options)
  router.updateFile({ fileName: 'test/pages/Home/index.tsx', content: 'next', updateSource: 'rollback' }, options)
  router.updateSourceFiles([{ fileName: 'hello/index.tsx', content: '', language: 'delete' }])
  assert.equal(singles[0].id, 'a')
  assert.equal(singles[0].file.fileName, 'pages/Home/index.tsx')
  assert.equal(singles[0].file.updateSource, 'rollback')
  assert.equal(writes[2].id, 'b')
  assert.equal(writes[2].files[0].language, 'delete')
  assert.deepEqual(router.getSourceFiles().map(f => f.fileName).sort(), ['hello/canvas.yaml', 'hello/index.tsx', 'test/canvas.yaml', 'test/index.tsx'])
  assert.throws(() => router.updateFile({ fileName: 'unknown/index.tsx' }), /canvas.yaml/)
  assert.throws(() => router.updateFile({ fileName: 'test/../hello/index.tsx' }), /无效/)
  registry.setComponentDataSource({ componentCanvasIds: { a: 'u_abc12', b: 'u_abc12' }, componentDataSources: {}, sourceManifests: registry.getSourceManifests() })
  assert.throws(() => router.updateFile({ fileName: 'test/index.tsx' }), /2 个组件/)
})

test('markdown 编辑器注册共享 context，sandbox 按画布分发 Markdown 文件', () => {
  const source = name => resolve(projectRoot, name)
  class Context {
    setComponent(component) { this.component = component }
    getSourceFiles() { return this.component.params.data.files }
    updateSourceFiles(files) {
      this.component.params.data.files = files.map(file => ({ fileName: file.fileName, source: encodeURIComponent(file.content) }))
      return { fileResults: [], compileErrors: [], success: true, mergeSuccess: true, compileSuccess: true }
    }
  }
  const load = createSourceLoader(new Map([
    [source('src/mix/context/next.ts'), () => ({ Context })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({ componentCanvasIds: { markdown: 'u_md123' }, componentDataSources: {} })
  const getEditors = load(source('canvas/markdown/editors/index.ts')).default
  const { getMarkdownContext } = load(source('canvas/markdown/context.ts'))
  const props = { id: 'markdown', data: {} }
  const actions = { notifyChanged() {} }
  getEditors(props, actions)
  const context = getMarkdownContext(props)
  assert.equal(context.component.actions, actions)
  assert.deepEqual(context.getSourceFiles(), [])
  assert.deepEqual(props.data._errors, [])
  getEditors({ id: 'markdown', data: {} }, actions)
  assert.equal(getMarkdownContext(props), context)
  const { CanvasSourceFiles } = load(source('canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  assert.equal(router.updateSourceFiles([
    { fileName: 'docs/canvas.yaml', content: 'id: u_md123', language: 'write' },
    { fileName: 'docs/index.md', content: '# 文档', language: 'write' },
  ]).success, true)
  assert.equal(decodeURIComponent(context.getSourceFiles()[0].source), '# 文档')
  assert.equal(router.getSourceFiles()[1].fileName, 'docs/index.md')
  assert.deepEqual(registry.getSourceFiles().map(file => file.fileName), ['docs/canvas.yaml', 'docs/index.md'])
  assert.equal(context.getSourceFiles()[0].fileName, 'index.md')
  const restoredRouter = new CanvasSourceFiles()
  assert.deepEqual(restoredRouter.getSourceFiles(), router.getSourceFiles())
  restoredRouter.updateFile({ fileName: 'docs/canvas.yaml', type: 'update', content: 'id: u_md123\ntitle: 新标题' })
  assert.equal(decodeURIComponent(registry.getSourceFiles()[0].source), 'id: u_md123\ntitle: 新标题')
  registry.setComponentData('markdown', { files: [], _errors: [] })
  assert.deepEqual(context.getSourceFiles(), [])
})
