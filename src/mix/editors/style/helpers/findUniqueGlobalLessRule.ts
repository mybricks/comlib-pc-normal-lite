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

/**
 * 供 selector.replace(GLOBAL_CLASS_RE, '$1') 使用，只处理 :global(.单类名)。
 * 输入：'.requirementsCard :global(.ant-card-body)'
 * 输出：'.requirementsCard .ant-card-body'
 * 用途：页面上的类名没有 :global 包装，比较时去掉包装；源码 key 保留原样。
 */
const GLOBAL_CLASS_RE = /:global\((\.[\w-]+)\)/g;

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
 * 找不到匹配规则，或匹配到两条及以上规则时，输出 undefined。
 *
 * 解决的问题：antd 生成的内层元素没有源码标记，原来会走 AI 预览；
 * 返回位置后，调用方可用已有 patchLessRule 写回这条 padding，再用原提交方法记录撤销。
 */
export function findUniqueGlobalLessRule(
  files: Array<{ fileName: string; source: string }> | null | undefined,
  fullSelector: string,
  ele: Element | null,
  // 复用 styleProxy 已有的选择器工具，避免 helpers 反向依赖主文件。
  { expandNestedSelector, extractOriginalClassName }: {
    expandNestedSelector(parentSelector: string, nestedSelector: string): string;
    extractOriginalClassName(runtimeClass: string): string | undefined;
  },
): GlobalLessRule | undefined {
  /**
   * 输入：去掉 global 包装后的选择器，输出：是否匹配当前 fullSelector / ele。
   * 例 1：selector 和 fullSelector 都是 '.requirementsCard .ant-card-body' → true。
   * 例 2：selector 是 '.requirementsCard .ant-card-body'，fullSelector 只有 '.ant-card-body'：
   *       ele 的祖先有 requirementsCard → true；没有 → false。
   * 用途：面板只给末段类名时，补查祖先，区分不同卡片里的同名 ant-card-body。
   */
  const matchesElement = (selector: string) => {
    if (selector === fullSelector) return true;
    if (!ele || !selector.endsWith(' ' + fullSelector)) return false;
    const ancestors = selector.slice(0, selector.length - fullSelector.length - 1).trim().split(/\s+/);
    // 短选择器补查祖先时，'.requirementsCard:hover .ant-card-body' → false。
    // 这里只查结构祖先，不据此决定当前是否应该修改 hover 等状态规则。
    if (ancestors.some(segment => segment.includes(':'))) return false;
    /**
     * 输入：不带点号的源码类名，如 'requirementsCard'。
     * 输出：ele 的任意祖先有这个类名 → true；都没有 → false（不检查 ele 自身）。
     * 例：祖先的 class="pages_Task_index__module__less--requirementsCard" 也算匹配。
     * 用途：CSS Modules 改写了页面类名，仍能用 Less 中的 .requirementsCard 找到祖先。
     */
    const hasClass = (className: string) => {
      for (let cur = ele.parentElement; cur; cur = cur.parentElement) {
        // extractOriginalClassName('pages_Task_index__module__less--requirementsCard') → 'requirementsCard'。
        // 输入普通类名 'ant-card' → undefined，因此用 name 本身比较，保留普通类名的匹配能力。
        if (Array.from(cur.classList).some(name => (extractOriginalClassName(name) ?? name) === className)) return true;
      }
      return false;
    };
    // '.requirementsCard .wrapper .ant-card-body' → 检查 requirementsCard、wrapper 都出现在祖先链。
    // 这里只检查各个类名是否出现，不校验它们在祖先链上的先后顺序。
    return ancestors.every(segment =>
      (segment.match(/\.([\w-]+)/g) ?? []).every(token => hasClass(token.slice(1))));
  };

  let found: GlobalLessRule | undefined;
  let hits = 0;
  (files || []).forEach(file => {
    if (!file.fileName.endsWith('.less')) return;
    // decodeURIComponent：输入 encodeURIComponent('.card { color: red; }')，输出原始 Less 文本。
    // 用途：下面按可读源码查 global、解析规则，并将这份文本留作撤销时的原值。
    const previous = decodeURIComponent(file.source);
    // '.card { color: red; }' → 跳过；含 ':global(.ant-card-body)' 的文件 → 继续解析。
    if (!previous.includes(':global')) return;
    // tryParseLess 输入：'.requirementsCard { :global(.ant-card-body) { padding: 24px; } }'。
    // 输出：{ '.requirementsCard': { ':global(.ant-card-body)': { padding: '24px' } } }；解析失败返回 null。
    // 用途：拿到原始嵌套对象，后续直接定位 container[key]，不通过文本替换修改 CSS。
    const cssObj = tryParseLess(previous);
    if (!cssObj) return;
    /**
     * 输入：当前规则对象 container，以及保留 :global 的源码父路径 parentSelector。
     * 例如同一个 Less 文件中存在：
     * .ant-pagination-item-link { margin: 5px; }
     *
     * :global {
     *   .ant-pagination-item-link { margin: 12px; }
     * }
     * 遍历到 global 内部时，container = cssObj[':global']，parentSelector = ':global'。
     * 展开后 selector = ':global .ant-pagination-item-link'，用于判断 global 并定位源码。
     * 匹配页面元素时才去掉包装，得到 runtimeSelector = '.ant-pagination-item-link'。
     * 如果源码地址也简化成 '.ant-pagination-item-link'，patchLessRule 会优先命中顶层 5px，改错位置。
     * 保留源码路径后，清除 global 中的 margin 会修改原 12px 声明，顶层 5px 保持不变。
     * 输出：无返回值；若该规则匹配当前元素，hits 加 1，found 记录文件、源码和规则位置。
     * 用途：同样支持平铺和嵌套 Less，记录真实存放声明的对象，而不是另外创建一条短规则。
     */
    const visit = (container: LessObject, parentSelector: string) => {
      Object.entries(container).forEach(([key, value]) => {
        // 例：padding: '24px' 是声明，不继续遍历；@media (...) { ... } 和 '.a, .b' 规则也跳过。
        // 本次只定位普通的单条规则，不接管条件规则或多选择器共享规则。
        if (!value || typeof value !== 'object' || key.startsWith('@') || key.includes(',')) return;
        // expandNestedSelector('.requirementsCard', ':global(.ant-card-body)')
        // → '.requirementsCard :global(.ant-card-body)'；输入子规则 '&.active' 则得到 '.requirementsCard.active'。
        // 用途：把嵌套规则展开成完整源码地址；顶层没有 parentSelector 时直接用 key。
        const selector = parentSelector ? expandNestedSelector(parentSelector, key) : key;
        // .pagination { :global { .ant-pagination-item-link { border-radius: 22px; } } }
        // :global 外壳本身不匹配元素，携带 '.pagination :global' 继续查内部规则，保留原 container/key。
        if (key.trim() === ':global') {
          visit(value, selector);
          return;
        }
        // 比较时去掉包装：'.pagination :global .ant-pagination-item-link' → '.pagination .ant-pagination-item-link'。
        // :global(.ant-card-body) 仍复用原替换；selector 保留源码路径，供下面写回定位使用。
        const runtimeSelector = selector.replace(GLOBAL_CLASS_RE, '$1').replace(/\s*:global\b(?!\()/g, '').trim();
        // 修改和清除共用原匹配：.ant-card-body 可结合祖先 DOM 定位到 .requirementsCard .ant-card-body，
        // 括号式和块式 global 都只有唯一命中时才返回源码位置。
        if (selector.includes(':global') && matchesElement(runtimeSelector)) {
          hits++;
          // 例：命中 page.less 中的嵌套 padding，保存文件名、修改前文本、完整源码选择器及内层对象位置。
          // 调用方拿这份结果直接修改原位置；这里不执行写入。
          found = {
            path: file.fileName,
            previous,
            // 保留上例的 :global .ant-pagination-item-link，避免写入时优先命中顶层的 5px 规则。
            selector,
            cssObj,
            // 上例的 12px 在 cssObj[':global'] 内，parentSelector 为 ':global'，因此仍能记录嵌套位置。
            nestedCandidate: parentSelector
              ? { container, key, selector: runtimeSelector, score: 4 }
              : undefined,
          };
        }
        // 例：当前 key 是 '.requirementsCard'，继续进入它的对象，才能找到里面的 ':global(.ant-card-body)'。
        visit(value, selector);
      });
    };
    // 从文件根对象开始，初始父选择器为空；祖先路径由递归中的 expandNestedSelector 逐层补齐。
    visit(cssObj, '');
  });
  // 例：只有 page.less 的一条规则命中 → 返回位置；a.less、b.less 各命中一条 → undefined。
  // 用途：同一个类名可能存在于多个文件或多个规则中，只有唯一命中时才交给调用方写入。
  return hits === 1 ? found : undefined;
}
