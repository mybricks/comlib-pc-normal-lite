import canvasContext from './global/canvasContext';

interface LoadParams {
  /**
   * key：组件id
   * value：组件data 数据源
   */
  data: Record<string, any>
}

export default function(params: LoadParams) {
  console.log('@load', params)
  canvasContext.setComponentDataSource(params.data);
}
