import type { StyleContextProps } from './context'
import createSetStyleHandler from './helpers/createSetStyleHandler'

export default function ({ context }: StyleContextProps) {
  return {
    /** 画布上各种可视化调整 */
    '@setStyle': createSetStyleHandler(
      (_ctx, params) => params.ele,
      (_ctx, params) => {
        if (params.style) {
          return Object.entries(params.style).reduce((pre, [key, value]: any) => {
            pre[key] = key.startsWith('margin') ? value : Math.max(value, 0)
            return pre;
          }, {})
        }
        return undefined
      },
      { context },
    ),
  }
}
