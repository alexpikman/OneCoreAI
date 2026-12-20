import type {
  AgentTeamFocusId,
  AgentTeamSectionId,
  AiProviderCategory,
  AppTab,
  DiagnosticsSectionId,
  DirectoriesSectionId,
  ErrorRegistrySectionId,
  GatewayPlatform,
  GeneralAgentTabId,
  GgufHubTabId,
  InstructionsSectionId,
  IntelligenceSectionId,
  LlamaModelsSectionId,
  ModulesSectionId,
  OccSubPageId,
  ProjectsSectionId,
  SettingsSectionId,
  SkillsSectionId,
  ScriptSectionId,
  SshGithubSectionId,
  SubAgentsTabId,
  SystemSectionId,
  ToolsHooksSectionId,
} from './navigationTypes';

export type NavigationSubItem = {
  id: string;
  label: string;
  icon?: string;
  tab: AppTab;
  section?: SettingsSectionId;
  initialSection?: AgentTeamSectionId;
  generalAgentTab?: GeneralAgentTabId;
  subAgentsTab?: SubAgentsTabId;
  agentFocus?: AgentTeamFocusId;
  providerCategory?: AiProviderCategory;
  sshGithubSection?: SshGithubSectionId;
  ggufTab?: GgufHubTabId;
  llamaModelsSection?: LlamaModelsSectionId;
  projectsSection?: ProjectsSectionId;
  skillsSection?: SkillsSectionId;
  instructionsSection?: InstructionsSectionId;
  intelligenceSection?: IntelligenceSectionId;
  directoriesSection?: DirectoriesSectionId;
  gatewayPlatform?: GatewayPlatform;
  toolsHooksSection?: ToolsHooksSectionId;
  systemSection?: SystemSectionId;
  modulesSection?: ModulesSectionId;
  occSubPage?: OccSubPageId;
  diagnosticsSection?: DiagnosticsSectionId;
  scriptSection?: ScriptSectionId;
  errorRegistrySection?: ErrorRegistrySectionId;
};

import type { PageBlockPlacement } from './pageBlocks';

export type NavigationSubsection = {
  id: string;
  label: string;
  icon?: string;
  visible?: boolean;
  order?: number;
};

export type NavigationItem = {
  id: string;
  label: string;
  icon: string;
  tab: AppTab;
  kind?: 'builtin' | 'custom' | 'module';
  subsectionId?: string;
  customPage?: {
    description?: string;
    blocks: PageBlockPlacement[];
  };
  section?: SettingsSectionId;
  providerCategory?: AiProviderCategory;
  ggufTab?: GgufHubTabId;
  llamaModelsSection?: LlamaModelsSectionId;
  projectsSection?: ProjectsSectionId;
  toolsHooksSection?: ToolsHooksSectionId;
  modulesSection?: ModulesSectionId;
  subItems?: NavigationSubItem[];
};

export type NavigationZoneId = 'workspace' | 'user-settings' | 'admin' | 'logs';

export interface NavigationZoneMeta {
  id: NavigationZoneId;
  order: number;
  label: string;
  shortLabel: string;
  description: string;
}

export const NAVIGATION_ZONES: readonly NavigationZoneMeta[] = [
  {
    id: 'workspace',
    order: 1,
    label: '1. Рабочая зона пользователя',
    shortLabel: 'Рабочая зона',
    description: 'Повседневная работа с проектами, задачами, провайдерами, моделями и агентами.',
  },
  {
    id: 'user-settings',
    order: 2,
    label: '2. Сопутствующие параметры и интеграции',
    shortLabel: 'Параметры и интеграции',
    description: 'Инструменты подключения, среды выполнения и пользовательские настройки.',
  },
  {
    id: 'admin',
    order: 3,
    label: '3. Администрирование ядра и системы',
    shortLabel: 'Система и ядро',
    description: 'Модули платформы, документация связей, конструктор ядра One Core Construct, тесты и скрипты.',
  },
  {
    id: 'logs',
    order: 4,
    label: '4. Журналы и история',
    shortLabel: 'Журналы и логи',
    description: 'Вся история операций, выполненных задач, изменений проектов, ошибок и трассировки.',
  },
];

