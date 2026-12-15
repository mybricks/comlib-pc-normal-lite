import React from 'react'
import MermaidMarkdown from '../components/MermaidMarkdown'
import test from './test.md'
import styles from './index.less'

export default function () {
  return (
    <div className={styles.container}>
      <MermaidMarkdown
        content={test}
      />
    </div>
  )
}