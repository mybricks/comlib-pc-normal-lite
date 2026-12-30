import type MixContext from '../../../../mix/context'

/** 由宿主注入的组件实例能力；类型引用不会加载 context 单例。 */
export type RuntimeContext = Pick<typeof MixContext, 'fileSystem' | 'resolveActiveTheme' | 'updateFile'> & {
  config?: typeof import('../../../../mix/context/config').default
  runtimeKey?: string
  registerRuntimeFileSystem?: typeof MixContext.registerRuntimeFileSystem
  reportRuntimeError?: typeof MixContext.reportRuntimeError
  component: (NonNullable<typeof MixContext.component> & {
    actions: { notifyFilesInfo?: (info?: Record<string, any>) => void }
  }) | null
}

export interface CreateMyBricksProps {
  context: RuntimeContext
  showCanvasToolbar?: boolean
  /** 组件ID */
  comId: string
  /** 运行模式标识（对应外层 runtimeMode） */
  runtimeMode?: string
  /** 环境 */
  env: {
    runtime: boolean
    _debugTarget?: {
      type?: string;
      pageIndex: string;
      rootStyle?: React.CSSProperties;
      style: Record<string, any>
    }
  }
  /** 日志 */
  logger: any

  /** 数据源 */
  data: any;
}
