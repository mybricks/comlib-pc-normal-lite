import changeOrder from './changeOrder'
import updateText from './updateText'
import runDelete from './delete'
import type { Context } from '../../context/next'
import globalContext from '../../global-context'
import { undoRedoManager } from '../undoRedo'
import { getChangedFileNames } from '../visualEditSession'
import commitFreeEdit, { applyFreeEditSession } from './freeEdit'
import insert from './insert'
import duplicate from './duplicate'
import wireframe from './wireframe.md'
import { buildElementWireframeDescAiRequest } from './elementChip'
import attribute from './attribute'

export interface SegmentContextProps {
  context: Pick<Context, 'component' | 'updateFile'>
}

export interface SetSegmentProps {
  context: SegmentContextProps['context'] & Pick<Context, 'visualEditSession'>
}

export default function ({ context }: SetSegmentProps) {
  return {
    '@updateSegment'(ctx: any, type: string, options: any) {
      console.log('@updateSegment', type, options)
      if (type === 'cutTo') {
        return changeOrder(options, { context })
      } else if (type === 'updateText') {
        return updateText(options, { context })
      } else if (type === 'delete') {
        return runDelete(options, { context })
      } else if (type === 'insert') {
        return insert(options, { context })
      } else if (type === 'duplicate') {
        return duplicate(options, { context })
      } else if (type === 'setAttribute' || type === 'removeAttribute') {
        return attribute(type, options, { context })
      }
    },
    async '@commitUserActions'(_context, update) {
      console.log('@commitUserActions:update', update, typeof update)

      if (globalContext.connectToAIRef.disabledHandler?.isDisabled()) {
        console.log('当前没有编辑权限，请在右上角上锁后编辑')
        // 取消用户操作
        // undoRedoManager.cancelBranch()
        globalContext.connectToAIRef.disabledHandler.message('当前没有编辑权限，请在右上角上锁后编辑')
        // 不取消用户操作
        return false
      }

      if (update?.mode === 'freeEdit') {
        try {
          // 引擎只传 mode；源码变更由当前自由画布在提交时采集。
          const submission = update.freeEditChanges
            ? commitFreeEdit(context, update.freeEditChanges)
            : applyFreeEditSession(context)
          if (!submission) throw new Error('找不到当前自由编辑画布，请重新进入后再提交')
          await submission
          return true
        } catch (error) {
          globalContext.connectToAIRef.disabledHandler?.message(
            error instanceof Error ? error.message : '提交自由编辑失败',
          )
          return false
        }
      }

      if (update) {
        console.log('@commitUserActions:update', update)
        // console.log('aiRequests', aiRequests)
        /**
         * desc: Array<{ index: number, oriDom: dom, content: string }>;
         * image: string; base 64
         */


        const { image, labelDesc } = update

        const aiRequests: any = []
        labelDesc.forEach((desc) => {
          aiRequests.push(buildElementWireframeDescAiRequest({
            ele: desc.oriDom,
            content: desc.content,
            index: desc.index
          }))
        })
        const message = aiRequests.map((request) => request.message).join('\n')
        const chips = aiRequests.flatMap((request) => request.chips)

        console.log("aiRequests", aiRequests)
        console.log("message", message)
        console.log("chips", chips)

        // return

        globalContext.sendToAgent({
          // message: message + '\n所有操作都要结合截图进行分析',
          message: wireframe + (aiRequests.length ? 
          '#脚注\n' + message : ''),
          meta: {
            chips
          },
          attachments: [
            {
              type: "image",
              content: update.image,
              title: '截图'
            }
          ],
          aiRole: 'fast',
          extra: {
            from: '@commitUserActions'
          }
        })
        undoRedoManager.completeBranch()
        return true
      }

      // 提交用户操作
      const aiRequests = undoRedoManager.getBranchAIRequests()
      const message = aiRequests.map((request) => request.message).join('\n')
      const chips = aiRequests.flatMap((request) => request.chips)
      const beforeFiles = undoRedoManager.getBranchInitialFiles()
      const styleOverlays = undoRedoManager.getBranchStyleOverlays()

      if (!beforeFiles) {
        undoRedoManager.completeBranch()
        return true
      }

      if (message) {

        if (!globalContext.canSendToAgent) {
          undoRedoManager.completeBranch()
          return true
        }
        const files = getChangedFileNames(beforeFiles, context.visualEditSession.getCurrentFileSnapshot())
        await globalContext.syncManualFilesToRemoteFs(
          files,
          context.component?.params?.data?.files ?? [],
          beforeFiles,
        )

        // afterTurn 会消费这份快照，并把整个可视化分支压入主栈。
        context.visualEditSession.setPendingVisualAICommit(globalContext.agentId, beforeFiles, styleOverlays)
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

      const command = context.visualEditSession.createVisualEditMainCommand(beforeFiles, context.visualEditSession.getCurrentFileSnapshot(), 'manual', '', styleOverlays)
      if (command) {
        command.execute()
        undoRedoManager.record(command)
      }
      undoRedoManager.clearBranch()
      undoRedoManager.completeBranch()
      return true
    },
    '@cancelUserActions'(...args) {
      console.log('@cancelUserActions', args)
      // 取消用户操作
      undoRedoManager.cancelBranch()
      return true
    }
  }
}
