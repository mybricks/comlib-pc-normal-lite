import updateText from './updateText'
import deleteDom from './deleteDom'
import moveDom from './moveDom'
import duplicate from './duplicate'
import insert from './insert'
import attribute from '../../../../mix/editors/setSegment/attribute'
import type { SegmentContextProps } from '../../../../mix/editors/setSegment'

export default function ({ context }: SegmentContextProps) {
  return function (_, type, options) {
    console.log('updateSegment', { type, options })
    if (type === 'setAttribute' || type === 'removeAttribute') {
      return attribute(type, options, { context })
    } else if (type === 'updateText') {
      return updateText(options, { context })
    } else if (type === 'delete') {
      return deleteDom(options, { context })
    } else if (type === 'cutTo') {
      return moveDom(options, { context })
    } else if (type === 'duplicate') {
      return duplicate(options, { context })
    } else if (type === 'insert') {
      return insert(options, { context })
    }
  }
}
