import commitFreeEdit from '../setSegment/freeEdit'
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
    const page = renderUIDesignPage(fromEle, containerEle, applyChanges => {
      if (applyChanges && page.content.isConnected && fromEle.isConnected) {
        return finish()
      }
      edit.dispose()
    })
    const edit = createFreeLayoutEdit(page, originalFiles, () => page.dispose(false))
    return page

    async function finish() {
      try {
        const changes = edit.collectChanges()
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
      } catch (error) {
        console.error(error instanceof Error ? error.message : '应用布局调整失败')
      } finally {
        edit.dispose()
      }
    }
  }
}
