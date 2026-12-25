import React, { useLayoutEffect, useMemo, useState } from 'react'
import Runtime from '../../../../src/mix/runtime'
import RuntimeEditView from '../../../../src/mix/runtime.edit.view'
import config from '../../../../src/mix/context/config'
import { isCanvasManifest } from '../../../global/source-path'
import canvasContext from '../../../global/canvasContext'
import styles from './runtime.less'

export default function PrototypeRuntime({ runtimeProps, context }: any) {
  const componentId = runtimeProps.id
  const [filesMigrated, setFilesMigrated] = useState(false)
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
    if (!ready) return
    const manifest = runtimeProps.data.files.find((file: any) => isCanvasManifest(file.fileName))
    if (!manifest) {
      setFilesMigrated(true)
      return
    }
    const directory = manifest.fileName.slice(0, -'canvas.yaml'.length)
    const appDirectory = `${directory}app/`
    const files = runtimeProps.data.files.filter((file: any) => file.fileName.startsWith(directory))
    if (files.some((file: any) => file.fileName.startsWith(appDirectory))) {
      setFilesMigrated(true)
      return
    }
    for (const file of files) {
      if (file.fileName === manifest.fileName) continue
      const relativePath = file.fileName.slice(directory.length)
      context.updateFile({ fileName: `${appDirectory}${relativePath}`, content: decodeURIComponent(file.source) })
      context.updateFile({ fileName: file.fileName, type: 'delete' })
    }
    setFilesMigrated(true)
  }, [context, ready, runtimeProps.data.files])

  useLayoutEffect(() => {
    const cancel = context.events.on('componentReady', setReady)
    setReady(!!context.component)
    return cancel
  }, [context])

  return ready && filesMigrated ? (
    <div className={styles.container} data-docs-type='web-page'>
      <RuntimeEditView
        key={runtimeConfig.getEntryFile()}
        runtimeComponent={Runtime}
        runtimeProps={{ ...runtimeProps, startViewType: 'canvas' }}
        context={context}
        config={runtimeConfig}
      />
    </div>
  ) : null
}
