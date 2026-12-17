import React, { useLayoutEffect, useState } from 'react'
import Runtime from '../../../src/mix/runtime'
import RuntimeEditView from '../../../src/mix/runtime.edit.view'
import { Context, config } from '../../../src/mix/context'
import canvasContext from '../../global/canvasContext'

export default function CanvasRuntime(props: any) {
  console.log("runtime")
  let context = canvasContext.getComponentContext(props.id)
  if (!context) {
    context = new Context()
    canvasContext.setComponentContext(props.id, context)
  }
  if (!canvasContext.getComponentData(props.id)) {
    canvasContext.setComponentData(props.id, props.data)
  }

  const [ready, setReady] = useState(!!context.component)

  useLayoutEffect(() => {
    const cancel = context.events.on('componentReady', setReady)
    setReady(!!context.component)
    return cancel
  }, [context])

  console.log('入参', { ...props, data: canvasContext.getComponentData(props.id) })

  return ready ? (
    <RuntimeEditView
      runtimeComponent={Runtime}
      runtimeProps={{ ...props, data: canvasContext.getComponentData(props.id) }}
      context={context}
      config={config}
    />
  ) : null
}
