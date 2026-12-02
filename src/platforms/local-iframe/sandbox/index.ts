import { createUnderstandAnyUI } from '../../../mix/understand-any';
import { understandChipDef } from '../../../mix/understand-any/chip';
import { i18n as taskPanelI18n } from '../../../components/task-panel/index.i18n'
import context, { type UserTaskInfo } from '../../../mix/context'
import { parse as parseYaml } from 'yaml'
import { parseTasksForNotify } from '../../../mix/tasks/notify'
import { registerTaskReferResolver } from '../../../mix/tasks/refer'
import { createTasksManager } from '../../../mix/tasks/verify-block'
import { completeActiveAuditTransaction, failActiveAuditTransaction, hasActiveAuditTransaction, type AuditResult, type AuditSection, type AuditState } from './auditTransaction'
import { transformLocalIframeFormatForNotifyChanged } from './notifyChanged'
import {
  hasMybricksGraphDirectory,
  hasMybricksGraphFile,
  isMybricksGraphFile,
  getMybricksGraphDir,
  parseMybricksGraph,
  resolveGraphSourceFile,
  type FileLike,
} from '../../../utils/ai-code/graph'
import myContext from '../context'
import { randomUUID } from '../../../mix/utils/uuid'
import { agentTurnLifecycle } from '../../../mix/sandbox/agent-turn-lifecycle'
import { createDesignerLoading } from '../../../mix/sandbox'
import { createHttpPageAnalysis } from './page-analysis'
import { undoRedoManager } from '../../../mix/editors/undoRedo'
import { Events } from '../../../utils/events'

function formatParsedElementChipMessage({ message, chips }: { message: string; chips: Array<{ id: string; data?: any }> }): string {
  let resolved = message;
  const infoBlocks: string[] = [];

  for (const chip of chips) {
    const inlineText = typeof chip.data?.inlineText === 'string' ? chip.data.inlineText : '';
    const detailText = typeof chip.data?.detailText === 'string' ? chip.data.detailText : '';
    resolved = resolved.split(`[[chip:${chip.id}]]`).join(inlineText || detailText || '');
    if (detailText) {
      infoBlocks.push(detailText);
    }
  }

  if (!infoBlocks.length) return resolved;
  return `${resolved}\n\n${infoBlocks.join('\n\n')}`;
}

/**
 * @任务 mention 的候选来源：直接读 `context.tasksContent`（同步字段，
 * 每次任务面板更新都会同步写入），每次唤起 @ 菜单/输入 @ 都会重新调用，
 * 天然拿到最新任务列表，不需要额外的事件桥接。
 * 任务名本身可读性已经足够，直接用任务名做 chip id；format 只做占位符替换，
 * 不额外拼接 detail/summary 之类的后置信息块。
 */
function buildTaskMentionProvider() {
  return {
    id: 'task',
    label: '任务',
    // 显式传空串（而非不传）以覆盖菜单默认的 @ 图标；不传的话 Sender 会 fallback 到内置 AtSign 图标。
    icon: '',
    menu: () => {
      const tasks = parseTasksForNotify(context.tasksContent ?? '')
      return tasks.map((task) => ({
        id: task.title,
        label: task.title,
        data: task,
      }))
    },
    chip: {
      type: 'task',
      render: (data: UserTaskInfo) => ({ content: `@任务:${data?.title ?? ''}` }),
      format: ({ message, chips }: { message: string; chips: Array<{ id: string; data?: UserTaskInfo }> }) => {
        let resolved = message
        for (const chip of chips) {
          resolved = resolved.split(`[[chip:${chip.id}]]`).join(`@任务:${chip.data?.title ?? chip.id}`)
        }
        return resolved
      },
    },
  }
}


let registerSuccess = false

const LOCAL_FILES_LIST_ENDPOINT = '/lingchuang/api/files/list'
const LOCAL_FILES_READ_ENDPOINT = '/lingchuang/api/files/read'
const LOCAL_FILES_UPDATE_ENDPOINT = '/lingchuang/api/update'
const LOCAL_FILES_DELETE_ENDPOINT = '/lingchuang/api/delete-files'
const LOCAL_COMMANDS_ENDPOINT = '/lingchuang/api/commands'
const INTERACTIVE_SCRIPTS_PATH = '.lingchuang/display-mock/interactive-scripts.yaml'

