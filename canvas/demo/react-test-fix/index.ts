import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import testMd from './references/test.md'
import fixMd from './references/fix.md'
import test from './scripts/test'
import ui from './ui'

export default {
  name: 'react-test-fix',
  displayName: 'React 静态分析与修复',
  description: '对目标节点的 React 代码进行静态分析，检查代码命名、结构和 React 约定，并根据分析报告修复源码。',
  files: [
    { path: 'SKILL.md', content: skillMd },
    { path: 'references/test.md', content: testMd },
    { path: 'references/fix.md', content: fixMd },
  ],
  scripts: { test },
  ui: ui()
} satisfies ExtensionSkill
