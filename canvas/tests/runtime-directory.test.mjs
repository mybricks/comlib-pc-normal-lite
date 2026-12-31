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
    [source('canvas/global/extension-nodes.ts'), () => ({ extensionSkillRegistry: { scheduleDevelopmentSkillRefresh() {} } })],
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

test('Skill 重命名同步关联清单，开发源码和注册 Skill 的 UI 热更新', async () => {
  const dom = new JSDOM('<div id="root"></div>')
  const saved = new Map()
  for (const [key, value] of Object.entries({
    window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const source = name => resolve(projectRoot, name)
  const config = { getFrontendMode: () => 'lingstyle-skill', getSdk: () => ({}) }
  window._sandbox_ = { config: {} }
  let saves = 0
  window._mybricksOnEdit_ = () => { saves++ }
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/basic/runtime/index.less'), () => ({ default: {} })],
    [source('canvas/components/markdown/index.tsx'), () => ({ default: () => null })],
    [source('canvas/global/sandbox/index.ts'), () => ({ getCanvasSandboxContext() {} })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/context/config.ts'), () => ({ default: config })],
    [source('src/mix/context/next.ts'), () => ({ Context: class {
      events = { on() { return () => {} } }
      config = config
    } })],
  ]))
  const canvas = load(source('canvas/global/canvasContext/index.ts')).default
  const { extensionSkillRegistry } = load(source('canvas/global/extension-nodes.ts'))
  const { CanvasSourceFiles } = load(source('canvas/global/sandbox/source-files.ts'))
  const router = new CanvasSourceFiles()
  const Runtime = load(source('canvas/basic/runtime/index.tsx')).default
  const md = name => `---\nname: ${name}\ndescription: 测试\n---`
  const ui = label => ({ title: label, runtime: () => React.createElement('span', null, label) })
  const ordinary = (name, label) => ({ id: 'ordinary', files: [{ path: 'SKILL.md', content: md(name) }], ui: ui(label) })
  const developmentId = 'builtin:skill.development.developer'
  const developerData = { _skillId: 'builtin:skill.development', _errors: [], files: [
    { fileName: 'src/SKILL.md', source: encodeURIComponent(md('shared-name')) },
    { fileName: 'src/ui/index.ts', source: encodeURIComponent('first') },
  ] }
  let developmentUI = ui('开发 UI 1')
  const developerContext = {
    component: { params: { data: developerData } },
    getRuntimeFileSystems: () => [{ filesMap: { 'src/ui/index.ts': {} }, get: () => ({ default: developmentUI }) }],
    updateFile(file) {
      if (file.fileName === 'src/ui/index.ts') developmentUI = ui(file.content)
    },
  }
  const node = (id, skillId) => ({ id, env: { slot: { type: skillId } }, data: {
    _skillId: skillId, _errors: [], files: [{ fileName: `${id}/canvas.yaml`, source: encodeURIComponent(
      `id: ${id}\ntype: shared-name # 类型\ntitle: 保留标题\noutputs: [{canvasId: peer}]\n`,
    ) }],
  } })
  const first = node('first', developmentId), second = node('second', developmentId), other = node('ordinary', 'ordinary')
  const manifest = props => decodeURIComponent(props.data.files[0].source)
  const root = createRoot(document.getElementById('root'))
  try {
    canvas.setComponentDataSource({ unassignedFiles: [] })
    extensionSkillRegistry.registerSkills([ordinary('shared-name', '普通 UI 1')])
    canvas.ensureComponentCanvas('developer', developerData._skillId, developerData)
    canvas.setComponentContext('developer', developerContext)
    await React.act(async () => root.render(React.createElement(React.Fragment, null,
      ...[first, second, other].map(props => React.createElement(Runtime, { ...props, key: props.id })),
    )))
    assert.equal(document.getElementById('root').textContent, '开发 UI 1开发 UI 1普通 UI 1')
    const originalOther = manifest(other)
    const writes = []
    for (const props of [first, second, other]) {
      const context = canvas.getComponentContext(props.id)
      context.component = { params: { id: props.id, data: props.data } }
      context.getSourceFiles = () => props.data.files
      context.updateFile = (file, options) => {
        writes.push(file.fileName)
        assert.equal(decodeURIComponent(props.data.files.find(item => item.fileName === file.fileName).source), file.content)
        if (!options?.init) window._mybricksOnEdit_()
      }
    }
    let sourceNotifications = 0
    const unsubscribe = canvas.onSourceFilesChange(() => { sourceNotifications++ })
    const savesBeforeDevelopment = saves
    await React.act(async () => {
      const result = router.updateSourceFiles([{ fileName: 'src/SKILL.md', content: md('renamed-development'), language: 'write' }])
      assert.equal(result.success, true)
    })
    assert.equal(saves, savesBeforeDevelopment + 1)
    assert.deepEqual(writes, ['first/canvas.yaml', 'second/canvas.yaml'])
    assert.equal(sourceNotifications, 1)
    for (const props of [first, second]) {
      assert.match(manifest(props), /type: renamed-development # 类型/)
      assert.match(manifest(props), /title: 保留标题/)
      assert.match(manifest(props), /canvasId: peer/)
      assert.equal(props.data._skillId, developmentId)
    }
    assert.equal(manifest(other), originalOther)
    const renamedManifest = manifest(first)
    writes.length = 0
    await React.act(async () => router.updateFile({ fileName: 'src/ui/index.ts', content: '开发 UI 2' }))
    assert.deepEqual(writes, [])
    assert.equal(sourceNotifications, 1)
    assert.equal(document.getElementById('root').textContent, '开发 UI 2开发 UI 2普通 UI 1')
    assert.equal(manifest(first), renamedManifest)
    const savesBeforeOrdinary = saves
    await React.act(async () => extensionSkillRegistry.updateSkill(ordinary('renamed-ordinary', '普通 UI 2')))
    assert.equal(saves, savesBeforeOrdinary + 1)
    assert.deepEqual(writes, ['ordinary/canvas.yaml'])
    assert.equal(sourceNotifications, 2)
    assert.match(manifest(other), /type: renamed-ordinary/)
    assert.equal(manifest(first), renamedManifest)
    assert.equal(document.getElementById('root').textContent, '开发 UI 2开发 UI 2普通 UI 2')
    writes.length = 0
    const savesBeforeUI = saves
    await React.act(async () => extensionSkillRegistry.updateSkill(ordinary('renamed-ordinary', '普通 UI 3')))
    assert.deepEqual(writes, [])
    assert.equal(sourceNotifications, 2)
    assert.equal(saves, savesBeforeUI)
    assert.equal(document.getElementById('root').textContent, '开发 UI 2开发 UI 2普通 UI 3')
    const savesBeforeDirect = saves
    await React.act(async () => {
      developerData.files.find(file => file.fileName === 'src/SKILL.md').source = encodeURIComponent(md('direct-edit'))
      developmentUI = ui('开发 UI 3')
      extensionSkillRegistry.scheduleDevelopmentSkillRefresh()
      extensionSkillRegistry.scheduleDevelopmentSkillRefresh()
    })
    assert.equal(saves, savesBeforeDirect + 1)
    assert.deepEqual(writes, ['first/canvas.yaml', 'second/canvas.yaml'])
    assert.equal(sourceNotifications, 3)
    unsubscribe()
    assert.match(manifest(first), /type: direct-edit/)
    assert.match(manifest(second), /type: direct-edit/)
    assert.match(manifest(other), /type: renamed-ordinary/)
    assert.equal(document.getElementById('root').textContent, '开发 UI 3开发 UI 3普通 UI 3')
  } finally {
    await React.act(async () => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})
