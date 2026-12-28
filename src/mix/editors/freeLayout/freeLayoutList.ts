export function isFreeLayoutListItem(element: Element) {
  const parent = element.parentElement?.localName
  return element.localName === 'li' && (parent === 'ul' || parent === 'ol')
}

function listNumber(value: string | null) {
  const match = /^\s*[+-]?\d+/.exec(value ?? '')
  if (match && Number.isSafeInteger(Number(match[0]))) return Number(match[0])
}

/** 原生 list-item 计数：保留 start、reversed 和单项 value。 */
export function readFreeLayoutListOrdinals(parent: Element) {
  const view = parent.ownerDocument.defaultView
  const items = Array.from(parent.children).filter(child =>
    view?.getComputedStyle(child).display.includes('list-item'),
  )
  const ordered = parent.localName === 'ol'
  const reversed = ordered && parent.hasAttribute('reversed')
  let ordinal = listNumber(ordered ? parent.getAttribute('start') : null) ??
    (reversed ? items.length : 1)
  return new Map(items.map(child => {
    if (child.localName === 'li')
      ordinal = listNumber(child.getAttribute('value')) ?? ordinal
    const value = ordinal
    ordinal += reversed ? -1 : 1
    return [child, value]
  }))
}
