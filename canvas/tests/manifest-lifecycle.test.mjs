import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

function setup(path) {
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
  ]))
  const registry = load(resolve(projectRoot, 'canvas/global/canvasContext/index.ts')).default
  const { CanvasSourceFiles } = load(resolve(projectRoot, 'canvas/global/sandbox/source-files.ts'))
  const content = 'id: u_abc12\ntype: app.prototype'
  const data = {
    files: [{ fileName: `${path}/canvas.yaml`, source: encodeURIComponent(content) },
      { fileName: `${path}/index.tsx`, source: 'source' }],
    components: { u_abc12: { canvasId: 'u_abc12', data: {}, inputs: {}, outputs: {} } },
  }
  const deleted = [], created = []
  registry.setComponentDataSource(data, {
    deleteSlot({ comId }) { deleted.push(comId); registry.deleteComponent(comId) },
    createSlot(slot) { created.push(slot); return { comId: 'new' } },
  })
  return { registry, router: new CanvasSourceFiles(), data, content, deleted, created }
}

test('扩展节点添加菜单仅返回创建组件所需的字段', () => {
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('canvas/default-nodes/prototype/index.ts'), () => ({ default: { name: 'test', ui: {
      type: 'test', title: '测试节点', runtime: () => null,
    } } })],
  ]))
  const getAddItems = load(source('canvas/extensions/getAddItems/index.ts')).default
  assert.deepEqual(getAddItems(), [{ type: 'test', comNS: 'basic', title: '测试节点' }])
})

test('先创建正式目录再删除未命名目录，复用原组件且不混合文件', () => {
  const s = setup('untitled-u_abc12')
  s.router.updateFile({ fileName: '正式目录/index.tsx', content: 'new source' })
  s.router.updateFile({ fileName: '正式目录/canvas.yaml', content: s.content })
  s.router.updateFile({ fileName: 'untitled-u_abc12/canvas.yaml', type: 'delete' })
  assert.deepEqual(s.deleted, [])
  assert.equal(s.data.components.u_abc12.canvasId, 'u_abc12')
  assert.deepEqual(s.created, [])
  assert.deepEqual(s.registry.getComponentData('u_abc12').files.map(f => f.fileName),
    ['正式目录/index.tsx', '正式目录/canvas.yaml'])
})

test('删除正式清单会删除宿主组件，重入回调保留源码；后续清单重新创建组件', () => {
  const s = setup('正式目录')
  s.router.updateFile({ fileName: '正式目录/canvas.yaml', type: 'delete' })
  assert.deepEqual(s.deleted, ['u_abc12'])
  assert.deepEqual(s.data.components, {})
  assert.equal(s.data.files[0].fileName, '正式目录/index.tsx')
  s.router.updateFile({ fileName: '新目录/canvas.yaml', content: s.content })
  assert.equal(s.created.length, 1)
  assert.equal(s.data.components.new.canvasId, 'u_abc12')
})

test('同批目录迁移保留组件；无效清单不删除组件', () => {
  const s = setup('旧目录')
  const before = s.registry.snapshotManifests()
  s.data.files.splice(0, 1, { fileName: '新目录/canvas.yaml', source: encodeURIComponent(s.content) })
  s.registry.reconcileDeletedManifests(before)
  assert.deepEqual(s.deleted, [])
  s.router.updateFile({ fileName: '新目录/canvas.yaml', content: '[invalid' })
  assert.deepEqual(s.deleted, [])
})

test('切换目录重编译已有源码，旧目录写入不接管，删除当前清单回退', () => {
  const s = setup('old')
  s.router.updateFile({ fileName: 'old/only-old.tsx', content: 'old' })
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
    component: { params: { id: 'u_abc12', data: s.registry.getComponentData('u_abc12') } },
    getSourceFiles() { return s.registry.getComponentData('u_abc12').files },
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
  assert.ok(s.registry.getComponentData('u_abc12').files.every(f => f.fileName.startsWith('new/')))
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
  assert.ok(s.registry.getComponentData('u_abc12').files.every(f => f.fileName.startsWith('old/')))
})

test('重写已存在的清单也能接管，重新加载取第一份，不持久化选择', () => {
  const s = setup('first')
  s.router.updateFile({ fileName: 'second/canvas.yaml', content: s.content })
  s.router.updateFile({ fileName: 'first/canvas.yaml', content: s.content })
  assert.equal(s.registry.isActiveFile('first/index.tsx'), true)
  s.router.updateFile({ fileName: 'second/canvas.yaml', content: s.content })
  assert.equal(s.registry.isActiveFile('second/index.tsx'), true)
  const restored = JSON.parse(JSON.stringify(s.data))
  s.registry.setComponentDataSource(restored)
  assert.equal(s.registry.isActiveFile('first/index.tsx'), true)
  assert.equal(s.registry.isActiveFile('second/index.tsx'), false)
})

test('重复提示与组件 messages 一起导出，清理后自动消失', async () => {
  const source = name => resolve(projectRoot, name)
  const load = createSourceLoader(new Map([
    [source('src/mix/context/next.ts'), () => ({ Context: class {} })],
    [source('canvas/default-nodes/prototype/ui/runtime.tsx'), () => ({ default: () => null })],
    [source('src/mix/global-context.ts'), () => ({ default: {} })],
    [source('src/mix/availableLibraries/index.ts'), () => ({ getEffectiveLibraries: () => [] })],
    [source('src/mix/sandbox/create-context-sandbox.ts'), () => ({ createContextSandbox() {} })],
  ]))
  const registry = load(source('canvas/global/canvasContext/index.ts')).default
  registry.setComponentDataSource({
    files: ['old', 'new'].map(dir => ({ fileName: `${dir}/canvas.yaml`, source: encodeURIComponent('id: u_abc12') })),
    components: { a: { canvasId: 'u_abc12', data: {}, inputs: {}, outputs: {} } },
  })
  registry.setComponentContext('a', { getDesigner: () => ({ exportDesignerToMessage: async () => '组件内容' }) })
  const designer = load(source('canvas/global/sandbox/index.ts')).getCanvasSandboxContext().getDesigner()
  const message = await designer.exportDesignerToMessage()
  assert.match(message, /组件内容/)
  assert.match(message, /当前使用 old\/canvas.yaml/)
  registry.getSourceFiles().pop()
  assert.equal(await designer.exportDesignerToMessage(), '# Canvas a\n\n组件内容')
})
