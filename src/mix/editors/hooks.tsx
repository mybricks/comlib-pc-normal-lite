import globalContext from '../global-context';
import { auditPageI18n } from './audit-page.i18n';
import getI18n from '../../helpers/i18n';
import React from 'react';
import { buildGuiCardHooks } from './configs/guiCard';
import { buildHooks as buildPrototypeHooks } from './configs/prototype';
import LowcodeView, {lowcodeViewEvents, LowcodeViewServices} from '../lowcodeView';
import lowcodeViewCss from '../lowcodeView/index.lazy.less';
import consoleViewCss from '../lowcodeView/console/index.lazy.less';
import treeViewCss from '../lowcodeView/tree/index.lazy.less';
import exportCodeCss from './configs/style.lazy.less';
import iconLibraryModalCss from './configs/IconLibraryModal/style.lazy.less';
import svgEditorCss from './configs/SvgEditor/style.lazy.less';
import sizeEditorCss from './configs/SizeEditor/style.lazy.less';
import imgEditorCss from './configs/ImgEditor/style.lazy.less';
import iconEditorCss from './configs/IconEditor/style.lazy.less';
import aiSvgIconCss from './icons/aiSvgIcon.lazy.less';
import aiEditPanelCss from './components/AiEditPanel.lazy.less';
import taskVerifyCss from '../tasks/verify-block/index.lazy.less';
import understandCss from '../understand-any/index.lazy.less';
import * as understandCssNS from '../understand-any/index.lazy.less';

import * as lowcodeViewCssNS from '../lowcodeView/index.lazy.less';
import * as consoleViewCssNS from '../lowcodeView/console/index.lazy.less';
import * as treeViewCssNS from '../lowcodeView/tree/index.lazy.less';
import * as exportCodeCssNS from './configs/style.lazy.less';
import * as iconLibraryModalCssNS from './configs/IconLibraryModal/style.lazy.less';
import * as svgEditorCssNS from './configs/SvgEditor/style.lazy.less';
import * as sizeEditorCssNS from './configs/SizeEditor/style.lazy.less';
import * as imgEditorCssNS from './configs/ImgEditor/style.lazy.less';
import * as iconEditorCssNS from './configs/IconEditor/style.lazy.less';
import * as aiSvgIconCssNS from './icons/aiSvgIcon.lazy.less';
import * as aiEditPanelCssNS from './components/AiEditPanel.lazy.less';
import * as taskVerifyCssNS from '../tasks/verify-block/index.lazy.less';
import versionListViewCss from '../../components/version-list/index.lazy.less';
import * as versionListViewCssNS from '../../components/version-list/index.lazy.less';
import domainPanelCss from '../domain-audit/panel/index.lazy.less';
import * as domainPanelCssNS from '../domain-audit/panel/index.lazy.less';
import taskPanelCss from '../../components/task-panel/index.lazy.less';
import * as taskPanelCssNS from '../../components/task-panel/index.lazy.less';
import { updateDoc } from '../../helpers/editors/updateDoc'

import config from '../context/config';
import { agentTurnLifecycle } from '../sandbox/agent-turn-lifecycle';
// import { createAuditTransaction, failActiveAuditTransaction } from '../sandbox/auditTransaction';
import type {Props} from './types';
import { createEditorTasksAdapter } from './createTasksHost';
import prototype from '../../utils/ai-code/render/mybricks/prototype'
import { notifyPageStatuses } from '../../utils/ai-code/render/mybricks/page-status'

import {
  getClosestDomLoc,
  escapeCssAttributeValue,
} from '../../helpers/dom'

