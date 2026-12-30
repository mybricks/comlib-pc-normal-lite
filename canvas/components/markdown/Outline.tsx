import React, { useEffect, useRef, useState } from 'react'
import { BarsOutlined, DoubleLeftOutlined, PushpinFilled, PushpinOutlined, RightOutlined } from '@ant-design/icons'
import { relativeTop, scrollParent } from './scroll'
import styles from './index.less'

interface Heading {
  element: HTMLElement
  title: string
  level: number
  children: Heading[]
}

function headings(root: HTMLElement) {
  const tree: Heading[] = []
  const stack: Heading[] = []
  const items: Heading[] = []
  root.querySelectorAll<HTMLElement>('.markdown-body :is(h1,h2,h3)').forEach(element => {
    const title = element.textContent?.trim()
    if (!title || element.closest('[data-footnotes]')) return
    const level = Number(element.tagName[1])
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    const item = { element, title, level, children: [] }
    const siblings = stack.length ? stack[stack.length - 1].children : tree
    siblings.push(item)
    stack.push(item)
    items.push(item)
  })
  return { tree, items }
}

function Entry({ item, active, jump }: {
  item: Heading
  active?: Heading
  jump: (item: Heading) => void
}) {
  const [expanded, setExpanded] = useState(true)
  return (
    <li>
      <div className={styles.row}>
        {!!item.children.length && (
          <button aria-label={`${expanded ? '折叠' : '展开'}${item.title}`}
            aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <RightOutlined rotate={expanded ? 90 : 0} />
          </button>
        )}
        <button className={styles.label} title={item.title} onClick={() => jump(item)}
          aria-current={item === active ? 'location' : undefined}>
          {item.title}
        </button>
      </div>
      {expanded && !!item.children.length && (
        <ul>{item.children.map((child, index) =>
          <Entry key={index} item={child} active={active} jump={jump} />
        )}</ul>
      )}
    </li>
  )
}

export default function Outline({ root, content }: {
  root: React.RefObject<HTMLDivElement>
  content: string
}) {
  const [tree, setTree] = useState<Heading[]>([])
  const [active, setActive] = useState<Heading>()
  const [mode, setMode] = useState<'closed' | 'open' | 'pinned'>('closed')
  const [height, setHeight] = useState(320)
  const dock = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number>()
  const pinned = mode === 'pinned'

  useEffect(() => {
    const container = root.current!
    const { tree, items } = headings(container)
    setTree(tree)
    if (!items.length) {
      setMode('closed')
      return
    }
    const parent = scrollParent(container)
    setActive(items[0])
    if (!parent) return
    function update() {
      if (!parent || parent.scrollTop <= 0) {
        setActive(items[0])
        return
      }
      const bottom = parent.scrollTop + parent.clientHeight >= parent.scrollHeight - 1
      const current = bottom ? items[items.length - 1] : items.findLast(item => relativeTop(item.element, parent) <= 40)
      setActive(current || items[0])
    }
    const resize = new ResizeObserver(() => {
      setHeight(Math.max(90, Math.min(360, parent.clientHeight - 12)))
      update()
    })
    resize.observe(parent)
    resize.observe(container)
    parent.addEventListener('scroll', update)
    update()
    return () => {
      resize.disconnect()
      parent.removeEventListener('scroll', update)
    }
  }, [root, content])

  useEffect(() => {
    if (mode === 'closed') return
    function outside(event: PointerEvent) {
      if (!event.composedPath().includes(dock.current!)) setMode(prev => prev === 'pinned' ? prev : 'closed')
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && (!pinned || event.composedPath().includes(dock.current!))) setMode('closed')
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      clearTimeout(closeTimer.current)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [mode, pinned])

  function jump({ element }: Heading) {
    const parent = root.current && scrollParent(root.current)
    if (parent) parent.scrollBy({ top: relativeTop(element, parent) - 36, behavior: 'smooth' })
    if (!pinned) setMode('closed')
  }

  if (!tree.length) return null
  return (
    <div className={styles.anchor} data-pinned={pinned}>
      <div ref={dock} className={`${styles.dock} nodrag nopan nowheel`}
        onPointerEnter={event => {
          clearTimeout(closeTimer.current)
          if (event.pointerType === 'mouse' && !pinned) setMode('open')
        }}
        onPointerLeave={event => {
          if (event.pointerType === 'mouse' && !pinned) closeTimer.current = window.setTimeout(() => setMode('closed'), 200)
        }}
        onClick={event => event.stopPropagation()}>
        {mode === 'closed' ? (
          <button className={styles.trigger} aria-label="打开目录" onClick={() => setMode('open')}><BarsOutlined /></button>
        ) : (
          <nav aria-label="文档目录" style={{ maxHeight: height }}>
            <div className={styles.bar}>
              <strong>目录</strong>
              <button aria-pressed={pinned} title={pinned ? '取消固定' : '固定目录'}
                onClick={() => setMode(pinned ? 'open' : 'pinned')}>
                {pinned ? <PushpinFilled /> : <PushpinOutlined />}
              </button>
              <button title="收起目录" onClick={() => setMode('closed')}><DoubleLeftOutlined /></button>
            </div>
            <ul>{tree.map((item, index) => <Entry key={index} item={item} active={active} jump={jump} />)}</ul>
          </nav>
        )}
      </div>
    </div>
  )
}
