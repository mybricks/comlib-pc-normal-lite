import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import testMd from './references/test.md'
import fixMd from './references/fix.md'
import test from './scripts/test'
import ui from './ui'

export default {
  name: 'react-test-fix',
  displayName: 'React 静态分析与修复',
  description: '使用静态校验脚本检查目标节点的 React 代码，并根据校验报告修复源码。',
  whenToUse: '需要对目标节点的 React 代码执行静态校验或根据校验报告修复源码时。',
  files: [
    { path: 'SKILL.md', content: skillMd },
    { path: 'references/test.md', content: testMd },
    { path: 'references/fix.md', content: fixMd },
  ],
  scripts: { test },
  ui: ui()
} satisfies ExtensionSkill
