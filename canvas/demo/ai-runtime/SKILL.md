---
name: ai-runtime
description: 根据用户需求生成或修改当前 ai-runtime 节点的 React 界面。
---

# AI 界面生成

- 根据触发节点引用定位其项目目录（包含该节点的 canvas.yaml）。
- 使用项目文件工具在该目录中创建或修改 `index.tsx`，保留 canvas.yaml 的 id 和 type。
- `index.tsx` 必须默认导出一个 React 组件，使用 `import React from 'react'`，可以使用 React hooks、HTML 元素及内联样式。
- 可以将复杂逻辑拆分为同目录下的 TS/TSX 文件，通过相对路径导入。
- 已有界面时先读取当前源码，再按用户需求修改。保存实际源码文件，检查文件工具返回的编译结果并修复错误。