export const localFileEvents = new Events<{ interactiveScriptsUpdated: void; filesChanged: void }>()

function isInteractiveScriptsPath(path: string): boolean {
  return path === INTERACTIVE_SCRIPTS_PATH || path.endsWith(`/${INTERACTIVE_SCRIPTS_PATH}`)
}

type LocalFile = {
  path: string
  content: string
}

type LocalFileEntry = {
  path: string
  type: 'file' | 'directory'
  size?: number
}

type LocalCommandResult = {
  stdout: string
  stderr?: string
  exitCode: number
  metadata?: Record<string, unknown>
}

type AgentSandboxCommandOptions = {
  cwd?: string
  env?: Record<string, string>
  inheritEnv?: boolean
  timeoutMs?: number
  signal?: AbortSignal
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
}

export const AUDIT_REVIEW_ROOT = '.lingchuang'
export function getDocumentRoot(): string {
  const configured = ((window as any).__LINGCHUANG_CONFIG__?.configDirName ?? (window as any)._sandbox_?.config?.configDirName)
  const root = typeof configured === 'string' ? configured.trim().replace(/^\/+|\/+$/g, '') : ''
  return root || AUDIT_REVIEW_ROOT
}
const AUDIT_STATE_LABELS: Record<AuditState, string> = {
  [-1]: '禁止上线',
  0: '需要修复',
  1: '允许上线',
}

function toError(error: unknown, fallbackMessage: string): Error {
  return error instanceof Error ? error : new Error(typeof error === 'string' ? error : fallbackMessage)
}

function getAuditSection(review: string, title: string): AuditSection {
  const escapedTitle = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sectionMatch = review.match(new RegExp('^## ' + escapedTitle + '\\s*\\n```ya?ml\\s*\\n([\\s\\S]*?)\\n```', 'm'))
  if (!sectionMatch) {
    throw new Error(`审查报告缺少「${title}」章节的 YAML 元信息`)
  }

  let metadata: unknown
  try {
    metadata = parseYaml(sectionMatch[1])
  } catch (error) {
    throw new Error(`审查报告「${title}」章节的 YAML 无法解析：${toError(error, '未知错误').message}`)
  }

  if (!metadata || typeof metadata !== 'object') {
    throw new Error(`审查报告「${title}」章节的 YAML 元信息格式无效`)
  }

  const { state, desc } = metadata as { state?: unknown; desc?: unknown }
  if (state !== -1 && state !== 0 && state !== 1) {
    throw new Error(`审查报告「${title}」章节的 state 必须是 -1、0 或 1`)
  }
  if (typeof desc !== 'string' || !desc.trim()) {
    throw new Error(`审查报告「${title}」章节缺少 desc`)
  }

  return { state, desc }
}

function formatAuditDetail(review: string): string {
  return review.replace(/^(## [^\n]+)\s*\n```ya?ml\s*\n([\s\S]*?)\n```/gm, (block, heading: string, yaml: string) => {
    try {
      const metadata = parseYaml(yaml) as { state?: unknown; desc?: unknown }
      if (
        !metadata
        || typeof metadata !== 'object'
        || (metadata.state !== -1 && metadata.state !== 0 && metadata.state !== 1)
        || typeof metadata.desc !== 'string'
        || !metadata.desc.trim()
      ) {
        return block
      }

      return `${heading}\n\n**评估状态：${AUDIT_STATE_LABELS[metadata.state]}**\n\n${metadata.desc.trim()}`
    } catch {
      return block
    }
  })
}

export async function getCurrentBranch(): Promise<string | undefined> {
  const result = await executeLocalShellCommand('git branch --show-current', { timeoutMs: 10_000 })
  if (result.exitCode !== 0) return undefined
  const branch = result.stdout.trim()
  return branch ? branch.replace(/[^a-zA-Z0-9]/g, '_') : undefined
}

async function getCurrentAuditReviewPath(): Promise<string> {
  const branch = await getCurrentBranch().catch(() => undefined)
  return branch ? `${getDocumentRoot()}/${branch}/reviews/REVIEW.md` : `${getDocumentRoot()}/reviews/REVIEW.md`
}

export async function getCurrentTasksPath(): Promise<string> {
  const branch = await getCurrentBranch().catch(() => undefined)
  return branch ? `${getDocumentRoot()}/${branch}/tasks/TASKS.md` : `${getDocumentRoot()}/tasks/TASKS.md`
}

