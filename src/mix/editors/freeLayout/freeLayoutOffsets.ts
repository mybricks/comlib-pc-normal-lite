import { generate, parse } from 'css-tree'

const insets = ['top', 'right', 'bottom', 'left'] as const
const margins = [
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
] as const
const offsetProperties = ['translate', ...insets, ...margins] as const
const inlineTextTags =
  /^(a|abbr|b|bdi|bdo|cite|code|del|dfn|em|i|ins|kbd|label|mark|q|s|samp|small|span|strong|sub|sup|time|u|var)$/

type OffsetProperty = (typeof offsetProperties)[number]
type BoxShorthand = 'inset' | 'margin'
type Length = string | number

export type FreeLayoutStyle = {
  position: string
  parentDisplay: string
  blockInFlow: boolean
  blockFlowParent?: Element
  hasOrderDependentBlockLayout?: () => boolean
  tableCell?: boolean
  inlineText?: boolean
  values: Partial<Record<OffsetProperty, string>>
  canUseRelativePosition?: () => boolean
  canUseTransform?: () => boolean
  canOmitRelativeInsets?: () => boolean
  canOmitRelativePosition?: () => boolean
  canOmitTableCellTransform?: () => boolean
}

const structuralPseudo =
  /:(?:(?:first|last|only)-(?:child|of-type)|nth-(?:last-)?(?:child|of-type))\b/i

function orderDependentSelectorScope(selectorText: string) {
  const scopes: string[] = []
  const { children } = parse(selectorText, { context: 'selectorList' })
  for (const selector of children) {
    let orderDependent = false
    let scope = ''
    for (const part of selector.children) {
      const text = generate(part)
      if (part.type === 'PseudoClassSelector' && structuralPseudo.test(text)) {
        // 保留同一 compound 的范围；即使是裸 :first-child 或嵌套在 :not() 里也有效。
        scope += ':is(*)'
        orderDependent = true
      } else {
        scope += text
      }
    }
    if (orderDependent) scopes.push(scope)
  }
  return scopes.join(',')
}

function hasLayoutRule(
  element: Element,
  properties: RegExp,
  orderedChildren = false,
) {
  const root = element.getRootNode() as Document | ShadowRoot
  const sheets = new Set<CSSStyleSheet>()
  const siblings = orderedChildren ? Array.from(element.children) : []
  function matches(rules: CSSRuleList): boolean {
    return Array.from(rules).some(rule => {
      if ('styleSheet' in rule && hasRule((rule as CSSImportRule).styleSheet))
        return true
      if ('selectorText' in rule && 'style' in rule) {
        const { selectorText, style } = rule as CSSStyleRule
        // 删除 style 时也要保留依赖该属性的 CSS 规则。
        const usesStyleAttr = /\[\s*style\b/i.test(selectorText)
        if (
          (!orderedChildren || structuralPseudo.test(selectorText)) &&
          (usesStyleAttr || Array.from(style).some(key => properties.test(key)))
        ) {
          try {
            if (orderedChildren) {
              const scope = orderDependentSelectorScope(selectorText)
              if (scope && siblings.some(child => child.matches(scope))) return true
            } else {
              const selector = selectorText
                .replace(/:(?:hover|active|focus-visible|focus-within|focus)\b/g, '')
                .replace(/\[\s*style\b[^\]]*\]/gi, '')
              if (element.matches(selectorText) || element.matches(selector || '*'))
                return true
            }
          } catch {
            return true
          }
        }
      }
      return 'cssRules' in rule && matches((rule as CSSGroupingRule).cssRules)
    })
  }
  function hasRule(sheet: CSSStyleSheet | null): boolean {
    if (!sheet || sheets.has(sheet)) return false
    sheets.add(sheet)
    try {
      return matches(sheet.cssRules)
    } catch {
      // 无法读取样式表时不能证明改写不受其他规则影响。
      return true
    }
  }
  return [
    ...Array.from(root.styleSheets ?? []),
    ...(root.adoptedStyleSheets ?? []),
  ].some(hasRule)
}

export function getExternalAbsoluteDescendants(element: Element) {
  const view = element.ownerDocument.defaultView
  if (!view) return []
  return Array.from(element.querySelectorAll('*')).flatMap(child => {
    if (view.getComputedStyle(child).position !== 'absolute') return []
    const anchor = (child as HTMLElement).offsetParent
    return anchor && element.contains(anchor) ? [] : [{ child, anchor }]
  })
}

