import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'

const source = stripTypeScriptTypes((await readFile(new URL(
  '../src/mix/editors/style/helpers/createSetStyleHandler.ts', import.meta.url,
), 'utf8')).replace(/^import[\s\S]*?from ['"][^'"]+['"];?\s*$/gm, ''))

function setup(initial = 'color: red !important;') {
  const declarations = new Map()
  const style = {
    get cssText() {
      return [...declarations].map(([key, { value, priority }]) =>
        `${key}: ${value}${priority ? ' !important' : ''};`).join(' ')
    },
    set cssText(text) {
      declarations.clear()
      text.split(';').filter(part => part.trim()).forEach(part => {
        const [key, ...rest] = part.split(':')
        const raw = rest.join(':').trim()
        this.setProperty(key.trim(), raw.replace(/\s*!important$/, ''), /!important$/.test(raw) ? 'important' : '')
      })
    },
    getPropertyPriority(key) { return declarations.get(key)?.priority ?? '' },
    setProperty(key, value, priority) {
      if (value === '') declarations.delete(key)
      else declarations.set(key, { value, priority })
    },
  }
  style.cssText = initial
  const ele = { style }
  const commands = []
  const actions = new Set()
  let flush
  const createHandler = runInNewContext(source
    .replace(/^export const /gm, 'const ')
    .replace('export default function createSetStyleHandler', 'function createSetStyleHandler')
    + '\ncreateSetStyleHandler', {
    console,
    debounce: fn => () => { flush = fn },
    convertCamelToHyphen: key => key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`),
    randomUUID: () => String(commands.length),
    getElementLabel: () => 'node',
    context: { component: { actions: {
      addUserAction: action => actions.add(action.id),
      removeUserAction: id => actions.delete(id),
    } } },
    undoRedoManager: { executeBranch(command) { command.execute(); commands.push(command) } },
  })
  const handler = createHandler(() => ele, (_, params) => params.style)
  return {
    style, commands, actions,
    handle: params => handler({}, { mode: 'wireframe', ...params }),
    flush: () => flush(),
  }
}

test('wireframe drag changes inline styles and restores full snapshots on undo/redo', () => {
  const { style, commands, actions, handle } = setup()
  handle({ state: 'start' })
  handle({ state: 'moving', style: { width: 10, color: 'blue' }, multiple: true })
  assert.equal(style.cssText, 'color: blue !important; width: 10px;')
  handle({ state: 'ing', style: { width: 20 } })
  handle({ state: 'finish' })
  assert.equal(commands.length, 1)
  assert.equal(actions.size, 1)
  for (let i = 0; i < 2; i++) {
    commands[0].undo()
    assert.equal(style.cssText, 'color: red !important;')
    assert.equal(actions.size, 0)
    commands[0].execute()
    assert.equal(style.cssText, 'color: blue !important; width: 20px;')
    assert.equal(actions.size, 1)
  }
})

test('wireframe accepts ing without start and a standalone finish', () => {
  const { style, commands, handle } = setup('')
  handle({ state: 'ing', style: { width: 10 } })
  handle({ state: 'finish', style: { width: 20 } })
  handle({ state: 'finish', style: { height: 30 } })
  assert.equal(commands.length, 2)
  commands[1].undo()
  assert.equal(style.cssText, 'width: 20px;')
  commands[0].undo()
  assert.equal(style.cssText, '')
})

test('wireframe implicit input previews immediately and groups updates until debounce', () => {
  const { style, commands, handle, flush } = setup('')
  handle({ style: { width: 10 } })
  handle({ style: { width: 20 } })
  assert.equal(style.cssText, 'width: 20px;')
  assert.equal(commands.length, 0)
  flush()
  assert.equal(commands.length, 1)
  commands[0].undo()
  assert.equal(style.cssText, '')
})

test('wireframe skips unchanged edits and clears an obsolete implicit finish', () => {
  const { commands, handle, flush } = setup('')
  handle({ state: 'start' })
  handle({ state: 'finish' })
  assert.equal(commands.length, 0)
  handle({ style: { width: 10 } })
  handle({ state: 'finish' })
  flush()
  assert.equal(commands.length, 1)
})
