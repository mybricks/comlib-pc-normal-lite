export interface Endpoint {
  comId: string;
  pinId: string;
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
  /** output ID → 目标 inputs */
  outputs: Record<string, Endpoint[]>;
  /** input ID → 来源 outputs */
  inputs: Record<string, Endpoint[]>;
}
