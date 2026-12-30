import { createVisualEditSession, getFileSnapshot } from '../editors/visualEditSession'
import { getShadowRoot } from '../../helpers/designer'
import type { UserTaskInfo } from '../tasks/types'
export type { UserTaskInfo } from '../tasks/types'
import { Events } from "../../utils/events";
import globalContext from '../global-context';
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
import config from './config'
import { validateSkillMd } from "../../utils/ai-code/render/mybricks/gui-card-next/validate-skill-md"
import { undoRedoManager } from '../editors/undoRedo'
import commonLang from '../../helpers/i18n/common'
import Audit from './audit'
import { updateComponentFiles } from '../agent/vibeCoding/tools/utils/files'
import type { ComponentFileItem } from '../agent/vibeCoding/tools/utils/files'
import { findTaskDocumentContent } from '../tasks/notify'
import { createContextDesigner } from './designer'
import type { ContextDesigner, ContextDesignerOptions } from './designer'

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

type UserAction = {
  id: string;
  type: string;
  title: string;
  refElement: Element;
}

export interface ContextOptions {
  getCanvasContainer?: (root: ShadowRoot) => ParentNode | null
  getVisualEditStyleRoot?: () => ShadowRoot
  designer?: ContextDesignerOptions
  config?: Partial<typeof config> | ((context: Context) => Partial<typeof config>)
}

export class Context {
  private readonly options: ContextOptions
  readonly config: typeof config
  private designerService?: ReturnType<typeof createContextDesigner>

  private getDesignerService() {
    if (!this.designerService) this.designerService = createContextDesigner(this, this.options.designer)
    return this.designerService
  }

  getDesigner(): ContextDesigner {
    return this.getDesignerService().designer
  }

  refreshDesigner(comId: string): void {
    this.getDesignerService().refresh(comId)
  }

  /** 当前 context 管理范围内的源码文件，source 保持 URI 编码格式。 */
  getSourceFiles(): Array<{ fileName: string; source: string; [key: string]: any }> {
    return this.component?.params?.data?.files ?? []
  }

  /** 独立的源码快照，包含空文件，不依赖 data 对象引用。 */
  getSourceSnapshot(): Map<string, string> {
    return new Map(this.getSourceFiles().map(file => [
      typeof file.fileName === 'string' ? file.fileName : '',
      typeof file.source === 'string' ? file.source : '',
    ]))
  }

  /** 批量写入沿用原有事务校验、编译、文档失效和错误收集逻辑。 */
  updateSourceFiles(files: ComponentFileItem[], options?: any) {
    return updateComponentFiles(files, this.component?.params?.id ?? '', this, options)
  }

  /** 任务文档的选择与持久化归属由 context 决定。 */
  getTaskFileContent(): string | null {
    return findTaskDocumentContent(this.getSourceFiles(), {
      configDirName: getRuntimeConfigDirName(),
      fallbackRoot: '.agent',
    })
  }

  setTaskVersionIds(taskIds: string[], versionId: string): void {
    const data = this.component?.params?.data
    if (!data || !taskIds.length) return
    data.taskVersionIds = {
      ...data.taskVersionIds,
      ...Object.fromEntries(taskIds.map(id => [id, versionId])),
    }
    ;(window as any)._mybricksOnEdit_?.({ autoSave: true })
  }

  audit = new Audit(this)
  readonly visualEditSession = createVisualEditSession({
    getFiles: () => this.component?.params?.data?.files ?? [],
    updateFile: update => this.updateFile(update),
    saveManualVersion: files => this.saveManualVersion(files),
    saveVisualEditVersion: (files, type, turnId) => this.saveVisualEditVersion(files, type, turnId),
    getStyleRoot: () => (this.options.getVisualEditStyleRoot ?? getShadowRoot)(),
  })

