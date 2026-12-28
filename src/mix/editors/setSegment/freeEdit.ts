import type { Context } from '../../context/next'
import globalContext from '../../global-context'
import { isVibing, undoRedoManager } from '../undoRedo'
import commitVisualEdit, { type VisualCommitContext } from './commitVisualEdit'

export interface FreeEditChanges {
  changed: Array<{ path: string; previousContent: string; content: string }>
  skipped: number
  prompt?: string
}

type FreeEditContext = VisualCommitContext & Pick<Context, 'updateFile'>
const pending = new WeakSet<FreeEditContext>()
const sessions = new WeakMap<FreeEditContext, {
  content: HTMLElement
  component: FreeEditContext['component']
  apply: () => Promise<void>
}>()
const normalizePath = (path: string) => path.replace(/^\.?\//, '')

export function registerFreeEditSession(
  context: FreeEditContext,
  content: HTMLElement,
  apply: () => Promise<void>,
) {
  const session = { content, component: context.component, apply }
  sessions.set(context, session)
  return () => {
    if (sessions.get(context) === session) sessions.delete(context)
  }
}

export function applyFreeEditSession(context: FreeEditContext) {
  const session = sessions.get(context)
  if (!session?.content.isConnected || session.component !== context.component) {
    console.warn('[freeEdit] 未找到可提交的画布', {
      registered: !!session,
      connected: !!session?.content.isConnected,
      sameComponent: !!session && session.component === context.component,
    })
    return
  }
  return session.apply()
}

export default async function commitFreeEdit(
  context: FreeEditContext,
  changes?: FreeEditChanges,
  component: FreeEditContext['component'] | null = context.component,
) {
  console.info('[freeEdit] 提交', {
    hasChanges: changes !== undefined,
    files: changes?.changed.map(({ path }) => path) ?? [],
    skipped: changes?.skipped ?? 0,
    needsAI: !!changes?.prompt,
    sameComponent: !!component && context.component === component,
  })
  if (pending.has(context)) throw new Error('自由编辑正在提交')
  const assertCanEdit = () => {
    if (!component || context.component !== component) throw new Error('当前设计器已切换')
    if (globalContext.connectToAIRef.disabledHandler?.isDisabled())
      throw new Error('当前没有编辑权限，请上锁后再提交')
    if (isVibing) throw new Error('请等待 AI 生成完成后再应用调整')
  }

  assertCanEdit()
  const beforeFiles = context.visualEditSession.getCurrentFileSnapshot()
  const byPath = new Map(beforeFiles.map(file => [normalizePath(file.path), file]))
  const updates = (changes?.changed ?? []).map(({ path, previousContent, content }) => {
    const file = byPath.get(normalizePath(path))
    if (file?.content !== previousContent) throw new Error(`${path} 已变更，请重新进入自由编辑后再调整`)
    return { file, content }
  }).filter(({ file, content }) => file.content !== content)
  const request = changes?.prompt?.trim()
  const needsAI = !!request || undoRedoManager.getBranchAIRequests().length > 0
  if (needsAI && !globalContext.canSendToAgent)
    throw new Error('AI 编辑暂不可用，请稍后重试')
  const hadBranch = !!undoRedoManager.getBranchInitialFiles()
  let added = false

  pending.add(context)
  try {
    if (updates.length) {
      // 普通提交由主栈命令热更新；混合 AI 提交暂不进入主栈，JSX 需要在这里刷新。
      const skipRuntimeUpdate = (path: string) => !needsAI || !/\.[jt]sx$/i.test(path)
      undoRedoManager.executeBranch({
        execute() {
          updates.forEach(({ file, content }) => context.updateFile({
            fileName: file.path, content, noUpdateFileSystem: skipRuntimeUpdate(file.path),
          }))
        },
        undo() {
          updates.forEach(({ file }) => context.updateFile({
            fileName: file.path, content: file.content, noUpdateFileSystem: skipRuntimeUpdate(file.path), updateSource: 'undo',
          }))
        },
      })
      added = true
    }

    const requestedAI = await commitVisualEdit(context, {
      beforeFiles,
      ...(request ? { request: { message: request, chips: [] } } : {}),
      assertCanEdit,
    })
    return { updated: updates.length, skipped: changes?.skipped ?? 0, requestedAI }
  } catch (error) {
    if (added && context.component === component) {
      undoRedoManager.undo()
      if (!hadBranch) undoRedoManager.clearBranch()
    }
    throw error
  } finally {
    pending.delete(context)
  }
}
