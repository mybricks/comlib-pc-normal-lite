import { BASIC_COM_NS, getExtensionNodes } from '../../global/extension-nodes';

export default function () {
  const res = getExtensionNodes().map(({ type, title, inputs, outputs }) => ({
      type,
      comNS: BASIC_COM_NS,
      title,
      inputs: inputs ?? [],
      outputs: outputs ?? [],
    }));

  console.log('@getAddItems', res)

  return res
}
