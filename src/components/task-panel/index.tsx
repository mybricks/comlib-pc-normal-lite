import React from 'react'
import TaskPanel from './panel'
import { PanelHostContext, type PanelHost } from './panel-host'

export { hasTasks } from './panel'
export type { PanelHost, ConfirmProps } from './panel-host'

export type TaskPanelProps = React.ComponentProps<typeof TaskPanel> & {
  /** Optional host capabilities. Omitted capabilities remain unavailable. */
  host?: PanelHost
}

const defaultHost: PanelHost = {}

export default function ConfigurableTaskPanel({ host = defaultHost, ...props }: TaskPanelProps) {
  return <PanelHostContext.Provider value={host}><TaskPanel {...props} /></PanelHostContext.Provider>
}
