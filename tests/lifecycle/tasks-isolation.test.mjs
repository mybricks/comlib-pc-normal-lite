import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

function modules() {
  const overrides = new Map()
  const override = (name, value) => overrides.set(resolve(projectRoot, name), () => value)
  override('src/helpers/i18n/index.ts', { default: values => values.zh })
  override('src/helpers/i18n/common/index.ts', { default: { taskReferencePrefix: '任务：' } })
  override('src/mix/tasks/verify-block/index.lazy.less', {})
  override('src/mix/lowcodeView/utils/css.ts', { getLazyCss: () => ({}) })
  // 禁止任务层通过直接或间接依赖读取编辑器单例。
  for (const name of ['src/mix/context/index.ts', 'src/mix/context/next.ts', 'src/mix/global-context.ts']) {
    overrides.set(resolve(projectRoot, name), () => { throw new Error(`Unexpected singleton dependency: ${name}`) })
  }
  const load = createSourceLoader(overrides)
  return name => load(resolve(projectRoot, name))
}

const documentFor = title => `# 任务列表\n\n## T-001 ${title}\n- **状态**：待验证\n- **验证条件**：确认页面\n`
function instance(title) {
  let content = documentFor(title)
  const listeners = new Set()
  const notifications = []
  const writes = []
  const messages = []
  const drafts = []
  const store = {
    getContent: () => content,
    subscribeContent: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    setContent: value => { content = value; listeners.forEach(listener => listener(value)) },
    notifyTasks: value => notifications.push(value),
  }
  const sandbox = { files: {
    read: async () => ({ content }),
    list: async () => [{ path: '.agent/tasks/TASKS.md', type: 'file' }],
    write: async file => { writes.push(file); store.setContent(file.content) },
  } }
  return { store, sandbox, listeners, notifications, writes, messages, drafts,
    services: {
      store,
      getFiles: () => [{ fileName: '.agent/tasks/TASKS.md', source: encodeURIComponent(content) }],
      getConfigDirName: () => undefined,
      getSandbox: async () => sandbox,
      sendMessage: message => messages.push(message),
      append: payload => { drafts.push(payload); return true },
      promptReason: () => '修改原因',
    },
  }
}

test('两个任务面板独立更新文档、发送消息和追加输入，过期内容不写入', async () => {
  const load = modules()
  const { createTaskPanelHost } = load('src/mix/tasks/panel-host.ts')
  const a = instance('实例 A'), b = instance('实例 B')
  const panelA = createTaskPanelHost(a.services), panelB = createTaskPanelHost(b.services)
  assert.equal(await panelA.updateStatus('T-001', '已完成'), true)
  assert.match(a.store.getContent(), /已完成/)
  assert.match(b.store.getContent(), /待验证/)
  assert.equal(b.writes.length, 0)
  panelA.sendMessage('A 消息')
  panelB.addTask('B 新任务')
  assert.deepEqual(a.messages, ['A 消息'])
  assert.equal(b.messages.length, 0)
  assert.equal(a.drafts.length, 0)
  assert.equal(b.drafts[0].meta.chips[0].data.title, 'B 新任务')
  const stale = createTaskPanelHost({ ...b.services, getFiles: () => [{ fileName: '.agent/tasks/TASKS.md', source: encodeURIComponent('旧内容') }] })
  assert.equal(await stale.updateStatus('T-001', '已完成'), false)
  assert.equal(b.writes.length, 0)
  const unavailable = createTaskPanelHost({ ...b.services, getSandbox: () => undefined })
  assert.equal(await unavailable.updateStatus('T-001', '已完成'), false)
  const fallback = createTaskPanelHost({ ...b.services, append: () => false })
  fallback.requestReason('请修改')
  assert.match(b.messages[0], /修改原因/)
  let updatedFiles
  const injected = createTaskPanelHost(b.services, async (...files) => { updatedFiles = files })
  assert.equal(await injected.updateStatus('T-001', '已完成'), true)
  assert.match(updatedFiles[0].content, /已完成/)
  assert.match(updatedFiles[1].content, /待验证/)
  assert.equal(b.writes.length, 0)
})

test('验证面板与引用按实例订阅，持久化记录隔离，卸载释放全部订阅', async t => {
  const dom = new JSDOM('<div id="a"></div><div id="b"></div>')
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const roots = []
  t.after(async () => {
    await act(async () => roots.forEach(root => root.unmount()))
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    dom.window.close()
  })
  const load = modules()
  const { createTasksManager } = load('src/mix/tasks/verify-block/index.tsx')
  const { registerTaskReferResolver } = load('src/mix/tasks/refer.tsx')
  const storageMap = new Map()
  const storage = { getItem: key => storageMap.get(key) ?? null, setItem: (key, value) => storageMap.set(key, value) }
  const a = instance('实例 A'), b = instance('实例 B')
  const make = (value, prefix) => createTasksManager({ store: value.store, storage, storageKeyPrefix: prefix })
    .createVerification({ sandbox: value.sandbox, taskPath: '.agent/tasks/TASKS.md' })
  const va = await make(a, 'project-A'), vb = await make(b, 'project-B')
  assert.equal(a.notifications[0][0].title, 'T-001 实例 A')
  const resolvers = []
  registerTaskReferResolver({ registerRefer: value => resolvers.push(value) }, a.store)
  registerTaskReferResolver({ registerRefer: value => resolvers.push(value) }, b.store)
  assert.match((await resolvers[0].resolve('T-001')).title, /实例 A/)
  assert.match((await resolvers[1].resolve('T-001')).title, /实例 B/)
  for (const [id, verification] of [['a', va], ['b', vb]]) {
    const root = createRoot(document.getElementById(id)); roots.push(root)
    await act(async () => root.render(React.createElement(verification.todoArea, { setActive() {} })))
  }
  assert.match(document.getElementById('a').textContent, /实例 A/)
  assert.match(document.getElementById('b').textContent, /实例 B/)
  await va.beforeTurn()
  await act(async () => a.store.setContent(documentFor('A 已更新')))
  await act(async () => va.afterTurn({ id: 'turn-A' }))
  assert.match(document.getElementById('a').textContent, /A 已更新/)
  assert.doesNotMatch(document.getElementById('b').textContent, /A 已更新/)
  assert.match((await resolvers[0].resolve('T-001')).title, /A 已更新/)
  assert.equal(storageMap.has('project-A:.agent/tasks/TASKS.md'), true)
  assert.equal(storageMap.has('project-B:.agent/tasks/TASKS.md'), false)
  await vb.beforeTurn()
  await act(async () => vb.afterTurn({ id: 'turn-B' }))
  assert.equal(JSON.parse(storageMap.get('project-A:.agent/tasks/TASKS.md'))[0].turnId, 'turn-A')
  assert.equal(JSON.parse(storageMap.get('project-B:.agent/tasks/TASKS.md'))[0].turnId, 'turn-B')
  await act(async () => roots.forEach(root => root.unmount()))
  roots.length = 0
  assert.equal(a.listeners.size, 0)
  assert.equal(b.listeners.size, 0)
})
