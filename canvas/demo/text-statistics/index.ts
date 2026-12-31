import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import reportMd from './references/report.md'
import count from './scripts/count'
import ui from './ui'

export default {
  id: 'text-statistics',
  files: [
    { path: 'SKILL.md', content: skillMd },
    { path: 'references/report.md', content: reportMd },
  ],
  scripts: { count },
  ui,
} satisfies ExtensionSkill
