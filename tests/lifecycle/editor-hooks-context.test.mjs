import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import lessCompiler from 'less'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

function setup(frontendMode = 'default') {
  const overrides = new Map()
  const override = (name, value) => overrides.set(resolve(projectRoot, name), () => value)
  // hooks 及其任务工厂不允许回退到默认组件实例。
  for (const name of ['src/mix/context/index.ts', 'src/mix/context/next.ts', 'src/mix/editors/tasks-host.ts']) {
    overrides.set(resolve(projectRoot, name), () => { throw new Error(`Unexpected context singleton: ${name}`) })
  }
  const callbacks = []
  const messages = []
  const debug = []
  const globalContext = {
    agentId: 'agent', lowcodeViewState: {},
    sendToAgent: value => messages.push(value),
    canGetAgentSandbox: false,
  }
  override('src/mix/global-context.ts', { default: globalContext })
  const config = {
    getFrontendMode: () => frontendMode,
    getDisallowedDebugEnvs: () => [], getDefaultDebugEnv: () => 'mock',
    getOnDebug: () => value => debug.push(value), getWorkSpace: () => ({ coder: {} }),
  }
  override('src/mix/context/config.ts', { default: config })
  override('src/helpers/i18n/index.ts', { default: value => value.zh })
  override('src/helpers/i18n/common/index.ts', { default: {} })
  override('src/mix/editors/audit-page.i18n.ts', { auditPageI18n: {
    events: () => 'events', services: () => 'services', crScope: () => 'scope', store: () => 'store',
    message: title => title,
  } })
  const viewEvents = []
  override('src/mix/lowcodeView/index.tsx', { default: () => null, lowcodeViewEvents: { emit: (...args) => viewEvents.push(args) } })
  override('src/mix/sandbox/agent-turn-lifecycle.ts', { agentTurnLifecycle: { register: (id, callback) => callbacks.push(callback) } })
  override('src/helpers/dom/index.ts', { getClosestDomLoc: ele => ele.loc, escapeCssAttributeValue: value => value })
  override('src/mix/understand-any/shadow-styles.ts', { attachShadowStyles() {} })
  override('src/components/version-list/index.tsx', { Popconfirm() {} })
  const source = readFileSync(resolve(projectRoot, 'src/mix/editors/hooks.tsx'), 'utf8')
  const ast = ts.createSourceFile('hooks.tsx', source, ts.ScriptTarget.Latest, true)
  for (const node of ast.statements) {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text.endsWith('.less')) {
      override(resolve('src/mix/editors', node.moduleSpecifier.text), {})
    }
  }
  const load = createSourceLoader(overrides)
  return { load: name => load(resolve(projectRoot, name)), globalContext, config, callbacks, messages, debug, viewEvents }
}

function instance(id) {
  const calls = []
  const listeners = new Set()
  const data = { files: [], _showPages: [], _canvas: {}, _debugEnvs: ['mock', 'prod'] }
  const context = {
    component: { params: { id, data }, events: { emit: (...args) => calls.push(['event', ...args]) } },
    tasksContent: null,
    tasksEvents: { on(event, listener, immediate) {
      listeners.add(listener)
      if (immediate) listener(context.tasksContent)
      return () => listeners.delete(listener)
    } },
    setTasksContent(content) { assert.equal(this, context); this.tasksContent = content; listeners.forEach(fn => fn(content)); calls.push(['tasks', content]) },
    notifyUserTaskInfo(value) { assert.equal(this, context); calls.push(['notifyTasks', value]) },
    notifyChanged() { assert.equal(this, context); calls.push(['changed']) },
    updateFile(value) { assert.equal(this, context); calls.push(['file', value]) },
    saveManualVersion(value) { assert.equal(this, context); calls.push(['manual', value]) },
    saveVisualEditVersion(...args) { assert.equal(this, context); calls.push(['visual', ...args]) },
    audit: { get: value => ({ id, ...value }) },
  }
  const props = { id, name: id, data, context }
  return { context, props, data, calls, listeners }
}

const servicesFor = hooks => hooks['@lowcode'].render({ model: { runtime: { id: 'test-view' } }, data: { files: [] } }, {}).props.services

