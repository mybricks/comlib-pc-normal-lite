# 画布扩展节点开发与使用指南

本指南用于开发可安装到 Lingstyle 无限画布中的扩展节点（节点类型）。扩展节点通过 Skill 定义 Agent 任务，通过 TypeScript 脚本实现程序逻辑（按需提供），通过 React UI 提供操作入口和结果展示。

**开发任务的文件约定优先于通用无限画布项目的文件约定。** 当用户要求开发或修改扩展节点时，遵循第 1、2 节。在当前开发项目根目录直接创建 `SKILL.md`、`ui/index.ts`、`ui/runtime.tsx` 等文件，禁止额外创建以节点名称命名的外层目录、`canvas.yaml` 或无关的 `note.md`。节点类型由 `SKILL.md` 的 `name` 和 `ui/index.ts` 的 `type` 声明。

## 1. 扩展节点开发

### 1.1 文件结构

直接在当前扩展节点开发项目的根目录创建以下文件。`references/` 和 `scripts/` 按功能需要提供。

```text
当前项目根目录/
├── SKILL.md           # 技能用途、适用场景及执行流程
├── references/       # 详细任务说明
│   └── report.md
├── scripts/          # Agent 可调用的 TypeScript 函数
│   └── count.ts
└── ui/               # React 交互界面
    ├── index.ts      # UI 配置入口
    ├── runtime.tsx
    └── runtime.module.less # runtime 组件样式（按需提供）
```

### 1.2 Skill

根目录的 SKILL.md 使用 YAML frontmatter 声明技能标识和适用场景，正文说明执行流程及参考文档。

```md
---
name: text-statistics # Skill 唯一标识，与 UI type 一致
description: 当需要统计上游节点 Markdown 文件的行数和字符数时使用，生成文本统计报告。
---

# 文本统计

按照 [references/report.md](references/report.md) 执行统计并保存报告。
```

在 `references/` 下使用 Markdown 描述任务涉及的节点、需要读取或修改的内容、执行步骤、脚本参数、结果保存位置及失败处理。

### 1.3 Scripts

TypeScript 脚本平铺在 `scripts/` 下，每个 `.ts` 文件默认导出一个函数，以文件名（不含扩展名）作为 Agent 调用标识。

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

### 1.4 UI

`ui/index.ts` 默认导出 UI 配置对象，仅包含 `type`、`title` 和 `runtime`。

所有自定义 React 组件（包括 `runtime` 根组件和内部子组件）都必须从 `mybricks` 导入 `comRef` 并使用 `comRef` 包裹。UI 配置中的 `runtime` 指向包裹后的组件。

```ts
import runtime from './runtime'

export default {
  type: 'text-statistics', // 节点唯一类型，与 SKILL.md 的 name 一致
  title: '文本统计', // 节点显示名称
  runtime, // React 组件
}
```

UI 样式统一使用 CSS Modules（Less），样式文件放在对应组件同级目录，命名为 `*.module.less`，例如 `runtime.tsx` 对应 `runtime.module.less`。通过默认导入获取类名映射，并使用 `className={styles.xxx}` 应用样式。静态样式写在样式文件中，内联 `style` 仅用于运行时动态计算的样式值。避免定义影响画布宿主或其他节点的全局样式。

### 1.5 交付检查

- 项目根目录包含 `SKILL.md` 和 `ui/index.ts`，UI 入口默认导出包含 `type`、`title`、`runtime` 的配置对象，且 `runtime` 指向实际 React 组件。
- 所有自定义 React 组件均使用从 `mybricks` 导入的 `comRef` 包裹。
- UI 样式使用 `*.module.less`，通过 CSS Modules 类名映射应用到对应组件。
- Skill 的 `name` 与 UI 的 `type` 一致，参考文档及脚本路径有效。
- 开发产物中没有 `canvas.yaml`、额外节点外层目录或无关说明文件。

## 2. UI SDK

宿主通过 props 向 `runtime` 组件注入 SDK。

```ts
interface SDK {
  components: {
    Markdown: React.ComponentType<{ content: string; path?: string }>
  }
  files: {
    read(path: string): string | undefined
    write(path: string, content: string): void
    watch(path: string, update: () => void): () => void
  }
  sendToAgent(params: {
    message: string
    attachments?: Array<{
      type: string
      content?: string
      url?: string
    }>
  }): unknown
}
```

- `components.Markdown` 渲染 `content` 传入的 Markdown 字符串，支持 Mermaid 代码块。当 Markdown 内容来自文件时，应传入 `path`，使用与 `files.read(path)` 相同的节点目录相对路径，以便关联源码选区。直接生成的 Markdown 内容省略 `path`。
- `files.read(path)` 读取当前节点目录下的相对路径文件。文件不存在返回 `undefined`，空文件返回空字符串。
- `files.write(path, content)` 写入当前节点目录下的相对路径文件，支持创建文件和覆盖已有文件，节点目录未初始化时抛出异常。
- `files.watch(path, update)` 订阅文件变化，订阅时立即执行回调。回调中通过 read 获取最新内容，组件卸载或 SDK 变化时取消订阅。
- `sendToAgent(params)` 发起 Agent 任务，附带触发节点以及直接连入、连出的节点引用。可通过 `attachments` 传入一个或多个附件，省略该字段即可发送纯文本任务。
  - `type` 为附件类型，例如 `'image'` 表示图片。具体类型由 Agent 宿主支持情况决定。
  - `content` 可选，为附件内容，例如图片的 Data URL（例如 `data:image/png;base64,...`）。
  - `url` 可选，为附件的访问地址。

