import { isFreeLayoutListItem } from './freeLayoutList'

export type FreeLayoutDrop = {
  target: HTMLElement
  anchor?: HTMLElement
  placement?: 'before' | 'after'
}

type Point = { x: number; y: number }
type Layer = { box: HTMLElement; source: Element; parent: HTMLElement }
type ExtractedWrapper = {
  boundary: HTMLElement
  parent: Node
  next: ChildNode | null
  leaves: HTMLElement[]
}

const dragHooks = new WeakMap<HTMLElement, (state: string) => void>()
const zone = '[data-zone-selector][data-loc]'
const wrappers = /^(div|section|article|main|aside|header|footer|nav)$/

export function notifyExtractionDrag(box: HTMLElement, state?: string) {
  if (state === 'start' || state === 'finish') dragHooks.get(box)?.(state)
}

function hasVisualBoundary(element: Element, style: CSSStyleDeclaration) {
  const view = element.ownerDocument.defaultView!
  const effects = [
    'background-image',
    'border-image-source',
    'box-shadow',
    'transform',
    'translate',
    'rotate',
    'scale',
    'perspective',
    'filter',
    'backdrop-filter',
    'clip-path',
    'mask-image',
  ]
  return (
    style.cssFloat !== 'none' ||
    style.zIndex !== 'auto' ||
    style.opacity !== '1' ||
    style.mixBlendMode !== 'normal' ||
    style.isolation !== 'auto' ||
    style.overflowX !== 'visible' ||
    style.overflowY !== 'visible' ||
    style.contain !== 'none' ||
    style.containerType !== 'normal' ||
    style.willChange !== 'auto' ||
    style.contentVisibility !== 'visible' ||
    style.outlineStyle !== 'none' ||
    !/^(?:transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor) ||
    ['Top', 'Right', 'Bottom', 'Left'].some(
      (side) =>
        parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0,
    ) ||
    style.borderRadius.split(/\s+/).some((value) => parseFloat(value) !== 0) ||
    effects.some((prop) => {
      const value = style.getPropertyValue(prop)
      return value && value !== 'none'
    }) ||
    ['::before', '::after'].some((pseudo) => {
      const content = view.getComputedStyle(element, pseudo).content
      return content && content !== 'none' && content !== 'normal'
    })
  )
}

const hasPoint = (rect: DOMRectReadOnly, point: Point) =>
  point.x >= rect.left &&
  point.x < rect.right &&
  point.y >= rect.top &&
  point.y < rect.bottom

function overlap(a: DOMRectReadOnly, b: DOMRectReadOnly) {
  return (
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  )
}

function inside(target: DOMRectReadOnly, dragged: DOMRectReadOnly, point: Point) {
  if (target.width < 24 || target.height < 24) return false
  const edge = (size: number) =>
    Math.min(size / 4, Math.max(8, Math.min(size * 0.2, 24)))
  const x = edge(target.width)
  const y = edge(target.height)
  return (
    point.x >= target.left + x &&
    point.x <= target.right - x &&
    point.y >= target.top + y &&
    point.y <= target.bottom - y &&
    overlap(target, dragged) > dragged.width * dragged.height * 0.5
  )
}

