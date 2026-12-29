import runtime from './runtime'
import { isCanvasManifest } from '../../../global/source-path'

export default {
  title: '做技能节点',
  type: 'skill.development',
  isPrototypeCanvas: true,
  showInMultiCanvasesList: false,
  createDefaultCanvas: false,
  createFiles: () => [
    {
      fileName: `src/SKILL.md`,
      content: '',
    },
  ],
  runtime,
  config: (getFiles: () => Array<{ fileName: string }>) => ({
    getFrontendMode: () => 'prototype',
    getEntryFile: () => {
      const entryFile = 'app/index.tsx'
      const manifest = getFiles().find(file => isCanvasManifest(file.fileName))
      return manifest ? manifest.fileName.slice(0, -'canvas.yaml'.length) + entryFile : entryFile
    },
  }),
}
