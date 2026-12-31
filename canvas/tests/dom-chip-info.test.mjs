import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

// Canvas 宿主运行在浏览器中，Node 测试提供最小 window 环境。
globalThis.window ??= {}

test('canvas 注入通过 comId 查询当前关联；未命中保留默认描述及扩展', async () => {
  const source = name => resolve(projectRoot, name)
  let dependencies
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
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
  const data = { unassignedFiles: [
    { fileName: 'old/canvas.yaml', source: encodeURIComponent('id: host\ntitle: 旧画布') },
    { fileName: 'new/canvas.yaml', source: encodeURIComponent('id: host\ntitle: 新画布') },
    { fileName: 'renamed/canvas.yaml', source: encodeURIComponent('id: host\ntitle: 迁移画布') },
  ] }
  registry.setComponentDataSource(data)
  registry.setComponentContext('host', {})
  registry.selectManifests()
  const sandbox = load(source('canvas/global/sandbox/index.ts'))
  await sandbox.registerSandbox()
  const designer = sandbox.getCanvasSandboxContext().getDesigner()
  assert.deepEqual(designer.getMultiCanvasesList().map(node => node.type), ['app.prototype'])
  const { extensionSkillRegistry } = load(source('canvas/global/extension-nodes.ts'))
  const skillDevelopment = load(source('canvas/default-nodes/skill-development/index.ts')).default
  extensionSkillRegistry.registerSkills([...extensionSkillRegistry.getSkills(), skillDevelopment, {
    id: 'hidden',
    files: [{ path: 'SKILL.md', content: '---\nname: hidden\ndescription: 隐藏节点\n---' }],
    ui: { title: '隐藏节点', showInMultiCanvasesList: false, runtime: () => null },
  }])
  assert.deepEqual(designer.getMultiCanvasesList().map(node => node.type), ['app.prototype'])
  const dom = new JSDOM('<div>hello</div>')
  const previousNode = globalThis.Node
  globalThis.Node = dom.window.Node
  try {
    const { default: build, registerDomChipInfoExtension } = load(source('src/helpers/dom/buildDomChipInfo.ts'))
    const element = dom.window.document.querySelector('div')
    registerDomChipInfoExtension(() => 'existing-extension')
    const describe = chip => build(element, chip, dependencies.buildDomChipInfo)
    assert.equal(describe({ type: 'slot', comId: 'host' }), '画布节点：旧画布\n对应目录：old/')
    registry.selectManifests(['new/canvas.yaml'])
    assert.equal(describe({ type: 'slot', comId: 'host' }), '画布节点：新画布\n对应目录：new/')
    registry.selectManifests(['renamed/canvas.yaml'])
    assert.equal(describe({ type: 'slot', comId: 'host' }), '画布节点：迁移画布\n对应目录：renamed/')
    data.unassignedFiles[2].source = encodeURIComponent('id: host\ntitle: 修改标题')
    for (const chip of [undefined, { type: 'slot' }, { type: 'slot', comId: 'missing' }, { type: 'dom', comId: 'host' }]) {
      assert.equal(describe(chip), build(element, chip))
      assert.match(describe(chip), /existing-extension/)
    }

  } finally {
    globalThis.Node = previousNode
    dom.window.close()
  }
})

