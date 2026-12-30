import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import ts from 'typescript'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'
const load = createSourceLoader(new Map())
const runtimeDataModule = load(resolve(projectRoot, 'src/utils/ai-code/render/runtime-data.ts'))
const runtimeModeModule = load(resolve(projectRoot, 'src/utils/ai-code/runtimeMode.ts'))

// 执行完整 runtime-card 模块，以宿主替身隔离 UI 库与下层渲染器。
test('runtime-card 使用各自注入的 context 和入口配置，宿主通知由 mix 运行时负责', () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' })
  const saved = new Map()
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    location: dom.window.location, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  window._sandbox_ = { helpers: { renders: {} }, config: {} }
  const mounted = new Map()
  const vibingStates = new Map()
  const dependencyContexts = []
  function NextRuntime(props) {
    vibingStates.set(props.entryFile, props.vibing)
    React.useLayoutEffect(() => {
      const fileSystem = { init(files) { this.files = files } }
      mounted.set(props.entryFile, { props, fileSystem })
      return props.onMount({ fileSystem })
    }, [])
    return null
  }
  const mocks = {
    '../../../mix/global-context': { default: { events: { on: () => { throw new Error('runtime-card 不应订阅全局事件') } }, renderStartView: () => { throw new Error('runtime-card 不应渲染启动视图') } } },
    './runtime-card.i18n': { runtimeCardI18n: { error: () => 'error' } },
    react: { default: React, ...React },
    'react-dom': { default: {} }, antd: {}, '@ant-design/icons': {},
    '@ant-design/cssinjs': { StyleProvider: ({ children }) => children },
    dayjs: { default: {} },
    './runtime-card.less': { default: {} }, './next-runtime': { default: NextRuntime },
    './mybricks/data-source': { DataSource: {} }, './mybricks/utils': {},
    './useDependencies': { useDependencies: ({ context }) => {
      dependencyContexts.push(context)
      return { _css: {} }
    } },
    './runtime-data': runtimeDataModule, '../runtimeMode': runtimeModeModule,
    '../runtime-files': { isRuntimeFile: file => file.fileName.endsWith('.tsx'), isAgentFile: () => false },
    '../../../helpers/i18n/common': { default: {} },
  }
  const source = readFileSync(new URL('../../src/utils/ai-code/render/runtime-card.tsx', import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
  } })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(name => {
    assert.notEqual(name, '../../../mix/context', 'runtime-card 不应加载 context 单例')
    assert.ok(name in mocks, `未声明的依赖：${name}`)
    return { __esModule: true, ...mocks[name] }
  }, module, module.exports)
  const Runtime = module.exports.genAIRuntime({ logger: {} })
  const makeHost = (entryFile) => {
    const calls = []
    const fileSystems = new Set()
    const runtimeErrors = new Map()
    const listeners = new Set()
    return { calls, fileSystems, runtimeErrors, listeners, context: {
      config: entryFile ? { getEntryFile: () => entryFile, getFrontendMode: () => 'default' } : undefined,
      reportRuntimeError(key, error) {
        if (error) runtimeErrors.set(key, error)
        else runtimeErrors.delete(key)
      },
      get fileSystem() { return Array.from(fileSystems)[0] },
      registerRuntimeFileSystem(fileSystem) {
        fileSystems.add(fileSystem)
        return () => fileSystems.delete(fileSystem)
      },
      component: { params: {}, actions: {
      notifyFilesInfo: () => { throw new Error('runtime-card 不应通知文件信息') },
      loaded: () => { throw new Error('runtime-card 不应通知加载完成') },
    }, events: {
      on(event, listener) { listeners.add(listener); return () => listeners.delete(listener) },
      emit: (...args) => calls.push(['event', ...args]),
    } } } }
  }
  const a = makeHost('a.tsx'), b = makeHost('b.tsx'), empty = makeHost(), customEmpty = makeHost()
  const root = createRoot(document.getElementById('root'))
  try {
    const element = (host, id, files, renderEmpty) => React.createElement(Runtime, {
      key: id, id, context: host.context,
      entryFile: host.context.config ? undefined : `${id}.tsx`,
      env: { edit: true }, data: { files }, activeEnv: 'mock', runtimeMode: `${id}_edit`, renderEmpty,
    })
    React.act(() => root.render(React.createElement(React.Fragment, null,
      element(a, 'a', [{ fileName: 'a.tsx' }], () => { throw new Error('有文件时不应渲染空状态') }),
      element(b, 'b', [{ fileName: 'b.tsx' }]), element(empty, 'empty', []),
      element(customEmpty, 'custom-empty', [], () => React.createElement('span', null, '自定义空状态')))))
    assert.deepEqual(dependencyContexts.map(context => context.component),
      [a.context, b.context, empty.context, customEmpty.context].map(context => context.component))
    assert.equal(dependencyContexts[0].fileSystem, a.context.fileSystem)
    assert.equal(dependencyContexts[1].fileSystem, b.context.fileSystem)
    assert.equal(document.getElementById('root').textContent, '自定义空状态')
    assert.equal(a.context.fileSystem, mounted.get('a.tsx').fileSystem)
    assert.equal(b.context.fileSystem, mounted.get('b.tsx').fileSystem)
    assert.notEqual(a.context.fileSystem, b.context.fileSystem)
    assert.equal(a.context.fileSystem.files[0].filename, 'a.tsx')
    assert.deepEqual(a.calls, [])
    assert.deepEqual(b.calls, [])
    assert.deepEqual(empty.calls, [])
    const error = new Error('instance a')
    mounted.get('a.tsx').props.onRuntimeError(error)
    assert.deepEqual(a.calls.at(-1), ['event', 'runtimeError', error])
    assert.deepEqual(b.calls, [])

    // 同一个宿主下两个页面各自读取自己的文件系统，卸载只释放对应实例。
    const shared = makeHost()
    const renderShared = (second = true) => React.act(() => root.render(React.createElement(React.Fragment, null,
      element(shared, 'first', [{ fileName: 'first.tsx' }]),
      second ? element(shared, 'second', [{ fileName: 'second.tsx' }]) : null)))
    renderShared()
    const [firstContext, secondContext] = dependencyContexts.slice(-2)
    assert.notEqual(firstContext, secondContext)
    assert.equal(firstContext.fileSystem, mounted.get('first.tsx').fileSystem)
    assert.equal(secondContext.fileSystem, mounted.get('second.tsx').fileSystem)
    assert.equal(shared.fileSystems.size, 2)
    renderShared(false)
    assert.equal(shared.fileSystems.size, 1)
    assert.equal(secondContext.fileSystem, undefined)
    assert.equal(shared.context.fileSystem, firstContext.fileSystem)

    // 同节点内使用稳定 runtimeKey 持久化各自状态，公共文件只保存一次。
    const node = makeHost()
    const file = (fileName, source = '') => ({ fileName, source: encodeURIComponent(source) })
    const data = { files: [
      file('preview.tsx', "import './shared'"), file('settings.tsx', "import './shared'"),
      file('shared.tsx'), file('unrelated.tsx'),
    ], _errors: [] }
    const renderKeyed = () => React.act(() => root.render(React.createElement(React.Fragment, null,
      React.createElement(Runtime, { key: 'preview', id: 'node', runtimeKey: 'preview', entryFile: 'preview.tsx', context: node.context, data, env: { edit: true } }),
      React.createElement(Runtime, { key: 'settings', id: 'node', runtimeKey: 'settings', entryFile: 'settings.tsx', context: node.context, data, env: { edit: true } }))))
    renderKeyed()
    const [preview, settings] = dependencyContexts.slice(-2)
    assert.equal(preview.component.params.data._canvas, data.runtimes.preview._canvas)
    assert.equal(settings.component.params.data._canvas, data.runtimes.settings._canvas)
    preview.component.params.data._canvas.page = { viewportId: 'desktop' }
    preview.component.params.data._debugEnvs = ['mock']
    assert.deepEqual(settings.component.params.data._canvas, {})
    assert.equal(settings.component.params.data._debugEnvs, undefined)
    assert.deepEqual(mounted.get('preview.tsx').fileSystem.files.map(file => file.filename), ['preview.tsx', 'shared.tsx'])
    assert.deepEqual(mounted.get('settings.tsx').fileSystem.files.map(file => file.filename), ['settings.tsx', 'shared.tsx'])
    assert.equal(JSON.parse(JSON.stringify(data)).runtimes.preview.files, undefined)
    const previewError = new Error('preview failure')
    mounted.get('preview.tsx').props.onRuntimeError(previewError)
    assert.equal(data.runtimes.preview._errors[0].message, 'preview failure')
    assert.deepEqual(data.runtimes.settings._errors, [])
    assert.equal(node.runtimeErrors.get('preview'), previewError)
    assert.deepEqual(node.calls, [])
    const settingsFileSystem = settings.fileSystem
    data._errors = [{ file: 'preview.tsx', message: 'compile failure', type: 'compile' }]
    React.act(() => node.listeners.forEach(listener => listener()))
    assert.equal(preview.fileSystem, undefined)
    assert.equal(settings.fileSystem, settingsFileSystem)
    assert.match(document.getElementById('root').textContent, /compile failure/)
    data._errors = []
    React.act(() => node.listeners.forEach(listener => listener()))
    assert.ok(preview.fileSystem)
    assert.equal(settings.fileSystem, settingsFileSystem)
    assert.deepEqual(data.runtimes.preview._canvas.page, { viewportId: 'desktop' })

    const previewFileSystem = preview.fileSystem
    mounted.get('preview.tsx').props.onBoundaryError(new Error('boundary error'))
    data.files.find(file => file.fileName === 'unrelated.tsx').source = encodeURIComponent('unrelated change')
    React.act(() => node.listeners.forEach(listener => listener()))
    assert.equal(preview.fileSystem, previewFileSystem)
    data.files.find(file => file.fileName === 'preview.tsx').source = encodeURIComponent("import './shared'\n// fix")
    React.act(() => node.listeners.forEach(listener => listener()))
    assert.notEqual(preview.fileSystem, previewFileSystem)
    assert.equal(settings.fileSystem, settingsFileSystem)
    assert.deepEqual(data.runtimes.preview._errors, [])
    const restored = JSON.parse(JSON.stringify(data))
    assert.deepEqual(runtimeDataModule.getRuntimeState(restored, 'preview')._canvas.page, { viewportId: 'desktop' })
    assert.deepEqual(runtimeDataModule.getRuntimeState(restored, 'settings')._canvas, {})

    const hostCalls = []
    const clearedModes = []
    const vibingListeners = new Set()
    const mixContext = makeHost().context
    mixContext.component.actions = {
      notifyFilesInfo: (...args) => hostCalls.push(['files', ...args]),
      loaded: () => hostCalls.push(['loaded']),
    }
    window._sandbox_.helpers.ensureAIPanelOpen = (id) => hostCalls.push(['open', id])
    const mixMocks = {
      react: mocks.react,
      './global-context': { default: { agentId: 'agent', renderStartView: () => null, events: {
        on: (event, listener) => {
          assert.equal(event, 'vibing')
          vibingListeners.add(listener)
          return () => vibingListeners.delete(listener)
        },
      } } },
      './../utils/ai-code': module.exports,
      '@ant-design/cssinjs': mocks['@ant-design/cssinjs'],
      antd: { ConfigProvider: ({ children }) => children },
      './context': { config: { getAllDependencies: () => ({}) } },
      './context/debugLogs': { debugLogs: { clearByMode: (...args) => clearedModes.push(args) } },
      '../utils/ai-code/runtime-files': mocks['../runtime-files'],
      '../utils/ai-code/render/runtime-data': runtimeDataModule,
      '../utils/ai-code/runtimeMode': {
        createRuntimeMode: (id, edit, activeEnv) => edit ? `${id}_edit` : `${id}_runtime_${activeEnv}`,
      },
      '../utils/ai-code/render/logger': {},
    }
    const mixSource = readFileSync(new URL('../../src/mix/runtime.tsx', import.meta.url), 'utf8')
    const mixModule = { exports: {} }
    const mixOutput = ts.transpileModule(mixSource, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true,
    } }).outputText
    new Function('require', 'module', 'exports', mixOutput)(name => {
      assert.ok(name in mixMocks, `未声明的依赖：${name}`)
      return { __esModule: true, ...mixMocks[name] }
    }, mixModule, mixModule.exports)
    const mixData = { files: [] }
    const renderMix = (files, env = { edit: true }) => {
      mixData.files = files
      React.act(() => root.render(React.createElement(mixModule.exports.default, {
        id: 'mix', context: mixContext, entryFile: 'mix.tsx',
        env, data: mixData,
      })))
    }
    renderMix([])
    assert.equal(mixData.runtimeMode, 'mix_edit')
    renderMix([{ fileName: 'mix.tsx' }])
    assert.equal(vibingListeners.size, 1)
    assert.equal(vibingStates.get('mix.tsx'), false)
    React.act(() => vibingListeners.forEach(listener => listener(true)))
    assert.equal(vibingStates.get('mix.tsx'), true)
    React.act(() => vibingListeners.forEach(listener => listener(false)))
    assert.equal(vibingStates.get('mix.tsx'), false)

    const changeFile = (filename, type) => React.act(() => {
      mounted.get('mix.tsx').props.onFileChange({ filename, type })
    })
    const initialFileSystem = mixContext.fileSystem
    changeFile('setup.ts', 'create')
    changeFile('frontend/setup.ts', 'delete')
    changeFile('mix.tsx', 'update')
    assert.equal(mixContext.fileSystem, initialFileSystem)
    changeFile('setup.ts', 'update')
    const reloadedFileSystem = mixContext.fileSystem
    assert.notEqual(reloadedFileSystem, initialFileSystem)
    changeFile('frontend/setup.ts', 'update')
    assert.notEqual(mixContext.fileSystem, reloadedFileSystem)

    renderMix([{ fileName: 'mix.tsx' }, { fileName: 'other.tsx' }])
    renderMix([])
    renderMix([{ fileName: 'mix.tsx' }])
    assert.deepEqual(hostCalls, [
      ['files'], ['loaded'], ['open', 'agent'], ['files', {}], ['files', {}], ['files'], ['files', {}],
    ])
    assert.deepEqual(clearedModes, [['mix', 'mix_edit']])
    renderMix(mixData.files, { edit: false })
    assert.equal(mixData.runtimeMode, 'mix_runtime_prod')
    mixData._activeDebugEnv = 'mock'
    renderMix(mixData.files, { edit: false })
    assert.equal(mixData.runtimeMode, 'mix_runtime_mock')
    assert.deepEqual(clearedModes, [
      ['mix', 'mix_edit'], ['mix', 'mix_runtime_prod'], ['mix', 'mix_runtime_mock'],
    ])
    React.act(() => root.render(null))
    assert.equal(vibingListeners.size, 0)
  } finally {
    React.act(() => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})

