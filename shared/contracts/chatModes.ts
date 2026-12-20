export type ChatModeId = 'chat' | 'plan' | 'act';

export type ChatModeTriPolicy = 'deny' | 'confirm' | 'allow';

export interface ChatModeSlashCommandsPolicy {
  search: boolean;
  git: boolean;
  run: boolean;
  undo: boolean;
  subagent: boolean;
  memoryAndSkills: boolean;
}

export interface ChatModeToolsPolicy {
  listAndSearchFiles: boolean;
  readProjectFiles: boolean;
  openProjectFiles: boolean;
  runAgentScripts: boolean;
  readKnowledgeBase: boolean;
  writeAndEditFiles: ChatModeTriPolicy;
  deleteProjectFiles: ChatModeTriPolicy;
  runTerminalCommands: ChatModeTriPolicy;
  gitRead: boolean;
  gitMutate: ChatModeTriPolicy;
  manageProjectTasks: ChatModeTriPolicy;
  createSubagents: ChatModeTriPolicy;
  delegateSubagents: ChatModeTriPolicy;
  teamExecution: ChatModeTriPolicy;
  secretsAccess: ChatModeTriPolicy;
  hostSystemTools: ChatModeTriPolicy;
  builtinModuleTools: ChatModeTriPolicy;
}

export interface ChatModeContextBlocks {
  generalInstructions: boolean;
  roles: boolean;
  directives: boolean;
  project: boolean;
  knowledge: boolean;
  memory: boolean;
  skills: boolean;
}

export interface ChatModePolicy {
  instructions: string;
  contextBlocks: ChatModeContextBlocks;
  accentHex: string;
  applyTintToResponse: boolean;
  textChat: boolean;
  webSearchAndBrowse: boolean;
  projectRouting: boolean;
  autoDowngradeReadOnlyToPlan: boolean;
  slashCommands: ChatModeSlashCommandsPolicy;
  tools: ChatModeToolsPolicy;
}

export interface ChatModesConfig {
  version: 1;
  modes: Record<ChatModeId, ChatModePolicy>;
}

export const CHAT_MODE_IDS: readonly ChatModeId[] = ['chat', 'plan', 'act'] as const;

export const CHAT_MODE_COLOR_PRESETS: ReadonlyArray<{ label: string; hex: string }> = [
  { label: 'Изумрудный', hex: '#10B981' },
  { label: 'Янтарный', hex: '#F59E0B' },
  { label: 'Синий', hex: '#3B82F6' },
  { label: 'Фиолетовый', hex: '#8B5CF6' },
  { label: 'Индиго', hex: '#6366F1' },
  { label: 'Бирюзовый', hex: '#06B6D4' },
  { label: 'Розовый', hex: '#EC4899' },
  { label: 'Коралловый', hex: '#EF4444' },
  { label: 'Графит', hex: '#64748B' },
];

export const CHAT_MODE_META: Record<
  ChatModeId,
  { code: string; title: string; subtitle: string; summary: string }
> = {
  chat: {
    code: 'CHAT',
    title: 'Режим CHAT',
    subtitle: 'Текстовый диалог и веб-поиск',
    summary: 'Безопасный режим общения и чтения публичных веб-страниц; по умолчанию без доступа к файлам проекта, терминалу, Git, субагентам и секретам.',
  },
  plan: {
    code: 'PLAN',
    title: 'Режим PLAN',
    subtitle: 'Исследование и планирование',
    summary: 'Анализ проекта, чтение файлов и знаний; по умолчанию изменения файлов, команды и субагенты отключены или требуют явного разрешения.',
  },
  act: {
    code: 'ACT',
    title: 'Режим ACT',
    subtitle: 'Полное выполнение задач',
    summary: 'Рабочий режим создания и редактирования файлов, запуска команд, Git и субагентов с учётом политики подтверждений и доступа к секретам.',
  },
};

