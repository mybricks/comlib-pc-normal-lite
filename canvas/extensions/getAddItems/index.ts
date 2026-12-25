import { BASIC_COM_NS, getExtensionNodes } from '../../global/extension-nodes';

export default function () {
  const res = getExtensionNodes().map(({ type, title }) => ({
    type,
    comNS: BASIC_COM_NS,
    title,
  }));

  console.log('@getAddItems', res)

  return res
}
