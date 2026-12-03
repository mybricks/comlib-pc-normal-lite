// Run with Node >= 22.13: node --test tests/file-system-relative-imports.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { generate, parse, walk } from 'css-tree'

const root = '../src/utils/ai-code/'
const read = async path => stripTypeScriptTypes(await readFile(new URL(root + path, import.meta.url), 'utf8'))
const sources = await Promise.all([
  'css.ts',
  'render/next-runtime/utils/events.ts',
  'render/next-runtime/utils/fileSystem/watcher.ts',
  'render/next-runtime/utils/tempFilesMap.ts',
  'render/next-runtime/utils/hackProxy.ts',
  'render/next-runtime/utils/fileSystem/index.ts',
].map(read))
// Execute complete production modules, including eval/require, path resolution,
// dependency propagation, CSS composition, watchers and getErrors. Only React and
// browser rendering are replaced; do not duplicate FileSystem methods here.
const source = sources.map(s => s
  .replace(/^import .* from .*$/gm, '')
  .replace(/^export (const|function|class) /gm, '$1 ')
  .replace(/^export \{[^}]+\};?\s*$/gm, '')).join('\n') + '\nFileSystem'

function runtime(files = []) {
  const reported = []
  const FileSystem = runInNewContext(source, {
    generate, parse, walk,
    console: { log() {}, error() {} },
    createHotComponent: ({ entry }) => () => entry.currentImpl(),
    DYNAMIC_MODULE: Symbol('dynamic'),
  })
  const fs = new FileSystem({
    entryFile: 'App.tsx', definitions: {}, css: new Map(),
    dependencies: { mybricks: {} }, onRuntimeError: error => reported.push(error),
  })
  fs.init([js('App.tsx', 'exports.default = () => null'), ...files])
  return fs
}
const js = (filename, compiled) => ({ filename, source: encodeURIComponent(compiled), compiled: encodeURIComponent(compiled) })
const value = (filename, n = 1) => js(filename, `exports.default = ${n}`)
const importing = (filename, path) => js(filename, `exports.default = require(${JSON.stringify(path)}).default`)
const less = (filename, imports = [], classMap = {}, cssContent = '') => js(filename, JSON.stringify({ imports, classMap, cssContent }))
const data = (filename, content) => ({ filename, source: encodeURIComponent(content), compiled: '' })
const put = (fs, file) => fs.update(file.filename, file)
const missing = fs => fs.getErrors().filter(e => e.type === '相对引用错误')
const paths = fs => Object.keys(fs.tempFilesMap)
const importsOf = (fs, filename) => [...fs.filesMap[filename].dependencies].sort()

for (const ext of ['js', 'ts', 'jsx', 'tsx', 'vue']) {
  for (const directory of [false, true]) {
    const target = directory ? `missing/index.${ext}` : `missing.${ext}`
    test(`completing extensionless import with ${target} clears all aliases`, () => {
      const fs = runtime([importing('consumer.ts', './missing')])
      assert.equal(missing(fs).length, 1)
      put(fs, value(target))
      assert.equal(missing(fs).length, 0)
      assert.equal(paths(fs).length, 0)
      assert.deepEqual(importsOf(fs, 'consumer.ts'), [target])
      assert(fs.filesMap[target].dependedBy.has('consumer.ts'))
    })
  }
}

for (const ext of ['ts', 'tsx']) {
  test(`direct ${ext} path repair removes obsolete missing import`, () => {
    const consumer = `consumer.${ext}`
    const fs = runtime([value('correct.ts'), importing(consumer, './wrong')])
    put(fs, importing(consumer, './correct'))
    assert.equal(missing(fs).length, 0)
    assert.deepEqual(importsOf(fs, consumer), ['correct.ts'])
  })
  test(`direct ${ext} failure drops old imports and keeps newly visited imports`, () => {
    const consumer = `consumer.${ext}`
    const fs = runtime([value('old.ts'), importing(consumer, './old')])
    put(fs, js(consumer, `require('./new'); throw new Error('interrupted'); require('./old')`))
    assert(fs.filesMap[consumer].errors.runtime)
    assert(!fs.filesMap['old.ts'].dependedBy.has(consumer))
    assert(fs.tempFilesMap.new.dependedBy.has(consumer))
    put(fs, value('new.ts', 2))
    assert(fs.filesMap['new.ts'].dependedBy.has(consumer))
    put(fs, js(consumer, 'exports.default = () => null'))
    assert.equal(fs.filesMap[consumer].errors.runtime, null)
    assert.equal(importsOf(fs, consumer).length, 0)
    assert(!fs.filesMap['old.ts'].dependedBy.has(consumer))
  })
}

