import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

const path = name => resolve(projectRoot, name)

function withDOM(run) {
  const dom = new JSDOM('<div id="root"></div>')
  const saved = new Map()
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  try { run(dom) } finally {
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
}

test('useDependencies 向全部模式注入 context，同模式更换 context 时重建依赖', () => withDOM(() => {
  window._sandbox_ = { config: {} }
  let mode = 'default'
  const calls = []
  const overrides = new Map([
    [path('src/mix/global-context.ts'), () => ({ default: {} })],
    [path('src/mix/context/index.ts'), () => ({ config: {
      getFrontendMode: () => mode, getFrontEndDataSouce: () => null,
    } })],
    [path('src/mix/context/config.ts'), () => ({ DYNAMIC_MODULE: Symbol('dynamic') })],
    [path('src/utils/ai-code/render/useDependencies/windowProxyStore.ts'), () => ({ setWindowProxyDesignMode() {}, useWindowProxy() {} })],
    [path('src/utils/ai-code/render/useDependencies/mybricks-testing.ts'), () => ({ createMyBricksTesting: () => ({}) })],
  ])
  const modes = ['default', 'kds_web', 'gui_card', 'react-native', 'lingstyle-extension']
  const files = ['index.tsx', 'kds-web/index.tsx', 'gui-card-next/index.tsx', 'react-native/index.tsx', 'lingstyle-extension/index.ts']
  modes.forEach((name, index) => {
    const factory = props => { calls.push({ mode: name, context: props.context }); return {} }
    overrides.set(path(`src/utils/ai-code/render/mybricks/${files[index]}`), () => index === 0 ? { createMyBricks: factory } : { default: factory })
  })
  const { useDependencies } = createSourceLoader(overrides)(path('src/utils/ai-code/render/useDependencies/index.ts'))
  const a = {}, b = {}
  const root = createRoot(document.getElementById('root'))
  function Probe({ context, reload }) {
    useDependencies({ context, reload, id: 'test', env: {}, data: {}, activeEnv: 'mock', dependencies: {} })
    return null
  }
  try {
    modes.forEach((name, reload) => {
      mode = name
      React.act(() => root.render(React.createElement(Probe, { context: a, reload })))
      assert.deepEqual(calls.at(-1), { mode: name, context: a })
      const count = calls.length
      React.act(() => root.render(React.createElement(Probe, { context: b, reload })))
      assert.equal(calls.length, count + 1)
      assert.deepEqual(calls.at(-1), { mode: name, context: b })
    })
  } finally { React.act(() => root.unmount()) }
}))

test('页面和画布状态读取注入实例的文件、通知及选中状态', () => withDOM(() => {
  const scripts = [{ page: '/page', canvas: 'canvas', locations: [{ title: 'zone', fileName: 'page.tsx', loc: 1, scripts: [] }], scripts: [] }]
  const overrides = new Map([
    [path('src/helpers/designer.ts'), () => ({ getShadowRoot: () => document })],
    [path('src/helpers/i18n/common/index.ts'), () => ({ default: { normal: 'normal' } })],
    [path('src/utils/ai-code/interactiveScripts.ts'), () => ({
      parseInteractiveScripts: JSON.parse, parseCanvasInteractiveScripts: JSON.parse,
    })],
    [path('src/utils/ai-code/render/useDependencies/windowProxyStore.ts'), () => ({ resetWindowProxy() {} })],
  ])
  const { notifyPageStatuses, notifyCanvasStatuses } = createSourceLoader(overrides)(path('src/utils/ai-code/render/mybricks/page-status.ts'))
  document.body.insertAdjacentHTML('beforeend', '<div data-canvas-tag="canvas" data-desn-page="/page"></div>')
  const host = () => {
    const calls = []
    return { calls, context: { component: { params: { data: { files: [{
      fileName: '.agent/display-mock/interactive-scripts.yaml', source: encodeURIComponent(JSON.stringify(scripts)),
    }] } }, actions: { notifyPageStatus: (...args) => calls.push(args) } } } }
  }
  const a = host(), b = host()
  for (const notify of [context => notifyPageStatuses(context, ['/page']), notifyCanvasStatuses]) {
    notify(a.context)
    a.calls.at(-1)[1][0].items[0].switchTo()
    notify(a.context)
    assert.equal(a.calls.at(-1)[1][0].items[0].activated, true)
    notify(b.context)
    assert.equal(b.calls.at(-1)[1][0].items[0].activated, false)
  }
}))
