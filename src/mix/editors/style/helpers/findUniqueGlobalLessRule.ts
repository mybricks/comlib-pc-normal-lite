import { generate, ident, parse, walk } from 'css-tree';
import { tryParseLess } from '../../../utils/transform/less';

export type LessObject = Record<string, any>;
export type LessFile = { fileName: string; source: string };

/** 例：面板正在编辑 .caseOne 内的 .ant-input-suffix，要先查找可以原位修改的 Less 规则。 */
type GlobalLookup =
  // matched：按优先级选出了唯一规则。例如 .caseOne { :global(.ant-input-suffix) { color: red; } }，
  // rule 指向这条声明所在的规则块，编辑颜色时写回这里。
  | { status: 'matched'; rule: GlobalLessRule }
  // no-candidate：本次查找得到零条候选。例如 Less 里只有 .caseOne { :global(.ant-input-prefix) { color: blue; } }。
  // 有声明要写时，再检查能否在 .caseOne 内新增 suffix 规则。
  | { status: 'no-candidate' }
  // unresolved：无法确定写入位置，交回原流程。reason 指明原因：
  // - invalid-request：没有选中的 DOM 元素，或面板地址无法解析，例如 .ant-input-suffix..active。
  // - ambiguous-rules：最高优先级仍有多条。例如两个 Less 文件都含有上面的 suffix 规则，两条都匹配当前元素。
  | { status: 'unresolved'; reason: 'invalid-request' | 'ambiguous-rules' };

export type GlobalLessRule = {
  path: string;
  previous: string;
  selector: string;
  cssObj: LessObject;
  /**
   * 例：.requirementsCard { :global(.ant-card-body) { padding: 24px; } }
   * container = cssObj['.requirementsCard']，key = ':global(.ant-card-body)'，
   * selector = '.requirementsCard .ant-card-body'，score = 4（已确认匹配的位置）。
   * patchLessRule 用 container[key] 修改原声明，保留源码的嵌套结构。
   * 平铺写法 .requirementsCard :global(.ant-card-body) { ... } 不需要这个字段，
   * patchLessRule 可以直接用上面的源码 selector 找到 cssObj 顶层规则。
   */
  nestedCandidate?: {
    container: LessObject;
    key: string;
    selector: string;
    score: number;
    branch?: string;
    branches?: string[];
  };
};

// 在 `.tabs > .btn.active` 中，按钮组包含 .btn 和 .active，向左通过 > 找 .tabs。
type SelectorGroup = {
  conditions: ReturnType<typeof parse>[];
  relationToLeft?: string;
};

export type ParsedSelector = {
  ast: ReturnType<typeof parse>;
  groups: SelectorGroup[];
};

/**
 * 两个字段记录地址匹配的结果，候选收集前还会检查完整 DOM 结构。
 * 当前有三种组合，下面按 abbreviatedPath / exactSubject 的顺序表示：
 * - false / true：请求 .btn，源码 .tabs { :global(.btn) {} }。
 * - false / false：请求 .btn，源码 .tabs { :global(.btn.active) {} }，DOM 同时有 btn 和 active。
 * - true / true：请求 .table td，源码 .table { :global(.body > tr > td) {} }。
 * 省略路径匹配要求目标组完整对应，因此 abbreviatedPath 为 true 时 exactSubject 恒为 true。
 */
type MatchedCandidate = {
  rule: GlobalLessRule;
  // 短地址 .prefix 的候选已通过 DOM 核对；保存 .card、.inner 对应的源码块，供同链比较。
  scopeBlocks: LessObject[];
  // 只比较目标元素的条件。请求 .btn 对应目标 .btn 为 true，对应 .btn.active 为 false。
  exactSubject: boolean;
  // 是否通过新增的省略路径分支匹配。原地址匹配成功为 false，失败后省略中间层级才成功为 true。
  abbreviatedPath: boolean;
};

const pseudoTypes = ['PseudoClassSelector', 'PseudoElementSelector'];
const supportedTypes = [
  'ClassSelector', 'IdSelector', 'TypeSelector', 'AttributeSelector', 'Combinator', ...pseudoTypes,
];

