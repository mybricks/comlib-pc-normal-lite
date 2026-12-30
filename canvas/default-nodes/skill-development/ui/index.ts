import YAML from 'yaml'
import runtime from './runtime'

const testRoot = 'skill-development-test'

export default {
  title: '新技能节点',
  type: 'skill.development',
  isPrototypeCanvas: true,
  showInMultiCanvasesList: false,
  createDefaultCanvas: false,
  sourceRoot: 'src',
  testRoot,
  createFiles: ({ comId }: { comId: string }) => [
    {
      fileName: 'src/SKILL.md',
      content: `---
name: example-node
description: 示例扩展节点模板，根据实际使用场景填写。
---

`,
    },
    {
      fileName: 'src/ui/index.ts',
      content: `import runtime from './runtime'

export default {
  type: 'example-node',
  title: '示例节点',
  runtime,
}
`,
    },
    {
      fileName: 'src/ui/runtime.tsx',
      content: `import React from 'react'
import { comRef } from 'mybricks'
import styles from './runtime.module.less'

export default comRef(function ExampleNode() {
  return (
    <div className={styles.container}>
      示例节点
    </div>
  )
})
`,
    },
    {
      fileName: 'src/ui/runtime.module.less',
      content: `.container {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
}
`,
    },
    {
      fileName: `${testRoot}/canvas.yaml`,
      content: YAML.stringify({ id: comId, title: '技能测试', type: 'skill.development' }),
    },
  ],
  runtime,
  config: () => ({
    getFrontendMode: () => 'lingstyle-skill',
    getEntryFile: () => 'ui',
  }),
}