async function readAuditReview(): Promise<string> {
  const reviewPath = await getCurrentAuditReviewPath()

  const review = (await readLocalFiles([reviewPath]))[0]
  if (!review) {
    throw new Error(`当前分支未生成影响评估：${reviewPath}`)
  }
  return review.content
}

function parseAuditResult(review: string): AuditResult {
  return {
    process: getAuditSection(review, '总体结论'),
    scope: getAuditSection(review, '影响范围'),
    detail: formatAuditDetail(review),
  }
}

async function resolveAuditResult(): Promise<AuditResult> {
  try {
    const review = await readAuditReview()
    const auditInfo = parseAuditResult(review)
    console.log('auditReview', auditInfo)
    return auditInfo
  } catch (error) {
    throw toError(error, '审查报告解析失败')
  }
}

async function syncInitialAuditInfo(): Promise<void> {
  if (hasActiveAuditTransaction()) return
  try {
    const review = await readAuditReview()
    context.setReviewContent(review)
  } catch {
    context.setReviewContent(null)
  }
}

async function syncUpdatedAuditInfo(files: LocalFile[]): Promise<void> {
  const tasksPath = await getCurrentTasksPath()
  const tasksFile = files.find((file) => file.path === tasksPath)
  if (tasksFile) {
    context.setTasksContent(tasksFile.content)
    context.notifyUserTaskInfo(parseTasksForNotify(tasksFile.content))
  }

  if (hasActiveAuditTransaction()) return
  const reviewPath = await getCurrentAuditReviewPath()
  const reviewFile = files.find((file) => file.path === reviewPath)
  if (!reviewFile) return
  context.setReviewContent(reviewFile.content)
}

async function getResponseError(response: Response): Promise<string> {
  try {
    const body = await response.json() as { error?: unknown }
    if (typeof body.error === 'string') return body.error
  } catch {}
  return `Request failed: ${response.status}`
}

async function listLocalFiles(path = '', options: { recursive?: boolean } = {}): Promise<LocalFileEntry[]> {
  const params = new URLSearchParams({ path })
  if (options.recursive) params.set('recursive', 'true')
  const response = await fetch(`${LOCAL_FILES_LIST_ENDPOINT}?${params.toString()}`)
  if (!response.ok) throw new Error(await getResponseError(response))
  const payload = await response.json() as { entries?: unknown }
  if (!Array.isArray(payload.entries) || payload.entries.some((entry) => !entry || typeof entry !== 'object' || typeof (entry as LocalFileEntry).path !== 'string' || !['file', 'directory'].includes((entry as LocalFileEntry).type))) {
    throw new Error('Local file list returned an invalid response')
  }
  return payload.entries as LocalFileEntry[]
}

export async function readLocalFiles(paths: string[]): Promise<LocalFile[]> {
  if (!paths.length) return []
  const response = await fetch(LOCAL_FILES_READ_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths }),
  })
  if (response.status === 404) return []
  if (!response.ok) throw new Error(await getResponseError(response))
  const payload = await response.json() as { files?: unknown }
  if (!Array.isArray(payload.files) || payload.files.some((file) => !file || typeof file !== 'object' || typeof (file as LocalFile).path !== 'string' || typeof (file as LocalFile).content !== 'string')) {
    throw new Error('Local file read returned an invalid response')
  }
  return payload.files as LocalFile[]
}

export async function updateLocalFiles(files: Array<{ path: string; content: string }>): Promise<void> {
  const response = await fetch(LOCAL_FILES_UPDATE_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files }),
  })
  if (!response.ok) throw new Error(await getResponseError(response))
  localFileEvents.emit('filesChanged', undefined)
  if (files.some((file) => isInteractiveScriptsPath(file.path))) {
    localFileEvents.emit('interactiveScriptsUpdated', undefined)
  }
  await Promise.all([
    refreshLocalGraph(),
    syncUpdatedAuditInfo(files),
  ])
}

export async function deleteLocalFiles(paths: string[]): Promise<void> {
  const response = await fetch(LOCAL_FILES_DELETE_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths }),
  })
  if (!response.ok) throw new Error(await getResponseError(response))
  localFileEvents.emit('filesChanged', undefined)
  if (paths.some(isInteractiveScriptsPath)) {
    localFileEvents.emit('interactiveScriptsUpdated', undefined)
  }
  if (paths.includes(await getCurrentTasksPath())) {
    context.setTasksContent(null)
    context.notifyUserTaskInfo([])
  }
  await refreshLocalGraph()
}

