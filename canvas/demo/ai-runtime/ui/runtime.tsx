import React, { lazy, Suspense, useState } from 'react'

const Preview = lazy(() => import(/* webpackMode: "eager" */ './preview'))

export default function AIRuntimeNode({ sdk, runtimeProps, context }) {
  const [requirement, setRequirement] = useState('')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12 }} data-zone-ignore={1}>
      <form style={{ display: 'flex', gap: 8 }} onSubmit={event => {
        event.preventDefault()
        if (!requirement.trim()) return
        sdk.sandToAgent({ message: `请使用 ai-runtime 技能，根据以下需求生成或修改触发节点自身的 React 界面。\n${requirement.trim()}` })
      }}>
        <input style={{ flex: 1, minWidth: 0 }} value={requirement} placeholder="输入界面需求" onChange={event => setRequirement(event.target.value)} />
        <button type="submit" disabled={!requirement.trim()}>生成</button>
      </form>
      <Suspense fallback={null}>
        <Preview sdk={sdk} runtimeProps={runtimeProps} context={context} />
      </Suspense>
    </div>
  )
}