export const DEFAULT_CHAT_MODE_INSTRUCTIONS: Record<ChatModeId, string> = {
  chat: [
    "Веди естественный диалог, отвечай на вопросы, объясняй и помогай формировать требования.",
    "Не выполняй изменения проекта, команды или другие побочные действия в режиме CHAT.",
    "Если для ответа достаточно разговора, анализа предоставленного текста или веб-поиска, оставайся в CHAT.",
    "Если задача требует исследования файлов проекта, объясни это и предложи переход в PLAN. Если требуется изменить файлы, запустить команды или выполнить проектные действия, предложи ACT.",
    "Для запроса перехода добавь в самом конце ответа отдельную строку [[ONECORE_MODE_REQUEST:PLAN]] или [[ONECORE_MODE_REQUEST:ACT]]. Это только запрос подтверждения, не переключай режим самостоятельно. Не показывай маркер в иных ситуациях.",
  ].join("\n"),
  plan: [
    "Исследуй задачу и проект, проверяй факты через доступные инструменты чтения.",
    "Сформируй последовательный план с файлами, зависимостями, рисками и критериями проверки.",
    "Не изменяй файлы, не запускай команды с побочными эффектами и не выдавай план за выполненную работу.",
    "Если для анализа недостаточно данных, запроси их через разрешённые read-only инструменты.",
  ].join("\n"),
  act: [
    "Выполняй согласованную задачу, используя только инструменты и полномочия, разрешённые серверной политикой.",
    "Перед любым изменением или записью файлов проверь актуальное состояние и создай Checkpoint по действующему протоколу атомарных Checkpoint; не заявляй о сохранении без подтверждения инструмента.",
    "Для опасных или необратимых действий дождись серверного подтверждения; текст модели не является разрешением.",
    "Проверяй фактическое сохранение и результаты тестов. Отделяй подтверждённые результаты от предположений.",
  ].join("\n"),
};

export const DEFAULT_CHAT_MODES_CONFIG: ChatModesConfig = {
  version: 1,
  modes: {
    chat: {
      instructions: DEFAULT_CHAT_MODE_INSTRUCTIONS.chat,
      contextBlocks: {
        generalInstructions: true,
        roles: true,
        directives: true,
        project: false,
        knowledge: false,
        memory: true,
        skills: true,
      },
      accentHex: '#10B981',
      applyTintToResponse: true,
      textChat: true,
      webSearchAndBrowse: true,
      projectRouting: false,
      autoDowngradeReadOnlyToPlan: false,
      slashCommands: {
        search: false,
        git: false,
        run: false,
        undo: false,
        subagent: false,
        memoryAndSkills: false,
      },
      tools: {
        listAndSearchFiles: false,
        readProjectFiles: false,
        openProjectFiles: false,
        runAgentScripts: false,
        readKnowledgeBase: false,
        writeAndEditFiles: 'deny',
        deleteProjectFiles: 'deny',
        runTerminalCommands: 'deny',
        gitRead: false,
        gitMutate: 'deny',
        manageProjectTasks: 'deny',
        createSubagents: 'deny',
        delegateSubagents: 'deny',
        teamExecution: 'deny',
        secretsAccess: 'deny',
        hostSystemTools: 'deny',
        builtinModuleTools: 'deny',
      },
    },
    plan: {
      instructions: DEFAULT_CHAT_MODE_INSTRUCTIONS.plan,
      contextBlocks: {
        generalInstructions: true,
        roles: true,
        directives: true,
        project: true,
        knowledge: true,
        memory: true,
        skills: true,
      },
      accentHex: '#F59E0B',
      applyTintToResponse: true,
      textChat: true,
      webSearchAndBrowse: true,
      projectRouting: true,
      autoDowngradeReadOnlyToPlan: false,
      slashCommands: {
        search: true,
        git: true,
        run: false,
        undo: false,
        subagent: false,
        memoryAndSkills: true,
      },
      tools: {
        listAndSearchFiles: true,
        readProjectFiles: true,
        openProjectFiles: true,
        runAgentScripts: true,
        readKnowledgeBase: true,
        writeAndEditFiles: 'deny',
        deleteProjectFiles: 'deny',
        runTerminalCommands: 'deny',
        gitRead: false,
        gitMutate: 'deny',
        manageProjectTasks: 'deny',
        createSubagents: 'deny',
        delegateSubagents: 'deny',
        teamExecution: 'deny',
        secretsAccess: 'deny',
        hostSystemTools: 'deny',
        builtinModuleTools: 'deny',
      },
    },
    act: {
      instructions: DEFAULT_CHAT_MODE_INSTRUCTIONS.act,
      contextBlocks: {
        generalInstructions: true,
        roles: true,
        directives: true,
        project: true,
        knowledge: true,
        memory: true,
        skills: true,
      },
      accentHex: '#3B82F6',
      applyTintToResponse: true,
      textChat: true,
      webSearchAndBrowse: true,
      projectRouting: true,
      autoDowngradeReadOnlyToPlan: true,
      slashCommands: {
        search: true,
        git: true,
        run: true,
        undo: true,
        subagent: true,
        memoryAndSkills: true,
      },
      tools: {
        listAndSearchFiles: true,
        readProjectFiles: true,
        openProjectFiles: true,
        runAgentScripts: true,
        readKnowledgeBase: true,
        writeAndEditFiles: 'allow',
        deleteProjectFiles: 'allow',
        runTerminalCommands: 'allow',
        gitRead: true,
        gitMutate: 'allow',
        manageProjectTasks: 'allow',
        createSubagents: 'allow',
        delegateSubagents: 'allow',
        teamExecution: 'allow',
        secretsAccess: 'allow',
        hostSystemTools: 'allow',
        builtinModuleTools: 'allow',
      },
    },
  },
};

