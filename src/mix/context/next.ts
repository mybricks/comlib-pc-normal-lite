import { transformVue } from '../../utils/ai-code/transform-vue'
import { Events } from "../../utils/events";
import { FileSystem } from "../../utils/ai-code/render/next-runtime/utils";
import { transformTsx, transformLess } from "../../utils/ai-code/transform-umd";
import { transformNewFormatForNotifyChanged } from "./notifyChanged"
import {
  findGraphForSourceFile,
  findSourceFile,
  getStoredJsDocMap,
  getMybricksGraphDir,
  hasMybricksGraphDirectory,
  hasMybricksGraphFile,
  isMybricksGraphFile,
  parseMybricksGraph,
  resolveGraphSourceFile,
} from "../../utils/ai-code/graph"
import { parseRequirement } from "../../utils/ai-code/md";
import { randomUUID } from '../utils/uuid'
import { getTimestamp } from "../../utils/time"
import config from './config'
import { validateSkillMd } from "../../utils/ai-code/render/mybricks/gui-card-next/validate-skill-md"
import { undoRedoManager } from '../editors/undoRedo'
import commonLang from '../../helpers/i18n/common'
import Audit from './audit'

const updateFileContent = ({ fileName, files, content }) => {
  const replaceFileName = fileName.replace(/^\//, '')
  const file = files.find((f) => f.fileName === replaceFileName);
  if (file) {
    // 更新
    Object.entries(content).forEach(([key, value]) => {
      file[key] = value;
    });
  } else {
    // 新增
    files.push({ fileName: replaceFileName, ...content });
  }
}

async function hashFileContent(content: string): Promise<string | undefined> {
  if (!globalThis.crypto?.subtle) return undefined
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(content),
  )
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function getRuntimeConfigDirName(): string | undefined {
  return (window as any).__LINGCHUANG_CONFIG__?.configDirName
    ?? (window as any)._sandbox_?.config?.configDirName
}

const printMybricksGraphCompilation = (
  graphFileName: string,
  graph: ReturnType<typeof parseMybricksGraph>,
  notifyFileName: string,
  notifyChangedValue: any,
) => {
  console.log('[mybricks-graph] compiled data', {
    graphFileName,
    sourceFileName: graph.fileName,
    data: graph.data,
  })
  console.log('[mybricks-graph] notifyChanged data', {
    fileName: notifyFileName,
    value: notifyChangedValue,
  })
}

export interface LogMessage {
  method: 'log' | 'info' | 'warn' | 'error';
  data: any[];
  timestamp: string;
  id: string;
  meta?: {
    bindings?: Record<string, any>;
  };
  _?: any
}

export interface ComDebugState {
  isDebugging: boolean;
  bottomTab: 'task' | 'source' | 'console' | 'version' | 'domain';
  bottomTabBeforeDebug: 'task' | 'source' | 'console' | 'version' | 'domain';
  logs: LogMessage[];
  logIdCounter: number;
}

type UserAction = {
  id: string;
  type: string;
  title: string;
  refElement: Element;
}

class Context {
  audit = new Audit(this)
  /** 组件 */
  component: {
    /** 数据源、各类api */
    params: any
    /** 通知引擎更新doc、上下锁 */
    actions: {
      loaded: (params?: any) => void;
      lock: (id: string, focus: any) => () => void
      unlock: (id: string, focus: any) => void
      notifyChanged: (...params: any) => void
      notifyPageStatus?: (path: string, status: any[] | null) => void
      notifyUserTaskInfo?: (tasks: UserTaskInfo[]) => void

      updatePages: (...params: any) => any
      updateDocs: (...params: any) => any

      promiseComplete: (...params: any) => void
      promiseCancel: (...params: any) => void

      // 推送用户事件
      addUserAction: (action: UserAction) => void
      // 删除用户事件
      removeUserAction: (id) => void
    }
    /** 事件 */
    events: Events<{
      /** 调试相关数据 */
      'debugTarget': any
      /** 文件变更 */
      'fileChange': any
      /** 运行时错误 */
      'runtimeError': Error | null
      /** 编译错误 */
      'compileError': any[]
      /** vibing状态 */
      'vibing': boolean
      /** 打开dos面板 */
      'openDocs': any
      /** 根据id渲染页面 */
      'showPage': string
      /** 根据id隐藏页面 */
      'hidePage': string
    }>;
  } | null = null

  private createComponentActions(actions: NonNullable<Context['component']>['actions']) {
    return {
      ...actions,
      addUserAction: (action: UserAction) => actions.addUserAction.call(actions, action),
      removeUserAction: (id: string) => actions.removeUserAction.call(actions, id),
    }
  }

  /** 全局事件 */
  events = new Events<{
    'componentReady': boolean
    'lowcodeViewReady': boolean
  }>();

  /** 设置组件 */
  setComponent({ params, actions }) {
    /**
     * [TODO] 这里观察下是不是设置一次就行了？
     * 多次调用，且actions可能是空对象
     */
    if (Object.keys(actions).length) {
      if (!this.component) {
        // @ts-ignore
        const events = new Events<Context['component']['events']>()
        this.component = {
          params,
          actions: this.createComponentActions(actions),
          events
        }
        this.events.emit('componentReady', true)
        events.on('debugTarget', (debugTarget: any) => {
          this.setComDebugging(!!debugTarget);
        }, false);
        events.on('fileChange', () => {
          events.emit('runtimeError', null);
        }, false);
      } else {
        this.component.params = params
        this.component.actions = this.createComponentActions(actions)
      }
    }
  }

  /** 通知引擎文档相关更新 */
  notifyChanged(filename?: string, changeType?: 'delete' | 'update', value?: any) {
    try {
      if (!filename) {
        this.component?.actions?.notifyChanged?.()
      } else {
        this.component?.actions?.notifyChanged?.(filename, changeType, value)
      }
    } catch {}
  }

  /** 注册完成时把已有的 graph YAML 逐页同步到设计器。 */
  notifyGraphDocuments() {
    const files = this.component?.params?.data?.files ?? []
    const configDirName = getRuntimeConfigDirName()

    for (const graphFile of files) {
      const fileName = typeof graphFile?.fileName === 'string' ? graphFile.fileName : ''
      if (!isMybricksGraphFile(fileName, configDirName) || typeof graphFile?.source !== 'string') continue

      try {
        const graph = parseMybricksGraph(decodeURIComponent(graphFile.source))
        const targetFileName = resolveGraphSourceFile(fileName, graph, files)
        const sourceFile = findSourceFile(targetFileName, files)
        const jsDocMap = getStoredJsDocMap(sourceFile)
        // Graph YAML 是页面文档的主数据；JSDoc 只在 graph 没有可用节点时兜底。
        const selectedData = Object.keys(graph.data).length > 0 ? graph.data : jsDocMap
        const notifyFileName = targetFileName || fileName
        const notifyChangedValue = transformNewFormatForNotifyChanged(selectedData, notifyFileName)

        console.log('[mybricks][non-local-iframe] initial audit graph sync', {
          graphFileName: fileName,
          filename: notifyFileName,
          value: notifyChangedValue,
        })
        this.audit.set({
          tsx: notifyFileName,
          jsDocMap,
          value: notifyChangedValue
        })
        this.notifyChanged(notifyFileName, 'update', notifyChangedValue)
      } catch (error) {
        console.error('[mybricks][non-local-iframe] initial audit graph sync failed', {
          graphFileName: fileName,
          error,
        })
      }
    }
  }

  /** 通知引擎更新用户任务列表。 */
  notifyUserTaskInfo(tasks: UserTaskInfo[]) {
    try {
      this.component?.actions?.notifyUserTaskInfo?.(tasks)
    } catch {}
  }

  /** 
   * @lowcode render 注册的插件信息，来自plugin-ai
   */
  plugins?: any

  /** 文件系统 */
  fileSystem?: FileSystem

  /** 记录当前 runtime 中每个文件最近一次非回退更新是否跳过了 fileSystem。 */
  private lastNonUndoNoUpdateFileSystem = new Map<string, {
    fileSystem?: FileSystem
    noUpdateFileSystem: boolean
  }>()

  private shouldUpdateRuntimeFileSystem(fileName: string, noUpdateFileSystem?: boolean, updateSource?: string) {
    const isUndo = updateSource === 'undo'
    const lastUpdate = this.lastNonUndoNoUpdateFileSystem.get(fileName)
    const lastNoUpdateFileSystem = (lastUpdate && lastUpdate?.fileSystem === this.fileSystem)
      ? lastUpdate.noUpdateFileSystem
      : undefined

    if (!isUndo) {
      this.lastNonUndoNoUpdateFileSystem.set(fileName, {
        fileSystem: this.fileSystem,
        noUpdateFileSystem: noUpdateFileSystem === true,
      })
    }

    return !noUpdateFileSystem || (isUndo && lastNoUpdateFileSystem === false)
  }

  /** 临时的，目前只有themes需要用到 */
  projectConfig: { themes?: any[]; } = {}

  /** 第三方图标组件注册表：source → (iconName → Component) */
  iconRegistry: Map<string, Map<string, any>> = new Map()

  registerIcons(source: string, icons: Record<string, any>): void {
    let pkg = this.iconRegistry.get(source)
    if (!pkg) {
      pkg = new Map()
      this.iconRegistry.set(source, pkg)
    }
    for (const [name, comp] of Object.entries(icons)) {
      if (comp != null) pkg.set(name, comp)
    }
  }

  /**
   * 解析组件实际应使用的主题。
   * 若组件未手动修改过主题（data._themesModified 为假），且项目配置了主题，则取项目主题第一个；
   * 否则取组件自身 data.themes 中 activeThemeId 对应的主题。
   */
  resolveActiveTheme() {
    const data = this.component!.params.data
    const projectThemes = this.projectConfig.themes;
    if (!data?._themesModified && projectThemes && projectThemes.length > 0) {
      return projectThemes[0];
    }
    const { activeThemeId, themes } = data?.themes ?? {};
    return themes?.find((t: any) => t.id === activeThemeId);
  }

  /** 临时支持获取画布dom列表 */
  getCanvasList() {
    const shadowRoot = document?.querySelector('#_mybricks-geo-webview_')?.shadowRoot
    if (!shadowRoot) return []
    return shadowRoot.querySelectorAll('[data-desn-page]')
  }

  /** 更新文件 */
  updateFile({ fileName, content, type, noUpdateFileSystem, updateSource }: any, options?: any) {
    // 现在只有 jsx、less、js 三种文件
    const aiCom = this.component!

    const aiComParams = aiCom.params;
    const files = aiComParams.data.files;
    const suffix = fileName.split('.').pop();
    const configDirName = getRuntimeConfigDirName()

    if (type === "delete") {
      if (updateSource !== 'rollback') {
        this.lastNonUndoNoUpdateFileSystem.set(fileName, {
          fileSystem: this.fileSystem,
          noUpdateFileSystem: false,
        })
      }

      const deleteIndex = files.findIndex((f) => f.fileName === fileName);
      const deletedFile = deleteIndex === -1 ? undefined : files[deleteIndex]
      const fileSystem = this.fileSystem
      if (fileSystem && deleteIndex !== -1) {
        fileSystem.delete(files[deleteIndex].fileName)
      }
      if (deleteIndex !== -1) {
        files.splice(deleteIndex, 1)
      }
      aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);

      if ( ['jsx', 'tsx', 'vue'].includes(suffix)) {
        this.notifyChanged(fileName, 'delete')
      }
      if (isMybricksGraphFile(fileName, configDirName)) {
        let graph
        try {
          graph = deletedFile?.source
            ? parseMybricksGraph(decodeURIComponent(deletedFile.source))
            : undefined
        } catch {}
        const targetFile = resolveGraphSourceFile(fileName, graph ?? { data: {} }, files)
        const sourceFile = findSourceFile(targetFile, files)
        const jsDocMap = getStoredJsDocMap(sourceFile)
        if (targetFile) {
          const value = transformNewFormatForNotifyChanged(jsDocMap, targetFile)
          this.audit.set({
            tsx: targetFile,
            jsDocMap,
            value
          })
          this.notifyChanged(targetFile, 'update', value)
        }
      }
      aiCom.events.emit('compileError', aiComParams.data._errors)
    } else {
      switch (suffix) {
        case 'jsx':
        case 'tsx':
        case 'vue':
          try {
            // 先检查固定目录；目录不存在时完全跳过 YAML 文档查找。
            const hasGraphFiles = hasMybricksGraphDirectory(files, configDirName) && hasMybricksGraphFile(files, configDirName)
            const { transformCode, jsDocMap } = fileName.endsWith('.vue')
              ? transformVue(content, fileName)
              : transformTsx(content, { fileName });
            const transformJsDoc = Object.fromEntries(jsDocMap)
            const graphEntry = hasGraphFiles
              ? findGraphForSourceFile(fileName, files, configDirName)
              : undefined
            // Graph YAML 是页面文档的主数据；JSDoc 只在没有可用 graph 数据时兜底。
            const graphData = graphEntry?.graph.data ?? {}
            const notifyData = Object.keys(graphData).length > 0
              ? graphData
              : transformJsDoc
            const notifyChangedValue = transformNewFormatForNotifyChanged(notifyData, fileName)
            this.audit.set({
              tsx: fileName,
              jsDocMap: transformJsDoc,
              value: notifyChangedValue
            })
            // if (notifyChangedValue.docs?.length) {
            //   notifyChangedValue.comments = notifyChangedValue.docs.map(({ refSelector }) => {
            //     return {
            //       refSelector,
            //       author: {
            //         name: "Leon"
            //       }
            //     }
            //   })
            // }
            if (graphEntry) {
              printMybricksGraphCompilation(
                graphEntry.fileName,
                graphEntry.graph,
                fileName,
                notifyChangedValue,
              )
            }
            this.notifyChanged(fileName, 'update', notifyChangedValue);
            updateFileContent({
              fileName,
              files,
              content: {
                source: encodeURIComponent(content),
                compiled: encodeURIComponent(transformCode),
                jsDocMap: encodeURIComponent(JSON.stringify(Object.fromEntries(jsDocMap)))
              }
            })
            aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);
            aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file);
            
            if (this.shouldUpdateRuntimeFileSystem(fileName, noUpdateFileSystem, updateSource)) {
              const fileSystem = this.fileSystem
              if (fileSystem) {
                const file = files.find((f) => f.fileName === fileName);
                fileSystem.update(fileName, {...file, filename: fileName })
              }
            }
          } catch (e: any) {
            console.error("[@transformTsx error]", e);
            updateFileContent({
              fileName,
              files,
              content: {
                source: encodeURIComponent(content)
              }
            })
            aiComParams.data._errors = [
              ...aiComParams.data._errors.filter(err => err.file !== fileName),
              {
                file: fileName,
                message: typeof e === 'string' ? e : (e?.message ?? e?.toString?.() ?? '未知错误'),
                type: 'compile'
              }
            ];
          }
          break;
        case 'less':
          try {
            const cssModule = transformLess(`.__mybricks_ai_module_id__ {${content}}`, fileName);
            updateFileContent({
              fileName,
              files,
              content: {
                source: encodeURIComponent(content),
                compiled: encodeURIComponent(JSON.stringify(cssModule))
              }
            });
            aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);

            const fileSystem = this.fileSystem
            if (fileSystem) {
              const file = files.find((f) => f.fileName === fileName);
              fileSystem.update(fileName, {...file, filename: fileName })
            }
          } catch (e: any) {
            // console.error("[@transformLess error]", e);
            updateFileContent({
              fileName,
              files,
              content: {
                source: encodeURIComponent(content),
              }
            });
            aiComParams.data._errors = [
              ...aiComParams.data._errors.filter(err => err.file !== fileName),
              {
                file: fileName,
                message: typeof e === 'string' ? e : (e?.message ?? e?.toString?.() ?? '未知错误'),
                type: 'compile'
              }
            ];
          }
          break;
        case 'js':
        case 'ts':
          try {
            const { transformCode } = transformTsx(content, { fileName })
            updateFileContent({
              fileName,
              files,
              content: {
                source: encodeURIComponent(content),
                compiled: encodeURIComponent(transformCode)
              }
            })
            aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);

            const fileSystem = this.fileSystem
            if (fileSystem) {
              const file = files.find((f) => f.fileName === fileName);
              fileSystem.update(fileName, {...file, filename: fileName })
            }
          } catch (e: any) {
            // console.error("[@transformTsx error]", e);
            updateFileContent({
              fileName,
              files,
              content: {
                source: encodeURIComponent(content),
              }
            })
            aiComParams.data._errors = [
              ...aiComParams.data._errors.filter(err => err.file !== fileName),
              {
                file: fileName,
                message: typeof e === 'string' ? e : (e?.message ?? e?.toString?.() ?? '未知错误'),
                type: 'compile'
              }
            ];
          }

          this.notifyChanged();
          break;
        case 'yaml':
        case 'yml':
          {
            const graphDir = getMybricksGraphDir(configDirName)
            const isGraphFile = isMybricksGraphFile(fileName, configDirName)
            console.log('[mybricks][non-local-iframe] audit graph routing', {
              fileName,
              configDirName,
              graphDir,
              isGraphFile,
            })
            if (isGraphFile) {
            try {
              const graph = parseMybricksGraph(content)
              updateFileContent({
                fileName,
                files,
                content: {
                  source: encodeURIComponent(content),
                  compiled: graph.data,
                  graphFileName: graph.fileName,
                }
              })
              aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName)

              const targetFileName = resolveGraphSourceFile(fileName, graph, files)
              const sourceFile = findSourceFile(targetFileName, files)
              const jsDocMap = getStoredJsDocMap(sourceFile)
              const notifyFileName = targetFileName || fileName
              // 由 YAML updateFile 触发时，刚解析的 graph 是主数据；JSDoc 仅在 graph
              // 没有可用节点时兜底，避免缓存覆盖本次 YAML 编辑。
              const selectedData = Object.keys(graph.data).length > 0 ? graph.data : jsDocMap
              const notifyChangedValue = transformNewFormatForNotifyChanged(selectedData, notifyFileName)
              this.audit.set({
                tsx: notifyFileName,
                jsDocMap,
                value: notifyChangedValue
              })

              if (hasMybricksGraphDirectory(files, configDirName) && hasMybricksGraphFile(files, configDirName)) {
                printMybricksGraphCompilation(fileName, graph, notifyFileName, notifyChangedValue)
              }

              const fileSystem = this.fileSystem
              if (fileSystem) {
                const file = files.find((f) => f.fileName === fileName);
                fileSystem.update(fileName, { ...file, filename: fileName })
              }
              console.log('[mybricks][non-local-iframe] notifyChanged', {
                filename: notifyFileName,
                changeType: 'update',
                value: notifyChangedValue,
                graphFileName: fileName,
                targetFileName,
              })
              this.notifyChanged(notifyFileName, 'update', notifyChangedValue)
            } catch (e: any) {
              updateFileContent({
                fileName,
                files,
                content: { source: encodeURIComponent(content) }
              })
              aiComParams.data._errors = [
                ...aiComParams.data._errors.filter(err => err.file !== fileName),
                {
                  file: fileName,
                  message: typeof e === 'string' ? e : (e?.message ?? e?.toString?.() ?? 'YAML 文档解析失败'),
                  type: 'compile'
                }
              ]
            }
            break
            }
          }
        case 'txt':
        case 'json':
        case 'md':
          updateFileContent({
            fileName,
            files,
            content: {
              source: encodeURIComponent(content),
            }
          });

          const frontendMode = config.getFrontendMode()
          if (frontendMode === 'gui_card' && fileName.endsWith('/SKILL.md')) {
            const skillMdErrors = validateSkillMd(fileName, content)
            aiComParams.data._errors = [
              ...aiComParams.data._errors.filter((err: any) => err.file !== fileName),
              ...skillMdErrors,
            ]
          } else {
            aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);
          }

          const fileSystem = this.fileSystem
          if (fileSystem) {
            const file = files.find((f) => f.fileName === fileName);
            fileSystem.update(fileName, {...file, filename: fileName })
          }
          this.notifyChanged();
          break;
        default:
          updateFileContent({
            fileName,
            files,
            content: {
              source: encodeURIComponent(content),
            }
          });
          break;
      }

      if (fileName === "requirement.md") {
        try {
          updateFileContent({
            fileName,
            files,
            content: {
              source: encodeURIComponent(content),
              compiled: parseRequirement(content),
            }
          })
        } catch (e) {
          // console.error("[@parseRequirement error]", e);
        }
      }

      aiCom.events.emit("compileError", aiComParams.data._errors)
    }

    aiCom.events?.emit('fileChange', null);
    if (options?.init) {
      // 初始化不触发变更
      return
    }

    (window as any)._mybricksOnEdit_?.();
    aiComParams?.notify?.edit();
  }

  /** 版本记录API */
  history: any

  /** connectToAI 返回值 */
  connectToAIRef: {
    disabledHandler: {
      isDisabled: () => boolean
      message: (tip: string | {
        type: "info" | "warn";
        content: string;
      }) => void
    }
  } = {
    disabledHandler: {
      isDisabled: () => false,
      message: () => {}
    }
  }

  /** 仅 remote Agent 注入的实时文件系统能力。 */
  remoteFs?: {
      applyOperations: (operations: Array<
        | { type: 'write'; path: string; content: string; baseHash?: string | null }
        | { type: 'delete'; path: string; baseHash?: string | null }
      >) => Promise<{
        conflicts: Array<{
          path: string
          current: { path: string; content: string } | null
        }>
      }>
  }

  /** 注册的回滚方法 */
  rollback: any

  /** 注册的版本 diff 方法 */
  diff: any

  /** 版本 */
  version!: Version

  /** 手动编辑保存后，添加 manual 类型版本记录。 */
  async saveManualVersion(updateFiles: string[]): Promise<void> {
    if (!await this.syncManualFilesToRemoteFs(updateFiles)) return
    this.saveVisualEditVersion(updateFiles, 'manual')
  }

  /**
   * 手动提交前同步本次变更到 remote FS，不创建版本。
   * 有可视化分支时，用 cancel 会回到的 branchInitialFiles 做 baseHash；
   * 没有分支快照则直写。冲突时静默放弃本次保存，不修改本地文件。
   */
  async syncManualFilesToRemoteFs(updateFiles: string[]): Promise<boolean> {
    const remoteFs = this.remoteFs
    const fileNames = [...new Set(updateFiles)]
    if (!remoteFs || !fileNames.length) {
      return true
    }

    const files = this.component?.params?.data?.files ?? []
    const beforeFiles = undoRedoManager.getBranchInitialFiles()
    const beforeMap = beforeFiles
      ? new Map(beforeFiles.map((file) => [file.path, file.content]))
      : null

    const operations = await Promise.all(
      fileNames.map(async (path) => {
        const file = files.find((item: any) => item.fileName === path)
        const baseHash = !beforeMap
          ? undefined
          : beforeMap.has(path)
            ? await hashFileContent(beforeMap.get(path) ?? '')
            : null

        if (!file?.source) {
          return {
            type: 'delete' as const,
            path,
            ...(baseHash !== undefined ? { baseHash } : {}),
          }
        }

        return {
          type: 'write' as const,
          path,
          content: decodeURIComponent(file.source),
          ...(baseHash !== undefined ? { baseHash } : {}),
        }
      }),
    )

    try {
      const { conflicts } = await remoteFs.applyOperations(operations)
      return conflicts.length === 0
    } catch (error) {
      // 不能因 remote FS 暂不可用阻断已有的手动版本保存流程。
      console.warn('[remote-fs] failed to apply manual file operations', error)
      return true
    }
  }

  /** 可视化编辑提交后保存版本，可标记为手动或 AI 修改。 */
  saveVisualEditVersion(
    updateFiles: string[],
    type: 'manual' | 'ai',
    turnId = '',
  ): VersionRecord | undefined {
    const history = this.history
    if (!history) return;

    const data = this.component!.params?.data;
    const files = (data?.files ?? [])
      .filter((f: any) => f.source)
      .map((f: any) => ({
        path: f.fileName,
        content: decodeURIComponent(f.source),
      }));

    const version = this.version
    const total = version.total
    // 版本号 +1
    version.total = total + 1

    // 新增版本记录
    const record: VersionRecord = {
      id: randomUUID(),
      turnId,
      label: `V${total}`,
      type,
      createdAt: Date.now(),
    };

    const summary = `${commonLang.updateFiles}:` +
      updateFiles.reduce((pre, filename) => {
        return pre + `\n- ${filename}`
      }, '')

    version.addPromiseTask(async () => {
      await history.addVersion(record, files);
      await history.updateVersion(record.id, {
        summary
      })
    })

    const versionRecord = {
      ...record,
      summary
    }
    this.notifyVersionsChange(versionRecord);
    return versionRecord
  }

  tasksContent: string | null = null
  reviewContent: string | null = null
  tasksEvents: Events<{ 'change': string | null }> = new Events()
  reviewEvents: Events<{ 'change': string | null }> = new Events()

  /** 组件 ID，用于向 AI agent 发送消息 */
  comId?: string

  setTasksContent(content: string | null): void {
    this.tasksContent = content
    this.tasksEvents.emit('change', content)
  }

  setReviewContent(content: string | null): void {
    this.reviewContent = content
    this.reviewEvents.emit('change', content)
  }

  /**
   * 版本管理
   */
  versionStateEvents: Events<{ 'change': VersionRecord }> = new Events();

  /**
   * 通知 UI 版本列表变更（统一入口，避免每处都写 emit）。
   * sandbox 在 addVersion / rollback 等操作完成后调用此方法。
   */
  notifyVersionsChange(version: VersionRecord): void {
    this.versionStateEvents.emit('change', version);
  }
  
  /** 每次状态变更通知 LowcodeView 重新读取 */
  comDebugStateEvents: Events<{ 'change': ComDebugState }> = new Events();

  /** 每个组件的调试/日志状态，keyed by componentId */
  comDebugStateMap: ComDebugState = {
    isDebugging: false,
    bottomTab: 'version',
    bottomTabBeforeDebug: 'version',
    logs: [],
    logIdCounter: 0,
  };

  setComDebugging(isDebugging: boolean) {
    const state = this.comDebugStateMap;
    state.isDebugging = isDebugging;
    if (isDebugging) {
      // 启动调试：自动切到控制台
      state.bottomTab = 'console';
      state.logs = [{
        id: 'start',
        timestamp: getTimestamp(),
        data: [commonLang['console.start.data']],
        method: 'log',
        _: {}
      }];
    } else {
      // 取消调试：清空日志，恢复调试开始前的面板
      state.logs = [];
      state.logIdCounter = 0;
      state.bottomTab = state.bottomTabBeforeDebug;
    }
    this.notifyComDebugState();
  }

  /** 清空日志 */
  clearComLogs() {
    const state = this.comDebugStateMap;
    state.logs = [];
    state.logIdCounter = 0;
    this.notifyComDebugState();
  }

  /** 设置底部lowcodeview展示面板 */
  setComBottomTab(tab: 'task' | 'source' | 'console' | 'version' | 'domain') {
    const state = this.comDebugStateMap;
    state.bottomTab = tab;
    if (!(state.isDebugging && tab === 'console')) {
      state.bottomTabBeforeDebug = tab;
    }
    this.notifyComDebugState();
  }

  /** 通知更新 */
  private notifyComDebugState() {
    this.comDebugStateEvents.emit('change', this.comDebugStateMap);
  }


  /** 日志事件 */
  logEvents: Events<{
    'log': LogMessage;
  }> = new Events();

  /** 推送logger打印的日志 */
  pushLog(method: LogMessage['method'], data: any[], meta?: LogMessage['meta']) {
    const state = this.comDebugStateMap;
    const msg: LogMessage = {
      method,
      timestamp: getTimestamp(),
      data,
      id: String(++state.logIdCounter),
      meta,
    };
    state.logs = [...state.logs, msg];
    this.logEvents.emit('log', msg);
    this.notifyComDebugState();
  }

  chipPromiseIds = new Set<string>()
}

