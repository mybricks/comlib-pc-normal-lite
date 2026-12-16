import { randomUUID } from '../../utils/uuid'
import { undoRedoManager } from '../undoRedo'
import type { SegmentContextProps } from './index'
import { getElementLabel } from './elementChip'

interface Options {
  targetEle: HTMLElement
  value?: string
  attribute: string
}

export default function (type: 'setAttribute' | 'removeAttribute', options: Options, { context }: SegmentContextProps) {
  const { targetEle, value, attribute } = options
  const previousValue = targetEle.getAttribute(attribute)

  const actionId = randomUUID()
  const targetLabel = getElementLabel(targetEle, '节点')

  undoRedoManager.executeBranch({
    execute() {
      let title = ''
      if (type === 'setAttribute') {
        title = '更新' + targetLabel + '描述'
        targetEle.setAttribute(attribute, value ?? '')
      } else {
        title = '删除' + targetLabel + '描述'
        targetEle.removeAttribute(attribute)
      }
      context.component!.actions.addUserAction({
        id: actionId,
        type: 'insert',
        title,
        refElement: targetEle,
      })
    },
    undo() {
      if (previousValue === null) {
        targetEle.removeAttribute(attribute)
      } else {
        targetEle.setAttribute(attribute, previousValue)
      }
      context.component!.actions.removeUserAction(actionId)
    },
  })

  return { type: 'success', actionId, refElement: targetEle }
}
