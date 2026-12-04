import { createContext, type ComponentType, type ReactElement } from 'react'
import type { TaskStatus } from './index.i18n'

export type ConfirmProps = { title: string; visible: boolean; onVisible: (visible: boolean) => void; onConfirm: () => void; children: ReactElement }
export type PanelHost = {
  Popconfirm?: ComponentType<ConfirmProps>
  updateStatus?: (id: string, status: TaskStatus) => boolean | Promise<boolean>
  sendMessage?: (message: string) => void
  requestReason?: (message: string) => void
  addTask?: (title: string) => void
  addChange?: (data: { id: string; title: string; desc: string; file?: string }) => void
  addFinding?: (data: { title: string; desc: string; cat?: string; severity: string; next?: string; changeId: string; file?: string }) => void
  attachStyles?: (document: Document) => void | (() => void)
}
export const PanelHostContext = createContext<PanelHost>({})
