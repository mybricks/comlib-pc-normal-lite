import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from './lifecycle/helpers/source-loader.mjs'

const source = name => resolve(projectRoot, name)

test('global vibing caches current state and supports unsubscribe without a component', () => {
  const load = createSourceLoader(new Map())
  const { default: context } = load(source('src/mix/global-context.ts'))
  context.events.emit('vibing', true)
  const received = []
  const off = context.events.on('vibing', value => received.push(value))
  context.events.emit('vibing', false)
  off()
  context.events.emit('vibing', true)
  assert.deepEqual(received, [true, false])
})

test('undo and redo follow global vibing before component initialization', () => {
  const previousWindow = globalThis.window
  globalThis.window = {}
  try {
    const load = createSourceLoader(new Map([
      [source('src/mix/context/index.ts'), () => { throw new Error('component context must not load') }],
      [source('src/mix/editors/visualEditCommit.ts'), () => ({ getCurrentFileSnapshot: () => [] })],
    ]))
    const { default: context } = load(source('src/mix/global-context.ts'))
    context.events.emit('vibing', true)
    const { default: buildHooks, undoRedoManager } = load(source('src/mix/editors/undoRedo.ts'))
    const hooks = buildHooks()
    let value = 0
    undoRedoManager.execute({ execute() { value++ }, undo() { value-- } })
    hooks['@undo']()
    window._undo()
    assert.equal(value, 1)
    context.events.emit('vibing', false)
    hooks['@undo']()
    assert.equal(value, 0)
    context.events.emit('vibing', true)
    hooks['@redo']()
    window._redo()
    assert.equal(value, 0)
    context.events.emit('vibing', false)
    hooks['@redo']()
    assert.equal(value, 1)
  } finally {
    globalThis.window = previousWindow
  }
})
