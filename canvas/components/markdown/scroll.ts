export function scrollParent(element: HTMLElement) {
  let fallback: HTMLElement | null = null
  for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY
    if (/^(auto|scroll|overlay)$/.test(overflow)) {
      if (parent.scrollHeight > parent.clientHeight) return parent
      fallback ??= parent
    }
  }
  return fallback
}

// Rects include the canvas transform, scrollTop and clientHeight do not.
export function relativeTop(element: Element, parent: HTMLElement) {
  const rect = parent.getBoundingClientRect()
  const scale = rect.height / parent.offsetHeight || 1
  return (element.getBoundingClientRect().top - rect.top) / scale - parent.clientTop
}
