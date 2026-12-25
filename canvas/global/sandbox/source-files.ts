import type { Context } from '../../../src/mix/context/next';
import { updateComponentFiles } from '../../../src/mix/agent/vibeCoding/tools/utils/files';
import canvasContext from '../canvasContext';

type File = Parameters<Context['updateSourceFiles']>[0][number];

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
    const before = canvasContext.snapshotManifests();
    for (const file of pending) this.persist(file);
    const switched = canvasContext.selectManifests(pending.filter(file => file.type !== 'delete').map(file => file.fileName));
    canvasContext.reconcileDeletedManifests(before);
    if (pending.length) canvasContext.createManifestComponents(pending.map(file => file.fileName));
    const dispatchErrors: typeof result.compileErrors = [];
    for (const file of pending) {
      try { this.dispatch(file, options); }
      catch (error) { dispatchErrors.push({ file: file.fileName, message: String(error), type: 'compile' }); }
    }
    for (const id of switched) {
      try { this.refreshCanvas(id, options); }
      catch (error) { dispatchErrors.push({ file: id, message: String(error), type: 'compile' }); }
    }
    if (pending.length) this.notifyEdited();
    const names = new Set(pending.map(file => file.fileName));
    result.compileErrors = canvasContext.getComponentContexts().flatMap(([, context]) =>
      (context.component?.params?.data?._errors ?? []).filter(error => names.has(error.file)));
    result.compileErrors.push(...dispatchErrors, ...canvasContext.getFileDiagnostics());
    result.compileSuccess = result.compileErrors.length === 0;
    result.success = result.mergeSuccess && result.compileSuccess;
    return result;
  }

  private persist(file: Parameters<Context['updateFile']>[0]): void {
    const files = this.getSourceFiles();
    const index = files.findIndex(item => item.fileName === file.fileName);
    if (file.type === 'delete') {
      if (index !== -1) files.splice(index, 1);
    } else if (index === -1) {
      files.push({ fileName: file.fileName, source: encodeURIComponent(file.content ?? '') });
    } else {
      files[index].source = encodeURIComponent(file.content ?? '');
    }
  }

  private dispatch(file: Parameters<Context['updateFile']>[0], options?: any): void {
    if (!canvasContext.isActiveFile(file.fileName)) return;
    const canvasId = canvasContext.getCanvasId(file.fileName);
    if (!canvasId || canvasContext.getFileDiagnostics().some(error => canvasContext.isActiveFile(error.file)
      && canvasContext.getCanvasId(error.file) === canvasId)) return;
    let context: Context;
    try { context = canvasContext.getComponentContextByCanvasId(canvasId); }
    catch { return; } // 文件保存不依赖宿主组件的初始化时序。
    if (context.component) context.updateFile(file, options);
  }

  /** 目录切换时重编译完整新目录，包含在清单之前写入的文件。 */
  private refreshCanvas(canvasId: string, options?: any): void {
    let context: Context;
    try { context = canvasContext.getComponentContextByCanvasId(canvasId); }
    catch { return; }
    if (!context.component) return;
    const files = [...context.getSourceFiles()];
    const names = new Set(files.map(file => file.fileName));
    for (const fileSystem of context.getRuntimeFileSystems?.() ?? (context.fileSystem ? [context.fileSystem] : [])) {
      const manifest = files.find(file => file.fileName.endsWith('/canvas.yaml')
        && file.fileName.split('/').length === 2);
      if (manifest) {
        const directory = manifest.fileName.slice(0, -'canvas.yaml'.length);
        const entry = fileSystem.params.entryFile;
        // 当前文件系统在 React 重挂载前仍可能被状态检查读取。
        fileSystem.params.entryFile = directory + entry.split('/').slice(1).join('/');
        fileSystem.error = null;
      }
      for (const path of Object.keys(fileSystem.filesMap)) {
        if (!names.has(path)) fileSystem.delete(path);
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
  }

  private notifyEdited(): void {
    if (typeof window !== 'undefined') (window as any)._mybricksOnEdit_?.();
  }

  updateFile(file: Parameters<Context['updateFile']>[0], options?: any): void {
    const normalized = { ...file, fileName: this.normalize(file.fileName) };
    const before = canvasContext.snapshotManifests();
    this.persist(normalized);
    const switched = canvasContext.selectManifests(normalized.type === 'delete' ? [] : [normalized.fileName]);
    canvasContext.reconcileDeletedManifests(before);
    canvasContext.createManifestComponents([normalized.fileName]);
    try {
      this.dispatch(normalized, options);
      for (const id of switched) this.refreshCanvas(id, options);
    }
    finally { this.notifyEdited(); }
  }
}
