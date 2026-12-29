import type { DomChipInfoOverride } from '../../../src/helpers/dom/buildDomChipInfo';
import { markdownPositionAttribute, parseMarkdownPosition } from '../markdown-position';
import type { MarkdownPosition } from '../markdown-position';
import canvasContext from '../canvasContext';

/** 使用当前生效清单中的标题作为宿主 slot chip 的显示名称。 */
export function getCanvasDomChipTitle(data?: Record<string, unknown>): string | undefined {
  if (data?.type !== 'slot' || typeof data.comId !== 'string') return;
  if (canvasContext.hasComponent(data.comId)) return canvasContext.getCanvasTitle(data.comId);
}

/** 仅由 canvas sandbox 注入；未识别的选区交回共享 DOM 描述。 */
export const buildCanvasDomChipInfo: DomChipInfoOverride = (element, data) => {
  if (data?.type === 'slot' && typeof data.comId === 'string') {
    const canvasId = data.comId;
    if (!canvasContext.hasComponent(canvasId)) return;
    const manifestPath = canvasContext.getActiveManifestPath(canvasId);
    const title = canvasContext.getCanvasTitle(canvasId) ?? canvasId;
    const directory = manifestPath?.slice(0, -'canvas.yaml'.length);
    return `画布节点：${title}\n对应目录：${directory ?? '未关联目录'}`;
  }

  const container = element.closest('[data-canvas-markdown-file]');
  const file = container?.getAttribute('data-canvas-markdown-file');

  if (!file) return;
  const sourceFile = canvasContext.getSourceFiles().find(item => item.fileName === file);
  if (!/\.md$/i.test(file) || !sourceFile) return;
  const canvasId = canvasContext.getCanvasId(file);
  const manifestPath = canvasId && canvasContext.getActiveManifestPath(canvasId);
  const title = canvasId && manifestPath === `${file.split('/')[0]}/canvas.yaml`
    ? canvasContext.getCanvasTitle(canvasId) ?? canvasId
    : undefined;
  const source = decodeURIComponent(sourceFile.source);
  let anchor: Element | null = element;
  let range: MarkdownPosition | undefined;
  while (anchor) {
    const position = parseMarkdownPosition(anchor.getAttribute(markdownPositionAttribute));
    if (position && position.end <= source.length) {
      range = position;
      break;
    }
    if (anchor === container) break;
    anchor = anchor.parentElement;
  }
  // 正文容器等没有细粒度位置的选区只能明确关联整个文件。
  const { start, end } = range ?? { start: 0, end: source.length };

  return [
    `Markdown 内容选区（${element.tagName.toLowerCase()}）`,
    ...(title ? [`  - 所属节点：${title}`] : []),
    `  - 来源文件：${file}`,
    range
      ? `  - 源码位置：L${range.startLine}:C${range.startColumn}–L${range.endLine}:C${range.endColumn}（结束位置不包含）${range.wholeDocument ? '（整个文档）' : ''}`
      : '  - 源码位置：整个文档',
    `  - 字符范围：[${start}, ${end})（UTF-16，结束位置不包含）`,
  ].join('\n');
};
