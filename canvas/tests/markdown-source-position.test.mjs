import test from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { JSDOM } from 'jsdom'
import { resolve } from 'node:path'
import { createSourceLoader, projectRoot } from '../../tests/lifecycle/helpers/source-loader.mjs'

const load = createSourceLoader(new Map())
const base = resolve(projectRoot, 'canvas/markdown/components/MermaidMarkdown')
const { markdownPositionAttribute, parseMarkdownPosition } = load(resolve(projectRoot, 'canvas/global/markdown-position.ts'))
const { sourcePositionPlugin, documentSourceProperties } = load(resolve(base, 'source-position.ts'))

test('原文直接渲染的位置覆盖重复文本、CRLF 和 Mermaid 围栏', () => {
  const source = '# 标题\r\n\r\n重复 **文字** [^[很长的引用]] 和 {{^old}}\r\n\r\n重复 **文字**\r\n\r\n```mermaid\r\nflowchart TD\r\n  A["页面"] --> B\r\n```\r\n'
  const html = renderToStaticMarkup(React.createElement(ReactMarkdown, {
    remarkPlugins: [remarkGfm],
    rehypePlugins: [sourcePositionPlugin],
  }, source))
  const dom = new JSDOM(html)
  try {
    const position = element => parseMarkdownPosition(element.getAttribute(markdownPositionAttribute))
    const selectedSource = element => {
      const { start, end } = position(element)
      return source.slice(start, end)
    }
    const paragraphs = dom.window.document.querySelectorAll('p')
    assert.equal(selectedSource(paragraphs[0]), '重复 **文字** [^[很长的引用]] 和 {{^old}}')
    assert.equal(selectedSource(paragraphs[1]), '重复 **文字**')
    assert.equal(position(paragraphs[0]).startLine, 3)
    assert.equal(position(paragraphs[0]).endLine, 3)
    assert.equal(position(paragraphs[0]).startColumn, 1)
    assert.equal(position(paragraphs[0]).endColumn, 32)
    assert.equal(position(paragraphs[1]).startLine, 5)
    const expected = '```mermaid\r\nflowchart TD\r\n  A["页面"] --> B\r\n```'
    assert.equal(selectedSource(dom.window.document.querySelector('pre')), expected)
    assert.equal(selectedSource(dom.window.document.querySelector('code')), expected)
  } finally {
    dom.window.close()
  }
})

test('全文范围在渲染时计算，兼容空文档、CRLF、CR 和 UTF-16', () => {
  const empty = parseMarkdownPosition(documentSourceProperties('')[markdownPositionAttribute])
  assert.equal(empty.end, 0)
  assert.equal(empty.endLine, 1)
  assert.equal(empty.endColumn, 1)
  const content = '标题\r\n第二行\r😀'
  const props = parseMarkdownPosition(documentSourceProperties(content)[markdownPositionAttribute])
  assert.equal(props.end, content.length)
  assert.equal(props.endLine, 3)
  assert.equal(props.endColumn, 3)
  assert.equal(props.wholeDocument, true)
})

test('位置属性拒绝缺失、格式错误和无效范围', () => {
  for (const value of [null, '', '0,1', '0,1,,1,1,2,0', '-1,1,1,1,1,2,0',
    '2,1,1,1,1,2,0', '0,1,0,1,1,2,0', '0,1,2,1,1,2,0',
    '0,1,1,1,2,1,0', '0,1,1,1,1,2,2', '0,1,1,1,1,2,0,0']) {
    assert.equal(parseMarkdownPosition(value), undefined)
  }
})
