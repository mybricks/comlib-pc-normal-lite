import type { ExtensionSkill } from '../../global/extension-nodes'
import skillMd from './SKILL.md'
import runtime from './ui/runtime'

export default {
  name: 'ai-runtime',
  displayName: 'AI 界面生成',
  description: '根据用户需求生成 React 界面并在当前节点中渲染。',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui: { type: 'ai-runtime', title: 'AI 界面生成', runtime },
} satisfies ExtensionSkill
