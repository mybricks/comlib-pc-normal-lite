import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import Babel from '@babel/standalone'
import less from 'less'
import { createSourceLoader, loadProjectBuilder, projectRoot } from './source-loader.mjs'

export async function createLifecycle(t) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
  const globals = { window: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  window.Babel = Babel
  window.less = less
  window._sandbox_ = { config: { componentRuntime: {} } }
  const errorsLogged = []
  const originalError = console.error
  console.error = (...args) => errorsLogged.push(args)
  let root
  t.after(async () => {
    try { if (root) await act(async () => root.unmount()) }
    finally {
      console.error = originalError
      dom.window.close()
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    }
  })

  // 宿主配置只提供 React 和基础 mybricks，无业务组件库或远程服务。
  const config = {
    getFrontendMode: () => 'default', getESLint: () => ({}),
  }
  let context
  let load
  const overrides = new Map()
  const override = (path, factory) => overrides.set(resolve(projectRoot, path), factory)
  override('src/mix/context/config.ts', () => ({ default: config, DYNAMIC_MODULE: Symbol.for('lifecycle.dynamic') }))
  override('src/mix/context/index.ts', () => ({ default: context, config }))
  override('src/mix/editors/undoRedo.ts', () => ({ undoRedoManager: { hasBranchHistory: () => false, setFileSnapshotProvider() {} } }))
  override('src/mix/eslint/monaco-language-service.ts', () => ({ getLowcodeViewStoreDatasource: () => [] }))
  override('src/mix/availableLibraries/index.ts', () => ({
    getEffectiveLibraries: () => [],
    getValidatorPlugins: ctx => {
      const { createPublicValidator } = load(resolve(projectRoot, 'src/mix/availableLibraries/public/validator.ts'))
      return [createPublicValidator(['react', 'react-dom']).validatePlugin(ctx)]
    },
  }))
  load = createSourceLoader(overrides)
  const source = path => load(resolve(projectRoot, path))
  context = source('src/mix/context/next.ts').default
  const { updateComponentFiles } = source('src/mix/agent/vibeCoding/tools/utils/files.ts')
  const { createDesignerSandbox } = source('src/mix/sandbox/create-designer-sandbox.ts')
  const { Project } = source('src/mix/sandbox/codeBase/index.ts')
  const eslint = source('src/mix/eslint/index.ts')
  const data = { files: [], _errors: [] }
  context.setComponent({ params: { data, notify: { edit() {} } }, actions: {
    notifyChanged() {}, addUserAction() {}, removeUserAction() {},
  } })
  context.getCanvasList = () => [...document.querySelectorAll('[data-widget-name]')]
  const buildProject = loadProjectBuilder({ context, createProject: options => new Project(options),
    checkVisibility: () => true, debugLogs: { get: () => [] }, eslintVerify: eslint.verify })
  const project = buildProject('生命周期项目')
  const operations = files => updateComponentFiles(files, '生命周期项目', context)
  const api = createDesignerSandbox({
    getFiles: async () => data.files.map(f => ({ path: f.fileName, content: decodeURIComponent(f.source) })),
    updateFiles: async files => operations(files.map(f => ({ fileName: f.path, content: f.content, language: 'write' }))),
    deleteFiles: async paths => operations(paths.map(fileName => ({ fileName, content: '', language: 'delete' }))),
  }, () => ({})).files
  const Render = source('src/utils/ai-code/render/next-runtime/runtime/render.tsx').default
  let vibing = false
  const props = {
    entryFile: 'App.tsx', dependencies: { react: React, mybricks: {
      comRef: component => component, DataSource: class {},
    } },
    css: new Map(), definitions: {},
    LoadingView: ({ tip }) => React.createElement('div', { 'data-loading': true }, tip),
    ErrorView: ({ error }) => React.createElement('pre', { 'data-error': true }, error.message),
    onRuntimeError: error => context.component.events.emit('runtimeError', error),
    onFileChange() {},
    onMount: ({ fileSystem }) => {
      context.fileSystem = fileSystem
      fileSystem.init(data.files.map(f => ({ ...f, filename: f.fileName })))
    },
  }
  const container = document.getElementById('root')
  root = createRoot(container)
  const render = () => root.render(React.createElement(Render, { ...props, vibing }))
  // act 等待真实 React 提交和 effect，生产编译及 FileSystem 更新均同步完成；
  // 不使用固定 sleep，不为尚未完成的任意业务请求伪造“稳定”信号。
  await act(async () => render())
  return {
    api, data, context, globalContext: source('src/mix/global-context.ts').default, project, errorsLogged, container, css: props.css,
    text: () => container.textContent,
    status: () => project.exportDesignerToMessage(),
    async write(files) { await act(async () => api.writeFiles(Object.entries(files).map(([path, content]) => ({ path, content })))) },
    async remove(...paths) { await act(async () => api.removeFiles(paths)) },
    async patch(files) { let result; await act(async () => { result = operations(files) }); return result },
    async setVibing(value) { vibing = value; await act(async () => render()) },
    async click(selector) { await act(async () => container.querySelector(selector).click()) },
    async remount() {
      await act(async () => root.unmount())
      root = createRoot(container)
      await act(async () => render())
    },
  }
}
