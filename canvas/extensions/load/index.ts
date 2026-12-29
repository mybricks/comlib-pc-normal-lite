import canvasContext from '../../global/canvasContext';
import type { ComponentRecord } from '../../global/component-data';
import { registerSandbox } from '../../global/sandbox';
import { createCanvasSkillPlugin } from './skill-plugin';
import { getExtensionSkills, registerExtensionSkills } from '../../global/extension-nodes';
import type { ExtensionSkill } from '../../global/extension-nodes';

export type { CanvasSkill, CanvasSkillFile } from './skill-plugin';
export { createCallSkillFuncsTool, toSkillFile } from './skill-plugin';

export interface CanvasData {
  /** 尚未归属组件的项目文件。 */
  unassignedFiles: Array<{ fileName: string; source: string; [key: string]: any }>;
  /** key：组件 ID；集中保存归属和双向连接。 */
  components: Record<string, ComponentRecord>;
  /** 响应式对象允许按需扩展其他字段。 */
  [key: string]: any;
}

export interface LoadParams {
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
  lock: (...args: any) => any
  unlock: (...args: any) => any
  listen?: (callback: (type: string, params: unknown) => void) => void;
}

/** 迁移旧存档中的画布关联和连接，清理历史组件数据缓存。 */
export function migrateCanvasData(data: Partial<CanvasData>): CanvasData {
  data.unassignedFiles ??= [];
  for (const file of data.files ?? []) {
    if (!data.unassignedFiles!.some(item => item.fileName === file.fileName)) data.unassignedFiles!.push(file);
  }
  delete data.files;
  data.components ??= {};
  const legacyCanvasIds = data.componentCanvasIds ?? {};
  for (const id of Object.keys(legacyCanvasIds)) {
    data.components[id] ??= {
      canvasId: legacyCanvasIds[id],
      inputs: [],
      outputs: [],
    };
  }
  delete data.componentCanvasIds;
  delete data.componentDataSources;
  for (const component of Object.values(data.components)) {
    delete (component as ComponentRecord & { data?: unknown }).data;
    component.inputs ??= [];
    component.outputs ??= [];
  }
  return data as CanvasData;
}

export default async function(params: LoadParams) {
  console.log("@load:start", params)
  const lingstyleSkills = typeof window !== 'undefined'
    ? (window as Window & { LINGSTYLE_SKILLS?: ExtensionSkill[] }).LINGSTYLE_SKILLS
    : undefined;
  registerExtensionSkills(params.skills, lingstyleSkills);
  canvasContext.setLoadParams({ ...params, data: migrateCanvasData(params.data) });
  canvasContext.createManifestComponents();

  const skills = getExtensionSkills();
  console.log('registerSandbox:skills', skills)
  const plugin = createCanvasSkillPlugin(skills);
  console.log('registerSandbox:plugin', plugin)
  console.log("@load:finish")

  return registerSandbox({ plugins: [plugin] });
}
