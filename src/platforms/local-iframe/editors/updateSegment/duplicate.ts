import type { SegmentContextProps } from '../../../../mix/editors/setSegment'
import { undoRedoManager } from '../../../../mix/editors/undoRedo'
import { randomUUID } from '../../../../mix/utils/uuid'
import { buildElementDuplicateAiRequest } from '../../../../mix/editors/setSegment/elementChip'
import { formatDisplayClassName } from '../../../../utils/string'

import sharedDuplicate from '../../../../mix/editors/setSegment/duplicate'

interface Props {
  fromEle: HTMLElement
  mode?: 'wireframe'
  parentEle?: HTMLElement
}

function buildLabel(ele: HTMLElement) {
  const rawClassNames = Array.from(ele.classList).filter(Boolean)
  const lastClassName = rawClassNames[rawClassNames.length - 1] ?? ''
  const labelTarget = lastClassName ? formatDisplayClassName(lastClassName) : ele.tagName.toLowerCase()
  return `复制 ${labelTarget}`
}

export default function (options: Props, { context }: SegmentContextProps) {
  if (options.mode === 'wireframe') return sharedDuplicate(options, { context })
  const { fromEle } = options
  if (!fromEle?.parentNode) {
    return {
      type: 'success',
    }
  }

  const clone = fromEle.cloneNode(true) as HTMLElement
  const actionId = randomUUID()
  const label = buildLabel(fromEle)

  undoRedoManager.executeBranch({
    aiRequest: buildElementDuplicateAiRequest({ ele: fromEle }),
    execute() {
      if (!fromEle.parentNode) return
      fromEle.parentNode.insertBefore(clone, fromEle.nextSibling)
      context.component?.actions.addUserAction({
        id: actionId,
        type: 'duplicate',
        title: label,
        refElement: clone,
      })
    },
    undo() {
      clone.remove()
      context.component?.actions.removeUserAction(actionId)
    },
  })

  return {
    type: 'success',
  }
}