export async function executeLocalShellCommand(command: string, options: AgentSandboxCommandOptions = {}): Promise<LocalCommandResult> {
  const response = await fetch(LOCAL_COMMANDS_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: options.signal,
    body: JSON.stringify({
      command,
      cwd: options.cwd,
      env: options.env,
      inheritEnv: options.inheritEnv,
      timeoutMs: options.timeoutMs,
    }),
  })
  if (!response.ok) return { stdout: await getResponseError(response), stderr: '', exitCode: 1 }
  if (!response.body) throw new Error('Local command did not return a stream')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let result: LocalCommandResult | undefined
  const consume = (line: string) => {
    if (!line) return
    const event = JSON.parse(line) as { type?: string; chunk?: unknown; stdout?: unknown; stderr?: unknown; exitCode?: unknown; timedOut?: unknown; aborted?: unknown; message?: unknown }
    if (event.type === 'stdout' && typeof event.chunk === 'string') options.onStdout?.(event.chunk)
    else if (event.type === 'stderr' && typeof event.chunk === 'string') options.onStderr?.(event.chunk)
    else if (event.type === 'error') throw new Error(typeof event.message === 'string' ? event.message : 'Local command failed')
    else if (event.type === 'result' && typeof event.stdout === 'string' && typeof event.stderr === 'string' && typeof event.exitCode === 'number') {
      result = { stdout: event.stdout, stderr: event.stderr, exitCode: event.exitCode, metadata: { timedOut: event.timedOut === true, aborted: event.aborted === true } }
    }
  }
  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      consume(buffer.slice(0, newline))
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
    if (done) break
  }
  if (buffer) consume(buffer)
  if (!result) throw new Error('Local command stream ended without a result')
  return result
}

// 用独立的临时 index 保存版本基线，避免把用户的修改暂存到真实 Git index。
let versionIndexPath: string | undefined

export async function captureVersionGitDiff(resetBaseline = false): Promise<string> {
  const shouldReset = resetBaseline || !versionIndexPath
  if (!versionIndexPath) {
    versionIndexPath = `/tmp/mybricks-local-iframe-version-${randomUUID()}.index`
  }

  // 重置时以 HEAD 为基线；否则以上次捕获后保存的临时 index 为基线。
  // 在基线副本上执行 git add -A，把新增文件也纳入本次 tree 比较。
  const currentIndexPath = `${versionIndexPath}.current`
  const command = shouldReset
    ? [
        'set -e',
        `rm -f '${currentIndexPath}'`,
        `GIT_INDEX_FILE='${currentIndexPath}' git read-tree HEAD`,
        `baseline_tree=$(git rev-parse HEAD^{tree})`,
      ]
    : [
        'set -e',
        `rm -f '${currentIndexPath}'`,
        `cp '${versionIndexPath}' '${currentIndexPath}'`,
        `baseline_tree=$(GIT_INDEX_FILE='${versionIndexPath}' git write-tree)`,
      ]

  // 比较两棵 tree 得到可用于版本回滚的 patch，再将当前快照保存为下次的基线。
  command.push(
    `GIT_INDEX_FILE='${currentIndexPath}' git add -A`,
    `current_tree=$(GIT_INDEX_FILE='${currentIndexPath}' git write-tree)`,
    `git diff-tree --no-ext-diff --no-color --binary -p "$baseline_tree" "$current_tree"`,
    `mv '${currentIndexPath}' '${versionIndexPath}'`,
  )
  const result = await executeLocalShellCommand(
    command.join('; '),
    { timeoutMs: 10_000 },
  )
  return result.stdout
}