// Keep application singleton integration at the host boundary.
function createLowcodeViewServices(context: HooksProps['context']): LowcodeViewServices {
  const { createMyBricksHost } = createEditorTasksAdapter({ context });
  return {
    canGetAgentSandbox: () => globalContext.canGetAgentSandbox,
    getAgentSandbox: () => globalContext.getAgentSandbox(),
    sendToAgent: (params, options) => globalContext.sendToAgent(params, options),
    subscribeReady: listener => globalContext.events.on('lowcodeViewReady', () => listener()),
    subscribeVibing: listener => globalContext.events.on('vibing', listener),
    subscribeDebugState: listener => globalContext.lowcodeViewStateEvents.on('change', () => listener(), false),
    subscribeVersions: listener => globalContext.versionStateEvents.on('change', listener, false),
    getDebugState: () => globalContext.lowcodeViewState,
    getHistory: () => globalContext.history,
    getVersion: () => globalContext.version,
    setBottomTab: tab => globalContext.setBottomTab(tab),
    setTasksContent: content => context.setTasksContent(content),
    clearLogs: () => globalContext.clearLogs(),
    updateFile: update => context.updateFile(update),
    saveManualVersion: files => context.saveManualVersion(files),
    saveVisualEditVersion: (files, type) => context.saveVisualEditVersion(files, type),
    rollback: id => globalContext.rollback?.(id),
    getWorkspace: () => config.getWorkSpace(),
    createTaskPanelHost: createMyBricksHost,
  };
}

const errorSet = new Set();
function getDebugEnvOptions(data: any) {
  const envNames: string[] = data?._debugEnvs ?? [];
  const disallowedDebugEnvs = new Set(config.getDisallowedDebugEnvs());
  const debugEnvOptions: { label: string; value: string }[] = [];

  if (!disallowedDebugEnvs.has('prod')) {
    debugEnvOptions.push({label: getI18n({ zh: '正式环境', en: 'Production' }), value: 'prod'});
  }

  if (envNames.includes('mock') && !disallowedDebugEnvs.has('mock')) {
    debugEnvOptions.unshift({label: getI18n({ zh: '测试环境', en: 'Test' }), value: 'mock'});
  }

  envNames.forEach(name => {
    if (name !== 'mock' && name !== 'prod' && !disallowedDebugEnvs.has(name)) {
      debugEnvOptions.push({label: name, value: name});
    }
  });

  return debugEnvOptions;
}

function getDefaultDebugEnv(data: any) {
  const defaultDebugEnv = config.getDefaultDebugEnv()
  const debugEnvOptions = getDebugEnvOptions(data)

  if (defaultDebugEnv && debugEnvOptions.find((item: any) => item.value === defaultDebugEnv)) {
    return defaultDebugEnv
  }

  return debugEnvOptions[0]?.value ?? 'prod';
}

export interface HooksProps extends Props {
  context: Pick<typeof import('../context').default,
    'component' | 'notifyChanged' | 'audit' | 'updateFile' |
    'setTasksContent' | 'saveManualVersion' | 'saveVisualEditVersion' |
    'tasksContent' | 'tasksEvents' | 'notifyUserTaskInfo'>;
}

