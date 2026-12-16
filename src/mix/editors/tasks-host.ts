import context from '../context'
import { createEditorTasksAdapter } from './createTasksHost'

/** 现有 sandbox 和 local-iframe 的单例适配入口。 */
export const { editorTasksStore, createEditorTasksHost, createMyBricksHost } =
  createEditorTasksAdapter({ context })
