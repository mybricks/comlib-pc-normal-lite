import type { ComponentType } from 'react'
import { parseCanvasSkill, toSkillFile } from '../extensions/load/skill-plugin'
import type { CanvasSkill } from '../extensions/load/skill-plugin'
import prototype from '../default-nodes/prototype'
import skillDevelopment, { buildSkillDevelopment } from '../default-nodes/skill-development'

export interface ExtensionNode {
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

/** Lingstyle Skill 模式下额外提供的内置 UI 节点。 */
const lingstyleSkillNodes = [{ ...skillDevelopment.ui, id: skillDevelopment.id, name: parseCanvasSkill(skillDevelopment)?.name }]

class ExtensionSkillRegistry {
  private skills: ExtensionSkill[] = [prototype]

  registerSkills(skills: ExtensionSkill[]) {
    this.skills = [...skills]
  }

  getSkills(): readonly ExtensionSkill[] {
    return this.skills
  }

  private isLingstyleSkillMode() {
    if (typeof window === 'undefined' || !window._sandbox_?.config) return false
    // 全局 config 依赖浏览器环境，等宿主配置就绪后再读取。
    const { default: config }: typeof import('../../src/mix/context/config') = require('../../src/mix/context/config')
    return config.getFrontendMode() === 'lingstyle-skill'
  }

  getNode(id: string) {
    return this.getNodes().find(node => node.id === id)
  }

  getNodeByName(name: string) {
    if (typeof name !== 'string' || !name) return undefined
    return this.getNodes().reverse().find(node => node.name === name)
  }

  getNodes() {
    const nodes = this.skills.flatMap(skill => skill.ui ? [{ ...skill.ui, id: skill.id, name: parseCanvasSkill(skill)?.name }] : [])
    if (this.isLingstyleSkillMode()) {
      const registeredIds = new Set(nodes.map(node => node.id))
      nodes.push(...lingstyleSkillNodes.filter(node => !registeredIds.has(node.id)))
    }
    const development = buildSkillDevelopment()
    if (development?.ui) {
      const node = { ...development.ui, id: development.id, name: development.name }
      const index = nodes.findIndex(item => item.id === node.id)
      if (index === -1) nodes.push(node)
      else nodes[index] = node
    }
    return nodes
  }

  getAgentSkills() {
    const development = this.isLingstyleSkillMode() ? buildSkillDevelopment() : undefined
    const skills = this.skills.flatMap(source => {
      const skill = parseCanvasSkill(source)
      return skill && (!development || (skill.name !== development.name && skill.id !== development.id)) ? [skill] : []
    })
    return development ? [...skills, development] : skills
  }

  getMultiCanvasesList() {
    const res = this.getAgentSkills().flatMap(skill => {
      if (!skill.ui || skill.ui.showInMultiCanvasesList === false) return []
      const { title, isPrototypeCanvas } = skill.ui
      const { name, files } = toSkillFile(skill)
      return [{
        type: name,
        title,
        whenToUse: skill.description,
        isPrototypeCanvas,
        skill: { name, files },
      }]
    })

    console.log("getMultiCanvasesList:", res)

    return res
  }
}

export const extensionSkillRegistry = new ExtensionSkillRegistry()
