import type { FreeEditChanges } from '../setSegment/freeEdit'
import type { FileSnapshot } from '../undoRedo'
import { readFreeLayoutStyle } from './freeLayoutOffsets'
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
  const measure = () => {
    const root = content.getBoundingClientRect()
    const scaleX =
      content.offsetWidth && root.width ? root.width / content.offsetWidth : 1
    const scaleY =
      content.offsetHeight && root.height
        ? root.height / content.offsetHeight
        : 1
    const origins = new Map<Element, DOMRect>()
    return (box: HTMLElement, parent: HTMLElement) => {
      const rect = box.getBoundingClientRect()
      let origin = origins.get(parent)
      if (!origin) {
        origin = parent.getBoundingClientRect()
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
        },
      ]
    })
  }

  let baseline = snapshot()
  let disposed = false
  const observer = new MutationObserver(() => {
    if (!content.isConnected) {
      onDetach()
    } else if (baseline.every(({ box }) => !content.contains(box))) {
      // iframe load 可替换整棵编辑树。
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
    const bounds = measure()
    const byFile = new Map<string, FreeLayoutPosition[]>()
    let skipped = 0
    const nodes = baseline
      .filter(
        ({ box, parentBox }) =>
          content.contains(box) && content.contains(parentBox),
      )
      .map(node => ({ ...node, after: bounds(node.box, node.parentBox) }))
    const { deferred, prompt } = prepareFreeLayoutPrompts(
      content,
      nodes,
      bounds,
      getSourceNode,
      originalFiles,
    )
    nodes.forEach(({ box, element, location, parentBox, before, after }) => {
      if (deferred.has(box)) return
      const moved = hasFreeLayoutMovement({ before, after })
      if (!location) {
        if (moved) skipped++
        return
      }
      const positions = byFile.get(location.path) ?? []
      const css = element.ownerDocument.defaultView?.getComputedStyle(element)
      positions.push({
        ...location,
        before,
        after,
        parent: parentBox,
        transform: css?.transform ?? '',
        style: css && readFreeLayoutStyle(element, css),
      })
      byFile.set(location.path, positions)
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
    positionsAtExit.byFile.forEach((positions, path) => {
      if (!positions.some(hasFreeLayoutMovement)) return
      const file = originalFiles.find(item => item.path === path)
      if (!file) throw new Error(`找不到源码 ${path}，请重新进入自由编辑`)
      const result = rewriteFreeLayoutSource(file.content, positions)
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
      editorRoot.removeEventListener('click', captureBeforeExit, true)
    },
  }
}
