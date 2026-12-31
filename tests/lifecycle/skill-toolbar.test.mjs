import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

test('skill toolbar starts and stops page debugging', async () => {
  const dom = new JSDOM('<div id="root"></div>')
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const path = file => resolve(projectRoot, file)
  const base = 'src/utils/ai-code/render/mybricks'
  const calls = []
  const config = { getOnDebug: () => value => calls.push(value), getDefaultDebugEnv: () => 'prod', getDisallowedDebugEnvs: () => [] }
  const load = createSourceLoader(new Map([
    [path('src/mix/context/config.ts'), () => ({ default: config })],
    [path(base + '/lingstyle-skill/sdk.ts'), () => ({ createSDK: () => ({}) })],
    [path(base + '/utils/createLogger.ts'), () => ({ default: () => ({}) })],
    [path(base + '/index.less'), () => ({ default: {} })],
    [path(base + '/lingstyle-skill/index.less'), () => ({ default: {} })],
    [path(base + '/components/canvasWrapper/index.less'), () => ({ default: { debugStop: 'stop' } })],
  ]))
  const create = load(path(base + '/lingstyle-skill/index.tsx')).default
  const data = {}
  const context = { config, component: { params: { data }, actions: {}, events: { emit: (...args) => calls.push(args) } } }
  const module = { default: { title: 'Skill', runtime: () => React.createElement('span', null, 'Content') } }
  const root = createRoot(document.getElementById('root'))
  const render = async (env, showCanvasToolbar) => {
    const Entry = create({ context, data, env, showCanvasToolbar }, {}).appRef(module)
    await act(async () => root.render(React.createElement(Entry)))
  }
  try {
    await render({ runtime: false }, true)
    assert.equal(document.querySelector('label').textContent, 'Skill')
    await act(async () => document.querySelector('button').click())
    assert.equal(calls[0], true)
    const target = calls[1][1]
    assert.equal(target.pageIndex, 'ui')
    assert.equal(target.filename, 'ui')
    assert.equal(document.querySelector('[data-desn-page]').getAttribute('data-desn-page'), 'ui')
    assert.equal(data._activeDebugEnv, 'prod')
    await render({ runtime: true, _debugTarget: target }, true)
    assert.equal(document.querySelector('label').textContent, '调试中')
    await act(async () => document.querySelector('.stop').click())
    assert.deepEqual(calls.slice(2), [['debugTarget', undefined], false])
    await render({ runtime: false }, false)
    assert.equal(document.querySelector('button'), null)
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
})
