import canvasContext from '../../global/canvasContext';
import { Context } from '../../../src/mix/context/next';
import { createContextEditors } from '../../../src/mix/editors';
import type { Props, Actions } from '../../../src/mix/editors/types';

export default function (props: Props, actions: Actions) {
  console.log("editor")
  let context = canvasContext.getComponentContext(props.id);
  if (!context) {
    if (!canvasContext.getComponentData(props.id)) {
      canvasContext.setComponentData(props.id, props.data);
    }
    context = new Context();
    canvasContext.setComponentContext(props.id, context);
  }

  const componentProps: Props = {
    ...props,
    get data() {
      return canvasContext.getComponentData(props.id);
    },
  };

  return createContextEditors(context)(componentProps, actions);
}
