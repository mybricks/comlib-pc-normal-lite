import React, { useLayoutEffect, useState } from 'react'
import { RuntimeCard } from '../../../../src/mix/runtime'
import globalContext from '../../../../src/mix/global-context'
import { isCanvasManifest } from '../../../global/source-path'
import { isRuntimeFile } from '../../../../src/utils/ai-code/runtime-files'

export default function Preview({ sdk, runtimeProps, context }) {
  const [ready, setReady] = useState(false)
  const [, setRevision] = useState(0)
  const [vibing, setVibing] = useState(false)

  useLayoutEffect(() => {
    const initialize = () => {
      if (!context.component) return
      const data = runtimeProps.data
      data._canvas ??= {}
      for (const file of data.files.filter(isRuntimeFile)) {
        if (file.compiled == null && /\.(tsx?|jsx?|less)$/.test(file.fileName)) {
          context.updateFile({ fileName: file.fileName, content: decodeURIComponent(file.source) }, { init: true })
        }
      }
      setReady(true)
    }
    const cancelReady = context.events.on('componentReady', initialize, false)
    initialize()
    const cancelFiles = sdk.files.watch('index.tsx', () => setRevision(value => value + 1))
    const cancelVibing = globalContext.events.on('vibing', setVibing)
    return () => {
      cancelReady()
      cancelFiles()
      cancelVibing()
    }
  }, [context, sdk])

  if (!ready) return null
  const data = runtimeProps.data
  const manifest = data.files.find(file => isCanvasManifest(file.fileName))
  if (!manifest) return null
  const entryFile = manifest.fileName.slice(0, -'canvas.yaml'.length) + 'index.tsx'
  const files = data.files.filter(isRuntimeFile)
  if (!files.some(file => file.fileName === entryFile)) return null

  return <RuntimeCard
    key={JSON.stringify(files.map(file => file.fileName).sort())}
    {...runtimeProps}
    context={context}
    config={{ getEntryFile: () => entryFile }}
    activeEnv={'mock'}
    runtimeMode={'edit'}
    vibing={vibing}
    reload={0}
    onFileChange={() => {}}
  />
}
