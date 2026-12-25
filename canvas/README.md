# 画布目录/canvas.yaml

## DOM 选区描述

画布专用描述通过 `extensions/load/index.ts → global/sandbox/index.ts → createContextSandbox({ buildDomChipInfo })` 按 sandbox 实例注入，实现位于 `global/sandbox/dom-chip-info.ts`。不注册全局 DOM 扩展；未使用该注入的非 canvas 场景保留原有行为。

宿主 slot 通过 chip 的 `comId` 查询当前画布 ID 和生效的 `canvas.yaml` 路径，描述整个画布并提供实际项目目录。Markdown runtime 在正文容器记录 `data-canvas-markdown-component-id` 和 `data-canvas-markdown-file`；内部 DOM 选区通过最近的容器解析归属，并校验文件仍在组件的当前文件视图内。描述首先说明画布 ID 对应项目中 `<一级目录>/canvas.yaml` 的 `id` 字段，与原型节点的说明一致；随后提供 Markdown 文件路径、源码行列起止位置（结束位置不包含）和 UTF-16 字符范围（结束位置不包含），不输出原始 Markdown、渲染 HTML、内容摘要、JSX、LESS 或循环实例信息。渲染节点通过 `data-markdown-position` 保存逗号分隔的数字，顺序为字符起、字符止、行起、行止、列起、列止、全文标记（0/1）；正文根节点的范围仅在内容变更时计算，选区描述直接读取位置，当前 canvas 未提供 citations，直接解析原始 Markdown，不执行引用标记替换，也无需偏移映射；Mermaid 图片关联完整围栏代码块。选区从最近的带位置节点解析，没有位置时明确回退到整个文档。空态不设置这些标记。

原型节点内部 DOM、未识别的节点及归属失效的节点返回 `undefined`，继续使用共享 DOM 描述及现有扩展。

## 文件与组件关联

画布目录/canvas.yaml 包含特殊语义，用于定义画布，以及与组件的关联

```yaml
id: u_wwUPd 画布id
title: 画布标题
type: 画布类型
```
项目数据的 `files` 是完整文件系统，保存 `{ fileName, source }`，其中路径相对项目根目录，`source` 使用 URI 编码。根目录文件、公共文件以及尚未定义画布的目录都可以独立读写。

只有 `<一级目录>/canvas.yaml` 定义画布；嵌套的同名文件按普通文件处理。清单中的 `id` 通过 `components[comId].canvasId` 关联组件。组件的 `data.files` 是该目录的可写派生视图，不重复持久化文件内容。

清单无效或同 ID 关联多个组件时仍保存文件，通过 `canvasContext.getFileDiagnostics()` 报告诊断，批量更新结果也包含诊断。组件尚未就绪不阻止保存，初始化后可直接读取当前文件视图。

多个目录的清单可以使用相同 ID，并复用同一个宿主组件。运行时以最后写入的有效 ID 清单为准，组件 `data.files` 整体切换到该清单所在目录，保留完整文件路径，不合并其他目录的文件。普通源码写入不会切换目录。在同批更新中按清单写入顺序选择最后一份；清单之前写入的源码也参与新目录的编译。选择仅保存在内存中，初始化或重新加载时按顶层 `files` 顺序取同 ID 的第一个清单，因此重载前后选择可能不同。

目录重命名应先写入新目录（清单 ID 不变），再删除旧目录：组件 ID 和状态保持不变。`untitled-{comId}/canvas.yaml` 也遵循此规则。重复 ID 不阻止分发；`global/sandbox/index.ts` 的 `exportDesignerToMessage()` 会在组件 messages 后附加重复清单列表、当前使用路径及清理建议，重复消失后提示自动消失。复制为独立画布需要使用新的 ID。

原型画布切换目录时会同步入口路径，并重挂载内部运行时以重建文件系统和入口监听；宿主组件 ID 和持久化组件数据保留，内部 React 临时状态会重置，避免继续使用旧目录入口。

删除清单后，只要仍有其他相同 ID 的清单，就保留组件；如果删除的是当前目录清单，则按文件顺序选择剩余的第一份并刷新完整文件视图。删除非当前目录清单不会切换目录。最后一份清单删除时，删除宿主组件、关联和组件状态，保留其他源码；因此先删除最后一份清单再分次添加新清单会重新创建组件。宿主主动删除组件会清理该 ID 对应的所有目录文件。清单存在但无效时只报告诊断，不删除组件。

文件仅从顶层 `files` 读取；加载时缺省为空列表。

创建清单文件后，按清单 `type` 调用 `load` 注入的 `apiSet.createSlot`：

- `app.prototype` → `type: app.prototype`、`comNS: basic`（绘制原型，内置节点位于 `canvas/default-nodes/prototype`）
- `markdown.status-quo-analysis` → `type: markdown`、`comNS: markdown.status-quo-analysis`
- `publish` → `type: publish`、`comNS: publish`（发布，扩展节点位于 `canvas/publish`）

组件标题取清单 `title`，缺省为“未命名”。创建返回的 `comId` 通过 `components[comId].canvasId = 清单.id` 建立关联；已有该关联时不重复创建。批量文件全部保存后再创建，因此同批源码和清单的顺序不影响分发。创建失败保留清单并报告诊断，重新写入清单可重试。加载项目时同样会为尚未关联组件的有效清单创建组件。

### 组件与连接存储

`data.components[comId]` 统一保存 `canvasId`、组件自身的 `data`、`inputs` 和 `outputs`。组件尚未初始化时 `data` 可为空，首次挂载沿用宿主数据；`data.files` 仍是统一文件系统的派生视图。

`outputs` 保存目标 Endpoint 数组，`inputs` 保存来源 Endpoint 数组。按有向组件 ID 对识别连接，完整保留两端 Endpoint 的扩展字段。通过 `canvasContext.getConnectedInputs`、`getConnectedOutputs` 查询，通过 `createConnection`、`deleteConnection` 同步维护两端，重复创建或删除均幂等。删除组件或清单时一起清理相关连接。

加载时自动将旧 `componentCanvasIds`、`componentDataSources` 迁移至 `components` 并移除旧字段；兼容旧端口索引，以 `outputs` 为准重建连接，从原有 `inputs` 恢复来源端点数据，清理重复和指向不存在组件的连接。保存后使用新格式。
