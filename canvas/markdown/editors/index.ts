import { canvasConfigs } from '../../global/canvas-config';
import canvasContext from '../../global/canvasContext'
import { getMarkdownContext, getMarkdownProps } from '../context'

export default function(props: any, actions: any) {
  console.log('props', props)
  canvasContext.ensureComponentCanvas(props.id, canvasConfigs.markdown.canvasType)
  const context = getMarkdownContext(props)
  context.setComponent({ params: getMarkdownProps(props), actions })
  return {}
}
