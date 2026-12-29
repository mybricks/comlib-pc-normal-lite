export interface Endpoint {
  comId: string;
}

export interface Connection {
  from: Endpoint;
  to: Endpoint;
}

/** canvas.yaml 中的对端引用，后续可扩展端口字段。 */
export interface CanvasConnection {
  canvasId: string;
}
