import { createDesignerSandbox } from '../../../src/mix/sandbox/create-designer-sandbox'
import { Version } from '../../../src/mix/context'
import { createBabelPageAnalysis } from '../../../src/mix/agent/page-analysis'
import { randomUUID } from '../../../src/mix/utils/uuid'

export interface CanvasFile { fileName: string; source?: string; [key: string]: any }
export interface CanvasData { files: CanvasFile[]; [key: string]: any }
export interface ComponentHooks {
  writeFile(path: string, content: string, options?: any): void
  deleteFile(path: string, options?: any): void
  getProject(): any
  setLoading(loading: boolean): void
  setLock?(locked: boolean): void
}

export const CANVAS_SANDBOX_ID = 'canvas'

let data: CanvasData
let registration: Promise<void> | undefined
let connection: any
let lastVersionSources = ''
let versionQueue: Promise<unknown> = Promise.resolve()
const sourceKey = (files: Array<{ path: string; content: string }>) => JSON.stringify(
  files.map(file => [file.path, file.content]).sort(([a], [b]) => a.localeCompare(b)),
)
const components = new Map<string, ComponentHooks>()
let loading = false
let lockPaused = false
const turnVersions = new Map<string, any>()
export const version = new Version(0)

export function getCanvasData() {
  if (!data) throw new Error('Canvas data 尚未加载')
  return data
}

function splitPath(path: string) {
  const parts = path.replace(/^\/+/, '').split('/')
  if (parts.length < 2 || parts.some(part => !part || part === '.' || part === '..')) {
    throw new Error(`无效的组件文件路径: ${path}`)
  }
  return { comId: parts[0], path: parts.slice(1).join('/'), fullPath: parts.join('/') }
}

export function getComponentFiles(comId: string) {
  const prefix = `${comId}/`
  return getCanvasData().files.filter(file => file.fileName.startsWith(prefix))
    .map(file => ({ ...file, fileName: file.fileName.slice(prefix.length) }))
}

export function registerComponent(comId: string, hooks: ComponentHooks) {
  components.get(comId)?.setLoading(false)
  components.set(comId, hooks)
  hooks.setLoading(loading)
  if (lockPaused) hooks.setLock?.(false)
  return () => {
    if (components.get(comId) === hooks) {
      hooks.setLoading(false)
      components.delete(comId)
    }
  }
}

function setLoading(value: boolean) {
  loading = value
  components.forEach(hooks => hooks.setLoading(value))
}

export async function getFiles() {
  return getCanvasData().files.filter(file => typeof file.source === 'string')
    .map(file => ({ path: file.fileName, content: decodeURIComponent(file.source!) }))
}

export async function updateFiles(files: Array<{ path: string; content: string }>, options?: any) {
  const updates = files.map(file => ({ ...file, ...splitPath(file.path) }))
  for (const file of updates) {
    const hooks = components.get(file.comId)
    if (hooks) hooks.writeFile(file.path, file.content, options)
    else {
      const target = data.files.find(item => item.fileName === file.fullPath)
      if (target) target.source = encodeURIComponent(file.content)
      else data.files.push({ fileName: file.fullPath, source: encodeURIComponent(file.content) })
      ;(window as any)._mybricksOnEdit_?.()
    }
  }
}

export async function deleteFiles(paths: string[], options?: any) {
  for (const file of paths.map(splitPath)) {
    const hooks = components.get(file.comId)
    if (hooks) hooks.deleteFile(file.path, options)
    else {
      const index = data.files.findIndex(item => item.fileName === file.fullPath)
      if (index !== -1) {
        data.files.splice(index, 1)
        ;(window as any)._mybricksOnEdit_?.()
      }
    }
  }
}

function saveVersion(turn?: { id?: string }, type: 'ai' | 'init' | 'rollback' = 'ai', summary?: string) {
  const task = versionQueue.then(() => persistVersion(turn, type, summary))
  versionQueue = task.catch(() => {})
  return task
}