export function buildHooks(props: HooksProps) {
  const { context } = props;
  const lowcodeViewServices = createLowcodeViewServices(context);
  const frontendMode = config.getFrontendMode()
  const hooks = {}
  if (frontendMode === 'gui_card') {
    Object.assign(hooks, buildGuiCardHooks())
  } else {
    Object.assign(hooks, buildPrototypeHooks())
  }
  return {
    '@error': (err: Error) => {
      const events = context.component!.events
      events.emit('runtimeError', err)
    },

    '@lowcode': {
      render(params: any, plugins: any) {
        globalContext.plugins = plugins;
        return <LowcodeView
          id={params.model.runtime.id}
          getFiles={() => params.data.files ?? []}
          getTaskVersionIds={() => params.data.taskVersionIds}
          services={lowcodeViewServices}
        />;
      },
      useCSS() {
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
      },
    },

    '@getDocs'(params: any) {
      return {}
      // let result: any = {};

      // try {
      //   const themesData = params?.data?.themes;
      //   if (themesData) {
      //     const activeTheme = themesData.themes?.find((t: any) => t.id === themesData.activeThemeId) || themesData.themes?.[0];
      //     if (activeTheme?.vars) {
      //       (window as any).MYBRICKS_AICOM_THEME_VARIABLES = activeTheme.vars;
      //     }
      //   }
      // } catch (e) {
      //   // console.error('[@getDocs syncTheme error]', e);
      // }

      // try {
      //   const mdCompiled = params.data.files.find((file: any) => file.fileName === 'README.md')?.compiled;
      //   if (mdCompiled) {
      //     const focusElement = params.focusArea.ele;
      //     const parentElement = focusElement.closest('[data-widget-name]');
      //     if (parentElement) {
      //       const widgetName = parentElement.getAttribute('data-widget-name');
      //       const docs = mdCompiled[widgetName];
      //       if (docs) {
      //         result['title'] = docs.title;
      //         result['summary'] = docs.summary;
      //         result['type'] = focusElement.getAttribute('data-zone-type');
      //         const events = focusElement.getAttribute('data-zone-events');
      //         if (events) {
      //           const eventsArray = JSON.parse(events);
      //           result['events'] = eventsArray.reduce((acc: any[], eventId: string) => {
      //             const found = docs.events?.find((event: any) => event.id === eventId);
      //             if (found) acc.push(found);
      //             return acc;
      //           }, []);
      //         }
      //       }
      //     }
      //   }
      // } catch (e) {
      //   // console.error('[@getDocs error]', e);
      // }

      // return result;
    },

    '@getThemes'(_params: any) {
      return [
        {
          varName: 'primary',
          varTitle: '主色调',
          value: {
            get: (_p: any) => 'red',
            set: (_p: any, _v: any) => {
            },
          },
        },
      ];
    },

    '@debug'(params: any, stop: any) {
      const events = context.component!.events;
      const onDebug = config.getOnDebug()
      if (stop) {
        events.emit('debugTarget', undefined);
        onDebug(false)
        return;
      }
      onDebug(true)
      const page = params.focusArea.ele.closest('[data-desn-page]');
      const pageIndex = page?.getAttribute('data-desn-page');

      if (pageIndex) {
        const pageBCR = page.getBoundingClientRect();
        const rootEl = page.closest('[data-com-title]');
        const rootBCR = rootEl.getBoundingClientRect();
        const rootComputedStyle = window.getComputedStyle(rootEl);

        const paddingLeft = parseFloat(rootComputedStyle.paddingLeft || '0');
        const paddingRight = parseFloat(rootComputedStyle.paddingRight || '0');
        const paddingTop = parseFloat(rootComputedStyle.paddingTop || '0');
        const borderLeft = parseFloat(rootComputedStyle.borderLeftWidth || '0');
        const borderTop = parseFloat(rootComputedStyle.borderTopWidth || '0');

        const layoutWidth = rootEl.offsetWidth;
        events.emit('debugTarget', {
          type: 'page',
          pageIndex,
          filename: page.getAttribute('data-zone-filename'),
          showType: page.getAttribute('data-zone-show-type'),
          style: {
            transform: `scale(1) translate(${(pageBCR.left - rootBCR.left) / (rootBCR.width / layoutWidth) - borderLeft - paddingLeft}px, ${(pageBCR.top - rootBCR.top) / (rootBCR.width / layoutWidth) - borderTop - paddingTop}px)`,
            width: params.data?.frameStyle?.width ?? page.offsetWidth,
          },
          rootStyle: {
            width: layoutWidth - paddingLeft - paddingRight,
            height: 'fit-content',
          },
        });
      }

      if (['lingstyle-extension'].includes(frontendMode)) {
        return
      }

      const data = context.component!.params?.data;
      const debugEnvOptions = getDebugEnvOptions(data);
      // 默认使用第一个可用环境
      data._activeDebugEnv = getDefaultDebugEnv(data)
      const defaultEnvIndex = debugEnvOptions.findIndex((item) => item.value === data._activeDebugEnv)
      const defaultEnv = debugEnvOptions[defaultEnvIndex]
      debugEnvOptions.splice(defaultEnvIndex, 1)
      debugEnvOptions.unshift(defaultEnv)

      return debugEnvOptions;
    },

    '@setDebugEnv'(ctx: any, option: { label: string; value: string }) {
      const aiComParams = context.component!.params;
      if (!aiComParams?.data) return;
      const debugEnvOptions = getDebugEnvOptions(aiComParams.data);
      const fallbackEnv = getDefaultDebugEnv(aiComParams.data);
      const nextEnv = debugEnvOptions.some(({value}) => value === option?.value) ? option.value : fallbackEnv;

      aiComParams.data._activeDebugEnv = nextEnv;
      context.notifyChanged();
    },

    '@viewCode'(params: any) {
      const ele = params.focusArea.ele
      const dataLoc = ele.closest('[data-loc]')?.getAttribute('data-loc');
      if (dataLoc) {
        const loc = JSON.parse(dataLoc);
        const {codeLine, files} = loc;
        if (codeLine && files?.jsx) {
          const {start, end} = codeLine;
          lowcodeViewEvents.emit('viewCode', {fileName: files.jsx, codeLine: [start, end]});
          return true
        } else {
          // console.error('[@viewCode] 请重新编译jsx，支持codeLine/files', params);
        }

        return false
      }

      const filename = ele.dataset.zoneFilename
      if (filename) {
        lowcodeViewEvents.emit('viewCode', {fileName: filename});
        return true
      }
      return false
    },

    '@openDocs'() {
      const events = context.component!.events
      setTimeout(() => {
        events.emit('openDocs', () => {});
      }, 300)
    },

    '@showPage'(id) {
      const data = context.component!.params.data
      if (!data._showPages) {
        data._showPages = [id]
      } else {
        if (!data._showPages.includes(id)) {
          data._showPages = data._showPages.concat(id)
        }
      }
    },
    '@hidePage'(id) {
      const data = context.component!.params.data
      const index = data._showPages.find((item) => item === id)
      data._showPages.splice(index, 1)
      data._showPages = [...data._showPages]
    },
    '@openPage'(_, params) {

    },
    '@resizePage'(hookContext, params) {
      const { id, width, height } = params

      if (frontendMode === 'lingstyle-skill') {
        const data = context.component!.params!.data;
        data._canvas = {
          style: {
            width,
            height
          }
        }
        return
      }

      if (['default', 'prototype'].includes(frontendMode)) {
        const data = context.component!.params!.data;
        if (!data._canvas[id]) {
          data._canvas[id] = {
            style: {
              width,
              height
            }
          }
        } else {
          data._canvas[id].style = {
            width,
            height
          }
        }
        prototype.events.emit(id, {
          id,
          type: 'style',
          value: {
            width,
            height
          }
        })
      }
    },
    async '@auditPage'(hookContext, params) {
      type AuditPageOptionKey = 'events' | 'services' | 'crScope' | 'store' | 'crComplete';

      type AuditPageOptions = Partial<Record<AuditPageOptionKey, boolean>>;

      const auditPageOptionLabels: Array<[AuditPageOptionKey, string]> = [
        ['events', auditPageI18n.events()],
        ['services', auditPageI18n.services()],
        ['crScope', auditPageI18n.crScope()],
        ['store', auditPageI18n.store()],
        // ['crComplete', '完成度']
      ];

      function getAuditPageMessage(options: AuditPageOptions = {}) {
        return auditPageOptionLabels
          .filter(([key]) => options[key])
          .map(([, label]) => label);
      }
      const {
        options = {},
        onComplete,
        onError,
      } = params as {
        options?: AuditPageOptions;
        onComplete: () => void;
        onError: () => void;
      };

      const message = getAuditPageMessage(options);
      const ele = hookContext.focusArea.ele;
      const agentMessage = auditPageI18n.message(`${ele.dataset.zoneTitle}(${ele.dataset.zoneFilename})`, message);

      return new Promise<ReturnType<typeof context.audit.get>>((resolve, reject) => {

        agentTurnLifecycle.register(globalContext.agentId, (turn) => {
          try {
            if (turn?.status === 'success') {
              resolve(context.audit.get({
                type: 'canvas',
                tsx: ele.dataset.zoneFilename,
                valueKeys: ['events', 'services', 'state', 'store', 'jsDoc']
              }))
              onComplete()
              return
            }
            onError()
          } catch (error) {
            console.error('@auditPage', error)
            reject(error)
            onError()
          }
        })
        globalContext.sendToAgent({
          message: agentMessage,
          aiRole: 'fast',
        });
      })

      // type AuditPageOptionKey = 'events' | 'services' | 'crScope' | 'store' | 'crComplete';

      // type AuditPageOptions = Partial<Record<AuditPageOptionKey, boolean>>;

      // const auditPageOptionLabels: Array<[AuditPageOptionKey, string]> = [
      //   ['events', '事件'],
      //   ['services', '接口'],
      //   ['crScope', '变更影响'],
      //   ['store', '状态'],
      //   // ['crComplete', '完成度']
      // ];

      // function getAuditPageMessage(options: AuditPageOptions = {}) {
      //   return auditPageOptionLabels
      //     .filter(([key]) => options[key])
      //     .map(([, label]) => label)
      //     .join('、');
      // }
      // const {
      //   options = {},
      //   onComplete,
      //   onError,
      // } = params as {
      //   options?: AuditPageOptions;
      //   onComplete: () => void;
      //   onError: () => void;
      // };

      // const message = getAuditPageMessage(options);
      // const detail = message ? `的${message}文档` : '文档';
      // const ele = hookContext.focusArea.ele;
      // const agentMessage = `使用 audit-power 来更新${ele.dataset.zoneTitle}(${ele.dataset.zoneFilename})${detail}`;

      // agentTurnLifecycle.register(globalContext.agentId, (turn) => {
      //   if (turn?.status === 'success') {
      //     return onComplete()
      //   }
      //   return onError()
      // })
      // globalContext.sendToAgent({
      //   message: agentMessage,
      //   aiRole: 'fast',
      // });
    },
    async '@getDoc'(params, valueKeys) {
      // console.log('@getDoc:hookContext', params, valueKeys)
      const ele = params.focusArea.ele
      const tag = ele.getAttribute('data-canvas-tag')
      const loc = tag ? null : getClosestDomLoc(ele)

      let auditParams: any = {}

      if (!tag) {
        auditParams = {
          loc: loc,
          parentLoc: ele.getAttribute('data-parent-loc'),
          widgetName: ele.closest('[data-widget-name]')?.getAttribute('data-widget-name'),
          tsx: loc?.files.jsx,
          pageTsx: ele.closest('[data-canvas-tag]')?.getAttribute('data-canvas-tag')?.split(':')[1],
          type: 'dom',
          valueKeys
        }
      } else {
        auditParams = {
          tsx: tag.split(':')[1],
          type: 'canvas',
          valueKeys
        }
      }

      const result = context.audit.get(auditParams)

      return result

      // const loc = getClosestDomLoc(params.focusArea.ele)
      // if (!loc) {
      //   return Promise.resolve({
      //     createTime: new Date().getTime(),
      //     content: ''
      //   })
      // }
      // const data = context.component!.params!.data;
      // if (!data._docs) {
      //   data._docs = {}
      // }
      // const { files, codeLine } = loc;
      // const key = `[data-loc*='${escapeCssAttributeValue(files.jsx)}']` + `[data-loc*='${escapeCssAttributeValue(`"codeLine":{"start":${codeLine.start},"end":${codeLine.end}}`)}']` + ':not([data-wrap-container])'

      // if (!data._docs[key]) {
      //   return Promise.resolve({
      //     createTime: new Date().getTime(),
      //     content: ''
      //   })
      // }
      
      // const doc = data._docs[key]
      // if (typeof doc === 'string') {
      //   const createTime = new Date().getTime()
      //   data._docs[key] = {
      //     createTime,
      //     content: doc
      //   }

      //   return Promise.resolve(data._docs[key])
      // }

      // return Promise.resolve(doc)
    },
    '@updateDoc'(params, { onComplete }) {
      const loc = getClosestDomLoc( params.focusArea.ele)
      if (!loc) {
        return ''
      }
      const data = context.component!.params!.data;
      if (!data._docs) {
        data._docs = {}
      }
      const { files, codeLine } = loc;
      const key = `[data-loc*='${escapeCssAttributeValue(files.jsx)}']` + `[data-loc*='${escapeCssAttributeValue(`"codeLine":{"start":${codeLine.start},"end":${codeLine.end}}`)}']` + ':not([data-wrap-container])'
      return updateDoc(params, { onComplete }, {
        tempDirectory: '.agent/temp',
        async readReport(filePath) {
          const file = data.files.find((file) => file.fileName === filePath)
          return file ? decodeURIComponent(file.source) : undefined
        },
        async removeReport(filePath) {
          context.updateFile({ fileName: filePath, type: 'delete' })
        },
        async saveDoc(doc) {
          data._docs[key] = doc
        },
      })
    },
    async '@getComments'(hookContext) {
      const data = context.component!.params.data;
      const noteRender = data._noteRender

      if (!noteRender) {
        return []
      }

      const tag = hookContext.focusArea.ele.getAttribute('data-canvas-tag')

      return Object.entries(data._noteRender)
        .filter(([key, value]: any) => {
          return key.startsWith(`[data-canvas-tag='${tag}']`) && value?.length
        })
        .map(([key, value]: any) => {
          return {
            refSelector: key,
            ...value[0],
            type: value.find(({ type }) => type === 'todo') ? 'todo' : 'default'
          }
        })
    },
    ...(['default', 'prototype'].includes(frontendMode) ? {
      async '@createZoneStatus'(ele) {
        console.log('@createZoneStatus:ele', ele)
        // const pagePath = ele.getAttribute('data-desn-page') ?? ele.closest('[data-desn-page]')?.getAttribute('data-desn-page')
        // const componentId = context.component!.params.id
        // agentTurnLifecycle.register(globalContext.agentId, () => {
        //   notifyPageStatuses([pagePath])
        // })

        // globalContext.sendToAgent({
        //   message: `参考 mybricks 使用指南「画布展示状态覆盖与交互脚本」，分析当前画布（画布标识：${pagePath ?? '待确认'}）内的组件，接入有意义的展示状态覆盖，并为当前画布编写交互脚本。处理范围仅限当前画布，不扩展到其他页面或独立渲染的浮层画布。`,
        // })
        const tag = ele.getAttribute('data-canvas-tag')
        const componentId = context.component!.params.id
        globalContext.sendToAgent({
          // message: `[$mbs-template:generate-page-states]模拟路由「${pagePath}」对应页面的状态。`,
          message: `[$mbs-template:generate-page-states] 模拟画布「${tag}」的状态`,
          // message: `对于画布（画布标识：${tag}）\n\n` + 
          // `1. 清空当前画布已有的状态覆盖代码和对应的 .yaml 文件内容\n` + 
          // `2. 根据原始代码进行分析编写状态覆盖代码和交互脚本\n` + 
          // `注意：处理范围仅限当前画布，不扩展到其他页面或独立渲染的浮层画布。`,
          // message2: `基于 mybricks 使用指南「画布展示状态覆盖与交互脚本」，分析当前画布（画布标识：${tag}）内的组件，编写状态覆盖与交互脚本，执行步骤如下：\n\n` + 
          // `1. 清空当前画布已有的状态覆盖代码和对应的 .yaml 文件内容\n` + 
          // `2. 根据原始代码进行分析编写状态覆盖代码和交互脚本\n` + 
          // `注意：处理范围仅限当前画布，不扩展到其他页面或独立渲染的浮层画布。`
        })
      },
    } : {}),
    ...hooks
  };
}
