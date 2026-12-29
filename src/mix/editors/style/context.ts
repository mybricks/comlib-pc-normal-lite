/** 样式编辑所需的组件实例能力，由宿主显式传入。 */
export interface StyleContextProps {
  context: Pick<typeof import('../../context').default,
    'component' | 'updateFile' | 'fileSystem' | 'saveManualVersion'> & Partial<Pick<typeof import('../../context').default, 'config'>>;
}
