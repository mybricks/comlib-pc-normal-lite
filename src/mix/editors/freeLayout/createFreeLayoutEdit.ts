import type { FreeEditChanges } from '../setSegment/freeEdit'
import type { FileSnapshot } from '../undoRedo'
import {
  getExternalAbsoluteDescendants,
  readFreeLayoutStyle,
} from './freeLayoutOffsets'
import { createFreeLayoutExtraction } from './freeLayoutExtraction'
import { readFreeLayoutListOrdinals } from './freeLayoutList'
import {
  prepareFreeLayoutPrompts,
  readFreeLayoutLocation,
} from './freeLayoutPrompts'
import type { renderUIDesignPage } from './renderUIDesignPage'
import {
  hasFreeLayoutMovement,
  rewriteFreeLayoutSource,
  type FreeLayoutPosition,
} from './rewriteFreeLayoutSource'

type RenderedPage = ReturnType<typeof renderUIDesignPage>

export function createFreeLayoutEdit(
  { content, getSourceNode }: RenderedPage,
  originalFiles: FileSnapshot[],
  onDetach: () => void,
) {
  let extraction: ReturnType<typeof createFreeLayoutExtraction>
  const measure = () => {
    const root = content.getBoundingClientRect()
    const scaleX =
      content.offsetWidth && root.width ? root.width / content.offsetWidth : 1
    const scaleY =
      content.offsetHeight && root.height
        ? root.height / content.offsetHeight
        : 1
    const origins = new Map<Element, DOMRect>()
    const ratio = { x: scaleX, y: scaleY }
    const readRect = (box: HTMLElement) =>
      extraction?.rectOf(box, ratio) ?? box.getBoundingClientRect()
    return (box: HTMLElement, parent: HTMLElement) => {
      const rect = readRect(box)
      let origin = origins.get(parent)
      if (!origin) {
        origin = readRect(parent)
        origins.set(parent, origin)
      }
      return {
        x: (rect.left - origin.left) / scaleX,
        y: (rect.top - origin.top) / scaleY,
        width: rect.width / scaleX,
        height: rect.height / scaleY,
      }
    }
  }

  const snapshot = () => {
    const bounds = measure()
    return Array.from(
      content.querySelectorAll<HTMLElement>('[data-zone-selector][data-loc]'),
    ).flatMap(box => {
      const source = getSourceNode(box)
      const parentBox = box.parentElement
      if (source?.nodeType !== 1 || !parentBox) return []
      const element = source as Element
      return [
        {
          box,
          element,
          location: readFreeLayoutLocation(element),
          parentBox,
          originalParentBounds: bounds(parentBox, parentBox),
          before: bounds(box, parentBox),
          beforeInCanvas: bounds(box, content),
        },
      ]
    })
  }

  let baseline = snapshot()
  const source = getSourceNode(content)
  // iframe 可能独立导航及替换整棵编辑树，仅在同文档画布提取。
  if (
    source?.ownerDocument === content.ownerDocument &&
    source.nodeName !== 'IFRAME'
  ) {
    try {
      extraction = createFreeLayoutExtraction(content, getSourceNode)
    } catch (error) {
      console.warn('[freeLayout] 跳过包装层提取', error)
    }
  }
  let disposed = false
  const observer = new MutationObserver(() => {
    if (!content.isConnected) {
      onDetach()
    } else if (baseline.every(({ box }) => !content.contains(box))) {
      // iframe load 可替换整棵编辑树。
      extraction?.dispose()
      extraction = undefined
      baseline = snapshot()
    }
  })
  for (
    let element: HTMLElement | null = content;
    element;
    element = element.parentElement
  ) {
    observer.observe(element, { childList: true })
  }

  function capturePositions() {
    return extraction
      ? extraction.withMeasurement(readPositions)
      : readPositions()
  }

  function readPositions() {
    const bounds = measure()
    const byFile = new Map<string, {
      positions: FreeLayoutPosition[]
      protectedMoves: FreeLayoutPosition[][]
    }>()
    const filePositions = (path: string) => {
      let entry = byFile.get(path)
      if (!entry) {
        entry = { positions: [], protectedMoves: [] }
        byFile.set(path, entry)
      }
      return entry
    }
    let skipped = 0
    const nodes = baseline
      .filter(({ box, parentBox }) => content.contains(box) && content.contains(parentBox))
      .map(node => ({ ...node, after: bounds(node.box, node.parentBox) }))
    const byElement = new Map(nodes.map(node => [node.element, node]))
    type CapturedNode = (typeof nodes)[number]
    const listOrdinals = new Map<Element, Map<Element, number>>()
    function toPosition({
      element,
      location,
      parentBox,
      before,
      after,
    }: CapturedNode) {
      if (!location) return
      const css = element.ownerDocument.defaultView?.getComputedStyle(element)
      let listOrdinal: FreeLayoutPosition['listOrdinal']
      const list = element.parentElement
      if (list?.localName === 'ol' && element.localName === 'li') {
        let ordinals = listOrdinals.get(list)
        if (!ordinals) {
          ordinals = readFreeLayoutListOrdinals(list)
          listOrdinals.set(list, ordinals)
        }
        const value = ordinals.get(element)
        if (value !== undefined) {
          listOrdinal = { value, explicit: element.hasAttribute('value'), size: ordinals.size }
        }
      }
      return {
        ...location,
        before,
        after,
        parent: parentBox,
        listOrdinal,
        transform: css?.transform ?? '',
        style: css && readFreeLayoutStyle(element, css),
      }
    }

    const protectedBoxes = new Set<HTMLElement>()
    const sharedBoxes = new Set<HTMLElement>()
    const protectedGroups = nodes.flatMap(node => {
      if (!hasFreeLayoutMovement(node)) return []
      const css = node.element.ownerDocument.defaultView?.getComputedStyle(node.element)
      if (css?.position !== 'static') return []
      const descendants = getExternalAbsoluteDescendants(node.element)
      if (!descendants.length) return []

      const boxes = [node.box]
      const members: FreeLayoutPosition[] = []
      const parent = toPosition(node)
      const path = node.location?.path
      let safe = !!parent && node.box.parentElement === node.parentBox
      if (parent) members.push(parent)
      descendants.forEach(({ child, anchor }) => {
        const captured = byElement.get(child)
        if (!captured || !anchor) {
          safe = false
          return
        }
        boxes.push(captured.box)
        if (captured.box.parentElement !== captured.parentBox) {
          safe = false
          return
        }
        // 定位祖先可能没被画成独立图层，取第一个可测量的祖先来消除其整体位移。
        let anchorNode = byElement.get(anchor)
        for (
          let ancestor = anchor.parentElement;
          ancestor && !anchorNode;
          ancestor = ancestor.parentElement
        ) {
          anchorNode = byElement.get(ancestor)
        }
        // 定位基准本身也被独立编辑时，不让这个分支依赖另一笔写回是否成功。
        if (anchorNode && hasFreeLayoutMovement(anchorNode)) {
          safe = false
          return
        }
        const before = {
          ...captured.beforeInCanvas,
          x: captured.beforeInCanvas.x - (anchorNode?.beforeInCanvas.x ?? 0),
          y: captured.beforeInCanvas.y - (anchorNode?.beforeInCanvas.y ?? 0),
        }
        const after = bounds(captured.box, anchorNode?.box ?? content)
        if (!hasFreeLayoutMovement({ before, after })) return
        const member = toPosition({ ...captured, before, after })
        if (!member || captured.location?.path !== path) {
          safe = false
          return
        }
        members.push(member)
      })
      boxes.forEach(box => {
        if (protectedBoxes.has(box)) sharedBoxes.add(box)
        protectedBoxes.add(box)
      })
      return [{ boxes, members, path, safe }]
    })
    const { deferred, prompt } = prepareFreeLayoutPrompts(
      content,
      nodes,
      bounds,
      getSourceNode,
      originalFiles,
      protectedBoxes,
      extraction?.getDrops(),
    )
    protectedGroups.forEach(({ boxes, members, path, safe }) => {
      if (
        !path ||
        !safe ||
        boxes.some(box => sharedBoxes.has(box) || deferred.has(box))
      ) {
        skipped++
        return
      }
      filePositions(path).protectedMoves.push(members)
    })
    nodes.forEach(node => {
      if (deferred.has(node.box) || protectedBoxes.has(node.box)) return
      if (!node.location) {
        if (hasFreeLayoutMovement(node)) skipped++
        return
      }
      const position = toPosition(node)
      if (position) filePositions(node.location.path).positions.push(position)
    })
    return { byFile, skipped, prompt }
  }

  let exitPositions: ReturnType<typeof capturePositions> | undefined
  const editorRoot = content.getRootNode()
  function captureBeforeExit(event: Event) {
    const isExit = event
      .composedPath()
      .some(
        node =>
          node instanceof Element &&
          node.matches(
            'button[aria-pressed="true"][data-mybricks-tip="退出UI设计"]',
          ),
      )
    if (isExit && content.isConnected && content.getClientRects().length) {
      // 原生退出确认会先撤销画布拖动，再调用 dispose。
      exitPositions = capturePositions()
    }
  }
  editorRoot.addEventListener('click', captureBeforeExit, true)

  function collectChanges(): FreeEditChanges {
    if (disposed || !content.isConnected) throw new Error('当前自由编辑已结束')
    if (!exitPositions && !content.getClientRects().length)
      throw new Error('自由编辑画布不可见，无法读取最终位置')

    const positionsAtExit = exitPositions ?? capturePositions()
    let { skipped } = positionsAtExit
    const changed: FreeEditChanges['changed'] = []
    positionsAtExit.byFile.forEach(({ positions, protectedMoves }, path) => {
      if (!protectedMoves.length && !positions.some(hasFreeLayoutMovement)) return
      const file = originalFiles.find(item => item.path === path)
      if (!file) throw new Error(`找不到源码 ${path}，请重新进入自由编辑`)
      const result = rewriteFreeLayoutSource(file.content, positions, protectedMoves)
      skipped += result.skipped
      if (result.source !== file.content) {
        changed.push({
          path,
          previousContent: file.content,
          content: result.source,
        })
      }
    })
    return { changed, skipped, prompt: positionsAtExit.prompt }
  }

  return {
    collectChanges,
    dispose() {
      disposed = true
      observer.disconnect()
      extraction?.dispose()
      editorRoot.removeEventListener('click', captureBeforeExit, true)
    },
  }
}
