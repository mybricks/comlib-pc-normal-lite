import type { StyleContextProps } from '../style/context';
import React, { useState, useEffect } from 'react';
import { RequirementViewModal } from '../../../utils/requirement-view';
import { config } from '../../context';
import type { Props, FigmaImportItem } from '../types';
import IconLibraryModal from './IconLibraryModal';
import * as styles from './style.lazy.less';
import { getLazyCss } from "../../lowcodeView/utils/css";
import lang from './i18n';

const css = getLazyCss(styles)

export interface ExportCodeProps extends Props {
  context: StyleContextProps['context'] & Pick<typeof import('../../context').default, 'getCanvasList'>;
}

function ProjectActionsBar({ comId, props }: { comId: string; props: ExportCodeProps }) {
  const { context } = props;
  const [prdVisible, setPrdVisible] = useState(false);
  const [iconLibVisible, setIconLibVisible] = useState(false);
  const runtimeConfig = context.config ?? config
  const showPrdDocumentButton = runtimeConfig.getShowPrdDocumentButton();
  const showSettingIconLibraryButton = runtimeConfig.getShowSettingIconLibraryButton()

  const compiled = React.useMemo(() => {
    const files = context.component?.params?.data?.files;
    if (!files) return null;
    try {
      return (files as any[]).find((f: any) => f.fileName === 'requirement.md')?.compiled ?? null;
    } catch {
      return null;
    }
  }, [comId, context]);

  useEffect(() => {
    const events = context.component?.events as any;
    const handler = () => setPrdVisible(true);
    events.on('openDocs', handler, false);
    return () => events.off('openDocs', handler);
  }, [comId, context]);

  return (
    <div className={css.actionsBar}>
      {showPrdDocumentButton && compiled && (
        <button type="button" className={css.actionBtn} onClick={() => setPrdVisible(true)}>
          查看PRD文档
        </button>
      )}
      {showSettingIconLibraryButton && <button type="button" className={css.actionBtn} onClick={() => setIconLibVisible(true)}>
        {lang.iconLibrarySettings}
      </button>}
      {prdVisible && compiled && (
        <RequirementViewModal compiled={compiled} onClose={() => setPrdVisible(false)} />
      )}
      <IconLibraryModal
        context={context}
        visible={iconLibVisible}
        params={props}
        comId={comId}
        mode="manage"
        onClose={() => setIconLibVisible(false)}
      />
    </div>
  );
}

export function buildExportCodeConfig(props: ExportCodeProps) {
  const { context } = props;
  const expand: any[] = []

  const mode = (context.config ?? config).getFrontendMode()

  if (mode !== 'gui_card') {
    expand.push({
      title: 'Figma',
      type: 'figma',
      value: {
        get() {
          return {
            getCanvasList: () => context.getCanvasList(),
            onSync: (items: FigmaImportItem[], rootEl?: Element | null) => {}
          };
        },
      },
    })
  }

  return [
    {
      title: '',
      type: 'editorRender',
      options: {
        render: () => <ProjectActionsBar comId={props.id} props={props} />,
      },
    },
    ...expand
    // {
    //   title: '导出',
    //   items: [
    //     {
    //       title: '代码',
    //       type: 'editorRender',
    //       options: {
    //         render: () => <ExportCodePanel comId={props.id} data={props.data} />,
    //       },
    //     },
    //   ],
    // },
    // {
    //   type: 'themes',
    //   value: {
    //     get(params: any) {
    //       if (params.data._themesModified) {
    //         return params.data.themes;
    //       }
    //       const projectThemes = globalContext.projectConfig.themes;
    //       return (projectThemes && projectThemes.length > 0) ? projectThemes : params.data.themes;
    //     },
    //     set(params: any, themes: any) {
    //       params.data._themesModified = true;
    //       params.data.themes = themes;
    //     },
    //   },
    // },
  ];
}
