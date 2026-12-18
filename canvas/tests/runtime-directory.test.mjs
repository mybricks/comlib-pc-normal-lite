import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

test('目录切换通知重挂载运行时，固定入口随新目录更新且清理订阅', async () => {
  const dom = new JSDOM('<div id="root"></div>')
  const saved = new Map()
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const mounts = [], unmounts = []
  let directory = 'untitled-u_Hygtb', listener
  const data = { get files() { return [{ fileName: `${directory}/canvas.yaml` }] } }
  const context = { component: {}, events: { on: () => () => {} } }
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('src/mix/runtime.tsx'), () => ({ default: () => null })],
    [source('src/mix/context/config.ts'), () => ({ default: { getEntryFile: () => 'index.tsx' } })],
    [source('canvas/mix/context.ts'), () => ({ getMixContext: () => context, getMixProps: () => ({ data }) })],
    [source('canvas/global/canvasContext/index.ts'), () => ({ default: {
      onDirectoryChange(id, callback) { listener = callback; return () => { listener = undefined } },
    } })],
    [source('src/mix/runtime.edit.view.tsx'), () => ({ default: ({ config }) => {
      const entry = config.getEntryFile()
      React.useLayoutEffect(() => {
        mounts.push(entry)
        return () => { unmounts.push(entry) }
      }, [])
      return React.createElement('span', null, entry)
    } })],
  ]))
  const root = createRoot(document.getElementById('root'))
  try {
    const Runtime = load(source('canvas/mix/runtime/index.tsx')).default
    await React.act(async () => root.render(React.createElement(Runtime, { id: 'u_Hygtb' })))
    await React.act(async () => { directory = 'helloworld'; listener() })
    assert.deepEqual(mounts, ['untitled-u_Hygtb/index.tsx', 'helloworld/index.tsx'])
    assert.deepEqual(unmounts, ['untitled-u_Hygtb/index.tsx'])
    assert.equal(document.querySelector('span').textContent, 'helloworld/index.tsx')
  } finally {
    await React.act(async () => root.unmount())
    assert.equal(listener, undefined)
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})
