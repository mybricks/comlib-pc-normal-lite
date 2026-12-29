import React from 'react'
import 'github-markdown-css/github-markdown-light.css'
import { memo, useMemo, useRef } from 'react'

import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { NodeRefCitation } from './canvas-types'
import { CitationBadge } from './CitationBadge'
import { FootnoteLink } from './FootnoteLink'
import { MermaidBlock } from './MermaidBlock'
import './index.module.less'
import { decodeSourceKey } from './parseCitationMarkers'
import { documentSourceProperties, sourcePositionPlugin } from './source-position'

const citationMetadataRenderKey = (metadata?: Record<string, string>): string =>
  Object.entries(metadata ?? {})
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([key, value]) => `${key}\u0001${value}`)
    .join('\u0002')

const citationsRenderKey = (citations?: NodeRefCitation[]): string =>
  !citations?.length
    ? ''
    : citations
        .map(
          citation =>
            `${citation.id}\u0001${citation.sourceKey ?? ''}\u0001${citation.title ?? ''}\u0001${citation.summary ?? ''}\u0001${citation.content}\u0001${citation.source}\u0001${citationMetadataRenderKey(citation.metadata)}`,
        )
        .join('\u0002')

interface MermaidMarkdownProps {
  content: string
  path?: string
  citations?: NodeRefCitation[]
  onCitationClick?: (citation: NodeRefCitation) => void
}

function MermaidMarkdownInner({
  content,
  path,
  citations,
  onCitationClick,
}: MermaidMarkdownProps) {
  const markdownRef = useRef<HTMLDivElement>(null)
  const sourceProperties = useMemo(() => documentSourceProperties(content), [content])

  const handleAnchorClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest('a')
    if (!anchor || !anchor.getAttribute('href')?.startsWith('#')) return
    e.preventDefault()
    if (anchor.getAttribute('href')?.startsWith('#__citation__')) return

    const id = anchor.getAttribute('href')!.slice(1)
    const container = markdownRef.current
    if (!container) return

    const el =
      container.querySelector(`[id="${CSS.escape(id)}"]`) ??
      container.querySelector(`[id="${CSS.escape(decodeURIComponent(id))}"]`)
    if (!el) return

    const scrollContainer = container.parentElement
    if (!scrollContainer) return

    const containerTop = scrollContainer.getBoundingClientRect().top
    const elTop = el.getBoundingClientRect().top
    const offset = scrollContainer.clientHeight / 3
    scrollContainer.scrollBy({
      top: elTop - containerTop - offset,
      behavior: 'smooth',
    })
  }

  return (
    <div
      ref={markdownRef}
      className="markdown-body"
      onClick={handleAnchorClick}
      data-docs-type={path ? 'markdown' : null}
      data-canvas-markdown-file={path}
      {...sourceProperties}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[sourcePositionPlugin]}
        components={{
          code({ node, className, children, ...rest }) {
            const isMermaid = /language-mermaid/.test(className || '')
            if (isMermaid) {
              return <MermaidBlock code={String(children).trim()} sourceProperties={rest} />
            }
            return <code className={className} {...rest}>{children}</code>
          },
          a(props) {
            const { node, href, children, ...rest } = props
            const isFootnoteRef = 'data-footnote-ref' in rest
            if (isFootnoteRef && href) {
              return (
                <FootnoteLink href={href} rest={rest}>
                  {children}
                </FootnoteLink>
              )
            }

            if (href?.startsWith('#__citation__')) {
              const encoded = href.replace('#__citation__', '')
              let sourceKey: string
              try {
                sourceKey = decodeSourceKey(encoded)
              } catch {
                sourceKey = encoded
              }
              // 优先按 sourceKey 匹配，向前兼容按 id 匹配（旧格式 {{^数字}}）
              const citation =
                citations?.find(item => item.sourceKey === sourceKey) ??
                citations?.find(item => item.id === sourceKey)
              if (!citation) {
                return null
              }

              return (
                <CitationBadge
                  citation={citation}
                  onClick={currentCitation =>
                    onCitationClick?.(currentCitation)
                  }
                />
              )
            }

            return (
              <a href={href} {...rest}>
                {children}
              </a>
            )
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}

const MermaidMarkdown = memo(
  MermaidMarkdownInner,
  (prev, next) =>
    prev.content === next.content &&
    prev.path === next.path &&
    citationsRenderKey(prev.citations) === citationsRenderKey(next.citations),
)

export default MermaidMarkdown
