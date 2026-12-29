import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

test('canvas 注入通过 comId 查询当前关联；未命中保留默认描述及扩展', async () => {
  const source = name => resolve(projectRoot, name)
  let dependencies
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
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
  const data = { files: [
    { fileName: 'old/canvas.yaml', source: encodeURIComponent('id: canvas-old\ntitle: 旧画布') },
    { fileName: 'new/canvas.yaml', source: encodeURIComponent('id: canvas-new\ntitle: 新画布') },
    { fileName: 'renamed/canvas.yaml', source: encodeURIComponent('id: canvas-new\ntitle: 迁移画布') },
  ], components: { host: { canvasId: 'canvas-old', data: {}, inputs: {}, outputs: {} } } }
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
    assert.match(describe({ type: 'slot', comId: 'host' }), /canvas-old.*old\/canvas\.yaml/)
    data.components.host.canvasId = 'canvas-new'
    assert.match(describe({ type: 'slot', comId: 'host' }), /canvas-new.*new\/canvas\.yaml/)
    registry.selectManifests(['renamed/canvas.yaml'])
    assert.match(describe({ type: 'slot', comId: 'host' }), /canvas-new.*renamed\/canvas\.yaml/)
    data.unassignedFiles[2].source = encodeURIComponent('id: canvas-new\ntitle: 修改标题')
    for (const chip of [undefined, { type: 'slot' }, { type: 'slot', comId: 'missing' }, { type: 'dom', comId: 'host' }]) {
      assert.equal(describe(chip), build(element, chip))
      assert.match(describe(chip), /existing-extension/)
    }

  } finally {
    globalThis.Node = previousNode
    dom.window.close()
  }
})

test('sendToAgent 发送触发节点和目标节点的当前清单标题', async () => {
  const { default: React } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const source = name => resolve(projectRoot, name)
  let sdk, sent
  const Markdown = () => null
  const load = createSourceLoader(new Map([
    [source('canvas/global/sandbox/index.ts'), () => ({ getCanvasSandboxContext() {} })],
    [source('canvas/basic/context.ts'), () => ({ getBasicContext: () => ({}), getBasicProps: () => ({}) })],
    [source('canvas/basic/runtime/index.less'), () => ({ default: {} })],
    [source('canvas/components/markdown/index.tsx'), () => ({ default: Markdown })],
    [source('canvas/global/extension-nodes.ts'), () => ({
      getExtensionNode: () => ({ runtime: props => { sdk = props.sdk; return null } }),
    })],
    [source('src/mix/global-context.ts'), () => ({ default: {
      sendToAgent: params => { sent = params },
    } })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const files = [
    { fileName: 'trigger/canvas.yaml', source: encodeURIComponent('id: trigger-canvas\ntitle: 触发画布') },
    { fileName: 'target/canvas.yaml', source: encodeURIComponent('id: target-canvas\ntitle: 目标画布') },
  ]
  registry.setComponentDataSource({
    files,
    components: {
      trigger: { canvasId: 'trigger-canvas', inputs: [], outputs: [] },
      target: { canvasId: 'target-canvas', inputs: [], outputs: [] },
    },
  })
  registry.createConnection({ from: { comId: 'trigger' }, to: { comId: 'target' } })
  const dom = new JSDOM('<div id="_mybricks-geo-webview_"></div>')
  const previousDocument = globalThis.document
  globalThis.document = dom.window.document
  try {
    const shadow = document.getElementById('_mybricks-geo-webview_').attachShadow({ mode: 'open' })
    shadow.innerHTML = '<div id="trigger"></div><div id="target"></div>'
    const Runtime = load(source('canvas/basic/runtime/index.tsx')).default
    renderToStaticMarkup(React.createElement(Runtime, { id: 'trigger', env: { slot: { type: 'test' } } }))
    assert.equal(sdk.components.Markdown, Markdown)
    sdk.sendToAgent({ message: '执行任务' })
    assert.deepEqual(sent.meta.chips.map(chip => chip.label), ['触发画布', '目标画布'])
    for (const chip of sent.meta.chips) assert.ok(sent.message.includes(`[[chip:${chip.id}]]`))
    assert.deepEqual(sent.meta.chips.map(chip => chip.data.comId), ['trigger', 'target'])
    files[1].source = encodeURIComponent('id: target-canvas\ntitle: 新目标标题')
    const attachments = [
      { type: 'image', content: 'data:image/png;base64,c2NyZWVuc2hvdA==' },
      { type: 'image', url: 'https://example.com/image.png' },
    ]
    sdk.sendToAgent({ message: '执行任务', attachments })
    assert.deepEqual(sent.attachments, attachments)
    assert.equal(sent.meta.chips[1].label, '新目标标题')
  } finally {
    globalThis.document = previousDocument
    dom.window.close()
  }
})
