import React, { useEffect, useState } from 'react'

const reportFile = 'text-statistics-report.md'

interface SDK {
  files: {
    read(path: string): string | undefined
    watch(path: string, update: () => void): () => void
  }
  sandToAgent(params: { message: string }): unknown
}

export default function TextStatisticsUI({ sdk }: { sdk: SDK }) {
  const [report, setReport] = useState(() => sdk.files.read(reportFile))

  useEffect(() => {
    const update = () => setReport(sdk.files.read(reportFile))
    const unwatch = sdk.files.watch(reportFile, update)
    update()
    return unwatch
  }, [sdk])

  return (
    <div style={{ padding: 12 }}>
      <button type="button" onClick={() => sdk.sandToAgent({
        message: '请使用 text-statistics 统计触发节点的下游节点中的 Markdown 文件，并生成报告。',
      })}>
        统计文本
      </button>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflow: 'auto' }}>
        {report ?? '请连接文档节点，然后点击「统计文本」。'}
      </pre>
    </div>
  )
}
