import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import testMd from './references/test.md'
import fixMd from './references/fix.md'
import test from './scripts/test'
import ui from './ui'

export default {
  id: 'react-test-fix',
  files: [
    { path: 'SKILL.md', content: skillMd },
    { path: 'references/test.md', content: testMd },
    { path: 'references/fix.md', content: fixMd },
  ],
  scripts: { test },
  ui
} satisfies ExtensionSkill
