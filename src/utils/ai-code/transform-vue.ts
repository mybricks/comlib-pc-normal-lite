import { loadBabel } from './load-babel'
import { parse, compileScript, compileTemplate, compileStyle } from 'vue/compiler-sfc'

/** Compile SFCs to the same CommonJS file format consumed by FileSystem. */
export function transformVue(source: string, filename: string) {
  const fail = (errors: any[]) => {
    if (errors.length) throw new Error(`[${filename}] ${errors.map(e => e.message || String(e)).join('\n')}`)
  }
  const { descriptor, errors } = parse(source, { filename })
  fail(errors)
  if (descriptor.template?.src || descriptor.script?.src || descriptor.styles.some(s => s.src)) {
    throw new Error(`[${filename}] 暂不支持 SFC 区块的 src 属性，请使用组件 import 或内联区块`)
  }
  if (descriptor.template?.lang && descriptor.template.lang !== 'html') {
    throw new Error(`[${filename}] 暂不支持 template lang=${descriptor.template.lang}`)
  }
  if (descriptor.styles.some(s => s.module || (s.lang && s.lang !== 'css'))) {
    throw new Error(`[${filename}] Vue 样式暂支持普通 CSS 和 scoped CSS`)
  }
  if (!window.Babel) {
    void loadBabel()
    throw new Error('当前环境 Babel 编译器未准备好')
  }
  // Stable, collision-free across different virtual paths, including punctuation.
  const id = 'data-v-' + Array.from(filename).map(c => c.codePointAt(0)!.toString(16)).join('-')
  const scoped = descriptor.styles.some(s => s.scoped)
  const script = descriptor.script || descriptor.scriptSetup
    ? compileScript(descriptor, { id, genDefaultAs: '__sfc__' })
    : null
  let code = script?.content || 'const __sfc__ = {};'
  if (descriptor.template) {
    const template = compileTemplate({
      source: descriptor.template.content, filename, id, scoped,
      compilerOptions: { bindingMetadata: script?.bindings },
    })
    fail(template.errors)
    code += '\n' + template.code + '\n__sfc__.render = render;'
  }
  if (scoped) code += `\n__sfc__.__scopeId = ${JSON.stringify(id)};`
  const css = descriptor.styles.map(style => {
    const result = compileStyle({ source: style.content, filename, id, scoped: !!style.scoped })
    fail(result.errors)
    return result.code
  }).join('\n')
  code += `\nexport const __vueStyles = ${JSON.stringify(css)};\nexport default __sfc__;`
  const transformCode = window.Babel.transform(code, {
    filename: filename + '.ts',
    presets: [['env', { modules: 'commonjs' }]],
    plugins: [['transform-typescript', { isTSX: false }]],
  }).code
  return { transformCode, jsDocMap: new Map() }
}
