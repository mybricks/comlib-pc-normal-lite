import runtime from './runtime'
import skills from './skills'

export default function () {
  return {
    title: 'PRD 生成工具',
    type: 'prd-generator',
    skills,
    runtime,
    // comNS: 'canvas.normal', // 默认使用内置的 basic 组件
    // inputs: [],
    // outputs: [],
    // editors: () => {}
  }
}