import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

// 执行完整 runtime-card 模块，以宿主替身隔离 UI 库与下层渲染器。
test('runtime-card 使用各自注入的 context 和入口配置', () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' })
  const saved = new Map()
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document,
    location: dom.window.location, localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  window._sandbox_ = { helpers: { renders: {} }, config: {} }
  const mounted = new Map()
  const dependencyContexts = []
  function NextRuntime(props) {
    React.useLayoutEffect(() => {
      const fileSystem = { init(files) { this.files = files } }
      mounted.set(props.entryFile, { props, fileSystem })
      props.onMount({ fileSystem })
    }, [])
    return null
  }
  const mocks = {
    '../../../mix/global-context': { default: { events: { on: () => () => {} } } },
    './runtime-card.i18n': { runtimeCardI18n: {} },
    react: { default: React, ...React },
    '../../../mix/context/debugLogs': { debugLogs: { clearByMode() {} } },
    'react-dom': { default: {} }, antd: {}, '@ant-design/icons': {},
    '@ant-design/cssinjs': { StyleProvider: ({ children }) => children },
    dayjs: { default: {} }, './../index': { copyToClipboard() {} },
    './runtime-card.less': { default: {} }, './next-runtime': { default: NextRuntime },
    './mybricks/data-source': { DataSource: {} }, './mybricks/utils': {},
    './useDependencies': { useDependencies: ({ context }) => {
      dependencyContexts.push(context)
      return { _css: {} }
    } },
    '../runtimeMode': { createRuntimeMode: (id) => id },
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
  const Runtime = module.exports.genAIRuntime({ title: 'test', examples: [], logger: {} })
  const makeHost = () => {
    const calls = []
    return { calls, context: { component: { actions: {
      notifyFilesInfo: (...args) => calls.push(['files', ...args]),
      loaded: () => calls.push(['loaded']),
    }, events: { emit: (...args) => calls.push(['event', ...args]) } } } }
  }
  const a = makeHost(), b = makeHost(), empty = makeHost()
  const root = createRoot(document.getElementById('root'))
  try {
    const element = (host, id, files) => React.createElement(Runtime, {
      key: id, id, context: host.context, config: { getEntryFile: () => `${id}.tsx` },
      env: { edit: true }, data: { files },
    })
    React.act(() => root.render(React.createElement(React.Fragment, null,
      element(a, 'a', [{ fileName: 'a.tsx' }]),
      element(b, 'b', [{ fileName: 'b.tsx' }]), element(empty, 'empty', []))))
    assert.deepEqual(dependencyContexts, [a.context, b.context, empty.context])
    assert.equal(a.context.fileSystem, mounted.get('a.tsx').fileSystem)
    assert.equal(b.context.fileSystem, mounted.get('b.tsx').fileSystem)
    assert.notEqual(a.context.fileSystem, b.context.fileSystem)
    assert.equal(a.context.fileSystem.files[0].filename, 'a.tsx')
    assert.deepEqual(a.calls, [['files', {}]])
    assert.deepEqual(b.calls, [['files', {}]])
    assert.deepEqual(empty.calls, [['files'], ['loaded']])
    const error = new Error('instance a')
    mounted.get('a.tsx').props.onRuntimeError(error)
    assert.deepEqual(a.calls.at(-1), ['event', 'runtimeError', error])
    assert.deepEqual(b.calls, [['files', {}]])
  } finally {
    React.act(() => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
})
