import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import runtime from './ui/runtime'

export default {
  id: 'ai-runtime',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui: { type: 'ai-runtime', title: 'AI 界面生成', runtime },
} satisfies ExtensionSkill
