import globalContext from '../global-context';
import { generate as generateGlobalSelector, ident } from 'css-tree';
import config from '../context/config';
import type { StyleContextProps } from './style/context';
import { parseLess, stringifyLess, tryParseLess } from '../utils/transform/less';
import { debounce } from '../../utils/debounce'
import { undoRedoManager } from './undoRedo'
import { convertCamelToHyphen } from '../../utils/string'
import { getImageSizeAtElementWidth } from '../../helpers/image'
import { randomUUID } from '../utils/uuid'
import { getElementLabel, buildElementStyleUpdateAiRequest, buildElementImageUpdateAiRequest, buildElementSvgUpdateAiRequest } from './setSegment/elementChip'
import { patchJsxInlineStyle, patchDataStyleInfo, injectStyleAttrIntoJSX, appendToInlineStyleAttr, removeFromInlineStyleAttr, StyleInfoEntry,removeInlineStylePropertiesByRange, rewriteInlineShorthandStyle, isInlineShorthandProperty } from './style/helpers/patchJsxInlineStyle'
import { resolveLessFilePath } from './style/helpers/resolveLessFilePath'
import { createResolvedLessRulePatcher } from './style/helpers/createResolvedLessRulePatcher'
import { patchLessRuleByAtRules } from './style/helpers/patchLessRuleByAtRules'
import { findUniqueGlobalLessRule, parseGlobalSelector, splitSharedGlobalRule } from './style/helpers/findUniqueGlobalLessRule'
import type { GlobalLessRule } from './style/helpers/findUniqueGlobalLessRule'
import { findGlobalAppendScope, prepareGlobalLessAppend } from './style/helpers/prepareGlobalLessAppend'
import { createFreedomPlanWithInline } from './style/helpers/createFreedomPlanWithInline'
import type { FreedomPlan } from './style/helpers/createFreedomPlanWithInline'
import { createInlineStyleHistory } from './style/helpers/createInlineStyleHistory'
import { isAncestorStateStyleSelector, isStateStyleSelector } from './style/helpers/stateStyleSelector'
import { getInitialInlineStyleSnapshot, applyInlineStyleSnapshots, patchSingleElementInlineStyle } from './style/helpers/createSetStyleHandler'
import {
  createDOMSourceLocationSnapshot,
  restoreDOMSourceLocationSnapshot,
  shiftDOMSourceLocationsAfterReplacement,
  type SourceReplacement,
} from './setSegment/sourceLocation'

export const STATIC_SRC_RE = /\bsrc=(["'])([^"']*)\1|\bsrc=\{["'`]([^"'`]*)["'`]\}/;

/**
 * 将 CSS 颜色值归一化为统一的 rgb(...) 形式，用于跨格式比较。
 * 支持：#rgb / #rrggbb → rgb(r,g,b)，rgba(r,g,b,1/1.0) → rgb(r,g,b)，统一空白。
 */
function normalizeCSSValue(v: string): string {
  const s = v.trim().toLowerCase();
  const h3 = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (h3) return `rgb(${parseInt(h3[1] + h3[1], 16)}, ${parseInt(h3[2] + h3[2], 16)}, ${parseInt(h3[3] + h3[3], 16)})`;
  const h6 = s.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/);
  if (h6) return `rgb(${parseInt(h6[1], 16)}, ${parseInt(h6[2], 16)}, ${parseInt(h6[3], 16)})`;
  // rgba(r,g,b,1) / rgba(r,g,b,1.0) 与 rgb(r,g,b) 视觉等价
  const rgba1 = s.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*1(?:\.0*)?\s*\)$/);
  if (rgba1) return `rgb(${rgba1[1]}, ${rgba1[2]}, ${rgba1[3]})`;
  return s.replace(/\s+/g, ' ');
}

// ── CSS shorthand 映射 ────────────────────────────────────────────────────────

const CSS_SHORTHAND_GROUPS: Record<string, string[]> = {
  'margin': ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'],
  'padding': ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
  'border-width': ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'],
  'border-color': ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
  'border-style': ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'],
  'border-radius': ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'],
  'background': ['background-color', 'background-image', 'background-repeat', 'background-position', 'background-size', 'background-attachment', 'background-origin', 'background-clip'],
  'gap': ['row-gap', 'column-gap'],
};

const LONGHAND_TO_SHORTHAND: Record<string, string> = {};
Object.entries(CSS_SHORTHAND_GROUPS).forEach(([shorthand, longhands]) => {
  longhands.forEach(longhand => { LONGHAND_TO_SHORTHAND[longhand] = shorthand; });
});

// 清除单个属性时，也查一下它是否来自某条简写的预览。
function getPreviewSourceProperties(property: string) {
  const properties = [property, LONGHAND_TO_SHORTHAND[property]];
  const borderDetail = property.match(/^border-(top|right|bottom|left)-(width|style|color)$/);
  if (borderDetail) {
    // 只有边框的宽度、线型、颜色需要多查：例如 border-top-width 还可能来自 border-top 或 border。
    properties.push(`border-${borderDetail[1]}`, 'border');
  }
  return properties.filter(Boolean);
}

function camelToKebab(str: string) {
  return str.replace(/([A-Z])/g, '-$1').toLowerCase();
}

function isExplicitUnsetValue(value: unknown): boolean {
  return typeof value === 'string' && /^unset(?:\s*!important)?$/i.test(value.trim());
}

// 判断元素是不是浏览器原生 HTML 标签；SVG 里的 path、circle 等节点不算这里的 HTML 标签。
function isNativeHtmlElement(ele: Element | null): boolean {
  if (!ele || ele.namespaceURI !== 'http://www.w3.org/1999/xhtml') return false;
  return !(document.createElement(ele.tagName.toLowerCase()) instanceof HTMLUnknownElement);
}

function getExplicitClearPatch(
  selector: unknown,
  value: unknown,
): { writes: Record<string, string>; deletions: string[] } | null {
  if (typeof selector !== 'string' || selector.trim().length === 0) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const entries = Object.entries(value as Record<string, unknown>);
  if (
    entries.length === 0 ||
    !entries.every(([, nextValue]) => nextValue === null || isExplicitUnsetValue(nextValue))
  ) {
    return null;
  }

  const writes: Record<string, string> = {};
  const deletions: string[] = [];
  entries.forEach(([key, nextValue]) => {
    if (nextValue === null) deletions.push(key);
    else writes[key] = String(nextValue).trim();
  });
  return { writes, deletions };
}


// 三方表格勾选时，公共地址以 " > td" 结尾。还原 .ant-table-tbody 供原有 global 查找和预览共用，
// 单格 " > td:nth-child(4)" 和带源码标记的组件仍按完整地址写入。
function getLibraryBatchSelector(params: any): string | undefined {
  const address = params.selector;
  const ele = params.focusArea?.ele;
  if (!address?.atRules || !ele || !address.selector.endsWith(` ${ele.localName}`)) return;
  if (ele.hasAttribute('data-zone-selector') || !ele.closest('[data-library-source]')) return;
  return address.selector.replace(/:global\((\.[\w-]+)\)/g, '$1');
}

function getBaseSelector(selector: string) {
  return selector.replace(/:{1,2}[a-zA-Z-]+(\([^)]*\))?$/, '').trim();
}

// 找出 cssObj 中与 targetSelector 同元素的孤儿 key（含伪类变体），用于清空后联动删除。
function findOrphanKeys(cssObj: Record<string, any>, targetSelector: string): string[] {
  const targetBase = getBaseSelector(targetSelector);
  const segments = targetBase.trim().split(/\s+/).filter(Boolean);
  const lastSegment = segments[segments.length - 1];
  const middleSegments = segments.slice(1, -1);
  const rootSegment = segments[0];

  return Object.keys(cssObj).filter(key => {
    if (key === targetSelector) return false;
    const base = getBaseSelector(key);

    // 同一路径（含伪类）可一起删除，例如 ".a .b" 与 ".a .b:hover"
    if (base === targetBase) return true;

    // 保护独立根规则，避免把 ".a .b" 的后缀 ".b" / ".b::placeholder" 误删
    if (
      segments.length > 1 &&
      !base.includes(' ') &&
      !!lastSegment &&
      (base === lastSegment || base.endsWith(lastSegment))
    ) {
      return false;
    }

    // 只清理明显由中间节点拆分出来的扁平孤儿类（例如 ".parent .mid .leaf" 里的 ".mid"）
    if (segments.length >= 3 && !base.includes(' ') && middleSegments.includes(base)) {
      const parentRoots = new Set(
        Object.keys(cssObj)
          .map(item => getBaseSelector(item).trim().split(/\s+/).filter(Boolean))
          .filter(itemSegs => itemSegs.length > 1 && itemSegs.includes(base))
          .map(itemSegs => itemSegs[0])
      );
      if (parentRoots.size === 0 || (parentRoots.size === 1 && parentRoots.has(rootSegment))) {
        return true;
      }
    }

    return false;
  });
}

// 吸收孤儿类，将孤儿类合并到目标选择器中
function absorbOrphans(cssObj: Record<string, any>, targetKey: string): void {
  const segments = targetKey.trim().split(/\s+/).filter(Boolean);
  if (segments.length < 3) return;
  for (let i = 1; i < segments.length - 1; i++) {
    const candidate = segments[i];
    if (!candidate.startsWith('.') || !cssObj[candidate]) continue;
    const parentRoots = new Set(
      Object.keys(cssObj)
        .filter(key => { const segs = key.trim().split(/\s+/); return segs.length > 1 && segs.includes(candidate); })
        .map(key => key.trim().split(/\s+/)[0])
    );
    if (parentRoots.size > 1) continue;
    const nestedPath = segments.slice(0, i + 1).join(' ');
    cssObj[nestedPath] = { ...cssObj[candidate], ...(cssObj[nestedPath] ?? {}) };
    delete cssObj[candidate];
  }
}

function expandDeletions(deletions: string[]): string[] {
  const toDelete = new Set(deletions);
  deletions.forEach(key => {
    const kebabKey = camelToKebab(key);
    const shorthand = LONGHAND_TO_SHORTHAND[kebabKey] ?? LONGHAND_TO_SHORTHAND[key];
    if (shorthand) toDelete.add(shorthand);
    const longhands = CSS_SHORTHAND_GROUPS[kebabKey] ?? CSS_SHORTHAND_GROUPS[key];
    if (longhands) longhands.forEach(lh => toDelete.add(lh));
  });
  return Array.from(toDelete);
}

