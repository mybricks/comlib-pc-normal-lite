import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

test('画布 Agent 消息区分触发节点、上游和下游', t => {
  const source = name => resolve(projectRoot, name)
  const elements = new Set(['current', 'upstream', 'downstream'])
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    getElementById: () => ({ shadowRoot: { getElementById: id => elements.has(id) ? { id } : null } }),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous)
    else delete globalThis.document
  })
  let sdk
  const calls = []
  const load = createSourceLoader(new Map([
    [source('canvas/basic/context.ts'), () => ({ getBasicContext: () => ({}), getBasicProps: () => ({}) })],
    [source('canvas/basic/runtime/index.less'), () => ({ default: {} })],
    [source('canvas/components/markdown/index.tsx'), () => ({ default: () => null })],
    [source('canvas/global/sandbox/index.ts'), () => ({ getCanvasSandboxContext() {} })],
    [source('src/mix/context/config.ts'), () => ({ default: { getSdk: () => ({}) } })],
    [source('canvas/global/extension-nodes.ts'), () => ({ extensionSkillRegistry: { getNode: id => id === 'test-id' ? { id, name: 'test', runtime: props => { sdk = props.sdk; return null } } : undefined, getNodes: () => [] } })],
    [source('canvas/global/sandbox/dom-chip-info.ts'), () => ({ getCanvasDomChipTitle: ({ comId }) => comId })],
    [source('src/mix/global-context.ts'), () => ({ default: { sendToAgent: (...args) => calls.push(args) } })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const Runtime = load(source('canvas/basic/runtime/index.tsx')).default
  const nodeData = id => ({ _skillId: 'test-id', files: [{ fileName: `${id}/canvas.yaml`, source: encodeURIComponent(`id: ${id}\ntype: test`) }], _errors: [] })
  const currentData = nodeData('current')
  registry.ensureComponentCanvas('current', 'test-id', currentData)
  for (const id of ['upstream', 'downstream', 'missing']) registry.ensureComponentCanvas(id, 'test-id', nodeData(id))
  renderToStaticMarkup(React.createElement(Runtime, { id: 'current', data: currentData, env: { slot: { type: 'test' } } }))
  const connect = (from, to) => registry.createConnection({ from: { comId: from }, to: { comId: to } })
  const options = { openPanel: false }
  const existingChip = { id: 'existing' }
  const send = () => sdk.sendToAgent({ message: '执行任务', meta: { chips: [existingChip], other: true } }, options)
  const check = (index, upstream, downstream) => {
    const [{ message, meta }, sentOptions] = calls[index]
    const refs = Object.fromEntries(meta.chips.slice(1).map(chip => [chip.data.comId, `[[chip:${chip.id}]]`]))
    const describe = ids => ids.map(id => refs[id] ?? `节点 ${id}（无画布引用）`).join(' ') || '无'
    assert.equal(message, `触发节点：${refs.current}\n上游节点（连入触发节点）：${describe(upstream)}\n下游节点（由触发节点连出）：${describe(downstream)}\n执行任务`)
    assert.deepEqual(meta.chips.slice(1).map(chip => chip.data.comId), [...new Set(['current', ...upstream, ...downstream].filter(id => elements.has(id)))])
    assert.equal(meta.chips[0], existingChip)
    assert.equal(meta.other, true)
    assert.equal(sentOptions, options)
  }
  send()
  check(0, [], [])
  connect('upstream', 'current')
  send()
  check(1, ['upstream'], [])
  connect('current', 'downstream')
  connect('current', 'upstream')
  connect('current', 'missing')
  send()
  check(2, ['upstream'], ['downstream', 'upstream', 'missing'])
})

test('Agent 发送：延迟注入、固定标识、参数、接收者、返回值及异常透传', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  const context = createSourceLoader(new Map())(resolve(projectRoot, 'src/mix/global-context.ts')).default
  const send = context.sendToAgent
  assert.equal(context.canSendToAgent, false)
  assert.equal(send({ message: 'before ready' }), undefined)
  const params = { message: 'hello', meta: { chips: [] }, aiRole: 'fast' }
  const options = { openPanel: false }
  const result = Promise.resolve('sent')
  const calls = []
  const helpers = { sendToAgent(...args) {
    assert.equal(this, helpers)
    calls.push(args)
    return result
  } }
  window._sandbox_ = { helpers }
  assert.equal(context.canSendToAgent, true)
  assert.equal(send(params), result)
  assert.equal(send(params, options), result)
  assert.deepEqual(calls, [[context.agentId, params], [context.agentId, params, options]])
  assert.equal(calls[0][1], params)
  assert.equal(calls[1][2], options)
  const error = new Error('send failed')
  helpers.sendToAgent = () => { throw error }
  assert.throws(() => send(params), value => value === error)
  delete helpers.sendToAgent
  assert.equal(context.canSendToAgent, false)
})

test('Agent 输入追加：延迟注入、固定标识、接收者及返回值和异常透传', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  const context = createSourceLoader(new Map())(resolve(projectRoot, 'src/mix/global-context.ts')).default
  const append = context.appendToSender
  const payload = { message: 'draft', meta: { chips: [] }, mentionFocus: true }
  assert.equal(context.canAppendToSender, false)
  assert.equal(append(payload), undefined)
  const result = { appended: true }
  const helpers = { appendToSender(id, value) {
    assert.equal(this, helpers)
    assert.equal(id, context.agentId)
    assert.equal(value, payload)
    return result
  } }
  window._sandbox_ = { helpers }
  assert.equal(context.canAppendToSender, true)
  assert.equal(append(payload), result)
  const error = new Error('append failed')
  helpers.appendToSender = () => { throw error }
  assert.throws(() => append(payload), value => value === error)
  delete helpers.appendToSender
  assert.equal(context.canAppendToSender, false)
})

test('Agent sandbox：延迟注入、固定标识、接收者及返回值和异常透传', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  const context = createSourceLoader(new Map())(resolve(projectRoot, 'src/mix/global-context.ts')).default
  const getSandbox = context.getAgentSandbox
  assert.equal(context.canGetAgentSandbox, false)
  assert.equal(getSandbox(), undefined)
  const result = Promise.resolve({ files: {} })
  const helpers = { getAgentSandbox(id) {
    assert.equal(this, helpers)
    assert.equal(id, context.agentId)
    return result
  } }
  window._sandbox_ = { helpers }
  assert.equal(context.canGetAgentSandbox, true)
  assert.equal(getSandbox(), result)
  const error = new Error('sandbox failed')
  helpers.getAgentSandbox = () => { throw error }
  assert.throws(() => getSandbox(), value => value === error)
  delete helpers.getAgentSandbox
  assert.equal(context.canGetAgentSandbox, false)
})
