export type SystemLimitCategory =
  | 'model'
  | 'agent'
  | 'files'
  | 'orchestration'
  | 'network'
  | 'storage';

export interface SystemConfigNumericLimits {
  // Model & streaming
  providerRequestTimeoutMs: number;
  providerStreamIdleTimeoutMs: number;
  modelFallbackAttempts: number;
  ollamaWarmupTimeoutMs: number;
  // Agent loop & tools
  agentOperationTimeoutMs: number;
  maxToolRounds: number;
  maxToolCalls: number;
  toolExecutionTimeoutMs: number;
  maxDuplicateToolRounds: number;
  maxAgentInputMessages: number;
  maxAgentMessageChars: number;
  // Project files, search & terminal
  maxFileReadChars: number;
  maxProjectReadFileBytes: number;
  maxSearchFileBytes: number;
  maxSearchMatches: number;
  maxInitialListedFiles: number;
  maxCommandOutputChars: number;
  // Team, Worker & Playbook orchestration
  teamMaxCycles: number;
  teamMaxTasksPerCycle: number;
  teamMaxContextRetries: number;
  workerMaxTotalChars: number;
  workerMaxHandoffFiles: number;
  workerMaxHandoffExcerptChars: number;
  playbookMaxPhases: number;
  playbookMaxToolCalls: number;
  playbookMaxDurationMs: number;
  playbookMaxFanOutConcurrency: number;
  playbookMaxFanOutBranches: number;
  // Web browser & Git remote
  browserFetchTimeoutMs: number;
  browserMaxHtmlBytes: number;
  browserMaxPageTextChars: number;
  browserMaxSearchResults: number;
  gitRemoteTimeoutMs: number;
  // Chat history, journals, downloads & voice
  maxChatSessions: number;
  maxMessagesPerSession: number;
  maxChatMessageChars: number;
  maxJournalEvents: number;
  maxConcurrentDownloads: number;
  voiceMaxTtsTextChars: number;
  voiceInferenceTimeoutMs: number;
}

export type SystemLimitKey = keyof SystemConfigNumericLimits;

export type SystemTokenBudgetUnlimitedKey =
  | 'responseReserveTokens'
  | 'maxHistoryMessages'
  | 'maxInitialContextChars';

export type SystemUnlimitedKey = SystemLimitKey | SystemTokenBudgetUnlimitedKey;

export interface SystemConfig extends SystemConfigNumericLimits {
  unlimited: Record<SystemUnlimitedKey, boolean>;
}

export interface SystemLimitFieldDefinition {
  key: SystemLimitKey;
  category: SystemLimitCategory;
  label: string;
  description: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  defaultValue: number;
}

export const SYSTEM_LIMIT_CATEGORIES: { id: SystemLimitCategory; title: string; description: string }[] = [
  {
    id: 'model',
    title: 'Модель и провайдер',
    description: 'Тайм-ауты ожидания ответа и потока, повторные попытки переключения и прогрев моделей.',
  },
  {
    id: 'agent',
    title: 'Цикл агента и диалог',
    description: 'Пределы длительности агентских операций, раундов/вызовов инструментов и размера входных сообщений.',
  },
  {
    id: 'files',
    title: 'Файлы проекта, поиск и терминал',
    description: 'Ограничения чтения файлов в контекст, индексации поиска по коду и буфера вывода команд.',
  },
  {
    id: 'orchestration',
    title: 'Командный запуск, Worker и Playbook',
    description: 'Лимиты циклов команды, бюджетов handoff-контекста, фаз Playbook и параллельного fan-out.',
  },
  {
    id: 'network',
    title: 'Веб-поиск, браузер и Git',
    description: 'Ограничения загрузки веб-страниц, объёма HTML/текста, результатов поиска и удалённых Git-операций.',
  },
  {
    id: 'storage',
    title: 'История, журналы, загрузки и голос',
    description: 'Пределы хранения сессий чата, событий журнала, параллельных скачиваний и голосового синтеза.',
  },
];

