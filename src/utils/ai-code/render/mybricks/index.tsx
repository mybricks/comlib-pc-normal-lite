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
import { config as defaultConfig } from '../../../../mix/context';
import {
  isLoggerMethod,
  mergeLoggerBindings,
  type LoggerBindings,
} from '../logger';
import { useElementResizeObserver } from '../../../../hooks/useElementResizeObserver';
import prototype, { ProtoType } from './prototype';
import { notifyCanvasStatuses } from './page-status'
import CanvasWrapper from './components/canvasWrapper'
import { getDefaultDebugEnv } from '../../../../mix/debug-env'

const canvasVisibilityListeners = new Map<Element, (visible: boolean) => void>()
let canvasVisibilityObserver: IntersectionObserver | undefined

type CanvasSize = { width: number; height: number }

function useCanvasVisibility(
  ref: React.RefObject<HTMLElement>,
  enabled: boolean,
  getData: () => any,
  canvasId: string,
  contentReady: boolean,
) {
  const observe = enabled && typeof IntersectionObserver !== 'undefined'
  const [visible, setVisible] = useState(!observe)
  const measureRef = useRef<(() => void) | undefined>()
  const mounted = visible && contentReady
  const placeholder = observe && !mounted

  useLayoutEffect(() => {
    const element = ref.current
    if (!observe || !mounted || !element) return

    const measure = () => {
      // offsetWidth / offsetHeight 不受设计器缩放影响。
      const width = element.offsetWidth
      const height = element.offsetHeight
      if (width <= 0 || height <= 0) return

      const data = getData()
      const canvases = data._canvas ??= {}
      const canvas = canvases[canvasId] ??= {}
      const previous: CanvasSize | undefined = canvas.cachedSize
      if (previous?.width !== width || previous?.height !== height) {
        canvas.cachedSize = { width, height }
      }
    }

    measureRef.current = measure
    measure()
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (measureRef.current === measure) measure()
    }) : undefined
    resizeObserver?.observe(element)

    return () => {
      measureRef.current = undefined
      resizeObserver?.disconnect()
    }
  }, [ref, observe, mounted, getData, canvasId])

  useEffect(() => {
    const element = ref.current
    if (!observe || !element) return

    canvasVisibilityObserver ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        canvasVisibilityListeners.get(entry.target)?.(entry.isIntersecting)
      }
    })

    canvasVisibilityListeners.set(element, (nextVisible) => {
      if (!nextVisible) measureRef.current?.()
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
  }, [ref, observe])

  const cachedSize: CanvasSize | undefined = placeholder ? getData()._canvas?.[canvasId]?.cachedSize : undefined
  return { mounted, placeholder, cachedSize }
}

function resolveCanvasDimension(
  configured: React.CSSProperties['width'],
  fallback: React.CSSProperties['width'],
  placeholderSize?: number,
): React.CSSProperties['width'] {
  // 自适应尺寸在没有内容时无法撑开画布，使用占位尺寸。
  if (placeholderSize != null && (configured == null || /^(auto|fit-content|min-content|max-content)$/.test(String(configured)))) {
    return placeholderSize
  }
  return configured ?? fallback
}

