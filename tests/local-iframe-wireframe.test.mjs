import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../src/platforms/local-iframe/editors/commitUserActions.ts', import.meta.url), 'utf8')
function setup() {
  const sent = []
  let completed = 0
  let cleared = 0
  const commit = runInNewContext(stripTypeScriptTypes(source
    .replace(/^import .*$/gm, '')
    .replace('export default function', 'function commit')) + '\ncommit', {
    console,
    wireframe: 'wireframe prompt\n',
    buildElementWireframeDescAiRequest: ({ ele, content, index }) => ({
      message: `${index}: ${content}`, chips: [{ ele }],
    }),
    window: { _sandbox_: { helpers: { sendToAgent: (...args) => sent.push(args) } } },
    undoRedoManager: {
      getBranchAIRequests: () => [{ message: 'normal edit', chips: [] }],
      completeBranch: () => completed++,
      clearBranch: () => cleared++,
    },
  })
  return { commit, sent, completed: () => completed, cleared: () => cleared }
}

test('wireframe commit sends screenshot, indexed descriptions and chips to local component', () => {
  const { commit, sent, completed, cleared } = setup()
  const ele = {}
  assert.equal(commit({ id: 'local-id' }, {
    image: 'data:image/png;base64,screenshot',
    labelDesc: [{ index: 2, oriDom: ele, content: '标题区域' }],
  }), true)
  const [id, request] = sent[0]
  assert.equal(id, 'local-id')
  assert.equal(request.message, 'wireframe prompt\n#脚注\n2: 标题区域')
  assert.equal(request.meta.chips[0].ele, ele)
  assert.equal(request.attachments[0].content, 'data:image/png;base64,screenshot')
  assert.equal(request.aiRole, 'fast')
  assert.equal(request.extra.from, '@commitUserActions')
  assert.equal(completed(), 1)
  assert.equal(cleared(), 0)
})

test('wireframe screenshot without descriptions still submits; normal commit retains branch requests', () => {
  const { commit, sent } = setup()
  commit({ id: 'local-id' }, { image: 'screenshot', labelDesc: [] })
  assert.equal(sent[0][1].message, 'wireframe prompt\n')
  assert.equal(sent[0][1].meta.chips.length, 0)
  commit({ id: 'local-id' })
  assert.equal(sent[1][1].message, 'normal edit')
  assert.equal(sent[1][1].attachments, undefined)
})
