import type { RuntimeContext } from '../mybricks/type'
import globalContext from '../../../../mix/global-context'
import { useMemo } from 'react'
import { createMyBricksTesting } from './mybricks-testing'
import type { MyBricksTesting } from './mybricks-testing'
import { createMyBricks } from '../mybricks'
import createMyBricksForKdsWeb from '../mybricks/kds-web'
import createMyBricksForGuiCardNext from '../mybricks/gui-card-next'
import { config as defaultConfig } from '../../../../mix/context'
import { DYNAMIC_MODULE } from '../../../../mix/context/config'
import createMyBricksReactNative from '../mybricks/react-native'
import { setWindowProxyDesignMode, useWindowProxy } from './windowProxyStore'
import createMyBricksLingstyleExtension from '../mybricks/lingstyle-extension'
import createMyBricksLingstyleSkill from '../mybricks/lingstyle-skill'

class EmptyDataSource {
  constructor(params) {}
}

/** 注入的外部依赖库(如 dayjs、antd 等) */
type Dependencies = Record<string, any>
type DataSource = typeof EmptyDataSource

interface Params {
  context: RuntimeContext
  dependencies: Dependencies
  DataSource: DataSource
  id: string
  env: any
  showCanvasToolbar?: boolean
  data: any
  entryFile?: string
  activeEnv: string
  runtimeMode: any
  logger: any
  reload: any
}
const useDependencies = (params: Params) => {

  // [TODO]
  const config = params.context.config ?? defaultConfig
  const reload = params.activeEnv + "_" + params.reload

  return useMemo(() => {
    const { id, env, data, activeEnv, runtimeMode, logger, context } = params;
    const frontendMode = config.getFrontendMode()

    setWindowProxyDesignMode(!env.runtime)
    const frontEndDataSouce = config.getFrontEndDataSouce()
    const BaseDataSource = frontEndDataSouce || params.DataSource || EmptyDataSource;
    
    class DataSourceWithProxy extends BaseDataSource {
      constructor(params) {
        const sourceParams = { ...params, pushLog: (method, data) => globalContext.pushLog(method, data) };
        // 宿主自定义 DataSource 继续使用原有构造参数，内置实现单独接收节点 mode。
        super(...(frontEndDataSouce ? [sourceParams] : [sourceParams, frontendMode]));
        // 保持方法引用稳定，避免作为 React effect 依赖时反复触发。
        const methodCache = new Map<PropertyKey, { original: Function; wrapped: Function }>();
        return new Proxy(this, {
          get(target, key) {
            if (key === 'axios') {
              return target[key]
            }
            const val = (target as any)[key]
            if (typeof val === 'function' && key !== 'constructor') {
              const cached = methodCache.get(key);
              if (cached?.original === val) {
                return cached.wrapped;
              }
              const wrapped = (...args: any[]) => {
                const result = val.apply(target, args);
                // [TODO] 日志收集
                // collectDebugLogs({ type: 'dataSource', method: key, args, result });
                return result
              }
              methodCache.set(key, { original: val, wrapped });
              return wrapped;
            }
            methodCache.delete(key);
            return val
          }
        })
      }
    }

    const createMyBricksProps = { comId: id, runtimeMode, logger, env, data, context, showCanvasToolbar: params.showCanvasToolbar }
    let mybricks: any = {}

    if (frontendMode === 'kds_web') {
      mybricks = createMyBricksForKdsWeb(createMyBricksProps)
    } else if (frontendMode === 'gui_card') {
      mybricks = createMyBricksForGuiCardNext(createMyBricksProps)
    } else if (frontendMode === 'react-native') {
      mybricks = createMyBricksReactNative(createMyBricksProps)
    } else if (frontendMode === 'lingstyle-extension') {
      mybricks = createMyBricksLingstyleExtension(createMyBricksProps)
    } else if (frontendMode === 'lingstyle-skill') {
      const sdk = config.getFrontendModeConfig()?.getSDK?.(createMyBricksProps)
      mybricks = createMyBricksLingstyleSkill(createMyBricksProps, sdk, params.entryFile ?? config.getEntryFile())
    } else {
      mybricks = createMyBricks(createMyBricksProps);
    }
    mybricks.useWindowProxy = useWindowProxy

    /**
     * 'mybricks/testing' 支持多实例：每个文件（setup.ts）require 时各自获得独立的 EnvRunner，
     * 避免多个 setup 文件共用同一 registry / spiedMethods 造成冲突。
     * DYNAMIC_MODULE 标记让 fileSystem 在每次 require('mybricks/testing') 时调用此工厂函数，
     * 传入 { id: filename, logger }，从而为每个文件创建隔离的实例。
     */
    function createMyBricksTestingModule(_params: { id: string; logger: any }) {
      return createMyBricksTesting({ env, data, activeEnv });
    }
    (createMyBricksTestingModule as any)[DYNAMIC_MODULE] = DYNAMIC_MODULE;

    const customDependencies = window._sandbox_.config.componentRuntime?.getDependencies?.({ mybricks }) || {}
    
    const dependencies: Dependencies = {
      ...params.dependencies,
      ...Object.entries(customDependencies).reduce((pre, [key, value]: any) => {
        pre[key] = value.module
        return pre;
      }, {}),
      'mybricks': mybricks,
      'mybricks/testing': createMyBricksTestingModule
    }

    if (!dependencies.mybricks) {
      dependencies.mybricks = {}
    }

    if (frontendMode === 'prototype' && false) {
      dependencies._css = {
        set() {},
        remove() {},
      }
    } else {
      dependencies._css = {
        set(filename, css) {
          const STYLE_REPLACE_ID = '__mybricks_ai_module_id__';
          // 替换编译时注入的值，使用where防止提升权重
          const myContent = css
            .replaceAll(`.${STYLE_REPLACE_ID} *`, `.${STYLE_REPLACE_ID}*`)
            .replaceAll(`.${STYLE_REPLACE_ID} ::before`, `.${STYLE_REPLACE_ID}::before`)
            .replaceAll(`.${STYLE_REPLACE_ID} ::after`, `.${STYLE_REPLACE_ID}::after`)
            .replaceAll(`.${STYLE_REPLACE_ID}`, `:where(.${id})`)
            .replace(/:where\(\.[^)]+\)\s*(:root\b)/g, ':host') // 引擎shadowdom内oot替换为:host
          // 组件id + 文件路径，保证唯一性
          env.canvas.css.set(`${id}_${filename}`.replace(/\./g, '__').replace(/\//g, '_'), myContent)
        },
        remove() {
          env.canvas.css.remove(id)
        }
      }
    }

    dependencies.mybricks.DataSource = DataSourceWithProxy
    
    return dependencies as {
      ['mybricks/testing']: MyBricksTesting
      [key: string]: any
    };
  }, [reload, params.context, params.entryFile, params.showCanvasToolbar, config]);
}

export { useDependencies }
