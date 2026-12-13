import type {
  AgentMemoryDoc,
  AgentSkill,
  ExecutionEnvConfig,
  FreeProviderProfile,
  GatewayChannelConfig,
  SubagentConfig,
  SubagentProviderSettings,
} from '../types/onecore';

export const INITIAL_FREE_PROVIDERS: FreeProviderProfile[] = [
  {
    id: 'prov-deepseek-api',
    kind: 'deepseek-api',
    name: 'DeepSeek API',
    badgeText: 'Облако · API-ключ',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'deepseek-chat',
    availableModels: ['deepseek-chat', 'deepseek-reasoner'],
    description:
      'Официальный облачный API DeepSeek. Требуется ключ провайдера; модель работает удалённо и не скачивается на компьютер.',
    status: 'idle',
  },
  {
    id: 'prov-qwen-api',
    kind: 'qwen-api',
    name: 'Qwen API (DashScope)',
    badgeText: 'Облако · API-ключ',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'qwen-plus',
    availableModels: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    description:
      'Официальный OpenAI-compatible API Qwen через DashScope. Требуется ключ провайдера; модели доступны в облаке без локальной загрузки.',
    status: 'idle',
  },
  {
    id: 'prov-openai-api',
    kind: 'openai-api',
    name: 'OpenAI API',
    badgeText: 'Облако · API-ключ',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'gpt-4o-mini',
    availableModels: ['gpt-4o-mini', 'gpt-4o'],
    description:
      'Официальный облачный API OpenAI. Требуется ключ провайдера и может взиматься плата по его тарифам.',
    status: 'idle',
  },
  {
    id: 'prov-llama-cpp',
    kind: 'llama-cpp',
    name: 'Локальный llama-server.exe',
    badgeText: '100% локально · Без лимитов',
    baseUrl: 'http://127.0.0.1:8080/v1',
    apiKey: '',
    requiresKey: false,
    isLocal: true,
    selectedModel: '',
    availableModels: [],
    description:
      'Управляемый локальный процесс llama.cpp. Укажите путь к llama-server.exe, выберите GGUF-модель и запускайте inference API на loopback-интерфейсе.',
    status: 'idle',
    lastCheckMessage: 'Ожидает запуска локального llama-server',
  },
  {
    id: 'prov-openrouter-free',
    kind: 'openrouter-free',
    name: 'OpenRouter (только :free модели)',
    badgeText: '$0.00 · Без карты · 20 RPM / 50–1000 RPD',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'openrouter/free',
    availableModels: [
      'openrouter/free',
      'qwen/qwen-2.5-coder-32b-instruct:free',
      'qwen/qwen3.8-27b:free',
      'google/gemma-4-31b-it:free',
      'nvidia/nemotron-3-ultra:free',
      'deepseek/deepseek-chat-v3-0324:free',
      'meta-llama/llama-3.3-70b-instruct:free',
    ],
    description:
      'Автоматический фильтр строго по бесплатным моделям (:free). Общий лимит аккаунта: 20 RPM, 50 RPD (<$10) или 1 000 RPD (от $10), сброс 00:00 UTC.',
    status: 'idle',
    lastCheckMessage: 'Нажмите «Загрузить :free модели» для живого списка',
  },
  {
    id: 'prov-ollama',
    kind: 'ollama',
    name: 'Ollama (локальный сервер)',
    badgeText: 'Локально · OpenAI API',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    requiresKey: false,
    isLocal: true,
    selectedModel: '',
    availableModels: [],
    description:
      'Прямое подключение к локальному демону Ollama без ограничений контекста или токенов.',
    status: 'idle',
  },
  {
    id: 'prov-lmstudio',
    kind: 'lmstudio',
    name: 'LM Studio (локальный сервер)',
    badgeText: 'Локально · Port 1234',
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiKey: '',
    requiresKey: false,
    isLocal: true,
    selectedModel: 'qwen2.5-coder-7b-instruct',
    availableModels: ['qwen2.5-coder-7b-instruct', 'codestral-22b-v0.1'],
    description:
      'Локальный OpenAI-compatible сервер LM Studio на порту 1234.',
    status: 'idle',
  },
  {
    id: 'prov-groq-free',
    kind: 'groq-free',
    name: 'Groq Free Tier',
    badgeText: 'Free · Без карты · 30 RPM / 1K RPD',
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'openai/gpt-oss-120b',
    availableModels: [
      'openai/gpt-oss-120b',
      'openai/gpt-oss-20b',
      'qwen/qwen3.8-27b',
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
    ],
    description:
      'Быстрый LPU-кластер Groq (без карты). По-модельные лимиты Free Tier: 30 RPM, 1 000 RPD, 8K TPM, 200K TPD.',
    status: 'idle',
  },
  {
    id: 'prov-gemini-free',
    kind: 'gemini-free',
    name: 'Google Gemini (AI Studio Free)',
    badgeText: 'Free Tier · Flash / Hydrogen',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'gemini-4-hydrogen',
    availableModels: [
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
      'gemini-2.5-flash-lite',
    ],
    description:
      'Официальный OpenAI-compatible API Google AI Studio. Free Tier действует на модели Flash / Flash-Lite / Hydrogen (сброс 00:00 PT; точные лимиты в AI Studio).',
    status: 'idle',
  },
  {
    id: 'prov-sambanova-free',
    kind: 'sambanova-free',
    name: 'SambaNova Cloud (Free Tier)',
    badgeText: 'Free · Без карты · 20 RPM / 20 RPD',
    baseUrl: 'https://api.sambanova.ai/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'gpt-oss-120b',
    availableModels: [
      'gpt-oss-120b',
      'gemma-4-31B-it',
    ],
    description:
      'Бесплатный тариф SambaNova без привязки карты. Лимиты на модель: 20 RPM, 20 RPD, 200 000 TPD (контекст 128K).',
    status: 'idle',
  },
  {
    id: 'prov-nvidia-nim',
    kind: 'nvidia-nim',
    name: 'NVIDIA NIM (Developer Free)',
    badgeText: 'Free · Без карты · ~40 RPM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'meta/llama-3.3-70b-instruct',
    availableModels: [
      'meta/llama-3.3-70b-instruct',
      'deepseek-ai/deepseek-r1',
      'qwen/qwen2.5-coder-32b-instruct',
      'nvidia/llama-3.1-nemotron-70b-instruct',
    ],
    description:
      'Бесплатная программа разработчика NVIDIA (без карты, для тестирования и прототипов). Мягкий динамический лимит ~40 RPM.',
    status: 'idle',
  },
  {
    id: 'prov-cohere-free',
    kind: 'cohere-free',
    name: 'Cohere API (Trial Free)',
    badgeText: 'Free Trial · Без карты · 20 RPM / 1K мес.',
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'command-a-plus-05-2026',
    availableModels: [
      'command-a-plus-05-2026',
      'command-a-03-2025',
      'command-r-plus-08-2024',
      'command-r-08-2024',
      'command-r7b-12-2024',
    ],
    description:
      'Бесплатный Trial-ключ Cohere Compatibility API без карты (некоммерческая оценка). Лимит: 20 RPM и 1 000 вызовов в месяц.',
    status: 'idle',
  },
  {
    id: 'prov-zhipu-free',
    kind: 'zhipu-free',
    name: 'Zhipu BigModel (GLM Flash Free)',
    badgeText: 'Free · $0/токен · до 1K RPD',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'glm-4.7-flash',
    availableModels: [
      'glm-4.7-flash',
      'glm-4.5-flash',
      'glm-4.6v-flash',
    ],
    description:
      'Бесплатная Flash-линейка Zhipu BigModel без привязки карты ($0 за токены). Лимит: до 1 000 RPD и 1–3 одновременных запроса.',
    status: 'idle',
  },
  {
    id: 'prov-mistral-free',
    kind: 'mistral-free',
    name: 'Mistral AI (Experiment)',
    badgeText: 'Free Experiment · ~1 RPS',
    baseUrl: 'https://api.mistral.ai/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'mistral-small-latest',
    availableModels: [
      'mistral-small-latest',
      'codestral-latest',
      'open-mistral-nemo',
    ],
    description:
      'План Mistral Experiment (~1 RPS / ~30 RPM после верификации; для части новых аккаунтов может потребоваться активация биллинга).',
    status: 'idle',
  },
  {
    id: 'prov-cerebras-free',
    kind: 'cerebras-free',
    name: 'Cerebras (Free Trial)',
    badgeText: 'Trial · до 1M TPD',
    baseUrl: 'https://api.cerebras.ai/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: 'gpt-oss-120b',
    availableModels: [
      'gpt-oss-120b',
      'qwen-3.8-27b',
      'inkling-2-small',
    ],
    description:
      'Высокоскоростной инференс Cerebras ($5 промо-кредиты при привязке способа оплаты). Лимиты Trial: 15–30 RPM, 30K–60K TPM, до 1M TPD.',
    status: 'idle',
  },
  {
    id: 'prov-cloudflare-ai',
    kind: 'cloudflare-ai',
    name: 'Cloudflare Workers AI (Free)',
    badgeText: 'Free · 10 000 Neurons/день',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: false,
    selectedModel: '@cf/openai/gpt-oss-120b',
    availableModels: [
      '@cf/openai/gpt-oss-120b',
      '@cf/qwen/qwen-3.8-27b',
      '@cf/zhipu/glm-4.7-flash',
    ],
    description:
      '10 000 Neurons/день бесплатно на Cloudflare Free (сброс 00:00 UTC, без автосписаний). Замените YOUR_ACCOUNT_ID в Base URL на ваш Account ID.',
    status: 'idle',
  },
  {
    id: 'prov-custom',
    kind: 'custom',
    name: 'Свой OpenAI-compatible сервер',
    badgeText: 'Любой URL / vLLM / LocalAI',
    baseUrl: 'http://127.0.0.1:8000/v1',
    apiKey: '',
    requiresKey: true,
    isLocal: true,
    selectedModel: 'custom-model',
    availableModels: ['custom-model'],
    description:
      'Подключение к любому OpenAI-compatible серверу (vLLM, TabbyAPI, LocalAI, VPS). API-ключ можно указать, если он требуется.',
    status: 'idle',
  },
];

