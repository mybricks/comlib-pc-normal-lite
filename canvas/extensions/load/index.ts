import canvasContext from '../../global/canvasContext';
import { getAgentExtensionSkills, registerSandbox } from '../../global/sandbox';
import { createCanvasSkillPlugin, parseCanvasSkill } from './skill-plugin';
import { registerExtensionSkills } from '../../global/extension-nodes';
import type { ExtensionSkill } from '../../global/extension-nodes';

export type { CanvasSkill, CanvasSkillFile } from './skill-plugin';

declare global {
  interface Window {
    LINGSTYLE_SKILLS?: ExtensionSkill[];
  }
}
export { createCallSkillFuncsTool, toSkillFile } from './skill-plugin';

export interface CanvasData {
  /** 尚未归属组件的项目文件。 */
  unassignedFiles: Array<{ fileName: string; source: string; [key: string]: any }>;
  /** 响应式对象允许按需扩展其他字段。 */
  [key: string]: any;
}

export interface LoadParams {
  /** 初始化的模式 */
  mode: 'design' | 'runtime'
  data: Partial<CanvasData>;
  /** 外部注入的 Skill 列表。 */
  skills?: ExtensionSkill[];
  apiSet: {
    /** title 可以从 canvas.yaml 的 title 取。 */
    nodeCreate: (params: { type: string; comNS: string; title: string }) => { comId: string }
    /**
     * 删除组件
     */
    nodeDelete: (params: {
      comId: string
    }) => void
    /** 创建 节点fromComId 到 节点toComId 的连接 */
    relationCreate: (params: {
      fromComId: string;
      toComId: string
    }) => void
    /** 删除 节点fromComId 到 节点toComId 的连接 */
    relationDelete: (params: {
      fromComId: string;
      toComId: string
    }) => void
  }
  /** 画布的一些信息 */
  canvas: {
    slots: Array<{
      comId: string
    }>
  }
  lock: (...args: any) => any
  unlock: (...args: any) => any
  listen?: (callback: (type: string, params: unknown) => void) => void;
}

export function initializeCanvasData(data: Partial<CanvasData>): CanvasData {
  data.unassignedFiles ??= [];
  return data as CanvasData;
}

export default async function(params: LoadParams) {
  console.log("@load:start", params)
  let lingstyleSkills = window.LINGSTYLE_SKILLS;

  if (lingstyleSkills) {
    lingstyleSkills = lingstyleSkills.map(({ files, scripts, id, ui }) => {
      return {
        files, scripts, id, ui
      }
    })
  }

  registerExtensionSkills(params.skills, lingstyleSkills);
  // 宿主节点随后注册自身文件，避免把尚未注册的节点清单误当成新画布创建。
  canvasContext.setLoadParams({ ...params, data: initializeCanvasData(params.data) });

  const plugin = createCanvasSkillPlugin(getAgentExtensionSkills);
  console.log("@load:finish", plugin)

  // @ts-ignore
  return registerSandbox({ plugins: [plugin] });
}
