import canvasContext from '../../global/canvasContext';
import type { Connection } from '../../global/component-data';

export default function connectionCreate(params: Connection): boolean {
  canvasContext.createConnection(params);
  return true;
}
