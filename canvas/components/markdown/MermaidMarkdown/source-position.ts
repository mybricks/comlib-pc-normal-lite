import { markdownPositionAttribute, serializeMarkdownPosition } from '../../../global/markdown-position'

interface SourcePoint {
  offset?: number
  line: number
  column: number
}

interface PositionedNode {
  type: string
  properties?: Record<string, unknown>
  position?: { start: SourcePoint; end: SourcePoint }
  children?: PositionedNode[]
}

/** 在 HAST 转 React 前记录原始 Markdown 范围，不添加布局容器。 */
export function sourcePositionPlugin() {
  return function transform(tree: PositionedNode) {
    function visit(node: PositionedNode) {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (node.type === 'element' && start !== undefined && end !== undefined) {
        node.properties ??= {}
        node.properties[markdownPositionAttribute] = serializeMarkdownPosition({
          start, end,
          startLine: node.position!.start.line,
          endLine: node.position!.end.line,
          startColumn: node.position!.start.column,
          endColumn: node.position!.end.column,
          wholeDocument: false,
        })
      }
      node.children?.forEach(visit)
    }
    visit(tree)
  }
}

/** 正文根节点的位置只在内容变更时计算。 */
export function documentSourceProperties(content: string) {
  const lines = content.split(/\r\n|\r|\n/)
  return {
    [markdownPositionAttribute]: serializeMarkdownPosition({
      start: 0,
      end: content.length,
      startLine: 1,
      endLine: lines.length,
      startColumn: 1,
      endColumn: lines[lines.length - 1].length + 1,
      wholeDocument: true,
    }),
  }
}
