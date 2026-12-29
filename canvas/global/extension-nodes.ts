import type { ComponentType } from 'react'
import type { CanvasSkill } from '../extensions/load/skill-plugin'
import prototype from '../default-nodes/prototype'

export interface ExtensionNode {
  type: string
  title: string
  runtime: ComponentType<any>
  config?: (getFiles: () => Array<{ fileName: string }>) => Partial<typeof import('../../src/mix/context/config').default>
  /** 原型画布的说明会单列在 Agent 的开发指南里。 */
  isPrototypeCanvas?: boolean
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
  return extensionSkills.flatMap(skill => skill.ui ? [skill.ui] : [])
}
