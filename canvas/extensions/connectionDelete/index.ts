import canvasContext from '../../global/canvasContext';
import type { Connection } from '../../global/component-data';

export default function connectionDelete(params: Connection): boolean {
  console.log('connectionDelete', params)
  canvasContext.deleteConnection(params);
  return true;
}