test('changing one wrong path to another replaces the diagnostic', () => {
  const fs = runtime([importing('a.ts', './wrong')])
  put(fs, importing('a.ts', './other'))
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /other/)
  assert.doesNotMatch(missing(fs)[0].message, /wrong/)
})

test('shared missing import survives partial repair and disappears after all repairs', () => {
  const fs = runtime([value('ok.ts'), importing('a.ts', './missing'), importing('b.ts', './missing')])
  put(fs, importing('a.ts', './ok'))
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /b.ts/)
  assert.doesNotMatch(missing(fs)[0].message, /a.ts/)
  put(fs, importing('b.ts', './ok'))
  assert.equal(paths(fs).length, 0)
})

test('shared missing import survives partial deletion and disappears after last importer deletion', () => {
  const fs = runtime([importing('a.ts', './missing'), importing('b.ts', './missing')])
  fs.delete('a.ts')
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /b.ts/)
  fs.delete('b.ts')
  assert.equal(paths(fs).length, 0)
})

test('completing a shared missing module migrates every importer and future edits propagate', () => {
  const fs = runtime([importing('a.ts', './missing'), importing('b.ts', './missing')])
  put(fs, value('missing.ts', 3))
  for (const name of ['a.ts', 'b.ts']) assert.deepEqual(importsOf(fs, name), ['missing.ts'])
  put(fs, value('missing.ts', 7))
  for (const name of ['a.ts', 'b.ts']) assert.equal(fs.filesMap[name].module.default, 7)
  fs.delete('b.ts')
  assert(!fs.filesMap['missing.ts'].dependedBy.has('b.ts'))
})

test('explicit missing extension followed by extensionless importer keeps a resolvable dependency key', () => {
  const fs = runtime([importing('a.ts', './missing.ts'), importing('b.ts', './missing')])
  put(fs, value('b.ts'))
  put(fs, value('a.ts'))
  assert.equal(paths(fs).length, 0)
})

test('parent segments resolve before missing-path cleanup', () => {
  const fs = runtime([value('shared.ts'), importing('pages/detail/a.ts', '../wrong')])
  put(fs, importing('pages/detail/a.ts', '../../shared'))
  assert.equal(paths(fs).length, 0)
  assert.deepEqual(importsOf(fs, 'pages/detail/a.ts'), ['shared.ts'])
})

test('successful dependency refresh preserves an active missing module despite alias contraction', () => {
  const fs = runtime([value('trigger.ts'), js('a.ts', `require('./trigger'); exports.default = require('./missing').default`)])
  const placeholder = fs.tempFilesMap.missing
  put(fs, value('trigger.ts', 2))
  assert.equal(missing(fs).length, 1)
  assert.equal(fs.tempFilesMap.missing, placeholder)
  assert(placeholder.dependedBy.has('a.ts'))
  put(fs, value('missing.ts', 9))
  assert.equal(fs.filesMap['a.ts'].module.default, 9)
})

test('alias contraction preserves both shared importers across repeated refreshes', () => {
  const code = `require('./trigger'); exports.default = require('./missing').default`
  const fs = runtime([value('trigger.ts'), js('a.ts', code), js('b.ts', code)])
  for (let n = 2; n < 6; n++) put(fs, value('trigger.ts', n))
  assert.equal(missing(fs).length, 1)
  assert.equal(fs.tempFilesMap.missing.dependedBy.size, 2)
})

test('conditional dependency disappears only after a successful refresh stops using it', () => {
  const fs = runtime([value('flag.ts'), js('a.ts', `const flag=require('./flag').default; if(flag) require('./missing'); exports.default=flag`)])
  put(fs, value('flag.ts', 0))
  assert.equal(paths(fs).length, 0)
  assert.equal(fs.filesMap['a.ts'].module.default, 0)
  put(fs, value('flag.ts', 1))
  assert.equal(missing(fs).length, 1)
})

for (const ext of ['ts', 'tsx']) {
  test(`failed ${ext} dependency refresh drops unvisited imports and recovers after fixing the accessed dependency`, () => {
    const consumer = `a.${ext}`
    const code = `const flag=require('./flag').default; if(!flag) throw Error('not ready'); const later=require('./later').default; exports.default=()=>later`
    const fs = runtime([value('flag.ts'), value('later.ts'), js(consumer, code)])
    put(fs, value('flag.ts', 0))
    assert(fs.filesMap[consumer].errors.runtime)
    assert(!fs.filesMap['later.ts'].dependedBy.has(consumer))
    fs.params.dependencies.counter = { attempts: 0 }
    put(fs, js(consumer, `require('counter').attempts++; ${code}`))
    const before = fs.params.dependencies.counter.attempts
    put(fs, value('later.ts', 2))
    assert.equal(fs.params.dependencies.counter.attempts, before)
    put(fs, value('flag.ts', 1))
    assert.equal(fs.filesMap[consumer].errors.runtime, null)
  })
}

