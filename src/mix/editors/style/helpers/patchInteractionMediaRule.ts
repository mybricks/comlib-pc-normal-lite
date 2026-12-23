import { generate, parse } from 'css-tree';
import { isInteractionMediaQuery } from '../../../../utils/ai-code/css';
import { splitSharedGlobalRule, type LessObject } from './findUniqueGlobalLessRule';

// 浏览器返回 "(hover: hover)"，Less 可能写成 "(hover:hover)"。两边用同一套 AST 规则
// 得到 "(hover:hover)" 后再比较，避免空格差异导致找不到原声明。
// @supports (hover: hover) 和 @media (hover: hover) and (max-width: 768px) 都跳过。
// 这里复用编译时的判断，宽度断点仍由原来的画布容器逻辑处理。
function interactionMediaKey(query: string): string | undefined {
  const { name, prelude } = parse(query, { context: 'atrule' });
  if (name.toLowerCase() !== 'media') return;
  if (isInteractionMediaQuery(prelude)) return generate(prelude).toLowerCase();
}

// 编辑器已按 CSS 优先级逐个确定属性的生效来源。这里只按完整 selector 和单层 @media 定位，
// 不重新比较优先级，也不使用普通写入时的短选择器匹配。
// .btn { opacity: 0.9; }
// @media (hover: hover) { .btn { opacity: 0.7; } }
//
// 媒体条件命中时，两条规则权重相同，后声明的 0.7 生效。将不透明度改为 50% 时，
// 编辑器传入 { selector: '.btn', atRules: [{ name: 'media', condition: '(hover: hover)' }] }，
// 这里只把媒体块中的 0.7 改为 0.5。找不到唯一匹配时跳过写入，不新建规则或改写普通规则。
// 如果普通规则写的是 opacity: 0.9 !important，编辑器就会传字符串 '.btn'，走普通写入流程。
export function patchInteractionMediaRule(
  cssObj: LessObject,
  path: {
    selector: string;
    atRules: { name: string; condition: string }[];
  },
  value: Record<string, any>,
  {
    parseGlobalSelectorForMatch,
    splitTopLevelCommaKeys,
    expandNestedSelector,
    deleteLessProperties,
    preserveExistingImportant,
  }: {
    parseGlobalSelectorForMatch(selector: string): { selector: string } | null;
    splitTopLevelCommaKeys(key: string): string[];
    expandNestedSelector(parentSelector: string, nestedSelector: string): string;
    deleteLessProperties(targetStyle: LessObject, deletions: string[]): boolean;
    preserveExistingImportant(existing: unknown, next: any): any;
  },
): boolean {
  const { selector, atRules } = path;
  if (atRules.length !== 1 || atRules[0].name !== 'media') return false;
  const condition = interactionMediaKey(`@media ${atRules[0].condition}`);
  // 编辑器已还原源码类名，直接匹配 .user_info-btn:hover，避免再次截短后误改 .btn:hover。
  const full = parseGlobalSelectorForMatch(selector)?.selector;
  if (!condition || !full) return false;

  type RuleLocation = { container: LessObject; key: string; parent?: RuleLocation };
  const matches: (RuleLocation & { branch: string })[] = [];
  const visit = (
    container: LessObject,
    parent: string,
    inMedia: boolean,
    parentRule?: RuleLocation,
  ) => {
    Object.entries(container).forEach(([key, child]) => {
      if (!child || typeof child !== 'object' || Array.isArray(child)) return;
      const rule = { container, key, parent: parentRule };
      if (key.startsWith('@')) {
        if (inMedia || interactionMediaKey(key) !== condition) return;
        // Less 允许 .btn:hover { @media (hover: hover) { opacity: .7 } }。
        // 此时父级已是目标 selector，直接改媒体块内的 opacity，外层的声明保留。
        if (parent && parseGlobalSelectorForMatch(parent)?.selector === full) {
          matches.push({ ...rule, branch: key });
        }
        visit(child, parent, true, rule);
        return;
      }
      const branches = splitTopLevelCommaKeys(key);
      branches.forEach(branch => {
        const expanded = expandNestedSelector(parent, branch);
        if (inMedia && parseGlobalSelectorForMatch(expanded)?.selector === full) {
          matches.push({ ...rule, branch });
        }
        // .card { .btn { &:hover { ... } } } 展开后按 ".card .btn:hover" 完整匹配。
        // .card, .dialog { .btn { ... } } 的子规则由两个祖先共用，继续下钻会同时改到 .dialog。
        if (branches.length === 1) visit(child, expanded, inMedia, rule);
      });
    });
  };
  visit(cssObj, '', false);
  // 只有一个位置匹配才动源码。若媒体块中是 .btn, .link { opacity: .7 }，
  // 先拆开末级选择器，再把 .btn 改为 .5，.link 仍为 .7。不能安全拆分时跳过。
  if (matches.length !== 1) return false;
  const { container, key, branch } = matches[0];
  if (key !== branch && !splitSharedGlobalRule(container, key, splitTopLevelCommaKeys(key))) return false;

  // { opacity: null, color: 'red' } 只删除此规则的 opacity，保留已有 color 的 !important。
  const style = container[branch];
  Object.entries(value).forEach(([property, next]) => {
    if (next === null) deleteLessProperties(style, [property]);
    else style[property] = preserveExistingImportant(style[property], next);
  });
  // 删除 @media (hover: hover) { .btn:hover { opacity: .7 } } 的最后一项时，逐层移除空块。
  // 同一媒体块里还有 .link:hover 时，只移除空的 .btn:hover，保留媒体块和 .link:hover。
  let empty: RuleLocation | undefined = { container, key: branch, parent: matches[0].parent };
  while (empty && !Object.keys(empty.container[empty.key]).length) {
    delete empty.container[empty.key];
    empty = empty.parent;
  }
  return true;
}
