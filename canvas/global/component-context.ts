import { Context } from '../../src/mix/context/next'
import type { ContextOptions } from '../../src/mix/context/next'
import canvasContext from './canvasContext'

/** 编辑器和运行时复用同一实例，文件由画布 sandbox 统一分发。 */
export function getComponentContext(props: any, options?: ContextOptions): Context {
  let context = canvasContext.getComponentContext(props.id)
  if (!context) {
    context = new Context(options)
    const componentContext = context
    context.events.on('componentReady', ready => {
      if (ready) {
        if (canvasContext.takePendingRefresh(props.id)) {
          for (const file of [...componentContext.getSourceFiles()]) {
            componentContext.updateFile({ fileName: file.fileName, content: decodeURIComponent(file.source) }, { init: true })
          }
          canvasContext.notifyDirectoryChange(canvasContext.getCanvasIdByComponentId(props.id)!)
        }
        componentContext.refreshDesigner(props.id)
      }
    }, false)
    canvasContext.setComponentContext(props.id, context)
  }
  return context
}
