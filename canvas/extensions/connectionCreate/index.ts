interface ConnectionCreateParams {
  from: {
    comId: string;
    /** 对应outputs的id */
    pinId: string;
  },
  to: {
    comId: string;
    /** 对应inputs的id */
    pinId: string;
  }
}

export default function connectionCreate(params: ConnectionCreateParams) {
  console.log('connectionCreate:params', params)

  return true
}