/**
 * 解析阶段：将带 global 包装的源码地址或面板地址，转为可比较的选择器结构。
 * 输入：`.tabs :global(> .btn.active)`。
 * 输出：规范化的 AST 和两个元素组：{ conditions: [.tabs] }、{ conditions: [.btn, .active], relationToLeft: '>' }。
 * 最后一组对应选中元素；组内条件引用同一棵 AST 的节点。
 * 块式 `.tabs :global .btn` 也会展开为 `.tabs .btn`；字符串、转义和配对括号由 css-tree 解析。
 * 无法解析的 `.btn-@{name}` 返回 null；这里只处理语法，支持哪些节点由地址核对阶段判断。
 * 不修改原 Less key：返回的 AST 用于匹配，带 global 的源码地址继续用于原位写回。
 */
export function parseGlobalSelector(selector: string): ParsedSelector | null {
  try {
    const ast = parse(selector, { context: 'selector' });
    walk(ast, {
      visit: 'PseudoClassSelector',
      // 例：遇到 `:global(.btn.active)` 节点时，以 .btn 和 .active 两个节点替换外壳；其他伪类保持原样。
      enter(node, item, list) {
        if (node.name !== 'global') return;
        if (node.children) {
          // global 的参数是 Raw 节点；直接读取原文，避免重新生成 Raw 时把 button#id 拆成后代。
          const inner = node.children.first.value;
          list.replace(item, parse(inner, { context: 'selector' }).children);
        } else {
          // `.tabs { :global { &.active {} } }` 的源码路径为 `.tabs :global.active`。
          // 连同 global 前的空格一起移除，得到 `.tabs.active`，避免误匹配后代 `.active`。
          // 普通 `.tabs :global .child` 仍保留 global 后的空格，得到 `.tabs .child`。
          if (item.prev?.data.type === 'Combinator' && item.prev.data.name === ' ') {
            list.remove(item.prev);
          }
          list.remove(item);
        }
      },
    });
    // `.tabs :global(> .tab)` 展开时会出现空格加 >；重新解析统一为一个子组合符。
    const normalized = parse(generate(ast), { context: 'selector' });
    let group: SelectorGroup = { conditions: [] };
    const groups = [group];
    normalized.children.forEach(token => {
      if (token.type === 'Combinator') {
        group = { conditions: [], relationToLeft: token.name };
        groups.push(group);
      } else {
        group.conditions.push(token);
      }
    });
    return { ast: normalized, groups };
  } catch {
    // 例如 Less 插值 `.tab-@{name}` 没有稳定的 DOM 地址，不按部分内容猜测目标。
    return null;
  }
}

/**
 * 地址核对阶段：源码规则是否包含面板明确指定的路径和状态，并标记目标条件是否完全一致。
 * source/requested 都是 parseGlobalSelector 的返回值，下例用它们对应的选择器表示：
 * - source = `.tabs .btn`，requested = `.btn` → { exactSubject: true }。
 * - source = `.tabs .btn.active`，requested = `.btn` → { exactSubject: false }，仍允许后续 DOM 检查。
 * - source = `.tabs .btn:focus`，requested = `.btn:hover` → undefined，不是本次要改的状态。
 * - source = `.tabs > .btn`，requested = `.other > .btn` → undefined，明确指定的路径不一致。
 * exactSubject 只比较当前元素条件，祖先更深不代表优先级更高；这里不检查 DOM，也不选择最终规则。
 */
