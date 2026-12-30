import type { CreateMyBricksProps } from '../type'
import { getDefaultDebugEnv } from '../../../../../mix/debug-env'

export default function togglePageDebug(
  { context, data }: CreateMyBricksProps,
  config: typeof import('../../../../../mix/context/config').default,
  canvas: HTMLElement | null,
  debugging: boolean,
  pageIndex: string,
  canvasTitle: string,
) {
  const component = context.component
  if (!component) return

  if (debugging) {
    component.events.emit('debugTarget', undefined)
    config.getOnDebug()(false)
    return
  }

  const page = canvas
  const canvasWrapper = page?.parentElement
  if (!page || !canvasWrapper) return

  // 调试态的 RuntimeRoute 与设计态画布共用布局父容器。
  let root = canvasWrapper.parentElement
  while (root && window.getComputedStyle(root).display === 'contents') {
    root = root.parentElement
  }
  if (!root) return

  const rootRect = root.getBoundingClientRect()
  const wrapperRect = canvasWrapper.getBoundingClientRect()
  const rootStyle = window.getComputedStyle(root)
  const scale = root.offsetWidth ? rootRect.width / root.offsetWidth || 1 : 1
  const paddingLeft = parseFloat(rootStyle.paddingLeft) || 0
  const paddingRight = parseFloat(rootStyle.paddingRight) || 0
  const paddingTop = parseFloat(rootStyle.paddingTop) || 0
  const borderLeft = parseFloat(rootStyle.borderLeftWidth) || 0
  const borderTop = parseFloat(rootStyle.borderTopWidth) || 0
  const left = (wrapperRect.left - rootRect.left) / scale - borderLeft - paddingLeft + root.scrollLeft
  const top = (wrapperRect.top - rootRect.top) / scale - borderTop - paddingTop + root.scrollTop

  data._activeDebugEnv = getDefaultDebugEnv(data, config)
  config.getOnDebug()(true)
  component.events.emit('debugTarget', {
    type: 'page',
    pageIndex,
    title: canvasTitle,
    filename: page.getAttribute('data-zone-filename'),
    showType: page.getAttribute('data-zone-show-type'),
    style: { width: page.offsetWidth },
    rootStyle: {
      width: Math.max(root.clientWidth - paddingLeft - paddingRight, left + canvasWrapper.offsetWidth),
      height: 'fit-content',
      paddingLeft: left,
      paddingTop: top,
    },
  })
}
