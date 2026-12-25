import type { FilesMap } from '.'

// 设计态画布给 <Button className={styles.btn}/> 首次填色时，保留原按钮和焦点。
// 订阅跟随 styles 对象，不在模块导出或业务 props 上添加字段。
const missingByStyles = new WeakMap<object, Record<string, boolean>>()

// 例如只改 .header 的颜色，文件系统会生成新模块，但 Gallery.tsx 仍持有原来的模块。
// 记住它实际导入的那一份，之后补 .btn 时才能让 Gallery 读到新映射。
export function registerImport(component: FilesMap[string], style: FilesMap[string]) {
  const createObservable = (window as any).mybricks?.createObservable
  if (!createObservable) return

  const missing = style.missingClasses ??= createObservable({})
  missingByStyles.set(style.module.default, missing)
  const imports = component.designStyles ??= new Map()
  imports.set(style.file.filename, style.module)
}

// 例如画布渲染时读取尚未定义的 styles.btn，让宿主记住谁读过 "css:btn"。
// 此时只读不通知。普通 Less 和运行态没有登记，不会订阅。
export function trackMissingClass(styles: object, key: string) {
  const missing = missingByStyles.get(styles)
  if (missing) void missing['css:' + key]
}

// 例如保留 .header，新增 .btn → theme__module__less--btn，允许原地更新。
// 改动 @import、删除或改名 .header、改变旧映射、新增 :global(.btn) → btn 均走原重载。
export function onlyAddsLocalClasses(
  entry: FilesMap[string],
  previous: Record<string, string>,
  previousImports: Set<string>,
) {
  if (previousImports.size !== entry.dependencies.size) return false
  // @import 从 a.less 换成 b.less 时数量没变，也必须重载。打包目标为 ES5，先将 Set 转成数组再遍历。
  if (Array.from(previousImports).some(path => !entry.dependencies.has(path))) return false

  const next = entry.module.classMap
  const before = Object.keys(previous)
  const after = Object.keys(next)
  if (after.length <= before.length || before.some(key => next[key] !== previous[key])) return false
  for (const key of after) {
    if (!Object.prototype.hasOwnProperty.call(previous, key) && next[key] === key) return false
  }
  return true
}

// 只在设计态已有的 .module.less 纯新增局部类、且所有导入方都通过挂载检查后读源码。
// 例如新增 .btn，return <Button className={styles.btn || "btn"}/> 会在渲染时重读类名。
// const btn = styles.btn、缓存的 JSX 或独立的 React.memo 可能保留旧值，无法确认时交回原重载。
function isDirectClassUsage(source: string, addedClasses: string[]) {
  if (!/\bimport\s+styles\s+from\s+['"][^'"]+\.module\.less['"]/.test(source)) return false
  if (/\bmemo\b/.test(source)) return false

  // useState(0) 只保存计数，不影响按钮。useMemo(() => { return <Button .../> }, []) 保存的是 JSX。
  const cachedJsx = /\b(?:useState|useRef|useMemo)\s*\(\s*(?:\(\s*\)\s*=>\s*)?(?:\{\s*return\s*)?\(?\s*</
  if (cachedJsx.test(source)) return false

  // 只认第一个返回的 JSX。若 comRef 只返回 <Child/>，按钮在另一个普通函数里，
  // 无论 Child 写在前面还是后面，都不能靠父组件的订阅保证两个按钮实例一起更新。
  const [beforeRender, firstRender] = source.split(/\breturn\s*\(?\s*</, 2)
  if (!firstRender || !/\bcomRef\s*\(|\bexport\s+default\s+function\b/.test(beforeRender)) return false

  // 只认 className={styles.btn} 和 className={(styles.btn || "btn")} 这类直接读取。
  const className = /\bclassName\s*=\s*\{\s*\(?\s*styles\.([\w$]+)\s*(?:\|\|\s*['"][\w-]+['"])?\s*\)?\s*\}/g
  const direct = new Set(Array.from(firstRender.matchAll(className), match => match[1]))
  if (!addedClasses.every(name => direct.has(name))) return false

  // 去掉直接引用后还剩 styles.btn，例如输入框直接读取、按钮却缓存了它，整份模块仍要重载。
  // const skin = styles 这类引用无法确定读了哪个类，也走重载。
  const rest = beforeRender + source.slice(beforeRender.length).replace(className, '')
  const reads = rest.matchAll(/\bstyles\b(?!\s+from\b)(?:\s*\.\s*([\w$]+))?/g)
  return !Array.from(reads).some(([, name]) => !name || addedClasses.includes(name))
}

// 例如 A.tsx 和 B.tsx 共用 theme.module.less，B 还挂载了命名导出的 <Other/>。
// 先检查全部导入方，再发通知。只要有一个不支持原地更新，就返回 false，让 A、B 一起按原顺序重载。
// 仅声明 Other 但没有挂载时，不阻止默认组件原地更新。
export function tryRefreshAddedClasses(
  filesMap: FilesMap,
  entry: FilesMap[string],
  previousClassMap: Record<string, string>,
) {
  const missing = entry.missingClasses
  if (!missing || !entry.dependedBy.size) return false
  const dependents = Array.from(entry.dependedBy, filename => filesMap[filename])
  for (const dependent of dependents) {
    if (!dependent?.designStyles?.has(entry.file.filename)) return false
    // 同时导入 a、b 两份样式时，不能把 a 的 styles.btn 当成 b 新增的 .btn。
    if (dependent.designStyles.size > 1) return false
    if (!dependent.forceUpdateSet.size || dependent.errors.runtime) return false
    if (Object.values(dependent.namedEntries || {}).some(named => named.forceUpdateSet.size || named.errors.runtime)) return false
  }

  // 例如同时补 .btn 和 .icon，任一导入方没有直接读取其中一个类，就在改映射、发通知前整体退出。
  const addedClasses = Object.keys(entry.module.classMap).filter(key =>
    !Object.prototype.hasOwnProperty.call(previousClassMap, key))
  for (const dependent of dependents) {
    if (!isDirectClassUsage(decodeURIComponent(dependent.file.source), addedClasses)) return false
  }

  // 先让所有导入方读到新映射，再通知组件。例如 styles.btn 从 "btn" 变成 "theme__module__less--btn"。
  missingByStyles.set(entry.module.default, missing)
  for (const dependent of dependents) {
    dependent.designStyles!.get(entry.file.filename)!.default = entry.module.default
  }
  for (const dependent of dependents) dependent.forceUpdateSet.forEach(fn => fn())
  for (const key of addedClasses) missing['css:' + key] = true
  return true
}
