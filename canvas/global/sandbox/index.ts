import globalContext from '../../../src/mix/global-context';
import { Context } from '../../../src/mix/context/next';
import { Events } from '../../../src/utils/events';
import { createContextSandbox } from '../../../src/mix/sandbox/create-context-sandbox';
import type { SandboxDependencies } from '../../../src/mix/sandbox/create-context-sandbox';

type CanvasSandboxContext = Extract<SandboxDependencies, { tasksEnabled: false }>['context'];

/** 聚合 API 占位；下一步在这里对接 canvasContext 中的各组件 context。 */
class SandboxContext extends Context implements CanvasSandboxContext {
  constructor() {
    super();
    this.component = {
      // TODO：聚合运行模式、错误和组件事件、动作。
      params: { data: {} },
      events: new Events<any>(),
      actions: {
        loaded() {}, lock() { return () => {}; }, unlock() {}, notifyChanged() {},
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
      console.log('designer.getEffectiveLibraries')
      return [];
     },
    async exportDesignerToMessage() { 
      console.log('designer.exportDesignerToMessage')
      return '';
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
  };

  getDesigner(): ReturnType<Context['getDesigner']> {
    console.log('getDesigner')
    return this.canvasDesigner;
  }

  refreshDesigner(_comId: string): void {
    console.log('refreshDesigner')
    // TODO：准备或刷新各组件 designer。
  }

  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    console.log('getSourceFiles')
    // TODO：聚合各组件源码。
    return [];
  }

  getSourceSnapshot(): ReturnType<Context['getSourceSnapshot']> {
    console.log('getSourceSnapshot')
    // TODO：获取画布范围的源码快照。
    return new Map();
  }

  updateSourceFiles(files: Parameters<Context['updateSourceFiles']>): ReturnType<Context['updateSourceFiles']> {
    console.log('updateSourceFiles', files)
    // TODO：按文件归属分发批量写入。
    throw new Error('画布 context 的批量文件写入尚未实现。');
  }

  updateFile(file: Parameters<Context['updateFile']>): void {
    console.log('updateFile', file)
    // TODO：将更新分发给对应组件。
    throw new Error('画布 context 的文件更新尚未实现。');
  }

  async saveManualVersion(..._args: Parameters<Context['saveManualVersion']>): Promise<void> {
    console.log('saveManualVersion', _args)
    // TODO：保存画布范围的手动版本。
    throw new Error('画布 context 的手动版本保存尚未实现。');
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

let sandbox: ReturnType<typeof createContextSandbox> | undefined;
let registrationId: string | undefined;

/** load 设置数据源后调用；context 在本模块创建并注入，任务关闭。 */
export function registerSandbox(): Promise<void> {
  if (!sandbox) {
    registrationId = globalContext.agentId;
    sandbox = createContextSandbox({ context: new SandboxContext(), tasksEnabled: false });
  }
  return sandbox.registerSandbox(registrationId!);
}
