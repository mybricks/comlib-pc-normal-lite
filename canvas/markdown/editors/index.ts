import { getMarkdownContext, getMarkdownProps } from '../context'

export default function(props: any, actions: any) {
  console.log('props', props)
  const context = getMarkdownContext(props)
  context.setComponent({ params: getMarkdownProps(props), actions })
  return {}
}
