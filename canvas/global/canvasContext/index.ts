import type { Context } from '../../../src/mix/context/next';

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  private componentData: Record<string, any> = {};

  setComponentDataSource(data: Record<string, any>): void {
    this.componentData = data;
  }

  getComponentData(componentId: string): any {
    return this.componentData[componentId];
  }

  setComponentData(componentId: string, data: any): void {
    this.componentData[componentId] = data;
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
