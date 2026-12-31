import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

// Canvas 宿主运行在浏览器中，Node 测试提供最小 window 环境。
globalThis.window ??= {}

function setup(path) {
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [resolve(projectRoot, 'canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
  ]))
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const content = 'id: u_abc12\ntype: app.prototype'
  const data = {
    unassignedFiles: [{ fileName: `${path}/canvas.yaml`, source: encodeURIComponent(content) },
      { fileName: `${path}/index.tsx`, source: 'source' }],
  }
  const deleted = [], created = []
  registry.setComponentDataSource(data, {
    nodeDelete({ comId }) { deleted.push(comId); registry.deleteComponent(comId) },
    nodeCreate(slot) { created.push(slot); return { comId: 'new' } },
  })
  const nodeData = { files: [], _errors: [] }
  registry.ensureComponentCanvas('u_abc12', 'builtin:app.prototype', nodeData)
  return { nodeData, registry, router: new CanvasSourceFiles(), data, content, deleted, created }
}

test('扩展节点添加菜单按全局前端模式注入技能开发节点', t => {
  const previousWindow = globalThis.window
  const componentRuntime = { mode: 'lingstyle-skill' }
  globalThis.window = { _sandbox_: { config: { componentRuntime } } }
  t.after(() => { globalThis.window = previousWindow })
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('src/utils/echarts-for-react.tsx'), () => ({ default: () => null })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/default-nodes/prototype/index.ts'), () => ({ default: { id: 'test-id', name: 'test', ui: {
      title: '测试节点', runtime: () => null,
    } } })],
  ]))
  const getAddItems = load(source('canvas/extensions/getAddItems/index.ts')).default
  assert.deepEqual(getAddItems(), [
    { type: 'test-id', comNS: 'basic', title: '测试节点' },
    { type: 'builtin:skill.development', comNS: 'basic', title: '新技能节点' },
  ])
  const { extensionSkillRegistry } = load(source('canvas/global/extension-nodes.ts'))
  assert.equal(typeof extensionSkillRegistry.getNode('builtin:skill.development').runtime, 'function')
  const config = extensionSkillRegistry.getNode('builtin:skill.development').config(() => [{ fileName: 'existing/canvas.yaml' }])
  assert.equal(config.getEntryFile(), 'ui')
  assert.equal(config.getFrontendMode(), 'lingstyle-skill')
  assert.equal(extensionSkillRegistry.getSkills().some(skill => skill.id === 'builtin:skill.development'), false)
  componentRuntime.mode = 'prototype'
  assert.deepEqual(getAddItems(), [{ type: 'test-id', comNS: 'basic', title: '测试节点' }])
  componentRuntime.mode = 'lingstyle-skill'
  extensionSkillRegistry.registerSkills([])
  assert.deepEqual(getAddItems(), [{ type: 'builtin:skill.development', comNS: 'basic', title: '新技能节点' }])
  assert.equal(typeof extensionSkillRegistry.getNode('builtin:skill.development').runtime, 'function')
  assert.deepEqual(extensionSkillRegistry.getSkills(), [])
  componentRuntime.mode = 'default'
  assert.deepEqual(getAddItems(), [])
  assert.equal(extensionSkillRegistry.getNode('builtin:skill.development'), undefined)
  componentRuntime.mode = 'lingstyle-skill'
  assert.deepEqual(getAddItems(), [{ type: 'builtin:skill.development', comNS: 'basic', title: '新技能节点' }])
})

test('宿主已有节点的清单先于组件注册被推送时不创建节点', () => {
  const { registry, router, content, created } = setup('existing')
  registry.setLoadParams({
    ...registry.getLoadParams(),
    canvas: { slots: [{ comId: 'u_abc12' }] },
  })
  const result = router.updateSourceFiles([
    { fileName: 'existing/canvas.yaml', language: 'write', content },
  ])
  assert.equal(result.success, true)
  assert.deepEqual(created, [])

  const nodeData = { files: [], _errors: [] }
  registry.ensureComponentCanvas('u_abc12', 'builtin:app.prototype', nodeData)
  assert.deepEqual(nodeData.files.map(file => file.fileName), ['existing/canvas.yaml'])
})

test('源码面板先于节点注册时，自动收到持久化源码', async () => {
  const { registry } = setup('existing')
  const snapshots = []
  const unsubscribe = registry.onSourceFilesChange(() => {
    snapshots.push(registry.getSourceFiles().map(file => file.fileName))
  })
  const data = { files: [
    { fileName: 'late/canvas.yaml', source: encodeURIComponent('id: late\ntype: app.prototype') },
    { fileName: 'late/index.tsx', source: 'source' },
  ], _errors: [] }
  registry.ensureComponentCanvas('late', 'builtin:app.prototype', data)
  await Promise.resolve()
  assert.equal(snapshots.length, 1)
  assert.ok(snapshots[0].includes('late/index.tsx'))
  registry.ensureComponentCanvas('late', 'builtin:app.prototype', data)
  await Promise.resolve()
  assert.equal(snapshots.length, 1)
  unsubscribe()
})