async function persistVersion(turn: { id?: string } | undefined, type: 'ai' | 'init' | 'rollback', summary?: string) {
  if (!connection?.history) return
  const files = await getFiles()
  const sources = sourceKey(files)
  if (type === 'ai' && sources === lastVersionSources) return
  const record = { id: randomUUID(), turnId: turn?.id ?? '', label: `V${version.total}`, type, createdAt: Date.now(), summary }
  await connection.history.addVersion(record, files)
  lastVersionSources = sources
  ;(window as any)._mybricksOnEdit_?.({ autoSave: true })
  version.total++
  version.list = [record, ...(version.list ?? [])]
  return record
}

export function registerSandbox(nextData: CanvasData): Promise<void> {
  if (data && data !== nextData) throw new Error('Canvas sandbox 已绑定另一份项目 data')
  data = nextData
  data.files ??= []
  if (registration) return registration
  const api = (window as any)._sandbox_
  if (typeof api?.connectToAI !== 'function') return Promise.resolve()
  registration = (async () => {
    const agentSandbox = createDesignerSandbox({ getFiles, updateFiles, deleteFiles }, api.helpers.createFileCommands)
    const projects = () => [...components.values()].map(hooks => hooks.getProject())
    const describeProjects = async (method: string) => (await Promise.all([...components].map(async ([comId, hooks]) =>
      `组件 ${comId}（文件路径前缀 ${comId}/）\n${await hooks.getProject()[method]()}`))).join('\n')
    const designer = {
      async exportDesignerToMessage() { return describeProjects('exportDesignerToMessage') },
      async exportResourceCode() { return describeProjects('exportResourceCode') },
      getEffectiveLibraries() { return projects().flatMap(project => project.getEffectiveLibraries()) },
      async verify() { return (await Promise.all(projects().map(project => project.verify?.() ?? []))).flat() },
      getRuntimeMode() { return projects()[0]?.getRuntimeMode?.() },
      getLogList(query?: any) {
        const results = projects().map(project => project.getLogList(query))
        return { total: results.reduce((sum, result) => sum + result.total, 0), page: query?.page ?? 1, pageSize: query?.pageSize ?? 20, items: results.flatMap(result => result.items) }
      },
      getLogDetail(id: string) { return projects().map(project => project.getLogDetail(id)).find(Boolean) },
    }
    connection = api.connectToAI(CANVAS_SANDBOX_ID, {
      agentSandbox, designer,
      pageAnalysis: createBabelPageAnalysis(getFiles, { configDirName: api.config?.configDirName }),
      hooks: {
        async beforeRequest() { lockPaused = false; setLoading(true) },
        async beforeTurn() { lockPaused = false; setLoading(true) },
        async afterTurn(turn) {
          setLoading(false)
          if (!connection?.isRemoteAgent) {
            const record = await saveVersion(turn)
            if (turn?.id && record) turnVersions.set(turn.id, record)
          }
        },
        async afterTurnSummary(turn, summary) {
          const record = turnVersions.get(turn?.id)
          if (record) {
            await connection.history.updateVersion(record.id, { summary })
            record.summary = summary
            turnVersions.delete(turn.id)
          }
        },
        async beforeToolCall({ tool }) {
          if (tool.name === 'ask_questions') { lockPaused = true; components.forEach(hooks => hooks.setLock?.(false)) }
        },
        async afterToolCall({ tool }) {
          if (tool.name === 'ask_questions') { lockPaused = false; components.forEach(hooks => hooks.setLock?.(true)) }
        },
      },
    })
    await connection?.workspaceReady
    lastVersionSources = sourceKey(await getFiles())
    if (connection?.history) {
      const { list } = await connection.history.listVersions({ pageSize: 1, pageNum: 1 })
      version.list = list
      version.total = list.length ? Number(list[0].label.slice(1)) + 1 : 0
      if (!list.length && data.files.length) await saveVersion(undefined, 'init')
    }
    Object.assign(api.helpers, {
      getFiles, updateFiles, deleteFiles, getDesigner: () => designer,
      async rollback(versionId: string) {
        const files = await connection.history.getVersionFiles(versionId)
        if (!files) return
        const paths = new Set(files.map(file => file.path))
        await deleteFiles(data.files.filter(file => !paths.has(file.fileName)).map(file => file.fileName), { updateSource: 'rollback' })
        await updateFiles(files, { updateSource: 'rollback' })
        await saveVersion(undefined, 'rollback')
      },
    })
  })().catch(error => { registration = undefined; setLoading(false); throw error })
  return registration
}
