import React, { useEffect, useState } from 'react'

const reportFile = 'react-test-report.md'

export default function SkillUI({ sdk }: { sdk: any }) {
  const [content, setContent] = useState(() => sdk.files.read(reportFile))

  useEffect(() => {
    const update = () => setContent(sdk.files.read(reportFile))
    const unwatch = sdk.files.watch(reportFile, update)
    update()
    return unwatch
  }, [sdk])

  const canFix = typeof content === 'string'
    && /^---\s*\r?\nstatus:\s*completed\s*\r?\n---/.test(content)

  window._test = () => {
    sdk.sandToAgent({
      message: '请使用 react-test-fix 对当前目标节点进行静态分析。',
    })
  }

  const _fix = () => {
    sdk.sandToAgent({
      message: '请使用 react-test-fix 根据静态分析报告修复当前目标节点。',
    })
  }

  return (
    <div style={{ display: 'flex', gap: 8 }} data-zone-ignore={1}>
      <button type="button" onClick={() => sdk.sandToAgent({
        message: '请使用 react-test-fix 对当前目标节点进行静态分析。',
      })}>
        静态分析
      </button>
      <button type="button" disabled={!canFix} onClick={() => sdk.sandToAgent({
        message: '请使用 react-test-fix 根据静态分析报告修复当前目标节点。',
      })}>
        修复
      </button>
    </div>
  )
}
