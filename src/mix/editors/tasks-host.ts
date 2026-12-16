import context from '../context'
import globalContext from '../global-context'
import { createTaskPanelHost, type TaskPanelHostServices, type UpdateFiles } from '../tasks/panel-host'
import type { TasksStore, TaskVerificationHost } from '../tasks/types'
import { attachShadowStyles } from '../understand-any/shadow-styles'
import { Popconfirm } from '../../components/version-list'

/** 当前编辑器的单例适配层；任务模块本身只接收实例能力。 */
export const editorTasksStore: TasksStore = {
  getContent: () => context.tasksContent,
  subscribeContent: listener => context.tasksEvents.on('change', listener, true),
  setContent: content => context.setTasksContent(content),
  notifyTasks: tasks => context.notifyUserTaskInfo(tasks),
}

export function createEditorTasksHost(): TaskVerificationHost {
  return {
    store: editorTasksStore,
    // 保留当前编辑器已有的持久化键；其他实例可注入独立的 prefix 或 storage。
    storageKeyPrefix: 'mybricks-task-verify',
    storage: {
      getItem: key => localStorage.getItem(key),
      setItem: (key, value) => localStorage.setItem(key, value),
    },
  }
}

const panelServices: TaskPanelHostServices = {
  store: editorTasksStore,
  getFiles: () => context.component?.params?.data?.files ?? [],
  getConfigDirName: () => (window as any).__LINGCHUANG_CONFIG__?.configDirName
    ?? (window as any)._sandbox_?.config?.configDirName,
  getSandbox: () => globalContext.canGetAgentSandbox
    ? Promise.resolve(globalContext.getAgentSandbox()) : undefined,
  sendMessage(message) {
    if (globalContext.canSendToAgent) {
      globalContext.sendToAgent({ message })
      return
    }
    const plugins = globalContext.plugins
    plugins?.showAIDialog?.()
    plugins?.aiService?.request({ message, attachments: [] })
  },
  append(payload) {
    globalContext.plugins?.showAIDialog?.()
    if (!globalContext.canAppendToSender) return false
    globalContext.appendToSender(payload)
    return true
  },
  promptReason: message => window.prompt(message),
  Popconfirm,
  attachStyles: attachShadowStyles,
}

export function createMyBricksHost(updateFiles?: UpdateFiles) {
  return createTaskPanelHost(panelServices, updateFiles)
}