test('hooks 使用各自 context 分发事件、调试环境、页面修改和文档审计', async () => {
  const env = setup()
  const { buildHooks } = env.load('src/mix/editors/hooks.tsx')
  const a = instance('a'), b = instance('b')
  const ha = buildHooks(a.props), hb = buildHooks(b.props)
  const error = new Error('runtime')
  ha['@error'](error)
  hb['@debug']({}, true)
  ha['@setDebugEnv']({}, { value: 'mock' })
  hb['@setDebugEnv']({}, { value: 'invalid' })
  assert.equal(a.data._activeDebugEnv, 'mock')
  assert.equal(b.data._activeDebugEnv, 'mock')
  assert.deepEqual(a.calls.slice(0, 2), [['event', 'runtimeError', error], ['changed']])
  assert.deepEqual(b.calls.slice(0, 2), [['event', 'debugTarget', undefined], ['changed']])
  assert.deepEqual(env.debug, [false])
  ha['@showPage']('home')
  ha['@hidePage']('home')
  hb['@showPage']('other')
  ha['@resizePage']({}, { id: 'home', width: 800, height: 600 })
  assert.deepEqual(a.data._showPages, [])
  assert.deepEqual(b.data._showPages, ['other'])
  assert.deepEqual(a.data._canvas.home.style, { width: 800, height: 600 })
  assert.deepEqual(b.data._canvas, {})
  const ele = { getAttribute: () => 'page:Home.tsx' }
  assert.equal((await ha['@getDoc']({ focusArea: { ele } }, ['events'])).id, 'a')
  assert.equal((await hb['@getDoc']({ focusArea: { ele } }, ['events'])).id, 'b')
  a.data._noteRender = { "[data-canvas-tag='page:Home.tsx'] div": [{ type: 'todo', text: 'A' }] }
  assert.equal((await ha['@getComments']({ focusArea: { ele } }))[0].text, 'A')
  assert.deepEqual(await hb['@getComments']({ focusArea: { ele } }), [])
  // 两个未完成的异步审计回调也必须保留各自实例。
  const auditEle = { dataset: { zoneTitle: 'Home', zoneFilename: 'Home.tsx' } }
  let complete = 0
  const auditParams = { options: {}, onComplete: () => complete++, onError: () => assert.fail('unexpected error') }
  const pa = ha['@auditPage']({ focusArea: { ele: auditEle } }, auditParams)
  const pb = hb['@auditPage']({ focusArea: { ele: auditEle } }, auditParams)
  env.callbacks[1]({ status: 'success' })
  env.callbacks[0]({ status: 'success' })
  assert.deepEqual((await Promise.all([pa, pb])).map(value => value.id), ['a', 'b'])
  assert.equal(complete, 2)
})

test('Skill 只保存本实例的画布尺寸，单轴拖拽保留另一轴', () => {
  const { load } = setup('lingstyle-skill')
  const { buildHooks } = load('src/mix/editors/hooks.tsx')
  const a = instance('a'), b = instance('b')
  delete a.data._canvas
  const hooks = buildHooks(a.props)
  hooks['@resizePage']({}, { id: 'skill', height: 480 })
  hooks['@resizePage']({}, { id: 'skill', width: 740 })
  assert.deepEqual(a.data._canvas.skill, { style: { width: 740, height: 480 } })
  assert.deepEqual(a.calls, [['event', 'resizePage', 'skill'], ['changed'], ['event', 'resizePage', 'skill'], ['changed']])
  assert.deepEqual(b.data._canvas, {})
  assert.deepEqual(b.calls, [])
})

