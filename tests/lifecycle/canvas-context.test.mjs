import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

const { Events } = createSourceLoader(new Map())(resolve(projectRoot, 'src/utils/events.ts'))

test('画布 Skill 经 Designer 提供，脚本工具经插件提供并读取最新注册', async t => {
  const previousWindow = globalThis.window
  globalThis.window = {}
  t.after(() => { globalThis.window = previousWindow })
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default() {} })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default() {} })],
    [source('canvas/global/sandbox/source-files.ts'), () => ({ CanvasSourceFiles: class {} })],
    [source('canvas/global/sandbox/dom-chip-info.ts'), () => ({})],
    [source('canvas/global/canvasContext/index.ts'), () => ({
      default: { setLoadParams() {}, createManifestComponents() {}, getSourceFiles: () => [] },
    })],
    [source('src/mix/context/next.ts'), () => ({ Context: class {} })],
    [source('src/mix/global-context.ts'), () => ({ default: { agentId: 'canvas' } })],
    [source('src/mix/availableLibraries/index.ts'), () => ({})],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({
      createContextSandbox(options) {
        plugin = options.plugins[0]
        return { registerSandbox() {} }
      },
    })],
  ]))
  let plugin
  const initialize = load(source('canvas/extensions/load/index.ts')).default
  const designer = load(source('canvas/global/sandbox/index.ts')).getCanvasSandboxContext().getDesigner()
  await initialize({ data: {} })
  const defaults = designer.getMultiCanvasesList()
  assert.deepEqual(defaults.map(node => node.type), ['app.prototype'])
  assert.equal(defaults[0].isPrototypeCanvas, true)
  assert.match(defaults[0].skill.files[0].content, /app\/index.tsx/)
  assert.equal(plugin.skills, undefined)
  const [tool] = plugin.tools

  window.LINGSTYLE_SKILLS = [
    {
      id: 'report-view',
      ui: { title: '报告', runtime() {} },
      files: [
        { path: 'SKILL.md', content: '---\nname: report\ndescription: 报告技能\n---' },
        { path: 'references/task.md', content: '任务说明' },
      ],
      scripts: { count: () => 3 },
    },
    {
      id: 'headless-id',
      files: [{ path: 'SKILL.md', content: '---\nname: headless\ndescription: 无界面技能\n---' }],
    },
  ]
  await initialize({ data: {} })
  const updated = designer.getMultiCanvasesList()
  assert.deepEqual(updated.map(node => node.type), ['app.prototype', 'report'])
  const { extensionSkillRegistry } = load(source('canvas/global/extension-nodes.ts'))
  const report = updated.find(node => node.type === 'report')
  assert.equal(report.isPrototypeCanvas, undefined)
  assert.equal(extensionSkillRegistry.getNode('report-view').title, '报告')
  assert.equal(extensionSkillRegistry.getNode('report'), undefined)
  assert.equal(extensionSkillRegistry.getNodeByName('report').id, 'report-view')
  assert.equal(report.skill.name, 'report')
  assert.match(report.skill.files[0].content, /call_skill_func/)
  assert.equal(report.skill.files[1].content, '任务说明')
  assert.deepEqual(extensionSkillRegistry.getAgentSkills().map(skill => skill.name), ['app.prototype', 'report', 'headless'])
  const params = { skill: 'report', func: 'count' }
  tool.validate(params)
  assert.equal((await tool.execute(params)).output, '3')
})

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
  assert.equal(await pending, '# Canvas a\n\nA 状态\n\n---\n\n# Canvas b\n\nB 状态')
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
  const initialize = load(resolve(projectRoot, 'canvas/extensions/load/index.ts')).default
  const getEditors = load(resolve(projectRoot, 'canvas/basic/editors/index.ts')).default
  const reads = []
  const components = new Proxy({
    a: { canvasId: 'canvas-a', data: { count: 1 }, inputs: {}, outputs: {} },
    b: { canvasId: 'canvas-a', data: { count: 2 }, inputs: {}, outputs: {} },
  }, {
    get(target, key) { reads.push(key); return target[key] },
  })
  const sourceData = { components }
  initialize({ data: sourceData })
  const { getBasicContext, getBasicProps } = load(resolve(projectRoot, 'canvas/basic/context.ts'))
  const env = { slot: { type: 'builtin:app.prototype' } }
  const getEditor = (props, actions) => getEditors(props, actions)['[data-docs-type="web-page"]']
  const props = { id: 'a', env, data: { count: -1 } }
  const runtimeContext = getBasicContext(props)
  const runtimeProps = getBasicProps(props)
  const actions = {}
  const a = getEditor(props, actions)
  assert.equal(a, runtimeContext)
  const b = getEditor({ id: 'b', env }, {})
  assert.notEqual(a, b)
  assert.equal(a.component.params.data, components.a.data)
  assert.equal(b.component.params.data, components.b.data)
  assert.equal(a.component.actions, actions)
  assert.equal(props.data.count, -1)

  const params = a.component.params
  components.a.data = { count: 3 }
  reads.length = 0
  assert.equal(params.data.count, 3)
  assert.deepEqual(reads, ['a'])
  assert.equal(runtimeProps.data.count, 3)
  params.data.count = 4
  assert.equal(components.a.data.count, 4)
  assert.equal(b.component.params.data.count, 2)
  assert.equal(getEditor(props, actions), a)

  const defaults = { count: 10 }
  const c = getEditor({ id: 'c', env, data: defaults }, {})
  assert.equal(components.c.data, defaults)
  assert.equal(c.component.params.data, defaults)
  getEditor({ id: 'c', env, data: { count: 20 } }, {})
  assert.equal(components.c.data, defaults)
  components.d = { data: null, inputs: {}, outputs: {} }
  getEditor({ id: 'd', env, data: defaults }, {})
  assert.equal(components.d.data, defaults)
  components.empty = { data: {}, inputs: {}, outputs: {} }
  const empty = components.empty.data
  getEditor({ id: 'empty', env, data: defaults }, {})
  assert.equal(components.empty.data, empty)

  sourceData.components = { ...components, a: { ...components.a, data: { count: 5 } } }
  assert.equal(params.data.count, 5)
  sourceData.components.a.data = { count: 6 }
  assert.equal(params.data.count, 6)
  const e = getEditor({ id: 'e', env, data: defaults }, {})
  assert.equal(sourceData.components.e.data, defaults)
  assert.equal(e.component.params.data, defaults)
  assert.deepEqual(Object.fromEntries(Object.entries(sourceData.components).map(([id, component]) => [id, component.canvasId])), {
    a: 'canvas-a', b: 'canvas-a', c: 'c', d: 'd', empty: 'empty', e: 'e',
  })

  initialize({ data: { componentCanvasIds: {}, componentDataSources: { a: { count: 5 } } } })
  assert.equal(params.data.count, 5)
  assert.equal(a.component.params.data.count, 5)
})