export const NAVIGATION_ZONE_IDS: ReadonlySet<NavigationZoneId> = new Set(
  NAVIGATION_ZONES.map((zone) => zone.id),
);

export type NavigationGroup = {
  id: string;
  label: string;
  icon: string;
  zoneId?: NavigationZoneId;
  kind?: 'builtin' | 'custom' | 'module';
  description?: string;
  subsections?: NavigationSubsection[];
  items: NavigationItem[];
};

export const NAV_GROUPS: NavigationGroup[] = [
  {
    id: 'chat-group',
    label: 'Чат',
    icon: 'message',
    items: [
      { id: 'chat', label: 'Чат', icon: 'message', tab: 'workstation' },
    ],
  },
  // --- Зона 1: Пользовательская рабочая часть ---
  {
    id: 'context',
    label: 'Контекст',
    icon: 'folder',
    zoneId: 'workspace',
    items: [
      {
        id: 'projects',
        label: 'Проекты',
        icon: 'folder',
        tab: 'projects',
        subItems: [
          { id: 'sub-projects-list', label: 'Список проектов', icon: 'folder', tab: 'projects', projectsSection: 'list' },
          { id: 'sub-projects-tools', label: 'Разрешённые инструменты', icon: 'tool', tab: 'projects', projectsSection: 'allowed-tools' },
        ],
      },
      { id: 'tasks', label: 'Задачи', icon: 'tasks', tab: 'tasks' },
      { id: 'processes', label: 'Процессы', icon: 'workflow', tab: 'processes' },
      { id: 'files', label: 'Файлы', icon: 'files', tab: 'files' },
      { id: 'memory', label: 'Память', icon: 'brain', tab: 'memory' },
    ],
  },
  {
    id: 'providers-group',
    label: 'Провайдеры',
    icon: 'plug',
    zoneId: 'workspace',
    items: [
      {
        id: 'provider-local',
        label: 'Провайдеры',
        icon: 'plug',
        tab: 'models',
        section: 'providers',
        providerCategory: 'local',
        subItems: [
          { id: 'sub-prov-local', label: 'Local', icon: 'plug', tab: 'models', section: 'providers', providerCategory: 'local' },
          { id: 'sub-prov-cloud', label: 'Cloud', icon: 'cloud', tab: 'models', section: 'providers', providerCategory: 'cloud' },
          { id: 'sub-prov-comp', label: 'Compatible', icon: 'plug', tab: 'models', section: 'providers', providerCategory: 'compatible' },
        ],
      },
      {
        id: 'llama-settings',
        label: 'LlamaServer',
        icon: 'cpu',
        tab: 'models',
        section: 'engine-paths',
        subItems: [
          { id: 'sub-engine', label: 'Настройки', icon: 'settings', tab: 'models', section: 'engine-paths' },
          { id: 'sub-llama-launch', label: 'Управление запуском', icon: 'terminal', tab: 'models', section: 'llama-launch' },
          { id: 'sub-paged', label: 'PagedAttention', icon: 'cpu', tab: 'models', section: 'llama-paged-attention' },
          { id: 'sub-llama-optimization', label: 'Оптимизация', icon: 'gauge', tab: 'models', section: 'llama-optimization' },
        ],
      },
      {
        id: 'voice-providers',
        label: 'Голосовой сервер',
        icon: 'mic',
        tab: 'models',
        section: 'voice-providers',
      },
      {
        id: 'fallback-settings',
        label: 'FALLBACKS',
        icon: 'shield',
        tab: 'models',
        section: 'fallbacks',
      },
    ],
  },
  {
    id: 'models-group',
    label: 'Модели',
    icon: 'cpu',
    zoneId: 'workspace',
    description: 'Модели GGUF, установленные модели и голосовые модели.',
    items: [
      {
        id: 'llama-gguf',
        label: 'Модели GGUF',
        icon: 'files',
        tab: 'models',
        section: 'llama-gguf',
        ggufTab: 'search',
        subItems: [
          { id: 'sub-gguf-catalog', label: 'Каталог', icon: 'search', tab: 'models', section: 'llama-gguf', ggufTab: 'search' },
          { id: 'sub-gguf-library', label: 'Библиотека', icon: 'book', tab: 'models', section: 'llama-gguf', ggufTab: 'library' },
          { id: 'sub-gguf-import', label: 'Импорт', icon: 'download', tab: 'models', section: 'llama-gguf', ggufTab: 'import' },
        ],
      },
      {
        id: 'llama-models',
        label: 'Установленные модели',
        icon: 'cpu',
        tab: 'models',
        section: 'llama-models',
        llamaModelsSection: 'installed',
      },
      {
        id: 'voice-models',
        label: 'Голосовые модели',
        icon: 'mic',
        tab: 'models',
        section: 'voice-models',
      },
    ],
  },
  {
    id: 'ai-agents',
    label: 'Агенты',
    icon: 'robot',
    zoneId: 'workspace',
    description: 'General Agent, SUB Agents, доступ инструментов и стартовый контекст.',
    items: [
      {
        id: 'agent-roles',
        label: 'General Agent',
        icon: 'robot',
        tab: 'models',
        section: 'roles-pipeline',
        subItems: [
          { id: 'sub-permissions', label: 'Разрешения', icon: 'shield', tab: 'models', section: 'roles-pipeline', generalAgentTab: 'permissions', initialSection: 'permissions', agentFocus: 'permissions' },
          { id: 'sub-directives', label: 'Системные указания', icon: 'book', tab: 'models', section: 'roles-pipeline', generalAgentTab: 'directives', initialSection: 'directives', agentFocus: 'directives' },
          { id: 'sub-instructions', label: 'Инструкции', icon: 'files', tab: 'models', section: 'roles-pipeline', generalAgentTab: 'instructions', initialSection: 'instructions', agentFocus: 'general' },
          { id: 'sub-roles', label: 'Роли', icon: 'users', tab: 'models', section: 'roles-pipeline', generalAgentTab: 'roles', initialSection: 'roles', agentFocus: 'roles' },
          { id: 'sub-agent-tools', label: 'Инструменты агента', icon: 'tool', tab: 'models', section: 'roles-pipeline', generalAgentTab: 'tools', initialSection: 'tools', agentFocus: 'tools' },
        ],
      },
      {
        id: 'subagents-delegation',
        label: 'SUB Agents',
        icon: 'workflow',
        tab: 'models',
        section: 'subagents-delegation',
        subItems: [
          { id: 'sub-pipeline', label: 'Субагенты и делегирование', icon: 'workflow', tab: 'models', section: 'subagents-delegation', subAgentsTab: 'delegation', initialSection: 'delegation', agentFocus: 'pipeline' },
          { id: 'sub-orchestration', label: 'Командное выполнение', icon: 'users', tab: 'models', section: 'subagents-delegation', subAgentsTab: 'team-execution', initialSection: 'team-execution', agentFocus: 'orchestration' },
          { id: 'sub-registry', label: 'Реестр субагентов', icon: 'robot', tab: 'models', section: 'subagents-delegation', subAgentsTab: 'registry' },
          { id: 'sub-subagents-settings', label: 'Параметры и правила', icon: 'settings', tab: 'models', section: 'subagents-delegation', subAgentsTab: 'settings' },
        ],
      },
      {
        id: 'agent-tool-access',
        label: 'Доступ инструментов',
        icon: 'shield',
        tab: 'agent-tool-access',
      },
      {
        id: 'starter-context',
        label: 'Стартовый контекст',
        icon: 'layers',
        tab: 'starter-context',
      },
    ],
  },
  // --- Зона 2: Сопутствующие параметры и интеграции пользователя ---
  {
    id: 'integrations',
    label: 'Интеграции',
    icon: 'puzzle',
    zoneId: 'user-settings',
    items: [
      { id: 'terminal', label: 'Терминал', icon: 'terminal', tab: 'terminal' },
      { id: 'browser', label: 'Браузер', icon: 'world', tab: 'browser' },
      { id: 'notes', label: 'Заметки', icon: 'book', tab: 'notes' },
      {
        id: 'remote-connection',
        label: 'Remote connection',
        icon: 'terminal',
        tab: 'settings',
        section: 'ssh-github',
        subItems: [
          { id: 'github', label: 'GitHub', icon: 'github', tab: 'settings', section: 'ssh-github', sshGithubSection: 'github' },
          { id: 'ssh-hosts', label: 'SSH-ХОСТЫ', icon: 'laptop', tab: 'settings', section: 'ssh-github', sshGithubSection: 'ssh-hosts' },
          { id: 'ssh', label: 'SSH-Ключи', icon: 'lock', tab: 'settings', section: 'ssh-github', sshGithubSection: 'ssh-keys' },
          { id: 'ssh-config', label: 'Configuration', icon: 'settings', tab: 'settings', section: 'ssh-github', sshGithubSection: 'configuration' },
        ],
      },
      {
        id: 'messenger-gateway',
        label: 'Messaging Gateway',
        icon: 'message',
        tab: 'settings',
        section: 'gateway',
        subItems: [
          { id: 'tg-gateway', label: 'Telegram', icon: 'message', tab: 'settings', section: 'gateway', gatewayPlatform: 'telegram' },
          { id: 'dc-gateway', label: 'Discord', icon: 'message', tab: 'settings', section: 'gateway', gatewayPlatform: 'discord' },
          { id: 'slack-gateway', label: 'Slack', icon: 'message', tab: 'settings', section: 'gateway', gatewayPlatform: 'slack' },
        ],
      },
      { id: 'execution-env', label: 'Execution Environments', icon: 'cpu', tab: 'settings', section: 'execution-env' },
      { id: 'hooks-item', label: 'Hooks', icon: 'hook', tab: 'tools-hooks', toolsHooksSection: 'hooks' },
      { id: 'mcp', label: 'MCP', icon: 'plug', tab: 'mcp' },
    ],
  },
  {
    id: 'settings',
    label: 'Настройки',
    icon: 'settings',
    zoneId: 'user-settings',
    items: [
      { id: 'interface', label: 'Интерфейс', icon: 'palette', tab: 'settings', section: 'ui-chat' },
      { id: 'voice', label: 'Голос', icon: 'mic', tab: 'settings', section: 'voice' },
      { id: 'security', label: 'Безопасность', icon: 'lock', tab: 'security' },
      {
        id: 'system',
        label: 'Система',
        icon: 'settings',
        tab: 'system',
        subItems: [
          { id: 'sub-system-install', label: 'Установка приложения', icon: 'download', tab: 'system', systemSection: 'installation' },
          { id: 'sub-system-ai', label: 'AI и диагностика', icon: 'cpu', tab: 'system', systemSection: 'ai-config' },
          { id: 'sub-system-tokens', label: 'Токены и контекст', icon: 'clipboard', tab: 'system', systemSection: 'tokens' },
          { id: 'sub-system-tests', label: 'Тесты системы', icon: 'shield', tab: 'system', systemSection: 'tests' },
          { id: 'sub-system-chat-modes', label: 'Режимы чата', icon: 'palette', tab: 'system', systemSection: 'chat-modes' },
        ],
      },
      { id: 'updates', label: 'Обновления', icon: 'refresh', tab: 'settings', section: 'updates' },
      { id: 'storage', label: 'Хранение данных', icon: 'folder', tab: 'settings', section: 'storage' },
    ],
  },
  // --- Зона 3: Административная часть ядра и разработчика ---
  {
    id: 'modules-group',
    label: 'Модули',
    icon: 'puzzle',
    zoneId: 'admin',
    description: 'Встроенные, сторонние и подключённые модули платформы.',
    items: [
      {
        id: 'modules',
        label: 'Модули',
        icon: 'puzzle',
        tab: 'modules',
        modulesSection: 'builtin',
        subItems: [
          { id: 'sub-modules-builtin', label: 'Встроенные', icon: 'puzzle', tab: 'modules', modulesSection: 'builtin' },
          { id: 'sub-modules-external', label: 'Сторонние', icon: 'plug', tab: 'modules', modulesSection: 'external' },
          { id: 'sub-modules-connected', label: 'Подключённые', icon: 'shield', tab: 'modules', modulesSection: 'connected' },
        ],
      },
    ],
  },
  {
    id: 'knowledge',
    label: 'Система',
    icon: 'brain',
    zoneId: 'admin',
    description: 'Вся документация, конструктор ядра One Core Construct, диагностика, системные тесты и скрипты агентов.',
    items: [
      {
        id: 'intelligence-library',
        label: 'Вся документация',
        icon: 'book',
        tab: 'instructions',
        section: 'intelligence-library',
        subItems: [
          { id: 'sub-intel-playbook', label: 'Playbook', icon: 'book', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'playbook' },
          { id: 'sub-intel-rt', label: 'Runtime', icon: 'cpu', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'runtime' },
          { id: 'sub-intel-fund', label: 'Fundament', icon: 'shield', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'fundament' },
          { id: 'sub-intel-exec', label: 'Execution', icon: 'workflow', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'execution' },
          { id: 'sub-intel-deleg', label: 'Delegation', icon: 'users', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'delegation' },
          { id: 'sub-intel-ctx', label: 'Context', icon: 'layers', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'context' },
          { id: 'sub-intel-impl', label: 'Implementation', icon: 'code', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'implementation' },
          { id: 'sub-intel-src', label: 'Sources', icon: 'files', tab: 'instructions', section: 'intelligence-library', intelligenceSection: 'sources' },
        ],
      },
      {
        id: 'one-core-construct',
        label: 'One Core Construct',
        icon: 'workflow',
        tab: 'one-core-construct',
        subItems: [
          { id: 'sub-occ-constructor', label: 'Конструктор ядра', icon: 'shield', tab: 'one-core-construct', occSubPage: 'constructor' },
          { id: 'sub-occ-general-agent', label: 'General Agent', icon: 'robot', tab: 'one-core-construct', occSubPage: 'general-agent' },
          { id: 'sub-occ-subagents', label: 'SUB Agents', icon: 'workflow', tab: 'one-core-construct', occSubPage: 'sub-agents' },
          { id: 'sub-occ-tool-access', label: 'Доступ инструментов', icon: 'lock', tab: 'one-core-construct', occSubPage: 'tool-access' },
          { id: 'sub-occ-starter-context', label: 'Стартовый контекст', icon: 'layers', tab: 'one-core-construct', occSubPage: 'starter-context' },
        ],
      },
      {
        id: 'diagnostics-tests',
        label: 'Диагностика и тесты',
        icon: 'shield',
        tab: 'diagnostics-tests',
        subItems: [
          { id: 'sub-diag-flows', label: 'Плеер и потоки', icon: 'workflow', tab: 'diagnostics-tests', diagnosticsSection: 'flows' },
          { id: 'sub-diag-playbook', label: 'Playbook и схемы', icon: 'brain', tab: 'diagnostics-tests', diagnosticsSection: 'playbook' },
          { id: 'sub-diag-modules', label: 'Модульная карта', icon: 'cpu', tab: 'diagnostics-tests', diagnosticsSection: 'modules' },
          { id: 'sub-diag-diagnostics', label: 'Диагностика и откат', icon: 'history', tab: 'diagnostics-tests', diagnosticsSection: 'diagnostics' },
          { id: 'sub-diag-tests', label: 'Системные тесты', icon: 'shield', tab: 'diagnostics-tests', diagnosticsSection: 'tests' },
        ],
      },
      {
        id: 'agent-scripts',
        label: 'Скрипты агентов',
        icon: 'terminal',
        tab: 'agent-scripts',
        subItems: [
          { id: 'sub-scripts-list', label: 'Список скриптов', icon: 'file-text', tab: 'agent-scripts', scriptSection: 'list' },
          { id: 'sub-scripts-settings', label: 'Настройки скриптов', icon: 'settings', tab: 'agent-scripts', scriptSection: 'settings' },
        ],
      },
    ],
  },
  // --- Зона 4: Журналы / логи (вся история) ---
  {
    id: 'logs',
    label: 'Журналы',
    icon: 'journal',
    zoneId: 'logs',
    items: [
      { id: 'operations-log', label: 'Журнал операций', icon: 'journal', tab: 'operations-log' },
      { id: 'tasks-history', label: 'История задач', icon: 'clipboard', tab: 'tasks-history' },
      { id: 'project-history', label: 'История проекта', icon: 'history', tab: 'project-history' },
      {
        id: 'error-registry',
        label: 'Реестр ошибок',
        icon: 'alert',
        tab: 'error-registry',
        subItems: [
          { id: 'sub-error-list', label: 'Список ошибок', icon: 'alert', tab: 'error-registry', errorRegistrySection: 'errors' },
          { id: 'sub-error-tasks', label: 'Рекомендации и задачи', icon: 'tasks', tab: 'error-registry', errorRegistrySection: 'tasks' },
        ],
      },
      { id: 'debug-flow', label: 'Отладчик запросов', icon: 'bug', tab: 'debug-flow' },
    ],
  },
];

