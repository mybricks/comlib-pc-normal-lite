import globalContext from '../../../src/mix/global-context';
import config from '../../../src/mix/context/config';
import type { LowcodeViewServices } from '../../../src/mix/lowcodeView';
import { getCanvasSandboxContext } from '../../global/sandbox';

/** 面板使用画布聚合 context；任务能力暂不接入。 */
export function createCanvasLowcodeViewServices(): LowcodeViewServices {
  const context = getCanvasSandboxContext();
  return {
    canGetAgentSandbox: () => globalContext.canGetAgentSandbox,
    getAgentSandbox: () => globalContext.getAgentSandbox(),
    sendToAgent: (params, options) => globalContext.sendToAgent(params, options),
    subscribeReady: listener => globalContext.events.on('lowcodeViewReady', () => listener()),
    subscribeVibing: listener => globalContext.events.on('vibing', listener),
    subscribeDebugState: listener => globalContext.lowcodeViewStateEvents.on('change', () => listener(), false),
    subscribeVersions: listener => globalContext.versionStateEvents.on('change', listener, false),
    getDebugState: () => globalContext.lowcodeViewState,
    getHistory: () => globalContext.history,
    getVersion: () => globalContext.version,
    setBottomTab: tab => globalContext.setBottomTab(tab),
    setTasksContent: content => context.setTasksContent(content),
    clearLogs: () => globalContext.clearLogs(),
    updateFile: update => context.updateFile(update),
    saveManualVersion: files => context.saveManualVersion(files),
    saveVisualEditVersion: (files, type) => context.saveVisualEditVersion(files, type),
    rollback: id => globalContext.rollback?.(id),
    getWorkspace: () => config.getWorkSpace(),
  };
}