  constructor(options: ContextOptions | (() => ShadowRoot) = {}) {
    this.options = typeof options === 'function' ? { getVisualEditStyleRoot: options } : options
    const overrides = typeof this.options.config === 'function' ? this.options.config(this) : this.options.config
    this.config = Object.assign(Object.create(config), overrides)
  }
  /** 组件 */
  component: {
    /** 数据源、各类api */
    params: any
    /** 通知引擎更新doc、上下锁 */
    actions: {
      loaded: (params?: any) => void;
      lock: (id: string, focus?: any) => () => void
      unlock: (id: string, focus?: any) => void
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

  /** 组件就绪事件 */
  events = new Events<{
    'componentReady': boolean
  }>();

  /** 设置组件 */
  setComponent({ params, actions }) {
    // [NEXT TODO] 实现多实例时，不能通过这里注册
    undoRedoManager.setFileSnapshotProvider(() => getFileSnapshot(this.component?.params?.data?.files ?? []))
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
          globalContext.setDebugging(!!debugTarget, commonLang['console.start.data']);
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

        // console.log('[mybricks][non-local-iframe] initial audit graph sync', {
        //   graphFileName: fileName,
        //   filename: notifyFileName,
        //   value: notifyChangedValue,
        // })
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

  private legacyFileSystem?: FileSystem
  private readonly runtimeFileSystems = new Map<FileSystem, {
    includesFile?: (fileName: string) => boolean
    beforeFileChange?: () => void
  }>()
  private readonly runtimeErrors = new Map<string, Error>()

  /** 兼容仍通过组件 context 访问文件系统的编辑器和设计器。 */
  get fileSystem(): FileSystem | undefined {
    return this.getRuntimeFileSystems()[0]
  }

  set fileSystem(fileSystem: FileSystem | undefined) {
    this.legacyFileSystem = fileSystem
  }

  getRuntimeFileSystems(fileName?: string): FileSystem[] {
    return this.runtimeFileSystems.size
      ? Array.from(this.runtimeFileSystems).filter(([, { includesFile }]) =>
        fileName === undefined || !includesFile || includesFile(fileName)).map(([fileSystem]) => fileSystem)
      : this.legacyFileSystem ? [this.legacyFileSystem] : []
  }

  reportRuntimeError(runtimeKey: string, error: Error | null): void {
    if (error) this.runtimeErrors.set(runtimeKey, error)
    else this.runtimeErrors.delete(runtimeKey)
  }

  getRuntimeErrors(): Error[] {
    return Array.from(this.runtimeErrors.values())
  }

  /** 每个 RuntimeCard 独立注册，卸载时仅移除自己的文件系统。 */
  registerRuntimeFileSystem(fileSystem: FileSystem, includesFile?: (fileName: string) => boolean, beforeFileChange?: () => void): () => void {
    this.runtimeFileSystems.set(fileSystem, { includesFile, beforeFileChange })
    return () => { this.runtimeFileSystems.delete(fileSystem) }
  }

  /** 每个文件系统独立记录可视化编辑的热更新策略，避免重挂载后继承旧状态。 */
  private lastNonUndoNoUpdateFileSystem = new WeakMap<FileSystem, Map<string, boolean>>()

  private shouldUpdateRuntimeFileSystem(fileSystem: FileSystem, fileName: string, noUpdateFileSystem?: boolean, updateSource?: string) {
    let updates = this.lastNonUndoNoUpdateFileSystem.get(fileSystem)
    if (!updates) {
      updates = new Map()
      this.lastNonUndoNoUpdateFileSystem.set(fileSystem, updates)
    }
    const isUndo = updateSource === 'undo'
    const lastNoUpdateFileSystem = updates.get(fileName)
    if (!isUndo) updates.set(fileName, noUpdateFileSystem === true)
    return !noUpdateFileSystem || (isUndo && lastNoUpdateFileSystem === false)
  }

  /**
   * 解析组件实际应使用的主题。
   * 若组件未手动修改过主题（data._themesModified 为假），且项目配置了主题，则取项目主题第一个；
   * 否则取组件自身 data.themes 中 activeThemeId 对应的主题。
   */
  resolveActiveTheme(data = this.component!.params.data) {
    const projectThemes = globalContext.projectConfig.themes;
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
    const container = this.options.getCanvasContainer
      ? this.options.getCanvasContainer(shadowRoot)
      : shadowRoot
    return container?.querySelectorAll('[data-desn-page]') ?? []
  }

  /** Less 源码更新后，重新编译引用该文件的入口（包括间接引用）。 */
  private compileLessFiles(changedFileName: string) {
    const data = this.component!.params.data
    const files = this.getSourceFiles()
    const sources = new Map(files.map(file => [file.fileName, file.source]))
    const updatedFiles: typeof files = []
    const recordCompileError = (fileName: string, e: any) => {
      data._errors.push({
        file: fileName,
        message: typeof e === 'string' ? e : (e?.message ?? e?.toString?.() ?? '未知错误'),
        type: 'compile',
      })
    }

    for (const file of files) {
      if (!file.fileName.endsWith('.less') || typeof file.source !== 'string') continue
      // 旧产物没有源码依赖记录，首次遇到 Less 更新时建立记录。
      if (file.fileName !== changedFileName && Array.isArray(file.lessDependencies)
        && !file.lessDependencies.includes(changedFileName)) continue

      const dependencies = new Set<string>()
      data._errors = data._errors.filter(err => err.file !== file.fileName)
      try {
        const content = decodeURIComponent(file.source || '')
        const cssModule = transformLess(`.__mybricks_ai_module_id__ {${content}}`, file.fileName, {
          resolveImport: filename => sources.has(filename) ? decodeURIComponent(sources.get(filename) || '') : undefined,
          onDependency: filename => dependencies.add(filename),
        })
        file.compiled = encodeURIComponent(JSON.stringify(cssModule))
        file.lessDependencies = [...dependencies]
        updatedFiles.push(file)
      } catch (e: any) {
        // 保留最近成功的 CSS，同时记录本次尝试访问的路径，以便缺失依赖补齐后恢复。
        file.lessDependencies = [...new Set([...(file.lessDependencies || []), ...dependencies])]
        recordCompileError(file.fileName, e)
      }
    }

    for (const file of updatedFiles) {
      try {
        for (const fileSystem of this.getRuntimeFileSystems(file.fileName)) {
          if (file.fileName !== changedFileName) this.runtimeFileSystems.get(fileSystem)?.beforeFileChange?.()
          fileSystem.update(file.fileName, {
            ...file,
            filename: file.fileName,
            compiled: file.compiled,
            jsDocMap: file.jsDocMap,
          })
        }
      } catch (e) {
        recordCompileError(file.fileName, e)
      }
    }
  }

  /** 更新文件 */
  updateFile({ fileName, content, type, noUpdateFileSystem, updateSource }: any, options?: any) {
    // 现在只有 jsx、less、js 三种文件
    const aiCom = this.component!

    const aiComParams = aiCom.params;
    const files = aiComParams.data.files;
    const suffix = fileName.split('.').pop();
    const configDirName = getRuntimeConfigDirName()

    for (const fileSystem of this.getRuntimeFileSystems(fileName)) {
      this.runtimeFileSystems.get(fileSystem)?.beforeFileChange?.()
    }

    if (type === "delete") {
      if (updateSource !== 'rollback') {
        for (const fileSystem of this.getRuntimeFileSystems(fileName)) {
          this.shouldUpdateRuntimeFileSystem(fileSystem, fileName, false)
        }
      }

      const deleteIndex = files.findIndex((f) => f.fileName === fileName);
      const deletedFile = deleteIndex === -1 ? undefined : files[deleteIndex]
      if (deleteIndex !== -1) {
        for (const fileSystem of this.getRuntimeFileSystems(fileName)) {
          fileSystem.delete(files[deleteIndex].fileName)
        }
      }
      if (deleteIndex !== -1) {
        files.splice(deleteIndex, 1)
      }
      aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);
      if (suffix === 'less') this.compileLessFiles(fileName.replace(/^\//, ''))

      if ( ['jsx', 'tsx'].includes(suffix)) {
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
          try {
            // 先检查固定目录；目录不存在时完全跳过 YAML 文档查找。
            const hasGraphFiles = hasMybricksGraphDirectory(files, configDirName) && hasMybricksGraphFile(files, configDirName)
            const { transformCode, jsDocMap } = transformTsx(content, { fileName, files }, this.config);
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
            
            for (const fileSystem of this.getRuntimeFileSystems(fileName)) {
              if (this.shouldUpdateRuntimeFileSystem(fileSystem, fileName, noUpdateFileSystem, updateSource)) {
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
          updateFileContent({ fileName, files, content: { source: encodeURIComponent(content) } })
          this.compileLessFiles(fileName.replace(/^\//, ''))
          break;
        case 'js':
        case 'ts':
          try {
            const { transformCode } = transformTsx(content, { fileName, files }, this.config)
            updateFileContent({
              fileName,
              files,
              content: {
                source: encodeURIComponent(content),
                compiled: encodeURIComponent(transformCode)
              }
            })
            aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);

            for (const fileSystem of this.getRuntimeFileSystems(fileName)) {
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
            // console.log('[mybricks][non-local-iframe] audit graph routing', {
            //   fileName,
            //   configDirName,
            //   graphDir,
            //   isGraphFile,
            // })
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

              for (const fileSystem of this.getRuntimeFileSystems(fileName)) {
                const file = files.find((f) => f.fileName === fileName);
                fileSystem.update(fileName, { ...file, filename: fileName })
              }
              // console.log('[mybricks][non-local-iframe] notifyChanged', {
              //   filename: notifyFileName,
              //   changeType: 'update',
              //   value: notifyChangedValue,
              //   graphFileName: fileName,
              //   targetFileName,
              // })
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

          const frontendMode = this.config.getFrontendMode()
          if (frontendMode === 'gui_card' && fileName.endsWith('/SKILL.md')) {
            const skillMdErrors = validateSkillMd(fileName, content)
            aiComParams.data._errors = [
              ...aiComParams.data._errors.filter((err: any) => err.file !== fileName),
              ...skillMdErrors,
            ]
          } else {
            aiComParams.data._errors = aiComParams.data._errors.filter(err => err.file !== fileName);
          }

          for (const fileSystem of this.getRuntimeFileSystems(fileName)) {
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

  /** 手动编辑保存后，添加 manual 类型版本记录。 */
  async saveManualVersion(updateFiles: string[]): Promise<void> {
    if (!await globalContext.syncManualFilesToRemoteFs(
      updateFiles,
      this.getSourceFiles(),
      undoRedoManager.getBranchInitialFiles(),
    )) return
    this.saveVisualEditVersion(updateFiles, 'manual')
  }

  /** 可视化编辑提交后保存版本，可标记为手动或 AI 修改。 */
  saveVisualEditVersion(
    updateFiles: string[],
    type: 'manual' | 'ai',
    turnId = '',
  ): VersionRecord | undefined {
    const history = globalContext.history
    if (!history) return;

    const files = this.getSourceFiles()
      .filter((f: any) => f.source)
      .map((f: any) => ({
        path: f.fileName,
        content: decodeURIComponent(f.source),
      }));

    const version = globalContext.version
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
    globalContext.notifyVersionsChange(versionRecord);
    return versionRecord
  }

  tasksContent: string | null = null
  reviewContent: string | null = null
  tasksEvents: Events<{ 'change': string | null }> = new Events()
  reviewEvents: Events<{ 'change': string | null }> = new Events()

  setTasksContent(content: string | null): void {
    this.tasksContent = content
    this.tasksEvents.emit('change', content)
  }

  setReviewContent(content: string | null): void {
    this.reviewContent = content
    this.reviewEvents.emit('change', content)
  }
}

const nextContext = new Context()

window._nextContext = nextContext

export default nextContext

export interface VersionRecord {
  id: string;
  turnId?: string;
  label: string;
  type: 'ai' | 'manual' | 'rollback' | 'init';
  createdAt: number;
  summary?: string;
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
