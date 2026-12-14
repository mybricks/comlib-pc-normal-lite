import { convertHyphenToCamel, convertCamelToHyphen } from "../../../../utils/string";
import { splitTopLevelRules } from "./splitTopLevelRules";

interface Rule {
  selectors?: {
    toCSS: () => string;
  }[];
  type: "Ruleset" | "Declaration" | "Media" | "Container" | "AtRule" | "Import";
  rules: (RuleSet | Declaration | Media | AtRule | Import)[];
}

interface RuleSet extends Rule {
  root: true;
  type: "Ruleset";
}

type Keyword = {
  toCSS: () => string;
}

type Anonymous = {
  type: "Anonymous";
  toCSS: () => string;
}

type Color = {
  type: "Color";
  toCSS: () => string;
}

type Dimension = {
  type: "Dimension";
  toCSS: () => string;
}

type Call = {
  type: "Call";
  toCSS: () => string;
}

type Paren = {
  type: "Paren";
  value: Declaration;
}

type Expression = {
  value: (Color | Dimension | Call | Paren)[];
}

type Value = {
  type: "Value";
  toCSS: () => string;
};

interface Declaration extends Rule {
  type: "Declaration";
  name: Keyword[] | string;
  value: Anonymous | Value;
  important: string;
}

interface Media extends Rule {
  type: "Media" | "Container";
  features: {
    value: Expression[];
  };
}

interface AtRule extends Rule {
  type: "AtRule";
  name: string;
  value: Keyword;
}

interface Import extends Rule {
  type: "Import";
  path: { toCSS: (context: object) => string };
  features?: { toCSS: (context: object) => string };
  options: Record<string, boolean>;
}

type CSSObj = Record<string, any>;

// 驼峰转换会丢掉数字前的连字符，保留这类 CSS 自定义属性的原始拼写。
const needsNumericCustomPropertyAlias = (key: string) =>
  key.startsWith('--') && /-\d/.test(key);

const getDeclarationOutputKey = (key: string) =>
  key.startsWith('@') || needsNumericCustomPropertyAlias(key) ? key : convertCamelToHyphen(key);

const getLegacyCustomPropertyKey = (key: string) =>
  convertCamelToHyphen(convertHyphenToCamel(key));

/**
 * 深度合并两个 CSSObj，当相同 key 的值都是对象时递归合并，否则后者覆盖前者。
 * 用于处理同一选择器在 Less 源码中出现多次（如两个 .formSelect {}）的情况。
 */
const deepMerge = (target: CSSObj, source: CSSObj): CSSObj => {
  const result: CSSObj = { ...target };
  for (const [key, value] of Object.entries(source)) {
    if (
      typeof value === "object" &&
      value !== null &&
      typeof result[key] === "object" &&
      result[key] !== null
    ) {
      result[key] = deepMerge(result[key], value);
    } else {
      result[key] = value;
    }
  }
  return result;
};

/**
 * 从原始 Less 代码中提取所有 :global(...) 表达式，替换为合法的占位符类名。
 * 使用括号计数器处理嵌套括号（如 :global(.a:not(.b))），跳过注释区域。
 *
 * 返回：
 *   sanitized  - 占位符替换后的 Less 代码，可直接送入 less.parse()
 *   globalMap  - 占位符 → 原始 :global() 内容的映射
 */
