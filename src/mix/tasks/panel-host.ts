import globalContext from '../global-context';
import context from '../context'
import { findTaskDocumentFile } from './notify'
import { applyTaskTransition } from './transition'
import type { TaskStatus } from '../../components/task-panel/index.i18n'

import { randomUUID } from '../utils/uuid'
import { attachShadowStyles } from '../understand-any/shadow-styles'
import { i18n } from '../../components/task-panel/index.i18n'
import type { PanelHost } from '../../components/task-panel'
import { Popconfirm } from '../../components/version-list'

type UpdateFiles = (file: { path: string; content: string }, previousFile: { path: string; content: string }) => Promise<void>

export async function commitTaskTransition(taskId: string, targetStatus: TaskStatus, updateFiles?: UpdateFiles): Promise<boolean> {
  const componentId = context.comId ?? context.component?.params?.id

  if (!componentId || !globalContext.canGetAgentSandbox) return false
  const sandbox = await globalContext.getAgentSandbox()
  const files = (context.component?.params?.data?.files) ?? []
  const configured = (window as any).__LINGCHUANG_CONFIG__?.configDirName
    ?? (window as any)._sandbox_?.config?.configDirName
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
    content = file.source ? decodeURIComponent(file.source) : context.tasksContent ?? ''
  } catch {
    content = file.source ?? ''
  }
  // Do not update a different or stale document than the one shown in the panel.
  if (content !== context.tasksContent) return false

  const updated = applyTaskTransition(content, taskId, targetStatus)
  if (updated === content) return false

  if (updateFiles) {
    await updateFiles({ path: file.fileName, content: updated }, { path: file.fileName, content })
  } else {
    await sandbox.files.write({ path: file.fileName, content: updated })
  }
  return true
}

export function sendTaskMessage(message: string) {
  const componentId = context.comId ?? context.component?.params?.id


  if (globalContext.canSendToAgent && componentId) {
    globalContext.sendToAgent({ message })
    return
  }

  const plugins = globalContext.plugins as any
  plugins?.showAIDialog?.()
  plugins?.aiService?.request({
    message,
    attachments: [],
  })
}

export function createMyBricksHost(updateFiles?: UpdateFiles): PanelHost {
  const append = (payload: object) => {
    const componentId = context.comId ?? context.component?.params?.id
    ;(globalContext.plugins as any)?.showAIDialog?.()
    if (!globalContext.canAppendToSender || !componentId) return false
    globalContext.appendToSender(payload)
    return true
  }
  const addChip = (type: string, label: string, data: object) => {
    const chip = { id: randomUUID(), type, label, data }
    append({ message: '[[chip:' + chip.id + ']]', meta: { chips: [chip] }, animation: true })
  }
  return {
    Popconfirm,
    updateStatus: (id, status) => commitTaskTransition(id, status, updateFiles),
    sendMessage: sendTaskMessage,
    addTask: title => addChip('task', title, { title }),
    addChange: data => addChip('change', i18n.changeChipLabel(data.title), data),
    addFinding: data => addChip('risk', i18n.riskChipLabel(data.title), data),
    requestReason(message) {
      if (append({ message: message + '\n\n' + i18n.reasonLabel(), mentionFocus: true, attachments: [] })) return
      const reason = window.prompt(i18n.reasonPrompt())?.trim()
      if (reason) sendTaskMessage(message + '\n\n' + i18n.reasonLabel() + reason)
    },
    attachStyles: attachShadowStyles,
  }
}
