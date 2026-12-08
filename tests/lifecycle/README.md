# Agent 文件到页面的生命周期测试

本目录验证 Agent 操作文件后，真实源码经过编译、运行时依赖更新、React DOM 渲染和状态反馈的完整核心链路。用固定文件操作脚本模拟 Agent，不调用真实模型。测试不加载 `src/platforms`。

## 运行

安装项目依赖后执行：

```sh
pnpm test:lifecycle
```

使用 Node.js 22.12 或更新版本；推荐 Node.js 24。项目原有测试使用 `stripTypeScriptTypes`，运行原有测试需要 Node.js 22.13 或更新版本。命令为每个测试设置 30 秒超时。

只运行某一组：

```sh
node --test tests/lifecycle/error-recovery.test.mjs
```

## 已覆盖的 27 个场景

| 文件 | 数量 | 场景 |
| --- | ---: | --- |
| `generation-editing.test.mjs` | 10 | 空项目创建入口；多文件首次生成和按钮交互；子组件更新；共享工具及多级依赖更新；JSON 更新；Markdown 更新；LESS 更新；多文件 patch 失败回退；多文件 patch 成功；连续和重复写入 |
| `error-recovery.test.mjs` | 10 | TSX 编译失败与修复；TS 编译失败与修复；LESS 编译失败与修复；补齐缺失文件；错误路径更换与修复；禁止依赖与修复；模块初始化异常与修复；子组件 render 异常与修复；多个错误部分修复；错误与成功反复切换 |
| `less-artifact-recovery.test.mjs` | 1 | 首次 Less 编译失败、缺少产物时重挂载，保留编译诊断，修复源码后恢复样式 |
| `deletion-state.test.mjs` | 6 | 子组件删除重建；入口删除重建；重命名依赖并修复引用；生成状态切换；卸载重挂载及继续编辑；重复删除不存在的文件 |

健康场景同时检查页面内容和生产 Project 的错误状态；恢复场景先断言 Agent 确实收到错误，再修改文件并确认恢复。编译失败场景明确验证“错误源码已经保存、旧页面继续保留、状态仍然报错”，不将旧画面当作新源码编译成功。

LESS 场景检查真实编译产物、运行时 CSS Map 和 DOM 类名；不以 JSDOM 的样式计算结果代替浏览器视觉验证。多文件 patch 的原子性断言仅针对合并失败，未承诺编译失败时回滚所有文件。

## 测试装配方式

`helpers/harness.mjs` 保留以下生产实现：

1. `createDesignerSandbox` 文件读写接口。
2. `updateComponentFiles` 文件合并、事务式 patch 和删除。
3. `Context.updateFile` 源码存储、编译和运行时同步。
4. `transformTsx`、Babel Standalone、生产 Babel 插件及公共依赖校验器。
5. `transformLess`、真实 LESS 编译器和 CSS 组合逻辑。
6. Runtime FileSystem、HotComponent、ErrorBoundary、Render 以及真实 React DOM。
7. sandbox 的 `buildProject` 错误汇总函数与 Project 状态文本输出。

`source-loader.mjs` 用 TypeScript 转译完整生产模块，不改写模块内部逻辑、JSX 或 hooks。sandbox 主模块绑定宿主 Agent SDK 和大量 UI，因此通过 TypeScript AST 提取完整 `buildProject` 函数，并显式注入依赖；不复制错误聚合代码。函数被删除或改名时测试会直接失败。

宿主替身包括：固定的默认前端配置、只含 React 和基础 mybricks 的依赖环境、最小 `comRef`/`DataSource`、设计器通知、撤销管理、Monaco 数据源和日志来源。组件库注册表使用真实公共白名单校验器，不加载 antd 等业务库；因此未验证这些业务库的专属校验器。未提供浏览器注入的 `window.eslint.Linter`，不覆盖 `no-undef` 校验；Project 的项目级规则扫描仍使用生产实现。

每个用例创建独立 DOM、Context 单例、模块缓存和依赖图。生产模块的转译结果可以复用，但运行时对象不复用。清理阶段卸载 React、关闭 DOM 并恢复全局变量和控制台。预期报错输出存入 `errorsLogged`，避免错误恢复场景刷屏。

通过 `React.act` 等待提交和 effects；不使用固定延时。当前生产编译和 FileSystem 更新为同步流程，因此等待范围明确。任意远程业务请求、定时任务和真实 Agent turn 完成不在该等待约定中。同一文件内的用例需串行执行，因为测试装配临时安装浏览器全局变量；不同测试文件由 Node 默认进程隔离。

## 生命周期测试发现并修复的问题

- JSON 和 Markdown 已存在文件更新时丢失 `__esModule` 标记，真实 Babel `default import` 会再次包装模块，页面无法读取预期的新值。对应资源更新用例覆盖该回归。
- 入口删除后重建产生新的热更新包装，但 Render 缓存旧入口，画面停留在旧版本。入口读取现在随文件修订重新计算，对应入口重建用例覆盖该回归。

## 后续扩展

本组是核心链路集成测试，不能代替真实浏览器端到端测试，也不能推导整个项目的覆盖率百分比。后续可增加：

- 真实浏览器中的样式、布局、资源加载和截图验证。
- effect、事件处理器、未处理 Promise 异常各自的捕获与恢复约定。
- 同一批次内多次写同一路径、真正并发写入及过期结果覆盖。
- 多项目切换隔离、监听器数量和长时间反复挂载的泄漏检查。
- 版本持久化与回退、取消 turn、任务结束和宿主锁释放。
- `gui_card` 等其他前端模式、专属业务组件校验器和自定义编译插件。
- 真实模型读取错误并自主生成修复代码的 Agent 评测。