export const SYSTEM_LIMIT_DEFINITIONS: SystemLimitFieldDefinition[] = [
  // Model
  {
    key: 'providerRequestTimeoutMs',
    category: 'model',
    label: 'Тайм-аут ответа модели',
    description: 'Максимальное ожидание ответа от API до завершения запроса.',
    min: 1000,
    max: 300000,
    step: 1000,
    unit: 'мс',
    defaultValue: 30000,
  },
  {
    key: 'providerStreamIdleTimeoutMs',
    category: 'model',
    label: 'Тайм-аут потока',
    description: 'Максимальная пауза между фрагментами потокового ответа.',
    min: 1000,
    max: 300000,
    step: 1000,
    unit: 'мс',
    defaultValue: 60000,
  },
  {
    key: 'modelFallbackAttempts',
    category: 'model',
    label: 'Попытки переключения модели',
    description: 'Максимум моделей одного провайдера в одной цепочке запроса, включая исходную.',
    min: 1,
    max: 10,
    step: 1,
    unit: 'мод.',
    defaultValue: 5,
  },
  {
    key: 'ollamaWarmupTimeoutMs',
    category: 'model',
    label: 'Тайм-аут прогрева модели Ollama',
    description: 'Максимальное время ожидания загрузки весов Ollama при прогреве.',
    min: 5000,
    max: 600000,
    step: 5000,
    unit: 'мс',
    defaultValue: 120000,
  },

  // Agent
  {
    key: 'agentOperationTimeoutMs',
    category: 'agent',
    label: 'Лимит времени операции агента',
    description: 'Общее время выполнения одной агентской или командной операции.',
    min: 5000,
    max: 600000,
    step: 1000,
    unit: 'мс',
    defaultValue: 300000,
  },
  {
    key: 'maxToolRounds',
    category: 'agent',
    label: 'Максимум циклов инструментов',
    description: 'Сколько раундов подряд агент или субагент может запрашивать инструменты.',
    min: 1,
    max: 20,
    step: 1,
    unit: 'циклов',
    defaultValue: 6,
  },
  {
    key: 'maxToolCalls',
    category: 'agent',
    label: 'Максимум вызовов инструментов',
    description: 'Общий предел инструментальных вызовов за одну операцию.',
    min: 1,
    max: 100,
    step: 1,
    unit: 'вызовов',
    defaultValue: 12,
  },
  {
    key: 'toolExecutionTimeoutMs',
    category: 'agent',
    label: 'Лимит времени выполнения инструмента',
    description: 'Максимальное время выполнения команды терминала, Git-операции или инструмента модуля.',
    min: 1000,
    max: 600000,
    step: 1000,
    unit: 'мс',
    defaultValue: 30000,
  },
  {
    key: 'maxDuplicateToolRounds',
    category: 'agent',
    label: 'Лимит повторяющихся вызовов',
    description: 'Сколько одинаковых раундов чтения подряд допускается до принудительного перехода к отчёту.',
    min: 1,
    max: 20,
    step: 1,
    unit: 'раундов',
    defaultValue: 2,
  },
  {
    key: 'maxAgentInputMessages',
    category: 'agent',
    label: 'Макс. сообщений в запросе агенту',
    description: 'Предельное число сообщений истории, передаваемых в API-запрос /api/agents/chat.',
    min: 4,
    max: 500,
    step: 1,
    unit: 'сообщ.',
    defaultValue: 48,
  },
  {
    key: 'maxAgentMessageChars',
    category: 'agent',
    label: 'Макс. символов в сообщении агенту',
    description: 'Предельная длина текста одного входного сообщения в запросе агенту.',
    min: 4000,
    max: 2000000,
    step: 5000,
    unit: 'симв.',
    defaultValue: 100000,
  },

  // Files & terminal
  {
    key: 'maxFileReadChars',
    category: 'files',
    label: 'Лимит чтения файла в контекст',
    description: 'Максимальное количество символов файла, возвращаемое за один вызов чтения.',
    min: 2000,
    max: 500000,
    step: 1000,
    unit: 'симв.',
    defaultValue: 24000,
  },
  {
    key: 'maxProjectReadFileBytes',
    category: 'files',
    label: 'Макс. размер читаемого файла',
    description: 'Предельный размер файла на диске, допустимый для чтения в контекст проекта.',
    min: 65536,
    max: 104857600,
    step: 65536,
    unit: 'Б',
    defaultValue: 2097152,
  },
  {
    key: 'maxSearchFileBytes',
    category: 'files',
    label: 'Макс. размер файла при поиске',
    description: 'Файлы крупнее этого порога пропускаются при поиске по коду проекта.',
    min: 32768,
    max: 52428800,
    step: 32768,
    unit: 'Б',
    defaultValue: 524288,
  },
  {
    key: 'maxSearchMatches',
    category: 'files',
    label: 'Макс. совпадений поиска по коду',
    description: 'Предельное количество строк, возвращаемых инструментом search_project_code.',
    min: 10,
    max: 2000,
    step: 10,
    unit: 'совп.',
    defaultValue: 60,
  },
  {
    key: 'maxInitialListedFiles',
    category: 'files',
    label: 'Файлов в стартовом инвентаре',
    description: 'Максимум путей файлов в начальном контексте проекта и листинге директорий.',
    min: 20,
    max: 5000,
    step: 20,
    unit: 'файлов',
    defaultValue: 160,
  },
  {
    key: 'maxCommandOutputChars',
    category: 'files',
    label: 'Лимит вывода команды (stdout)',
    description: 'Сколько символов stdout команды передаётся агенту (stderr — половина этого значения).',
    min: 1000,
    max: 500000,
    step: 1000,
    unit: 'симв.',
    defaultValue: 12000,
  },

  // Orchestration
  {
    key: 'teamMaxCycles',
    category: 'orchestration',
    label: 'Макс. циклов команды',
    description: 'Максимальное число циклов диспетчеризации в одном командном запуске.',
    min: 1,
    max: 50,
    step: 1,
    unit: 'циклов',
    defaultValue: 4,
  },
  {
    key: 'teamMaxTasksPerCycle',
    category: 'orchestration',
    label: 'Макс. задач в цикле команды',
    description: 'Сколько подзадач допускается запланировать на один цикл командной работы.',
    min: 1,
    max: 50,
    step: 1,
    unit: 'задач',
    defaultValue: 8,
  },
  {
    key: 'teamMaxContextRetries',
    category: 'orchestration',
    label: 'Повторные запросы контекста Worker',
    description: 'Сколько раз задача Worker может быть перезапущена со статусом needs_more_context.',
    min: 0,
    max: 20,
    step: 1,
    unit: 'попыток',
    defaultValue: 2,
  },
  {
    key: 'workerMaxTotalChars',
    category: 'orchestration',
    label: 'Общий бюджет контекста Worker',
    description: 'Совокупный лимит символов контекста и дочитывания файлов для одного Worker.',
    min: 4000,
    max: 1000000,
    step: 2000,
    unit: 'симв.',
    defaultValue: 40000,
  },
  {
    key: 'workerMaxHandoffFiles',
    category: 'orchestration',
    label: 'Макс. файлов в handoff Worker',
    description: 'Сколько файлов передаётся в стартовый пакет контекста Worker.',
    min: 1,
    max: 200,
    step: 1,
    unit: 'файлов',
    defaultValue: 8,
  },
  {
    key: 'workerMaxHandoffExcerptChars',
    category: 'orchestration',
    label: 'Лимит выдержек в handoff Worker',
    description: 'Общий размер текстовых фрагментов файлов в пакете handoff.',
    min: 2000,
    max: 500000,
    step: 1000,
    unit: 'симв.',
    defaultValue: 16000,
  },
  {
    key: 'playbookMaxPhases',
    category: 'orchestration',
    label: 'Максимум фаз Playbook',
    description: 'Верхний предел исполняемых фаз за один запуск Playbook.',
    min: 1,
    max: 500,
    step: 1,
    unit: 'фаз',
    defaultValue: 24,
  },
  {
    key: 'playbookMaxToolCalls',
    category: 'orchestration',
    label: 'Макс. вызовов инструментов Playbook',
    description: 'Верхний предел инструментальных вызовов за один запуск Playbook.',
    min: 1,
    max: 1000,
    step: 5,
    unit: 'вызовов',
    defaultValue: 25,
  },
  {
    key: 'playbookMaxDurationMs',
    category: 'orchestration',
    label: 'Лимит длительности Playbook',
    description: 'Максимальное время выполнения сценария Playbook.',
    min: 5000,
    max: 3600000,
    step: 5000,
    unit: 'мс',
    defaultValue: 120000,
  },
  {
    key: 'playbookMaxFanOutConcurrency',
    category: 'orchestration',
    label: 'Параллельность fan-out Playbook',
    description: 'Максимум одновременно выполняемых параллельных веток fan-out.',
    min: 1,
    max: 64,
    step: 1,
    unit: 'ветвей',
    defaultValue: 8,
  },
  {
    key: 'playbookMaxFanOutBranches',
    category: 'orchestration',
    label: 'Макс. веток fan-out Playbook',
    description: 'Предельное количество дочерних веток в одном fan-out узле Playbook.',
    min: 1,
    max: 200,
    step: 1,
    unit: 'ветвей',
    defaultValue: 16,
  },

  // Network & Git
  {
    key: 'browserFetchTimeoutMs',
    category: 'network',
    label: 'Тайм-аут веб-запроса браузера',
    description: 'Время ожидания ответа при веб-поиске или открытии страницы браузерным инструментом.',
    min: 1000,
    max: 300000,
    step: 1000,
    unit: 'мс',
    defaultValue: 12000,
  },
  {
    key: 'browserMaxHtmlBytes',
    category: 'network',
    label: 'Макс. размер HTML веб-страницы',
    description: 'Предельный объём загружаемого HTML ответа при чтении страницы.',
    min: 65536,
    max: 52428800,
    step: 65536,
    unit: 'Б',
    defaultValue: 1048576,
  },
  {
    key: 'browserMaxPageTextChars',
    category: 'network',
    label: 'Лимит текста веб-страницы',
    description: 'Сколько очищенного текста страницы передаётся агенту за один запрос.',
    min: 1000,
    max: 500000,
    step: 1000,
    unit: 'симв.',
    defaultValue: 12000,
  },
  {
    key: 'browserMaxSearchResults',
    category: 'network',
    label: 'Максимум результатов веб-поиска',
    description: 'Сколько записей возвращается из поисковой выдачи за один запрос.',
    min: 1,
    max: 50,
    step: 1,
    unit: 'результ.',
    defaultValue: 6,
  },
  {
    key: 'gitRemoteTimeoutMs',
    category: 'network',
    label: 'Тайм-аут удалённых Git/SSH-операций',
    description: 'Максимальное ожидание при клонировании, fetch и проверке SSH-доступа.',
    min: 5000,
    max: 600000,
    step: 5000,
    unit: 'мс',
    defaultValue: 60000,
  },

  // Storage, history, downloads & voice
  {
    key: 'maxChatSessions',
    category: 'storage',
    label: 'Максимум сессий чата',
    description: 'Предельное число сохраняемых сессий чата в локальном хранилище.',
    min: 10,
    max: 10000,
    step: 10,
    unit: 'сессий',
    defaultValue: 500,
  },
  {
    key: 'maxMessagesPerSession',
    category: 'storage',
    label: 'Макс. сообщений в сессии чата',
    description: 'Допустимое количество сообщений в одной сохранённой сессии.',
    min: 50,
    max: 50000,
    step: 50,
    unit: 'сообщ.',
    defaultValue: 2000,
  },
  {
    key: 'maxChatMessageChars',
    category: 'storage',
    label: 'Макс. длина сообщения в истории',
    description: 'Предельная длина одного сообщения при сохранении истории чатов.',
    min: 10000,
    max: 5000000,
    step: 10000,
    unit: 'симв.',
    defaultValue: 250000,
  },
  {
    key: 'maxJournalEvents',
    category: 'storage',
    label: 'Максимум событий журнала агента',
    description: 'Сколько последних событий хранится в журнале агента.',
    min: 100,
    max: 100000,
    step: 100,
    unit: 'событий',
    defaultValue: 5000,
  },
  {
    key: 'maxConcurrentDownloads',
    category: 'storage',
    label: 'Макс. параллельных загрузок моделей',
    description: 'Сколько GGUF и голосовых моделей разрешено загружать одновременно.',
    min: 1,
    max: 16,
    step: 1,
    unit: 'потоков',
    defaultValue: 2,
  },
  {
    key: 'voiceMaxTtsTextChars',
    category: 'storage',
    label: 'Макс. длина текста для озвучки (TTS)',
    description: 'Ограничение количества символов, отправляемых на синтез речи.',
    min: 200,
    max: 100000,
    step: 100,
    unit: 'симв.',
    defaultValue: 3500,
  },
  {
    key: 'voiceInferenceTimeoutMs',
    category: 'storage',
    label: 'Тайм-аут голосового STT/TTS',
    description: 'Максимальное время ожидания распознавания или синтеза речи.',
    min: 5000,
    max: 600000,
    step: 5000,
    unit: 'мс',
    defaultValue: 60000,
  },
];

