import changeOrder from './changeOrder'
import updateText from './updateText'
import runDelete from './delete'
import context from '../../context'
import globalContext from '../../global-context'
import { undoRedoManager } from '../undoRedo'
import {
  createVisualEditMainCommand,
  getCurrentFileSnapshot,
  setPendingVisualAICommit,
  getChangedFileNames
} from '../visualEditCommit'
import insert from './insert'
import duplicate from './duplicate'
import wireframe from './wireframe.md'
console.log('wireframe', wireframe)
import { buildElementWireframeDescAiRequest } from './elementChip'
import attribute from './attribute'

export default function () {
  return {
    '@updateSegment'(ctx: any, type: string, options: any) {
      console.log('@updateSegment', type, options)
      if (type === 'cutTo') {
        return changeOrder(options)
      } else if (type === 'updateText') {
        return updateText(options)
      } else if (type === 'delete') {
        return runDelete(options)
      } else if (type === 'insert') {
        return insert(options)
      } else if (type === 'duplicate') {
        return duplicate(options)
      } else if (type === 'setAttribute' || type === 'removeAttribute') {
        return attribute(type, options)
      }
    },
    async '@commitUserActions'(_context, update) {
      // console.log('@commitUserActions:update', update, typeof update)

      if (globalContext.connectToAIRef.disabledHandler?.isDisabled()) {
        // 取消用户操作
        // undoRedoManager.cancelBranch()
        globalContext.connectToAIRef.disabledHandler.message('当前没有编辑权限，请在右上角上锁后编辑')
        // 不取消用户操作
        return false
      }

      if (update) {
        console.log('@commitUserActions:update', update)
        // console.log('aiRequests', aiRequests)
        /**
         * desc: Array<{ index: number, oriDom: dom, content: string }>;
         * image: string; base 64
         */
        const componentId = context.component!.params.id
        const sendToAgent = window._sandbox_?.helpers?.sendToAgent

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

        sendToAgent(componentId, {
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
        const componentId = context.component!.params.id
        const sendToAgent = window._sandbox_?.helpers?.sendToAgent
        if (!sendToAgent) {
          undoRedoManager.completeBranch()
          return true
        }
        const files = getChangedFileNames(beforeFiles, getCurrentFileSnapshot())
        await globalContext.syncManualFilesToRemoteFs(
          files,
          context.component?.params?.data?.files ?? [],
          beforeFiles,
        )

        // afterTurn 会消费这份快照，并把整个可视化分支压入主栈。
        setPendingVisualAICommit(componentId, beforeFiles, styleOverlays)
        sendToAgent(componentId, {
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

      const command = createVisualEditMainCommand(beforeFiles, getCurrentFileSnapshot(), 'manual', '', styleOverlays)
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