test('canvas load 注入锁回调，关闭任务并复用注册实例', async () => {
  const overrides = new Map()
  const source = name => resolve(projectRoot, name)
  overrides.set(source('canvas/default-nodes/prototype/ui/index.ts'), () => ({ default: {} }))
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
  const initialize = load(source('canvas/extensions/load/index.ts')).default
  const first = {}
  assert.equal(creations.length, 0)
  await initialize({ data: { componentCanvasIds: {}, componentDataSources: { a: first } } })
  assert.equal(creations.length, 1)
  assert.equal(creations[0].tasksEnabled, false)
  assert.deepEqual(creations[0].context.getSourceFiles(), [])
  assert.equal(creations[0].context.getSourceSnapshot().size, 0)
  assert.throws(() => creations[0].context.updateFile({}), /文件路径不能为空/)
  assert.equal(registrations[0].data, first)
  agent.agentId = 'changed-after-registration'
  const replacement = {}
  const replacementFiles = [{ fileName: 'App.tsx', source: '' }]
  const actions = creations[0].context.component.actions
  assert.equal(typeof actions.lock('before'), 'function')
  assert.equal(actions.unlock('before'), undefined)
  const focus = { id: 'component' }
  const release = () => {}
  const calls = []
  const params = {
    data: { files: replacementFiles, componentCanvasIds: {}, componentDataSources: { a: replacement } },
    lock(...args) { calls.push(['lock', ...args]); return release },
    unlock(...args) { calls.push(['unlock', ...args]) },
  }
  await initialize(params)
  assert.equal(actions.lock('canvas', focus), release)
  actions.unlock('canvas', focus)
  assert.deepEqual(calls, [['lock', 'canvas', focus], ['unlock', 'canvas', focus]])
  assert.equal(creations.length, 1)
  assert.deepEqual(registrations.map(call => call.id), ['canvas-agent', 'canvas-agent'])
  assert.equal(registrations[1].data, replacement)
  assert.equal(creations[0].context.getSourceFiles(), replacementFiles)
})

