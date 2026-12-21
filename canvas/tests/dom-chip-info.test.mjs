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
  const data = { files: [], components: { host: { canvasId: 'canvas-old', data: {}, inputs: {}, outputs: {} } } }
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
    data.components.host.canvasId = 'canvas-new'
    assert.match(describe({ type: 'slot', comId: 'host' }), /canvas-new/)
    for (const chip of [undefined, { type: 'slot' }, { type: 'slot', comId: 'missing' }, { type: 'dom', comId: 'host' }]) {
      assert.equal(describe(chip), build(element, chip))
      assert.match(describe(chip), /existing-extension/)
    }

    const original = '# 标题\n\n业务 **现状**\n\n```mermaid\nflowchart TD\n A --> B\n```'
    let files = [{ fileName: 'analysis/content.md', source: encodeURIComponent(original) }]
    registry.setComponentContext('host', { getSourceFiles: () => files })
    element.setAttribute('data-canvas-markdown-component-id', 'host')
    element.setAttribute('data-canvas-markdown-file', 'analysis/content.md')
    element.innerHTML = '<p>业务 <strong>现状</strong></p>'
    const paragraph = element.querySelector('p')
    paragraph.setAttribute('data-markdown-position', `${original.indexOf('业务')},${original.indexOf('\n\n```')},3,3,1,10,0`)
    const markdown = () => build(paragraph, { type: 'dom' }, dependencies.buildDomChipInfo)
    assert.match(markdown(), /Markdown 内容选区（p）/)
    assert.ok(markdown().startsWith('画布 ID 为 canvas-new，对应项目中 <一级目录>/canvas.yaml 的 id 字段。'))
    assert.match(markdown(), /analysis\/content.md/)
    assert.ok(markdown().includes(`字符范围：[${original.indexOf('业务')}, ${original.indexOf('\n\n```')})`))
    assert.doesNotMatch(markdown(), /业务|现状|选区对应 Markdown/)
    assert.match(markdown(), /源码位置：L3:C1–L3:C10（结束位置不包含）/)
    assert.doesNotMatch(markdown(), /内容摘要|codeTitle|existing-extension|LESS|JSX/)
    // 相同 DOM 在未注入的 sandbox 仍走原描述。
    assert.match(build(paragraph), /existing-extension/)
    assert.doesNotMatch(build(paragraph), /Markdown 内容选区/)
    // 文本节点也通过公共入口归一化为所属元素。
    assert.match(build(paragraph.firstChild, undefined, dependencies.buildDomChipInfo), /Markdown 内容选区/)
    paragraph.innerHTML = '<img src="data:image/png;base64,example">'
    paragraph.setAttribute('data-markdown-position', `${original.indexOf('```mermaid')},${original.length},5,8,1,4,0`)
    assert.ok(markdown().includes(`字符范围：[${original.indexOf('```mermaid')}, ${original.length})`))
    assert.match(markdown(), /源码位置：L5:C1–L8:C4（结束位置不包含）/)
    assert.doesNotMatch(markdown(), /data:image|选区 HTML|flowchart|A --> B|```/)
    assert.equal(build(paragraph.firstChild, undefined, dependencies.buildDomChipInfo), markdown().replace('（p）', '（img）'))
    paragraph.removeAttribute('data-markdown-position')
    assert.ok(markdown().includes(`字符范围：[0, ${original.length})`))
    assert.doesNotMatch(markdown(), /标题|业务|flowchart|选区对应 Markdown/)
    assert.match(markdown(), /整个文档/)
    const { documentSourceProperties } = load(source('canvas/markdown/components/MermaidMarkdown/source-position.ts'))
    const root = dom.window.document.createElement('div')
    for (const [key, value] of Object.entries(documentSourceProperties(original))) root.setAttribute(key, String(value))
    element.append(root)
    root.append(paragraph)
    assert.match(markdown(), /L1:C1–L8:C4（结束位置不包含）（整个文档）/)
    files = []
    assert.equal(markdown(), build(paragraph, { type: 'dom' }))
    files = [{ fileName: 'analysis/content.md', source: '' }]
    delete data.components.host.canvasId
    assert.equal(markdown(), build(paragraph, { type: 'dom' }))
  } finally {
    globalThis.Node = previousNode
    dom.window.close()
  }
})