export function readFreeLayoutStyle(
  element: Element,
  style: CSSStyleDeclaration,
) {
  const view = element.ownerDocument.defaultView
  let parent = element.parentElement
  let parentDisplay = parent
    ? (view?.getComputedStyle(parent).display ?? '')
    : ''
  while (parent && parentDisplay === 'contents') {
    parent = parent.parentElement
    parentDisplay = parent ? (view?.getComputedStyle(parent).display ?? '') : ''
  }
  const values: FreeLayoutStyle['values'] = {}
  // Typed OM 保留 auto 和百分比，避免把布局后的像素位置误当成已有声明。
  const computed = element.computedStyleMap?.()
  offsetProperties.forEach(property => {
    const cssName = property.replace(
      /[A-Z]/g,
      letter => `-${letter.toLowerCase()}`,
    )
    const value = computed?.get(cssName)?.toString()
    if (value) values[property] = value
    else if (property === 'translate' && style.translate)
      values[property] = style.translate
  })
  let externalAbsolute: ReturnType<typeof getExternalAbsoluteDescendants> | undefined
  const hasExternalAbsolute = () =>
    (externalAbsolute ??= getExternalAbsoluteDescendants(element)).length > 0
  const canOmitRelativeInsets = () =>
    element.isConnected &&
    style.position === 'relative' &&
    !element.getAnimations?.().length &&
    !hasLayoutRule(element, /^(?:all|position|left|right|top|bottom|inset(?:-.+)?)$/)
  const tableCell =
    /^(td|th)$/.test(element.localName) &&
    style.display === 'table-cell' &&
    parentDisplay === 'table-row'
  // 仅识别原生行内文字，不包含可应用 transform 的图片、SVG 或原生控件。
  const inlineText =
    style.display === 'inline' &&
    element.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
    inlineTextTags.test(element.localName) &&
    !element.childElementCount &&
    !!element.textContent?.trim()
  const blockFlowParent =
    parent &&
    parent === element.parentElement &&
    /^(block|flow-root)$/.test(parentDisplay) &&
    !element.childElementCount &&
    style.clear === 'none' &&
    view?.getComputedStyle(parent).writingMode === 'horizontal-tb' &&
    [style.rotate, style.scale].every(value => !value || value === 'none')
      ? parent
      : undefined
  return {
    position: style.position,
    blockInFlow:
      /^(block|flow-root)$/.test(style.display) && style.cssFloat === 'none',
    parentDisplay,
    blockFlowParent,
    hasOrderDependentBlockLayout: blockFlowParent && (() =>
      hasLayoutRule(
        blockFlowParent,
        /^(?:all|display|position|float|clear|(?:min-|max-)?(?:height|width|block-size|inline-size)|(?:margin|padding|border|font)(?:-.+)?|line-height)$/,
        true,
      )),
    tableCell,
    inlineText,
    values,
    canUseRelativePosition: () =>
      element.isConnected &&
      !!view &&
      (!inlineText || style.zIndex === 'auto') &&
      !hasExternalAbsolute(),
    canOmitRelativeInsets,
    canOmitRelativePosition: () =>
      // relative 本身也可能提供层叠顺序或给后代建立定位基准。
      style.zIndex === 'auto' && element.childElementCount === 0,
    canOmitTableCellTransform: () =>
      tableCell &&
      !element.childElementCount &&
      !element.getAnimations?.().length &&
      [style.translate, style.rotate, style.scale].every(value => !value || value === 'none') &&
      !hasLayoutRule(element, /^(?:all|transform)$/),
    canUseTransform: () =>
      !inlineText &&
      element.isConnected &&
      !!view &&
      !hasExternalAbsolute() &&
      // 新增 transform 也会成为 fixed 后代的定位容器。
      ((!!style.transform && style.transform !== 'none') ||
        (!!style.translate && style.translate !== 'none') ||
        !Array.from(element.querySelectorAll('*')).some(
          child => view.getComputedStyle(child).position === 'fixed',
        )),
  }
}

