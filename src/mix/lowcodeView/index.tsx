import React, { useState, useMemo, useCallback, useRef, useEffect } from "react";
import Editor, { HandlerType, Monaco, StandaloneCodeEditor } from "@mybricks/coder/dist/umd";
import type { LowcodeViewServices } from "./types";
export type { LowcodeViewServices, VersionServices } from "./types";
import ConsoleLogPanel from "./console";
import VersionPanel from "./version";
import DomainPanel from '../domain-audit/panel';
import { copy as domainCopy } from '../domain-audit/panel/index.i18n';
import { getDomainPanel, subscribeDomainPanels } from '../domain-audit';
import TaskPanel, { hasTasks } from "../../components/task-panel";
import * as lazyCss from "./index.lazy.less";
import { Events } from "../../utils";
import { useDarkMode } from "../../utils/hooks";
import TreeView from "./tree";
import { filesJsonToTree } from "./filesToTree";
import type { FileTreeNode } from "./filesToTree";
import { getLazyCss } from './utils/css';
import { registerLowcodeViewMonacoContext } from '../eslint/monaco-language-service';
import { undoRedoManager } from "../editors/undoRedo";
import { isVSCodeEnv } from "../vscode/isVSCodeEnv";
import { VSCODE_CODEEDITOR_ESLINT, VSCODE_CODEEDITOR_LOADER_CONFIG } from "../vscode/constants";
import JSZip from "jszip";
import commonLang from "../../helpers/i18n/common";
import { findTaskDocumentContent, findTaskDocumentFile } from '../tasks/notify';

const css = getLazyCss(lazyCss)
console.log('lowcodeView:', {
  css,
  lazyCss
})

const isVsCode = isVSCodeEnv()

const CODEEDITOR_ESLINT = isVsCode ? VSCODE_CODEEDITOR_ESLINT : undefined
const CODEEDITOR_LOADER_CONFIG = isVsCode ? VSCODE_CODEEDITOR_LOADER_CONFIG : undefined

export interface LowcodeViewProps {
  services: LowcodeViewServices;
  /** 挂载期间保持不变的实例标识。 */
  id: string;
  /** 在渲染期间读取宿主响应式数据，也可组合多个实例的文件。 */
  getFiles: () => LowcodeFile[];
  tasksEnabled?: boolean;
  versionsEnabled?: boolean;
  getTaskVersionIds?: () => Record<string, string> | undefined;
}

export const lowcodeViewEvents = new Events<{
  'viewCode': {fileName: string, codeLine?: [number, number]};
}>();

export type LowcodeFile = { fileName: string; source: string; compiled?: string };
type SelectFile = { path: string, source: string, fileName: string };
type ContextMenuState = {
  x: number;
  y: number;
  node: FileTreeNode;
} | null;
type PendingImport = {
  mode: "file" | "directory";
  node: FileTreeNode;
} | null;
type ImportedFile = { fileName: string; content: string };

const SUPPORT_IMPORT_EXTENSIONS = new Set([
  "tsx",
  "jsx",
  "ts",
  "js",
  "less",
  "json",
  "md",
  "yaml",
  "yml",
  "txt",
]);

function safeDecodeSource(source?: string): string {
  if (!source) return "";
  try {
    return decodeURIComponent(source);
  } catch {
    return source;
  }
}

function normalizeFilePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+/, "");
}

function joinFilePath(...parts: string[]): string {
  return normalizeFilePath(parts.filter(Boolean).join("/"));
}

