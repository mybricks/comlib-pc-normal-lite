import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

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
