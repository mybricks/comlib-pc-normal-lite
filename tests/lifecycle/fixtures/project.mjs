// 最小宿主组件约定：使用真实 Babel 插件处理 comRef，避免绕过组件编译路径。
export function component(body, imports = '', name = 'App') {
  return `import React from 'react';
import { comRef } from 'mybricks';
${imports}
export default comRef(function ${name}() { ${body} });`
}

export const greeting = text => component(`return <div>${text}</div>`)
export const child = text => component(`return <span>${text}</span>`, '', 'Child')
export const withChild = component('return <main><Child /></main>', "import Child from './components/Child'")
export const patch = (fileName, before, after) => [
  { fileName, content: before, language: 'before' },
  { fileName, content: after, language: 'after' },
]
