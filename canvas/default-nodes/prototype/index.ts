import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import ui from './ui'

export default {
  name: 'prototype',
  displayName: '原型页面',
  description: '创建、编辑和预览原型页面。',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui,
} satisfies ExtensionSkill
