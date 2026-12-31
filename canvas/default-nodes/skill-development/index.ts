import type { ExtensionSkill } from '../../global/extension-nodes'
import canvasContext from '../../global/canvasContext'
import { parseCanvasSkill } from '../../extensions/load/skill-plugin'
import type { CanvasSkill } from '../../extensions/load/skill-plugin'
import skillMd from './SKILL.md'
import ui from './ui'

const skillDevelopment = {
  id: 'builtin:skill.development',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui,
} satisfies ExtensionSkill

/** 将当前项目的源码转换为技能目录相对路径，每次调用读取最新文件。 */
export function buildSkillDevelopment(): (CanvasSkill & ExtensionSkill) | undefined {
  const root = 'src/'
  const sourceFiles = canvasContext.getSourceFiles().filter(file => file.fileName.startsWith(root) && file.fileName.length > root.length)
  const files = sourceFiles.filter(file => file.fileName.endsWith('.md'))
    .map(file => ({ path: file.fileName.slice(root.length), content: decodeURIComponent(file.source) }))
  const skill = parseCanvasSkill({ files })
  if (!skill) return

  const [comId, context] = canvasContext.getComponentContexts().find(([id]) => canvasContext.getSourceRoot(id) === 'src') ?? []
  if (!comId) return
  const loadModule = (path: string) => {
    const fileName = root + path
    const fileSystem = context?.getRuntimeFileSystems(fileName).find(fs => fs.filesMap[fileName])
    const module = fileSystem?.get(fileName, {})
    return module?.__default ?? module?.default
  }
  const uiFile = sourceFiles.find(file => file.fileName === root + 'ui/index.ts' || file.fileName === root + 'ui/index.tsx')
  if (!uiFile) return
  const node = loadModule(uiFile.fileName.slice(root.length))
  if (!node || typeof node.title !== 'string') return

  const scripts: NonNullable<ExtensionSkill['scripts']> = {}
  for (const file of sourceFiles) {
    const path = file.fileName.slice(root.length)
    const match = path.match(/^scripts\/([^/]+)\.ts$/)
    if (!match) continue
    const script = loadModule(path)
    if (typeof script === 'function') scripts[match[1]] = script
  }

  return {
    ...skill,
    id: `${skillDevelopment.id}.${comId}`,
    scripts,
    ui: { title: node.title, runtime: node.runtime },
  }
}

export default skillDevelopment
