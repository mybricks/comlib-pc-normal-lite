import canvasContext from '../../global/canvasContext';

interface DeleteSlotParams {
  /** 删除组件的 id */
  comId: string;
}

export default function ({ comId }: DeleteSlotParams): void {
  canvasContext.deleteComponent(comId);
}
