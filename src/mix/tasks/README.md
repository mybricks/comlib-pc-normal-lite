# 任务能力注入

此目录不依赖编辑器的 context 或 globalContext。宿主通过参数和 props 提供实例能力：

- `TasksStore`：读取、订阅、更新任务文档和通知任务列表。getter 应读取最新状态；订阅函数必须返回取消订阅函数。
- `createTaskPanelHost(services, updateFiles?)`：注入文件定位、sandbox、消息发送、输入追加、原因输入和可选 UI 能力。`updateFiles` 可接入宿主的撤销重做。
- `createTasksManager({ store, storage, storageKeyPrefix })`：创建验证能力。每个实例应使用独立 store、sandbox 和 storageKeyPrefix；省略 storage 时只保存在内存中。
- `registerTaskReferResolver(sandboxAPI, store)`：任务引用使用该实例的 store。多实例宿主需提供实例隔离的引用注册入口，避免全局同名 scheme 相互覆盖。

当前编辑器的接入集中在 `../editors/tasks-host.ts`。它保留现有的单例行为和持久化键；复用任务模块时直接提供新实例的能力，不使用该单例适配层。

任务解析和状态转换位于 `notify.ts`、`transition.ts`，共享类型位于 `types.ts`。context 仅重新导出 UserTaskInfo，兼容已有宿主导入。
