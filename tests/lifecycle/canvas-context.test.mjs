import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

const { Events } = createSourceLoader(new Map())(resolve(projectRoot, 'src/utils/events.ts'))

test('canvas designer 聚合组件状态，保持顺序并动态读取 designer', async () => {
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('src/mix/context/next.ts'), () => ({ Context: class {} })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] })],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({ createContextSandbox() {} })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const designer = load(source('canvas/global/sandbox/index.ts')).getCanvasSandboxContext().getDesigner()
  assert.equal(await designer.exportDesignerToMessage(), '')
  let finishFirst
  registry.setComponentContext('a', {
    getDesigner: () => ({ exportDesignerToMessage: () => new Promise(resolve => { finishFirst = resolve }) }),
  })
  registry.setComponentContext('b', {
    getDesigner: () => ({ exportDesignerToMessage: async () => 'B 状态' }),
  })
  registry.setComponentContext('empty', {
    getDesigner: () => ({ exportDesignerToMessage: async () => '  \n' }),
  })
  const pending = designer.exportDesignerToMessage()
  finishFirst('A 状态')
  assert.equal(await pending, '# Canvas a\n\nA 状态\n\n# Canvas b\n\nB 状态')
  registry.setComponentContext('a', {
    getDesigner: () => ({ exportDesignerToMessage: async () => '最新状态' }),
  })
  assert.match(await designer.exportDesignerToMessage(), /最新状态/)
  registry.setComponentContext('failed', {
    getDesigner: () => ({ exportDesignerToMessage: async () => { throw new Error('导出失败') } }),
  })
  await assert.rejects(designer.exportDesignerToMessage(), /导出失败/)
})

test('canvas context 动态读取 load 数据源，并按组件复用实例', () => {
  const overrides = new Map()
  overrides.set(resolve(projectRoot, 'canvas/global/sandbox/index.ts'), () => ({ registerSandbox() {} }))
  class Context { events = new Events() }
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
  overrides.set(source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] }))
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
  assert.deepEqual(creations[0].context.getSourceFiles(), replacement.files)
})

test('canvas 完整源码包含清单、恢复目录，并跟随组件数据和持久化数据替换', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const first = { fileName: 'home/index.tsx', source: 'home' }
  const manifest = { fileName: 'home/canvas.yaml', source: encodeURIComponent('id: u_abc12') }
  const data = {
    componentCanvasIds: { a: 'u_abc12' },
    componentDataSources: { a: { files: [manifest, first] } },
  }
  registry.setComponentDataSource(data)
  assert.equal(registry.getComponentContext('a'), undefined)
  const names = () => registry.getSourceFiles().map(file => file.fileName)
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/index.tsx'])
  assert.equal(first.fileName, 'home/index.tsx')
  data.componentDataSources.a.files = [manifest, { fileName: 'home/pages/About.tsx', source: 'about' }]
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/pages/About.tsx'])
  const restored = JSON.parse(JSON.stringify(data))
  restored.componentDataSources.a.files[0].source = encodeURIComponent('id: u_abc12\ntitle: 首页')
  registry.setComponentDataSource(restored)
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/pages/About.tsx'])
  assert.equal(decodeURIComponent(registry.getSourceFiles()[0].source), 'id: u_abc12\ntitle: 首页')
})


test('deleteSlot 按组件 ID 删除文件、映射和 context，重复删除不影响其他组件', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const deleteSlot = load(resolve(projectRoot, 'canvas/extensions/deleteSlot/index.ts')).default
  const kept = { files: [{ fileName: 'kept/index.md', source: 'kept' }] }
  const data = {
    componentCanvasIds: { removed: 'u_abc12', kept: 'u_abc12', unloaded: 'u_def34' },
    componentDataSources: {
      removed: { files: [{ fileName: 'removed/index.tsx', source: 'removed' }] },
      kept,
      unloaded: { files: [{ fileName: 'unloaded/index.md', source: 'unloaded' }] },
    },
  }
  registry.setComponentDataSource(data)
  const context = {}
  registry.setComponentContext('removed', {})
  registry.setComponentContext('kept', context)
  deleteSlot({ comId: 'removed' })
  deleteSlot({ comId: 'removed' })
  deleteSlot({ comId: 'unloaded' })
  assert.deepEqual(data.componentCanvasIds, { kept: 'u_abc12' })
  assert.deepEqual(data.componentDataSources, { kept })
  assert.deepEqual(registry.getSourceFiles(), kept.files)
  assert.equal(registry.getComponentContext('removed'), undefined)
  assert.deepEqual(registry.getComponentContexts(), [['kept', context]])
  assert.equal(registry.getComponentContextByCanvasId('u_abc12'), context)
})

