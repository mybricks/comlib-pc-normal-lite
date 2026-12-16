import globalContext from '../../../../mix/global-context'
import myContext from '../../context'
import { agentTurnLifecycle } from '../../../../mix/sandbox/agent-turn-lifecycle'
import { notifyLocalPageStatuses } from '../../runtime/page-status'
import { getPagePathWithBase } from '../../runtime/page-path'

export default function(props) {
  return {
    async '@createZoneStatus'(ele) {
      const iframeSrc = ele.dataset.iframeSrc
      const iframePath = ele.dataset.iframePath
      const pagePath = getPagePathWithBase(iframePath)

      agentTurnLifecycle.register(globalContext.agentId, async () => {
        await notifyLocalPageStatuses([{ path: iframePath, src: iframeSrc }], true)
      })
      globalContext.sendToAgent({
        // '[$mbs-template:git-push] 请帮我提交代码，推送到远端仓库'
        message: `[$mbs-template:generate-page-states]模拟路由「${pagePath}」对应页面的状态。`,
      })
    }
  }
}
