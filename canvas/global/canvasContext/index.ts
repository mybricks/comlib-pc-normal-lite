import YAML from 'yaml';
import { isCanvasManifest } from '../source-path';
import type { Context } from '../../../src/mix/context/next';
import type { CanvasData, LoadParams } from '../../load';

import { canvasConfigs } from '../canvas-config';
import type { CanvasType } from '../canvas-config';

export type { CanvasType } from '../canvas-config';

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  private data: CanvasData = { files: [], componentCanvasIds: {}, componentDataSources: {} };

  private apiSet?: LoadParams['apiSet'];
  private readonly creatingManifests = new Set<string>();
  private readonly creationErrors = new Map<string, { source: string; message: string }>();

  setComponentDataSource(data: CanvasData, apiSet?: LoadParams['apiSet']): void {
    if (typeof window !== 'undefined') (window as any)._data = data
    this.data = data;
    this.apiSet = apiSet;
    this.creationErrors.clear();
    for (const id of Object.keys(data.componentDataSources)) this.getComponentData(id);
  }

  /** 文件已保存后创建缺少组件的画布；重复写入或重新加载复用已有关联。 */
  createManifestComponents(fileNames?: string[]): void {
    if (!this.apiSet) return;
    const manifests = this.data.files.filter(file => isCanvasManifest(file.fileName));
    const diagnostics = this.getManifestDiagnostics();
    for (const file of manifests) {
      if (fileNames && !fileNames.includes(file.fileName)) continue;
      this.creationErrors.delete(file.fileName);
      if (diagnostics.some(error => error.file === file.fileName)
        || this.creatingManifests.has(file.fileName)) continue;
      const manifest = YAML.parse(decodeURIComponent(file.source));
      if (Object.values(this.data.componentCanvasIds).includes(manifest.id)) continue;
      this.creatingManifests.add(file.fileName);
      try {
        const title = typeof manifest.title === 'string' && manifest.title.trim() ? manifest.title : '未命名';
        const config = Object.values(canvasConfigs).find(item => item.canvasType === manifest.type);
        if (!config) throw new Error(`不支持的画布类型：${String(manifest.type)}`);
        const slot = { type: config.type, comNS: config.comNS, title };
        const { comId } = this.apiSet.createSlot(slot);
        if (typeof comId !== 'string' || !comId) throw new Error('createSlot 未返回有效的 comId。');
        this.data.componentCanvasIds[comId] = manifest.id;
        // createSlot 可能同步初始化组件，保留初始化期间写入的组件数据。
        this.data.componentDataSources[comId] ??= { _errors: [] };
        this.getComponentData(comId);
      } catch (error) {
        this.creationErrors.set(file.fileName, { source: file.source, message: String(error) });
      } finally {
        this.creatingManifests.delete(file.fileName);
      }
    }
  }

  /** 读取项目完整文件系统，不依赖组件 context 初始化。 */
  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    return this.data.files;
  }

  getComponentData(componentId: string): any {
    const data = this.data.componentDataSources[componentId];
    if (data && !Object.getOwnPropertyDescriptor(data, 'files')?.get) {
      Object.defineProperty(data, 'files', {
        enumerable: false,
        configurable: true,
        get: () => {
          const files = this.data.files.filter(file => this.ownsFile(componentId, file.fileName));
          return new Proxy(files, {
            set: (target, key, value) => {
              Reflect.set(target, key, value);
              this.replaceComponentFiles(componentId, target);
              return true;
            },
            get: (target, key, receiver) => {
              if (['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse'].includes(String(key))) {
                return (...args: any[]) => {
                  const result = (Reflect.get(Array.prototype, key) as Function).apply(target, args);
                  this.replaceComponentFiles(componentId, target);
                  return result;
                };
              }
              return Reflect.get(target, key, receiver);
            },
          });
        },
        set: files => this.replaceComponentFiles(componentId, files),
      });
    }
    return data;
  }

  setComponentData(componentId: string, data: any): void {
    this.data.componentDataSources[componentId] = data;
  }

  /** 清单解析失败不影响文件持久化。 */
  getCanvasId(path: string): string | undefined {
    const manifest = this.data.files.find(file => file.fileName === `${path.split('/')[0]}/canvas.yaml`);
    if (!manifest || !isCanvasManifest(manifest.fileName)) return;
    try {
      const id = YAML.parse(decodeURIComponent(manifest.source))?.id;
      return typeof id === 'string' && /^u_[a-zA-Z0-9]{5}$/.test(id) ? id : undefined;
    } catch { return undefined; }
  }

  /** 文件系统有效但无法解释成画布时，单独报告分发诊断。 */
  getFileDiagnostics(): Array<{ file: string; message: string; type: 'validate' }> {
    return [
      ...this.getManifestDiagnostics(),
      ...this.data.files.flatMap(file => {
        const error = this.creationErrors.get(file.fileName);
        return error?.source === file.source
          ? [{ file: file.fileName, message: error.message, type: 'validate' as const }]
          : [];
      }),
    ];
  }

  private getManifestDiagnostics(): Array<{ file: string; message: string; type: 'validate' }> {
    return this.data.files.filter(file => isCanvasManifest(file.fileName)).flatMap(file => {
      try {
        const manifest = YAML.parse(decodeURIComponent(file.source));
        if (typeof manifest?.id !== 'string' || !/^u_[a-zA-Z0-9]{5}$/.test(manifest.id)) {
          throw new Error('清单缺少有效的画布 ID。');
        }
        const manifests = this.data.files.filter(item => isCanvasManifest(item.fileName)
          && this.getCanvasId(item.fileName) === manifest.id);
        const components = Object.values(this.data.componentCanvasIds).filter(id => id === manifest.id);
        if (manifests.length > 1 || components.length > 1) throw new Error('画布 ID 对应多个目录或组件，无法分发。');
        return [];
      } catch (error) {
        return [{ file: file.fileName, message: String(error), type: 'validate' as const }];
      }
    });
  }

  private ownsFile(componentId: string, path: string): boolean {
    const id = this.getCanvasId(path);
    return !!id && this.data.componentCanvasIds[componentId] === id
      && !this.getFileDiagnostics().some(error => this.getCanvasId(error.file) === id);
  }

  private replaceComponentFiles(componentId: string, files: CanvasData['files']): void {
    if (files.some(file => !this.ownsFile(componentId, file.fileName))) {
      throw new Error('组件只能修改所属画布目录的文件。');
    }
    const owned = new Set(this.data.files.filter(file => this.ownsFile(componentId, file.fileName)));
    this.data.files.splice(0, this.data.files.length,
      ...this.data.files.filter(file => !owned.has(file)), ...files);
  }

  /** 删除组件关联、状态及所属画布目录的文件。 */
  deleteComponent(componentId: string): void {
    const canvasId = this.data.componentCanvasIds[componentId];
    if (canvasId) {
      const remaining = this.data.files.filter(file => this.getCanvasId(file.fileName) !== canvasId);
      this.data.files.splice(0, this.data.files.length, ...remaining);
    }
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

  /** 宿主添加组件后，由 editors 补齐缺少的画布关联和清单。 */
  ensureComponentCanvas(componentId: string, canvasType: CanvasType): void {
    if (this.data.componentCanvasIds[componentId]) return;
    const fileName = `untitled-${componentId}/canvas.yaml`;
    if (!this.data.files.some(file => file.fileName === fileName)) {
      this.data.files.push({
        fileName,
        source: encodeURIComponent(YAML.stringify({
          id: componentId,
          title: '未命名标题',
          type: canvasType,
        })),
      });
    }
    this.data.componentCanvasIds[componentId] = componentId;
  }

  setComponentContext(componentId: string, context: Context): void {
    this.componentContexts.set(componentId, context);
  }
}

const canvasContext = new CanvasContext();

export default canvasContext;
