import type { Props, Actions } from './types';
import type { StyleContextProps } from './style/context';
import type { buildExportCodeConfig, ExportCodeProps } from './configs/exportCode';
import type { buildPagePanel, PagePanelProps } from './configs/pagePanel';
import type { buildGuiCardPromptItems } from './configs/guiCard';
import type { buildHooks, HooksProps } from './hooks';
import type { genStyleValue, genSvgResizer } from './styleProxy';
import type { buildImgEditorItems } from './configs/ImgEditor';
import type { buildSvgEditorItems } from './configs/SvgEditor';
import type { buildIconEditorItems } from './configs/IconEditor';
import type undoRedo from './undoRedo';
import type setSegment from './setSegment';
import type { SetSegmentProps } from './setSegment';
import type setStyle from './style/setStyle'
import type resizer from './style/resizer'
import type getLocalIframeEditors from '../../platforms/local-iframe/editors'
import { getClosestDomLoc, escapeCssAttributeValue } from '../../helpers/dom';

export interface EditorsDependencies {
  context: ExportCodeProps['context'] & HooksProps['context'] & StyleContextProps['context'] & SetSegmentProps['context'] & PagePanelProps['context'] & {
    setComponent: (component: { params: Props; actions: Actions }) => void;
  };
  getFrontendMode: () => string;
  buildExportCodeConfig: typeof buildExportCodeConfig;
  buildPagePanel: typeof buildPagePanel;
  buildGuiCardPromptItems: typeof buildGuiCardPromptItems;
  buildHooks: typeof buildHooks;
  genStyleValue: typeof genStyleValue;
  genSvgResizer: typeof genSvgResizer;
  buildImgEditorItems: typeof buildImgEditorItems;
  buildSvgEditorItems: typeof buildSvgEditorItems;
  buildIconEditorItems: typeof buildIconEditorItems;
  undoRedo: typeof undoRedo;
  setSegment: typeof setSegment;
  setStyle: typeof setStyle;
  resizer: typeof resizer;
  getLocalIframeEditors: typeof getLocalIframeEditors;
}

function scopeNoteRenderSelector(ele: Element, selector: string) {
  const canvasTag = ele.closest('[data-canvas-tag]')?.getAttribute('data-canvas-tag')
  if (canvasTag == null) {
    return selector
  }

  const canvasSelector = `[data-canvas-tag='${escapeCssAttributeValue(canvasTag)}']`
  return `${canvasSelector} ${selector}`
}

