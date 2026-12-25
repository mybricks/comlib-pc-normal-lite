import { Events } from '../../../../events'

export class ProtoType {
  events = new Events<{
    appConfig: any
    viewportId: any
    [key: string]: any
  }>()
}

export default new ProtoType()
