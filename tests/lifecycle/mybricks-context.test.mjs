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
    [path('src/utils/ai-code/render/mybricks/lingstyle-skill/index.tsx'), () => ({ default: () => ({}) })],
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
  let dependencies
  const sourceCalls = []
  class BuiltinDataSource {
    constructor(...args) { sourceCalls.push(args) }
  }
  function Probe({ context, reload }) {
    dependencies = useDependencies({ context, reload, id: 'test', env: {}, data: {}, activeEnv: 'mock', dependencies: {}, DataSource: BuiltinDataSource })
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
    const local = { config: { getFrontendMode: () => 'gui_card', getFrontEndDataSouce: () => null } }
    React.act(() => root.render(React.createElement(Probe, { context: local, reload: 0 })))
    assert.deepEqual(calls.at(-1), { mode: 'gui_card', context: local })
    new dependencies.mybricks.DataSource({ path: 'dataSource.ts' })
    assert.equal(sourceCalls.at(-1)[1], 'gui_card')
    assert.deepEqual(Object.keys(sourceCalls.at(-1)[0]).sort(), ['path', 'pushLog'])
    const customCalls = []
    class CustomDataSource {
      constructor(...args) { customCalls.push(args) }
    }
    const custom = { config: { getFrontendMode: () => 'gui_card', getFrontEndDataSouce: () => CustomDataSource } }
    React.act(() => root.render(React.createElement(Probe, { context: custom, reload: 0 })))
    new dependencies.mybricks.DataSource({ path: 'dataSource.ts' })
    assert.equal(customCalls.at(-1).length, 1)
    assert.deepEqual(Object.keys(customCalls.at(-1)[0]).sort(), ['path', 'pushLog'])
    React.act(() => root.render(React.createElement(Probe, { context: local, reload: 0 })))
    const native = { config: { getFrontendMode: () => 'react-native', getFrontEndDataSouce: () => null } }
    React.act(() => root.render(React.createElement(Probe, { context: native, reload: 0 })))
    assert.deepEqual(calls.at(-1), { mode: 'react-native', context: native })
    React.act(() => root.render(React.createElement(Probe, { context: a, reload: 0 })))
    assert.deepEqual(calls.at(-1), { mode: 'lingstyle-extension', context: a })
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

test('设计态路由页和弹窗按视口挂卸载内容并保留画布外壳', () => withDOM(() => {
  const base = 'src/utils/ai-code/render/mybricks'
  const overrides = new Map(Object.entries({
    'src/helpers/i18n/common/index.ts': { default: { page: '页面', popup: '弹窗' } },
    'src/mix/context/index.ts': { config: { getFrontendMode: () => 'default', getFrontendWrapper: () => null } },
    'src/mix/context/config.ts': { DYNAMIC_MODULE: Symbol('dynamic') },
    'src/mix/context/debugLogs.ts': {},
    'src/mix/editors/undoRedo.ts': {},
    'src/mix/utils/uuid.ts': {},
    'src/hooks/useElementResizeObserver.ts': { useElementResizeObserver() {} },
    'src/utils/ai-code/css.ts': {},
    [`${base}/index.less`]: { default: {} },
    [`${base}/components/canvasWrapper/index.less`]: { default: { canvasWrapper: 'canvasWrapper', canvasToolbar: 'canvasToolbar' } },
    [`${base}/env-config-panel.tsx`]: { default: () => null },
    [`${base}/page-status.ts`]: { notifyCanvasStatuses() {} },
  }).map(([filename, exports]) => [path(filename), () => exports]))
  const load = createSourceLoader(overrides)
  const { createMyBricks } = load(path(`${base}/index.tsx`))
  const { FileSystem } = load(path('src/utils/ai-code/render/next-runtime/utils/fileSystem/index.ts'))
  const observers = []
  const originalObserver = globalThis.IntersectionObserver
  const originalResizeObserver = globalThis.ResizeObserver
  const resizeObservers = new Map()
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback }
    observe(target) {
      this.target = target
      resizeObservers.set(target, this.callback)
    }
    disconnect() { resizeObservers.delete(this.target) }
  }
  globalThis.IntersectionObserver = class {
    targets = new Set()
    constructor(callback) {
      this.callback = callback
      observers.push(this)
    }
    observe(target) { this.targets.add(target) }
    unobserve(target) { this.targets.delete(target) }
    disconnect() { this.targets.clear() }
  }
  const root = createRoot(document.getElementById('root'))
  try {
    window._sandbox_ = { config: {} }
    let loaded = false
    const context = {
      resolveActiveTheme() {},
      component: { params: { data: { _canvas: {} } }, actions: { loaded: () => { loaded = true } } },
    }
    const data = context.component.params.data
    data._canvas = {
      '/route': { cachedSize: { width: 700, height: 600 }, style: { height: 'fit-content' } },
      '/named-route': { cachedSize: { width: 800, height: 900 }, style: { width: 720, height: 500 } },
    }
    const api = createMyBricks({ env: {}, logger: () => ({}), context, data })
    const h = React.createElement
    context.fileSystem = new FileSystem({
      entryFile: 'App.tsx',
      dependencies: { react: React, mybricks: { ...api, DataSource: class {} } },
      definitions: {},
      css: new Map(),
      LoadingView: () => null,
      ErrorView: ({ error }) => h('pre', null, error.message),
      onRuntimeError: error => { throw error },
    })
    context.fileSystem.init([
      {
        filename: 'route.tsx',
        source: '',
        compiled: encodeURIComponent(`
          const { comRef } = require('mybricks');
          const { createElement: h } = require('react');
          exports.default = comRef(() => h('span', { id: 'route-content' }), { widgetName: 'RouteContent' });
          exports.NamedRoute = comRef(() => h('span', { id: 'named-route-content' }), { widgetName: 'NamedRoute' });
        `),
        jsDocMap: encodeURIComponent(JSON.stringify({
          RouteContent: { title: '订单页面' },
          NamedRoute: { title: '命名导出页面' },
        })),
      },
      {
        filename: 'popup.tsx',
        source: '',
        compiled: encodeURIComponent(`
          const { popupRef } = require('mybricks');
          const { createElement: h } = require('react');
          exports.default = popupRef(() => h('span', { id: 'popup-content' }), { widgetName: 'PopupContent' });
        `),
        jsDocMap: encodeURIComponent(JSON.stringify({ PopupContent: { title: '订单弹窗' } })),
      },
    ])
    const { default: RouteContent, NamedRoute } = context.fileSystem.get('route.tsx', {})
    const App = api.appRef(() => h(api.Routes, null,
      h(api.Route, { path: '/route', element: h(RouteContent) }),
      h(api.Route, { path: '/named-route', element: h(NamedRoute) }),
    ))

    React.act(() => root.render(h(App)))
    assert.equal(loaded, true)
    assert.equal(observers.length, 1)
    const observer = observers[0]
    const page = document.querySelector('[data-desn-page="/route"]')
    const popup = document.querySelector('[data-zone-kind="popup"]')
    const namedPage = document.querySelector('[data-desn-page="/named-route"]')
    assert.deepEqual([...observer.targets], [page, namedPage, popup])
    for (const canvas of [page, namedPage, popup]) {
      assert.equal(canvas.parentElement.classList.contains('canvasWrapper'), false)
    }
    const assertCanvasMetadata = () => {
      assert.equal(page.getAttribute('data-zone-filename'), 'route.tsx')
      assert.equal(page.getAttribute('data-widget-name'), 'RouteContent')
      assert.equal(page.getAttribute('data-canvas-tag'), 'page:route.tsx:RouteContent')
      assert.equal(page.getAttribute('data-zone-title'), '订单页面')
      assert.equal(namedPage.getAttribute('data-zone-filename'), 'route.tsx')
      assert.equal(namedPage.getAttribute('data-widget-name'), 'NamedRoute')
      assert.equal(namedPage.getAttribute('data-canvas-tag'), 'page:route.tsx:NamedRoute')
      assert.equal(namedPage.getAttribute('data-zone-title'), '命名导出页面')
      assert.equal(popup.getAttribute('data-zone-filename'), 'popup.tsx')
      assert.equal(popup.getAttribute('data-widget-name'), 'PopupContent')
      assert.equal(popup.getAttribute('data-canvas-tag'), 'popup:popup.tsx:PopupContent')
      assert.equal(popup.getAttribute('data-zone-title'), '订单弹窗')
    }
    assertCanvasMetadata()
    assert.equal(page.querySelector('#route-content'), null)
    assert.equal(popup.querySelector('#popup-content'), null)

    assert.equal(page.style.width, '700px')
    assert.equal(page.style.height, '600px')
    assert.equal(namedPage.style.width, '720px')
    assert.equal(namedPage.style.height, '500px')
    assert.equal(popup.style.height, '900px')

    const setVisible = (target, isIntersecting) => React.act(() => observer.callback([{ target, isIntersecting }]))
    setVisible(page, true)
    assert.ok(page.querySelector('#route-content'))
    assert.equal(popup.querySelector('#popup-content'), null)
    assert.equal(page.style.width, '1440px')
    assert.equal(page.style.height, 'fit-content')
    Object.defineProperty(page, 'offsetWidth', { value: 1440 })
    Object.defineProperty(page, 'offsetHeight', { value: 480, configurable: true })
    React.act(() => resizeObservers.get(page)())
    assert.deepEqual(data._canvas['/route'].cachedSize, { width: 1440, height: 480 })
    Object.defineProperty(page, 'offsetHeight', { value: 520, configurable: true })
    setVisible(page, false)
    assert.equal(page.querySelector('#route-content'), null)
    assert.equal(page.style.height, '520px')
    assert.equal(resizeObservers.has(page), false)
    assert.deepEqual(data._canvas['/route'].cachedSize, { width: 1440, height: 520 })
    setVisible(popup, true)
    assert.ok(popup.querySelector('#popup-content'))
    Object.defineProperty(popup, 'offsetWidth', { value: 1440 })
    Object.defineProperty(popup, 'offsetHeight', { value: 900 })
    setVisible(popup, false)
    assert.equal(popup.querySelector('#popup-content'), null)
    assert.deepEqual(data._canvas[popup.getAttribute('data-desn-page')].cachedSize, { width: 1440, height: 900 })
    assertCanvasMetadata()
    setVisible(page, true)
    assert.ok(page.querySelector('#route-content'))
    assert.equal(document.querySelector('[data-desn-page="/route"]'), page)
    assert.equal(page.style.height, 'fit-content')
    assertCanvasMetadata()

    const restoredData = JSON.parse(JSON.stringify(data))
    context.component.params.data = restoredData
    Object.defineProperty(page, 'offsetHeight', { value: 560, configurable: true })
    React.act(() => resizeObservers.get(page)())
    assert.deepEqual(restoredData._canvas['/route'].cachedSize, { width: 1440, height: 560 })
    assert.deepEqual(data._canvas['/route'].cachedSize, { width: 1440, height: 520 })
    assert.deepEqual(restoredData._canvas['/route'].style, { height: 'fit-content' })
    setVisible(page, false)
    assert.equal(page.style.height, '560px')

    React.act(() => root.render(null))
    assert.equal(resizeObservers.size, 0)
    context.component.params.data = JSON.parse(JSON.stringify(restoredData))
    React.act(() => root.render(h(App)))
    const remountedPage = document.querySelector('[data-desn-page="/route"]')
    assert.equal(remountedPage.style.width, '1440px')
    assert.equal(remountedPage.style.height, '560px')
    assert.equal(remountedPage.querySelector('#route-content'), null)
  } finally {
    React.act(() => root.unmount())
    if (originalResizeObserver === undefined) delete globalThis.ResizeObserver
    else globalThis.ResizeObserver = originalResizeObserver
    if (originalObserver === undefined) delete globalThis.IntersectionObserver
    else globalThis.IntersectionObserver = originalObserver
  }
  assert.equal(observers[0].targets.size, 0)
}))
