/** 画布类型、宿主组件与展示信息的统一配置。 */
export const canvasConfigs = {
  mix: {
    canvasType: 'app.prototype',
    type: 'page',
    comNS: 'app.prototype',
    title: '原型页面',
    inputs: [{ id: 'PRD', title: 'PRD文档' }],
    outputs: [{ id: 'sourceCode', title: '源代码' }],
    whenToUse: '做原型页面',
    content: '',
  },
  markdown: {
    canvasType: 'markdown.status-quo-analysis',
    type: 'markdown',
    comNS: 'markdown.status-quo-analysis',
    title: '现状分析',
    inputs: [],
    outputs: [],
    whenToUse: '现状分析',
    content: '现状分析',
  },
} as const;

export type CanvasConfig = typeof canvasConfigs[keyof typeof canvasConfigs];
export type CanvasType = CanvasConfig['canvasType'];
export type CanvasSlot = Pick<CanvasConfig, 'type' | 'comNS'> & {
  title: string;
};
