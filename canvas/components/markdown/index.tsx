import React from 'react'
import MermaidMarkdown from './MermaidMarkdown'
import styles from './index.less'

interface MarkdownProps {
  content: string;
}

export default function ({ content }: MarkdownProps) {

  return (
    <div className={styles.container}
      // style={file ? undefined : { width: 'auto' }}
    >
      <div
        className={styles.content}
        // data-canvas-markdown-component-id={file ? props.id : undefined}
        // data-canvas-markdown-file={file?.fileName}
      >
        <MermaidMarkdown content={content} />
      </div>
    </div>
  )
}
