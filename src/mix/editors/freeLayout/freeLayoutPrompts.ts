import { roundFreeLayoutOffset } from './freeLayoutOffsets'
import type { FreeLayoutDrop } from './freeLayoutExtraction'
import { isFreeLayoutListItem, readFreeLayoutListOrdinals } from './freeLayoutList'
import {
  getFreeLayoutJSXRanges,
  hasFreeLayoutMovement,
  type FreeLayoutPosition,
} from './rewriteFreeLayoutSource'

type Box = FreeLayoutPosition['before']

export function readFreeLayoutLocation(element: Element) {
  try {
    const loc = JSON.parse(element.getAttribute('data-loc') ?? 'null')
    const path = loc?.files?.jsx
    const { start, end } = loc?.jsx ?? {}
    if (
      typeof path !== 'string' ||
      !Number.isInteger(start) ||
      !Number.isInteger(end)
    )
      return
    return {
      path: path.replace(/^\.?\//, ''),
      start: Number(start),
      end: Number(end),
      swappable: typeof loc.swappable === 'boolean' ? loc.swappable : undefined,
      line: Number.isInteger(loc.codeLine?.start)
        ? Number(loc.codeLine.start)
        : undefined,
      classes: Array.isArray(loc.cn)
        ? loc.cn.filter(
            (name: unknown): name is string => typeof name === 'string',
          )
        : undefined,
    }
  } catch {
    return
  }
}

type CapturedElement = {
  box: HTMLElement
  element: Element
  location: ReturnType<typeof readFreeLayoutLocation>
  parentBox: HTMLElement
  originalParentBounds: Box
  before: Box
  after: Box
}

function brief(value: string | null | undefined) {
  return value?.replace(/\s+/g, ' ').trim().slice(0, 100) || undefined
}

function elementLabel(element: Element, box: HTMLElement) {
  const title = brief(
    box.dataset.zoneTitle ?? element.getAttribute('data-zone-title'),
  )
  const text = brief(element.textContent)
  const name = title && title !== element.localName ? title : text
  return name ? `「${name.slice(0, 36)}」` : `\`<${element.localName}>\``
}

function sourceReference(
  element: Element,
  box: HTMLElement,
  location: CapturedElement['location'],
  currentFile?: string,
) {
  const label = elementLabel(element, box)
  const name = label.startsWith('「')
    ? `${label} \`<${element.localName}>\``
    : label
  const file =
    location && location.path !== currentFile ? `\`${location.path}\`` : ''
  const line = location?.line ? `第 ${location.line} 行` : ''
  const locator = [file, line].filter(Boolean).join(' ')
  if (locator) return `${name}（${locator}）`
  const className = location?.classes?.[0]
  return className ? `${name}（\`.${className}\`）` : name
}

function describeInstance(node: CapturedElement, matching: Element[]) {
  const key = brief(
    node.element.getAttribute('data-row-key') ??
      node.element.getAttribute('data-key') ??
      node.element.id,
  )
  if (key) {
    const identifier =
      elementLabel(node.element, node.box) === `「${key}」`
        ? '该实例标识'
        : `实例标识「${key}」`
    return `按${identifier}定位，只调整这一项对应的数据顺序或布局。`
  }
  const text = brief(node.element.textContent)
  const ordinal = matching.indexOf(node.element) + 1
  const reference =
    text && elementLabel(node.element, node.box) !== `「${text.slice(0, 36)}」`
      ? `（文本「${text.slice(0, 36)}」）`
      : ''
  return `这是同源渲染的${ordinal ? `第 ${ordinal} 个已渲染实例` : '一个实例'}${reference}，请识别对应的调用或数据项，只调整这一项。`
}

type Axis = 'x' | 'y'

function describePlacement(
  box: Box,
  siblings: CapturedElement[],
  inCanvas: (element: HTMLElement) => Box,
  layout: CSSStyleDeclaration | undefined,
) {
  const verticalWriting = /^(?:vertical|sideways)/.test(
    layout?.writingMode ?? '',
  )
  const axes: Axis[] = layout?.display.includes('flex')
    ? [
        layout.flexDirection.startsWith('column') !== verticalWriting
          ? 'y'
          : 'x',
      ]
    : layout?.display.includes('grid')
      ? ['x', 'y']
      : ['y', 'x']
  const aligned = axes.map(axis => {
    const cross = axis === 'x' ? 'y' : 'x'
    const size = axis === 'x' ? 'width' : 'height'
    const crossSize = axis === 'x' ? 'height' : 'width'
    const center = box[axis] + box[size] / 2
    const peers = siblings.flatMap(node => {
      const bounds = inCanvas(node.box)
      if (
        bounds[cross] >= box[cross] + box[crossSize] ||
        box[cross] >= bounds[cross] + bounds[crossSize]
      )
        return []
      return [{ node, delta: bounds[axis] + bounds[size] / 2 - center }]
    })
    const before = peers
      .filter(peer => peer.delta < -0.5)
      .sort((a, b) => b.delta - a.delta)[0]?.node
    const after = peers
      .filter(peer => peer.delta > 0.5)
      .sort((a, b) => a.delta - b.delta)[0]?.node
    return { axis, before, after }
  })
  const track =
    aligned.find(item => item.before && item.after) ??
    aligned.find(item => item.before || item.after)
  if (!track) return
  const { axis, before, after } = track
  const label = (node: CapturedElement) => elementLabel(node.element, node.box)
  if (before && after) {
    const left = label(before)
    const right = label(after)
    if (left !== right) return `放在${left}和${right}之间。`
    const leftRef = sourceReference(before.element, before.box, before.location)
    const rightRef = sourceReference(after.element, after.box, after.location)
    if (leftRef !== rightRef) return `放在${leftRef}和${rightRef}之间。`
    return
  }
  if (before) return `放在${label(before)}${axis === 'x' ? '右侧' : '下方'}。`
  if (after) return `放在${label(after)}${axis === 'x' ? '左侧' : '上方'}。`
}

function intersection(a: Box, b: Box) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return Math.max(0, width) * Math.max(0, height)
}

