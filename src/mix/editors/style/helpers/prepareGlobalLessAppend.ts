import { getLessModulePrefix } from '../../../../utils/ai-code/css';
import { find, generate, ident, parse, tokenize, tokenTypes } from 'css-tree';
import { safeParseJson } from '../../../../helpers/normal';
import type { DomLoc } from '../../../../helpers/dom';
import { isStateStyleSelector } from './stateStyleSelector';
import { stringifyLess, tryParseLess } from '../../../utils/transform/less';
import {
  parseGlobalSelector,
  splitSharedGlobalRule,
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

function mayTargetClass(
  selector: string,
  classes: string[],
  targetClass: string,
): boolean {
  // .@{name} 可能展开为 .title，即使类名列表里没有 title，也要先拦住追加。
  if (selector.includes('@{')) return true;

  // .card .icon 不包含 .title，可以直接排除冲突。
  // 下面的选择器包含目标类，还要判断它给哪个元素设置样式。
  // selector = '.dataTable :global(.ant-table-thead > tr > th)'
  // classes = ['dataTable', 'ant-table-thead']
  // targetClass = 'ant-table-thead'
  if (!classes.includes(targetClass)) return false;

  // 去掉 :global 包装后，groups 依次对应 .dataTable、.ant-table-thead、tr、th。
  // 解析失败时无法排除冲突，返回 true，避免重复追加规则。
  const groups = parseGlobalSelector(selector)?.groups;
  if (!groups) return true;

  // 四组的 relationToLeft 依次为 undefined、' '、'>'、'>'，表示首组、后代、子元素、子元素。
  // 遇到 .title + span 这样的兄弟关系，不能按祖先关系判断，返回 true。
  for (const { relationToLeft, conditions } of groups) {
    if (relationToLeft && ![' ', '>'].includes(relationToLeft)) {
      return true;
    }

    // 前两组是类名（ClassSelector），tr 和 th 是标签名（TypeSelector），都可以继续判断。
    // 如果 conditions 里还有 :hover 这样的伪类，则返回 true，按可能冲突处理。
    for (const node of conditions) {
      if (!['ClassSelector', 'TypeSelector'].includes(node.type)) {
        return true;
      }
    }
  }

  // 最后一组是 th，样式只作用于单元格。.ant-table-thead 只限定祖先，返回 false，允许给表头追加规则。
  // 如果最后一组是 thead.ant-table-thead，就包含目标类，返回 true，避免重复追加。
  const subject = groups[groups.length - 1];
  return subject.conditions.some(node =>
    node.type === 'ClassSelector' && ident.decode(node.name) === targetClass
  );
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
        if (inScope && mayTargetClass(path, classes, targetClass)) {
          return 'existing-rule-unresolved';
        }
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
 * 从 Less 源码取块。例如 .AA .BB { .DD {...} } 对应 cssObj[".AA .BB"][".DD"]。
 * DOM 标记 .AA .BB .layout .DD 多出的布局层可以跳过。优先完整路径，否则只接受一个候选块。
 */
function findNestedScopeBlock(
  cssObj: LessObject,
  markedKeys: string[],
) {
  const leafKey = markedKeys[markedKeys.length - 1];
  const candidates: { keys: string[]; block: LessObject }[] = [];

  // 每次进入一个真实的 Less 块；一个 key 如 ".AA .BB" 可以消耗标记路径中的两段。
  function visit(
    container: LessObject,
    parentKeys: string[],
    fromIndex: number,
  ) {
    for (const [selector, block] of Object.entries(container)) {
      if (!block || typeof block !== 'object') continue;
      const keys = selector.trim().split(/\s+/);
      let index = fromIndex - 1;
      for (const key of keys) {
        index = markedKeys.indexOf(key, index + 1);
        if (index === -1) break;
      }
      // markedKeys 只含单类键；:global、@media、逗号和状态规则在这里连同子树一起跳过。
      if (index === -1) continue;
      const sourceKeys = parentKeys.concat(keys);
      if (keys[keys.length - 1] === leafKey) candidates.push({ keys: sourceKeys, block });
      if (index + 1 < markedKeys.length) visit(block, sourceKeys, index + 1);
    }
  }

  visit(cssObj, [], 0);
  // 类名已经逐段对齐；长度也相同即完整匹配。两种 Less 写法指向不同块时仍须区分歧义。
  const exact = candidates.filter(candidate => candidate.keys.length === markedKeys.length);
  const matches = exact.length ? exact : candidates;
  if (matches.length === 1) return matches[0];
}

/**
 * 从选中的元素沿 DOM 祖先查找所属 Less 文件和业务块。祖先是 index__module__less--card 时，优先取顶层 .card。
 * 嵌套例：选中 .innerScope 下的 span，内层 div 标记了同一文件及路径 ".nestedScope .innerScope"。
 * 源码和 DOM 都对上后，element 指向内层 div，scopeNames 为 ["nestedScope", "innerScope"]，
 * block 指向 cssObj[".nestedScope"][".innerScope"]；后续直接在这个块内选追加位置。
 */
export function findGlobalAppendScope(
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
  mergedScope?: { key: string; branches: string[] };
} | { reason: string } {
  // pages/A_b/index.module.less → pages_A_b_index__module__less--。从真实文件名正向比较，保留目录中的下划线。
  const moduleFiles = files.filter(file => file.fileName.endsWith('.module.less'));
  const modules = moduleFiles.map(file => ({ file, prefix: getLessModulePrefix(file.fileName) + '--' }));
  const legacyModules = moduleFiles.map(file => ({
    file, prefix: file.fileName.replace(/\./g, '__').replace(/\//g, '_') + '--',
  }));
  let declaredPath = safeParseJson<DomLoc>(ele.getAttribute('data-loc'))?.files?.less;
  for (let scope = ele.parentElement; scope; scope = scope.parentElement) {
    const loc = safeParseJson<DomLoc>(scope.getAttribute('data-loc'));
    if (declaredPath && loc?.files?.less && declaredPath !== loc.files.less) return { reason: 'different-file' };
    declaredPath ||= loc?.files?.less;
    const classes = Array.from(scope.classList);
    const owners = [...new Set(classes.flatMap(name => {
      const current = modules.filter(({ prefix }) => name.startsWith(prefix));
      const legacy = legacyModules.filter(({ prefix }) => name.startsWith(prefix));
      if (declaredPath) return [...current, ...legacy];
      return current.length ? current : legacy;
    }))];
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
    let block: LessObject | undefined;
    let mergedScope: { key: string; branches: string[] } | undefined;
    if (scopeNames.length === 1) {
      block = cssObj['.' + ident.encode(scopeNames[0])];
    } else {
      // 没有独立 .singleSelect 时, 业务类可能在 .singleSelect, .multiSelect 中；只接受唯一、每个分支都是单类的合并规则
      const candidates: { name: string; key: string; branches: string[] }[] = [];
      for (const key of Object.keys(cssObj)) {
        if (!key.includes(',') || typeof cssObj[key] !== 'object') continue;
        try {
          const selectors = parse(key, { context: 'selectorList' }).children.toArray();
          const branches = Array.from(new Set(selectors.map(selector => generate(selector))));
          if (branches.length < 2 || selectors.some(selector => selector.children.size !== 1 || selector.children.first?.type !== 'ClassSelector')) continue;
          for (const name of names) {
            if (branches.includes('.' + ident.encode(name))) candidates.push({ name, key, branches });
          }
        } catch {
          // Less 插值等不能确定类名，继续原来的定位和回退流程。
        }
      }
      if (candidates.length > 1) return { reason: 'no-unique-scope' };
      if (candidates.length === 1) {
        const candidate = candidates[0];
        scopeNames.push(candidate.name);
        block = cssObj[candidate.key];
        mergedScope = { key: candidate.key, branches: candidate.branches };
      }
    }
    if (!block) {
      // 例：.nestedScope { .innerScope { padding: 12px; } }。innerScope 在顶层零命中，进入这里。
      // 内层 div 的 data-loc 须指向当前 Less 文件，data-zone-selector 须给出唯一地址，如 [".nestedScope .innerScope"]。
      if (loc?.files?.less !== file.fileName || zoneSelectors?.length !== 1) return { reason: 'no-unique-scope' };
      // 下面以 DOM 标记 ".caseBody .nestedScope .innerScope" 为例。
      // keys = [".caseBody", ".nestedScope", ".innerScope"]，pathNames = ["caseBody", "nestedScope", "innerScope"]。
      // ident.decode 还原 CSS 转义类名；keys 保留带点的选择器，供源码块匹配使用。
      const keys = zoneSelectors[0].trim().split(/\s+/);
      const pathNames = keys.map(key => ident.decode(key.slice(1)));
      // 当前祖先的本地类 names 必须包含末段 innerScope，并且地址至少有两层。
      // 各段还必须是单类选择器；".nestedScope > .innerScope" 的 > 或 ".innerScope.active" 均在这里停止。
      if (keys.length < 2 || !names.includes(pathNames[pathNames.length - 1]) ||
        keys.some((key, i) => key !== '.' + ident.encode(pathNames[i]))) return { reason: 'no-unique-scope' };

      // 若文件为 index.module.less，runtimePath 会是
      // ".index__module__less--caseBody .index__module__less--nestedScope .index__module__less--innerScope"。
      // scope 是当前 innerScope 元素；它必须实际处在上述祖先下面，否则返回 dom-mismatch。
      // 此处核对整个 DOM 路径，包含 Less 中可能独立定义的 caseBody 布局层。
      const runtimePath = pathNames.map(name => '.' + ident.encode((owner?.prefix ?? '') + name)).join(' ');
      if (!scope.matches(runtimePath)) return { reason: 'dom-mismatch' };

      // Less 为 .caseBody { margin: 8px; } .nestedScope { .innerScope { padding: 12px; } } 时，
      // match.keys = [".nestedScope", ".innerScope"]，match.block 指向含 padding 的内层对象。
      // 若源码为 .nestedScope .innerScope { padding: 12px; }，则直接取得这个整体键对应的对象。
      // 返回 undefined 表示零候选或无法唯一选块，继续交回原流程；选出块后，新增 global 就写在该块内。
      const match = findNestedScopeBlock(cssObj, keys);
      if (!match) return { reason: 'no-unique-scope' };
      block = match.block;
      // 记录实际源码路径 ["nestedScope", "innerScope"]，供后续拼出完整写入选择器。
      scopeNames.push(...match.keys.map(key => ident.decode(key.slice(1))));
    }
    if (!block) return { reason: 'no-unique-scope' };
    return {
      element: scope,
      scopeNames,
      block,
      modulePrefix: owner?.prefix ?? '',
      path: file.fileName,
      previous,
      cssObj,
      mergedScope,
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
  let targetContainer = container;
  // 在原规则位置拆成“其余类”和“当前类”两块，双方保留原声明；只给当前类加 global。深拷贝避免嵌套样式互相影响
  // 例如从 .singleSelect, .multiSelect, .disabledSelect,  中单独把 .singleSelect 拆出来，然后再添加 global 逻辑
  if (scope.mergedScope) {
    const branch = '.' + ident.encode(scopeName);
    const remaining = scope.mergedScope.branches.filter(item => item !== branch).join(', ');
    // 其余分支已有独立声明时不能合并，否则同一元素同时有两类时可能改变覆盖顺序。
    if (Object.prototype.hasOwnProperty.call(cssObj, remaining)) return { reason: 'no-unique-scope' };
    // 修改一个 Select 内部节点时，只拆它的业务类，其他类继续共享原声明；在原位置拆，保留覆盖顺序。
    // 深拷贝当前块，避免它的 :global 或嵌套样式仍与其余业务类共用同一个对象。
    const targetBlock: LessObject = JSON.parse(JSON.stringify(block));
    if (!splitSharedGlobalRule(cssObj, scope.mergedScope.key, [remaining, branch])) {
      return { reason: 'no-unique-scope' };
    }
    cssObj[branch] = targetBlock;
    targetContainer = targetBlock[':global'] ?? targetBlock;
  }
  return {
    exists: !!existingStyle,
    rule: {
      path,
      previous,
      cssObj,
      selector: block[':global'] ? `${scopeSelector} :global ${key}` : `${scopeSelector} ${key}`,
      nestedCandidate: { container: targetContainer, key, selector: `${scopeSelector} ${relative.selector}`, score: 4 },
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
