import { getBasicContext, getBasicProps } from '../context'

export default function (props: any, actions: any) {
  const context = getBasicContext(props)
  context.setComponent({ params: getBasicProps(props), actions })
  return {}
}
