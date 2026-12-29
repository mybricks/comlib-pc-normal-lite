import globalContext from './global-context'
import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import * as antd from "antd";
import {genAIRuntime} from './../utils/ai-code'
import echartsForReact from './../utils/echarts-for-react'
import {StyleProvider} from '@ant-design/cssinjs'
import {ConfigProvider} from "antd";
import zhCN from 'antd/locale/zh_CN'
import { config } from './context'
import { debugLogs } from './context/debugLogs'
import { isRuntimeFile } from '../utils/ai-code/runtime-files'
import { createRuntimeMode } from '../utils/ai-code/runtimeMode'
import { getRuntimeState } from '../utils/ai-code/render/runtime-data'
import {
  isLoggerMethod,
  mergeLoggerBindings,
  type LoggerBindings,
} from '../utils/ai-code/render/logger'

function createRuntimeLogger(mode: string, bindings: LoggerBindings = {}) {
  return new Proxy({}, {
    get(_, prop: string | symbol) {
      if (prop === 'child') {
        return (nextBindings?: LoggerBindings | string) => createRuntimeLogger(mode, mergeLoggerBindings(bindings, nextBindings));
      }

      if (!isLoggerMethod(prop)) {
        return () => {};
      }

      return (...args: any[]) => {
        if (mode === 'runtime' || mode.includes('_runtime_')) {
          globalContext.pushLog(prop, args, { bindings });
        }
      };
    }
  });
}

export const RuntimeCard = genAIRuntime({
  getDependencies: (context) => {
    return (context.config ?? config).getAllDependencies()
  },
  wrapper: ({ children, env, canvasContainer }) => {
    return (
      <StyleProvider
        container={canvasContainer}
        hashPriority="high"
      >
        <ConfigProvider getPopupContainer={() => canvasContainer}>
          {children}
        </ConfigProvider>
      </StyleProvider>
    )
  },
  logger: ({ id, mode }) => createRuntimeLogger(mode)
})

export default function Runtime({ startViewType = 'chat', ...props }: Omit<React.ComponentProps<typeof RuntimeCard>, 'activeEnv' | 'runtimeMode' | 'vibing' | 'reload' | 'onFileChange'> & {
  startViewType?: 'chat' | 'canvas';
}) {
  const { data, context, id, env, runtimeKey } = props;
  const state = getRuntimeState(data, runtimeKey);
  const activeEnv = env.edit ? 'mock' : (state._activeDebugEnv ?? 'prod');
  const runtimeMode = createRuntimeMode(runtimeKey === undefined ? id : `${id}:${runtimeKey}`, env.edit, activeEnv);
  const runtimeFileCount = Array.isArray(data.files) ? data.files.filter(isRuntimeFile).length : 0;
  const hasRuntimeFiles = runtimeFileCount > 0;
  const hadRuntimeFiles = useRef(hasRuntimeFiles);
  const openedForGeneration = useRef(false);
  const [vibing, setVibing] = useState(false);
  const [reload, setReload] = useState(0);
  const onFileChange = useCallback<NonNullable<React.ComponentProps<typeof RuntimeCard>['onFileChange']>>(({ filename, type }) => {
    if (type === 'update' && (filename.startsWith('setup.') || filename.startsWith('frontend/setup.'))) {
      setReload(revision => revision + 1);
    }
  }, []);

  useLayoutEffect(() => {
    const cancelListenVibing = globalContext.events.on('vibing', setVibing);
    return () => {
      cancelListenVibing();
    };
  }, []);

  useEffect(() => {
    state.runtimeMode = runtimeMode;
    debugLogs.clearByMode(id, runtimeMode);
  }, [runtimeMode]);

  useEffect(() => {
    if (startViewType === 'chat' && !openedForGeneration.current && !hadRuntimeFiles.current && hasRuntimeFiles) {
      openedForGeneration.current = true;
      void (window as any)._sandbox_?.helpers?.ensureAIPanelOpen?.(globalContext.agentId);
    }
    hadRuntimeFiles.current = hasRuntimeFiles;

    if (hasRuntimeFiles) {
      // 有文件渲染底部AI入口
      context.component?.actions?.notifyFilesInfo?.({});
    } else {
      // 没有文件不渲染
      context.component?.actions?.notifyFilesInfo?.();
    }
  }, [context, id, runtimeFileCount]);

  useEffect(() => {
    if (!hasRuntimeFiles) {
      context.component?.actions?.loaded?.();
    }
  }, [context]);

  const renderEmpty = useMemo(() => {
    const startView = globalContext.renderStartView(startViewType);
    const emptyView = startView ? <div>{startView}</div> : null;
    return () => emptyView;
  }, []);

  return (
    <RuntimeCard
      {...props}
      activeEnv={activeEnv}
      runtimeMode={runtimeMode}
      renderEmpty={renderEmpty}
      vibing={vibing}
      reload={reload}
      onFileChange={onFileChange}
    />
  );
}
