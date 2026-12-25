import runtime from './runtime'

export default {
  title: '原型页面',
  type: 'app.prototype',
  runtime,
  inputs: [{ id: 'PRD', title: 'PRD文档' }],
  outputs: [{ id: 'sourceCode', title: '源代码' }],
  designer: {},
}
