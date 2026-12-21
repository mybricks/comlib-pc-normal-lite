import React, { useLayoutEffect, useMemo, useState } from 'react'
import Runtime from '../../../src/mix/runtime'
import RuntimeEditView from '../../../src/mix/runtime.edit.view'
import config from '../../../src/mix/context/config'
import { getMixContext, getMixProps } from '../context'
import { isCanvasManifest } from '../../global/source-path'
import canvasContext from '../../global/canvasContext'

export default function CanvasRuntime(props: any) {
  const context = getMixContext(props)
  const runtimeProps = getMixProps(props)
  const runtimeConfig = useMemo(() => {
    // 保留共享配置的方法，在画布内将入口解析为完整文件路径。
    const canvasConfig = Object.create(config)
    canvasConfig.getEntryFile = () => {
      const entryFile = config.getEntryFile()
      const manifest = runtimeProps.data.files.find((file) => isCanvasManifest(file.fileName))
      if (!manifest) return entryFile

      const directory = manifest.fileName.slice(0, -'canvas.yaml'.length)
      return `${directory}${entryFile.replace(/^\.\//, '')}`
    }
    return canvasConfig
  }, [props.id])

  const [ready, setReady] = useState(!!context.component)
  const [, setDirectoryRevision] = useState(0)

  useLayoutEffect(() => canvasContext.onDirectoryChange(props.id, () => {
    setDirectoryRevision(revision => revision + 1)
  }), [props.id])

  useLayoutEffect(() => {
    const cancel = context.events.on('componentReady', setReady)
    setReady(!!context.component)
    return cancel
  }, [context])

  return ready ? (
    <RuntimeEditView
      key={runtimeConfig.getEntryFile()}
      runtimeComponent={Runtime}
      runtimeProps={{ ...runtimeProps, renderStartViewProps: { showMessageList: false } }}
      context={context}
      config={runtimeConfig}
    />
  ) : null
}
