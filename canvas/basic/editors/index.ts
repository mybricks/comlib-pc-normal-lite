import { getBasicContext, getBasicProps } from '../context'
import { createContextEditors } from '../../../src/mix/editors'

export default function (props: any, actions: any) {
  const context = getBasicContext(props)
  const basicWebPageEditors = createContextEditors(context)(getBasicProps(props), actions)
  console.log('basicWebPageEditors', basicWebPageEditors)
  return {
    '[data-files-type="web-page"]': basicWebPageEditors
  }
}
