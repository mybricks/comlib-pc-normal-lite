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
