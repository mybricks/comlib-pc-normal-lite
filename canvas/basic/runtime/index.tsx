import React, { useMemo } from 'react'
import { getBasicContext, getBasicProps } from '../context'
import { getExtensionNode } from '../../global/extension-nodes'
import canvasContext from '../../global/canvasContext'
import globalContext from '../../../src/mix/global-context'
import { isCanvasManifest } from '../../global/source-path'
import { randomUUID } from '../../../src/mix/utils/uuid'
import { getCanvasDomChipTitle } from '../../global/sandbox/dom-chip-info'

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
    sandToAgent(params: { message: string; [key: string]: any }, options?: Record<string, any>) {
      const root = document.getElementById('_mybricks-geo-webview_')?.shadowRoot
      const createChip = (comId: string) => {
        const ele = root?.getElementById(comId)
        if (!ele) return
        const data = { ele, comId, type: 'slot' }
        return {
          id: randomUUID(),
          type: 'dom',
          label: getCanvasDomChipTitle(data) ?? comId,
          data,
        }
      }
      const current = createChip(props.id)
      const targets = canvasContext.getConnectedInputs(props.id)
        .map(endpoint => createChip(endpoint.comId))
        .filter(chip => chip !== undefined)
      const chips = current ? [current, ...targets] : targets

      return globalContext.sendToAgent({
        ...params,
        message: [
          `触发节点：${current ? `[[chip:${current.id}]]` : '未找到'}`,
          `目标节点：${targets.map(chip => `[[chip:${chip.id}]]`).join(' ') || '未找到'}`,
          params.message,
        ].join('\n'),
        meta: { ...params.meta, chips: [...(params.meta?.chips ?? []), ...chips] },
      }, options)
    },
  }), [context, props.id])

  return Runtime ? <Runtime sdk={sdk} runtimeProps={getBasicProps(props)} context={context} /> : null
}
