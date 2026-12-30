import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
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

test('导入项目 Less 变量，支持多层依赖和增量更新', async t => {
  const h = await createLifecycle(t)
  await h.write({
    'style.module.less': '@import "./theme/index.less"; .label { color: @page-bg; .spacing(); }',
    'theme/index.less': '@import "./vars"; .spacing() { padding: @space; }',
    'theme/vars.less': '@page-bg: red; @space: 8px;',
    'App.tsx': app,
  })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.equal(JSON.parse(decodeURIComponent(h.data.files.find(f => f.fileName === 'theme/vars.less').compiled)).cssContent, '')
  assert.match(h.css.get('style.module.less'), /color:red/)
  assert.match(h.css.get('style.module.less'), /padding:8px/)
  await h.write({ 'theme/vars.less': '@page-bg: blue; @space: 16px;' })
  assert.match(h.css.get('style.module.less'), /color:blue/)
  assert.match(h.css.get('style.module.less'), /padding:16px/)
  assert.equal(h.project.hasRuntimeErrors(), false)
  await h.remount()
  assert.match(h.css.get('style.module.less'), /color:blue/)
})

test('缺失 Less 依赖补齐后恢复编译，引用样式只输出一次', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'style.module.less': '@import "./vars.less"; .label { color: @color; }', 'App.tsx': app })
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'vars.less': '@color: green; .shared { color: @color; }' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  const css = h.css.get('style.module.less')
  assert.match(css, /color:green/)
  assert.equal(css.match(/css_style__module__less--shared/g)?.length, 1)
  assert.ok(h.container.querySelector('.css_style__module__less--label'))
})


test('编译实际测试文件 index.less 和 style.less', async t => {
  const h = await createLifecycle(t)
  const readFixture = name => readFile(new URL(`../../src/utils/ai-code/test/${name}`, import.meta.url), 'utf8')
  await h.write({
    'index.less': await readFixture('index.less'),
    'style.less': await readFixture('style.less'),
    'App.tsx': app.replace('./style.module.less', './style.less'),
  })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.equal(JSON.parse(decodeURIComponent(h.data.files.find(f => f.fileName === 'index.less').compiled)).cssContent, '')
  assert.match(h.css.get('style.less'), /background:#f1f5f9/)
  assert.match(h.css.get('style.less'), /linear-gradient/)
  await h.remove('index.less')
  assert.match(await h.status(), /\[compile\] style\.less/)
  await h.write({ 'index.less': (await readFixture('index.less')).replace('#f1f5f9', '#123456') })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.less'), /background:#123456/)
})

test('多层 Less 文件从入口到叶子依次补齐，重挂载后仍能恢复', async t => {
  const h = await createLifecycle(t)
  const style = '@import "./theme/index.less"; .label { color: @color; }'
  await h.write({ 'App.tsx': app, 'style.module.less': style })
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'theme/index.less': '@import "./vars";' })
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  assert.match(await h.status(), /\[compile\] theme\/index\.less/)
  await h.remount()
  await h.write({ 'theme/vars.less': '@color: green;' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:green/)
  assert.equal(decodeURIComponent(h.data.files.find(f => f.fileName === 'style.module.less').source), style)
  await h.remove('theme/index.less')
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'theme/index.less': '@import "./vars";' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:green/)
})

test('多个缺失导入分次补齐，只有全部就绪才消除诊断', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': app, 'style.module.less': '@import "./colors.less"; @import "./spacing.less"; .label { color: @color; padding: @space; }' })
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'spacing.less': '@space: 8px;' })
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'colors.less': '@color: blue;' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:blue/)
  assert.match(h.css.get('style.module.less'), /padding:8px/)
  await h.remove('colors.less', 'spacing.less')
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'colors.less': '@color: red;' })
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'spacing.less': '@space: 16px;' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:red/)
  assert.match(h.css.get('style.module.less'), /padding:16px/)
})

test('共享变量反复删除和恢复，所有引用者更新且无关样式保持稳定', async t => {
  const h = await createLifecycle(t)
  await h.write({
    'App.tsx': app,
    'style.module.less': '@import "./vars.less"; .label { color: @color; }',
    'other.module.less': '@import "./vars.less"; .other { background: @color; }',
    'unrelated.less': '.unchanged { color: purple; }',
    'vars.less': '@color: red;',
  })
  const unrelated = h.data.files.find(f => f.fileName === 'unrelated.less').compiled
  for (const color of ['blue', 'green']) {
    await h.remove('vars.less')
    const status = await h.status()
    assert.match(status, /\[compile\] style\.module\.less/)
    assert.match(status, /\[compile\] other\.module\.less/)
    await h.write({ 'vars.less': `@color: ${color};` })
    assert.equal(h.project.hasRuntimeErrors(), false)
    assert.match(h.css.get('style.module.less'), new RegExp(`color:${color}`))
    assert.match(h.css.get('other.module.less'), new RegExp(`background:${color}`))
    assert.equal(h.data.files.find(f => f.fileName === 'unrelated.less').compiled, unrelated)
    assert.equal(Object.keys(h.context.fileSystem.tempFilesMap).length, 0)
  }
})

test('可选 Less 导入缺失时保持可用，补齐及删除后重新编译', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': app, 'style.module.less': '@color: red; @import (optional) "./override.less"; .label { color: @color; }' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:red/)
  await h.write({ 'override.less': '@color: blue;' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:blue/)
  await h.remove('override.less')
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:red/)
})

test('更正缺失导入路径后，补齐废弃路径不会覆盖现有编译结果', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': app, 'style.module.less': '@import "./wrong.less"; .label { color: @color; }' })
  await h.write({ 'style.module.less': '@import "./right.less"; .label { color: @color; }' })
  await h.write({ 'wrong.less': '@color: red;' })
  assert.match(await h.status(), /\[compile\] style\.module\.less/)
  await h.write({ 'right.less': '@color: blue;' })
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:blue/)
  await h.remove('wrong.less')
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.match(h.css.get('style.module.less'), /color:blue/)
})
