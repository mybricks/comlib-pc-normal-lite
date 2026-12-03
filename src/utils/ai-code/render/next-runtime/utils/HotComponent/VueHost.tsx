import React, { useLayoutEffect, useRef, useState } from 'react'
import { vueRuntime } from '../../../../vue-runtime'

export default function VueHost({ component, revision, onError, onRendered }) {
  const [error, setError] = useState<unknown>(null)
  const container = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onError, onRendered })
  callbacks.current = { onError, onRendered }
  useLayoutEffect(() => {
    if (!container.current) return
    const app = vueRuntime.createApp(component)
    let active = true
    const reportError = (error: unknown) => {
      callbacks.current.onError(error)
      setError(error)
    }
    app.config.errorHandler = reportError
    try {
      app.mount(container.current)
      vueRuntime.nextTick(() => { if (active) callbacks.current.onRendered() })
    } catch (error) {
      reportError(error)
    }
    return () => {
      active = false
      app.unmount()
    }
  }, [component, revision])
  if (error) throw error
  return <div ref={container} style={{ display: 'contents' }} />
}