test('direct syntax error clears stale missing diagnostics and reports a runtime error', () => {
  const fs = runtime([importing('a.ts', './missing')])
  put(fs, js('a.ts', 'invalid {{{'))
  assert(fs.filesMap['a.ts'].errors.runtime)
  assert.equal(missing(fs).length, 0)
  put(fs, value('a.ts'))
  assert.equal(missing(fs).length, 0)
})

for (const target of ['child.ts', 'child/index.ts', 'child.tsx', 'style.less', 'data.json', 'notes.md']) {
  test(`delete/recreate ${target} diagnoses missing reference and reconnects importer`, () => {
    const make = n => target.endsWith('.less') ? less(target, [], { label: `label${n}` })
      : target.endsWith('.json') ? data(target, JSON.stringify(n))
      : target.endsWith('.md') ? data(target, String(n))
      : target.endsWith('.tsx') ? js(target, `exports.default = () => ${n}`) : value(target, n)
    const path = target.startsWith('child') ? './child' : `./${target}`
    const fs = runtime([make(1), importing('consumer.ts', path)])
    fs.delete(target)
    assert.equal(missing(fs).length, 1)
    put(fs, make(2))
    assert.equal(missing(fs).length, 0)
    assert(fs.filesMap[target].dependedBy.has('consumer.ts'))
    const result = fs.filesMap['consumer.ts'].module.default
    if (target.endsWith('.tsx')) assert.equal(result(), 2)
    else if (target.endsWith('.less')) assert.equal(result.label, 'label2')
    else assert.equal(result, target.endsWith('.md') ? '2' : 2)
  })
}

test('deleting an importer with both inbound and missing outbound references keeps only inbound missing error', () => {
  const fs = runtime([importing('middle.ts', './gone'), importing('top.ts', './middle')])
  fs.delete('middle.ts')
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /middle.ts/)
  assert.doesNotMatch(missing(fs)[0].message, /gone/)
})

test('deleting a shared dependency refreshes every importer and recreating it restores a transitive chain', () => {
  const fs = runtime([value('leaf.ts'), importing('a.ts', './leaf'), importing('b.ts', './leaf'), importing('top.ts', './a')])
  fs.delete('leaf.ts')
  assert.equal(missing(fs).length, 1)
  assert.equal(fs.tempFilesMap['leaf.ts'].dependedBy.size, 2)
  put(fs, value('leaf.ts', 8))
  for (const name of ['a.ts', 'b.ts', 'top.ts']) assert.equal(fs.filesMap[name].module.default, 8)
})

test('deleting nonexistent files is a no-op and leading slash is normalized', () => {
  const fs = runtime([value('x.ts')])
  fs.delete('not-there.ts')
  fs.delete('/x.ts')
  assert(!fs.filesMap['x.ts'])
  assert.equal(missing(fs).length, 0)
})

test('fileChange observers see the final missing-reference state after deletion and recovery', () => {
  const fs = runtime([value('x.ts'), importing('a.ts', './x')])
  const counts = []
  fs.events.on('fileChange', () => counts.push(missing(fs).length), false)
  fs.delete('x.ts')
  put(fs, value('x.ts'))
  assert.deepEqual(counts, [1, 0])
})

test('LESS direct load exceptions clear stale dependency edges and allow direct repair', () => {
  const fs = runtime([less('base.less'), less('main.less', ['./base.less'])])
  assert.throws(() => put(fs, js('main.less', 'broken JSON')))
  assert(!fs.filesMap['base.less'].dependedBy.has('main.less'))
  put(fs, less('base.less', [], { color: 'color' }))
  put(fs, less('main.less', ['./base.less']))
  assert.equal(fs.filesMap['main.less'].module.classMap.color, 'color')
})

test('LESS missing imports survive linked refresh and disappear after completion', () => {
  const fs = runtime([less('base.less'), less('main.less', ['./base.less', './missing.less'])])
  put(fs, less('base.less', [], { x: 'x' }))
  assert.equal(missing(fs).length, 1)
  put(fs, less('missing.less', [], { y: 'y' }))
  assert.equal(missing(fs).length, 0)
  assert.equal(fs.filesMap['main.less'].module.classMap.y, 'y')
})

