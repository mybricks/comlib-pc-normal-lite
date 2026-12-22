import { getComponentContext, getComponentProps } from '../global/component-context'
import type { ContextOptions } from '../../src/mix/context/next'
import { exportDesignerToMessage } from './designer'

const options: ContextOptions = {
  designer: {
    exportDesignerToMessage,
  },
}

export function getMarkdownContext(props: any) {
  return getComponentContext(props, options)
}

export { getComponentProps as getMarkdownProps }
