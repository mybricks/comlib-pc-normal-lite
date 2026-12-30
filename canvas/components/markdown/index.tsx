import React, { useRef } from 'react'
import MermaidMarkdown from './MermaidMarkdown'
import Outline from './Outline'
import styles from './index.less'

export interface MarkdownProps {
  content: string
  path?: string
}

export default function Markdown({ content, path }: MarkdownProps) {
  const root = useRef<HTMLDivElement>(null)
  return (
    <div ref={root} className={styles.document}>
      <Outline root={root} content={content} />
      <MermaidMarkdown content={content} path={path} />
    </div>
  )
}