const BUILTIN_GROUP_ZONE_MAP = new Map<string, NavigationZoneId>(
  NAV_GROUPS.filter((group): group is NavigationGroup & { zoneId: NavigationZoneId } => Boolean(group.zoneId))
    .map((group) => [group.id, group.zoneId] as const),
);

export function getBuiltinGroupZoneId(groupId: string): NavigationZoneId | undefined {
  return BUILTIN_GROUP_ZONE_MAP.get(groupId);
}

export const BUILTIN_MODULE_NAV_BINDINGS: ReadonlyArray<{ moduleId: string; navId: string }> = [
  { moduleId: 'terminal', navId: 'terminal' },
  { moduleId: 'browser', navId: 'browser' },
  { moduleId: 'notes', navId: 'notes' },
  { moduleId: 'context', navId: 'projects' },
  { moduleId: 'context', navId: 'tasks' },
  { moduleId: 'context', navId: 'processes' },
  { moduleId: 'context', navId: 'files' },
  { moduleId: 'context', navId: 'project-history' },
  { moduleId: 'context', navId: 'memory' },
  { moduleId: 'knowledge', navId: 'intelligence-library' },
  { moduleId: 'knowledge', navId: 'one-core-construct' },
  { moduleId: 'knowledge', navId: 'diagnostics-tests' },
  { moduleId: 'agents', navId: 'agent-roles' },
  { moduleId: 'agents', navId: 'subagents-delegation' },
  { moduleId: 'tool-access', navId: 'agent-tool-access' },
  { moduleId: 'logs', navId: 'operations-log' },
  { moduleId: 'logs', navId: 'tasks-history' },
  { moduleId: 'logs', navId: 'error-registry' },
  { moduleId: 'logs', navId: 'debug-flow' },
  { moduleId: 'models-providers', navId: 'provider-local' },
  { moduleId: 'models-providers', navId: 'llama-settings' },
  { moduleId: 'models-providers', navId: 'voice-providers' },
  { moduleId: 'models-providers', navId: 'fallback-settings' },
  { moduleId: 'models-providers', navId: 'llama-gguf' },
  { moduleId: 'models-providers', navId: 'llama-models' },
  { moduleId: 'models-providers', navId: 'voice-models' },
];

