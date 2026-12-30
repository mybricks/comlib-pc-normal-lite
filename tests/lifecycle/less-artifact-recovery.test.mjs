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

test('数字开头的 Less 文件名生成合法的模块类名', async t => {
  const h = await createLifecycle(t)
  const fileName = '01-xxx.module.less'
  await h.write({ [fileName]: good, 'App.tsx': app.replace('./style.module.less', `./${fileName}`) })
  const className = 'css_01-xxx__module__less--label'
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get(fileName), new RegExp(`\\.${className}\\b`))
  assert.ok(h.container.querySelector(`.${className}`))
})


test('中文 Less 文件名保留原有编码，不发生同名冲突', async t => {
  const h = await createLifecycle(t)
  await h.write({
    '订单.module.less': good,
    '商品.module.less': '.label { color: red; }',
    'App.tsx': app.replace('./style.module.less', './订单.module.less'),
  })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('订单.module.less'), /\.css_订单__module__less--label\b/)
  assert.match(h.css.get('商品.module.less'), /\.css_商品__module__less--label\b/)
  assert.ok(h.container.querySelector('.css_订单__module__less--label'))
})
