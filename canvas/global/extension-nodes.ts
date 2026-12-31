import type { ComponentType } from 'react'
import type { CanvasSkill } from '../extensions/load/skill-plugin'
import prototype from '../default-nodes/prototype'
import skillDevelopment from '../default-nodes/skill-development/ui'
import { buildSkillDevelopment } from '../default-nodes/skill-development'

export interface ExtensionNode {
  type: string
  title: string
  runtime: ComponentType<any>
  config?: (getFiles: () => Array<{ fileName: string }>) => Partial<typeof import('../../src/mix/context/config').default>
  /** 原型画布的说明会单列在 Agent 的开发指南里。 */
  isPrototypeCanvas?: boolean
  /** 是否向 Agent 的多画布列表提供此节点，默认提供。 */
  showInMultiCanvasesList?: boolean
  /** 是否自动创建默认的未命名画布目录，默认创建。 */
  createDefaultCanvas?: boolean
  /** 无需清单即可关联的项目源码目录。 */
  sourceRoot?: string
  /** 测试目录的清单绑定已有节点，目录文件独立持久化。 */
  testRoot?: string
  /** 节点创建时初始化项目文件，fileName 为项目相对路径，content 为原始文本。 */
  createFiles?: (params: { comId: string }) => Array<{ fileName: string; content: string }>
}

export const BASIC_COM_NS = 'basic'

export interface ExtensionSkill extends Pick<CanvasSkill, 'files' | 'scripts'> {
  id: string
  ui?: ExtensionNode
}

const defaultSkills: ExtensionSkill[] = [prototype]
/** Lingstyle Skill 模式下额外提供的内置 UI 节点。 */
const lingstyleSkillNodes: ExtensionNode[] = [skillDevelopment]
let extensionSkills = defaultSkills

export function registerExtensionSkills(skills: ExtensionSkill[] = defaultSkills, additionalSkills: ExtensionSkill[] = []) {
  extensionSkills = [...skills, ...additionalSkills]
}

export function getExtensionSkills(): readonly ExtensionSkill[] {
  return extensionSkills
}

export function getExtensionNode(type: string) {
  return getExtensionNodes().find(node => node.type === type)
}

export function isLingstyleSkillMode() {
  if (typeof window === 'undefined' || !window._sandbox_?.config) return false
  // 全局 config 依赖浏览器环境，等宿主配置就绪后再读取。
  const { default: config }: typeof import('../../src/mix/context/config') = require('../../src/mix/context/config')
  return config.getFrontendMode() === 'lingstyle-skill'
}

export function getExtensionNodes() {
  const nodes = extensionSkills.flatMap(skill => skill.ui ? [skill.ui] : [])
  if (isLingstyleSkillMode()) {
    const registeredTypes = new Set(nodes.map(node => node.type))
    nodes.push(...lingstyleSkillNodes.filter(node => !registeredTypes.has(node.type)))
  }
  const node = buildSkillDevelopment()?.ui
  if (node) {
    const index = nodes.findIndex(item => item.type === node.type)
    if (index === -1) nodes.push(node)
    else nodes[index] = node
  }
  return nodes
}