test('同一批节点注册只通知源码面板一次，下一批仍会刷新', async () => {
  const { registry } = setup('existing')
  const snapshots = []
  const unsubscribe = registry.onSourceFilesChange(() => {
    snapshots.push(registry.getSourceFiles().map(file => file.fileName))
  })
  for (const id of ['first', 'second', 'third']) {
    registry.ensureComponentCanvas(id, 'builtin:app.prototype', { files: [], _errors: [] })
  }
  assert.equal(snapshots.length, 0)
  await Promise.resolve()
  assert.equal(snapshots.length, 1)
  for (const id of ['first', 'second', 'third']) {
    assert.ok(snapshots[0].includes(`untitled-${id}/canvas.yaml`))
  }
  registry.ensureComponentCanvas('fourth', 'builtin:app.prototype', { files: [], _errors: [] })
  await Promise.resolve()
  assert.equal(snapshots.length, 2)
  assert.ok(snapshots[1].includes('untitled-fourth/canvas.yaml'))
  unsubscribe()
})

test('先创建正式目录再删除未命名目录，复用原组件且不混合文件', () => {
  const s = setup('untitled-u_abc12')
  s.router.updateFile({ fileName: '正式目录/index.tsx', content: 'new source' })
  s.router.updateFile({ fileName: '正式目录/canvas.yaml', content: s.content })
  s.router.updateFile({ fileName: 'untitled-u_abc12/canvas.yaml', type: 'delete' })
  assert.deepEqual(s.deleted, [])
  assert.equal(s.registry.hasComponent('u_abc12'), true)
  assert.deepEqual(s.created, [])
  assert.deepEqual(s.nodeData.files.map(f => f.fileName),
    ['正式目录/index.tsx', '正式目录/canvas.yaml'])
})

test('删除正式清单会删除宿主组件，重入回调保留源码；后续清单重新创建组件', () => {
  const s = setup('正式目录')
  s.router.updateFile({ fileName: '正式目录/canvas.yaml', type: 'delete' })
  assert.deepEqual(s.deleted, ['u_abc12'])
  assert.equal(s.registry.hasComponent('u_abc12'), false)
  assert.equal(s.data.unassignedFiles[0].fileName, '正式目录/index.tsx')
  s.router.updateFile({ fileName: '新目录/canvas.yaml', content: s.content })
  assert.equal(s.created.length, 1)
  assert.equal(s.registry.getCanvasId('新目录/canvas.yaml'), 'new')
})

test('同批目录迁移保留组件；无效清单不删除组件', () => {
  const s = setup('旧目录')
  const before = s.registry.snapshotManifests()
  s.nodeData.files.splice(0, 1, { fileName: '新目录/canvas.yaml', source: encodeURIComponent(s.content) })
  s.registry.reconcileDeletedManifests(before)
  assert.deepEqual(s.deleted, [])
  s.router.updateFile({ fileName: '新目录/canvas.yaml', content: '[invalid' })
  assert.deepEqual(s.deleted, [])
})

test('切换目录重编译已有源码，旧目录写入不接管，删除当前清单回退', () => {
  const s = setup('old')
  s.router.updateFile({ fileName: 'old/only-old.tsx', content: 'old' })
  s.registry.takePendingRefresh('u_abc12') // 已初始化的节点完成首次目录编译
  const writes = [], refreshes = []
  const runtimeFiles = { 'old/index.tsx': {}, 'old/only-old.tsx': {} }
  const fileSystem = {
    params: { entryFile: 'old/index.tsx' }, filesMap: runtimeFiles, error: new Error('旧入口错误'),
    delete(path) { delete runtimeFiles[path] },
  }
  let directoryChanges = 0
  const cancel = s.registry.onDirectoryChange('u_abc12', () => directoryChanges++)
  s.registry.setComponentContext('u_abc12', {
    fileSystem,
    component: { params: { id: 'u_abc12', data: s.nodeData } },
    getSourceFiles() { return s.nodeData.files },
    updateFile(file) { writes.push(file.fileName) },
    refreshDesigner(id) { refreshes.push(id) },
  })
  s.router.updateFile({ fileName: 'new/index.tsx', content: 'new' })
  assert.deepEqual(writes, [])
  s.router.updateFile({ fileName: 'new/canvas.yaml', content: s.content })
  assert.ok(writes.includes('new/index.tsx'))
  assert.deepEqual(refreshes, ['u_abc12'])
  assert.equal(fileSystem.params.entryFile, 'new/index.tsx')
  assert.equal(fileSystem.error, null)
  assert.deepEqual(runtimeFiles, {})
  assert.equal(directoryChanges, 1)
  assert.ok(s.nodeData.files.every(f => f.fileName.startsWith('new/')))
  assert.match(s.registry.getDuplicateManifestMessages()[0], /当前使用 new\/canvas.yaml/)
  writes.length = 0
  s.router.updateFile({ fileName: 'old/index.tsx', content: 'changed' })
  assert.deepEqual(writes, [])
  s.router.updateFile({ fileName: 'new/canvas.yaml', type: 'delete' })
  assert.deepEqual(s.deleted, [])
  assert.ok(writes.includes('old/only-old.tsx'))
  assert.equal(fileSystem.params.entryFile, 'old/index.tsx')
  assert.equal(directoryChanges, 2)
  cancel()
  assert.deepEqual(s.registry.getDuplicateManifestMessages(), [])
  assert.ok(s.nodeData.files.every(f => f.fileName.startsWith('old/')))
})

