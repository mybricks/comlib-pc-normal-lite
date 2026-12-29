import './resourceLoader';
import '../../utils/antd';
import context, { config } from '../context';
import { buildExportCodeConfig } from './configs/exportCode';
import { buildPagePanel } from './configs/pagePanel';
import { buildGuiCardPromptItems } from './configs/guiCard';
import { buildHooks } from './hooks';
import { genStyleValue, genSvgResizer } from './styleProxy';
import { buildImgEditorItems } from './configs/ImgEditor';
import { buildSvgEditorItems } from './configs/SvgEditor';
import { buildIconEditorItems } from './configs/IconEditor';
import undoRedo from './undoRedo';
import setSegment from './setSegment';
import setStyle from './style/setStyle'
import resizer from './style/resizer'
import getLocalIframeEditors from '../../platforms/local-iframe/editors'
import type { Props, Actions } from './types';
import { registerResourcesCode } from './registerResourcesCode';
import { createEditors } from './createEditors';
import type { EditorsDependencies } from './createEditors';

export { createEditors } from './createEditors';
export type { EditorsDependencies } from './createEditors';

/** 使用指定组件的 context 创建编辑器入口。 */
export function createContextEditors(context: EditorsDependencies['context']) {
  const getEditors = createEditors({
    context,
    getFrontendMode: () => (context.config ?? config).getFrontendMode(),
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
  });

  return function (props: Props, actions: Actions) {
    registerResourcesCode(props.id, props.name);
    return getEditors(props, actions);
  }
}

export default createContextEditors(context);
