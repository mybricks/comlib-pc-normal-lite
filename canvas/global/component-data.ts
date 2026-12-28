export interface Endpoint {
  comId: string;
  [key: string]: any;
}

export interface Connection {
  from: Endpoint;
  to: Endpoint;
}

export interface ComponentRecord {
  /** 组件关联的画布 ID。 */
  canvasId?: string;
  /** 连接到的目标组件端点。 */
  outputs: Endpoint[];
  /** 连接来源的组件端点。 */
  inputs: Endpoint[];
}
