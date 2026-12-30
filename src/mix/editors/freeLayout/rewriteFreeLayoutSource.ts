import { parse } from '@babel/parser'
import * as t from '@babel/types'
import {
  adjustFreeLayoutLength,
  planFreeLayoutOffsets,
  roundFreeLayoutOffset,
  type FreeLayoutStyle,
} from './freeLayoutOffsets'

type Axis = 'x' | 'y'
type Box = Record<Axis, number> & { width: number; height: number }
type SourceRange = { start: number; end: number }

export type FreeLayoutPosition = {
  start: number
  end: number
  swappable?: boolean
  before: Box
  after: Box
  parent: Element
  transform: string
  style?: FreeLayoutStyle
  listOrdinal?: { value: number; explicit: boolean; size: number }
}

type LayoutChild = {
  node: t.JSXElement
  position: FreeLayoutPosition
  range: SourceRange
}

const tolerance = 0.5

export function hasFreeLayoutMovement({
  before,
  after,
}: Pick<FreeLayoutPosition, 'before' | 'after'>) {
  return (
    Math.abs(after.x - before.x) > tolerance ||
    Math.abs(after.y - before.y) > tolerance
  )
}

function readBlockFlow(children: LayoutChild[], definitionList: boolean) {
  const parent = children[0].position.style?.blockFlowParent
  // 普通块流只处理完整的一组直接子节点，避免漏算匿名行盒或未捕获的兄弟节点。
  if (
    !definitionList &&
    (!parent ||
      parent.children.length !== children.length ||
      [...parent.childNodes].some(node => node.nodeType === 3 && node.textContent?.trim()))
  ) return
  const rows = new Map<
    LayoutChild,
    { marginBefore: number; marginAfter: number; offset: number }
  >()
  let start: number | undefined
  let next = 0
  let previousMargin = 0
  let hasMargin = false
  for (const child of children) {
    const { before, style, transform } = child.position
    if (
      !style?.blockInFlow ||
      !/^(block|flow-root)$/.test(style.parentDisplay) ||
      !/^(static|relative)$/.test(style.position) ||
      (!definitionList && (style.blockFlowParent !== parent || before.height <= tolerance)) ||
      (transform && transform !== 'none') ||
      (style.values.translate && style.values.translate !== 'none')
    ) return
    const marginBefore = pixelOffset(style.values.marginTop ?? '')
    const marginAfter = pixelOffset(style.values.marginBottom ?? '')
    if (
      marginBefore === undefined || marginAfter === undefined ||
      marginBefore < 0 || marginAfter < 0 || (definitionList && marginBefore !== 0)
    ) return

    // 相对定位改变可见坐标，不改变后续行的流式位置。
    const { top = 'auto', bottom = 'auto' } = style.values
    const inset = style.position === 'static' ? '0' : top === 'auto' ? bottom : top
    const offset = inset === 'auto' ? 0 : pixelOffset(inset)
    if (offset === undefined) return
    const visualOffset = style.position === 'relative' && top === 'auto' ? -offset : offset
    const flowTop = before.y - visualOffset
    // 只有模型与真实原布局一致时才用它推算换序，未知布局保留原有策略。
    if (start === undefined) start = flowTop
    else if (Math.abs(flowTop - next - Math.max(previousMargin, marginBefore)) > tolerance) return
    rows.set(child, { marginBefore, marginAfter, offset: visualOffset })
    hasMargin ||= marginBefore > 0 || marginAfter > 0
    previousMargin = marginAfter
    next = flowTop + before.height
  }
  if (start !== undefined && hasMargin) return { start, rows }
}

