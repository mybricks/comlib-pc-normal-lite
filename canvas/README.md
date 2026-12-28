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
组件节点的 `props.data.files` 保存所属目录的文件，项目数据的 `unassignedFiles` 保存根目录文件、公共文件和尚未归属组件的目录文件。文件格式为 `{ fileName, source }`，路径相对项目根目录，`source` 使用 URI 编码。`canvasContext.getSourceFiles()` 聚合两处文件供 AI、代码面板及版本管理读取。

只有 `<一级目录>/canvas.yaml` 定义画布；嵌套的同名文件按普通文件处理。清单中的 `id` 通过 `components[comId].canvasId` 关联组件。节点直接持有文件数据，文件随归属变化在节点与 `unassignedFiles` 之间移动。

清单无效或同 ID 关联多个组件时仍保存文件，通过 `canvasContext.getFileDiagnostics()` 报告诊断。组件尚未注册时，待分发文件暂存于 `unassignedFiles`，注册时转移到节点并在 Context 就绪后编译。创建接口只传 `type`、`comNS`、`title`，同步初始化时暂缓生成默认清单，等 `createSlot` 返回 `comId` 后建立归属。

多个目录的清单可以使用相同 ID，并复用同一个宿主组件。最后写入的有效清单所在目录转移到节点，原目录转回 `unassignedFiles`。普通源码写入不会切换目录。同批更新先处理全部源码及清单，再确定归属。重新加载时优先使用节点自身的清单确定生效目录。

目录重命名应先写入新目录（清单 ID 不变），再删除旧目录：组件 ID 和状态保持不变。重复清单提示通过 `global/sandbox/index.ts` 的 `exportDesignerToMessage()` 输出。原型画布切换目录时同步入口路径，并重挂载内部运行时。复制为独立画布需要使用新的 ID。

删除最后一份清单时删除宿主组件及连接，将剩余源码转回 `unassignedFiles`。如果还有相同 ID 的有效清单则复用组件并切换目录。宿主主动删除组件时清理该 ID 对应的目录文件。清单存在但无效时报告诊断，保留组件以便修复。

手动添加节点时直接在节点 `data.files` 中生成 `untitled-{comId}/canvas.yaml`。AI 创建清单时按清单 `type` 查找扩展节点并调用 `apiSet.createSlot`，标题取清单 `title`，缺省为“未命名”。创建失败保留无归属文件并报告诊断，重新写入清单可以重试。

加载旧项目时将顶层 `files` 迁移到 `unassignedFiles`，节点注册后再按清单归属转移，保存后使用新格式。

### 组件与连接存储

`data.components[comId]` 保存 `canvasId`、`inputs` 和 `outputs`。组件自身的 `data` 由宿主组件节点持有。

`outputs` 保存目标 Endpoint 数组，`inputs` 保存来源 Endpoint 数组。按有向组件 ID 对识别连接，完整保留两端 Endpoint 的扩展字段。通过 `canvasContext.getConnectedInputs`、`getConnectedOutputs` 查询，通过 `createConnection`、`deleteConnection` 同步维护两端，重复创建或删除均幂等。删除组件或清单时一起清理相关连接。

加载时自动将旧 `componentCanvasIds` 迁移至 `components`，清理旧映射字段 `componentDataSources` 及组件记录中的 `data` 缓存；兼容旧端口索引，以 `outputs` 为准重建连接，从原有 `inputs` 恢复来源端点数据，清理重复和指向不存在组件的连接。保存后使用新格式。