async function compileLocalGraphFiles(localFiles: LocalFile[], configDirName: string): Promise<void> {
  // 每次扫描都是完整快照，移除已删除文档或旧路由的缓存。
  myContext.audit.clear()
  // local iframe 链路只编译 YAML graph；不启用 JSDoc/Babel 编译。
  const files: FileLike[] = localFiles.map(file => ({
    fileName: file.path,
  }))

  if (!hasMybricksGraphDirectory(files, configDirName) || !hasMybricksGraphFile(files, configDirName)) {
    return
  }

  for (const graphFile of localFiles) {
    if (!isMybricksGraphFile(graphFile.path, configDirName)) continue

    try {
      const graph = parseMybricksGraph(graphFile.content)
      const targetFileName = resolveGraphSourceFile(graphFile.path, graph, files)
      console.log('graph', graph)
      const notifyChangedValue = transformLocalIframeFormatForNotifyChanged(graph.data, targetFileName)
      console.log('notifyChangedValue', {
        id: graph.route,
        value: notifyChangedValue
      });

      if (graph.route) {
        myContext.audit.set({ path: graph.route, value: notifyChangedValue })
      }

      // console.log('[mybricks-graph][local-iframe] compiled data', {
      //   graphFileName: graphFile.path,
      //   sourceFileName: graph.fileName,
      //   data: graph.data,
      // })
      // console.log('[mybricks-graph][local-iframe] notifyChanged data', {
      //   fileName: targetFileName,
      //   value: notifyChangedValue,
      // })
      context.notifyChanged(graph.route, 'update', notifyChangedValue)
    } catch (error) {
      console.error('[mybricks-graph][local-iframe] graph compile failed', {
        graphFileName: graphFile.path,
        error,
      })
    }
  }
}

export async function refreshLocalGraph(): Promise<void> {
  const configDirName = getDocumentRoot()
  const graphDir = getMybricksGraphDir(configDirName)
  const entries = await listLocalFiles(graphDir, { recursive: true })
  const graphPaths = entries
    .filter((entry) => entry.type === 'file')
    .map((entry) => entry.path)
  const files = await readLocalFiles(graphPaths)
  await compileLocalGraphFiles(files, configDirName)
}

