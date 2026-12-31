import { BASIC_COM_NS, extensionSkillRegistry } from '../../global/extension-nodes';

export default function () {
  const res = extensionSkillRegistry.getNodes().map(({ id, title }) => ({
    type: id,
    comNS: BASIC_COM_NS,
    title,
  }));

  console.log('@getAddItems', res)

  return res
}