test('canvas 完整源码包含清单、恢复目录，并跟随组件数据和持久化数据替换', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const first = { fileName: 'home/index.tsx', source: 'home' }
  const manifest = { fileName: 'home/canvas.yaml', source: encodeURIComponent('id: u_abc12') }
  const data = {
    files: [manifest, first],
    components: { a: { canvasId: 'u_abc12', data: {}, inputs: {}, outputs: {} } },
  }
  registry.setComponentDataSource(data)
  assert.equal(registry.getComponentContext('a'), undefined)
  const names = () => registry.getSourceFiles().map(file => file.fileName)
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/index.tsx'])
  assert.equal(first.fileName, 'home/index.tsx')
  data.components.a.data.files = [manifest, { fileName: 'home/pages/About.tsx', source: 'about' }]
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/pages/About.tsx'])
  const restored = JSON.parse(JSON.stringify(data))
  restored.files[0].source = encodeURIComponent('id: u_abc12\ntitle: 首页')
  registry.setComponentDataSource(restored)
  assert.deepEqual(names(), ['home/canvas.yaml', 'home/pages/About.tsx'])
  assert.equal(decodeURIComponent(registry.getSourceFiles()[0].source), 'id: u_abc12\ntitle: 首页')
})


test('deleteSlot 删除关联、context 和所属文件，保留其他画布文件', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const deleteSlot = load(resolve(projectRoot, 'canvas/extensions/deleteSlot/index.ts')).default
  const kept = {}
  const data = {
    files: [
      { fileName: 'removed/canvas.yaml', source: encodeURIComponent('id: u_abc12') },
      { fileName: 'removed/index.tsx', source: 'removed' },
      { fileName: 'kept/canvas.yaml', source: encodeURIComponent('id: u_ghi56') },
      { fileName: 'kept/index.md', source: 'kept' },
      { fileName: 'unloaded/canvas.yaml', source: encodeURIComponent('id: u_def34') },
      { fileName: 'unloaded/index.md', source: 'unloaded' },
      { fileName: 'shared.ts', source: 'shared' },
    ],
    components: {
      removed: { canvasId: 'u_abc12', data: {}, inputs: {}, outputs: {} },
      kept: { canvasId: 'u_ghi56', data: kept, inputs: {}, outputs: {} },
      unloaded: { canvasId: 'u_def34', data: {}, inputs: {}, outputs: {} },
    },
  }
  registry.setComponentDataSource(data)
  const context = {}
  registry.setComponentContext('removed', {})
  registry.setComponentContext('kept', context)
  deleteSlot({ comId: 'removed' })
  deleteSlot({ comId: 'removed' })
  deleteSlot({ comId: 'unloaded' })
  assert.deepEqual(Object.keys(data.components), ['kept'])
  assert.equal(data.components.kept.canvasId, 'u_ghi56')
  assert.equal(data.components.kept.data, kept)
  assert.deepEqual(registry.getSourceFiles().map(file => file.fileName), [
    'kept/canvas.yaml', 'kept/index.md', 'shared.ts',
  ])
  assert.equal(registry.getComponentContext('removed'), undefined)
  assert.deepEqual(registry.getComponentContexts(), [['kept', context]])
  assert.equal(registry.getComponentContextByCanvasId('u_ghi56'), context)
})

