import type { StyleContextProps } from '../../style/context';
import React from 'react';
import { applyRawSvg } from '../../styleProxy';
import * as styleNS from './style.lazy.less';
import { getLazyCss } from '../../../lowcodeView/utils/css';

const css = getLazyCss(styleNS);
import type { DumpIconItem } from './utils';

export default function IconItem({
  context,
  icon,
  params,
  onClose,
}: StyleContextProps & {
  icon: DumpIconItem;
  params: any;
  onClose: () => void;
}) {
  return (
    <button
      type="button"
      className={css.iconItem}
      title={icon.name}
      onClick={() => {
        applyRawSvg(params, icon.svg, { context });
        onClose();
      }}
    >
      <div className={css.iconItemSvg} dangerouslySetInnerHTML={{ __html: icon.svg }} />
      <span className={css.iconItemName}>{icon.name}</span>
    </button>
  );
}
