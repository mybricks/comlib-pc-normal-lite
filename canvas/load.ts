import canvasContext from './global/canvasContext';
import { registerSandbox } from './global/sandbox';

export interface CanvasData {
  /**
   * key：组件 ID；value：所属画布 ID。组件移动或删除时更新此映射。
   * 反向关系按需遍历计算为「画布 ID → 组件 ID 数组」，不重复存储。
   */
  componentCanvasIds: Record<string, string>;
  /** key：组件 ID；value：组件 data 数据源。 */
  componentDataSources: Record<string, any>;
  /** 完整清单路径及原始内容，持久化目录与画布的对应关系。 */
  sourceManifests?: Record<string, { id: string; content: string }>;
  /** 响应式对象允许按需扩展其他字段。 */
  [key: string]: any;
}

interface LoadParams {
  data: Partial<CanvasData>;
}

export default function(params: LoadParams) {
  const { data } = params;
  data.componentCanvasIds ??= {};
  data.componentDataSources ??= {};
  canvasContext.setComponentDataSource(data as CanvasData);
  return registerSandbox();
}
