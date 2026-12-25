import type { CreateMyBricksProps, RuntimeContext } from './type'
import commonLang from '../../../../helpers/i18n/common'
import React, {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useReducer,
  useCallback,
  useEffect
} from 'react';
import { parseFrameSize } from "./utils";
import css from './index.less';
import { debugLogs } from '../../../../mix/context/debugLogs';
import { config } from '../../../../mix/context';
import { undoRedoManager } from '../../../../mix/editors/undoRedo';
import { randomUUID } from '../../../../mix/utils/uuid';
import {
  isLoggerMethod,
  mergeLoggerBindings,
  type LoggerBindings,
} from '../logger';
import { useElementResizeObserver } from '../../../../hooks/useElementResizeObserver';
import prototype, { ProtoType } from './prototype';
import EnvConfigPanel from './env-config-panel';
import { getCompiledCssContent } from '../../css';
import { notifyCanvasStatuses } from './page-status'

const canvasVisibilityListeners = new Map<Element, (visible: boolean) => void>()
let canvasVisibilityObserver: IntersectionObserver | undefined

function useCanvasVisibility(ref: React.RefObject<HTMLElement>, enabled: boolean, preserveHeight = false) {
  const observe = enabled && typeof IntersectionObserver !== 'undefined'
  const [visible, setVisible] = useState(!observe)
  const lastHeight = useRef<number>()

  useEffect(() => {
    const element = ref.current
    if (!observe || !element) return

    canvasVisibilityObserver ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        canvasVisibilityListeners.get(entry.target)?.(entry.isIntersecting)
      }
    })

    let wasVisible = false
    canvasVisibilityListeners.set(element, (nextVisible) => {
      if (preserveHeight && wasVisible && !nextVisible && element.offsetHeight > 0) {
        // offsetHeight 不包含设计器缩放，卸载内容后用它保持原有占位。
        lastHeight.current = element.offsetHeight
      }
      wasVisible = nextVisible
      setVisible(nextVisible)
    })
    canvasVisibilityObserver.observe(element)

    return () => {
      canvasVisibilityListeners.delete(element)
      canvasVisibilityObserver?.unobserve(element)
      if (canvasVisibilityListeners.size === 0) {
        canvasVisibilityObserver?.disconnect()
        canvasVisibilityObserver = undefined
      }
    }
  }, [ref, observe, preserveHeight])

  return { visible, lastHeight: lastHeight.current }
}

const useBreakpoints = (path, mixContext: RuntimeContext, prototypeEvents: ProtoType['events']) => {
  const [breakpoint, setBreakpoint] = useState<any>(null)

  useLayoutEffect(() => {
    if (!path) {
      return
    }

    const data = mixContext.component?.params.data

    const getViewports = () => {
      const event = prototypeEvents.getEvent('appConfig')
      return Array.isArray(event.cache?.viewports) ? event.cache.viewports : []
    }

    const getMaxBreakpoint = (viewports) => {
      return viewports.reduce((max, item) => {
        const maxWidth = Number(max?.width ?? -Infinity)
        const itemWidth = Number(item?.width ?? -Infinity)
        return itemWidth > maxWidth ? item : max
      }, null)
    }

    const getBreakpointByWidth = (viewports, width) => {
      const currentWidth = Number(width)
      if (!Number.isFinite(currentWidth)) {
        return null
      }

      return [...viewports]
        .filter((item) => Number.isFinite(Number(item?.width)))
        .sort((a, b) => Number(a.width) - Number(b.width))
        .find((item) => Number(item.width) >= currentWidth) || getMaxBreakpoint(viewports)
    }

    const updateBreakpoint = (params) => {
      const { id, type, value } = params && typeof params === 'object'
        ? params
        : { id: params }
      const viewports = getViewports()
      const viewportId = type === 'id' ? value : type === 'style' ? data._canvas[path]?.viewportId : id
      let nextBreakpoint = viewports.find((item) => item?.id === viewportId) || getMaxBreakpoint(viewports)

      if (nextBreakpoint?.id) {
        if (type === 'id') {
          const height = data._canvas[path]?.style?.height
          data._canvas[path] = {
            viewportId: nextBreakpoint.id,
            style: height == null ? {} : { height }
          }
        } else if (type === 'style') {
          nextBreakpoint = getBreakpointByWidth(viewports, value?.width) || nextBreakpoint
          data._canvas[path] = {
            ...data._canvas[path],
            viewportId: nextBreakpoint.id,
            style: { ...data._canvas[path]?.style, ...value }
          }
        } else if (data._canvas[path]?.viewportId !== nextBreakpoint.id) {
          data._canvas[path] = {
            ...data._canvas[path],
            viewportId: nextBreakpoint.id
          }
        }
        setBreakpoint({...nextBreakpoint, ...data._canvas[path]?.style})
      } else {
        if (type === 'style') {
          data._canvas[path] = {
            ...data._canvas[path],
            style: { ...data._canvas[path]?.style, ...value }
          }
        }
        setBreakpoint({...data._canvas[path]?.style})
      }
    }

    const fn = (params) => {
      updateBreakpoint(params)
    }

    data._canvas[path] ||= {}
    updateBreakpoint(data._canvas[path]?.viewportId)
    prototypeEvents.on(path, fn)

    const off = prototypeEvents.on('appConfig', (appConfig) => {
      updateBreakpoint(data._canvas[path]?.viewportId)
    })

    return () => {
      prototypeEvents.off(path, fn)
      off()
    }
  }, [path, mixContext, prototypeEvents])

  useEffect(() => {
    if (breakpoint) {
      mixContext.component?.actions.loaded?.()
    }
  }, [breakpoint, mixContext])

  return breakpoint
}

// A popup is not addressable by a route. Use its source file and exported
// widget name to give it a stable, collision-free canvas key instead.
const getPopupCanvasPath = (params: { filename?: string, widgetName?: string } = {}) => {
  const filename = params.filename || 'unknown'
  const widgetName = params.widgetName || 'default'
  return `popup:${filename}:${widgetName}`
}

// ─── 轻量级响应式系统（替换 MobX）────────────────────────────────────────────
// 设计原理与 MobX 相同：基于"拉取"模式的依赖追踪。
// 组件渲染时自动收集读取了哪些 observable 属性，属性变更时只通知订阅了该属性的组件重渲染。

/** 订阅回调类型 */
type Listener = () => void;

/**
 * 全局追踪上下文。
 * 当 observer 包裹的组件正在渲染时，此变量指向一个 Set，
 * 用于收集本次渲染所读取到的所有属性监听集合（依赖收集）。
 * 渲染结束后恢复为 null，避免污染其他执行路径。
 */
let currentTracker: Set<Set<Listener>> | null = null;

/**
 * 轻量版 makeAutoObservable（对标 MobX 同名 API）。
 *
 * ⚠️ 关键设计：原地修改（in-place mutation），不返回新对象。
 * MobX 的 makeAutoObservable(this) 不捕获返回值，依赖原地修改 this。
 * 因此我们用 Object.defineProperty 将每个数据属性替换为 getter/setter，
 * 使 this 本身就具备响应式能力，无需依赖 Proxy 返回新对象。
 *
 * 工作流程：
 * 1. 遍历对象自身所有数据属性，将每个属性的当前值存入私有变量。
 * 2. 用 defineProperty 重写该属性为 getter/setter：
 *    - getter：若当前处于 observer 追踪上下文，注册依赖；返回当前值。
 *    - setter：值变更时通知所有订阅该属性的监听器。
 * 3. 遍历原型链方法，将其绑定到 this（确保 action 内 this.xxx = val 能触发 setter）。
 *
 * 用法（与 MobX 完全一致）：
 *   class Store {
 *     count = 0;
 *     constructor() { makeAutoObservable(this); }
 *     inc() { this.count++; }
 *   }
 *   export default new Store();
 */