test('canvas 文件按清单 ID 分发，后续更新保留归属且读回带目录', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  registry.setComponentDataSource({
    files: [],
    components: {
      a: { canvasId: 'u_abc12', data: {}, inputs: {}, outputs: {} },
      b: { canvasId: 'u_def34', data: {}, inputs: {}, outputs: {} },
    },
  })
  const singles = []
  for (const id of ['a', 'b']) registry.setComponentContext(id, {
    component: { params: { data: registry.getComponentData(id) } },
    updateFile(file, options) { singles.push({ id, file, options }) },
  })
  const router = new CanvasSourceFiles()
  const options = { source: 'test' }
  router.updateSourceFiles([
    { fileName: 'test/pages/Home/index.tsx', content: 'home', language: 'write' },
    { fileName: 'hello/index.tsx', content: 'hello', language: 'write' },
    { fileName: 'hello/canvas.yaml', content: 'id: u_def34\ntitle: 产品应用\ntype: app', language: 'write' },
    { fileName: 'test/canvas.yaml', content: 'id: u_abc12 # 注释', language: 'write' },
  ], options)
  assert.deepEqual(singles.slice(0, 2).map(x => [x.id, x.file.fileName]), [['a', 'test/pages/Home/index.tsx'], ['b', 'hello/index.tsx']])
  assert.equal(singles[0].options, options)
  singles.length = 0
  router.updateFile({ fileName: 'test/pages/Home/index.tsx', content: 'next', updateSource: 'rollback' }, options)
  router.updateSourceFiles([{ fileName: 'hello/index.tsx', content: '', language: 'delete' }])
  assert.equal(singles[0].id, 'a')
  assert.equal(singles[0].file.fileName, 'test/pages/Home/index.tsx')
  assert.equal(singles[0].file.updateSource, 'rollback')
  assert.equal(singles[1].id, 'b')
  assert.equal(singles[1].file.type, 'delete')
  assert.deepEqual(router.getSourceFiles().map(f => f.fileName).sort(), ['hello/canvas.yaml', 'test/canvas.yaml', 'test/pages/Home/index.tsx'])
  router.updateFile({ fileName: 'unknown/index.tsx', content: 'free' })
  assert.throws(() => router.updateFile({ fileName: 'test/../hello/index.tsx' }), /无效/)
  for (const fileName of ['/', './', '../', '/test/index.tsx', './test/index.tsx', '../test/index.tsx', 'test//index.tsx', 'test/./index.tsx', 'test/', 'test\\index.tsx', 'C:/test/index.tsx']) {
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
  router.updateSourceFiles([{ fileName: 'test/canvas.yaml', content: 'id: invalid', language: 'write' }])
  assert.equal(registry.getCanvasId('test/index.tsx'), 'invalid')
  router.updateSourceFiles([{ fileName: 'test/canvas.yaml', content: 'id: ""', language: 'write' }])
  assert.equal(registry.getCanvasId('test/index.tsx'), '')
  assert.ok(registry.getFileDiagnostics().some(error => error.file === 'test/canvas.yaml'))
  router.updateFile({ fileName: 'README.md', content: 'root' })
  assert.equal(decodeURIComponent(router.getSourceFiles().find(f => f.fileName === 'README.md').source), 'root')

})

test('canvas 清单识别仅匹配第一层目录，入口查找跳过嵌套同名文件', () => {
  const { isCanvasManifest } = createSourceLoader(new Map())(resolve(projectRoot, 'canvas/global/source-path.ts'))
  const files = ['home/nested/canvas.yaml', 'home/canvas.yaml']
  assert.equal(files.find(isCanvasManifest), 'home/canvas.yaml')
  for (const path of ['canvas.yaml', 'home/nested/canvas.yaml', '/home/canvas.yaml']) {
    assert.equal(isCanvasManifest(path), false)
  }
})

