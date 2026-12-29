import globalContext from '../../../mix/global-context'
import { runtimeCardI18n as copy } from './runtime-card.i18n'
import React, {FunctionComponent, ReactElement, useCallback, useLayoutEffect, useMemo, useReducer, useRef} from 'react'
import ReactDom from 'react-dom';
import * as icons from "@ant-design/icons"
import { StyleProvider } from '@ant-design/cssinjs'
import dayjs from "dayjs";

import css from './runtime-card.less'
import type { RuntimeContext } from './mybricks/type'
import NextRuntime, { type NextRuntimeProps } from './next-runtime'
import { DataSource } from './mybricks/data-source'
import { useDependencies } from './useDependencies'
import { isAgentFile, isRuntimeFile } from '../runtime-files'
import commonLang from '../../../helpers/i18n/common'
import { createRuntimeData, getRuntimeState, selectRuntimeFiles } from './runtime-data'
import { createRuntimeMode } from '../runtimeMode'

/** 运行时错误面板，由 @error 捕获 */
export const ErrorView = ({ error }) => {
  return <RuntimeCardErrorView title={commonLang.runtimeError} desc={error.message} error={error} source="@error" />;
}

export const RuntimeCardErrorView = ({ title = copy.error(), desc = '', errors = [], source = '', error }: { title?: string; desc?: string; errors?: any[]; source?: string; error?: Error }) => {
  const onRetry = useCallback(() => {
    let message = '';

    if (source === "@error" && error) {
      message = copy.runtimeError(error.message) + error.stack?.split("\n").slice(0, 2).join("\n")
    } else {
      // 如果有多条错误，组合所有错误信息
      if (errors && errors.length > 0) {
        message = copy.errors();
        errors.forEach((err, idx) => {
          const fileLabel = err.file ? `[${err.file}] ` : `[${copy.runtime()}] `;
          message += `${idx + 1}. ${fileLabel}${err.message}\n`;
        });
      } else {
        // 没有 errors 数组，使用传入的 title 和 desc
        message = copy.errorDetail(desc || title || copy.unknown());
      } 
    }
    globalContext.sendToAgent({ message });
  }, [desc, error, errors, source, title]);

  return (
    <div className={css.runtimeCardErrorView}>
      <div className={css.runtimeCardError} data-zone-type='ai-fixed'>
        <span className={css.runtimeCardErrorIcon}>!</span>
        <div className={css.runtimeCardErrorTitle}>{title}</div>
        <pre className={css.runtimeCardErrorDesc}>{desc || copy.unknown()}</pre>
        {errors && errors.length > 1 && (
          <details className={css.errorDetails}>
            <summary>{commonLang.viewAllErrors} ({errors.length})</summary>
            {errors.map((err, idx) => (
              <div key={idx} className={css.errorItem}>
                <strong>{err.file || copy.runtime()}</strong>: {err.message}
              </div>
            ))}
          </details>
        )}
        {source === "@error" && error && (
          <details className={css.errorDetails}>
            <summary>{commonLang.details}</summary>
            <div className={css.errorItem}>
              {error.stack}
            </div>
          </details>
        )}
        <button data-zone-type='ai-fixed' className={css.runtimeCardErrorRetry} onClick={onRetry}>{commonLang.aiFix}</button>
      </div>
    </div>
  );
};

interface AIRuntimeProps {
  /** 组件运行时的依赖 */
  getDependencies?: (context: RuntimeCardContext) => Record<string, any>,
  wrapper?: FunctionComponent<{ children: ReactElement, env: any, canvasContainer: any }>,
  /** logger 对象或 logger 工厂函数（接受组件 id 返回 logger 对象） */
  logger: any | ((id: string) => any);
}

export type RuntimeCardContext = RuntimeContext;

const noop = () => {};

interface RuntimeCardProps {
  env: any;
  showCanvasToolbar?: boolean;
  data: any;
  id: string;
  context: RuntimeCardContext;
  /** 同一节点中稳定且唯一的实例标识，省略时沿用组件 data。 */
  runtimeKey?: string;
  entryFile?: string;
  /** 附加的入口和动态读取的文件，路径相对于项目根目录。 */
  fileNames?: readonly string[];
  activeEnv?: string;
  runtimeMode?: string;
  renderEmpty?: () => ReactElement | null;
  vibing?: boolean;
  reload?: number;
  onFileChange?: NextRuntimeProps['onFileChange'];
}