const nextContext = new Context()

export default nextContext

export interface VersionRecord {
  id: string;
  turnId?: string;
  label: string;
  type: 'ai' | 'manual' | 'rollback' | 'init';
  createdAt: number;
  summary?: string;
}

export interface UserTaskInfo {
  id: string;
  title: string;
  desc: string;
  /** TASKS.md 中的验证条件，用于任务引用 hover 卡片。 */
  verification?: string;
  /** TASKS.md 中的「交接给」；存在时验证通过后流转到待交接而非已完成。 */
  handoverTo?: string;
  state: 0 | 1 | 2 | 3;
  stateTitle: string;
  color: string;
}
export class Version {
  total: number
  promiseStack: Array<() => Promise<any>> = []
  running: boolean = false
  list: VersionRecord[] = [];
  constructor(total) {
    this.total = total
  }

  async runStack() {
    if (this.running) {
      return
    }
    this.running = true

    while (this.promiseStack.length) {
      // 取出最先加入的任务
      try {
        const task = this.promiseStack.shift()
        await task?.()
      } catch (e) {
        console.error('[runStack]', e)
      }
    }

    this.running = false
  }

  addPromiseTask(fn: () => Promise<void>) {
    this.promiseStack.push(fn)
    this.runStack()
  }
}

(window as any).__VIBE_COMPONENT_APIS__ = {
  hasUncommittedChanges: () => {
    return undoRedoManager.hasBranchHistory()
  }
}
