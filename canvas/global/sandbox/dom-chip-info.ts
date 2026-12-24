import type { DomChipInfoOverride } from '../../../src/helpers/dom/buildDomChipInfo';
import { markdownPositionAttribute, parseMarkdownPosition } from '../markdown-position';
import type { MarkdownPosition } from '../markdown-position';
import canvasContext from '../canvasContext';

/** 使用当前生效清单中的标题作为宿主 slot chip 的显示名称。 */
export function getCanvasDomChipTitle(data?: Record<string, unknown>): string | undefined {
  if (data?.type !== 'slot' || typeof data.comId !== 'string') return;
  const canvasId = canvasContext.getCanvasIdByComponentId(data.comId);
  if (canvasId) return canvasContext.getCanvasTitle(canvasId);
}

/** 仅由 canvas sandbox 注入；未识别的选区交回共享 DOM 描述。 */
export const buildCanvasDomChipInfo: DomChipInfoOverride = (element, data) => {
  if (data?.type === 'slot' && typeof data.comId === 'string') {
    const canvasId = canvasContext.getCanvasIdByComponentId(data.comId);
    if (!canvasId) return;
    const manifestPath = canvasContext.getActiveManifestPath(canvasId);
    const manifestInfo = manifestPath ? `，对应项目中 ${manifestPath} 的 id 字段` : '，当前没有关联的有效画布清单';
    return `这是多场景中一个画布的外层宿主节点，代表整个画布。画布 ID 为 ${canvasId}${manifestInfo}。`;
  }

  const container = element.closest('[data-canvas-markdown-component-id]');
  const componentId = container?.getAttribute('data-canvas-markdown-component-id');
  const file = container?.getAttribute('data-canvas-markdown-file');
  if (!componentId || !file) return;
  const canvasId = canvasContext.getCanvasIdByComponentId(componentId);
  const files = canvasContext.getComponentContext(componentId)?.getSourceFiles();
  // 目录切换或文件删除后，旧 DOM 不应继续指向已经失效的文件。
  const sourceFile = files?.find(item => item.fileName === file);
  if (!canvasId || !/\.md$/i.test(file) || !sourceFile) return;
  const source = decodeURIComponent(sourceFile.source);
  let anchor: Element | null = element;
  let range: MarkdownPosition | undefined;
  while (anchor && anchor !== container) {
    const position = parseMarkdownPosition(anchor.getAttribute(markdownPositionAttribute));
    if (position && position.end <= source.length) {
      range = position;
      break;
    }
    anchor = anchor.parentElement;
  }
  // 正文容器等没有细粒度位置的选区只能明确关联整个文件。
  const { start, end } = range ?? { start: 0, end: source.length };

  return [
    `画布 ID 为 ${canvasId}，对应项目中 <一级目录>/canvas.yaml 的 id 字段。`,
    `Markdown 内容选区（${element.tagName.toLowerCase()}）`,
    `  - 来源文件：${file}`,
    range
      ? `  - 源码位置：L${range.startLine}:C${range.startColumn}–L${range.endLine}:C${range.endColumn}（结束位置不包含）${range.wholeDocument ? '（整个文档）' : ''}`
      : '  - 源码位置：整个文档',
    `  - 字符范围：[${start}, ${end})（UTF-16，结束位置不包含）`,
  ].join('\n');
};