function makeAutoObservable<T extends object>(target: T): T {
  // 每个属性维护独立的监听器集合，key → Set<Listener>
  const listenerMap = new Map<string, Set<Listener>>();

  /** 懒初始化：首次访问某属性时才创建对应的监听器 Set */
  const getListeners = (key: string): Set<Listener> => {
    if (!listenerMap.has(key)) listenerMap.set(key, new Set());
    return listenerMap.get(key)!;
  };

  // 只处理对象自身的数据属性（不含方法、不含继承属性）
  const ownKeys = Object.getOwnPropertyNames(target);
  for (const key of ownKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)!;
    // 跳过已经是 getter/setter 的属性、函数属性
    if (typeof descriptor.value === 'function') continue;
    if (!('value' in descriptor)) continue;

    // 将原始值存入闭包私有变量
    let internalValue = descriptor.value;

    // 用 getter/setter 原地替换该属性，使 this 本身具备响应式
    Object.defineProperty(target, key, {
      enumerable: descriptor.enumerable ?? true,
      configurable: true,
      get() {
        // 依赖收集：若当前有 observer 追踪上下文，注册此属性的监听 Set
        if (currentTracker) {
          currentTracker.add(getListeners(key));
        }
        return internalValue;
      },
      set(newValue) {
        if (internalValue === newValue) return; // 值未变化，跳过
        internalValue = newValue;
        // 派发更新：快照后通知所有订阅者，防止迭代中集合被修改
        const listeners = listenerMap.get(key);
        if (listeners) {
          [...listeners].forEach(fn => fn());
        }
      }
    });
  }

  // 将原型链方法绑定到 target，确保 action 方法内 this.xxx 能触发上面定义的 setter
  const proto = Object.getPrototypeOf(target);
  if (proto && proto !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key === 'constructor') continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, key)!;
      if (typeof descriptor.value === 'function') {
        // 绑定到 target 自身，覆盖原型方法，确保 this 指向响应式对象
        (target as any)[key] = descriptor.value.bind(target);
      }
    }
  }

  return target;
}

/**
 * 轻量版 observer HOC（对标 mobx-react-lite 的 observer）。
 *
 * 作用：将一个函数组件包裹为"响应式组件"。
 * 每次渲染时自动追踪组件读取了哪些 observable 属性，
 * 当这些属性发生变化时自动触发组件重渲染。
 *
 * 实现原理：
 * 1. 渲染前将 currentTracker 指向本次收集 Set。
 * 2. 执行组件函数，期间所有 observable 的 get 操作会把各自的监听 Set 注册进来。
 * 3. 渲染后（useEffect）将 forceUpdate 订阅到所有收集到的监听 Set。
 * 4. 卸载或下次渲染前清理旧订阅，防止内存泄漏和重复触发。
 */
function observer<P extends object>(Component: React.FC<P>): React.FC<P> {
  const ObserverWrapper: React.FC<P> = (props) => {
    // 用 useReducer 实现 forceUpdate（比 useState 更轻量）
    const [, forceUpdate] = useReducer((n: number) => n + 1, 0);
    // 保存当前订阅的清理函数，每次重渲染前先取消旧订阅
    const cleanupRef = useRef<(() => void) | null>(null);

    // 本次渲染所依赖的 observable 属性监听 Set 集合
    const trackedSets = new Set<Set<Listener>>();

    /**
     * 将 forceUpdate 订阅到本次渲染收集到的所有监听 Set。
     * 先清理旧订阅，再添加新订阅，实现精确的依赖更新。
     */
    const subscribe = () => {
      if (cleanupRef.current) cleanupRef.current();

      const handler: Listener = () => forceUpdate();
      trackedSets.forEach(set => set.add(handler));

      // 记录清理函数，下次订阅或卸载时调用
      cleanupRef.current = () => {
        trackedSets.forEach(set => set.delete(handler));
      };
    };

    // ── 渲染阶段：开启依赖追踪 ──
    const prevTracker = currentTracker;  // 保存外层追踪上下文（支持嵌套 observer）
    currentTracker = trackedSets;
    let rendered: React.ReactElement | null = null;
    try {
      rendered = (Component as any)(props);
    } finally {
      // 无论渲染成功与否，都必须恢复外层追踪上下文
      currentTracker = prevTracker;
    }

    // ── 提交阶段：订阅依赖 ──
    // useLayoutEffect（同步）= 每次渲染后立即订阅，消除 store 热更新时 handler 注册的窗口期
    // 若用 useEffect（异步），store 热更新导致 observer remount 时，
    // 在渲染完成到 useEffect 执行之间若 store 发生变更，handler 尚未注册，响应式丢失
    useLayoutEffect(() => {
      subscribe();
      // 组件卸载时清理所有订阅，防止内存泄漏
      return () => {
        if (cleanupRef.current) cleanupRef.current();
      };
    });

    return rendered;
  };

  ObserverWrapper.displayName = `Observer(${Component.displayName ?? Component.name ?? 'Component'})`;
  return ObserverWrapper;
}

// 穿透 wrapCustomComponentPlugin 注入的 display:contents wrapper
function unwrapIfCustomWrapper(el: React.ReactElement): React.ReactElement {
  if (
    el.type === 'div' &&
    (el.props as any)['data-custom-com-wrapper'] !== undefined
  ) {
    const child = React.Children.only((el.props as any).children) as React.ReactElement;
    return child;
  }
  return el;
}

// ─────────────────────────────────────────────────────────────────────────────

