import type { ChatModeContextBlocks } from '../../shared/contracts/chatModes';
import type {
  AgentMemoryDoc,
  AgentSkill,
  GeneralAgentConfig,
  ModelDirective,
  ModelRole,
} from '../types/onecore';

interface ProjectContextSource {
  name: string;
  description?: string;
  folderPath: string;
  folderPathinfo?: string[];
  folderSource: string;
  allowedTools?: string[];
}

interface ProjectContextWorkspace {
  plan?: { content?: string; progress?: number } | null;
  tasks: Array<{ status: string; id: string; title: string; description: string }>;
}

export interface AgentSystemContextInput {
  baseSystemPrompt: string;
  generalAgentConfig: Pick<GeneralAgentConfig, 'systemPrompt' | 'instructions' | 'behaviorSchema'>;
  enabledRoles: Array<Pick<ModelRole, 'name' | 'systemPrompt'>>;
  directives: Array<Pick<ModelDirective, 'enabled' | 'title' | 'instruction'>>;
  memoryDocs: Array<Pick<AgentMemoryDoc, 'filename' | 'content'>>;
  activeSkills: Array<Pick<AgentSkill, 'title' | 'triggerHint' | 'contentMarkdown'>>;
  agentOverride?: { roleName: string; systemPrompt?: string };
  project?: ProjectContextSource | null;
  projectAgentInstructions?: string;
  projectWorkspace?: ProjectContextWorkspace;
  projectFiles?: Array<{ path: string }>;
  useDirectGeneralChat?: boolean;
  useGeneralToolRuntime?: boolean;
  compactLocal?: boolean;
  includeSkills?: boolean;
  modeInstructions?: string;
  contextBlocks?: Partial<ChatModeContextBlocks>;
}

export function buildAgentSystemContext(input: AgentSystemContextInput): string {
  const basePrompt = input.baseSystemPrompt.trim();
  const configuredSystemPrompt = (input.generalAgentConfig.systemPrompt || '').trim();
  const blocks: ChatModeContextBlocks = {
    generalInstructions: input.contextBlocks?.generalInstructions ?? true,
    roles: input.contextBlocks?.roles ?? true,
    directives: input.contextBlocks?.directives ?? true,
    project: input.contextBlocks?.project ?? true,
    knowledge: input.contextBlocks?.knowledge ?? true,
    memory: input.contextBlocks?.memory ?? true,
    skills: input.contextBlocks?.skills ?? true,
  };
  const generalAgentInstructions = blocks.generalInstructions ? [
    configuredSystemPrompt && configuredSystemPrompt !== basePrompt ? '## Режим основного агента\n' + configuredSystemPrompt : '',
    input.generalAgentConfig.instructions ? '## Инструкции основного агента\n' + input.generalAgentConfig.instructions : '',
    input.generalAgentConfig.behaviorSchema ? '## Схема поведения основного агента\n' + input.generalAgentConfig.behaviorSchema : '',
  ].filter(Boolean).join('\n\n') : '';

  const agentInstructions = input.agentOverride
    ? [
        basePrompt,
        `## Назначенный агент-исполнитель: ${input.agentOverride.roleName}`,
        input.agentOverride.systemPrompt ?? '',
      ].filter(Boolean).join('\n\n')
    : [
        basePrompt,
        generalAgentInstructions,
        ...(blocks.roles && input.enabledRoles.length > 0
          ? [`## Активные инженерные роли\n${input.enabledRoles.map((role) => `### ${role.name}\n${role.systemPrompt}`).join('\n\n')}`]
          : []),
      ].filter(Boolean).join('\n\n');

  const maxFilesListed = input.compactLocal ? 20 : 50;
  const maxMemoryChars = input.compactLocal ? 300 : 800;
  const includeSkills = input.includeSkills !== false && blocks.skills;

  const projectContext = blocks.project && input.project && !input.useDirectGeneralChat
    ? [
        ...(!input.useGeneralToolRuntime && input.projectAgentInstructions ? [input.projectAgentInstructions] : []),
        `## Активный проект: ${input.project.name}`,
        `Описание: ${input.project.description || 'не задано'}`,
        `Рабочая папка: ${input.project.folderPath}`,
        ...(input.project.folderPathinfo?.length ? [`Информационные папки (только чтение): ${input.project.folderPathinfo.map((folder, index) => `@info-${index + 1}:: ${folder}`).join('; ')}`] : []),
        `Источник проекта: ${input.project.folderSource}`,
        `Разрешённые инструменты: ${input.project.allowedTools?.join(', ') || 'read_file, write_file, run_command, git, search_code'}`,
        ...(!input.compactLocal ? [`План: ${input.projectWorkspace?.plan?.content ?? 'не создан'} (${input.projectWorkspace?.plan?.progress ?? 0}%)`] : []),
        `Задачи: ${input.projectWorkspace?.tasks.slice(0, input.compactLocal ? 5 : 15).map((task) => `- [${task.status}] ${task.id}: ${task.title}`).join('\n') || 'нет задач'}`,
        `Файлы проекта (${input.projectFiles?.length ?? 0}): ${input.projectFiles?.map((file) => file.path).slice(0, maxFilesListed).join(', ') || 'нет файлов'}${input.projectFiles && input.projectFiles.length > maxFilesListed ? ` ... и ещё ${input.projectFiles.length - maxFilesListed} файлов` : ''}`,
      ].join('\n')
    : '';

  const directivesContext = blocks.directives
    ? input.directives
        .filter((directive) => directive.enabled)
        .map((directive) => `## Правило: ${directive.title}\n${directive.instruction}`)
        .join('\n\n')
    : '';

  const memoryContext = blocks.memory
    ? input.memoryDocs
        .map((doc) => `### ${doc.filename}\n${doc.content.slice(0, maxMemoryChars)}`)
        .join('\n\n')
    : '';

  const skillsContext = includeSkills && input.activeSkills.length > 0
    ? `### Активные навыки\n${input.activeSkills.map((skill) => `#### ${skill.title}\nТриггер: ${skill.triggerHint}\n${skill.contentMarkdown}`).join('\n\n')}`
    : '';

  return [
    agentInstructions,
    input.modeInstructions?.trim() ? input.modeInstructions.trim() : '',
    directivesContext,
    projectContext,
    memoryContext,
    skillsContext,
  ].filter(Boolean).join('\n\n');
}
