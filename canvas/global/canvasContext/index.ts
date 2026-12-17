import type { Context } from '../../../src/mix/context/next';
import type { CanvasData } from '../../load';

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  private data: CanvasData = { componentCanvasIds: {}, componentDataSources: {} };

  setComponentDataSource(data: CanvasData): void {
    if (typeof window !== 'undefined') (window as any)._data = data
    data.sourceManifests ??= {};
    this.data = data;
  }

  getSourceManifests(): NonNullable<CanvasData['sourceManifests']> {
    return this.data.sourceManifests ?? {};
  }

  setSourceManifests(manifests: NonNullable<CanvasData['sourceManifests']>): void {
    this.data.sourceManifests = manifests;
  }

  /** 源码面板和 sandbox 使用完整路径；组件内部仍使用相对路径。 */
  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    const files: ReturnType<Context['getSourceFiles']> = [];
    for (const [path, manifest] of Object.entries(this.getSourceManifests())) {
      files.push({ fileName: path, source: encodeURIComponent(manifest.content) });
      const prefix = path.slice(0, -'canvas.yaml'.length);
      // const context = this.getComponentContextByCanvasId(manifest.id);
      // files.push(...context.getSourceFiles().map(file => ({ ...file, fileName: prefix + file.fileName })));
      const ids = Object.keys(this.data.componentCanvasIds)
        .filter(id => this.data.componentCanvasIds[id] === manifest.id);
      if (ids.length !== 1) {
        throw new Error(`画布 ${manifest.id} 对应 ${ids.length} 个组件，无法确定文件归属。`);
      }
      const componentFiles: ReturnType<Context['getSourceFiles']> = this.data.componentDataSources[ids[0]]?.files ?? [];
      files.push(...componentFiles.map(file => ({ ...file, fileName: prefix + file.fileName })));
    }
    return files;
  }

  getComponentData(componentId: string): any {
    return this.data.componentDataSources[componentId];
  }

  setComponentData(componentId: string, data: any): void {
    this.data.componentDataSources[componentId] = data;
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

  setComponentContext(componentId: string, context: Context): void {
    if (!this.data.componentCanvasIds[componentId]) {
      this.data.componentCanvasIds[componentId] = componentId;
    }
    this.componentContexts.set(componentId, context);
  }
}

const canvasContext = new CanvasContext();

export default canvasContext;
