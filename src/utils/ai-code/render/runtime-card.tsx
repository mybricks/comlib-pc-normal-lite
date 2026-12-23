import globalContext from '../../../mix/global-context'
import { runtimeCardI18n as copy } from './runtime-card.i18n'
import React, {FunctionComponent, ReactElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import { debugLogs } from '../../../mix/context/debugLogs'
import ReactDom from 'react-dom';
import * as icons from "@ant-design/icons"
import { StyleProvider } from '@ant-design/cssinjs'
import dayjs from "dayjs";

import css from './runtime-card.less'
import type { RuntimeContext } from './mybricks/type'
import NextRuntime from './next-runtime'
import { DataSource } from './mybricks/data-source'
import { useDependencies } from './useDependencies'
import { createRuntimeMode } from '../runtimeMode'
import { isAgentFile, isRuntimeFile } from '../runtime-files'
import commonLang from '../../../helpers/i18n/common'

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
  getDependencies?: () => Record<string, any>,
  wrapper?: FunctionComponent<{ children: ReactElement, env: any, canvasContainer: any }>,
  /** logger 对象或 logger 工厂函数（接受组件 id 返回 logger 对象） */
  logger: any | ((id: string) => any);
}

export type RuntimeCardContext = RuntimeContext;

interface RuntimeCardProps {
  env: any;
  data: any;
  id: string;
  context: RuntimeCardContext;
  config: { getEntryFile: () => string };
  startViewType?: "chat" | "canvas";
}

export const genAIRuntime = ({getDependencies, wrapper, logger}: AIRuntimeProps) =>
  ({env, data, id, context, config, startViewType = "chat"}: RuntimeCardProps) => {

    const files = Array.isArray(data.files) ? data.files : [];
    const runtimeFiles = files.filter(isRuntimeFile);
    const hadRuntimeFiles = useRef(runtimeFiles.length > 0);
    const openedForGeneration = useRef(false);
    const activeEnv = env.edit ? 'mock' : (data._activeDebugEnv ?? 'prod');
    const [reload, setReload] = useState(0)
    const [vibing, setVibing] = useState(false);

    useEffect(() => {
      const firstRuntimeFile = !hadRuntimeFiles.current && runtimeFiles.length > 0;
      if (startViewType === "chat" && !openedForGeneration.current && firstRuntimeFile) {
        openedForGeneration.current = true;
        void (window as any)._sandbox_?.helpers?.ensureAIPanelOpen?.(globalContext.agentId);
      }
      hadRuntimeFiles.current = runtimeFiles.length > 0;

      if (runtimeFiles.length) {
        // 有文件渲染底部AI入口
        context.component?.actions?.notifyFilesInfo?.({})
      } else {
        // 没有文件不渲染
        context.component?.actions?.notifyFilesInfo?.()
      }
    }, [context, id, runtimeFiles.length, startViewType]);

    useLayoutEffect(() => {
      const cancelListenVibing = globalContext.events.on('vibing', setVibing);

      return () => {
        cancelListenVibing();
      }
    }, [])

    // 计算 runtimeMode：唯一标识当前运行模式（设计态 / runtime_mock / runtime_prod）
    const runtimeMode = createRuntimeMode(id, env.edit, activeEnv);

    // runtimeMode 变化时：写入 data.runtimeMode，并清除该组件同 runtimeMode 的历史日志
    useEffect(() => {
      data.runtimeMode = runtimeMode;
      debugLogs.clearByMode(id, runtimeMode);
    }, [runtimeMode]);

    /**
     * 【重要】errorInfo 只响应 compile 错误（type !== 'runtime'），用于阻断渲染并展示编译失败面板。
     * runtime 错误由 ErrorBoundary 在内部捕获并渲染 ErrorView，不在此处处理。
     */
    const errorInfo = useMemo(() => {
      if (vibing) {
        return
      }
      const compileErrors = (Array.isArray(data._errors) ? data._errors : []).filter((error) => !isAgentFile(error?.file))

      if (compileErrors.length > 0) {
        const firstError = compileErrors[0];
        const fileLabel = firstError.file ? ` (${firstError.file})` : '';
        return {
          title: commonLang.compileFailed + fileLabel,
          desc: firstError.message,
          errors: compileErrors,
        };
      }
    }, [data._errors, vibing])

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

    const dependencies = useDependencies({
      context,
      id,
      env,
      data,
      activeEnv,
      runtimeMode,
      logger,
      reload,
      dependencies: {
        'dayjs': dayjs,
        ...(getDependencies?.() ?? {}),
        'react': React,
        'react-dom': ReactDom,
        '@ant-design/icons': icons,
      },
      DataSource
    })

    const renderSender = useMemo(() => {
      const startView = globalContext.renderStartView(startViewType);
      return startView
        ? <div>{startView}</div>
        : null
    }, [startViewType])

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
            key={activeEnv + "_" + reload}
            wrapper={({ children }) => {
              return (
                <StyleProvider hashPriority='low'>
                  {children}
                </StyleProvider>
              )
            }}
            dependencies={dependencies}
            css={dependencies._css}
            vibing={vibing}
            onMount={({ fileSystem }) => {
              context.fileSystem = fileSystem
              fileSystem.init(runtimeFiles.map((file) => {
                return {
                  ...file,
                  filename: file.fileName
                }
              }))
            }}
            onRuntimeError={(error) => {
              context.component!.events.emit('runtimeError', error)
            }}
            ErrorView={({ error }) => {
              return <ErrorView error={error} />
            }}
            entryFile={config.getEntryFile()}
            onFileChange={({ filename, type }) => {
              if ((filename.startsWith('setup.') || filename.startsWith('frontend/setup.')) && type === 'update') {
                // [TODO]
                setReload((reload) => reload + 1)
              }
            }}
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

      return renderSender;
    })();

    useEffect(() => {
      if (!runtimeFiles.length) {
        context.component?.actions?.loaded?.()
      }
    }, [context])

    return (
      <div style={{ display: 'contents' }}>
        <Wrapper env={env} canvasContainer={canvasContainer}>
          {innerContent}
        </Wrapper>
      </div>
    );
}

export default genAIRuntime;
