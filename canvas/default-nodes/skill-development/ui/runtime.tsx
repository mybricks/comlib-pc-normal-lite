import React, { useLayoutEffect, useState } from 'react'
import Runtime from '../../../../src/mix/runtime'
import RuntimeEditView from '../../../../src/mix/runtime.edit.view'
import canvasContext from '../../../global/canvasContext'
import styles from './runtime.less'

export default function PrototypeRuntime({ runtimeProps, context }: any) {
  const componentId = runtimeProps.id
  const runtimeConfig = context.config

  const [ready, setReady] = useState(!!context.component)
  const [, setDirectoryRevision] = useState(0)

  useLayoutEffect(() => canvasContext.onDirectoryChange(componentId, () => {
    setDirectoryRevision(revision => revision + 1)
  }), [componentId])

  useLayoutEffect(() => {
    const cancel = context.events.on('componentReady', setReady)
    setReady(!!context.component)
    return cancel
  }, [context])

  return ready ? (
    <div className={styles.container}>
      <RuntimeEditView
        key={runtimeConfig.getEntryFile()}
        runtimeComponent={Runtime}
        runtimeProps={{ ...runtimeProps, startViewType: 'canvas' }}
        showCanvasToolbar
        context={context}
      />
    </div>
  ) : null
}