export const INITIAL_SKILLS: AgentSkill[] = [
  {
    id: 'skill-http-range-gguf',
    slug: 'gguf-http-range-resume',
    title: 'Докачка GGUF по HTTP 206 + SHA256',
    category: 'Разработка',
    triggerHint: 'При работе с загрузкой весов, .part файлами или LFS-хэшами',
    contentMarkdown: `---
name: gguf-http-range-resume
description: Надёжная докачка больших GGUF-файлов через reqwest без падения на разрыве сети
---
1. Проверять размер существующего \`.part\` файла и отправлять заголовок \`Range: bytes=<offset>-\`.
2. Обрабатывать HTTP 206 Partial Content и HTTP 200 (если сервер сбросил смещение — перезаписать файл с нуля).
3. После завершения потока вычислять SHA256 через потоковый хешер перед переименованием \`.part\` -> \`.gguf\`.`,
    enabled: true,
    usageCount: 0,
    source: 'builtin',
    updatedAt: '',
  },
  {
    id: 'skill-windows-gpu-probe',
    slug: 'windows-gpu-probe-no-freeze',
    title: 'Неблокирующий авто-детект GPU (CUDA / Vulkan)',
    category: 'DevOps',
    triggerHint: 'При запуске llama-server.exe или диагностике VRAM на Windows',
    contentMarkdown: `---
name: windows-gpu-probe-no-freeze
description: Безопасный выбор бэкенда GPU без зависания UI WebView2
---
1. Запускать \`nvidia-smi\` только внутри \`tokio::task::spawn_blocking\` с флагом \`CREATE_NO_WINDOW\`.
2. При отсутствии NVIDIA автоматически переключаться на \`--gpu-layers\` через Vulkan 1.3 или CPU AVX2.`,
    enabled: true,
    usageCount: 0,
    source: 'learned',
    updatedAt: '',
  },
  {
    id: 'skill-tauri-cloud-ci',
    slug: 'tauri-windows-cloud-release',
    title: 'Облачная сборка Tauri 2.0 без локального MSVC',
    category: 'DevOps',
    triggerHint: 'При ошибке MSVC 8012 или обновлении GitHub Actions',
    contentMarkdown: `---
name: tauri-windows-cloud-release
description: Сборка .exe и .msi в GitHub Actions и установка на Windows без Build Tools
---
1. Использовать \`npm install --legacy-peer-deps\` на \`windows-latest\` без обязательного \`package-lock.json\`.
2. Скачивать sidecar \`llama-server.exe\` и публиковать артефакты через \`tauri-apps/tauri-action\`.`,
    enabled: true,
    usageCount: 0,
    source: 'learned',
    updatedAt: '',
  },
  {
    id: 'skill-sqlite-checkpoint',
    slug: 'atomic-sqlite-checkpoint',
    title: 'Атомарные Checkpoints перед правкой файлов',
    category: 'Автоматизация',
    triggerHint: 'Перед любым replace_in_file или записью в режиме Act',
    contentMarkdown: `---
name: atomic-sqlite-checkpoint
description: Снапшот исходников до применения диффа с мгновенным откатом
---
1. Снимать копию всех изменяемых файлов в локальный снапшот перед применением патча.
2. Помечать сообщение в чате идентификатором Checkpoint для отката в 1 клик.`,
    enabled: true,
    usageCount: 0,
    source: 'builtin',
    updatedAt: '',
  },
];

