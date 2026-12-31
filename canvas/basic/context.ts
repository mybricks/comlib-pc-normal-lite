import { getComponentContext } from '../global/component-context'
import canvasContext from '../global/canvasContext'
import { extensionSkillRegistry } from '../global/extension-nodes'

export function getBasicContext(props: any) {
  const type = props.env.slot.type
  canvasContext.ensureComponentCanvas(props.id, type, props.data)
  const node = extensionSkillRegistry.getNode(type)
  return getComponentContext(props, {
    config: context => node?.config?.(() => context.component?.params.data.files ?? props.data.files) ?? {},
    getCanvasContainer: root => {
      return root.getElementById(props.id)
    },
    designer: type === 'app.prototype' ? undefined : {
      async exportDesignerToMessage() {
        return '渲染正常'
      },
    },
  })
}
