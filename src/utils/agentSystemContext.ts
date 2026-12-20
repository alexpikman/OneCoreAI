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
  includeProjectRuntime?: boolean;
  includeToolSchemas?: boolean;
  compactLocal?: boolean;
  includeSkills?: boolean;
  modeInstructions?: string;
  contextBlocks?: Partial<ChatModeContextBlocks>;
}

export type AgentSystemContextSectionId =
  | 'core'
  | 'generalInstructions'
  | 'roles'
  | 'agentOverride'
  | 'modeInstructions'
  | 'directives'
  | 'toolRuntimeInstruction'
  | 'project'
  | 'projectRuntime'
  | 'knowledge'
  | 'authority'
  | 'runtimeSafety'
  | 'toolSchemas'
  | 'memory'
  | 'skills';

export interface AgentSystemContextSection {
  id: AgentSystemContextSectionId;
  title: string;
  source: string;
  scope: 'client' | 'server' | 'provider';
  enabled: boolean;
  content: string;
}

export function buildAgentSystemContextSections(input: AgentSystemContextInput): AgentSystemContextSection[] {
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
  const generalAgentInstructions = [
    configuredSystemPrompt && configuredSystemPrompt !== basePrompt ? '## Режим основного агента\n' + configuredSystemPrompt : '',
    input.generalAgentConfig.instructions ? '## Инструкции основного агента\n' + input.generalAgentConfig.instructions : '',
    input.generalAgentConfig.behaviorSchema ? '## Схема поведения основного агента\n' + input.generalAgentConfig.behaviorSchema : '',
  ].filter(Boolean).join('\n\n');
  const assignedAgentInstructions = input.agentOverride
    ? [
        `## Назначенный агент-исполнитель: ${input.agentOverride.roleName}`,
        input.agentOverride.systemPrompt ?? '',
      ].filter(Boolean).join('\n\n')
    : '';

  const maxFilesListed = input.compactLocal ? 20 : 50;
  const maxMemoryChars = input.compactLocal ? 300 : 800;
  const includeSkills = input.includeSkills !== false && blocks.skills;

  const projectContext = input.project && blocks.project && !input.useDirectGeneralChat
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

  const directivesContext = input.directives
    .filter((directive) => directive.enabled)
    .map((directive) => `## Правило: ${directive.title}\n${directive.instruction}`)
    .join('\n\n');
  const memoryContext = input.memoryDocs
    .map((doc) => `### ${doc.filename}\n${doc.content.slice(0, maxMemoryChars)}`)
    .join('\n\n');
  const skillsContext = includeSkills && input.activeSkills.length > 0
    ? `### Активные навыки\n${input.activeSkills.map((skill) => `#### ${skill.title}\nТриггер: ${skill.triggerHint}\n${skill.contentMarkdown}`).join('\n\n')}`
    : '';

  return [
    { id: 'core', title: 'CORE · базовая личность', source: 'GENERAL_AGENT_SYSTEM_PROMPT', scope: 'client', enabled: true, content: basePrompt },
    {
      id: 'generalInstructions',
      title: 'Инструкции основного агента',
      source: 'GeneralAgentConfig',
      scope: 'client',
      enabled: !input.agentOverride && blocks.generalInstructions,
      content: !input.agentOverride && blocks.generalInstructions ? generalAgentInstructions : '',
    },
    {
      id: input.agentOverride ? 'agentOverride' : 'roles',
      title: input.agentOverride ? `Агент · ${input.agentOverride.roleName}` : 'Активные роли',
      source: input.agentOverride ? 'agentOverride' : 'enabledRoles',
      scope: 'client',
      enabled: input.agentOverride ? true : blocks.roles,
      content: input.agentOverride
        ? assignedAgentInstructions
        : blocks.roles && input.enabledRoles.length > 0
          ? `## Активные инженерные роли\n${input.enabledRoles.map((role) => `### ${role.name}\n${role.systemPrompt}`).join('\n\n')}`
          : '',
    },
    {
      id: 'modeInstructions',
      title: 'Инструкции выбранного режима',
      source: 'ChatModesConfig.instructions',
      scope: 'client',
      enabled: Boolean(input.modeInstructions?.trim()),
      content: input.modeInstructions?.trim() ?? '',
    },
    {
      id: 'directives',
      title: 'Системные указания',
      source: 'ModelDirective',
      scope: 'client',
      enabled: blocks.directives,
      content: blocks.directives ? directivesContext : '',
    },
    {
      id: 'toolRuntimeInstruction',
      title: 'Инструкции инструментального runtime',
      source: 'useOneCoreStore.ts · toolRuntimeInstruction',
      scope: 'client',
      enabled: Boolean(input.useGeneralToolRuntime),
      content: '',
    },
    {
      id: 'knowledge',
      title: 'Каталог базы знаний',
      source: 'server/agentOrchestrator.ts · approved knowledge catalog',
      scope: 'server',
      enabled: blocks.knowledge,
      content: '',
    },
    {
      id: 'project',
      title: 'Метаданные активного проекта',
      source: 'project context provider',
      scope: 'client',
      enabled: blocks.project && Boolean(input.project) && !input.useDirectGeneralChat,
      content: projectContext,
    },
    {
      id: 'projectRuntime',
      title: 'Автопрочитанный контекст проекта',
      source: 'server/agentOrchestrator.ts · readInitialProjectContext',
      scope: 'server',
      enabled: blocks.project && Boolean(input.project) && input.includeProjectRuntime !== false,
      content: '',
    },
    {
      id: 'authority',
      title: 'Полномочия и разрешения',
      source: 'agentOrchestrator · Permission Manager · Runtime Guard',
      scope: 'server',
      enabled: true,
      content: '',
    },
    {
      id: 'runtimeSafety',
      title: 'Безопасность и достоверность выполнения',
      source: 'agentOrchestrator · lifecycle and truthfulness guidance',
      scope: 'server',
      enabled: true,
      content: '',
    },
    {
      id: 'toolSchemas',
      title: 'Схемы инструментов',
      source: 'buildTools() · provider tool definitions',
      scope: 'provider',
      enabled: input.includeToolSchemas === true,
      content: '',
    },
    {
      id: 'memory',
      title: 'Память',
      source: 'AgentMemoryDoc',
      scope: 'client',
      enabled: blocks.memory,
      content: blocks.memory ? memoryContext : '',
    },
    {
      id: 'skills',
      title: 'Активные навыки',
      source: 'AgentSkill / SKILL.md',
      scope: 'client',
      enabled: includeSkills,
      content: skillsContext,
    },
  ];
}

export function buildAgentSystemContext(input: AgentSystemContextInput): string {
  return buildAgentSystemContextSections(input)
    .filter((section) => section.enabled && section.content.trim())
    .map((section) => section.content)
    .join('\n\n');
}
