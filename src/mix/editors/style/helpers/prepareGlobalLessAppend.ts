import { find, generate, ident, parse, tokenize, tokenTypes } from 'css-tree';
import { safeParseJson } from '../../../../helpers/normal';
import type { DomLoc } from '../../../../helpers/dom';
import { isStateStyleSelector } from './stateStyleSelector';
import { stringifyLess, tryParseLess } from '../../../utils/transform/less';
import {
  parseGlobalSelector,
  type GlobalLessRule,
  type LessFile,
  type LessObject,
  type ParsedSelector,
} from './findUniqueGlobalLessRule';

/** 例：两段同名 .card 会被 Less 对象合并，.mixin() 调用也可能丢失。新增前核对原规则仍可完整写回。 */
function lessTokens(source: string): string[] {
  const tokens: string[] = [];
  tokenize(source, (type, start, end) => {
    if (type !== tokenTypes.WhiteSpace && type !== tokenTypes.Comment && type !== tokenTypes.Semicolon) {
      tokens.push(source.slice(start, end));
    }
  });
  return tokens;
}

/**
 * 例：.card 已在 @media、逗号列表或 :hover 中使用 .suffix。旧规则没命中时不追加常规态。
 * 遍历源码 key（含原始 :global 包装），.other 中的 .suffix 和 .card 中的 .suffixIcon 均不拦截。
 */
function getGlobalAppendConflict(
  cssObj: LessObject,
  scopeName: string,
  targetClass: string,
  relative: string,
  isModule: boolean,
  existingStyle?: LessObject,
): string | undefined {
  // .btn 本来是 css.btn；再写 :global(.btn > .suffix) 会改变编译器导出的 btn 类名。
  const classNames = (selector: string) => lessTokens(selector)
    .filter((_, i, tokens) => tokens[i - 1] === '.')
    .map(name => ident.decode(name));
  const globalNames = classNames(relative);

  function visit(container: LessObject, parents: string[]): string | undefined {
    for (const [key, value] of Object.entries(container)) {
      // 再次编辑推导出的 span.suffix 时，只排除它自己的声明块；其他同名候选仍会拦住写入。
      if (!value || typeof value !== 'object' || value === existingStyle) continue;
      // @media 不提供选择器；保留里面的 .card 或 :global 地址。
      const selectors = key.startsWith('@') ? parents : [...parents, key];
      const path = selectors.join(' ');
      if (!isModule || path.includes(':global')) {
        const classes = classNames(path);
        const inScope = classes.includes(scopeName) || path.startsWith(':global') || (!isModule && !parents.length);
        if (inScope && (classes.includes(targetClass) || path.includes('@{'))) return 'existing-rule-unresolved';
      }
      if (isModule && !parents.includes(':global') && classNames(key).some(name => globalNames.includes(name))) {
        // 在 .local :global(.btn) 中，css-tree 把 global 参数保留为 Raw，只检查外面的 .local。
        if (!key.includes(':global(')) return 'local-class-conflict';
        try {
          const list = parse(key, { context: 'selectorList' });
          if (find(list, node => node.type === 'ClassSelector' && globalNames.includes(ident.decode(node.name)))) {
            return 'local-class-conflict';
          }
        } catch {
          return 'existing-rule-unresolved';
        }
      }
      const conflict = visit(value, selectors);
      if (conflict) return conflict;
    }
  }
  return visit(cssObj, []);
}

/**
 * 例：.card .wrapper > .suffix:hover → .wrapper > .suffix:hover。
 * 同时生成 :scope .wrapper > .suffix 供 DOM 核对；鼠标移开时也能编辑 :hover。
 */
