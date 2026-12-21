interface ConnectionDeleteParams {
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

export default function connectionDelete(params: ConnectionDeleteParams) {
  console.log('connectionDelete:params', params)
  return true
}