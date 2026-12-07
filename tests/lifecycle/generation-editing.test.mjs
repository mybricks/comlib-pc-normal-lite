import test from 'node:test'
import assert from 'node:assert/strict'
import { createLifecycle } from './helpers/harness.mjs'
import { component, greeting, child, withChild, patch } from './fixtures/project.mjs'

async function healthy(h, expected) {
  assert.equal(h.text(), expected)
  assert.equal(h.container.querySelector('[data-error]'), null)
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.doesNotMatch(await h.status(), /画布当前处于报错状态/)
}

test('空项目创建入口：源码可读回，真实编译后页面和状态同步恢复', async t => {
  const h = await createLifecycle(t)
  assert.match(await h.status(), /入口文件.*缺失/)
  const source = greeting('你好，生命周期')
  await h.write({ 'App.tsx': source })
  assert.deepEqual(await h.api.read('App.tsx'), { path: 'App.tsx', content: source })
  assert.ok(decodeURIComponent(h.data.files[0].compiled).includes('createElement'))
  await healthy(h, '你好，生命周期')
})

test('首次生成多个文件：入口先写入，补齐子组件后能够展示和交互', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': withChild, 'components/Child.tsx': component(
    'const [count, setCount] = React.useState(0); return <button onClick={() => setCount(count + 1)}>次数：{count}</button>', '', 'Child') })
  await healthy(h, '次数：0')
  await h.click('button')
  await healthy(h, '次数：1')
  assert.deepEqual(await h.api.list('components'), [{ path: 'components/Child.tsx', type: 'file' }])
})

test('修改子组件：不修改入口也能更新真实 DOM', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'components/Child.tsx': child('旧组件'), 'App.tsx': withChild })
  await healthy(h, '旧组件')
  await h.write({ 'components/Child.tsx': child('新组件') })
  await healthy(h, '新组件')
})

test('修改共享工具：多级依赖和所有消费者一起更新', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'value.ts': "export default '第一版'", 'middle.ts': "export {default} from './value'",
    'App.tsx': component('return <div><span>{a}</span><span>{b}</span></div>',
      "import a from './middle'; import b from './value'") })
  await healthy(h, '第一版第一版')
  await h.write({ 'value.ts': "export default '第二版'" })
  await healthy(h, '第二版第二版')
})

for (const [filename, initial, updated, expression] of [
  ['data.json', '{"title":"旧数据"}', '{"title":"新数据"}', 'data.title'],
  ['notes.md', '旧数据', '新数据', 'data'],
]) test(`修改 ${filename}：真实 default import、资源读回和页面同时更新`, async t => {
  const h = await createLifecycle(t)
  await h.write({ [filename]: initial,
    'App.tsx': component(`return <div>{${expression}}</div>`, `import data from './${filename}'`) })
  await healthy(h, '旧数据')
  await h.write({ [filename]: updated })
  await healthy(h, '新数据')
  assert.equal((await h.api.read(filename)).content, updated)
})

test('修改 LESS：真实样式编译产物更新，页面仍正常渲染', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'style.less': '.label { color: red; }',
    'App.tsx': component('return <div className={styles.label}>样式页面</div>', "import styles from './style.less'") })
  await healthy(h, '样式页面')
  const css = () => decodeURIComponent(h.data.files.find(f => f.fileName === 'style.less').compiled)
  assert.match(css(), /red/)
  assert.match(h.css.get('style.less'), /red/)
  const className = h.container.firstChild.className
  await h.write({ 'style.less': '.label { color: blue; }' })
  assert.match(css(), /blue/)
  assert.doesNotMatch(css(), /red/)
  assert.match(h.css.get('style.less'), /blue/)
  assert.doesNotMatch(h.css.get('style.less'), /red/)
  assert.equal(h.container.firstChild.className, className)
  await healthy(h, '样式页面')
})

test('多文件 patch 任一步失败：所有源码和已渲染页面保持原样', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'components/Child.tsx': child('原组件'), 'App.tsx': withChild })
  const before = await h.api.readFiles(['App.tsx', 'components/Child.tsx'])
  const result = await h.patch([
    ...patch('components/Child.tsx', '原组件', '错误的部分提交'),
    ...patch('App.tsx', '不存在的唯一原文', '替换内容'),
    { fileName: 'extra.ts', content: 'export default 1', language: 'write' },
  ])
  assert.equal(result.mergeSuccess, false)
  assert.equal(result.updateFile, false)
  assert.deepEqual(await h.api.readFiles(['App.tsx', 'components/Child.tsx']), before)
  assert.equal(await h.api.read('extra.ts'), null)
  await healthy(h, '原组件')
})

test('多文件 patch 全部成功：读回源码和页面都使用新结果', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'value.ts': "export default '原值'",
    'App.tsx': component('return <div>原标题：{value}</div>', "import value from './value'") })
  const result = await h.patch([...patch('value.ts', '原值', '新值'), ...patch('App.tsx', '原标题', '新标题')])
  assert.equal(result.success, true)
  assert.match((await h.api.read('value.ts')).content, /新值/)
  await healthy(h, '新标题：新值')
})

test('连续写入和重复写入：最终源码、页面及状态均对应最新版本', async t => {
  const h = await createLifecycle(t)
  for (const text of ['版本甲', '版本乙', '版本丙', '版本丙']) await h.write({ 'App.tsx': greeting(text) })
  assert.equal((await h.api.read('App.tsx')).content, greeting('版本丙'))
  await healthy(h, '版本丙')
})
