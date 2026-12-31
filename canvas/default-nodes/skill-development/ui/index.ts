// import YAML from 'yaml'
import runtime from './runtime'
import type { CanvasSkillFile } from '../../../extensions/load/skill-plugin'

declare global {
  interface Window {
    _lingstyle_skill_default_data_?: { files: {fileName: string, source: string }[] }
  }
}

// const testRoot = 'skill-development-test'

export default {
  title: '新技能节点',
  type: 'skill.development',
  isPrototypeCanvas: true,
  showInMultiCanvasesList: false,
  createDefaultCanvas: false,
  sourceRoot: 'src',
  // testRoot,
  createFiles: (/* { comId }: { comId: string } */) => {
    const files = typeof window !== 'undefined' ? window._lingstyle_skill_default_data_?.files : undefined
    const sourceFiles = Array.isArray(files)
      ? files.map(({ fileName, source }) => ({ fileName: `src/${fileName}`, content: decodeURIComponent(source) }))
      : [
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
            content: `import React, { useState } from 'react'
import { comRef } from 'mybricks'
import styles from './runtime.module.less'

export default comRef(function ExampleNode() {
  const [expanded, setExpanded] = useState(true)

  return (
    <div className={styles.container}>
      <header className={styles.toolbar}>
        <div className={styles.title}>示例节点</div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.button}
            aria-expanded={expanded}
            onClick={() => setExpanded(value => !value)}
          >
            {expanded ? '收起' : '展开'}
          </button>
        </div>
      </header>
      {expanded && (
        <main className={styles.content}>
          <div className={styles.placeholder}>内容区</div>
        </main>
      )}
    </div>
  )
})
`,
          },
          {
            fileName: 'src/ui/runtime.module.less',
            content: `.container {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 240px;
  box-sizing: border-box;
  overflow: hidden;
  background: #fff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  color: #1f2937;
  font-size: 14px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid #e5e7eb;
}

.title {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 8px;
}

.button {
  padding: 5px 12px;
  border: 1px solid #d1d5db;
  border-radius: 4px;
  background: #fff;
  color: inherit;
  font: inherit;
  cursor: pointer;

  &:hover {
    background: #f3f4f6;
  }

  &:focus-visible {
    outline: 2px solid #6b7280;
    outline-offset: 2px;
  }
}

.content {
  display: flex;
  flex: 1;
  min-height: 180px;
  padding: 16px;
  box-sizing: border-box;
  overflow: auto;
}

.placeholder {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  border: 1px dashed #d1d5db;
  border-radius: 6px;
  background: #f9fafb;
  color: #6b7280;
}
`,
          },
        ]
    return [
      ...sourceFiles,
      // {
      //   fileName: `${testRoot}/canvas.yaml`,
      //   content: YAML.stringify({ id: comId, title: '技能测试', type: 'skill.development' }),
      // },
    ]
  },
  runtime,
  config: () => ({
    getFrontendMode: () => 'lingstyle-skill',
    getEntryFile: () => 'ui',
  }),
}