function matchesRequestedSelector(
  source: ParsedSelector,
  requested: ParsedSelector,
): { exactSubject: boolean } | undefined {
  const tokens = source.ast.children.toArray();
  const requestedTokens = requested.ast.children.toArray();
  if (!tokens.length || !tokens.every(token => supportedTypes.includes(token.type))) return;
  if (!requestedTokens.length || !requestedTokens.every(token => supportedTypes.includes(token.type))) return;

  const targetConditions = source.groups[source.groups.length - 1].conditions;
  const sourceSubject = targetConditions.map(token => generate(token));
  const requestedSubject = requested.groups[requested.groups.length - 1].conditions.map(token => generate(token));

  // 请求 `.tabs > .btn` 可以从源码 `.page.tabs > .btn` 的 .tabs 起对齐，包括同一组中间的位置。
  const hasRequestedPath = requested.groups.length > 1;
  const coveredLength = hasRequestedPath ? requestedTokens.length : sourceSubject.length;
  const prefixLength = tokens.length - coveredLength;
  if (prefixLength < 0) return;
  // 源码 `.tabs:hover .btn`、请求 `.btn`：省略的祖先含有 :hover，不能当作常规态编辑。
  if (tokens.slice(0, prefixLength).some(token => pseudoTypes.includes(token.type))) return;

  if (hasRequestedPath) {
    const suffix = tokens.slice(prefixLength);
    if (!requestedTokens.every((token, index) => generate(token) === generate(suffix[index]))) return;
  } else {
    // 请求 .btn 允许源码多出 .active；若多出的是 :hover，则面板必须明确指定该状态。
    if (!requestedSubject.every(part => sourceSubject.includes(part))) return;
    const targetStates = targetConditions.filter(token => pseudoTypes.includes(token.type));
    if (!targetStates.every(state => requestedSubject.includes(generate(state)))) return;
  }

  return { exactSubject: sourceSubject.every(part => requestedSubject.includes(part)) };
}

/**
 * 例：.table td 可省略 .table .body > tr > td 中的 .body 和 tr；.table > td 则只能往左对应一组。
 * 从目标向左逐组核对。空格可以跨祖先，~ 可以跨前置兄弟，> 和 + 只走一步。
 */
function matchesAbbreviatedPath(
  sourceSelector: ParsedSelector,
  requestedSelector: ParsedSelector,
): boolean {
  const source = sourceSelector.groups;
  const requested = requestedSelector.groups;
  // 只有后代或通用兄弟关系允许省略层级；.table > td、.first + .btn 必须直接对应。
  const maySkipLevels = requested.some(group =>
    group.relationToLeft === ' ' || group.relationToLeft === '~'
  );
  if (!maySkipLevels) return false;

  const sourceTokens = sourceSelector.ast.children.toArray();
  const requestedTokens = requestedSelector.ast.children.toArray();
  if (![...sourceTokens, ...requestedTokens].every(token => supportedTypes.includes(token.type))) return false;
  // .table td 不能省略 .body:hover；逐组匹配还会核对显式状态的位置与内容。
  const sourceStates = sourceTokens.filter(token => pseudoTypes.includes(token.type));
  const requestedStates = requestedTokens.filter(token => pseudoTypes.includes(token.type));
  if (sourceStates.length !== requestedStates.length) return false;

  // 例：请求 .tabs .btn 时，首组 .tabs 可对应 .page.tabs 的末尾，目标 .btn 须完整对应。
  function matchAt(
    sourceIndex: number,
    requestedIndex: number,
  ): boolean {
    const conditions = source[sourceIndex].conditions;
    const group = requested[requestedIndex];
    const offset = conditions.length - group.conditions.length;
    if (offset < 0 || (requestedIndex > 0 && offset > 0)) return false;
    if (!group.conditions.every((node, i) => generate(node) === generate(conditions[offset + i]))) return false;
    if (requestedIndex === 0) return true;

    const relation = group.relationToLeft;
    for (let left = sourceIndex - 1; left >= 0; left--) {
      const step = source[left + 1].relationToLeft;
      const childStep = relation === ' ' && step === '>';
      const adjacentStep = relation === '~' && step === '+';
      if (step !== relation && !childStep && !adjacentStep) break;
      if (matchAt(left, requestedIndex - 1)) return true;
      if (relation !== ' ' && relation !== '~') break;
    }
    return false;
  }

  return matchAt(source.length - 1, requested.length - 1);
}

