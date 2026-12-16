import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import Babel from '@babel/standalone'
import { createSourceLoader, projectRoot } from './helpers/source-loader.mjs'

const pluginFile = resolve(projectRoot, 'src/utils/ai-code/render/mybricks/gui-card-next/skill-boundary-plugin.ts')
const plugin = createSourceLoader(new Map([
  [resolve(projectRoot, 'src/mix/context/index.ts'), () => { throw new Error('插件不得加载 context 单例') }],
]))(pluginFile).default
const fileName = 'skills/demo/index.tsx'
const files = [{ fileName: 'skills/demo/SKILL.md' }]
const transform = (code, options = {}) => Babel.transform(code, {
  filename: fileName,
  plugins: [plugin({ fileName, files, ...options })],
})

test('Skill 边界：内部相对引用、三方依赖和裸导入保持可用', () => {
  assert.doesNotThrow(() => transform('import x from "./sub/../utils"; import React from "react"; import "./style.css";'))
})

test('Skill 边界：越界引用抛出错误，回调模式仍聚合错误', () => {
  assert.throws(() => transform('import x from "../shared";'), /禁止跨 skill 引用外部文件/)
  const errors = []
  transform('import x from "../shared"; import y from "../../other";', { onError: error => errors.push(error) })
  assert.equal(errors.length, 1)
  assert.match(errors[0].message, /发现 2 个跨边界 import/)
})

test('Skill 边界：使用各调用侧传入的文件列表，不共享项目状态', () => {
  const code = 'import x from "../shared";'
  assert.throws(() => transform(code), /Skill 边界校验/)
  assert.doesNotThrow(() => transform(code, { files: [] }))
  assert.throws(() => transform(code), /Skill 边界校验/)
  assert.doesNotThrow(() => transform(code, { files: [{ fileName: 'skills/SKILL.md' }] }))
})
