import type { VersionRecord } from '../lowcodeView/types'
import type { Command, FileSnapshot } from './undoRedo'

const OVERLAY_ATTR = 'data-mybricks-visual-style-overlay'

export interface VisualStyleOverlay {
  id: string
  cssText: string
}

export interface VisualEditSessionHost {
  getFiles: () => Array<{ fileName: string; source?: string }>
  updateFile: (update: { fileName: string; content?: string; type?: 'delete'; updateSource?: 'undo' }) => void
  saveManualVersion: (files: string[]) => void | Promise<void>
  saveVisualEditVersion: (files: string[], type: 'ai', turnId: string) => VersionRecord | undefined
  /** 每次重放重新定位画布，避免持有已卸载的 DOM。 */
  getStyleRoot: () => ShadowRoot
}

export interface VisualEditMainCommand extends Command {
  getVersionRecord(): VersionRecord | undefined
}

export const getChangedFileNames = (beforeFiles: FileSnapshot[], afterFiles: FileSnapshot[]) => {
  const before = new Map(beforeFiles.map(file => [file.path, file.content]))
  const after = new Map(afterFiles.map(file => [file.path, file.content]))
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter(fileName => before.get(fileName) !== after.get(fileName))
}

export const getFileSnapshot = (files: ReturnType<VisualEditSessionHost['getFiles']>): FileSnapshot[] => (
  files.filter(file => typeof file.source === 'string').map(file => ({
    path: file.fileName,
    content: decodeURIComponent(file.source!),
  }))
)

/** 每个会话独立持有待提交快照；文件和画布操作均由宿主提供。 */
export function createVisualEditSession(host: VisualEditSessionHost) {
  let pendingVisualAICommit: { agentId: string; beforeFiles: FileSnapshot[]; styleOverlays: VisualStyleOverlay[] } | null = null

  const getOverlayElement = (id: string) => {
    try {
      return host.getStyleRoot().querySelector(`style[${OVERLAY_ATTR}="${id}"]`) as HTMLStyleElement | null
    } catch {
      return null
    }
  }

  const applyVisualStyleOverlay = (overlay?: VisualStyleOverlay) => {
    if (!overlay?.cssText) return
    try {
      const root = host.getStyleRoot()
      const style = getOverlayElement(overlay.id) ?? root.ownerDocument.createElement('style')
      style.setAttribute(OVERLAY_ATTR, overlay.id)
      style.textContent = overlay.cssText
      if (!style.parentNode) root.appendChild(style)
    } catch {
      // 画布尚未挂载时不缓存 DOM 引用；下次 redo 会重新挂载。
    }
  }

  const removeVisualStyleOverlay = (overlay?: VisualStyleOverlay) => {
    getOverlayElement(overlay?.id ?? '')?.remove()
  }

  const applySnapshot = (targetFiles: FileSnapshot[], changedFiles: string[], updateSource?: 'undo') => {
    const target = new Map(targetFiles.map(file => [file.path, file.content]))
    const current = new Set(host.getFiles().map(file => file.fileName))
    const updateMeta = updateSource ? { updateSource } : {}
    changedFiles.forEach(fileName => {
      const content = target.get(fileName)
      if (content == null) {
        if (current.has(fileName)) host.updateFile({ fileName, type: 'delete', ...updateMeta })
        return
      }
      host.updateFile({ fileName, content, type: undefined, ...updateMeta })
    })
  }

  const createVisualEditMainCommand = (
    beforeFiles: FileSnapshot[],
    afterFiles: FileSnapshot[],
    versionType: 'manual' | 'ai' = 'manual',
    turnId = '',
    styleOverlays: VisualStyleOverlay[] = [],
  ): VisualEditMainCommand | null => {
    const files = getChangedFileNames(beforeFiles, afterFiles)
    if (!files.length) return null
    let versionRecord: VersionRecord | undefined
    let isInitialExecution = true
    const saveVersion = (type: 'manual' | 'ai') => {
      versionRecord = type === 'ai' ? host.saveVisualEditVersion(files, 'ai', turnId) : undefined
      if (type === 'manual') host.saveManualVersion(files)
    }
    return {
      files,
      execute() {
        applySnapshot(afterFiles, files)
        styleOverlays.forEach(applyVisualStyleOverlay)
        saveVersion(isInitialExecution ? versionType : 'manual')
        isInitialExecution = false
      },
      undo() {
        applySnapshot(beforeFiles, files, 'undo')
        ;[...styleOverlays].reverse().forEach(removeVisualStyleOverlay)
        saveVersion('manual')
      },
      getVersionRecord: () => versionRecord,
    }
  }

  return {
    getCurrentFileSnapshot: () => getFileSnapshot(host.getFiles()),
    createVisualEditMainCommand,
    applyVisualStyleOverlay,
    removeVisualStyleOverlay,
    setPendingVisualAICommit(agentId: string, beforeFiles: FileSnapshot[], styleOverlays: VisualStyleOverlay[] = []) {
      pendingVisualAICommit = {
        agentId,
        beforeFiles: beforeFiles.map(file => ({ ...file })),
        styleOverlays: styleOverlays.map(overlay => ({ ...overlay })),
      }
    },
    takePendingVisualAICommit(agentId: string) {
      if (!pendingVisualAICommit || pendingVisualAICommit.agentId !== agentId) return null
      const pending = pendingVisualAICommit
      pendingVisualAICommit = null
      return pending
    },
  }
}