export const INITIAL_MEMORY_DOCS: AgentMemoryDoc[] = [
  {
    key: 'soul',
    filename: 'SOUL.md',
    title: 'Характер и стиль агента',
    description: 'Вдохновлено OneCore SOUL.md: краткость, точность и фокус на рабочем коде без воды.',
    content: `Ты — автономный инженерный агент ONE CORE AI (Cline + OneCore).
Отвечай прямо, по существу, без лишних вводных фраз.
Перед правкой кода в режиме Act всегда сохраняй Checkpoint и объясняй проверяемый результат.
Предлагай сохранять удачные решения в библиотеку навыков SKILL.md.`,
    updatedAt: '',
  },
  {
    key: 'memory',
    filename: 'MEMORY.md',
    title: 'Накопленная память проекта',
    description: 'Устойчивые факты о репозитории, архитектуре и решениях, доступные во всех сессиях.',
    content: `- Репозиторий: alexpikman/OneCoreAI (Windows 10/11, Tauri 2.0, React 19, Vite, Express, llama.cpp).
- На ПК пользователя избегать локальной установки MSVC Build Tools (ошибка 8012) — сборка .exe/.msi идёт через GitHub Actions.
- Предпочтение: 100% бесплатные провайдеры (локальный llama-server.exe, Ollama, OpenRouter :free).`,
    updatedAt: '',
  },
  {
    key: 'user',
    filename: 'USER.md',
    title: 'Профиль и предпочтения пользователя',
    description: 'Стек, язык общения, привычные инструменты и правила безопасности.',
    content: `- Язык интерфейса и ответов: русский.
- ОС: Windows 10/11 (PowerShell 7 / Windows Terminal).
- Принцип работы: бесплатно и без искусственных ограничений, полный контроль над областями чата.`,
    updatedAt: '',
  },
];