test('重写已存在的清单也能接管，重载从组件自身清单恢复选择', () => {
  const s = setup('first')
  s.router.updateFile({ fileName: 'second/canvas.yaml', content: s.content })
  s.router.updateFile({ fileName: 'first/canvas.yaml', content: s.content })
  assert.equal(s.registry.isActiveFile('first/index.tsx'), true)
  s.router.updateFile({ fileName: 'second/canvas.yaml', content: s.content })
  assert.equal(s.registry.isActiveFile('second/index.tsx'), true)
  const restored = JSON.parse(JSON.stringify(s.data))
  s.registry.setComponentDataSource(restored)
  s.registry.ensureComponentCanvas('u_abc12', 'builtin:app.prototype', JSON.parse(JSON.stringify(s.nodeData)))
  assert.equal(s.registry.isActiveFile('first/index.tsx'), false)
  assert.equal(s.registry.isActiveFile('second/index.tsx'), true)
})

test('重复提示与组件 messages 一起导出，清理后自动消失', async () => {
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('src/mix/context/next.ts'), () => ({ Context: class {} })],
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('canvas/default-nodes/skill-development/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] })],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({ createContextSandbox() {} })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({
    unassignedFiles: ['old', 'new'].map(dir => ({ fileName: `${dir}/canvas.yaml`, source: encodeURIComponent('id: u_abc12') })),
  })
  registry.setComponentContext('u_abc12', { getDesigner: () => ({ exportDesignerToMessage: async () => '组件内容' }) })
  registry.selectManifests()
  const designer = load(source('canvas/global/sandbox/index.ts')).getCanvasSandboxContext().getDesigner()
  const message = await designer.exportDesignerToMessage()
  assert.match(message, /组件内容/)
  assert.match(message, /当前使用 old\/canvas.yaml/)
  registry.getFileStorage('new/canvas.yaml').pop()
  assert.equal(await designer.exportDesignerToMessage(), '# Canvas u_abc12\n\n组件内容')
})


test('批量更新按最终清单归属转移，公共文件和失去归属的旧源码仍可读写', () => {
  const s = setup('old')
  const result = s.router.updateSourceFiles([
    { fileName: 'new/index.tsx', language: 'write', content: 'new source' },
    { fileName: 'README.md', language: 'write', content: 'shared' },
    { fileName: 'old/canvas.yaml', language: 'delete' },
    { fileName: 'new/canvas.yaml', language: 'write', content: s.content },
  ])
  assert.equal(result.success, true)
  assert.deepEqual(s.deleted, [])
  assert.deepEqual(s.created, [])
  assert.deepEqual(s.nodeData.files.map(file => file.fileName).sort(), ['new/canvas.yaml', 'new/index.tsx'])
  assert.deepEqual(s.data.unassignedFiles.map(file => file.fileName).sort(), ['README.md', 'old/index.tsx'])
  assert.equal(s.registry.getSourceFiles().length, 4)
  s.router.updateFile({ fileName: 'README.md', content: 'updated' })
  assert.equal(decodeURIComponent(s.data.unassignedFiles.find(file => file.fileName === 'README.md').source), 'updated')
})

test('无效清单留在原节点，删除后释放剩余源码并清理组件', () => {
  const s = setup('old')
  s.router.updateFile({ fileName: 'old/canvas.yaml', content: '[invalid' })
  assert.equal(s.nodeData.files.length, 2)
  assert.equal(s.registry.getFileDiagnostics().length, 1)
  s.router.updateFile({ fileName: 'old/canvas.yaml', type: 'delete' })
  assert.deepEqual(s.deleted, ['u_abc12'])
  assert.deepEqual(s.data.unassignedFiles.map(file => file.fileName), ['old/index.tsx'])
})

test('已有生效清单被旧 ID 覆盖时保留宿主节点和文件', () => {
  const s = setup('old')
  s.router.updateFile({ fileName: 'old/canvas.yaml', content: 'id: replacement\ntype: app.prototype\ntitle: updated' })
  assert.deepEqual(s.deleted, [])
  assert.deepEqual(s.created, [])
  assert.equal(s.registry.getCanvasId('old/canvas.yaml'), 'u_abc12')
  assert.equal(s.nodeData.files.length, 2)
  assert.deepEqual(s.data.unassignedFiles, [])
})