/** 不修改源 DOM；编辑层移除透明包装，只在同步测量时临时挂回。 */
export function createFreeLayoutExtraction(
  content: HTMLElement,
  getSourceNode: (node: Node) => Node | undefined,
) {
  const doc = content.ownerDocument
  const view = doc.defaultView
  if (!view || !content.getClientRects().length) return
  const boxes = [...content.querySelectorAll<HTMLElement>(zone)]
  if (!boxes.length || boxes.length > 1200) return
  const layers: Layer[] = boxes.flatMap((box) => {
    const source = getSourceNode(box)
    return source?.nodeType === 1 && box.parentElement
      ? [{ box, source: source as Element, parent: box.parentElement }]
      : []
  })
  const byBox = new Map(layers.map((layer) => [layer.box, layer]))
  const bySource = new Map(layers.map((layer) => [layer.source, layer]))
  const childCounts = new Map(layers.map(({ box }) => [box, box.children.length]))
  const css = new Map(
    layers.map((layer) => [layer.source, view.getComputedStyle(layer.source)]),
  )
  const sceneSource = getSourceNode(content)
  if (sceneSource?.nodeType === 1) {
    const source = sceneSource as Element
    bySource.set(source, { box: content, source, parent: content })
    css.set(source, view.getComputedStyle(source))
  }
  const originalRects = new Map(boxes.map((box) => [box, box.getBoundingClientRect()]))
  const extracted = new Map<HTMLElement, ExtractedWrapper>()
  const ownerOf = new Map<HTMLElement, HTMLElement>()
  const handles = new Set<HTMLElement>()
  const trims = new Map<HTMLElement, { left: number; width: number }>()
  const followers = new Map<
    HTMLElement,
    { owner: HTMLElement; handle: HTMLElement; x: number; y: number }
  >()
  const releaseHistory = new Map<HTMLElement, Map<string, Point | null>>()
  const restore: Array<() => void> = []

  function scale() {
    const rect = content.getBoundingClientRect()
    return {
      x: (content.offsetWidth && rect.width / content.offsetWidth) || 1,
      y: (content.offsetHeight && rect.height / content.offsetHeight) || 1,
    }
  }
  const initialScale = scale()

  function canonicalRect(box: HTMLElement, ratio: Point) {
    const rect = box.getBoundingClientRect()
    const trim = trims.get(box)
    return trim
      ? new DOMRect(
          rect.x - trim.left * ratio.x,
          rect.y,
          trim.width * ratio.x,
          rect.height,
        )
      : rect
  }

  function rectOf(box: HTMLElement, ratio: Point) {
    const rect = canonicalRect(box, ratio)
    const follower = followers.get(box)
    if (!follower || !content.contains(follower.handle)) return rect
    const head = canonicalRect(follower.owner, ratio)
    const actual = canonicalRect(follower.handle, ratio)
    return new DOMRect(
      rect.x + actual.x - head.x - follower.x * ratio.x,
      rect.y + actual.y - head.y - follower.y * ratio.y,
      rect.width,
      rect.height,
    )
  }

  function withMeasurement<T>(measure: () => T): T {
    const mounted: HTMLElement[] = []
    try {
      // 先挂回内层和后面的兄弟，使原来的 nextSibling 仍可作为锚点。
      for (const [box, { boundary, parent, next, leaves }] of [...extracted].reverse()) {
        if (
          box.parentNode ||
          !content.contains(boundary) ||
          !leaves.some(leaf => content.contains(leaf))
        ) continue
        parent.insertBefore(box, next?.parentNode === parent ? next : null)
        mounted.push(box)
      }
      return measure()
    } finally {
      mounted.reverse().forEach(box => box.remove())
    }
  }

  const canLift = new Map<HTMLElement, boolean>()
  const anchored = new WeakMap<Element, boolean>()
  let subtreeBudget = 4000
  function hasAnchoredDescendant(source: Element): boolean {
    const known = anchored.get(source)
    if (known !== undefined) return known
    if (--subtreeBudget < 0) return true
    const result = [...source.children].some((child) => {
      const position = (css.get(child) ?? view!.getComputedStyle(child)).position
      return /^(absolute|fixed|sticky)$/.test(position) || hasAnchoredDescendant(child)
    })
    anchored.set(source, result)
    return result
  }
  for (const { box, source } of layers) {
    const style = css.get(source)!
    canLift.set(
      box,
      !!(
        wrappers.test(source.localName) &&
        !source.hasAttribute('role') &&
        !source.hasAttribute('tabindex') &&
        !(source as HTMLElement).isContentEditable &&
        /^(block|flow-root|flex|grid)$/.test(style.display) &&
        style.position === 'static' &&
        !hasVisualBoundary(source, style) &&
        box.children.length &&
        source.children.length === box.children.length &&
        ![...source.childNodes].some(
          (node) => node.nodeType === 3 && node.textContent?.trim(),
        ) &&
        [...box.children].every((child) => {
          const layer = byBox.get(child as HTMLElement)
          return (
            layer?.source.parentElement === source &&
            css.get(layer.source)?.position === 'static' &&
            css.get(layer.source)?.zIndex === 'auto'
          )
        }) &&
        !hasAnchoredDescendant(source)
      ),
    )
  }

  function saveAttributes(box: HTMLElement, keys: string[]) {
    const before = keys.map((key) => [key, box.getAttribute(key)] as const)
    restore.push(() =>
      before.forEach(([key, value]) => {
        if (value === null) box.removeAttribute(key)
        else box.setAttribute(key, value)
      }),
    )
  }

  function isPlainText(source: Element) {
    return (
      /^(div|span|p|h[1-6])$/.test(source.localName) &&
      !source.childElementCount &&
      !!source.textContent?.trim() &&
      !source.hasAttribute('role') &&
      !source.hasAttribute('tabindex') &&
      !(source as HTMLElement).isContentEditable &&
      !hasVisualBoundary(source, css.get(source)!)
    )
  }

  function visit(boundary: HTMLElement) {
    for (const child of [...boundary.children]) {
      const root = child as HTMLElement
      if (!byBox.has(root)) continue
      if (!canLift.get(root)) {
        visit(root)
        continue
      }
      const removed: HTMLElement[] = []
      const plan: Array<{ leaf: HTMLElement; chain: HTMLElement[] }> = []
      function collect(box: HTMLElement, chain: HTMLElement[]) {
        if (!canLift.get(box)) {
          plan.push({ leaf: box, chain })
          return
        }
        removed.push(box)
        ;[...box.children].forEach((child) =>
          collect(child as HTMLElement, [...chain, box]),
        )
      }
      collect(root, [])
      const singleLeaf = plan.length === 1 && byBox.get(plan[0].leaf)?.source
      const plainText = singleLeaf && isPlainText(singleLeaf)
      const canKeepPaintOrder = (other: HTMLElement) => {
        if (!plainText) return false
        if (other.hasAttribute('data-ui-box-surface')) return true
        const layer = byBox.get(other)
        return !!layer && isPlainText(layer.source)
      }
      // 单分支纯文字占用原包装的绘制顺序位置，可与底板、其它普通文字交叠。
      if (
        plan.some(({ leaf }, index) => {
          const rect = originalRects.get(leaf)!
          return (
            [...boundary.children].some(
              (other) =>
                other !== root &&
                overlap(rect, other.getBoundingClientRect()) > 0.5 &&
                !canKeepPaintOrder(other as HTMLElement),
            ) ||
            plan
              .slice(index + 1)
              .some((other) => overlap(rect, originalRects.get(other.leaf)!) > 0.5)
          )
        })
      )
        continue
      const bounds = boundary.getBoundingClientRect()
      const ref = root.nextSibling
      for (const wrapper of removed) {
        extracted.set(wrapper, {
          boundary,
          parent: wrapper.parentNode!,
          next: wrapper.nextSibling,
          leaves: [],
        })
      }
      for (const { leaf, chain } of plan) {
        let owner = leaf
        for (let i = chain.length - 1; i >= 0; i--) {
          if (childCounts.get(chain[i]) !== 1) break
          owner = chain[i]
        }
        ownerOf.set(leaf, owner)
        chain.forEach(wrapper => extracted.get(wrapper)!.leaves.push(leaf))
        const rect = originalRects.get(leaf)!
        const oldParent = leaf.parentNode!
        const oldNext = leaf.nextSibling
        restore.push(() => oldParent.insertBefore(leaf, oldNext))
        saveAttributes(leaf, ['style'])
        leaf.style.left = `${(rect.left - bounds.left) / initialScale.x - boundary.clientLeft + boundary.scrollLeft}px`
        leaf.style.top = `${(rect.top - bounds.top) / initialScale.y - boundary.clientTop + boundary.scrollTop}px`
        boundary.insertBefore(leaf, ref)
        handles.add(leaf)
        const head = originalRects.get(owner)!
        for (const wrapper of chain.slice(chain.indexOf(owner))) {
          if (owner === leaf) break
          followers.set(wrapper, {
            owner,
            handle: leaf,
            x: (rect.left - head.left) / initialScale.x,
            y: (rect.top - head.top) / initialScale.y,
          })
        }
      }
      for (const wrapper of removed) {
        const parent = wrapper.parentNode!
        const next = wrapper.nextSibling
        restore.push(() => parent.insertBefore(wrapper, next))
        wrapper.remove()
      }
    }
  }

  function tighten({ box, source }: Layer) {
    if (extracted.has(box) || source.childElementCount) return
    const style = css.get(source)!
    if (
      !/^(static|relative|absolute)$/.test(style.position) ||
      hasVisualBoundary(source, style) ||
      style.writingMode !== 'horizontal-tb' ||
      style.textOverflow !== 'clip' ||
      !source.textContent?.trim()
    )
      return
    const first = box.firstElementChild as HTMLElement | null
    const marker = first?.hasAttribute('data-ui-list-marker') ? first : null
    const painted = box.lastElementChild as HTMLElement | null
    if (
      box.children.length !== (marker ? 2 : 1) ||
      !painted?.hasAttribute('data-ui-visual') ||
      !painted.style.left.endsWith('px') ||
      !painted.style.width.endsWith('px')
    )
      return
    const range = doc.createRange()
    range.selectNodeContents(source)
    const lines = [...range.getClientRects()].filter((rect) => rect.width)
    if (lines.length !== 1) return
    const rect = source.getBoundingClientRect()
    const text = lines[0]
    if (text.left < rect.left - 0.5 || text.right > rect.right + 0.5) return
    const geometry = box.getBoundingClientRect()
    const width = Math.max(12, text.width)
    if (width >= geometry.width - 2) return
    const left =
      Math.max(
        0,
        Math.min(
          geometry.width - width,
          text.left - rect.left - (width - text.width) / 2,
        ),
      ) / initialScale.x
    const restoreFrom = restore.length
    saveAttributes(box, ['style'])
    saveAttributes(painted, ['style'])
    range.selectNodeContents(painted)
    const originalText = range.getBoundingClientRect()
    trims.set(box, { left, width: geometry.width / initialScale.x })
    box.style.left = `${parseFloat(box.style.left) + left}px`
    box.style.width = `${width / initialScale.x}px`
    painted.style.left = `${parseFloat(painted.style.left) - left}px`
    if (marker && left) {
      // 标记只负责绘制，保留原有的整行宽度和屏幕坐标。
      saveAttributes(marker, ['style'])
      marker.style.left = `${parseFloat(marker.style.left) - left}px`
    }
    const paintedText = range.getBoundingClientRect()
    if (
      Math.abs(paintedText.x - originalText.x) > 0.5 ||
      Math.abs(paintedText.y - originalText.y) > 0.5 ||
      Math.abs(paintedText.width - originalText.width) > 0.5
    ) {
      while (restore.length > restoreFrom) restore.pop()!()
      trims.delete(box)
      return
    }
    handles.add(box)
  }

  try {
    visit(content)
    layers.forEach(tighten)
    for (const box of handles) {
      const original = originalRects.get(box)!
      const next = canonicalRect(box, initialScale)
      if (
        (['x', 'y', 'width', 'height'] as const).some(
          (key) => Math.abs(next[key] - original[key]) > 0.5,
        )
      )
        throw new Error('自由编辑提取前后坐标不一致')
    }
  } catch (error) {
    restore.reverse().forEach((undo) => undo())
    console.warn('[freeLayout] 包装层提取回退到原画布', error)
    return
  }
  if (!handles.size) return
  for (const wrapper of extracted.keys()) {
    // 先完成初始化校验：回退时不改变原编辑层的属性。
    wrapper.removeAttribute('data-zone-selector')
    wrapper.removeAttribute('data-loc')
    wrapper.setAttribute('data-ui-visual', '')
    wrapper.setAttribute('inert', '')
  }

  function visibleHit(
    box: HTMLElement,
    point: Point,
    elementsAtPoint: () => ReadonlySet<Element>,
  ) {
    for (
      let element: HTMLElement | null = box;
      element;
      element = element.parentElement
    ) {
      const style = view!.getComputedStyle(element)
      // clip-path 会影响浏览器命中，mask 不会；遮罩无法可靠判定时保守跳过。
      if (
        style.maskImage !== 'none' ||
        (style.clipPath !== 'none' && !elementsAtPoint().has(element))
      ) return false
      if (
        element !== box &&
        (style.overflowX !== 'visible' || style.overflowY !== 'visible')
      ) {
        const rect = element.getBoundingClientRect()
        if (
          (style.overflowX !== 'visible' &&
            (point.x < rect.left || point.x >= rect.right)) ||
          (style.overflowY !== 'visible' &&
            (point.y < rect.top || point.y >= rect.bottom))
        ) return false
      }
      if (element === content) break
    }
    return true
  }

  function resolveDrop(handle: HTMLElement, point: Point): FreeLayoutDrop | null {
    if (!hasPoint(content.getBoundingClientRect(), point)) return null
    const owner = byBox.get(ownerOf.get(handle) ?? handle)!
    // 原生列表项不能脱离列表；外层容器也不能作为列表项的排序锚点。
    if (isFreeLayoutListItem(owner.source)) return null
    const ratio = scale()
    let pointElements: Set<Element> | undefined
    const elementsAtPoint = () => {
      const root = content.getRootNode() as Document | ShadowRoot
      return pointElements ??= new Set(root.elementsFromPoint(point.x, point.y))
    }
    const hit = layers.filter(
      ({ source, box }) =>
        !owner.source.contains(source) &&
        content.contains(box) &&
        hasPoint(extracted.has(box) ? rectOf(box, ratio) : box.getBoundingClientRect(), point) &&
        visibleHit(box, point, elementsAtPoint),
    )
    // 不在两个重叠、无父子关系的分支之间猜一个结构目标。
    const deepest = hit.filter(
      (item) =>
        !hit.some(
          (other) =>
            other !== item &&
            item.source !== other.source &&
            item.source.contains(other.source),
        ),
    )
    if (deepest.length !== 1) return null
    let item: Layer | undefined = deepest[0]
    const dragged = handle.getBoundingClientRect()
    const eligible = (layer: Layer) =>
      wrappers.test(layer.source.localName) &&
      !layer.source.hasAttribute('role') &&
      !layer.source.hasAttribute('tabindex') &&
      !layer.source.closest('a,button,table,[contenteditable="true"]')
    while (item) {
      if (
        !extracted.has(item.box) &&
        !item.source.contains(owner.source) &&
        eligible(item) &&
        inside(rectOf(item.box, ratio), dragged, point)
      ) {
        return { target: item.box }
      }
      const anchor = byBox.get(ownerOf.get(item.box) ?? item.box) ?? item
      // 只命中拖动单元自己的祖先（含透明分叉）时，不能把祖先当兄弟锚点。
      if (anchor.source.contains(owner.source)) return null
      const target =
        anchor.source.parentElement && bySource.get(anchor.source.parentElement)
      if (target && eligible(target)) {
        if (
          target.source === owner.source.parentElement ||
          owner.source.contains(target.source)
        )
          return null
        const targetStyle = css.get(target.source)!
        if (
          targetStyle.display.includes('grid') ||
          targetStyle.writingMode !== 'horizontal-tb'
        )
          return null
        const axis =
          targetStyle.display.includes('flex') &&
          targetStyle.flexDirection.startsWith('row')
            ? 'x'
            : 'y'
        const rect = rectOf(anchor.box, ratio)
        const reverse =
          axis === 'x'
            ? targetStyle.flexDirection.endsWith('reverse') !==
              (targetStyle.direction === 'rtl')
            : targetStyle.display.includes('flex') &&
              targetStyle.flexDirection.endsWith('reverse')
        const before =
          point[axis] < rect[axis] + (axis === 'x' ? rect.width : rect.height) / 2
        return {
          target: target.box,
          anchor: anchor.box,
          placement: before !== reverse ? 'before' : 'after',
        }
      }
      item = item.source.parentElement
        ? bySource.get(item.source.parentElement)
        : undefined
    }
    return null
  }

  let active: HTMLElement | undefined
  let point: Point | undefined
  let gestureStart: DOMRect | undefined
  let previewParent: HTMLElement | null = null
  let previewNext: ChildNode | null = null
  const pointerUp = (event: MouseEvent) => {
    if (active) point = { x: event.clientX, y: event.clientY }
  }
  doc.addEventListener('pointerup', pointerUp, true)
  doc.addEventListener('mouseup', pointerUp, true)
  const cancel = () => {
    active = undefined
    point = undefined
    gestureStart = undefined
    previewParent = null
    previewNext = null
  }
  doc.addEventListener('pointercancel', cancel, true)
  for (const handle of handles)
    dragHooks.set(handle, (state) => {
      if (state === 'start') {
        active = handle
        point = undefined
        gestureStart = handle.getBoundingClientRect()
        previewParent = handle.parentElement
        previewNext = handle.nextSibling
      } else if (state === 'finish' && active === handle) {
        const rect = handle.getBoundingClientRect()
        let release: Point | null = null
        if (
          point &&
          gestureStart &&
          (Math.abs(rect.x - gestureStart.x) > 0.5 ||
            Math.abs(rect.y - gestureStart.y) > 0.5)
        ) {
          const origin = content.getBoundingClientRect()
          const ratio = scale()
          release = {
            x: (point.x - origin.x) / ratio.x,
            y: (point.y - origin.y) / ratio.y,
          }
        }
        if (
          previewParent &&
          content.contains(previewParent) &&
          handle.parentElement !== previewParent
        ) {
          // 引擎的临时挂载仅用于预览。在记录撤销前恢复到起始编辑父级、保持屏幕坐标。
          const parent = previewParent.getBoundingClientRect()
          const ratio = scale()
          previewParent.insertBefore(
            handle,
            previewNext?.parentNode === previewParent ? previewNext : null,
          )
          handle.style.left = `${(rect.x - parent.x) / ratio.x - previewParent.clientLeft + previewParent.scrollLeft}px`
          handle.style.top = `${(rect.y - parent.y) / ratio.y - previewParent.clientTop + previewParent.scrollTop}px`
        }
        const history = releaseHistory.get(handle)!
        history.set(handle.style.cssText, release)
        if (history.size > 32) history.delete(history.keys().next().value!)
        cancel()
      }
    })

  for (const handle of handles) releaseHistory.set(handle, new Map())
  return {
    withMeasurement,
    rectOf,
    getDrops() {
      // 提交时才判定目标；撤销重做仍按 cssText 找当时的松手点。
      const origin = content.getBoundingClientRect()
      const ratio = scale()
      return new Map(
        [...handles].map(handle => {
          const release = releaseHistory.get(handle)?.get(handle.style.cssText)
          let drop: FreeLayoutDrop | null = null
          if (release && content.contains(handle)) {
            try {
              drop = resolveDrop(handle, {
                x: origin.left + release.x * ratio.x,
                y: origin.top + release.y * ratio.y,
              })
            } catch {
              // 不能可靠判定时维持原父级。
            }
          }
          return [ownerOf.get(handle) ?? handle, drop] as const
        }),
      )
    },
    dispose() {
      handles.forEach((handle) => dragHooks.delete(handle))
      doc.removeEventListener('pointerup', pointerUp, true)
      doc.removeEventListener('mouseup', pointerUp, true)
      doc.removeEventListener('pointercancel', cancel, true)
    },
  }
}