const createSubagentProviderSettings = (): SubagentProviderSettings => ({
  providerCategory: 'llama-server',
  providerSelectionByCategory: {
    local: 'prov-ollama',
    cloud: 'prov-deepseek-api',
    compatible: 'prov-custom',
    'llama-server': 'prov-llama-cpp',
  },
  providers: INITIAL_FREE_PROVIDERS.map((provider) => ({
    ...provider,
    availableModels: [...provider.availableModels],
  })),
});

export const INITIAL_SUBAGENT_CONFIG: SubagentConfig = {
  enabled: true,
  maxParallel: 4,
  maxIterations: 12,
  defaultRoleId: 'role-reviewer',
  defaultProviderId: 'prov-llama-cpp',
  ...createSubagentProviderSettings(),
  providerProfilesByRole: Object.fromEntries(
    ['role-developer', 'role-architect', 'role-reviewer', 'role-qa'].map((roleId) => [
      roleId,
      createSubagentProviderSettings(),
    ]),
  ),
  teamRoleSettings: {
    researcher: { enabled: true },
    analyst: { enabled: true },
    architect: { enabled: true },
    developer: { enabled: true },
    coder: { enabled: true },
    tester: { enabled: true },
    qa: { enabled: true },
    reviewer: { enabled: true },
  },
  autoSummarizeResult: true,
  rules: [
    { id: 'sub-rule-plan', title: 'Сверяться с планом проекта', instruction: 'Перед выполнением изучи план проекта и выполняй только относящиеся к порученной подзадаче пункты.', enabled: true, locked: true, bindToPlan: true },
    { id: 'sub-rule-scope', title: 'Работать в пределах подзадачи', instruction: 'Не расширяй область работ без согласования. Не дублируй задачи других субагентов.', enabled: true, locked: true, bindToPlan: false },
    { id: 'sub-rule-report', title: 'Возвращать проверяемый результат', instruction: 'В отчёте перечисли изученные файлы, сделанные изменения, запущенные проверки и нерешённые вопросы. Не утверждай о выполнении без подтверждения.', enabled: true, locked: false, bindToPlan: true },
    { id: 'sub-rule-safe', title: 'Не выполнять опасные действия самостоятельно', instruction: 'Не удаляй данные, не меняй настройки доступа и не выполняй внешние побочные действия без отдельного разрешения.', enabled: true, locked: true, bindToPlan: false },
  ],
};

