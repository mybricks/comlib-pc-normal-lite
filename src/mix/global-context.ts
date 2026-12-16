import { Events } from '../utils/events'
import type { Version } from './context/next'

async function hashFileContent(content: string): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(content),
  )
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/** 应用级共享状态与事件，不依赖组件实例缓存 context。 */
class GlobalContext {
  /** 宿主注入的编程生命周期回调，动态读取以支持延迟注册。 */
  get vibeCodingCallbacks(): {
    onStart?: () => void
    onComplete?: (turn: any) => void
  } | undefined {
    return (window as any).__vibeCodingCallbacks__
  }

  /** 宿主当前语言，动态读取以支持语言切换。 */
  get langType(): string | undefined {
    return window.__lang_type__
  }

  /** 
   * 当前工程共享的 Agent 标识，与组件 ID 分离。 
   * 非多实力版可以把agentId设置为comid，兼容处理
   */
  agentId = 'mybricks-project-agent'

  /** 宿主可能延迟注入发送能力，调用时读取最新接口。 */
  get canSendToAgent(): boolean {
    return typeof (window as any)._sandbox_?.helpers?.sendToAgent === 'function'
  }

  /** 向当前工程的 Agent 发消息，透传宿主的返回值和异常。 */
  readonly sendToAgent = (
    params: Record<string, any>,
    options?: Record<string, any>,
  ): any => {
    const helpers = (window as any)._sandbox_?.helpers
    if (options === undefined) {
      return helpers?.sendToAgent?.(this.agentId, params)
    }
    return helpers?.sendToAgent?.(this.agentId, params, options)
  }

  get canAppendToSender(): boolean {
    return typeof (window as any)._sandbox_?.helpers?.appendToSender === 'function'
  }

  /** 向当前工程的 Agent 输入框追加内容，调用时读取最新宿主接口。 */
  readonly appendToSender = (payload: object): any => {
    const helpers = (window as any)._sandbox_?.helpers
    return helpers?.appendToSender?.(this.agentId, payload)
  }

  get canGetAgentSandbox(): boolean {
    return typeof (window as any)._sandbox_?.helpers?.getAgentSandbox === 'function'
  }

  /** 获取当前工程的 Agent sandbox，保留宿主返回值及异常。 */
  readonly getAgentSandbox = (): any => {
    const helpers = (window as any)._sandbox_?.helpers
    return helpers?.getAgentSandbox?.(this.agentId)
  }

  /** 仅 remote Agent 注入的实时文件系统能力。 */
  remoteFs?: {
      applyOperations: (operations: Array<
        | { type: 'write'; path: string; content: string; baseHash?: string | null }
        | { type: 'delete'; path: string; baseHash?: string | null }
      >) => Promise<{
        conflicts: Array<{
          path: string
          current: { path: string; content: string } | null
        }>
      }>
  }

  /**
   * 手动提交前同步本次变更到 remote FS，不创建版本。
   * 有可视化分支时，用 cancel 会回到的 branchInitialFiles 做 baseHash；
   * 没有分支快照则直写。冲突时静默放弃本次保存，不修改本地文件。
   */
  async syncManualFilesToRemoteFs(
    updateFiles: string[],
    files: Array<{ fileName: string; source?: string }>,
    beforeFiles: Array<{ path: string; content: string }> | null,
  ): Promise<boolean> {
    const remoteFs = this.remoteFs
    const fileNames = [...new Set(updateFiles)]
    if (!remoteFs || !fileNames.length) {
      return true
    }

    const beforeMap = beforeFiles
      ? new Map(beforeFiles.map((file) => [file.path, file.content]))
      : null

    const operations = await Promise.all(
      fileNames.map(async (path) => {
        const file = files.find((item: any) => item.fileName === path)
        const baseHash = !beforeMap
          ? undefined
          : beforeMap.has(path)
            ? await hashFileContent(beforeMap.get(path) ?? '')
            : null

        if (!file?.source) {
          return {
            type: 'delete' as const,
            path,
            ...(baseHash !== undefined ? { baseHash } : {}),
          }
        }

        return {
          type: 'write' as const,
          path,
          content: decodeURIComponent(file.source),
          ...(baseHash !== undefined ? { baseHash } : {}),
        }
      }),
    )

    try {
      const { conflicts } = await remoteFs.applyOperations(operations)
      return conflicts.length === 0
    } catch (error) {
      // 不能因 remote FS 暂不可用阻断已有的手动版本保存流程。
      console.warn('[remote-fs] failed to apply manual file operations', error)
      return true
    }
  }

  /** sandbox 初始化的版本状态及保存任务队列。 */
  version!: Version

  /** connectToAI 返回值 */
  connectToAIRef: {
    disabledHandler: {
      isDisabled: () => boolean
      message: (tip: string | {
        type: "info" | "warn";
        content: string;
      }) => void
    }
  } = {
    disabledHandler: {
      isDisabled: () => false,
      message: () => {}
    }
  }

  /** 第三方图标组件注册表：source → (iconName → Component) */
  iconRegistry: Map<string, Map<string, any>> = new Map()

  registerIcons(source: string, icons: Record<string, any>): void {
    let pkg = this.iconRegistry.get(source)
    if (!pkg) {
      pkg = new Map()
      this.iconRegistry.set(source, pkg)
    }
    for (const [name, comp] of Object.entries(icons)) {
      if (comp != null) pkg.set(name, comp)
    }
  }

  /** 项目配置，目前用于共享项目主题。 */
  get projectConfig(): { themes?: any[]; } {
    return (window as any)._getProjectConfig_?.() ?? {}
  }

  /** lowcode render 注册的插件信息，来自 plugin-ai。 */
  private _plugins?: any

  get plugins(): any {
    return this._plugins
  }

  set plugins(plugins: any) {
    this._plugins = plugins
    ;(window as any)._showAIDialog_ = plugins?.showAIDialog
  }

  /** sandbox 注册的版本记录 API。 */
  history: any

  /** sandbox 注册的版本回滚方法。 */
  rollback?: (versionId: string) => Promise<void>

  readonly events = new Events<{
    vibing: boolean
  }>()
}

const globalContext = new GlobalContext()
;(window as any).__MB_REGISTER_ICONS__ = globalContext.registerIcons.bind(globalContext)
;(window as any)._hack_pluginai_ = ['12333', 'c3fcce707fb1e218feca2510cff9d2c5']
export default globalContext
