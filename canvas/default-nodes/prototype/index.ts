import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import ui from './ui'

export default {
  id: 'app.prototype',
  name: 'app.prototype',
  displayName: '绘制原型',
  description: '绘制原型',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui,
} satisfies ExtensionSkill
