# 画布扩展节点开发指南

扩展节点可以将 Agent 的工作流程（Skill）、确定性的程序逻辑（scripts）和画布上的 React 交互界面（ui）打包为一个扩展。

## 1. 文件结构

一个扩展节点的目录结构如下，以文本统计节点为例。

```text
├── index.ts
├── SKILL.md
├── references/
│   └── report.md
├── scripts/
│   └── count.ts
└── ui/
    ├── index.ts
    └── runtime.tsx
```

| 文件 | 职责 |
| --- | --- |
| index.ts | 扩展入口，声明 Skill 元数据，组合文件、脚本和 UI |
| SKILL.md | Agent 的技能说明，包含适用场景和执行入口 |
| references/ | 具体工作流程及输入输出约定 |
| scripts/ | 实现具体功能的 TypeScript 函数 |
| ui/index.ts | 节点类型、标题和运行时 |
| ui/runtime.tsx | React 组件，通过宿主注入的 sdk 读取文件和发起 Agent 任务 |

## 2. 编写扩展节点

### 2.1 定义扩展入口

入口默认导出符合 `ExtensionSkill` 类型的对象。

```ts
import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import reportMd from './references/report.md'
import count from './scripts/count'
import ui from './ui'

export default {
  name: 'text-statistics',
  displayName: '文本统计',
  description: '统计上游节点的 Markdown 文件行数和字符数，并生成报告。',
  files: [
    { path: 'SKILL.md', content: skillMd },
    { path: 'references/report.md', content: reportMd },
  ],
  scripts: { count },
  ui: ui(),
} satisfies ExtensionSkill
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| name | string | Skill 唯一标识，供 Agent 调用 |
| displayName | string，可选 | 技能显示名 |
| description | string，可选 | 技能用途 |
| files | CanvasSkillFile[]，可选 | 技能文档列表，path 相对于技能目录，content 为文本 |
| scripts | Record<string, (...args: any[]) => any>，可选 | Agent 可调用的函数集合 |
| ui | ExtensionNode，可选 | 节点的 UI 配置 |

建议保持 Skill 的 name、SKILL.md 的 name 和 ui.type 一致，并使用唯一标识。

### 2.2 编写 SKILL.md 和 references

SKILL.md 使用 YAML frontmatter 定义技能名、用途，正文说明何时执行任务及需要阅读哪些参考文件。

```md
---
name: text-statistics
description: 统计上游节点的 Markdown 文件行数和字符数，并生成报告。
---

# 文本统计

按照 [references/report.md](references/report.md) 执行统计并保存报告。
```

参考文档应明确目标节点来源、获取文件的方式、脚本调用参数、报告的保存位置和失败处理。所有供 Agent 阅读的参考文件都要加入入口的 files。

### 2.3 编写 scripts

在 scripts/count.ts 中编写普通 TypeScript 函数，明确输入参数及返回结果。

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

在扩展入口 index.ts 中导入函数，并添加到 scripts 对象。

```ts
import count from './scripts/count'

// 扩展入口对象中的 scripts 字段
scripts: { count }
```

在 references/report.md 中说明何时执行 count、需要传入哪些数据，以及如何使用返回结果。

### 2.4 编写 UI

ui/index.ts 返回 `ExtensionNode` 配置。

```ts
import runtime from './runtime'

export default function () {
  return {
    type: 'text-statistics',
    title: '文本统计',
    runtime,
  }
}
```

| 字段 | 说明 |
| --- | --- |
| type | 节点唯一类型，对应 canvas.yaml 的 type |
| title | 添加节点菜单中的标题 |
| runtime | React 组件类型 |

在 ui/runtime.tsx 中编写 React 组件，通过 props 接收 sdk。

```tsx
export default function TextStatisticsUI({ sdk }: { sdk: SDK }) {
  return (
    <div>
      <button type="button" onClick={() => sdk.sandToAgent({
        message: "请使用 text-statistics 统计当前目标节点的 Markdown 文件，并生成报告。",
      })}>
        统计文本
      </button>
    </div>
  )
}
```

SDK 类型及文件读取和监听方式见下一节。

## 3. UI SDK

SDK 由宿主注入 runtime 组件。示例中的类型定义如下。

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

```ts
read(path: string): string | undefined
```

读取当前节点目录下的文件。path 使用相对于当前节点目录的路径，如 `text-statistics-report.md`。文件不存在时返回 undefined。文件为空时返回空字符串。

### sdk.files.watch(path, update)

```ts
watch(path: string, update: () => void): () => void
```

订阅文件相关变化，返回取消订阅函数。订阅时会立即执行 update，节点文件变化时也可能触发回调。回调内应重新 read 获取最新值。

```tsx
useEffect(() => {
  const update = () => setReport(sdk.files.read('text-statistics-report.md'))
  const unwatch = sdk.files.watch('text-statistics-report.md', update)
  update()
  return unwatch
}, [sdk])
```

组件卸载或 sdk 变化时通过 effect 清理订阅。报告写入由 Agent 使用项目文件工具执行。

### sdk.sandToAgent(params)

```ts
sandToAgent(params: { message: string }): unknown
```

用于向 Agent 发起任务。

```ts
sdk.sandToAgent({
  message: '请使用 text-statistics 统计当前目标节点的 Markdown 文件，并生成报告。',
})
```

发送时会自动附带当前节点及其上游目标节点的引用。

Agent 执行任务后，将报告写入节点目录，UI 通过文件读取接口展示结果。

## 4. 节点执行流程

1. 用户点击节点按钮，UI 调用 `sdk.sandToAgent` 发起任务。
2. Agent 阅读 SKILL.md 和相关参考文档，获取目标节点的文件。
3. Agent 执行 scripts 中定义的统计函数。
4. Agent 按照参考文档的约定，将结果保存到触发节点自身目录的报告文件。
5. UI 通过 `sdk.files.watch` 接收文件变化，调用 `sdk.files.read` 获取并展示最新结果。
