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
      if (ready) componentContext.refreshDesigner(props.id)
    }, false)
    canvasContext.setComponentContext(props.id, context)
  }
  if (!canvasContext.getComponentData(props.id)) {
    canvasContext.setComponentData(props.id, props.data ?? {})
  }
  const data = canvasContext.getComponentData(props.id)
  data._errors ??= []
  return context
}

export function getComponentProps(props: any) {
  return {
    ...props,
    get data() {
      return canvasContext.getComponentData(props.id)
    },
  }
}