export function filterDisabledModuleNavigationGroups(
  groups: readonly NavigationGroup[],
  disabledNavIds: ReadonlySet<string>,
): NavigationGroup[] {
  if (disabledNavIds.size === 0) {
    return groups.map((group) => ({ ...group, items: [...group.items] }));
  }
  const result: NavigationGroup[] = [];
  for (const group of groups) {
    const items = group.items.filter((item) => !disabledNavIds.has(item.id));
    if (items.length > 0 || group.kind === 'custom') {
      result.push({ ...group, items });
    }
  }
  return result;
}

export function getActiveNavigationGroupId(
  activeTab: AppTab,
  settingsSection: SettingsSectionId,
  groups: readonly NavigationGroup[] = NAV_GROUPS,
  sshGithubSection: SshGithubSectionId = 'ssh-keys',
  aiSettingsCategory?: AiProviderCategory,
  toolsHooksSection?: ToolsHooksSectionId,
  ggufHubTab: GgufHubTabId = 'search',
  activeCustomPageId?: string | null,
): string | null {
  if (activeTab === 'workstation') {
    const chatGroup = groups.find((group) => group.items.some((item) => item.tab === 'workstation'));
    if (chatGroup) return chatGroup.id;
  }
  const activeGroup = groups.find((group) =>
    group.items.some((item) =>
      isNavigationItemActive(item, activeTab, settingsSection, sshGithubSection, aiSettingsCategory, toolsHooksSection, ggufHubTab, activeCustomPageId),
    ),
  );
  if (activeGroup) return activeGroup.id;
  if (activeTab === 'dashboard') return null;
  return groups[0]?.id ?? null;
}

