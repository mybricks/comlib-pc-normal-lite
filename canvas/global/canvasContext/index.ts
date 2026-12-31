import YAML from 'yaml';
import type { CanvasConnection, Connection, Endpoint } from '../component-data';
import { isCanvasManifest } from '../source-path';
import type { Context } from '../../../src/mix/context/next';
import type { CanvasData, LoadParams } from '../../extensions/load';

import { BASIC_COM_NS, extensionSkillRegistry } from '../extension-nodes';

type ConnectionDirection = 'inputs' | 'outputs';
type ConnectionSnapshot = Map<string, Record<ConnectionDirection, CanvasConnection[]>>;

type CanvasLoadState = Partial<Omit<LoadParams, 'data'>> & { data: CanvasData };

/** 画布共享上下文，管理各组件的 context。 */
export class CanvasContext {
  private readonly componentContexts = new Map<string, Context>();
  // 宿主 undo 会复用 editors，保留其闭包引用的 Context，直到画布重新加载。
  private readonly deletedComponentContexts = new Map<string, Context>();
  private loadParams: CanvasLoadState = { data: { unassignedFiles: [] } };

  private get data(): CanvasData {
    return this.loadParams.data;
  }

  private get apiSet(): LoadParams['apiSet'] | undefined {
    return this.loadParams.apiSet;
  }
  // 引用宿主 props.data，组件 Context 尚未就绪时也能读取真实文件。
  private readonly nodeData = new Map<string, { _skillId?: string; files: CanvasData['unassignedFiles']; _errors: any[] }>();
  private readonly pendingRefresh = new Set<string>();
  // 宿主连接事件可能早于节点 runtime 注册，暂存待写入清单的操作。
  private readonly pendingConnectionEvents = new Map<string, { connection: Connection; create: boolean }>();
  // 已创建但 runtime 尚未注册的宿主节点。
  private readonly pendingComponentIds = new Set<string>();
  // 记录已初始化及加载时已存在的节点，避免重新渲染或载入时补写用户删除的文件。
  private readonly initializedComponentIds = new Set<string>();
  private readonly creatingManifests = new Set<string>();
  private readonly creationErrors = new Map<string, { source: string; message: string }>();
  private readonly removingComponents = new Set<string>();
  // 节点自身清单确定已持久化的生效目录，写入清单可切换目录。
  private readonly activeManifests = new Map<string, string>();
  private readonly sourceRoots = new Map<string, string>();
  private readonly writtenSelections = new Set<string>();
  private readonly sourceFilesListeners = new Set<() => void>();
  private sourceFilesNotificationPending = false;
  private readonly directoryListeners = new Map<string, Set<() => void>>();

  hasComponent(comId: string): boolean {
    return this.nodeData.has(comId) || this.pendingComponentIds.has(comId) || this.componentContexts.has(comId);
  }

  private getManifestFile(canvasId: string) {
    const path = this.getActiveManifestPath(canvasId);
    return this.getSourceFiles().find(file => file.fileName === path);
  }

