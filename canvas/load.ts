import { registerSandbox } from './global/sandbox'

export default function({ data }) {
  return registerSandbox(data)
}

export { getCanvasData } from './global/sandbox'