test('技能开发模式从当前 src 文件动态组装多画布技能', async t => {
  const previousWindow = globalThis.window
  let mode = 'lingstyle-skill'
  const externalMd = '---\nname: external-skill\ndescription: 外部技能说明\n---'
  globalThis.window = { _sandbox_: { config: {} }, LINGSTYLE_SKILLS: [{
    id: 'external-id',
    files: [{ path: 'SKILL.md', content: externalMd }],
    scripts: { run: () => 'external' },
    ui: { title: '外部节点', runtime: () => null },
  }] }
  t.after(() => { globalThis.window = previousWindow })
  const source = name => resolve(projectRoot, name)
  let plugin
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('src/mix/context/config.ts'), () => ({ default: { getFrontendMode: () => mode } })],
    [source('src/mix/context/next.ts'), () => ({ Context: class {} })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] })],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({
      createContextSandbox(params) {
        plugin = params.plugins[0]
        return { registerSandbox: async () => {} }
      },
    })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const skillMd = '---\nname: text-statistics\ndescription: 统计文本\n---\n\n# 文本统计'
  const files = [
    { fileName: 'src/SKILL.md', source: encodeURIComponent(skillMd) },
    { fileName: 'src/references/report.md', source: encodeURIComponent('报告 100%') },
    { fileName: 'src/ui/index.ts', source: encodeURIComponent('export default {}') },
    { fileName: 'src/ui/runtime.tsx', source: encodeURIComponent('export default () => null') },
    { fileName: 'src/ui/runtime.module.less', source: encodeURIComponent('.container {}') },
    { fileName: 'other/SKILL.md', source: 'other' },
  ]
  await load(source('canvas/extensions/load/index.ts')).default({ data: { unassignedFiles: files } })
  const tool = plugin.tools.find(tool => tool.name === 'call_skill_func')
  assert.throws(() => tool.validate({ skill: 'text-statistics', func: 'count' }), /未知 Skill/)
  const externalCall = { skill: 'external-skill', func: 'run' }
  tool.validate(externalCall)
  assert.equal((await tool.execute(externalCall)).output, 'external')
  assert.throws(() => tool.validate({ ...externalCall, skill: 'external-id' }), /未知 Skill/)
  registry.ensureComponentCanvas('development', 'builtin:skill.development', { files: [], _errors: [] })
  const node = { title: '文本统计', runtime: () => null }
  const count = () => 1
  const modules = { 'src/ui/index.ts': { __default: node }, 'src/scripts/count.ts': { default: count } }
  registry.setComponentContext('development', { getRuntimeFileSystems: () => [{
    filesMap: modules,
    get: path => modules[path],
  }] })
  const sandbox = load(source('canvas/global/sandbox/index.ts'))
  const designer = sandbox.getCanvasSandboxContext().getDesigner()
  const external = designer.getMultiCanvasesList().find(item => item.type === 'external-skill')
  assert.equal(external.whenToUse, '外部技能说明')
  assert.equal(external.skill.name, 'external-skill')
  assert.match(external.skill.files[0].content, /`run`/)
  assert.equal(window.LINGSTYLE_SKILLS[0].files[0].content, externalMd)
  let developmentName = 'text-statistics'
  const developmentId = 'builtin:skill.development.development'
  const getDevelopment = () => designer.getMultiCanvasesList().find(item => item.type === developmentName)
  const getAddItems = load(source('canvas/extensions/getAddItems/index.ts')).default
  const { extensionSkillRegistry } = load(source('canvas/global/extension-nodes.ts'))
  assert.ok(getAddItems().some(item => item.type === 'builtin:skill.development.development' && item.title === node.title && item.comNS === 'basic'))
  assert.equal(extensionSkillRegistry.getNode(developmentId).runtime, node.runtime)
  assert.equal(getDevelopment().whenToUse, '统计文本')
  assert.equal(getDevelopment().title, '文本统计')
  assert.equal(designer.getMultiCanvasesList().some(item => item.type === 'skill.development'), false)
  assert.deepEqual(getDevelopment().skill, {
    name: 'text-statistics',
    files: [
      { path: 'SKILL.md', content: skillMd },
      { path: 'references/report.md', content: '报告 100%' },
    ],
  })
  const nodeFiles = registry.getSourceFiles()
  const report = nodeFiles.find(file => file.fileName === 'src/references/report.md')
  report.fileName = 'src/scripts/count.ts'
  report.source = encodeURIComponent('export default () => 1')
  assert.deepEqual(getDevelopment().skill.files.map(file => file.path), ['SKILL.md'])
  assert.equal(extensionSkillRegistry.getAgentSkills().find(skill => skill.name === 'text-statistics').scripts.count, count)
  const call = { skill: 'text-statistics', func: 'count' }
  tool.validate(call)
  assert.equal((await tool.execute(call)).output, '1')
  const md = nodeFiles.find(file => file.fileName === 'src/SKILL.md')
  developmentName = 'updated-type'
  md.source = encodeURIComponent(skillMd.replace('name: text-statistics', 'name: updated-type'))
  node.title = '更新标题'
  assert.equal(getDevelopment().title, '更新标题')
  assert.ok(getAddItems().some(item => item.type === 'builtin:skill.development.development' && item.title === node.title))
  assert.equal(extensionSkillRegistry.getNode('text-statistics'), undefined)
  assert.equal(extensionSkillRegistry.getNode(developmentId).runtime, node.runtime)
  md.source = encodeURIComponent('')
  assert.equal(getDevelopment(), undefined)
  assert.equal(getAddItems().some(item => item.type === 'builtin:skill.development.development'), false)
  assert.equal(extensionSkillRegistry.getNode(developmentId), undefined)
  assert.throws(() => tool.validate(call), /未知 Skill/)
  md.source = encodeURIComponent(skillMd)
  developmentName = 'text-statistics'
  mode = 'default'
  assert.equal(getDevelopment(), undefined)
})

