import React, { useLayoutEffect, useReducer } from 'react'
import MermaidMarkdown from '../components/MermaidMarkdown'
import { getMarkdownContext } from '../context'
import globalContext from '../../../src/mix/global-context'
import styles from './index.less'

export default function (props: any) {
  const context = getMarkdownContext(props)
  const [, refresh] = useReducer(value => value + 1, 0)

  useLayoutEffect(() => {
    let cancelFileChange: (() => void) | undefined
    const cancelReady = context.events.on('componentReady', () => {
      cancelFileChange?.()
      cancelFileChange = context.component?.events.on('fileChange', refresh, false)
      refresh()
    }, false)
    cancelFileChange = context.component?.events.on('fileChange', refresh, false)
    refresh()
    return () => {
      cancelReady()
      cancelFileChange?.()
    }
  }, [context])

  const file = context.getSourceFiles().find(file => /\.md$/i.test(file.fileName))
  const renderSender = () => {
    const renderStartView = (window as any)._sandbox_?.helpers?.renders?.renderStartView
    return renderStartView
      ? <div>{renderStartView({ comId: globalContext.agentId, showMessageList: false })}</div>
      : <div data-zone-type="ai-fixed">请点击右下角 AI 助手开始对话</div>
  }

  return (
    <div className={styles.container} style={file ? undefined : { width: 'auto' }}>
      <div
        className={styles.content}
        data-canvas-markdown-component-id={file ? props.id : undefined}
        data-canvas-markdown-file={file?.fileName}
      >
        {file
          ? <MermaidMarkdown content={decodeURIComponent(file.source)} />
          : renderSender()}
      </div>
    </div>
  )
}
