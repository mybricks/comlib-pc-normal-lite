import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import ui from './ui'

export default {
  id: 'builtin:app.prototype',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui,
} satisfies ExtensionSkill
