import commitFreeEdit, { registerFreeEditSession } from '../setSegment/freeEdit'
import { createFreeLayoutEdit } from './createFreeLayoutEdit'
import { renderUIDesignPage } from './renderUIDesignPage'

export type TranslateFree = (
  fromEle: HTMLElement,
  containerEle: HTMLElement,
) => ReturnType<typeof renderUIDesignPage>

export function createTranslateFree(
  context: Parameters<typeof commitFreeEdit>[0],
): TranslateFree {
  return (fromEle, containerEle) => {
    const component = context.component ?? null
    const originalFiles = context.visualEditSession.getCurrentFileSnapshot().map(file => ({
      ...file,
      path: file.path.replace(/^\.?\//, ''),
    }))
    let submission: Promise<void> | undefined
    const page = renderUIDesignPage(fromEle, containerEle, applyChanges => {
      if (applyChanges && page.content.isConnected && fromEle.isConnected) {
        return apply()
          .catch(error => console.error(error instanceof Error ? error.message : '应用布局调整失败'))
          .finally(cleanup)
      }
      cleanup()
    })
    const edit = createFreeLayoutEdit(page, originalFiles, () => page.dispose(false))
    // 整页模式会调用 dispose；选区模式只通过 @commitUserActions 提交。
    const unregister = containerEle.closest('[data-ui-design-page-id]')
      ? undefined
      : registerFreeEditSession(context, page.content, apply)
    return page

    function cleanup() {
      unregister?.()
      edit.dispose()
    }

    async function apply() {
      if (submission) return submission
      // 先同步采集，再启动写回。引擎可能在提交方法返回后立即退出画布。
      const changes = edit.collectChanges()
      if (!changes.changed.length && !changes.prompt) return
      submission = Promise.resolve()
        .then(async () => {
          await commitFreeEdit(context, changes, component)
        })
        .catch(error => {
          submission = undefined
          throw error
        })
      return submission
    }
  }
}
