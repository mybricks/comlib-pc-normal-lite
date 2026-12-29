import React, { useEffect, useMemo, useState } from 'react'
import LowcodeView from '../../../src/mix/lowcodeView'
import canvasContext from '../../global/canvasContext'
import globalContext from '../../../src/mix/global-context'
import { createCanvasLowcodeViewServices } from './services'

import lowcodeViewCss from '../../../src/mix/lowcodeView/index.lazy.less'
import consoleViewCss from '../../../src/mix/lowcodeView/console/index.lazy.less'
import treeViewCss from '../../../src/mix/lowcodeView/tree/index.lazy.less';
import * as lowcodeViewCssNS from '../../../src/mix/lowcodeView/index.lazy.less';
import * as consoleViewCssNS from '../../../src/mix/lowcodeView/console/index.lazy.less';
import * as treeViewCssNS from '../../../src/mix/lowcodeView/tree/index.lazy.less';
import exportCodeCss from '../../../src/mix/editors/configs/style.lazy.less'
import iconLibraryModalCss from '../../../src/mix/editors/configs/IconLibraryModal/style.lazy.less';
import svgEditorCss from '../../../src/mix/editors/configs/SvgEditor/style.lazy.less';
import sizeEditorCss from '../../../src/mix/editors/configs/SizeEditor/style.lazy.less';
import imgEditorCss from '../../../src/mix/editors/configs/ImgEditor/style.lazy.less';
import iconEditorCss from '../../../src/mix/editors/configs/IconEditor/style.lazy.less';
import * as exportCodeCssNS from '../../../src/mix/editors/configs/style.lazy.less';
import * as iconLibraryModalCssNS from '../../../src/mix/editors/configs/IconLibraryModal/style.lazy.less';
import * as svgEditorCssNS from '../../../src/mix/editors/configs/SvgEditor/style.lazy.less';
import * as sizeEditorCssNS from '../../../src/mix/editors/configs/SizeEditor/style.lazy.less';
import * as imgEditorCssNS from '../../../src/mix/editors/configs/ImgEditor/style.lazy.less';
import * as iconEditorCssNS from '../../../src/mix/editors/configs/IconEditor/style.lazy.less';
import aiSvgIconCss from '../../../src/mix/editors/icons/aiSvgIcon.lazy.less';
import aiEditPanelCss from '../../../src/mix/editors/components/AiEditPanel.lazy.less';
import taskVerifyCss from '../../../src/mix/tasks/verify-block/index.lazy.less';
import understandCss from '../../../src/mix/understand-any/index.lazy.less';
import * as understandCssNS from '../../../src/mix/understand-any/index.lazy.less';
import * as aiSvgIconCssNS from '../../../src/mix/editors/icons/aiSvgIcon.lazy.less';
import * as aiEditPanelCssNS from '../../../src/mix/editors/components/AiEditPanel.lazy.less';
import * as taskVerifyCssNS from '../../../src/mix/tasks/verify-block/index.lazy.less';
import versionListViewCss from '../../../src/components/version-list/index.lazy.less';
import * as versionListViewCssNS from '../../../src/components/version-list/index.lazy.less';
import domainPanelCss from '../../../src/mix/domain-audit/panel/index.lazy.less';
import * as domainPanelCssNS from '../../../src/mix/domain-audit/panel/index.lazy.less';
import taskPanelCss from '../../../src/components/task-panel/index.lazy.less';
import * as taskPanelCssNS from '../../../src/components/task-panel/index.lazy.less';


function useCSS() {
  function transform(ns) {
    if (ns.default?.locals) {
      return ns.default.locals
    } else {
      return ns
    }
  }

  const genUse = (css) => {
    return css
  }

  return [
    {
      css: transform(lowcodeViewCssNS),
      use: genUse(lowcodeViewCss)
    },
    {
      css: transform(consoleViewCssNS),
      use: genUse(consoleViewCss)
    },
    {
      css: transform(treeViewCssNS),
      use: genUse(treeViewCss)
    },
    {
      css: transform(versionListViewCssNS),
      use: genUse(versionListViewCss)
    },
    {
      css: transform(taskPanelCssNS),
      use: genUse(taskPanelCss)
    },
    { css: transform(domainPanelCssNS), use: genUse(domainPanelCss) },
    {
      css: transform(exportCodeCssNS),
      use: genUse(exportCodeCss)
    },
    {
      css: transform(iconLibraryModalCssNS),
      use: genUse(iconLibraryModalCss)
    },
    {
      css: transform(svgEditorCssNS),
      use: genUse(svgEditorCss)
    },
    {
      css: transform(sizeEditorCssNS),
      use: genUse(sizeEditorCss)
    },
    {
      css: transform(imgEditorCssNS),
      use: genUse(imgEditorCss)
    },
    {
      css: transform(iconEditorCssNS),
      use: genUse(iconEditorCss)
    },
    {
      css: transform(aiSvgIconCssNS),
      use: genUse(aiSvgIconCss)
    },
    {
      css: transform(aiEditPanelCssNS),
      use: genUse(aiEditPanelCss)
    },
    { css: transform(understandCssNS), use: genUse(understandCss) },
    {
      css: transform(taskVerifyCssNS),
      use: genUse(taskVerifyCss)
    }
  ]
}

interface CodeViewParams {
  id?: string
  aiService: {
    focus: (params: any) => any
    renderMessageBox: (params: any) => any
    request: (params: any) => any
  }
  showAIDialog: (params: any) => any
  useCSS: (params: any) => any
}

export default function CodeView(params: CodeViewParams) {
  return <CodeViewPanel {...params} />
}

function CodeViewPanel(params: CodeViewParams) {

  const services = useMemo(() => createCanvasLowcodeViewServices(), [])
  const [, setSourceFilesVersion] = useState(0)
  useEffect(() => {
    const refresh = () => setSourceFilesVersion(version => version + 1)
    const unsubscribe = canvasContext.onSourceFilesChange(refresh)
    // 补齐首次渲染到订阅建立之间注册的节点文件。
    refresh()
    return unsubscribe
  }, [])

  // codeview 的宿主将原 plugins 参数平铺传入。
  globalContext.plugins = params

  useEffect(() => {
    params.useCSS(useCSS())
  }, [params.useCSS])

  return <LowcodeView
    id={params.id ?? 'canvas-codeview'}
    getFiles={() => canvasContext.getSourceFiles()}
    services={services}
    tasksEnabled={false}
    versionsEnabled={false}
  />
}
