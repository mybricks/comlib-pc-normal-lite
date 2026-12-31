# 画布目录/canvas.yaml

## DOM 选区描述

画布专用描述通过 `extensions/load/index.ts → global/sandbox/index.ts → createContextSandbox({ buildDomChipInfo })` 按 sandbox 实例注入，实现位于 `global/sandbox/dom-chip-info.ts`。不注册全局 DOM 扩展；未使用该注入的非 canvas 场景保留原有行为。

宿主 slot 通过 chip 的 `comId` 直接查询生效的 `canvas.yaml` 路径，描述画布节点名称及实际项目目录。通过 `sdk.components.Markdown` 传入与 `sdk.files.read(path)` 相同的节点目录相对路径 `path`，文件型 Markdown 应传入 `path`，SDK 将其解析为项目相对文件路径；直接生成的 Markdown 可以省略 `path`。Markdown runtime 在正文容器记录 `data-canvas-markdown-file`；内部 DOM 选区通过最近的容器读取路径，并校验文件仍存在于项目中。文件属于当前生效的画布目录时，描述补充所属节点名称。描述提供 Markdown 文件路径、源码行列起止位置（结束位置不包含）和 UTF-16 字符范围（结束位置不包含），不输出原始 Markdown、渲染 HTML、内容摘要、JSX、LESS 或循环实例信息。渲染节点通过 `data-markdown-position` 保存逗号分隔的数字，顺序为字符起、字符止、行起、行止、列起、列止、全文标记（0/1）；正文根节点的范围仅在内容变更时计算，选区描述直接读取位置，当前 canvas 未提供 citations，直接解析原始 Markdown，不执行引用标记替换，也无需偏移映射；Mermaid 图片关联完整围栏代码块。选区从最近的带位置节点解析，没有位置时明确回退到整个文档。空态不设置这些标记。

原型节点内部 DOM、未识别的节点及归属失效的节点返回 `undefined`，继续使用共享 DOM 描述及现有扩展。

## 文件与组件关联

画布目录/canvas.yaml 包含特殊语义，用于定义画布，以及与组件的关联

```yaml
id: u_wwUPd 画布id
title: 画布标题
type: 技能 SKILL.md 的 name
```
组件节点的 `props.data.files` 保存所属目录的文件，项目数据的 `unassignedFiles` 保存根目录文件、公共文件和尚未归属组件的目录文件。文件格式为 `{ fileName, source }`，路径相对项目根目录，`source` 使用 URI 编码。`canvasContext.getSourceFiles()` 聚合两处文件供 AI、代码面板及版本管理读取。

只有 `<一级目录>/canvas.yaml` 定义画布；嵌套的同名文件按普通文件处理。清单中的 `id` 就是宿主组件的 `comId`。创建期间临时 ID 仅用于识别同批清单及连接，宿主返回真实 ID 后才登记生效目录。普通文件按已登记的目录分发。节点直接持有文件数据，文件随归属变化在节点与 `unassignedFiles` 之间移动。

清单无效时仍保存文件，通过 `canvasContext.getFileDiagnostics()` 报告诊断。组件尚未注册时，待分发文件暂存于 `unassignedFiles`，注册时转移到节点并在 Context 就绪后编译。创建接口只传 `type`、`comNS`、`title`，同步初始化时暂缓生成默认清单，等 `nodeCreate` 返回 `comId` 后替换清单 ID，并同步替换全部清单中引用该临时 ID 的连接。重新加载时由已有宿主节点注册文件，未归属清单可通过重新写入触发创建。

多个目录的清单可以使用相同 ID，并复用同一个宿主组件。最后写入的有效清单所在目录转移到节点，原目录转回 `unassignedFiles`。普通源码写入不会切换目录。同批更新先处理全部源码及清单，再确定归属。对已生效清单重复写入时保留宿主 ID，防止临时 ID 覆盖导致节点被重新创建。重新加载时优先使用节点自身的清单确定生效目录。

目录重命名应先写入新目录（清单 ID 不变），再删除旧目录：组件 ID 和状态保持不变。重复清单提示通过 `global/sandbox/index.ts` 的 `exportDesignerToMessage()` 输出。原型画布切换目录时同步入口路径，并重挂载内部运行时。复制为独立画布需要使用新的 ID。

删除最后一份清单时删除宿主组件及连接，将剩余源码转回 `unassignedFiles`。如果还有相同 ID 的有效清单则复用组件并切换目录。宿主主动删除组件时清理该 ID 对应的目录文件。清单存在但无效时报告诊断，保留组件以便修复。

技能注册的 `id` 用于宿主节点匹配，应保持稳定。 节点首次进入编辑器或运行时时，将匹配到的技能 ID 写入节点 `data._skillId`。已有该字段时始终按其匹配；字段缺失时先按宿主 `slot.type` 查找技能 ID，再按技能名称兼容旧节点。匹配不到时保留原有数据。技能的 `name` 用于清单、Agent 技能列表和脚本调用。开发中的技能使用自身稳定的注册 ID，修改技能名称后已有节点仍按 ID 匹配；同名技能在清单匹配时优先使用开发中的技能。

手动添加节点时直接在节点 `data.files` 中生成 `untitled-{comId}/canvas.yaml`。AI 创建清单时按清单 `type` 匹配技能 SKILL.md 的 `name`，再使用技能的 `id` 作为宿主节点的 `type` 调用 `apiSet.nodeCreate`，标题取清单 `title`，缺省为“未命名”。创建失败保留无归属文件并报告诊断，重新写入清单可以重试。

### 组件与连接存储

画布 ID 与宿主组件 ID 统一。连接信息保存在各节点的生效清单中，例如：

```yaml
id: canvas-b
title: 数据处理
type: app.prototype
inputs:
  - canvasId: canvas-a
  - canvasId: canvas-c
outputs:
  - canvasId: canvas-d
  - canvasId: canvas-e
```

连接按有向画布 ID 对去重，两个方向的数组均可记录多条连接。每个对象将来可以增加 `pinId`（对端端口）和 `selfPinId`（当前节点端口）。

宿主通过 `params.listen` 的 `connectionCreate` 和 `connectionDelete` 事件同步两端清单。编辑清单时比较文件事务前后的声明，通过 `apiSet.relationCreate` 或 `apiSet.relationDelete` 同步宿主，并更新对端清单。同批声明发生冲突时删除优先。删除节点时清理其他清单中的相关连接。

通过 `canvasContext.getConnectedInputs`、`getConnectedOutputs` 查询连接，直接使用清单中的画布 ID 作为组件 ID。