function splitValues(value: string) {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '(') depth++
    else if (value[index] === ')') depth--
    else if (!depth && /\s/.test(value[index])) {
      if (index > start) parts.push(value.slice(start, index))
      start = index + 1
    }
  }
  if (start < value.length) parts.push(value.slice(start))
  return parts
}

export const roundFreeLayoutOffset = (value: number) => Number(value.toFixed(1))

export function adjustFreeLayoutLength(
  value: Length,
  offset: number,
): Length | undefined {
  if (!offset) return value
  if (typeof value === 'number') return roundFreeLayoutOffset(value + offset)
  const css = value.trim()
  const numeric = /^([+-]?(?:\d+\.?\d*|\.\d+))(px)?$/i.exec(css)
  if (numeric && (numeric[2] || Number(numeric[1]) === 0)) {
    return `${roundFreeLayoutOffset(Number(numeric[1]) + offset)}px`
  }
  if (
    /^[+-]?(?:\d+\.?\d*|\.\d+)(?:%|[a-z]+)$/i.test(css) ||
    /^(?:calc|var|min|max|clamp)\([\s\S]+\)$/i.test(css)
  ) {
    const amount = roundFreeLayoutOffset(Math.abs(offset))
    return `calc(${css} ${offset < 0 ? '-' : '+'} ${amount}px)`
  }
}

