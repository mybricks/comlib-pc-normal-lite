import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

test('canvas context 动态读取 load 数据源，并按组件复用实例', () => {
  const overrides = new Map()
  class Context {}
  overrides.set(resolve(projectRoot, 'src/mix/context/next.ts'), () => ({ Context }))
  overrides.set(resolve(projectRoot, 'src/mix/editors/index.tsx'), () => ({
    createContextEditors: context => (props, actions) => {
      context.component = { params: props, actions }
      return context
    },
  }))
  const load = createSourceLoader(overrides)
  const initialize = load(resolve(projectRoot, 'canvas/load.ts')).default
  const getEditors = load(resolve(projectRoot, 'canvas/mix/editors/index.ts')).default
  const reads = []
  const data = new Proxy({ a: { count: 1 }, b: { count: 2 } }, {
    get(target, key) { reads.push(key); return target[key] },
  })
  initialize({ data })
  const props = { id: 'a', data: { count: -1 } }
  const actions = {}
  const a = getEditors(props, actions)
  const b = getEditors({ id: 'b' }, {})
  assert.notEqual(a, b)
  assert.equal(a.component.params.data, data.a)
  assert.equal(b.component.params.data, data.b)
  assert.equal(a.component.actions, actions)
  assert.equal(props.data.count, -1)

  const params = a.component.params
  data.a = { count: 3 }
  reads.length = 0
  assert.equal(params.data.count, 3)
  assert.deepEqual(reads, ['a'])
  params.data.count = 4
  assert.equal(data.a.count, 4)
  assert.equal(b.component.params.data.count, 2)
  assert.equal(getEditors(props, actions), a)

  const defaults = { count: 10 }
  const c = getEditors({ id: 'c', data: defaults }, {})
  assert.equal(data.c, defaults)
  assert.equal(c.component.params.data, defaults)
  getEditors({ id: 'c', data: { count: 20 } }, {})
  assert.equal(data.c, defaults)
  data.d = null
  getEditors({ id: 'd', data: defaults }, {})
  assert.equal(data.d, defaults)
  data.empty = {}
  const empty = data.empty
  getEditors({ id: 'empty', data: defaults }, {})
  assert.equal(data.empty, empty)

  initialize({ data: { a: { count: 5 } } })
  assert.equal(params.data.count, 5)
  assert.equal(a.component.params.data.count, 5)
})
