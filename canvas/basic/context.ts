import { getComponentContext } from '../global/component-context'
import canvasContext from '../global/canvasContext'

export function getBasicContext(props: any) {
  const type = props.env.slot.type
  canvasContext.ensureComponentCanvas(props.id, type, props.data)
  return getComponentContext(props, {
    getCanvasContainer: root => root.getElementById(props.id),
    designer: type === 'app.prototype' ? undefined : {
      async exportDesignerToMessage() {
        return '渲染正常'
      },
    },
  })
}
