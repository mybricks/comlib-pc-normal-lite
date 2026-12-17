import { getMixContext, getMixProps } from '../context';
import { createContextEditors } from '../../../src/mix/editors';
import type { Props, Actions } from '../../../src/mix/editors/types';

export default function (props: Props, actions: Actions) {
  const context = getMixContext(props);
  return createContextEditors(context)(getMixProps(props), actions);
}
