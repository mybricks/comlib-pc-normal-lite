import React from 'react'
// import { NormalLinkLine } from '@ant-design/icons'
import { LinkOutlined } from '@ant-design/icons'
import { Popover } from 'antd'
import type { NodeRefCitation } from './canvas-types'

interface CitationBadgeProps {
  citation: NodeRefCitation
  onClick: (citation: NodeRefCitation) => void
}

function isLink(citation: NodeRefCitation) {
  if (citation.sourceKey?.startsWith('link:')) return true
  if (citation.metadata?.url) return true
  return false
}

function getLinkUrl(citation: NodeRefCitation) {
  if (citation.metadata?.url) return citation.metadata.url
  if (citation.sourceKey?.startsWith('link:')) {
    return citation.sourceKey.slice(5)
  }
  return null
}

export function CitationBadge({ citation, onClick }: CitationBadgeProps) {
  const title = citation.title || citation.summary || citation.content
  const summary = citation.summary || citation.content

  const handleClick = () => {
    if (isLink(citation)) {
      const url = getLinkUrl(citation)
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    } else {
      onClick(citation)
    }
  }

  return (
    <Popover
      trigger="hover"
      content={
        <div
          style={{ maxWidth: 320, wordBreak: 'break-word', cursor: 'pointer' }}
          onClick={handleClick}
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#1f2329' }}>
            {title}
          </div>
          <div
            style={{
              marginTop: 6,
              fontSize: 12,
              color: '#59636e',
              whiteSpace: 'pre-wrap',
            }}
          >
            {summary}
          </div>
          <div style={{ marginTop: 6, fontSize: 11, color: '#8f959e' }}>
            {citation.source}
          </div>
        </div>
      }
      overlayStyle={{ maxWidth: 340 }}
    >
      <a
        href={`#__citation__${citation.id}`}
        onClick={e => {
          e.preventDefault()
          handleClick()
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 14,
          height: 14,
          borderRadius: '50%',
          backgroundColor: '#e0e0e0',
          color: '#1f2329',
          fontSize: 8,
          lineHeight: 1,
          textDecoration: 'none',
          verticalAlign: 'middle',
          cursor: 'pointer',
          transition: 'background-color 0.15s, transform 0.15s',
          transform: 'translateY(-2px)',
        }}
        onMouseEnter={e => {
          ;(e.currentTarget as HTMLAnchorElement).style.backgroundColor =
            '#bdbdbd'
        }}
        onMouseLeave={e => {
          ;(e.currentTarget as HTMLAnchorElement).style.backgroundColor =
            '#e0e0e0'
        }}
      >
        <LinkOutlined />
        {/* <NormalLinkLine
          onPointerEnterCapture={undefined}
          onPointerLeaveCapture={undefined}
        /> */}
      </a>
    </Popover>
  )
}
