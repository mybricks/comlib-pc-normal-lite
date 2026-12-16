export interface UserTaskInfo {
  id: string
  title: string
  desc: string
  /** TASKS.md 中的验证条件，用于任务引用 hover 卡片。 */
  verification?: string
  /** 存在交接对象时，验证通过后流转到待交接。 */
  handoverTo?: string
  state: 0 | 1 | 2 | 3
  stateTitle: string
  color: string
}

/** 每个任务实例独立提供状态和订阅，getter 始终返回最新内容。 */
export interface TasksStore {
  getContent: () => string | null
  subscribeContent: (listener: (content: string | null) => void) => () => void
  setContent: (content: string | null) => void
  notifyTasks: (tasks: UserTaskInfo[]) => void
}

export interface TaskSandbox {
  files: {
    read: (path: string) => Promise<{ content: string } | null>
    write: (file: { path: string; content: string }) => Promise<void>
  }
}

export interface TaskVerificationHost {
  store: TasksStore
  /** 实例独立的持久化空间；不提供时仅保存在内存中。 */
  storage?: Pick<Storage, 'getItem' | 'setItem'>
  storageKeyPrefix: string
}
