import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import less from 'less'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

function setup(t) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  const saved = new Map()
  for (const name of ['window', 'document', 'Element', 'HTMLElement', 'HTMLUnknownElement', 'HTMLInputElement', 'HTMLImageElement', 'SVGElement', 'DOMParser', 'CSSStyleRule', 'Node']) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: dom.window[name] })
  }
  t.after(() => {
    dom.window.close()
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const overrides = new Map()
  const override = (name, value) => overrides.set(resolve(projectRoot, name), () => value)
  for (const name of ['src/mix/context/index.ts', 'src/mix/context/next.ts']) {
    overrides.set(resolve(projectRoot, name), () => { throw new Error(`Unexpected context singleton: ${name}`) })
  }
  override('src/mix/context/config.ts', { default: { getEntryFile: () => 'index.tsx', getFrontendMode: () => 'default' } })
  override('src/mix/global-context.ts', { default: {} })
  const commands = []
  const listeners = []
  const undoRedoManager = {
    execute(command) { command.execute(); commands.push(command) },
    executeBranch(command) { listeners.forEach(fn => fn()); command.execute(); commands.push(command) },
    onBranchHistoryChange(listener) { listeners.push(listener); return () => {} },
  }
  override('src/mix/editors/undoRedo.ts', { undoRedoManager })
  override('src/mix/editors/setSegment/elementChip.ts', {
    getElementLabel: () => 'node',
    buildElementStyleUpdateAiRequest: value => value,
    buildElementImageUpdateAiRequest: value => value,
    buildElementSvgUpdateAiRequest: value => value,
  })
  // 不等待输入合并计时器；被测命令仍执行真实源码/DOM 补丁。
  for (const file of ['src/utils/debounce.ts', 'src/helpers/debounce.ts']) override(file, { debounce: fn => fn })
  override('src/helpers/image.ts', { getImageSizeAtElementWidth: async () => null })
  const load = createSourceLoader(overrides)
  return { commands, load: name => load(resolve(projectRoot, name)) }
}

function instance(id, source, tag = 'div', fileName = 'index.tsx') {
  const file = { fileName, source: encodeURIComponent(source) }
  const calls = []
  const context = {
    component: { params: { id, data: { files: [file] } }, actions: {
      addUserAction: action => calls.push(['add', action]), removeUserAction: id => calls.push(['remove', id]),
    } },
    updateFile(update) {
      assert.equal(this, context)
      assert.equal(update.fileName, fileName)
      file.source = encodeURIComponent(update.content)
      calls.push(['file', update])
    },
    saveManualVersion(files) { assert.equal(this, context); calls.push(['version', files]) },
  }
  const ele = document.createElement(tag)
  const start = source.indexOf('<')
  const tagEnd = source.indexOf('>', start) + 1
  ele.dataset.loc = JSON.stringify({ files: { jsx: fileName }, jsx: { start, end: source.lastIndexOf('>') + 1 }, tag: { start, end: tagEnd } })
  document.body.append(ele)
  return { context, ele, calls, file, source, params: { id, focusArea: { ele } }, code: () => decodeURIComponent(file.source) }
}

test('SVG 尺寸工厂和图标读写使用传入实例，撤销重做保留版本保存', t => {
  const { load, commands } = setup(t)
  const style = load('src/mix/editors/styleProxy.ts')
  const a = instance('a', '<svg width="20" height="10"></svg>', 'svg')
  const b = instance('b', '<Icon style={{ fontSize: 32 }} />')
  const resize = style.genSvgResizer({ context: a.context })
  resize.value.set(a.params, { width: 80, height: 40 }, { state: 'ing' })
  resize.value.set(a.params, undefined, { state: 'finish' })
  assert.match(a.code(), /width="80"/)
  assert.equal(b.code(), b.source)
  assert.deepEqual(style.readIconSizeFromJsx(b.params, { context: b.context }), { w: 32, h: 32 })
  commands[0].undo()
  assert.equal(a.code(), a.source)
  commands[0].execute()
  assert.match(a.code(), /height="40"/)
  style.patchIconSizeInTsx(b.params, { width: 48, height: 48 }, { context: b.context })
  assert.match(b.code(), /fontSize:\s*48/)
  commands[1].undo()
  assert.equal(b.code(), b.source)
  assert.equal(a.calls.filter(([type]) => type === 'version').length, 3)
})

test('SVG 与图标替换、上传回调和撤销使用创建时注入的 context', async t => {
  const { load, commands } = setup(t)
  const style = load('src/mix/editors/styleProxy.ts')
  const a = instance('a', '<svg width="20"><path d="M0 0" /></svg>', 'svg')
  const b = instance('b', '<Icon />')
  const inputs = []
  HTMLInputElement.prototype.click = function () { inputs.push(this) }
  style.genSvgReplacer({ context: a.context }).set(a.params)
  await inputs[0].onchange({ target: { files: [{ text: async () => '<svg><circle r="4" /></svg>' }] } })
  assert.match(a.code(), /<circle/)
  assert.match(a.code(), /width="20"/)
  assert.equal(b.calls.length, 0)
  style.genIconReplacer({ context: b.context }).set(b.params)
  await inputs[1].onchange({ target: { files: [{ text: async () => '<svg><rect width="5" /></svg>' }] } })
  assert.match(b.code(), /<rect/)
  commands[1].undo()
  assert.equal(b.code(), b.source)
  commands[0].undo()
  assert.equal(a.code(), a.source)
  assert.equal(a.calls.filter(([type]) => type === 'remove').length, 1)
  assert.equal(b.calls.filter(([type]) => type === 'remove').length, 1)
})

test('图片上传后写回注入实例，撤销恢复源码和预览', async t => {
  const { load, commands } = setup(t)
  const style = load('src/mix/editors/styleProxy.ts')
  const a = instance('a', '<img src="old.png" />', 'img')
  const b = instance('b', '<img src="other.png" />', 'img')
  a.ele.src = 'old.png'
  let input
  HTMLInputElement.prototype.click = function () { input = this }
  style.genImgSrcReplacer({ context: a.context }).set({ ...a.params, env: { uploadFile: async () => ({ url: 'new.png' }) } })
  await input.onchange({ target: { files: [{}] } })
  assert.match(a.code(), /new.png/)
  assert.equal(a.ele.getAttribute('src'), 'new.png')
  assert.equal(b.code(), b.source)
  commands[0].undo()
  assert.equal(a.code(), a.source)
  assert.equal(a.ele.getAttribute('src'), 'old.png')
})

test('自由布局 inline 计划贯穿真实样式代理和历史入口，按实例写回并撤销', t => {
  const { load, commands } = setup(t)
  const { genStyleValue } = load('src/mix/editors/styleProxy.ts')
  const a = instance('a', '<div>one</div>', 'div', 'a.tsx')
  const b = instance('b', '<div>two</div>', 'div', 'b.tsx')
  for (const inst of [a, b]) {
    const proxy = genStyleValue({ id: inst.params.id, context: inst.context })
    proxy.set({ freedomPlan: { changes: [{ target: inst.ele, selector: 'inline', lessFile: '', style: { color: inst === a ? 'red' : 'blue' } }] } })
  }
  assert.match(a.code(), /red/)
  assert.match(b.code(), /blue/)
  commands[0].undo()
  assert.equal(a.code(), a.source)
  assert.match(b.code(), /blue/)
  commands[1].undo()
  assert.equal(b.code(), b.source)
})

test('内联源码辅助函数读取传入 context，线框操作登记绑定对应实例', t => {
  const { load, commands } = setup(t)
  const { default: createHandler, patchSingleElementInlineStyle } = load('src/mix/editors/style/helpers/createSetStyleHandler.ts')
  const a = instance('a', '<div>one</div>')
  const b = instance('b', '<div>two</div>')
  const patch = patchSingleElementInlineStyle(a.ele, { color: 'red' }, '', { context: a.context })
  assert.equal(patch.previousCode, a.source)
  assert.match(patch.newCode, /red/)
  const handler = createHandler(() => b.ele, (_, params) => params.style, { context: b.context })
  handler({}, { mode: 'wireframe', state: 'start' })
  handler({}, { mode: 'wireframe', state: 'ing', style: { width: 20 } })
  handler({}, { mode: 'wireframe', state: 'finish' })
  assert.equal(b.ele.style.width, '20px')
  assert.equal(a.calls.length, 0)
  assert.equal(b.calls[0][0], 'add')
  commands[0].undo()
  assert.equal(b.ele.style.width, '')
  assert.equal(b.calls[1][0], 'remove')
})


test('全局 Less 定位优先匹配新版类名前缀，避免兼容旧格式时误判文件', t => {
  const { load } = setup(t)
  window.less = less
  const { resolveGlobalAppendTarget } = load('src/mix/editors/style/helpers/prepareGlobalLessAppend.ts')
  document.body.innerHTML = '<div class="css_index__module__less--card"><span class="ant-suffix"></span></div>'
  const files = [
    { fileName: 'index.module.less', source: encodeURIComponent('.card { color: red; }') },
    { fileName: 'css_index.module.less', source: encodeURIComponent('.card { color: blue; }') },
  ]
  const ele = document.querySelector('span')
  const target = resolveGlobalAppendTarget(files, '.card .ant-suffix', ele)
  assert.equal(target.rule?.path, 'index.module.less')
  ele.dataset.loc = JSON.stringify({ files: { less: 'css_index.module.less' } })
  const legacyTarget = resolveGlobalAppendTarget(files, '.card .ant-suffix', ele)
  assert.equal(legacyTarget.rule?.path, 'css_index.module.less')
})