test('canvas 文件按清单 ID 分发，后续更新保留归属且读回带目录', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  registry.setComponentDataSource({
    componentCanvasIds: { a: 'u_abc12', b: 'u_def34' },
    componentDataSources: {
      a: { files: [] },
      b: { files: [] },
    },
  })
  const writes = [], singles = []
  for (const id of ['a', 'b']) registry.setComponentContext(id, {
    updateSourceFiles(files, options) {
      writes.push({ id, files, options })
      const stored = registry.getComponentData(id).files
      for (const file of files) {
        const index = stored.findIndex(item => item.fileName === file.fileName)
        if (index >= 0) stored.splice(index, 1)
        if (file.language !== 'delete') stored.push({ fileName: file.fileName, source: encodeURIComponent(file.content) })
      }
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
  assert.deepEqual(writes.map(x => [x.id, x.files[0].fileName]), [['a', 'test/pages/Home/index.tsx'], ['b', 'hello/index.tsx']])
  assert.equal(writes[0].options, options)
  router.updateFile({ fileName: 'test/pages/Home/index.tsx', content: 'next', updateSource: 'rollback' }, options)
  router.updateSourceFiles([{ fileName: 'hello/index.tsx', content: '', language: 'delete' }])
  assert.equal(singles[0].id, 'a')
  assert.equal(singles[0].file.fileName, 'test/pages/Home/index.tsx')
  assert.equal(singles[0].file.updateSource, 'rollback')
  assert.equal(writes[2].id, 'b')
  assert.equal(writes[2].files[0].language, 'delete')
  assert.deepEqual(router.getSourceFiles().map(f => f.fileName).sort(), ['hello/canvas.yaml', 'test/canvas.yaml', 'test/pages/Home/index.tsx'])
  assert.throws(() => router.updateFile({ fileName: 'unknown/index.tsx' }), /canvas.yaml/)
  assert.throws(() => router.updateFile({ fileName: 'test/../hello/index.tsx' }), /无效/)
  for (const fileName of ['/', './', '../', 'index.tsx', '/test/index.tsx', './test/index.tsx', '../test/index.tsx', 'test//index.tsx', 'test/./index.tsx', 'test/', 'test\\index.tsx', 'C:/test/index.tsx']) {
    assert.throws(() => router.updateFile({ fileName }), /无效/)
    assert.throws(() => router.updateSourceFiles([{ fileName, content: '', language: 'write' }]), /无效/)
  }
  // 子目录同名文件无需合法 YAML，也不参与文件归属。
  router.updateSourceFiles([{ fileName: 'test/nested/canvas.yaml', content: '[invalid yaml', language: 'write' }])
  router.updateFile({ fileName: 'test/nested/index.tsx', content: 'nested' })
  assert.equal(singles.at(-1).id, 'a')
  router.updateSourceFiles([
    { fileName: 'test/nested/canvas.yaml', content: 'before', language: 'before' },
    { fileName: 'test/nested/canvas.yaml', content: 'after', language: 'after' },
  ])
  router.updateFile({ fileName: 'test/nested/canvas.yaml', content: 'ordinary', type: 'update' })
  assert.equal(singles.at(-1).file.content, 'ordinary')
  router.updateFile({ fileName: 'test/nested/canvas.yaml', type: 'delete' })
  assert.equal(singles.at(-1).file.type, 'delete')
  assert.throws(() => router.updateSourceFiles([{ fileName: 'test/canvas.yaml', content: 'id: invalid', language: 'write' }]), /画布 ID/)
  assert.throws(() => router.updateSourceFiles([{ fileName: 'test/canvas.yaml', content: '', language: 'before' }]), /完整写入/)
  registry.setComponentDataSource({ componentCanvasIds: { a: 'u_abc12', b: 'u_abc12' }, componentDataSources: { a: { files: router.getSourceFiles() } } })
  assert.throws(() => router.updateFile({ fileName: 'test/index.tsx' }), /2 个组件/)
})

test('canvas 清单识别仅匹配第一层目录，入口查找跳过嵌套同名文件', () => {
  const { isCanvasManifest } = createSourceLoader(new Map())(resolve(projectRoot, 'canvas/global/source-path.ts'))
  const files = ['home/nested/canvas.yaml', 'home/canvas.yaml']
  assert.equal(files.find(isCanvasManifest), 'home/canvas.yaml')
  for (const path of ['canvas.yaml', 'home/nested/canvas.yaml', '/home/canvas.yaml']) {
    assert.equal(isCanvasManifest(path), false)
  }
})

test('markdown 编辑器注册共享 context，sandbox 按画布分发 Markdown 文件', () => {
  const source = name => resolve(projectRoot, name)
  class Context {
    events = new Events()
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
  assert.equal(decodeURIComponent(context.getSourceFiles()[1].source), '# 文档')
  assert.equal(router.getSourceFiles()[1].fileName, 'docs/index.md')
  assert.deepEqual(registry.getSourceFiles().map(file => file.fileName), ['docs/canvas.yaml', 'docs/index.md'])
  assert.equal(context.getSourceFiles()[1].fileName, 'docs/index.md')
  const restoredRouter = new CanvasSourceFiles()
  assert.deepEqual(restoredRouter.getSourceFiles(), router.getSourceFiles())
  restoredRouter.updateFile({ fileName: 'docs/canvas.yaml', type: 'update', content: 'id: u_md123\ntitle: 新标题' })
  assert.equal(decodeURIComponent(registry.getSourceFiles()[0].source), 'id: u_md123\ntitle: 新标题')
  registry.setComponentData('markdown', { files: [], _errors: [] })
  assert.deepEqual(context.getSourceFiles(), [])
})


test('canvas 子组件就绪后初始化 designer，聚合刷新覆盖已有和晚创建组件', () => {
  const source = name => resolve(projectRoot, name)
  const refreshes = []
  class Context {
    events = new Events()
    refreshDesigner(id) { refreshes.push(id) }
  }
  const load = createSourceLoader(new Map([
    [source('src/mix/context/next.ts'), () => ({ Context })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] })],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({ createContextSandbox() {} })],
  ]))
  const sandbox = load(source('canvas/global/sandbox/index.ts')).getCanvasSandboxContext()
  sandbox.refreshDesigner('canvas-agent')
  const { getMixContext } = load(source('canvas/mix/context.ts'))
  const { getMarkdownContext } = load(source('canvas/markdown/context.ts'))
  const mix = getMixContext({ id: 'app' })
  const markdown = getMarkdownContext({ id: 'docs' })
  sandbox.refreshDesigner('canvas-agent')
  assert.deepEqual(refreshes, [])
  mix.events.emit('componentReady', false)
  assert.deepEqual(refreshes, [])
  mix.component = {}
  mix.events.emit('componentReady', true)
  assert.deepEqual(refreshes, ['app'])
  sandbox.refreshDesigner('canvas-agent')
  assert.deepEqual(refreshes, ['app', 'app'])
  markdown.component = {}
  markdown.events.emit('componentReady', true)
  assert.deepEqual(refreshes, ['app', 'app', 'docs'])
  assert.equal(getMixContext({ id: 'app' }), mix)
  assert.equal(getMarkdownContext({ id: 'docs' }), markdown)
  sandbox.refreshDesigner('canvas-agent')
  assert.deepEqual(refreshes, ['app', 'app', 'docs', 'app', 'docs'])
})
