import type { Context } from '../../../src/mix/context/next';
import type { CanvasData } from '../../load';

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  private data: CanvasData = { componentCanvasIds: {}, componentDataSources: {} };

  setComponentDataSource(data: CanvasData): void {
    this.data = data;
  }

  getComponentData(componentId: string): any {
    return this.data.componentDataSources[componentId];
  }

  setComponentData(componentId: string, data: any): void {
    this.data.componentDataSources[componentId] = data;
  }

  getComponentContext(componentId: string): Context | undefined {
    return this.componentContexts.get(componentId);
  }

  setComponentContext(componentId: string, context: Context): void {
    this.componentContexts.set(componentId, context);
  }
}

const canvasContext = new CanvasContext();

export default canvasContext;