test('sendToAgent 发送触发节点和目标节点的当前清单标题', async () => {
  const { default: React } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const source = name => resolve(projectRoot, name)
  let sdk, sent
  const Markdown = props => React.createElement('div', {
    'data-canvas-markdown-file': props.path,
  }, props.content)
  const load = createSourceLoader(new Map([
    [source('canvas/global/sandbox/index.ts'), () => ({ getCanvasSandboxContext() {} })],
    [source('canvas/basic/context.ts'), () => ({ getBasicContext: () => ({}), getBasicProps: () => ({}) })],
    [source('canvas/basic/runtime/index.less'), () => ({ default: {} })],
    [source('canvas/components/markdown/index.tsx'), () => ({ default: Markdown })],
    [source('canvas/global/extension-nodes.ts'), () => ({
      extensionSkillRegistry: {
        getNode: () => ({ id: 'test', runtime: props => { sdk = props.sdk; return null } }),
        getNodes: () => [],
      },
    })],
    [source('src/mix/global-context.ts'), () => ({ default: {
      sendToAgent: params => { sent = params },
    } })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const files = [
    { fileName: 'trigger/canvas.yaml', source: encodeURIComponent('id: trigger\ntitle: 触发画布') },
    { fileName: 'target/canvas.yaml', source: encodeURIComponent('id: target\ntitle: 目标画布') },
  ]
  registry.setComponentDataSource({
    unassignedFiles: files,
  })
  registry.setComponentContext('trigger', {})
  registry.setComponentContext('target', {})
  registry.selectManifests()
  registry.createConnection({ from: { comId: 'trigger' }, to: { comId: 'target' } })
  const dom = new JSDOM('<div id="_mybricks-geo-webview_"></div>')
  const previousDocument = globalThis.document
  globalThis.document = dom.window.document
  try {
    const shadow = document.getElementById('_mybricks-geo-webview_').attachShadow({ mode: 'open' })
    shadow.innerHTML = '<div id="trigger"></div><div id="target"></div>'
    const Runtime = load(source('canvas/basic/runtime/index.tsx')).default
    renderToStaticMarkup(React.createElement(Runtime, { id: 'trigger', data: { _skillId: 'test' }, env: { slot: { type: 'test' } } }))
    const markup = renderToStaticMarkup(React.createElement(sdk.components.Markdown, {
      content: '报告', path: 'docs/report.md',
    }))
    assert.match(markup, /data-canvas-markdown-file="trigger\/docs\/report.md"/)
    const generatedMarkup = renderToStaticMarkup(React.createElement(sdk.components.Markdown, {
      content: '生成内容',
    }))
    assert.equal(generatedMarkup, '<div>生成内容</div>')
    const report = { fileName: 'trigger/docs/report.md', source: encodeURIComponent('报告') }
    files.push(report)
    const container = document.createElement('div')
    container.innerHTML = markup
    const element = container.firstElementChild
    element.setAttribute('data-markdown-position', '0,2,1,1,1,3,1')
    const { buildCanvasDomChipInfo } = load(source('canvas/global/sandbox/dom-chip-info.ts'))
    const description = buildCanvasDomChipInfo(element)
    assert.match(description, /trigger\/docs\/report.md/)
    assert.match(description, /L1:C1–L1:C3/)
    assert.match(description, /所属节点：触发画布/)
    files.push({ fileName: 'shared.md', source: encodeURIComponent('报告') })
    element.setAttribute('data-canvas-markdown-file', 'shared.md')
    assert.doesNotMatch(buildCanvasDomChipInfo(element), /所属节点/)
    files.pop()
    element.setAttribute('data-canvas-markdown-file', report.fileName)
    files.pop()
    assert.equal(buildCanvasDomChipInfo(element), undefined)
    sdk.sendToAgent({ message: '执行任务' })
    assert.deepEqual(sent.meta.chips.map(chip => chip.label), ['触发画布', '目标画布'])
    for (const chip of sent.meta.chips) assert.ok(sent.message.includes(`[[chip:${chip.id}]]`))
    assert.deepEqual(sent.meta.chips.map(chip => chip.data.comId), ['trigger', 'target'])
    files[1].source = encodeURIComponent('id: target\ntitle: 新目标标题')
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

test('技能开发预览 SDK 从测试目录读写并监听文件', async () => {
  const { default: React } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const source = name => resolve(projectRoot, name)
  let sdk, router
  const extension = {
    id: 'builtin:skill.development',
    sourceRoot: 'src',
    testRoot: 'skill-development-test',
    createDefaultCanvas: false,
    runtime: props => { sdk = props.sdk; return null },
  }
  const load = createSourceLoader(new Map([
    [source('canvas/global/sandbox/index.ts'), () => ({ getCanvasSandboxContext: () => router })],
    [source('canvas/basic/context.ts'), () => ({ getBasicContext: () => ({ config: { getSdk: () => ({}) } }) })],
    [source('canvas/basic/runtime/index.less'), () => ({ default: {} })],
    [source('canvas/components/markdown/index.tsx'), () => ({ default: props => React.createElement('div', { 'data-canvas-markdown-file': props.path }, props.content) })],
    [source('canvas/global/extension-nodes.ts'), () => ({ extensionSkillRegistry: { getNode: () => extension, getNodes: () => [extension] } })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/context/config.ts'), () => ({ default: { getSdk: () => ({}) } })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  const { CanvasSourceFiles } = load(source('canvas/global/sandbox/source-files.ts'))
  router = new CanvasSourceFiles()
  const data = { _skillId: 'builtin:skill.development', files: [{ fileName: 'src/report.md', source: encodeURIComponent('源码') }], _errors: [] }
  registry.setComponentDataSource({ unassignedFiles: [
    { fileName: 'skill-development-test/canvas.yaml', source: encodeURIComponent('id: development\ntype: skill.development') },
    { fileName: 'skill-development-test/report.md', source: encodeURIComponent('测试') },
  ] })
  registry.ensureComponentCanvas('development', 'builtin:skill.development', data)
  const Runtime = load(source('canvas/basic/runtime/index.tsx')).default
  renderToStaticMarkup(React.createElement(Runtime, { id: 'development', data, env: { slot: { type: 'builtin:skill.development' } } }))
  assert.equal(sdk.files.read('report.md'), '测试')
  const changes = []
  const cancel = sdk.files.watch('report.md', () => changes.push(sdk.files.read('report.md')))
  sdk.files.write('report.md', 'SDK 写入')
  await Promise.resolve()
  assert.equal(sdk.files.read('report.md'), 'SDK 写入')
  assert.equal(decodeURIComponent(data.files[0].source), '源码')
  router.updateFile({ fileName: 'skill-development-test/report.md', content: 'Agent 写入' })
  await Promise.resolve()
  assert.deepEqual(changes, ['测试', 'SDK 写入', 'Agent 写入'])
  cancel()
  router.updateFile({ fileName: 'skill-development-test/report.md', type: 'delete' })
  await Promise.resolve()
  assert.equal(sdk.files.read('report.md'), undefined)
  assert.equal(changes.length, 3)
  assert.match(renderToStaticMarkup(React.createElement(sdk.components.Markdown, { content: '报告', path: 'report.md' })), /skill-development-test\/report.md/)
})

test('编辑器和运行时持久化技能 ID，兼容旧名称并保留已关联的技能', async () => {
  const { default: React } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/basic/runtime/index.less'), () => ({ default: {} })],
    [source('canvas/components/markdown/index.tsx'), () => ({ default: () => null })],
    [source('canvas/global/sandbox/index.ts'), () => ({ getCanvasSandboxContext() {} })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/context/config.ts'), () => ({ default: { getSdk: () => ({}) } })],
    [source('src/mix/context/next.ts'), () => ({ Context: class {
      events = { on() {} }
      constructor(options) {
        this.config = { getSdk: () => ({}), ...options.config(this) }
      }
    } })],
    [source('src/mix/editors/index.tsx'), () => ({
      createContextEditors: () => () => ({}),
    })],
  ]))
  const canvas = load(source('canvas/global/canvasContext/index.ts')).default
  const { extensionSkillRegistry } = load(source('canvas/global/extension-nodes.ts'))
  const skill = (id, name) => ({
    id,
    files: [{ path: 'SKILL.md', content: `---\nname: ${name}\ndescription: 测试\n---` }],
    ui: {
      title: name,
      sourceRoot: id,
      runtime: () => React.createElement('span', null, id),
      config: () => ({ getEntryFile: () => id }),
    },
  })
  const first = skill('first-id', 'legacy-name')
  const second = skill('second-id', 'first-id')
  extensionSkillRegistry.registerSkills([first, second])
  let emit
  canvas.setLoadParams({ data: { unassignedFiles: [] }, listen: listener => { emit = listener } })
  const getEditors = load(source('canvas/basic/editors/index.ts')).default
  const Runtime = load(source('canvas/basic/runtime/index.tsx')).default
  const props = (id, type, data = {}) => ({
    id, env: { slot: { type } }, data: { files: [], _errors: [], ...data },
  })
  const render = props => renderToStaticMarkup(React.createElement(Runtime, props))

  const current = props('current', 'first-id')
  emit('slotCreate', { comId: current.id, type: current.env.slot.type })
  getEditors(current, {})
  assert.equal(current.data._skillId, 'first-id')
  assert.match(render(current), /first-id/)
  assert.equal(canvas.getComponentContext('current').config.getEntryFile(), 'first-id')

  const legacy = props('legacy', 'legacy-name')
  emit('slotCreate', { comId: legacy.id, type: legacy.env.slot.type })
  assert.equal(canvas.getActiveManifestPath(legacy.id), undefined)
  assert.match(render(legacy), /first-id/)
  assert.equal(legacy.data._skillId, 'first-id')

  const persisted = props('persisted', 'legacy-name', { _skillId: 'second-id' })
  getEditors(persisted, {})
  assert.match(render(persisted), /second-id/)
  assert.equal(persisted.data._skillId, 'second-id')
  assert.equal(canvas.getComponentContext('persisted').config.getEntryFile(), 'second-id')
  assert.equal(canvas.getSourceRoot(persisted.id), 'second-id')

  const missing = props('missing', 'legacy-name', { _skillId: 'removed-id' })
  getEditors(missing, {})
  assert.match(render(missing), /当前环境未加载该扩展节点/)
  assert.equal(missing.data._skillId, 'removed-id')

  const unknown = props('unknown', 'unknown-name')
  assert.match(render(unknown), /当前环境未加载该扩展节点/)
  assert.equal(Object.hasOwn(unknown.data, '_skillId'), false)
})
