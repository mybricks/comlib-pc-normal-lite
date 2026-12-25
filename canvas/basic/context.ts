import { getComponentContext, getComponentProps } from '../global/component-context'
import canvasContext from '../global/canvasContext'
import { getExtensionNode } from '../global/extension-nodes'

export function getBasicContext(props: any) {
  const type = props.env.slot.type
  canvasContext.ensureComponentCanvas(props.id, type)
  const node = getExtensionNode(type)
  return getComponentContext(props, {
    getCanvasContainer: root => root.getElementById(props.id),
    designer: node?.designer ?? {
      async exportDesignerToMessage() {
        return node?.title ?? type
      },
    },
  })
}

export { getComponentProps as getBasicProps }
