import { buildHooks, type HooksProps } from '../../../mix/editors/hooks'

export default function (props: HooksProps) {
  return {
    '@lowcode': buildHooks(props)['@lowcode'],
    '[data-zone-noselector]': {}
  }
}