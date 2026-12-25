import type { ComponentType } from 'react'
import type { ContextDesignerOptions } from '../../src/mix/context/designer'
import { getSkillDescription, type CanvasSkill } from '../extensions/load/skill-plugin'
import prototype from '../default-nodes/prototype'

export interface ExtensionNode {
  type: string
  title: string
  runtime: ComponentType<any>
  inputs?: { id: string; title: string }[]
  outputs?: { id: string; title: string }[]
  designer?: ContextDesignerOptions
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

export function getExtensionSkills(): CanvasSkill[] {
  return extensionSkills.map(({ ui, ...skill }) => skill)
}

export function getExtensionNode(type: string) {
  return getExtensionNodes().find(node => node.type === type)
}

export function getExtensionNodes() {
  return extensionSkills.flatMap(skill => skill.ui ? [{
    ...skill.ui,
    whenToUse: getSkillDescription(skill),
    content: skill.description ?? '',
  }] : [])
}
