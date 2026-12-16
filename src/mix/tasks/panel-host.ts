import type { TasksStore } from './types'
import { findTaskDocumentFile } from './notify'
import { applyTaskTransition } from './transition'
import type { TaskStatus } from '../../components/task-panel/index.i18n'

import { randomUUID } from '../utils/uuid'
import { i18n } from '../../components/task-panel/index.i18n'
import type { PanelHost } from '../../components/task-panel'

export type UpdateFiles = (file: { path: string; content: string }, previousFile: { path: string; content: string }) => Promise<void>

export interface TaskPanelHostServices {
  store: Pick<TasksStore, 'getContent'>
  getFiles: () => Array<{ fileName?: string; source?: string }>
  getConfigDirName: () => unknown
  getSandbox: () => Promise<{
    files: {
      list: (path: string, options: { recursive: boolean }) => Promise<Array<{ path: string; type?: string }>>
      write: (file: { path: string; content: string }) => Promise<void>
    }
  }> | undefined
  sendMessage: (message: string) => void
  /** 返回是否成功交给宿主，false 时启用输入原因的备用流程。 */
  append: (payload: object) => boolean
  promptReason: (message: string) => string | null
  Popconfirm?: PanelHost['Popconfirm']
  attachStyles?: PanelHost['attachStyles']
}

export async function commitTaskTransition(host: TaskPanelHostServices, taskId: string, targetStatus: TaskStatus, updateFiles?: UpdateFiles): Promise<boolean> {
  const sandboxPromise = host.getSandbox()
  if (!sandboxPromise) return false
  const sandbox = await sandboxPromise
  const files = host.getFiles()
  const configured = host.getConfigDirName()
  let file = findTaskDocumentFile(files, { configDirName: configured, fallbackRoot: '.agent' })
  if (!file?.fileName) {
    const entries = await sandbox.files.list('', { recursive: true })
    file = findTaskDocumentFile(
      entries.filter((entry: { type?: string }) => entry.type !== 'directory')
        .map((entry: { path: string }) => ({ fileName: entry.path })),
      { configDirName: configured, fallbackRoot: '.agent' },
    )
  }
  if (!file?.fileName) return false

  let content: string
  try {
    content = file.source ? decodeURIComponent(file.source) : host.store.getContent() ?? ''
  } catch {
    content = file.source ?? ''
  }
  // Do not update a different or stale document than the one shown in the panel.
  if (content !== host.store.getContent()) return false

  const updated = applyTaskTransition(content, taskId, targetStatus)
  if (updated === content) return false

  if (updateFiles) {
    await updateFiles({ path: file.fileName, content: updated }, { path: file.fileName, content })
  } else {
    await sandbox.files.write({ path: file.fileName, content: updated })
  }
  return true
}

export function createTaskPanelHost(host: TaskPanelHostServices, updateFiles?: UpdateFiles): PanelHost {
  const append = (payload: object) => host.append(payload)
  const addChip = (type: string, label: string, data: object) => {
    const chip = { id: randomUUID(), type, label, data }
    append({ message: '[[chip:' + chip.id + ']]', meta: { chips: [chip] }, animation: true })
  }
  return {
    Popconfirm: host.Popconfirm,
    updateStatus: (id, status) => commitTaskTransition(host, id, status, updateFiles),
    sendMessage: message => host.sendMessage(message),
    addTask: title => addChip('task', title, { title }),
    addChange: data => addChip('change', i18n.changeChipLabel(data.title), data),
    addFinding: data => addChip('risk', i18n.riskChipLabel(data.title), data),
    requestReason(message) {
      if (append({ message: message + '\n\n' + i18n.reasonLabel(), mentionFocus: true, attachments: [] })) return
      const reason = host.promptReason(i18n.reasonPrompt())?.trim()
      if (reason) host.sendMessage(message + '\n\n' + i18n.reasonLabel() + reason)
    },
    attachStyles: host.attachStyles,
  }
}