function getDirName(fileName: string): string {
  const parts = normalizeFilePath(fileName).split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

function getBaseName(fileName: string): string {
  const parts = normalizeFilePath(fileName).split("/").filter(Boolean);
  return parts[parts.length - 1] ?? fileName;
}

function getImportBaseDir(node: FileTreeNode): string {
  return node.type === "directory" ? node.fileName : getDirName(node.fileName);
}

function isSupportedImportFile(fileName: string): boolean {
  const ext = getBaseName(fileName).split(".").pop()?.toLowerCase() ?? "";
  return SUPPORT_IMPORT_EXTENSIONS.has(ext);
}

function sanitizeUploadPath(path: string): string | null {
  const normalized = normalizeFilePath(path);
  const segments = normalized.split("/").filter(Boolean);
  if (!segments.length || segments.some(seg => seg === "." || seg === "..")) return null;
  return segments.join("/");
}

function readTextFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function downloadTextFile(fileName: string, content: string): void {
  downloadBlob(getBaseName(fileName), new Blob([content], { type: "text/plain;charset=utf-8" }));
}

async function downloadZip(
  folderName: string,
  files: Array<{ fileName: string; content: string }>,
  rootPath: string
): Promise<void> {
  const zip = new JSZip();
  const normalizedRoot = normalizeFilePath(rootPath).replace(/\/$/, "");

  files.forEach((file) => {
    const normalizedFileName = normalizeFilePath(file.fileName);
    const relativeName = normalizedRoot && normalizedFileName.startsWith(`${normalizedRoot}/`)
      ? normalizedFileName.slice(normalizedRoot.length + 1)
      : normalizedFileName;
    zip.file(relativeName, file.content);
  });

  const blob = await zip.generateAsync({ type: "blob" });
  downloadBlob(`${getBaseName(folderName) || "files"}.zip`, blob);
}

function getNodeFiles(node: FileTreeNode, files: LowcodeFile[]): LowcodeFile[] {
  if (node.type === "file") {
    return files.filter(file => file.fileName === node.fileName);
  }

  if (!node.fileName) {
    return files;
  }

  const prefix = `${normalizeFilePath(node.fileName).replace(/\/$/, "")}/`;
  return files.filter(file => normalizeFilePath(file.fileName).startsWith(prefix));
}

async function readDirectoryHandleFiles(directoryHandle: any): Promise<ImportedFile[]> {
  const importedFiles: ImportedFile[] = [];
  const rootName = sanitizeUploadPath(directoryHandle?.name ?? "") ?? "";

  async function walk(handle: any, prefix: string) {
    for await (const [name, entry] of handle.entries()) {
      const entryPath = joinFilePath(prefix, name);
      if (entry.kind === "directory") {
        await walk(entry, entryPath);
        continue;
      }
      if (entry.kind !== "file" || !isSupportedImportFile(entryPath)) {
        continue;
      }
      const file = await entry.getFile();
      importedFiles.push({
        fileName: entryPath,
        content: await readTextFile(file),
      });
    }
  }

  await walk(directoryHandle, rootName);
  return importedFiles;
}

// 从编辑器某一行的某列，提取相对路径引用（./xxx 或 ../xxx）
// 返回 { importPath, startColumn, endColumn } 或 null
const getRelativeImportAtPosition = ({
  column,
  lineContent
}) => {
  // [TODO] 判断不够健壮
  const relativePathRegex = /(?:from\s+|import\s+)["'](\.[^"']+)["']/;
  const match = relativePathRegex.exec(lineContent);
  if (!match) return null;

  const importPath = match[1];
  const pathStartIndex = lineContent.indexOf(importPath, match.index);
  const startColumn = pathStartIndex + 1;
  const endColumn = startColumn + importPath.length;

  // 如果提供了列，判断是否在路径范围内
  if (column !== undefined && (column < startColumn || column > endColumn)) {
    return null;
  }

  return { importPath, startColumn, endColumn };
};

function getTaskDocumentContent(files: LowcodeFile[]): string | null {
  const configured = ((window as any).__LINGCHUANG_CONFIG__?.configDirName ?? (window as any)._sandbox_?.config?.configDirName);
  return findTaskDocumentContent(files, {
    configDirName: configured,
    fallbackRoot: '.lingchuang',
  });
}

export function LowcodeView(params: LowcodeViewProps) {
  const { services } = params;
  const [modifiedContent, setModifiedContent] = useState<Record<string, string>>({});
  const [hasBranchHistory, setHasBranchHistory] = useState(() => undoRedoManager.hasBranchHistory());
  const [isVibing, setIsVibing] = useState(false);
  const componentId = params.id;
  const [, updateDomainPanel] = useState(0);
  useEffect(() => subscribeDomainPanels(() => updateDomainPanel(value => value + 1)), []);
  const domainPanel = componentId ? getDomainPanel(componentId) : undefined;

  const files = params.getFiles();
  const taskVersionIds = params.getTaskVersionIds?.();

  const [selectFile, setSelectFile] = useState<SelectFile | null>(null);
  const [treeExpandIds, setTreeExpandIds] = useState<string[]>([]);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const pendingImportRef = useRef<PendingImport>(null);

  // 订阅宿主提供的调试状态（强制刷新用的 tick）
  const [, setTick] = useState(0);
  const forceUpdate = useCallback(() => setTick(t => t + 1), []);

  useEffect(() => undoRedoManager.onBranchHistoryChange(setHasBranchHistory), []);
  useEffect(() => services.subscribeVibing(setIsVibing), [services, componentId]);

  // 辅助：从 files 中找到初始/回退选中的文件
  const findFallbackFile = useCallback((fileList: typeof files) => {
    const indexFile = fileList.find((f) => f.fileName === "index.tsx");
    return indexFile ?? fileList[0] ?? null;
  }, []);

  // 面板调试/日志状态属于全局，订阅不依赖组件 ID。
  useEffect(() => services.subscribeDebugState(forceUpdate), [services, forceUpdate]);

  // 按当前组件初始化选中文件。
  useEffect(() => {
    if (!componentId) return;
    const fallback = findFallbackFile(files);
    if (fallback) {
      setSelectFile({
        path: fallback.fileName,
        source: decodeURIComponent(fallback.source),
        fileName: fallback.fileName,
      });
    } else {
      setSelectFile(null);
    }
  }, [componentId, services]);

  // 用稳定的 key 字符串表示 files 快照，用于监听变化
  const filesKey = files.map((f) => `${f.fileName}:${f.source}`).join('|');
  const taskContent = useMemo(() => getTaskDocumentContent(files), [filesKey]);
  const overviewContent = useMemo(() => {
    const configured = (window as any).__LINGCHUANG_CONFIG__?.configDirName ?? (window as any)._sandbox_?.config?.configDirName;
    const taskFile = findTaskDocumentFile(files, { configDirName: configured, fallbackRoot: '.lingchuang' });
    if (!taskFile?.fileName) return null;
    const overviewPath = taskFile.fileName.replace(/TASKS\.md$/, 'overview.yaml').replace(/^\.\//, '');
    const overview = files.find(file => file.fileName.replace(/^\.\//, '') === overviewPath);
    return overview ? safeDecodeSource(overview.source) : null;
  }, [filesKey]);
  const pluginNames: string[] = (window as any)._sandbox_?.config?.pluginNames ?? [];
  const hasTaskPanel = params.tasksEnabled !== false && !!services.createTaskPanelHost && (pluginNames.includes('task-first') || pluginNames.includes('task-overview'))
    && (overviewContent !== null || hasTasks(taskContent));
  useEffect(() => {
    if (params.tasksEnabled !== false) services.setTasksContent(taskContent);
  }, [taskContent, services, params.tasksEnabled]);
  const hasAutoSelectedTaskRef = useRef(false);
  useEffect(() => {
    hasAutoSelectedTaskRef.current = false;
  }, [componentId, services]);
  const treeNodes = useMemo(() => filesJsonToTree(files), [filesKey]);
  const rootNode = useMemo<FileTreeNode>(() => ({
    type: "directory",
    name: componentId || "files",
    fileName: "",
    children: treeNodes,
  }), [componentId, treeNodes]);

  // 监听 files 变化：刷新当前选中文件内容 / 处理文件被删除的情况
  const prevFilesKeyRef = useRef<string>('');
  useEffect(() => {
    if (prevFilesKeyRef.current === filesKey) return;
    prevFilesKeyRef.current = filesKey;

    setSelectFile((prev) => {
      if (!prev) {
        // 没有选中文件时，尝试初始化
        const fallback = findFallbackFile(files);
        if (!fallback) return null;
        return { path: fallback.fileName, source: decodeURIComponent(fallback.source), fileName: fallback.fileName };
      }

      const current = files.find((f) => f.fileName === prev.fileName);
      if (current) {
        // 文件仍存在，刷新 source
        return { ...prev, source: decodeURIComponent(current.source) };
      }

      // 当前选中文件已被删除，回退选择
      const fallback = findFallbackFile(files);
      if (!fallback) return null;
      return { path: fallback.fileName, source: decodeURIComponent(fallback.source), fileName: fallback.fileName };
    });
  }, [filesKey]);

  const debugState = services.getDebugState();
  const isDebugging = debugState?.isDebugging ?? false;
  const hasVersionPanel = params.versionsEnabled !== false;
  const requestedBottomTab = debugState?.bottomTab ?? 'version';
  const bottomTab = !hasVersionPanel && requestedBottomTab === 'version' ? 'source' : requestedBottomTab;
  const consoleLogs = debugState?.logs ?? [];

  const setBottomTab = useCallback((tab: 'task' | 'source' | 'console' | 'version' | 'domain') => {
    services.setBottomTab(tab);
  }, [services]);

  useEffect(() => {
    if (!domainPanel && requestedBottomTab === 'domain') setBottomTab('version');
  }, [domainPanel, requestedBottomTab, setBottomTab]);

  useEffect(() => {
    if (!hasTaskPanel && requestedBottomTab === 'task') setBottomTab('version');
  }, [requestedBottomTab, hasTaskPanel, setBottomTab]);

  useEffect(() => {
    if (!hasTaskPanel || hasAutoSelectedTaskRef.current) return;
    hasAutoSelectedTaskRef.current = true;
    if (requestedBottomTab === 'version') setBottomTab('task');
  }, [requestedBottomTab, hasTaskPanel, setBottomTab]);

  const coderOptions = useMemo(() => {
    if (!selectFile) {
      return {}
    }
    const { fileName } = selectFile;
    const suffix = fileName.split('.').pop();

    if (!suffix) {
      return {}
    }

    const path = `file:///${componentId}/${fileName}`;

    if (['jsx', 'js', 'tsx', 'ts'].includes(suffix)) {
      return {
        path,
        language: 'typescript',
        encodeValue: false,
        minimap: { enabled: false },
        eslint: {
          parserOptions: { ecmaVersion: '2020', sourceType: 'module' }
        },
        babel: false,
        autoSave: false,
        preview: false,
        isTsx: true
      };
    } else if (suffix === 'md') {
      return {
        path,
        language: "markdown",
        minimap: { enabled: false },
      };
    } else {
      return {
        path,
        language: suffix
      }
    }
  }, [selectFile, componentId]);

  const code = useMemo(() => {
    if (!selectFile) {
      return ""
    }

    const { fileName } = selectFile;

    if (fileName in modifiedContent) {
      return modifiedContent[fileName]
    }

    return selectFile.source
  }, [selectFile, modifiedContent])

  const codeIns = useRef<HandlerType>(null);

  // 用 ref 保持 selectFile 和 files 的最新引用，避免 handleEditorMount 闭包过期
  const selectFileRef = useRef(selectFile);
  useEffect(() => { selectFileRef.current = selectFile; }, [selectFile]);
  const filesRef = useRef(files);
  useEffect(() => { filesRef.current = files; }, [files]);

  useEffect(() => {
    let decorationsCollection;
    let lastEditor;
    let timeOut;

    const off = lowcodeViewEvents.on('viewCode', async ({ fileName, codeLine }) => {
      // [TODO] 闪烁问题
      // 切到runtime代码
      // setSelectedFileName("runtime.jsx");
      setBottomTab('source');
      const file = filesRef.current.find(f => f.fileName === fileName)

      if (!file) {
        return
      }

      setSelectFile({
        path: file.fileName,
        source: decodeURIComponent(file.source),
        fileName: file.fileName,
      })

      // 计算父目录路径列表，展开目录并滚动到目标文件
      const segments = file.fileName.split('/').filter(Boolean);
      if (segments.length > 1) {
        const parentPaths: string[] = [];
        for (let i = 1; i < segments.length; i++) {
          parentPaths.push(segments.slice(0, i).join('/'));
        }
        setTreeExpandIds(prev => {
          const set = new Set(prev);
          parentPaths.forEach(p => set.add(p));
          return Array.from(set);
        });
      }

      clearTimeout(timeOut);

      // 等待编辑器就绪，且 model 已切换到目标文件
      // 必须同时满足两个条件，避免拿到旧 editor 或旧 model
      let editor = codeIns.current?.editor;
      let modelPath = editor?.getModel()?.uri.path ?? '';
      while (!editor || !modelPath.endsWith(fileName)) {
        await new Promise(res => setTimeout(res, 50))
        editor = codeIns.current?.editor
        modelPath = editor?.getModel()?.uri.path ?? ''
      }

      // editor 实例发生变化（key 导致重新挂载），重置 decorationsCollection
      if (editor !== lastEditor) {
        decorationsCollection = undefined;
        lastEditor = editor;
      }

      if (codeLine) {
        const [start, end] = codeLine;
        const currentDeltaDecoration = {
          range: {
            startLineNumber: start,
            startColumn: 1,
            endLineNumber: end,
            endColumn: 1,
          },
          options: {
            isWholeLine: true,
            className: 'highlighted-line',
            linesDecorationsClassName: 'highlighted-line-decoration',
          }
        }
        
        if (!decorationsCollection) {
          decorationsCollection = editor.createDecorationsCollection([currentDeltaDecoration]);
        } else {
          decorationsCollection.clear();
          decorationsCollection.append([currentDeltaDecoration])
        }

        editor.revealLineInCenter(start)
        editor.setPosition({ lineNumber: start, column: 1 })
      }
      editor.focus()

      timeOut = setTimeout(() => {
        decorationsCollection?.clear();
      }, 3000)
    }, true)

    return () => {
      off();
    }
  }, [componentId])

  const handleEditorChange = useCallback((value: string) => {
    if (!selectFile || undoRedoManager.hasBranchHistory() || isVibing) {
      return
    }
    setModifiedContent((prev) => ({
      ...prev,
      [selectFile.fileName]: value,
    }));
  }, [selectFile, isVibing]);

  const getFileContent = useCallback((file: LowcodeFile) => {
    if (file.fileName in modifiedContent) {
      return modifiedContent[file.fileName];
    }
    return safeDecodeSource(file.source);
  }, [modifiedContent]);

  const clearModifiedFiles = useCallback((fileNames: string[]) => {
    setModifiedContent((prev) => {
      const next = { ...prev };
      fileNames.forEach(fileName => delete next[fileName]);
      return next;
    });
  }, []);

  const handleDeleteNode = useCallback((node: FileTreeNode) => {
    if (undoRedoManager.hasBranchHistory()) return;

    const targetFiles = getNodeFiles(node, files);
    if (!targetFiles.length) return;
    const targetName = node.type === "directory" ? node.name : node.fileName;
    const confirmed = window.confirm(`确认删除 ${targetName} 吗？`);
    if (!confirmed) return;

    const previousFiles = targetFiles.map(file => ({
      fileName: file.fileName,
      content: getFileContent(file),
    }));
    const fileNames = previousFiles.map(file => file.fileName);

    clearModifiedFiles(fileNames);

    undoRedoManager.execute({
      execute() {
        fileNames.forEach(fileName => {
          services.updateFile({ fileName, type: "delete" });
        });
        services.saveManualVersion(fileNames);
      },
      undo() {
        previousFiles.forEach(({ fileName, content }) => {
          services.updateFile({ fileName, content, type: "update", updateSource: 'undo' });
        });
        services.saveManualVersion(fileNames);
      },
    });
  }, [clearModifiedFiles, files, getFileContent, services]);

  const applyImportedFiles = useCallback((node: FileTreeNode, importedFiles: ImportedFile[]) => {
    if (undoRedoManager.hasBranchHistory()) return;

    if (!importedFiles.length) return;

    const baseDir = getImportBaseDir(node);
    const nextFiles = importedFiles
      .map(file => ({
        fileName: joinFilePath(baseDir, file.fileName),
        content: file.content,
      }))
      .filter(file => file.fileName);

    if (!nextFiles.length) return;

    const filesMap = files.reduce((acc, file) => {
      acc[file.fileName] = file;
      return acc;
    }, {} as Record<string, LowcodeFile>);
    const previousFiles = nextFiles.map(file => {
      const previous = filesMap[file.fileName];
      return previous ? {
        fileName: file.fileName,
        content: getFileContent(previous),
        existed: true,
      } : {
        fileName: file.fileName,
        content: "",
        existed: false,
      };
    });
    const fileNames = nextFiles.map(file => file.fileName);

    clearModifiedFiles(fileNames);

    undoRedoManager.execute({
      execute() {
        nextFiles.forEach(({ fileName, content }) => {
          services.updateFile({ fileName, content, type: "update" });
        });
        services.saveManualVersion(fileNames);
      },
      undo() {
        previousFiles.forEach(({ fileName, content, existed }) => {
          if (existed) {
            services.updateFile({ fileName, content, type: "update", updateSource: 'undo' });
          } else {
            services.updateFile({ fileName, type: "delete", updateSource: 'undo' });
          }
        });
        services.saveManualVersion(fileNames);
      },
    });

    const firstFile = nextFiles[0];
    setTreeExpandIds(prev => {
      const next = new Set(prev);
      fileNames.forEach(fileName => {
        const segments = fileName.split("/").filter(Boolean);
        for (let i = 1; i < segments.length; i++) {
          next.add(segments.slice(0, i).join("/"));
        }
      });
      return Array.from(next);
    });
    setSelectFile({
      path: firstFile.fileName,
      source: firstFile.content,
      fileName: firstFile.fileName,
    });
  }, [clearModifiedFiles, files, getFileContent, services]);

  const openImportPicker = useCallback((node: FileTreeNode, mode: "file" | "directory") => {
    if (undoRedoManager.hasBranchHistory()) return;

    pendingImportRef.current = { node, mode };
    const input = mode === "directory" ? folderInputRef.current : fileInputRef.current;
    if (!input) return;
    input.value = "";
    input.click();
  }, []);

  const handleImportNode = useCallback(async (node: FileTreeNode) => {
    const showDirectoryPicker = (window as any).showDirectoryPicker;
    if (typeof showDirectoryPicker === "function") {
      try {
        const directoryHandle = await showDirectoryPicker({ mode: "read" });
        applyImportedFiles(node, await readDirectoryHandleFiles(directoryHandle));
        return;
      } catch (error: any) {
        if (error?.name === "AbortError") return;
      }
    }
    openImportPicker(node, "file");
  }, [applyImportedFiles, openImportPicker]);

  const handleImportInputChange = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const pending = pendingImportRef.current;
    pendingImportRef.current = null;
    const inputFiles = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!pending || inputFiles.length === 0) return;

    const importedFiles: ImportedFile[] = [];

    for (const file of inputFiles) {
      const rawPath = pending.mode === "directory"
        ? ((file as any).webkitRelativePath || file.name)
        : file.name;
      const sanitizedPath = sanitizeUploadPath(rawPath);
      if (!sanitizedPath || !isSupportedImportFile(sanitizedPath)) {
        continue;
      }
      importedFiles.push({
        fileName: sanitizedPath,
        content: await readTextFile(file),
      });
    }

    applyImportedFiles(pending.node, importedFiles);
  }, [applyImportedFiles]);

  const handleExportNode = useCallback(async (node: FileTreeNode) => {
    const targetFiles = getNodeFiles(node, files);
    if (!targetFiles.length) return;

    if (node.type === "file") {
      const file = targetFiles[0];
      downloadTextFile(file.fileName, getFileContent(file));
      return;
    }

    await downloadZip(
      node.name,
      targetFiles.map(file => ({
        fileName: file.fileName,
        content: getFileContent(file),
      })),
      node.fileName
    );
  }, [files, getFileContent]);

  const handleContextMenu = useCallback((event: React.MouseEvent, node: FileTreeNode) => {
    event.preventDefault();
    event.stopPropagation();
    if (undoRedoManager.hasBranchHistory()) return;

    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      node,
    });
  }, []);

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  useEffect(() => {
    if (!contextMenu) return;

    const close = () => setContextMenu(null);
    document.addEventListener("pointerdown", close);
    document.addEventListener("contextmenu", close);
    window.addEventListener("scroll", close, true);

    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("contextmenu", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [contextMenu]);

  const saveManualFiles = async (files: Array<{ path: string; content: string }>) => {

    if (!services.canGetAgentSandbox()) throw new Error('Agent sandbox is unavailable')
    const sandbox = await services.getAgentSandbox()
    await sandbox.files.writeFiles(files)
    services.saveVisualEditVersion(files.map((file) => file.path), 'manual')
  }

  // 保存所有有未保存修改的文件
  const handleSaveAll = useCallback(async () => {
    if (undoRedoManager.hasBranchHistory()) return;

    const dirtyFileNames = Object.keys(modifiedContent);
    if (dirtyFileNames.length === 0) return;

    const filesMap = files.reduce((acc, f) => { acc[f.fileName] = f; return acc; }, {} as Record<string, typeof files[0]>);

    // 快照当前所有未保存内容，避免异步过程中被覆盖
    const snapshot = { ...modifiedContent };

    const currentFiles: Array<{ fileName: string; content: string }> = []
    const previousFiles: Array<{ fileName: string; content: string }> = []

    if (dirtyFileNames.some((fileName) => !filesMap[fileName])) {
      return
    }

    dirtyFileNames.forEach((fileName) => {
      currentFiles.push({
        fileName,
        content: snapshot[fileName]
      })

      previousFiles.push({
        fileName,
        content: safeDecodeSource(filesMap[fileName].source)
      })
    });

    const save = (next: typeof currentFiles) => saveManualFiles(next.map((file) => ({
      path: file.fileName,
      content: file.content,
    })))
    const onError = (error: unknown) => {
      console.error('[source-view] file operation failed', error)
    }
    try {
      await save(currentFiles)
      undoRedoManager.record({
        execute() {
          void save(currentFiles).catch(onError)
        },
        undo() {
          void save(previousFiles).catch(onError)
        },
      })
      setModifiedContent((prev) => {
        const next = { ...prev }
        dirtyFileNames.forEach((name) => {
          if (next[name] === snapshot[name]) delete next[name]
        })
        return next
      })
    } catch (error) {
      onError(error)
    }
  }, [modifiedContent, services, files]);

  // 当存在任意未保存文件时，保存按钮可用
  const hasUnsavedChanges = Object.keys(modifiedContent).length > 0;

  const editorOptions = useMemo(() => ({
    fontSize: 12,
    readOnly: hasBranchHistory || isVibing,
    readOnlyMessage: {
      value: isVibing
        ? "AI 正在生成代码，请稍后再编辑。"
        : "当前存在未提交的可视化编辑，请先提交或取消后再编辑代码。",
    },
    scrollbar: {
      horizontal: "auto",
      vertical: "auto",
      verticalScrollbarSize: 10,
      horizontalScrollbarSize: 10
    }
  }), [hasBranchHistory, isVibing]);

  const mountRef = useRef<any>(null)
  // 保存各文件的滚动位置，key 为 fileName
  const scrollPositionsRef = useRef<Record<string, { scrollTop: number; scrollLeft: number }>>({});

  // 从 model URI 中提取 fileName（如 file:///componentId/path/to/file.tsx → path/to/file.tsx）
  const getFileNameFromModel = (editor: StandaloneCodeEditor): string | null => {
    const uri = editor.getModel()?.uri;
    if (!uri) return null;
    // uri.path 形如 /componentId/fileName，去掉开头的 /componentId/
    const parts = uri.path.split('/');
    // 去掉第一个空串和 componentId
    return parts.slice(2).join('/') || null;
  };

  // 用 ref 保持 handleSaveAll 的最新引用，避免 addCommand 闭包过期
  const handleSaveRef = useRef(handleSaveAll);
  useEffect(() => {
    handleSaveRef.current = handleSaveAll;
  }, [handleSaveAll]);

  const handleEditorMount = (editor: StandaloneCodeEditor, monaco: Monaco) => {
    if (componentId) {
      registerLowcodeViewMonacoContext({
        componentId,
        monaco,
        editor,
        files,
      });
    }

    if (mountRef.current) {
      mountRef.current();
      mountRef.current = null;
    }

    // 监听 Ctrl+S / Cmd+S，触发保存操作
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      handleSaveRef.current();
    });
    // 在 macOS 上额外监听 Control+S（与 Cmd+S 区别）
    editor.addCommand(monaco.KeyMod.WinCtrl | monaco.KeyCode.KeyS, () => {
      handleSaveRef.current();
    });
    const decorationsCollection = editor.createDecorationsCollection([]);
    let relativePath = "";

    const onMouseMove = editor.onMouseMove(({ event, target }) => {
      if (!event.metaKey) {
        decorationsCollection.clear()
        relativePath = ""
        return
      }

      const position = target?.position;
      if (!position) return;

      const currentModel = editor.getModel();
      if (!currentModel) return;
      const result = getRelativeImportAtPosition({ column: position.column, lineContent: currentModel.getLineContent(position.lineNumber)});
      if (!result) {
        decorationsCollection.clear();
        relativePath = "";
        return;
      }

      const { importPath, startColumn, endColumn } = result;
      relativePath = importPath;

      decorationsCollection.set([{
        range: new monaco.Range(position.lineNumber, startColumn, position.lineNumber, endColumn),
        options: {
          inlineClassName: 'import-path-link',
        }
      }]);
    });

    const onMouseDown = editor.onMouseDown(({ event, target }) => {
      if (!event.metaKey) {
        decorationsCollection.clear();
        relativePath = ""
        return
      }

      const position = target?.position;
      const currentModel = editor.getModel();
      // 点击时如果 move 没有设置 relativePath，则重新计算
      if (!relativePath && position && currentModel) {
        const result = getRelativeImportAtPosition({ column: position.column, lineContent: currentModel.getLineContent(position.lineNumber)});
        if (result) {
          relativePath = result.importPath;
        }
      }

      const currentSelectFile = selectFileRef.current;
      if (!currentSelectFile) return;
      const { fileName } = currentSelectFile;

      let currentPath = fileName.split('/');
      currentPath = currentPath.slice(0, currentPath.length - 1)
      const targetPath = relativePath.split('/');

      targetPath.forEach((path) => {
        if (path === ".") {
        } else if (path === "..") {
          currentPath.pop();
        } else {
          currentPath.push(path)
        }
      })

      const selectFileName = currentPath.join('/')
      const currentFiles = filesRef.current;
      const filesMap = currentFiles.reduce((pre, cur) => {
        pre[cur.fileName] = cur
        return pre;
      }, {} as Record<string, typeof currentFiles[0]>)

      const extensions = ['jsx', 'js', 'tsx', 'ts'];
      const candidates = [
        selectFileName,
        ...extensions.map(ext => `${selectFileName}.${ext}`),
        ...extensions.map(ext => `${selectFileName}/index.${ext}`)
      ];
      const resolvedFileName = candidates.find(candidate => filesMap[candidate]) || selectFileName;
      const file = filesMap[resolvedFileName];

      if (file) {
        lowcodeViewEvents.emit('viewCode', {
          fileName: resolvedFileName,
        })
      }
    })

    const onCopy = (e: ClipboardEvent) => {
      const codeContent = e.clipboardData?.getData('text/plain')
      const workspace = services.getWorkspace()
      workspace?.onCodeEditorCopy?.({ filename: selectFileRef.current?.fileName, code: codeContent })
    }

    editor.getDomNode()?.addEventListener('copy', onCopy)

    // 实时保存当前文件的滚动位置
    const onScroll = editor.onDidScrollChange(() => {
      const fileName = getFileNameFromModel(editor);
      if (fileName) {
        scrollPositionsRef.current[fileName] = {
          scrollTop: editor.getScrollTop(),
          scrollLeft: editor.getScrollLeft(),
        };
      }
    });

    // model 切换完成后恢复对应文件的滚动位置（时机最准确）
    const onModelChange = editor.onDidChangeModel(() => {
      const fileName = getFileNameFromModel(editor);
      if (!fileName) return;
      const saved = scrollPositionsRef.current[fileName];
      if (saved) {
        editor.setScrollTop(saved.scrollTop);
        editor.setScrollLeft(saved.scrollLeft);
      } else {
        editor.setScrollTop(0);
        editor.setScrollLeft(0);
      }
    });

    mountRef.current = () => {
      onMouseMove.dispose()
      onMouseDown.dispose()
      onScroll.dispose()
      onModelChange.dispose()
      editor.getDomNode()?.removeEventListener('copy', onCopy)
    }
  }

  const isDark = useDarkMode();
  const editorTheme = isDark ? 'vs-dark' : 'light';

  return (
    <div className={css['lowcode-view-container']} onClick={closeContextMenu}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className={css['file-operation-input']}
        onChange={handleImportInputChange}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className={css['file-operation-input']}
        onChange={handleImportInputChange}
        {...({ webkitdirectory: "", directory: "" } as any)}
      />
      <div className={css['lowcode-view-toolbar']}>
        <div className={css['lowcode-view-toolbar-tabs']}>
          <div className={css['lowcode-view-toolbar-left']}>
            {isDebugging && (
              <div
                className={`${css['lowcode-view-toolbar-tab']} ${bottomTab === 'console' ? css['lowcode-view-toolbar-tab-active'] : ''}`}
                onClick={() => setBottomTab('console')}
              >
                {commonLang.console}{consoleLogs.length > 0 ? ` (${consoleLogs.length})` : ''}
              </div>
            )}
            {hasTaskPanel && (
              <div
                className={`${css['lowcode-view-toolbar-tab']} ${bottomTab === 'task' ? css['lowcode-view-toolbar-tab-active'] : ''}`}
                onClick={() => setBottomTab('task')}
              >
                {commonLang.tasks}
              </div>
            )}
            {domainPanel && (
              <div className={`${css['lowcode-view-toolbar-tab']} ${bottomTab === 'domain' ? css['lowcode-view-toolbar-tab-active'] : ''}`} onClick={() => setBottomTab('domain')}>
                {domainCopy.tab()}
              </div>
            )}
            {hasVersionPanel && (
              <div
                className={`${css['lowcode-view-toolbar-tab']} ${bottomTab === 'version' ? css['lowcode-view-toolbar-tab-active'] : ''}`}
                onClick={() => setBottomTab('version')}
              >
                {commonLang.version}
              </div>
            )}
            <div
              className={`${css['lowcode-view-toolbar-tab']} ${bottomTab === 'source' ? css['lowcode-view-toolbar-tab-active'] : ''}`}
              onClick={() => setBottomTab('source')}
            >
              {commonLang.sourceCode}
            </div>
          </div>
        </div>
        {bottomTab === 'source' ? (
          <button
            type="button"
            className={`${css['lowcode-view-toolbar-button']} ${hasUnsavedChanges && !hasBranchHistory ? css['lowcode-view-toolbar-button-nosave'] : css['lowcode-view-toolbar-button-disabled']}`}
            onClick={handleSaveAll}
            disabled={!hasUnsavedChanges || hasBranchHistory}
          >
            {commonLang.save}
          </button>
        ): null}
        {bottomTab === 'console' ? (
          <button
            type="button"
            className={`${css['lowcode-view-toolbar-button']}`}
            onClick={() => {
              services.clearLogs();
            }}
          >
            {commonLang.clear}
          </button>
        ): null}
      </div>
      {/* source 面板：用 display 控制显隐，避免销毁 Editor */}
      <div className={css['lowcode-view']} style={{ display: bottomTab === 'source' ? 'flex' : 'none' }}>
        <>
          <div
            className={css['file-list']}
            onContextMenu={(event) => {
              if (event.target === event.currentTarget) {
                handleContextMenu(event, rootNode);
              }
            }}
          >
            {files.length === 0 ? (
              <div
                className={css['file-list-empty']}
                onContextMenu={(event) => handleContextMenu(event, rootNode)}
              >
                暂无代码文件
              </div>
            ) : (
              <TreeView
                defaultCurrent={selectFile?.fileName ?? "index.tsx"}
                expandIds={treeExpandIds}
                isDark={isDark}
              >
                <FilesTree
                  nodes={treeNodes}
                  onSelect={(file) => {
                    setSelectFile(file)
                  }}
                  onContextMenu={handleContextMenu}
                />
              </TreeView>
            )}
          </div>
          <>
            {files.length === 0 && <div className={css['code-empty']}>暂无代码文件</div>}
            {/* 提前加载eslint */}
            <div className={css['code-container']} style={{ display: files.length > 0 ? 'flex' : 'none'}}>
              <Editor
                ref={codeIns}
                value={code}
                {...coderOptions}
                theme={editorTheme}
                wrapperClassName={css['coder']}
                loaderConfig={CODEEDITOR_LOADER_CONFIG}
                eslint={CODEEDITOR_ESLINT}
                {...services.getWorkspace()?.coder}
                options={{
                  ...services.getWorkspace()?.coder?.options,
                  ...editorOptions,
                }}
                onChange={handleEditorChange}
                onMount={handleEditorMount}
              />
            </div>
          </>
        </>
      </div>
      {/* console 面板：用 display 控制显隐，保持 console-feed 状态 */}
      {isDebugging && (
        <div className={css['lowcode-view']} style={{ display: bottomTab === 'console' ? 'flex' : 'none' }}>
          <ConsoleLogPanel
            logs={consoleLogs}
            sendToAgent={services.sendToAgent}
          />
        </div>
      )}
      {hasTaskPanel && (
        <div className={css['lowcode-view']} style={{ display: bottomTab === 'task' ? 'flex' : 'none' }}>
          {/* 开启任务操作入口，由任务面板按是否存在版本映射选择回退或 AI 删除。 */}
          <TaskPanel
            content={taskContent}
            overviewContent={overviewContent}
            isVibing={hasBranchHistory || isVibing}
            allowDelete
            canRevert={(task) => Boolean(
              task.id && taskVersionIds?.[task.id]
            )}
            onRevert={(task) => {
              const latestVersion = services.getVersion()?.list[0];
              if (undoRedoManager.hasBranchHistory() || isVibing || !latestVersion) return true;

              const versionId = task.id ? taskVersionIds?.[task.id] : undefined;
              if (!versionId) return false;

              const rollback = services.rollback;
              if (!rollback) return false;

              undoRedoManager.execute({
                execute() {
                  rollback(versionId);
                },
                async undo() {
                  rollback(latestVersion.id);
                },
              });
              return true;
            }}
            host={services.createTaskPanelHost!(async (file, previousFile) => {

              if (!componentId || !services.canGetAgentSandbox()) return
              let pending: Promise<void> | undefined
              undoRedoManager.execute({
                execute() {
                  pending = saveManualFiles([file])
                  void pending.catch((error) => console.error('[task-panel] file operation failed', error))
                },
                undo() {
                  void saveManualFiles([previousFile]).catch((error) => console.error('[task-panel] file operation failed', error))
                },
              });
              await pending
            })}
          />
        </div>
      )}
      {domainPanel && bottomTab === 'domain' && (
        <div className={css['lowcode-view']}>
          <DomainPanel content={safeDecodeSource(files.find(file => file.fileName.replace(/^\.\//, '') === domainPanel.documentPath)?.source)} />
        </div>
      )}
      {/* 版本面板保持挂载，以初始化共享版本列表。 */}
      <div className={css['lowcode-view']} style={{ display: bottomTab === 'version' ? 'flex' : 'none' }}>
        <VersionPanel services={services} render={bottomTab === 'version'} />
      </div>
      {contextMenu && !hasBranchHistory ? (
        <div
          className={css['file-context-menu']}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <button
            type="button"
            className={css['file-context-menu-item']}
            disabled={hasBranchHistory}
            onClick={() => {
              handleDeleteNode(contextMenu.node);
              closeContextMenu();
            }}
            style={{ display: contextMenu.node.fileName ? undefined : "none" }}
          >
            {commonLang.delete}
          </button>
          <button
            type="button"
            className={css['file-context-menu-item']}
            onClick={() => {
              handleExportNode(contextMenu.node);
              closeContextMenu();
            }}
          >
            {commonLang.export}
          </button>
          <button
            type="button"
            className={css['file-context-menu-item']}
            disabled={hasBranchHistory}
            onClick={() => {
              handleImportNode(contextMenu.node);
              closeContextMenu();
            }}
          >
            {commonLang.import}
          </button>
        </div>
      ) : null}
    </div>
  )
}

export default function LowcodeViewContainer(params: LowcodeViewProps) {
  const { services } = params;
  const [ready, setReady] = useState(!services.subscribeReady);
  useEffect(() => {
    setReady(!services.subscribeReady);
    return services.subscribeReady?.(() => setReady(true));
  }, [services]);
  return ready ? <LowcodeView {...params} /> : null;
}

const FileIcon = <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z"/></svg>;

const FilesTree = ({
  nodes,
  onSelect,
  onContextMenu
}: {
  nodes: FileTreeNode[];
  onSelect: (params: SelectFile) => void;
  onContextMenu: (event: React.MouseEvent, node: FileTreeNode) => void;
}) => {
  return (
    <>
      {nodes.map((node) => {
        const isFile = node.type === "file";
        return (
          <TreeView.Item
            key={node.fileName}
            id={node.fileName}
            onContextMenu={(event) => onContextMenu(event, node)}
            onSelect={isFile ? () => {
              onSelect({
                path: node.name,
                source: safeDecodeSource((node as any).source),
                fileName: (node as any).fileName,
              });
            } : undefined}
            leadingVisual={isFile ? FileIcon : <TreeView.DirectoryIcon />}
            contentText={node.name}
            hasSubTree={!isFile}
          >
            {isFile ? null : (
              <TreeView.SubTree>
                <FilesTree nodes={(node as any).children} onSelect={onSelect} onContextMenu={onContextMenu} />
              </TreeView.SubTree>
            )}
          </TreeView.Item>
        );
      })}
    </>
  );
}
