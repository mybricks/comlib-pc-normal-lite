import type { StyleContextProps } from '../../style/context';
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { genSvgReplacer, registerSvgAppliedCallback, applyRawSvg } from '../../styleProxy';
import IconLibraryModal from '../IconLibraryModal';
import { DownloadIcon, UploadIcon } from '../../icons/ai-img';
import * as styles from './style.lazy.less';
import { getLazyCss } from '../../../lowcodeView/utils/css';
import lang from '../i18n';

const css = getLazyCss(styles);

// ─── helpers ──────────────────────────────────────────────────────────────────

function normalizeSvgSize(svgHtml: string, size = 48): string {
  const svg = new DOMParser().parseFromString(svgHtml, 'text/html').querySelector('svg');
  if (!svg) return svgHtml;
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  // 画布预览会写入内联 !important，需在副本上覆盖定位和尺寸。
  svg.style.setProperty('position', 'static', 'important');
  svg.style.setProperty('width', `${size}px`, 'important');
  svg.style.setProperty('height', `${size}px`, 'important');
  return svg.outerHTML;
}

function applySvgPreviewStyles(source: SVGElement, preview: SVGElement, comId: string) {
  // 例如 .card .chart rect { fill: var(--blue) } 在侧栏缺少 .card。
  // 在画布上匹配规则，记录每个子节点声明过的属性，保留预览根节点的 48px 尺寸。
  const properties = new Map<Element, Set<string>>();
  function collect(rules: CSSRuleList) {
    for (const rule of rules) {
      if (rule instanceof CSSStyleRule) {
        source.querySelectorAll(rule.selectorText).forEach(node => {
          const names = properties.get(node) ?? new Set<string>();
          for (const name of rule.style) names.add(name);
          properties.set(node, names);
        });
      } else if (rule instanceof CSSGroupingRule) {
        if (rule instanceof CSSMediaRule && !window.matchMedia(rule.conditionText).matches) continue;
        if (rule instanceof CSSSupportsRule && !CSS.supports(rule.conditionText)) continue;
        collect(rule.cssRules);
      }
    }
  }

  // 例如 u_ERZX1_pages_Chart_index__module__less 和 u_ERZX1_global__less 都属于当前项目。
  // 沿用画布注入样式时的 ID 前缀，避免把宿主的 * { box-sizing: border-box } 写进普通图标。
  const root = source.getRootNode() as Document | ShadowRoot;
  const projectStyles = root.querySelectorAll<HTMLStyleElement>(`style[id^="${CSS.escape(comId)}_"]`);
  for (const { sheet } of projectStyles) {
    if (sheet && !sheet.disabled) collect(sheet.cssRules);
  }
  if (!properties.size) return;

  // 例如 <rect> 在画布上是蓝色、预览中是 none，只给副本补上浏览器算出的蓝色。
  // 先读完再写，避免逐根柱子触发样式重算。两边相同的 currentColor 图标保持原样。
  const copies = preview.querySelectorAll<SVGElement>('*');
  const changes: [SVGElement, string, string][] = [];
  source.querySelectorAll('*').forEach((node, index) => {
    const names = properties.get(node);
    if (!names) return;
    const original = window.getComputedStyle(node);
    const copy = copies[index];
    const current = window.getComputedStyle(copy);
    names.forEach(name => {
      const value = original.getPropertyValue(name);
      if (value !== current.getPropertyValue(name)) changes.push([copy, name, value]);
    });
  });
  for (const [copy, name, value] of changes) copy.style.setProperty(name, value);
}

function getSvgComputedColor(el: Element | null): string | undefined {
  if (!el) return undefined;
  const style = window.getComputedStyle(el);
  const fill = style.getPropertyValue('fill');
  if (fill && fill !== 'none' && fill !== 'auto' && !fill.startsWith('url')) return fill;
  return style.getPropertyValue('color') || undefined;
}

