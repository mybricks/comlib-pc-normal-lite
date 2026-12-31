import YAML from 'yaml';

export interface CanvasSkillFile {
  /** 相对于技能目录的路径，如 "SKILL.md"、"scripts/set.js"。 */
  path: string;
  content: string;
}

export interface CanvasSkill {
  name: string;
  displayName?: string;
  description?: string;
  /** 技能目录内的文件列表；未提供 SKILL.md 时自动生成。 */
  files?: CanvasSkillFile[];
  /** 可通过 call_skill_func 调用的方法集合。 */
  scripts?: Record<string, (...args: any[]) => any>;
}

export function getSkillDescription(skill: CanvasSkill): string {
  const skillMd = skill.files?.find(file => file.path === 'SKILL.md');
  const frontmatter = skillMd?.content.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  if (frontmatter) {
    const metadata = YAML.parse(frontmatter[1]);
    if (typeof metadata?.description === 'string') return metadata.description;
  }
  return skill.description ?? skill.displayName ?? skill.name;
}

function createValidationError(message: string) {
  const error = new Error(message);
  error.name = 'ToolValidationError';
  return error;
}

function normalizeArgs(args: unknown): any[] {
  if (args === undefined || args === null) return [];
  if (Array.isArray(args)) return args;
  if (typeof args === 'object') return Object.values(args as Record<string, unknown>);
  return [args];
}

function buildMethodsSection(skill: CanvasSkill): string {
  const scripts = Object.keys(skill.scripts ?? {});
  if (!scripts.length) return '';
  return [
    '## 可用方法',
    '',
    ...scripts.map(name => `- \`${name}\``),
    '',
    '通过 `call_skill_func` 工具调用，参数：`{ skill, func, args }`。',
  ].join('\n');
}

function buildSkillMd(skill: CanvasSkill): string {
  const frontmatter = [
    '---',
    `name: ${skill.name}`,
    `description: ${skill.description ?? skill.displayName ?? skill.name}`,
    '---',
  ].join('\n');
  const methods = buildMethodsSection(skill);
  const body = [
    `# ${skill.displayName ?? skill.name}`,
    '',
    skill.description ?? '',
    '',
    ...(methods ? [methods] : []),
  ].join('\n');
  return `${frontmatter}\n\n${body}\n`;
}

/** 将外部 Skill 转为 plugin-ai 的 SkillFile：保留全部 files，并为 SKILL.md 注入可用方法。 */
export function toSkillFile(skill: CanvasSkill) {
  const files = (skill.files ?? []).map(file => ({ ...file }));
  const methods = buildMethodsSection(skill);
  const skillMd = files.find(file => file.path === 'SKILL.md');
  if (!skillMd) {
    files.unshift({ path: 'SKILL.md', content: buildSkillMd(skill) });
  } else if (methods) {
    skillMd.content = `${skillMd.content.trimEnd()}\n\n${methods}\n`;
  }
  return {
    name: skill.name,
    ...(skill.displayName ? { displayName: skill.displayName } : {}),
    files,
  };
}

export function createCallSkillFuncsTool(source: readonly CanvasSkill[] | (() => readonly CanvasSkill[])) {
  const getSkills = typeof source === 'function' ? source : () => source;
  const getSkill = (name: string) => new Map(getSkills().map(skill => [skill.name, skill])).get(name);

  return [
    {
      name: 'call_skill_func',
      title: '调用 Skill 内方法',
      get description() {
        // const catalog = getSkills().map(skill => {
        //   const funcs = Object.keys(skill.scripts ?? {});
        //   return `- ${skill.name}：${funcs.length ? funcs.join('、') : '（无）'}`;
        // }).join('\n');
        // return `可以通过参数调用 Skill 内方法。可用的方法：\n${catalog || '（无）'}`;
        return `可以通过参数调用 Skill 内方法。`
      },
      get parameters() {
        return {
          type: 'object',
          properties: {
            skill: {
              type: 'string',
              description: 'Skill 名称',
              // enum: getSkills().map(skill => skill.name)
            },
            func: { type: 'string', description: '要调用的方法名' },
            args: { type: 'object', description: '方法参数，按顺序或对象传入' },
          },
          required: ['skill', 'func'],
        };
      },
      validate(params: any) {
        if (!params || typeof params.skill !== 'string' || !params.skill) {
          throw createValidationError('skill 必须是非空字符串');
        }
        if (typeof params.func !== 'string' || !params.func) {
          throw createValidationError('func 必须是非空字符串');
        }
        const skill = getSkill(params.skill);
        if (!skill) throw createValidationError(`未知 Skill：${params.skill}`);
        if (!skill.scripts?.[params.func]) {
          throw createValidationError(`Skill ${params.skill} 中不存在方法：${params.func}`);
        }
      },
      async execute(params: any) {
        const skill = getSkill(params.skill)!;
        try {
          const result = await skill.scripts![params.func](...normalizeArgs(params.args));
          return {
            output: typeof result === 'string' ? result : JSON.stringify(result ?? null),
            metadata: { skill: params.skill, func: params.func },
          };
        } catch (error) {
          return {
            output: `调用 ${params.skill}.${params.func} 失败：${error instanceof Error ? error.message : String(error)}`,
            metadata: { skill: params.skill, func: params.func, error: true },
          };
        }
      },
    },
  ];
}

export function createCanvasSkillPlugin(getSkills: () => readonly CanvasSkill[]) {
  return {
    name: 'canvas-nodes',
    description: '画布节点 Skill 脚本工具',
    tools: createCallSkillFuncsTool(getSkills),
  };
}