/**
 * DOM 阶段：在地址核对通过后，检查当前元素及左侧的祖先、兄弟是否满足源码结构。
 * 输入：source 表示 `.tabs > .btn.active`，requested 表示 `.btn`，ele 指向下面的 button：
 *   <div class="tabs"><button class="btn active" /></div>
 * 输出：true；若在 tabs 和 button 之间插入 wrapper，则输出 false，因为 > 要求直接父子关系。
 * 状态编辑例外：requested 明确为 `.btn.active` 时，button 只有 btn 也可返回 true，允许编辑未激活状态。
 * extractOriginalClassName 将 `page__module__less--tabs` 还原为 tabs，使 CSS Modules 祖先也能对应源码。
 * 不选择最终规则，不执行写入；伪类已由地址阶段核对，不要求 DOM 此刻正在 hover 等状态。
 */
function matchesDomStructure(
  source: ParsedSelector,
  requested: ParsedSelector,
  ele: Element,
  extractOriginalClassName: (runtimeClass: string) => string | undefined,
): boolean {
  // 请求 `.tabs > .btn.active:hover` → 目标类名 ['btn', 'active']，用于核对未激活的状态类。
  const requestedClasses = requested.groups[requested.groups.length - 1].conditions
    .filter(token => token.type === 'ClassSelector')
    .map(token => ident.decode(token.name));

  /**
   * 例：.dataTable { :global(.ant-table-tbody > tr > td) { padding: 16px; } }
   * matchAt 沿 DOM 查找时，本方法分别核对 td 标签、tr 标签、tbody 的 ant-table-tbody 类、外层的 dataTable 类。
   * 每次只核对一个元素；当前组全部条件满足时返回 true，任一条件不满足时返回 false。
   * 复合类例：:global(.btn.active) 在同一个 button 上检查 btn、active；显式编辑未激活状态的例外见下方。
   */
  function matchesElement(
    element: Element,
    group: SelectorGroup,
  ): boolean {
    const elementClasses = Array.from(element.classList).map(name => extractOriginalClassName(name) ?? name);
    for (let index = group.conditions.length - 1; index >= 0; index--) {
      const token = group.conditions[index];
      // :hover / ::before 已由面板地址核对，鼠标移开后仍可编辑。
      if (pseudoTypes.includes(token.type)) continue;
      if (token.type === 'ClassSelector') {
        const name = ident.decode(token.name);
        if (elementClasses.includes(name)) continue;
        // 面板指定 .btn.active、按钮只有 btn：允许编辑 active。祖先类或未指定的类仍须实际存在。
        const canEditInactiveClass = element === ele && requestedClasses.includes(name) &&
          elementClasses.some(className => requestedClasses.includes(className));
        if (!canEditInactiveClass) return false;
      } else if (!element.matches(generate(token))) return false;
    }
    return true;
  }

  // `.tabs > .btn.active` 从按钮组开始，下一步只检查直接父元素的 .tabs；空格则允许继续向上找。
  function matchAt(
    element: Element | null,
    groupIndex: number,
  ): boolean {
    const group = source.groups[groupIndex];
    // 顶层 `:global(> .btn)` 的 > 左侧是空组，无法匹配；有外层 .tabs 时该组包含 .tabs。
    if (!element || !group.conditions.length || !matchesElement(element, group)) return false;
    if (groupIndex === 0) return true;

    const left = groupIndex - 1;
    switch (group.relationToLeft) {
      case '>':
        return matchAt(element.parentElement, left);
      case '+':
        return matchAt(element.previousElementSibling, left);
      case ' ':
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (matchAt(parent, left)) return true;
        }
        return false;
      case '~':
        for (let sibling = element.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
          if (matchAt(sibling, left)) return true;
        }
        return false;
      default:
        return false;
    }
  }

  return matchAt(ele, source.groups.length - 1);
}

