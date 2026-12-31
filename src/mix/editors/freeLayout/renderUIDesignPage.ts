import { readFreeLayoutListOrdinals } from './freeLayoutList'

/**
 * 将引擎给出的源选区转换为可自由拖拽的元素，放入 containerEle。
 * 返回内容节点、编辑器可选用的源节点查询和组件转换，以及卸载方法。
 */
export function renderUIDesignPage(
  fromEle: HTMLElement,
  containerEle: HTMLElement,
  beforeDispose?: (applyChanges: boolean) => void | Promise<void>,
) {
  const doc = containerEle.ownerDocument
  const content = doc.createElement('div')
  const sources = new WeakMap<Node, Node>()
  const textAlignments: Array<{
    box: HTMLElement
    target: HTMLElement
    x: number
    y: number
    alignX: boolean
    tableCell: boolean
    nativeCell?: HTMLElement
  }> = []
  let textAlignmentObserver: ResizeObserver | undefined
  const originalStyle = containerEle.style.cssText
  const iframe =
    fromEle.tagName === 'IFRAME' ? (fromEle as HTMLIFrameElement) : null
  const atom =
    /^(img|svg|canvas|video|audio|input|textarea|select|progress|meter|iframe)$/i
  const names = [
    'title',
    'aria-label',
    'alt',
    'placeholder',
    'data-com-name',
    'data-widget-name',
    'name',
  ]
  const attributes = [
    'data-loc',
    'data-zone-filename',
    'data-zone-desc',
    'data-zone-index',
  ]

  const TEXT = [
    'color',
    'font-family',
    'font-size',
    'font-style',
    'font-weight',
    'font-stretch',
    'font-variant',
    'font-feature-settings',
    'font-variation-settings',
    'line-height',
    'letter-spacing',
    'word-spacing',
    'text-align',
    'text-decoration',
    'text-underline-offset',
    'text-shadow',
    'text-transform',
    'text-rendering',
    'direction',
    'writing-mode',
    'overflow-wrap',
    'word-break',
    '-webkit-text-fill-color',
    '-webkit-text-stroke',
  ]
  const BOX = [
    'background',
    'background-blend-mode',
    'border-top',
    'border-right',
    'border-bottom',
    'border-left',
    'border-image',
    'border-radius',
    'box-shadow',
    'outline',
    'outline-offset',
    'padding',
  ]
  const MARKER = [
    'content',
    'color',
    'font-family',
    'font-size',
    'font-style',
    'font-weight',
    'font-variant-numeric',
    'white-space',
  ]
  const SVG_PAINT = [
    'color',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-opacity',
    'stroke-width',
    'stroke-linejoin',
    'stroke-linecap',
    'stroke-dasharray',
    'stroke-dashoffset',
    'stop-color',
    'stop-opacity',
    'font-family',
    'font-size',
    'font-weight',
    'text-anchor',
    'dominant-baseline',
  ]

  // 伪元素的 content 可以是带转义的字符串或图片，交由浏览器解析。
  const style = doc.createElement('style')
  style.textContent = `
    [data-ui-design-content] [data-ui-visual], [data-ui-design-content] [data-ui-visual] * {
      pointer-events: none !important;
    }
    [data-ui-design-content] span[data-ui-visual]::before { content: var(--ui-content); }
    [data-ui-design-content] [data-ui-visual]::placeholder {
      color: var(--ui-placeholder-color);
      opacity: var(--ui-placeholder-opacity);
      -webkit-text-fill-color: var(--ui-placeholder-fill);
    }
    [data-ui-design-content] [data-ui-list-marker] > li::marker {
      ${MARKER.map(prop => `${prop}: var(--ui-marker-${prop});`).join('\n')}
    }
  `
  content.setAttribute('data-ui-design-content', '')
  render()
  containerEle.append(content, style)
  alignTextVisuals()
  iframe?.addEventListener('load', render)
  let disposing = false
  let disposed = false

  function removeEditLayer() {
    if (disposed) return
    disposed = true
    iframe?.removeEventListener('load', render)
    textAlignmentObserver?.disconnect()
    textAlignments.length = 0
    content.remove()
    style.remove()
    containerEle.style.cssText = originalStyle
  }

  return {
    content,
    getSourceNode,
    transformElement,
    dispose(applyChanges = true) {
      if (disposing) {
        if (!applyChanges) removeEditLayer()
        return
      }
      disposing = true
      try {
        const updating = beforeDispose?.(applyChanges)
        if (updating) return updating.finally(removeEditLayer)
      } catch (error) {
        removeEditLayer()
        throw error
      }
      removeEditLayer()
    },
  }

  function render() {
    containerEle.style.position = 'absolute'
    const parent = (containerEle.offsetParent ||
      containerEle.parentElement ||
      doc.documentElement) as HTMLElement
    const origin = parent.getBoundingClientRect()
    const zoom = scaleOf(parent, origin)
    const page = getSourceRect()

    content.replaceChildren()
    textAlignments.length = 0
    content.style.cssText =
      'position:relative;width:100%;height:100%;pointer-events:auto!important'
    const height = renderContent()
    Object.assign(containerEle.style, {
      isolation: 'isolate',
      left: `${(page.left - origin.left) / zoom - parent.clientLeft + parent.scrollLeft}px`,
      top: `${(page.top - origin.top) / zoom - parent.clientTop + parent.scrollTop}px`,
      width: `${page.width / zoom}px`,
      height: `${Math.max(page.height / zoom, height)}px`,
      // 补底只作用于画布外壳，不进入可编辑内容和源码回写。
      background: readCanvasBackground(),
    })
    if (content.parentNode) alignTextVisuals()
  }

  function readCanvasBackground() {
    if (
      iframe ||
      fromEle.getAttribute('data-zone-type') === 'page' ||
      containerEle.closest('[data-ui-design-page-id]')
    ) return '#fff'

    function paintsBackground(cs: CSSStyleDeclaration) {
      if (cs.display === 'contents' || cs.backgroundClip === 'text') return false
      const image = cs.backgroundImage
      const color = cs.backgroundColor
      return (
        (!!image && !/^none(?:,\s*none)*$/.test(image)) ||
        (!!color &&
          color !== 'transparent' &&
          !/^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(color) &&
          !/\/\s*0(?:\.0+)?%?\s*\)$/.test(color))
      )
    }

    // 选区自己的背景已由内容层绘制，避免重复叠加半透明底色。
    if (!paintsBackground(getComputedStyle(fromEle))) {
      for (let parent = fromEle.parentElement; parent; parent = parent.parentElement) {
        const cs = getComputedStyle(parent)
        if (paintsBackground(cs)) return cs.background
        // 允许使用页面根节点的背景，但不能取到页面外的背景。
        if (parent.getAttribute('data-zone-type') === 'page') break
      }
    }
    return '#fff'
  }

  function renderContent() {
    if (getComputedStyle(fromEle).visibility !== 'hidden')
      return renderTree(fromEle, content)

    // 引擎先隐藏了原选区；仅在同步转换期间恢复根节点可见性。
    const original = fromEle.getAttribute('style')
    try {
      fromEle.style.setProperty('visibility', 'visible', 'important')
      return renderTree(fromEle, content)
    } finally {
      if (original === null) fromEle.removeAttribute('style')
      else fromEle.setAttribute('style', original)
    }
  }

  function getSourceRect() {
    let rect = fromEle.getBoundingClientRect()
    let sourceDoc = fromEle.ownerDocument
    while (sourceDoc !== doc) {
      const frame = sourceDoc.defaultView?.frameElement as HTMLElement | null
      if (!frame) break
      const outer = frame.getBoundingClientRect()
      const scale = scaleOf(frame, outer)
      rect = new DOMRect(
        outer.left + (frame.clientLeft + rect.left) * scale,
        outer.top + (frame.clientTop + rect.top) * scale,
        rect.width * scale,
        rect.height * scale,
      )
      sourceDoc = frame.ownerDocument
    }
    return rect
  }

  function alignTextVisuals() {
    if (textAlignments.length && !content.getClientRects().length) {
      // 切换模式时编辑层可能尚未显示，等它参与布局再读取文字坐标。
      textAlignmentObserver ??= new ResizeObserver(alignTextVisuals)
      textAlignmentObserver.observe(content)
      return
    }
    textAlignmentObserver?.disconnect()
    const range = doc.createRange()
    const targets = new Map<HTMLElement, { origin: DOMRect; scale: number }>()
    // 先批量测量，再写样式，避免每个文本节点各触发一次布局。
    const corrections = textAlignments.flatMap(
      ({ box, target, x, y, alignX, tableCell, nativeCell }) => {
        let geometry = targets.get(target)
        if (!geometry) {
          const origin = target.getBoundingClientRect()
          const width = parseFloat(getComputedStyle(target).width)
          if (!origin.width || !width) return []
          // 文字坐标相对渲染根；从窄文字盒反推缩放会把舍入误差放大到整页。
          geometry = { origin, scale: origin.width / width }
          targets.set(target, geometry)
        }
        const { origin, scale } = geometry
        range.selectNodeContents(nativeCell ?? box)
        const line = range.getClientRects()[0]
        if (!line) return []
        return [
          {
            box,
            tableCell,
            nativeCell,
            x: alignX ? x + (origin.left - line.left) / scale : 0,
            y: y + (origin.top - line.top) / scale,
          },
        ]
      },
    )
    corrections.forEach(({ box, x, y, tableCell, nativeCell }) => {
      // 表格文字由浏览器按行基线绘制；先更正布局坐标，避免合成平移再取整。
      if (tableCell) {
        if (Math.abs(x) > 0.05)
          box.style.left = `${parseFloat(box.style.left) + x}px`
        if (Math.abs(y) > 0.05) {
          if (nativeCell) {
            // 中间对齐时，补偿一侧的留白，让浏览器在单元格内计算基线。
            const side = y > 0 ? 'paddingTop' : 'paddingBottom'
            nativeCell.style[side] =
              `${parseFloat(nativeCell.style[side]) + Math.abs(y) * 2}px`
          } else box.style.top = `${parseFloat(box.style.top) + y}px`
        }
        return
      }
      // 仅平移文字的绘制位置，避免改 top/left 时浏览器再次舍入基线。
      if (Math.abs(x) > 0.05 || Math.abs(y) > 0.05) {
        box.style.transform = `translate(${x}px, ${y}px)`
      }
    })
    textAlignments.length = 0
  }

  function scaleOf(element: HTMLElement, rect: DOMRect) {
    return element.offsetWidth && rect.width
      ? rect.width / element.offsetWidth
      : 1
  }

  function getSourceNode(node: Node) {
    for (let cur: Node | null = node; cur; cur = cur.parentNode) {
      const source = sources.get(cur)
      if (source) return source.isConnected ? source : undefined
    }
  }

  // 拖入的组件使用同一套转换规则，保留组件自身在定位父级中的偏移。
  function transformElement(element: HTMLElement) {
    const rect = element.getBoundingClientRect()
    const scale = scaleOf(element, rect)
    const parent = element.offsetParent as HTMLElement | null
    const origin = parent?.getBoundingClientRect()
    const left =
      parent && origin
        ? (rect.left - origin.left) / scale -
          parent.clientLeft +
          parent.scrollLeft
        : element.offsetLeft
    const top =
      parent && origin
        ? (rect.top - origin.top) / scale - parent.clientTop + parent.scrollTop
        : element.offsetTop
    const box = doc.createElement('div')
    renderTree(element, box, false)
    identify(box, element)
    position(box, left, top, rect.width / scale, rect.height / scale)
    return box
  }

  function position(
    box: HTMLElement,
    left: number,
    top: number,
    width: number,
    height: number,
  ) {
    Object.assign(box.style, {
      position: 'absolute',
      // 消除缩放换算产生的浮点尾数，避免浏览器把定位坐标向下取整一格。
      left: `${left.toFixed(3)}px`,
      top: `${top.toFixed(3)}px`,
      width: `${width.toFixed(3)}px`,
      height: `${height.toFixed(3)}px`,
    })
  }

  function brief(text: string | null) {
    return (text || '').replace(/\s+/g, ' ').trim()
  }

  function identify(box: HTMLElement, element: HTMLElement) {
    const tag = element.tagName.toLowerCase()
    const text = brief(element.textContent)
    const name = names
      .map(key => brief(element.getAttribute(key)))
      .find(Boolean)
    const cls = brief(element.getAttribute('class'))
      .split(' ')[0]
      .replace(/^.*(--|__)/, '')
    box.dataset.zoneTitle =
      name ||
      (text.length <= 20 && text) ||
      cls ||
      element.dataset.zoneTitle ||
      tag
    box.dataset.zoneSelector = /^(input|textarea|select|progress|meter)$/.test(
      tag,
    )
      ? 'form'
      : isMediaElement(element)
        ? 'media'
        : 'container'
    attributes.forEach(key => {
      const value = element.getAttribute(key)
      if (value) box.setAttribute(key, value)
    })
    sources.set(box, element)
  }

  // 展开页面的主滚动区。局部列表仍由父容器裁剪，固定栏不随内容回滚。
  function findScrollers(root: HTMLElement, page: DOMRect, scale: number) {
    const scrollers: {
      el: HTMLElement
      rect: DOMRect
      grow: number
      offset: number
      fixed: WeakMap<Element, boolean>
    }[] = []
    const elements = [root].concat(
      Array.from(root.querySelectorAll<HTMLElement>('*')),
    )
    elements.forEach(el => {
      const extra = el.scrollHeight - el.clientHeight
      if (extra <= 1 || el.contains(content)) return
      const rect = el.getBoundingClientRect()
      const overflow = getComputedStyle(el).overflowY
      const fullWidth =
        rect.left <= page.left + 1 && rect.right >= page.right - 1
      const cover = rect.top <= page.top + 1 && rect.bottom >= page.bottom - 1
      const main =
        /^(auto|scroll)$/.test(overflow) && rect.height >= page.height / 2
      const expand =
        overflow === 'visible'
          ? el === root && el === el.ownerDocument.body
          : fullWidth && (cover || main)
      if (!expand) return
      scrollers.push({
        el,
        rect,
        grow: extra * scale,
        offset: el.scrollTop * scale,
        fixed: new WeakMap(),
      })
    })
    return scrollers
  }

  function isFixed(
    el: Element,
    scroller: ReturnType<typeof findScrollers>[number],
  ): boolean {
    if (el === scroller.el) return false
    const cached = scroller.fixed.get(el)
    if (cached !== undefined) return cached
    const position = getComputedStyle(el).position
    const anchor = position === 'absolute' && (el as HTMLElement).offsetParent
    const fixed =
      position === 'fixed' ||
      (!!anchor && !scroller.el.contains(anchor)) ||
      (!!el.parentElement && isFixed(el.parentElement, scroller))
    scroller.fixed.set(el, fixed)
    return fixed
  }

  function isBackHidden(element: HTMLElement, cs: CSSStyleDeclaration) {
    if (cs.backfaceVisibility !== 'hidden') return false
    let matrix = new DOMMatrix(
      cs.transform === 'none' ? undefined : cs.transform,
    )
    for (
      let parent = element.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      const css = getComputedStyle(parent)
      if (css.transformStyle !== 'preserve-3d') break
      if (css.transform !== 'none')
        matrix = new DOMMatrix(css.transform).multiply(matrix)
    }
    return matrix.inverse().m33 < 0
  }

  function renderTree(root: HTMLElement, target: HTMLElement, expand = true) {
    const page = root.getBoundingClientRect()
    const scale = scaleOf(root, page)
    const scrollers = expand ? findScrollers(root, page, scale) : []
    const range = root.ownerDocument.createRange()
    const listOrdinals = new WeakMap<Element, Map<Element, number>>()
    const editableAncestors = new WeakSet<Element>()
    root.querySelectorAll('[data-loc]').forEach(element => {
      for (
        let parent = element.parentElement;
        parent && parent !== root && !editableAncestors.has(parent);
        parent = parent.parentElement
      ) {
        editableAncestors.add(parent)
      }
    })
    const unbounded = {
      left: -Infinity,
      top: -Infinity,
      right: Infinity,
      bottom: Infinity,
    }
    type Clip = typeof unbounded

    function listOrdinal(item: HTMLElement) {
      const parent = item.parentElement
      if (!parent) return 1
      let ordinals = listOrdinals.get(parent)
      if (!ordinals) {
        ordinals = readFreeLayoutListOrdinals(parent)
        listOrdinals.set(parent, ordinals)
      }
      return ordinals.get(item) ?? 1
    }

    function listMarker(
      source: HTMLElement,
      cs: CSSStyleDeclaration,
      rect: DOMRect,
      origin: DOMRect,
    ) {
      if (!cs.display.includes('list-item')) return
      const markerStyle = getComputedStyle(source, '::marker')
      if (
        markerStyle.content === 'none' ||
        (markerStyle.content === 'normal' &&
          cs.listStyleType === 'none' &&
          cs.listStyleImage === 'none')
      )
        return

      // 用浏览器自己的列表标记绘制编号或圆点，避免把它变成独立的可编辑元素。
      const list = doc.createElement('ol')
      list.setAttribute('data-ui-list-marker', '')
      markVisual(list)
      Object.assign(list.style, { margin: '0', padding: '0', border: '0' })
      position(
        list,
        (rect.left - origin.left) / scale,
        (rect.top - origin.top) / scale,
        rect.width / scale,
        rect.height / scale,
      )
      const item = doc.createElement('li')
      item.value = listOrdinal(source)
      copyStyle(
        item,
        cs,
        TEXT.concat(
          'list-style-type',
          'list-style-position',
          'list-style-image',
          'padding',
          'text-indent',
        ),
      )
      Object.assign(item.style, {
        display: 'list-item',
        position: 'static',
        margin: '0',
      })
      // 保留边框占位以对齐标记，边框本身由画布绘制。
      copyStyle(item, cs, ['border-width', 'border-style'])
      item.style.borderColor = 'transparent'
      // Chrome 的标记会继承文字填充色，不能沿用列表正文的计算值。
      copyStyle(item, markerStyle, ['-webkit-text-fill-color'])
      MARKER.forEach(prop =>
        item.style.setProperty(
          `--ui-marker-${prop}`,
          markerStyle.getPropertyValue(prop),
        ),
      )
      const line = doc.createElement('span')
      line.style.visibility = 'hidden'
      line.textContent = '\u200b'
      item.appendChild(line)
      list.appendChild(item)
      return list
    }

    function bounds(node: Node, rect: DOMRect) {
      let shift = 0
      let grow = 0
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement
      scrollers.forEach(scroller => {
        const { top, bottom } = scroller.rect
        if (node.contains(scroller.el)) {
          grow += scroller.grow
        } else if (el && scroller.el.contains(el) && !isFixed(el, scroller)) {
          shift += scroller.offset
        } else if (rect.top <= top + 1 && rect.bottom >= bottom - 1) {
          grow += scroller.grow
        } else if (rect.top + rect.bottom > top + bottom) {
          shift += scroller.grow
        }
      })
      return shift || grow
        ? new DOMRect(
            rect.left,
            rect.top + shift,
            rect.width,
            rect.height + grow,
          )
        : rect
    }

    function visible(rect: DOMRect, clip: Clip) {
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.right > clip.left &&
        rect.left < clip.right &&
        rect.bottom > clip.top &&
        rect.top < clip.bottom
      )
    }

    function clipChildren(
      el: HTMLElement,
      cs: CSSStyleDeclaration,
      rect: DOMRect,
      raw: DOMRect,
      clip: Clip,
    ) {
      if (
        cs.display === 'inline' ||
        (cs.overflowX === 'visible' && cs.overflowY === 'visible')
      )
        return clip
      const left = rect.left + el.clientLeft * scale
      const top = rect.top + el.clientTop * scale
      return {
        left: Math.max(clip.left, left),
        top: Math.max(clip.top, top),
        right: Math.min(clip.right, left + el.clientWidth * scale),
        bottom: Math.min(
          clip.bottom,
          top + el.clientHeight * scale + rect.height - raw.height,
        ),
      }
    }

    function blockText(
      host: HTMLElement,
      cs: CSSStyleDeclaration,
      parent: DOMRect,
      clip: Clip,
    ) {
      if (
        !host.firstChild ||
        host.childElementCount ||
        cs.display !== 'block' ||
        cs.transform !== 'none' ||
        cs.backgroundClip === 'text' ||
        !brief(host.textContent)
      )
        return
      range.selectNodeContents(host)
      const lines = [...range.getClientRects()].filter(line => line.width)
      if (
        !lines.length ||
        lines.some(line => line.top !== lines[0].top) ||
        !visible(bounds(host, range.getBoundingClientRect()), clip) ||
        getComputedStyle(host, '::before').content !== 'none' ||
        getComputedStyle(host, '::after').content !== 'none'
      )
        return

      // 单行纯文本保留原来的行盒，避免拆开文字再平移时改变字形的取整。
      const box = doc.createElement('div')
      markVisual(box)
      host.childNodes.forEach(node => {
        if (node.nodeType === 3)
          box.append(doc.createTextNode(node.textContent || ''))
      })
      copyStyle(
        box,
        cs,
        TEXT.concat(
          'padding',
          'white-space',
          'text-indent',
          'text-overflow',
          'overflow',
        ),
      )
      const rect = bounds(host, host.getBoundingClientRect())
      const top = parseFloat(cs.borderTopWidth)
      const left = parseFloat(cs.borderLeftWidth)
      position(
        box,
        (rect.left - parent.left) / scale + left,
        (rect.top - parent.top) / scale + top,
        rect.width / scale - left - parseFloat(cs.borderRightWidth),
        rect.height / scale - top - parseFloat(cs.borderBottomWidth),
      )
      box.style.boxSizing = 'border-box'
      return box
    }

    function textBox(
      node: Text,
      cs: CSSStyleDeclaration,
      parent: DOMRect,
      clip: Clip,
    ) {
      let text = node.data
      const title = brief(text)
      if (!title) return
      range.selectNodeContents(node)
      let lines = range.getClientRects()
      if (
        lines.length === 1 &&
        /^(normal|nowrap|pre-line)$/.test(cs.whiteSpace)
      ) {
        // 行内元素两旁的空格可能参与原排版，拆出来后按第一个可见字定位。
        const start = text.search(/[^\t\n\f\r ]/)
        const end = text.replace(/[\t\n\f\r ]+$/, '').length
        if (start > 0 || end < text.length) {
          range.setStart(node, start)
          range.setEnd(node, end)
          lines = range.getClientRects()
          text = text.slice(start, end)
        }
      }
      const rect = bounds(node, range.getBoundingClientRect())
      if (!lines.length || !visible(rect, clip)) return

      const box = doc.createElement('div')
      markVisual(box)
      const host = node.parentElement
      const tableCell =
        cs.display === 'table-cell' && cs.borderCollapse === 'collapse'
      function align(alignX: boolean, nativeCell?: HTMLElement) {
        if (expand && lines.length === 1)
          textAlignments.push({
            box,
            target,
            x: (rect.left - page.left) / scale,
            y: (rect.top - page.top) / scale,
            alignX,
            tableCell,
            nativeCell,
          })
      }
      if (
        host?.childNodes.length === 1 &&
        lines.length === 1 &&
        tableCell &&
        cs.borderWidth === '0px' &&
        cs.verticalAlign === 'middle' &&
        cs.textOverflow !== 'ellipsis' &&
        cs.backgroundClip !== 'text' &&
        getComputedStyle(host, '::before').content === 'none' &&
        getComputedStyle(host, '::after').content === 'none'
      ) {
        // 纯文本合计格保留原生垂直居中，避免数字与中文基线各自取整后跳动。
        const cell = doc.createElement('div')
        cell.textContent = node.data
        cell.style.display = 'table-cell'
        copyStyle(
          cell,
          cs,
          TEXT.concat(
            'padding',
            'white-space',
            'vertical-align',
            'text-indent',
          ),
        )
        const cellRect = bounds(host, host.getBoundingClientRect())
        position(
          box,
          (cellRect.left - parent.left) / scale,
          (cellRect.top - parent.top) / scale,
          cellRect.width / scale,
          cellRect.height / scale,
        )
        box.style.display = 'table'
        box.style.tableLayout = 'fixed'
        box.style.borderCollapse = 'collapse'
        box.appendChild(cell)
        align(true, cell)
        return box
      }
      box.textContent = text
      copyStyle(box, cs, TEXT)
      if (cs.backgroundClip === 'text') box.style.background = cs.background
      const indent =
        lines.length > 1 &&
        /^(start|left|justify)$/.test(cs.textAlign) &&
        cs.direction !== 'rtl'
          ? Math.max(lines[0].left - rect.left, 0) / scale
          : 0
      box.style.textIndent = `${indent}px`
      box.style.whiteSpace =
        lines.length === 1 && !cs.whiteSpace.startsWith('pre')
          ? 'nowrap'
          : cs.whiteSpace

      let left = rect.left
      let right = rect.right
      let alignX = true
      if (
        host &&
        cs.whiteSpace === 'nowrap' &&
        cs.textOverflow === 'ellipsis' &&
        host.scrollWidth > host.clientWidth
      ) {
        alignX = false
        const hostLeft = host.getBoundingClientRect().left
        left = Math.max(
          left,
          hostLeft + (host.clientLeft + parseFloat(cs.paddingLeft)) * scale,
        )
        right = Math.min(
          right,
          hostLeft +
            (host.clientLeft + host.clientWidth - parseFloat(cs.paddingRight)) *
              scale,
        )
        if (right <= left) return
        Object.assign(box.style, {
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        })
      }

      // Range 给出字形区域，将行高产生的上下半行距还原到定位盒。
      const lead =
        (parseFloat(cs.lineHeight) * scale - lines[0].height) / 2 || 0
      position(
        box,
        (left - parent.left) / scale,
        (rect.top - lead - parent.top) / scale,
        (right - left) / scale,
        (rect.height + lead * 2) / scale,
      )
      align(alignX)
      return box
    }

    type PaintedChild = { box: HTMLElement; rank: number }

    function appendChildren(parent: HTMLElement, children: PaintedChild[]) {
      children.sort((a, b) => a.rank - b.rank)
      children.forEach(({ box }) => parent.appendChild(box))
    }

    function collectChildren(
      el: HTMLElement,
      cs: CSSStyleDeclaration,
      origin: DOMRect,
      clip: Clip,
      children: PaintedChild[],
    ): PaintedChild[] {
      const text = blockText(el, cs, origin, clip)
      if (text) {
        children.push({ box: text, rank: 0.6 })
        return children
      }
      // 改为绝对定位后，按原来块级、行内和定位元素的绘制顺序挂载。
      const inFlex = /flex|grid/.test(cs.display)
      const closed = el.tagName === 'DETAILS' && !el.hasAttribute('open')
      const summary = closed && el.querySelector(':scope > summary')
      el.childNodes.forEach(node => {
        if (closed && node !== summary) return
        if (node.nodeType === 3) {
          const box = textBox(node as Text, cs, origin, clip)
          if (box) children.push({ box, rank: 0.6 })
          return
        }
        if (node.nodeType !== 1 || node.contains(content)) return
        const child = node as HTMLElement
        if (
          child.hidden ||
          child.matches(
            'script,style,template,noscript,dialog:not([open]),.ant-table-measure-row',
          )
        )
          return
        if (
          child.hasAttribute('popover') &&
          'showPopover' in child &&
          !child.matches(':popover-open')
        )
          return
        const style = getComputedStyle(child)
        if (
          style.display === 'none' ||
          style.visibility !== 'visible' ||
          +style.opacity === 0 ||
          style.getPropertyValue('content-visibility') === 'hidden' ||
          isBackHidden(child, style)
        )
          return

        const raw = child.getBoundingClientRect()
        const rect = bounds(child, raw)
        const area = style.position === 'fixed' ? unbounded : clip
        const nextClip = clipChildren(child, style, rect, raw, area)
        const isMedia = isMediaElement(child)
        const hasLocation = child.hasAttribute('data-loc')
        const isVisible = visible(rect, area)
        if (style.display === 'contents' || !isVisible) {
          // 无盒子的布局容器仍可能有可见的绝对定位后代。
          if (!isMedia)
            collectChildren(child, style, origin, nextClip, children)
          return
        }

        const box = doc.createElement('div')
        if (hasLocation) identify(box, child)
        else markVisual(box)
        position(
          box,
          (rect.left - origin.left) / scale,
          (rect.top - origin.top) / scale,
          rect.width / scale,
          rect.height / scale,
        )
        styleBox(box, child, style)
        const marker = listMarker(child, style, rect, rect)
        if (marker) box.appendChild(marker)
        const positioned =
          style.position !== 'static' ||
          style.transform !== 'none' ||
          +style.opacity < 1 ||
          style.filter !== 'none' ||
          style.isolation === 'isolate' ||
          style.mixBlendMode !== 'normal'
        const hasIndex = (positioned || inFlex) && style.zIndex !== 'auto'
        if (hasIndex) box.style.zIndex = style.zIndex
        const rank =
          positioned || hasIndex
            ? 1
            : style.float !== 'none'
              ? 0.3
              : inFlex || style.display.startsWith('inline')
                ? 0.6
                : 0
        children.push({ box, rank })
        if (isMedia) return

        // data-loc 决定可编辑性，不决定是否参与绘制。
        // 有已标记后代时，装饰盒只负责绘制；后代仍挂到最近的可编辑父层。
        if (!hasLocation && editableAncestors.has(child)) {
          const descendants = collectChildren(
            child,
            style,
            origin,
            nextClip,
            [],
          )
          descendants.sort((a, b) => a.rank - b.rank)
          descendants.forEach(({ box }) => children.push({ box, rank }))
        } else {
          appendChildren(box, collectChildren(child, style, rect, nextClip, []))
        }
      })
      return children
    }

    const rect = bounds(root, page)
    const cs = getComputedStyle(root)
    sources.set(target, root)
    styleBox(target, root, cs)
    const marker = listMarker(root, cs, rect, rect)
    if (marker) target.appendChild(marker)
    if (!isMediaElement(root))
      appendChildren(
        target,
        collectChildren(
          root,
          cs,
          rect,
          clipChildren(root, cs, rect, page, unbounded),
          [],
        ),
      )
    return rect.height / scale
  }

  function copyStyle(
    target: HTMLElement | SVGElement,
    cs: CSSStyleDeclaration,
    props: string[],
  ) {
    props.forEach(prop =>
      target.style.setProperty(prop, cs.getPropertyValue(prop)),
    )
  }

  function createFieldsetSurface(source: HTMLElement, cs: CSSStyleDeclaration) {
    if (source.tagName !== 'FIELDSET') return
    for (const child of source.children) {
      if (child.tagName !== 'LEGEND') continue
      const legendStyle = getComputedStyle(child)
      if (
        legendStyle.display === 'none' ||
        legendStyle.display === 'contents' ||
        legendStyle.position === 'absolute' ||
        legendStyle.position === 'fixed' ||
        legendStyle.float !== 'none'
      )
        continue

      // fieldset 的块首边框由浏览器按首个在流内的 legend 绘制：
      // 不但有缺口，边框本身也不在 fieldset 外框的顶边。
      // 原生壳只绘制边框；独立的编辑层仍按原坐标绘制实际标题和控件。
      const surface = doc.createElement('fieldset')
      const spacer = doc.createElement('legend')
      surface.style.cssText = 'all:initial;display:block'
      surface.setAttribute('aria-hidden', 'true')
      spacer.style.cssText = 'all:initial;display:block;visibility:hidden'
      copyStyle(surface, cs, ['direction', 'writing-mode', 'text-align'])
      copyStyle(spacer, legendStyle, [
        'width',
        'height',
        'box-sizing',
        'padding',
        'margin',
        'border-top',
        'border-right',
        'border-bottom',
        'border-left',
        'direction',
        'writing-mode',
        'text-align',
      ])
      // CSSOM 会把 legend 的 auto margin 序列化为 0px，但它仍参与原生对齐。
      const margins = child.computedStyleMap?.()
      for (const side of ['left', 'right', 'top', 'bottom']) {
        const prop = `margin-${side}`
        if (margins?.get(prop)?.toString() === 'auto')
          spacer.style.setProperty(prop, 'auto')
      }
      if (legendStyle.position === 'relative')
        copyStyle(spacer, legendStyle, [
          'position',
          'top',
          'right',
          'bottom',
          'left',
        ])
      const align = child.getAttribute('align')
      if (align) spacer.setAttribute('align', align)
      surface.appendChild(spacer)
      return surface
    }
  }

  function styleBox(
    box: HTMLElement,
    source: HTMLElement,
    cs: CSSStyleDeclaration,
  ) {
    // 坐标已包含原页面的布局和位移。外层只负责定位、裁剪和选中。
    copyStyle(box, cs, [
      'color',
      'border-radius',
      'filter',
      'backdrop-filter',
      'mix-blend-mode',
      'isolation',
      'mask',
    ])
    box.style.opacity = cs.opacity
    box.style.clipPath = cs.clipPath
    if (cs.overflowX !== 'visible') box.style.overflowX = 'clip'
    if (cs.overflowY !== 'visible') box.style.overflowY = 'clip'

    // 边框和控件绘制在独立的内层，避免边框改变绝对定位原点或控件拦截拖动。
    const media = createMedia(source)
    const hasBorder = [
      cs.borderTopWidth,
      cs.borderRightWidth,
      cs.borderBottomWidth,
      cs.borderLeftWidth,
    ].some(width => parseFloat(width) > 0)
    const matrix =
      (media || !source.hasChildNodes()) && cs.transform !== 'none'
        ? new DOMMatrixReadOnly(cs.transform)
        : undefined
    const transformed =
      matrix?.is2D &&
      (matrix.a !== 1 || matrix.d !== 1 || matrix.b !== 0 || matrix.c !== 0)
    const surface =
      media ||
      (hasBorder && createFieldsetSurface(source, cs)) ||
      (hasBorder || transformed ? doc.createElement('div') : box)
    const nativeIndicator =
      (media?.localName === 'progress' || media?.localName === 'meter') &&
      cs.appearance !== 'none' &&
      !hasBorder &&
      cs.borderRadius === '0px' &&
      cs.backgroundImage === 'none' &&
      cs.backgroundColor === 'rgba(0, 0, 0, 0)'
    // 默认背景和边框（包括 0px 圆角）写成内联样式会关闭 Chrome 的原生绘制。
    copyStyle(
      surface,
      cs,
      nativeIndicator
        ? BOX.filter(
            prop => prop !== 'background' && !prop.startsWith('border-'),
          )
        : BOX,
    )
    surface.style.boxSizing = 'border-box'

    if (surface !== box) {
      if (hasBorder && !media && !transformed && surface.localName === 'div')
        surface.setAttribute('data-ui-box-surface', '')
      Object.assign(surface.style, {
        position: 'absolute',
        left: '0',
        top: '0',
        width: '100%',
        height: '100%',
        margin: '0',
      })
      // 叶节点以测量外框的中心还原旋转和缩放，平移已计入外框坐标。
      if (transformed && matrix) {
        const width = source.offsetWidth || parseFloat(cs.width)
        const height = source.offsetHeight || parseFloat(cs.height)
        if (width && height) {
          Object.assign(surface.style, {
            width: `${width}px`,
            height: `${height}px`,
            left: '50%',
            top: '50%',
            transform: `translate(-50%, -50%) matrix(${matrix.a}, ${matrix.b}, ${matrix.c}, ${matrix.d}, 0, 0)`,
          })
        }
      }
      appendVisual(box, surface)
    }
    const bottom = parseFloat(cs.borderBottomWidth)
    if (
      cs.display === 'table-cell' &&
      cs.borderCollapse === 'collapse' &&
      bottom > 0
    ) {
      // 原生合并边框以单元格边界为中心，不完全落在上一行内部。
      const border = doc.createElement('div')
      Object.assign(border.style, {
        position: 'absolute',
        left: '0',
        right: '0',
        bottom: `${-bottom / 2}px`,
        borderBottom: cs.borderBottom,
        zIndex: '1',
      })
      surface.style.borderBottomColor = 'transparent'
      appendVisual(box, border)
    }
    if (media) {
      // 原生播放器的时间文字在控件内部有自己的颜色，不能用正文填充色覆盖。
      const textStyle =
        media.localName === 'video' || media.localName === 'audio'
          ? TEXT.filter(prop => !prop.startsWith('-webkit-text-'))
          : TEXT
      copyStyle(
        media,
        cs,
        textStyle.concat(
          'appearance',
          'accent-color',
          'object-fit',
          'object-position',
          'image-rendering',
          'white-space',
          'text-indent',
          'text-overflow',
          'resize',
        ),
      )
      if (media.matches('input[placeholder], textarea[placeholder]')) {
        const placeholder = getComputedStyle(source, '::placeholder')
        media.style.setProperty('--ui-placeholder-color', placeholder.color)
        media.style.setProperty('--ui-placeholder-opacity', placeholder.opacity)
        media.style.setProperty(
          '--ui-placeholder-fill',
          placeholder.getPropertyValue('-webkit-text-fill-color'),
        )
      }
    } else {
      // 定位伪元素在源节点的 padding box 内布局，不能把边框留在另一个绘制层里。
      const anchor =
        cs.position !== 'static' || cs.transform !== 'none' ? surface : box
      addPseudo(anchor, source, '::before')
      addPseudo(anchor, source, '::after')
    }
  }

  function markVisual(surface: HTMLElement) {
    surface.setAttribute('data-ui-visual', '')
    surface.setAttribute('inert', '')
    surface.style.setProperty('pointer-events', 'none', 'important')
  }

  function appendVisual(box: HTMLElement, surface: HTMLElement) {
    markVisual(surface)
    box.appendChild(surface)
  }

  function isMediaElement(element: HTMLElement) {
    return atom.test(element.tagName) || !!embeddedImageUrl(element)
  }

  function embeddedImageUrl(element: HTMLElement) {
    const tag = element.localName
    // 图片用 img 绘制，不重建可加载文档或插件的 object/embed。
    if (
      (tag !== 'object' && tag !== 'embed') ||
      !/^image\//i.test(element.getAttribute('type')?.trim() ?? '')
    )
      return
    const src = element.getAttribute(tag === 'object' ? 'data' : 'src')?.trim()
    if (!src) return
    if (
      tag === 'object' &&
      Array.from(element.children).some(
        child => child.localName !== 'param' && child.getClientRects().length,
      )
    )
      return
    try {
      const url = new URL(src, element.baseURI)
      if (/^(https?|data|blob):$/.test(url.protocol)) return url.href
    } catch {
      // 无效资源仍使用原页面的回退内容。
    }
  }

  function captureBitmap(source: HTMLCanvasElement | HTMLVideoElement) {
    const video = 'videoWidth' in source
    if (video && source.readyState < 2) return
    const canvas = doc.createElement('canvas')
    canvas.width = video ? source.videoWidth : source.width
    canvas.height = video ? source.videoHeight : source.height
    if (!canvas.width || !canvas.height) return
    try {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(source, 0, 0)
      return canvas
    } catch {
      // 画面尚不可用时，视频可继续使用封面。
    }
  }

  // 只带入控件的当前显示状态，不复制业务事件、表单关联、id 和脚本。
  function createMedia(source: HTMLElement): HTMLElement | undefined {
    const tag = source.tagName.toLowerCase()
    switch (tag) {
      case 'img': {
        const img = doc.createElement('img')
        const original = source as HTMLImageElement
        img.alt = original.alt
        const src = original.currentSrc || original.src
        if (src) img.src = src
        return img
      }
      case 'svg':
        return svgImage(source as unknown as SVGSVGElement)
      case 'canvas':
        return captureBitmap(source as HTMLCanvasElement)
      case 'video':
      case 'audio': {
        const original = source as HTMLMediaElement
        const preview = doc.createElement(tag)
        preview.controls = original.controls
        preview.muted = original.muted
        preview.volume = original.volume
        preview.preload = 'none'
        if (tag === 'audio') return preview

        const video = source as HTMLVideoElement
        const frame = captureBitmap(video)
        if (!video.controls) {
          if (frame) return frame
          const poster = doc.createElement('img')
          if (video.poster) poster.src = video.poster
          return poster
        }
        const player = preview as HTMLVideoElement
        if (frame) {
          try {
            player.poster = frame.toDataURL()
          } catch {
            // 跨域视频帧不能导出为封面，仍保留原来的位图预览。
            return frame
          }
        } else if (video.poster) {
          player.poster = video.poster
        }
        return player
      }
      case 'object':
      case 'embed': {
        const src = embeddedImageUrl(source)
        if (!src) return
        const img = doc.createElement('img')
        img.alt = source.getAttribute('aria-label') ?? ''
        img.src = src
        return img
      }
      case 'input': {
        const original = source as HTMLInputElement
        const input = doc.createElement('input')
        input.type = original.type
        input.placeholder = original.placeholder
        input.disabled = original.disabled
        input.min = original.min
        input.max = original.max
        input.step = original.step
        if (original.type !== 'file') {
          input.value =
            original.type === 'password'
              ? '•'.repeat(original.value.length)
              : original.value
        }
        input.checked = original.checked
        input.indeterminate = original.indeterminate
        return input
      }
      case 'textarea': {
        const original = source as HTMLTextAreaElement
        const area = doc.createElement('textarea')
        area.placeholder = original.placeholder
        area.value = original.value
        return area
      }
      case 'select': {
        const original = source as HTMLSelectElement
        const select = doc.createElement('select')
        select.multiple = original.multiple
        select.disabled = original.disabled
        Array.from(original.options).forEach(item => {
          const option = doc.createElement('option')
          option.text = item.label
          option.selected = item.selected
          select.add(option)
        })
        return select
      }
      case 'progress':
      case 'meter': {
        const indicator = doc.createElement(tag)
        const keys =
          tag === 'progress'
            ? ['max', 'value']
            : ['min', 'max', 'low', 'high', 'optimum', 'value']
        keys.forEach(key => {
          const value = source.getAttribute(key)
          // 没有 value 的 progress 需要保持不定进度状态。
          if (value !== null) indicator.setAttribute(key, value)
        })
        return indicator
      }
      case 'iframe': {
        const original = source as HTMLIFrameElement
        const body = original.contentDocument?.body
        const srcdoc = original.getAttribute('srcdoc')
        if (!body && srcdoc !== null) {
          // 保持不透明源，不重放脚本，也不重新请求内联文档里的外部资源。
          const frame = doc.createElement('iframe')
          frame.setAttribute('sandbox', '')
          frame.referrerPolicy = 'no-referrer'
          frame.tabIndex = -1
          frame.srcdoc =
            "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'\">" +
            srcdoc
          return frame
        }
        const frame = doc.createElement('div')
        frame.style.overflow = 'hidden'
        if (body) renderTree(body, frame)
        return frame
      }
    }
  }

  // 将依赖原页面样式表或 currentColor 的 SVG 固化为图片，保留图形内部的渐变和引用。
  function svgImage(source: SVGSVGElement) {
    const svg = source.cloneNode(true) as SVGSVGElement
    const originals = Array.of<Element>(source).concat(
      Array.from(source.querySelectorAll('*')),
    )
    const nodes = Array.of<SVGElement>(svg).concat(
      Array.from(svg.querySelectorAll<SVGElement>('*')),
    )
    nodes.forEach((node, index) => {
      if (!node.style) return
      const cs = getComputedStyle(originals[index])
      copyStyle(node, cs, SVG_PAINT)
      if (node !== svg)
        copyStyle(node, cs, [
          'opacity',
          'visibility',
          'display',
          'transform',
          'transform-origin',
        ])
    })
    svg.querySelectorAll('script,style').forEach(node => node.remove())
    // 图标库常把 symbol 放在页面的另一棵 SVG 中，一并带入独立图片。
    svg.querySelectorAll('use').forEach(use => {
      const href = use.getAttribute('href') || use.getAttribute('xlink:href')
      if (!href?.startsWith('#') || svg.getElementById(href.slice(1))) return
      const root = source.getRootNode() as Document | ShadowRoot
      const symbol = root.getElementById(href.slice(1))
      if (symbol?.localName === 'symbol') svg.prepend(symbol.cloneNode(true))
    })
    svg.removeAttribute('class')
    Object.assign(svg.style, {
      width: '100%',
      height: '100%',
      transform: 'none',
      opacity: '1',
      filter: 'none',
      background: 'none',
      border: 'none',
      padding: '0',
      boxShadow: 'none',
    })
    const img = doc.createElement('img')
    img.src =
      'data:image/svg+xml;charset=utf-8,' +
      encodeURIComponent(new XMLSerializer().serializeToString(svg))
    return img
  }

  function addPseudo(
    box: HTMLElement,
    source: HTMLElement,
    pseudo: '::before' | '::after',
  ) {
    const cs = getComputedStyle(source, pseudo)
    if (
      !cs.content ||
      cs.content === 'none' ||
      cs.content === 'normal' ||
      cs.display === 'none' ||
      cs.visibility !== 'visible' ||
      +cs.opacity === 0
    )
      return

    const visual = doc.createElement('span')
    copyStyle(
      visual,
      cs,
      BOX.concat(
        TEXT,
        'left',
        'right',
        'top',
        'bottom',
        'width',
        'height',
        'box-sizing',
        'margin',
        'opacity',
        'transform',
        'transform-origin',
        'filter',
        'clip-path',
        'z-index',
      ),
    )
    visual.style.position = 'absolute'
    visual.style.setProperty('--ui-content', cs.content)
    appendVisual(box, visual)
  }
}