function kebabToCamelProp(str: string) {
  return str.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

/**
 * 样式面板只提交属性值，不提交 CSS 声明的 priority。
 * 如果原 Less 声明带有 !important，编辑同一属性时应继续保留它，
 * 否则写回新值会把原来的优先级静默丢掉。
 */
function preserveExistingImportant(existing: unknown, next: any): any {
  if (
    typeof existing !== 'string' ||
    !/!important\s*$/i.test(existing.trim()) ||
    next === null ||
    next === undefined ||
    next === '' ||
    /!important\s*$/i.test(String(next).trim())
  ) {
    return next;
  }

  return `${String(next).trimEnd()} !important`;
}

/**
 * expandDeletions 会把 longhand 删除连带上简写（如删 backgroundImage → 也删 background）。
 * 同批 value 正在写入的属性必须排除，否则「写入 background + 删除旧 backgroundImage」
 * 会在落盘时把刚写入的 background 立刻删掉，表现为编辑器有值但 less 未更新。
 */
function filterExpandedDeletions(
  deletions: string[] | null | undefined,
  value: Record<string, any> | null | undefined,
): string[] {
  const expanded = expandDeletions(deletions || []);
  if (!value || typeof value !== 'object') return expanded;

  const protectedKeys = new Set<string>();
  Object.keys(value).forEach((key) => {
    if (value[key] === null || value[key] === undefined) return;
    protectedKeys.add(key);
    protectedKeys.add(camelToKebab(key));
    protectedKeys.add(kebabToCamelProp(key));
  });

  return expanded.filter(
    (key) =>
      !protectedKeys.has(key) &&
      !protectedKeys.has(kebabToCamelProp(key)) &&
      !protectedKeys.has(camelToKebab(key)),
  );
}

function findCompoundClassKey(cssObj: Record<string, any>, eleClassList: string[]): string | undefined {
  const validClasses = new Set(eleClassList.filter(c => c && c !== 'undefined'));
  let best: string | undefined;
  let bestCount = 0;
  for (const key of Object.keys(cssObj)) {
    if (key.includes(' ')) continue;
    const classes = (key.match(/\.([^.#[:]+)/g) ?? []).map(c => c.slice(1));
    if (classes.length < 2) continue;
    if (classes.every(c => validClasses.has(c)) && classes.length > bestCount) {
      best = key;
      bestCount = classes.length;
    }
  }
  return best;
}

/**
 * CSS Modules 运行时类名 → 源码类名（`pages_Foo_index__module__less--header` → `header`）。
 * 前缀须含 `_`（编码后的文件路径），避免把手写的 `block--modifier` / `aiChat-inputArea` 截断。
 */
function extractOriginalClassName(runtimeClass: string): string | undefined {
  const ddIdx = runtimeClass.lastIndexOf('--');
  if (ddIdx > 0 && runtimeClass.slice(0, ddIdx).includes('_')) {
    return runtimeClass.slice(ddIdx + 2);
  }
  const dashIdx = runtimeClass.lastIndexOf('-');
  if (dashIdx > 0 && runtimeClass.slice(0, dashIdx).includes('_')) {
    return runtimeClass.slice(dashIdx + 1);
  }
  return undefined;
}

/**
 * 把选择器里的 CSS Modules 运行时类名整体还原为源码类名。
 * 样式面板传来的 selector 可能是运行时哈希名（`.pages_Foo__module__less--header`），
 * 直接落盘会在 Less 顶层生成编译后二次哈希、永远匹配不到元素的脏规则。
 */
function demangleHashedSelector(selector: string): string {
  return selector.replace(/\.([a-zA-Z_][\w-]*)/g, (token, cls: string) => {
    const original = extractOriginalClassName(cls);
    return original ? `.${original}` : token;
  });
}

/**
 * 第 5 条匹配策略：处理 CSS Modules 哈希类名场景。
 *
 * 触发条件（同时满足）：
 *   1. fullSelector 含 '--'（CSS Modules 哈希分隔符）
 *   2. 最后一段是复合类选择器（含多个 .class）
 *
 * 核心逻辑：
 *   - 从最后一段的各 class 中提取原始类名（取 lastIndexOf('--') 之后的部分）
 *   - 将有 '--' 的（哈希化的动态类）与没有 '--' 的（静态基类）区分开
 *   - 优先对"哈希化的动态类"做 shrink match（含祖先路径）和独立 match
 *   - 返回 cssObj 中第一个命中的 key
 */
function tryResolveCSSModulesHashedSelector(
  cssObj: Record<string, any>,
  fullSelector: string,
): string | undefined {
  if (!fullSelector.includes('--')) return undefined;

  const segments = fullSelector.trim().split(/\s+/).filter(Boolean);
  const lastSeg = segments[segments.length - 1];

  // 最后一段必须是复合类（含 >= 2 个 .class）
  const rawClasses = (lastSeg.match(/\.([^.#[:]+)/g) ?? []).map(c => c.slice(1));
  if (rawClasses.length < 2) return undefined;

  // 区分"哈希动态类"和"静态基类"
  // 有 '--' 的是 CSS Modules 哈希类（如 pages_...--cyan → 原始名 cyan）
  const dynamicClasses = rawClasses
    .filter(c => c.includes('--'))
    .map(c => c.slice(c.lastIndexOf('--') + 2));

  if (dynamicClasses.length === 0) return undefined;

  const ancestorSegs = segments.slice(0, -1); // 祖先路径段（已是原始类名）

  for (const origName of dynamicClasses) {
    const cls = '.' + origName;
    // 优先尝试含祖先路径的 key（从最长到最短）
    for (let i = 0; i < ancestorSegs.length; i++) {
      const cand = [...ancestorSegs.slice(i), cls].join(' ');
      if (cssObj[cand] !== undefined) return cand;
    }
    // 尝试独立 key（已存在于 cssObj 时直接返回）
    if (cssObj[cls] !== undefined) return cls;
    // cssObj 中尚无此 key（首次写入）：直接返回独立类名。
    // 这样首次写入也会落到 ".cyan" 而非哈希复合键，完全避免产生脏键。
    return cls;
  }

  return undefined;
}

/**
 * 访问平台的 shadow DOM（样式注入在其中），等同于 editors-pc-common 的 getDocument()。
 */
function getShadowDoc(): Document | ShadowRoot {
  return (document.getElementById('_mybricks-geo-webview_') as HTMLElement | null)?.shadowRoot
    ?? (document as unknown as ShadowRoot);
}

/**
 * 简易 CSS 特指度分值（用于与纯单类 targetKey 做大小比较，不需要精确三元组）。
 * - `:where()` 贡献 0 特指度
 * - ID 选择器 #xxx：100
 * - 类/属性/伪类 .cls / [attr] / :hover：10
 * - 元素标签 div / th：1
 */
function simpleSpecificity(selector: string): number {
  const s = selector.replace(/:where\([^)]*\)/g, '');
  const ids = (s.match(/#[\w-]+/g) ?? []).length * 100;
  const classes = (s.match(/\.[\w-]+|\[[\w\s=^$*|~"']+\]/g) ?? []).length * 10;
  const tagMatches = (s.match(/(?:^|[\s>+~,])([a-z][a-z0-9-]*)(?=[.#:[\s>+~,{]|$)/g) ?? [])
    .map(m => m.trim())
    .filter(t => !['not', 'is', 'has', 'where', 'matches', 'nth', 'child', 'type', 'last', 'first', 'only', 'root', 'any'].includes(t));
  return ids + classes + tagMatches.length;
}

/**
 * 计算两个选择器分支的结构匹配程度。
 * actualSelector 可以是带作用域前缀或运行时路径的选择器，candidate 是 Less 中的分支。
 */
function getSelectorBranchMatchScore(actualSelector: string, candidate: string): number {
  const actual = actualSelector.replace(/\s+/g, ' ').trim();
  const target = candidate.replace(/\s+/g, ' ').trim();
  if (!actual || !target) return 0;
  if (actual === target) return 4;
  if (actual.endsWith(' ' + target)) return 3;
  if (target.endsWith(' ' + actual)) return 2;
  return getSelectorLastClassToken(actual) === getSelectorLastClassToken(target) ? 1 : 0;
}

/**
 * 从逗号选择器中选出当前编辑元素对应的目标分支。
 * 不直接对所有分支取 max，避免未命中的高特指度分支抬高当前目标的基准。
 */
function getActualTargetBranches(targetKey: string, actualSelector: string): string[] {
  const branches = splitTopLevelCommaKeys(targetKey);
  if (branches.length <= 1) return branches;

  const actualBranches = splitTopLevelCommaKeys(actualSelector);
  const scores = branches.map(branch => Math.max(
    ...actualBranches.map(actual => getSelectorBranchMatchScore(actual, branch)),
  ));
  const bestScore = Math.max(...scores);

  // 末尾 class 相同只能说明候选可能相关，不能据此判定实际分支；
  // 没有完整路径匹配时不抬高目标特指度，避免误加或漏加 important。
  if (bestScore < 2) return [];
  return branches.filter((_, index) => scores[index] === bestScore);
}

/**
 * 普通写入命中顶层逗号规则时，先把共享声明复制到各个分支，再只返回当前分支。
 * 例如编辑 `.first::after` 时，不能直接修改
 * `.first::after, .last::after { ... }` 的共享声明块。
 *
 * 只有当前 selector 能唯一定位一个分支时才拆分；匹配存在歧义则保留原规则，
 * 避免猜测性地改写多个具有相同末尾 selector 的分支。
 */
function splitCommaMergedTopLevelRuleForWrite(
  cssObj: Record<string, any>,
  targetKey: string,
  fullSelector: string,
): string {
  if (!targetKey.includes(',')) return targetKey;

  const branches = splitTopLevelCommaKeys(targetKey);
  if (branches.length < 2) return targetKey;

  const targetBranches = getActualTargetBranches(targetKey, fullSelector);
  if (targetBranches.length !== 1) return targetKey;

  const sharedStyle = cssObj[targetKey];
  if (!sharedStyle || typeof sharedStyle !== 'object' || Array.isArray(sharedStyle)) {
    return targetKey;
  }

  branches.forEach(branchKey => {
    const existing = cssObj[branchKey];
    cssObj[branchKey] = existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...sharedStyle, ...existing }
      : { ...sharedStyle };
  });
  delete cssObj[targetKey];
  return targetBranches[0];
}

/**
 * `background` 简写属性展开后会影响的所有 longhand（连字符格式）。
 * antd 写 `background: #1677ff` 时，浏览器会隐式将 background-image 等 reset 为初始值。
 */
const BACKGROUND_LONGHAND_PROPS = [
  'background-color', 'background-image', 'background-size',
  'background-repeat', 'background-position', 'background-origin',
  'background-clip', 'background-attachment',
];

/**
 * 扫描 shadow DOM 内的 CSSOM，收集"匹配 ele 且特指度高于 targetKey"的所有竞争规则
 * 所设置的 CSS 属性（hyphen 格式）。
 *
 * 解决场景：antd 等外部库的复合类选择器（如 `.css-xxx.ant-btn-variant-solid`，特指度 0,2,0）
 * 会覆盖组件自身的单类选择器（`.headerStockInBtn`，0,1,0），而 cssObj 扫描看不到外部样式表。
 * `background` 简写展开处理：竞争规则设置了 `background` 时，视为同时影响所有 background-* 子属性。
 * `element.matches()` 天然过滤 `:hover/:focus` 等非激活伪类规则，不受点击时 hover 状态影响。
 *
 * @returns 被更高优先级规则覆盖的 hyphen 属性名集合
 */
// 提取 CSS 选择器末尾的交互伪类（如 :hover、:focus）
const PSEUDO_TAIL_RE = /:(hover|focus|active|visited|disabled|checked|focus-within|focus-visible|placeholder-shown|indeterminate|enabled|read-only|read-write)\s*$/i;

function collectCSSOMOverriddenProps(
  ele: Element,
  targetKey: string,
  actualSelector = targetKey,
  writeProperties: string[] = [],
): Set<string> {
  const result = new Set<string>();
  let propertyProbe: CSSStyleDeclaration | undefined;
  // 借浏览器的 style 对象判断 CSS 属性关系
  // 在独立样式对象里检查两个属性是否重叠，不改页面；例如 先设置 padding-left，再设置 padding，浏览器会重设左边间距；换成 color 就不会。
  const overlapsProperty = (first: string, second: string) => {
    propertyProbe ||= ele.ownerDocument.createElement('div').style;
    propertyProbe.cssText = '';
    propertyProbe.setProperty(first, 'initial', 'important');
    propertyProbe.setProperty(second, 'inherit');
    return propertyProbe.getPropertyPriority(first) !== 'important';
  };

  // 竞争扫描也需要支持嵌套规则展开后的完整选择器（如
  // `.statGroup .statValueGreen`），否则只能按最后一个单类匹配，
  // 会把当前组件自身的嵌套规则误判成更高特指度的外部规则。
  if (!targetKey.trim()) return result;

  // 目标选择器存在逗号分支时，只按当前实际匹配的分支计算基准特指度。
  const actualTargetBranches = getActualTargetBranches(targetKey, actualSelector);
  if (actualTargetBranches.length === 0) return result;
  const targetSpec = Math.max(
    ...actualTargetBranches.map(branch => simpleSpecificity(branch)),
  );
  const targetPseudos = new Set(
    actualTargetBranches.map(branch => {
      const pseudoMatch = branch.match(PSEUDO_TAIL_RE);
      return pseudoMatch ? pseudoMatch[0].trim().toLowerCase() : null;
    }),
  );
  const hasTargetPseudo = [...targetPseudos].some(Boolean);
  const hasPlainTarget = targetPseudos.has(null);

  const getMatchingBranchSpecificity = (selectorText: string): number => {
    let maxSpecificity = -1;
    splitTopLevelCommaKeys(selectorText).forEach(branch => {
      const branchPseudoMatch = branch.match(PSEUDO_TAIL_RE);
      const branchPseudo = branchPseudoMatch ? branchPseudoMatch[0].trim() : null;

      if (hasTargetPseudo && branchPseudo) {
        // 伪类规则沿用原有逻辑：只要求 base selector 命中当前元素，
        // 不要求当前时刻真的处于 hover/focus 状态。
        if (!branchPseudo || !targetPseudos.has(branchPseudo.toLowerCase())) return;
        const branchBase = branch.slice(0, branch.lastIndexOf(branchPseudo)).trim();
        try {
          if (!branchBase || !ele.matches(branchBase)) return;
        } catch {
          return;
        }
      } else if (hasTargetPseudo && !hasPlainTarget) {
        return;
      } else {
        try {
          if (!ele.matches(branch)) return;
        } catch {
          return;
        }
      }

      maxSpecificity = Math.max(maxSpecificity, simpleSpecificity(branch));
    });
    return maxSpecificity;
  };

  try {
    const shadowDoc = getShadowDoc();
    for (const sheet of Array.from(shadowDoc.styleSheets)) {
      try {
        const visitRules = (rules: CSSRuleList) => {
          for (const rule of Array.from(rules || [])) {
            if (rule instanceof CSSStyleRule) {
              // 逗号选择器的每个分支拥有独立特指度；只比较当前元素实际命中的分支。
              if (getMatchingBranchSpecificity(rule.selectorText) <= targetSpec) continue;

              const st = rule.style;
              for (let i = 0; i < st.length; i++) {
                const property = st[i];
                result.add(property);
                // 两个方向都检查：三方库的简写可覆盖本次长写，三方库的单边声明也可覆盖本次整体简写。
                // 例：三方库写 border，面板改 border-width；三方库写 padding-left，面板改 padding。
                writeProperties.forEach(writeProperty => {
                  if (overlapsProperty(writeProperty, property) || overlapsProperty(property, writeProperty)) {
                    result.add(writeProperty);
                  }
                });
              }
              // background 简写会隐式覆盖所有 background-* longhand
              if (st.getPropertyValue('background')) {
                BACKGROUND_LONGHAND_PROPS.forEach(p => result.add(p));
              }
              continue;
            }

            const ruleType = rule.constructor?.name;
            if (ruleType === 'CSSMediaRule' && typeof window.matchMedia === 'function') {
              try {
                if (!window.matchMedia((rule as CSSMediaRule).media.mediaText).matches) continue;
              } catch {
                // 条件解析失败时保守地继续扫描，保持原有兜底行为。
              }
            } else if (
              ruleType === 'CSSSupportsRule' &&
              typeof CSS !== 'undefined' &&
              typeof CSS.supports === 'function'
            ) {
              try {
                if (!CSS.supports((rule as CSSSupportsRule).conditionText)) continue;
              } catch {
                // 条件解析失败时保守地继续扫描。
              }
            }

            // @media / @container 等 CSS 分组规则中的 CSSStyleRule 也参与竞争扫描。
            const nestedRules = (rule as CSSRule & { cssRules?: CSSRuleList }).cssRules;
            if (nestedRules) visitRules(nestedRules);
          }
        };
        visitRules(sheet.cssRules);
      } catch { /* 跨域样式表 SecurityError，跳过 */ }
    }
  } catch { /* shadowDoc 访问异常，兜底 */ }

  return result;
}

/**
 * 检查 cssObj 中是否存在"标签选择器参与组合"的规则，会以更高优先级覆盖同一属性。
 * 典型场景：th/td 等语义元素被 `.tableHeadRow th { color: #555 }` (0,1,1) 命中，
 * 而样式编辑器写出的 `.colIndustry { color: xxx }` 仅有 (0,1,0)，永远被压制。
 * 注意：仅扫描组件自身的 cssObj，外部样式表（如 antd）由 collectCSSOMOverriddenProps 负责。
 */
function hasTagBasedCompetingRule(
  cssObj: Record<string, any>,
  targetKey: string,
  tagName: string,
  propKey: string,
): boolean {
  if (!tagName || !/^\.[\w-]+$/.test(targetKey)) return false;
  const tag = tagName.toLowerCase();

  // parseLess 使用 AST 模式，保留嵌套结构。
  // 例如 .tableHeadRow { th { color: #555 } } 解析后 th 是 .tableHeadRow 值里的嵌套 key，
  // 必须递归扫描才能发现。
  function scanNested(obj: Record<string, any>): boolean {
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (typeof val !== 'object' || val === null) continue;
      const segments = key.trim().split(/\s+/);
      const hasTag = segments.some(
        seg => seg === tag || seg.startsWith(tag + ':') ||
               seg.startsWith(tag + '.') || seg.startsWith(tag + '['),
      );
      if (hasTag && propKey in val) return true;
      if (scanNested(val)) return true;
    }
    return false;
  }

  for (const key of Object.keys(cssObj)) {
    if (key === targetKey) continue;
    const val = cssObj[key];
    if (typeof val !== 'object' || val === null) continue;
    const segments = key.trim().split(/\s+/);
    const hasTag = segments.some(
      seg => seg === tag || seg.startsWith(tag + ':') ||
             seg.startsWith(tag + '.') || seg.startsWith(tag + '['),
    );
    if (hasTag && propKey in val) return true;
    if (scanNested(val)) return true;
  }
  return false;
}

// 根据选择器获取对应的css对象key
function resolveTargetKey(params: {
  cssObj: Record<string, any>;
  fullSelector: string;
  eleClassList?: string[];
  /** 还原哈希前的原始选择器，供 CSS Modules 复合类策略使用 */
  rawSelector?: string;
}): string {
  const { cssObj, fullSelector, eleClassList = [], rawSelector } = params;
  const segments = fullSelector.trim().split(/\s+/).filter(Boolean);

  // 独立完整 selector 精确匹配，优先级高于所有兼容性兜底策略。
  const exactMatchKey = Object.prototype.hasOwnProperty.call(cssObj, fullSelector)
    ? fullSelector
    : undefined;
  // 原有精确匹配没找到，就找源码里带 :global(...) 的规则
  // 比较时临时去掉:global()包装，和运行时完整路径比较
  if (!exactMatchKey) {
    const globalMatchKeys = Object.keys(cssObj).filter(key => {
      if (!key.includes(':global(')) return false;
      const parsed = parseGlobalSelectorForMatch(key);
      const runtimeSelector = parsed ? parsed.selector : '';
      return !!runtimeSelector && (runtimeSelector === fullSelector || fullSelector.endsWith(' ' + runtimeSelector));
    });
    if (globalMatchKeys.length === 1) return globalMatchKeys[0];
  }

  // 后缀遍历匹配：取路径最长（最具体）的 key；完整匹配已单独处理。
  const suffixMatchKey = Object.keys(cssObj)
    .filter(k => k !== fullSelector && k.endsWith(' ' + fullSelector))
    .sort((a, b) => b.length - a.length)[0];

  const shrinkMatchKey = segments.slice(1).reduce((found: string | undefined, _, i) => {
    if (found) return found;
    const candidate = segments.slice(i + 1).join(' ');
    return cssObj[candidate] !== undefined ? candidate : undefined;
  }, undefined as string | undefined);

  const compoundMatchKey = eleClassList.length > 0 ? findCompoundClassKey(cssObj, eleClassList) : undefined;

  // 逗号分隔选择器兼容（用顶层逗号拆分，避免 :not(a, b) 被误拆）
  const commaMatchKey = Object.keys(cssObj).find(k => {
    if (!k.includes(',')) return false;
    return splitTopLevelCommaKeys(k).some(
      s => s === fullSelector || s.endsWith(' ' + fullSelector),
    );
  });

  // CSS Modules 哈希复合类名反推（如 `.topFeatureItem.pages_xxx--cyan` → `.cyan`）。
  // 只对复合类生效，命中即优先采用：这类动态变体类必须落到独立的原始类名规则上，
  // 否则会写出特指度更高的复合选择器，反过来覆盖正确的规则。
  const cssModulesKey = tryResolveCSSModulesHashedSelector(cssObj, rawSelector ?? fullSelector);

  return cssModulesKey ?? exactMatchKey ?? commaMatchKey ?? suffixMatchKey ?? shrinkMatchKey ?? compoundMatchKey ?? fullSelector;
}

type NestedRuleTarget = {
  container: Record<string, any>;
  key: string;
  selector: string;
  score: number;
  branch?: string;
};

function expandNestedSelector(parentSelector: string, nestedSelector: string): string {
  const expanded = nestedSelector.includes('&')
    ? nestedSelector.replace(/&/g, parentSelector)
    : `${parentSelector} ${nestedSelector}`;
  return expanded.replace(/\s+/g, ' ').trim();
}

// 展开 global 生成比较地址，不修改源码 key；解析失败交给调用方保留原来的处理。
function parseGlobalSelectorForMatch(selector: string): { selector: string } | null {
  const parsed = parseGlobalSelector(selector);
  if (!parsed) return null;
  return { selector: generateGlobalSelector(parsed.ast) };
}

function getNestedSelectorMatchScore(fullSelector: string, candidate: string): number {
  const full = fullSelector.replace(/\s+/g, ' ').trim();
  const expanded = candidate.replace(/\s+/g, ' ').trim();
  if (!full || !expanded) return 0;
  if (full === expanded) return 4;
  if (full.endsWith(' ' + expanded)) return 3;
  if (expanded.endsWith(' ' + full)) return 2;
  return getSelectorLastClassToken(full) === getSelectorLastClassToken(expanded) ? 1 : 0;
}

/**
 * 选择用于 CSSOM 特指度比较的嵌套选择器。
 * 若运行时选择器还带有 `:where(.component)` 等作用域前缀，应保留该前缀；
 * 若面板只传了末段类名，则使用 Less 展开后的完整嵌套路径。
 */
function getNestedConflictSelector(fullSelector: string, nestedSelector: string): string {
  const full = fullSelector.replace(/\s+/g, ' ').trim();
  const nested = nestedSelector.replace(/\s+/g, ' ').trim();
  if (!full) return nested;
  if (!nested) return full;
  return full === nested || full.endsWith(' ' + nested) ? full : nested;
}

/**
 * 在 parseLess 保留的嵌套对象中定位目标规则。
 *
 * 普通写入只查 cssObj 顶层；`.section { .value { .green {} } }` 因此会漏掉
 * `.green`，随后在文件末尾创建同名规则。这里按 Less 展开后的选择器递归匹配，
 * 且仅在最佳候选唯一时返回，避免同一个短类名出现在多个父级时误写。
 */
function resolveNestedRuleTarget(
  cssObj: Record<string, any>,
  fullSelector: string,
  eleClassList: string[],
): NestedRuleTarget | undefined {
  const candidates: NestedRuleTarget[] = [];
  const sourceClassNames = new Set(
    eleClassList
      .filter(Boolean)
      .map(className => extractOriginalClassName(className) ?? className),
  );

  const visit = (
    container: Record<string, any>,
    parentSelectors: string[],
    depth: number,
    atRuleDepth: number,
  ) => {
    Object.entries(container).forEach(([key, value]) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return;
      // at-rule 不改变选择器祖先路径，除 @media 外继续递归查找内部规则。
      // 例如 .card { @container (width > 400px) { .title { color: red } } }，修改 .card .title 的颜色会写回原 @container 块。
      if (key.startsWith('@')) {
        // 例如 .login 和 @media print 下都有 .login，普通改色只写到媒体查询外的 .login。
        if (/^@media(?:\s|\(|$)/i.test(key)) return;
        visit(value, parentSelectors, depth, atRuleDepth + 1);
        return;
      }

      const branches = splitTopLevelCommaKeys(key);
      const expandedSelectorEntries = parentSelectors.length > 0
        ? parentSelectors.flatMap(parent => branches.map(branch => ({
          branch,
          selector: expandNestedSelector(parent, branch),
        })))
        : branches.map(branch => ({ branch, selector: branch }));
      const expandedSelectors = expandedSelectorEntries.map(({ selector }) => selector);

      if (depth > 0 || atRuleDepth > 0) {
        expandedSelectorEntries.forEach(({ branch, selector }) => {
          // CSSOM 已去掉 global 包装，比较时展开它，但写入仍保留原 key。
          const parsed = selector.includes(':global') ? parseGlobalSelectorForMatch(selector) : null;
          const matchSelector = parsed ? parsed.selector : selector;
          const finalSegment = matchSelector.trim().split(/\s+/).pop() || matchSelector;
          const finalClasses = (finalSegment.match(/\.([^.#[:]+)/g) ?? []).map(item => item.slice(1));
          if (
            sourceClassNames.size > 0 &&
            finalClasses.length > 0 &&
            !finalClasses.every(className => sourceClassNames.has(className))
          ) {
            return;
          }

          const requested = parsed ? parseGlobalSelectorForMatch(fullSelector) : null;
          const normalizedRequest = requested ? requested.selector : fullSelector;
          const score = getNestedSelectorMatchScore(normalizedRequest, matchSelector);
          // global 规则不能仅凭末段类名猜位置，否则会改到另一个业务范围。
          if (score > 0 && (!selector.includes(':global') || score >= 3)) {
            candidates.push({
              container,
              key,
              selector: matchSelector,
              score,
              branch: branches.length > 1 ? branch : undefined,
            });
          }
        });
      }

      visit(value, expandedSelectors, depth + 1, atRuleDepth);
    });
  };

  visit(cssObj, [], 0, 0);
  if (candidates.length === 0) return undefined;

  const bestScore = Math.max(...candidates.map(candidate => candidate.score));
  const bestCandidates = candidates.filter(candidate => candidate.score === bestScore);
  const uniqueTargets = bestCandidates.filter((candidate, index) =>
    bestCandidates.findIndex(item => item.container === candidate.container && item.key === candidate.key) === index
  );
  return uniqueTargets.length === 1 ? uniqueTargets[0] : undefined;
}

/**
 * 按顶层逗号拆分嵌套 key（如 "&:hover, &:focus" → ["&:hover", "&:focus"]），
 * 忽略括号内的逗号（如 "&:not(a, b)"）。
 */
function splitTopLevelCommaKeys(key: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < key.length; i++) {
    const ch = key[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(key.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(key.slice(start).trim());
  return parts.filter(Boolean);
}

/** 取选择器末尾 class token（如 ".a .b.c" → ".c"） */
function getSelectorLastClassToken(selectorPart: string): string {
  const lastSegment = selectorPart.trim().split(/\s+/).pop() || selectorPart;
  const classTokens = lastSegment.split('.').filter(Boolean);
  return classTokens.length > 0 ? '.' + classTokens[classTokens.length - 1] : lastSegment;
}

/**
 * 判断逗号分支是否对应当前正在编辑的选择器末段。
 * 兼容：精确匹配、作用域后缀、CSS Modules 哈希（- / --）。
 */
function commaBranchMatchesSelector(branch: string, fullSelector: string): boolean {
  const selectorLastSeg = fullSelector.trim().split(/\s+/).pop() || fullSelector;
  const selectorLastToken = getSelectorLastClassToken(fullSelector);
  const selClass = selectorLastToken.replace(/^\./, '');

  if (branch === fullSelector || branch.endsWith(' ' + fullSelector)) return true;
  if (branch === selectorLastSeg || branch.endsWith(' ' + selectorLastSeg)) return true;

  const branchLastToken = getSelectorLastClassToken(branch);
  if (branchLastToken === selectorLastToken) return true;

  const branchClass = branchLastToken.replace(/^\./, '');
  return !!selClass && (
    branchClass === selClass ||
    branchClass.endsWith('-' + selClass) ||
    branchClass.endsWith('--' + selClass)
  );
}

/**
 * 删除时：若属性落在顶层逗号合并规则（如 ".resetBtn, .queryBtn { min-width }"）中，
 * 先拆成独立分支（其它分支保留共享样式），再只从匹配当前编辑选择器的分支删除属性。
 * 与 tryWriteNestedPseudo 对 "&:hover, &:focus" 的拆分策略一致。
 */
function deleteFromCommaMergedTopLevelRules(
  cssObj: Record<string, any>,
  fullSelector: string,
  expandedDeletions: string[],
): void {
  const commaKeys = Object.keys(cssObj).filter(k => k.includes(','));
  for (const commaKey of commaKeys) {
    const branches = splitTopLevelCommaKeys(commaKey);
    if (branches.length < 2) continue;
    if (!branches.some(b => commaBranchMatchesSelector(b, fullSelector))) continue;

    const sharedStyle = cssObj[commaKey];
    if (!sharedStyle || typeof sharedStyle !== 'object' || Array.isArray(sharedStyle)) continue;

    // 拆分：各分支先继承共享样式；已有同名 key 时不覆盖其已有属性
    for (const branch of branches) {
      const existing = cssObj[branch];
      if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
        cssObj[branch] = { ...sharedStyle, ...existing };
      } else {
        cssObj[branch] = { ...sharedStyle };
      }
    }
    delete cssObj[commaKey];

    // 只从当前编辑分支删除
    for (const branch of branches) {
      if (!commaBranchMatchesSelector(branch, fullSelector)) continue;
      if (!cssObj[branch] || typeof cssObj[branch] !== 'object') continue;
      expandedDeletions.forEach(k => { delete cssObj[branch][k]; });
      if (Object.keys(cssObj[branch]).length === 0) {
        delete cssObj[branch];
      }
    }
  }
}

/**
 * 删除时：属性实际写在更短的后缀选择器上（如 `.resetBtn { min-width }`），
 * 而 resolveTargetKey 命中了更长路径（如 `.contentArea ... .resetBtn`）时，
 * 需要把 deletions 同步落到所有 fullSelector 的后缀候选 key 上。
 *
 * 只取路径后缀（segments.slice(i)），不会误伤中间祖先（如单独的 .formActions）。
 */
function deleteFromShorterMatchingRules(
  cssObj: Record<string, any>,
  fullSelector: string,
  targetKey: string,
  expandedDeletions: string[],
): void {
  const segments = fullSelector.trim().split(/\s+/).filter(Boolean);
  const candidates = new Set<string>();

  for (let i = 0; i < segments.length; i++) {
    const candidate = segments.slice(i).join(' ');
    if (candidate) candidates.add(candidate);
  }

  const lastToken = getSelectorLastClassToken(fullSelector);
  if (lastToken) candidates.add(lastToken);

  for (const key of candidates) {
    if (key === targetKey) continue;
    if (key.includes(',')) continue; // 逗号合并由 deleteFromCommaMergedTopLevelRules 处理
    const styleObj = cssObj[key];
    if (!styleObj || typeof styleObj !== 'object' || Array.isArray(styleObj)) continue;

    expandedDeletions.forEach(k => { delete styleObj[k]; });
    if (Object.keys(styleObj).length === 0) {
      delete cssObj[key];
    }
  }
}

/**
 * 检测 fullSelector 是否命中 cssObj 中的嵌套伪类/伪元素规则（如 ".pageBtn" 下的 "&:disabled"），
 * 若命中则直接在原位写入样式，完全保留 Less 嵌套结构，并清理可能存在的历史孤儿复合规则。
 *
 * 背景：parseLess 会将 `&:disabled { ... }` 解析为父规则下的嵌套 key；
 * resolveTargetKey 只查顶层 key，导致 .pageBtn:disabled 匹配失败，退化成
 * 创建全路径孤立复合选择器（如 ".container ... .pageBtn:disabled"）。
 *
 * 逗号合并写法兼容：`&:hover, &:focus { ... }` 这种写法，parseLess（见
 * less/index.ts 的 getRawSelector）会把两个逗号分支的选择器 join 成同一个
 * key `"&:hover, &:focus"`，而不是拆成两条独立记录。若只精确匹配 `"&:focus"`
 * 必然找不到，会误判为"未命中嵌套伪类"，退化成创建一条全路径的孤立规则——
 * 这条新规则的 CSS 优先级比原有的 `.xxx:focus` 更高，会在视觉上覆盖/与原规则
 * 冲突（典型现象：背景面板出现两个"同时生效"但实际只有一个可见的背景图层）。
 * 因此这里精确匹配失败时，进一步在同层所有以 "&" 开头、含逗号的 key 里按顶层
 * 逗号拆开找命中的分支，命中即视为找到同一条嵌套规则。
 *
 * 命中合并 key 后不会直接往共享块里写（那样会让 :hover/:focus 两个状态同时被改动，
 * 编辑器里每个伪类 tab 理应能独立编辑）。而是先把合并 key 拆成各自独立的分支
 * （如 "&:hover"、"&:focus"），每个分支先复制一份原共享样式作为初始值——这样
 * 没被编辑的那个状态视觉效果不变——再只把这次的新值写入当前正在编辑的分支。
 * 拆分后两个分支各自独立，后续编辑互不影响。
 *
 * 返回 true 表示已处理，调用方应跳过后续的 resolveTargetKey 流程；
 * 返回 false 表示未命中，继续走正常流程。
 */
function tryWriteNestedPseudo(
  cssObj: Record<string, any>,
  fullSelector: string,
  value: Record<string, any>,
  deletions: string[] | null,
): boolean {
  // 例如源码同时存在 `.certCheckItem .certLink:hover` 时，fullSelector 就是这条完整规则。
  // 即使还能找到 `.certCheckItem { .certLink:hover { ... } }` 的嵌套候选，也不能把完整规则当成孤儿清理。
  if (Object.prototype.hasOwnProperty.call(cssObj, fullSelector)) return false;
  const segments = fullSelector.trim().split(/\s+/).filter(Boolean);
  if (segments.length < 2) return false;

  // 按 shrinkMatchKey 相同顺序遍历候选后缀（从长到短），取最短匹配
  for (let i = 1; i < segments.length; i++) {
    const candidate = segments.slice(i).join(' ');

    // 只关注单段候选（无空格）
    if (candidate.includes(' ')) continue;

    // 必须是「单类名 + 伪类/伪元素」形式，支持 :disabled、::placeholder、:hover:not(:disabled) 等
    const pseudoMatch = candidate.match(/^(\.[^:]+)(:{1,2}.+)$/);
    if (!pseudoMatch) continue;

    const [, base, pseudo] = pseudoMatch;
    if (!cssObj[base] || typeof cssObj[base] !== 'object') continue;

    const nestedKey = '&' + pseudo;
    const mergedKey = cssObj[base][nestedKey] === undefined
      ? Object.keys(cssObj[base]).find(k =>
          k.startsWith('&') && k.includes(',') && splitTopLevelCommaKeys(k).includes(nestedKey)
        )
      : undefined;
    if (cssObj[base][nestedKey] === undefined && mergedKey === undefined) continue;

    // 命中的是逗号合并块（且本身就有多个分支）：拆分成独立分支，各自继承原共享样式，
    // 避免"编辑其中一个伪类，另一个未编辑的伪类也被联动修改"。
    if (mergedKey !== undefined) {
      const branches = splitTopLevelCommaKeys(mergedKey);
      const sharedStyle = cssObj[base][mergedKey];
      branches.forEach(branchKey => {
        cssObj[base][branchKey] = { ...sharedStyle };
      });
      delete cssObj[base][mergedKey];
    }

    // 找到嵌套伪类，直接在原位写入，保留 Less 嵌套结构
    const target = cssObj[base][nestedKey] as Record<string, any>;
    Object.entries(value).forEach(([k, v]) => {
      target[k] = preserveExistingImportant(target[k], v);
    });

    if (deletions && deletions.length > 0) {
      const expandedDeletions = filterExpandedDeletions(deletions, value);
      expandedDeletions.forEach(k => {
        delete target[k];
        delete target[kebabToCamelProp(k)];
        delete target[camelToKebab(k)];
      });
    }

    // 嵌套块变为空时删除该嵌套 key
    if (Object.keys(target).length === 0) {
      delete cssObj[base][nestedKey];
    }

    // 顺手清除因历史 bug 产生的孤儿复合规则
    if (cssObj[fullSelector]) {
      delete cssObj[fullSelector];
    }

    return true;
  }

  return false;
}

/**
 * 普通 classname 和单条 global 沿用此入口选定写入位置。
 * 例如编辑 .card { .b { color: red } } 中的 B，先定位 .card 下的 .b，再交给 patchLessDeclarations 改颜色。
 */
function patchLessRule(cssObj: Record<string, any>, params: {
  rawSelector: string;
  fullSelector: string;
  ele: Element | null;
  eleClassList: string[];
  nestedCandidate: NestedRuleTarget | undefined;
  value: Record<string, any>;
  lessValue: Record<string, any>;
  checkPropertyOverlap?: boolean;
  explicitClearPatch?: ReturnType<typeof getExplicitClearPatch>;
}) {
  const { rawSelector, fullSelector, eleClassList, nestedCandidate, explicitClearPatch } = params;
  // 带 global 的地址先去掉包装来比较，但写回源码时保留完整地址
  // 不带 global 的地址继续按原方法查找源码规则。
  let matchSelector = fullSelector;
  let targetKey: string;
  if (fullSelector.includes(':global')) {
    const parsedTarget = parseGlobalSelectorForMatch(fullSelector);
    if (parsedTarget) {
      matchSelector = parsedTarget.selector;
    }
    targetKey = fullSelector;
  } else {
    targetKey = resolveTargetKey({ cssObj, fullSelector, eleClassList, rawSelector });
  }
  const topLevelTarget = cssObj[targetKey] && typeof cssObj[targetKey] === 'object'
    ? cssObj[targetKey] as Record<string, any>
    : undefined;
  const nestedCandidateStyle = nestedCandidate
    ? nestedCandidate.container[nestedCandidate.key] as Record<string, any> | undefined
    : undefined;
  // 例如修改 `.certCheckItem .certLink:hover` 的 font-size 时，cssObj 已有这条完整 selector，
  // 但解析结果还可能残留一个看起来更像嵌套孤儿的候选；此时必须沿用 topLevelTarget，保留原来的 color:red。
  const hasExactFullSelector = Object.prototype.hasOwnProperty.call(cssObj, fullSelector);
  const topLevelDeclarations = topLevelTarget
    ? Object.keys(topLevelTarget).filter(key => typeof topLevelTarget[key] !== 'object')
    : [];
  const isLikelyNestedOrphan = !!nestedCandidateStyle && !!topLevelTarget &&
    topLevelDeclarations.length > 0 &&
    topLevelDeclarations.length === Object.keys(topLevelTarget).length &&
    topLevelDeclarations.every(key => nestedCandidateStyle[key] !== undefined);
  const nestedTarget = !hasExactFullSelector && nestedCandidate && (
    !topLevelTarget ||
    nestedCandidate.score > getNestedSelectorMatchScore(matchSelector, targetKey) ||
    isLikelyNestedOrphan
  )
    ? nestedCandidate
    : undefined;
  const targetContainer = nestedTarget?.container ?? cssObj;
  let resolvedTargetKey = nestedTarget?.key ?? targetKey;

  // 清理旧逻辑已经追加到文件末尾、并覆盖嵌套规则同名声明的重复短规则。
  if (!explicitClearPatch && nestedTarget && isLikelyNestedOrphan) {
    delete cssObj[targetKey];
  }

  // 若 targetKey 是独立单类（如 ".cyan"），清除 cssObj 中可能残留的旧版复合选择器键。
  // 例：历史写入产生了 ".topFeatureItem.cyan" 或 ".topFeatureItem.pages_xxx--cyan"，
  // 它们的 CSS 优先级（0,2,0）高于 ".cyan"（0,1,0），会覆盖新写入的规则。
  if (!explicitClearPatch && !nestedTarget && /^\.[\w-]+$/.test(targetKey)) {
    const targetClass = targetKey.slice(1);
    Object.keys(cssObj).forEach(key => {
      if (key === targetKey) return;
      const keyLastSeg = (key.trim().split(/\s+/).pop() || '');
      const keyClasses = (keyLastSeg.match(/\.([^.#[:]+)/g) ?? []).map(c => c.slice(1));
      if (keyClasses.length < 2) return; // 非复合类选择器，不处理
      // 将哈希类名还原为原始类名（pages_xxx--cyan → cyan）
      const normalizedClasses = keyClasses.map(c => {
        const ddIdx = c.lastIndexOf('--');
        return ddIdx > 0 ? c.slice(ddIdx + 2) : c;
      });
      if (normalizedClasses.includes(targetClass)) {
        delete cssObj[key];
      }
    });
  }

  if (!explicitClearPatch && !nestedTarget) {
    absorbOrphans(cssObj, targetKey);
  }

  // 嵌套逗号规则也要拆分后只修改当前分支，且拆分发生在原 at-rule/父规则容器内。
  if (nestedTarget?.branch && nestedTarget.key !== nestedTarget.branch) {
    const sharedStyle = targetContainer[nestedTarget.key];
    if (sharedStyle && typeof sharedStyle === 'object' && !Array.isArray(sharedStyle)) {
      splitTopLevelCommaKeys(nestedTarget.key).forEach(branchKey => {
        const existing = targetContainer[branchKey];
        targetContainer[branchKey] = existing && typeof existing === 'object' && !Array.isArray(existing)
          ? { ...sharedStyle, ...existing }
          : { ...sharedStyle };
      });
      delete targetContainer[nestedTarget.key];
      resolvedTargetKey = nestedTarget.branch;
    }
  }

  // 顶层逗号规则与嵌套规则采用相同的隔离语义：各分支继承原共享声明，
  // 本次变更只落到面板当前选中的唯一分支。
  if (!nestedTarget) {
    resolvedTargetKey = splitCommaMergedTopLevelRuleForWrite(
      cssObj,
      resolvedTargetKey,
      fullSelector,
    );
  }

  if (explicitClearPatch && resolvedTargetKey.includes(',')) {
    console.warn('[style-proxy][style-clear-skip]', {
      selector: rawSelector,
      reason: 'ambiguous-comma-selector',
    });
    return;
  }

  if (!targetContainer[resolvedTargetKey]) {
    targetContainer[resolvedTargetKey] = {};
  }
  return patchLessDeclarations(cssObj, params, {
    targetKey,
    targetContainer,
    resolvedTargetKey,
    nestedTarget,
  });
}

/**
 * 两条路径共用的声明写入。调用方已选定 targetContainer[resolvedTargetKey]：
 * 可以是 patchLessRule 找到的 .b，也可以是共享 global 拆出的 .b。
 * 例如该块原有 color: red !important，面板传入 color: blue，就在该块写入 color: blue !important。
 * 返回修改后的规则位置和声明对象，供调用方处理删除项并提交文件。
 */
function patchLessDeclarations(
  cssObj: Record<string, any>,
  params: {
    fullSelector: string;
    ele: Element | null;
    value: Record<string, any>;
    lessValue: Record<string, any>;
    checkPropertyOverlap?: boolean;
    explicitClearPatch?: ReturnType<typeof getExplicitClearPatch>;
  },
  target: {
    targetKey: string;
    targetContainer: Record<string, any>;
    resolvedTargetKey: string;
    nestedTarget?: NestedRuleTarget;
  },
) {
  const { fullSelector, ele, value, lessValue, explicitClearPatch } = params;
  const { targetKey, targetContainer, resolvedTargetKey, nestedTarget } = target;
  const targetStyle = targetContainer[resolvedTargetKey] as Record<string, any>;

  const computedStyle = ele ? getComputedStyle(ele as HTMLElement) : null;
  const eleTagName = ele ? (ele as HTMLElement).tagName : '';

  // 扫描 CSSOM（shadow DOM）中匹配 ele 且特指度高于实际目标选择器的竞争规则（如 antd 复合类）。
  // 每次写入动作扫描一次，供下方 forEach 使用，避免重复扫描。
  const conflictTargetKey = nestedTarget
    ? getNestedConflictSelector(fullSelector, nestedTarget.selector)
    : targetKey;
  let cssomOverriddenProps = new Set<string>();
  if (ele) {
    // 只有新增的批量 global 写回检查简写与长写的覆盖关系；其他入口保持原来的扫描方式。
    if (params.checkPropertyOverlap) {
      cssomOverriddenProps = collectCSSOMOverriddenProps(ele, conflictTargetKey, fullSelector, Object.keys(lessValue).map(convertCamelToHyphen));
    } else {
      cssomOverriddenProps = collectCSSOMOverriddenProps(ele, conflictTargetKey, fullSelector);
    }
  }
  let explicitClearDidMutate = false;

  Object.entries(lessValue).forEach(([key, val]) => {
    const existing = targetStyle[key];
    // 当前 Less 文件中该属性是 Less 变量引用（@xxx）时，判断是否真正被用户改动：
    // - 无法取到计算值 → 变量未解析 → 保留变量
    // - 计算值与写入值归一化后相同 → editConfig 里只是旧缓存，用户未真正改动 → 保留变量
    // - 不同 → 用户确实改了 → 允许覆盖
    if (typeof existing === 'string' && /^\s*@[\w-]/.test(existing)) {
      if (!computedStyle) return;
      const computedVal = computedStyle.getPropertyValue(convertCamelToHyphen(key)).trim();
      if (!computedVal) return;
      if (normalizeCSSValue(computedVal) === normalizeCSSValue(String(val ?? ''))) return;
    }

    // 检测到以下任一竞争场景时，自动追加 !important 确保写入值生效：
    // 1. cssObj 内部规则：th/td 等标签选择器组合（如 .tableHeadRow th > .colTag）
    // 2. 外部样式表规则：antd 复合类选择器（如 .css-xxx.ant-btn-variant-solid > .headerStockInBtn）
    let writeVal = val;
    const hyphenKey = convertCamelToHyphen(key);
    // 嵌套目标本身已包含父级选择器，不能再按单类规则扫描标签竞争，
    // 否则会把当前组件的嵌套声明误判为覆盖源。
    const hasInternalConflict = !nestedTarget && eleTagName && hasTagBasedCompetingRule(cssObj, targetKey, eleTagName, key);
    const hasExternalConflict = cssomOverriddenProps.has(hyphenKey);
    if (
      writeVal !== null &&
      writeVal !== undefined &&
      !String(writeVal).includes('!important') &&
      !explicitClearPatch &&
      (hasInternalConflict || hasExternalConflict)
    ) {
      writeVal = String(writeVal) + ' !important';
    }

    const nextValue = preserveExistingImportant(existing, writeVal);
    if (explicitClearPatch && existing !== nextValue) {
      explicitClearDidMutate = true;
    }
    targetStyle[key] = nextValue;
  });

  // 若写入了 background-image: none（表示用户切换到纯色背景），
  // 自动清除 background 简写属性，避免简写残留导致渐变未被覆盖。
  // CSS 中 shorthand + longhand 同规则共存时行为不稳定，删除简写是最可靠的做法。
  if (
    targetStyle &&
    'backgroundImage' in value &&
    (value as any)['backgroundImage'] === 'none' &&
    'background' in targetStyle
  ) {
    delete targetStyle['background'];
  }

  // 声明修改完成后由调用方统一提交 Less 文件，避免在这里重复输出调试信息。
  return { targetKey, targetContainer, resolvedTargetKey, targetStyle, explicitClearDidMutate };
}

/** 单次修改与批量计划共用原有的属性删除逻辑。 */
function deleteLessProperties(targetStyle: Record<string, any>, deletions: string[]): boolean {
  let didMutate = false;
  deletions.forEach(key => {
    if (
      Object.prototype.hasOwnProperty.call(targetStyle, key) ||
      Object.prototype.hasOwnProperty.call(targetStyle, kebabToCamelProp(key)) ||
      Object.prototype.hasOwnProperty.call(targetStyle, camelToKebab(key))
    ) {
      didMutate = true;
    }
    delete targetStyle[key];
    delete targetStyle[kebabToCamelProp(key)];
    delete targetStyle[camelToKebab(key)];
  });
  return didMutate;
}

function removeEmptyLessRule({ targetStyle, targetContainer, resolvedTargetKey }: NonNullable<ReturnType<typeof patchLessRule>>) {
  if (Object.keys(targetStyle).length === 0) {
    delete targetContainer[resolvedTargetKey];
  }
}

// ── 工厂函数 ──────────────────────────────────────────────────────────────────

export function genStyleValue(props: StyleContextProps & { id: string }) {
  const { context } = props;
  type AIStylePayload = {
    jsxFileName?: string;
    lineStart?: number;
    lineEnd?: number;
    codeSnippet?: string;
    focusTitle?: string;
    focusComName?: string;
    domSummary?: string;
    styleValue: Record<string, any>;
    deletions: string[];
  };
  const tryParseJSON = <T = any>(raw: string | null | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };
  const pickLocFromDomChain = (startEle: Element | null): any => {
    let cur = startEle as HTMLElement | null;
    while (cur) {
      const loc = tryParseJSON<any>(cur.dataset?.loc, null);
      if (loc && typeof loc === 'object' && Object.keys(loc).length > 0) return loc;
      cur = cur.parentElement;
    }
    return {};
  };
  const buildDomSummary = (startEle: Element | null): string => {
    if (!startEle) return '';
    const lines: string[] = [];
    const walk = (node: Element, depth: number) => {
      if (depth > 2) return;
      const tag = node.tagName.toLowerCase();
      const cls = Array.from(node.classList || []).slice(0, 3).join('.');
      const role = node.getAttribute('role') || '';
      const text = Array.from(node.childNodes)
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => (n.textContent || '').trim())
        .filter(Boolean)
        .join(' ')
        .slice(0, 20);
      lines.push(`${'  '.repeat(depth)}${tag}${cls ? `(.${cls})` : ''}${role ? ` [role=${role}]` : ''}${text ? ` "${text}"` : ''}`);
      Array.from(node.children).slice(0, 6).forEach((child) => walk(child, depth + 1));
    };
    walk(startEle, 0);
    return lines.join('\n').slice(0, 380);
  };
  const buildDomIdentity = (startEle: Element | null): string => {
    if (!startEle) return 'unknown';
    const node = startEle as HTMLElement;
    const tag = node.tagName.toLowerCase();
    const role = node.getAttribute('role') || '';
    const cls = Array.from(node.classList || []).slice(0, 2).join('.');
    const text = (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 18);
    const path: string[] = [];
    let cur: HTMLElement | null = node;
    let depth = 0;
    while (cur && depth < 4) {
      const parent = cur.parentElement;
      if (!parent) break;
      const siblings = Array.from(parent.children);
      const idx = siblings.indexOf(cur);
      path.push(`${cur.tagName.toLowerCase()}:${idx}`);
      cur = parent as HTMLElement;
      depth++;
    }
    return `${tag}|${role}|${cls}|${text}|${path.join('>')}`;
  };
  let pendingAIPayload: AIStylePayload | null = null;
  let lastAISignature = '';
  const debouncedAIStyleRequest = debounce(() => {
    const payload = pendingAIPayload;
    pendingAIPayload = null;
    if (!payload) return;

    const { jsxFileName, lineStart, lineEnd, codeSnippet, styleValue, deletions, focusTitle, focusComName, domSummary } = payload;
    const styleDesc = Object.entries(styleValue)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([key, v]) => `${convertCamelToHyphen(key)}: ${String(v)}`)
      .join('；');
    const deletionDesc = deletions.length > 0
      ? deletions.map((k) => convertCamelToHyphen(k)).join('、')
      : '';
    const signature = JSON.stringify({
      jsxFileName,
      lineStart,
      lineEnd,
      styleValue,
      deletions: [...deletions].sort(),
    });
    if (signature === lastAISignature) return;
    lastAISignature = signature;

    const message = [
      `你正在处理“三方组件内部 DOM”的样式调整需求，这类样式通常应通过组件 props、外层 className 或 JSX style 在源码中实现，而不是依赖直接改内部 DOM。`,
      styleDesc
        ? `目标样式：${styleDesc}。`
        : `用户执行的是样式删除操作。`,
      deletionDesc ? `需要删除的样式属性：${deletionDesc}。` : '',
      `请基于下方聚焦上下文定位实际源码入口，修改后确保视觉结果与目标样式一致。优先做最小改动，不要影响其它实例。`,
      focusComName ? `聚焦组件名：${focusComName}` : '',
      focusTitle ? `聚焦标题：${focusTitle}` : '',
      jsxFileName
        ? `优先修改文件：\`${jsxFileName}\`${lineStart && lineEnd ? `（重点查看第 ${lineStart}~${lineEnd} 行附近）` : ''}。`
        : '',
      codeSnippet ? `\n相关代码片段（用于定位）：\n\`\`\`tsx\n${codeSnippet}\n\`\`\`` : '',
      domSummary ? `\n聚焦 DOM 摘要（用于辅助定位）：\n${domSummary}` : '',
      `请直接返回可执行的代码修改结果。`,
    ].filter(Boolean).join('\n');

    const plugins = globalContext.plugins as any;
    plugins?.showAIDialog?.();
    plugins?.aiService?.request({
      message,
      mentionFocus: true,
      attachments: [],
    });
  }, 700);

  type PreviewOriginal = { hadValue: boolean; value: string; priority: string };
  type TargetSnapshot = {
    targetKey: string;
    jsxFileName?: string;
    lineStart?: number;
    lineEnd?: number;
    codeSnippet?: string;
    focusTitle?: string;
    focusComName?: string;
    domSummary?: string;
    stylePatch: Record<string, any>;
    deletions: Set<string>;
  };
  let batchEnabled = false;
  let batchSubmitting = false;
  const batchTargets = new Map<string, TargetSnapshot>();
  const previewOriginals = new Map<HTMLElement, Map<string, PreviewOriginal>>();
  const batchInstanceId = `style_batch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  type BatchMeta = { enabled: boolean; dirtyCount: number; submitting: boolean };
  type BatchBridgeEntry = {
    commit: () => void;
    discard: () => void;
    getMeta: () => BatchMeta;
  };

  const ensureGlobalBatchBridge = () => {
    const win = window as any;
    if (!(win.__mybricks_style_batch_registry instanceof Map)) {
      win.__mybricks_style_batch_registry = new Map<string, BatchBridgeEntry>();
    }
    const registry = win.__mybricks_style_batch_registry as Map<string, BatchBridgeEntry>;
    const aggregateMeta = (): BatchMeta => {
      let enabled = false;
      let dirtyCount = 0;
      let submitting = false;
      registry.forEach((entry) => {
        const meta = entry.getMeta?.() ?? { enabled: false, dirtyCount: 0, submitting: false };
        const dirty = Number(meta.dirtyCount || 0);
        dirtyCount += dirty;
        enabled = enabled || !!meta.enabled || dirty > 0;
        submitting = submitting || !!meta.submitting;
      });
      return { enabled, dirtyCount, submitting };
    };
    win.__mybricks_style_batch_bridge = {
      commit: () => {
        registry.forEach((entry) => {
          const meta = entry.getMeta?.();
          if ((meta?.dirtyCount || 0) > 0 || meta?.enabled) {
            entry.commit?.();
          }
        });
      },
      discard: () => {
        registry.forEach((entry) => {
          const meta = entry.getMeta?.();
          if ((meta?.dirtyCount || 0) > 0 || meta?.enabled) {
            entry.discard?.();
          }
        });
      },
      getMeta: () => aggregateMeta(),
    };
    return registry;
  };

  const toTargetContext = (params: any, value: Record<string, any>, deletions: string[]) => {
    const locRaw = params.focusArea?.dataset?.loc;
    const cn = tryParseJSON<any>(locRaw, {});
    const ele: Element | null = params.focusArea?.ele ?? null;
    const chainLoc = pickLocFromDomChain(ele);
    const mergedLoc = {
      ...chainLoc,
      ...cn,
      files: { ...(chainLoc?.files || {}), ...(cn?.files || {}) },
      codeLine: { ...(chainLoc?.codeLine || {}), ...(cn?.codeLine || {}) },
      jsx: { ...(chainLoc?.jsx || {}), ...(cn?.jsx || {}) },
    };
    const jsxFileName: string | undefined = mergedLoc.files?.jsx;
    const locCodeLine = mergedLoc.codeLine ?? {};
    const lineStart: number | undefined = typeof locCodeLine.start === 'number' ? locCodeLine.start : undefined;
    const lineEnd: number | undefined = typeof locCodeLine.end === 'number' ? locCodeLine.end : undefined;
    let codeSnippet = '';
    const aiComParams = context.component?.params;
    if (jsxFileName) {
      const jsxFile = aiComParams?.data?.files?.find((f: { fileName: string; source: string }) => f.fileName === jsxFileName);
      if (jsxFile) {
        const source = decodeURIComponent(jsxFile.source);
        if (lineStart && lineEnd) {
          const lines = source.split('\n');
          codeSnippet = lines
            .slice(Math.max(0, lineStart - 3), Math.min(lines.length, lineEnd + 2))
            .join('\n');
        } else if (mergedLoc?.jsx?.start != null && mergedLoc?.jsx?.end != null) {
          codeSnippet = source.slice(mergedLoc.jsx.start, mergedLoc.jsx.end);
        }
      }
    }
    const focusComName = ele?.closest?.('[data-com-name]')?.getAttribute?.('data-com-name') || '';
    const focusTitle = ele?.closest?.('[data-zone-title]')?.getAttribute?.('data-zone-title') || '';
    const domSummary = buildDomSummary(ele);
    const domIdentity = buildDomIdentity(ele);
    const selector = params.selector || '';
    const targetKey = `${jsxFileName || 'unknown'}::${selector}::${focusComName || focusTitle || 'focus'}::${domIdentity}`;
    return {
      targetKey,
      ele: ele as HTMLElement | null,
      jsxFileName,
      lineStart,
      lineEnd,
      codeSnippet,
      focusTitle,
      focusComName,
      domSummary,
      styleValue: { ...(value || {}) },
      deletions,
    };
  };

  const ensurePreviewOriginal = (ele: HTMLElement, cssProp: string) => {
    let eleMap = previewOriginals.get(ele);
    if (!eleMap) {
      eleMap = new Map<string, PreviewOriginal>();
      previewOriginals.set(ele, eleMap);
    }
    if (!eleMap.has(cssProp)) {
      const currentValue = ele.style.getPropertyValue(cssProp);
      const currentPriority = ele.style.getPropertyPriority(cssProp);
      eleMap.set(cssProp, {
        hadValue: currentValue !== '',
        value: currentValue,
        priority: currentPriority,
      });
    }
  };

  const applyPreviewPatch = (ele: HTMLElement | null, styleValue: Record<string, any>, deletions: string[]) => {
    if (!ele) return;
    Object.entries(styleValue).forEach(([key, val]) => {
      const cssProp = convertCamelToHyphen(key);
      ensurePreviewOriginal(ele, cssProp);
      if (val === null || val === undefined || val === '') {
        ele.style.removeProperty(cssProp);
      } else {
        ele.style.setProperty(cssProp, String(val), 'important');
      }
    });
    deletions.forEach((key) => {
      const cssProp = convertCamelToHyphen(key);
      ensurePreviewOriginal(ele, cssProp);
      ele.style.removeProperty(cssProp);
    });
  };

  const getDirtyCount = () => {
    let total = 0;
    batchTargets.forEach((target) => {
      total += Object.keys(target.stylePatch).length + target.deletions.size;
    });
    return total;
  };

  const restorePreviewStyles = () => {
    previewOriginals.forEach((styleMap, ele) => {
      styleMap.forEach((origin, cssProp) => {
        if (origin.hadValue) {
          ele.style.setProperty(cssProp, origin.value, origin.priority || '');
        } else {
          ele.style.removeProperty(cssProp);
        }
      });
    });
    previewOriginals.clear();
  };

  const clearBatchState = () => {
    batchTargets.clear();
    restorePreviewStyles();
    batchSubmitting = false;
    batchEnabled = false;
  };

  const sendBatchAIRequest = () => {
    if (batchSubmitting) return;
    const dirtyCount = getDirtyCount();
    if (dirtyCount === 0) return;
    batchSubmitting = true;
    const grouped = new Map<string, TargetSnapshot[]>();
    batchTargets.forEach((target) => {
      const fileKey = target.jsxFileName || 'unknown-file';
      if (!grouped.has(fileKey)) grouped.set(fileKey, []);
      grouped.get(fileKey)!.push(target);
    });
    const detailBlocks: string[] = [];
    grouped.forEach((targets, fileKey) => {
      detailBlocks.push(`文件: ${fileKey}`);
      targets.forEach((target, idx) => {
        const styleDesc = Object.entries(target.stylePatch)
          .map(([k, v]) => `- ${convertCamelToHyphen(k)}: ${String(v)}`)
          .join('\n');
        const deletionDesc = target.deletions.size > 0
          ? Array.from(target.deletions).map((k) => `- 删除 ${convertCamelToHyphen(k)}`).join('\n')
          : '';
        detailBlocks.push([
          `目标 ${idx + 1}${target.lineStart && target.lineEnd ? `（${target.lineStart}~${target.lineEnd} 行）` : ''}:`,
          target.focusComName ? `组件: ${target.focusComName}` : '',
          target.focusTitle ? `标题: ${target.focusTitle}` : '',
          styleDesc ? `样式修改:\n${styleDesc}` : '',
          deletionDesc ? `样式删除:\n${deletionDesc}` : '',
          target.codeSnippet ? `代码片段:\n\`\`\`tsx\n${target.codeSnippet}\n\`\`\`` : '',
          target.domSummary ? `注意仅修改其中这个dom的样式:\n${target.domSummary}` : '',
        ].filter(Boolean).join('\n'));
      });
    });
    const message = [
      `请一次性完成以下三方组件内部 DOM 样式改造，按每个目标的“最终状态”修改源码（不要保留中间过程值）。`,
      `优先通过组件 props、外层 className 或 JSX style 调整，确保视觉结果与目标一致，并避免影响其他实例。`,
      ...detailBlocks,
      `请直接返回可执行的代码修改结果。`,
    ].join('\n\n');
    const requestPayload = {
      message,
      mentionFocus: true,
      attachments: [],
    };
    const plugins = globalContext.plugins as any;
    const componentId = context.component?.params?.id;
    if (globalContext.canAppendToSender && componentId) {
      plugins?.showAIDialog?.();
      globalContext.appendToSender(requestPayload);
    } else {
      plugins?.showAIDialog?.();
      plugins?.aiService?.request(requestPayload);
    }
    clearBatchState();
  };

  const upsertBatchSnapshot = (params: any, value: Record<string, any>, deletions: string[]) => {
    const ctxInfo = toTargetContext(params, value || {}, deletions);
    const existing = batchTargets.get(ctxInfo.targetKey) ?? {
      targetKey: ctxInfo.targetKey,
      jsxFileName: ctxInfo.jsxFileName,
      lineStart: ctxInfo.lineStart,
      lineEnd: ctxInfo.lineEnd,
      codeSnippet: ctxInfo.codeSnippet,
      focusTitle: ctxInfo.focusTitle,
      focusComName: ctxInfo.focusComName,
      domSummary: ctxInfo.domSummary,
      stylePatch: {},
      deletions: new Set<string>(),
    };
    Object.entries(ctxInfo.styleValue).forEach(([key, val]) => {
      if (val === null || val === undefined || val === '') {
        delete existing.stylePatch[key];
        existing.deletions.add(key);
      } else {
        existing.stylePatch[key] = val;
        existing.deletions.delete(key);
      }
    });
    ctxInfo.deletions.forEach((key) => {
      delete existing.stylePatch[key];
      existing.deletions.add(key);
    });
    batchTargets.set(ctxInfo.targetKey, existing);
    applyPreviewPatch(ctxInfo.ele, ctxInfo.styleValue, ctxInfo.deletions);
  };

  const syncBatchBridge = () => {
    const registry = ensureGlobalBatchBridge();
    registry.set(batchInstanceId, {
      commit: () => sendBatchAIRequest(),
      discard: () => clearBatchState(),
      getMeta: () => ({
        enabled: batchEnabled,
        dirtyCount: getDirtyCount(),
        submitting: batchSubmitting,
      }),
    });
  };

  const getStyleActionTitle = (ele: Element) => `调整 ${getElementLabel(ele, '节点1')} 样式`;
  type PendingStyleFileUpdate = { previous: string; current: string };
  type PendingStyleFileBranch = {
    files: Map<string, PendingStyleFileUpdate>;
    ele: Element | null;
    title: string;
    actionId: string;
    actionApplied: boolean;
  };
  let pendingStyleFileBranch: PendingStyleFileBranch | null = null;

  /**
   * 保持原有 trailing debounce：窗口内所有直接样式写入只对应一条分支命令和一条用户操作记录。
   * 操作记录在首次写入时立即创建以唤起操作面板；防抖只负责结束本轮源码聚合窗口。
   */
  const finalizeStyleFileBranch = debounce(() => {
    const branch = pendingStyleFileBranch;
    if (!branch) return;

    pendingStyleFileBranch = null;
  }, 500);

  // 提交或取消分支时立即关闭旧的源码聚合窗口。
  undoRedoManager.onBranchHistoryChange((hasHistory) => {
    if (!hasHistory) pendingStyleFileBranch = null;
  });

  const updateStyleFileInBranch = (params: {
    path: string;
    current: string;
    previous: string;
    ele: Element | null;
  }) => {
    const { path, current, previous, ele } = params;
    let branch = pendingStyleFileBranch;

    if (!branch) {
      branch = {
        files: new Map([[path, { previous, current }]]),
        ele,
        title: ele ? getStyleActionTitle(ele) : '调整节点样式',
        actionId: randomUUID(),
        actionApplied: false,
      };
      pendingStyleFileBranch = branch;

      const currentBranch = branch;
      undoRedoManager.executeBranch({
        execute() {
          currentBranch.files.forEach(({ current }, fileName) => {
            context.updateFile({ fileName, content: current, type: undefined, noUpdateFileSystem: true });
          });
          // 首次执行与 redo 都在这里登记操作，保证面板不受 debounce 延迟影响。
          if (currentBranch.ele && !currentBranch.actionApplied) {
            context.component?.actions.addUserAction({
              id: currentBranch.actionId,
              type: 'update-style',
              title: currentBranch.title,
              refElement: currentBranch.ele,
            });
            currentBranch.actionApplied = true;
          }
        },
        undo() {
          if (pendingStyleFileBranch === currentBranch) pendingStyleFileBranch = null;
          currentBranch.files.forEach(({ previous }, fileName) => {
            context.updateFile({ fileName, content: previous, type: undefined, updateSource: 'undo' });
          });
          if (currentBranch.actionApplied) {
            context.component?.actions.removeUserAction(currentBranch.actionId);
            currentBranch.actionApplied = false;
          }
        },
      });
    } else {
      // 防抖窗口内仅更新最终源码，首个 previous 始终作为撤销基线。
      const file = branch.files.get(path);
      if (file) {
        file.current = current;
      } else {
        branch.files.set(path, { previous, current });
      }
      branch.ele = ele;
      branch.title = ele ? getStyleActionTitle(ele) : branch.title;
      //noUpdateFileSystem: true 只写入项目源码，不触发画布重渲染
      context.updateFile({ fileName: path, content: current, type: undefined, noUpdateFileSystem: true });
    }

    finalizeStyleFileBranch();
  };

  const inlineStyleHistory = createInlineStyleHistory({
    context,
    getShadowDoc,
    getStyleActionTitle,
    endStyleFileBranch: () => { pendingStyleFileBranch = null; },
  });

  /** 先在元素上显示样式预览，再通过原有流程请求 AI 修改；selector 留给下次编辑和清除使用。 */
  const updateAIStyleInBranch = (ele: HTMLElement, value: Record<string, any>, deletions: string[], selector: string) => {
    const styleChanges = [
      ...Object.entries(value).map(([key, value]) => ({ key, value })),
      ...deletions
        .filter((key) => !(key in value))
        .map((key) => ({ key, value: null })),
    ];
    if (!styleChanges.length) return;

    const previousStyles = styleChanges.map(({ key }) => {
      const property = convertCamelToHyphen(key);
      const previousValue = ele.style.getPropertyValue(property);
      return {
        property,
        hadValue: previousValue !== '',
        value: previousValue,
        priority: ele.style.getPropertyPriority(property),
      };
    });
    const previousPreviewSources = ele.dataset.mybricksStylePreviewSources;
    const previewSources: Record<string, string> = JSON.parse(previousPreviewSources || '{}');
    // 记住每个预览属性的选择器；null、undefined、空字符串表示删除，0 和 unset 仍要保留记录。
    styleChanges.forEach(({ key, value }) => {
      const property = convertCamelToHyphen(key);
      if (value === null || value === undefined || value === '') {
        delete previewSources[property];
      } else {
        previewSources[property] = selector;
      }
    });
    // const label = getElementLabel(ele, '节点1');
    const actionId = randomUUID();
    const applyPreview = () => {
      // 先删旧属性再写新值，否则先写 margin、再删 marginTop，会把刚写的上边距也清掉。
      styleChanges.forEach(({ key, value }) => {
        if (value === null || value === undefined || value === '') {
          ele.style.removeProperty(convertCamelToHyphen(key));
        }
      });
      styleChanges.forEach(({ key, value }) => {
        if (value !== null && value !== undefined && value !== '') {
          // 传来的值可能带 !important；设置元素样式时，要把它从值里去掉，放到第三个参数里。
          const previewValue = String(value).replace(/\s*!important\s*$/i, '');
          ele.style.setProperty(convertCamelToHyphen(key), previewValue, 'important');
        }
      });
    };

    undoRedoManager.executeBranch({
      aiRequest: buildElementStyleUpdateAiRequest({
        ele,
        styles: styleChanges
      }),
      execute() {
        applyPreview();
        // 预览生效后，记下这些属性分别对应哪个选择器。
        ele.dataset.mybricksStylePreviewSources = JSON.stringify(previewSources);
        context.component?.actions.addUserAction({
          id: actionId,
          type: 'update-style',
          title: getStyleActionTitle(ele),
          refElement: ele,
        });
      },
      undo() {
        previousStyles.forEach(({ property, hadValue, value, priority }) => {
          if (hadValue) {
            ele.style.setProperty(property, value, priority);
          } else {
            ele.style.removeProperty(property);
          }
        });
        // 撤销时也把预览记录还原；原来没有记录就删掉，避免下次编辑用错选择器。
        if (previousPreviewSources === undefined) {
          delete ele.dataset.mybricksStylePreviewSources;
        } else {
          ele.dataset.mybricksStylePreviewSources = previousPreviewSources;
        }
        context.component?.actions.removeUserAction(actionId);
      },
    });
  };

  const patchResolvedLessRule = createResolvedLessRulePatcher({
    splitTopLevelCommaKeys, splitCommaMergedTopLevelRuleForWrite,
  });

  const applyFreedomPlan = (plan: FreedomPlan) => {
    const files = context.component!.params.data.files;
    const drafts = new Map<string, { previous: string; cssObj: Record<string, any> }>();

    for (const { target, selector, lessFile, style } of plan.changes) {
      const path = resolveLessFilePath(lessFile, files, (context.config ?? config).getEntryFile());
      // 同一文件只读取、解析一次，父子元素的修改累计到同一个 Less 对象。
      if (!drafts.has(path)) {
        const file = files.find((file: { fileName: string; source: string }) => file.fileName === path)!;
        const previous = decodeURIComponent(file.source);
        const cssObj = parseLess(previous);
        drafts.set(path, { previous, cssObj });
      }
      const { cssObj } = drafts.get(path)!;
      const fullSelector = selector;
      const eleClassList = Array.from(target.classList);
      const nestedCandidate = resolveNestedRuleTarget(cssObj, fullSelector, eleClassList);
      const entries = Object.entries(style);
      const writes = Object.fromEntries(entries.filter(([, value]) => value !== null));
      const deletions = entries.filter(([, value]) => value === null).map(([key]) => key);
      const rule = patchResolvedLessRule(cssObj, {
        rawSelector: selector, fullSelector, eleClassList, nestedCandidate,
        lessValue: writes, explicitClearPatch: getExplicitClearPatch(selector, style),
      })!;
      deleteLessProperties(rule.targetStyle, deletions);
      removeEmptyLessRule(rule);
    }

    for (const [path, { previous, cssObj }] of drafts) {
      const current = stringifyLess(cssObj);
      updateStyleFileInBranch({
        path, previous, current, ele: plan.changes[0].target,
      });
    }
  };

  const applyFreedomPlanWithInline = createFreedomPlanWithInline({
    context,
    updateInlineStyleBatchInBranch: inlineStyleHistory.updateInlineStyleBatchInBranch,
    patchLessChange(cssObj, { target, selector, style }) {
      const eleClassList = Array.from(target.classList);
      const entries = Object.entries(style);
      const rule = patchResolvedLessRule(cssObj, {
        rawSelector: selector, fullSelector: selector, eleClassList,
        nestedCandidate: resolveNestedRuleTarget(cssObj, selector, eleClassList),
        lessValue: Object.fromEntries(entries.filter(([, value]) => value !== null)),
        explicitClearPatch: getExplicitClearPatch(selector, style),
      })!;
      deleteLessProperties(rule.targetStyle, entries.filter(([, value]) => value === null).map(([key]) => key));
      removeEmptyLessRule(rule);
    },
  });


  const proxy = {
    set(params: any, value: any, globalOnly = false) {
      if (params.freedomPlan) {
        if (params.freedomPlan.changes.some((change: { selector: string }) => change.selector === 'inline')) {
          return applyFreedomPlanWithInline(params.freedomPlan);
        }
        return applyFreedomPlan(params.freedomPlan);
      }
      // AI 样式请求复用原有预览、操作记录和撤销；普通样式继续走下方源码写入。
      if (value?.type === 'ai-style-update') {
        // 从这里修改 AI 样式时，也传入选择器，方便下次继续编辑。
        updateAIStyleInBranch(params.focusArea.ele, value.styles, [], params.selector);
        return;
      }
      const locRaw = params.focusArea?.dataset?.loc;
      const cn = tryParseJSON<any>(locRaw, {});
      // 源码更新触发 DOM 重编译后，宿主可能仍基于已断开的旧焦点回退 selector。
      // 属性级规划器在同步 value.set 调用期间会通过 side-channel 保留实际写入目标。
      const explicitSelector = (window as any).__mybricks_style_explicit_selector;
      const libraryBatchSelector = getLibraryBatchSelector(params);
      const rawSelector: string = typeof explicitSelector === 'string' && explicitSelector.trim()
        ? explicitSelector
        : libraryBatchSelector ?? params.selector;

      // .A:hover .B 的状态在父级，直接从本次实际地址识别。
      const isAncestorStateWrite = isAncestorStateStyleSelector(rawSelector);
      // 单独编辑显式指定 nth-child 地址时，只修改完整规则，不能回退到公共类。
      const isScopedRuleWrite = isAncestorStateWrite ||
        (typeof explicitSelector === 'string' && rawSelector.includes(':nth-child('));
      const legacyDeletions: string[] | null = (window as any).__mybricks_style_deletions;
      // 全部写入值为 unset 时，仍先执行简写重写，保留同批的简写删除。
      const rewritingInlineShorthand = rawSelector === 'inline' &&
        legacyDeletions?.some(isInlineShorthandProperty) &&
        Object.keys(value).length > 0;
      const explicitClearPatch = rewritingInlineShorthand ? null : getExplicitClearPatch(rawSelector, value);
      let deletions: string[] | null = explicitClearPatch
        ? explicitClearPatch.deletions
        : legacyDeletions;
      // 公共 td 的 { padding: null, color: 'red' } 仍按原批量逻辑删除 padding、写入 color。
      const isPlainLibraryBatch = libraryBatchSelector && !params.selector.atRules.length;
      if (isPlainLibraryBatch && !explicitClearPatch && Object.values(value).includes(null)) {
        deletions = Object.keys(value).filter(key => value[key] === null);
        value = Object.fromEntries(Object.entries(value).filter(([, next]) => next !== null));
      }
      const aiComParams = context.component?.params;
      // 子目录 tsx 未 import less 时：先看入口文件的 less import，再按文件名兜底
      let lessPath = resolveLessFilePath(
        cn.files?.less,
        aiComParams?.data?.files,
        (context.config ?? config).getEntryFile(),
      );
      const ele: Element | null = params.focusArea?.ele ?? null;
      // 编辑器已按属性选好写入位置。例：开启「减少动态效果」后，同时改按钮的时长和缩放。
      //   transitionDuration → '.btn:active'，字符串仍走下方原有的普通样式写入。
      //   transform → { selector: '.btn:active', atRules: [{ name: 'media', condition: '(prefers-reduced-motion: reduce)' }] }
      // 公共 td 的 atRules: [] 继续走下方 global 批量写入。带 @media 时只改条件内的同名规则。
      // 多选择器批量修改 freedomPlan（含 inline）和 AI 样式请求仍由上方各自的入口处理。
      if (params.selector?.atRules && !isPlainLibraryBatch) {
        const files = aiComParams.data.files;
        const { selector } = params.selector;
        // 只允许三方组件内部的 td:nth-child(4) 等单独地址新增覆盖，已有源码标记的节点沿用原路径。
        const isLibrarySolo = !!ele && !ele.hasAttribute('data-zone-selector') &&
          selector.includes(` ${ele.localName}:nth-child(`) && !!ele.closest('[data-library-source]');
        let previous: string;
        let cssObj: ReturnType<typeof tryParseLess>;
        if (ele && !cn.files?.less && (isLibrarySolo || libraryBatchSelector)) {
          // 首次改色还没有单格规则。仅查文件时把 tr:nth-child(2) > td:nth-child(4) 还原为 tr > td，
          // 复用批量查找和业务块定位。写入时仍传完整 selector，不改公共 td。
          if (!files?.length) return;
          const lookup = findUniqueGlobalLessRule(
            files,
            libraryBatchSelector ?? selector.replace(/:nth-child\(\d+\)(?=\s*>|$)/g, ''),
            ele,
            { expandNestedSelector, extractOriginalClassName },
          );
          if (lookup.status === 'unresolved') return;
          const source = lookup.status === 'matched' ? lookup.rule : findGlobalAppendScope(files, ele);
          if ('reason' in source) return;
          ({ path: lessPath, previous, cssObj } = source);
        } else {
          const file = files?.find((item: { fileName: string }) => item.fileName === lessPath);
          // 例如目标 page.less 缺失时跳过本次修改，避免把 styleSource 里的同名规则写进新文件。
          if (!file?.source) return;
          previous = decodeURIComponent(file.source);
          cssObj = tryParseLess(previous);
        }
        if (!cssObj || !patchLessRuleByAtRules(
          cssObj,
          params.selector,
          value,
          {
            isLibrarySolo,
            parseGlobalSelectorForMatch,
            splitTopLevelCommaKeys,
            expandNestedSelector,
            deleteLessProperties,
            preserveExistingImportant,
          },
        )) {
          console.warn('[style-proxy] 未定位到唯一的样式规则，已跳过写入', lessPath, params.selector);
          return;
        }
        // 同一次操作先写普通时长，再在最新 Less 上改媒体缩放。沿用原文件历史，一次撤销恢复两处。
        updateStyleFileInBranch({ path: lessPath, current: stringifyLess(cssObj), previous, ele });
        return;
      }
      const eleClassList = ele ? Array.from(ele.classList) as string[] : [];
      const hasDragInsert = !!(ele as HTMLElement | null)?.hasAttribute('data-drag-insert');
      const hasDataZoneSelector = !!(ele as HTMLElement | null)?.dataset?.zoneSelector;
      // data-zone-noselector 表示这个元素没有可用的 CSS selector；例如 <div>123</div>，样式要直接写回 JSX 的 style。
      // data-library-source 用来排除第三方组件。
      const isNativeHtmlInlineNode = !!ele &&
        !hasDragInsert &&
        eleClassList.length === 0 &&
        ele.hasAttribute('data-zone-noselector') &&
        !ele.hasAttribute('data-library-source') &&
        isNativeHtmlElement(ele);
      // 只有普通的 AI 节点才走 updateAIStyleInBranch；上面的原生 HTML 节点要继续走下面已有的 JSX inline 写入逻辑。
      const isAIOnlyNode =
        ((!!ele && !hasDataZoneSelector && !hasDragInsert) || (hasDragInsert && !locRaw)) &&
        !isNativeHtmlInlineNode;
      // 尝试通过 global 写入；尝试模式排除单独地址、拖入节点、inline 等操作
      if (globalOnly && (!isAIOnlyNode || isScopedRuleWrite || hasDragInsert || rawSelector === 'inline')) return false;

      const useInlineStyleHistory = !isScopedRuleWrite && !isAIOnlyNode && !isStateStyleSelector(rawSelector) &&
        (eleClassList.length === 0 || hasDragInsert);
      if (!useInlineStyleHistory) inlineStyleHistory.clearPendingBranch();

      const applyInlineStyleToDOM = (inlineStyle: Record<string, string>, inlineDeletions: string[] = []) => {
        if (!ele) return;
        // 源码写入成功后调用；先删除旧声明，再应用新值，保持简写拆分的顺序。
        const snapshots = inlineDeletions.map((key) =>
          getInitialInlineStyleSnapshot(ele as HTMLElement, key, ''),
        );
        snapshots.push(...Object.entries(inlineStyle).map(([key, value]) =>
          getInitialInlineStyleSnapshot(ele as HTMLElement, key, value),
        ));
        applyInlineStyleSnapshots(snapshots, 'execute');
      };

      if (rawSelector === 'inline' && (explicitClearPatch || rewritingInlineShorthand)) {
        const styleInfoRaw = (ele as HTMLElement | null)?.dataset?.styleInfo;
        const styleInfo: Record<string, StyleInfoEntry> | null = styleInfoRaw
          ? (() => { try { return JSON.parse(styleInfoRaw) } catch { return null } })()
          : null;
        const jsxPath = cn.files?.jsx as string | undefined;
        const jsxFile = jsxPath
          ? aiComParams?.data?.files?.find(
              (file: { fileName: string; source: string }) => file.fileName === jsxPath,
            )
          : undefined;

        if (!ele || !styleInfo || !jsxPath || !jsxFile) {
          console.warn('[style-proxy][style-clear-skip]', {
            selector: rawSelector,
            reason: 'inline-source-unavailable',
          });
          return;
        }

        if (!explicitClearPatch) {
          const previousSource = decodeURIComponent(jsxFile.source);
          const result = rewriteInlineShorthandStyle(previousSource, styleInfo, value, deletions!);
          if (!result) return;
          if (useInlineStyleHistory) {
            inlineStyleHistory.updateInlineStyleInBranch(ele, jsxPath, result.newSource, previousSource, () => {
              applyInlineStyleToDOM(value, deletions!);
              (ele as HTMLElement).dataset.styleInfo = JSON.stringify(result.newStyleInfo);
            });
            return;
          }
          (ele as HTMLElement).dataset.styleInfo = JSON.stringify(result.newStyleInfo);
          updateStyleFileInBranch({ path: jsxPath, current: result.newSource, previous: previousSource, ele });
          applyInlineStyleToDOM(value, deletions!);
          return;
        }

        for (const [key, nextValue] of Object.entries(explicitClearPatch.writes)) {
          const info = styleInfo[key];
          if (
            info?.kind !== 'static' ||
            info.hasSpread ||
            info.duplicate ||
            info.valueStart == null ||
            info.valueEnd == null ||
            /!important\s*$/i.test(nextValue)
          ) {
            console.warn('[style-proxy][style-clear-skip]', {
              selector: rawSelector,
              key,
              reason: 'inline-write-not-safely-representable',
            });
            return;
          }
        }

        const previousSource = decodeURIComponent(jsxFile.source);
        let nextSource = previousSource;
        let nextStyleInfo = styleInfo;

        if (explicitClearPatch.deletions.length > 0) {
          const removeResult = removeInlineStylePropertiesByRange(
            nextSource,
            nextStyleInfo,
            explicitClearPatch.deletions,
          );
          if (!removeResult) {
            console.warn('[style-proxy][style-clear-skip]', {
              selector: rawSelector,
              deletions: explicitClearPatch.deletions,
              reason: 'inline-delete-range-unavailable',
            });
            return;
          }
          nextSource = removeResult.newSource;
          nextStyleInfo = removeResult.newStyleInfo;
        }

        const writeEntries = Object.entries(explicitClearPatch.writes).map(([key, nextValue]) => {
          const info = nextStyleInfo[key];
          return {
            key,
            val: nextValue,
            valueStart: info.valueStart!,
            valueEnd: info.valueEnd!,
          };
        });
        if (writeEntries.length > 0) {
          const patchedSource = patchJsxInlineStyle(
            nextSource,
            writeEntries.map(({ val, valueStart, valueEnd }) => ({
              val,
              valueStart,
              valueEnd,
              asString: true,
            })),
          );
          if (!patchedSource) {
            console.warn('[style-proxy][style-clear-skip]', {
              selector: rawSelector,
              writes: explicitClearPatch.writes,
              reason: 'inline-write-offset-invalid',
            });
            return;
          }
          nextSource = patchedSource;

          if (useInlineStyleHistory) {
            inlineStyleHistory.updateInlineStyleInBranch(ele, jsxPath, nextSource, previousSource, () => {
              (ele as HTMLElement).dataset.styleInfo = Object.keys(nextStyleInfo).length > 0
                ? JSON.stringify(nextStyleInfo)
                : '';
              patchDataStyleInfo(
                ele as HTMLElement,
                writeEntries.map(({ val, valueStart, valueEnd }) => {
                  const escaped = val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                  return { valueStart, valueEnd, newLen: `'${escaped}'`.length };
                }),
              );
              applyInlineStyleToDOM(explicitClearPatch.writes, explicitClearPatch.deletions);
            });
            return;
          }

          // 复用现有偏移更新器，但只在所有源码 patch 都成功后才更新 DOM。
          (ele as HTMLElement).dataset.styleInfo = Object.keys(nextStyleInfo).length > 0
            ? JSON.stringify(nextStyleInfo)
            : '';
          patchDataStyleInfo(
            ele as HTMLElement,
            writeEntries.map(({ val, valueStart, valueEnd }) => {
              const escaped = val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
              return { valueStart, valueEnd, newLen: `'${escaped}'`.length };
            }),
          );
        } else {
          if (useInlineStyleHistory) {
            inlineStyleHistory.updateInlineStyleInBranch(ele, jsxPath, nextSource, previousSource, () => {
              (ele as HTMLElement).dataset.styleInfo = Object.keys(nextStyleInfo).length > 0
                ? JSON.stringify(nextStyleInfo)
                : '';
              applyInlineStyleToDOM(explicitClearPatch.writes, explicitClearPatch.deletions);
            });
            return;
          }
          (ele as HTMLElement).dataset.styleInfo = Object.keys(nextStyleInfo).length > 0
            ? JSON.stringify(nextStyleInfo)
            : '';
        }

        updateStyleFileInBranch({
          path: jsxPath,
          current: nextSource,
          previous: previousSource,
          ele,
        });
        applyInlineStyleToDOM(explicitClearPatch.writes, explicitClearPatch.deletions);
        return;
      }

      // 读取前一次预览的记录，用来判断这次清除是否也要处理元素上的预览值。
      const previewSources: Record<string, string> = JSON.parse(
        (ele as HTMLElement | null)?.dataset?.mybricksStylePreviewSources || '{}',
      );
      // 判断这次清除是否要交给 AI 预览处理，避免只改源码、却留下元素上的预览值。
      // 1. 这个节点是按 AI 方式处理的 -> isAIOnlyNode
      // 2. 这次操作被识别为“清除” -> !!explicitClearPatch
      // 3. 要处理的属性里，至少一个有当前选择器的预览记录
      const clearsAIPreview = isAIOnlyNode && !!explicitClearPatch &&
        [...Object.keys(value), ...(legacyDeletions || [])].some(key => {
          // 记录里用的是 border-top-width 这样的名字，先把 borderTopWidth 转成同样的写法。
          const property = convertCamelToHyphen(key);
          // 属性自己或对应的简写，必须记录了当前选择器，才能按预览清除。
          return getPreviewSourceProperties(property).some(sourceProperty =>
            previewSources[sourceProperty] === rawSelector
          );
        });
      // 本次是清除、但不属于上面的 AI 预览清除时，保留原来的源码处理：写入值与删除项分开传。
      if (explicitClearPatch && !clearsAIPreview) {
        // unset 留在写入项里，null 对应的属性交给 deletions 删除。
        value = explicitClearPatch.writes;
      }

      let matchedRule: GlobalLessRule | undefined;
      let appendTarget: ReturnType<typeof prepareGlobalLessAppend>;
      // .pagination { :global { .ant-pagination-item-link { border-radius: 22px; } } }
      // 修改或清除时先定位原业务 Less；清除 AI 预览仍走原预览链路，避免遗留元素上的预览值。
      // 清除业务 global 样式时，也允许查找原 Less 规则，例如清除 .ant-pagination-item-link 的 border-radius。
      // AI 预览样式的清除仍排除，继续走后面的预览清除流程。
      if (
        isAIOnlyNode &&
        !clearsAIPreview &&
        !isScopedRuleWrite &&
        !hasDragInsert &&
        rawSelector !== 'inline'
      ) {
        // 本次要修改的属性，是否已经有行内样式。
        const hasInlineStyle = Object.keys(value).some(key => {
          const property = convertCamelToHyphen(key);
          return !!(ele as HTMLElement | null)?.style?.getPropertyValue(property);
        });

        if (explicitClearPatch || !hasInlineStyle) {
          const files = aiComParams?.data?.files;
          // 单类属性地址转成类地址，供查找或新增业务 global；例：[class="foo"] → .foo。
          // 多类或其他属性地址不转换，避免丢掉原来的限定条件。
          let globalSelector = rawSelector;
          // 匹配结果 [0] 是完整地址、[1] 是引号、[2] 是类名
          const classAttribute = rawSelector.match(/^\[class=(["'])([\w-]+)\1\]$/);
          // 节点只有一个类（length 为 1），且第一个类 [0] 与地址中的类名 [2] 相同，才转换。
          if (classAttribute && eleClassList.length === 1 && eleClassList[0] === classAttribute[2]) {
            globalSelector = '.' + ident.encode(classAttribute[2]);
          }
          const lookup = findUniqueGlobalLessRule(
            files,
            demangleHashedSelector(globalSelector),
            ele,
            { expandNestedSelector, extractOriginalClassName },
          );
          if (lookup.status === 'matched') {
            matchedRule = lookup.rule;
          } else if (lookup.status === 'no-candidate' && ele && files?.length && !hasInlineStyle) {
            // 例：.card 缺少 .suffix 时，准备新增位置与实际声明，交给下方写入。
            appendTarget = prepareGlobalLessAppend(files, globalSelector, ele, value);
          }
        }
      }

      const globalLessRule = matchedRule ?? appendTarget?.rule;
      if (globalLessRule) {
        const patch = {
          rawSelector,
          fullSelector: globalLessRule.selector,
          ele,
          eleClassList,
          nestedCandidate: globalLessRule.nestedCandidate,
          value,
          lessValue: appendTarget ? appendTarget.writes : value,
          // 原本按 AI 节点处理、但能够安全写业务 global 的内部节点才会走到这里，并且需要拿到可写的 globalLessRule
          checkPropertyOverlap: true,
          explicitClearPatch,
        };
        let rule: ReturnType<typeof patchLessRule>;
        const nested = globalLessRule.nestedCandidate;
        // 仅当 findUniqueGlobalLessRule 已从共享声明中选出唯一要编辑的分支时，才进入拆分。
        // 例：.card { :global { .a, .b { color: gray } } }，面板选中 B：
        // branches 是源码中的全部分支 ['.a', '.b']；branch 是经面板地址和 DOM 核对后选中的 '.b'。
        // 函数式 :global(.a), :global(.b) 同理，branch 保留源码写法 ':global(.b)'。
        // 命中独立 .b 或准备新增 .b 时没有共享分支列表，走下方 else；候选仍有歧义时，上游不会返回匹配规则。
        if (nested?.branches && nested.branch) {
          // 在原容器拆开后只写 B，保留 A 的声明。
          if (splitSharedGlobalRule(nested.container, nested.key, nested.branches)) {
            rule = patchLessDeclarations(globalLessRule.cssObj, patch, {
              targetKey: nested.branch,
              targetContainer: nested.container,
              resolvedTargetKey: nested.branch,
              nestedTarget: nested,
            });
          }
        } else {
          // 单条 :global(.b) 或准备新增的规则已有普通写入入口，由 patchLessRule 选址后写声明。
          rule = patchLessRule(globalLessRule.cssObj, patch);
        }
        // 追加 .card 内的 .suffix 时，若实际写到了顶层 .suffix，丢弃草稿并继续后面的分流。
        if (appendTarget && rule) {
          const expected = appendTarget.rule.nestedCandidate;
          if (rule.targetContainer !== expected?.container || rule.resolvedTargetKey !== expected?.key) {
            rule = undefined;
          }
        }
        if (rule) {
          // border: unset !important 原位写入；border: null 按原清除计划删除声明，保留兄弟 hover 规则。
          const didDelete = deleteLessProperties(
            rule.targetStyle,
            explicitClearPatch
              ? explicitClearPatch.deletions
              : filterExpandedDeletions(deletions, value),
          );
          // 成功处理后，返回true
          if (explicitClearPatch && !rule.explicitClearDidMutate && !didDelete) return true;
          removeEmptyLessRule(rule);
          updateStyleFileInBranch({
            path: globalLessRule.path,
            previous: globalLessRule.previous,
            current: stringifyLess(globalLessRule.cssObj),
            ele,
          });
          return true;
        }
      }
      // 定位或写入失败时，由批量入口继续收集 AI 预览
      if (globalOnly) return false;

      // AI 节点的普通修改仍按原来的方式预览；本次补上已确认属于预览的清除操作。
      if (isAIOnlyNode && (!explicitClearPatch || clearsAIPreview)) {
        // 清除 AI 预览时，下面的方法会处理 value 里的 null，还要带上编辑器单独传来的 legacyDeletions。
        // 此时 deletions 只收集了 value 里的 null，用它会漏掉单独传来的删除项；其他情况沿用 deletions。
        const previewDeletions = clearsAIPreview ? legacyDeletions : deletions;
        updateAIStyleInBranch(ele as HTMLElement, value || {}, (previewDeletions || []).slice(), rawSelector);
        return;
      }

      const lessFile = lessPath
        ? aiComParams.data.files?.find((f: { fileName: string; source: string }) => f.fileName === lessPath)
        : undefined;
      const rawLess = lessFile?.source ?? aiComParams.data.styleSource ?? '';
      // 固定本次 set 入口的源码；一次 set 可能同时写 JSX 和 Less，不能依赖跨文件回调维护的共享快照。
      let previousLessSource = rawLess ? decodeURIComponent(rawLess) : '';
      let cssObj = rawLess ? tryParseLess(previousLessSource) : {};
      // 解析失败不是空文件，不能用当前 selector 覆盖原有源码。
      if (cssObj === null) {
        console.warn('[style-proxy] Less 解析失败，已跳过样式写入', lessPath);
        return;
      }

      // 样式面板可能传来 CSS Modules 运行时类名，先还原成源码类名再定位写入位置
      const fullSelector = typeof rawSelector === 'string'
        ? demangleHashedSelector(rawSelector)
        : rawSelector;
      // antd 等组件生成的节点可能不知道自己对应哪个 Less 文件。
      // 清除样式时，默认文件里找不到就查其他 Less 文件；只有完整选择器对应一条规则时才换文件，避免改错。
      // 1. 只有清除请求缺少 Less 文件标记时才补找文件，其他情况保留原逻辑。
      if (explicitClearPatch && !cn.files?.less) {
        // 2. 比较时去掉 :global(...)，让源码规则能和页面选择器对上；源码写法不变。
        const matchesRule = (key: string) => {
          const selector = key.replace(/:global\((\.[\w-]+)\)/g, '$1');
          // 联动或单独编辑清除时，只有完整规则才算找到目标，不能拿公共 .child 代替。
          // 普通样式仍允许按原来的短地址匹配。
          return selector === fullSelector || (!isScopedRuleWrite && fullSelector.endsWith(' ' + selector));
        };
        // 3. 默认文件已有对应规则时，继续用它；找不到才检查其他文件。
        if (!Object.keys(cssObj).some(matchesRule)) {
          const matches: Array<{ path: string; source: string; cssObj: Record<string, any> }> = [];
          // 4. 只解析其他 Less 文件，记录匹配规则所在的文件和内容。
          aiComParams.data.files?.forEach((file: { fileName: string; source: string }) => {
            if (file.fileName === lessPath || !file.fileName.endsWith('.less')) return;
            const source = decodeURIComponent(file.source);
            const parsed = parseLess(source);
            const matchingKeys = Object.keys(parsed).filter(matchesRule);
            matchingKeys.forEach(() => matches.push({ path: file.fileName, source, cssObj: parsed }));
          });
          // 5. 只找到一条规则才换文件；路径、修改前的源码、解析对象一起换，避免写入内容与文件对不上。
          if (matches.length === 1) {
            lessPath = matches[0].path;
            previousLessSource = matches[0].source;
            cssObj = matches[0].cssObj;
          }
        }
      }
      const isStateWrite = isAncestorStateWrite || isStateStyleSelector(fullSelector);

      // ── 内联样式优先路径 ──────────────────────────────────────────
      // 读取 Babel 插件注入的 data-style-info，判断哪些 key 是静态内联 style
      type StyleKeyInfo = { kind: 'static' | 'dynamic'; valueStart?: number; valueEnd?: number };
      const styleInfoRaw = (ele as HTMLElement | null)?.dataset?.styleInfo;
      let styleInfo: Record<string, StyleKeyInfo> | null = styleInfoRaw
        ? (() => { try { return JSON.parse(styleInfoRaw) } catch { return null } })()
        : null;

      // 状态 selector 独立写 Less；同名 inline 仅是基础态来源，不能被覆盖。
      // 常规态仍将 value 分为"内联写 JSX"和"剩余写 Less"两组。
      type InlineEntry = { key: string; val: string; valueStart: number; valueEnd: number };
      const inlineEntries: InlineEntry[] = [];
      const lessValue: Record<string, any> = {};

      // 公共层已指定 class/伪类目标时写 Less，不能再被同名 JSX 属性改回内联。
      const allowInlineWrite = explicitSelector === undefined || explicitSelector === 'inline';
      Object.entries(value as Record<string, any>).forEach(([key, val]) => {
        const info = styleInfo?.[key];
        if (
          !explicitClearPatch &&
          !isScopedRuleWrite &&
          !isStateWrite &&
          val !== null && val !== undefined &&
          info?.kind === 'static' &&
          info.valueStart != null && info.valueEnd != null
        ) {
          inlineEntries.push({ key, val: String(val), valueStart: info.valueStart, valueEnd: info.valueEnd });
        } else {
          lessValue[key] = val;
        }
      });

      // 写 JSX 内联 style
      if (inlineEntries.length > 0) {
        const jsxPath = cn.files?.jsx;
        if (jsxPath) {
          const jsxFile = aiComParams.data.files?.find(
            (f: { fileName: string; source: string }) => f.fileName === jsxPath
          );
          if (jsxFile) {
            const jsxPrevSource = decodeURIComponent(jsxFile.source);
            const jsxNewSource = patchJsxInlineStyle(
              jsxPrevSource,
              inlineEntries.map(({ val, valueStart, valueEnd }) => ({ val, valueStart, valueEnd, asString: true })),
            );
            if (jsxNewSource) {
              if (useInlineStyleHistory) {
                inlineStyleHistory.updateInlineStyleInBranch(ele, jsxPath, jsxNewSource, jsxPrevSource, () => {
                  applyInlineStyleToDOM(Object.fromEntries(inlineEntries.map(({ key, val }) => [key, val])));
                  patchDataStyleInfo(ele as HTMLElement, inlineEntries.map(({ val, valueStart, valueEnd }) => {
                    const escaped = val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                    return { valueStart, valueEnd, newLen: `'${escaped}'`.length };
                  }));
                });
                // 同一次 set 可能接着追加或删除属性，必须使用刚更新的偏移。
                styleInfo = JSON.parse((ele as HTMLElement).dataset.styleInfo!);
              } else {
                updateStyleFileInBranch({
                  path: jsxPath,
                  current: jsxNewSource,
                  previous: jsxPrevSource,
                  ele,
                });
                applyInlineStyleToDOM(Object.fromEntries(inlineEntries.map(({ key, val }) => [key, val])));
                // 同步更新 DOM 上的 data-style-info 偏移量，防止连续编辑时偏移量因字符长度变化而失效
                if (ele) {
                  patchDataStyleInfo(ele as HTMLElement, inlineEntries.map(({ val, valueStart, valueEnd }) => {
                    const escaped = val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                    return { valueStart, valueEnd, newLen: `'${escaped}'`.length };
                  }));
                }
              }
            } else {
              // patch 失败（偏移过期）→ 降级：把这些 key 回退到 Less 流程
              inlineEntries.forEach(({ key, val }) => { lessValue[key] = val; });
            }
          } else {
            // 找不到 JSX 文件，全部降级
            inlineEntries.forEach(({ key, val }) => { lessValue[key] = val; });
          }
        } else {
          // 没有 jsxPath，全部降级
          inlineEntries.forEach(({ key, val }) => { lessValue[key] = val; });
        }
      }

      // 若无需改 Less，提前退出
      if (Object.keys(lessValue).length === 0 && !(deletions && deletions.length > 0)) {
        return;
      }

      // 无 className 的元素（选择器末尾为 HTML 标签名，如 span / h2），或拖入画布的独立节点：
      // 不写 Less（避免全局标签规则或污染共享 class），改为向 JSX 源码注入/追加/删除内联 style。
      if (!isScopedRuleWrite && (eleClassList.length === 0 || hasDragInsert)) {
        // 仅处理选择器末尾是纯 HTML 标签名（如 ".parent span"）的情况
        // 额外放行 <div>123</div> 这种 selector 是 [data-zone-noselector] 的原生标签。
        const selectorEndsWithTag = fullSelector && /\s[a-z][a-zA-Z0-9]*$/.test(fullSelector);
        if (!hasDragInsert && !selectorEndsWithTag && !isNativeHtmlInlineNode) return;

        // 需要删除的内联属性：deletions 中在 styleInfo 有静态偏移记录的 key
        const inlineDeletions = (deletions || []).filter(
          (key: string) => styleInfo !== null && (styleInfo as any)[key]?.kind === 'static',
        );
        const hasInlineDeletions = inlineDeletions.length > 0;

        const propsToWrite: Record<string, string> = {};
        Object.entries(lessValue).forEach(([k, v]) => {
          if (v !== null && v !== undefined && v !== '') propsToWrite[k] = String(v);
        });
        const hasPropsToWrite = Object.keys(propsToWrite).length > 0;

        if (!hasPropsToWrite && !hasInlineDeletions) return;

        const jsxPathForInline: string | undefined = (() => {
          const locRaw = (ele as HTMLElement | null)?.dataset?.loc;
          if (!locRaw) return undefined;
          try { return JSON.parse(locRaw)?.files?.jsx; } catch { return undefined; }
        })();
        if (!jsxPathForInline) return;

        const jsxFileForInline = aiComParams.data.files?.find(
          (f: { fileName: string; source: string }) => f.fileName === jsxPathForInline,
        );
        if (!jsxFileForInline) return;

        const jsxPrevSource = decodeURIComponent(jsxFileForInline.source);

        // ── 路径 D：删除内联属性 ──────────────────────────────────────────────
        if (hasInlineDeletions && styleInfo !== null) {
          const removeResult = removeFromInlineStyleAttr(
            jsxPrevSource,
            styleInfo as Record<string, StyleInfoEntry>,
            inlineDeletions,
          );
          if (removeResult) {
            const { newSource: jsxNewSource, newStyleInfo } = removeResult;
            if (useInlineStyleHistory) {
              inlineStyleHistory.updateInlineStyleInBranch(ele, jsxPathForInline, jsxNewSource, jsxPrevSource, () => {
                applyInlineStyleToDOM({}, inlineDeletions);
                (ele as HTMLElement).dataset.styleInfo = newStyleInfo ? JSON.stringify(newStyleInfo) : '';
              });
              return;
            }
            updateStyleFileInBranch({
              path: jsxPathForInline,
              current: jsxNewSource,
              previous: jsxPrevSource,
              ele,
            });
            applyInlineStyleToDOM({}, inlineDeletions);
            if (ele) {
              // newStyleInfo 为 null 表示 style 属性已被完全移除
              (ele as HTMLElement).dataset.styleInfo = newStyleInfo ? JSON.stringify(newStyleInfo) : '';
            }
          }
          return;
        }

        if (styleInfo === null) {
          // ── 路径 A：span 尚无 style 属性，直接注入 style={{ ... }} ────────────
          // 若 element.style.cssText 非空，说明已有来自变量（如 style={someVar}）的内联样式，
          // Babel 无法为变量生成 data-style-info，不能安全注入（会产生重复 style 属性），直接跳过。
          if ((ele as HTMLElement | null)?.style?.cssText) return;
          const locRaw = (ele as HTMLElement | null)?.dataset?.loc;
          if (!locRaw) return;
          let tagEnd: number | undefined;
          try { tagEnd = JSON.parse(locRaw)?.tag?.end; } catch { return; }
          if (tagEnd == null) return;

          const injectResult = injectStyleAttrIntoJSX(jsxPrevSource, tagEnd, propsToWrite);
          if (!injectResult) return;

          const { newSource: jsxNewSource, styleInfo: injectedStyleInfo } = injectResult;
          if (useInlineStyleHistory) {
            inlineStyleHistory.updateInlineStyleInBranch(ele, jsxPathForInline, jsxNewSource, jsxPrevSource, () => {
              applyInlineStyleToDOM(propsToWrite);
              (ele as HTMLElement).dataset.styleInfo = JSON.stringify(injectedStyleInfo);
            });
            return;
          }
          updateStyleFileInBranch({
            path: jsxPathForInline,
            current: jsxNewSource,
            previous: jsxPrevSource,
            ele,
          });
          applyInlineStyleToDOM(propsToWrite);
          if (ele) {
            (ele as HTMLElement).dataset.styleInfo = JSON.stringify(injectedStyleInfo);
          }
        } else {
          // ── 路径 B：span 已有 style={}，把新属性追加到已有 }} 之前 ──────────
          const appendResult = appendToInlineStyleAttr(jsxPrevSource, styleInfo as Record<string, StyleInfoEntry>, propsToWrite);
          if (!appendResult) return;

          const { newSource: jsxNewSource, styleInfoUpdates } = appendResult;
          if (useInlineStyleHistory) {
            const mergedStyleInfo = { ...styleInfo, ...styleInfoUpdates };
            inlineStyleHistory.updateInlineStyleInBranch(ele, jsxPathForInline, jsxNewSource, jsxPrevSource, () => {
              applyInlineStyleToDOM(propsToWrite);
              (ele as HTMLElement).dataset.styleInfo = JSON.stringify(mergedStyleInfo);
            });
            return;
          }
          updateStyleFileInBranch({
            path: jsxPathForInline,
            current: jsxNewSource,
            previous: jsxPrevSource,
            ele,
          });
          applyInlineStyleToDOM(propsToWrite);
          // 把新属性的偏移合并进 DOM 上的 data-style-info
          if (ele) {
            const mergedStyleInfo = { ...styleInfo, ...styleInfoUpdates };
            (ele as HTMLElement).dataset.styleInfo = JSON.stringify(mergedStyleInfo);
          }
        }
        return;
      }
      // ─────────────────────────────────────────────────────────────

      // 先定位嵌套规则，竞争扫描需要使用 Less 展开后的完整选择器，
      // 否则 `.parent .child` 会被错误地按 `.child` 与自身规则比较。
      const parsedGlobal = fullSelector.includes(':global') ? parseGlobalSelectorForMatch(fullSelector) : null;
      const nestedAddress = parsedGlobal ? parsedGlobal.selector : fullSelector;
      const nestedMatch = resolveNestedRuleTarget(cssObj, nestedAddress, eleClassList);
      // 新增的完整 global 范围不能缩回旧的短规则；完全等价的原嵌套块仍可复用。
      const nestedCandidate = parsedGlobal && nestedMatch?.score !== 4 ? undefined : nestedMatch;

      // 父级状态联动和单独编辑都只修改完整规则，不改公共样式或基础 inline。
      if (isScopedRuleWrite) {
        // 完整规则不存在就新建；已存在则复用原位置，保留祖先状态或 nth-child 范围。
        const linkedRule = patchResolvedLessRule(cssObj, {
          rawSelector, fullSelector, eleClassList, nestedCandidate,
          lessValue: {}, explicitClearPatch,
        });
        if (!linkedRule) return;
        // 更新用户本次填写的属性；原值带 !important 时，改值后继续保留。
        Object.entries(lessValue).forEach(([key, value]) => {
          linkedRule.targetStyle[key] = preserveExistingImportant(linkedRule.targetStyle[key], value);
        });
        // 只删除这条规则里指定的属性；删完没有内容就移除规则，再更新 Less 文件。
        deleteLessProperties(linkedRule.targetStyle, deletions || []);
        removeEmptyLessRule(linkedRule);
        updateStyleFileInBranch({ path: lessPath, current: stringifyLess(cssObj), previous: previousLessSource, ele });
        // 本次修改已完成，不再走下面可能改到短规则或基础 inline 的普通流程。
        return;
      }

      // 嵌套伪类写入前：检测是否存在更高特指度的外部规则（如 antd hover），
      // 若有竞争则给 lessValue 中对应属性追加 !important，确保写入值能生效。
      const _pseudoTailM = fullSelector.match(PSEUDO_TAIL_RE);
      if (!explicitClearPatch && _pseudoTailM && ele) {
        const _segs = fullSelector.trim().split(/\s+/).filter(Boolean);
        // 使用实际嵌套路径（并保留运行时作用域前缀）与组件自身规则对齐
        const _pseudoTargetKey = nestedCandidate
          ? getNestedConflictSelector(fullSelector, nestedCandidate.selector)
          : _segs[_segs.length - 1];
        const _cssomOverriddenForPseudo = collectCSSOMOverriddenProps(
          ele as Element,
          _pseudoTargetKey,
          fullSelector,
        );
        if (_cssomOverriddenForPseudo.size > 0) {
          Object.keys(lessValue).forEach(key => {
            const hyphenKey = convertCamelToHyphen(key);
            if (
              _cssomOverriddenForPseudo.has(hyphenKey) &&
              lessValue[key] !== null &&
              lessValue[key] !== undefined &&
              !String(lessValue[key]).includes('!important')
            ) {
              lessValue[key] = String(lessValue[key]) + ' !important';
            }
          });
        }
      }

      // 嵌套伪类快速路径：直接写入 &:disabled 等嵌套位置，保留 Less 原有结构
      if (tryWriteNestedPseudo(cssObj, fullSelector, lessValue, deletions)) {
        const cssStr = stringifyLess(cssObj);
        updateStyleFileInBranch({
          path: lessPath,
          current: cssStr,
          previous: previousLessSource,
          ele,
        });
        return;
      }

      const rule = patchLessRule(cssObj, {
        rawSelector, fullSelector, ele, eleClassList, nestedCandidate, value, lessValue, explicitClearPatch,
      });
      // 保留原来无法明确定位清空目标时，直接结束本次 set 的行为。
      if (!rule) return;
      const { targetKey, targetStyle } = rule;
      let { explicitClearDidMutate } = rule;

      if (deletions && deletions.length > 0) {
        // 若被删除的属性在 data-style-info 里有静态内联偏移（如手写 style={{}} 的属性），
        // 常规态需同步从 JSX 中移除；状态规则的冲突清理不能触及基础态 inline。
        if (!explicitClearPatch && !isStateWrite && styleInfo !== null) {
          const inlineDelsForClass = deletions.filter(
            (key: string) => (styleInfo as any)[key]?.kind === 'static',
          );
          if (inlineDelsForClass.length > 0) {
            const jsxPathForDel = cn.files?.jsx as string | undefined;
            const jsxFileForDel = jsxPathForDel
              ? aiComParams.data.files?.find(
                  (f: { fileName: string; source: string }) => f.fileName === jsxPathForDel,
                )
              : undefined;
            if (jsxFileForDel && jsxPathForDel) {
              const jsxPrevForDel = decodeURIComponent(jsxFileForDel.source);
              const removeResult = removeFromInlineStyleAttr(
                jsxPrevForDel,
                styleInfo as Record<string, StyleInfoEntry>,
                inlineDelsForClass,
              );
              if (removeResult) {
                const { newSource: jsxNewSrc, newStyleInfo } = removeResult;
                updateStyleFileInBranch({
                  path: jsxPathForDel,
                  current: jsxNewSrc,
                  previous: jsxPrevForDel,
                  ele,
                });
                applyInlineStyleToDOM({}, inlineDelsForClass);
                if (ele) {
                  (ele as HTMLElement).dataset.styleInfo = newStyleInfo ? JSON.stringify(newStyleInfo) : '';
                }
              }
            }
          }
        }
        const expandedDeletions = explicitClearPatch
          ? deletions.slice()
          : filterExpandedDeletions(deletions, value);
        explicitClearDidMutate = deleteLessProperties(targetStyle, expandedDeletions) || explicitClearDidMutate;

        // ── 逗号合并规则拆分删除 ──────────────────────────────────────────────
        // 例：.resetBtn, .queryBtn { min-width: 80px } 与更长路径的 .queryBtn 规则并存时，
        // resolveTargetKey 会命中长路径，delete 落不到逗号块。这里拆分后只删当前分支。
        if (!explicitClearPatch) {
          deleteFromCommaMergedTopLevelRules(cssObj, fullSelector, expandedDeletions);
        }

        // ── 短后缀选择器补充删除 ──────────────────────────────────────────────
        // 例：长路径 .contentArea ... .resetBtn 与短规则 .resetBtn { min-width } 并存时，
        // targetKey 是长路径，需同步删掉短规则上的同名属性。
        if (!explicitClearPatch) {
          deleteFromShorterMatchingRules(cssObj, fullSelector, targetKey, expandedDeletions);
        }

        // ── 补充删除：扫描所有适用于当前元素但被遗漏的规则 ──────────────────────
        // parseLess 直接解析 Less AST、保留嵌套结构（不经 less.render() 扁平化），
        // 因此 `.radioCard { &.checked { box-shadow } }` 在 cssObj 中的形态为：
        //   cssObj['.radioCard']['&.checked'] = { boxShadow: '...' }
        // 而非顶层的 cssObj['.radioCard.checked']。
        // resolveTargetKey 只扫描顶层 key，嵌套的 &.className 规则会被完全遗漏。
        // 注意：CSS Modules 编译后 eleClassList 中的类名形如 "pages_xxx--originalClass"，
        // 而 Less 里写的是原始短名（如 "radioCard"），需要兼容两种形态做匹配。
        if (!explicitClearPatch && eleClassList.length > 0) {
          const eleClassListFiltered = eleClassList.filter(c => c && c !== 'undefined');
          // 兼容 CSS Modules 哈希：同时支持精确匹配和 "--originalClass" 后缀匹配
          const elementHasClass = (cls: string): boolean =>
            eleClassListFiltered.some(c => c === cls || c.endsWith('--' + cls));

          Object.keys(cssObj).forEach(parentKey => {
            if (parentKey === targetKey) return;
            if (parentKey.includes(' ')) return; // 只处理无空格的父级选择器

            // 确认元素拥有父级选择器的全部类（兼容 CSS Modules 哈希类名）
            const parentClasses = (parentKey.match(/\.([^.#[:]+)/g) ?? []).map(c => c.slice(1));
            if (parentClasses.length === 0 || !parentClasses.every(elementHasClass)) return;

            const parentValue = cssObj[parentKey];
            if (!parentValue || typeof parentValue !== 'object') return;

            // 1. 处理 parseLess 保留的嵌套 &.className 规则
            //    例：.radioCard { &.checked { box-shadow: ... } }
            //    → cssObj['.radioCard']['&.checked'] = { boxShadow: '...' }
            Object.keys(parentValue).forEach(nestedKey => {
              if (!nestedKey.startsWith('&')) return;
              if (typeof parentValue[nestedKey] !== 'object') return;
              const nestedSuffix = nestedKey.slice(1); // "&.checked" → ".checked"
              if (!nestedSuffix.startsWith('.')) return; // 只处理 &.class，跳过 &:pseudo
              const nestedClasses = (nestedSuffix.match(/\.([^.#[:]+)/g) ?? []).map(c => c.slice(1));
              if (nestedClasses.length === 0 || !nestedClasses.every(elementHasClass)) return;
              expandedDeletions.forEach(k => { delete parentValue[nestedKey][k]; });
              if (Object.keys(parentValue[nestedKey]).length === 0) {
                delete parentValue[nestedKey];
              }
            });

            // 2. 处理顶层的复合类选择器（无空格、多类，如 .radioCard.checked）
            //    resolveTargetKey 通过 endsWith(' .checked') 匹配到后代选择器后，
            //    不含空格的复合选择器会被跳过。
            if (parentClasses.length >= 2) {
              expandedDeletions.forEach(k => { delete cssObj[parentKey][k]; });
              if (Object.keys(cssObj[parentKey] || {}).length === 0) {
                delete cssObj[parentKey];
              }
            }
          });
        }
      }

      if (explicitClearPatch && !explicitClearDidMutate) {
        console.warn('[style-proxy][style-clear-skip]', {
          selector: rawSelector,
          writes: explicitClearPatch.writes,
          deletions: explicitClearPatch.deletions,
          reason: 'target-property-not-found-or-unchanged',
        });
        return;
      }

      removeEmptyLessRule(rule);

      const cssStr = stringifyLess(cssObj);
      updateStyleFileInBranch({
        path: lessPath,
        current: cssStr,
        previous: previousLessSource,
        ele,
      });
    },
    previewBatch(params: any, value: any) {
      // @media 内的公共 td 只写对应条件，不能再叠加无条件的 AI 预览。
      const libraryBatchSelector = getLibraryBatchSelector(params);
      if (libraryBatchSelector && params.selector.atRules.length) return this.set(params, value);
      const selector = (window as any).__mybricks_style_explicit_selector ?? params.selector;
      // AI 批量预览只处理元素值，祖先条件必须按完整 CSS 规则提交。
      if (isAncestorStateStyleSelector(selector)) return this.set(params, value);
      const deletions: string[] = ((window as any).__mybricks_style_deletions || []).slice();
      const hasDataZoneSelector = !!(params.focusArea?.ele as HTMLElement | null)?.dataset?.zoneSelector;
      const isAIOnlyNode = !!params.focusArea?.ele && !hasDataZoneSelector;
      // 无源码标记、尚无批量预览的节点，先尝试直接写回；已有预览继续保留发送和取消行为。
      // set 的第三个参数 true 表示只尝试 global；返回 true 表示已处理，不再生成 AI 快照。
      if (isAIOnlyNode && !previewOriginals.has(params.focusArea.ele) && this.set(params, value, true)) {
        return;
      }
      batchEnabled = isAIOnlyNode;
      syncBatchBridge();
      if (!isAIOnlyNode) {
        return this.set(params, value);
      }
      upsertBatchSnapshot(
        libraryBatchSelector ? { ...params, selector: libraryBatchSelector } : params,
        value || {},
        deletions,
      );
    },
    commitBatch() {
      sendBatchAIRequest();
    },
    discardBatch() {
      clearBatchState();
    },
    getBatchMeta() {
      return {
        enabled: batchEnabled,
        dirtyCount: getDirtyCount(),
        submitting: batchSubmitting,
      };
    },
  };

  (window as any).__mybricks_applyStylePlan = (plan: FreedomPlan) =>
    proxy.set({ freedomPlan: plan }, undefined);

  return proxy;
}

let _imgAppliedCallback: ((src: string) => void) | null = null;
// 记录画布上的每张图片目前在等哪一次换图完成，以便应用那次计算好的宽高。
const pendingImageStyleUpdates = new WeakMap<HTMLElement, { load: () => void; error: () => void }>();

/** ImgPreview 组件注册回调，替换成功后立即更新预览 */
export function registerImgAppliedCallback(cb: ((src: string) => void) | null): void {
  _imgAppliedCallback = cb;
}

export function genImgSrcReplacer({ context }: StyleContextProps) {
  return {
    get(params: any) {
      const ele = params.focusArea?.ele ?? params.focusArea;
      return ele?.getAttribute?.('src') ?? '';
    },
    set(params: any) {
      const ele = (params.focusArea?.ele ?? params.focusArea) as HTMLElement | undefined;
      if (!ele) return;

      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.onchange = async (e: Event) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;

        const uploadFn = params.env?.uploadFile;
        let newSrc: string;
        if (typeof uploadFn === 'function') {
          const res = await uploadFn([file]);
          newSrc = res?.url ?? '';
        } else {
          newSrc = await new Promise<string>(resolve => {
            const fr = new FileReader();
            fr.readAsDataURL(file);
            fr.onload = ev => resolve((ev.currentTarget as FileReader).result as string);
          });
        }

        if (!newSrc) return;

        const locRaw = ele.dataset?.loc;
        let loc: any;
        try {
          loc = locRaw ? JSON.parse(locRaw) : undefined;
        } catch (_) {
          loc = undefined;
        }

        const jsxPath = loc?.files?.jsx;
        const jsxFile = jsxPath
          ? context.component?.params?.data?.files?.find(
              (f: { fileName: string; source: string }) => f.fileName === jsxPath
            )
          : undefined;
        const source = jsxFile ? decodeURIComponent(jsxFile.source) : '';
        const start = loc?.jsx?.start;
        const end = loc?.jsx?.end;
        const snippet =
          typeof start === 'number' && typeof end === 'number' && start >= 0 && end > start && end <= source.length
            ? source.slice(start, end)
            : '';
        const hasRepeatedLoc = !!locRaw && Array.from(getShadowDoc().querySelectorAll<HTMLElement>('[data-loc]'))
          .filter((item) => item.dataset.loc === locRaw)
          .length > 1;
        const previousSrc = ele.getAttribute('src');
        const previousPreviewSrc = previousSrc || (ele as HTMLImageElement).currentSrc || (ele as HTMLImageElement).src || '';
        const label = getElementLabel(ele, '图片');
        const actionId = randomUUID();
        const title = `修改 ${label} 图片`;

        const applyPreview = (src: string | null) => {
          if (src === null) {
            ele.removeAttribute('src');
          } else {
            ele.setAttribute('src', src);
          }
          _imgAppliedCallback?.(src ?? previousPreviewSrc);
        };

        if (jsxPath && jsxFile && STATIC_SRC_RE.test(snippet) && !hasRepeatedLoc) {
          // 尺寸调整是附加处理；本地图片读取或测量失败都继续原来的地址替换。
          const imageStyle: Record<string, string> = {};
          let inlineUpdate: ReturnType<typeof patchSingleElementInlineStyle> = null;
          try {
            const imageSize = await getImageSizeAtElementWidth(ele, file);
            if (imageSize) {
              imageStyle.width = `${imageSize.width}px`;
              imageStyle.height = `${imageSize.height}px`;
              inlineUpdate = patchSingleElementInlineStyle(ele, imageStyle, '', { context });
            }
          } catch (error) {
            console.warn('[image-replacer] 无法更新新图片尺寸，继续替换图片', error);
          }
          const styleSnapshots = Object.entries(imageStyle).map(([key, value]) =>
            getInitialInlineStyleSnapshot(ele, key, value),
          );
          const image = ele as HTMLImageElement;
          // 例如 A 没加载完就换成 B，撤销 B 后还要继续等 A 加载，再应用 A 的宽高。
          const previousImageStyleUpdate = pendingImageStyleUpdates.get(ele);
          /**
           * 解决换图时“宽高先变化，新图后显示”造成的拉伸和抖动。
           * 本地文件的宽高已算好，但上传后的图片地址仍需浏览器加载；
           * 因此加载期间保留原宽高，等新图加载成功后再应用新宽高。
           *
           * 传入 update：改为等待这次换图完成，之前那次不能再修改当前图片的宽高。
           * 传入 undefined：不再等待宽高更新，例如已处理完成、加载失败或已撤销。
           * 这里只安排何时应用宽高，不直接修改宽高或源码，也不替换组件原有的图片加载处理。
           */
          const setPendingImageStyleUpdate = (update: typeof previousImageStyleUpdate) => {
            const current = pendingImageStyleUpdates.get(ele);
            if (current) {
              ele.removeEventListener('load', current.load);
              ele.removeEventListener('error', current.error);
              pendingImageStyleUpdates.delete(ele);
            }
            if (update) {
              pendingImageStyleUpdates.set(ele, update);
              ele.addEventListener('load', update.load);
              ele.addEventListener('error', update.error);
            }
          };
          // 本次换图的处理：成功后应用本次算好的宽高，失败则结束等待。
          const imageStyleUpdate = {
            load() {
              // imageStyleUpdate 代表本次换图，例如换成 A。
              // pendingImageStyleUpdates.get(ele) 记录这个位置当前在等的换图；如果后来换成 B，记录就变成 B。
              // A 加载完成时发现记录已是 B，就跳过 A 的处理，避免把 A 的高度应用到 B 上。
              // 已撤销或尺寸已应用时，等待记录会被清除，也不再处理。
              if (pendingImageStyleUpdates.get(ele) !== imageStyleUpdate) return;
              if (ele.getAttribute('src') !== newSrc) {
                setPendingImageStyleUpdate(undefined);
                return;
              }
              // src 设为新地址时，currentSrc 可能仍指向旧图；确认新图已加载成功才应用尺寸。
              if (!image.complete || !image.naturalWidth || image.currentSrc !== image.src) return;
              setPendingImageStyleUpdate(undefined);
              applyInlineStyleSnapshots(styleSnapshots, 'execute');
            },
            error() {
              if (pendingImageStyleUpdates.get(ele) === imageStyleUpdate) {
                setPendingImageStyleUpdate(undefined);
              }
            },
          };

          // 尺寸补丁只在内存中生成，与地址合并后一次写入；没有补丁时沿用原源码。
          const sourceWithStyle = inlineUpdate?.newCode ?? source;
          const endWithStyle = end + sourceWithStyle.length - source.length;
          const snippetWithStyle = sourceWithStyle.slice(start, endWithStyle);
          const srcMatch = snippetWithStyle.match(STATIC_SRC_RE);
          const newSrcAttribute = `src="${newSrc}"`;
          const newSnippet = snippetWithStyle.replace(STATIC_SRC_RE, newSrcAttribute);
          const newSource = sourceWithStyle.slice(0, start) + newSnippet + sourceWithStyle.slice(endWithStyle);
          const sourceReplacement: SourceReplacement | null =
            srcMatch && typeof srcMatch.index === 'number' && typeof start === 'number' && typeof end === 'number'
              ? {
                start: start + srcMatch.index,
                end: start + srcMatch.index + srcMatch[0].length,
                newLength: newSrcAttribute.length,
              }
              : null;
          const shadowRoot = getShadowDoc();
          const sourceLocationSnapshot = sourceReplacement
            ? createDOMSourceLocationSnapshot(shadowRoot, jsxPath)
            : null;

          undoRedoManager.executeBranch({
            execute() {
              context.updateFile({ fileName: jsxPath, content: newSource, type: undefined, noUpdateFileSystem: true });
              // 源码已一次写入；下面按尺寸、地址的文本变更顺序更新 DOM 源码定位。
              if (inlineUpdate) {
                inlineUpdate.sourceReplacements.forEach((replacement) => {
                  shiftDOMSourceLocationsAfterReplacement(shadowRoot, jsxPath, replacement);
                });
                if (inlineUpdate.nextStyleInfo) {
                  ele.dataset.styleInfo = JSON.stringify(inlineUpdate.nextStyleInfo);
                }
              }
              if (sourceReplacement) {
                shiftDOMSourceLocationsAfterReplacement(shadowRoot, jsxPath, sourceReplacement);
              }
              // 先监听再换地址：加载期间保留原宽高，避免新图还没显示，旧图就先被拉伸。
              setPendingImageStyleUpdate(styleSnapshots.length ? imageStyleUpdate : undefined);
              applyPreview(newSrc);
              imageStyleUpdate.load(); // 兼容图片已缓存、无需等待 load 的情况。
              context.component?.actions.addUserAction({
                id: actionId,
                type: 'update-image',
                title,
                refElement: ele,
              });
            },
            undo() {
              context.updateFile({ fileName: jsxPath, content: source, type: undefined, noUpdateFileSystem: true, updateSource: 'undo' });
              if (sourceLocationSnapshot) {
                restoreDOMSourceLocationSnapshot(sourceLocationSnapshot);
              }
              applyInlineStyleSnapshots(styleSnapshots, 'undo');
              // 移除本次监听；若上一次换图尚未完成，恢复它的监听，再恢复图片地址。
              setPendingImageStyleUpdate(previousImageStyleUpdate);
              applyPreview(previousSrc);
              previousImageStyleUpdate?.load();
              context.component?.actions.removeUserAction(actionId);
            },
          });
        } else {
          undoRedoManager.executeBranch({
            aiRequest: buildElementImageUpdateAiRequest({
              ele,
              src: newSrc
            }),
            execute() {
              applyPreview(newSrc);
              context.component?.actions.addUserAction({
                id: actionId,
                type: 'update-image',
                title,
                refElement: ele,
              });
            },
            undo() {
              applyPreview(previousSrc);
              context.component?.actions.removeUserAction(actionId);
            },
          });
        }
      };
      input.click();
    }
  };
}

/** SVG 属性名 → JSX 属性名的特殊映射表 */
const SVG_ATTR_MAP: Record<string, string> = {
  class: 'className',
  'clip-path': 'clipPath',
  'clip-rule': 'clipRule',
  'color-interpolation': 'colorInterpolation',
  'color-interpolation-filters': 'colorInterpolationFilters',
  'color-rendering': 'colorRendering',
  'dominant-baseline': 'dominantBaseline',
  'fill-opacity': 'fillOpacity',
  'fill-rule': 'fillRule',
  'flood-color': 'floodColor',
  'flood-opacity': 'floodOpacity',
  'font-family': 'fontFamily',
  'font-size': 'fontSize',
  'font-size-adjust': 'fontSizeAdjust',
  'font-stretch': 'fontStretch',
  'font-style': 'fontStyle',
  'font-variant': 'fontVariant',
  'font-weight': 'fontWeight',
  'glyph-orientation-horizontal': 'glyphOrientationHorizontal',
  'glyph-orientation-vertical': 'glyphOrientationVertical',
  'image-rendering': 'imageRendering',
  'letter-spacing': 'letterSpacing',
  'lighting-color': 'lightingColor',
  'marker-end': 'markerEnd',
  'marker-mid': 'markerMid',
  'marker-start': 'markerStart',
  'overline-position': 'overlinePosition',
  'overline-thickness': 'overlineThickness',
  'paint-order': 'paintOrder',
  'pointer-events': 'pointerEvents',
  'shape-rendering': 'shapeRendering',
  'stop-color': 'stopColor',
  'stop-opacity': 'stopOpacity',
  'strikethrough-position': 'strikethroughPosition',
  'strikethrough-thickness': 'strikethroughThickness',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-dashoffset': 'strokeDashoffset',
  'stroke-linecap': 'strokeLinecap',
  'stroke-linejoin': 'strokeLinejoin',
  'stroke-miterlimit': 'strokeMiterlimit',
  'stroke-opacity': 'strokeOpacity',
  'stroke-width': 'strokeWidth',
  'text-anchor': 'textAnchor',
  'text-decoration': 'textDecoration',
  'text-rendering': 'textRendering',
  'underline-position': 'underlinePosition',
  'underline-thickness': 'underlineThickness',
  'unicode-bidi': 'unicodeBidi',
  'vector-effect': 'vectorEffect',
  'word-spacing': 'wordSpacing',
  'writing-mode': 'writingMode',
  // xlink 命名空间
  'xlink:href': 'href',
  'xlink:title': 'xlinkTitle',
  'xlink:show': 'xlinkShow',
  'xlink:actuate': 'xlinkActuate',
};

/**
 * 将原始 SVG 字符串转换为 JSX 兼容的字符串。
 * 使用 DOMParser 解析后再序列化，精确处理：
 * - xmlns:xxx 命名空间声明属性（删除）
 * - xlink:href → href
 * - 连字符属性 → 驼峰（如 fill-rule → fillRule）
 * - class → className
 */
function svgToJsx(rawSvg: string, sizeOverride?: { width?: string; height?: string }): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
  const svgEl = doc.querySelector('svg');
  if (!svgEl) return rawSvg;

  function serializeNode(node: Node): string {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent ?? '';
    }
    if (node.nodeType === Node.COMMENT_NODE) {
      return `{/*${(node as Comment).data}*/}`;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const el = node as Element;
    // 使用 localName 而非 tagName.toLowerCase()，以保留 SVG camelCase 元素名
    // 例如 linearGradient、radialGradient、clipPath、feGaussianBlur 等
    const tagName = el.localName;
    const attrs: string[] = [];

    for (let i = 0; i < el.attributes.length; i++) {
      const { name, value } = el.attributes[i];
      // 删除 xmlns:xxx 命名空间声明（xmlns 本身保留）
      if (/^xmlns:[a-zA-Z]/.test(name)) continue;
      const jsxName = SVG_ATTR_MAP[name] ?? name;
      // React JSX 的 style 必须是对象，将 CSS 字符串转换为 JSX 对象字面量
      if (name === 'style') {
        const styleObj = value
          .split(';')
          .map(s => s.trim())
          .filter(Boolean)
          .map(decl => {
            const colonIdx = decl.indexOf(':');
            const prop = decl.slice(0, colonIdx).trim();
            const val = decl.slice(colonIdx + 1).trim();
            const camelProp = prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            return `${camelProp}: '${val.replace(/'/g, "\\'")}'`;
          })
          .join(', ');
        attrs.push(`style={{${styleObj}}}`);
        continue;
      }
      attrs.push(`${jsxName}="${value.replace(/"/g, '&quot;')}"`);
    }

    const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
    const children = Array.from(el.childNodes).map(serializeNode).join('');

    if (!children) {
      return `<${tagName}${attrStr} />`;
    }
    return `<${tagName}${attrStr}>${children}</${tagName}>`;
  }

  // 沿用原始图标的 width/height 属性，保持替换前后尺寸一致
  if (sizeOverride?.width != null) {
    svgEl.setAttribute('width', sizeOverride.width);
  }
  if (sizeOverride?.height != null) {
    svgEl.setAttribute('height', sizeOverride.height);
  }

  // 确保根 svg 始终带有 height:auto，保证在容器内自适应高度
  const existingStyle = svgEl.getAttribute('style') ?? '';
  const styleWithoutHeight = existingStyle.replace(/height\s*:[^;]*(;|$)/g, '').replace(/;+$/, '').trim();
  svgEl.setAttribute('style', styleWithoutHeight ? `${styleWithoutHeight};height:auto` : 'height:auto');

  return serializeNode(svgEl);
}

/**
 * 将 rawSvg 字符串写入 params 聚焦的 SVG 对应的 JSX 源码位置。
 * 供上传文件和从图标库选取两条路径复用。
 */
/**
 * 在 source 中定位目标 SVG 的实际范围。
 * data-loc 在第一次替换后可能因源码长度变化而失效，
 * 此时以 hintStart 为中心向前搜索最近的 <svg，再向后匹配对应的 </svg>。
 */
/**
 * 在 source 中定位目标 SVG 的实际 [start, end) 范围。
 *
 * 安全原则：end 永远只通过深度计数求得，绝不信任 hintEnd。
 * 只要找不到完整的 <svg>...</svg> 结构，返回 null（调用方放弃替换）。
 *
 * @param hintStart  data-loc 或上次记录的起始位置，作为搜索锚点
 * @param hintEnd    仅用于限制向后搜索的窗口，不作为 end 输出
 */
function findActualSvgRange(
  source: string,
  hintStart: number,
  hintEnd: number,
  allowIconComponent = false,
): { start: number; end: number } | null {
  if (allowIconComponent) {
    // 仅替换路径允许 data-loc 指向三方图标组件（如 <Icon />）。
    const componentRange = findActualIconTagRange(source, hintStart);
    if (componentRange) {
      const componentSource = source.slice(componentRange.start, componentRange.end);
      if (/^<[A-Z][A-Za-z0-9.]*(?:\s|\/?>)/.test(componentSource)) {
        return componentRange;
      }
    }
  }

  // Step 1: 以 hintStart 为锚点，向前搜索最近的合法 <svg 开始标签。
  // 合法：<svg 后接空白、> 或 / (即不是 <svgFoo 之类的自定义标签)
  const isSvgTag = (pos: number) => /[\s>/]/.test(source[pos + 4] ?? '');

  let svgStart = -1;
  // 先尝试 hintStart 自身或紧邻（偏差 ≤ 10 字符）
  const nearIdx = source.indexOf('<svg', Math.max(0, hintStart - 2));
  if (nearIdx !== -1 && nearIdx <= hintStart + 10 && isSvgTag(nearIdx)) {
    svgStart = nearIdx;
  }
  // 找不到则向前扫描（最多回溯 500 字符）
  if (svgStart === -1) {
    for (let p = hintStart; p >= Math.max(0, hintStart - 500); p--) {
      if (source.startsWith('<svg', p) && isSvgTag(p)) { svgStart = p; break; }
    }
  }
  // 仍找不到，或锚点偏差过大（500 字符外），放弃——宁愿不替换
  if (svgStart === -1 || Math.abs(svgStart - hintStart) > 500) return null;

  // Step 2: 从 svgStart 开始深度计数，找到配对的 </svg>。
  // end 完全由此计算，不依赖 hintEnd。
  let depth = 0;
  let pos = svgStart;
  while (pos < source.length) {
    if (source.startsWith('<svg', pos) && isSvgTag(pos)) {
      depth++;
      pos += 4;
    } else if (source.startsWith('</svg>', pos)) {
      depth--;
      if (depth === 0) return { start: svgStart, end: pos + 6 };
      pos += 6;
    } else {
      pos++;
    }
  }
  // 未找到配对的 </svg>，放弃
  return null;
}

let _svgAppliedCallback: ((rawSvg: string) => void) | null = null;

/** SvgPreview 组件注册回调，替换成功后立即更新预览 */
export function registerSvgAppliedCallback(cb: ((rawSvg: string) => void) | null): void {
  _svgAppliedCallback = cb;
}

/**
 * 记录上一次替换后 SVG 在新源码中的精确位置。
 * syntheticParams.focusArea 在 render(editConfig) 调用后就固定不变，
 * 多次替换同一个 SVG 时 data-loc 提示会因源码长度变化而失效。
 * 通过 dataLocStart 区分「同一 SVG 的再次替换」和「切换到其他 SVG」。
 */
let _lastSvgState: {
  comId: string;
  jsxPath: string;
  dataLocStart: number; // 原始 data-loc.jsx.start，用于判断是否同一目标 SVG
  start: number;        // 上次替换后 SVG 在新源码中的实际起始位置
  end: number;          // 上次替换后 SVG 在新源码中的实际结束位置
} | null = null;

export function applyRawSvg(params: any, rawSvg: string, { context }: StyleContextProps): void {
  const ele = getFocusAreaEle(params)
  if (!ele) return

  let loc: any
  const locRaw = ele.dataset.loc
  try {
    loc = locRaw ? JSON.parse(locRaw) : undefined
  } catch (_) {
    loc = undefined
  }

  const jsxPath = loc?.files?.jsx
  const comId = params.id
  const jsxFile = jsxPath
    ? context.component?.params?.data?.files?.find(
        (file: { fileName: string; source: string }) => file.fileName === jsxPath
      )
    : undefined
  const source = jsxFile ? decodeURIComponent(jsxFile.source) : ''

  // 若本次目标与上次一致（同 comId + jsxPath + dataLocStart），
  // 且上次记录的位置处确实还是 <svg，则直接用精确记录的 range，
  // 避免 data-loc 因源码长度变化失效导致截断位置出错。
  let hintStart = loc?.jsx?.start
  let hintEnd = typeof loc?.jsx?.end === 'number' ? loc.jsx.end : hintStart
  if (
    typeof hintStart === 'number' &&
    _lastSvgState &&
    _lastSvgState.comId === comId &&
    _lastSvgState.jsxPath === jsxPath &&
    _lastSvgState.dataLocStart === loc.jsx?.start &&
    source.slice(_lastSvgState.start, _lastSvgState.start + 4) === '<svg'
  ) {
    hintStart = _lastSvgState.start;
    hintEnd = _lastSvgState.end;
  }

  const range = typeof hintStart === 'number' && hintStart >= 0
    ? findActualSvgRange(source, hintStart, hintEnd as number, true)
    : null
  const candidate = range ? source.slice(range.start, range.end) : ''
  const isSvg = candidate.startsWith('<svg') && candidate.trimEnd().endsWith('</svg>')
  const isIconComponent = /^<[A-Z][A-Za-z0-9.]*(?:\s|\/?>)/.test(candidate)
  const hasRepeatedLoc = !!locRaw && Array.from(getShadowDoc().querySelectorAll<HTMLElement>('[data-loc]'))
    .filter((item) => item.dataset.loc === locRaw)
    .length > 1

  // 原 SVG 替换时保持尺寸；组件图标没有可复用的 SVG 宽高属性。
  const sizeOverride: { width?: string; height?: string } = {};
  if (isSvg) {
    const widthMatch = candidate.match(/\bwidth="([^"]+)"/);
    const heightMatch = candidate.match(/\bheight="([^"]+)"/);
    if (widthMatch) sizeOverride.width = widthMatch[1];
    if (heightMatch) sizeOverride.height = heightMatch[1];
  }

  const jsxSvg = svgToJsx(rawSvg, sizeOverride)
  const label = getElementLabel(ele, 'SVG')
  const title = `修改 ${label} SVG`
  const actionId = randomUUID()

  // 保持 SVG 节点身份和平台注入的 data-* 定位属性，避免分支预览破坏后续编辑定位。
  const currentSvg = ele instanceof SVGElement ? ele : ele.querySelector('svg')
  const previousSvg = currentSvg?.cloneNode(true) as SVGElement | undefined
  const parser = new DOMParser()
  const nextSvg = parser.parseFromString(rawSvg, 'image/svg+xml').documentElement
  const applyPreview = (svg: SVGElement | undefined) => {
    if (!svg || !currentSvg) return
    const importedSvg = document.importNode(svg, true) as SVGElement
    const dataAttrs = Array.from(currentSvg.attributes)
      .filter((attr) => attr.name.startsWith('data-'))
      .map((attr) => [attr.name, attr.value] as const)
    Array.from(currentSvg.attributes).forEach((attr) => currentSvg.removeAttribute(attr.name))
    Array.from(importedSvg.attributes).forEach((attr) => currentSvg.setAttribute(attr.name, attr.value))
    dataAttrs.forEach(([name, value]) => currentSvg.setAttribute(name, value))
    currentSvg.replaceChildren(...Array.from(importedSvg.childNodes))
  }

  if (jsxPath && jsxFile && range && !hasRepeatedLoc && (isSvg || isIconComponent)) {
    const newSource = source.slice(0, range.start) + jsxSvg + source.slice(range.end)
    const nextSvgState = {
      comId,
      jsxPath,
      dataLocStart: loc?.jsx?.start,
      start: range.start,
      end: range.start + jsxSvg.length,
    }

    undoRedoManager.executeBranch({
      execute() {
        context.updateFile({ fileName: jsxPath, content: newSource, type: undefined, noUpdateFileSystem: true })
        _lastSvgState = nextSvgState
        applyPreview(nextSvg instanceof SVGElement ? nextSvg : undefined)
        _svgAppliedCallback?.(rawSvg)
        context.component?.actions.addUserAction({
          id: actionId,
          type: 'update-svg',
          title,
          refElement: ele,
        })
      },
      undo() {
        context.updateFile({ fileName: jsxPath, content: source, type: undefined, noUpdateFileSystem: true, updateSource: 'undo' })
        if (_lastSvgState === nextSvgState) _lastSvgState = null
        applyPreview(previousSvg)
        context.component?.actions.removeUserAction(actionId)
      },
    })
    return
  }

  undoRedoManager.executeBranch({
    aiRequest: buildElementSvgUpdateAiRequest({
      ele,
      svg: jsxSvg
    }),
    execute() {
      applyPreview(nextSvg instanceof SVGElement ? nextSvg : undefined)
      _svgAppliedCallback?.(rawSvg)
      context.component?.actions.addUserAction({
        id: actionId,
        type: 'update-svg',
        title,
        refElement: ele,
      })
    },
    undo() {
      applyPreview(previousSvg)
      context.component?.actions.removeUserAction(actionId)
    },
  })
}

/**
 * 递归移除元素及其所有后代上的 data-* 属性。
 * DOM 扫描到的 SVG 带有平台注入的 data-loc / data-zone-* 等属性，
 * 它们的值是含双引号的 JSON 字符串，经 svgToJsx 序列化后会破坏 JSX 属性语法。
 */
function stripDataAttrs(el: Element): void {
  Array.from(el.attributes)
    .filter(a => a.name.startsWith('data-'))
    .forEach(a => el.removeAttribute(a.name));
  Array.from(el.children).forEach(child => stripDataAttrs(child));
}

/**
 * 扫描 MyBricks 画布 Shadow DOM，收集所有带 data-source-icon 属性的 SVG 图标。
 * 与 AISvgEditEditor 中的同名函数逻辑一致，在组件库侧独立实现以避免跨包依赖。
 */
export function scanIconsFromDOM(): Array<{ name: string; svg: string }> {
  const shadowRoot = document.querySelector('#_mybricks-geo-webview_')?.shadowRoot;
  const scope: Document | ShadowRoot = shadowRoot ?? document;
  return Array.from(scope.querySelectorAll<SVGElement>('svg[data-source-icon]'))
    .map(node => {
      const name = node.getAttribute('data-source-icon') ?? '';
      // 克隆后清除所有 data-* 属性，避免平台属性污染目标 JSX
      const clone = node.cloneNode(true) as SVGElement;
      stripDataAttrs(clone);
      return { name, svg: clone.outerHTML };
    })
    .filter(icon => icon.name && icon.svg);
}

export function genSvgReplacer({ context }: StyleContextProps) {
  return {
    set(params: any) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.svg,image/svg+xml';
      input.onchange = async (e: Event) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        const rawSvg = await file.text();
        applyRawSvg(params, rawSvg, { context });
      };
      input.click();
    },
  };
}

/**
 * 从 hintStart 向后扫描，动态找到 JSX 自闭合标签（<Comp ... />）的实际结束位置。
 * 通过追踪花括号深度跳过 style={{ ... }} 等表达式，避免被其中的 /> 误判。
 * 同时支持 open+close 形式（<Comp>...</Comp>），但图标组件基本都是自闭合。
 */
function findActualIconTagRange(
  source: string,
  hintStart: number,
): { start: number; end: number } | null {
  // 找到实际的 < 起始位置（允许 hintStart 前后 ±5 字符的偏差）
  let start = hintStart;
  if (source[start] !== '<') {
    const near = source.lastIndexOf('<', hintStart);
    if (near === -1 || hintStart - near > 10) return null;
    start = near;
  }

  let pos = start + 1;
  let braceDepth = 0;

  while (pos < source.length) {
    const ch = source[pos];
    if (ch === '{') {
      braceDepth++;
    } else if (ch === '}') {
      braceDepth--;
    } else if (braceDepth === 0) {
      if (ch === '/' && source[pos + 1] === '>') {
        // 自闭合标签结束
        return { start, end: pos + 2 };
      }
      if (ch === '>' && source[pos - 1] !== '/') {
        // open tag，找对应的 </TagName>
        const tagMatch = source.slice(start).match(/^<([A-Za-z][A-Za-z0-9.]*)/);
        if (!tagMatch) return null;
        const closeTag = `</${tagMatch[1]}>`;
        const closeIdx = source.indexOf(closeTag, pos + 1);
        if (closeIdx !== -1) return { start, end: closeIdx + closeTag.length };
        return null;
      }
    }
    pos++;
  }
  return null;
}

/**
 * 将第三方图标组件（如 <NormalHistogramLine />）替换为上传的内联 SVG。
 * 与 applyRawSvg 的区别：不要求源码该位置是 <svg，而是任意 JSX 元素（<ComponentName ... />）。
 * 使用 findActualIconTagRange 动态确定标签范围，避免 patchIconSizeInTsx 改过源码后
 * data-loc.jsx.end 失效导致截断不完整的问题。
 */
export function applyIconWithSvg(params: any, rawSvg: string, { context }: StyleContextProps): void {
  const ele = getFocusAreaEle(params)
  if (!ele) return

  let loc: any
  const locRaw = ele.dataset.loc
  try {
    loc = locRaw ? JSON.parse(locRaw) : undefined
  } catch (_) {
    loc = undefined
  }

  const jsxPath = loc?.files?.jsx
  const jsxFile = jsxPath
    ? context.component?.params?.data?.files?.find(
        (file: { fileName: string; source: string }) => file.fileName === jsxPath
      )
    : undefined
  const source = jsxFile ? decodeURIComponent(jsxFile.source) : ''
  const hintStart = loc?.jsx?.start
  const range = typeof hintStart === 'number' && hintStart >= 0
    ? findActualIconTagRange(source, hintStart)
    : null
  const hasRepeatedLoc = !!locRaw && Array.from(getShadowDoc().querySelectorAll<HTMLElement>('[data-loc]'))
    .filter((item) => item.dataset.loc === locRaw)
    .length > 1
  const jsxSvg = svgToJsx(rawSvg, {})
  const label = getElementLabel(ele, '图标')
  const title = `修改 ${label} SVG`
  const actionId = randomUUID()

  // 分支编辑不会触发完整重渲染，直接替换画布中可见的 SVG 以提供即时反馈。
  const currentSvg = ele instanceof SVGElement ? ele : ele.querySelector('svg')
  const previousSvg = currentSvg?.cloneNode(true) as SVGElement | undefined
  const parser = new DOMParser()
  const nextSvg = parser.parseFromString(rawSvg, 'image/svg+xml').documentElement
  let displayedSvg = currentSvg
  const applyPreview = (svg: SVGElement | undefined) => {
    if (!svg || !displayedSvg?.parentNode) return
    const importedSvg = document.importNode(svg, true) as SVGElement
    displayedSvg.parentNode.replaceChild(importedSvg, displayedSvg)
    displayedSvg = importedSvg
  }

  if (jsxPath && jsxFile && range && !hasRepeatedLoc && source.slice(range.start, range.end).startsWith('<')) {
    const newSource = source.slice(0, range.start) + jsxSvg + source.slice(range.end)

    undoRedoManager.executeBranch({
      execute() {
        context.updateFile({ fileName: jsxPath, content: newSource, type: undefined, noUpdateFileSystem: true })
        applyPreview(nextSvg instanceof SVGElement ? nextSvg : undefined)
        _svgAppliedCallback?.(rawSvg)
        context.component?.actions.addUserAction({
          id: actionId,
          type: 'update-svg',
          title,
          refElement: ele,
        })
      },
      undo() {
        context.updateFile({ fileName: jsxPath, content: source, type: undefined, noUpdateFileSystem: true, updateSource: 'undo' })
        applyPreview(previousSvg)
        context.component?.actions.removeUserAction(actionId)
      },
    })
    return
  }

  undoRedoManager.executeBranch({
    aiRequest: buildElementSvgUpdateAiRequest({
      ele,
      svg: jsxSvg
    }),
    execute() {
      applyPreview(nextSvg instanceof SVGElement ? nextSvg : undefined)
      context.component?.actions.addUserAction({
        id: actionId,
        type: 'update-svg',
        title,
        refElement: ele,
      })
    },
    undo() {
      applyPreview(previousSvg)
      context.component?.actions.removeUserAction(actionId)
    },
  })
}

/** 触发文件选择框，用户上传 SVG 后替换第三方图标组件 */
export function genIconReplacer({ context }: StyleContextProps) {
  return {
    set(params: any) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.svg,image/svg+xml';
      input.onchange = async (e: Event) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        const rawSvg = await file.text();
        applyIconWithSvg(params, rawSvg, { context });
      };
      input.click();
    },
  };
}

function getFocusAreaEle(params: any): HTMLElement | null {
  return (params.focusArea?.ele ?? params.focusArea ?? null) as HTMLElement | null
}

function patchSvgOpenTagSize(svgSource: string, size: { width?: number; height?: number }): string | null {
  const openTagMatch = svgSource.match(/^<svg\b[^>]*>/)
  if (!openTagMatch) return null

  let openTag = openTagMatch[0]

  const replaceAttr = (tag: string, attr: 'width' | 'height', value?: number) => {
    if (value == null) return tag
    const attrRe = new RegExp(`\\s${attr}=(?:"[^"]*"|'[^']*'|\\{[^}]*\\})`)
    const existing = tag.match(attrRe)?.[0]
    if (!existing) {
      return tag.replace(/^<svg\b/, `<svg ${attr}="${value}"`)
    }
    const normalized = existing.includes('{')
      ? ` ${attr}={${value}}`
      : existing.includes("'")
        ? ` ${attr}='${value}'`
        : ` ${attr}="${value}"`
    return tag.replace(attrRe, normalized)
  }

  openTag = replaceAttr(openTag, 'width', size.width)
  openTag = replaceAttr(openTag, 'height', size.height)

  // 若显式设置了 height，需清除 style 中的 height: auto（内联 style 优先级高于属性，会覆盖 height 值）
  if (size.height != null) {
    openTag = openTag.replace(
      /(\bstyle=\{\{)([^}]*)(\}\})/,
      (_, prefix, inner, suffix) => {
        const cleaned = inner
          .replace(/,?\s*\bheight\s*:\s*['"]?auto['"]?\s*/g, '')
          .replace(/^\s*,\s*/, '')
          .replace(/,\s*$/, '')
          .trim();
        return cleaned ? `${prefix} ${cleaned} ${suffix}` : '';
      },
    );
  }

  // 宽高不等时需要 preserveAspectRatio="none" 才能真正拉伸变形，
  // 否则浏览器会按 viewBox 的比例等比缩放（默认 xMidYMid meet）。
  // 宽高相等时恢复默认（移除该属性）。
  if (size.width != null && size.height != null) {
    const parAttrRe = /\s+preserveAspectRatio=(?:"[^"]*"|'[^']*'|\{[^}]*\})/;
    const isSquare = size.width === size.height;
    if (isSquare) {
      // 相等时移除 preserveAspectRatio，交由浏览器默认等比处理
      openTag = openTag.replace(parAttrRe, '');
    } else {
      // 不等时强制设为 none，允许独立拉伸
      if (parAttrRe.test(openTag)) {
        openTag = openTag.replace(parAttrRe, ' preserveAspectRatio="none"');
      } else {
        openTag = openTag.replace(/^<svg\b/, '<svg preserveAspectRatio="none"');
      }
    }
  }

  return openTag + svgSource.slice(openTagMatch[0].length)
}

export function patchSvgSizeInTsx(params: any, size: { width?: number; height?: number }, { context }: StyleContextProps): void {
  const focusAreaEle = getFocusAreaEle(params)
  const loc = JSON.parse(focusAreaEle?.dataset?.loc ?? '{}')
  const jsxPath = loc.files?.jsx
  if (!jsxPath) return

  const comId = params.id
  const aiComParams = context.component?.params
  const jsxFile = aiComParams?.data?.files?.find(
    (f: { fileName: string; source: string }) => f.fileName === jsxPath
  )
  if (!jsxFile) return

  const source = decodeURIComponent(jsxFile.source)
  let hintStart: number = loc.jsx?.start
  let hintEnd: number = loc.jsx?.end

  if (
    _lastSvgState &&
    _lastSvgState.comId === comId &&
    _lastSvgState.jsxPath === jsxPath &&
    _lastSvgState.dataLocStart === loc.jsx?.start &&
    source.slice(_lastSvgState.start, _lastSvgState.start + 4) === '<svg'
  ) {
    hintStart = _lastSvgState.start
    hintEnd = _lastSvgState.end
  }

  const range = findActualSvgRange(source, hintStart, hintEnd)
  if (!range) return

  const candidate = source.slice(range.start, range.end)
  if (!candidate.startsWith('<svg') || !candidate.trimEnd().endsWith('</svg>')) return

  const patchedSvg = patchSvgOpenTagSize(candidate, size)
  if (!patchedSvg || patchedSvg === candidate) return

  const newSource = source.slice(0, range.start) + patchedSvg + source.slice(range.end)
  _lastSvgState = {
    comId,
    jsxPath,
    dataLocStart: loc.jsx?.start,
    start: range.start,
    end: range.start + patchedSvg.length,
  }

  undoRedoManager.execute({
    execute() {
      context.updateFile({ fileName: jsxPath, content: newSource, type: undefined })
      context.saveManualVersion([jsxPath])
    },
    undo() {
      context.updateFile({ fileName: jsxPath, content: source, type: undefined, updateSource: 'undo' })
      context.saveManualVersion([jsxPath])
    },
  })
}

export function genSvgResizer({ context }: StyleContextProps) {
  let style: Record<string, number> = {}

  return {
    type: '_resizer',
    value: {
      get() {},
      set(params: any, value: any, status: any) {
        const { state } = status
        const svgEle = getFocusAreaEle(params) as SVGElement | null

        if ((state === 'ing' || state === 'finish') && value) {
          style = value
        }
        if (state === 'ing') {
          if (svgEle) {
            if (style.width != null) svgEle.setAttribute('width', `${style.width}`)
            if (style.height != null) svgEle.setAttribute('height', `${style.height}`)
          }
        } else if (state === 'finish') {
          patchSvgSizeInTsx(params, {
            width: style.width,
            height: style.height,
          }, { context })
        }
      },
    },
  }
}

/** 清除 style object inner 字符串两端多余的逗号和空白 */
function cleanStyleInner(inner: string): string {
  return inner.replace(/^\s*,\s*/, '').replace(/,\s*$/, '').trim();
}

/** 在已有 style object inner 中追加一个属性（如果未存在）或替换（如果已存在） */
function setStyleProp(inner: string, key: string, value: string | number): string {
  const keyRe = new RegExp(`\\b${key}\\s*:\\s*[^,}]+`);
  if (keyRe.test(inner)) {
    return inner.replace(keyRe, `${key}: ${value}`);
  }
  const cleaned = cleanStyleInner(inner);
  return cleaned ? `${cleaned}, ${key}: ${value}` : `${key}: ${value}`;
}

/**
 * 将 style prop 中的尺寸 patch 到三方图标组件的 JSX 片段中。
 * 适用于 <PlusOutlined />、<NormalHistogramLine /> 等场景。
 * 三方图标组件统一使用 fontSize 控制大小，不使用 width/height。
 * 若源码中存在 width/height（如 AI 生成的代码），自动清除并转为 fontSize（取 width 值）。
 */
function patchStylePropInJsxSnippet(
  snippet: string,
  size: { width: number; height: number },
): string {
  const fontSize = size.width;

  const styleIdx = snippet.indexOf('style={{');
  if (styleIdx !== -1) {
    const innerStart = styleIdx + 'style={{'.length;
    const innerEnd = snippet.indexOf('}}', innerStart);
    if (innerEnd !== -1) {
      let inner = snippet.slice(innerStart, innerEnd);

      // 清除 width / height（不论 AI 写了什么），统一改用 fontSize
      inner = inner.replace(/,?\s*\bwidth\s*:\s*[^,}]+/g, '');
      inner = inner.replace(/,?\s*\bheight\s*:\s*[^,}]+/g, '');
      inner = cleanStyleInner(inner);
      inner = setStyleProp(inner, 'fontSize', fontSize);

      return snippet.slice(0, styleIdx) + 'style={{ ' + inner + ' }}' + snippet.slice(innerEnd + 2);
    }
  }

  // 没有 style prop，插入新的
  const selfClose = snippet.lastIndexOf('/>');
  if (selfClose !== -1) {
    return snippet.slice(0, selfClose).trimEnd() + ` style={{ fontSize: ${fontSize} }} />`;
  }
  const firstClose = snippet.indexOf('>');
  if (firstClose !== -1) {
    return snippet.slice(0, firstClose) + ` style={{ fontSize: ${fontSize} }}` + snippet.slice(firstClose);
  }
  return snippet;
}

/**
 * 从三方图标组件对应的 JSX 源码片段中读取当前显式设置的尺寸。
 * 优先读 style.fontSize；若 AI 生成了旧式 style.width/height 则作为 fallback 兼容读取。
 * 找不到显式尺寸时返回 { w: 0, h: 0 }，调用方可回退到 DOM 测量。
 */
export function readIconSizeFromJsx(params: any, { context }: StyleContextProps): { w: number; h: number } {
  const focusAreaEle = getFocusAreaEle(params);
  const loc = JSON.parse(focusAreaEle?.dataset?.loc ?? '{}');
  const jsxPath = loc.files?.jsx;
  if (!jsxPath) return { w: 0, h: 0 };

  const aiComParams = context.component?.params;
  const jsxFile = aiComParams?.data?.files?.find(
    (f: { fileName: string; source: string }) => f.fileName === jsxPath,
  );
  if (!jsxFile) return { w: 0, h: 0 };

  const source = decodeURIComponent(jsxFile.source);
  const start: number = loc.jsx?.start;
  const end: number = loc.jsx?.end;
  if (start == null || end == null || start < 0 || end > source.length) return { w: 0, h: 0 };

  const snippet = source.slice(start, end);

  // fontSize 优先（antd 等方形图标）
  const fontSizeMatch = snippet.match(/\bfontSize\s*:\s*(\d+(?:\.\d+)?)/);
  if (fontSizeMatch) {
    const size = parseFloat(fontSizeMatch[1]);
    if (size > 0) return { w: size, h: size };
  }

  // 非方形：读 width / height
  const widthMatch = snippet.match(/\bwidth\s*:\s*(\d+(?:\.\d+)?)/);
  const heightMatch = snippet.match(/\bheight\s*:\s*(\d+(?:\.\d+)?)/);
  const w = widthMatch ? parseFloat(widthMatch[1]) : 0;
  const h = heightMatch ? parseFloat(heightMatch[1]) : 0;
  if (w > 0 && h > 0) return { w, h };
  if (w > 0) return { w, h: w };
  if (h > 0) return { w: h, h };

  return { w: 0, h: 0 };
}

export function patchIconSizeInTsx(params: any, size: { width: number; height: number }, { context }: StyleContextProps): void {
  const focusAreaEle = getFocusAreaEle(params);
  const loc = JSON.parse(focusAreaEle?.dataset?.loc ?? '{}');
  const jsxPath = loc.files?.jsx;
  if (!jsxPath) return;

  const aiComParams = context.component?.params;
  const jsxFile = aiComParams?.data?.files?.find(
    (f: { fileName: string; source: string }) => f.fileName === jsxPath,
  );
  if (!jsxFile) return;

  const source = decodeURIComponent(jsxFile.source);
  const hintStart: number = loc.jsx?.start;
  if (hintStart == null || hintStart < 0) return;

  // 动态扫描标签实际范围，避免前一次 patch 后 loc.jsx.end 失效
  const range = findActualIconTagRange(source, hintStart);
  if (!range) return;

  const { start, end } = range;
  const snippet = source.slice(start, end);
  if (!snippet.startsWith('<')) return;

  const newSnippet = patchStylePropInJsxSnippet(snippet, size);
  if (newSnippet === snippet) return;

  const newSource = source.slice(0, start) + newSnippet + source.slice(end);

  undoRedoManager.execute({
    execute() {
      context.updateFile({ fileName: jsxPath, content: newSource, type: undefined });
      context.saveManualVersion([jsxPath]);
    },
    undo() {
      context.updateFile({ fileName: jsxPath, content: source, type: undefined, updateSource: 'undo' });
      context.saveManualVersion([jsxPath]);
    },
  });
}

/**
 * 将任意聚焦元素替换为上传的图片（<img>）或 SVG 内联图标，通过 AI 完成替换。
 * SVG 分支：读取文件内容后交给 AI 生成替换代码。
 * 图片分支：先上传获取 URL，再交给 AI 生成替换代码。
 */
export function genElementReplacer() {
  return {
    set(params: any) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*,.svg,image/svg+xml';
      input.onchange = async (e: Event) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;

        const plugins = globalContext.plugins as any;
        const isSvg =
          file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');

        if (isSvg) {
          const rawSvg = await file.text();
          plugins?.showAIDialog?.();
          plugins?.aiService?.request({
            message: `将当前聚焦的元素替换为 svg 图标，SVG 内容如下：\n${rawSvg}`,
            mentionFocus: true,
            attachments: [],
          });
          return;
        }

        // 图片路径：先上传获取 URL，再让 AI 替换
        const uploadFn = params.env?.uploadFile;
        let url: string;
        if (typeof uploadFn === 'function') {
          const res = await uploadFn([file]);
          url = res?.url ?? '';
        } else {
          url = await new Promise<string>(resolve => {
            const fr = new FileReader();
            fr.readAsDataURL(file);
            fr.onload = ev =>
              resolve((ev.currentTarget as FileReader).result as string);
          });
        }

        if (!url) return;

        plugins?.showAIDialog?.();
        plugins?.aiService?.request({
          message: `将当前聚焦的元素替换为 img 标签，图片地址：${url}`,
          mentionFocus: true,
          attachments: [{ url }],
        });
      };
      input.click();
    },
  };
}
