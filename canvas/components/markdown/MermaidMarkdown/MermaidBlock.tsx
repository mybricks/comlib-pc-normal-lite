import React from 'react'
import { Image, Tooltip } from 'antd'
import { useCallback, useEffect, useState } from 'react'
import { renderMermaidToPngDataUrl } from './utils'

function PreviewIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  )
}

function DownloadIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  )
}

export function MermaidBlock({ code, sourceProperties }: { code: string; sourceProperties?: React.HTMLAttributes<HTMLElement> }) {
  const [pngUrl, setPngUrl] = useState<string>('')
  const [svgSize, setSvgSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  })
  const [previewVisible, setPreviewVisible] = useState(false)

  useEffect(() => {
    let active = true

    renderMermaidToPngDataUrl(code)
      .then(({ dataUrl, width, height }) => {
        if (!active) return
        setPngUrl(dataUrl)
        setSvgSize({ width, height })
      })
      .catch(() => {
        if (!active) return
        setPngUrl('')
      })

    return () => {
      active = false
    }
  }, [code])

  // 预览弹窗渲染在 portal 中，通过 body class 控制预览图片背景色
  useEffect(() => {
    if (previewVisible) {
      document.body.classList.add('mermaid-preview-active')
    } else {
      document.body.classList.remove('mermaid-preview-active')
    }
  }, [previewVisible])

  const handleDownloadPNG = useCallback(() => {
    if (!pngUrl) return

    const a = document.createElement('a')
    a.href = pngUrl
    a.download = `mermaid-diagram-${Date.now()}.png`
    a.click()
  }, [pngUrl])

  if (!pngUrl) {
    return (
      <pre {...sourceProperties}>
        <code>{code}</code>
      </pre>
    )
  }

  return (
    <div {...sourceProperties} className="mermaid-wrapper nodrag nopan">
      <div
        className="mermaid-image-shell"
        style={{ width: svgSize.width ? svgSize.width : '100%' }}
      >
        <img
          src={pngUrl}
          alt="Mermaid diagram"
          className="mermaid-image"
          style={{ maxWidth: '100%', width: svgSize.width || '100%' }}
        />
      </div>
      <div
        className="mermaid-actions"
        onMouseDown={e => {
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        <Tooltip overlayClassName="ai-tooltip" title="预览">
          <button
            type="button"
            className="mermaid-action-btn"
            onClick={e => {
              e.stopPropagation()
              setPreviewVisible(true)
            }}
          >
            <PreviewIcon />
          </button>
        </Tooltip>
        <Tooltip overlayClassName="ai-tooltip" title="下载 PNG">
          <button
            type="button"
            className="mermaid-action-btn"
            onClick={e => {
              e.stopPropagation()
              handleDownloadPNG()
            }}
          >
            <DownloadIcon />
          </button>
        </Tooltip>
      </div>
      {previewVisible && (
        <Image.PreviewGroup
          preview={{
            visible: previewVisible,
            onVisibleChange: vis => setPreviewVisible(vis),
          }}
        >
          <Image style={{ display: 'none' }} src={pngUrl} />
        </Image.PreviewGroup>
      )}
    </div>
  )
}
