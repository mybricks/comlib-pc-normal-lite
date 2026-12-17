import React, { useLayoutEffect, useState } from 'react'
import Runtime from '../../../src/mix/runtime'
import RuntimeEditView from '../../../src/mix/runtime.edit.view'
import config from '../../../src/mix/context/config'
import { getMixContext, getMixProps } from '../context'

export default function CanvasRuntime(props: any) {
  const context = getMixContext(props)

  const [ready, setReady] = useState(!!context.component)

  useLayoutEffect(() => {
    const cancel = context.events.on('componentReady', setReady)
    setReady(!!context.component)
    return cancel
  }, [context])

  return ready ? (
    <RuntimeEditView
      runtimeComponent={Runtime}
      runtimeProps={getMixProps(props)}
      context={context}
      config={config}
    />
  ) : null
}
