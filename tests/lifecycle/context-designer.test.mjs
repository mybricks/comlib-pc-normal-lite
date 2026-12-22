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

test('Mix 与 Markdown 通过各自入口注入 Context 策略，实例缓存和刷新后继续读取实时文件', async t => {
  const { context } = await createLifecycle(t)
  const { resolve } = await import('node:path')
  const { createSourceLoader, projectRoot } = await import('./helpers/source-loader.mjs')
  const path = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [path('src/mix/context/next.ts'), () => ({ Context: context.constructor })],
  ]))
  const registry = load(path('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({ files: [
    { fileName: 'markdown/canvas.yaml', source: encodeURIComponent('id: markdown\ntype: markdown.status-quo-analysis') },
  ], components: { markdown: { canvasId: 'markdown', data: {}, inputs: {}, outputs: {} } } })
  const { getMixContext } = load(path('canvas/mix/context.ts'))
  const { getMarkdownContext, getMarkdownProps } = load(path('canvas/markdown/context.ts'))
  const mix = getMixContext({ id: 'mix', data: { files: [] } })
  const markdown = getMarkdownContext({ id: 'markdown', data: { files: [] } })
  const actions = { notifyChanged() {}, addUserAction() {}, removeUserAction() {} }
  mix.setComponent({ params: { data: { files: [] } }, actions })
  markdown.setComponent({ params: getMarkdownProps({ id: 'markdown' }), actions })
  const designer = markdown.getDesigner()
  assert.notEqual(mix, markdown)
  assert.equal(getMarkdownContext({ id: 'markdown' }), markdown)
  assert.match(await designer.exportDesignerToMessage(), /暂无 Markdown 文档/)
  registry.getComponentData('markdown').files.push(
    { fileName: 'markdown/notes.txt', source: '' },
    { fileName: 'markdown/report.MD', source: '' },
  )
  markdown.refreshDesigner('markdown')
  assert.equal(markdown.getDesigner(), designer)
  const message = await designer.exportDesignerToMessage()
  assert.match(message, /report\.MD/)
  assert.doesNotMatch(message, /页面渲染|数据环境|notes\.txt/)
  assert.match(await mix.getDesigner().exportDesignerToMessage(), /页面渲染/)
})

test('Canvas Mix 按宿主组件 ID 查询页面，普通 Context 保留全局查询', async t => {
  const { context } = await createLifecycle(t)
  const { resolve } = await import('node:path')
  const { createSourceLoader, projectRoot } = await import('./helpers/source-loader.mjs')
  const path = name => resolve(projectRoot, name)
  const Context = context.constructor
  const load = createSourceLoader(new Map([
    [path('src/mix/context/next.ts'), () => ({ Context })],
  ]))
  const registry = load(path('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({ files: [], components: {} })
  const { getMixContext } = load(path('canvas/mix/context.ts'))
  const a = getMixContext({ id: 'mix:a', data: {} })
  const b = getMixContext({ id: 'mix:b', data: {} })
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
  a.setComponent({ params: { data: { files: [] } }, actions })
  b.setComponent({ params: { data: { files: [] } }, actions })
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
  assert.equal(getMixContext({ id: 'mix:a' }), a)
})
