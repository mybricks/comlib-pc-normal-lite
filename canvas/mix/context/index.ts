import { Context } from '../../../src/mix/context'
import { getCanvasData, getComponentFiles } from '../../global/sandbox'

const editorActions = new Map<string, any>()
const contexts = new Map<string, Context>()

export function setComponentActions(props: any, actions: any) {
  editorActions.set(props.id, actions)
  const context = contexts.get(props.id)
  if (context) refreshComponentContext(context, props)
}

export function refreshComponentContext(context: Context, props: any) {
  context.setComponent({
    params: { ...context.component?.params, ...props, data: context.component!.params.data },
    actions: { loaded() {}, ...(editorActions.get(props.id) ?? props.actions ?? {}) },
  })
}

/** 独立的组件上下文，文件持久化始终写回 canvas data。 */
export function createComponentContext(props: any) {
  const context = new Context()
  const componentData = { ...props.data, files: getComponentFiles(props.id), _errors: [] }
  const params = { ...props, data: componentData }
  context.setComponent({ params, actions: { loaded() {}, ...(editorActions.get(props.id) ?? props.actions ?? {}) } })
  const updateFile = context.updateFile.bind(context)
  context.updateFile = (file: any, options?: any) => {
    updateFile(file, options)
    const globalData = getCanvasData()
    const prefix = `${props.id}/`
    const otherFiles = globalData.files.filter(item => !item.fileName.startsWith(prefix))
    globalData.files.splice(0, globalData.files.length, ...otherFiles,
      ...componentData.files.map(item => ({ ...item, fileName: prefix + item.fileName })))
  }
  // 未挂载时写入的文件也需要经过原编译流程。
  componentData.files.slice().forEach(file => {
    if (typeof file.source === 'string') context.updateFile({ fileName: file.fileName, content: decodeURIComponent(file.source) }, { init: true })
  })
  contexts.set(props.id, context)
  return context
}