function containsCenter(container: Box, box: Box) {
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  return (
    x >= container.x &&
    x < container.x + container.width &&
    y >= container.y &&
    y < container.y + container.height
  )
}

function canContainChildren(element: Element) {
  return (
    element.matches(
      'div,main,section,article,aside,header,footer,nav,form,fieldset,li,td,th,ul,ol',
    ) ||
    (element.localName === 'span' && element.childElementCount > 0)
  )
}

export function prepareFreeLayoutPrompts(
  content: HTMLElement,
  nodes: CapturedElement[],
  measure: (box: HTMLElement, parent: HTMLElement) => Box,
  getSourceNode: (box: HTMLElement) => Node | undefined,
  files: ReadonlyArray<{ path: string; content: string }>,
  protectedBoxes?: ReadonlySet<HTMLElement>,
  extractionDrops?: ReadonlyMap<HTMLElement, FreeLayoutDrop | null>,
) {
  const instances = new Map<string, CapturedElement[]>()
  const sourceKey = ({
    path,
    start,
    end,
  }: NonNullable<CapturedElement['location']>) =>
    JSON.stringify([path, start, end])
  nodes.forEach(node => {
    if (!node.location) return
    const key = sourceKey(node.location)
    const matching = instances.get(key) ?? []
    matching.push(node)
    instances.set(key, matching)
  })

  const sourceInstances = new Map<string, Element[]>()
  if (nodes.some(hasFreeLayoutMovement)) {
    // 选区只转换当前卡片；还要检查原画布，避免把共享 JSX 误判为可直接写回。
    const sourceRoots = new Set(nodes.map(node => node.element.getRootNode()))
    for (const root of sourceRoots) {
      if (!('querySelectorAll' in root)) continue
      for (const element of (root as Document | ShadowRoot).querySelectorAll('[data-loc]')) {
        if (element.closest('[data-ui-design-content]')) continue
        const location = readFreeLayoutLocation(element)
        if (!location) continue
        const key = sourceKey(location)
        if (!instances.has(key)) continue
        const matching = sourceInstances.get(key) ?? []
        // 三方组件可能把同一个 data-loc 转发给内部元素，仅计独立实例。
        if (matching.some(ancestor => ancestor.contains(element))) continue
        matching.push(element)
        sourceInstances.set(key, matching)
      }
    }
  }

  const sources = new Map(files.map(file => [file.path, file.content]))
  const jsxRanges = new Map<string, Set<string>>()
  const rootSource = getSourceNode(content)
  const rootElement =
    rootSource?.nodeType === 1 ? (rootSource as Element) : undefined
  const rootLocation = rootElement && readFreeLayoutLocation(rootElement)
  const byBox = new Map(nodes.map(node => [node.box, node]))
  const byElement = new Map(nodes.map(node => [node.element, node]))

  function ownsLocation(node: CapturedElement) {
    if (!node.location) return false
    const key = sourceKey(node.location)
    // 三方组件内部可能转发外层标记，同一标记只认原 DOM 中最外层的实例。
    if (
      rootLocation &&
      sourceKey(rootLocation) === key &&
      rootElement !== node.element &&
      rootElement?.contains(node.element)
    )
      return false
    return !instances
      .get(key)
      ?.some(
        other =>
          other.element !== node.element &&
          other.element.contains(node.element),
      )
  }

  function hasSourceLocation(location: CapturedElement['location']) {
    if (!location) return false
    let ranges = jsxRanges.get(location.path)
    if (!ranges) {
      const source = sources.get(location.path)
      try {
        ranges = source ? getFreeLayoutJSXRanges(source) : new Set()
      } catch {
        ranges = new Set()
      }
      jsxRanges.set(location.path, ranges)
    }
    return ranges.has(`${location.start}:${location.end}`)
  }

  function hasAuthoredParent(box: HTMLElement) {
    if (box === content) {
      return (
        !!rootElement &&
        canContainChildren(rootElement) &&
        hasSourceLocation(rootLocation)
      )
    }
    const node = byBox.get(box)
    return !!node && ownsLocation(node) && hasSourceLocation(node.location)
  }

  const deferred = new Set<HTMLElement>()
  const boxes = new Map<HTMLElement, Box>()
  const inCanvas = (element: HTMLElement) => {
    let bounds = boxes.get(element)
    if (!bounds) {
      bounds = measure(element, content)
      boxes.set(element, bounds)
    }
    return bounds
  }
  const getParentElement = (parent: HTMLElement) => {
    const source = getSourceNode(parent)
    return source?.nodeType === 1 ? (source as Element) : undefined
  }
  const describeParent = (parent: HTMLElement, currentFile?: string) => {
    const element = getParentElement(parent)
    if (!element) return brief(parent.dataset.zoneTitle) ?? '页面根容器'
    const location = readFreeLayoutLocation(element)
    const matching = location
      ? instances.get(sourceKey(location))?.filter(ownsLocation)
      : undefined
    const index = matching?.findIndex(instance => instance.box === parent)
    const name = sourceReference(element, parent, location, currentFile)
    return matching && matching.length > 1 && index !== undefined && index >= 0
      ? `${name}的第 ${index + 1} 个实例`
      : name
  }

  const requestedLists = new Set<Element>()
  function describeListChange(node: CapturedElement) {
    const list = node.element.parentElement!
    if (requestedLists.has(list)) return []
    requestedLists.add(list)
    const file = node.location?.path
    const listBox =
      byElement.get(list)?.box ?? (list === rootElement ? content : undefined)
    const ordinals = readFreeLayoutListOrdinals(list)
    const layout = list.ownerDocument.defaultView?.getComputedStyle(list)
    const direction = layout?.display.includes('flex') ? layout.flexDirection : ''
    const axis = direction.startsWith('row') ? 'x' : 'y'
    const reverse =
      axis === 'x'
        ? direction.endsWith('reverse') !== (layout?.direction === 'rtl')
        : direction === 'column-reverse'
    const size = axis === 'x' ? 'width' : 'height'
    const entries = Array.from(list.children).flatMap((element, index) => {
      const peer = byElement.get(element)
      if (!peer || !ordinals.has(element) || protectedBoxes?.has(peer.box)) return []
      deferred.add(peer.box)
      return [{
        label: elementLabel(element, peer.box),
        key: brief(
          element.getAttribute('data-row-key') ??
          element.getAttribute('data-key') ??
          element.id,
        ),
        point: listBox ? measure(peer.box, listBox) : inCanvas(peer.box),
        index,
        ordinal: list.localName === 'ol' ? ordinals.get(element) : undefined,
      }]
    })
    const final = [...entries].sort((a, b) => {
      const delta = a.point[axis] + a.point[size] / 2 - b.point[axis] - b.point[size] / 2
      return Math.abs(delta) <= 0.5 ? a.index - b.index : reverse ? -delta : delta
    })
    const reordered = final.some((entry, index) => entry !== entries[index])
    const details = final.map(({ label, key, point, index, ordinal }) =>
      `${label}（原第 ${index + 1} 项${key ? `，key=${JSON.stringify(key)}` : ''}${ordinal === undefined ? '' : `，保留原编号值 ${ordinal}`}；x=${roundFreeLayoutOffset(point.x)}px、y=${roundFreeLayoutOffset(point.y)}px）`,
    ).join(' → ')
    const parent = listBox
      ? describeParent(listBox, file)
      : sourceReference(list, node.parentBox, readFreeLayoutLocation(list), file)
    const placement = reordered
      ? '按下列顺序实际调整列表数据或 JSX 子项，不要只用 CSS 偏移模拟换序。先换序，再按需要补偿位置，让未移动项也留在给定位置。'
      : '列表顺序未变，保留现有数据和 JSX 顺序，仅调整移动项的位置。'
    const markers = list.localName === 'ol'
      ? '保留各项标出的原编号值；换序会改变默认编号时，用原生 li 的 value 保留编号（包括受影响的其他项），不改 start、reversed 或编号样式。'
      : '保留原圆点或自定义列表标记。'
    return [{
      file,
      text: [
        `在原${parent}内实现拖动后的列表顺序和位置。`,
        placement,
        `每项坐标相对${listBox ? '列表' : '画布'}左上角：${details}。`,
        `保留原 <${list.localName}> 与 <li>、list-style 和 ::marker，不要移出列表或用普通文字模拟标记。`,
        markers,
      ].join(''),
    }]
  }

  const changes = nodes.flatMap(node => {
    const key = node.location && sourceKey(node.location)
    const captured = key ? (instances.get(key) ?? []) : []
    const rendered = key ? (sourceInstances.get(key) ?? []) : []
    const matching = rendered.length >= captured.length
      ? rendered
      : captured.map(({ element }) => element)
    const dynamic = matching.length > 1
    // 所有共享源码的实例都不能参与本地补偿或兄弟节点重排。
    if (dynamic) deferred.add(node.box)
    if (protectedBoxes?.has(node.box)) return []
    if (!hasFreeLayoutMovement(node)) return []
    const listItem = isFreeLayoutListItem(node.element)
    if (listItem && dynamic) return describeListChange(node)

    const finalBox = inCanvas(node.box)
    const extracted = extractionDrops?.has(node.box)
    const drop = extractionDrops?.get(node.box)
    const reparent =
      !listItem &&
      (extracted
        ? !!drop
        : intersection(node.before, node.originalParentBounds) > 0 &&
          intersection(finalBox, inCanvas(node.parentBox)) === 0)
    if (!reparent && !dynamic) return []

    deferred.add(node.box)
    const stillInCanvas = intersection(finalBox, inCanvas(content)) > 0
    let target = hasAuthoredParent(node.parentBox) ? node.parentBox : undefined
    if (reparent && drop) {
      if (!hasAuthoredParent(drop.target)) return []
      if (drop.anchor) {
        const anchor = byBox.get(drop.anchor)
        if (!anchor || !ownsLocation(anchor) || !hasSourceLocation(anchor.location)) return []
      }
      target = drop.target
    } else if (reparent) {
      const candidate = nodes
        .filter(
          other =>
            other !== node &&
            !node.box.contains(other.box) &&
            other.box.dataset.zoneSelector === 'container' &&
            !!other.location &&
            canContainChildren(other.element),
        )
        .map(other => {
          const bounds = inCanvas(other.box)
          return {
            other,
            center: containsCenter(bounds, finalBox),
            overlap: intersection(finalBox, bounds),
            area: bounds.width * bounds.height,
          }
        })
        .filter(({ overlap }) => overlap > 0)
        .sort(
          (a, b) =>
            Number(b.center) - Number(a.center) ||
            (a.center
              ? a.area - b.area
              : b.overlap - a.overlap || a.area - b.area),
        )
        .find(({ other }) => hasAuthoredParent(other.box))
      target =
        candidate?.other.box ??
        (stillInCanvas && hasAuthoredParent(content) ? content : undefined)
    }

    const currentFile = node.location?.path
    const name = sourceReference(
      node.element,
      node.box,
      node.location,
      currentFile,
    )
    const originalParent = describeParent(node.parentBox, currentFile)
    const targetParent = target && describeParent(target, currentFile)
    const action = reparent
      ? targetParent
        ? `把${name}从${originalParent}移到${targetParent}内。`
        : `确认从${originalParent}拖出的${name}应放入哪个父级。`
      : `调整${originalParent}内的${name}。`
    const parentElement = target && getParentElement(target)
    const layout =
      parentElement &&
      parentElement.ownerDocument.defaultView?.getComputedStyle(parentElement)
    const nearby = nodes.filter(
      other =>
        other !== node &&
        other.parentBox === target &&
        !node.box.contains(other.box) &&
        ownsLocation(other) &&
        hasSourceLocation(other.location),
    )
    const anchor = reparent && drop?.anchor && byBox.get(drop.anchor)
    const placement = anchor && drop?.placement
      ? `放在${sourceReference(anchor.element, anchor.box, anchor.location, currentFile)}${drop.placement === 'before' ? '前' : '后'}。`
      : target && describePlacement(finalBox, nearby, inCanvas, layout)
    const point = target ? measure(node.box, target) : finalBox
    const xy = `x=${roundFreeLayoutOffset(point.x)}px、y=${roundFreeLayoutOffset(point.y)}px`
    const coordinates =
      dynamic && !reparent && target
        ? `最终渲染时，该元素边框盒的左上角相对原父级边框盒左上角必须为 ${xy}。前后关系和坐标都要满足；若换序后的自然位置与落点不符，只对当前实例补齐剩余偏移，不要直接把坐标当作 CSS 的 left/top。`
        : `参考落点相对${target ? '目标父级' : '画布'}左上角为 ${xy}。`
    const unresolved =
      !target &&
      (stillInCanvas
        ? '落点没有匹配到项目源码中的父级。'
        : '落点超出当前画布。')
    const context =
      reparent && layout?.display.includes('flex')
        ? '沿用目标容器的 flex 布局。'
        : reparent && layout?.display.includes('grid')
          ? '沿用目标容器的 grid 布局。'
          : ''
    const movedToNewParent =
      reparent && parentElement && parentElement !== node.element.parentElement
    const dialogForm =
      movedToNewParent && node.element.localName === 'button'
        ? node.element.closest('form[method="dialog" i]')
        : null
    const behavior =
      dialogForm && parentElement && !dialogForm.contains(parentElement)
        ? '如果这个按钮原先通过提交 method="dialog" 的表单关闭对话框，移动后仍须关闭同一个对话框；仅保留空表单不能维持原有行为。'
        : ''
    const cleanup = movedToNewParent
      ? '保留被移动元素的原有行为（包括表单关联）。若移动后源码中的原直接父级变空，仅在确认它不承担布局占位、语义或交互且没有其他引用时删除；不确定则保留。'
      : ''
    const instance = dynamic && describeInstance(node, matching)
    const scope = dynamic && !reparent
      ? '只在目标实例的调用处或对应数据项启用改动，不得修改对所有实例生效的共享位置、样式规则或默认值。可新增未传入时完全保持原行为的可选参数；如果无法唯一确定调用处，不要修改共享节点。'
      : ''
    return [
      {
        file: currentFile,
        text: [
          action,
          placement,
          unresolved,
          coordinates,
          context,
          instance,
          scope,
          behavior,
          cleanup,
        ]
          .filter(Boolean)
          .join(''),
      },
    ]
  })

  const firstFile = changes[0]?.file
  const sharedFile =
    firstFile && changes.every(change => change.file === firstFile)
      ? firstFile
      : undefined
  const instructions = changes.map(({ file, text }, index) => {
    const prefix = changes.length > 1 ? `${index + 1}. ` : ''
    const fileLead = file && !sharedFile ? `修改 \`${file}\`。` : ''
    return `${prefix}${fileLead}${text}`
  })
  return {
    deferred,
    prompt: changes.length
      ? [
          sharedFile ? `修改 \`${sharedFile}\`。` : undefined,
          instructions.join('\n'),
          '除非明确要求删除或隐藏，保留所有未选中元素、子元素（包括 children）和插槽内容的原有渲染条件、可见性、相对顺序、样式和交互。修改顺序或条件渲染后，逐个检查受影响的 JSX 分支：原本在对应条件下应渲染的元素和插槽内容仍须各渲染一次，不得遗漏、重复或额外隐藏。',
          '修改通用组件时，只允许在目标调用处或对应数据项启用改动；如需新增可选参数，未传入时必须保持原有的内容、顺序、可见性、样式和交互。',
        ]
          .filter(Boolean)
          .join('\n\n')
      : undefined,
  }
}