export function getActiveNavigationGroup(
  activeTab: AppTab,
  settingsSection: SettingsSectionId,
  groups: readonly NavigationGroup[] = NAV_GROUPS,
  sshGithubSection: SshGithubSectionId = 'ssh-keys',
  aiSettingsCategory?: AiProviderCategory,
  toolsHooksSection?: ToolsHooksSectionId,
  ggufHubTab: GgufHubTabId = 'search',
  activeCustomPageId?: string | null,
): string {
  if (activeTab === 'workstation') {
    const chatGroup = groups.find((group) => group.items.some((item) => item.tab === 'workstation'));
    if (chatGroup) return chatGroup.label;
  }
  const activeGroup = groups.find((group) =>
    group.items.some((item) =>
      isNavigationItemActive(item, activeTab, settingsSection, sshGithubSection, aiSettingsCategory, toolsHooksSection, ggufHubTab, activeCustomPageId),
    ),
  );
  if (activeGroup) return activeGroup.label;
  if (activeTab === 'dashboard') return 'Дашборд';
  return groups[0]?.label ?? 'Чат';
}

export function isNavigationItemActive(
  item: NavigationItem,
  activeTab: AppTab,
  settingsSection: SettingsSectionId,
  sshGithubSection: SshGithubSectionId,
  _aiSettingsCategory?: AiProviderCategory,
  _toolsHooksSection?: ToolsHooksSectionId,
  _ggufHubTab: GgufHubTabId = 'search',
  activeCustomPageId?: string | null,
): boolean {
  if (activeTab === 'custom-page' && item.kind === 'custom') {
    return activeCustomPageId ? item.id === activeCustomPageId : true;
  }
  if (item.id === 'skills' && activeTab === 'models' && settingsSection === 'skills-memory') {
    return true;
  }
  if (item.id === 'provider-local') {
    return activeTab === 'models' && (settingsSection === 'providers' || settingsSection === 'model-manager');
  }
  if (item.id === 'llama-settings') {
    return (
      (activeTab === 'models' || activeTab === 'settings') &&
      ['engine-paths', 'llama-launch', 'llama-paged-attention', 'llama-optimization', 'llama-openai-api', 'llama-benchmark'].includes(settingsSection)
    );
  }
  if (item.id === 'voice-providers') {
    return activeTab === 'models' && settingsSection === 'voice-providers';
  }
  if (item.id === 'fallback-settings') {
    return activeTab === 'models' && settingsSection === 'fallbacks';
  }
  if (item.id === 'voice-models') {
    return activeTab === 'models' && settingsSection === 'voice-models';
  }
  if (item.id === 'llama-gguf') {
    return activeTab === 'models' && (settingsSection === 'llama-gguf' || settingsSection === 'model-search');
  }
  if (item.id === 'llama-models') {
    return activeTab === 'models' && settingsSection === 'llama-models';
  }
  if (item.id === 'agent-roles') {
    return activeTab === 'models' && settingsSection === 'roles-pipeline';
  }
  if (item.id === 'subagents-delegation') {
    return activeTab === 'models' && settingsSection === 'subagents-delegation';
  }
  if (item.id === 'remote-connection') {
    return activeTab === 'settings' && settingsSection === 'ssh-github';
  }
  if (item.id === 'operations-log') {
    return activeTab === 'operations-log' || activeTab === 'error-log' || activeTab === 'permissions';
  }
  if (item.tab === 'tools-hooks' && activeTab === 'tools-hooks') {
    return item.id === 'hooks-item';
  }
  if (activeTab !== item.tab) return false;
  if (item.section && settingsSection !== item.section) return false;
  if (item.section === 'ssh-github') {
    if (item.id === 'github') return sshGithubSection === 'github';
    if (item.id === 'ssh') return sshGithubSection !== 'github';
  }
  return true;
}