test('failed reload replaces obsolete forbidden package diagnostics with newly seen ones', () => {
  const fs = runtime([js('a.ts', `require('old-package'); exports.default=1`)])
  put(fs, js('a.ts', `require('new-package'); throw Error('broken')`))
  assert.deepEqual([...fs.tempDependencies.get('a.ts')].sort(), ['new-package'])
  put(fs, value('a.ts'))
  assert(!fs.tempDependencies.has('a.ts'))
})

test('successful reload keeps current forbidden package diagnostics only', () => {
  const fs = runtime([js('a.ts', `require('old-package')`)])
  put(fs, js('a.ts', `require('current-package')`))
  assert.deepEqual([...fs.tempDependencies.get('a.ts')], ['current-package'])
})

test('deleting an importer clears its forbidden package diagnostics', () => {
  const fs = runtime([js('a.ts', `require('forbidden')`)])
  fs.delete('a.ts')
  assert(!fs.tempDependencies.has('a.ts'))
})

test('repeated repair/delete/recreate cycles leave no orphan temporary modules', () => {
  const fs = runtime([importing('a.ts', './x')])
  for (let n = 0; n < 5; n++) {
    put(fs, value('x.ts', n))
    assert.equal(paths(fs).length, 0)
    fs.delete('x.ts')
    assert.equal(missing(fs).length, 1)
  }
  fs.delete('a.ts')
  assert.equal(paths(fs).length, 0)
})

test('completing an empty LESS module refreshes JS importers even when class maps are equal', () => {
  const fs = runtime([importing('a.ts', './empty.less')])
  const placeholder = fs.filesMap['a.ts'].module.default
  put(fs, less('empty.less'))
  assert.equal(missing(fs).length, 0)
  assert.notEqual(fs.filesMap['a.ts'].module.default, placeholder)
  assert.equal(fs.filesMap['a.ts'].module.default, fs.filesMap['empty.less'].module.default)
})

test('real files take precedence over stale temporary extension candidates', () => {
  const fs = runtime([importing('a.ts', './x.jsx')])
  put(fs, value('x.ts', 5))
  put(fs, importing('a.ts', './x'))
  assert.equal(fs.filesMap['a.ts'].module.default, 5)
  assert.equal(missing(fs).length, 0)
})

test('deletion falls back to another existing extension without a false missing diagnostic', () => {
  const fs = runtime([value('x.js', 1), value('x.ts', 2), importing('a.ts', './x')])
  assert.equal(fs.filesMap['a.ts'].module.default, 1)
  fs.delete('x.js')
  assert.equal(missing(fs).length, 0)
  assert.equal(fs.filesMap['a.ts'].module.default, 2)
  assert.deepEqual(importsOf(fs, 'a.ts'), ['x.ts'])
})

test('missing entry deletion and recreation recovers getErrors', () => {
  const fs = runtime()
  fs.delete('App.tsx')
  assert(fs.getErrors().some(e => /入口文件/.test(e.message)))
  put(fs, js('App.tsx', 'exports.default=()=>null'))
  assert.equal(fs.getErrors().length, 0)
})

test('named component wrappers remain stable when a missing JSX dependency is repaired', () => {
  const fs = runtime([js('a.tsx', `require('./missing'); exports.Named = () => 3; exports.default=()=>1`)])
  const named = fs.filesMap['a.tsx'].module.Named
  const component = fs.filesMap['a.tsx'].module.default
  put(fs, value('missing.ts'))
  assert.equal(fs.filesMap['a.tsx'].module.Named, named)
  assert.equal(fs.filesMap['a.tsx'].module.default, component)
  assert.equal(named(), 3)
  assert.equal(component(), 1)
})

test('LESS content-only updates preserve JS modules while class-map changes refresh them', () => {
  const fs = runtime([less('base.less', [], { x: 'x' }), importing('a.ts', './base.less')])
  const module = fs.filesMap['a.ts'].module
  put(fs, less('base.less', [], { x: 'x' }, '.x {color: red}'))
  assert.equal(fs.filesMap['a.ts'].module, module)
  put(fs, less('base.less', [], { x: 'changed' }))
  assert.notEqual(fs.filesMap['a.ts'].module, module)
  assert.equal(fs.filesMap['a.ts'].module.default.x, 'changed')
})

test('failed direct update clears old missing references and keeps newly visited ones', () => {
  const fs = runtime([importing('a.ts', './old')])
  put(fs, js('a.ts', `require('./new'); throw Error('failed')`))
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /new/)
  assert.doesNotMatch(missing(fs)[0].message, /old/)
  assert(fs.filesMap['a.ts'].errors.runtime)
  put(fs, importing('a.ts', './new'))
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /new/)
  assert.doesNotMatch(missing(fs)[0].message, /old/)
})

