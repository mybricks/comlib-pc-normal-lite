import React, { useLayoutEffect, useMemo, useState } from 'react'
import Runtime from '../../../../src/mix/runtime'
import RuntimeEditView from '../../../../src/mix/runtime.edit.view'
import config from '../../../../src/mix/context/config'
import { isCanvasManifest } from '../../../global/source-path'
import canvasContext from '../../../global/canvasContext'
import styles from './runtime.less'

export default function PrototypeRuntime({ runtimeProps, context }: any) {
  // Hack: 兼容旧版原型数据，清理 app 目录和 canvas.yaml 之外的文件。
  const files = runtimeProps.data.files
  const manifest = files.find((file: any) => isCanvasManifest(file.fileName))
  const directory = manifest ? manifest.fileName.slice(0, -'canvas.yaml'.length) : ''
  for (let i = files.length - 1; i >= 0; i--) {
    const { fileName } = files[i]
    if (fileName !== `${directory}canvas.yaml` && !fileName.startsWith(`${directory}app/`)) {
      files.splice(i, 1)
    }
  }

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
  }, [componentId])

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