function downloadSvg(svg: string): void {
  const objectUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = 'icon.svg';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

// ─── SvgPreview ───────────────────────────────────────────────────────────────

function SvgPreview({ svgHtml, color }: { svgHtml: string; color: string | undefined }) {
  if (!svgHtml) return null;
  return (
    <div className={css.preview}>
      <div
        className={css.previewInner}
        style={{ color }}
        dangerouslySetInnerHTML={{ __html: normalizeSvgSize(svgHtml) }}
      />
    </div>
  );
}

// ─── SvgEditorPanel ──────────────────────────────────────────────────────────


function SvgEditorPanel({ editConfig, comId, context }: { editConfig: any; comId: string } & StyleContextProps) {
  const svgReplacer = React.useMemo(() => genSvgReplacer({ context }), [context]);
  const svgEle = editConfig.editConfig?.ele as SVGElement | null;
  // 存在代码标注，则代表 svg 是真实存在代码里的，否则可能是引入的三方库
  const isSvgElement = !!svgEle?.dataset.loc;
  const [pickerOpen, setPickerOpen] = useState(false);
  // 例如用 <circle fill="red" /> 替换柱状图，预览和下载都使用上传原文，不再套用柱子的样式。
  const [replacedSvg, setReplacedSvg] = useState<string | null>(null);
  const currentSvgHtml = replacedSvg ?? svgEle?.outerHTML ?? '';
  const [svgColor] = useState<string | undefined>(() => getSvgComputedColor(svgEle));
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // 例如 .bar { fill: blue } 只补到当前面板的图表预览，不影响上传、下载按钮里的 SVG。
    if (!svgEle || replacedSvg !== null) return;
    const preview = panelRef.current?.querySelector<SVGElement>(`.${css.previewInner} svg`);
    if (preview) applySvgPreviewStyles(svgEle, preview, comId);
  }, [svgEle, replacedSvg, currentSvgHtml, comId]);

  useEffect(() => {
    registerSvgAppliedCallback(setReplacedSvg);
    return () => registerSvgAppliedCallback(null);
  }, []);

  const syntheticParams = {
    focusArea: isSvgElement ? svgEle : svgEle?.closest('[data-loc]'),
    id: comId,
  };

  return (
    <div ref={panelRef} className={css.panel}>
      <SvgPreview svgHtml={currentSvgHtml} color={svgColor} />
      <div className={css.btnRow}>
        <button
          type="button"
          className={css.btn}
          data-mybricks-tip={lang.selectFromIconLibraryTip}
          onClick={() => setPickerOpen(true)}
        >
          {lang.selectFromIconLibrary}
        </button>
        <button
          type="button"
          aria-label={lang.uploadSvg}
          data-mybricks-tip={JSON.stringify({ content: lang.uploadSvg, position: 'left' })}
          onClick={() => svgReplacer.set(syntheticParams)}
          style={{
            flexShrink: 0,
            width: 26,
            height: 26,
            padding: 4,
            boxSizing: 'border-box',
            border: '1px solid var(--mybricks-border-color-main, #ddd)',
            borderRadius: 6,
            backgroundColor: 'var(--mybricks-bg-color-main, #fff)',
            cursor: 'pointer',
          }}
        >
          <UploadIcon style={{ display: 'block', width: '100%', height: '100%' }} />
        </button>
        {currentSvgHtml && (
          <button
            type="button"
            aria-label={lang.downloadSvg}
            data-mybricks-tip={JSON.stringify({ content: lang.downloadSvg, position: 'left' })}
            onClick={() => downloadSvg(currentSvgHtml)}
            style={{
              flexShrink: 0,
              width: 26,
              height: 26,
              padding: 4,
              boxSizing: 'border-box',
              border: '1px solid var(--mybricks-border-color-main, #ddd)',
              borderRadius: 6,
              backgroundColor: 'var(--mybricks-bg-color-main, #fff)',
              cursor: 'pointer',
            }}
          >
            <DownloadIcon style={{ display: 'block', width: '100%', height: '100%' }} />
          </button>
        )}
      </div>
      <IconLibraryModal
        context={context}
        visible={pickerOpen}
        params={syntheticParams}
        comId={comId}
        applyFn={applyRawSvg}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );
}

// ─── export ───────────────────────────────────────────────────────────────────

export function buildSvgEditorItems(comId: string, { context }: StyleContextProps) {
  return [
    {
      title: lang.iconEditorTitle,
      type: 'editorRender',
      options: {
        render(editConfig: any) {
          return <SvgEditorPanel editConfig={editConfig} comId={comId} context={context} />;
        },
      },
    },
  ];
}