/**
 * 选址顺序：
 * 1. 有 abbreviatedPath=false 的候选时，选择这一批；否则使用省略路径候选。
 * 2. 在这一批里，有 exactSubject=true 的候选时，选择目标条件完全一致的；否则保留这一批。
 * 3. 只有一条直接返回。短类名同时命中同一链上的内外层时选内层，其他歧义继续预览。
 *
 * 路径例：请求 .table td，源码 .table { :global(td) { color: red; }
 *   :global(.body > tr > td) { color: blue; } }，两条都符合 DOM。
 *   两条 exactSubject 都为 true，第 1 步按 abbreviatedPath 选择 red；只有 blue 那条时也可选中它。
 * 目标例：请求 .btn，源码 .tabs { :global(.btn) { margin: 5px; }
 *   :global(.btn.active) { margin: 12px; } }，按钮有 btn active。
 *   两条 abbreviatedPath 都为 false，第 2 步按 exactSubject 选择 5px；只有 12px 那条时也可选中它。
 * 若两个文件各有一条相同的直接匹配规则，第 3 步返回 undefined，继续预览。
 */
function selectUniqueCandidate(candidates: MatchedCandidate[]): GlobalLessRule | undefined {
  // 先按路径选择候选，再在选中的这一批里比较目标条件；两步的优先顺序与上面的例子一致。
  const directCandidates = candidates.filter(candidate => !candidate.abbreviatedPath);
  const choices = directCandidates.length > 0 ? directCandidates : candidates;
  const exactCandidates = choices.filter(candidate => candidate.exactSubject);
  const preferred = exactCandidates.length > 0 ? exactCandidates : choices;
  if (preferred.length <= 1) return preferred[0]?.rule;

  // .card 和 .card .inner 都已匹配选中元素。按路径长度排列后，每一条都须严格延伸前一条；
  // 对比的是源码块对象：同名但来自不同文件、并列块或同一层的重复候选，都不能据此选址。
  if (preferred.some(candidate => !candidate.scopeBlocks.length)) return;
  const scoped = preferred.sort((left, right) => left.scopeBlocks.length - right.scopeBlocks.length);
  for (let i = 1; i < scoped.length; i++) {
    const outer = scoped[i - 1].scopeBlocks;
    const inner = scoped[i].scopeBlocks;
    if (outer.length === inner.length || !outer.every((block, depth) => block === inner[depth])) return;
  }
  return scoped[scoped.length - 1].rule;
}

/**
 * 例：:global(.a), :global(.b) → 两段原始 key；裸 :global 块里的 [title="a,b"], .b 同样只有两支。
 * 只接受业务块内的 global 共享声明，用 AST 的位置保留分支原文供拆分写回。
 */
function readGlobalBranches(key: string, parentSelector: string): string[] {
  try {
    const list = parse(key, { context: 'selectorList', positions: true });
    const nodes = list.children.toArray();
    const bareGlobal = parentSelector === ':global' || parentSelector.endsWith(' :global');
    if (!parentSelector || nodes.length < 2 || !nodes.every(node => bareGlobal || (
      node.children.size === 1 && node.children.first.type === 'PseudoClassSelector' &&
      node.children.first.name === 'global'
    ))) return [];
    return nodes.map(node => key.slice(node.loc.start.offset, node.loc.end.offset));
  } catch {
    // Less 插值等无法解析为确定的选择器列表，继续原预览路径。
    return [];
  }
}

/**
 * 例：.a, .b {color:gray} .other {} → .a {color:gray} .b {color:gray} .other {}。
 * 紧随共享块的 .a {font-size:20px} 覆盖共享的 15px；编辑 .b 的背景后，.a 仍为 20px，.b 仍为 15px。跨规则合并时返回 false。
 */
export function splitSharedGlobalRule(
  container: LessObject,
  key: string,
  branches: string[],
): boolean {
  const sharedStyle = container[key];
  const entries = Object.entries(container);
  const following = entries.slice(entries.findIndex(([name]) => name === key) + 1);
  for (const branch of branches) {
    if (!Object.prototype.hasOwnProperty.call(container, branch)) continue;
    if (branch !== following[0]?.[0]) return false;
  }

  for (const branch of branches) {
    container[branch] = { ...sharedStyle, ...container[branch] };
  }
  delete container[key];
  // 把 .other 等后续兄弟移回分支之后，避免改变同级选择器的覆盖顺序。
  for (const [name, style] of following) {
    if (branches.includes(name)) continue;
    delete container[name];
    container[name] = style;
  }
  return true;
}

