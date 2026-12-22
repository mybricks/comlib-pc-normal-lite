import { getComponentContext, getComponentProps } from '../global/component-context'
import canvasContext from '../global/canvasContext'
import { getExtensionNode } from '../global/extension-nodes'

export function getBasicContext(props: any) {
  const type = props.env.slot.type
  canvasContext.ensureComponentCanvas(props.id, type)
  return getComponentContext(props, {
    designer: {
      async exportDesignerToMessage() {
        return getExtensionNode(type)?.title ?? type
      },
    },
  })
}

export { getComponentProps as getBasicProps }
