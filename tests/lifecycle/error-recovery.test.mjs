import test from 'node:test'
import assert from 'node:assert/strict'
import { createLifecycle } from './helpers/harness.mjs'
import { component, greeting, child, withChild } from './fixtures/project.mjs'

async function recovered(h, text) {
  assert.equal(h.text(), text)
  assert.equal(h.project.hasRuntimeErrors(), false)
  assert.equal(h.container.querySelector('[data-error]'), null)
  assert.doesNotMatch(await h.status(), /画布当前处于报错状态/)
}

test('TSX 编译失败：保留错误源码并反馈诊断，修复后恢复页面', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': greeting('旧页面') })
  const bad = 'export default function App( {'
  await h.write({ 'App.tsx': bad })
  assert.equal((await h.api.read('App.tsx')).content, bad)
  assert.equal(h.data._errors[0].file, 'App.tsx')
  assert.equal(h.data._errors[0].type, 'compile')
  assert.match(await h.status(), /\[compile\] App.tsx/)
  assert.equal(h.text(), '旧页面', '编译失败保留上次成功页面，状态必须继续报错')
  await h.write({ 'App.tsx': greeting('修复页面') })
  await recovered(h, '修复页面')
})

for (const [filename, bad, good] of [
  ['value.ts', 'export default {', "export default '修复工具'"],
  ['style.less', '.label { color: ; ???', '.label { color: green; }'],
]) {
  test(`${filename} 编译失败及修复：诊断和消费者恢复一致`, async t => {
    const h = await createLifecycle(t)
    const app = filename.endsWith('.ts')
      ? component('return <div>{value}</div>', "import value from './value'")
      : component('return <div className={styles.label}>样式消费者</div>', "import styles from './style.less'")
    await h.write({ [filename]: good, 'App.tsx': app })
    await h.write({ [filename]: bad })
    assert.equal(h.data._errors.length, 1)
    assert.equal(h.data._errors[0].file, filename)
    assert.ok((await h.status()).includes(`[compile] ${filename}`))
    await h.write({ [filename]: good })
    await recovered(h, filename.endsWith('.ts') ? '修复工具' : '样式消费者')
  })
}

test('缺失引用：Agent 读取状态后补齐子文件，无需改入口即可恢复', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': withChild })
  assert.match(await h.status(), /Child/)
  assert.equal(h.project.hasRuntimeErrors(), true)
  await h.write({ 'components/Child.tsx': child('补齐成功') })
  await recovered(h, '补齐成功')
  assert.equal(Object.keys(h.context.fileSystem.tempFilesMap).length, 0)
})

test('已有缺失引用错误：生成期间展示加载提示，结束后仍可展示错误并恢复', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': withChild })
  assert.match(h.text(), /以下文件的相对引用无法解析/)
  await h.setVibing(true)
  assert.equal(h.text(), '检测到运行错误，正在修复...')
  assert.equal(h.container.querySelector('[data-error]'), null)
  await h.setVibing(false)
  assert.match(h.text(), /以下文件的相对引用无法解析/)
  await h.setVibing(true)
  await h.write({ 'components/Child.tsx': child('补齐成功') })
  await h.setVibing(false)
  await recovered(h, '补齐成功')
})

test('错误路径连续修改：反馈替换旧诊断，修复引用后不残留缺失模块', async t => {
  const h = await createLifecycle(t)
  const app = path => component('return <div>{value}</div>', `import value from '${path}'`)
  await h.write({ 'value.ts': "export default '正确路径'", 'App.tsx': app('./missing-first') })
  assert.match(await h.status(), /missing-first/)
  await h.write({ 'App.tsx': app('./missing-second') })
  const status = await h.status()
  assert.match(status, /missing-second/)
  // 状态包含源码，只检查错误段，避免将源码内容误判为残留诊断。
  assert.doesNotMatch(status.split('# 代码检查信息')[0], /missing-first/)
  await h.write({ 'App.tsx': app('./value') })
  await recovered(h, '正确路径')
})

test('禁止依赖：真实公共校验器反馈错误，移除依赖后恢复', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': component('return <div>{forbidden}</div>', "import forbidden from 'forbidden-package'") })
  assert.match(await h.status(), /不允许的依赖.*forbidden-package/)
  await h.write({ 'App.tsx': greeting('依赖已修复') })
  await recovered(h, '依赖已修复')
})

test('模块初始化异常：错误反馈给 Agent，修改工具源码后页面恢复', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'value.ts': "throw new Error('工具初始化失败'); export default '不可用'",
    'App.tsx': component('return <div>{value}</div>', "import value from './value'") })
  assert.match(await h.status(), /工具初始化失败/)
  assert.equal(h.project.hasRuntimeErrors(), true)
  await h.write({ 'value.ts': "export default '工具恢复'" })
  await recovered(h, '工具恢复')
})

test('子组件 render 异常：真实 ErrorBoundary 捕获，修改子组件后自动恢复', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'components/Child.tsx': component("throw new Error('子组件渲染失败')", '', 'Child'), 'App.tsx': withChild })
  assert.match(h.text(), /子组件渲染失败/)
  assert.match(await h.status(), /子组件渲染失败/)
  await h.setVibing(true)
  assert.equal(h.text(), '检测到运行错误，正在修复...')
  assert.equal(h.container.querySelector('[data-error]'), null)
  await h.setVibing(false)
  assert.match(h.text(), /子组件渲染失败/)
  await h.write({ 'components/Child.tsx': child('子组件已恢复') })
  await recovered(h, '子组件已恢复')
})

test('NextRuntime：命名导出组件在生成期间发生异常，结束后展示错误并恢复', async t => {
  const h = await createLifecycle(t)
  const namedChild = body => component(body, '', 'Child').replace('export default comRef', 'export const Child = comRef')
  const app = withChild.replace('import Child from', 'import { Child } from')
  await h.setVibing(true)
  await h.write({ 'components/Child.tsx': namedChild("throw new Error('命名组件异常')"), 'App.tsx': app })
  assert.equal(h.text(), '检测到运行错误，正在修复...')
  await h.setVibing(false)
  assert.match(h.text(), /命名组件异常/)
  await h.write({ 'components/Child.tsx': namedChild('return <span>命名组件恢复</span>') })
  await recovered(h, '命名组件恢复')
})

test('两个编译错误并存：只修复一个时继续反馈另一个，全部修复后清空', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': greeting('正常入口'), 'first.ts': 'export default {', 'second.ts': 'export default [' })
  assert.equal(h.data._errors.length, 2)
  await h.write({ 'first.ts': 'export default 1' })
  assert.deepEqual(h.data._errors.map(e => e.file), ['second.ts'])
  assert.match(await h.status(), /\[compile\] second.ts/)
  await h.remove('second.ts')
  await recovered(h, '正常入口')
})

test('错误、正确、再次错误：状态必须对应本轮代码，不能保留旧成功结果', async t => {
  const h = await createLifecycle(t)
  await h.write({ 'App.tsx': 'export default {' })
  assert.equal(h.project.hasRuntimeErrors(), true)
  await h.write({ 'App.tsx': greeting('中间成功') })
  await recovered(h, '中间成功')
  await h.write({ 'App.tsx': 'export default [' })
  assert.equal(h.project.hasRuntimeErrors(), true)
  assert.match(await h.status(), /\[compile\] App.tsx/)
  await h.write({ 'App.tsx': greeting('最终成功') })
  await recovered(h, '最终成功')
})
