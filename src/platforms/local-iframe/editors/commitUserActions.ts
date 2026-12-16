import globalContext from '../../../mix/global-context'
import { undoRedoManager } from '../../../mix/editors/undoRedo'
import { buildElementWireframeDescAiRequest } from '../../../mix/editors/setSegment/elementChip'
import wireframe from '../../../mix/editors/setSegment/wireframe.md'

interface WireframeUpdate {
  image: string
  labelDesc: Array<{ index: number; oriDom: Element; content: string }>
}

export default function (props, update?: WireframeUpdate) {
  if (update) {
    const aiRequests = update.labelDesc.map(({ oriDom, content, index }) =>
      buildElementWireframeDescAiRequest({ ele: oriDom, content, index }),
    )
    globalContext.sendToAgent({
      message: wireframe + (aiRequests.length ? '#脚注\n' + aiRequests.map(request => request.message).join('\n') : ''),
      meta: { chips: aiRequests.flatMap(request => request.chips) },
      attachments: [{ type: 'image', content: update.image, title: '截图' }],
      aiRole: 'fast',
      extra: { from: '@commitUserActions' },
    })
    undoRedoManager.completeBranch()
    return true
  }

  // 提交用户操作
  const aiRequests = undoRedoManager.getBranchAIRequests()
  console.log('commitUserActions', aiRequests)
  const message = aiRequests.map((request) => request.message).join('\n')
  const chips = aiRequests.flatMap((request) => request.chips)

  console.log('commitUserActions', {message, chips})

  if (message) {
    globalContext.sendToAgent({
      message,
      meta: {
        chips
      },
      aiRole: 'fast',
      extra: {
        from: '@commitUserActions'
      }
    })

    undoRedoManager.completeBranch()
    return true
  }

  undoRedoManager.clearBranch()
  undoRedoManager.completeBranch()
  return true
}