function reorderChildren(children: LayoutChild[], definitionList = false) {
  if (children.length < 2) return
  const original = children.map(({ position }) => position.before)
  const last = original[original.length - 1]
  const findAxis = (axis: Axis) => {
    const cross = axis === 'x' ? 'y' : 'x'
    const size: 'width' | 'height' = axis === 'x' ? 'width' : 'height'
    const crossSize = axis === 'x' ? 'height' : 'width'
    const midpoint = (box: Box) => box[axis] + box[size] / 2
    const direction = Math.sign(midpoint(last) - midpoint(original[0]))
    if (
      !direction ||
      Math.min(...original.map(box => box[cross] + box[crossSize])) <=
        Math.max(...original.map(box => box[cross]))
    )
      return

    const leading = (box: Box) =>
      direction * box[axis] - (direction < 0 ? box[size] : 0)
    const gaps = original
      .slice(1)
      .map(
        (box, index) =>
          leading(box) - leading(original[index]) - original[index][size],
      )
    if (gaps.some(gap => gap < -tolerance)) return
    return {
      axis,
      size,
      direction,
      leading,
      gaps,
    }
  }
  // 先从原布局识别同一行或列。居中的图标和文字宽度不同，左边缘差不能用来判断方向。
  const flow = readBlockFlow(children, definitionList)
  const track = definitionList && flow
    ? {
        axis: 'y' as const,
        size: 'height' as const,
        direction: 1,
        leading: (box: Box) => box.y,
        gaps: [],
      }
    : findAxis('x') ?? findAxis('y')
  if (!track) return
  const { axis, size, direction, leading, gaps } = track

  const sorted = [...children]
  sorted.forEach((child, index) => {
    const box = child.position.after
    const middle = leading(box) + box[size] / 2
    while (index > 0) {
      const previous = sorted[index - 1].position.after
      // 按最终中心排序；只比较前一项的边缘会漏掉盒子部分重叠的换序。
      if (leading(previous) + previous[size] / 2 <= middle + tolerance) break
      sorted[index] = sorted[index - 1]
      index--
    }
    sorted[index] = child
  })
  if (sorted.every((child, index) => child === children[index])) return

  // 普通块流只补偿内部换序；首尾的边距还可能与容器外折叠。
  const keepsOuterMargins =
    flow &&
    flow.rows.get(sorted[0])?.marginBefore ===
      flow.rows.get(children[0])?.marginBefore &&
    flow.rows.get(sorted[sorted.length - 1])?.marginAfter ===
      flow.rows.get(children[children.length - 1])?.marginAfter
  const blockFlow =
    flow &&
    axis === 'y' &&
    direction === 1 &&
    (definitionList ||
      (keepsOuterMargins &&
        !children[0].position.style?.hasOrderDependentBlockLayout?.()))
      ? flow
      : undefined
  let start = blockFlow?.start ?? leading(original[0])
  let previousMargin = 0
  return sorted.map((child, index) => {
    const { position } = child
    const row = blockFlow?.rows.get(child)
    // 同一块流里相邻的非负垂直 margin 折叠为较大值，边距跟随节点而不是槽位。
    if (row && index > 0) start += Math.max(previousMargin, row.marginBefore)
    const origin = {
      ...position.before,
      [axis]:
        direction * start -
        (direction < 0 ? position.before[size] : 0) +
        (row?.offset ?? 0),
    }
    previousMargin = row?.marginAfter ?? 0
    start += position.before[size] + (row ? 0 : (gaps[index] ?? 0))
    return { ...child, origin }
  })
}

type SourceEdit = SourceRange & { text: string }

function editSource(
  source: string,
  { start, end }: SourceRange,
  edits: SourceEdit[],
) {
  let cursor = start
  const parts: string[] = []
  edits
    .sort((a, b) => a.start - b.start)
    .forEach(edit => {
      parts.push(source.slice(cursor, edit.start), edit.text)
      cursor = edit.end
    })
  parts.push(source.slice(cursor, end))
  return parts.join('')
}