test('低代码服务绑定实例，重复渲染保持引用，任务状态更新使用对应文件', async t => {
  const env = setup()
  const oldWindow = globalThis.window
  globalThis.window = {}
  t.after(() => { if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow })
  const { buildHooks } = env.load('src/mix/editors/hooks.tsx')
  const a = instance('a'), b = instance('b')
  const ha = buildHooks(a.props), hb = buildHooks(b.props)
  const sa = servicesFor(ha), sb = servicesFor(hb)
  assert.equal(servicesFor(ha), sa)
  assert.notEqual(sa, sb)
  sa.setTasksContent('A')
  sb.setTasksContent('B')
  sa.updateFile({ fileName: 'a.tsx', type: 'delete' })
  sb.saveManualVersion(['b.tsx'])
  sa.saveVisualEditVersion(['a.tsx'], 'manual')
  assert.equal(a.context.tasksContent, 'A')
  assert.equal(b.context.tasksContent, 'B')
  assert.ok(a.calls.some(([type]) => type === 'file'))
  assert.ok(!b.calls.some(([type]) => type === 'file'))
  assert.deepEqual(b.calls.at(-1), ['manual', ['b.tsx']])
  assert.deepEqual(a.calls.at(-1), ['visual', ['a.tsx'], 'manual'])
  const documentFor = title => `# 任务列表\n\n## T-001 ${title}\n- **状态**：待验证\n- **验证条件**：确认页面\n`
  for (const inst of [a, b]) {
    inst.context.tasksContent = documentFor(inst.props.id)
    inst.data.files = [{ fileName: '.agent/tasks/TASKS.md', source: encodeURIComponent(inst.context.tasksContent) }]
  }
  env.globalContext.canGetAgentSandbox = true
  env.globalContext.getAgentSandbox = () => ({ files: {} })
  const writes = []
  const hostA = sa.createTaskPanelHost(async (file, previous) => writes.push({ file, previous }))
  assert.equal(await hostA.updateStatus('T-001', '已完成'), true)
  assert.match(writes[0].file.content, /T-001 a/)
  assert.equal(writes[0].previous.content, a.context.tasksContent)
  assert.match(b.context.tasksContent, /待验证/)
  a.context.setTasksContent('stale')
  assert.equal(await hostA.updateStatus('T-001', '已完成'), false)
  assert.equal(writes.length, 1)
})

test('任务工厂订阅独立，旧适配入口保留 store 和 storage 协议', () => {
  const env = setup()
  const { createEditorTasksAdapter } = env.load('src/mix/editors/createTasksHost.ts')
  const a = instance('a'), b = instance('b')
  const aa = createEditorTasksAdapter({ context: a.context }), ab = createEditorTasksAdapter({ context: b.context })
  const seen = []
  const off = aa.editorTasksStore.subscribeContent(content => seen.push(content))
  aa.editorTasksStore.setContent('a')
  ab.editorTasksStore.setContent('b')
  off()
  aa.editorTasksStore.setContent('a2')
  assert.deepEqual(seen, [null, 'a'])
  assert.equal(aa.editorTasksStore.getContent(), 'a2')
  assert.equal(ab.editorTasksStore.getContent(), 'b')
  assert.equal(a.listeners.size, 0)
  const host = aa.createEditorTasksHost()
  assert.equal(host.store, aa.editorTasksStore)
  assert.equal(host.storageKeyPrefix, 'mybricks-task-verify')
  assert.equal(typeof host.storage.getItem, 'function')
  assert.equal(typeof host.storage.setItem, 'function')
})


test('文档分析异步回调使用各自文件和文档缓存，延迟打开文档事件不串实例', async () => {
  const env = setup()
  const { buildHooks } = env.load('src/mix/editors/hooks.tsx')
  const a = instance('a'), b = instance('b')
  const ha = buildHooks(a.props), hb = buildHooks(b.props)
  const ele = { tagName: 'DIV', loc: { files: { jsx: 'Home.tsx' }, codeLine: { start: 1, end: 2 } } }
  const completed = []
  for (const [inst, hooks] of [[a, ha], [b, hb]]) {
    hooks['@updateDoc']({ id: inst.props.id, focusArea: { ele } }, { onComplete: doc => completed.push(doc.content) })
    const fileName = env.messages.at(-1).message.match(/放到 (\S+) 里/)[1]
    inst.data.files.push({ fileName, source: encodeURIComponent(inst.props.id + ' report') })
  }
  await env.callbacks[1]({ status: 'success' })
  await env.callbacks[0]({ status: 'success' })
  assert.deepEqual(completed, ['b report', 'a report'])
  assert.equal(Object.values(a.data._docs)[0].content, 'a report')
  assert.equal(Object.values(b.data._docs)[0].content, 'b report')
  assert.equal(a.calls.find(([type]) => type === 'file')[1].fileName, a.data.files[0].fileName)
  assert.equal(b.calls.find(([type]) => type === 'file')[1].fileName, b.data.files[0].fileName)
  ha['@openDocs']()
  hb['@openDocs']()
  await new Promise(resolve => setTimeout(resolve, 330))
  assert.equal(a.calls.filter(call => call[0] === 'event' && call[1] === 'openDocs').length, 1)
  assert.equal(b.calls.filter(call => call[0] === 'event' && call[1] === 'openDocs').length, 1)
})