/**
 * 为当前元素找到唯一可写的 global Less 规则；本方法只查位置，不修改源码。
 *
 * 输入示例：
 * - files 中的 page.less：.requirementsCard { :global(.ant-card-body) { padding: 24px; } }
 *   file.source 保存的是上面这段 Less 经 encodeURIComponent 编码后的字符串。
 * - fullSelector：'.ant-card-body'。
 * - ele：<div class="requirementsCard"><div class="ant-card-body"></div></div> 中的内层元素。
 *
 * 输出：{ status: 'matched', rule: { path: 'page.less', previous: 原始 Less 文本,
 *   selector: '.requirementsCard :global(.ant-card-body)', cssObj: 解析结果,
 *   nestedCandidate: 原嵌套位置 } }。
 * 例：请求 `.table td`，已有直接匹配规则优先；仅有 `.table .body > tr > td` 时可匹配省略路径。
 * 请求 `.btn`，符合结构和状态条件的 `.btn` 优先于 `.btn.active`；
 * 零候选返回 no-candidate，允许调用方再查新增位置；同一优先级有多条且无法按 DOM 祖先和源码嵌套区分时返回 unresolved。
 *
 * 用途：为没有源码标记的 antd 内层元素定位原声明；
 * 调用方用 patchLessRule 写回这条 padding，再通过文件提交记录撤销。
 * 主流程：面板地址解析一次 → visit 发现源码规则 → 地址核对 → DOM 检查 → 收集候选 → 唯一选址。
 * 维护时：路径/状态比较看 matchesRequestedSelector，结构关系看 matchesDomStructure，优先级看 selectUniqueCandidate。
 */