const leadingTranslate = /^translate([xy]?)\(/i

function readLeadingTranslation(transform: string) {
  const match = leadingTranslate.exec(transform)
  if (!match) return
  const start = match[0].length
  let separator: number | undefined
  let depth = 0
  for (let index = start; index < transform.length; index++) {
    const character = transform[index]
    if (character === '(') depth++
    else if (!depth && character === ',') {
      if (separator !== undefined || match[1]) return
      separator = index
    } else if (character === ')') {
      if (depth) depth--
      else {
        const first = transform.slice(start, separator ?? index).trim()
        const second =
          separator === undefined
            ? '0px'
            : transform.slice(separator + 1, index).trim()
        return {
          x: match[1].toLowerCase() === 'y' ? '0px' : first,
          y: match[1].toLowerCase() === 'y' ? first : second,
          remainder: transform.slice(index + 1).trimStart(),
        }
      }
    }
  }
}

function pixelOffset(value: string) {
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px)?$/i.exec(
    value.trim(),
  )
  if (!match) return
  const offset = Number(match[1])
  if (Number.isFinite(offset) && (match[2] || offset === 0)) return offset
}

function readPureTranslation(transform: string, rendered: string) {
  const matrix = /^matrix\(([^)]+)\)$/.exec(rendered)?.[1].split(',').map(Number)
  if (!matrix || matrix.length !== 6 || matrix.slice(0, 4).join() !== '1,0,0,1') return
  let x = 0
  let y = 0
  let rest = transform.trim()
  while (rest) {
    const part = readLeadingTranslation(rest)
    if (!part) return
    const dx = pixelOffset(part.x)
    const dy = pixelOffset(part.y)
    if (dx === undefined || dy === undefined) return
    x += dx
    y += dy
    rest = part.remainder
  }
  if (Math.abs(matrix[4] - x) < 0.01 && Math.abs(matrix[5] - y) < 0.01) return { x, y }
}

function mergeTranslation(x: number, y: number, transform = '') {
  let remainder = transform.trim()
  if (remainder.toLowerCase() === 'none') remainder = ''
  // 只合并前置位移，避免跨过旋转、缩放改变变换顺序。
  for (
    let leading = readLeadingTranslation(remainder);
    leading;
    leading = readLeadingTranslation(remainder)
  ) {
    const dx = pixelOffset(leading.x)
    const dy = pixelOffset(leading.y)
    if (dx === undefined || dy === undefined) {
      const nextX = adjustFreeLayoutLength(leading.x, x)
      const nextY = adjustFreeLayoutLength(leading.y, y)
      if (nextX === undefined || nextY === undefined) break
      return [`translate(${nextX}, ${nextY})`, leading.remainder]
        .filter(Boolean)
        .join(' ')
    }
    x += dx
    y += dy
    remainder = leading.remainder
  }
  const translation = `translate(${roundFreeLayoutOffset(x)}px, ${roundFreeLayoutOffset(y)}px)`
  return remainder ? `${translation} ${remainder}` : translation
}

function joinedTranslation(style: t.Expression) {
  if (
    !t.isCallExpression(style) ||
    !t.isArrowFunctionExpression(style.callee) ||
    !t.isObjectExpression(style.callee.body)
  )
    return
  const properties = style.callee.body.properties
  const transform = properties[properties.length - 1]
  if (
    !t.isObjectProperty(transform) ||
    transform.computed ||
    !t.isIdentifier(transform.key, { name: 'transform' }) ||
    !t.isCallExpression(transform.value)
  )
    return
  const { callee, arguments: args } = transform.value
  if (
    !t.isMemberExpression(callee) ||
    callee.computed ||
    !t.isIdentifier(callee.property, { name: 'join' }) ||
    !t.isArrayExpression(callee.object) ||
    !t.isStringLiteral(args[0], { value: ' ' })
  )
    return
  const first = callee.object.elements[0]
  if (t.isStringLiteral(first) && leadingTranslate.test(first.value))
    return first
}

