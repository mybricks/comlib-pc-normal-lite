# 画布目录/canvas.yaml

画布目录/canvas.yaml 包含特殊语义，用于定义画布，以及与组件的关联

```yaml
id: u_wwUPd 画布id
title: 画布标题
type: 画布类型
```
项目数据的 `files` 是完整文件系统，保存 `{ fileName, source }`，其中路径相对项目根目录，`source` 使用 URI 编码。根目录文件、公共文件以及尚未定义画布的目录都可以独立读写。

只有 `<一级目录>/canvas.yaml` 定义画布；嵌套的同名文件按普通文件处理。清单中的 `id` 通过 `componentCanvasIds` 关联组件。组件的 `data.files` 是该目录的可写派生视图，不重复持久化文件内容。

清单无效或同 ID 关联多个组件时仍保存文件，通过 `canvasContext.getFileDiagnostics()` 报告诊断，批量更新结果也包含诊断。组件尚未就绪不阻止保存，初始化后可直接读取当前文件视图。

多个目录的清单可以使用相同 ID，并复用同一个宿主组件。运行时以最后写入的有效 ID 清单为准，组件 `data.files` 整体切换到该清单所在目录，保留完整文件路径，不合并其他目录的文件。普通源码写入不会切换目录。在同批更新中按清单写入顺序选择最后一份；清单之前写入的源码也参与新目录的编译。选择仅保存在内存中，初始化或重新加载时按顶层 `files` 顺序取同 ID 的第一个清单，因此重载前后选择可能不同。

目录重命名应先写入新目录（清单 ID 不变），再删除旧目录：组件 ID 和状态保持不变。`untitled-{comId}/canvas.yaml` 也遵循此规则。重复 ID 不阻止分发；`global/sandbox/index.ts` 的 `exportDesignerToMessage()` 会在组件 messages 后附加重复清单列表、当前使用路径及清理建议，重复消失后提示自动消失。复制为独立画布需要使用新的 ID。

原型画布切换目录时会同步入口路径，并重挂载内部运行时以重建文件系统和入口监听；宿主组件 ID 和持久化组件数据保留，内部 React 临时状态会重置，避免继续使用旧目录入口。

删除清单后，只要仍有其他相同 ID 的清单，就保留组件；如果删除的是当前目录清单，则按文件顺序选择剩余的第一份并刷新完整文件视图。删除非当前目录清单不会切换目录。最后一份清单删除时，删除宿主组件、关联和组件状态，保留其他源码；因此先删除最后一份清单再分次添加新清单会重新创建组件。宿主主动删除组件会清理该 ID 对应的所有目录文件。清单存在但无效时只报告诊断，不删除组件。

文件仅从顶层 `files` 读取；加载时缺省为空列表。

创建清单文件后，按清单 `type` 调用 `load` 注入的 `apiSet.createSlot`：

- `app.prototype` → `type: page`、`comNS: app.prototype`
- `markdown.status-quo-analysis` → `type: markdown`、`comNS: markdown.status-quo-analysis`

组件标题取清单 `title`，缺省为“未命名”。创建参数中的 `extInfo` 类型为 `Record<string, any>`，通过 `extInfo.canvasId` 注入清单 `id`。创建返回的 `comId` 通过 `componentCanvasIds[comId] = 清单.id` 建立关联；已有该关联时不重复创建。批量文件全部保存后再创建，因此同批源码和清单的顺序不影响分发。创建失败保留清单并报告诊断，重新写入清单可重试。加载项目时同样会为尚未关联组件的有效清单创建组件。
