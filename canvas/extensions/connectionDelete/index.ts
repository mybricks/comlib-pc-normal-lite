import canvasContext from '../../global/canvasContext';
import type { Connection } from '../../global/component-data';

export default function connectionDelete(params: Connection): boolean {
  canvasContext.deleteConnection(params);
  return true;
}
