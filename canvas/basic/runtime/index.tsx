import React, { useMemo } from 'react'
import { getBasicContext, getBasicProps } from '../context'
import { getExtensionNode } from '../../global/extension-nodes'
import canvasContext from '../../global/canvasContext'
import globalContext from '../../../src/mix/global-context'
import { isCanvasManifest } from '../../global/source-path'
import { getCanvasSandboxContext } from '../../global/sandbox'
import { randomUUID } from '../../../src/mix/utils/uuid'
import { getCanvasDomChipTitle } from '../../global/sandbox/dom-chip-info'
import Markdown from '../../components/markdown'
import styles from './index.less'

const components = { Markdown }

export default function BasicRuntime(props: any) {
  const context = getBasicContext(props)
  const Runtime = getExtensionNode(props.env.slot.type)?.runtime
  const sdk = useMemo(() => ({
    components,
    files: {
      read(path: string) {
        const files = canvasContext.getComponentData(props.id)?.files ?? []
        const manifest = files.find(file => isCanvasManifest(file.fileName))
        const directory = manifest?.fileName.slice(0, -'canvas.yaml'.length)
        const file = files.find(file => file.fileName === directory + path)
        return file ? decodeURIComponent(file.source) : undefined
      },
      write(path: string, content: string) {
        const files = canvasContext.getComponentData(props.id)?.files ?? []
        const manifest = files.find(file => isCanvasManifest(file.fileName))
        if (!manifest) throw new Error('当前节点目录尚未初始化。')
        const directory = manifest.fileName.slice(0, -'canvas.yaml'.length)
        getCanvasSandboxContext().updateFile({ fileName: directory + path, content })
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
      const chips = new Map<string, NonNullable<ReturnType<typeof createChip>>>()
      const describeNode = (comId: string) => {
        const chip = chips.get(comId) ?? createChip(comId)
        if (!chip) return `节点 ${comId}（无画布引用）`
        chips.set(comId, chip)
        return `[[chip:${chip.id}]]`
      }
      const current = describeNode(props.id)
      const upstream = canvasContext.getConnectedOutputs(props.id)
        .map(endpoint => describeNode(endpoint.comId))
      const downstream = canvasContext.getConnectedInputs(props.id)
        .map(endpoint => describeNode(endpoint.comId))

      return globalContext.sendToAgent({
        ...params,
        message: [
          `触发节点：${current}`,
          `上游节点（连入触发节点）：${upstream.join(' ') || '无'}`,
          `下游节点（由触发节点连出）：${downstream.join(' ') || '无'}`,
          params.message,
        ].join('\n'),
        meta: { ...params.meta, chips: [...(params.meta?.chips ?? []), ...chips.values()] },
      }, options)
    },
  }), [context, props.id])

  return Runtime ? (
    <div className={styles.container} style={props.env.slot.type === 'app.prototype' ? {
      minWidth: 320,
      width: '100%',
      maxHeight: 'unset'
    } : {}}>
      <div className={styles.content}>
        <Runtime sdk={sdk} runtimeProps={getBasicProps(props)} context={context} />
      </div>
    </div>
  ) : null
}