/** 创建编辑器入口；宿主能力由调用方注入，不读取全局 context。 */
export function createEditors(dependencies: EditorsDependencies) {
  const {
    context,
    getFrontendMode,
    buildExportCodeConfig,
    buildPagePanel,
    buildGuiCardPromptItems,
    buildHooks,
    genStyleValue,
    genSvgResizer,
    buildImgEditorItems,
    buildSvgEditorItems,
    buildIconEditorItems,
    undoRedo,
    setSegment,
    setStyle,
    resizer,
    getLocalIframeEditors,
  } = dependencies;

  return function getEditors(props: Props, actions: Actions) {
    const comId = props.id;
    const focusAreaConfigs = {};
    const exportCodeConfig = buildExportCodeConfig({ ...props, context });
    context.setComponent({ params: props, actions });

    const frontendMode = getFrontendMode()

    // if (frontendMode === 'react-native') {
    //   return getEditors()
    // }


    if (getFrontendMode() === 'gui_card') {
      const projectItems = buildGuiCardPromptItems();
      // const uiItems = [
      //   ...exportCodeConfig,
      // ]
      // // 应用没配置
      // if (!focusAreaConfigs[':root']) {
      //   focusAreaConfigs[':root'] = 
      // }

      // focusAreaConfigs[':root']= ({}, cate0, cate1, cate2) => {
      //   cate0.title = ''
      //   cate0.items = [
      //     {
      //       items: projectItems,
      //     },
      //   ]

      //   cate1.title = 'UI',
      //   cate1.items = [
      //     {
      //       items: uiItems
      //     }
      //   ]
      // }

      if (!focusAreaConfigs[':root']) {
        focusAreaConfigs[':root'] = { items: [...projectItems] };
      } else {
        focusAreaConfigs[':root'].items.push(...projectItems);
      }
    } else {
      const rootItems = exportCodeConfig;
      if (!focusAreaConfigs[':root']) {
        focusAreaConfigs[':root'] = { items: [...rootItems] };
      } else {
        focusAreaConfigs[':root'].items.push(...rootItems);
      }
    }

    if (getFrontendMode() === 'local-iframe') {
      delete focusAreaConfigs[':root']
    }

    if (getFrontendMode() === 'local-iframe') {
      return getLocalIframeEditors({ ...props, context })
    }

    return {
      ...focusAreaConfigs,
      ...buildHooks({ ...props, context }),
      '[data-zone-type=page]': buildPagePanel({ ...props, context }),
      '[data-zone-type=skill]': {
        title: '技能',
        items: [],
      },
      '[data-library-source]': {},
      // 这里同时还兼容了三方库组件
      '[class],[data-zone-noselector]': {
        items: [
          {
            title: '',
            type: 'noteRender',
            value: {
              get(params) {
                const data = context.component!.params.data;
                if (!data._noteRender) {
                  data._noteRender = {}
                }
                const ele = params.focusArea.ele
                const loc = getClosestDomLoc(ele)
                if (!loc) {
                  return []
                }
                const { files, codeLine } = loc;
                const codeLineValue = `"codeLine":{"start":${codeLine.start},"end":${codeLine.end}}`
                const locKey = `[data-loc*='${escapeCssAttributeValue(files.jsx)}']` + `[data-loc*='${escapeCssAttributeValue(codeLineValue)}']` + ':not([data-wrap-container])'
                const key = scopeNoteRenderSelector(ele, locKey)

                return data._noteRender[key] || []
              },
              set(params, value) {
                const data = context.component!.params.data;
                const loc = getClosestDomLoc(params.focusArea.ele)
                if (!loc) {
                  return []
                }
                const { files, codeLine } = loc;
                const codeLineValue = `"codeLine":{"start":${codeLine.start},"end":${codeLine.end}}`
                const locKey = `[data-loc*='${escapeCssAttributeValue(files.jsx)}']` + `[data-loc*='${escapeCssAttributeValue(codeLineValue)}']` + ':not([data-wrap-container])'
                const key = scopeNoteRenderSelector(params.focusArea.ele, locKey)

                if (!data._noteRender) {
                  data._noteRender = {}
                }
                data._noteRender[key] = value
                context.component?.actions.notifyChanged("_noteRender", 'update', {
                  comments: Object.entries(data._noteRender)
                    .filter(([key, value]: any) => {
                      return value?.length
                    })
                    .map(([key, value]: any) => {
                      return {
                        refSelector: key,
                        ...value[0],
                        type: value.find(({ type }) => type === 'todo') ? 'todo' : 'default'
                      }
                    }),
                })
              }
            }
          },
        ]
      },
      '[data-zone-icon]': {
        items: buildIconEditorItems(comId, { context }),
      },
      'img': {
        items: buildImgEditorItems(comId, { context }),
      },
      // 带 data-zone-icon 的 SVG 已有专用图标面板，尺寸调整仍适用于页面内所有 SVG。
      '[data-zone-type="page"] svg:not([data-zone-icon])': {
        items: buildSvgEditorItems(comId, { context }),
      },
      '[data-zone-type="page"] svg': {
        items: [genSvgResizer({ context })],
      },
      // 为带有[data-zone-icon]的三方图标的svg节点增加样式面板
      '[data-zone-type="page"] [data-zone-icon] svg:not([class],[data-zone-noselector],[data-zone-selector])': {
        items: [
          {
            title: '样式',
            type: '_style',
            autoOptions: true,
            valueProxy: genStyleValue({ ...props, context }),
          },
        ]
      },
      '[class]': {
        items: [
          {
            title: '样式',
            type: '_style',
            autoOptions: true,
            valueProxy: genStyleValue({ ...props, context }),
          },
        ]
      },
      '[data-zone-noselector]': {
        items: [
          {
            title: '样式',
            type: '_style',
            autoOptions: true,
            valueProxy: genStyleValue({ ...props, context }),
          },
        ]
      },
      '[data-zone-selector]': {
        items: [
          {
            title: '样式',
            type: '_style',
            autoOptions: true,
            valueProxy: genStyleValue({ ...props, context }),
          },
          resizer({ context }),
        ]
      },
      ...(frontendMode === 'react-native' ? {
        '[style]': {}
      } : {}),
      ...undoRedo(),
      ...setStyle({ context }),
      ...setSegment({ context }),
      '@getCode'() {
        return context.component?.params.data.files.map(({ fileName, source }) => {
          return {
            path: fileName,
            content: decodeURIComponent(source)
          }
        })
      },
      '@setCode'(params: {
        /** 相对于组件文件根目录的文件路径，例如 pages/Home/index.tsx */
        path: string;
        /** 未编码的源码内容；删除文件时可省略 */
        content: string;
        type: 'update' | 'delete';
      }) {
        context.updateFile({
          fileName: params.path,
          content: params.content,
          type: params.type,
        });
      }
    };
  }
}
