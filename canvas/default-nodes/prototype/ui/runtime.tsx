import React, { useLayoutEffect, useMemo, useState } from 'react'
import Runtime from '../../../../src/mix/runtime'
import RuntimeEditView from '../../../../src/mix/runtime.edit.view'
import config from '../../../../src/mix/context/config'
import { isCanvasManifest } from '../../../global/source-path'
import canvasContext from '../../../global/canvasContext'
import styles from './runtime.less'

export default function PrototypeRuntime({ runtimeProps, context }: any) {
  const componentId = runtimeProps.id
  const runtimeConfig = useMemo(() => {
    const canvasConfig = Object.create(config)
    canvasConfig.getEntryFile = () => {
      const entryFile = 'app/index.tsx'
      const manifest = runtimeProps.data.files.find((file: any) => isCanvasManifest(file.fileName))
      if (!manifest) return entryFile
      const directory = manifest.fileName.slice(0, -'canvas.yaml'.length)
      return `${directory}${entryFile}`
    }
    return canvasConfig
  }, [componentId, runtimeProps.data])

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
        config={runtimeConfig}
      />
    </div>
  ) : null
}
