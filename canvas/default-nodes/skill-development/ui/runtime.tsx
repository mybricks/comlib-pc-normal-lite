import React, { useLayoutEffect, useMemo, useState } from 'react'
import Runtime from '../../../../src/mix/runtime'
import RuntimeEditView from '../../../../src/mix/runtime.edit.view'
import canvasContext from '../../../global/canvasContext'
import { extensionSkillRegistry } from '../../../global/extension-nodes'
import styles from './runtime.less'

export default function PrototypeRuntime({ runtimeProps, context, sdk }: any) {
  const componentId = runtimeProps.id
  const runtimeConfig = context.config
  const sourceRoot = canvasContext.getSourceRoot(componentId)
  // 文件系统保留项目相对路径，运行时入口需要加上节点源码根目录。
  const runtimeContext = useMemo(() => {
    const config = Object.assign(Object.create(runtimeConfig), {
      getEntryFile: () => {
        const entry = runtimeConfig.getEntryFile()
        return sourceRoot ? `${sourceRoot}/${entry}` : entry
      },
      getFrontendModeConfig: () => ({
        ...runtimeConfig.getFrontendModeConfig?.(),
        getSDK: () => sdk,
      }),
    })
    return new Proxy(context, {
      get(target, key) {
        if (key === 'config') return config
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }, [context, runtimeConfig, sourceRoot, sdk])

  const [ready, setReady] = useState(!!context.component)
  const [, setDirectoryRevision] = useState(0)

  useLayoutEffect(() => canvasContext.onDirectoryChange(componentId, () => {
    setDirectoryRevision(revision => revision + 1)
  }), [componentId])

  useLayoutEffect(() => {
    const cancel = context.events.on('componentReady', setReady)
    setReady(!!context.component)
    return cancel
  }, [context])

  useLayoutEffect(() => {
    if (!ready) return
    return context.component?.events.on('fileChange', () => {
      extensionSkillRegistry.scheduleDevelopmentSkillRefresh()
      setDirectoryRevision(revision => revision + 1)
    }, false)
  }, [context, ready])

  window._context = context

  return ready ? (
    <div className={styles.container}>
      <RuntimeEditView
        key={runtimeContext.config.getEntryFile()}
        runtimeComponent={Runtime}
        runtimeProps={{ ...runtimeProps, startViewType: 'canvas' }}
        showCanvasToolbar
        context={runtimeContext}
      />
    </div>
  ) : null
}
