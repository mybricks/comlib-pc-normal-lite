import test from 'node:test'
import assert from 'node:assert/strict'
import { act } from 'react'
import { createLifecycle } from './helpers/harness.mjs'
import { greeting } from './fixtures/project.mjs'

test('Context 源码接口保留编译、文档失效、空文件快照和任务版本持久化行为', async t => {
  const h = await createLifecycle(t)
  h.data.document = '旧文档'
  let result
  await act(async () => {
    result = h.context.updateSourceFiles([
      { fileName: 'App.tsx', content: greeting('源码接口'), language: 'write' },
      { fileName: 'empty.txt', content: '', language: 'write' },
      { fileName: '.agent/tasks/TASKS.md', content: '# 任务列表\n\n## T-001 新任务\n- **状态**：待验证\n', language: 'write' },
    ])
  })
  assert.equal(result.success, true)
  assert.equal(h.text(), '源码接口')
  assert.equal(h.data.document, '')
  assert.ok(h.context.getSourceFiles().find(file => file.fileName === 'App.tsx').compiled)
  assert.match(h.context.getTaskFileContent(), /T-001 新任务/)
  const snapshot = h.context.getSourceSnapshot()
  assert.equal(snapshot.get('empty.txt'), '')
  assert.ok(snapshot.has('empty.txt'))
  await act(async () => {
    h.context.updateSourceFiles([{ fileName: 'empty.txt', content: '', language: 'delete' }])
  })
  assert.ok(!h.context.getSourceSnapshot().has('empty.txt'))
  assert.ok(snapshot.has('empty.txt'))

  h.data.taskVersionIds = { 'T-000': 'initial' }
  const saves = []
  const originalSave = window._mybricksOnEdit_
  window._mybricksOnEdit_ = options => saves.push(options)
  try {
    h.context.setTaskVersionIds([], 'ignored')
    assert.equal(saves.length, 0)
    h.context.setTaskVersionIds(['T-001'], 'version-1')
    assert.deepEqual(h.data.taskVersionIds, { 'T-000': 'initial', 'T-001': 'version-1' })
    assert.deepEqual(saves, [{ autoSave: true }])
  } finally { window._mybricksOnEdit_ = originalSave }

  // 数据源替换后动态读取新文件，先前快照保持独立。
  h.context.component.params.data = { files: [{ fileName: 'new.txt', source: 'new' }], _errors: [] }
  assert.deepEqual([...h.context.getSourceSnapshot()], [['new.txt', 'new']])
  assert.ok(snapshot.has('App.tsx'))
  assert.equal(h.context.getTaskFileContent(), null)
})
