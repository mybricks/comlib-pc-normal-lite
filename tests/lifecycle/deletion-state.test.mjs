import test from 'node:test'
import assert from 'node:assert/strict'
import { createLifecycle } from './helpers/harness.mjs'
import { child, withChild, greeting } from './fixtures/project.mjs'

test('删除并重建子组件：缺失错误反馈给 Agent，重建后显示新内容', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'components/Child.tsx': child('删除之前'), 'App.tsx': withChild })
  await h.remove('components/Child.tsx')
  assert.equal(await h.api.read('components/Child.tsx'), null)
  assert.match(await h.status(), /Child/)
  assert.equal(h.project.hasRuntimeErrors(), true)
  await h.write({ 'components/Child.tsx': child('重新创建') })
  assert.equal(h.text(), '重新创建')
  assert.equal(h.project.hasRuntimeErrors(), false)
})

test('删除并重建入口：页面重新挂载，Agent 状态不再包含入口缺失', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': greeting('原入口') })
  await h.remove('App.tsx')
  assert.equal(h.project.hasRuntimeErrors(), true)
  assert.match(await h.status(), /入口文件/)
  await h.write({ 'App.tsx': greeting('新入口') })
  assert.equal(h.text(), '新入口')
  assert.equal(h.project.hasRuntimeErrors(), false)
})

test('重命名依赖并修改引用：文件列表、依赖图和页面最终一致', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'components/Child.tsx': child('旧组件'), 'App.tsx': withChild })
  await h.remove('components/Child.tsx')
  await h.write({ 'components/Renamed.tsx': child('重构完成'), 'App.tsx': withChild.replace('./components/Child', './components/Renamed') })
  assert.equal(h.text(), '重构完成')
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.equal(await h.api.read('components/Child.tsx'), null)
  assert.equal(Object.keys(h.context.fileSystem.tempFilesMap).length, 0)
})

test('生成状态切换：生成中缺文件，结束时必须反馈，补齐后恢复', async t => {
  const h = await createLifecycle(t)
  await h.setVibing(true)
  await h.write({ 'App.tsx': withChild })
  await h.setVibing(false)
  assert.equal(h.project.hasRuntimeErrors(), true)
  assert.match(await h.status(), /Child/)
  await h.write({ 'components/Child.tsx': child('生成完成') })
  assert.equal(h.text(), '生成完成')
  assert.equal(h.project.hasRuntimeErrors(), false)
})

test('卸载重挂载：从持久化文件恢复页面，后续编辑仍能更新', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'components/Child.tsx': child('重挂载前'), 'App.tsx': withChild })
  const before = await h.api.readFiles(['App.tsx', 'components/Child.tsx'])
  await h.remount()
  assert.equal(h.text(), '重挂载前')
  assert.deepEqual(await h.api.readFiles(['App.tsx', 'components/Child.tsx']), before)
  await h.write({ 'components/Child.tsx': child('重挂载后') })
  assert.equal(h.text(), '重挂载后')
  assert.equal(h.project.hasRuntimeErrors(), false)
})

test('重复删除不存在的文件：不影响已渲染页面和状态', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': greeting('保留页面') })
  await h.remove('missing.ts', 'missing.ts')
  assert.equal(h.text(), '保留页面')
  assert.equal(h.project.hasRuntimeErrors(), false)
})