export function registerSandbox(comId: string) {
  if (registerSuccess) {
    return
  }
  registerSuccess = true
  const sandboxAPI = (window as any)._sandbox_;
  const connectToAI = sandboxAPI?.connectToAI;
  if (typeof connectToAI !== 'function') {
    // console.warn('[mix/sandbox] window._sandbox_.connectToAI not found, skipping sandbox registration');
    return;
  }
  registerTaskReferResolver(sandboxAPI)

  const loadingRef: { current: ReturnType<typeof createDesignerLoading> | null } = {
    current: null,
  };

  // const projectRef = getProjectRef(comId);
  // refreshProjectBaseline(comId, projectRef);

  const files = {
      list: listLocalFiles,
      async read(path: string) {
        return (await readLocalFiles([path]))[0] ?? null
      },
      readFiles: readLocalFiles,
      async write(file: LocalFile) {
        await updateLocalFiles([file])
      },
      writeFiles: updateLocalFiles,
      async remove(path: string) {
        await deleteLocalFiles([path])
      },
      removeFiles: deleteLocalFiles,
  }
  const agentSandbox = {
    files,
    commands: {
      execute: executeLocalShellCommand,
      sandboxDesc: '上述命令由文件系统代理运行，其他原始命令如 node、git 等会交给宿主 command transport 在真实命令环境下运行。',
    },
  }

  // 直接注册 AgentSandbox，避免通过 V1 getFiles() 全量加载文件内容。
  const { history, isRemoteAgent } = connectToAI(comId, {
    agentSandbox,
    understandAnyUI: createUnderstandAnyUI(comId, agentSandbox, refresh => localFileEvents.on('filesChanged', refresh)),
    tasksManager: createTasksManager(comId),
    pageAnalysis: createHttpPageAnalysis(),
    mentions: [buildTaskMentionProvider()],
    hooks: {
      async beforeRequest({ extra }) {
        console.log(10, 'hooks:beforeRequest', { extra })
        // (window as any).__vibeCodingCallbacks__?.onStart?.();
        
        loadingRef.current?.setExtra(extra);
        loadingRef.current?.setLock('lock');

        context.component?.events.emit('vibing', true);

        const gitDiff = await captureVersionGitDiff(true)
        const versionList = myContext.version.getList()

        if (!gitDiff) {
          // 没有 diff
          if (!versionList.length) {
            // 版本列表为空，注入初始化版本
            myContext.version.add({
              id: randomUUID(),
              label: `V${versionList.length}`,
              type: 'init',
              createdAt: Date.now(),
              diff: '',
            })
          }
        } else {
          if (!versionList.length) {
            // 版本列表为空，注入初始化版本
            myContext.version.add({
              id: randomUUID(),
              label: `V${versionList.length}`,
              type: 'init',
              createdAt: Date.now(),
              diff: '',
            })
          }

          // 有 diff 认为是手动修改
          // myContext.version.add({
          //   id: randomUUID(),
          //   label: `V${versionList.length}`,
          //   type: 'manual',
          //   createdAt: Date.now(),
          //   diff: gitDiff,
          // })
        }
      },
      async beforeTurn(params) {
        agentTurnLifecycle.onStart(comId)
        myContext.vibe.isVibing = true
        console.log(11, 'hooks:beforeTurn', params)
        const focusArea = (window as any)?._ai_focus_params_?.focusArea;
        const onProgress = (window as any)?._ai_focus_params_?.onProgress;
        // 先销毁上一实例，避免泄漏实例的事件监听残留
        loadingRef.current?.dispose();
        loadingRef.current = null;
        loadingRef.current = createDesignerLoading(comId, focusArea, { onProgress });
        // refreshProjectBaseline(comId, projectRef);


        try {
          undoRedoManager.rollbackAIBranchCommands()
          undoRedoManager.clearBranch()
        } catch (e) {
          console.log('报错', e)
        }
      },
      async afterTurn(turn: any) {
        // AI 已结束，先销毁 loading（幂等），再执行异步轮后处理
        loadingRef.current?.dispose();
        loadingRef.current = null;
        const gitDiff = await captureVersionGitDiff()
        const versionList = myContext.version.getList()

        console.log('afterTurn:gitDiff', gitDiff)

        if (gitDiff.includes(INTERACTIVE_SCRIPTS_PATH)) {
          localFileEvents.emit('interactiveScriptsUpdated', undefined)
        }

        if (gitDiff) {
          myContext.version.add({
            id: randomUUID(),
            turnId: turn.id,
            label: `V${versionList.length}`,
            type: 'ai',
            createdAt: Date.now(),
            diff: gitDiff,
          })
        }
        await agentTurnLifecycle.onComplete(comId, turn)
        myContext.vibe.isVibing = false
        // (window as any)._sendToAgent_source_ = null
        // turnLogs.turnID = turn.id
        // turnLogs.setLog({
        //   message: '[轮次/afterTurn] 本轮结束 — 开始执行轮后处理',
        // })
        // const data = context.component?.params?.data;

        // Array.from(context.chipPromiseIds).forEach((id) => {
        //   context.chipPromiseIds.delete(id)
        //   context.component!.actions!.promiseCancel(id)
        // })

        // const visualAICommit = takePendingVisualAICommit(comId)
        // let sourceChanged = false
        // if (history && !isRemoteAgent && data && typeof data === 'object') {
        //   sourceChanged = await persistAiVersionAfterTurn(comId, history, data, turn, {
        //     visualBranchBeforeFiles: visualAICommit?.beforeFiles,
        //     visualStyleOverlays: visualAICommit?.styleOverlays,
        //   });
        // }
        // if (visualAICommit) {
        //   // remote Agent 会实时回写源码；客户端虽不保存版本，也不能回滚画布上的结果。
        //   if (!sourceChanged && !isRemoteAgent) {
        //     undoRedoManager.rollbackAIBranchCommands()
        //   }
        //   undoRedoManager.clearBranch()
        // }

        loadingRef.current?.dispose();
        loadingRef.current = null;

        context.component?.events.emit('vibing', false);
      },
      async afterTurnSummary(turn, summary: string) {
        console.log(13, 'hooks:afterTurnSummary', {
          turn,
          summary
        })

        if (summary) {
          myContext.version.update(turn.id, {
            summary
          })
        }

        // turnLogs.setLog({
        //   message: '[轮次/afterTurnSummary] 收到 summary 回调 — 开始更新版本摘要',
        //   summary
        // });
        // if (isRemoteAgent) {
        //   turnLogs.setLog({
        //     message: '[轮次/afterTurnSummary] remote Agent 版本由服务端更新 — 跳过客户端写入',
        //   });
        //   return
        // }
        // if (!history || !turn?.id) {
        //   turnLogs.setLog({
        //     message: '[轮次/afterTurnSummary] 已中止 — history 存储或 turn.id 不可用',
        //   });
        //   return
        // };

        // if (TURNS_WITH_MANUAL_VISUAL_VERSION.delete(turn.id)) {
        //   turnLogs.setLog({
        //     message: '[轮次/afterTurnSummary] 视觉分支未检测到 AI 源码修改，跳过 AI 摘要覆盖',
        //   });
        //   return
        // }

        // const target = TURNID_TO_RECORD[turn.id]

        // if (!target) {
        //   turnLogs.setLog({
        //     message: '[轮次/afterTurnSummary] 已中止 — 未找到 turn.id 对应的版本记录',
        //   });
        //   return
        // };

        // turnLogs.setLog({
        //   message: '[轮次/afterTurnSummary] 正在更新历史存储中的版本摘要',
        // });

        // await history.updateVersion(target.id, { summary });

        // turnLogs.setLog({
        //   message: '[轮次/afterTurnSummary] 版本摘要更新成功 — 通知 UI',
        // });

        // target.summary = summary

        // // 通知 UI
        // context.notifyVersionsChange(target);
      },
    },
    chips: {
      understand: { def: understandChipDef },
      change: { def: {
        type: 'change',
        render: (data: { title: string }) => ({ content: taskPanelI18n.changeChipLabel(data?.title ?? '') }),
        format: ({ message, chips }: { message: string; chips: Array<{ id: string; data?: { id: string; title: string; desc: string; file?: string } }> }) => chips.reduce((result, chip) => {
          const data = chip.data
          return result.split(`[[chip:${chip.id}]]`).join(data ? taskPanelI18n.changeChipText(data.id, data.title, data.desc, data.file ?? '') : '')
        }, message),
      } },
      risk: { def: {
        type: 'risk',
        render: (data: { title: string }) => ({ content: taskPanelI18n.riskChipLabel(data?.title ?? '') }),
        format: ({ message, chips }: { message: string; chips: Array<{ id: string; data?: { title: string; changeId: string; desc: string; file?: string; severity: string; next?: string; cat?: string } }> }) => chips.reduce((result, chip) => {
          const data = chip.data
          return result.split(`[[chip:${chip.id}]]`).join(data ? taskPanelI18n.riskChipText(data.changeId, data.title, data.desc, data.file ?? '', data.severity, data.next ?? '', data.cat ?? '') : '')
        }, message),
      } },
      ['element-move']: {
        def: {
          type: 'element-move',
          format: formatParsedElementChipMessage,
        },
        onRemove(params) {
          context.chipPromiseIds.delete(params.id)
          context.component!.actions!.promiseCancel(params.id)
        }
      },
      ['element-text-update']: {
        def: {
          type: 'element-text-update',
          format: formatParsedElementChipMessage,
        },
        onRemove(params) {
          context.chipPromiseIds.delete(params.id)
          context.component!.actions!.promiseCancel(params.id)
        }
      },
      ['element-delete']: {
        def: {
          type: 'element-delete',
          format: formatParsedElementChipMessage,
        },
        onRemove(params) {
          context.chipPromiseIds.delete(params.id)
          context.component!.actions!.promiseCancel(params.id)
        }
      },
      ['element-style-update']: {
        def: {
          type: 'element-style-update',
          format: formatParsedElementChipMessage,
        },
        onRemove(params) {
          context.chipPromiseIds.delete(params.id)
          context.component!.actions!.promiseCancel(params.id)
        }
      },
      ['element-image-update']: {
        def: {
          type: 'element-image-update',
          format: formatParsedElementChipMessage,
        },
        onRemove(params) {
          context.chipPromiseIds.delete(params.id)
          context.component!.actions!.promiseCancel(params.id)
        }
      },
      ['element-svg-update']: {
        def: {
          type: 'element-svg-update',
          format: formatParsedElementChipMessage,
        },
        onRemove(params) {
          context.chipPromiseIds.delete(params.id)
          context.component!.actions!.promiseCancel(params.id)
        }
      },
      ['element-test']: {
        def: {
          type: 'element-test',
          format: formatParsedElementChipMessage,
        },
      },
      ['element-insert']: {
        def: {
          type: 'element-insert',
          format: formatParsedElementChipMessage,
        },
      }
    }
  }) ?? {};


  // 注册完成后主动扫描一次本地工程；getFiles 之外的首次生命周期也需要
  // 让已有的 .lingchuang/graph 文档尽早同步到设计器。
  void refreshLocalGraph().catch((error) => {
    console.error('[mybricks-graph][local-iframe] initial compile failed', error)
  })
  void syncInitialAuditInfo()
}
