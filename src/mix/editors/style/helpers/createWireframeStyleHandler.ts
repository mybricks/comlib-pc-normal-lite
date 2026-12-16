import type { StyleContextProps } from '../context'
import { debounce } from '../../../../helpers/debounce'
import { convertCamelToHyphen } from '../../../../utils/string'
import { undoRedoManager } from '../../undoRedo'
import { randomUUID } from '../../../utils/uuid'
import { getElementLabel } from '../../setSegment/elementChip'

type StyleValues = Record<string, string | number | null | undefined>

/** Wireframe edits only change inline styles; they never patch source files or enqueue AI requests. */
export default function createWireframeStyleHandler(
  getEle: (ctx: any, params: any) => HTMLElement | undefined,
  getStyle: (ctx: any, params: any) => StyleValues | undefined,
  { context }: StyleContextProps,
) {
  let edit: { ele: HTMLElement; initialCssText: string } | null = null
  let pendingImplicitFinish = false

  const commit = () => {
    const current = edit
    edit = null
    if (!current) return
    const { ele, initialCssText } = current
    const nextCssText = ele.style.cssText
    if (nextCssText === initialCssText) return

    const actionId = randomUUID()
    const title = `调整 ${getElementLabel(ele, '节点1')} 样式`
    // Preserve declaration order, shorthand properties and !important on undo/redo.
    undoRedoManager.executeBranch({
      execute() {
        ele.style.cssText = nextCssText
        context.component!.actions.addUserAction({
          id: actionId, type: 'update-style', title, refElement: ele,
        })
      },
      undo() {
        ele.style.cssText = initialCssText
        context.component!.actions.removeUserAction(actionId)
      },
    })
  }

  const finishImplicit = debounce(() => {
    if (!pendingImplicitFinish) return
    pendingImplicitFinish = false
    commit()
  }, 500)

  return (ctx: any, params: any) => {
    const { state } = params
    const implicit = state === undefined || state === null || state === ''
    if (!implicit && !['start', 'ing', 'moving', 'finish'].includes(state)) return
    const target = getEle(ctx, params)
    if (!target) return

    // Finish the previous target before taking the next target's snapshot.
    if (edit && edit.ele !== target) commit()
    pendingImplicitFinish = false
    if (state === 'start' || !edit) {
      edit = { ele: target, initialCssText: target.style.cssText }
    }
    // Keep the existing contract: start snapshots only; subsequent events apply values.
    if (state === 'start') return

    Object.entries(getStyle(ctx, params) ?? {}).forEach(([key, value]) => {
      if (value === undefined) return
      const property = convertCamelToHyphen(key)
      const raw = value === null ? '' : typeof value === 'number' ? `${value}px` : value
      const important = /!important\s*$/i.test(raw.trim())
      const next = important ? raw.replace(/\s*!important\s*$/i, '').trimEnd() : raw
      target.style.setProperty(property, next, important ? 'important' : target.style.getPropertyPriority(property))
    })

    if (state === 'finish') commit()
    else if (implicit) {
      pendingImplicitFinish = true
      finishImplicit()
    }
  }
}