test('canvas 子组件就绪后初始化 designer，聚合刷新覆盖已有和晚创建组件', () => {
  const source = name => resolve(projectRoot, name)
  const refreshes = []
  class Context {
    events = new Events()
    refreshDesigner(id) { refreshes.push(id) }
  }
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default() {} })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default() {} })],
    [source('src/mix/context/next.ts'), () => ({ Context })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] })],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({ createContextSandbox() {} })],
  ]))
  const sandbox = load(source('canvas/global/sandbox/index.ts')).getCanvasSandboxContext()
  sandbox.refreshDesigner('canvas-agent')
  const { getBasicContext } = load(source('canvas/basic/context.ts'))
  const env = { slot: { type: 'builtin:app.prototype' } }
  const props = { id: 'app', env, data: { files: [], _errors: [] } }
  const mix = getBasicContext(props)
  assert.equal(props.data._skillId, 'builtin:app.prototype')
  sandbox.refreshDesigner('canvas-agent')
  assert.deepEqual(refreshes, [])
  mix.events.emit('componentReady', false)
  assert.deepEqual(refreshes, [])
  mix.component = { params: props }
  mix.events.emit('componentReady', true)
  assert.deepEqual(refreshes, ['app'])
  sandbox.refreshDesigner('canvas-agent')
  assert.deepEqual(refreshes, ['app', 'app'])
  assert.equal(getBasicContext(props), mix)
  sandbox.refreshDesigner('canvas-agent')
  assert.deepEqual(refreshes, ['app', 'app', 'app'])
})

test('统一文件系统独立写入、组件视图回写、序列化和清单删除', () => {
  const load = createSourceLoader(new Map())
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const data = { files: [], components: { a: { canvasId: 'u_abc12', data: { files: [{ fileName: 'obsolete' }] }, inputs: {}, outputs: {} } } }
  registry.setComponentDataSource(data)
  const router = new CanvasSourceFiles()
  router.updateFile({ fileName: 'README.md', content: 'readme' })
  router.updateFile({ fileName: 'home/index.tsx', content: 'first' })
  assert.deepEqual(registry.getComponentData('a').files, [])
  router.updateFile({ fileName: 'home/canvas.yaml', content: 'id: u_abc12' })
  const view = registry.getComponentData('a')
  view.files.push({ fileName: 'home/extra.json', source: '%7B%7D' })
  view.files.find(file => file.fileName === 'home/index.tsx').source = 'edited'
  assert.equal(data.files.find(file => file.fileName === 'home/index.tsx').source, 'edited')
  assert.equal(JSON.parse(JSON.stringify(data)).components.a.data.files, undefined)
  assert.equal(JSON.parse(JSON.stringify(data)).files.length, 4)
  const before = JSON.stringify(data.files)
  const failed = router.updateSourceFiles([
    { fileName: 'README.md', content: 'changed', language: 'write' },
    { fileName: 'home/index.tsx', content: 'missing', language: 'before' },
    { fileName: 'home/index.tsx', content: 'replacement', language: 'after' },
  ])
  assert.equal(failed.mergeSuccess, false)
  assert.equal(JSON.stringify(data.files), before)
  router.updateFile({ fileName: 'home/canvas.yaml', type: 'delete' })
  assert.deepEqual(view.files, [])
  assert.equal(data.files.some(file => file.fileName === 'home/index.tsx'), true)
  const invalid = router.updateSourceFiles([{ fileName: 'home/canvas.yaml', content: '[invalid', language: 'write' }])
  assert.equal(invalid.mergeSuccess, true)
  assert.equal(invalid.compileSuccess, false)
  assert.equal(registry.getFileDiagnostics().length, 1)
})

