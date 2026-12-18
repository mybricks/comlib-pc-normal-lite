# 画布目录/canvas.yaml

画布目录/canvas.yaml 包含特殊语义，用于定义画布，以及与组件的关联

```yaml
id: u_wwUPd 画布id
title: 画布标题
type: 画布类型
```
项目数据的 `files` 是完整文件系统，保存 `{ fileName, source }`，其中路径相对项目根目录，`source` 使用 URI 编码。根目录文件、公共文件以及尚未定义画布的目录都可以独立读写。

只有 `<一级目录>/canvas.yaml` 定义画布；嵌套的同名文件按普通文件处理。清单中的 `id` 通过 `componentCanvasIds` 关联组件。组件的 `data.files` 是该目录的可写派生视图，不重复持久化文件内容。

清单无效或 ID 冲突时仍保存文件，通过 `canvasContext.getFileDiagnostics()` 报告诊断，批量更新结果也包含诊断。组件尚未就绪不阻止保存，初始化后可直接读取当前文件视图。删除清单会解除关联，保留其他源码；删除组件会同时清理所属画布目录的文件。

文件仅从顶层 `files` 读取；加载时缺省为空列表。

创建清单文件后，按清单 `type` 调用 `load` 注入的 `apiSet.createSlot`：

- `app.prototype` → `type: page`、`comNS: mybricks.basic-comlib.ai-mix`
- `markdown.status-quo-analysis` → `type: markdown`、`comNS: mybricks.basic-comlib.ai-markdown`

组件标题取清单 `title`，缺省为“未命名”。创建返回的 `comId` 通过 `componentCanvasIds[comId] = 清单.id` 建立关联；已有该关联时不重复创建。批量文件全部保存后再创建，因此同批源码和清单的顺序不影响分发。创建失败保留清单并报告诊断，重新写入清单可重试。加载项目时同样会为尚未关联组件的有效清单创建组件。
