import type { Context } from './next';
import { createProject } from '../sandbox/codeBase';
import { debugLogs } from './debugLogs';
import { verify as eslintVerify, RULE_IDS } from '../eslint';
import { checkVisibility } from '../../utils/ai-code/render/mybricks/checkVisibility-polyfill';

type DesignerHost = Pick<Context, 'component' | 'fileSystem' | 'getCanvasList' | 'getSourceFiles'> & Partial<Pick<Context, 'getRuntimeFileSystems' | 'getRuntimeErrors' | 'config'>>;

export interface ContextDesignerOptions {
  exportDesignerToMessage?: (context: DesignerHost) => Promise<string>
}

/** 单组件 designer 服务；构造不订阅事件，refresh 沿用原注册和轮次刷新时机。 */
export function createContextDesigner(context: DesignerHost, options: ContextDesignerOptions = {}) {
  const projectRef: { current: ReturnType<typeof createProject> | undefined } = { current: undefined };
  let offRuntimeError: (() => void) | undefined;

  function buildProject(comId: string) {
    let runtimeError: any = null
    const events = context.component?.events
    offRuntimeError = events?.on('runtimeError', (error) => {
      runtimeError = error
    })

    return createProject({
      runtimeConfig: context.config,
      getFiles: () => context.getSourceFiles(),
      getDesignerState: () => {
        const canvasList = context.getCanvasList() as HTMLDivElement[]
        const pages: Array<{ name: string; visible: boolean }> = []
        const popups: Array<{ name: string; visible: boolean }> = []
        canvasList.forEach((div: HTMLDivElement) => {
          const widgetName = div.getAttribute('data-widget-name')
          const zoneKind = div.getAttribute('data-zone-kind')
          if (zoneKind === 'page') {
            pages.push({ name: widgetName || "页面", visible: true })
          } else if (zoneKind === 'popup') {
            // 检查弹窗的所有子元素是否可见：若全部不可见，则认为弹窗未展示
            const children = Array.from(div.children) as Element[]
            const visible = children.length > 0 && children.some((child) => {
              return checkVisibility(child)
            })
            popups.push({ name: widgetName || '弹窗', visible })
          }
        })

        return {
          pages,
          popups
        }
      },
      getFileSystem: () => {
        // 获取文件状态，vibing状态下，有部分文件可能还没编写完成
        return context.fileSystem!
      },
      getErrors: () => {
        const errors: any[] = [];
        const fileSystems = context.getRuntimeFileSystems?.() ?? (context.fileSystem ? [context.fileSystem] : []);
        for (const fileSystem of fileSystems) errors.push(...fileSystem.getErrors())
        for (const error of context.getRuntimeErrors?.() ?? []) {
          if (!errors.includes(error)) errors.push(error)
        }

        if (runtimeError && !errors.find((error) => error === runtimeError)) {
          // 有运行时错误，写入errors列表
          errors.push(runtimeError)
        }

        return errors.concat(context.component?.params?.data?._errors || [])
      },
      getLogs: () => debugLogs.get(comId),
      getRuntimeMode: () => context.component?.params?.data?.runtimeMode,
      getLintResults: async () => {
        const messages: any[] = [];
        const files = context.getSourceFiles();
        const componentRuntime = window._sandbox_?.config?.componentRuntime
        const VERIFY_CONFIG = {
          rules: {
            'requirement-check': 'off' as const,
            'jsdoc-check': 'off' as const,
          },
        };

        if (componentRuntime) {
          const { modules } = componentRuntime
          if (modules) {
            await Promise.all(Object.entries(modules).map(async ([key, value]: any) => {
              const eslintVerify = value.eslint.verify
              if (eslintVerify) {
                messages.push(...await eslintVerify(files))
              }
            }))
          }
        }

        messages.push(...await eslintVerify(files, VERIFY_CONFIG))

        return messages;
      },
    });
  }

  const designer = {

    async verify() {
      const messages: any[] = [];
      const files = context.getSourceFiles();
      const componentRuntime = window._sandbox_?.config?.componentRuntime
      const VERIFY_CONFIG = {
        rules: {
          // [RULE_IDS.README_CHECK]: 'off' as const,
          [RULE_IDS.REQUIREMENT_CHECK]: 'error' as const,
        },
      };

      if (componentRuntime) {
        const { eslint, modules } = componentRuntime
        if (eslint) {
          const { rules, verify } = eslint
          if (rules) {
            Object.assign(VERIFY_CONFIG.rules, eslint.rules)
          }
          if (verify) {
            messages.push(...await verify(files))
          }
        }
        if (modules) {
          await Promise.all(Object.entries(modules).map(async ([key, value]: any) => {
            const eslintVerify = value.eslint.verify
            if (eslintVerify) {
              messages.push(...await eslintVerify(files))
            }
          }))
        }
      }

      messages.push(...await eslintVerify(files, VERIFY_CONFIG))

      return messages;
    },

    async exportResourceCode(): Promise<string> {
      const project = projectRef.current;
      if (!project) return '';
      return project.exportResourceCode();
    },

    getEffectiveLibraries() {
      const project = projectRef.current;
      if (!project) return [];
      return project.getEffectiveLibraries();
    },

    // ── 设计器状态 ────────────────────────────────────────────────────────

    async exportDesignerToMessage(): Promise<string> {
      if (options.exportDesignerToMessage) {
        return options.exportDesignerToMessage(context);
      }
      const project = projectRef.current;
      if (!project) return '';
      return project.exportDesignerToMessage();
    },

    getLogList(query?: { page?: number; pageSize?: number; like?: Record<string, string> }) {
      const project = projectRef.current;
      if (!project) return { total: 0, page: query?.page ?? 1, pageSize: query?.pageSize ?? 20, items: [] };
      return project.getLogList(query);
    },

    getLogDetail(id: string) {
      const project = projectRef.current;
      if (!project) return undefined;
      return project.getLogDetail(id);
    },

    getRuntimeMode(): string | undefined {
      return context.component?.params?.data?.runtimeMode;
    },

  };

  function dispose() {
    offRuntimeError?.();
    offRuntimeError = undefined;
  }

  function refresh(comId: string) {
    dispose();
    projectRef.current = buildProject(comId);
  }

  return { designer, refresh, dispose, getProject: () => projectRef.current };
}

export interface CanvasNodeContext {
  type: string;
  title: string;
  whenToUse: string;
  isPrototypeCanvas?: boolean;
  skill: {
    name: string;
    files: Array<{ path: string; content: string }>;
  };
}

export type ContextDesigner = ReturnType<typeof createContextDesigner>['designer'] & {
  getMultiCanvasesList?: () => CanvasNodeContext[];
};
