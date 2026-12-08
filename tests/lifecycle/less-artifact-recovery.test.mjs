import test from 'node:test'
import assert from 'node:assert/strict'
import { createLifecycle } from './helpers/harness.mjs'
import { component } from './fixtures/project.mjs'

const app = component('return <div className={styles.label}>样式消费者</div>', "import styles from './style.module.less'")
const good = '.label { color: green; }'

test('首次 Less 编译失败后重挂载：保留编译诊断，补正源码即可恢复', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'style.module.less': '.label { color: ; ???', 'App.tsx': app })
  assert.equal(h.data.files.find(f => f.fileName === 'style.module.less').compiled, undefined)
  await h.remount()
  assert.equal(h.container.querySelector('[data-error]'), null)
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  assert.equal(h.text(), '样式消费者')
  await h.write({ 'style.module.less': good })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /green/)
})
