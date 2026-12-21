import { canvasConfigs } from '../../global/canvas-config';
import canvasContext from '../../global/canvasContext'
import { getMarkdownContext, getMarkdownProps } from '../context'

export default function(props: any, actions: any) {
  canvasContext.ensureComponentCanvas(props.id, canvasConfigs.markdown.canvasType)
  const context = getMarkdownContext(props)
  context.setComponent({ params: getMarkdownProps(props), actions })
  return {
    '*': {
      // *:not(hr)
      // items: [
      //   {
      //     title: '测试 *',
      //     type: 'button',
      //     value: {
      //       get() {

      //       },
      //       set() {

      //       }
      //     }
      //   },
      // ]
    },
  }
}
