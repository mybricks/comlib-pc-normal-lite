import { getComponentContext, getComponentProps } from '../global/component-context'

export function getMixContext(props: any) {
  const componentId = props.id
  return getComponentContext(props, {
    getCanvasContainer: root => root.getElementById(componentId),
  })
}

export { getComponentProps as getMixProps }
