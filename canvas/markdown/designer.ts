import type { ContextDesignerOptions } from '../../src/mix/context/designer'

export const exportDesignerToMessage: NonNullable<ContextDesignerOptions['exportDesignerToMessage']> = async context => {
  if (!context.component) return ''

  const file = context.getSourceFiles().find(file => /\.md$/i.test(file.fileName))
  const status = file ? `当前正在展示 Markdown 文档：${file.fileName}` : '当前暂无 Markdown 文档。'

  return `## 画布说明
当前画布用于 Markdown 文档展示，支持 Mermaid 图表。

## 当前状态
${status}`
}
