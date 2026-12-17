import context from '../context';
import { createContextSandbox } from './create-context-sandbox';

export { createContextSandbox } from './create-context-sandbox';
export type { SandboxDependencies, DesignerLoadingOptions } from './create-context-sandbox';

// 单实例兼容入口；画布宿主可直接导入工厂并注入聚合 context。
const sandbox = createContextSandbox({ context });
export const registerSandbox = sandbox.registerSandbox;
export const createDesignerLoading = sandbox.createDesignerLoading;
