import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

test('canvas 注入通过 comId 查询当前关联；未命中保留默认描述及扩展', async () => {
  const source = name => resolve(projectRoot, name)
  let dependencies
  const load = createSourceLoader(new Map([
    [source('src/mix/context/next.ts'), () => ({ Context: class {} })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] })],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({
      createContextSandbox(params) {
        dependencies = params
        return { registerSandbox: async () => {} }
      },
    })],
    [source('src/helpers/normal.ts'), () => ({ safeParseJson: JSON.parse })],
    [source('src/helpers/dom/dom-info.i18n.ts'), () => ({
      domInfoI18n: new Proxy({}, { get: (_, key) => () => String(key) }),
    })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const data = { files: [], componentCanvasIds: { host: 'canvas-old' }, componentDataSources: {} }
  registry.setComponentDataSource(data)
  await load(source('canvas/global/sandbox/index.ts')).registerSandbox()
  const dom = new JSDOM('<div>hello</div>')
  const previousNode = globalThis.Node
  globalThis.Node = dom.window.Node
  try {
    const { default: build, registerDomChipInfoExtension } = load(source('src/helpers/dom/buildDomChipInfo.ts'))
    const element = dom.window.document.querySelector('div')
    registerDomChipInfoExtension(() => 'existing-extension')
    const describe = chip => build(element, chip, dependencies.buildDomChipInfo)
    assert.match(describe({ type: 'slot', comId: 'host' }), /canvas-old/)
    data.componentCanvasIds.host = 'canvas-new'
    assert.match(describe({ type: 'slot', comId: 'host' }), /canvas-new/)
    for (const chip of [undefined, { type: 'slot' }, { type: 'slot', comId: 'missing' }, { type: 'dom', comId: 'host' }]) {
      assert.equal(describe(chip), build(element, chip))
      assert.match(describe(chip), /existing-extension/)
    }
  } finally {
    globalThis.Node = previousNode
    dom.window.close()
  }
})
