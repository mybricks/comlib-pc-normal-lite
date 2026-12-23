import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import reportMd from './references/report.md'
import count from './scripts/count'
import ui from './ui'

export default {
  name: 'text-statistics',
  displayName: '文本统计',
  description: '统计上游节点的 Markdown 文件行数和字符数，并生成报告。',
  whenToUse: '需要统计上游节点 Markdown 文件的行数、字符数并生成报告时。',
  files: [
    { path: 'SKILL.md', content: skillMd },
    { path: 'references/report.md', content: reportMd },
  ],
  scripts: { count },
  ui: ui(),
} satisfies ExtensionSkill
