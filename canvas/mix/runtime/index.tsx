import React, { useLayoutEffect, useMemo, useReducer } from 'react'
import { createDesignerLoading } from '../../../src/mix/sandbox'
import { isRuntimeFile } from '../../../src/utils/ai-code/runtime-files'
import { createRuntime } from '../../../src/mix/runtime'
import { updateComponentFiles } from '../../../src/mix/agent/vibeCoding/tools/utils/files'
import { verify } from '../../../src/mix/eslint'
import { debugLogs } from '../../../src/mix/context/debugLogs'
import { createProject } from '../../../src/mix/sandbox/codeBase'
import { registerComponent, CANVAS_SANDBOX_ID } from '../../global/sandbox'
import { createComponentContext, refreshComponentContext } from '../context'

export default function CanvasRuntime(props: any) {
  const context = useMemo(() => createComponentContext(props), [props.id])
  refreshComponentContext(context, props)
  const [, refresh] = useReducer(value => value + 1, 0)
  useLayoutEffect(() => context.component!.events.on('fileChange', () => refresh()), [context])
  const Runtime = useMemo(() => createRuntime(context), [context])
  useLayoutEffect(() => {
    const project = createProject({
      getFiles: () => context.component!.params.data.files,
      getFileSystem: () => context.fileSystem!,
      getLogs: () => debugLogs.get(props.id),
      getLintResults: () => verify(context.component!.params.data.files),
      getErrors: () => context.component!.params.data._errors,
      getRuntimeMode: () => context.component!.params.data.runtimeMode,
    })
    let loading: ReturnType<typeof createDesignerLoading> | undefined
    return registerComponent(props.id, {
      writeFile: (fileName, content, options) => {
        updateComponentFiles([{ fileName, content, language: 'write' }], props.id, context, options)
      },
      deleteFile: (fileName, options) => {
        updateComponentFiles([{ fileName, content: '', language: 'delete' }], props.id, context, options)
      },
      setLock: locked => loading?.setLock(locked ? 'lock' : 'unlock'),
      getProject: () => Object.assign(project, { verify: () => verify(context.component!.params.data.files) }),
      setLoading: value => {
        context.component!.events.emit('vibing', value)
        if (value && !loading && typeof context.component!.actions.lock === 'function' && typeof context.component!.actions.unlock === 'function') {
          loading = createDesignerLoading(props.id, undefined, {
            canLock: () => context.component!.params.data.files.some(isRuntimeFile),
          }, context)
          loading.setLock('lock')
        } else if (!value) {
          loading?.dispose()
          loading = undefined
        }
      },
    })
  }, [context, props.id])
  return <Runtime {...props} data={context.component!.params.data} mixContext={context} agentId={CANVAS_SANDBOX_ID} />
}
