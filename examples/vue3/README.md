# Vue 3 最小渲染示例

将本目录的 `App.vue` 和 `Counter.vue` 作为 AI 组件的虚拟文件写入，并在宿主配置中指定入口：

```js
componentRuntime: {
  entryFile: 'App.vue'
}
```

使用 `componentRuntime.modules` 时，在 `type: 'frontend'` 的模块上配置 `entryFile: 'App.vue'`。
入口路径必须与虚拟文件路径一致；默认入口仍为 `index.tsx`。

已支持 Vue 3 SFC、`script setup`、内联 TypeScript、Options API、相对组件导入、普通 CSS 和 scoped CSS。运行时自动注入 `vue`，虚拟项目无需自行安装它。组件库显式打包浏览器运行时，挂载器和虚拟模块共用同一实例，不要求 React 宿主提供 `window.Vue`。

代码或依赖更新后重新挂载入口，组件状态会重置。Vue 组件与 React 组件暂不支持直接互相导入使用。

本阶段尚未适配 Vue 的 `mybricks` 页面/弹窗/组件包装 API、Vue 专用 AI 提示词和可视化源码回写。请生成普通 Vue 组件，勿使用 React Hooks 或 React UI 组件库。暂不支持 SFC 样式预处理器、CSS Modules、外部区块 `src`、导入类型参与宏解析和顶层 await。

测试（Node >= 22.13）：

```sh
node --test tests/vue-runtime.test.mjs tests/file-system-relative-imports.test.mjs tests/runtime-error-recovery.test.mjs tests/config-dependencies.test.mjs
```
