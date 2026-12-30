import canvasContext from '../../global/canvasContext'

export default function getCode() {
  return canvasContext.getSourceFiles().map(({ fileName, source }) => ({
    path: fileName,
    content: decodeURIComponent(source)
  }))
}
