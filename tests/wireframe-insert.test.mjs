import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'

const source = stripTypeScriptTypes((await readFile(new URL(
  '../src/mix/editors/setSegment/insert.ts', import.meta.url,
), 'utf8')).replace(/^import[\s\S]*?from ['"][^'"]+['"];?\s*$/gm, ''))
  .replace(/^export /gm, '').replace('default insert', '')

function setup() {
  const root = { style: { color: 'red' }, classList: [], setAttribute() {}, remove() { this.mounted = false } }
  const commands = []
  const actions = new Set()
  const target = {
    nodeType: 1,
    // Even a source-backed target must never enter source insertion in wireframe mode.
    get dataset() { throw new Error('wireframe read source metadata') },
    appendChild(node) { node.mounted = true },
  }
  const context = {
    updateFile() { assert.fail('wireframe wrote source') },
    component: { actions: {
      addUserAction: action => actions.add(action.id),
      removeUserAction: id => actions.delete(id),
    } },
  }
  const insert = runInNewContext(source + '\ninsert', {
    console, Node: { ELEMENT_NODE: 1 },
    window: { Babel: { transform: () => ({ code: 'exports.default = function Component() {}' }) } },
    document: { createElement: () => ({ style: {}, children: [root], firstElementChild: root }) },
    React: { createElement() {} },
    ReactDOM: { flushSync: fn => fn(), render() {} },
    styleAnalysisPlugin() {},
    config: { getAllDependencies: () => ({}) },
    getShadowRoot() { assert.fail('wireframe accessed source targets') },
    getElementLabel: () => 'node',
    randomUUID: () => 'action',
    buildElementInsertAiRequest: options => ({ jsx: options.jsx }),
    undoRedoManager: { executeBranch(command) { command.execute(); commands.push(command) } },
  })
  return { insert: options => insert(options, { context }), root, target, commands, actions }
}

test('wireframe always uses AI, styles the final DOM and supports undo/redo', () => {
  const { insert, root, target, commands, actions } = setup()
  let resolved = 0
  const result = insert({
    toEle: target, type: 'child', mode: 'wireframe',
    code: () => { resolved++; return { jsx: '<div />' } },
    style: { left: 0, top: 24 },
  })
  assert.equal(result.type, 'success')
  assert.equal(result.refElement, root)
  assert.equal(resolved, 1)
  assert.deepEqual(root.style, { color: 'red', left: '0px', top: '24px', position: 'absolute' })
  assert.equal(commands[0].aiRequest.jsx, '<div />')
  commands[0].undo()
  assert.equal(root.mounted, false)
  assert.equal(actions.size, 0)
  commands[0].execute()
  assert.equal(root.mounted, true)
  assert.equal(actions.size, 1)
  assert.equal(root.style.top, '24px')
})

test('wireframe respects explicit position and allows insertion without style', () => {
  for (const style of [undefined, { left: 10, top: -5, position: 'relative' }]) {
    const { insert, target, root, commands } = setup()
    assert.equal(insert({ toEle: target, type: 'child', mode: 'wireframe', code: { jsx: '<div />' }, style }).type, 'success')
    assert.ok(commands[0].aiRequest)
    assert.equal(root.style.position, style?.position)
  }
})