test('文件范围解析覆盖多行导入、循环依赖、样式及额外入口', () => {
  const file = (fileName, source = '') => ({ fileName, source: encodeURIComponent(source) })
  const files = [
    file('node/preview/index.tsx', "import {\n value\n} from '../shared'\nimport './index.less'"),
    file('node/shared.ts', "export { other } from './other'"),
    file('node/other.ts', "import './shared'"),
    file('node/preview/index.less', '@import (reference) "../vars.less";'),
    file('node/vars.less'),
    file('node/setup.ts', "require('./data.json')"),
    file('node/data.json'),
    file('node/settings/index.tsx'),
  ]
  assert.deepEqual(runtimeDataModule.selectRuntimeFiles(files, 'node/preview', ['node/setup.ts']).map(file => file.fileName),
    files.slice(0, 7).map(file => file.fileName))
})


test('文件范围包含 Less 编译器解析出的无后缀和动态导入', () => {
  const file = (fileName, source = '', lessDependencies) => ({ fileName, source: encodeURIComponent(source), lessDependencies })
  const files = [
    file('node/index.tsx', "import './index.less'"),
    file('node/index.less', '@import "@{theme}";', ['themes/current', 'themes/current.less']),
    file('themes/current.less', '@import "base";'),
    file('themes/base.less'),
    file('themes/unused.less'),
  ]
  assert.deepEqual(runtimeDataModule.selectRuntimeFiles(files, 'node/index.tsx').map(file => file.fileName), files.slice(0, 4).map(file => file.fileName))
})
