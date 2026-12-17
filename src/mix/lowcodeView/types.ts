import type { createEditorTasksAdapter } from '../editors/createTasksHost';

/** Host capabilities required by the low-code panels. No application singleton is used. */
export interface VersionRecord {
  id: string;
  turnId?: string;
  label: string;
  type: 'ai' | 'manual' | 'rollback' | 'init';
  createdAt: number;
  summary?: string;
}

export interface LogMessage {
  method: 'log' | 'info' | 'warn' | 'error';
  data: any[];
  timestamp: string;
  id: string;
  meta?: { bindings?: Record<string, any> };
  _?: any;
}

export type Subscribe<T> = (listener: (value: T) => void) => () => void;
export interface VersionServices {
  // Getters allow services to become available after the panel mounts.
  getHistory: () => { listVersions: (params: { pageSize: number; pageNum: number }) => Promise<{ total: number; list: VersionRecord[] }> } | undefined;
  getVersion: () => { list: VersionRecord[]; total: number } | undefined;
  subscribeVersions: Subscribe<VersionRecord>;
  subscribeVibing: Subscribe<boolean>;
  rollback: (id: string) => any;
}

export type BottomTab = 'task' | 'source' | 'console' | 'version' | 'domain';
export interface LowcodeViewState {
  isDebugging: boolean;
  bottomTab: BottomTab;
  bottomTabBeforeDebug: BottomTab;
  logs: LogMessage[];
  logIdCounter: number;
}

export interface LowcodeViewSandbox {
  files: {
    writeFiles: (files: Array<{ path: string; content: string }>) => Promise<unknown>;
  };
}

export interface LowcodeViewServices extends VersionServices {
  canGetAgentSandbox: () => boolean;
  getAgentSandbox: () => LowcodeViewSandbox | Promise<LowcodeViewSandbox>;
  sendToAgent: (params: Record<string, any>, options?: Record<string, any>) => any;
  createTaskPanelHost?: ReturnType<typeof createEditorTasksAdapter>['createMyBricksHost'];
  subscribeReady?: Subscribe<void>;
  subscribeDebugState: Subscribe<void>;
  getDebugState: () => { isDebugging: boolean; bottomTab: BottomTab; logs: LogMessage[] };
  setBottomTab: (tab: BottomTab) => void;
  setTasksContent: (content: string | null) => void;
  clearLogs: () => void;
  updateFile: (update: { fileName: string; content?: string; type: 'update' | 'delete'; updateSource?: 'undo' }) => void;
  saveManualVersion: (files: string[]) => any;
  saveVisualEditVersion: (files: string[], type: 'manual') => any;
  getWorkspace: () => { coder?: Record<string, any>; onCodeEditorCopy?: (params: { filename?: string; code?: string }) => void } | undefined;
}