export const TOKEN_BUDGET_UNLIMITED_DEFINITIONS: {
  key: SystemTokenBudgetUnlimitedKey;
  label: string;
  description: string;
}[] = [
  {
    key: 'responseReserveTokens',
    label: 'Резерв токенов ответа (без потолка резерва)',
    description: 'Отключает удержание фиксированного резерва и позволяет использовать весь остаток окна модели.',
  },
  {
    key: 'maxHistoryMessages',
    label: 'Глубина истории сообщений в контексте',
    description: 'Передаёт всю историю диалога сессии без обрезки по количеству сообщений.',
  },
  {
    key: 'maxInitialContextChars',
    label: 'Объём стартового контекста проекта',
    description: 'Снимает лимит символов начального инвентаря проекта (в пределах окна модели).',
  },
];

export const ALL_SYSTEM_UNLIMITED_KEYS: SystemUnlimitedKey[] = [
  ...SYSTEM_LIMIT_DEFINITIONS.map((def) => def.key),
  ...TOKEN_BUDGET_UNLIMITED_DEFINITIONS.map((def) => def.key),
];

export const DEFAULT_SYSTEM_CONFIG: SystemConfig = {
  providerRequestTimeoutMs: 30000,
  providerStreamIdleTimeoutMs: 60000,
  modelFallbackAttempts: 5,
  ollamaWarmupTimeoutMs: 120000,
  agentOperationTimeoutMs: 300000,
  maxToolRounds: 6,
  maxToolCalls: 12,
  toolExecutionTimeoutMs: 30000,
  maxDuplicateToolRounds: 2,
  maxAgentInputMessages: 48,
  maxAgentMessageChars: 100000,
  maxFileReadChars: 24000,
  maxProjectReadFileBytes: 2097152,
  maxSearchFileBytes: 524288,
  maxSearchMatches: 60,
  maxInitialListedFiles: 160,
  maxCommandOutputChars: 12000,
  teamMaxCycles: 4,
  teamMaxTasksPerCycle: 8,
  teamMaxContextRetries: 2,
  workerMaxTotalChars: 40000,
  workerMaxHandoffFiles: 8,
  workerMaxHandoffExcerptChars: 16000,
  playbookMaxPhases: 24,
  playbookMaxToolCalls: 25,
  playbookMaxDurationMs: 120000,
  playbookMaxFanOutConcurrency: 8,
  playbookMaxFanOutBranches: 16,
  browserFetchTimeoutMs: 12000,
  browserMaxHtmlBytes: 1048576,
  browserMaxPageTextChars: 12000,
  browserMaxSearchResults: 6,
  gitRemoteTimeoutMs: 60000,
  maxChatSessions: 500,
  maxMessagesPerSession: 2000,
  maxChatMessageChars: 250000,
  maxJournalEvents: 5000,
  maxConcurrentDownloads: 2,
  voiceMaxTtsTextChars: 3500,
  voiceInferenceTimeoutMs: 60000,
  unlimited: Object.fromEntries(
    ALL_SYSTEM_UNLIMITED_KEYS.map((key) => [key, false]),
  ) as Record<SystemUnlimitedKey, boolean>,
};