function cloneModePolicy(policy: ChatModePolicy): ChatModePolicy {
  return {
    ...policy,
    contextBlocks: { ...policy.contextBlocks },
    slashCommands: { ...policy.slashCommands },
    tools: { ...policy.tools },
  };
}

export function createDefaultChatModesConfig(): ChatModesConfig {
  return {
    version: 1,
    modes: {
      chat: cloneModePolicy(DEFAULT_CHAT_MODES_CONFIG.modes.chat),
      plan: cloneModePolicy(DEFAULT_CHAT_MODES_CONFIG.modes.plan),
      act: cloneModePolicy(DEFAULT_CHAT_MODES_CONFIG.modes.act),
    },
  };
}

export function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

function normalizeTriPolicy(value: unknown, fallback: ChatModeTriPolicy): ChatModeTriPolicy {
  return value === 'deny' || value === 'confirm' || value === 'allow' ? value : fallback;
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeChatModePolicy(mode: ChatModeId, raw: unknown): ChatModePolicy {
  const base = DEFAULT_CHAT_MODES_CONFIG.modes[mode];
  if (!raw || typeof raw !== 'object') return cloneModePolicy(base);
  const src = raw as Partial<ChatModePolicy>;
  const slash = (src.slashCommands && typeof src.slashCommands === 'object'
    ? src.slashCommands
    : {}) as Partial<ChatModeSlashCommandsPolicy>;
  const tools = (src.tools && typeof src.tools === 'object'
    ? src.tools
    : {}) as Partial<ChatModeToolsPolicy>;
  const contextBlocks = (src.contextBlocks && typeof src.contextBlocks === 'object'
    ? src.contextBlocks
    : {}) as Partial<ChatModeContextBlocks>;

  return {
    instructions: typeof src.instructions === 'string'
      ? src.instructions.slice(0, 20_000)
      : base.instructions,
    contextBlocks: {
      generalInstructions: normalizeBoolean(contextBlocks.generalInstructions, base.contextBlocks.generalInstructions),
      roles: normalizeBoolean(contextBlocks.roles, base.contextBlocks.roles),
      directives: normalizeBoolean(contextBlocks.directives, base.contextBlocks.directives),
      project: normalizeBoolean(contextBlocks.project, base.contextBlocks.project),
      knowledge: normalizeBoolean(contextBlocks.knowledge, base.contextBlocks.knowledge),
      memory: normalizeBoolean(contextBlocks.memory, base.contextBlocks.memory),
      skills: normalizeBoolean(contextBlocks.skills, base.contextBlocks.skills),
    },
    accentHex: normalizeHexColor(src.accentHex, base.accentHex),
    applyTintToResponse: normalizeBoolean(src.applyTintToResponse, base.applyTintToResponse),
    textChat: normalizeBoolean(src.textChat, base.textChat),
    webSearchAndBrowse: normalizeBoolean(src.webSearchAndBrowse, base.webSearchAndBrowse),
    projectRouting: normalizeBoolean(src.projectRouting, base.projectRouting),
    autoDowngradeReadOnlyToPlan: normalizeBoolean(
      src.autoDowngradeReadOnlyToPlan,
      base.autoDowngradeReadOnlyToPlan,
    ),
    slashCommands: {
      search: normalizeBoolean(slash.search, base.slashCommands.search),
      git: normalizeBoolean(slash.git, base.slashCommands.git),
      run: normalizeBoolean(slash.run, base.slashCommands.run),
      undo: normalizeBoolean(slash.undo, base.slashCommands.undo),
      subagent: normalizeBoolean(slash.subagent, base.slashCommands.subagent),
      memoryAndSkills: normalizeBoolean(slash.memoryAndSkills, base.slashCommands.memoryAndSkills),
    },
    tools: {
      listAndSearchFiles: normalizeBoolean(tools.listAndSearchFiles, base.tools.listAndSearchFiles),
      readProjectFiles: normalizeBoolean(tools.readProjectFiles, base.tools.readProjectFiles),
      openProjectFiles: normalizeBoolean(tools.openProjectFiles, base.tools.openProjectFiles),
      runAgentScripts: normalizeBoolean(tools.runAgentScripts, base.tools.runAgentScripts),
      readKnowledgeBase: normalizeBoolean(tools.readKnowledgeBase, base.tools.readKnowledgeBase),
      writeAndEditFiles: normalizeTriPolicy(tools.writeAndEditFiles, base.tools.writeAndEditFiles),
      deleteProjectFiles: normalizeTriPolicy(tools.deleteProjectFiles, base.tools.deleteProjectFiles),
      runTerminalCommands: normalizeTriPolicy(tools.runTerminalCommands, base.tools.runTerminalCommands),
      gitRead: normalizeBoolean(tools.gitRead, base.tools.gitRead),
      gitMutate: normalizeTriPolicy(tools.gitMutate, base.tools.gitMutate),
      manageProjectTasks: normalizeTriPolicy(tools.manageProjectTasks, base.tools.manageProjectTasks),
      createSubagents: normalizeTriPolicy(tools.createSubagents, base.tools.createSubagents),
      delegateSubagents: normalizeTriPolicy(tools.delegateSubagents, base.tools.delegateSubagents),
      teamExecution: normalizeTriPolicy(tools.teamExecution, base.tools.teamExecution),
      secretsAccess: normalizeTriPolicy(tools.secretsAccess, base.tools.secretsAccess),
      hostSystemTools: normalizeTriPolicy(tools.hostSystemTools, base.tools.hostSystemTools),
      builtinModuleTools: normalizeTriPolicy(tools.builtinModuleTools, base.tools.builtinModuleTools),
    },
  };
}

export function isModeSwitchConfirmation(value: string): boolean {
  return /^(?:да|подтверждаю|переключай|переключить|согласен|согласна|ок|okay|yes|go ahead)[.! \s]*$/iu.test(value.trim());
}

export function buildChatModeInstructions(mode: ChatModeId, policy: ChatModePolicy): string {
  const instructions = policy.instructions.trim();
  return instructions ? `## Инструкции режима ${mode.toUpperCase()}\n${instructions}` : '';
}

export function normalizeChatModesConfig(raw: unknown): ChatModesConfig {
  const src = raw && typeof raw === 'object' ? (raw as { modes?: Record<string, unknown> }) : undefined;
  const modesRaw = src?.modes && typeof src.modes === 'object' ? src.modes : {};
  return {
    version: 1,
    modes: {
      chat: normalizeChatModePolicy('chat', modesRaw.chat),
      plan: normalizeChatModePolicy('plan', modesRaw.plan),
      act: normalizeChatModePolicy('act', modesRaw.act),
    },
  };
}

export function hasAnyModeToolsEnabled(policy: ChatModePolicy): boolean {
  const t = policy.tools;
  return (
    t.listAndSearchFiles ||
    t.readProjectFiles ||
    t.openProjectFiles ||
    t.runAgentScripts ||
    t.readKnowledgeBase ||
    t.gitRead ||
    t.writeAndEditFiles !== 'deny' ||
    t.deleteProjectFiles !== 'deny' ||
    t.runTerminalCommands !== 'deny' ||
    t.gitMutate !== 'deny' ||
    t.createSubagents !== 'deny' ||
    t.delegateSubagents !== 'deny' ||
    t.teamExecution !== 'deny' ||
    t.hostSystemTools !== 'deny' ||
    t.builtinModuleTools !== 'deny'
  );
}

export function hexToRgba(hex: string, alpha: number): string {
  const normalized = normalizeHexColor(hex, '#3B82F6').slice(1);
  const r = parseInt(normalized.slice(0, 2), 16);
  const g = parseInt(normalized.slice(2, 4), 16);
  const b = parseInt(normalized.slice(4, 6), 16);
  const clampedAlpha = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${clampedAlpha})`;
}
