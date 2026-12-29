import YAML from 'yaml';
import type { ComponentRecord, Connection, Endpoint } from '../component-data';
import { isCanvasManifest } from '../source-path';
import type { Context } from '../../../src/mix/context/next';
import type { CanvasData, LoadParams } from '../../extensions/load';

import { BASIC_COM_NS, getExtensionNode } from '../extension-nodes';

type CanvasLoadState = Partial<Omit<LoadParams, 'data'>> & { data: CanvasData };

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  // 宿主 undo 会复用 editors，保留其闭包引用的 Context，直到画布重新加载。
  private readonly deletedComponentContexts = new Map<string, Context>();
  private loadParams: CanvasLoadState = { data: { unassignedFiles: [], components: {} } };

  private get data(): CanvasData {
    return this.loadParams.data;
  }

  private get apiSet(): LoadParams['apiSet'] | undefined {
    return this.loadParams.apiSet;
  }
  // 引用宿主 props.data，组件 Context 尚未就绪时也能读取真实文件。
  private readonly nodeData = new Map<string, { files: CanvasData['unassignedFiles']; _errors: any[] }>();
  private readonly pendingRefresh = new Set<string>();
  private readonly creatingManifests = new Set<string>();
  private readonly creationErrors = new Map<string, { source: string; message: string }>();
  private readonly removingComponents = new Set<string>();
  // 节点自身清单确定已持久化的生效目录，写入清单可切换目录。
  private readonly activeManifests = new Map<string, string>();
  private readonly writtenSelections = new Set<string>();
  private readonly sourceFilesListeners = new Set<() => void>();
  private readonly directoryListeners = new Map<string, Set<() => void>>();

  private ensureComponentRecord(componentId: string): ComponentRecord {
    return this.data.components[componentId] ??= {
      inputs: [], outputs: [],
    };
  }

  getConnectedInputs(comId: string): Endpoint[] {
    return (this.data.components[comId]?.outputs ?? []).map(endpoint => ({ ...endpoint }));
  }

  getConnectedOutputs(comId: string): Endpoint[] {
    return (this.data.components[comId]?.inputs ?? []).map(endpoint => ({ ...endpoint }));
  }

  createConnection({ from, to }: Connection): void {
    const outputs = this.ensureComponentRecord(from.comId).outputs;
    const inputs = this.ensureComponentRecord(to.comId).inputs;
    if (!outputs.some(endpoint => endpoint.comId === to.comId)) outputs.push({ ...to });
    if (!inputs.some(endpoint => endpoint.comId === from.comId)) inputs.push({ ...from });
  }

  deleteConnection({ from, to }: Connection): void {
    const source = this.data.components[from.comId];
    const target = this.data.components[to.comId];
    if (source) source.outputs = source.outputs.filter(endpoint => endpoint.comId !== to.comId);
    if (target) target.inputs = target.inputs.filter(endpoint => endpoint.comId !== from.comId);
  }

  /** 兼容旧端口索引，保留两端数据并清除重复及悬空连接。 */
  private reconcileConnections(): void {
    const records = Object.entries(this.data.components).map(([comId, component]) => ({
      comId,
      inputs: Object.values(component.inputs ?? []).flat(),
      outputs: Object.values(component.outputs ?? []).flat(),
    }));
    const inputs = new Map(records.map(record => [record.comId, record.inputs]));
    for (const component of Object.values(this.data.components)) {
      component.inputs = [];
      component.outputs = [];
    }
    for (const { comId, outputs } of records) {
      for (const to of outputs) {
        if (!inputs.has(to.comId)) continue;
        const from = inputs.get(to.comId)?.find(endpoint => endpoint.comId === comId) ?? { comId };
        this.createConnection({ from, to });
      }
    }
  }

  private removeComponentRecord(comId: string): void {
    const component = this.data.components[comId];
    if (!component) return;
    for (const to of component.outputs) this.deleteConnection({ from: { comId }, to });
    for (const from of component.inputs) this.deleteConnection({ from, to: { comId } });
    delete this.data.components[comId];
  }

  onSourceFilesChange(listener: () => void): () => void {
    this.sourceFilesListeners.add(listener);
    return () => { this.sourceFilesListeners.delete(listener); };
  }

  onDirectoryChange(componentId: string, listener: () => void): () => void {
    const listeners = this.directoryListeners.get(componentId) ?? new Set();
    listeners.add(listener);
    this.directoryListeners.set(componentId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.directoryListeners.get(componentId) === listeners) {
        this.directoryListeners.delete(componentId);
      }
    };
  }

  notifyDirectoryChange(canvasId: string): void {
    for (const [componentId, id] of Object.entries(this.data.components)) {
      if (id.canvasId === canvasId) this.directoryListeners.get(componentId)?.forEach(listener => listener());
    }
  }

  selectManifests(written: string[] = []): string[] {
    const previous = new Map(this.activeManifests);
    const manifests = new Map([...this.snapshotManifests()].filter(([path]) => this.getCanvasId(path)));
    for (const [id, path] of this.activeManifests) {
      const invalid = this.getSourceFiles().some(file => file.fileName === path && !manifests.has(path));
      if (manifests.get(path) !== id && (!invalid || [...manifests.values()].includes(id))) this.activeManifests.delete(id);
    }
    for (const [path, id] of manifests) {
      if (!this.activeManifests.has(id)) this.activeManifests.set(id, path);
    }
    for (const path of written) {
      const id = manifests.get(path);
      if (id) {
        this.activeManifests.set(id, path);
        this.writtenSelections.add(id);
      }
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
    return new Map(this.getSourceFiles().filter(file => isCanvasManifest(file.fileName))
      .flatMap(file => {
        const id = this.getCanvasId(file.fileName);
        const associated = id ?? [...this.activeManifests].find(([, path]) => path === file.fileName)?.[0];
        return associated ? [[file.fileName, associated] as [string, string]] : [];
      }));
  }

  reconcileDeletedManifests(before: Map<string, string>): void {
    for (const [path, canvasId] of before) {
      // 无效清单仍然存在时保留组件，允许后续修复。
      if (this.getSourceFiles().some(file => file.fileName === path) && !this.getCanvasId(path)) continue;
      if (this.getSourceFiles().some(file => isCanvasManifest(file.fileName)
        && this.getCanvasId(file.fileName) === canvasId)) continue;
      for (const [comId, id] of Object.entries(this.data.components)) {
        if (id.canvasId !== canvasId) continue;
        if (!this.apiSet) continue;
        // 宿主可能同步回调 nodeDelete，不能让它连带删除保留的源码。
        this.removingComponents.add(comId);
        try {
          this.apiSet.nodeDelete({ comId });
          const data = this.nodeData.get(comId);
          if (data) {
            this.data.unassignedFiles.push(...data.files);
            data.files.splice(0);
          }
          this.removeComponentRecord(comId);
          this.cacheDeletedComponentContext(comId);
          this.nodeData.delete(comId);
          this.pendingRefresh.delete(comId);
          this.directoryListeners.delete(comId);
          this.activeManifests.delete(canvasId);
          this.writtenSelections.delete(canvasId);
        } finally {
          this.removingComponents.delete(comId);
        }
      }
    }
  }

  getLoadParams(): CanvasLoadState {
    return this.loadParams;
  }

  setLoadParams(params: CanvasLoadState): void {
    this.pendingRefresh.clear();
    this.nodeData.clear();
    this.componentContexts.clear();
    this.deletedComponentContexts.clear();
    this.directoryListeners.clear();
    this.loadParams = params;
    this.data.unassignedFiles ??= [];
    // 兼容直接使用 setComponentDataSource 的旧调用方。
    for (const file of this.data.files ?? []) {
      if (!this.data.unassignedFiles.some(item => item.fileName === file.fileName)) this.data.unassignedFiles.push(file);
    }
    delete this.data.files;
    this.reconcileConnections();
    this.creationErrors.clear();
    this.activeManifests.clear();
    this.writtenSelections.clear();
    this.selectManifests();
    params.listen?.((type, eventParams) => {
      console.log('监听变化', type, eventParams);
      if (this.loadParams !== params) return;
      if (type === 'slotDelete') {
        const comId = (eventParams as { comId?: unknown } | null)?.comId;
        if (typeof comId === 'string' && comId) this.deleteComponent(comId);
      } else if (type === 'connectionCreate') {
        const { from, to } = eventParams
        const fromComId = from.comId
        const toComId = to.comId
        // 创建从 fromComId 到 toComId 的连接
      } else if (type === 'connectionDelete') {
        const { from, to } = eventParams
        const fromComId = from.comId
        const toComId = to.comId
        // 删除从 fromComId 到 toComId 的连接
      }
    });
  }

  setComponentDataSource(data: CanvasData, apiSet?: LoadParams['apiSet']): void {
    this.setLoadParams({ ...this.loadParams, data, apiSet });
  }

  /** 文件已保存后创建缺少组件的画布；重复写入或重新加载复用已有关联。 */
  createManifestComponents(fileNames?: string[]): void {
    if (!this.apiSet) return;
    const manifests = this.getSourceFiles().filter(file => isCanvasManifest(file.fileName));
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
        const extension = getExtensionNode(manifest.type);
        if (!extension) throw new Error(`不支持的画布类型：${String(manifest.type)}`);
        const slot = { type: extension.type, comNS: BASIC_COM_NS, title };
        const { comId } = this.apiSet.nodeCreate(slot);
        if (typeof comId !== 'string' || !comId) throw new Error('nodeCreate 未返回有效的 comId。');
        this.ensureComponentRecord(comId).canvasId = manifest.id;
        this.reconcileFileOwnership();
      } catch (error) {
        this.creationErrors.set(file.fileName, { source: file.source, message: String(error) });
      } finally {
        this.creatingManifests.delete(file.fileName);
      }
    }
  }

  /** 聚合已经注册的节点文件和暂未归属组件的文件。 */
  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    return [...this.nodeData.values()].flatMap(data => data.files).concat(this.data.unassignedFiles);
  }

  /** 清单解析失败不影响文件持久化。 */
  getCanvasId(path: string): string | undefined {
    const manifest = this.getSourceFiles().find(file => file.fileName === `${path.split('/')[0]}/canvas.yaml`);
    if (!manifest || !isCanvasManifest(manifest.fileName) || !path.includes('/')) return;
    try {
      const id = YAML.parse(decodeURIComponent(manifest.source))?.id;
      return typeof id === 'string' && id.trim() ? id : undefined;
    } catch { return undefined; }
  }

  /** 文件系统有效但无法解释成画布时，单独报告分发诊断。 */
  getFileDiagnostics(): Array<{ file: string; message: string; type: 'validate' }> {
    return [
      ...this.getManifestDiagnostics(),
      ...this.getSourceFiles().flatMap(file => {
        const error = this.creationErrors.get(file.fileName);
        return error?.source === file.source
          ? [{ file: file.fileName, message: error.message, type: 'validate' as const }]
          : [];
      }),
    ];
  }

  private getManifestDiagnostics(): Array<{ file: string; message: string; type: 'validate' }> {
    return this.getSourceFiles().filter(file => isCanvasManifest(file.fileName)).flatMap(file => {
      try {
        const manifest = YAML.parse(decodeURIComponent(file.source));
        if (typeof manifest?.id !== 'string' || !manifest.id.trim()) {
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

  /** 读取画布当前生效的清单路径。 */
  getActiveManifestPath(canvasId: string): string | undefined {
    const path = this.activeManifests.get(canvasId);
    if (path && this.getCanvasId(path) === canvasId) return path;
  }

  /** 读取当前生效清单中的标题。 */
  getCanvasTitle(canvasId: string): string | undefined {
    const path = this.getActiveManifestPath(canvasId);
    const file = this.getSourceFiles().find(item => item.fileName === path);
    if (!file) return;
    try {
      const title = YAML.parse(decodeURIComponent(file.source))?.title;
      if (typeof title === 'string' && title.trim()) return title;
    } catch { return undefined; }
  }

  /** 从当前组件关联中读取画布 ID。 */
  getCanvasIdByComponentId(componentId: string): string | undefined {
    return this.data.components[componentId]?.canvasId;
  }

  /** 删除组件关联、状态及所属画布目录的文件。 */
  deleteComponent(componentId: string): void {
    if (this.removingComponents.has(componentId)) return;
    const canvasId = this.data.components[componentId]?.canvasId;
    const node = this.nodeData.get(componentId);
    const existed = !!this.data.components[componentId] || !!node || this.componentContexts.has(componentId);
    const deletedPaths = new Set(node?.files.map(file => file.fileName));
    if (canvasId) {
      const activePath = this.activeManifests.get(canvasId);
      const remaining = this.data.unassignedFiles.filter(file => {
        const belongs = this.getCanvasId(file.fileName) === canvasId
          || (activePath && file.fileName.startsWith(activePath.slice(0, -'canvas.yaml'.length)));
        if (belongs) deletedPaths.add(file.fileName);
        return !belongs;
      });
      this.data.unassignedFiles.splice(0, this.data.unassignedFiles.length, ...remaining);
    }
    this.removeComponentRecord(componentId);
    for (const path of deletedPaths) this.creationErrors.delete(path);
    this.cacheDeletedComponentContext(componentId);
    this.nodeData.delete(componentId);
    this.pendingRefresh.delete(componentId);
    this.directoryListeners.delete(componentId);
    if (canvasId) {
      this.activeManifests.delete(canvasId);
      this.writtenSelections.delete(canvasId);
    }
    if (existed) this.sourceFilesListeners.forEach(listener => listener());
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

  private cacheDeletedComponentContext(componentId: string): void {
    const context = this.componentContexts.get(componentId);
    if (!context) return;
    this.deletedComponentContexts.set(componentId, context);
    this.componentContexts.delete(componentId);
  }

  /** 注册实际节点数据；同步 nodeCreate 回调期间暂缓生成默认清单。 */
  ensureComponentCanvas(componentId: string, canvasType: string, data: { files: CanvasData['unassignedFiles']; _errors: any[] }): void {
    data.files ??= [];
    data._errors ??= [];
    this.nodeData.set(componentId, data);
    const deletedContext = this.deletedComponentContexts.get(componentId);
    if (deletedContext) {
      this.deletedComponentContexts.delete(componentId);
      this.componentContexts.set(componentId, deletedContext);
    }
    const component = this.componentContexts.get(componentId)?.component;
    if (component && component.params.data !== data) {
      component.params = { ...component.params, data };
    }
    if (this.creatingManifests.size && !this.data.components[componentId]?.canvasId) {
      return;
    }
    const record = this.ensureComponentRecord(componentId);
    const manifest = data.files.find(file => isCanvasManifest(file.fileName));
    if (manifest) {
      const id = this.getCanvasId(manifest.fileName);
      record.canvasId ??= id;
      if (record.canvasId && (id === record.canvasId || !id)
        && (!this.writtenSelections.has(record.canvasId) || !this.activeManifests.has(record.canvasId))) {
        this.activeManifests.set(record.canvasId, manifest.fileName);
      }
    }
    if (!record.canvasId) {
      record.canvasId = componentId;
      const fileName = `untitled-${componentId}/canvas.yaml`;
      data.files.push({ fileName, source: encodeURIComponent(YAML.stringify({
        id: componentId, title: '未命名标题', type: canvasType,
      })) });
      this.activeManifests.set(componentId, fileName);
    }
    this.selectManifests();
    this.reconcileFileOwnership();
    if (deletedContext) {
      // runtime 渲染中恢复节点，延后通知已挂载的源码面板。
      queueMicrotask(() => {
        if (this.componentContexts.get(componentId) === deletedContext) {
          this.sourceFilesListeners.forEach(listener => listener());
        }
      });
    }
  }

  /** 文件所在的实际持久化数组，缺少归属时使用无归属列表。 */
  getFileStorage(path: string): CanvasData['unassignedFiles'] {
    for (const data of this.nodeData.values()) {
      if (data.files.some(file => file.fileName === path)) return data.files;
    }
    if (!path.includes('/') || this.data.unassignedFiles.some(file => file.fileName === path)) return this.data.unassignedFiles;
    const manifestPath = `${path.split('/')[0]}/canvas.yaml`;
    for (const [id, data] of this.nodeData) {
      const canvasId = this.data.components[id]?.canvasId;
      if (canvasId && this.activeManifests.get(canvasId) === manifestPath) return data.files;
    }
    return this.data.unassignedFiles;
  }

  /** 按生效目录移动文件，未就绪的组件文件仍持久化在无归属列表。 */
  reconcileFileOwnership(): void {
    const files = this.getSourceFiles();
    const owners = new Map<string, CanvasData['unassignedFiles']>();
    for (const [id, data] of this.nodeData) {
      const canvasId = this.data.components[id]?.canvasId;
      const path = canvasId ? this.activeManifests.get(canvasId) : undefined;
      // 无效清单仍保持原组件目录，允许用户修复。
      const manifest = path ?? data.files.find(file => isCanvasManifest(file.fileName) && !this.getCanvasId(file.fileName))?.fileName;
      if (manifest && canvasId && Object.values(this.data.components).filter(record => record.canvasId === canvasId).length === 1) owners.set(manifest.split('/')[0], data.files);
    }
    const groups = new Map<CanvasData['unassignedFiles'], CanvasData['unassignedFiles']>();
    groups.set(this.data.unassignedFiles, []);
    for (const data of this.nodeData.values()) groups.set(data.files, []);
    for (const file of files) {
      const target = (file.fileName.includes('/') ? owners.get(file.fileName.split('/')[0]) : undefined) ?? this.data.unassignedFiles;
      const group = groups.get(target)!;
      if (!group.some(item => item.fileName === file.fileName)) group.push(file);
    }
    for (const [id, data] of this.nodeData) {
      const group = groups.get(data.files)!;
      if (group.some(file => !data.files.includes(file))) this.pendingRefresh.add(id);
    }
    for (const [target, group] of groups) {
      if (target.length !== group.length || target.some((file, index) => file !== group[index])) {
        target.splice(0, target.length, ...group);
      }
    }
  }

  markPendingRefresh(canvasId: string): void {
    for (const [id, record] of Object.entries(this.data.components)) {
      if (record.canvasId === canvasId) this.pendingRefresh.add(id);
    }
  }

  takePendingRefresh(componentId: string): boolean {
    return this.pendingRefresh.delete(componentId);
  }

  setComponentContext(componentId: string, context: Context): void {
    this.componentContexts.set(componentId, context);
  }
}

const canvasContext = new CanvasContext();

export default canvasContext;
