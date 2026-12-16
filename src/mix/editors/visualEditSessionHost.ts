import context from '../context'
import { getShadowRoot } from '../../helpers/designer'
import { createVisualEditSession } from './visualEditSession'

/** 当前编辑器的接入层；其他实例可用独立宿主创建自己的会话。 */
export const visualEditSession = createVisualEditSession({
  getFiles: () => context.component?.params?.data?.files ?? [],
  updateFile: update => context.updateFile(update),
  saveManualVersion: files => context.saveManualVersion(files),
  saveVisualEditVersion: (files, type, turnId) => context.saveVisualEditVersion(files, type, turnId),
  getStyleRoot: getShadowRoot,
})