  private readConnections(value: unknown): CanvasConnection[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(item => typeof item?.canvasId !== 'string' || !item.canvasId.trim())) {
      throw new Error('inputs 和 outputs 必须为包含 canvasId 的对象数组。');
    }
    return value;
  }

  private getManifestConnections(canvasId: string): Record<ConnectionDirection, CanvasConnection[]> | undefined {
    const file = this.getManifestFile(canvasId);
    if (!file) return;
    try {
      const manifest = YAML.parse(decodeURIComponent(file.source));
      return {
        inputs: this.readConnections(manifest.inputs),
        outputs: this.readConnections(manifest.outputs),
      };
    } catch { return undefined; }
  }

  snapshotConnections(): ConnectionSnapshot {
    const snapshot: ConnectionSnapshot = new Map();
    for (const [canvasId] of this.activeManifests) {
      if (!this.hasComponent(canvasId)) continue;
      const connections = this.getManifestConnections(canvasId);
      if (connections) snapshot.set(canvasId, connections);
    }
    return snapshot;
  }

  private getConnected(comId: string, direction: ConnectionDirection): Endpoint[] {
    if (!this.hasComponent(comId)) return [];
    const connections = this.getManifestConnections(comId)?.[direction];
    const ids = new Set(connections?.map(connection => connection.canvasId));
    return [...ids].filter(id => this.hasComponent(id)).map(comId => ({ comId }));
  }

  getConnectedInputs(comId: string): Endpoint[] {
    return this.getConnected(comId, 'outputs');
  }

  getConnectedOutputs(comId: string): Endpoint[] {
    return this.getConnected(comId, 'inputs');
  }

  private writeConnection(canvasId: string, direction: ConnectionDirection, peerId: string, create: boolean): boolean {
    const file = this.getManifestFile(canvasId);
    if (!file) return false;
    const document = YAML.parseDocument(decodeURIComponent(file.source));
    if (document.errors.length) return false;
    let connections: CanvasConnection[];
    try { connections = this.readConnections(document.get(direction, true)?.toJSON()); }
    catch { return false; }
    const matching = connections.filter(connection => connection.canvasId === peerId);
    if ((create && matching.length === 1) || (!create && !matching.length)) return false;
    const next = connections.filter(connection => connection.canvasId !== peerId);
    if (create) next.push(matching[0] ?? { canvasId: peerId });
    document.set(direction, next);
    file.source = encodeURIComponent(String(document));
    return true;
  }

  private notifyManifestChange(canvasIds: string[], notifySourceFiles = true): void {
    for (const canvasId of new Set(canvasIds)) {
      this.componentContexts.get(canvasId)?.component?.events?.emit('fileChange', null);
    }
    if (notifySourceFiles) this.sourceFilesListeners.forEach(listener => listener());
  }

  private updateConnection(fromId: string, toId: string, create: boolean): void {
    const changed: string[] = [];
    if (this.writeConnection(fromId, 'outputs', toId, create)) changed.push(fromId);
    if (this.writeConnection(toId, 'inputs', fromId, create)) changed.push(toId);
    if (changed.length) this.notifyManifestChange(changed);
  }

  private applyHostConnection(connection: Connection, create: boolean): boolean {
    const fromId = connection.from.comId;
    const toId = connection.to.comId;
    if (!this.hasComponent(fromId) || !this.hasComponent(toId) || !this.getManifestConnections(fromId) || !this.getManifestConnections(toId)) return false;
    this.updateConnection(fromId, toId, create);
    return true;
  }

  private handleHostConnection({ from, to }: Connection, create: boolean): void {
    const connection = { from: { comId: from.comId }, to: { comId: to.comId } };
    const key = JSON.stringify([from.comId, to.comId]);
    if (this.applyHostConnection(connection, create)) this.pendingConnectionEvents.delete(key);
    else this.pendingConnectionEvents.set(key, { connection, create });
  }

  private flushConnectionEvents(): void {
    for (const [key, { connection, create }] of this.pendingConnectionEvents) {
      if (this.applyHostConnection(connection, create)) this.pendingConnectionEvents.delete(key);
    }
  }

  createConnection(connection: Connection): void {
    this.handleHostConnection(connection, true);
  }

  deleteConnection(connection: Connection): void {
    this.handleHostConnection(connection, false);
  }

  /** 对比一次文件事务前后的两端声明，再同步宿主与另一端清单。 */
  reconcileConnectionEdits(before: ConnectionSnapshot): void {
    const after = this.snapshotConnections();
    const changes = new Map<string, { from: string; to: string; create: boolean }>();
    for (const [canvasId, current] of after) {
      const previous = before.get(canvasId);
      for (const direction of ['inputs', 'outputs'] as const) {
        const oldIds = new Set(previous?.[direction].map(item => item.canvasId));
        const newIds = new Set(current[direction].map(item => item.canvasId));
        for (const peerId of new Set([...oldIds, ...newIds])) {
          const create = newIds.has(peerId);
          // 对端首次出现时，也处理原先尚未解析的连接声明。
          if (create === oldIds.has(peerId) && !(create && !before.has(peerId) && after.has(peerId))) continue;
          const from = direction === 'outputs' ? canvasId : peerId;
          const to = direction === 'outputs' ? peerId : canvasId;
          const key = JSON.stringify([from, to]);
          // 同批两端发生冲突时删除优先。
          if (!changes.has(key) || !create) changes.set(key, { from, to, create });
        }
      }
    }
    const errors: string[] = [];
    for (const { from, to, create } of changes.values()) {
      if (!after.has(from) || !after.has(to)) continue;
      const fromComId = from;
      const toComId = to;
      if (this.pendingConnectionEvents.has(JSON.stringify([fromComId, toComId]))) continue;
      const wasConnected = !!(before.has(from) && before.has(to) && (
        before.get(from)?.outputs.some(item => item.canvasId === to)
        || before.get(to)?.inputs.some(item => item.canvasId === from)
      ));
      try {
        if (create && !wasConnected) this.apiSet?.relationCreate?.({ fromComId, toComId });
        else if (!create && wasConnected) this.apiSet?.relationDelete?.({ fromComId, toComId });
      } catch (error) {
        // 恢复该连接，允许用户重试文件操作。
        this.updateConnection(from, to, wasConnected);
        errors.push(String(error));
        continue;
      }
      this.updateConnection(from, to, create);
    }
    // 文件可能重复声明相同节点关系，统一去重。
    const changed: string[] = [];
    for (const [canvasId, current] of this.snapshotConnections()) {
      for (const direction of ['inputs', 'outputs'] as const) {
        for (const peerId of new Set(current[direction].map(item => item.canvasId))) {
          if (current[direction].filter(item => item.canvasId === peerId).length > 1
            && this.writeConnection(canvasId, direction, peerId, true)) changed.push(canvasId);
        }
      }
    }
    if (changed.length) this.notifyManifestChange(changed);
    this.flushConnectionEvents();
    if (errors.length) throw new Error(errors.join('\n'));
  }

  private removeComponentConnections(comId: string): void {
    for (const [key, { connection }] of this.pendingConnectionEvents) {
      if (connection.from.comId === comId || connection.to.comId === comId) this.pendingConnectionEvents.delete(key);
    }
    const changed: string[] = [];
    for (const [peerId] of this.activeManifests) {
      if (peerId === comId) continue;
      const inputChanged = this.writeConnection(peerId, 'inputs', comId, false);
      const outputChanged = this.writeConnection(peerId, 'outputs', comId, false);
      if (inputChanged || outputChanged) changed.push(peerId);
    }
    if (changed.length) this.notifyManifestChange(changed, false);
    this.pendingComponentIds.delete(comId);
  }

  onSourceFilesChange(listener: () => void): () => void {
    this.sourceFilesListeners.add(listener);
    return () => { this.sourceFilesListeners.delete(listener); };
  }

  /** 测试目录和 Skill 类型同步需要通知项目源码订阅者。 */
  notifySourceFilesChange(paths: Iterable<string>, skillTypeChanged = false): void {
    if (skillTypeChanged) {
      this.scheduleSourceFilesChange();
      return;
    }
    for (const path of paths) {
      if (path.includes('/') && this.isTestManifest(`${path.split('/')[0]}/canvas.yaml`)) {
        this.scheduleSourceFilesChange();
        return;
      }
    }
  }

  private scheduleSourceFilesChange(): void {
    if (this.sourceFilesNotificationPending || !this.sourceFilesListeners.size) return;
    this.sourceFilesNotificationPending = true;
    queueMicrotask(() => {
      this.sourceFilesNotificationPending = false;
      this.sourceFilesListeners.forEach(listener => listener());
    });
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
    this.directoryListeners.get(canvasId)?.forEach(listener => listener());
  }

  selectManifests(written: string[] = []): string[] {
    const previous = new Map(this.activeManifests);
    const manifests = new Map([...this.snapshotManifests()].filter(([path, id]) =>
      this.hasComponent(id) && this.getCanvasId(path) === id));
    for (const [id, path] of this.activeManifests) {
      const invalid = this.getSourceFiles().some(file => file.fileName === path && !this.getCanvasId(path));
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

  /** 节点配置的源码根目录优先，普通画布从清单获取目录。 */
  getSourceRoot(componentId: string): string | undefined {
    return this.sourceRoots.get(componentId);
  }

  getSourceDirectory(componentId: string): string | undefined {
    const root = this.getSourceRoot(componentId);
    if (root) return root + '/';
    return this.getActiveManifestPath(componentId)?.slice(0, -'canvas.yaml'.length);
  }

  private registerSourceRoot(componentId: string, canvasType: string): void {
    const root = extensionSkillRegistry.getNode(canvasType)?.sourceRoot;
    if (root) this.sourceRoots.set(componentId, root.replace(/\/+$/, ''));
    else this.sourceRoots.delete(componentId);
  }

  private getSourceRootOwner(path: string): string | undefined {
    let owner: string | undefined;
    let rootLength = 0;
    for (const [id, root] of this.sourceRoots) {
      if (root.length > rootLength && path.startsWith(root + '/') && this.hasComponent(id)) {
        owner = id;
        rootLength = root.length;
      }
    }
    return owner;
  }

  getActiveComponentId(path: string): string | undefined {
    if (!path.includes('/')) return;
    const owner = this.getSourceRootOwner(path);
    if (owner) return owner;
    const manifestPath = `${path.split('/')[0]}/canvas.yaml`;
    if (this.isTestManifest(manifestPath)) return;
    return [...this.activeManifests].find(([id, activePath]) => activePath === manifestPath && this.hasComponent(id))?.[0];
  }

  isActiveFile(path: string): boolean {
    const id = this.getActiveComponentId(path);
    return !!id && !!this.getSourceDirectory(id);
  }

  getDuplicateManifestMessages(): string[] {
    const groups = new Map<string, string[]>();
    for (const [path, id] of this.snapshotManifests()) {
      const paths = groups.get(id) ?? [];
      paths.push(path);
      groups.set(id, paths);
    }
    return [...groups].filter(([id, paths]) => paths.length > 1 && this.activeManifests.has(id)).map(([id, paths]) =>
      `画布 ${id} 存在重复清单：${paths.join('、')}。当前使用 ${this.activeManifests.get(id)}，其他目录不参与该组件渲染。若为目录迁移，请清理旧目录；若需独立画布，请使用不同 ID。`);
  }

  /** 已归属宿主的清单保留其组件 ID，避免重复写入临时 ID 时误删节点。 */
  normalizeManifestIds(before: Map<string, string>, written: string[]): void {
    const replacements = new Map<string, string>();
    for (const [path, comId] of before) {
      if (!written.includes(path) || this.activeManifests.get(comId) !== path || !this.hasComponent(comId)) continue;
      const file = this.getSourceFiles().find(item => item.fileName === path);
      if (!file) continue;
      let document: ReturnType<typeof YAML.parseDocument>;
      try {
        document = YAML.parseDocument(decodeURIComponent(file.source));
        const manifest = document.toJSON();
        if (document.errors.length || !manifest || typeof manifest !== 'object' || Array.isArray(manifest)) continue;
      } catch { continue; }
      const id = document.get('id');
      if (id === comId || typeof id !== 'string' || !id.trim()) continue;
      document.set('id', comId);
      file.source = encodeURIComponent(String(document));
      if (!this.hasComponent(id) && !this.getSourceFiles().some(item => isCanvasManifest(item.fileName)
        && this.getCanvasId(item.fileName) === id)) replacements.set(id, comId);
    }
    if (replacements.size) this.notifyManifestChange(this.replaceManifestIds(replacements, false), false);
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
      if (!this.hasComponent(canvasId) || !this.apiSet) continue;
      const comId = canvasId;
      // 宿主可能同步回调 nodeDelete，不能让它连带删除保留的源码。
      this.removingComponents.add(comId);
      try {
        this.apiSet.nodeDelete({ comId });
        const data = this.nodeData.get(comId);
        if (data) {
          this.data.unassignedFiles.push(...data.files);
          data.files.splice(0);
        }
        this.removeComponentConnections(comId);
        this.cacheDeletedComponentContext(comId);
        this.nodeData.delete(comId);
        this.pendingRefresh.delete(comId);
        this.directoryListeners.delete(comId);
        this.activeManifests.delete(comId);
        this.sourceRoots.delete(comId);
        this.writtenSelections.delete(comId);
      } finally {
        this.removingComponents.delete(comId);
      }
    }
  }

  getLoadParams(): CanvasLoadState {
    return this.loadParams;
  }

  setLoadParams(params: CanvasLoadState): void {
    this.pendingRefresh.clear();
    this.pendingConnectionEvents.clear();
    this.nodeData.clear();
    this.componentContexts.clear();
    this.deletedComponentContexts.clear();
    this.directoryListeners.clear();
    this.loadParams = params;
    this.data.unassignedFiles ??= [];
    this.pendingComponentIds.clear();
    this.initializedComponentIds.clear();
    for (const slot of params.canvas?.slots ?? []) this.initializedComponentIds.add(slot.comId);
    this.creationErrors.clear();
    this.activeManifests.clear();
    this.sourceRoots.clear();
    this.writtenSelections.clear();
    this.selectManifests();
    params.listen?.((type, eventParams) => {
      console.log('监听变化', type, eventParams);
      if (this.loadParams !== params) return;
      if (type === 'slotDelete') {
        const comId = (eventParams as { comId?: unknown } | null)?.comId;
        if (typeof comId === 'string' && comId) this.deleteComponent(comId);
      } else if (type === 'slotCreate') {
        const slot = eventParams as { comId?: unknown; type?: unknown } | null;
        if (typeof slot?.comId !== 'string' || !slot.comId || this.creatingManifests.size) return;
        const componentId = slot.comId;
        if (!this.hasComponent(componentId)) this.pendingComponentIds.add(componentId);
        // 新节点的 slot.type 为技能 ID；旧节点的类型兼容由 basic/context.ts 处理。
        if (typeof slot.type !== 'string' || !slot.type) return;
        const node = extensionSkillRegistry.getNode(slot.type);
        if (!node) return;
        this.registerSourceRoot(componentId, node.id);
        this.selectManifests();
        const customFilesCreated = this.createInitialFiles(componentId, node.id);
        if (customFilesCreated) this.selectManifests();
        const defaultCreated = !this.activeManifests.has(componentId)
          && this.createDefaultManifest(componentId, node.id,
            this.data.unassignedFiles);
        if (!customFilesCreated && !defaultCreated) return;
        if (customFilesCreated) this.reconcileFileOwnership();
        this.flushConnectionEvents();
        this.sourceFilesListeners.forEach(listener => listener());
      } else if (type === 'connectionCreate' || type === 'connectionDelete') {
        const connection = eventParams as Connection | undefined;
        if (typeof connection?.from?.comId !== 'string' || typeof connection?.to?.comId !== 'string') return;
        if (type === 'connectionCreate') this.createConnection(connection);
        else this.deleteConnection(connection);
      }
    });
  }

  setComponentDataSource(data: CanvasData, apiSet?: LoadParams['apiSet']): void {
    this.setLoadParams({ ...this.loadParams, data, apiSet });
  }

  /** 文件已保存后创建缺少组件的画布；重复写入或重新加载复用已有关联。 */
  createManifestComponents(fileNames?: string[]): void {
    if (!this.apiSet) return;
    // 宿主已有节点的清单可能先于组件注册被推送。
    const hostComponentIds = new Set(this.loadParams.canvas?.slots.map(slot => slot.comId));
    const manifests = this.getSourceFiles().filter(file => isCanvasManifest(file.fileName));
    const diagnostics = this.getManifestDiagnostics();
    const candidates = new Map<string, typeof manifests[number]>();
    const byPath = new Map(manifests.map(file => [file.fileName, file]));
    for (const path of fileNames ?? byPath.keys()) {
      const file = byPath.get(path);
      if (!file) continue;
      this.creationErrors.delete(file.fileName);
      if (this.isTestManifest(file.fileName)) continue;
      if (diagnostics.some(error => error.file === file.fileName)
        || this.creatingManifests.has(file.fileName)) continue;
      const id = this.getCanvasId(file.fileName);
      if (!id || this.hasComponent(id) || hostComponentIds.has(id)) continue;
      candidates.set(id, file);
    }
    const created = new Map<string, string>();
    const createdTypes = new Map<string, string>();
    for (const [temporaryId, file] of candidates) {
      const manifest = YAML.parse(decodeURIComponent(file.source));
      this.creatingManifests.add(file.fileName);
      try {
        const title = typeof manifest.title === 'string' && manifest.title.trim() ? manifest.title : '未命名';
        const extension = extensionSkillRegistry.getNodeByName(manifest.type);
        if (!extension) throw new Error(`不支持的画布类型：${String(manifest.type)}`);
        const slot = { type: extension.id, comNS: BASIC_COM_NS, title };
        console.log("创建", fileNames)
        const { comId } = this.apiSet.nodeCreate(slot);
        if (typeof comId !== 'string' || !comId) throw new Error('nodeCreate 未返回有效的 comId。');
        if (!this.nodeData.has(comId)) this.pendingComponentIds.add(comId);
        created.set(temporaryId, comId);
        createdTypes.set(comId, extension.id);
        this.registerSourceRoot(comId, extension.id);
      } catch (error) {
        this.creationErrors.set(file.fileName, { source: file.source, message: String(error) });
      } finally {
        this.creatingManifests.delete(file.fileName);
      }
    }
    if (!created.size) return;
    const changed = this.replaceManifestIds(created);
    // 只登记已确认的宿主 ID，再以写入顺序选择生效目录。
    this.selectManifests([...candidates].filter(([id]) => created.has(id)).map(([, file]) => file.fileName));
    for (const [comId, type] of createdTypes) this.createInitialFiles(comId, type);
    this.selectManifests();
    this.reconcileFileOwnership();
    this.notifyManifestChange(changed);
  }

  private replaceManifestIds(replacements: Map<string, string>, replaceIds = true): string[] {
    // 同批新节点的临时 ID 以及已有清单中的连接引用一次性换成宿主 ID。
    const changed: string[] = [];
    for (const file of this.getSourceFiles().filter(file => isCanvasManifest(file.fileName))) {
      let document: ReturnType<typeof YAML.parseDocument>;
      let manifest: any;
      try {
        document = YAML.parseDocument(decodeURIComponent(file.source));
        if (document.errors.length) continue;
        manifest = document.toJSON();
      } catch { continue; }
      const id = replaceIds ? replacements.get(manifest?.id) : undefined;
      let edited = false;
      if (id) {
        document.set('id', id);
        edited = true;
      }
      for (const direction of ['inputs', 'outputs'] as const) {
        if (!Array.isArray(manifest?.[direction])) continue;
        const connections = manifest[direction] as CanvasConnection[];
        if (!connections.some(connection => replacements.has(connection?.canvasId))) continue;
        document.set(direction, connections.map(connection => {
          const peerId = replacements.get(connection?.canvasId);
          return peerId ? { ...connection, canvasId: peerId } : connection;
        }));
        edited = true;
      }
      if (edited) {
        const creationError = this.creationErrors.get(file.fileName);
        const previousSource = file.source;
        file.source = encodeURIComponent(String(document));
        if (creationError?.source === previousSource) creationError.source = file.source;
        changed.push(id ?? manifest.id);
      }
    }
    return changed;
  }

  /** 聚合已经注册的节点文件和暂未归属组件的文件。 */
  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    return [...this.nodeData.values()].flatMap(data => data.files).concat(this.data.unassignedFiles);
  }

  /** 测试清单参与节点关系，目录文件独立持久化。 */
  private isTestManifest(path: string): boolean {
    return extensionSkillRegistry.getNodes().some(node => node.testRoot && path === `${node.testRoot}/canvas.yaml`);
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
        this.readConnections(manifest.inputs);
        this.readConnections(manifest.outputs);
        return [];
      } catch (error) {
        return [{ file: file.fileName, message: String(error), type: 'validate' as const }];
      }
    });
  }

  /** 生成关联节点的清单更新，由项目文件路由统一写入。 */
  getSkillTypeUpdates(skillId: string, name: string): Array<{ fileName: string; content: string }> {
    const updates: Array<{ fileName: string; content: string }> = [];
    for (const [componentId, data] of this.nodeData) {
      if (data._skillId !== skillId) continue;
      const file = this.getManifestFile(componentId);
      if (!file) continue;
      const document = YAML.parseDocument(decodeURIComponent(file.source));
      if (document.errors.length || document.get('type') === name) continue;
      const type = document.get('type', true);
      if (typeof type?.value === 'string') type.value = name;
      else document.set('type', name);
      updates.push({ fileName: file.fileName, content: String(document) });
    }
    return updates;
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

  /** 删除组件关联、状态及所属画布目录的文件。 */
  deleteComponent(componentId: string): void {
    if (this.removingComponents.has(componentId)) return;
    const node = this.nodeData.get(componentId);
    const existed = this.hasComponent(componentId);
    const deletedPaths = new Set(node?.files.map(file => file.fileName));
    const activePath = this.activeManifests.get(componentId);
    const remaining = this.data.unassignedFiles.filter(file => {
      const belongs = this.getCanvasId(file.fileName) === componentId
        || (activePath && file.fileName.startsWith(activePath.slice(0, -'canvas.yaml'.length)))
        || this.getActiveComponentId(file.fileName) === componentId;
      if (belongs) deletedPaths.add(file.fileName);
      return !belongs;
    });
    this.data.unassignedFiles.splice(0, this.data.unassignedFiles.length, ...remaining);
    this.removeComponentConnections(componentId);
    for (const path of deletedPaths) this.creationErrors.delete(path);
    this.cacheDeletedComponentContext(componentId);
    this.nodeData.delete(componentId);
    this.pendingRefresh.delete(componentId);
    this.directoryListeners.delete(componentId);
    this.activeManifests.delete(componentId);
    this.sourceRoots.delete(componentId);
    this.writtenSelections.delete(componentId);
    if (existed || deletedPaths.size) this.sourceFilesListeners.forEach(listener => listener());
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

  private createInitialFiles(componentId: string, canvasType: string): boolean {
    if (this.initializedComponentIds.has(componentId)) return false;
    const customFiles = extensionSkillRegistry.getNode(canvasType)?.createFiles?.({ comId: componentId }) ?? [];
    if (!customFiles.length) {
      this.initializedComponentIds.add(componentId);
      return false;
    }
    const existingPaths = new Set(this.getSourceFiles().map(file => file.fileName));
    const files: CanvasData['unassignedFiles'] = [];
    for (const { fileName, content } of customFiles) {
      if (!fileName || /^[a-zA-Z]:/.test(fileName) || /[\\\u0000]/.test(fileName)
        || fileName.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error(`无效的项目文件路径：${fileName}`);
      }
      if (existingPaths.has(fileName)) continue;
      files.push({ fileName, source: encodeURIComponent(content) });
      existingPaths.add(fileName);
    }
    this.data.unassignedFiles.push(...files);
    this.initializedComponentIds.add(componentId);
    return files.length > 0;
  }

  private createDefaultManifest(componentId: string, canvasType: string, files: CanvasData['unassignedFiles']): boolean {
    const node = extensionSkillRegistry.getNode(canvasType);
    if (node?.createDefaultCanvas === false) return false;
    const fileName = `untitled-${componentId}/canvas.yaml`;
    files.push({ fileName, source: encodeURIComponent(YAML.stringify({
      id: componentId, title: '未命名标题', ...(node?.name ? { type: node.name } : {}),
    })) });
    this.activeManifests.set(componentId, fileName);
    return true;
  }

  /** 注册实际节点数据；同步 nodeCreate 回调期间暂缓生成默认清单。 */
  ensureComponentCanvas(componentId: string, canvasType: string, data: { _skillId?: string; files: CanvasData['unassignedFiles']; _errors: any[] }): void {
    data.files ??= [];
    data._errors ??= [];
    const pending = this.pendingComponentIds.delete(componentId);
    const dataChanged = this.nodeData.get(componentId) !== data;
    let sourceFilesChanged = dataChanged;
    this.nodeData.set(componentId, data);
    this.registerSourceRoot(componentId, canvasType);
    const deletedContext = this.deletedComponentContexts.get(componentId);
    if (deletedContext) {
      this.deletedComponentContexts.delete(componentId);
      this.componentContexts.set(componentId, deletedContext);
    }
    const component = this.componentContexts.get(componentId)?.component;
    if (component && component.params.data !== data) {
      component.params = { ...component.params, data };
    }
    if (this.creatingManifests.size && !this.activeManifests.has(componentId)) return;
    // 重新加载已有持久化文件的节点时，无需再次初始化。
    if (!pending && dataChanged && data.files.length) this.initializedComponentIds.add(componentId);
    if (this.createInitialFiles(componentId, canvasType)) {
      sourceFilesChanged = true;
      this.selectManifests();
    }
    const manifest = data.files.find(file => isCanvasManifest(file.fileName));
    if (manifest) {
      if (!this.writtenSelections.has(componentId) || !this.activeManifests.has(componentId)) {
        this.activeManifests.set(componentId, manifest.fileName);
      }
    } else if (!this.activeManifests.has(componentId)) {
      this.selectManifests();
      if (!this.activeManifests.has(componentId)) {
        this.createDefaultManifest(componentId, canvasType, data.files);
      }
    }
    this.selectManifests();
    this.reconcileFileOwnership();
    if (pending && this.getActiveManifestPath(componentId) === `untitled-${componentId}/canvas.yaml`) {
      const file = this.getManifestFile(componentId);
      if (file) {
        const document = YAML.parseDocument(decodeURIComponent(file.source));
        const name = extensionSkillRegistry.getNode(canvasType)?.name;
        if (name && !document.errors.length && !document.has('type')) {
          document.set('type', name);
          file.source = encodeURIComponent(String(document));
          sourceFilesChanged = true;
        }
      }
    }
    if (this.pendingConnectionEvents.size) {
      // runtime 渲染时注册文件，通知监听器延后到当前渲染结束。
      queueMicrotask(() => this.flushConnectionEvents());
    }
    if (sourceFilesChanged || deletedContext) {
      // 同一批 runtime 注册或恢复节点时，合并源码面板的刷新通知。
      this.scheduleSourceFilesChange();
    }
  }

  /** 文件所在的实际持久化数组，缺少归属时使用无归属列表。 */
  getFileStorage(path: string): CanvasData['unassignedFiles'] {
    for (const data of this.nodeData.values()) {
      if (data.files.some(file => file.fileName === path)) return data.files;
    }
    if (!path.includes('/') || this.data.unassignedFiles.some(file => file.fileName === path)) return this.data.unassignedFiles;
    const id = this.getActiveComponentId(path);
    return (id && this.nodeData.get(id)?.files) || this.data.unassignedFiles;
  }

  /** 按生效目录移动文件，未就绪的组件文件仍持久化在无归属列表。 */
  reconcileFileOwnership(): void {
    const files = this.getSourceFiles();
    const owners = new Map<string, CanvasData['unassignedFiles']>();
    for (const [id, data] of this.nodeData) {
      const path = this.activeManifests.get(id);
      // 无效清单仍保持原组件目录，允许用户修复。
      const manifest = path ?? data.files.find(file => isCanvasManifest(file.fileName) && !this.getCanvasId(file.fileName))?.fileName;
      if (manifest && !this.isTestManifest(manifest)) owners.set(manifest.split('/')[0], data.files);
    }
    const groups = new Map<CanvasData['unassignedFiles'], CanvasData['unassignedFiles']>();
    groups.set(this.data.unassignedFiles, []);
    for (const data of this.nodeData.values()) groups.set(data.files, []);
    for (const file of files) {
      const id = this.getSourceRootOwner(file.fileName);
      const target = (id ? this.nodeData.get(id)?.files
        : file.fileName.includes('/') ? owners.get(file.fileName.split('/')[0]) : undefined)
        ?? this.data.unassignedFiles;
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
    if (this.hasComponent(canvasId)) this.pendingRefresh.add(canvasId);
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