const useBreakpoints = (path, mixContext: RuntimeContext, prototypeEvents: ProtoType['events']) => {
  const [breakpoint, setBreakpoint] = useState<any>(null)

  useLayoutEffect(() => {
    if (!path) {
      return
    }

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
      const data = mixContext.component?.params.data
      if (!data) return
      data._canvas ??= {}
      data._canvas[path] ??= {}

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
            ...data._canvas[path],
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

    updateBreakpoint(mixContext.component?.params.data._canvas?.[path]?.viewportId)
    prototypeEvents.on(path, fn)

    const off = prototypeEvents.on('appConfig', (appConfig) => {
      updateBreakpoint(mixContext.component?.params.data._canvas?.[path]?.viewportId)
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
  const config = props.context.config ?? defaultConfig
  const frontendMode = config.getFrontendMode()

  const Wrapper = config.getFrontendWrapper() || (({ children }) => children)

  // 配置的画布信息
  const { width: canvasWidth = 1440, height: canvasHeight = 900, update } = window._sandbox_.config.componentRuntime?.canvas || {}
  
  const { comId, runtimeMode, env, data, logger, showCanvasToolbar, context: mixContext } = props;
  const getCanvasData = () => mixContext.component?.params.data ?? data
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
    const [container, setContainer] = useState<PageContextValue | null>(null);
    const { mounted, placeholder, cachedSize } = useCanvasVisibility(containerRef, isDesign(), getCanvasData, path, !!container);
    useElementResizeObserver(containerRef);
    const [resolvedTitle, setResolvedTitle] = useState<string>();
    const debugging = debugTarget?.type === 'page'
    const debugTitle = debugging && debugTarget.pageIndex === path ? debugTarget.title : undefined
    const canvasTitle = resolvedTitle || (showCanvasToolbar && debugTitle) || (isDesign() && getCanvasTitle(fallbackParams)) || commonLang.page
    const [style, setStyle] = useState<React.CSSProperties>({});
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

              const title = isDesign() ? getCanvasTitle({ filename: params.filename, widgetName }) : undefined
              if (title) {
                // containerRef.current.setAttribute("data-zone-title", title)
                setResolvedTitle(title)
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
                        const style: React.CSSProperties = {
                          minHeight: canvasHeight
                        }
                        const { width, height } = parseFrameSize(lessCode);
                        if (width) {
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
                    // containerRef.current.setAttribute("data-zone-title", fallbackTitle)
                    setResolvedTitle(fallbackTitle)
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
      if (isDesign() && mounted && containerRef.current) {
        notifyMountedCanvas()
      }
    }, [mounted, container])

    const breakpoint = useBreakpoints(path, mixContext, prototypeEvents)

    useLayoutEffect(() => {
      return () => {
        cssCleanupRef.current?.()
      }
    }, [])

    const onDebug = () => {
      const component = mixContext.component
      if (!component) return

      if (debugging) {
        component.events.emit('debugTarget', undefined)
        config.getOnDebug()(false)
        return
      }

      const page = containerRef.current
      const canvasWrapper = page?.parentElement
      if (!page || !canvasWrapper) return

      // 调试态的 RuntimeRoute 与设计态画布共用布局父容器。
      let root = canvasWrapper.parentElement
      while (root && window.getComputedStyle(root).display === 'contents') {
        root = root.parentElement
      }
      if (!root) return

      const rootRect = root.getBoundingClientRect()
      const wrapperRect = canvasWrapper.getBoundingClientRect()
      const rootStyle = window.getComputedStyle(root)
      const scale = root.offsetWidth ? rootRect.width / root.offsetWidth || 1 : 1
      const paddingLeft = parseFloat(rootStyle.paddingLeft) || 0
      const paddingRight = parseFloat(rootStyle.paddingRight) || 0
      const paddingTop = parseFloat(rootStyle.paddingTop) || 0
      const borderLeft = parseFloat(rootStyle.borderLeftWidth) || 0
      const borderTop = parseFloat(rootStyle.borderTopWidth) || 0
      const left = (wrapperRect.left - rootRect.left) / scale - borderLeft - paddingLeft + root.scrollLeft
      const top = (wrapperRect.top - rootRect.top) / scale - borderTop - paddingTop + root.scrollTop

      data._activeDebugEnv = getDefaultDebugEnv(data, config)
      config.getOnDebug()(true)
      component.events.emit('debugTarget', {
        type: 'page',
        pageIndex: path,
        title: canvasTitle,
        filename: page.getAttribute('data-zone-filename'),
        showType: page.getAttribute('data-zone-show-type'),
        style: { width: page.offsetWidth },
        rootStyle: {
          width: Math.max(root.clientWidth - paddingLeft - paddingRight, left + canvasWrapper.offsetWidth),
          height: 'fit-content',
          paddingLeft: left,
          paddingTop: top,
        },
      })
    }

    return (
      <CanvasWrapper
        showCanvasToolbar={showCanvasToolbar}
        title={canvasTitle}
        debugging={debugging}
        onDebug={isDesign() || debugging ? onDebug : undefined}
      >
        <div
          ref={containerRef}
          data-zone-type='page'
          data-zone-kind='page'
          data-desn-page={path}
          data-canvas-tag={isDesign() && fallbackParams ? `page:${fallbackParams.filename}:${fallbackParams.widgetName}` : undefined}
          data-zone-filename={isDesign() ? fallbackParams?.filename : undefined}
          data-widget-name={isDesign() ? fallbackParams?.widgetName : undefined}
          data-zone-title={canvasTitle}
          {...(breakpoint ? {
            ['data-zone-show-type']: breakpoint.id,
          } : {})}
          style={{
            ...style,
            width: resolveCanvasDimension(breakpoint?.width ?? style.width, canvasWidth, placeholder ? cachedSize?.width ?? canvasWidth : undefined),
            height: resolveCanvasDimension(breakpoint?.height ?? style.height, 'fit-content', placeholder ? cachedSize?.height ?? canvasHeight : undefined),
            transform: 'scale(1)',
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
            {mounted && container && (
              <Wrapper container={containerRef.current!.querySelector('[data-container]')!}>
                <PageContext.Provider value={container}>
                  {children}
                </PageContext.Provider>
              </Wrapper>
            )}
          </div>
        </div>
      </CanvasWrapper>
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

  const appRef = (Component, params?: CanvasInfo) => {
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
            mixContext.component?.actions.loaded?.()
          }
        }, [app.state])

        return (
          <AppContext.Provider value={app}>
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
        const [container, setContainer] = useState<HTMLDivElement | null>(null);
        const { mounted, placeholder, cachedSize } = useCanvasVisibility(containerRef, true, getCanvasData, popupCanvasPath, !!container);
        useElementResizeObserver(containerRef);
        const [resolvedTitle, setResolvedTitle] = useState<string>();
        const canvasTitle = resolvedTitle || getCanvasTitle(params) || commonLang.popup
        const [style, setStyle] = useState<React.CSSProperties>({});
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

        useEffect(() => {
          setPopupStyle({
            color: getDesignParentColor()
          })
          try {
            if (mounted && containerRef.current && container) {
              let widgetName = params?.widgetName
              if (!widgetName) {
                const firstWidget = containerRef.current?.querySelector('[data-widget-name]');
                widgetName = firstWidget?.getAttribute('data-widget-name');
              }

              if (widgetName) {
                containerRef.current.setAttribute("data-widget-name", widgetName)
              }
              const title = getCanvasTitle({ filename: params.filename, widgetName })
              if (title) {
                // containerRef.current.setAttribute("data-zone-title", title)
                setResolvedTitle(title)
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
                        const style: React.CSSProperties = {}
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
                    // containerRef.current.setAttribute("data-zone-title", fallbackTitle)
                    setResolvedTitle(fallbackTitle)
                  }
                }
              }

              notifyMountedCanvas()
            }
          } catch (e) {
            // console.error(`[@动态解析]`, e)
          }
        }, [container, mounted])

        return (
          <CanvasWrapper showCanvasToolbar={showCanvasToolbar} title={canvasTitle}>
            <div
              ref={containerRef}
              data-zone-type="page"
              data-zone-kind="popup"
              data-desn-page={popupCanvasPath}
              data-canvas-tag={`popup:${params.filename}:${params.widgetName}`}
              data-zone-filename={params.filename}
              data-zone-title={canvasTitle}
              data-widget-name={params.widgetName}
              className={css.popupContainer}
              {...(breakpoint ? {
                ['data-zone-show-type']: breakpoint.id,
              } : {})}
              style={{
                ...style,
                width: resolveCanvasDimension(breakpoint?.width ?? style.width, canvasWidth, placeholder ? cachedSize?.width ?? canvasWidth : undefined),
                height: resolveCanvasDimension(breakpoint?.height ?? style.height, canvasHeight, placeholder ? cachedSize?.height ?? canvasHeight : undefined),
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
                {mounted && container && (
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
          </CanvasWrapper>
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