function positionEdits(
  source: string,
  node: t.JSXElement,
  x: number,
  y: number,
  position: FreeLayoutPosition,
  preserveAnchor = false,
): SourceEdit[] | undefined {
  // 某一轴只有测量误差时，不生成这条轴的定位声明。
  if (Math.abs(x) <= tolerance) x = 0
  if (Math.abs(y) <= tolerance) y = 0
  const { attributes, name, typeArguments } = node.openingElement
  const index = attributes.findIndex(
    attr =>
      t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name, { name: 'style' }),
  )
  // 后置 props spread 可能提供当前 style，不能安全地替换它。
  if (attributes.slice(index + 1).some(attr => t.isJSXSpreadAttribute(attr)))
    return
  const attr = attributes[index]
  const original =
    t.isJSXAttribute(attr) && t.isJSXExpressionContainer(attr.value)
      ? attr.value.expression
      : undefined
  if (
    attr &&
    (!t.isExpression(original) ||
      original.start == null ||
      original.end == null)
  )
    return

  const propertyName = (key: t.Node) =>
    t.isIdentifier(key)
      ? key.name
      : t.isStringLiteral(key)
        ? key.value
        : undefined
  const properties = new Map<string, t.ObjectProperty>()
  if (t.isObjectExpression(original)) {
    for (const property of original.properties) {
      const key =
        t.isObjectProperty(property) &&
        !property.computed &&
        propertyName(property.key)
      if (!key || properties.has(key) || !t.isObjectProperty(property)) {
        properties.clear()
        break
      }
      properties.set(key, property)
    }
  }

  const literal = (value: t.Node) => {
    if (t.isStringLiteral(value) || t.isNumericLiteral(value))
      return value.value
    if (
      t.isUnaryExpression(value, { operator: '-' }) &&
      t.isNumericLiteral(value.argument)
    )
      return -value.argument.value
  }
  const added = new Map<string, string | number>()
  const edits: SourceEdit[] = []
  if (
    !original ||
    (t.isObjectExpression(original) &&
      properties.size === original.properties.length)
  ) {
    const inline = new Map(
      Array.from(properties, ([key, property]) => [
        key,
        literal(property.value),
      ]),
    )
    const style = position.style
    const hasCellTransform = style?.tableCell && !!position.transform && position.transform !== 'none'
    const transform = inline.get('transform')
    if (
      !preserveAnchor &&
      hasCellTransform &&
      t.isObjectExpression(original) &&
      typeof transform === 'string' &&
      /^(static|relative)$/.test(style.position) &&
      !/\/\*|\/\//.test(source.slice(original.start!, original.end!))
    ) {
      const translation = readPureTranslation(transform, position.transform)
      if (translation && style.canOmitTableCellTransform?.()) {
        const plan = planFreeLayoutOffsets(inline, style, x + translation.x, y + translation.y)
        if (
          !plan.x && !plan.y &&
          (style.position === 'relative' || plan.changes.get('position') === 'relative')
        ) {
          const declarations = [...properties].flatMap(([key, property]) => {
            if (key === 'transform') return []
            const value = plan.changes.get(key)
            if (value === undefined) return [source.slice(property.start!, property.end!)]
            plan.changes.delete(key)
            return [`${source.slice(property.start!, property.value.start!)}${JSON.stringify(value)}`]
          })
          plan.changes.forEach((value, key) => declarations.push(`${key}: ${JSON.stringify(value)}`))
          return [{
            start: original.start!,
            end: original.end!,
            text: `{ ${declarations.join(', ')} }`,
          }]
        }
      }
    }
    const plan = planFreeLayoutOffsets(
      inline,
      hasCellTransform ? { ...style, tableCell: false } : style,
      x,
      y,
      preserveAnchor,
    )
    x = plan.x
    y = plan.y
    if (
      !preserveAnchor &&
      !x &&
      !y &&
      t.isJSXIdentifier(name) &&
      /^[a-z][a-z0-9]*$/.test(name.name) &&
      t.isJSXAttribute(attr) &&
      t.isObjectExpression(original) &&
      inline.get('position') === 'relative' &&
      [...inline].every(([key, value]) =>
        /^(position|left|top)$/.test(key) && value !== undefined,
      ) &&
      !/\/\*|\/\//.test(source.slice(attr.start!, attr.end!))
    ) {
      const next = new Map([...inline, ...plan.changes])
      const zeros = ['left', 'top'].filter(
        key => pixelOffset(String(next.get(key))) === 0,
      )
      if (zeros.length && position.style?.canOmitRelativeInsets?.()) {
        zeros.forEach(key => next.delete(key))
        if (
          next.size === 1 &&
          node.children.every(child => t.isJSXText(child)) &&
          position.style.canOmitRelativePosition?.()
        ) {
          // 删除只剩 relative 的自动定位属性时，同时去掉它前面的分隔空白。
          const start = (attributes[index - 1] ?? typeArguments ?? name).end!
          const whitespace = source.slice(start, attr.start!)
          return [{
            start: /^\s*$/.test(whitespace) ? start : attr.start!,
            end: attr.end!,
            text: '',
          }]
        }
        return [{
          start: original.start!,
          end: original.end!,
          text: `{ ${[...next].map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(', ')} }`,
        }]
      }
    }
    plan.changes.forEach((value, key) => {
      const previous = properties.get(key)?.value
      if (previous?.start != null && previous.end != null) {
        edits.push({
          start: previous.start,
          end: previous.end,
          text: JSON.stringify(value),
        })
      } else {
        added.set(key, value)
      }
    })
  }

  const needsTranslation = Math.abs(x) > tolerance || Math.abs(y) > tolerance
  if (
    needsTranslation &&
    (preserveAnchor || position.style?.canUseTransform?.() === false)
  ) return
  const existing = position.transform === 'none' ? '' : position.transform
  const declarations = () =>
    Array.from(added, ([key, value]) => `${key}: ${JSON.stringify(value)}`)
  if (!original) {
    if (needsTranslation)
      added.set('transform', mergeTranslation(x, y, existing))
    if (!added.size) return edits
    const lastAttribute = attributes[attributes.length - 1]
    const at = (lastAttribute ?? typeArguments ?? name).end
    if (at == null) return
    const last = lastAttribute?.start
    const lineStart = last == null ? -1 : source.lastIndexOf('\n', last)
    const indent =
      last == null || lineStart < 0 ? '' : source.slice(lineStart + 1, last)
    const newline = source[lineStart - 1] === '\r' ? '\r\n' : '\n'
    const separator = indent && !indent.trim() ? newline + indent : ' '
    return [
      {
        start: at,
        end: at,
        text: `${separator}style={{ ${declarations().join(', ')} }}`,
      },
    ]
  }

  let wrapStyle = needsTranslation
  if (needsTranslation && t.isExpression(original)) {
    const previousOffset = joinedTranslation(original)
    if (previousOffset?.start != null && previousOffset.end != null) {
      const { start, end, value } = previousOffset
      return [
        { start, end, text: JSON.stringify(mergeTranslation(x, y, value)) },
      ]
    }
    if (t.isObjectExpression(original)) {
      const lastTransform = [...original.properties]
        .reverse()
        .find(
          prop =>
            t.isSpreadElement(prop) ||
            prop.computed ||
            propertyName(prop.key) === 'transform',
        )
      if (!lastTransform) {
        added.set('transform', mergeTranslation(x, y, existing))
        wrapStyle = false
      } else if (
        t.isObjectProperty(lastTransform) &&
        !lastTransform.computed &&
        t.isStringLiteral(lastTransform.value) &&
        lastTransform.value.start != null &&
        lastTransform.value.end != null
      ) {
        const { start, end, value } = lastTransform.value
        edits.push({
          start,
          end,
          text: JSON.stringify(mergeTranslation(x, y, value)),
        })
        wrapStyle = false
      }
    }
  }

  if (original.start == null || original.end == null) return
  if (added.size && t.isObjectExpression(original)) {
    const at = original.start + 1
    const spacing = source.slice(at, original.end - 1).match(/^\s*/)?.[0] || ' '
    const remainder = /^\s/.test(source[at]) ? '' : ' '
    edits.push({
      start: at,
      end: at,
      text: `${spacing}${declarations().join(`,${spacing}`)}${original.properties.length ? ',' : ''}${remainder}`,
    })
  }
  if (!wrapStyle) return edits

  // 表达式、动态 transform 和对象 spread 只求值一次，保留其余 style 属性。
  const originalText = editSource(
    source,
    { start: original.start, end: original.end },
    edits,
  )
  const argument = t.isSequenceExpression(original)
    ? `(${originalText})`
    : originalText
  return [
    {
      start: original.start,
      end: original.end,
      text: `((style) => ({ ...style, transform: [${JSON.stringify(mergeTranslation(x, y))}, style?.transform === 'none' ? '' : style?.transform || ${JSON.stringify(existing)}].join(' ') }))(${argument})`,
    },
  ]
}

