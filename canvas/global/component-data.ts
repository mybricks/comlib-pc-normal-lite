export interface Endpoint {
  comId: string;
  [key: string]: any;
}

export interface Connection {
  from: Endpoint;
  to: Endpoint;
}

export interface ComponentRecord {
  /** 组件可能先初始化数据，随后才建立画布关联。 */
  canvasId?: string;
  /** 尚未初始化时为空，首次挂载沿用宿主传入的数据。 */
  data?: any;
  /** 连接到的目标组件端点。 */
  outputs: Endpoint[];
  /** 连接来源的组件端点。 */
  inputs: Endpoint[];
}
