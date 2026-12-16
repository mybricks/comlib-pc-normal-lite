import type { SegmentContextProps } from './index'
import { undoRedoManager } from '../undoRedo'
import { randomUUID } from '../../utils/uuid'
import { getElementLabel, buildElementTextUpdateAiRequest } from './elementChip'
import { getShadowRoot } from '../../../helpers/designer'
import { createTextPreview } from './textPreview'
import {
  createDOMSourceLocationSnapshot,
  restoreDOMSourceLocationSnapshot,
  shiftDOMSourceLocationsAfterReplacement,
} from './sourceLocation'

const toSafeJSXText = (content: string) => {
  return content
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/{/g, '&#123;')
    .replace(/}/g, '&#125;')
    .split('\n')
    .join('<br/>')
}

const runUpdateTextByAI = (fromEle, content: string, { context }: SegmentContextProps) => {
  const fromLabel = getElementLabel(fromEle, '节点1')
  const actionId = randomUUID()

  const textPreview = createTextPreview(fromEle, content)

  undoRedoManager.executeBranch({
    aiRequest: buildElementTextUpdateAiRequest({ ele: fromEle, content }),
    execute() {
      // AI 尚未改写源码，先在画布上显示用户输入的预期结果。
      textPreview.execute()
      context.component!.actions.addUserAction({
        id: actionId,
        type: 'update-text',
        title: `修改 ${fromLabel} 文案`,
        refElement: fromEle,
      })
    },
    undo() {
      textPreview.undo()
      context.component!.actions.removeUserAction(actionId)
    },
  })

  return { type: 'success' }
}

const updateText = (options, { context }: SegmentContextProps) => {
  const { fromEle } = options
  const content = String(options.content ?? '').replace(/\r\n?/g, '\n')

  const zoneTextEditable = fromEle.dataset['zoneTextEditable']

  if (!zoneTextEditable) {
    // 没有 data-zone-text-editable 属性，添加到对话框
    return runUpdateTextByAI(fromEle, content, { context })
  }

  try {
    const locValue = fromEle.dataset.loc
    if (!locValue) {
      return runUpdateTextByAI(fromEle, content, { context })
    }

    const shadowRoot = getShadowRoot()
    const elements = shadowRoot.querySelectorAll(`[data-loc='${locValue}']`)
    if (elements.length > 1) {
      // 有多个相同 data-loc，直接修改会影响多个渲染实例，走 AI
      return runUpdateTextByAI(fromEle, content, { context })
    }

    const loc = JSON.parse(locValue)
    const textloc = JSON.parse(zoneTextEditable)
    const fileName = loc.files?.jsx
    const file = context.component!.params!.data!.files.find((file) => file.fileName === fileName)
    const source = file ? decodeURIComponent(file.source) : ''
    const start = textloc.jsx?.start
    const end = textloc.jsx?.end

    if (!file || !fileName || typeof start !== 'number' || typeof end !== 'number' || start < 0 || end <= start || end > source.length) {
      return runUpdateTextByAI(fromEle, content, { context })
    }

    const nextValue = toSafeJSXText(content)
    const newSource = source.slice(0, start) + nextValue + source.slice(end)
    const textPreview = createTextPreview(fromEle, content)
    // noUpdateFileSystem 保留当前 DOM；后续节点仍会引用原始绝对偏移，先保留快照以支持撤销。
    const sourceLocationSnapshot = createDOMSourceLocationSnapshot(shadowRoot, fileName)
    const fromLabel = getElementLabel(fromEle, '节点1')
    const actionId = randomUUID()

    undoRedoManager.executeBranch({
      execute() {
        context.updateFile({ fileName, content: newSource, type: undefined, noUpdateFileSystem: true })
        shiftDOMSourceLocationsAfterReplacement(shadowRoot, fileName, {
          start,
          end,
          newLength: nextValue.length,
        })
        // noUpdateFileSystem 不会触发重新渲染，画布内容需要立即同步。
        textPreview.execute()
        context.component!.actions.addUserAction({
          id: actionId,
          type: 'update-text',
          title: `修改 ${fromLabel} 文案`,
          refElement: fromEle,
        })
      },
      undo() {
        context.updateFile({ fileName, content: source, type: undefined, noUpdateFileSystem: true, updateSource: 'undo' })
        restoreDOMSourceLocationSnapshot(sourceLocationSnapshot)
        textPreview.undo()
        context.component!.actions.removeUserAction(actionId)
      },
    })

    return {
      type: 'success',
      actionId,
    }
  } catch (e) {
    return runUpdateTextByAI(fromEle, content, { context })
  }
}

export default updateText
