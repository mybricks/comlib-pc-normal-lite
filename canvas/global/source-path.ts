/** 只有画布第一层目录中的清单具有特殊含义。 */
export function isCanvasManifest(path: string): boolean {
  return /^[^/\\]+\/canvas\.yaml$/.test(path);
}
