import { parse } from '@babel/parser'
import type { Node } from '@babel/types'
import { VISITOR_KEYS } from '@babel/types'

interface StaticIssue {
  file: string
  line: number
  column: number
  rule: 'class-name-camel-case' | 'parse-error'
  message: string
}

export default function analyzeSource(file: string, source: string): StaticIssue[] {
  console.log('analyzeSource', {file, source})
  const issues: StaticIssue[] = []
  try {
    const ast = parse(source, {
      sourceType: 'unambiguous',
      plugins: /\.tsx$/i.test(file) ? ['typescript', 'jsx']
        : /\.[cm]?ts$/i.test(file) ? ['typescript'] : ['jsx'],
    })

    function inspectValue(node: Node): void {
      switch (node.type) {
        case 'StringLiteral':
          for (const name of node.value.split(/\s+/).filter(Boolean)) {
            if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) {
              issues.push({
                file,
                line: node.loc?.start.line ?? 1,
                column: (node.loc?.start.column ?? 0) + 1,
                rule: 'class-name-camel-case',
                message: `className "${name}" 必须使用小驼峰命名`,
              })
            }
          }
          break
        case 'TemplateLiteral':
          if (node.expressions.length === 0) {
            const value = node.quasis[0].value.cooked
            if (value !== null && value !== undefined) {
              inspectValue({ type: 'StringLiteral', value, loc: node.loc })
            }
          }
          break
        case 'ConditionalExpression':
          inspectValue(node.consequent)
          inspectValue(node.alternate)
          break
        case 'LogicalExpression':
          if (node.operator !== '&&') inspectValue(node.left)
          inspectValue(node.right)
          break
        case 'MemberExpression':
        case 'OptionalMemberExpression':
          if (node.computed && node.property.type === 'StringLiteral') inspectValue(node.property)
          if (!node.computed && node.property.type === 'Identifier') {
            inspectValue({ type: 'StringLiteral', value: node.property.name, loc: node.property.loc })
          }
          break
        case 'ArrayExpression':
          for (const element of node.elements) {
            if (element) inspectValue(element)
          }
          break
        case 'ObjectExpression':
          for (const property of node.properties) {
            if (property.type === 'ObjectProperty' && !property.computed) {
              if (property.key.type === 'StringLiteral') inspectValue(property.key)
              if (property.key.type === 'Identifier') {
                inspectValue({ type: 'StringLiteral', value: property.key.name, loc: property.key.loc })
              }
            }
          }
          break
        case 'CallExpression':
          if (node.callee.type === 'Identifier' && ['classNames', 'classnames', 'clsx', 'cx'].includes(node.callee.name)) {
            for (const argument of node.arguments) inspectValue(argument)
          }
          break
      }
    }

    function visit(node: Node): void {
      if (node.type === 'JSXAttribute' && node.name.type === 'JSXIdentifier' && node.name.name === 'className') {
        if (node.value?.type === 'StringLiteral') inspectValue(node.value)
        if (node.value?.type === 'JSXExpressionContainer') inspectValue(node.value.expression)
      }
      const children = node as unknown as Record<string, Node | Node[] | null | undefined>
      for (const key of VISITOR_KEYS[node.type] ?? []) {
        const child = children[key]
        if (Array.isArray(child)) {
          for (const item of child) if (item) visit(item)
        } else if (child) visit(child)
      }
    }

    visit(ast)
  } catch (error) {
    const location = (error as { loc?: { line: number; column: number } }).loc
    issues.push({
      file,
      line: location?.line ?? 1,
      column: (location?.column ?? 0) + 1,
      rule: 'parse-error',
      message: error instanceof Error ? error.message : String(error),
    })
  }
  return issues
}
