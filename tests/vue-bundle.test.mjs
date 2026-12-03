import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import webpack from 'webpack'
import React from 'react'

const root = fileURLToPath(new URL('../', import.meta.url))

test('VueHost and injected Vue runtime load without window.Vue when bare vue is externalized', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'comlib-vue-bundle-'))
  try {
    const entry = path.join(dir, 'entry.js')
    await writeFile(entry, `
      export { vueRuntime } from ${JSON.stringify(path.join(root, 'src/utils/ai-code/vue-runtime.ts'))};
      export { default as VueHost } from ${JSON.stringify(path.join(root, 'src/utils/ai-code/render/next-runtime/utils/HotComponent/VueHost.tsx'))};
    `)
    const compiler = webpack({
      mode: 'development', target: 'web', context: root, entry,
      output: { path: dir, filename: 'bundle.cjs', library: { type: 'commonjs2' } },
      // Reproduce a React host whose build maps vue to an absent global.
      externalsType: 'var',
      externals: { vue: 'Vue', react: 'React' },
      resolve: { extensions: ['.ts', '.tsx', '.js'] },
      module: { rules: [{ test: /\.tsx?$/, use: path.join(root, 'tests/helpers/vue-webpack-loader.cjs') }] },
    })
    const stats = await new Promise((resolve, reject) => {
      compiler.run((error, stats) => compiler.close(closeError => {
        if (error || closeError) reject(error || closeError)
        else resolve(stats)
      }))
    })
    assert.equal(stats.hasErrors(), false, stats.toString({ all: false, errors: true }))
    const module = { exports: {} }
    runInNewContext(await readFile(path.join(dir, 'bundle.cjs'), 'utf8'), { module, exports: module.exports, React })
    assert.equal(typeof module.exports.vueRuntime.createApp, 'function')
    assert.equal(typeof module.exports.vueRuntime.ref, 'function')
    assert.equal(typeof module.exports.VueHost, 'function')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
