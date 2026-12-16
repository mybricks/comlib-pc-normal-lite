import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

function loadGlobalContext(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  return createSourceLoader(new Map())(resolve(projectRoot, 'src/mix/global-context.ts')).default
}

test('远端手动同步：去重、解码、删除及分支基准哈希保持一致', async t => {
  const context = loadGlobalContext(t)
  let operations
  context.remoteFs = { applyOperations: async value => {
    operations = value
    return { conflicts: [] }
  } }
  const files = [
    { fileName: 'old.ts', source: encodeURIComponent('新内容') },
    { fileName: 'new.ts', source: encodeURIComponent('新增') },
  ]
  const before = [{ path: 'old.ts', content: '旧内容' }, { path: 'deleted.ts', content: '删除前' }]
  assert.equal(await context.syncManualFilesToRemoteFs(
    ['old.ts', 'new.ts', 'deleted.ts', 'old.ts'], files, before,
  ), true)
  const hash = value => createHash('sha256').update(value).digest('hex')
  assert.deepEqual(operations, [
    { type: 'write', path: 'old.ts', content: '新内容', baseHash: hash('旧内容') },
    { type: 'write', path: 'new.ts', content: '新增', baseHash: null },
    { type: 'delete', path: 'deleted.ts', baseHash: hash('删除前') },
  ])
  assert.equal(files[0].source, encodeURIComponent('新内容'))
})

test('远端手动同步：无分支不传哈希，冲突阻止保存，异常允许原保存流程继续', async t => {
  const context = loadGlobalContext(t)
  assert.equal(await context.syncManualFilesToRemoteFs(['a'], [], null), true)
  let calls = 0
  context.remoteFs = { applyOperations: async operations => {
    calls++
    assert.deepEqual(operations, [{ type: 'delete', path: 'a' }])
    return { conflicts: [{ path: 'a', current: null }] }
  } }
  assert.equal(await context.syncManualFilesToRemoteFs([], [], null), true)
  assert.equal(calls, 0)
  assert.equal(await context.syncManualFilesToRemoteFs(['a'], [], null), false)
  context.remoteFs.applyOperations = async () => { throw new Error('offline') }
  t.mock.method(console, 'warn', () => {})
  assert.equal(await context.syncManualFilesToRemoteFs(['a'], [], null), true)
})