test('现有任务适配入口继续导出同一 store 和 host 工厂', () => {
  const context = instance('legacy').context
  const calls = []
  const adapter = {
    editorTasksStore: {}, createEditorTasksHost() {}, createMyBricksHost() {},
  }
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'src/mix/context/index.ts'), () => ({ default: context })],
    [resolve(projectRoot, 'src/mix/editors/createTasksHost.ts'), () => ({ createEditorTasksAdapter: props => { calls.push(props); return adapter } })],
  ]))
  const legacy = load(resolve(projectRoot, 'src/mix/editors/tasks-host.ts'))
  assert.equal(legacy.editorTasksStore, adapter.editorTasksStore)
  assert.equal(legacy.createEditorTasksHost, adapter.createEditorTasksHost)
  assert.equal(legacy.createMyBricksHost, adapter.createMyBricksHost)
  assert.deepEqual(calls, [{ context }])
})

test('页面面板的 Figma 同步及撤销重做使用发起同步的 context', t => {
  const oldWindow = globalThis.window
  globalThis.window = { less: lessCompiler }
  t.after(() => { if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow })
  const overrides = new Map([
    [resolve(projectRoot, 'src/mix/context/config.ts'), () => ({ default: { getFrontendMode: () => 'default' } })],
    [resolve(projectRoot, 'src/mix/global-context.ts'), () => ({ default: { events: { on() {} } } })],
  ])
  for (const name of ['index.ts', 'next.ts']) {
    overrides.set(resolve(projectRoot, 'src/mix/context', name), () => assert.fail(`Unexpected context singleton: ${name}`))
  }
  const load = createSourceLoader(overrides)
  const { buildPagePanel } = load(resolve(projectRoot, 'src/mix/editors/configs/pagePanel.tsx'))
  const { undoRedoManager } = load(resolve(projectRoot, 'src/mix/editors/undoRedo.ts'))
  const a = instance('a'), b = instance('b')
  const less = '.button { color: red; }'
  const jsx = '<Button type="primary" />'
  function figmaFor(inst) {
    inst.context.getCanvasList = () => [inst.props.id]
    inst.data.files = [
      { fileName: 'index.less', source: encodeURIComponent(less) },
      { fileName: 'index.tsx', source: encodeURIComponent(jsx) },
    ]
    const category = {}
    buildPagePanel(inst.props).items({ focusArea: { dataset: {} } }, category)
    return category.items[0].items[0].value.get()
  }
  const fa = figmaFor(a), fb = figmaFor(b)
  const item = color => ({ selectors: ['.button'], value: { color } })
  const patch = { component: 'Button', props: { type: 'dashed' }, meta: { fileJsx: 'index.tsx', jsxStart: 0 } }
  assert.deepEqual(fa.getCanvasList(), ['a'])
  assert.deepEqual(fb.getCanvasList(), ['b'])
  assert.equal(fb.onSync([]), 0)
  assert.deepEqual(b.calls, [])
  assert.equal(fa.onSync([item('blue')], [patch]), 2)
  assert.equal(fb.onSync([item('green')]), 1)
  const initialA = a.calls.slice()
  assert.match(initialA[0][1].content, /color:\s*blue/)
  assert.match(initialA[1][1].content, /type="dashed"/)
  assert.deepEqual(initialA[2], ['manual', ['index.less', 'index.tsx']])
  undoRedoManager.undo()
  assert.deepEqual(a.calls, initialA)
  assert.deepEqual(b.calls[2], ['file', { fileName: 'index.less', content: less, type: undefined, updateSource: 'undo' }])
  undoRedoManager.undo()
  assert.deepEqual(a.calls.slice(3), [
    ['file', { fileName: 'index.less', content: less, type: undefined, updateSource: 'undo' }],
    ['file', { fileName: 'index.tsx', content: jsx, type: undefined, updateSource: 'undo' }],
    ['manual', ['index.less', 'index.tsx']],
  ])
  undoRedoManager.redo()
  assert.deepEqual(a.calls.slice(6), initialA)
  undoRedoManager.redo()
  assert.deepEqual(b.calls.slice(4), b.calls.slice(0, 2))
})
