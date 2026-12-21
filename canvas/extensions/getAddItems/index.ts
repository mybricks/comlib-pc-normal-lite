import { canvasConfigs } from '../../global/canvas-config';

export default function () {
  return Object.values(canvasConfigs).map(({ type, comNS, title, inputs, outputs }) => ({
    type,
    comNS,
    title,
    inputs,
    outputs,
  }));
}