const createMyBricks = (props: CreateMyBricksProps) => {
  const frontendMode = config.getFrontendMode()

  const Wrapper = config.getFrontendWrapper() || (({ children }) => children)

  // 配置的画布信息
  const { width: canvasWidth = 1440, height: canvasHeight = 900, update } = window._sandbox_.config.componentRuntime?.canvas || {}
  
  const { comId, runtimeMode, env, data, logger, context: mixContext } = props;
  const prototypeEvents = mixContext.runtimeKey === undefined ? prototype.events : new ProtoType().events

if (frontendMode === 'prototype') {
    prototypeEvents.offAll()

    update?.((appConfig) => {
      prototypeEvents.emit('appConfig', appConfig)
      mixContext.component?.actions.updatePages?.([], {
        breakpoints: appConfig.viewports
      })
    }, (change: { id: string; type: 'id' | 'style'; value: string | { width?: number; height?: number } }) => {
      // Agent and designer controls share the same canvas event protocol.
      const event = prototypeEvents.getEvent(change.id)
      if (!event.handles.size) return false
      prototypeEvents.emit(change.id, change)
      return true
    }, () => {
      const canvases: Record<string, { viewportId?: string; style?: { width?: number; height?: number } }> = mixContext.component?.params.data._canvas || {}
      const appConfig = prototypeEvents.getEvent('appConfig').cache
      const viewports = Array.isArray(appConfig?.viewports) ? appConfig.viewports : []
      const root = document.querySelector('#_mybricks-geo-webview_')?.shadowRoot
      const elements = new Map(Array.from(root?.querySelectorAll<HTMLElement>('[data-desn-page]') ?? [])
        .map(element => [element.getAttribute('data-desn-page'), element]))
      return Object.entries(canvases)
        .filter(([id]) => prototypeEvents.getEvent(id).handles.size)
        .map(([canvasId, canvas]) => {
          const element = elements.get(canvasId)
          const viewport = viewports.find(item => item?.id === canvas.viewportId)
          return {
            canvasId,
            kind: element?.getAttribute('data-zone-kind'),
            title: element?.getAttribute('data-zone-title'),
            viewportId: canvas.viewportId,
            width: canvas.style?.width ?? viewport?.width,
            height: canvas.style?.height ?? viewport?.height,
            style: canvas.style,
          }
        })
    })
  }
  

  // let mdCompiled = data.files.find((file: any) => file.fileName === 'README.md')?.compiled;
  // if (mdCompiled) {
  //   mdCompiled = Object.entries(mdCompiled).reduce((pre, [key, value]) => {
  //     pre[key] = value
  //     pre[key.toLowerCase()] = value
  //     return pre;
  //   }, {})
  // }
  const _env = {
    mode: (env.runtime ? 'runtime' : 'design') as 'design' | 'runtime',
  };
  const debugTarget: any =
    env.runtime && env._debugTarget !== undefined ? env._debugTarget : undefined;

  /** 向 debugLogs 追加一条日志记录（按打印顺序入栈） */
  const collectDebugLogs = (entry: { type: string; method: string; args: any[]; result?: any; bindings?: Record<string, any> }) => {
    debugLogs.append(comId, { ...entry, timestamp: Date.now(), mode: runtimeMode });
  };


  const ROUTE_TYPE = Symbol('Route')
  const DESIGNPOPUP_TYPE = Symbol('DesignPopup')

  const isDesign = () => {
    return _env.mode === 'design';
  }

  const transformPath = ({ index, path }) => {
    return index ? '/' : (path?.startsWith("/") ? path : `/${path || ''}`)
  }

  const isWildcardPath = (path?: string) => {
    return path?.split('/').includes('*') ?? false
  }

  const joinRoutePaths = (base: string, path: string) => {
    if (!path) return base
    if (!base) return path
    if (path === '/') return base
    return `${base.replace(/\/$/, '')}/${path.replace(/^\//, '')}`
  }

  const getWildcardRouteBase = (path?: string) => {
    if (!isWildcardPath(path)) return null

    const segments = transformPath({ index: null, path }).split('/').filter(Boolean)
    const wildcardIndex = segments.indexOf('*')
    const baseSegments = wildcardIndex >= 0 ? segments.slice(0, wildcardIndex) : segments

    return baseSegments.length > 0 ? `/${baseSegments.join('/')}` : ''
  }

  const stripRouteBase = (path: string, routeBase: string) => {
    if (!routeBase || routeBase === '/') return path
    if (path === routeBase) return '/'
    if (path.startsWith(`${routeBase}/`)) return path.slice(routeBase.length) || '/'
    return path
  }

  const getMatchedWildcardBase = (currentPath: string, splat?: string) => {
    if (splat === undefined) return null
    if (!splat) return currentPath === '/' ? '' : currentPath.replace(/\/$/, '')

    const suffix = `/${splat}`
    return currentPath.endsWith(suffix) ? currentPath.slice(0, -suffix.length) : currentPath
  }

  const escapeRegExp = (value: string) => {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  /**
   * 将路由 pattern 与实际 pathname 做匹配，支持动态参数（:param）和通配符（*）
   * 返回 null 表示不匹配，否则返回 { params } 对象
   */
  const matchPath = (pattern: string, pathname: string): { params: Record<string, string> } | null => {
    const keys: string[] = []
    const segments = pattern.split('/').filter(Boolean)

    const regexStr = segments.reduce((regex, segment, index) => {
      if (segment === '*') {
        keys.push('*')
        return index === 0 ? `${regex}/?(.*)` : `${regex}(?:/(.*))?`
      }

      const segmentRegex = segment
        .replace(/:([^/]+)/g, (_, key) => {
          keys.push(key)
          return `__MYBRICKS_ROUTE_PARAM_${keys.length - 1}__`
        })
        .split(/(__MYBRICKS_ROUTE_PARAM_\d+__)/g)
        .map((part) => {
          const matched = part.match(/^__MYBRICKS_ROUTE_PARAM_(\d+)__$/)
          return matched ? '([^/]+)' : escapeRegExp(part)
        })
        .join('')

      return `${regex}/${segmentRegex}`
    }, '')

    const regex = new RegExp(`^${regexStr || '/'}$`)
    const match = pathname.match(regex)
    if (!match) return null
    const designMode = isDesign()
    const params = Object.fromEntries(keys.map((k, i) => {
      const value = match[i + 1] ?? ''
      return [k, designMode ? (`:${k}` === value || (k === '*' && value === '*') ? undefined : value) : value as any]
    }))
    return { params }
  }

  const getRouteScore = (pattern: string, index?: number | boolean) => {
    const segments = pattern.split('/').filter(Boolean)
    return segments.reduce((score, segment) => {
      if (segment === '*') return score - 2
      if (segment.startsWith(':')) return score + 3
      return score + 10
    }, segments.length + (index ? 2 : 0))
  }

  const getRouteMatch = (
    route: { index?: number | boolean; path?: string },
    currentPathWithSearch: string,
    routeBase = ''
  ) => {
    const { index, path } = route
    if (!index && !path) return null

    const searchIndex = currentPathWithSearch.indexOf('?')
    const pathOnly = searchIndex >= 0 ? currentPathWithSearch.slice(0, searchIndex) : currentPathWithSearch
    const currentPath = transformPath({ index: null, path: stripRouteBase(pathOnly, routeBase) })
    const propPath = transformPath({ index, path })
    const matched = matchPath(propPath, currentPath)
    const score = getRouteScore(propPath, index) + (isDesign() && propPath === currentPath ? 1000 : 0)

    return matched ? { matched, score, currentPath } : null
  }

  interface AppContextValue {
    state: 'collect_routes' | 'runtime'
    registerRoute: (route: string, element: React.ReactElement) => void
    routeBase: string
  }
  const AppContext = createContext<AppContextValue>({
    state: 'runtime',
    registerRoute: () => {},
    routeBase: ''
  });

  type NavigateOptions = {
    replace?: boolean
    state?: unknown
  }
  type NavigateFn = (to: string | number, options?: NavigateOptions) => void
  interface RouterContextValue {
    currentPath: string
    search: string
    params: Record<string, string>
    navigate: NavigateFn
    locationState: unknown
    routeBase: string
  }
  const RouterContext = createContext<RouterContextValue>({
    currentPath: '/',
    search: '',
    navigate: () => {},
    locationState: undefined,
    params: {},
    routeBase: ''
  });

  const CollectingRoute = (params: { _route: string, _Component: React.FC<any> }) => {
    const { _route, _Component: Component } = params;
    return (
      <RouterContext.Provider
        value={{
          currentPath: _route,
          search: '',
          navigate: () => {},
          locationState: undefined,
          params: {},
          routeBase: ''
        }}
      >
        <Component {...params}/>
      </RouterContext.Provider>
    )
  }

  const routerReducer = (state, action) => {
    const { stack, cursor } = state
    switch (action.type) {
      case 'PUSH': {
        const next = [...stack.slice(0, cursor + 1), { path: action.to, state: action.state }]
        return { stack: next, cursor: cursor + 1 }
      }
      case 'REPLACE': {
        const next = [...stack]
        next[cursor] = { path: action.to, state: action.state }
        return { stack: next, cursor }
      }
      case 'GO':
        return { stack, cursor: Math.max(0, Math.min(stack.length - 1, cursor + action.delta)) }
      default:
        return state
    }
  }

  interface PageContextValue {
    container: HTMLElement
    onPageInfo: (params: { widgetName?: string | null, filename: string }) => void
  }
  const PageContext = createContext<PageContextValue>({
    container: document.body,
    onPageInfo: () => {},
  });

  /**
   * antd.Drawer 关闭后会设置transformX(100%)
   */
  const pageStyle = isDesign() ? {} : {
    // overflow: 'hidden' // 绝对定位元素不渲染
  }

  const ENV_CONFIG_FILENAME = 'config/env.json'

  const getEnvCssVariables = (source?: string) => {
    if (typeof source !== 'string') {
      return {}
    }

    try {
      let envConfig: any
      try {
        envConfig = JSON.parse(source)
      } catch {
        envConfig = JSON.parse(decodeURIComponent(source))
      }

      const activeStyle = envConfig?.style?.styles?.find((style) => style?.id === envConfig?.style?.active)
      return activeStyle?.cssVariables?.reduce((variables, category) => {
        if (!Array.isArray(category?.variables)) {
          return variables
        }

        category.variables.forEach(cssVariable => {
          if (
            typeof cssVariable?.name === 'string' &&
            cssVariable.name.startsWith('--') &&
            (typeof cssVariable.value === 'string' || typeof cssVariable.value === 'number')
          ) {
            variables[cssVariable.name] = cssVariable.value
          }
        })
        return variables
      }, {}) || {}
    } catch {
      return {}
    }
  }

  const useEnvCssVariables = () => {
    const fileSystem = mixContext.fileSystem
    const readVariables = () => getEnvCssVariables(fileSystem?.filesMap?.[ENV_CONFIG_FILENAME]?.file?.source)
    const [variables, setVariables] = useState(readVariables)

    useEffect(() => {
      setVariables(readVariables())
      return fileSystem?.events.on('fileChange', ({ filename }) => {
        if (filename === ENV_CONFIG_FILENAME) {
          setVariables(readVariables())
        }
      })
    }, [fileSystem])

    return variables
  }

  const notifyMountedCanvas = () => {
    if (['default', 'prototype'].includes(frontendMode)) {
      notifyCanvasStatuses(mixContext)
    }
  }

  type CanvasInfo = { filename?: string; widgetName?: string | null }

  type RouteComponentType = React.ReactElement['type']
  const pageInfoByType = new WeakMap<React.JSXElementConstructor<any>, CanvasInfo>()

  const getCanvasTitle = (info?: CanvasInfo, fallbackFilename?: string): string | undefined => {
    if (!info?.widgetName) return

    const filesMap = mixContext.fileSystem?.filesMap
    const jsDocMap = (info.filename && filesMap?.[info.filename]?.file?.jsDocMap)
      || (fallbackFilename && filesMap?.[fallbackFilename]?.file?.jsDocMap)

    if (jsDocMap) {
      try {
        const title = JSON.parse(decodeURIComponent(jsDocMap))?.[info.widgetName]?.title
        if (typeof title === 'string' && title) return title
      } catch {
        // 不完整的 JSDoc 数据不影响画布外壳渲染。
      }
    }
  }

  const Page = (params: React.PropsWithChildren<{ path?: string, fallbackParams?: CanvasInfo }>) => {
    const { path = '/', children, fallbackParams } = params;
    const theme = mixContext.resolveActiveTheme();
    const envCssVariables = useEnvCssVariables();
    const containerRef = useRef<HTMLDivElement>(null);
    const { visible, lastHeight } = useCanvasVisibility(containerRef, isDesign(), true);
    useElementResizeObserver(containerRef);
    const [container, setContainer] = useState<PageContextValue | null>(null);
    const [style, setStyle] = useState<React.CSSProperties>({      
      width: canvasWidth,
      // minHeight: canvasHeight
    });
    const lessRef = useRef<{ filename: string, off: () => void }>({
      filename: '',
      off: () => {}
    });
    const cssCleanupRef = useRef<(() => void) | null>(null);

    useEffect(() => {
      return () => {
        lessRef.current?.off?.()
      }
    }, [])

    useLayoutEffect(() => {
      let exeCount = 0
      if (!isDesign() && fallbackParams) {
        containerRef.current?.setAttribute("data-canvas-tag", `page:${fallbackParams.filename}:${fallbackParams.widgetName}`);
        if (fallbackParams.filename) containerRef.current?.setAttribute('data-zone-filename', fallbackParams.filename)
        if (fallbackParams.widgetName) containerRef.current?.setAttribute('data-widget-name', fallbackParams.widgetName)
      }
      setContainer({
        container: containerRef.current!.querySelector('[data-container]')!,
        onPageInfo: (params) => {
          if (exeCount) {
            return
          }
          exeCount = 1
          try {
            if (containerRef.current) {
              containerRef.current.setAttribute("data-canvas-tag", `page:${params.filename}:${params.widgetName}`);
              containerRef.current.setAttribute('data-zone-filename', params.filename)
              let widgetName = params?.widgetName
              if (!widgetName) {
                const firstWidget = containerRef.current.querySelector('[data-widget-name]');
                widgetName = firstWidget?.getAttribute('data-widget-name');
              }
              // 将 widgetName 直接写到区域容器上，这样 MutationObserver 无需再深入子树找 data-widget-name
              if (widgetName) {
                containerRef.current.setAttribute("data-widget-name", widgetName);
              }
              // if (mdCompiled) {
              //   const docs = widgetName && (mdCompiled[widgetName] || mdCompiled[widgetName.toLowerCase()]);
              //   const title = docs?.title;
              //   if (title) {
              //     containerRef.current.setAttribute("data-zone-title", title);
              //   }
              // }

              const title = isDesign() ? getCanvasTitle({ filename: params.filename, widgetName }) : undefined
              if (title) {
                containerRef.current.setAttribute("data-zone-title", title)
              }

              const container = containerRef.current.querySelector(`[data-widget-name="${widgetName}"]`)
              let dataLoc = container?.getAttribute('data-loc') || container?.querySelector('[data-loc]')?.getAttribute('data-loc')

              if (!dataLoc) {
                dataLoc = containerRef.current.querySelector('[data-loc]')?.getAttribute('data-loc')
              }

              if (dataLoc) {
                const loc = JSON.parse(dataLoc);
                const { files } = loc;
                if (files?.less && frontendMode !== 'prototype') {
                  if (files.less !== lessRef.current.filename) {
                    const fileSystem = mixContext.fileSystem
                    lessRef.current.off()
                    lessRef.current.filename = files.less
                    lessRef.current.off = fileSystem.fileWatcher.watch(files.less, (event) => {
                      const { file, type } = event
                      if (['create', 'update'].includes(type)) {
                        const lessCode = typeof file?.source === 'string' ? decodeURIComponent(file.source) : ""
                        const style = {
                          width: canvasWidth,
                          minHeight: canvasHeight
                        }
                        const { width, height } = parseFrameSize(lessCode);
                        if (width) {
                          // const numberWidth = parseInt(width)
                          // style.width = numberWidth > canvasWidth ? canvasWidth : numberWidth
                          style.width = width
                        }
                        if (height) {
                          style.height = height
                          Reflect.deleteProperty(style, 'minHeight')
                        } else {
                          const bcr = containerRef.current!.getBoundingClientRect()
                          if (bcr.height) {
                            Reflect.deleteProperty(style, 'minHeight')
                          }
                        }
                        setStyle(style)
                      }
                    })
                  }
                } else {
                  // console.error('[@动态解析] 请重新编译jsx，支持files', containerRef.current);
                }

                if (!title && files?.jsx) {
                  const fallbackTitle = getCanvasTitle({ filename: params.filename, widgetName }, files.jsx)
                  if (fallbackTitle) {
                    containerRef.current.setAttribute("data-zone-title", fallbackTitle)
                  }
                }
              }
            }
          } catch (e) {
            // console.error(`[@动态解析]`, e)
          }
        }
      })
    }, [])

    useEffect(() => {
      if (isDesign() && visible && container && containerRef.current) {
        notifyMountedCanvas()
      }
    }, [visible, container])

    const breakpoint = useBreakpoints(path, mixContext, prototypeEvents)

    useLayoutEffect(() => {
      return () => {
        cssCleanupRef.current?.()
      }
    }, [])

    return (
      <div
        ref={containerRef} 
        data-zone-type='page'
        data-zone-kind='page'
        data-desn-page={path}
        data-canvas-tag={isDesign() && fallbackParams ? `page:${fallbackParams.filename}:${fallbackParams.widgetName}` : undefined}
        data-zone-filename={isDesign() ? fallbackParams?.filename : undefined}
        data-widget-name={isDesign() ? fallbackParams?.widgetName : undefined}
        data-zone-title={(isDesign() && getCanvasTitle(fallbackParams)) || commonLang.page}
        {...(breakpoint ? {
          ['data-zone-show-type']: breakpoint.id,
        } : {})}
        style={{
          // [TODO]
          // height: '100%',
          width: 'fit-content',
          height: visible ? 'fit-content' : lastHeight ?? canvasHeight,
          // 设置hidden会导致引擎注入的调试工具条和宽高拖拽条被隐藏
          // overflow: isDesign() ? 'visible' : 'hidden',
          ...style,
          ...(breakpoint ? {
            ...(breakpoint.width != null ? { width: breakpoint.width } : {}),
            ...(breakpoint.height != null ? { height: breakpoint.height } : {}),
            // minWidth: breakpoint.width,
            // maxWidth: breakpoint.width,
          } : {}),
          // ...(data?.frameStyle?.width
          //   ? { width: data.frameStyle.width }
          //   : { minWidth: 1200, width: 'fit-content' }
          // ),
          // minHeight: 600,
          transform: 'scale(1)',
          // height: 'fit-content',
          ...pageStyle,
          ...env._debugTarget?.style,
          ...theme?.vars?.reduce((pre, cur) => {
            pre[cur.propertyName] = cur.value;
            return pre;
          }, {}),
          ...envCssVariables,
          containerType: 'inline-size',
        }}
      >
        <div data-container style={{ width: '100%', height: '100%', position: 'relative', transform: 'translate(0)' }}>
          {visible && container && (
            <Wrapper container={containerRef.current!.querySelector('[data-container]')!}>
              <PageContext.Provider value={container}>
                {children}
              </PageContext.Provider>
            </Wrapper>
          )}
        </div>
      </div>
    )
  }

  const RuntimeRoute = (params: { _route: string, _Component: React.FC<any>, _appParams?: any }) => {
    const { _route, _Component: Component, _appParams } = params;
    const [{ stack, cursor }, dispatch] = useReducer(
      routerReducer,
      { stack: [{ path: _route, state: undefined }], cursor: 0 }
    )

    const currentEntry = stack[cursor]
    const rawPath = currentEntry.path || '/'
    const searchIndex = rawPath.indexOf('?')
    const currentPath = searchIndex >= 0 ? rawPath.slice(0, searchIndex) : rawPath
    const currentSearch = searchIndex >= 0 ? rawPath.slice(searchIndex) : ''

    // navigate 无外部依赖，引用永远稳定，不会触发消费者重渲染
    const navigate = useCallback((to, options: any = {}) => {
      if (typeof to === 'number') dispatch({ type: 'GO', delta: to })
      else if (options.replace) dispatch({ type: 'REPLACE', to, state: options.state })
      else dispatch({ type: 'PUSH', to, state: options.state })
    }, [])

    const locationState = currentEntry.state

    const contextValue = useMemo<RouterContextValue>(
      () => ({ currentPath, search: currentSearch, params: {}, navigate, locationState, routeBase: '' }),
      [currentPath, currentSearch, navigate, locationState]
    )

    return (
      <div className={css.routesRuntime} style={{...debugTarget?.rootStyle}}>
        <Page path={rawPath} fallbackParams={_appParams}>
          <RouterContext.Provider value={contextValue}>
            <Component {...params}/>
          </RouterContext.Provider>
        </Page>
      </div>
    )
  }

  const Routes = (params: React.PropsWithChildren) => {
    const { children } = params;
    const appCtx = useContext(AppContext);
    const routerContext = useContext(RouterContext)
    if (appCtx.state === 'collect_routes') {
      React.Children.forEach(children, (child) => {
        if (React.isValidElement(child) && (child.type as any).__type === ROUTE_TYPE) {
          const { path, index, element } = child.props;
          if (element && element.type && element.type.__type !== DESIGNPOPUP_TYPE) {
            /**
             * 1. 如果element渲染弹窗，忽略
             * 2. 通配符路由通常作为布局/兜底承载具体子路由，自身不作为独立页面收集
             */
            if (!isWildcardPath(path)) {
              appCtx.registerRoute(
                joinRoutePaths(appCtx.routeBase, transformPath({ index, path })),
                element
              );
            }
          }
        }
      });

      // 不应该在收集阶段渲染，内容多了性能较差

      return null;
      // return children;
    }

    let matchedChild: React.ReactNode = null
    let matchedScore = -Infinity

    React.Children.forEach(children, (child) => {
      if (!React.isValidElement(child) || (child.type as any).__type !== ROUTE_TYPE) return

      const routeMatch = getRouteMatch(child.props, routerContext.currentPath, routerContext.routeBase)
      if (routeMatch && routeMatch.score > matchedScore) {
        matchedChild = child
        matchedScore = routeMatch.score
      }
    });

    return matchedChild;
  }

  const Route = (params: { index?: number | boolean; path?: string; element: React.ReactElement}) => {
    const { index, path, element } = params;
    const appContext = useContext(AppContext)
    const routerContext = useContext(RouterContext)

    if (!element) {
      return null
    }

    if (appContext.state === 'collect_routes') {
      const nextElement = element.props['data-loc'] ? element : React.cloneElement(element, { ['data-loc']: '1' })
      const wildcardBase = getWildcardRouteBase(path)

      if (wildcardBase !== null) {
        return (
          <AppContext.Provider
            value={{
              ...appContext,
              routeBase: joinRoutePaths(appContext.routeBase, wildcardBase)
            }}
          >
            {nextElement}
          </AppContext.Provider>
        )
      }

      return nextElement
    } else if (index || path) {
      const routeMatch = getRouteMatch({ index, path }, routerContext.currentPath, routerContext.routeBase)
      if (routeMatch) {
        // 兼容，做拖拽dom能力，在外层包了一个div，需要这个函数来做判断
        const actualElement = unwrapIfCustomWrapper(element);
        const nextElement = React.cloneElement(actualElement, {
          ['data-loc']: actualElement.props['data-loc'] || '1',
          ['_mybricks_page']: true
        })

        const wildcardBase = getMatchedWildcardBase(routeMatch.currentPath, routeMatch.matched.params['*'])
        const mergedContext = {
          ...routerContext,
          params: { ...routerContext.params, ...routeMatch.matched.params },
          routeBase: wildcardBase !== null ? joinRoutePaths(routerContext.routeBase, wildcardBase) : routerContext.routeBase
        }

        if (
          Object.keys(routeMatch.matched.params).length > 0 ||
          routerContext.search ||
          wildcardBase !== null
        ) {
          return (
            <RouterContext.Provider value={mergedContext}>
              {nextElement}
            </RouterContext.Provider>
          )
        }
        return nextElement;
      }
    }

    return null
  }

  Route.__type = ROUTE_TYPE

  const useLocation = (): { pathname: string; search: string; state: unknown } => {
    const ctx = useContext(RouterContext)
    if (!ctx) throw new Error('useLocation must be used within a <Routes>')
    return { pathname: ctx.currentPath, search: ctx.search, state: ctx.locationState }
  }

  const useNavigate = (): NavigateFn => {
    const ctx = useContext(RouterContext)
    if (!ctx) throw new Error('useNavigate must be used within a <Routes>')
    return ctx.navigate
  }

  const useParams = (): Record<string, string> => {
    const ctx = useContext(RouterContext)
    if (!ctx) throw new Error('useParams must be used within a <Routes>')
    return ctx.params
  }

  const popupRefRegistry: Record<string, React.FC[]> = {};
  let popupRefRegistryForceUpdate: (() => void) | null = null;

  // const EnvConfigPanelContainer = () => {
  //   const [, forceUpdate] = useReducer((n: number) => n + 1, 0)

  //   useEffect(() => {
  //     const fileSystem = mixContext.fileSystem
  //     return fileSystem?.events.on('fileChange', ({ filename, type }) => {
  //       if (filename === ENV_CONFIG_FILENAME && ['create', 'update', 'delete'].includes(type)) {
  //         forceUpdate()
  //       }
  //     })
  //   }, [])

  //   const envFile = mixContext.fileSystem?.filesMap?.[ENV_CONFIG_FILENAME]?.file
  //   return envFile ? (
  //     <EnvConfigPanel
  //       env={envFile.source}
  //       onSave={(source, refElement, action) => {
  //         const previousSource = decodeURIComponent(envFile.source)
  //         if (source === previousSource) return
  //         const actionId = randomUUID()

  //         undoRedoManager.executeBranch({
  //           execute() {
  //             mixContext.updateFile({ fileName: ENV_CONFIG_FILENAME, content: source })
  //             mixContext.component!.actions.addUserAction({
  //               id: actionId,
  //               type: action.type,
  //               title: action.title,
  //               refElement,
  //             })
  //           },
  //           undo() {
  //             mixContext.updateFile({ fileName: ENV_CONFIG_FILENAME, content: previousSource })
  //             mixContext.component!.actions.removeUserAction(actionId)
  //           },
  //         })
  //       }}
  //     />
  //   ) : null
  // }

  const appRef = (Component, params?: CanvasInfo) => {
    // const ObservedComponent = observer(Component);
    const ObservedComponent = Component;
    return (props) => {
      if (isDesign()) {
        const collectingRoutes = useRef<string[]>([]);
        const collectingPageInfo = useRef(new Map<string, CanvasInfo>());
        // FileSystem 的默认导出和命名导出都经过热更新组件包装。
        // 在路由收集阶段建立包装类型到实际组件的映射，避免逐路由遍历文件。
        const hotComponentImplementations = useMemo(() => {
          const implementations = new Map<RouteComponentType, RouteComponentType>()
          for (const entry of Object.values(mixContext.fileSystem?.filesMap || {})) {
            if (entry.module?.default && entry.currentImpl) {
              implementations.set(entry.module.default, entry.currentImpl)
            }
            for (const [name, namedEntry] of Object.entries(entry.namedEntries || {})) {
              const wrapped = entry.module?.[name]
              if (wrapped && namedEntry.currentImpl) {
                implementations.set(wrapped, namedEntry.currentImpl)
              }
            }
          }
          return implementations
        }, [])
        const collectingRouteTypes = useRef<Set<RouteComponentType>>(new Set());
        const [, forceUpdate] = React.useReducer((x: number) => x + 1, 0);
        React.useEffect(() => {
          popupRefRegistryForceUpdate = forceUpdate;
          return () => {
            if (popupRefRegistryForceUpdate === forceUpdate) popupRefRegistryForceUpdate = null;
          };
        }, [forceUpdate]);

        const [app, setApp] = useState<AppContextValue>({
          state: 'collect_routes',
          registerRoute: (path: string, element: React.ReactElement) => {
            if (frontendMode === 'default') {
              // A page can be registered under several routes. Render it once on the design canvas.
              if (collectingRouteTypes.current.has(element.type)) return;
              collectingRouteTypes.current.add(element.type);
            }
            collectingRoutes.current.push(path);
            let componentType = unwrapIfCustomWrapper(element).type
            const visitedTypes = new Set<RouteComponentType>()
            while (!visitedTypes.has(componentType)) {
              visitedTypes.add(componentType)
              const pageInfo = typeof componentType === 'function'
                ? pageInfoByType.get(componentType)
                : undefined
              if (pageInfo) {
                collectingPageInfo.current.set(path, pageInfo)
                break
              }
              const implementation = hotComponentImplementations.get(componentType)
              if (!implementation) break
              componentType = implementation
            }
          },
          routeBase: ''
        })

        useLayoutEffect(() => {
          // @ts-ignore
          window.__mybricksai_collectingRoutes__ = () => {
            return collectingRoutes;
          }
          setApp((app) => {
            return {
              ...app,
              state: 'runtime'
            }
          })

          let unWatchYaml;
          if (['default', 'prototype'].includes(frontendMode)) {
            unWatchYaml = mixContext.fileSystem!.fileWatcher.watch('.agent/display-mock/interactive-scripts.yaml', () => {
              notifyCanvasStatuses(mixContext)
            })
          }

          return () => {
            unWatchYaml?.()
          }
        }, [])

        useEffect(() => {
          if (app.state === 'runtime') {
            console.log('app.status === "runtime"')
            mixContext.component?.actions.loaded?.()
          }
        }, [app.state])

        return (
          <AppContext.Provider value={app}>
            {/* <EnvConfigPanelContainer /> */}
            {app.state === "collect_routes" && (
              <ObservedComponent {...props} _env={_env}/>
            )}
            {app.state === 'runtime' && (
              <>
                {collectingRoutes.current.length > 0 ? collectingRoutes.current.map((route, index) => {
                  return (
                    <Page
                      key={`${route}:${index}`}
                      path={route}
                      fallbackParams={collectingPageInfo.current.get(route)}
                    >
                      <CollectingRoute
                        {...props}
                        _env={_env}
                        _route={route}
                        _Component={ObservedComponent}
                      />
                    </Page>
                  )
                }) : (
                  <Page
                    path={'/'}
                    fallbackParams={params}
                  >
                    <ObservedComponent {...props} _env={_env}/>
                  </Page>
                )}
              </>
            )}
            {app.state === 'runtime' && (
              Object.entries(popupRefRegistry).map(([filename, DialogRoots]) => {
                return DialogRoots.map((DialogRoot) => {
                  // @ts-ignore
                  return <DialogRoot key={(DialogRoot as any).__popupCanvasPath || filename} __mybricks_show/>
                })
              })
            )}
          </AppContext.Provider>
        )
      }

      // useLayoutEffect(() => {
      //   let cssFileNames: string[] = []
      //   if (frontendMode === 'prototype') {
      //     const fileSystem = mixContext.fileSystem
      //     const STYLE_REPLACE_ID = '__mybricks_ai_module_id__';
      //     Object.entries(fileSystem!.filesMap).forEach(([_, { file, module }]) => {
      //       if (file.filename.endsWith('.less')) {
      //         const cssText = getCompiledCssContent(module)

      //         const myContent = cssText
      //           .replaceAll(`.${STYLE_REPLACE_ID} *`, `.${STYLE_REPLACE_ID}*`)
      //           .replaceAll(`.${STYLE_REPLACE_ID} ::before`, `.${STYLE_REPLACE_ID}::before`)
      //           .replaceAll(`.${STYLE_REPLACE_ID} ::after`, `.${STYLE_REPLACE_ID}::after`)
      //           .replaceAll(`.${STYLE_REPLACE_ID}`, `:where(.${comId})`)
      //           .replace(/:where\(\.[^)]+\)\s*(:root\b)/g, ':host') // 引擎shadowdom内oot替换为:host
      //         // 组件id + 文件路径，保证唯一性
      //         const cssId = `${comId}_${file.filename}`.replace(/\./g, '__').replace(/\//g, '_')
      //         cssFileNames.push(cssId)
      //         env.canvas.css.set(cssId, myContent)
      //       }
      //     })
      //   }

      //   return () => {
      //     if (frontendMode === 'prototype') {
      //       cssFileNames.forEach(id => env.canvas.css.remove(id))
      //     }
      //   }
      // }, [])

      if (props._standalone) {
        useEffect(() => {
          mixContext.component?.actions.loaded?.()
        }, [])

        /**
         * 独立渲染，不使用默认的react-router-dom
         */
        return <ObservedComponent {...props} _env={_env}/>
      }

      return (
        <RuntimeRoute
          {...props}
          _env={_env}
          _route={env._debugTarget?.pageIndex}
          _appParams={params}
          _Component={ObservedComponent}
        />
      )
    }
  }

  const comRef = (Component: any, params) => {
    // const ObservedComponent = observer(Component);
    const ObservedComponent = Component;

    const ReferencedComponent = function comRef (props: any) {
      const pageContext = useContext(PageContext);

      useLayoutEffect(() => {
        if (props['_mybricks_page']) {
          pageContext.onPageInfo(params)
        }
      }, [props['_mybricks_page'], pageContext])

      return (
        <ObservedComponent {...props} _env={_env} popupNode={pageContext.container}/>
      );
    };
    if (isDesign()) pageInfoByType.set(ReferencedComponent, params)
    return ReferencedComponent
  };

  const DesignPopup = () => null;
  DesignPopup.__type = DESIGNPOPUP_TYPE

  const popupRef = (Component: any, params) => {
    // const ObservedComponent = observer(Component);
    const ObservedComponent = Component;
    const { ErrorView } = params;
    const popupCanvasPath = getPopupCanvasPath(params)
    let realProps = {}
    let designParentElement: HTMLElement | null = null
    let designParentColor = ''
    const getDesignParentColor = () => {
      if (designParentElement) designParentColor = window.getComputedStyle(designParentElement).color
      return designParentColor
    }
    const DialogRoot = (props) => {
      if (isDesign() && !props.__mybricks_show) {
        realProps = props
        const attachPlaceholder = useMemo(() => {
          let parent: HTMLElement | null = null
          return (element: HTMLDivElement | null) => {
            if (element) {
              parent = element.parentElement
              designParentElement = parent
            } else if (designParentElement === parent) {
              getDesignParentColor()
              designParentElement = null
            }
          }
        }, [])
        return (
          <div
            ref={attachPlaceholder}
            style={{ display: 'none' }}
          />
        )
      }
      const theme = mixContext.resolveActiveTheme();
      const envCssVariables = useEnvCssVariables();
      const [popupStyle, setPopupStyle] = useState({})
      const breakpoint = useBreakpoints(popupCanvasPath, mixContext, prototypeEvents)

      if (isDesign()) {
        const containerRef = useRef<HTMLDivElement>(null);
        const { visible } = useCanvasVisibility(containerRef, true);
        useElementResizeObserver(containerRef);
        const [container, setContainer] = useState<HTMLDivElement | null>(null);
        const [style, setStyle] = useState<React.CSSProperties>({
          width: canvasWidth,
          // minWidth: canvasWidth,
          // maxWidth: canvasWidth,
          height: canvasHeight
        });
        const lessRef = useRef<{ filename: string, off: () => void }>({
          filename: '',
          off: () => {}
        });

        useLayoutEffect(() => {
          setContainer(containerRef.current!)

          const fileSystem = mixContext.fileSystem!
          const offFileWatcher = fileSystem.events.on('fileChange', ({ filename, type }) => {
            if (type === 'update' && (filename.endsWith('.less') || filename.endsWith('.tsx'))) {
              setPopupStyle({
                color: getDesignParentColor()
              })
            }
          })

          return () => {
            offFileWatcher()
            lessRef.current?.off?.()
          }
        }, [])

        // useLayoutEffect(() => {
        //   setContainer(containerRef.current!)
        // }, [])

        useEffect(() => {
          setPopupStyle({
            color: getDesignParentColor()
          })
          try {
            if (visible && containerRef.current && container) {
              let widgetName = params?.widgetName
              if (!widgetName) {
                const firstWidget = containerRef.current?.querySelector('[data-widget-name]');
                widgetName = firstWidget?.getAttribute('data-widget-name');
              }
              // if (mdCompiled) {
              //   const docs = widgetName && (mdCompiled[widgetName] || mdCompiled[widgetName.toLowerCase()]);
              //   const title = docs?.title;
              //   if (title) {
              //     containerRef.current!.setAttribute("data-zone-title", title);
              //   }
              // }

              if (widgetName) {
                containerRef.current.setAttribute("data-widget-name", widgetName)
              }
              const title = getCanvasTitle({ filename: params.filename, widgetName })
              if (title) {
                containerRef.current.setAttribute("data-zone-title", title)
              }

              const container = containerRef.current?.querySelector(`[data-widget-name="${widgetName}"]`)
              let dataLoc = container?.getAttribute('data-loc') || container?.querySelector('[data-loc]')?.getAttribute('data-loc')

              if (!dataLoc) {
                dataLoc = containerRef.current?.querySelector('[data-loc]')?.getAttribute('data-loc')
              }

              if (dataLoc) {
                const loc = JSON.parse(dataLoc);
                const { files } = loc;
                if (files?.less && frontendMode !== 'prototype') {
                  if (files.less !== lessRef.current.filename) {
                    const fileSystem = mixContext.fileSystem
                    lessRef.current.off()
                    lessRef.current.filename = files.less
                    lessRef.current.off = fileSystem.fileWatcher.watch(files.less, (event) => {
                      const { file, type } = event
                      if (['create', 'update'].includes(type)) {
                        const lessCode = typeof file?.source === 'string' ? decodeURIComponent(file.source) : ""
                        const style: React.CSSProperties = {
                          width: canvasWidth,
                          height: canvasHeight
                        }
                        const { width, height } = parseFrameSize(lessCode);
                        if (width) {
                          const numberWidth = parseInt(width)
                          style.width = numberWidth > canvasWidth ? canvasWidth : numberWidth
                          style.minWidth = style.width
                          style.maxWidth = style.width
                        }
                        if (height) {
                          style.height = height
                        }
                        setStyle(style)
                      }
                    })
                  }
                } else {
                  // console.error('[@动态解析] 请重新编译jsx，支持files', containerRef.current);
                }

                if (!title && files?.jsx) {
                  const fallbackTitle = getCanvasTitle({ filename: params.filename, widgetName }, files.jsx)
                  if (fallbackTitle) {
                    containerRef.current.setAttribute("data-zone-title", fallbackTitle)
                  }
                }
              }

              notifyMountedCanvas()
            }
          } catch (e) {
            // console.error(`[@动态解析]`, e)
          }
        }, [container, visible])

        return (
          <div
            ref={containerRef}
            data-zone-type="page"
            data-zone-kind="popup"
            data-desn-page={popupCanvasPath}
            data-canvas-tag={`popup:${params.filename}:${params.widgetName}`}
            data-zone-filename={params.filename}
            data-zone-title={getCanvasTitle(params) || commonLang.popup}
            data-widget-name={params.widgetName}
            className={css.popupContainer}
            {...(breakpoint ? {
              ['data-zone-show-type']: breakpoint.id,
            } : {})}
            style={{
              ...style,
              ...(breakpoint ? {
                ...(breakpoint.width != null ? { width: breakpoint.width } : {}),
                ...(breakpoint.height != null ? { height: breakpoint.height } : {}),
                // minWidth: breakpoint.width,
                // maxWidth: breakpoint.width,
              } : {}),
              // ...(breakpoint ? {
              //   ...(breakpoint.width != null ? { width: breakpoint.width } : {}),
              //   ...(breakpoint.width != null ? {
              //     minWidth: breakpoint.width,
              //     maxWidth: breakpoint.width,
              //   } : {}),
              //   ...(breakpoint.height != null ? { height: breakpoint.height } : {}),
              // } : {}),
              display: 'inline-block',
              transform: 'scale(1)',
              ...theme?.vars?.reduce((pre, cur) => {
                pre[cur.propertyName] = cur.value;
                return pre;
              }, {}),
              ...envCssVariables,
              containerType: 'inline-size',
            }}>
              <div data-container style={{ width: '100%', height: '100%', overflow: 'auto', position: 'relative', ...popupStyle }}>
                {visible && container && (
                  <Wrapper container={containerRef.current!.querySelector('[data-container]')!}>
                    <PageContext.Provider value={{ container, onPageInfo: () => {} }}>
                      <ErrorView>
                        <ObservedComponent
                          {...props}
                          {...realProps}
                          _env={_env}
                          popupNode={container.firstChild}
                          wrapper={container.firstChild}
                        />
                      </ErrorView>
                    </PageContext.Provider>
                  </Wrapper>
                )}
              </div>
          </div>
        );
      } else {
        const pageContext = useContext(PageContext);
        
        return pageContext.container && (
          <ObservedComponent
            {...props}
            _env={_env}
            popupNode={pageContext.container}
            wrapper={pageContext.container}
          />
        )
      }
    };
    if (isDesign()) {
      ;(DialogRoot as any).__popupCanvasPath = popupCanvasPath
      if (!popupRefRegistry[params.filename]) {
        popupRefRegistry[params.filename] = []
      }
      popupRefRegistry[params.filename].push(DialogRoot)
      popupRefRegistryForceUpdate?.();
    }
    return DialogRoot
  };

  const createCapturedLogger = (targetLogger: any = {}, bindings: LoggerBindings = {}) => {
    return new Proxy(targetLogger ?? {}, {
      get(target, prop: string | symbol) {
        if (prop === 'child') {
          return (nextBindings?: LoggerBindings | string) => {
            const childBindings = mergeLoggerBindings(bindings, nextBindings);
            const originalChild = typeof target.child === 'function' ? target.child.bind(target) : null;
            const childLogger = originalChild ? originalChild(nextBindings) : {};

            return createCapturedLogger(childLogger, childBindings);
          };
        }

        if (!isLoggerMethod(prop)) {
          return () => {};
        }

        const original = typeof target[prop] === 'function' ? target[prop].bind(target) : (() => {});

        return (...args: any[]) => {
          const result = original(...args);
          collectDebugLogs({ type: 'logger', method: prop, args, bindings, result });
          return result;
        };
      }
    });
  };

  const nextLogger = logger({ id: comId, mode: _env.mode })
  // 将 logger 的调用同步收集到 debugLogs（设计态、运行态均收集）
  const capturedLogger = createCapturedLogger(nextLogger);
  /**
   * 浮层类组件在设计态默认展开
   */
  const PopupVisible = () => {
    if (_env.mode !== 'design') {
      // 运行态不做任何处理，保留类字段原始初始值
      return;
    }
    // 设计态：强制初始值为 true 且不允许修改（setter 静默忽略赋值，避免严格模式报错）
    return {
      enumerable: true,
      configurable: true,
      get() {
        return true;
      },
      set() { 
        return false;
      },
    };
  }

  const cssVarToToken = (cssVar) => {
    return cssVar
      .replace(/^--/, '')
      .replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  }

  const useDesignToken = () => {
    const theme = mixContext.resolveActiveTheme();
    return theme?.vars?.reduce((pre, cur) => {
      const key = cssVarToToken(cur.propertyName);
      pre[key] = cur.value;
      return pre;
    }, {}) || {}
  }

  return {
    appRef,
    comRef,
    popupRef,
    pageRef: comRef, // [TEMP] 兼容老页面
    Routes,
    Route,
    useLocation,
    useNavigate,
    useParams,
    logger: capturedLogger,
    makeAutoObservable,
    /** 供运行时内部追加 logger 日志 */
    _collectDebugLogs: collectDebugLogs,
    PopupVisible,
    useDesignToken,

    /**
     * [TODO] 
     * 后续把这里和next-runtime合并
     * 引入热更新机制
     */
    _refreshPopups: (filename) => {
      if (popupRefRegistry[filename]?.length) {
        popupRefRegistry[filename] = []
        popupRefRegistryForceUpdate?.()
      }
    },
    updateConfigJson(filename, content) {
      try {
        if (filename === ENV_CONFIG_FILENAME) {
          mixContext.updateFile({ fileName: filename, content: JSON.stringify(content, null, 2) })
        }
      } catch (e) {
        console.error(e)
      }
    }
  }
}

export { createMyBricks }