export const INITIAL_EXECUTION_ENV: ExecutionEnvConfig = {
  activeEnv: 'local',
  localShell: 'powershell',
  localWorkdir: 'C:\\Projects\\OneCoreAI',
  sshHostId: 'host-github',
  dockerImage: 'rust:1.83-slim',
  dockerWorkdir: '/workspace',
  dockerMountWorkspace: true,
  dockerNetworkMode: 'bridge',
  requireApprovalBeforeExec: true,
};

export const INITIAL_GATEWAYS: GatewayChannelConfig[] = [
  {
    id: 'telegram',
    name: 'Telegram Bot Gateway',
    enabled: false,
    botToken: '',
    allowedChatIds: '',
    prefixCommand: '/onecore',
    autoReplyVoiceNotes: true,
    requireApprovalForWrite: true,
    status: 'idle',
    statusMessage: 'Укажите токен от @BotFather для проверки и запуска шлюза',
  },
  {
    id: 'discord',
    name: 'Discord Bot Gateway',
    enabled: false,
    botToken: '',
    allowedChatIds: '',
    prefixCommand: '!onecore',
    autoReplyVoiceNotes: false,
    requireApprovalForWrite: true,
    status: 'idle',
    statusMessage: 'Подключение по Bot Token из Discord Developer Portal',
  },
  {
    id: 'slack',
    name: 'Slack Socket Mode',
    enabled: false,
    botToken: '',
    allowedChatIds: '',
    prefixCommand: '/onecore',
    autoReplyVoiceNotes: false,
    requireApprovalForWrite: true,
    status: 'idle',
    statusMessage: 'Поддержка Socket Mode App Token (xapp-...) и Bot Token (xoxb-...)',
  },
];

