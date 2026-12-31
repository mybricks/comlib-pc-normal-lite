import React, { useLayoutEffect, useMemo, useReducer } from 'react'
import { getBasicContext } from '../context'
import { extensionSkillRegistry } from '../../global/extension-nodes'
import canvasContext from '../../global/canvasContext'
import globalContext from '../../../src/mix/global-context'
import config from '../../../src/mix/context/config'
import { isCanvasManifest } from '../../global/source-path'
import { getCanvasSandboxContext } from '../../global/sandbox'
import { randomUUID } from '../../../src/mix/utils/uuid'
import { getCanvasDomChipTitle } from '../../global/sandbox/dom-chip-info'
import Markdown from '../../components/markdown'
import styles from './index.less'

export default function BasicRuntime(props: any) {
  const context = getBasicContext(props)
  const skillId = props.data._skillId
  const [, refresh] = useReducer(revision => revision + 1, 0)
  useLayoutEffect(() => {
    if (skillId != null) return extensionSkillRegistry.onSkillChange(skillId, refresh)
  }, [skillId])
  const extensionNode = skillId != null
    ? extensionSkillRegistry.getNode(skillId)
    : undefined
  const Runtime = extensionNode?.runtime
  const testDirectory = extensionNode?.testRoot && `${extensionNode.testRoot}/`
  const components = useMemo(() => ({
    Markdown({ content, path }: { content: string; path?: string }) {
      const directory = path && (testDirectory ?? canvasContext.getSourceDirectory(props.id))
      const fileName = directory ? directory + path : undefined
      return <Markdown content={content} path={fileName} />
    },
  }), [props.id, testDirectory])
  const sdk = useMemo(() => ({
    components,
    files: {
      read(path: string) {
        if (testDirectory) {
          const file = canvasContext.getSourceFiles().find(item => item.fileName === testDirectory + path)
          return file ? decodeURIComponent(file.source) : undefined
        }
        const files = context.component?.params.data.files ?? props.data.files
        const manifest = files.find(file => isCanvasManifest(file.fileName))
        const directory = canvasContext.getSourceDirectory(props.id)
          ?? manifest?.fileName.slice(0, -'canvas.yaml'.length)
        if (!directory) return undefined
        const file = files.find(file => file.fileName === directory + path)
        return file ? decodeURIComponent(file.source) : undefined
      },
      write(path: string, content: string) {
        const files = context.component?.params.data.files ?? props.data.files
        const manifest = files.find(file => isCanvasManifest(file.fileName))
        const directory = testDirectory ?? canvasContext.getSourceDirectory(props.id)
          ?? manifest?.fileName.slice(0, -'canvas.yaml'.length)
        if (!directory) throw new Error('当前节点目录尚未初始化。')
        if (typeof path !== 'string' || !path || /^[a-zA-Z]:/.test(path) || /[\\\u0000]/.test(path)
          || path.split('/').some(part => !part || part === '.' || part === '..')) {
          throw new Error(`无效的节点文件路径：${path}`)
        }
        const fileName = directory + path
        if (testDirectory || !context.component || isCanvasManifest(fileName)) {
          getCanvasSandboxContext().updateFile({ fileName, content })
        } else context.updateFile({ fileName, content })
      },
      watch(path: string, update: () => void) {
        if (testDirectory) {
          const fileName = testDirectory + path
          const readSource = () => canvasContext.getSourceFiles().find(file => file.fileName === fileName)?.source
          let source = readSource()
          const cancel = canvasContext.onSourceFilesChange(() => {
            const next = readSource()
            if (source === next) return
            source = next
            update()
          })
          update()
          return cancel
        }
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
    sendToAgent(params: { message: string; attachments?: Array<{ type: string; content?: string; url?: string }>; [key: string]: any }, options?: Record<string, any>) {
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
    ...(context.config ?? config).getSdk(),
  }), [components, context, props.id, props.data, testDirectory])

  return (
    <div className={styles.container}>
      {Runtime ? <Runtime sdk={sdk} runtimeProps={props} context={context} /> : (
        <div className={styles.empty}>
          {extensionNode ? '该扩展节点未提供运行界面' : '当前环境未加载该扩展节点'}
        </div>
      )}
    </div>
  )
}
