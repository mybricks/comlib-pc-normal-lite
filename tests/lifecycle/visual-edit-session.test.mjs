import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

function modules() {
  const overrides = new Map(['src/mix/context/index.ts', 'src/mix/context/next.ts', 'src/mix/global-context.ts', 'src/helpers/designer.ts'].map(name => [
    resolve(projectRoot, name), () => { throw new Error(`Session must not load ${name}`) },
  ]))
  return createSourceLoader(overrides)(resolve(projectRoot, 'src/mix/editors/visualEditSession.ts'))
}
function fixture(root) {
  let currentRoot = root
  let files = [{ fileName: 'a.ts', source: encodeURIComponent('旧内容') }, { fileName: 'deleted.ts', source: 'delete' }]
  const updates = [], saves = []
  return {
    updates, saves,
    setRoot: value => { currentRoot = value },
    host: {
      getFiles: () => files,
      getStyleRoot: () => { if (!currentRoot) throw new Error('unmounted'); return currentRoot },
      updateFile(update) {
        updates.push(update)
        files = files.filter(file => file.fileName !== update.fileName)
        if (update.type !== 'delete') files.push({ fileName: update.fileName, source: encodeURIComponent(update.content) })
      },
      saveManualVersion: names => { saves.push({ type: 'manual', names }) },
      saveVisualEditVersion(names, type, turnId) {
        const record = { id: 'ai-version', label: 'V1', type, turnId, createdAt: 1 }
        saves.push({ type, names, turnId })
        return record
      },
    },
  }
}

test('合并后的会话无需 context：快照解码、文件新增删除、AI 首次保存和手动撤销重做', () => {
  const { createVisualEditSession } = modules()
  const f = fixture(null)
  const session = createVisualEditSession(f.host)
  const before = session.getCurrentFileSnapshot()
  assert.equal(before[0].content, '旧内容')
  const after = [{ path: 'a.ts', content: '新内容' }, { path: 'new.ts', content: '' }]
  const command = session.createVisualEditMainCommand(before, after, 'ai', 'turn-1')
  assert.deepEqual(new Set(command.files), new Set(['a.ts', 'deleted.ts', 'new.ts']))
  command.execute()
  assert.deepEqual(session.getCurrentFileSnapshot(), after)
  assert.equal(command.getVersionRecord().id, 'ai-version')
  assert.equal(f.saves[0].turnId, 'turn-1')
  command.undo()
  assert.deepEqual(session.getCurrentFileSnapshot(), before)
  assert.equal(command.getVersionRecord(), undefined)
  assert.equal(f.updates.slice(-3).every(update => update.updateSource === 'undo'), true)
  command.execute()
  assert.deepEqual(session.getCurrentFileSnapshot(), after)
  assert.deepEqual(f.saves.map(save => save.type), ['ai', 'manual', 'manual'])
  assert.equal(session.createVisualEditMainCommand(after, after), null)
})

test('样式覆盖层跟随宿主画布重放，不跨实例，画布卸载后重做可恢复', t => {
  const dom = new JSDOM('<div id="a"></div><div id="b"></div>')
  t.after(() => dom.window.close())
  const rootA = dom.window.document.getElementById('a').attachShadow({ mode: 'open' })
  const rootB = dom.window.document.getElementById('b').attachShadow({ mode: 'open' })
  const { createVisualEditSession } = modules()
  const a = fixture(rootA), b = fixture(rootB)
  const sa = createVisualEditSession(a.host), sb = createVisualEditSession(b.host)
  const overlay = { id: 'same-id', cssText: '.a { color: red; }' }
  sa.applyVisualStyleOverlay(overlay)
  sb.applyVisualStyleOverlay({ ...overlay, cssText: '.b { color: blue; }' })
  sa.applyVisualStyleOverlay({ ...overlay, cssText: '.a { color: green; }' })
  assert.equal(rootA.querySelectorAll('style').length, 1)
  assert.match(rootA.textContent, /green/)
  assert.match(rootB.textContent, /blue/)
  sa.removeVisualStyleOverlay(overlay)
  assert.equal(rootA.querySelector('style'), null)
  assert.notEqual(rootB.querySelector('style'), null)
  const before = sa.getCurrentFileSnapshot()
  const command = sa.createVisualEditMainCommand(before, [{ path: 'a.ts', content: 'after' }], 'manual', '', [overlay])
  a.setRoot(null)
  assert.doesNotThrow(() => command.execute())
  command.undo()
  a.setRoot(rootA)
  command.execute()
  assert.match(rootA.textContent, /red/)
  command.undo()
  assert.equal(rootA.querySelector('style'), null)
})

test('待消费 AI 提交按会话隔离，同一 Agent 标识不串数据，快照独立复制', () => {
  const { createVisualEditSession } = modules()
  const a = createVisualEditSession(fixture(null).host)
  const b = createVisualEditSession(fixture(null).host)
  const files = [{ path: 'a.ts', content: 'A' }]
  const overlays = [{ id: 'overlay', cssText: 'a{}' }]
  a.setPendingVisualAICommit('agent', files, overlays)
  b.setPendingVisualAICommit('agent', [{ path: 'b.ts', content: 'B' }])
  files[0].content = 'changed'; overlays[0].cssText = 'changed'
  assert.equal(a.takePendingVisualAICommit('other'), null)
  const pending = a.takePendingVisualAICommit('agent')
  assert.equal(pending.beforeFiles[0].content, 'A')
  assert.equal(pending.styleOverlays[0].cssText, 'a{}')
  assert.equal(a.takePendingVisualAICommit('agent'), null)
  assert.equal(b.takePendingVisualAICommit('agent').beforeFiles[0].content, 'B')
})

test('撤销管理器通过注入读取分支快照，不加载组件 context', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  const load = createSourceLoader(new Map([
    [resolve(projectRoot, 'src/mix/context/index.ts'), () => { throw new Error('Unexpected context import') }],
  ]))
  const { undoRedoManager } = load(resolve(projectRoot, 'src/mix/editors/undoRedo.ts'))
  const { getFileSnapshot } = modules()
  let value = 'before'
  undoRedoManager.setFileSnapshotProvider(() => getFileSnapshot([{ fileName: 'a.ts', source: value }]))
  undoRedoManager.executeBranch({ execute() { value = 'after' }, undo() { value = 'before' } })
  assert.equal(undoRedoManager.getBranchInitialFiles()[0].content, 'before')
  assert.equal(value, 'after')
  undoRedoManager.cancelBranch()
  assert.equal(value, 'before')
})