export interface SlashCommandDef {
  command: string;
  syntax: string;
  description: string;
}

export const ONECORE_SLASH_COMMANDS: SlashCommandDef[] = [
  {
    command: '/web',
    syntax: '/web <поисковый запрос>',
    description: 'Найти и прочитать публичные веб-страницы без выполнения действий на сайтах',
  },
  {
    command: '/browse',
    syntax: '/browse <HTTPS-адрес>',
    description: 'Прочитать текст публичной HTTPS-страницы',
  },
  {
    command: '/run',
    syntax: '/run <команда терминала>',
    description: 'Реально выполнить команду в папке активного проекта',
  },
  {
    command: '/git',
    syntax: '/git status | diff | log | fetch',
    description: 'Выполнить реальную команду git в папке проекта',
  },
  {
    command: '/search',
    syntax: '/search <строка>',
    description: 'Поиск по исходному коду в папке активного проекта',
  },
  {
    command: '/undo',
    syntax: '/undo',
    description: 'Откатить последнее изменение файла агентом на диске',
  },
  {
    command: '/skill',
    syntax: '/skill <название или задача>',
    description: 'Найти, подключить или создать навык SKILL.md',
  },
  {
    command: '/memory',
    syntax: '/memory <факт для запоминания>',
    description: 'Сохранить факт в долговременную память MEMORY.md',
  },
  {
    command: '/subagent',
    syntax: '/subagent <задача воркеру>',
    description: 'Запустить параллельного субагента через реальный API провайдера',
  },
  {
    command: '/env',
    syntax: '/env local | ssh | docker',
    description: 'Переключить среду выполнения команд терминала',
  },
  {
    command: '/provider',
    syntax: '/provider llama | openrouter | ollama',
    description: 'Переключить бесплатный провайдер модели без ограничений',
  },
];

export function buildGatewayStartScript(
  gateways: GatewayChannelConfig[],
  activeProvider: FreeProviderProfile | undefined,
  envConfig: ExecutionEnvConfig,
): string {
  const tg = gateways.find((g) => g.id === 'telegram');
  const dc = gateways.find((g) => g.id === 'discord');
  const sl = gateways.find((g) => g.id === 'slack');

  return `# ONE CORE AI — Запуск бесплатного шлюза мессенджеров (OneCore Gateway Bridge)
$ErrorActionPreference = "Stop"

$env:ONECORE_PROVIDER_URL = "${activeProvider?.baseUrl ?? 'http://127.0.0.1:8080/v1'}"
$env:ONECORE_PROVIDER_MODEL = "${activeProvider?.selectedModel ?? 'Qwen2.5-Coder-7B-Instruct-Q4_K_M'}"
$env:ONECORE_EXEC_ENV = "${envConfig.activeEnv}"
${tg?.botToken ? `$env:TELEGRAM_BOT_TOKEN = "${tg.botToken}"` : '# $env:TELEGRAM_BOT_TOKEN = "123456:ABC..."'}
${tg?.allowedChatIds ? `$env:TELEGRAM_ALLOWED_USERS = "${tg.allowedChatIds}"` : '# $env:TELEGRAM_ALLOWED_USERS = "123456789"'}
${dc?.botToken ? `$env:DISCORD_BOT_TOKEN = "${dc.botToken}"` : '# $env:DISCORD_BOT_TOKEN = "..."'}
${sl?.botToken ? `$env:SLACK_BOT_TOKEN = "${sl.botToken}"` : '# $env:SLACK_BOT_TOKEN = "xoxb-..."'}

Write-Host "Шлюз ONE CORE AI настроен на провайдер: $env:ONECORE_PROVIDER_MODEL ($env:ONECORE_EXEC_ENV)" -ForegroundColor Cyan
Write-Host "Для непрерывной работы держите окно PowerShell открытым или запустите через Task Scheduler." -ForegroundColor Gray`;
}
