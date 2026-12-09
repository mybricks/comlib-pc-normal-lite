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

/**
 * 把 Less 文本拆成可比较的片段。例如 .card { color: red; } 返回 [".", "card", "{", "color", ":", "red", "}"]。
 * 忽略空白、注释和分号。追加前比较原文和重新生成的片段；若两段 .card 被合并，这两份片段就会不同。
 */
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
 * 检查准备追加的选择器是否会与文件中的规则冲突，返回第一个原因；通过检查时返回 undefined。
 * 例如要在 .card 内新增 :global(.suffix)，但 @media 中已有 .card { :global(.suffix) {...} }，返回 existing-rule-unresolved。
 * 若准备新增 :global(.btn > .suffix)，而 .btn 已是该模块的本地类，则返回 local-class-conflict。
 */
function getGlobalAppendConflict(
  cssObj: LessObject,
  scopeName: string,
  targetClass: string,
  relative: string,
  isModule: boolean,
  existingStyle?: LessObject,
): string | undefined {
  // 从选择器取出完整类名。例如 .btn > .suffixIcon 返回 ["btn", "suffixIcon"]，与目标 suffix 比较时不会误判。
  const classNames = (selector: string) => lessTokens(selector)
    .filter((_, i, tokens) => tokens[i - 1] === '.')
    .map(name => ident.decode(name));
  const globalNames = classNames(relative);

  // 沿 Less 对象递归并保留父选择器。例如进入 .card 下的 @media 后，:global(.suffix) 仍属于 .card。
  // 命中冲突就把原因返回给上一层；遍历完这个块仍无冲突则返回 undefined。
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
 * 把面板地址换算成业务块内的相对地址。例：scopeName 为 card，面板给 .card .wrapper > .suffix:hover。
 * 返回 selector = ".wrapper > .suffix:hover" 写进 Less，domSelector = ":scope .wrapper > .suffix" 核对元素层级。
 * DOM 核对时省去 :hover，鼠标移开也能编辑该状态；若路径含 + 等未支持的关系则返回 undefined。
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
 * 从选中的元素沿 DOM 祖先查找所属 Less 文件和业务块。祖先是 index__module__less--card 时，优先取顶层 .card。
 * 嵌套例：选中 .innerScope 下的 span，内层 div 标记了同一文件及路径 ".nestedScope .innerScope"。
 * 源码和 DOM 都对上后，element 指向内层 div，scopeNames 为 ["nestedScope", "innerScope"]，
 * block 指向 cssObj[".nestedScope"][".innerScope"]；后续直接在这个块内选追加位置。
 */
function findGlobalAppendScope(
  files: LessFile[],
  ele: Element,
): {
  element: Element;
  scopeNames: string[];
  block: LessObject;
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
    // 例如祖先的本地类名为 card 和 active，Less 顶层只有 .card { padding: 8px; }，则 scopeNames = ["card"]。
    // 若顶层还定义了 .active { color: red; }，两个块都能对应这个元素，返回 no-unique-scope。
    const scopeNames = names.filter(name => typeof cssObj['.' + ident.encode(name)] === 'object');
    if (scopeNames.length > 1) return { reason: 'no-unique-scope' };
    let block: LessObject;
    if (scopeNames.length === 1) {
      block = cssObj['.' + ident.encode(scopeNames[0])];
    } else {
      // 例：.nestedScope { .innerScope { padding: 12px; } }。innerScope 在顶层零命中，进入这里。
      // 内层 div 的 data-loc 须指向当前 Less 文件，data-zone-selector 须给出唯一地址，如 [".nestedScope .innerScope"]。
      if (loc?.files?.less !== file.fileName || zoneSelectors?.length !== 1) return { reason: 'no-unique-scope' };
      const keys = zoneSelectors[0].trim().split(/\s+/);
      block = cssObj;
      // 两轮依次取 cssObj[".nestedScope"] 和它的 [".innerScope"]。最后 block 指向含 padding 的内层块，
      // scopeNames = ["nestedScope", "innerScope"]。若标记写成 ".nestedScope > .innerScope"，其中的 > 不是类名键，会停止。
      for (const key of keys) {
        const name = ident.decode(key.slice(1));
        if (key !== '.' + ident.encode(name) || typeof block[key] !== 'object') return { reason: 'no-unique-scope' };
        scopeNames.push(name);
        block = block[key];
      }
      // 嵌套地址至少要有两层，末段要对应当前 div。例如 div 的本地类为 innerScope，标记却以 .other 结尾，就停止。
      if (keys.length < 2 || !names.includes(scopeNames[scopeNames.length - 1])) return { reason: 'no-unique-scope' };
      // 在 index.module.less 中，上例对应 ".index__module__less--nestedScope .index__module__less--innerScope"。
      // 若这个 div 实际只在 .otherScope 下，matches 返回 false，避免把样式写进 .nestedScope 的同名块。
      const runtimePath = scopeNames.map(name => '.' + ident.encode((owner?.prefix ?? '') + name)).join(' ');
      if (!scope.matches(runtimePath)) return { reason: 'dom-mismatch' };
    }
    return {
      element: scope,
      scopeNames,
      block,
      modulePrefix: owner?.prefix ?? '',
      path: file.fileName,
      previous,
      cssObj,
    };
  }
  return { reason: 'no-source-scope' };
}

/**
 * 组合业务块和相对选择器，返回写入器要用的 container、key 及该规则是否已存在；定位失败时返回 reason。
 * 例：在 .card 内编辑 .suffix。若源码是 .card { :global { ... } }，container 是 :global 块，key 是 ".suffix"；
 * 若源码是 .card { padding: 12px; }，container 是 .card 块，key 是 ":global(.suffix)"，exists 为 false。
 * 此处只定位；声明修改和文件提交由 styleProxy 执行。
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
  const { element, scopeNames, block, modulePrefix, path, previous, cssObj } = scope;
  const scopeName = scopeNames[scopeNames.length - 1];
  const scopeSelector = scopeNames.map(name => '.' + ident.encode(name)).join(' ');
  const relative = relativeGlobalSelector(requested, scopeName, modulePrefix + scopeName);
  if (!relative) return { reason: 'unconfirmed-relative-selector' };
  if (inferredClass) {
    const qualifier = '.' + ident.encode(inferredClass);
    relative.selector += qualifier;
    relative.domSelector += qualifier;
  }

  const container = block[':global'] ?? block;
  const key = block[':global'] ? relative.selector : `:global(${relative.selector})`;
  const existingStyle = container[key];
  if (existingStyle && !inferredClass) return { reason: 'existing-rule-unresolved' };
  const conflict = getGlobalAppendConflict(
    cssObj,
    // .outer .inner 内的新增也要检查 .outer 中已有的条件规则。
    scopeNames[0],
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
      selector: block[':global'] ? `${scopeSelector} :global ${key}` : `${scopeSelector} ${key}`,
      nestedCandidate: { container, key, selector: `${scopeSelector} ${relative.selector}`, score: 4 },
    },
  };
}

/**
 * 为 styleProxy 准备写入位置和声明。例：.card 缺少 .suffix，面板给 { color: "unset", margin: null }，
 * 返回 { rule, writes: { color: "unset" } }。若只有 margin: null，缺失的规则无需创建，返回 undefined；
 * 若 .input span 补全为 span.suffix 后定位到已有规则，则返回该位置和空的 writes，供调用方执行删除。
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
