# LowcodeView 参数注入

默认导出接收 `{ id, getFiles, getTaskVersionIds?, services }`，`services` 的类型为 `LowcodeViewServices`（见 `types.ts`）。业务宿主负责实现能力，并保持 services 对象引用稳定。现有接入示例位于 `../editors/hooks.tsx`。

- 文件操作通过 `updateFile`、`saveManualVersion`、`saveVisualEditVersion` 注入。
- 调试与日志通过 `getDebugState`、`subscribeDebugState`、`setBottomTab`、`clearLogs` 注入。
- 任务内容、编辑器配置通过 `setTasksContent`、`getWorkspace` 注入。
- 版本服务通过 `getHistory`、`getVersion`、`subscribeVersions`、`rollback` 注入。
- 所有订阅函数必须返回取消订阅函数；`subscribeVibing` 可在订阅时同步推送当前状态。
- `subscribeReady` 可选：传入时等待就绪通知（已就绪时应同步通知），省略时直接挂载。也可使用具名导出 `LowcodeView` 直接挂载。

`version` 的默认导出独立接收 `{ services: VersionServices, render? }`，在 history/version 就绪后挂载并订阅版本变化；`render` 保留兼容，显隐仍由宿主控制。getter 在服务尚未就绪时返回 undefined，面板会等待就绪。

本次接口仅替换原 context/config 依赖，其余现有运行环境能力保持原有接入方式。

`id` 在挂载期间保持不变。`getFiles()` 在组件渲染期间执行，宿主应在函数内读取响应式文件数据；可以在此组合不同实例的文件，组合后的 `fileName` 应唯一。`source` 沿用 URI 编码格式。可选的 `getTaskVersionIds()` 提供任务到版本 ID 的映射。

sandbox 能力通过 `services.canGetAgentSandbox()`、`services.getAgentSandbox()` 注入，发送消息通过 `services.sendToAgent` 注入。能力检查在操作时执行，以支持宿主延迟就绪。

`tasksEnabled={false}` 显式关闭任务面板及任务内容同步，此时无需提供 `services.createTaskPanelHost`。

`versionsEnabled={false}` 隐藏版本页签及面板，选择版本页时回退到源代码，版本列表仍在后台初始化。