function relativeGlobalSelector(
  requested: ParsedSelector,
  scopeName: string,
  runtimeScopeClass: string,
): { selector: string; domSelector: string } | undefined {
  const groups = requested.groups;
  const first = groups[0].conditions;
  const firstClass = first.length === 1 && first[0].type === 'ClassSelector' ? ident.decode(first[0].name) : '';
  const includesScope = firstClass === scopeName || firstClass === runtimeScopeClass;
  const relative = includesScope || !first.length ? groups.slice(1) : groups;
  if (!relative.length) return;

  let address = '';
  let domSelector = ':scope';
  for (const group of relative) {
    const relation = group.relationToLeft || ' ';
    if (relation !== ' ' && relation !== '>') return;
    const separator = relation === '>' ? ' > ' : ' ';
    address += separator;
    domSelector += separator;
    if (!group.conditions.some(node => node.type === 'ClassSelector' || node.type === 'TypeSelector')) return;
    for (const node of group.conditions) {
      const part = generate(node);
      if (node.type === 'ClassSelector' && ident.decode(node.name).includes('__module__less--')) return;
      if (node.type === 'ClassSelector' || (node.type === 'TypeSelector' && !node.name.includes('|'))) domSelector += part;
      else if (group !== relative[relative.length - 1] || node.children || !isStateStyleSelector(part)) return;
      address += part;
    }
  }
  return { selector: address.trim(), domSelector };
}

/**
 * 从选中元素向上找业务块。例如 index__module__less--card 下的 span，
 * 返回 index.module.less、源码块名 card 和对应的祖先元素，供后续核对 .card 内的选择器。
 */