test('renaming a dependency and repairing its importer clears the old missing path', () => {
  const fs = runtime([value('old.ts'), importing('a.ts', './old')])
  fs.delete('old.ts')
  put(fs, value('renamed.ts', 6))
  put(fs, importing('a.ts', './renamed'))
  assert.equal(missing(fs).length, 0)
  assert.equal(fs.filesMap['a.ts'].module.default, 6)
})

test('missing modules with the same basename in different directories clean independently', () => {
  const fs = runtime([importing('one/a.ts', './missing'), importing('two/a.ts', './missing')])
  put(fs, value('one/missing.ts'))
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /two\/missing/)
  fs.delete('two/a.ts')
  assert.equal(paths(fs).length, 0)
})

test('cyclic JS dependency deletion and recreation terminates and repairs missing references', () => {
  const fs = runtime([js('a.ts', `require('./b'); exports.default=1`), js('b.ts', `require('./a'); exports.default=2`)])
  assert.equal(missing(fs).length, 0)
  fs.delete('a.ts')
  assert.equal(missing(fs).length, 1)
  put(fs, js('a.ts', `require('./b'); exports.default=3`))
  assert.equal(missing(fs).length, 0)
  assert(fs.filesMap['a.ts'].dependedBy.has('b.ts'))
  assert(fs.filesMap['b.ts'].dependedBy.has('a.ts'))
})

for (const ext of ['json', 'md']) {
  test(`updating an existing ${ext} resource refreshes its importers`, () => {
    const fs = runtime([data(`x.${ext}`, '1'), importing('a.ts', `./x.${ext}`)])
    put(fs, data(`x.${ext}`, '2'))
    assert.equal(fs.filesMap['a.ts'].module.default, ext === 'md' ? '2' : 2)
  })
}

for (const path of [
  '../../../../../../components/ActionContent',
  '../../../../../..//components/ActionContent',
]) {
  test(`root-escaping path ${path} reports missing instead of loading an existing component`, () => {
    const consumer = 'pages/detail/Overview.tsx'
    const fs = runtime([
      value('components/ActionContent.ts', 42),
      importing(consumer, '../../components/ActionContent'),
    ])
    put(fs, importing(consumer, path))
    assert.equal(missing(fs).length, 1)
    assert.match(missing(fs)[0].message, /\.\.\/components\/ActionContent/)
    assert(!fs.filesMap['components/ActionContent.ts'].dependedBy.has(consumer))
    assert(!fs.filesMap[consumer].dependencies.has('components/ActionContent.ts'))
    put(fs, importing(consumer, '../../components/ActionContent'))
    assert.equal(missing(fs).length, 0)
    assert.equal(paths(fs).length, 0)
    assert(fs.filesMap['components/ActionContent.ts'].dependedBy.has(consumer))
  })
}

for (const path of ['../../components/ActionContent', '../..//components//ActionContent', './../../components/./ActionContent']) {
  test(`valid root-relative traversal ${path} resolves during initialization`, () => {
    const fs = runtime([
      importing('pages/detail/Overview.ts', path),
      value('components/ActionContent.ts', 42),
    ])
    assert.equal(missing(fs).length, 0)
    assert.equal(fs.filesMap['pages/detail/Overview.ts'].module.default, 42)
  })
}

test('root-level parent traversal does not accidentally match a root-level file', () => {
  const fs = runtime([value('target.ts'), importing('a.ts', '../target')])
  assert.equal(missing(fs).length, 1)
  assert.match(missing(fs)[0].message, /\.\.\/target/)
  put(fs, importing('a.ts', './target'))
  assert.equal(paths(fs).length, 0)
})

test('initialization preserves root escape and never treats it as a dependency on a real root file', () => {
  const fs = runtime([importing('pages/a.ts', '../../target'), value('target.ts')])
  assert.equal(missing(fs).length, 1)
  assert(!fs.filesMap['target.ts'].dependedBy.has('pages/a.ts'))
})

test('escaping and valid imports by separate files do not share the same placeholder', () => {
  const fs = runtime([
    value('target.ts', 4),
    importing('pages/a.ts', '../../target'),
    importing('pages/b.ts', '../target'),
  ])
  assert.equal(missing(fs).length, 1)
  assert.equal(fs.filesMap['pages/b.ts'].module.default, 4)
  fs.delete('pages/a.ts')
  assert.equal(paths(fs).length, 0)
})
