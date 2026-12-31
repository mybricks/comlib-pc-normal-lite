import type { ExtensionSkill } from '../../global/extension-nodes'
import canvasContext from '../../global/canvasContext'
import YAML from 'yaml'
import skillMd from './SKILL.md'
import ui from './ui'

const skillDevelopment = {
  id: 'skill.development',
  name: 'skill.development',
  displayName: '新技能节点',
  description: '新技能节点',
  files: [{ path: 'SKILL.md', content: skillMd }],
  ui,
} satisfies ExtensionSkill

/** 将当前项目的源码转换为技能目录相对路径，每次调用读取最新文件。 */
export function buildSkillDevelopment(): ExtensionSkill | undefined {
  const root = 'src/'
  const sourceFiles = canvasContext.getSourceFiles().filter(file => file.fileName.startsWith(root) && file.fileName.length > root.length)
  const files = sourceFiles.filter(file => file.fileName.endsWith('.md'))
    .map(file => ({ path: file.fileName.slice(root.length), content: decodeURIComponent(file.source) }))
  const skillFile = files.find(file => file.path === 'SKILL.md')
  const frontmatter = skillFile?.content.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  const document = frontmatter && YAML.parseDocument(frontmatter[1])
  const metadata = document && !document.errors.length ? document.toJSON() : undefined
  if (typeof metadata?.name !== 'string' || !metadata.name.trim() || typeof metadata.description !== 'string') return

  const context = canvasContext.getComponentContexts().find(([id]) => canvasContext.getSourceRoot(id) === 'src')?.[1]
  const loadModule = (path: string) => {
    const fileName = root + path
    const fileSystem = context?.getRuntimeFileSystems(fileName).find(fs => fs.filesMap[fileName])
    const module = fileSystem?.get(fileName, {})
    return module?.__default ?? module?.default
  }
  const uiFile = sourceFiles.find(file => file.fileName === root + 'ui/index.ts' || file.fileName === root + 'ui/index.tsx')
  if (!uiFile) return
  const node = loadModule(uiFile.fileName.slice(root.length))
  if (!node || typeof node.type !== 'string' || typeof node.title !== 'string') return

  const scripts: NonNullable<ExtensionSkill['scripts']> = {}
  for (const file of sourceFiles) {
    const path = file.fileName.slice(root.length)
    const match = path.match(/^scripts\/([^/]+)\.ts$/)
    if (!match) continue
    const script = loadModule(path)
    if (typeof script === 'function') scripts[match[1]] = script
  }

  return {
    name: metadata.name,
    displayName: node.title,
    description: metadata.description,
    files,
    scripts,
    ui: { type: node.type, title: node.title, runtime: node.runtime },
  }
}

export default skillDevelopment
