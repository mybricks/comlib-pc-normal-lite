import { Events } from '../utils/events'

/** 应用级共享状态与事件，不依赖组件实例缓存 context。 */
class GlobalContext {
  readonly events = new Events<{
    vibing: boolean
  }>()
}

const globalContext = new GlobalContext()
export default globalContext
