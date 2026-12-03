import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import Babel from '@babel/standalone'
import * as Vue from 'vue/dist/vue.runtime.esm-browser.prod.js'
import * as compiler from 'vue/compiler-sfc'
import { composeLessImports, getCompiledCssContent } from './helpers/runtime-css.mjs'

const read = async path => stripTypeScriptTypes(await readFile(new URL('../src/' + path, import.meta.url), 'utf8'))
const transformSource = (await read('utils/ai-code/transform-vue.ts')).replace(/^import .*$/gm, '')
const { transformVue } = runInNewContext(transformSource.replace('export function', 'function') + '\n({ transformVue })', {
  ...compiler, window: { Babel },
})
const sources = await Promise.all([
  'utils/ai-code/render/next-runtime/utils/events.ts',
  'utils/ai-code/render/next-runtime/utils/fileSystem/watcher.ts',
  'utils/ai-code/render/next-runtime/utils/tempFilesMap.ts',
  'utils/ai-code/render/next-runtime/utils/hackProxy.ts',
  'utils/ai-code/render/next-runtime/utils/fileSystem/index.ts',
].map(read))
const fsSource = sources.map(s => s.replace(/^import .* from .*$/gm, '')
  .replace(/^export (const|function|class) /gm, '$1 ')
  .replace(/^export \{[^}]+\};?\s*$/gm, '')).join('\n') + '\nFileSystem'

function runtime(files) {
  const reported = []
  const FileSystem = runInNewContext(fsSource, {
    console, composeLessImports, getCompiledCssContent,
    createHotComponent: ({ entry }) => () => entry.currentImpl,
    DYNAMIC_MODULE: Symbol(),
  })
  const css = new Map()
  const fs = new FileSystem({ entryFile: 'App.vue', definitions: {}, css,
    dependencies: { vue: Vue, mybricks: {} }, onRuntimeError: error => reported.push(error) })
  fs.init(files)
  return { fs, css, reported }
}
const file = (filename, source) => ({ filename, source: encodeURIComponent(source),
  compiled: encodeURIComponent(transformVue(source, filename).transformCode) })

// Execute real Vue rendering/reactivity without a browser dependency.
function mount(component) {
  const node = (type, text = '') => ({ type, text, children: [], props: {}, parent: null })
  const renderer = Vue.createRenderer({
    createElement: node, createText: text => node('text', text), createComment: text => node('comment', text),
    setText: (el, text) => { el.text = text },
    setElementText: (el, text) => { el.text = text; el.children = [] },
    parentNode: el => el.parent,
    nextSibling: el => el.parent?.children[el.parent.children.indexOf(el) + 1] || null,
    patchProp: (el, key, old, value) => { el.props[key] = value },
    setScopeId: (el, id) => { el.props[id] = '' },
    insert(el, parent, anchor = null) {
      if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1)
      el.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
      parent.children.splice(index, 0, el)
    },
    remove(el) { el.parent.children.splice(el.parent.children.indexOf(el), 1); el.parent = null },
  })
  const root = node('root')
  const app = renderer.createApp(component)
  app.mount(root)
  return { root, app }
}

test('Vue SFC entry renders setup TS, child imports, scoped styles and reactive events', async () => {
  const { fs, css, reported } = runtime([
    file('Child.vue', '<script setup lang="ts">defineProps<{ label: string }>()</script><template><span>{{ label }}</span></template>'),
    file('App.vue', `<script setup lang="ts">
      import { ref } from 'vue'; import Child from './Child';
      const count = ref<number>(0)
    </script><template><div class="page"><button @click="count++">{{count}}</button><Child label="hello" /></div></template>
    <style scoped>.page { color: red; }</style>`),
  ])
  assert.equal(reported.length, 0)
  const { root, app } = mount(fs.get('App.vue', { isEntry: true }).__default)
  const div = root.children[0]
  assert.equal(div.children[0].text, '0')
  assert.equal(div.children[1].text, 'hello')
  div.children[0].props.onClick()
  await Vue.nextTick()
  assert.equal(div.children[0].text, '1')
  assert.match(css.get('App.vue'), /data-v-/)
  assert.ok(Object.keys(div.props).some(k => k.startsWith('data-v-')))
  app.unmount()
  assert.equal(root.children.length, 0)
})

test('child updates propagate to entry; removing styles clears them; Options API works', () => {
  const { fs, css, reported } = runtime([
    file('Child.vue', '<template><span>before</span></template><style scoped>span{color:red}</style>'),
    file('App.vue', `<script>import Child from './Child.vue'; export default { components: { Child }, data() { return { label: 'options' } } }</script><template><div>{{label}}<Child/></div></template>`),
  ])
  const previous = fs.get('App.vue', { isEntry: true }).__default
  fs.update('Child.vue', file('Child.vue', '<template><span>after</span></template>'))
  assert.notEqual(fs.get('App.vue', { isEntry: true }).__default, previous)
  assert.equal(css.get('Child.vue'), '')
  const { root, app } = mount(fs.get('App.vue', { isEntry: true }).__default)
  assert.equal(root.children[0].children.at(-1).text, 'after')
  assert.equal(reported.length, 0)
  app.unmount()
})

test('malformed SFC and unsupported styles fail compilation with a filename', () => {
  assert.throws(() => transformVue('<template><div></template>', 'Broken.vue'), /Broken.vue/)
  assert.throws(() => transformVue('<template><div/></template><style lang="less">a{}</style>', 'Less.vue'), /Less.vue/)
})


test('runtime dependency injection keeps the bundled Vue instance even when the host returns undefined', async () => {
  const source = (await read('utils/ai-code/render/useDependencies/index.ts'))
    .replace(/^import .*$/gm, '').replace(/export \{ useDependencies \}/, '')
  const useDependencies = runInNewContext(source + '\nuseDependencies', {
    vueRuntime: Vue,
    useMemo: fn => fn(),
    setWindowProxyDesignMode() {}, useWindowProxy() {},
    config: { getFrontEndDataSouce() {}, getFrontendMode: () => 'default' },
    createMyBricks: () => ({}),
    DYNAMIC_MODULE: Symbol(),
    window: { _sandbox_: { config: { componentRuntime: {
      getDependencies: () => ({ vue: { module: undefined } }),
    } } } },
  })
  const dependencies = useDependencies({
    dependencies: { vue: undefined }, id: 'test', env: {}, data: {}, activeEnv: 'dev',
  })
  assert.equal(dependencies.vue, Vue)
  assert.equal(typeof dependencies.vue.createApp, 'function')
})

test('undefined module dependencies report the package name instead of a DYNAMIC_MODULE TypeError', () => {
  const { fs, reported } = runtime([])
  const compiled = "require('vue'); exports.default = {};"
  fs.params.dependencies.vue = undefined
  fs.update('App.vue', { filename: 'App.vue', source: '', compiled: encodeURIComponent(compiled) })
  assert.equal(reported.length, 1)
  assert.match(reported[0].message, /App.vue.*vue.*未注入/)
  assert.doesNotMatch(reported[0].message, /Symbol|DYNAMIC_MODULE/)
})
