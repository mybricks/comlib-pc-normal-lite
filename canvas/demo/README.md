# 画布扩展节点开发指南

扩展节点由 Agent 技能、TypeScript 脚本和 React 交互界面组成。

## 1. 文件结构

以文本统计节点为例，按以下目录约定组织文件。

```text
├── SKILL.md
├── references/
│   └── report.md
├── scripts/
│   └── count.ts
└── ui/
    ├── index.ts
    └── runtime.tsx
```

| 文件或目录 | 职责 |
| --- | --- |
| SKILL.md | 技能说明，定义技能用途、适用场景和执行流程 |
| references/ | Markdown 参考文档，描述具体工作流程及输入输出约定 |
| scripts/ | TypeScript 脚本，实现 Agent 可调用的程序逻辑 |
| ui/ | React 交互界面及相关源码，ui/index.ts 为 UI 配置入口 |

## 2. 编写扩展节点

### 2.1 SKILL.md 和 references

根目录下的 SKILL.md 使用 YAML frontmatter 定义以下字段。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| name | string | Skill 唯一标识，与 UI 配置中的 type 一致 |
| description | string | 技能用途及适用场景，供 Agent 选择技能和节点 |

正文说明执行流程及需要阅读的参考文档。

```md
---
name: text-statistics
description: 当需要统计上游节点 Markdown 文件的行数和字符数时使用，生成文本统计报告。
---

# 文本统计

按照 [references/report.md](references/report.md) 执行统计并保存报告。
```

参考文档统一放在 `references/` 下，使用 `.md` 格式，说明目标节点来源、执行步骤、脚本调用参数、结果保存位置和失败处理。

### 2.2 scripts

TypeScript 脚本平铺在 `scripts/` 下，每个 `.ts` 文件默认导出一个函数，以文件名（不含扩展名）作为 Agent 调用标识。

例如 `scripts/count.ts` 对应 `count` 函数。

```ts
export default function count(file: string, source: string) {
  if (typeof file !== 'string' || typeof source !== 'string') {
    throw new Error('file 和 source 必须是字符串')
  }

  return {
    file,
    lines: source === '' ? 0 : source.split(/\r\n|\r|\n/).length,
    characters: Array.from(source).length,
  }
}
```

在 Skill 的参考文档中说明如何通过 `call_skill_func` 调用脚本，例如 `{"skill":"text-statistics","func":"count","args":{"file":"目标目录/文件.md","source":"文件原文"}}`。

### 2.3 UI

UI 源码放在 `ui/` 下，`ui/index.ts` 默认导出 UI 配置对象。

```ts
import runtime from './runtime'

export default {
  type: 'text-statistics',
  title: '文本统计',
  runtime,
}
```

| 字段 | 说明 |
| --- | --- |
| type | 节点唯一类型，对应 canvas.yaml 的 type |
| title | 节点显示名称 |
| runtime | React 组件，组件文件及辅助源码按需组织 |

## 3. UI SDK

宿主通过 props 向 `runtime` 组件注入 SDK。

```ts
interface SDK {
  files: {
    read(path: string): string | undefined
    watch(path: string, update: () => void): () => void
  }
  sandToAgent(params: { message: string }): unknown
}
```

### sdk.files.read(path)

读取当前节点目录下的文件，path 为相对路径。文件不存在时返回 `undefined`，文件为空时返回空字符串。

### sdk.files.watch(path, update)

订阅节点文件变化。订阅时立即执行 update，回调内通过 read 获取最新内容。返回的取消订阅函数应在组件卸载或 SDK 变化时调用。

### sdk.sandToAgent(params)

向 Agent 发起任务，自动附带当前节点及其上游目标节点的引用。Agent 根据 Skill 约定将报告写入触发节点自身目录。

### 示例

```tsx
import React, { useEffect, useState } from 'react'

export default function TextStatisticsUI({ sdk }: { sdk: SDK }) {
  const reportFile = 'text-statistics-report.md'
  const [report, setReport] = useState(() => sdk.files.read(reportFile))

  useEffect(() => {
    return sdk.files.watch(reportFile, () => {
      setReport(sdk.files.read(reportFile))
    })
  }, [sdk])

  return (
    <div>
      <button type="button" onClick={() => sdk.sandToAgent({
        message: '请使用 text-statistics 统计当前目标节点的 Markdown 文件，并生成报告。',
      })}>
        统计文本
      </button>
      <pre>{report}</pre>
    </div>
  )
}
```
