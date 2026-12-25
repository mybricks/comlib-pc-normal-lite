---
name: prototype
description: 原型页面节点，用于创建、编辑和预览原型页面代码。
---

# 原型页面

- 节点目录包含 `canvas.yaml` 与原型页面源码，入口文件默认是目录下的 `index.tsx`。
- 使用项目文件工具读写节点目录内的源码文件，保留 `canvas.yaml` 的 `id` 和 `type`。
- 页面由 React 组件构成，可按需拆分同目录下的 TS/TSX 与 LESS 文件，通过相对路径引用。
