import { roundFreeLayoutOffset } from './freeLayoutOffsets'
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

function describeInstance(node: CapturedElement, matching: CapturedElement[]) {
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
  const ordinal = matching.indexOf(node) + 1
  const reference =
    text && elementLabel(node.element, node.box) !== `「${text.slice(0, 36)}」`
      ? `（文本「${text.slice(0, 36)}」）`
      : ''
  return `这是同源渲染的第 ${ordinal} 个可见实例${reference}，请识别对应的数据项，只调整这一项。`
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

  const sources = new Map(files.map(file => [file.path, file.content]))
  const jsxRanges = new Map<string, Set<string>>()
  const rootSource = getSourceNode(content)
  const rootElement =
    rootSource?.nodeType === 1 ? (rootSource as Element) : undefined
  const rootLocation = rootElement && readFreeLayoutLocation(rootElement)
  const byBox = new Map(nodes.map(node => [node.box, node]))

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

  const changes = nodes.flatMap(node => {
    const matching = node.location
      ? instances.get(sourceKey(node.location))
      : undefined
    const dynamic = !!matching && matching.length > 1
    // 所有共享源码的实例都不能参与本地补偿或兄弟节点重排。
    if (dynamic) deferred.add(node.box)
    if (protectedBoxes?.has(node.box)) return []
    if (!hasFreeLayoutMovement(node)) return []

    const finalBox = inCanvas(node.box)
    const reparent =
      intersection(node.before, node.originalParentBounds) > 0 &&
      intersection(finalBox, inCanvas(node.parentBox)) === 0
    if (!reparent && !dynamic) return []

    deferred.add(node.box)
    const stillInCanvas = intersection(finalBox, inCanvas(content)) > 0
    let target = hasAuthoredParent(node.parentBox) ? node.parentBox : undefined
    if (reparent) {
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
    const placement =
      target && describePlacement(finalBox, nearby, inCanvas, layout)
    const point = target ? measure(node.box, target) : finalBox
    const coordinates = `参考落点相对${target ? '目标父级' : '画布'}左上角为 x=${roundFreeLayoutOffset(point.x)}px、y=${roundFreeLayoutOffset(point.y)}px。`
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
    const instance = dynamic && describeInstance(node, matching)
    return [
      {
        file: currentFile,
        text: [action, placement, unresolved, coordinates, context, instance]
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
          '保留其它元素的顺序、样式和交互。',
        ]
          .filter(Boolean)
          .join('\n\n')
      : undefined,
  }
}
