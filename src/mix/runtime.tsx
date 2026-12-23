import globalContext from './global-context'
import React, {useRef} from 'react'
import * as antd from "antd";
import {genAIRuntime} from './../utils/ai-code'
import echartsForReact from './../utils/echarts-for-react'
import {StyleProvider} from '@ant-design/cssinjs'
import {ConfigProvider} from "antd";
import zhCN from 'antd/locale/zh_CN'
import { config } from './context'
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

export default genAIRuntime({
  getDependencies: () => {
    return config.getAllDependencies()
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
