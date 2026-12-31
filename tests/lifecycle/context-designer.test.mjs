import test from 'node:test'
import assert from 'node:assert/strict'
import { createLifecycle } from './helpers/harness.mjs'

const runtimeSubscribers = context => context.component.events.getEvent('runtimeError').handles.size

test('Context designer 延迟初始化、引用稳定，刷新不累积监听，读取最新参数与文件系统', async t => {
  const h = await createLifecycle(t)
  const subscribers = runtimeSubscribers(h.context)
  const designer = h.context.getDesigner()
  assert.equal(h.context.getDesigner(), designer)
  assert.equal(runtimeSubscribers(h.context), subscribers)
  assert.equal(await designer.exportResourceCode(), '')
  assert.deepEqual(designer.getLogList({ page: 2, pageSize: 3 }), { total: 0, page: 2, pageSize: 3, items: [] })
  assert.equal(designer.getLogDetail('missing'), undefined)

  h.context.refreshDesigner('component')
  assert.equal(runtimeSubscribers(h.context), subscribers + 1)
  h.context.refreshDesigner('component')
  assert.equal(runtimeSubscribers(h.context), subscribers + 1)
  assert.equal(h.context.getDesigner(), designer)

  h.context.component.events.emit('runtimeError', new Error('运行错误'))
  assert.match(await designer.exportDesignerToMessage(), /运行错误/)
  // 刷新仍读取 Events 缓存中的运行错误。
  h.context.refreshDesigner('component')
  assert.match(await designer.exportDesignerToMessage(), /运行错误/)
  h.context.component.events.emit('runtimeError', null)
  assert.doesNotMatch(await designer.exportDesignerToMessage(), /运行错误/)

  h.context.fileSystem = { getErrors: () => [{ type: 'compile', message: '旧文件系统' }] }
  assert.match(await designer.exportDesignerToMessage(), /旧文件系统/)
  h.context.fileSystem = { getErrors: () => [{ type: 'compile', message: '新文件系统' }] }
  const currentState = await designer.exportDesignerToMessage()
  assert.match(currentState, /新文件系统/)
  assert.doesNotMatch(currentState, /旧文件系统/)

  h.context.component.params = { data: {
    files: [{ fileName: 'new.txt', source: encodeURIComponent('最新源码') }],
    _errors: [{ type: 'compile', file: 'new.txt', message: '最新编译错误' }],
    runtimeMode: 'runtime',
  } }
  assert.match(await designer.exportResourceCode(), /最新源码/)
  assert.match(await designer.exportDesignerToMessage(), /最新编译错误/)
  assert.equal(designer.getRuntimeMode(), 'runtime')
})

// 完整执行生产 designer 服务，替换宿主校验器以检查两条校验路径的调用协议。
test('designer.verify 与 project lint 保留各自宿主调用、规则和返回顺序，释放监听', async () => {
  const { resolve } = await import('node:path')
  const { createSourceLoader, projectRoot } = await import('./helpers/source-loader.mjs')
  const path = name => resolve(projectRoot, name)
  const calls = []
  const projects = []
  const overrides = new Map([
    [path('src/mix/sandbox/codeBase/index.ts'), () => ({ createProject(config) {
      projects.push(config)
      return {}
    } })],
    [path('src/mix/context/debugLogs.ts'), () => ({ debugLogs: { get: () => [] } })],
    [path('src/mix/eslint/index.ts'), () => ({ RULE_IDS: { REQUIREMENT_CHECK: 'requirement-check' },
      verify: async (files, config) => { calls.push({ files, config }); return ['internal'] } })],
    [path('src/utils/ai-code/render/mybricks/checkVisibility-polyfill.ts'), () => ({ checkVisibility: () => true })],
  ])
  const load = createSourceLoader(overrides)
  const { Events } = load(path('src/utils/events.ts'))
  const events = new Events()
  let files = [{ fileName: 'one.ts', source: 'one' }]
  const context = { getSourceFiles: () => files, getCanvasList: () => [], component: {
    events, params: { data: { _errors: [] } },
  } }
  const previousWindow = globalThis.window
  let hostCalls = 0, moduleCalls = 0
  globalThis.window = { _sandbox_: { config: { componentRuntime: {
    eslint: { rules: { 'host-rule': 'warn' }, verify: async () => { hostCalls++; return ['host'] } },
    modules: { plugin: { eslint: { verify: async () => { moduleCalls++; return ['module'] } } } },
  } } } }
  try {
    const service = load(path('src/mix/context/designer.ts')).createContextDesigner(context)
    service.refresh('one')
    assert.deepEqual(await service.designer.verify(), ['host', 'module', 'internal'])
    assert.deepEqual(calls[0].config.rules, { 'requirement-check': 'error', 'host-rule': 'warn' })
    files = [{ fileName: 'two.ts', source: 'two' }]
    assert.deepEqual(await projects[0].getLintResults(), ['module', 'internal'])
    assert.equal(calls[1].files, files)
    assert.deepEqual(calls[1].config.rules, { 'requirement-check': 'off', 'jsdoc-check': 'off' })
    assert.equal(hostCalls, 1)
    assert.equal(moduleCalls, 2)
    assert.equal(events.getEvent('runtimeError').handles.size, 1)
    service.refresh('one')
    assert.equal(events.getEvent('runtimeError').handles.size, 1)
    service.dispose()
    assert.equal(events.getEvent('runtimeError').handles.size, 0)
  } finally { globalThis.window = previousWindow }
})