test('load 注入 nodeCreate，清单创建后关联组件并分发，同批文件顺序无关', t => {
  const previousWindow = globalThis.window
  globalThis.window = {}
  t.after(() => { globalThis.window = previousWindow })
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('canvas/global/sandbox/index.ts'), () => ({ registerSandbox() {} })],
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default() {} })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default() {} })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const initialize = load(source('canvas/extensions/load/index.ts')).default
  const { CanvasSourceFiles } = load(source('canvas/global/sandbox/source-files.ts'))
  const data = {}
  const creations = [], writes = []
  const ownData = { files: [], _errors: [], initialized: true }
  const apiSet = {
    nodeCreate(slot) {
      creations.push(slot)
      const comId = `component-${creations.length}`
      // 宿主可能在返回 comId 前同步初始化组件。
      registry.ensureComponentCanvas(comId, slot.type, ownData)
      registry.setComponentContext(comId, {
        component: { params: { id: comId, data: ownData } },
        getSourceFiles: () => ownData.files,
        updateFile(file) { writes.push({ comId, file }) },
      })
      return { comId }
    },
    nodeDelete() { assert.fail('创建清单不应删除组件') },
  }
  initialize({ data, apiSet })
  const router = new CanvasSourceFiles()
  const result = router.updateSourceFiles([
    { fileName: 'home/index.tsx', content: 'home', language: 'write' },
    { fileName: 'home/canvas.yaml', content: 'id: u_abc12\ntitle: 首页\ntype: app.prototype', language: 'write' },
    { fileName: 'home/nested/canvas.yaml', content: 'ordinary', language: 'write' },
  ])
  assert.equal(result.success, true)
  assert.deepEqual(creations, [
    { type: 'builtin:app.prototype', comNS: 'basic', title: '首页' },
  ])
  assert.equal(registry.getCanvasId('home/canvas.yaml'), 'component-1')
  assert.equal(registry.getActiveManifestPath('component-1'), 'home/canvas.yaml')
  assert.equal(ownData.initialized, true)
  assert.deepEqual(ownData.files.map(file => file.fileName).sort(), ['home/canvas.yaml', 'home/index.tsx', 'home/nested/canvas.yaml'])
  assert.equal(writes.find(write => write.file.fileName === 'home/index.tsx').comId, 'component-1')
  router.updateFile({ fileName: 'home/canvas.yaml', content: 'id: u_abc12\ntitle: 新标题\ntype: app.prototype' })
  initialize({ data: JSON.parse(JSON.stringify(data)), apiSet, canvas: { slots: [{ comId: 'component-1' }] } })
  assert.equal(creations.length, 1)
})

test('无效清单和创建失败保留文件，修正或重试后创建；失败事务不创建组件', () => {
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('canvas/global/sandbox/index.ts'), () => ({ registerSandbox() {} })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const initialize = load(source('canvas/extensions/load/index.ts')).default
  const { CanvasSourceFiles } = load(source('canvas/global/sandbox/source-files.ts'))
  const data = {}, slots = []
  let fail = true
  initialize({ data, apiSet: {
    nodeCreate(slot) {
      slots.push(slot)
      if (fail) throw new Error('创建失败')
      return { comId: 'new-component' }
    },
    nodeDelete() {},
  } })
  const router = new CanvasSourceFiles()
  const write = content => router.updateSourceFiles([{ fileName: 'new/canvas.yaml', content, language: 'write' }])
  for (const content of ['[invalid', 'type: app.prototype', 'id: ""\ntype: app.prototype', 'id: u_abc12\ntype: unknown']) {
    assert.equal(write(content).success, false)
    assert.equal(slots.length, 0)
  }
  const content = 'id: u_abc12\ntype: app.prototype'
  const failed = write(content)
  assert.equal(failed.mergeSuccess, true)
  assert.equal(failed.success, false)
  assert.match(failed.compileErrors[0].message, /创建失败/)
  assert.equal(decodeURIComponent(data.files[0].source), content)
  assert.deepEqual(data.components, {})
  fail = false
  assert.equal(write(content).success, true)
  assert.equal(slots.at(-1).title, '未命名')
  assert.equal(data.components['new-component'].canvasId, 'u_abc12')
  assert.deepEqual(registry.getFileDiagnostics(), [])
  router.updateFile({ fileName: 'README.md', content: 'before' })
  const count = slots.length
  assert.equal(router.updateSourceFiles([
    { fileName: 'another/canvas.yaml', content: 'id: u_def34\ntype: app.prototype', language: 'write' },
    { fileName: 'README.md', content: 'missing', language: 'before' },
    { fileName: 'README.md', content: 'after', language: 'after' },
  ]).mergeSuccess, false)
  assert.equal(slots.length, count)
  assert.equal(data.files.some(file => file.fileName === 'another/canvas.yaml'), false)
})
