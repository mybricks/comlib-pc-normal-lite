import React, { useMemo } from 'react'
import { getBasicContext } from '../context'
import { getExtensionNode } from '../../global/extension-nodes'
import canvasContext from '../../global/canvasContext'
import globalContext from '../../../src/mix/global-context'
import { isCanvasManifest } from '../../global/source-path'

export default function BasicRuntime(props: any) {
  const context = getBasicContext(props)
  const Runtime = getExtensionNode(props.env.slot.type)?.runtime
  const sdk = useMemo(() => ({
    files: {
      read(path: string) {
        const files = canvasContext.getComponentData(props.id)?.files ?? []
        const manifest = files.find(file => isCanvasManifest(file.fileName))
        const directory = manifest?.fileName.slice(0, -'canvas.yaml'.length)
        const file = files.find(file => file.fileName === directory + path)
        return file ? decodeURIComponent(file.source) : undefined
      },
      watch(_path: string, update: () => void) {
        let cancelFileChange: (() => void) | undefined
        const subscribe = () => {
          cancelFileChange?.()
          cancelFileChange = context.component?.events.on('fileChange', update, false)
          update()
        }
        const cancelReady = context.events.on('componentReady', subscribe, false)
        const cancelDirectory = canvasContext.onDirectoryChange(props.id, update)
        subscribe()
        return () => {
          cancelReady()
          cancelDirectory()
          cancelFileChange?.()
        }
      },
    },
    sandToAgent: globalContext.sendToAgent,
  }), [context, props.id])

  return Runtime ? <Runtime sdk={sdk} /> : null
}
