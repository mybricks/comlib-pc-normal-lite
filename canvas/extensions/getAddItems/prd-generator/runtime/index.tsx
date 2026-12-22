import React, { useEffect, useState } from 'react'

const outputFile = 'requirement.md'

export default function ({ sdk }) {
  const [content, setContent] = useState(() => sdk.files.read(outputFile))

  useEffect(() => sdk.files.watch(outputFile, setContent), [sdk])

  return (
    <div>
      <button onClick={() => sdk.sendToAgent({
        message: '生成 PRD 文档',
        skill: 'prd-generator',
      })}>
        生成 PRD 文档
      </button>
      {content === undefined ? (
        <div>暂无 PRD 文档</div>
      ) : (
        <pre style={{ whiteSpace: 'pre-wrap' }}>{content}</pre>
      )}
    </div>
  )
}
