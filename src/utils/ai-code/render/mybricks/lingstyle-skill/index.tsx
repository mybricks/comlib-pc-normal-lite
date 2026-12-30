import React, { useLayoutEffect, useReducer, useRef } from 'react'
import type { CreateMyBricksProps } from '../type'
import configDefault from '../../../../../mix/context/config'
import CanvasWrapper from '../components/canvasWrapper'
import togglePageDebug from '../utils/togglePageDebug'
import css from '../index.less'
import skillCss from './index.less'
import createLogger from '../utils/createLogger'
import { createSDK, type SkillSDK } from './sdk'

interface SkillDefinition {
  type: string
  title: string
  runtime: React.ComponentType<{ sdk: SkillSDK }>
}

export default function createMyBricks(props: CreateMyBricksProps, sdk?: SkillSDK, entryFile = 'ui') {
  const { context, env, showCanvasToolbar } = props
  const debugTarget = env.runtime ? env._debugTarget : undefined
  const debugging = debugTarget?.type === 'page'
  const runtimeSDK = sdk ?? createSDK(props)
  const uiPath = JSON.stringify(`./${entryFile.replace(/^\//, '')}`)
  // 宿主生成的入口直接提供 CommonJS 产物，避免业务源码校验和编译插件处理虚拟入口。
  const virtualEntry = {
    filename: '__lingstyle_skill_entry__.tsx',
    source: encodeURIComponent(`import * as ui from ${uiPath}\nimport { appRef } from 'mybricks'\nexport default appRef(ui)`),
    compiled: encodeURIComponent(`exports.__esModule = true;\nexports.default = require('mybricks').appRef(require(${uiPath}));`),
    jsDocMap: '',
  }

  const appRef = (module: { default: SkillDefinition; __default?: SkillDefinition }) => {
    return function SkillEntry() {
      const containerRef = useRef<HTMLDivElement>(null)
      const [, refresh] = useReducer(value => value + 1, 0)

      useLayoutEffect(() => {
        context.component?.actions.loaded?.()
        // TSX 模块的原始导出可能随其依赖变化而更新。
        return context.fileSystem?.events.on('fileChange', refresh, false)
      }, [])

      const ui = module.__default ?? module.default
      if (!ui || typeof ui !== 'object' || !ui.runtime) {
        throw new Error('ui/index.ts 或 ui/index.tsx 必须默认导出包含 runtime 的 UI 配置对象')
      }
      const Runtime = ui.runtime

      const { width = 580, height } = context.component?.params?.data?._canvas?.style ?? {}

      const canvas = (
        <CanvasWrapper
          className={skillCss.canvasWrapper}
          showCanvasToolbar={showCanvasToolbar}
          title={ui.title}
          debugging={debugging}
          onDebug={!env.runtime || debugging ? () => togglePageDebug(props, context.config ?? configDefault, containerRef.current, debugging, ui.type, ui.title) : undefined}
        >
          <div
            ref={containerRef}
            data-zone-type='page'
            data-zone-kind='page'
            data-desn-page={ui.type}
            data-zone-title={ui.title}
            data-zone-filename={entryFile}
            // style={{ width, height, ...debugTarget?.style }}
            style={{
              // width: '100%',
              // height: '100%',
              ...debugTarget?.style
            }}
          >
            <Runtime sdk={runtimeSDK} />
          </div>
        </CanvasWrapper>
      )

      return debugging ? <div className={css.routesRuntime} style={debugTarget?.rootStyle}>{canvas}</div> : canvas
    }
  }

  return {
    virtualEntry,
    appRef,
    comRef: (Component) => Component,
    popupRef: (Component) => Component,
    logger: createLogger(props),
  }
}
