export const markdownPositionAttribute = 'data-markdown-position'

export interface MarkdownPosition {
  start: number
  end: number
  startLine: number
  endLine: number
  startColumn: number
  endColumn: number
  wholeDocument: boolean
}

/** 固定顺序：字符起、字符止、行起、行止、列起、列止、全文标记（0/1）。 */
export function serializeMarkdownPosition(position: MarkdownPosition): string {
  const { start, end, startLine, endLine, startColumn, endColumn, wholeDocument } = position
  return [start, end, startLine, endLine, startColumn, endColumn, Number(wholeDocument)].join(',')
}

export function parseMarkdownPosition(value: string | null): MarkdownPosition | undefined {
  if (!value || !/^\d+(,\d+){6}$/.test(value)) return
  const values = value.split(',').map(Number)
  if (!values.every(Number.isSafeInteger)) return
  const [start, end, startLine, endLine, startColumn, endColumn, wholeDocument] = values
  if (end < start || [startLine, endLine, startColumn, endColumn].some(value => value < 1)
    || endLine < startLine || (endLine === startLine && endColumn < startColumn)
    || (wholeDocument !== 0 && wholeDocument !== 1)) return
  return { start, end, startLine, endLine, startColumn, endColumn, wholeDocument: wholeDocument === 1 }
}
