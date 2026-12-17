import type { Context } from '../../../src/mix/context/next';
import type { CanvasData } from '../../load';

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  private data: CanvasData = { componentCanvasIds: {}, componentDataSources: {} };

  setComponentDataSource(data: CanvasData): void {
    if (typeof window !== 'undefined') (window as any)._data = data
    this.data = data;
  }

  /** 直接聚合组件持久化的完整路径文件，不依赖组件 context 初始化。 */
  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    return Object.values(this.data.componentDataSources).flatMap(data => data?.files ?? []);
  }

  getComponentData(componentId: string): any {
    return this.data.componentDataSources[componentId];
  }

  setComponentData(componentId: string, data: any): void {
    this.data.componentDataSources[componentId] = data;
  }

  /** 删除组件的持久化文件、画布映射和共享 context。 */
  deleteComponent(componentId: string): void {
    delete this.data.componentDataSources[componentId];
    delete this.data.componentCanvasIds[componentId];
    this.componentContexts.delete(componentId);
  }

  getComponentContextByCanvasId(canvasId: string): Context {
    const ids = Object.keys(this.data.componentCanvasIds)
      .filter(id => this.data.componentCanvasIds[id] === canvasId);
    if (ids.length !== 1) {
      throw new Error(`画布 ${canvasId} 对应 ${ids.length} 个组件，无法确定文件归属。`);
    }
    const context = this.getComponentContext(ids[0]);
    if (!context) throw new Error(`画布 ${canvasId} 的组件 context 尚未就绪。`);
    return context;
  }

  getComponentContext(componentId: string): Context | undefined {
    return this.componentContexts.get(componentId);
  }

  getComponentContexts(): [string, Context][] {
    return Array.from(this.componentContexts.entries());
  }

  setComponentContext(componentId: string, context: Context): void {
    if (!this.data.componentCanvasIds[componentId]) {
      this.data.componentCanvasIds[componentId] = componentId;
    }
    this.componentContexts.set(componentId, context);
  }
}

const canvasContext = new CanvasContext();

export default canvasContext;
