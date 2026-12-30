import type { StyleContextProps } from './context'
import createSetStyleHandler from './helpers/createSetStyleHandler'

export default function ({ context }: StyleContextProps) {
  return {
    /** 画布上各种可视化调整 */
    '@setStyle': createSetStyleHandler(
      (_ctx, params) => params.ele,
      (_ctx, params) => {
        if (params.style) {
          const freeLayout = params.ele?.closest?.('[data-ui-design-content]')
          return Object.entries(params.style).reduce((pre, [key, value]: any) => {
            const signed = key.startsWith('margin') || (freeLayout && /^(top|right|bottom|left)$/.test(key))
            pre[key] = signed ? value : Math.max(value, 0)
            return pre;
          }, {})
        }
        return undefined
      },
      { context },
    ),
  }
}
