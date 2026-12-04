import React, { useMemo } from 'react'
import TaskPanel from './panel'
import { PanelHostContext } from './panel-host'
import { createMyBricksHost } from './mybricks-host'

export { hasTasks } from './panel'

export default function MyBricksTaskPanel(props: React.ComponentProps<typeof TaskPanel>) {
  const host = useMemo(() => createMyBricksHost(props.updateFiles), [props.updateFiles])
  return <PanelHostContext.Provider value={host}><TaskPanel {...props} /></PanelHostContext.Provider>
}
