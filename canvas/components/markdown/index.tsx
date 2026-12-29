import React from 'react'
import MermaidMarkdown from './MermaidMarkdown'

export interface MarkdownProps {
  content: string
  path?: string
}

export default function Markdown({ content, path }: MarkdownProps) {
  return <MermaidMarkdown content={content} path={path} />
}
