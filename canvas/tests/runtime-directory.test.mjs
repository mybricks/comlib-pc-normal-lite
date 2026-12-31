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
  const files = [{ fileName: `${directory}/canvas.yaml` }, { fileName: `${directory}/notes.md`, source: 'notes' }]
  const data = { files }
  const context = { component: {}, events: { on: () => () => {} } }
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.less'), () => ({ default: {} })],
    [source('src/mix/runtime.tsx'), () => ({ default: () => null })],
    [source('src/mix/context/config.ts'), () => ({ default: { getEntryFile: () => 'index.tsx' } })],
    [source('canvas/global/canvasContext/index.ts'), () => ({ default: {
      onDirectoryChange(id, callback) { listener = callback; return () => { listener = undefined } },
    } })],
    [source('src/mix/runtime.edit.view.tsx'), () => ({ default: ({ context }) => {
      const entry = context.config.getEntryFile()
      React.useLayoutEffect(() => {
        mounts.push(entry)
        return () => { unmounts.push(entry) }
      }, [])
      return React.createElement('span', null, entry)
    } })],
  ]))
  const root = createRoot(document.getElementById('root'))
  try {
    const Runtime = load(source('canvas/default-nodes/prototype/ui/runtime.tsx')).default
    const node = load(source('canvas/default-nodes/prototype/ui/index.ts')).default
    context.config = node.config(() => context.data.files)
    context.data = data
    assert.equal(context.config.getFrontendMode(), 'prototype')
    await React.act(async () => root.render(React.createElement(Runtime, {
      runtimeProps: { id: 'u_Hygtb', data },
      context,
    })))
    assert.equal(data.files.length, 2)
    await React.act(async () => {
      directory = 'helloworld'
      data.files = [{ fileName: `${directory}/canvas.yaml` }, { fileName: `${directory}/notes.md`, source: 'notes' }]
      listener()
    })
    assert.equal(data.files.length, 2)
    assert.deepEqual(mounts, ['untitled-u_Hygtb/app/index.tsx', 'helloworld/app/index.tsx'])
    assert.deepEqual(unmounts, ['untitled-u_Hygtb/app/index.tsx'])
    assert.equal(document.querySelector('span').textContent, 'helloworld/app/index.tsx')
    const restoredData = { files: [{ fileName: 'restored/canvas.yaml' }, { fileName: 'restored/notes.md', source: 'restored' }] }
    context.data = restoredData
    await React.act(async () => root.render(React.createElement(Runtime, {
      runtimeProps: { id: 'u_Hygtb', data: restoredData }, context,
    })))
    assert.equal(document.querySelector('span').textContent, 'restored/app/index.tsx')
    assert.equal(restoredData.files.length, 2)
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

test('源码根目录节点运行时使用项目入口且保留原始相对配置', async () => {
  const dom = new JSDOM('<div id="root"></div>')
  const saved = new Map()
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const source = name => resolve(projectRoot, name)
  const data = { files: [{ fileName: 'src/ui/index.ts', source: '' }] }
  let runtimeProps, fileListener
  const sdk = { files: {} }
  const context = {
    component: { events: { on(type, callback) {
      if (type === 'fileChange') fileListener = callback
      return () => { fileListener = undefined }
    } } },
    events: { on: () => () => {} },
    updateFile() { assert.equal(this, context) },
  }
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/skill-development/ui/runtime.less'), () => ({ default: {} })],
    [source('src/mix/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/global/canvasContext/index.ts'), () => ({ default: {
      getSourceRoot: () => 'src',
      onDirectoryChange: () => () => {},
    } })],
    [source('src/mix/runtime.edit.view.tsx'), () => ({ default: props => {
      runtimeProps = props
      return React.createElement('span', null, props.runtimeProps.data.files.length)
    } })],
  ]))
  const root = createRoot(document.getElementById('root'))
  try {
    const node = load(source('canvas/default-nodes/skill-development/ui/index.ts')).default
    context.config = node.config()
    await React.act(async () => root.render(React.createElement(node.runtime, {
      runtimeProps: { id: 'skill', data }, context, sdk,
    })))
    assert.equal(context.config.getEntryFile(), 'ui')
    assert.equal(runtimeProps.context.config.getEntryFile(), 'src/ui')
    assert.equal(runtimeProps.context.config.getFrontendMode(), 'lingstyle-skill')
    assert.equal(runtimeProps.context.config.getFrontendModeConfig().getSDK(), sdk)
    assert.equal(runtimeProps.runtimeProps.data, data)
    runtimeProps.context.updateFile({})
    await React.act(async () => {
      data.files.push({ fileName: 'src/ui/runtime.tsx', source: '' })
      fileListener()
    })
    assert.equal(document.querySelector('span').textContent, '2')
  } finally {
    await React.act(async () => root.unmount())
    assert.equal(fileListener, undefined)
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

test('技能预览和调试使用 UI 入口路径作为页面标识', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server')
  const source = name => resolve(projectRoot, name)
  const debugCalls = []
  let onDebug
  const load = createSourceLoader(new Map([
    [source('src/mix/context/config.ts'), () => ({ default: {} })],
    [source('src/utils/ai-code/render/mybricks/index.less'), () => ({ default: {} })],
    [source('src/utils/ai-code/render/mybricks/lingstyle-skill/index.less'), () => ({ default: {} })],
    [source('src/utils/ai-code/render/mybricks/lingstyle-skill/sdk.ts'), () => ({ createSDK: () => ({}) })],
    [source('src/utils/ai-code/render/mybricks/utils/createLogger.ts'), () => ({ default: () => ({}) })],
    [source('src/utils/ai-code/render/mybricks/utils/togglePageDebug.ts'), () => ({
      default: (...args) => debugCalls.push(args),
    })],
    [source('src/utils/ai-code/render/mybricks/components/canvasWrapper/index.tsx'), () => ({
      default: props => {
        onDebug = props.onDebug
        return React.createElement(React.Fragment, null, props.children)
      },
    })],
  ]))
  const createMyBricks = load(source('src/utils/ai-code/render/mybricks/lingstyle-skill/index.tsx')).default
  const props = { context: {}, env: { runtime: false }, data: {}, comId: 'skill' }
  const ui = { title: '技能预览', runtime: () => React.createElement('span', null, '预览内容') }
  for (const entryFile of ['ui', 'src/ui']) {
    const { appRef } = createMyBricks(props, undefined, entryFile)
    const Entry = appRef({ default: ui })
    const markup = renderToStaticMarkup(React.createElement(Entry))
    assert.ok(markup.includes(`data-desn-page="${entryFile}"`))
    assert.ok(markup.includes(`data-zone-filename="${entryFile}"`))
    assert.match(markup, /预览内容/)
    onDebug()
    assert.equal(debugCalls.at(-1)[4], entryFile)
    assert.equal(debugCalls.at(-1)[5], ui.title)
  }
})