function findGlobalAppendScope(
  files: LessFile[],
  ele: Element,
): {
  element: Element;
  scopeName: string;
  modulePrefix: string;
  path: string;
  previous: string;
  cssObj: LessObject;
} | { reason: string } {
  // pages/A_b/index.module.less → pages_A_b_index__module__less--。从真实文件名正向比较，保留目录中的下划线。
  const modules = files.filter(file => file.fileName.endsWith('.module.less')).map(file => ({
    file,
    prefix: file.fileName.replace(/\./g, '__').replace(/\//g, '_') + '--',
  }));
  let declaredPath = safeParseJson<DomLoc>(ele.getAttribute('data-loc'))?.files?.less;
  for (let scope = ele.parentElement; scope; scope = scope.parentElement) {
    const loc = safeParseJson<DomLoc>(scope.getAttribute('data-loc'));
    if (declaredPath && loc?.files?.less && declaredPath !== loc.files.less) return { reason: 'different-file' };
    declaredPath ||= loc?.files?.less;
    const classes = Array.from(scope.classList);
    const owners = modules.filter(({ prefix }) => classes.some(name => name.startsWith(prefix)));
    if (owners.length > 1 && !declaredPath) return { reason: 'ambiguous-file' };
    const owner = declaredPath ? owners.find(({ file }) => file.fileName === declaredPath) : owners[0];
    if (owners.length && !owner) return { reason: 'different-file' };
    // 普通 .less 通过同一祖先的源码文件与 JSX 类名定位；Ant 自身的 wrapper 不能充当业务块。
    const zoneSelectors = safeParseJson<string[]>(scope.getAttribute('data-zone-selector'));
    const names = owner
      ? classes.filter(name => name.startsWith(owner.prefix)).map(name => name.slice(owner.prefix.length))
      : classes.filter(name => loc?.cn?.includes(name) ||
        zoneSelectors?.includes('.' + ident.encode(name)));
    if (!names.length) continue;
    const file = owner?.file ?? files.find(item => item.fileName === declaredPath);
    if (!file || !file.fileName.endsWith('.less')) return { reason: 'unknown-file' };
    if (!owner && file.fileName.endsWith('.module.less')) return { reason: 'unconfirmed-local-class' };
    const previous = decodeURIComponent(file.source);
    const cssObj = tryParseLess(previous);
    if (!cssObj) return { reason: 'invalid-less' };
    const scopes = names.filter(name => typeof cssObj['.' + ident.encode(name)] === 'object');
    if (scopes.length !== 1) return { reason: 'no-unique-scope' };
    return {
      element: scope,
      scopeName: scopes[0],
      modulePrefix: owner?.prefix ?? '',
      path: file.fileName,
      previous,
      cssObj,
    };
  }
  return { reason: 'no-source-scope' };
}

/**
 * 例：选中 <div class="index__module__less--card"><span class="suffix"/></div> 的 span。
 * 在 index.module.less 的 .card 找到 :global 时返回它和 '.suffix'，否则返回 .card 和 ':global(.suffix)'。
 * 只描述待新增的位置。写声明和登记历史均由 styleProxy 完成。
 */
export function resolveGlobalAppendTarget(
  files: LessFile[],
  rawSelector: string,
  ele: Element,
): { rule: GlobalLessRule; exists: boolean } | { reason: string } {
  const requested = parseGlobalSelector(rawSelector);
  if (!requested) return { reason: 'no-global-class' };
  const subject = requested.groups[requested.groups.length - 1].conditions;
  const targetClass = subject.find(node => node.type === 'ClassSelector');
  // 面板给 .existingAmountInput span，选中 <span class="ant-input-suffix">：
  // 末段补成 span.ant-input-suffix。同级的 span.ant-input-prefix 不会被这条规则选中。
  const tagOnly = requested.groups.length > 1 && subject.length === 1 &&
    subject[0].type === 'TypeSelector' && subject[0].name === ele.localName;
  const inferredClass = tagOnly && ele.classList.length === 1 ? ele.classList[0] : undefined;
  const targetName = targetClass ? ident.decode(targetClass.name) : inferredClass;
  if (!targetName || inferredClass?.includes('__module__less--')) return { reason: 'no-global-class' };

  const scope = findGlobalAppendScope(files, ele);
  if ('reason' in scope) return scope;
  const { element, scopeName, modulePrefix, path, previous, cssObj } = scope;
  const scopeKey = '.' + ident.encode(scopeName);
  const relative = relativeGlobalSelector(requested, scopeName, modulePrefix + scopeName);
  if (!relative) return { reason: 'unconfirmed-relative-selector' };
  if (inferredClass) {
    const qualifier = '.' + ident.encode(inferredClass);
    relative.selector += qualifier;
    relative.domSelector += qualifier;
  }

  const block = cssObj[scopeKey];
  const container = block[':global'] ?? block;
  const key = block[':global'] ? relative.selector : `:global(${relative.selector})`;
  const existingStyle = container[key];
  if (existingStyle && !inferredClass) return { reason: 'existing-rule-unresolved' };
  const conflict = getGlobalAppendConflict(
    cssObj,
    scopeName,
    targetName,
    relative.selector,
    !!modulePrefix,
    existingStyle,
  );
  if (conflict) return { reason: conflict };
  if (!Array.from(element.querySelectorAll(relative.domSelector)).includes(ele)) return { reason: 'dom-mismatch' };
  if (JSON.stringify(lessTokens(previous)) !== JSON.stringify(lessTokens(stringifyLess(cssObj)))) {
    return { reason: 'lossy-less-write' };
  }
  return {
    exists: !!existingStyle,
    rule: {
      path,
      previous,
      cssObj,
      selector: block[':global'] ? `${scopeKey} :global ${key}` : `${scopeKey} ${key}`,
      nestedCandidate: { container, key, selector: `${scopeKey} ${relative.selector}`, score: 4 },
    },
  };
}

/**
 * 例：.card 缺少 .suffix，输入 { color: 'unset', margin: null }，返回新增位置和 writes={ color: 'unset' }。
 * 若 .input span 补全后找到了已有 span.suffix，纯删除也返回该位置；目标缺失且只有删除时返回 undefined。
 */
export function prepareGlobalLessAppend(
  files: LessFile[],
  rawSelector: string,
  ele: Element,
  value: LessObject,
): { rule: GlobalLessRule; writes: LessObject } | undefined {
  const target = resolveGlobalAppendTarget(files, rawSelector, ele);
  if ('reason' in target) return;

  const writes = Object.fromEntries(Object.entries(value).filter(([, next]) => next != null && next !== ''));
  if (!target.exists && !Object.keys(writes).length) return;
  return { rule: target.rule, writes };
}
