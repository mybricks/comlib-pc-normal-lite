import globalContext from '../../../../../mix/global-context'
import config from '../../../../../mix/context/config'
import Markdown from '../../../../../../canvas/components/markdown'
import type { CreateMyBricksProps } from '../type'

const components = { Markdown }

export interface SkillSDK {
  components: typeof components
  files: {
    read(path: string): string | undefined
    write(path: string, content: string): void
    watch(path: string, update: () => void): () => void
  }
  sendToAgent(params: { message: string }): unknown
}

/** 设计器预览使用当前项目文件，正式画布节点可由宿主提供 SDK。 */
export function createSDK({ context }: CreateMyBricksProps): SkillSDK {
  return {
    components,
    files: {
      read(path) {
        const file = context.fileSystem?.filesMap[path]?.file
        return typeof file?.source === 'string' ? decodeURIComponent(file.source) : undefined
      },
      write(path, content) {
        context.updateFile({ fileName: path, content })
      },
      watch(path, update) {
        const cancel = context.fileSystem?.events.on('fileChange', ({ filename }) => {
          if (filename === path) update()
        }, false)
        update()
        return () => cancel?.()
      },
    },
    sendToAgent(params) {
      return globalContext.sendToAgent(params)
    },
    ...(context.config ?? config).getSdk(),
  }
}
