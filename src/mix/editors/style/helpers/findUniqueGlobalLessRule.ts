import { generate, ident, parse, walk } from 'css-tree';
import { tryParseLess } from '../../../utils/transform/less';

type LessObject = Record<string, any>;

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
  nestedCandidate?: { container: LessObject; key: string; selector: string; score: number };
};

// 在 `.tabs > .btn.active` 中，按钮组包含 .btn 和 .active，向左通过 > 找 .tabs。
type SelectorGroup = {
  conditions: ReturnType<typeof parse>[];
  relationToLeft?: string;
};

type ParsedSelector = {
  ast: ReturnType<typeof parse>;
  groups: SelectorGroup[];
};

type MatchedCandidate = {
  rule: GlobalLessRule;
  // 请求 .btn：源码目标 .btn 为 true，源码目标 .btn.active 为 false；false 仍是可选候选。
  exactSubject: boolean;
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
function parseGlobalSelector(selector: string): ParsedSelector | null {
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

  // 同一个 button 检查同一组 [.btn, .active]；CSS Modules 的运行时类名先还原成源码类名。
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
 * 选址阶段：输入已通过地址和 DOM 检查的候选，只在最高优先级唯一时返回原写入位置。
 * 例：请求 `.btn`，候选分别来自 `.tabs .btn` 和 `.tabs .btn.active`，exactSubject 为 true/false，返回前者的 rule。
 * 若只有后者，仍返回它的 rule；若 a.less 和 b.less 各有一条 exactSubject=true 的候选，返回 undefined。
 * 没有候选也返回 undefined；不按文件顺序、嵌套深度或 CSS 特指度擅自打破同级歧义。
 */
function selectUniqueCandidate(candidates: MatchedCandidate[]): GlobalLessRule | undefined {
  const exactCandidates = candidates.filter(candidate => candidate.exactSubject);
  const preferred = exactCandidates.length > 0 ? exactCandidates : candidates;
  return preferred.length === 1 ? preferred[0].rule : undefined;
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
 * 输出：{ path: 'page.less', previous: 原始 Less 文本,
 *   selector: '.requirementsCard :global(.ant-card-body)', cssObj: 解析结果,
 *   nestedCandidate: 原嵌套位置 }。
 * 例：请求 `.btn`，符合结构和状态条件的 `.btn` 优先于 `.btn.active`；
 * 没有目标条件完全一致的候选时，才考虑带额外条件的候选。最高优先级下只有一条才返回，否则输出 undefined。
 *
 * 用途：为没有源码标记的 antd 内层元素定位原声明；
 * 调用方用 patchLessRule 写回这条 padding，再通过文件提交记录撤销。
 * 主流程：面板地址解析一次 → visit 发现源码规则 → 地址核对 → DOM 检查 → 收集候选 → 唯一选址。
 * 维护时：路径/状态比较看 matchesRequestedSelector，结构关系看 matchesDomStructure，优先级看 selectUniqueCandidate。
 */
export function findUniqueGlobalLessRule(
  files: Array<{ fileName: string; source: string }> | null | undefined,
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
): GlobalLessRule | undefined {
  if (!ele) return;
  const requested = parseGlobalSelector(fullSelector);
  if (!requested) return;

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
     * 此处不拆分或修改声明；当前仍跳过媒体查询和逗号共享规则，最终候选选择在遍历结束后统一执行。
     */
    const visit = (container: LessObject, parentSelector: string) => {
      Object.entries(container).forEach(([key, value]) => {
        // 声明不继续遍历；仍跳过 @media 等条件规则及 `.a, .b` 共享规则。
        // `[data-label="a,b"]` 的逗号属于字符串，按选择器语法判断，不直接排除。
        if (!value || typeof value !== 'object' || key.startsWith('@')) return;
        if (key.includes(',') && !parseGlobalSelector(key)) return;
        // `.tabs` + `:global(.btn)` → `.tabs :global(.btn)`；`.tabs` + `&.active` → `.tabs.active`。
        const selector = parentSelector ? expandNestedSelector(parentSelector, key) : key;
        // `.tabs { :global { .btn {} } }` 携带 `.tabs :global` 继续遍历，外壳自身不作为候选。
        if (key.trim() === ':global') {
          visit(value, selector);
          return;
        }

        // 依次解析、核对编辑地址、检查 DOM；多条规则如何选择由 selectUniqueCandidate 统一处理。
        const source = selector.includes(':global') ? parseGlobalSelector(selector) : null;
        const addressMatch = source ? matchesRequestedSelector(source, requested) : undefined;
        if (
          source && addressMatch && matchesDomStructure(
            source,
            requested,
            ele,
            extractOriginalClassName,
          )
        ) {
          candidates.push({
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
                }
                : undefined,
            },
            exactSubject: addressMatch.exactSubject,
          });
        }
        visit(value, selector);
      });
    };

    visit(cssObj, '');
  });

  return selectUniqueCandidate(candidates);
}