export const genAIRuntime = ({getDependencies, wrapper, logger}: AIRuntimeProps) =>
  ({env, showCanvasToolbar, data, id, context, runtimeKey, entryFile: requestedEntry, fileNames, activeEnv: requestedEnv, runtimeMode: requestedMode, renderEmpty, vibing = false, reload = 0, onFileChange = noop}: RuntimeCardProps) => {

    const scoped = runtimeKey !== undefined
    const entry = requestedEntry ?? context.config?.getEntryFile() ?? 'index.tsx'
    const state = getRuntimeState(data, runtimeKey)
    const activeEnv = requestedEnv ?? (env.edit ? 'mock' : state._activeDebugEnv ?? 'prod')
    const runtimeMode = requestedMode ?? createRuntimeMode(scoped ? `${id}:${runtimeKey}` : id, env.edit, activeEnv)
    if (scoped) state.runtimeMode = runtimeMode

    const files = Array.isArray(data.files) ? data.files.filter(isRuntimeFile) : []
    const runtimeFiles = scoped ? selectRuntimeFiles(files, entry, fileNames) : files
    const scopeKey = scoped ? JSON.stringify(runtimeFiles.map(file => file.fileName).sort()) : ''
    const scope = useMemo(() => new Set(runtimeFiles.map(file => file.fileName)), [scopeKey])
    const [, refresh] = useReducer(value => value + 1, 0)
    const [boundaryRevision, retryBoundary] = useReducer(value => value + 1, 0)
    const failedBoundarySources = useRef<string>()
    const runtimeData = useMemo(() => createRuntimeData(data, runtimeKey, () => {
      const files = Array.isArray(data.files) ? data.files.filter(isRuntimeFile) : []
      return selectRuntimeFiles(files, entry, fileNames)
    }), [data, state, runtimeKey, entry, JSON.stringify(fileNames ?? [])])
    const dataVersion = useRef({ data: runtimeData, version: 0 })
    if (scoped && dataVersion.current.data !== runtimeData) {
      dataVersion.current = { data: runtimeData, version: dataVersion.current.version + 1 }
    }

    const getSourceSignature = () => JSON.stringify(runtimeData.files.map(file => [file.fileName, file.source]))
    // 编译失败或错误边界卸载时，文件系统可能不会收到更新，仍需响应节点源码事件。
    const events = context.component?.events
    useLayoutEffect(() => {
      if (!scoped) return
      return events?.on?.('fileChange', () => {
        if (failedBoundarySources.current !== undefined && failedBoundarySources.current !== getSourceSignature()) {
          failedBoundarySources.current = undefined
          retryBoundary()
        }
        refresh()
      }, false)
    }, [scoped, events, runtimeData])

    // 编译诊断由节点统一维护，实例只展示自身文件范围内的诊断。
    const compileErrors = vibing ? [] : (Array.isArray(data._errors) ? data._errors : [])
      .filter(error => !isAgentFile(error?.file) && (!scoped ||
        (error.type !== 'runtime' && (!error.file || scope.has(error.file.replace(/^\//, ''))))))
    const firstError = compileErrors[0]
    const errorInfo = firstError ? {
      title: commonLang.compileFailed + (firstError.file ? ` (${firstError.file})` : ''),
      desc: firstError.message,
      errors: compileErrors,
    } : undefined

    const Wrapper = useMemo(() => {
      let comp = ({children, env, canvasContainer}) => <>{children}</>
      if (wrapper) {
        // @ts-ignore
        comp = wrapper;
      }
      return comp
    }, [wrapper])

    const canvasContainer = useMemo(() => {
      return document?.querySelector('#_mybricks-geo-webview_')?.shadowRoot || null;
    }, [])

    // 页面内部的依赖和监听只使用本次渲染实例的文件系统。
    const runtimeContext = useMemo<RuntimeCardContext>(() => ({
      fileSystem: undefined,
      config: context.config,
      runtimeKey,
      get component() {
        const component = context.component
        if (!scoped || !component) return component
        return { ...component, params: { ...component.params, data: runtimeData } }
      },
      resolveActiveTheme: () => scoped ? context.resolveActiveTheme(runtimeData) : context.resolveActiveTheme(),
      updateFile: (...args) => context.updateFile(...args),
    }), [context, scoped, scoped ? runtimeData : undefined])

    const dependencies = useDependencies({
      context: runtimeContext,
      id,
      env,
      showCanvasToolbar,
      data: runtimeData,
      entryFile: scoped ? entry : undefined,
      activeEnv,
      runtimeMode,
      logger,
      reload,
      dependencies: {
        'dayjs': dayjs,
        ...(getDependencies?.(context) ?? {}),
        'react': React,
        'react-dom': ReactDom,
        '@ant-design/icons': icons,
      },
      DataSource
    })

    const virtualEntry = dependencies.mybricks?.virtualEntry
    const entryFile = virtualEntry?.filename ?? entry

    const reportRuntimeError: NextRuntimeProps['onRuntimeError'] = (error, file) => {
      if (!scoped) {
        context.component!.events.emit('runtimeError', error)
        return
      }
      state._errors = [{ type: 'runtime', file: file?.filename, message: error.message, stack: error.stack }]
      context.reportRuntimeError?.(runtimeKey, error)
    }
    const clearRuntimeError = () => {
      if (!scoped) return
      failedBoundarySources.current = undefined
      state._errors = []
      context.reportRuntimeError?.(runtimeKey, null)
    }

    // Render 在错误边界内卸载时保留诊断，整个卡片退出时才清理。
    useLayoutEffect(() => {
      if (!scoped) return
      return clearRuntimeError
    }, [context, runtimeKey, state])

    const LoadingView = useMemo(() => {
      const LoadingView = (window as any)._sandbox_.helpers.renders.renderLoadingView || (({ tip }) => tip)
      const { width: canvasWidth = 1200, height: canvasHeight = 900 } = window._sandbox_.config.componentRuntime?.canvas || {}

      return ({ tip, withContainer }) => {
        if (withContainer) {
          return (
            <div
              className={css.tip}
              style={{
                width: canvasWidth,
                height: canvasHeight,
                minWidth: canvasWidth,
                minHeight: canvasHeight
              }}>
              <LoadingView tip={tip}/>
            </div>
          )
        }
        return <LoadingView tip={tip}/>
      }
    }, [])

    const innerContent = (() => {
      if (errorInfo) {
        return <RuntimeCardErrorView {...errorInfo} />;
      }

      if (runtimeFiles.length) {
        return (
          <NextRuntime
            key={JSON.stringify([activeEnv, reload, entryFile, runtimeKey, scopeKey, boundaryRevision, dataVersion.current.version])}
            wrapper={({ children }) => {
              return (
                <StyleProvider hashPriority='low'>
                  {children}
                </StyleProvider>
              )
            }}
            sourceNamespace={scoped ? encodeURIComponent(JSON.stringify([id, runtimeKey])) : undefined}
            dependencies={dependencies}
            css={dependencies._css}
            vibing={vibing}
            onMount={({ fileSystem }) => {
              clearRuntimeError()
              runtimeContext.fileSystem = fileSystem
              const unregister = context.registerRuntimeFileSystem?.(fileSystem,
                scoped ? fileName => scope.has(fileName.replace(/^\//, '')) : undefined,
                scoped ? clearRuntimeError : undefined)
              if (!unregister) context.fileSystem = fileSystem
              const release = () => {
                unregister?.()
                if (!unregister && context.fileSystem === fileSystem) context.fileSystem = undefined
                if (runtimeContext.fileSystem === fileSystem) runtimeContext.fileSystem = undefined
              }
              const files = runtimeFiles.map((file) => {
                return {
                  ...file,
                  filename: file.fileName
                }
              })
              try {
                fileSystem.init(virtualEntry ? [...files, virtualEntry] : files)
              } catch (error) {
                release()
                throw error
              }
              return release
            }}
            onRuntimeError={reportRuntimeError}
            onBoundaryError={scoped ? error => {
              failedBoundarySources.current = getSourceSignature()
              reportRuntimeError(error)
            } : undefined}
            ErrorView={({ error }) => {
              return <ErrorView error={error} />
            }}
            entryFile={entryFile}
            onFileChange={onFileChange}
            LoadingView={LoadingView}
            definitions={{
              'process.env.POPUP_VISIBLE': JSON.stringify(env.runtime ? false : true),
              'process.env.POPUP_NODE': '_mybricks_props.popupNode',
              'process.env.MODE': JSON.stringify(env.runtime ? 'runtime' : 'design'),
              'process.env.DEBUG_TARGET': JSON.stringify(env._debugTarget ?? {}),
              'process.env.db.user': JSON.stringify(''),
              'process.env.db.password': JSON.stringify(''),
              'process.env.db.host': JSON.stringify(''),
              'process.env.db.port': JSON.stringify(''),
              'process.env.db.database': JSON.stringify(''),
              'process.env.db': '({})',
              'process.env': '({})'
            }}
          />
        )
      }

      return renderEmpty?.() ?? null;
    })();

    return (
      <div style={{ display: 'contents' }}>
        <Wrapper env={env} canvasContainer={canvasContainer}>
          {innerContent}
        </Wrapper>
      </div>
    );
}

export default genAIRuntime;
