import type { ComponentType } from 'react'
import type { CanvasSkill } from '../extensions/load/skill-plugin'
import prototype from '../default-nodes/prototype'
import skillDevelopment from '../default-nodes/skill-development/ui'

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
  /** 节点创建时初始化项目文件，fileName 为项目相对路径，content 为原始文本。 */
  createFiles?: (params: { comId: string }) => Array<{ fileName: string; content: string }>
}

export const BASIC_COM_NS = 'basic'

export interface ExtensionSkill extends CanvasSkill {
  ui?: ExtensionNode
}

const defaultSkills: ExtensionSkill[] = [prototype]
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

export function getExtensionNodes() {
  const nodes = extensionSkills.flatMap(skill => skill.ui ? [skill.ui] : [])
  // 技能开发节点始终可手动添加，仅注册 UI。
  if (!nodes.some(node => node.type === skillDevelopment.type)) nodes.push(skillDevelopment)
  return nodes
}
