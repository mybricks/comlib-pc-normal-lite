import type { CanvasSlot } from '../../global/canvas-config';
import canvasContext from '../../global/canvasContext';
import type { ComponentRecord } from '../../global/component-data';
import { registerSandbox } from '../../global/sandbox';
import { createCanvasSkillPlugin } from './skill-plugin';
import { getExtensionSkills, registerExtensionSkills } from '../../global/extension-nodes';
import type { ExtensionSkill } from '../../global/extension-nodes';

export type { CanvasSkill, CanvasSkillFile } from './skill-plugin';
export { createCallSkillFuncsTool, toSkillFile } from './skill-plugin';

export interface CanvasData {
  /** 项目完整文件系统，source 使用 URI 编码，路径相对项目根目录。 */
  files: Array<{ fileName: string; source: string; [key: string]: any }>;
  /** key：组件 ID；集中保存归属、组件自身数据和双向连接。 */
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
    createSlot: (params: CanvasSlot) => { comId: string }
    /**
     * 删除组件
     */
    deleteSlot: (params: {
      comId: string
    }) => void
  }
}

/** 迁移旧存档，保留组件数据对象的引用；新结构优先。 */
export function migrateCanvasData(data: Partial<CanvasData>): CanvasData {
  data.files ??= [];
  data.components ??= {};
  const legacyCanvasIds = data.componentCanvasIds ?? {};
  const legacyData = data.componentDataSources ?? {};
  for (const id of new Set([...Object.keys(legacyCanvasIds), ...Object.keys(legacyData)])) {
    data.components[id] ??= {
      canvasId: legacyCanvasIds[id],
      data: legacyData[id],
      inputs: [],
      outputs: [],
    };
  }
  delete data.componentCanvasIds;
  delete data.componentDataSources;
  for (const component of Object.values(data.components)) {
    component.inputs ??= [];
    component.outputs ??= [];
  }
  return data as CanvasData;
}

function loadScript(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load script: ${url}`));
    document.head.appendChild(script);
  });
}

async function loadResources(): Promise<void> {
  await loadScript('https://assets.mybricks.world/fangzhou/pub/skills/435995a3-b32a-4d78-9dbf-19606fc48341/skill-3najoeqp35cqwmlc-v3.umd.js');
}

export default async function(params: LoadParams) {
  console.log("@load:start", params)
  await loadResources()
  return initialize(params);
}

function initialize(params: LoadParams) {
  const { data } = params;
  const lingstyleSkills = typeof window !== 'undefined'
    ? (window as Window & { LINGSTYLE_SKILLS?: ExtensionSkill[] }).LINGSTYLE_SKILLS
    : undefined;
  registerExtensionSkills(params.skills, lingstyleSkills);
  canvasContext.setComponentDataSource(migrateCanvasData(data), params.apiSet);
  canvasContext.createManifestComponents();

  const skills = getExtensionSkills();
  // console.log('skills', skills)

  const plugin = createCanvasSkillPlugin(skills);

  // console.log('plugin', plugin)

  console.log("@load:finish")

  return registerSandbox({ plugins: [plugin] });
}
