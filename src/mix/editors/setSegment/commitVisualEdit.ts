import type { Context } from '../../context/next'
import globalContext from '../../global-context'
import { undoRedoManager, type BranchAIRequest, type FileSnapshot } from '../undoRedo'
import { getChangedFileNames } from '../visualEditSession'

export type VisualCommitContext = Pick<Context, 'component' | 'visualEditSession'>

/** 把普通编辑或自由编辑产生的分支合入主栈；需要 AI 时仍由 afterTurn 完成合并。 */
export default async function commitVisualEdit(context: VisualCommitContext, options?: {
  beforeFiles: FileSnapshot[]
  request?: BranchAIRequest
  assertCanEdit: () => void
}) {
  const beforeFiles = undoRedoManager.getBranchInitialFiles() ?? options?.beforeFiles
  if (!beforeFiles) {
    undoRedoManager.completeBranch()
    return false
  }

  const aiRequests = undoRedoManager.getBranchAIRequests()
  if (options?.request) aiRequests.push(options.request)
  const message = aiRequests.map(request => request.message).join('\n')
  const styleOverlays = undoRedoManager.getBranchStyleOverlays()
  const afterFiles = context.visualEditSession.getCurrentFileSnapshot()

  if (message) {
    if (!globalContext.canSendToAgent) {
      if (options) throw new Error('AI 编辑暂不可用，请稍后重试')
      undoRedoManager.completeBranch()
      return false
    }
    const files = getChangedFileNames(beforeFiles, afterFiles)
    const synced = await globalContext.syncManualFilesToRemoteFs(
      files,
      context.component?.params?.data?.files ?? [],
      beforeFiles,
    )
    if (!synced) throw new Error('源码已变更，请重新进入编辑后再提交')
    options?.assertCanEdit()
    context.visualEditSession.setPendingVisualAICommit(globalContext.agentId, beforeFiles, styleOverlays)
    try {
      await globalContext.sendToAgent({
        message,
        meta: { chips: aiRequests.flatMap(request => request.chips) },
        aiRole: 'fast',
        extra: { from: '@commitUserActions' },
      })
    } catch (error) {
      context.visualEditSession.takePendingVisualAICommit(globalContext.agentId)
      throw error
    }
    undoRedoManager.completeBranch()
    return true
  }

  options?.assertCanEdit()
  const command = context.visualEditSession.createVisualEditMainCommand(beforeFiles, afterFiles, 'manual', '', styleOverlays)
  if (command) undoRedoManager.execute(command)
  undoRedoManager.clearBranch()
  return false
}
