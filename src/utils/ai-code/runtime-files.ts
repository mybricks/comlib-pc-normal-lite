import { isCanvasManifest } from '../../../canvas/global/source-path';

export const isAgentFile = (fileName = '') => fileName.replace(/^\//, '').startsWith('.agent/');
export const isCanvasYaml = (fileName = '') => isCanvasManifest(fileName);

export function isRuntimeFile(file: { fileName?: string } | null | undefined): boolean {
  const fileName = file?.fileName;
  return typeof fileName === 'string'
    && fileName.length > 0
    && !isCanvasYaml(fileName) // 临时，后续 plugin ai 的输入框是否展示应该前置
    && !isAgentFile(fileName);
}
