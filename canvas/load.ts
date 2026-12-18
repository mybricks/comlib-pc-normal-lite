import canvasContext from './global/canvasContext';
import { registerSandbox } from './global/sandbox';

export interface CanvasData {
  /** 项目完整文件系统，source 使用 URI 编码，路径相对项目根目录。 */
  files: Array<{ fileName: string; source: string; [key: string]: any }>;
  /**
   * key：组件 ID；value：所属画布 ID。组件移动或删除时更新此映射。
   * 反向关系按需遍历计算为「画布 ID → 组件 ID 数组」，不重复存储。
   */
  componentCanvasIds: Record<string, string>;
  /** key：组件 ID；value：组件自身的数据；files 是统一文件系统的派生视图。 */
  componentDataSources: Record<string, any>;
  /** 响应式对象允许按需扩展其他字段。 */
  [key: string]: any;
}

export interface LoadParams {
  data: Partial<CanvasData>;
  apiSet: {
    /**
     * app.prototype 对应 type: 'page', comNS: 'mybricks.basic-comlib.ai-mix',
     * markdown.status-quo-analysis 对应 type: 'markdown', comNS: 'mybricks.basic-comlib.ai-markdown',
     */
    createSlot: (params: {
      type: 'page' | 'markdown',
      comNS: 'mybricks.basic-comlib.ai-mix' | 'mybricks.basic-comlib.ai-markdown',
      /** 可以从 canvas.yaml 的 title 取 */
      title: string
    }) => { comId: string }
    /**
     * 删除组件
     */
    deleteSlot: (params: {
      comId: string
    }) => void
  }
}

export default function(params: LoadParams) {
  console.log("load:params", params)
  const { data } = params;
  data.files ??= [];
  data.componentCanvasIds ??= {};
  data.componentDataSources ??= {};
  canvasContext.setComponentDataSource(data as CanvasData, params.apiSet);
  canvasContext.createManifestComponents();

  return registerSandbox();
}