const extractGlobals = (code: string): { sanitized: string; globalMap: Map<string, string> } => {
  const globalMap = new Map<string, string>();

  // 生成在当前 code 中不存在的唯一短前缀（纯小写字母，避免 Less 对特殊字符的处理干扰）
  const chars = "abcdefghijklmnopqrstuvwxyz";
  let prefix = "";
  for (let k = 0; k < 6; k++) {
    prefix += chars[Math.floor(Math.random() * chars.length)];
  }
  // 确保前缀在原始代码中不存在，防止与真实类名冲突
  while (code.includes(prefix)) {
    prefix = "";
    for (let k = 0; k < 8; k++) {
      prefix += chars[Math.floor(Math.random() * chars.length)];
    }
  }

  let result = "";
  let i = 0;
  let counter = 0;

  // 将计数器转为字母序列（a, b, ..., z, aa, ab, ...）
  const toLetters = (n: number): string => {
    let s = "";
    do {
      s = chars[n % 26] + s;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s;
  };

  while (i < code.length) {
    // 跳过块注释 /* ... */
    if (code[i] === "/" && code[i + 1] === "*") {
      const end = code.indexOf("*/", i + 2);
      if (end === -1) {
        result += code.slice(i);
        break;
      }
      result += code.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    // 跳过行注释 // ...
    if (code[i] === "/" && code[i + 1] === "/") {
      const end = code.indexOf("\n", i + 2);
      if (end === -1) {
        result += code.slice(i);
        break;
      }
      result += code.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    // 匹配 :global(
    if (code.slice(i, i + 8) === ":global(") {
      // 用括号计数器找到配对的 )
      let depth = 1;
      let j = i + 8;
      while (j < code.length && depth > 0) {
        if (code[j] === "(") depth++;
        else if (code[j] === ")") depth--;
        j++;
      }
      // j 现在指向配对 ) 的下一位
      const innerContent = code.slice(i + 8, j - 1); // :global() 括号内的内容
      // :global(.ant-row) 指页面上 Ant Design 的 .ant-row。读 Less 时，编辑器把整段先当成一个普通类名解析，
      // 同时用 globalMap 记住它代表谁。假设这次随机前缀是 abcdef，按出现顺序编号 a、b、…、z、aa：
      //   第 1 处   :global(.ant-row) { margin: 0; }              → .abcdefa_ { margin: 0; }
      //   第 27 处  :global(.ant-spin-container) { display: flex; } → .abcdefaa_ { display: flex; }
      // 箭头右边只用于解析。解析完要按表换回左边：页面元素用的是 .ant-row，若把 .abcdefa_ 写进稿件，margin 就匹配不到它。
      //
      // 为什么加 _？原来查找 .abcdefa 时也会命中 .abcdefaa 的开头，把第 27 处错写成 :global(.ant-row)a。
      // 旧稿里若已有 :global(.ant-row)a，也不能靠“后面没有字母”来判断临时名结束，否则会漏换。
      // 有了 _，第 1 处和第 27 处能分别还原。旧稿的 .abcdefa_a 也只换回 .abcdefa_，保留原有的尾字母 a。
      // 面板即使只改 .workspace 的 padding-left，也会读写整份 Less。同文件的全局选择器原样写回，
      // 就不会因此改变类名映射、重建画布节点，让刚选的固定值闪回旧变量。
      const placeholder = `${prefix}${toLetters(counter++)}_`;
      globalMap.set(placeholder, innerContent.trim());
      result += `.${placeholder}`;
      i = j;
      continue;
    }

    result += code[i];
    i++;
  }

  return { sanitized: result, globalMap };
};

/**
 * 将 cssObj 所有层级的 key 中的占位符还原为完整的 :global(...) 表达式。
 * 深度递归处理，兼容 @media 嵌套结构。
 */
const restoreGlobals = (cssObj: CSSObj, globalMap: Map<string, string>): CSSObj => {
  if (globalMap.size === 0) return cssObj;

  const restoreKey = (key: string): string => {
    let result = key;
    globalMap.forEach((original, placeholder) => {
      result = result.split(`.${placeholder}`).join(`:global(${original})`);
    });
    return result.replace(/\s+/g, " ").trim();
  };

  const walk = (obj: CSSObj): CSSObj => {
    const result: CSSObj = {};
    for (const [key, value] of Object.entries(obj)) {
      const restoredKey = restoreKey(key);
      result[restoredKey] = typeof value === "object" && value !== null ? walk(value) : value;
    }
    return result;
  };

  return walk(cssObj);
};

/**
 * 从 Less AST 节点中获取选择器字符串，保留 & 前缀。
 * Less 的 toCSS() 会输出带前导空格的形式如 " &:hover"，需要去掉前导空格。
 */
const getRawSelector = (selectors: Rule["selectors"]): string => {
  if (!selectors || selectors.length === 0) return "";
  const parts = selectors.map(s => s.toCSS().trim());
  return parts.join(", ");
};

/**
 * 判断整条声明的值是否需要按 AST 写回，保留 Less 变量和显式运算分组。
 * - color: @primaryColor;           → true，写回时保留 @primaryColor。
 * - width: calc((100% - 32px) / 3); → true，保留内层括号，先减去两个间距再三等分。
 *   直接用 toCSS() 会写成 calc(100% - 32px / 3)，导致每个筛选框几乎占满一行。
 * - width: (10px + 5px) * 2;       → true，calc 外的运算分组也会保留。
 * - width: calc(100% - 32px);      → false，只有函数括号，沿用 toCSS()。
 */
function needsRawLessValue(node: any): boolean {
  if (!node) return false;
  const type = node.type ?? node.constructor?.name;
  if (type === 'Variable' || (type === 'Expression' && node.parens)) return true;
  if (Array.isArray(node.value))    return node.value.some((c: any) => needsRawLessValue(c));
  if (Array.isArray(node.args))     return node.args.some((a: any) => needsRawLessValue(a));
  if (Array.isArray(node.operands)) return node.operands.some((o: any) => needsRawLessValue(o));
  return false;
}

/**
 * 递归提取 Less AST 节点的原始文本表示，保留变量引用（@xxx）不求值。
 * Variable 节点直接返回 node.name，其余节点降级调用 toCSS()。
 */
function extractRawLessValue(node: any): string {
  if (!node) return '';
  const type = node.type ?? node.constructor?.name;

  if (type === 'Variable') return String(node.name ?? '');

  if (type === 'Value' && Array.isArray(node.value))
    return node.value.map((c: any) => extractRawLessValue(c)).join(', ');

  if (type === 'Expression' && Array.isArray(node.value)) {
    // 例：padding: 4px calc((100% - @gap) / 3);
    // 内层分组的 parens 为 true，把 "100% - @gap" 还原为 "(100% - @gap)"，确保先减后除。
    // 外层沿用空格拼接，返回 "4px calc((100% - @gap) / 3)"，只给显式分组补括号。
    const value = node.value.map((c: any) => extractRawLessValue(c)).join(' ');
    return node.parens ? `(${value})` : value;
  }

  if (type === 'Call' && node.name) {
    const args = Array.isArray(node.args)
      ? node.args.map((a: any) => extractRawLessValue(a)).join(', ')
      : '';
    return `${node.name}(${args})`;
  }

  if (type === 'Operation' && node.op != null && Array.isArray(node.operands)) {
    const l = extractRawLessValue(node.operands[0]);
    const r = extractRawLessValue(node.operands[1]);
    return `${l} ${node.op} ${r}`;
  }

  if (typeof node.toCSS === 'function') {
    try { const v = node.toCSS(); if (v) return String(v); } catch {}
  }
  if (typeof node.value === 'string') return node.value;
  return '';
}

/**
 * 递归展开 cssObj 中所有 "&" key（将其属性提升到同层），
 * 用于消除 @font-face 等 at-rule 内部被 Less.js 包裹的根 Ruleset 层。
 */
function flattenAmpersandKeys(obj: CSSObj): CSSObj {
  const result: CSSObj = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === '&' && typeof value === 'object' && value !== null) {
      Object.assign(result, flattenAmpersandKeys(value));
    } else {
      result[key] = value;
    }
  }
  return result;
}

class Parse {

  cssObj: CSSObj = {};

  constructor(private _ruleSet: RuleSet) {
    const res = this.handleRuleSet(this._ruleSet);
    res.forEach(({key, value}) => {
      if (this.cssObj[key] && typeof this.cssObj[key] === 'object' && typeof value === 'object') {
        this.cssObj[key] = deepMerge(this.cssObj[key], value)
      } else {
        this.cssObj[key] = value
      }
    })
  }

  get() {
    return this.cssObj;
  }

  handleRules(rules: Rule["rules"]) {
    const cssObj: CSSObj = {};
    const cssObjs: {key: string, value: CSSObj}[] = [];
    rules.forEach((rule) => {
      if (rule.type === "Ruleset") {
        const next = this.handleRuleSet(rule);
        cssObjs.push(...next)
      } else if (rule.type === "Declaration") {
        const res = this.handleDeclaration(rule);
        cssObj[res.key] = res.value;
      } else if (rule.type === "Media" || rule.type === "Container") {
        const res = this.handleMedia(rule);
        cssObjs.push(res);
      } else if (rule.type === "AtRule") {
        const res = this.handleAtRule(rule);
        cssObjs.push(res);
      } else if (rule.type === "Import") {
        // 例如：@import (reference) "./base.less";
        // 写回时保留这条导入，不展开 base.less 的内容。
        const options = Object.entries(rule.options).map(([key, value]) =>
          key === 'less' ? (value ? 'less' : 'css') :
          key === 'multiple' ? (value ? 'multiple' : 'once') : key
        );
        const features = rule.features ? ` ${rule.features.toCSS({})}` : '';
        cssObjs.push({
          key: `@import ${options.length ? `(${options.join(', ')}) ` : ''}${rule.path.toCSS({})}${features};`,
          value: {},
        });
      } else {
        // @ts-ignore
        // console.log("其它 => ", rule.type);
      }
    })

    return {
      cssObj,
      cssObjs
    }
  }

  handleRuleSet(ruleSet: RuleSet): {key: string, value: CSSObj}[] {
    // 使用 getRawSelector 保留 & 前缀，不像 getSelector 那样 slice(1)
    const selector = ruleSet.root ? "" : getRawSelector(ruleSet.selectors);
    const res: {key: string, value: CSSObj}[] = [];
    const { cssObj, cssObjs } = this.handleRules(ruleSet.rules);

    if (selector) {
      // 将子规则（cssObjs）作为嵌套对象合并进当前节点的 value
      const nestedValue: CSSObj = { ...cssObj };
      cssObjs.forEach(({ key, value }) => {
        if (nestedValue[key] && typeof nestedValue[key] === 'object' && typeof value === 'object') {
          nestedValue[key] = deepMerge(nestedValue[key], value);
        } else {
          nestedValue[key] = value;
        }
      });
      res.push({
        key: selector,
        value: nestedValue
      });
      return res;
    }

    // root 节点：直接展开，但先把 cssObj 的属性作为一个匿名块放到前面
    if (Object.keys(cssObj).length > 0) {
      res.push({ key: "&", value: cssObj });
    }
    return res.concat(cssObjs);
  }

  handleDeclaration(declaration: Declaration) {
    let key = "";
    if (typeof declaration.name === "string") {
      key = declaration.name;
    } else {
      key = declaration.name[0].toCSS();
    }

    // 修改表头背景色时，同文件的筛选框宽度也会写回。下面三种声明分别得到：
    // width: calc((100% - 32px) / 3); → 按 AST 还原 "calc((100% - 32px) / 3)"，保持每行三列。
    // color: @canvas-soft; → 按 AST 取回 "@canvas-soft"，避免 toCSS() 在未求值时输出空字符串。
    // width: calc(100% - 32px); → 只有函数括号，直接用 toCSS() 得到 "calc(100% - 32px)"。
    const valueNode = declaration.value as any;
    let rawValue: string;
    if (needsRawLessValue(valueNode)) {
      rawValue = extractRawLessValue(valueNode);
    } else {
      try {
        rawValue = declaration.value.toCSS();
      } catch {
        rawValue = extractRawLessValue(valueNode);
      }
    }

    return {
      key: key.startsWith('@') || needsNumericCustomPropertyAlias(key) ? key : convertHyphenToCamel(key),
      value: rawValue + (declaration.important || ""),
    }
  }

  stringifyFeatureNode(value: Expression["value"][number] | Paren): string {
    // `(min-width: 400px)` 这类 Declaration；`(inline-size > 400px)` 是 QueryInParens，不能走 handleDeclaration。
    if (value.type === "Paren") {
      const inner = (value as Paren).value as Declaration | undefined;
      if (inner && (inner.type === "Declaration" || inner.name)) {
        try {
          const res = this.handleDeclaration(inner);
          return ` (${convertCamelToHyphen(res.key)}: ${res.value})`;
        } catch {
          // fall through
        }
      }
    }
    try {
      const css = typeof (value as Keyword).toCSS === "function" ? (value as Keyword).toCSS() : "";
      if (css) return css.startsWith(" ") ? css : ` ${css}`;
    } catch {
      // toCSS 在无 compress 上下文时可能抛错
    }
    const raw = extractRawLessValue((value as Paren).value ?? value);
    return raw ? ` ${raw}` : "";
  }

  handleMedia(media: Media) {
    // Less.js 把 @container 解析成独立的 Container 节点，结构和 Media 相同（features + rules）。
    const atKeyword = media.type === "Container" ? "@container" : "@media";
    const features = media.features.value.reduce<string>((features, expression: Expression) => {
      expression.value.forEach((value) => {
        features += this.stringifyFeatureNode(value);
      })
      return features;
    }, atKeyword);
    const { cssObj, cssObjs } = this.handleRules(media.rules);

    const value: CSSObj = { ...cssObj };
    cssObjs.forEach(({ key: k, value: v }) => {
      // 与 handleAtRule 保持一致：media 内部若出现裸 "&" 包裹层，直接拍平合并。
      // 否则 parse/stringify 循环会把 "@media { & { ... } }" 继续累积成 "&" 套娃。
      if (k === '&' && typeof v === 'object' && v !== null) {
        Object.assign(value, flattenAmpersandKeys(v));
      } else {
        value[k] = v;
      }
    });

    return {
      key: features,
      value,
    }
  }

  handleAtRule(atRule: AtRule) {
    const name = atRule.name;
    const value = atRule.value?.toCSS?.() ?? '';
    const { cssObj, cssObjs } = this.handleRules(atRule.rules);

    const combined: CSSObj = { ...cssObj };
    cssObjs.forEach(({ key: k, value: v }) => {
      // Flatten "&" root declarations (e.g. @font-face body wrapped in a root Ruleset)
      if (k === '&' && typeof v === 'object' && v !== null) {
        Object.assign(combined, flattenAmpersandKeys(v));
      } else {
        combined[k] = v;
      }
    });

    return {
      // Trim trailing space when value is empty (e.g. @font-face has no keyword value)
      key: value ? `${name} ${value}` : name,
      value: combined,
    }
  }
}

export const tryParseLess = (code: string, onError?: (error: unknown) => void): CSSObj | null => {
  const less = window.less;
  // null 明确表示解析/转换失败；合法空文件的结果仍然是 {}。
  let cssObj: CSSObj | null = null;

  const { sanitized, globalMap } = extractGlobals(code);

  try {
    // 写入只解析当前源码；禁止异步加载 @import，否则同步返回时结果仍为 null。
    (less as any).parse(sanitized, { processImports: false }, (error: any, output: any) => {
      if (error) {
        onError?.(error);
      } else {
        try {
          const parse = new Parse(output);
          const rawObj = parse.get();
          // 将 & 隐式根属性展开
          const flatObj: CSSObj = {};
          Object.entries(rawObj).forEach(([key, value]) => {
            if (key === "&") {
              Object.assign(flatObj, value);
            } else {
              flatObj[key] = value;
            }
          });
          cssObj = restoreGlobals(flatObj, globalMap);
        } catch (parseErr) {
          onError?.(parseErr);
        }
      }
    });
  } catch (error) {
    onError?.(error);
  }

  return cssObj;
};

// 普通样式编辑保持原接口：失败返回 {}，不自动删除错误规则。
export const parseLess = (code: string): CSSObj => tryParseLess(code) ?? {};

const formatCSSString = (cssObj: CSSObj, indent = "") => {
  let code = "";
  const entriesCSSObj = Object.entries(cssObj);
  const lastIndex = entriesCSSObj.length - 1;
  const declarationKeys = new Set<string>();
  const aliasOwners = new Map<string, string>();
  for (const [key, value] of entriesCSSObj) {
    if (typeof value === "object") continue;
    declarationKeys.add(getDeclarationOutputKey(key));
    if (needsNumericCustomPropertyAlias(key)) {
      // 若多个原名曾被折叠成同一旧名，保持旧逻辑的后写覆盖。
      aliasOwners.set(getLegacyCustomPropertyKey(key), key);
    }
  }

  entriesCSSObj.forEach(([key, value], index) => {
    if (typeof value === "object") {
      // 顶层规则之间空一行，嵌套规则之间只换行
      const prefix = !index ? "" : (indent === "" ? "\n\n" : "\n");
      if (key.startsWith('@import ')) {
        code += `${prefix}${indent}${key}`;
        return;
      }
      code += `${prefix}${indent}${key} {\n` +
        `${formatCSSString(value, indent + "  ")}` +
        `\n${indent}}`;
    } else {
      code += `${indent}${getDeclarationOutputKey(key)}: ${value};`;
      if (needsNumericCustomPropertyAlias(key)) {
        const alias = getLegacyCustomPropertyKey(key);
        // 显式旧名与上次写回生成的旧名都不重复写入。
        if (!declarationKeys.has(alias) && aliasOwners.get(alias) === key) {
          code += `\n${indent}${alias}: ${value};`;
        }
      }
      if (index !== lastIndex) code += "\n";
    }
  });

  return code;
};

export const stringifyLess = (cssObj: CSSObj) => {
  return formatCSSString(cssObj);
};

/** 只执行原规范化过程，分块和最终合并都调用它，避免失败后递归恢复。 */
const normalizeOnce = (code: string, onError?: (error: unknown) => void): string | null => {
  try {
    const cssObj = tryParseLess(code, onError);
    return cssObj === null ? null : stringifyLess(cssObj);
  } catch (error) {
    onError?.(error);
    return null;
  }
};

/** 导入规范化：网页快照保留顶层规则顺序，其他文件沿用整文件解析和分块恢复。 */
export const normalizeRestoreLess = (code: string, filePath = '(未知文件)'): string => {
  const mhtmlHeader = code.match(/^\/\* generated from [^\r\n]*\.(?:mhtml|mht) \*\/(?=\r?\n|$)/i)?.[0];
  if (!mhtmlHeader) {
    const normalized = normalizeOnce(code);
    if (normalized !== null) return normalized;
  }

  const blocks = splitTopLevelRules(code);
  if (!blocks) return code;

  const recovered: string[] = [];
  for (const [index, block] of blocks.entries()) {
    let error: unknown;
    const result = normalizeOnce(block, (cause) => { error = cause; });
    // 只在分块失败时告警，保留完整原文，便于定位如 @media �screen 这样的异常规则。
    if (result === null) {
      console.warn('[normalizeRestoreLess] 规则块规范化失败，分块恢复时跳过',
        { filePath, blockIndex: index + 1, error }, block);
    }
    if (result !== null && result.trim()) recovered.push(result);
  }
  if (!recovered.length) return code;

  const recoveredCss = recovered.join("\n\n");
  // 相同断点可能分布在基础样式两侧。合并到首次出现的位置会改变 CSS 层叠。
  if (mhtmlHeader) return `${mhtmlHeader}\n${recoveredCss}`;

  // .a { color: red }、.a { background: white } 单独输出仍是两个块。
  // 合并后再走原规范化，才能与编辑器的同名规则、同条件 @media 合并保持一致。
  // 终检失败保留原文件，不再分块重试，也不把失败误写为空文件。
  return normalizeOnce(recoveredCss) ?? code;
};
