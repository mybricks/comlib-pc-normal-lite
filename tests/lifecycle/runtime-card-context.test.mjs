import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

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
      props.onMount({ fileSystem })
    }, [])
    return null
  }
  const mocks = {
    '../../../mix/global-context': { default: { events: { on: () => { throw new Error('runtime-card 不应订阅全局事件') } }, renderStartView: () => { throw new Error('runtime-card 不应渲染启动视图') } } },
    './runtime-card.i18n': { runtimeCardI18n: {} },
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
  const makeHost = () => {
    const calls = []
    return { calls, context: { component: { actions: {
      notifyFilesInfo: () => { throw new Error('runtime-card 不应通知文件信息') },
      loaded: () => { throw new Error('runtime-card 不应通知加载完成') },
    }, events: { emit: (...args) => calls.push(['event', ...args]) } } } }
  }
  const a = makeHost(), b = makeHost(), empty = makeHost(), customEmpty = makeHost()
  const root = createRoot(document.getElementById('root'))
  try {
    const element = (host, id, files, renderEmpty) => React.createElement(Runtime, {
      key: id, id, context: host.context, config: { getEntryFile: () => `${id}.tsx` },
      env: { edit: true }, data: { files }, activeEnv: 'mock', runtimeMode: `${id}_edit`, renderEmpty,
    })
    React.act(() => root.render(React.createElement(React.Fragment, null,
      element(a, 'a', [{ fileName: 'a.tsx' }], () => { throw new Error('有文件时不应渲染空状态') }),
      element(b, 'b', [{ fileName: 'b.tsx' }]), element(empty, 'empty', []),
      element(customEmpty, 'custom-empty', [], () => React.createElement('span', null, '自定义空状态')))))
    assert.deepEqual(dependencyContexts, [a.context, b.context, empty.context, customEmpty.context])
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
        id: 'mix', context: mixContext, config: { getEntryFile: () => 'mix.tsx' },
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
