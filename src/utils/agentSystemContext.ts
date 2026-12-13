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
}

export function buildAgentSystemContext(input: AgentSystemContextInput): string {
  const generalAgentInstructions = [
    '## Режим основного агента',
    input.generalAgentConfig.systemPrompt,
    '## Инструкции основного агента',
    input.generalAgentConfig.instructions,
    '## Схема поведения основного агента',
    input.generalAgentConfig.behaviorSchema,
  ].join('\n\n');

  const agentInstructions = input.agentOverride
    ? [
        input.baseSystemPrompt,
        `## Назначенный агент-исполнитель: ${input.agentOverride.roleName}`,
        input.agentOverride.systemPrompt ?? '',
      ].filter(Boolean).join('\n\n')
    : [
        input.baseSystemPrompt,
        generalAgentInstructions,
        ...(input.enabledRoles.length > 0
          ? [`## Активные инженерные роли\n${input.enabledRoles.map((role) => `### ${role.name}\n${role.systemPrompt}`).join('\n\n')}`]
          : []),
      ].filter(Boolean).join('\n\n');

  const projectContext = input.project && !input.useDirectGeneralChat
    ? [
        ...(!input.useGeneralToolRuntime && input.projectAgentInstructions ? [input.projectAgentInstructions] : []),
        `## Активный проект: ${input.project.name}`,
        `Описание: ${input.project.description || 'не задано'}`,
        `Рабочая папка: ${input.project.folderPath}`,
        ...(input.project.folderPathinfo?.length ? [`Информационные папки (только чтение): ${input.project.folderPathinfo.map((folder, index) => `@info-${index + 1}:: ${folder}`).join('; ')}`] : []),
        ...(input.project.folderPathinfo?.length ? ['Чтение информационных папок: используй префиксы @info-1::, @info-2:: и далее в указанном выше порядке. Эти папки доступны только для чтения; любые изменения выполняй только в рабочей папке.'] : []),
        `Источник проекта: ${input.project.folderSource}`,
        `Разрешённые инструменты проекта: ${input.project.allowedTools?.join(', ') || 'read_file, write_file, run_command, git, search_code (наследуемые разрешения)'}`,
        `План: ${input.projectWorkspace?.plan?.content ?? 'не создан'}`,
        `Прогресс плана: ${input.projectWorkspace?.plan?.progress ?? 0}%`,
        `Задачи: ${input.projectWorkspace?.tasks.slice(0, 30).map((task) => `- [${task.status}] ${task.id}: ${task.title} — ${task.description}`).join('\n') || 'нет задач'}`,
        `Файлы проекта: ${input.projectFiles?.map((file) => file.path).slice(0, 100).join(', ') || 'список файлов ещё не загружен'}`,
        'Опирайся на реальные инструменты чтения/записи и делегирования субагентам. Не утверждай о действии без результата инструмента.',
      ].join('\n')
    : '';

  const directivesContext = input.directives
    .filter((directive) => directive.enabled)
    .map((directive) => `## Правило: ${directive.title}\n${directive.instruction}`)
    .join('\n\n');
  const memoryContext = input.memoryDocs
    .map((doc) => `### ${doc.filename}\n${doc.content}`)
    .join('\n\n');
  const skillsContext = input.activeSkills.length > 0
    ? `### Активные навыки\n${input.activeSkills.map((skill) => `#### ${skill.title}\nТриггер: ${skill.triggerHint}\n${skill.contentMarkdown}`).join('\n\n')}`
    : '';

  return [
    agentInstructions,
    directivesContext,
    projectContext,
    memoryContext,
    skillsContext,
  ].filter(Boolean).join('\n\n');
}