export function normalizeSystemConfig(value: unknown): SystemConfig {
  const input = value && typeof value === 'object' ? (value as Partial<SystemConfig>) : {};
  const rawUnlimited = input.unlimited && typeof input.unlimited === 'object'
    ? (input.unlimited as Partial<Record<SystemUnlimitedKey, unknown>>)
    : {};
  const bounded = (candidate: unknown, fallback: number, min: number, max: number) =>
    typeof candidate === 'number' && Number.isInteger(candidate)
      ? Math.max(min, Math.min(max, candidate))
      : fallback;

  const numericEntries = Object.fromEntries(
    SYSTEM_LIMIT_DEFINITIONS.map((def) => [
      def.key,
      bounded(input[def.key], def.defaultValue, def.min, def.max),
    ]),
  ) as unknown as SystemConfigNumericLimits;

  const unlimitedEntries = Object.fromEntries(
    ALL_SYSTEM_UNLIMITED_KEYS.map((key) => [key, rawUnlimited[key] === true]),
  ) as Record<SystemUnlimitedKey, boolean>;

  return {
    ...numericEntries,
    unlimited: unlimitedEntries,
  };
}

export function setAllSystemLimitsUnlimited(config: SystemConfig, enabled: boolean): SystemConfig {
  const normalized = normalizeSystemConfig(config);
  return {
    ...normalized,
    unlimited: Object.fromEntries(
      ALL_SYSTEM_UNLIMITED_KEYS.map((key) => [key, enabled]),
    ) as Record<SystemUnlimitedKey, boolean>,
  };
}

export function countUnlimitedSystemLimits(config: SystemConfig): { active: number; total: number; allUnlimited: boolean } {
  const normalized = normalizeSystemConfig(config);
  const total = ALL_SYSTEM_UNLIMITED_KEYS.length;
  const active = ALL_SYSTEM_UNLIMITED_KEYS.filter((key) => normalized.unlimited[key]).length;
  return { active, total, allUnlimited: active === total };
}