const parseSource = (code: string) =>
  parse(code, {
    sourceType: 'unambiguous',
    plugins: ['jsx', 'typescript'],
  })

const rangeKey = (
  start: number | null | undefined,
  end: number | null | undefined,
) => `${start}:${end}`

export function getFreeLayoutJSXRanges(source: string) {
  const ranges = new Set<string>()
  t.traverseFast(parseSource(source), node => {
    if (t.isJSXElement(node)) ranges.add(rangeKey(node.start, node.end))
  })
  return ranges
}

export function rewriteFreeLayoutSource(
  source: string,
  positions: FreeLayoutPosition[],
  protectedMoves: FreeLayoutPosition[][] = [],
) {
  const ast = parseSource(source)
  const pending = new Set(positions.filter(hasFreeLayoutMovement))
  const locations = new Map<string, FreeLayoutPosition | null>()
  positions.forEach(position => {
    const range = rangeKey(position.start, position.end)
    // 同一 JSX 可能由 map 渲染成多个实例，改源码会同时影响所有实例。
    locations.set(range, locations.has(range) ? null : position)
  })
  const reorderings: Array<{
    before: SourceRange[]
    after: SourceRange[]
  }> = []
  let edits: SourceEdit[] = []
  let skippedProtected = 0
  const protectedRanges = new Map<string, t.JSXElement | undefined>()
  protectedMoves.forEach(group =>
    group.forEach(({ start, end }) => {
      protectedRanges.set(rangeKey(start, end), undefined)
    }),
  )

  t.traverseFast(ast, node => {
    if (t.isJSXElement(node) || t.isJSXFragment(node)) {
      const definitionRows =
        t.isJSXElement(node) && t.isJSXIdentifier(node.openingElement.name, { name: 'dl' })
          ? node.children.filter(child => !t.isJSXText(child) || child.value.trim())
          : []
      let group: LayoutChild[] = []
      const reorder = () => {
        const completeDefinitionList =
          definitionRows.length === group.length &&
          definitionRows.every(child =>
            t.isJSXElement(child) && t.isJSXIdentifier(child.openingElement.name) &&
            /^(dt|dd)$/.test(child.openingElement.name.name),
          )
        const result =
          group.some(({ position }) => pending.has(position)) &&
          reorderChildren(group, completeDefinitionList)
        const offsets: SourceEdit[] = []
        const canReorder =
          result &&
          result.every(({ node, position, origin }) => {
            const ordinal = position.listOrdinal
            // 局部序列换序会让后面的隐式编号受到最后一个 value 的影响。
            if (ordinal && ordinal.size !== result.length) return false
            if (ordinal && !ordinal.explicit) {
              const { name, attributes } = node.openingElement
              // 已有动态 value 或 spread 时，无法保证写入不会覆盖原值。
              if (
                !t.isJSXIdentifier(name, { name: 'li' }) ||
                attributes.some(attr =>
                  t.isJSXSpreadAttribute(attr) ||
                  (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name, { name: 'value' })),
                )
              ) return false
              const at = (attributes[attributes.length - 1] ?? name).end
              if (at == null) return false
              offsets.push({ start: at, end: at, text: ` value={${ordinal.value}}` })
            }
            const { after } = position
            if (!hasFreeLayoutMovement({ before: origin, after })) return true
            const adjusted = positionEdits(
              source,
              node,
              after.x - origin.x,
              after.y - origin.y,
              position,
            )
            if (!adjusted) return false
            offsets.push(...adjusted)
            return true
          })
        if (result && canReorder) {
          reorderings.push({
            before: group.map(({ range }) => range),
            after: result.map(({ range }) => range),
          })
          edits.push(...offsets)
          result.forEach(({ position }) => pending.delete(position))
        }
        group = []
      }
      node.children.forEach(child => {
        if (t.isJSXText(child) && !child.value.trim()) return
        // 条件表达式和里面的元素是整体，换序时要一起移动外面的花括号。
        const conditional =
          t.isJSXExpressionContainer(child) &&
          t.isLogicalExpression(child.expression, { operator: '&&' })
            ? child.expression.right
            : undefined
        const element = t.isJSXElement(child) ? child : conditional
        const position = t.isJSXElement(element)
          ? locations.get(rangeKey(element.start, element.end))
          : undefined
        // 原本脱离文档流的节点不占布局槽，移动只写定位，不参与兄弟节点换序。
        if (position?.style?.position === 'absolute' || position?.style?.position === 'fixed') return
        if (
          !t.isJSXElement(element) ||
          !position ||
          child.start == null ||
          child.end == null ||
          (!conditional && position.swappable === false)
        ) {
          reorder()
          return
        }
        if (group.length && group[0].position.parent !== position.parent) {
          reorder()
        }
        group.push({
          node: element,
          position,
          range: { start: child.start, end: child.end },
        })
      })
      reorder()
    }
    if (!t.isJSXElement(node)) return
    const key = rangeKey(node.start, node.end)
    if (protectedRanges.has(key)) protectedRanges.set(key, node)
    const position = locations.get(key)
    if (!position || !pending.has(position)) return
    const x = position.after.x - position.before.x
    const y = position.after.y - position.before.y
    if (Math.abs(x) > tolerance || Math.abs(y) > tolerance) {
      const adjusted = positionEdits(source, node, x, y, position)
      if (!adjusted) return
      edits.push(...adjusted)
    }
    pending.delete(position)
  })

  // 父节点的 margin 和子节点原定位基准上的 inset 必须同时写入。
  protectedMoves.forEach(group => {
    const groupEdits: SourceEdit[] = []
    const safe = group.every(position => {
      const node = protectedRanges.get(rangeKey(position.start, position.end))
      if (!node) return false
      const { before, after } = position
      const adjusted = positionEdits(
        source,
        node,
        after.x - before.x,
        after.y - before.y,
        position,
        true,
      )
      if (!adjusted) return false
      groupEdits.push(...adjusted)
      return true
    })
    if (safe) edits.push(...groupEdits)
    else skippedProtected++
  })

  // 内层 JSX 的重排和样式修改先合并进原片段，再把片段放到新位置。
  reorderings.reverse().forEach(({ before, after }) => {
    const snippets = after.map(position =>
      editSource(
        source,
        position,
        edits.filter(
          edit => position.start <= edit.start && edit.end <= position.end,
        ),
      ),
    )
    edits = edits.filter(
      edit =>
        !before.some(
          position => position.start <= edit.start && edit.end <= position.end,
        ),
    )
    before.forEach(({ start, end }, index) => {
      edits.push({ start, end, text: snippets[index] })
    })
  })

  const updated = editSource(source, { start: 0, end: source.length }, edits)
  if (updated !== source) parseSource(updated)
  return { source: updated, skipped: pending.size + skippedProtected }
}
