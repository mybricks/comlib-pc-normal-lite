import { canvasConfigs } from '../../global/canvas-config';
import { BASIC_COM_NS, getExtensionNodes } from '../../global/extension-nodes';

export default function () {
  const builtInItems = Object.values(canvasConfigs).map(({ type, comNS, title, inputs, outputs }) => ({
    type,
    comNS,
    title,
    inputs,
    outputs,
  }));
  const res = [
    ...builtInItems,
    ...getExtensionNodes().map(({ type, title, inputs, outputs }) => ({
      type,
      comNS: BASIC_COM_NS,
      title,
      inputs: inputs ?? [],
      outputs: outputs ?? [],
    })),
  ];

  console.log('@getAddItems', res)

  return res
}
