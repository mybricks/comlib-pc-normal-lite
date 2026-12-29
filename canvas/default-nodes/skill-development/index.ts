import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import ui from './ui'

export default {
  id: 'skill.development',
  name: 'skill.development',
  displayName: '做技能节点',
  description: '做技能节点',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui,
} satisfies ExtensionSkill
