import YAML from 'yaml';
import type { ComponentRecord, Connection, Endpoint } from '../component-data';
import { isCanvasManifest } from '../source-path';
import type { Context } from '../../../src/mix/context/next';
import type { CanvasData, LoadParams } from '../../extensions/load';

import { canvasConfigs } from '../canvas-config';
import type { CanvasType } from '../canvas-config';

export type { CanvasType } from '../canvas-config';

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  private data: CanvasData = { files: [], components: {} };

  private apiSet?: LoadParams['apiSet'];
  private readonly creatingManifests = new Set<string>();
  private readonly creationErrors = new Map<string, { source: string; message: string }>();
  private readonly removingComponents = new Set<string>();
  // 仅在当前会话记录选择；加载时按文件顺序选择第一个目录。
  private readonly activeManifests = new Map<string, string>();
  private readonly directoryListeners = new Map<string, Set<() => void>>();

  private ensureComponentRecord(componentId: string): ComponentRecord {
    return this.data.components[componentId] ??= {
      data: undefined, inputs: {}, outputs: {},
    };
  }

  private getPinEndpoints(pins: Record<string, Endpoint[]> | undefined, pinId: string): Endpoint[] | undefined {
    return pins && Object.prototype.hasOwnProperty.call(pins, pinId) ? pins[pinId] : undefined;
  }

  getConnectedInputs(comId: string, outputId: string): Endpoint[] {
    return (this.getPinEndpoints(this.data.components[comId]?.outputs, outputId) ?? []).map(endpoint => ({ ...endpoint }));
  }

  getConnectedOutputs(comId: string, inputId: string): Endpoint[] {
    return (this.getPinEndpoints(this.data.components[comId]?.inputs, inputId) ?? []).map(endpoint => ({ ...endpoint }));
  }

  createConnection({ from, to }: Connection): void {
    const outputs = this.ensureComponentRecord(from.comId).outputs;
    const inputs = this.ensureComponentRecord(to.comId).inputs;
    const add = (pins: Record<string, Endpoint[]>, pinId: string, endpoint: Endpoint) => {
      let targets = this.getPinEndpoints(pins, pinId);
      if (!targets) {
        targets = [];
        // defineProperty 也能将 __proto__ 安全地保存为普通端口名。
        Object.defineProperty(pins, pinId, {
          value: targets, enumerable: true, configurable: true, writable: true,
        });
      }
      if (!targets.some(target => target.comId === endpoint.comId && target.pinId === endpoint.pinId)) {
        targets.push({ ...endpoint });
      }
    };
    add(outputs, from.pinId, to);
    add(inputs, to.pinId, from);
  }

  deleteConnection({ from, to }: Connection): void {
    const remove = (pins: Record<string, Endpoint[]> | undefined, pinId: string, endpoint: Endpoint) => {
      const targets = this.getPinEndpoints(pins, pinId);
      if (!targets) return;
      for (let i = targets.length - 1; i >= 0; i--) {
        if (targets[i].comId === endpoint.comId && targets[i].pinId === endpoint.pinId) targets.splice(i, 1);
      }
      if (!targets.length) delete pins![pinId];
    };
    remove(this.data.components[from.comId]?.outputs, from.pinId, to);
    remove(this.data.components[to.comId]?.inputs, to.pinId, from);
  }

  /** 加载时以 outputs 为准重建反向关系，并清除重复及悬空连接。 */
  private reconcileConnections(): void {
    for (const component of Object.values(this.data.components)) component.inputs = {};
    for (const [comId, component] of Object.entries(this.data.components)) {
      const outputs = component.outputs;
      component.outputs = {};
      for (const [pinId, targets] of Object.entries(outputs)) {
        for (const to of targets) {
          if (this.data.components[to.comId]) this.createConnection({ from: { comId, pinId }, to });
        }
      }
    }
  }

  private removeComponentRecord(comId: string): void {
    const component = this.data.components[comId];
    if (!component) return;
    for (const [pinId, targets] of Object.entries(component.outputs)) {
      for (const to of [...targets]) this.deleteConnection({ from: { comId, pinId }, to });
    }
    for (const [pinId, sources] of Object.entries(component.inputs)) {
      for (const from of [...sources]) this.deleteConnection({ from, to: { comId, pinId } });
    }
    delete this.data.components[comId];
  }

  onDirectoryChange(componentId: string, listener: () => void): () => void {
    const listeners = this.directoryListeners.get(componentId) ?? new Set();
    listeners.add(listener);
    this.directoryListeners.set(componentId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.directoryListeners.delete(componentId);
    };
  }

  notifyDirectoryChange(canvasId: string): void {
    for (const [componentId, id] of Object.entries(this.data.components)) {
      if (id.canvasId === canvasId) this.directoryListeners.get(componentId)?.forEach(listener => listener());
    }
  }

  selectManifests(written: string[] = []): string[] {
    const previous = new Map(this.activeManifests);
    const manifests = this.snapshotManifests();
    for (const [id, path] of this.activeManifests) {
      if (manifests.get(path) !== id) this.activeManifests.delete(id);
    }
    for (const [path, id] of manifests) {
      if (!this.activeManifests.has(id)) this.activeManifests.set(id, path);
    }
    for (const path of written) {
      const id = manifests.get(path);
      if (id) this.activeManifests.set(id, path);
    }
    return [...this.activeManifests].filter(([id, path]) => previous.has(id) && previous.get(id) !== path).map(([id]) => id);
  }

  isActiveFile(path: string): boolean {
    const id = this.getCanvasId(path);
    return !!id && this.activeManifests.get(id) === `${path.split('/')[0]}/canvas.yaml`;
  }

  getDuplicateManifestMessages(): string[] {
    const groups = new Map<string, string[]>();
    for (const [path, id] of this.snapshotManifests()) {
      const paths = groups.get(id) ?? [];
      paths.push(path);
      groups.set(id, paths);
    }
    return [...groups].filter(([, paths]) => paths.length > 1).map(([id, paths]) =>
      `画布 ${id} 存在重复清单：${paths.join('、')}。当前使用 ${this.activeManifests.get(id)}，其他目录不参与该组件渲染。若为目录迁移，请清理旧目录；若需独立画布，请使用不同 ID。`);
  }

  /** 保存前记录归属；删除后已无法从路径反查画布。 */
  snapshotManifests(): Map<string, string> {
    return new Map(this.data.files.filter(file => isCanvasManifest(file.fileName))
      .flatMap(file => {
        const id = this.getCanvasId(file.fileName);
        return id ? [[file.fileName, id] as [string, string]] : [];
      }));
  }

  reconcileDeletedManifests(before: Map<string, string>): void {
    for (const [path, canvasId] of before) {
      // 无效清单仍然存在时保留组件，允许后续修复。
      if (this.data.files.some(file => file.fileName === path)) continue;
      if (this.data.files.some(file => isCanvasManifest(file.fileName)
        && this.getCanvasId(file.fileName) === canvasId)) continue;
      for (const [comId, id] of Object.entries(this.data.components)) {
        if (id.canvasId !== canvasId) continue;
        if (!this.apiSet) continue;
        // 宿主可能同步回调 deleteSlot，不能让它连带删除保留的源码。
        this.removingComponents.add(comId);
        try {
          this.apiSet.deleteSlot({ comId });
          this.removeComponentRecord(comId);
          this.componentContexts.delete(comId);
        } finally {
          this.removingComponents.delete(comId);
        }
      }
    }
  }

  setComponentDataSource(data: CanvasData, apiSet?: LoadParams['apiSet']): void {
    if (typeof window !== 'undefined') (window as any)._data = data
    this.data = data;
    this.reconcileConnections();
    this.apiSet = apiSet;
    this.creationErrors.clear();
    this.activeManifests.clear();
    this.selectManifests();
    for (const id of Object.keys(this.data.components)) this.getComponentData(id);
  }

  /** 文件已保存后创建缺少组件的画布；重复写入或重新加载复用已有关联。 */
  createManifestComponents(fileNames?: string[]): void {
    if (!this.apiSet) return;
    const manifests = this.data.files.filter(file => isCanvasManifest(file.fileName));
    const diagnostics = this.getManifestDiagnostics();
    for (const file of manifests) {
      if (fileNames && !fileNames.includes(file.fileName)) continue;
      if (!this.isActiveFile(file.fileName)) continue;
      this.creationErrors.delete(file.fileName);
      if (diagnostics.some(error => error.file === file.fileName)
        || this.creatingManifests.has(file.fileName)) continue;
      const manifest = YAML.parse(decodeURIComponent(file.source));
      if (Object.values(this.data.components).some(component => component.canvasId === manifest.id)) continue;
      this.creatingManifests.add(file.fileName);
      try {
        const title = typeof manifest.title === 'string' && manifest.title.trim() ? manifest.title : '未命名';
        const config = Object.values(canvasConfigs).find(item => item.canvasType === manifest.type);
        if (!config) throw new Error(`不支持的画布类型：${String(manifest.type)}`);
        const slot = { type: config.type, comNS: config.comNS, title };
        const { comId } = this.apiSet.createSlot(slot);
        if (typeof comId !== 'string' || !comId) throw new Error('createSlot 未返回有效的 comId。');
        this.ensureComponentRecord(comId).canvasId = manifest.id;
        // createSlot 可能同步初始化组件，保留初始化期间写入的组件数据。
        this.ensureComponentRecord(comId).data ??= { _errors: [] };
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
    const data = this.data.components[componentId]?.data;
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
    this.ensureComponentRecord(componentId).data = data;
  }

  /** 清单解析失败不影响文件持久化。 */
  getCanvasId(path: string): string | undefined {
    const manifest = this.data.files.find(file => file.fileName === `${path.split('/')[0]}/canvas.yaml`);
    if (!manifest || !isCanvasManifest(manifest.fileName)) return;
    try {
      const id = YAML.parse(decodeURIComponent(manifest.source))?.id;
      return id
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
        if (!manifest?.id) {
          throw new Error('清单缺少有效的画布 ID。');
        }
        const components = Object.values(this.data.components).filter(component => component.canvasId === manifest.id);
        if (components.length > 1) throw new Error('画布 ID 对应多个组件，无法分发。');
        return [];
      } catch (error) {
        return [{ file: file.fileName, message: String(error), type: 'validate' as const }];
      }
    });
  }

  private ownsFile(componentId: string, path: string): boolean {
    const id = this.getCanvasId(path);
    return !!id && this.data.components[componentId]?.canvasId === id
      && this.isActiveFile(path)
      && !this.getFileDiagnostics().some(error => error.file === this.activeManifests.get(id));
  }

  private replaceComponentFiles(componentId: string, files: CanvasData['files']): void {
    if (files.some(file => !this.ownsFile(componentId, file.fileName))) {
      throw new Error('组件只能修改所属画布目录的文件。');
    }
    const owned = new Set(this.data.files.filter(file => this.ownsFile(componentId, file.fileName)));
    this.data.files.splice(0, this.data.files.length,
      ...this.data.files.filter(file => !owned.has(file)), ...files);
  }

  /** 从当前组件关联中读取画布 ID。 */
  getCanvasIdByComponentId(componentId: string): string | undefined {
    return this.data.components[componentId]?.canvasId;
  }

  /** 删除组件关联、状态及所属画布目录的文件。 */
  deleteComponent(componentId: string): void {
    if (this.removingComponents.has(componentId)) return;
    const canvasId = this.data.components[componentId]?.canvasId;
    if (canvasId) {
      const remaining = this.data.files.filter(file => this.getCanvasId(file.fileName) !== canvasId);
      this.data.files.splice(0, this.data.files.length, ...remaining);
    }
    this.removeComponentRecord(componentId);
    this.componentContexts.delete(componentId);
  }

  getComponentContextByCanvasId(canvasId: string): Context {
    const ids = Object.keys(this.data.components)
      .filter(id => this.data.components[id].canvasId === canvasId);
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
    if (this.data.components[componentId]?.canvasId) return;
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
    this.ensureComponentRecord(componentId).canvasId = componentId;
    this.selectManifests([fileName]);
  }

  setComponentContext(componentId: string, context: Context): void {
    this.componentContexts.set(componentId, context);
  }
}

const canvasContext = new CanvasContext();

export default canvasContext;
