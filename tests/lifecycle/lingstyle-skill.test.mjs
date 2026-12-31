import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

for (const extension of ['ts', 'tsx']) {
  test(`lingstyle-skill renders and updates ui/index.${extension} through a virtual entry`, async () => {
    const dom = new JSDOM('<div id="root"></div>')
    const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true }
    const saved = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    }
    const path = file => resolve(projectRoot, file)
    const messages = []
    const load = createSourceLoader(new Map([
      [path('src/mix/context/config.ts'), () => ({ default: { getSdk: () => ({}) }, DYNAMIC_MODULE: Symbol('dynamic') })],
      [path('src/utils/ai-code/render/mybricks/index.less'), () => ({ default: {} })],
      [path('src/utils/ai-code/render/mybricks/lingstyle-skill/index.less'), () => ({ default: {} })],
      [path('src/utils/ai-code/render/mybricks/components/canvasWrapper/index.less'), () => ({ default: {} })],
      [path('canvas/components/markdown/index.tsx'), () => ({ default: () => null })],
      [path('src/mix/global-context.ts'), () => ({ default: { sendToAgent: params => messages.push(params) } })],
      [path('src/utils/ai-code/render/mybricks/utils/createLogger.ts'), () => ({ default: () => ({}) })],
    ]))
    const createMyBricks = load(path('src/utils/ai-code/render/mybricks/lingstyle-skill/index.tsx')).default
    const Render = load(path('src/utils/ai-code/render/next-runtime/runtime/index.tsx')).default
    const { Events } = load(path('src/utils/events.ts'))
    const data = {}
    const events = new Events()
    const context = { component: { params: { data }, events, actions: { loaded() {} } } }
    const mybricks = { ...createMyBricks({ context, env: {}, logger: () => ({}) }), DataSource: class {} }
    const file = (filename, compiled, source = compiled) => ({ filename, compiled: encodeURIComponent(compiled), source: encodeURIComponent(source), jsDocMap: '' })
    const runtime = label => file('ui/runtime.tsx', `exports.__esModule = true; const React = require('react'); exports.default = function({ sdk }) { const [report, setReport] = React.useState(() => sdk.files.read('report.md')); React.useEffect(() => sdk.files.watch('report.md', () => setReport(sdk.files.read('report.md'))), [sdk]); return React.createElement('button', { onClick: () => sdk.sendToAgent({message: 'run'}) }, '${label}:' + (report ?? 'missing')); }`)
    const ui = title => file(`ui/index.${extension}`, `exports.__esModule = true; exports.default = { title: '${title}', runtime: require('./runtime').default };`)
    const root = createRoot(document.getElementById('root'))
    const errors = []
    try {
      const render = () => React.createElement(Render, {
        entryFile: mybricks.virtualEntry.filename, dependencies: { react: React, mybricks },
        css: new Map(), definitions: {}, vibing: false,
        LoadingView: ({ tip }) => React.createElement('span', null, tip),
        ErrorView: ({ error }) => React.createElement('span', null, error.message),
        onRuntimeError: error => errors.push(error), onFileChange() {},
        onMount: ({ fileSystem }) => {
          context.fileSystem = fileSystem
          fileSystem.init([runtime('first'), ui('First'), mybricks.virtualEntry])
        },
      })
      await act(async () => root.render(render()))
      const canvas = () => document.querySelector('[data-desn-page="ui"]')
      assert.equal(canvas().dataset.zoneFilename, 'ui')
      data._canvas = { style: { width: 740, height: 480 } }
      await act(async () => events.emit('resizePage', 'ui'))
      assert.equal(canvas().dataset.zoneFilename, 'ui')
      assert.equal(canvas().hasAttribute('data-zone-show-type'), false)
      assert.equal(document.querySelector('button').textContent, 'first:missing')
      await act(async () => context.fileSystem.update('report.md', file('report.md', '', 'report')))
      assert.equal(document.querySelector('button').textContent, 'first:report')
      await act(async () => document.querySelector('button').click())
      assert.deepEqual(messages, [{ message: 'run' }])
      await act(async () => context.fileSystem.delete('report.md'))
      assert.equal(document.querySelector('button').textContent, 'first:missing')
      await act(async () => context.fileSystem.update('ui/runtime.tsx', runtime('second')))
      assert.equal(document.querySelector('button').textContent, 'second:missing')
      await act(async () => context.fileSystem.update(`ui/index.${extension}`, ui('Second')))
      assert.equal(document.querySelector('[data-zone-title]').dataset.zoneTitle, 'Second')
      assert.equal(canvas().dataset.zoneFilename, 'ui')
      await act(async () => root.render(null))
      await act(async () => root.render(render()))
      assert.equal(canvas().dataset.zoneFilename, 'ui')
      assert.deepEqual(errors, [])
    } finally {
      await act(async () => root.unmount())
      dom.window.close()
      for (const [key, descriptor] of Object.entries(saved)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    }
  })
}
