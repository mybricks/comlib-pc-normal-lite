import canvasContext from './global/canvasContext';
import { registerSandbox } from './global/sandbox';

export interface CanvasData {
  /**
   * key：组件 ID；value：所属画布 ID。组件移动或删除时更新此映射。
   * 反向关系按需遍历计算为「画布 ID → 组件 ID 数组」，不重复存储。
   */
  componentCanvasIds: Record<string, string>;
  /** key：组件 ID；value：组件 data 数据源，files 包含 canvas.yaml，文件名均为完整路径。 */
  componentDataSources: Record<string, any>;
  /** 响应式对象允许按需扩展其他字段。 */
  [key: string]: any;
}

interface LoadParams {
  data: Partial<CanvasData>;
  apiSet: {
    createSlot: () => void
    deleteSlot: () => void
  }
}

export default function(params: LoadParams) {
  console.log("load:params", params)
  const { data } = params;
  data.componentCanvasIds ??= {};
  data.componentDataSources ??= {};
  canvasContext.setComponentDataSource(data as CanvasData);

  // params.apiSet.createSlot({
  //   type: 'page',
  //   comNS: 'mybricks.basic-comlib.ai-mix',
  //   title: '未命名'
  // })

  return registerSandbox();
}