export function findUniqueGlobalLessRule(
  files: LessFile[] | null | undefined,
  fullSelector: string,
  ele: Element | null,
  // 复用 styleProxy 已有的选择器工具，避免 helpers 反向依赖主文件。
  { expandNestedSelector, extractOriginalClassName }: {
    // 复用已有的 Less 嵌套路径展开方法
    // parentSelector	当前源码父路径，例如 .tabs
    // nestedSelector	当前子规则，例如 :global(.btn) 或 &.active
    expandNestedSelector(parentSelector: string, nestedSelector: string): string;
    //复用已有的 CSS Modules 类名还原方法
    //runtimeClass	页面实际类名，例如 page__module__less--tabs，返回源码类名 tabs；普通类名则返回 undefined
    extractOriginalClassName(runtimeClass: string): string | undefined;
  },
): GlobalLookup {
  if (!ele) return { status: 'unresolved', reason: 'invalid-request' };
  const requested = parseGlobalSelector(fullSelector);
  if (!requested) return { status: 'unresolved', reason: 'invalid-request' };

  // 只为 .prefix 这样的单类地址比较作用域。完整路径、状态、标签继续按原有优先级选址。
  const requestTokens = requested.ast.children;
  const shortClass = requestTokens.size === 1 && requestTokens.first?.type === 'ClassSelector';
  const candidates: MatchedCandidate[] = [];
  (files || []).forEach(file => {
    if (!file.fileName.endsWith('.less')) return;
    // encodeURIComponent('.card { ... }') → 原始 Less；保留原文供调用方记录撤销。
    const previous = decodeURIComponent(file.source);
    if (!previous.includes(':global')) return;
    const cssObj = tryParseLess(previous);
    if (!cssObj) return;

    /**
     * 规则发现阶段：输入当前 Less 对象 container 和带 global 的源码父路径 parentSelector，递归收集匹配候选。
     * 例：源码 `.btn { margin: 5px } :global { .btn { margin: 12px } }`，请求 `.btn`。
     * 进入 global 后，container = cssObj[':global']、parentSelector = ':global'，当前 key = '.btn'。
     * 匹配地址展开为 `.btn`，但收集的 rule.selector 仍是 `:global .btn`，nestedCandidate 保存原 container/key。
     * 输出为向 candidates 加入该位置，无返回值；调用方因此只改 global 中的 12px，顶层 5px 不变。
     * 此处不拆分或修改声明；共享声明逐支匹配，媒体查询仍跳过，最终候选选择在遍历结束后统一执行。
     */
    const visit = (
      container: LessObject,
      parentSelector: string,
      scopeBlocks: LessObject[] | undefined,
    ) => {
      Object.entries(container).forEach(([key, value]) => {
        if (!value || typeof value !== 'object' || key.startsWith('@')) return;
        const shared = key.includes(',') && !parseGlobalSelector(key);
        const branches = shared ? readGlobalBranches(key, parentSelector) : undefined;
        // .a, .b { .icon {} } 需要拆祖先；本入口只拆直接包含声明的规则。
        if (shared && (!branches?.length || Object.values(value).some(item => typeof item === 'object'))) return;
        for (const part of branches ?? [key]) {
          const branch = branches ? part : undefined;
          // .a, .b {} 后已有独立 .b {}：编辑 .b 时由后者收集候选，无需拆共享规则。
          if (branch && Object.prototype.hasOwnProperty.call(container, branch)) {
            const keys = Object.keys(container);
            if (keys.indexOf(branch) > keys.indexOf(key)) continue;
          }
          const selector = parentSelector ? expandNestedSelector(parentSelector, part) : part;
          if (part.trim() === ':global') {
            visit(value, selector, scopeBlocks);
            continue;
          }

          // 依次解析、核对编辑地址、检查 DOM；多条规则如何选择由 selectUniqueCandidate 统一处理。
          const source = selector.includes(':global') ? parseGlobalSelector(selector) : null;
          const addressMatch = source ? matchesRequestedSelector(source, requested) : undefined;
          // .table td 完整地址未对上时，补查省略中间层级的路径，再由原 DOM 检查核实完整结构。
          const abbreviatedPath = !!source && !addressMatch && matchesAbbreviatedPath(source, requested);
          if (
            source && (addressMatch || abbreviatedPath) && matchesDomStructure(
              source,
              requested,
              ele,
              extractOriginalClassName,
            )
          ) {
            // 仅独立 .prefix 或 :global(.prefix) 参与内外层比较。带 &、组合符或其他条件的
            // 源码 key 有自己的限定，即使它也命中当前 DOM，也不能只按父块选址。
            const leaf = scopeBlocks?.length && !branch && addressMatch?.exactSubject
              ? parseGlobalSelector(part)
              : null;
            const simpleLeaf = leaf?.ast.children.size === 1 && leaf.ast.children.first?.type === 'ClassSelector';
            candidates.push({
              scopeBlocks: simpleLeaf && scopeBlocks ? scopeBlocks : [],
              rule: {
                path: file.fileName,
                previous,
                selector,
                cssObj,
                nestedCandidate: parentSelector
                  ? {
                    container,
                    key,
                    selector: generate(source.ast),
                    score: 4,
                    ...(branch && { branch, branches }),
                  }
                  : undefined,
              },
              // 省略路径匹配要求目标组完整对应，目标条件因此完全一致。
              exactSubject: addressMatch?.exactSubject ?? true,
              abbreviatedPath,
            });
          }
          if (!branches) {
            // 每个独立 .class 块在展开的选择器中增加一个后代层级；matchesDomStructure 会核对真实祖先。
            const childScopes = scopeBlocks && /^\.[\w-]+$/.test(part) ? [...scopeBlocks, value] : undefined;
            visit(value, selector, childScopes);
          }
        }
      });
    };

    visit(cssObj, '', shortClass ? [] : undefined);
  });

  if (!candidates.length) return { status: 'no-candidate' };
  const rule = selectUniqueCandidate(candidates);
  return rule ? { status: 'matched', rule } : { status: 'unresolved', reason: 'ambiguous-rules' };
}
