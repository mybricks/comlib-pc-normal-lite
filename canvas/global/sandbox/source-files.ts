import type { Context } from '../../../src/mix/context/next';
import { updateComponentFiles } from '../../../src/mix/agent/vibeCoding/tools/utils/files';
import canvasContext from '../canvasContext';
import { extensionSkillRegistry } from '../extension-nodes';
import { isCanvasManifest } from '../source-path';

type File = Parameters<Context['updateSourceFiles']>[0][number];
type FileUpdate = Parameters<Context['updateFile']>[0];
type SourceFile = ReturnType<Context['getSourceFiles']>[number];

/** 项目文件先独立保存，再交给已就绪的组件编译和通知。 */
export class CanvasSourceFiles {
  private normalize(path: string): string {
    if (typeof path !== 'string') throw new Error('文件路径不能为空。');
    if (!path || /^[a-zA-Z]:/.test(path) || /[\\\u0000]/.test(path)
      || path.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error(`无效的项目文件路径：${path}`);
    }
    return path;
  }

  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    return canvasContext.getSourceFiles();
  }

  updateSourceFiles(files: File[], options?: any): ReturnType<Context['updateSourceFiles']> {
    const normalized = files.map(file => ({ ...file, fileName: this.normalize(file.fileName) }));
    const pending: Array<Parameters<Context['updateFile']>[0]> = [];
    const data = { files: this.getSourceFiles(), _errors: [] };
    // 复用合并事务，先完成全部 patch 校验，再写入统一文件源。
    const result = updateComponentFiles(normalized, '', {
      component: { params: { data } },
      updateFile: file => pending.push(file),
    }, options);
    if (!result.mergeSuccess) return result;
    const { errors: dispatchErrors, names } = this.applyUpdates(pending, options);
    result.compileErrors = canvasContext.getComponentContexts().flatMap(([, context]) =>
      (context.component?.params?.data?._errors ?? []).filter(error => names.has(error.file)));
    result.compileErrors.push(...dispatchErrors, ...canvasContext.getFileDiagnostics());
    result.compileSuccess = result.compileErrors.length === 0;
    result.success = result.mergeSuccess && result.compileSuccess;
    return result;
  }

  private applyUpdates(pending: FileUpdate[], options?: any, skillTypeChanged = false) {
    const errors: Array<{ file: string; message: string; type: 'compile' }> = [];
    const names = new Set<string>();
    if (!pending.length) return { errors, names };
    try {
      this.applyFileUpdates(pending, options, errors, names);
      if ([...names].some(name => name.startsWith('src/'))) {
        extensionSkillRegistry.refreshDevelopmentSkill(files => {
          // 类型更新属于这次源码修改，沿用同一批文件事务的通知。
          skillTypeChanged = true;
          this.applyFileUpdates(files, { ...options, init: true }, errors, names);
        });
      }
    } finally {
      canvasContext.notifySourceFilesChange(names, skillTypeChanged);
      this.notifyEdited();
    }
    return { errors, names };
  }

  /** 先确定整批文件的最终归属，再对就绪组件进行编译。 */
  private applyFileUpdates(pending: FileUpdate[], options: any,
    errors: Array<{ file: string; message: string; type: 'compile' }>, names: Set<string>): void {
    for (const file of pending) names.add(file.fileName);
    const manifestChanges = pending.filter(file => isCanvasManifest(file.fileName));
    const before = manifestChanges.length ? canvasContext.snapshotManifests() : undefined;
    const connectionsBefore = manifestChanges.length ? canvasContext.snapshotConnections() : undefined;
    const deleted = new Map<string, SourceFile>();
    for (const file of pending) {
      const removed = this.persist(file);
      if (removed) deleted.set(file.fileName, removed);
    }
    let switched: string[] = [];
    if (before && connectionsBefore) {
      const written = manifestChanges.filter(file => file.type !== 'delete').map(file => file.fileName);
      canvasContext.normalizeManifestIds(before, written);
      switched = canvasContext.selectManifests(written);
      canvasContext.reconcileDeletedManifests(before);
      canvasContext.createManifestComponents(written);
      canvasContext.reconcileFileOwnership();
      try { canvasContext.reconcileConnectionEdits(connectionsBefore); }
      catch (error) {
        errors.push({ file: 'canvas.yaml', message: String(error), type: 'compile' });
      }
    }
    const refresh = new Set([...switched, ...this.getPendingRefreshCanvasIds()]);
    for (const file of pending) {
      const canvasId = canvasContext.getActiveComponentId(file.fileName);
      if (canvasId && refresh.has(canvasId)) continue;
      try {
        const persisted = canvasContext.getSourceFiles().find(item => item.fileName === file.fileName);
        this.dispatch(file.type !== 'delete' && persisted
          ? { ...file, content: decodeURIComponent(persisted.source) } : file, options, deleted.get(file.fileName));
      }
      catch (error) { errors.push({ file: file.fileName, message: String(error), type: 'compile' }); }
    }
    for (const id of refresh) {
      try {
        for (const file of this.refreshCanvas(id, options)) names.add(file.fileName);
      } catch (error) { errors.push({ file: id, message: String(error), type: 'compile' }); }
    }
  }

  private persist(file: FileUpdate): SourceFile | undefined {
    const files = canvasContext.getFileStorage(file.fileName);
    const index = files.findIndex(item => item.fileName === file.fileName);
    if (file.type === 'delete') {
      if (index !== -1) return files.splice(index, 1)[0];
    } else if (index === -1) {
      files.push({ fileName: file.fileName, source: encodeURIComponent(file.content ?? '') });
    } else {
      files[index].source = encodeURIComponent(file.content ?? '');
    }
  }

  private dispatch(file: FileUpdate, options?: any, deleted?: SourceFile): void {
    const canvasId = canvasContext.getActiveComponentId(file.fileName);
    if (!canvasId || canvasContext.getFileDiagnostics().some(error => canvasContext.getActiveComponentId(error.file) === canvasId)) return;
    const context = canvasContext.getComponentContext(canvasId);
    if (!context) {
      canvasContext.markPendingRefresh(canvasId);
      return;
    }
    if (!context.component) {
      canvasContext.markPendingRefresh(canvasId);
      return;
    }
    // Context.updateFile 删除时需要原文件的元数据来同步运行时和 graph 文档。
    if (deleted) {
      const files = context.getSourceFiles();
      files.push(deleted);
      try { context.updateFile(file, options); }
      finally {
        const index = files.indexOf(deleted);
        if (index !== -1) files.splice(index, 1);
      }
    } else context.updateFile(file, options);
  }

  private getPendingRefreshCanvasIds(): string[] {
    return canvasContext.getComponentContexts().flatMap(([id, context]) => {
      return context.component && canvasContext.takePendingRefresh(id) ? [id] : [];
    });
  }

  /** 目录切换时重编译完整新目录，包含在清单之前写入的文件。 */
  private refreshCanvas(canvasId: string, options?: any): SourceFile[] {
    const context = canvasContext.getComponentContext(canvasId);
    if (!context?.component) { canvasContext.markPendingRefresh(canvasId); return []; }
    const files = [...context.getSourceFiles()];
    const names = new Set(files.map(file => file.fileName));
    for (const fileSystem of context.getRuntimeFileSystems?.() ?? (context.fileSystem ? [context.fileSystem] : [])) {
      const manifest = files.find(file => file.fileName.endsWith('/canvas.yaml')
        && file.fileName.split('/').length === 2);
      if (manifest && !canvasContext.getSourceRoot(canvasId)) {
        const directory = manifest.fileName.slice(0, -'canvas.yaml'.length);
        const entry = fileSystem.params.entryFile;
        // 当前文件系统在 React 重挂载前仍可能被状态检查读取。
        fileSystem.params.entryFile = directory + entry.split('/').slice(1).join('/');
        fileSystem.error = null;
      }
      for (const path of Object.keys(fileSystem.filesMap)) {
        // 源码根目录节点由宿主生成虚拟入口，不能在批量刷新中删除。
        if (!names.has(path) && !(canvasContext.getSourceRoot(canvasId) && path === fileSystem.params.entryFile)) {
          fileSystem.delete(path);
        }
      }
    }
    context.component.params.data._errors = [];
    try {
      for (const file of files) context.updateFile({
        fileName: file.fileName, content: decodeURIComponent(file.source),
      }, options);
      context.refreshDesigner?.(context.component.params.id);
    } finally {
      canvasContext.notifyDirectoryChange(canvasId);
    }
    return files;
  }

  private notifyEdited(): void {
    (window as any)._mybricksOnEdit_?.();
  }

  updateFile(file: Parameters<Context['updateFile']>[0], options?: any): void {
    this.writeFiles([file], options);
  }

  updateSkillTypeFiles(files: FileUpdate[]): void {
    // 组件文件分发照常执行，整批清单只由项目文件路由通知保存。
    this.writeFiles(files, { init: true }, true);
  }

  private writeFiles(files: FileUpdate[], options?: any, skillTypeChanged = false): void {
    const normalized = files.map(file => ({ ...file, fileName: this.normalize(file.fileName) }));
    const { errors } = this.applyUpdates(normalized, options, skillTypeChanged);
    if (errors.length) throw new Error(errors.map(error => error.message).join('\n'));
  }
}
