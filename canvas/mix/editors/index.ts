import { canvasConfigs } from '../../global/canvas-config';
import canvasContext from '../../global/canvasContext'
import { getMixContext, getMixProps } from '../context';
import { createContextEditors } from '../../../src/mix/editors';
import type { Props, Actions } from '../../../src/mix/editors/types';

export default function (props: Props, actions: Actions) {
  canvasContext.ensureComponentCanvas(props.id, canvasConfigs.mix.canvasType)
  const context = getMixContext(props);
  return createContextEditors(context)(getMixProps(props), actions);
}
