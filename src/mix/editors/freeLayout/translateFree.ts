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
      if (!changes.changed.length && !changes.prompt) return finish(changes)
      submission = Promise.resolve()
        .then(() => finish(changes))
        .catch(error => {
          submission = undefined
          throw error
        })
      return submission
    }

    async function finish(changes: ReturnType<typeof edit.collectChanges>) {
      const { updated, skipped, requestedAI } =
        changes.changed.length || changes.prompt
          ? await commitFreeEdit(context, changes, component)
          : { updated: 0, skipped: changes.skipped, requestedAI: false }
      const status = [
        updated ? `已更新 ${updated} 个源码文件` : '',
        requestedAI ? '复杂布局已交给 AI 修改' : '',
      ].filter(Boolean)
      if (skipped)
        console.warn([...status, `${skipped} 个元素无法安全更新`].join('，'))
      else if (status.length) console.info(status.join('，'))
      else console.info('[freeEdit] 未采集到可回写的布局变更')
    }
  }
}
