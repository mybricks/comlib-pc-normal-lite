import { getComponentContext } from '../global/component-context'
import canvasContext from '../global/canvasContext'
import { extensionSkillRegistry } from '../global/extension-nodes'

export function getBasicContext(props: any) {
  const { data } = props
  const slotType = props.env.slot.type
  // 兼容旧节点：未持久化 _skillId 时，先按 slot.type 匹配技能 ID，再按 SKILL.md 的 name 匹配。
  // 已持久化 _skillId 时仅按该 ID 匹配，即使技能未加载也保留原关联。
  const node = data._skillId != null
    ? extensionSkillRegistry.getNode(data._skillId)
    : extensionSkillRegistry.getNode(slotType) ?? extensionSkillRegistry.getNodeByName(slotType)
  if (data._skillId == null && node) {
    data._skillId = node.id
  }
  canvasContext.ensureComponentCanvas(props.id, data._skillId ?? '', data)
  return getComponentContext(props, {
    config: context => node?.config?.(() => context.component?.params.data.files ?? props.data.files) ?? {},
    getCanvasContainer: root => {
      return root.getElementById(props.id)
    },
    designer: data._skillId === 'builtin:app.prototype' ? undefined : {
      async exportDesignerToMessage() {
        return '渲染正常'
      },
    },
  })
}
