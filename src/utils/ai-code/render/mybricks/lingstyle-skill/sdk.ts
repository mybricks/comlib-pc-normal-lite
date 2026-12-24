import globalContext from '../../../../../mix/global-context'
import type { CreateMyBricksProps } from '../type'

export interface SkillSDK {
  files: {
    read(path: string): string | undefined
    watch(path: string, update: () => void): () => void
  }
  sandToAgent(params: { message: string }): unknown
}

/** 设计器预览使用当前项目文件，正式画布节点可由宿主提供 SDK。 */
export function createSDK({ context }: CreateMyBricksProps): SkillSDK {
  return {
    files: {
      read(path) {
        const file = context.fileSystem?.filesMap[path]?.file
        return typeof file?.source === 'string' ? decodeURIComponent(file.source) : undefined
      },
      watch(path, update) {
        const cancel = context.fileSystem?.events.on('fileChange', ({ filename }) => {
          if (filename === path) update()
        }, false)
        update()
        return () => cancel?.()
      },
    },
    sandToAgent(params) {
      return globalContext.sendToAgent(params)
    },
  }
}
