import YAML from 'yaml';
import type { Context } from '../../../src/mix/context/next';
import canvasContext from '../canvasContext';

type File = Parameters<Context['updateSourceFiles']>[0][number];

/** 保存 workspace 的画布清单；组件内的源码始终使用相对路径。 */
export class CanvasSourceFiles {
  private get manifests(): Map<string, { id: string; content: string }> {
    return new Map(Object.entries(canvasContext.getSourceManifests()));
  }

  private normalize(path: string): string {
    if (typeof path !== 'string') throw new Error('文件路径不能为空。');
    const parts = path.replace(/\\/g, '/').replace(/^\.\//, '').split('/');
    if (parts.some(part => !part || part === '.' || part === '..')) {
      throw new Error(`无效的画布文件路径：${path}`);
    }
    return parts.join('/');
  }

  private resolve(path: string, manifests = this.manifests) {
    let directory = path.slice(0, path.lastIndexOf('/'));
    while (directory) {
      const manifest = manifests.get(`${directory}/canvas.yaml`);
      if (manifest) return {
        context: canvasContext.getComponentContextByCanvasId(manifest.id),
        fileName: path.slice(directory.length + 1),
      };
      const index = directory.lastIndexOf('/');
      directory = index < 0 ? '' : directory.slice(0, index);
    }
    throw new Error(`文件 ${path} 找不到所属目录的 canvas.yaml。`);
  }

  getSourceFiles(): ReturnType<Context['getSourceFiles']> {
    return canvasContext.getSourceFiles();
  }

  updateSourceFiles(files: File[], options?: any): ReturnType<Context['updateSourceFiles']> {
    const normalized = files.map(file => ({ ...file, fileName: this.normalize(file.fileName) }));
    const next = new Map(this.manifests);
    // 清单先于源码解析，允许 sandbox 以任意顺序提交同一批文件。
    for (const file of normalized) {
      if (!file.fileName.endsWith('/canvas.yaml')) continue;
      if (file.language === 'delete') continue;
      if (file.language !== 'write') throw new Error('canvas.yaml 仅支持完整写入。');
      const manifest = YAML.parse(file.content);
      if (typeof manifest?.id !== 'string' || !/^u_[a-zA-Z0-9]{5}$/.test(manifest.id)) {
        throw new Error(`文件 ${file.fileName} 缺少有效的画布 ID。`);
      }
      canvasContext.getComponentContextByCanvasId(manifest.id);
      next.set(file.fileName, { id: manifest.id, content: file.content });
    }
    const groups = new Map<Context, File[]>();
    for (const file of normalized) {
      if (file.fileName.endsWith('/canvas.yaml')) continue;
      const { context, fileName } = this.resolve(file.fileName, next);
      const group = groups.get(context) ?? [];
      group.push({ ...file, fileName });
      groups.set(context, group);
    }
    const results = [...groups].map(([context, group]) => context.updateSourceFiles(group, options));
    if (results.every(result => result.mergeSuccess)) {
      for (const file of normalized) {
        if (file.fileName.endsWith('/canvas.yaml') && file.language === 'delete') next.delete(file.fileName);
      }
      canvasContext.setSourceManifests(Object.fromEntries(next));
    }
    return {
      comId: '',
      fileResults: results.flatMap(result => result.fileResults),
      mergeSuccess: results.every(result => result.mergeSuccess),
      compileErrors: results.flatMap(result => result.compileErrors),
      compileSuccess: results.every(result => result.compileSuccess),
      success: results.every(result => result.success),
      updateFile: normalized.length > 0,
    };
  }

  updateFile(file: Parameters<Context['updateFile']>[0], options?: any): void {
    const path = this.normalize(file.fileName);
    if (path.endsWith('/canvas.yaml')) {
      this.updateSourceFiles([{ fileName: path, content: file.content ?? '', language: file.type === 'delete' ? 'delete' : 'write' }], options);
      return;
    }
    const { context, fileName } = this.resolve(path);
    context.updateFile({ ...file, fileName }, options);
  }
}