export function planFreeLayoutOffsets(
  inline: ReadonlyMap<string, Length | undefined>,
  style: FreeLayoutStyle | undefined,
  x: number,
  y: number,
  preserveAnchor = false,
) {
  const values = new Map<
    OffsetProperty,
    { value: Length | undefined; shorthand?: BoxShorthand }
  >()
  const shorthands = new Map<BoxShorthand, Length[]>()
  inline.forEach((value, key) => {
    if (key === 'margin' || key === 'inset') {
      const sides = key === 'inset' ? insets : margins
      const parts = typeof value === 'string' ? splitValues(value) : [value]
      const [top, right = top, bottom = top, left = right] = parts
      if (
        top === undefined ||
        right === undefined ||
        bottom === undefined ||
        left === undefined ||
        parts.length > 4 ||
        parts.some(part => typeof part === 'string' && /^var\(/i.test(part))
      ) {
        sides.forEach(side => values.set(side, { value: undefined }))
        return
      }
      const expanded = [top, right, bottom, left]
      shorthands.set(key, expanded)
      sides.forEach((side, index) =>
        values.set(side, { value: expanded[index], shorthand: key }),
      )
    } else {
      const property = offsetProperties.find(property => property === key)
      if (property) values.set(property, { value })
    }
  })

  const changes = new Map<string, Length>()
  const read = (property: OffsetProperty) =>
    values.has(property) ? values.get(property)?.value : style?.values[property]
  function patch(property: OffsetProperty, value: Length) {
    const shorthand = values.get(property)?.shorthand
    if (!shorthand) {
      changes.set(property, value)
      return
    }
    const parts = shorthands.get(shorthand)!
    const sides: readonly OffsetProperty[] =
      shorthand === 'inset' ? insets : margins
    parts[sides.indexOf(property)] = value
    changes.set(
      shorthand,
      parts
        .map(part => (typeof part === 'number' ? `${part}px` : part))
        .join(' '),
    )
  }

  function adjustTranslate(dx: number, dy: number) {
    if (preserveAnchor || style?.inlineText) return false
    const translate = read('translate')
    if (typeof translate !== 'string' || translate === 'none') return false
    const parts = splitValues(translate)
    if (parts.length < 1 || parts.length > 3) return false
    const [left, top = '0px', depth] = parts
    const nextX = adjustFreeLayoutLength(left, dx)
    const nextY = adjustFreeLayoutLength(top, dy)
    if (nextX === undefined || nextY === undefined) return false
    patch(
      'translate',
      [nextX, nextY, depth].filter(part => part !== undefined).join(' '),
    )
    return true
  }

  const position = style?.position ?? inline.get('position')
  const outOfFlow = position === 'absolute' || position === 'fixed'
  const flexOrGrid = /(?:^|[-\s])(?:flex|grid)(?:$|\s)/.test(
    style?.parentDisplay ?? '',
  )

  // 逻辑属性和物理属性的映射取决于方向和书写模式，避免新增的物理属性被覆盖。
  const inlineKeys = Array.from(inline.keys())
  const hasLogicalInsets = inlineKeys.some(key =>
    /^inset(?:Inline|Block)/.test(key),
  )
  const hasLogicalMargins = inlineKeys.some(key =>
    /^margin(?:Inline|Block)/.test(key),
  )
  const useRelativePosition =
    !preserveAnchor &&
    (flexOrGrid || style?.blockInFlow || style?.tableCell || style?.inlineText) &&
    position === 'static' &&
    !hasLogicalInsets &&
    (!inline.has('position') || inline.get('position') === 'static') &&
    insets.every(
      side =>
        read(side) === 'auto' ||
        (!values.has(side) && read(side) === undefined),
    ) &&
    style?.canUseRelativePosition?.()
  if (
    !outOfFlow &&
    !flexOrGrid &&
    !useRelativePosition &&
    position !== 'relative' &&
    adjustTranslate(x, y)
  ) {
    return { changes, x: 0, y: 0 }
  }
  if (useRelativePosition) changes.set('position', 'relative')
  const positioned =
    useRelativePosition ||
    position === 'relative' ||
    position === 'absolute' ||
    position === 'fixed'
  function adjustAxis(
    offset: number,
    leading: OffsetProperty,
    trailing: OffsetProperty,
    marginStart: OffsetProperty,
    marginEnd: OffsetProperty,
  ) {
    if (!offset) return 0
    if (positioned && !hasLogicalInsets) {
      const start = read(leading)
      const end = read(trailing)
      const nextStart =
        start === undefined ? undefined : adjustFreeLayoutLength(start, offset)
      const nextEnd =
        end === undefined ? undefined : adjustFreeLayoutLength(end, -offset)
      // 同时约束两侧时一起改，避免移动时改变元素尺寸。
      const startRequired =
        start !== 'auto' && (start !== undefined || values.has(leading))
      const endRequired =
        end !== 'auto' && (end !== undefined || values.has(trailing))
      if (
        (nextStart !== undefined || nextEnd !== undefined) &&
        (!startRequired || nextStart !== undefined) &&
        (!endRequired || nextEnd !== undefined)
      ) {
        if (nextStart !== undefined) patch(leading, nextStart)
        if (nextEnd !== undefined) patch(trailing, nextEnd)
        return 0
      }
      // 相对定位的 auto 偏移从 0 起算，原来的布局占位保持不变。
      if (
        (position === 'relative' || useRelativePosition) &&
        !startRequired &&
        !endRequired
      ) {
        patch(leading, roundFreeLayoutOffset(offset))
        return 0
      }
    }

    // 两侧反向补偿，保持 flex/grid 布局占位，避免推动其他兄弟节点。
    const horizontalBlock =
      leading === 'left' &&
      style?.blockInFlow &&
      /^(block|flow-root)$/.test(style.parentDisplay)
    if (
      (flexOrGrid || (!preserveAnchor && horizontalBlock)) &&
      !hasLogicalMargins &&
      position !== 'absolute' &&
      position !== 'fixed' &&
      position !== 'sticky'
    ) {
      const start = read(marginStart)
      const end = read(marginEnd)
      const hasMargin =
        values.has(marginStart) ||
        values.has(marginEnd) ||
        [start, end].some(
          value =>
            value !== undefined &&
            !/^(?:0(?:\.0+)?(?:px)?|auto)$/i.test(String(value)),
        )
      if (flexOrGrid || hasMargin) {
        const nextStart =
          start === undefined
            ? undefined
            : adjustFreeLayoutLength(start, offset)
        const nextEnd =
          end === undefined ? undefined : adjustFreeLayoutLength(end, -offset)
        if (nextStart !== undefined && nextEnd !== undefined) {
          patch(marginStart, nextStart)
          patch(marginEnd, nextEnd)
          return 0
        }
      }
    }
    return offset
  }

  const left = adjustAxis(x, 'left', 'right', 'marginLeft', 'marginRight')
  const top = adjustAxis(y, 'top', 'bottom', 'marginTop', 'marginBottom')
  if ((positioned || flexOrGrid) && (left || top) && adjustTranslate(left, top)) {
    return { changes, x: 0, y: 0 }
  }
  return { changes, x: left, y: top }
}
