import { getExtensionSkills, isLingstyleSkillMode } from '../extension-nodes';
import { buildSkillDevelopment } from '../../default-nodes/skill-development';
import { parseCanvasSkill, toSkillFile } from '../../extensions/load/skill-plugin';
import { CanvasSourceFiles } from './source-files';
import { buildCanvasDomChipInfo } from './dom-chip-info';
import canvasContext from '../canvasContext';
import globalContext from '../../../src/mix/global-context';
import { Context } from '../../../src/mix/context/next';
import { Events } from '../../../src/utils/events';
import { createContextSandbox } from '../../../src/mix/sandbox/create-context-sandbox';
import type { SandboxDependencies } from '../../../src/mix/sandbox/create-context-sandbox';
import { getEffectiveLibraries } from '../../../src/mix/availableLibraries';

type CanvasSandboxContext = Extract<SandboxDependencies, { tasksEnabled: false }>['context'];

export function getAgentExtensionSkills() {
  const development = isLingstyleSkillMode() ? buildSkillDevelopment() : undefined;
  const skills = getExtensionSkills().flatMap(source => {
    const skill = parseCanvasSkill(source);
    return skill && (!development || (skill.name !== development.name && skill.ui?.type !== development.ui?.type)) ? [skill] : [];
  });
  return development ? [...skills, development] : skills;
}

/** 聚合 API 占位；下一步在这里对接 canvasContext 中的各组件 context。 */
class SandboxContext extends Context implements CanvasSandboxContext {
  constructor() {
    super();
    this.component = {
      // TODO：聚合运行模式、错误和组件事件、动作。
      params: { data: {} },
      events: new Events<any>(),
      actions: {
        loaded() {},
        // comId, lockId, focusArea
        lock(lockId, focusArea, _ai_focus_params_) {
          const params = canvasContext.getLoadParams();
          if (!focusArea) {
            // 全局 
            return params.lock()
          } else {
            if (_ai_focus_params_.type === 'slot') {
              console.log('lock', _ai_focus_params_.comId, lockId)
              return params.lock(_ai_focus_params_.comId, lockId)
            }
            console.log('lock:focusArea', _ai_focus_params_.comId, lockId, focusArea)
            return params.lock(_ai_focus_params_.comId, lockId, focusArea)
          }
        },
        unlock(lockId, focusArea, _ai_focus_params_) {
          const params = canvasContext.getLoadParams();
          if (!focusArea) {
            // 全局 
            return params.unlock()
          } else {
            if (_ai_focus_params_.type === 'slot') {
              return params.unlock(_ai_focus_params_.comId, lockId)
            }
            return params.unlock(_ai_focus_params_.comId, lockId, focusArea)
          }
        },
        notifyChanged() {},
        updatePages() {}, updateDocs() {}, promiseComplete() {}, promiseCancel() {},
        addUserAction() {}, removeUserAction() {},
      },
    };
  }

  private readonly canvasDesigner: ReturnType<Context['getDesigner']> = {
    // TODO：聚合各组件 designer，当前仅保留 API。
    async verify() { 
      console.log('designer.verify')
      return [];
     },
    async exportResourceCode() { 
      console.log('designer.exportResourceCode')
      return '';
     },
    getEffectiveLibraries() {
      return getEffectiveLibraries();
    },
    async exportDesignerToMessage() {
      const messages = await Promise.all(
        canvasContext.getComponentContexts().map(async ([componentId, context]) => {
          const message = await context.getDesigner().exportDesignerToMessage();
          return message.trim() ? `# Canvas ${componentId}\n\n${message}` : '';
        }),
      );
      const warnings = canvasContext.getDuplicateManifestMessages();
      if (warnings.length) messages.push(`# 画布文件提示\n\n${warnings.join('\n\n')}`);
      const res = messages.filter(Boolean).join('\n\n---\n\n');
      console.log('exportDesignerToMessage:res', res)
      return res
    },
    getLogList(query) {
      console.log('designer.getLogList')
      return { total: 0, page: query?.page ?? 1, pageSize: query?.pageSize ?? 20, items: [] };
    },
    getLogDetail() { 
      console.log('designer.getLogDetail')
      return undefined;
     },
    getRuntimeMode() { 
      console.log('designer.getRuntimeMode')
      return undefined;
     },
    getMultiCanvasesList() {
      return getAgentExtensionSkills().flatMap(skill => {
        if (!skill.ui || skill.ui.showInMultiCanvasesList === false) return [];
        const { type, title, isPrototypeCanvas } = skill.ui;
        const { name, files } = toSkillFile(skill);
        return [{
          type,
          title,
          whenToUse: skill.description,
          isPrototypeCanvas,
          skill: { name, files },
        }];
      });
    },
  };

  getDesigner(): ReturnType<Context['getDesigner']> {
    return this.canvasDesigner;
  }

  refreshDesigner(_comId: string): void {
    for (const [componentId, context] of canvasContext.getComponentContexts()) {
      if (context.component) context.refreshDesigner(componentId);
    }
  }

  private readonly sourceFiles = new CanvasSourceFiles();

  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    const files = canvasContext.getSourceFiles();
    return files;
  }

  getSourceSnapshot(): ReturnType<Context['getSourceSnapshot']> {
    return new Map(this.getSourceFiles().map(file => [file.fileName, file.source]));
  }

  updateSourceFiles(...args: Parameters<Context['updateSourceFiles']>): ReturnType<Context['updateSourceFiles']> {
    console.log('[canvas/sandbox] updateSourceFiles', ...args[0]);
    return this.sourceFiles.updateSourceFiles(...args);
  }

  updateFile(...args: Parameters<Context['updateFile']>): void {
    console.log('[canvas/sandbox] updateFile', args[0]);
    this.sourceFiles.updateFile(...args);
  }

  getCanvasList(): ReturnType<Context['getCanvasList']> {
    console.log('getCanvasList')
    // TODO：聚合画布列表。
    return [];
  }

  notifyGraphDocuments(): void {
    console.log('notifyGraphDocuments')
    // TODO：向各组件同步 graph 文档。
  }
}

let context: SandboxContext | undefined;

export function getCanvasSandboxContext(): SandboxContext {
  return context ??= new SandboxContext();
}

let sandbox: ReturnType<typeof createContextSandbox> | undefined;
let registrationId: string | undefined;

export type CanvasSandboxOptions = Pick<SandboxDependencies, 'plugins' | 'loadingEnabled' | 'hooks'>;

/** load 设置数据源后调用；context 在本模块创建并注入，任务关闭。 */
export function registerSandbox(options: CanvasSandboxOptions = {}): Promise<void> {
  if (!sandbox) {
    registrationId = globalContext.agentId;
    sandbox = createContextSandbox({
      ...options,
      context: getCanvasSandboxContext(),
      tasksEnabled: false,
      buildDomChipInfo: buildCanvasDomChipInfo,
    });
  }
  return sandbox.registerSandbox(registrationId!);
}