test('原型节点通过入口注入 Context 策略，实例缓存和刷新后继续读取实时文件', async t => {
  const { context } = await createLifecycle(t)
  const { resolve } = await import('node:path')
  const { createSourceLoader, projectRoot } = await import('./helpers/source-loader.mjs')
  const path = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [path('src/mix/context/next.ts'), () => ({ Context: context.constructor })],
    [path('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [path('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [path('src/mix/context/config.ts'), () => ({ default: { getFrontendMode: () => 'default' } })],
  ]))
  const registry = load(path('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({ unassignedFiles: [] })
  const { getBasicContext } = load(path('canvas/basic/context.ts'))
  const mixProps = { id: 'mix', env: { slot: { type: 'builtin:app.prototype' } }, data: { files: [] } }
  const mix = getBasicContext(mixProps)
  assert.equal(mixProps.data._skillId, 'builtin:app.prototype')
  const actions = { notifyChanged() {}, addUserAction() {}, removeUserAction() {} }
  mix.setComponent({ params: mixProps, actions })
  assert.match(await mix.getDesigner().exportDesignerToMessage(), /页面渲染/)
  const { extensionSkillRegistry } = load(path('canvas/global/extension-nodes.ts'))
  extensionSkillRegistry.registerSkills([...extensionSkillRegistry.getSkills(), {
    id: 'app.card',
    files: [{ path: 'SKILL.md', content: '---\nname: card\ndescription: 卡片技能\n---' }],
    ui: {
      title: '卡片', runtime: () => null,
      config: () => ({ getFrontendMode: () => 'gui_card', getEntryFile: () => 'card/index.tsx' }),
    },
  }])
  const cardProps = { id: 'card', env: { slot: { type: 'app.card' } }, data: { files: [], _errors: [] } }
  const card = getBasicContext(cardProps)
  assert.equal(cardProps.data._skillId, 'app.card')
  card.setComponent({ params: cardProps, actions })
  assert.equal(getBasicContext(cardProps), card)
  assert.equal(mix.config.getFrontendMode(), 'prototype')
  assert.equal(card.config.getFrontendMode(), 'gui_card')
  assert.equal(context.config.getFrontendMode(), 'default')
  assert.equal(card.config.getEntryFile(), 'card/index.tsx')
  assert.notEqual(mix.config, card.config)
  mix.component.params.data._errors = []
  for (const node of [mix, card]) {
    node.updateFile({ fileName: 'skills/example/SKILL.md', content: 'missing frontmatter' }, { init: true })
  }
  assert.equal(mix.component.params.data._errors.length, 0)
  assert.equal(card.component.params.data._errors.length, 1)
})

test('非原型节点初始化前后均返回固定的设计器摘要', async t => {
  const { context } = await createLifecycle(t)
  const { resolve } = await import('node:path')
  const { createSourceLoader, projectRoot } = await import('./helpers/source-loader.mjs')
  const path = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [path('src/mix/context/next.ts'), () => ({ Context: context.constructor })],
    [path('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [path('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [path('src/mix/context/config.ts'), () => ({ default: { getFrontendMode: () => 'default' } })],
  ]))
  const registry = load(path('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({ unassignedFiles: [] })
  const { getBasicContext } = load(path('canvas/basic/context.ts'))
  const node = getBasicContext({ id: 'report', env: { slot: { type: 'text-statistics' } }, data: { files: [] } })
  assert.equal(await node.getDesigner().exportDesignerToMessage(), '渲染正常')
  const actions = { notifyChanged() {}, addUserAction() {}, removeUserAction() {} }
  node.setComponent({ params: { data: { files: [] } }, actions })
  assert.equal(await node.getDesigner().exportDesignerToMessage(), '渲染正常')
})

test('原型节点按宿主组件 ID 查询页面，普通 Context 保留全局查询', async t => {
  const { context } = await createLifecycle(t)
  const { resolve } = await import('node:path')
  const { createSourceLoader, projectRoot } = await import('./helpers/source-loader.mjs')
  const path = name => resolve(projectRoot, name)
  const Context = context.constructor
  const load = createSourceLoader(new Map([
    [path('src/mix/context/next.ts'), () => ({ Context })],
    [path('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [path('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [path('src/mix/context/config.ts'), () => ({ default: { getFrontendMode: () => 'default' } })],
  ]))
  const registry = load(path('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({ unassignedFiles: [] })
  const { getBasicContext } = load(path('canvas/basic/context.ts'))
  const env = { slot: { type: 'builtin:app.prototype' } }
  const aProps = { id: 'mix:a', env, data: {} }
  const bProps = { id: 'mix:b', env, data: {} }
  const a = getBasicContext(aProps)
  const b = getBasicContext(bProps)
  const standalone = new Context()
  const names = instance => Array.from(instance.getCanvasList(), element => element.getAttribute('data-widget-name'))
  assert.deepEqual(names(a), [])
  assert.deepEqual(names(standalone), [])

  const webview = document.createElement('div')
  webview.id = '_mybricks-geo-webview_'
  document.body.append(webview)
  const root = webview.attachShadow({ mode: 'open' })
  root.innerHTML = `
    <div id="mix:a">
      <div data-desn-page="a.tsx" data-zone-kind="page" data-widget-name="A页面"></div>
      <div data-desn-page="a.tsx" data-zone-kind="popup" data-widget-name="A弹窗"></div>
    </div>
    <div id="mix:b">
      <div data-desn-page="b.tsx" data-zone-kind="page" data-widget-name="B页面"></div>
    </div>`
  assert.deepEqual(names(a), ['A页面', 'A弹窗'])
  assert.deepEqual(names(b), ['B页面'])
  assert.deepEqual(names(standalone), ['A页面', 'A弹窗', 'B页面'])
  const actions = { notifyChanged() {}, addUserAction() {}, removeUserAction() {} }
  a.setComponent({ params: aProps, actions })
  b.setComponent({ params: bProps, actions })
  const messageA = await a.getDesigner().exportDesignerToMessage()
  const messageB = await b.getDesigner().exportDesignerToMessage()
  assert.match(messageA, /A页面/)
  assert.match(messageA, /A弹窗/)
  assert.doesNotMatch(messageA, /B页面/)
  assert.match(messageB, /B页面/)
  assert.doesNotMatch(messageB, /A页面|A弹窗/)

  root.getElementById('mix:a').remove()
  assert.deepEqual(names(a), [])
  assert.deepEqual(names(b), ['B页面'])
  const replacement = document.createElement('div')
  replacement.id = 'mix:a'
  replacement.innerHTML = '<div data-desn-page="new.tsx" data-widget-name="新页面"></div>'
  root.append(replacement)
  assert.deepEqual(names(a), ['新页面'])
  assert.equal(getBasicContext(aProps), a)
})

test('同一 Context 注册多个运行时，源码更新、删除及撤销策略按实例分发', async t => {
  const { context: original } = await createLifecycle(t)
  const context = new original.constructor()
  const data = { files: [], _errors: [] }
  context.setComponent({ params: { data }, actions: {
    notifyChanged() {}, addUserAction() {}, removeUserAction() {},
  } })
  const makeFileSystem = () => {
    const calls = []
    return { calls, update(name) { calls.push(['update', name]) }, delete(name) { calls.push(['delete', name]) } }
  }
  const a = makeFileSystem(), b = makeFileSystem()
  const releaseA = context.registerRuntimeFileSystem(a)
  const releaseB = context.registerRuntimeFileSystem(b)
  const write = (fileName, content, options = {}) => context.updateFile({ fileName, content, ...options })
  write('one.tsx', 'export default function One() { return <div>one</div> }')
  write('shared.ts', 'export const value = 1')
  write('notes.txt', 'shared')
  assert.deepEqual(data._errors, [])
  assert.deepEqual(a.calls, [['update', 'one.tsx'], ['update', 'shared.ts'], ['update', 'notes.txt']])
  assert.deepEqual(b.calls, a.calls)

  write('one.tsx', 'export default function One() { return <div>two</div> }', { noUpdateFileSystem: true })
  assert.equal(a.calls.length, 3)
  assert.equal(b.calls.length, 3)
  write('one.tsx', 'export default function One() { return <div>one</div> }', { noUpdateFileSystem: true, updateSource: 'undo' })
  assert.equal(a.calls.length, 3)
  assert.equal(b.calls.length, 3)

  releaseA()
  assert.equal(context.fileSystem, b)
  context.updateFile({ fileName: 'shared.ts', type: 'delete' })
  assert.equal(a.calls.length, 3)
  assert.deepEqual(b.calls.at(-1), ['delete', 'shared.ts'])
  releaseB()
  assert.equal(context.fileSystem, undefined)
  assert.deepEqual(context.getRuntimeFileSystems(), [])
})

test('按文件范围分发更新、清理实例错误并聚合设计器诊断', async t => {
  const { context: original } = await createLifecycle(t)
  const context = new original.constructor()
  context.setComponent({ params: { data: { files: [], _errors: [] } }, actions: {
    notifyChanged() {}, addUserAction() {}, removeUserAction() {},
  } })
  const makeFileSystem = () => ({
    calls: [], update(name) { this.calls.push(name) }, delete(name) { this.calls.push(name) },
    getErrors() { return [] },
  })
  const preview = makeFileSystem(), settings = makeFileSystem()
  const releasePreview = context.registerRuntimeFileSystem(preview,
    name => ['preview.tsx', 'shared.ts'].includes(name), () => context.reportRuntimeError('preview', null))
  const releaseSettings = context.registerRuntimeFileSystem(settings,
    name => ['settings.tsx', 'shared.ts'].includes(name), () => context.reportRuntimeError('settings', null))
  context.refreshDesigner('node')
  context.reportRuntimeError('preview', new Error('preview error'))
  context.reportRuntimeError('settings', new Error('settings error'))
  const write = (fileName, content) => context.updateFile({ fileName, content })
  write('preview.tsx', 'export default () => <div />')
  assert.deepEqual(preview.calls, ['preview.tsx'])
  assert.deepEqual(settings.calls, [])
  assert.deepEqual(context.getRuntimeErrors().map(error => error.message), ['settings error'])
  const diagnostic = await context.getDesigner().exportDesignerToMessage()
  assert.match(diagnostic, /settings error/)
  assert.doesNotMatch(diagnostic, /preview error/)
  write('shared.ts', 'export const value = 1')
  assert.deepEqual(preview.calls, ['preview.tsx', 'shared.ts'])
  assert.deepEqual(settings.calls, ['shared.ts'])
  assert.deepEqual(context.getRuntimeErrors(), [])
  releasePreview()
  releaseSettings()
})

test('共享文件的异步异常通过 sourceNamespace 定位到对应 FileSystem', async t => {
  const { context } = await createLifecycle(t)
  const original = context.fileSystem
  const errors = []
  const create = key => new original.constructor({
    ...original.params,
    sourceNamespace: key,
    onRuntimeError: error => errors.push([key, error.message]),
  })
  const a = create('preview'), b = create('settings')
  a.filesMap['shared.ts'] = {}
  b.filesMap['shared.ts'] = {}
  a.setupErrorListeners()
  b.setupErrorListeners()
  try {
    const error = new Error('only settings')
    error.stack = 'Error: only settings\n at _mybricks_ai/settings/shared.ts:1:1'
    window.dispatchEvent(new window.ErrorEvent('error', { error }))
    assert.deepEqual(errors, [['settings', 'only settings']])
  } finally {
    a.teardownErrorListeners()
    b.teardownErrorListeners()
  }
})
