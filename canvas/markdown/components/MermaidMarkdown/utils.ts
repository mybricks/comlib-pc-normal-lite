import mermaid from 'mermaid'

let mermaidInitialized = false

export function ensureMermaidInitialized(): void {
  if (mermaidInitialized) return

  mermaid.initialize({
    startOnLoad: false,
    theme: 'base',
    securityLevel: 'loose',
    themeVariables: {
      primaryColor: '#e3f2fd',
      primaryTextColor: '#333',
      primaryBorderColor: '#1976d2',
      lineColor: '#666',
      secondaryColor: '#f5f5f5',
      tertiaryColor: '#fff',
      background: '#fff',
      textColor: '#333',
      nodeBorder: '#1976d2',
      clusterBkg: '#f5f5f5',
      clusterBorder: '#ccc',
      titleColor: '#333',
      edgeLabelBackground: '#fff',
    },
  })

  mermaidInitialized = true
}

export interface MermaidPngResult {
  dataUrl: string
  width: number
  height: number
}

/**
 * Render mermaid code to SVG string
 */
export async function renderMermaidToSvg(code: string): Promise<string> {
  const id = `mermaid-${Math.random().toString(36).substr(2, 9)}`
  const { svg } = await mermaid.render(id, code)
  return svg
}

/**
 * Convert mermaid SVG string to PNG dataUrl via Canvas
 */
export async function svgToPngDataUrl(svg: string): Promise<MermaidPngResult> {
  const parser = new DOMParser()
  const doc = parser.parseFromString(svg, 'image/svg+xml')
  const svgEl = doc.documentElement

  const vb = svgEl.getAttribute('viewBox')
  let width: number
  let height: number

  if (vb) {
    const parts = vb.split(/[\s,]+/)
    width = parseFloat(parts[2])
    height = parseFloat(parts[3])
  } else {
    width = parseFloat(svgEl.getAttribute('width') || '0')
    height = parseFloat(svgEl.getAttribute('height') || '0')
  }

  if (!width || !height) {
    throw new Error('Cannot determine SVG dimensions')
  }

  svgEl.setAttribute('width', String(width))
  svgEl.setAttribute('height', String(height))
  svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg')

  const styleEl = doc.createElementNS('http://www.w3.org/2000/svg', 'style')
  styleEl.setAttribute('type', 'text/css')
  styleEl.textContent = `
    text { font-family: Arial, Helvetica, sans-serif; }
    .label { font-family: Arial, Helvetica, sans-serif; }
    .edgeLabel { font-family: Arial, Helvetica, sans-serif; background-color: #fff; }
  `
  svgEl.insertBefore(styleEl, svgEl.firstChild)

  const svgStr = new XMLSerializer().serializeToString(svgEl)
  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgStr)}`

  return new Promise((resolve, reject) => {
    const img = new window.Image()
    const scale = 2

    img.onload = () => {
      const naturalWidth = img.naturalWidth || img.width
      const naturalHeight = img.naturalHeight || img.height
      if (!naturalWidth || !naturalHeight) {
        reject(new Error('Image loaded with zero dimensions'))
        return
      }

      const canvas = document.createElement('canvas')
      canvas.width = naturalWidth * scale
      canvas.height = naturalHeight * scale
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('Cannot get canvas context'))
        return
      }

      ctx.scale(scale, scale)
      ctx.drawImage(img, 0, 0, naturalWidth, naturalHeight)
      resolve({
        dataUrl: canvas.toDataURL('image/png'),
        width,
        height,
      })
    }

    img.onerror = () => {
      reject(new Error('Failed to load SVG image'))
    }

    img.src = svgDataUrl
  })
}

/**
 * Full pipeline: mermaid code → PNG dataUrl
 */
export async function renderMermaidToPngDataUrl(code: string): Promise<MermaidPngResult> {
  ensureMermaidInitialized()
  const svg = await renderMermaidToSvg(code)
  return svgToPngDataUrl(svg)
}

/**
 * Convert dataUrl to a File object for CDN upload
 */
export function dataUrlToFile(dataUrl: string, fileName: string): File {
  const arr = dataUrl.split(',')
  const mime = arr[0].match(/:(.*?);/)?.[1] || 'image/png'
  const bstr = atob(arr[1])
  let n = bstr.length
  const u8arr = new Uint8Array(n)
  while (n--) {
    u8arr[n] = bstr.charCodeAt(n)
  }
  return new File([u8arr], fileName, { type: mime })
}