发送带图片附件的任务示例：

```ts
sdk.sendToAgent({
  message: '请分析这张截图。',
  attachments: [{
    type: 'image',
    content: canvas.toDataURL('image/png'),
  }, {
    type: 'image',
    url: 'https://example.com/image.png',
  }],
})
```

### 示例

```tsx
import React, { useEffect, useState } from 'react'
import { comRef } from 'mybricks'
import styles from './runtime.module.less'

export default comRef(function TextStatisticsUI({ sdk }: { sdk: SDK }) {
  const { Markdown } = sdk.components
  const reportFile = 'text-statistics-report.md'
  const [report, setReport] = useState(() => sdk.files.read(reportFile))

  useEffect(() => {
    return sdk.files.watch(reportFile, () => {
      setReport(sdk.files.read(reportFile))
    })
  }, [sdk])

  return (
    <div className={styles.container}>
      <button type="button" onClick={() => sdk.sendToAgent({
        message: '请使用 text-statistics 统计触发节点的下游节点中的 Markdown 文件，并生成报告。',
      })}>
        统计文本
      </button>
      {report !== undefined && <Markdown content={report} path={reportFile} />}
    </div>
  )
})
```

`ui/runtime.module.less`：

```less
.container {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
}

```

## 3. 扩展节点安装后的使用规则

以下规则仅适用于扩展节点安装到无限画布后创建和操作节点实例的场景。编写 Skill 和 UI 时可以参考这些规则设计任务流程，仅在实际执行实例任务时操作画布项目中的实例目录及清单。

### 3.1 节点实例

扩展节点安装到无限画布后，每个画布节点实例使用画布项目根目录下的独立一级目录，通过 `canvas.yaml` 声明节点信息，其余文件均以该节点目录为根组织。接入宿主后的节点可通过画布添加菜单创建，Agent 也可以创建对应的目录及清单。

以文本统计节点为例：

```text
项目根目录/
├── requirements/
│   ├── canvas.yaml
│   └── requirements.md
└── statistics/
    ├── canvas.yaml
    └── text-statistics-report.md
```

`statistics/canvas.yaml`：

```yaml
id: u_sd23d # 唯一实例 ID
title: 需求文档统计 # 展示标题
type: text-statistics # 对应 UI 配置中的 type
```

同一类型可创建多个节点实例，各自使用独立 ID 和目录。创建后系统会用宿主返回的组件 ID 替换清单中的临时 ID，并同步更新连接引用。后续编辑应使用保存后的 ID。实例目录保存业务文件、执行报告或生成的源码。

### 3.2 节点协作

扩展节点既可以独立使用，也可以通过连线与一个或多个节点协作。根据 Skill 定义和用户需求，可以读取、生成、分析或修改自身及关联节点的内容。

节点的 `canvas.yaml` 使用 `inputs` 和 `outputs` 声明直接连接的上游和下游画布，例如：

```yaml
id: u_sd23d
title: 需求文档统计
type: text-statistics
outputs:
  - canvasId: u_requirements
  - canvasId: u_design
```

以上连接指向两个画布，`canvasId` 对应目标清单的 `id`。编辑任意一端清单可创建或删除连线，系统自动同步宿主及另一端。重命名目录时保留清单中的连接声明。

通过 SDK 发起 Agent 任务时，宿主提供触发节点、直接连入它的上游节点，以及由它直接连出的下游节点。触发任务与连线方向无关，操作对象由任务说明和 Skill 定义决定。

典型使用场景：

- [文本统计](text-statistics/)（`text-statistics`）：连接文档节点，统计 Markdown 文件并展示报告。
- [React 静态分析与修复](react-test-fix/)（`react-test-fix`）：连接应用节点，校验代码并根据报告修复目标源码。
- [AI 界面生成](ai-runtime/)（`ai-runtime`）：根据需求生成或修改当前节点的 React 界面。

例如，从文本统计节点连线到文档节点，点击「统计文本」，Agent 读取下游文档节点的文件、调用统计脚本并将报告写入触发节点目录，UI 订阅文件变化并展示结果。

### 3.3 实例任务的文件操作规范

- 执行任务前，根据用户需求及节点引用定位对应的画布目录。
- 读取、搜索、新建、修改或删除节点文件时，使用对应节点目录下的项目相对路径。批量操作及 bash 操作遵循同一约定。
- 涉及多个节点时，分别在对应目录下操作，按 Skill 约定保存结果。
- 新建或修改节点内容时，若目录名为 `untitled-{comId}`，根据实际内容重命名并移除临时后缀，同步更新 `canvas.yaml` 的 `title` 和相关路径引用，保留原 `id`。先写入新目录，再删除旧目录。
- 非代码工程类节点遵循节点自身说明。代码工程类节点还需遵循整体开发规范，文件操作限定在对应画布目录内。
