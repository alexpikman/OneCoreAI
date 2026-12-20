export interface SystemLockInfo {
  locked: boolean;
  reason: string;
}

export interface StructureElementMeta {
  id: string;
  label: string;
  kind: 'card' | 'tab' | 'panel' | 'control' | 'visibility-group' | 'config-field';
  systemLocked: boolean;
  systemReason?: string;
  allowedOperations: readonly string[];
  description?: string;
}

export interface StructureBlockMeta {
  id: string;
  title: string;
  kind: 'dashboard-section' | 'composite-pane' | 'builtin-section' | 'modular-block';
  systemLocked: boolean;
  systemReason?: string;
  allowedOperations: readonly string[];
  elements: readonly StructureElementMeta[];
}

export interface PageStructureMeta {
  pageId: string;
  navItemId?: string;
  title: string;
  renderer: string;
  standaloneRoute?: boolean;
  routeHint?: string;
  supportsModularBlocks: boolean;
  protectedTarget: boolean;
  systemLock?: SystemLockInfo;
  blocks: readonly StructureBlockMeta[];
}

export interface StandaloneSystemRouteMeta {
  pageId: string;
  tab: string;
  title: string;
  renderer: string;
  entryPoint: string;
  systemReason: string;
}

export const BUILTIN_GROUP_IDS = [
  'chat-group',
  'context',
  'providers-group',
  'models-group',
  'ai-agents',
  'integrations',
  'settings',
  'modules-group',
  'knowledge',
  'logs',
] as const;

export const STANDALONE_SYSTEM_ROUTES: readonly StandaloneSystemRouteMeta[] = [
  {
    pageId: 'page.dashboard',
    tab: 'dashboard',
    title: 'Дашборд',
    renderer: 'DashboardPage',
    entryPoint: 'Кнопка «Дашборд системы» в PageContextSidebar и маршрут по умолчанию в App.tsx',
    systemReason: 'Системный корневой маршрут вне левых разделов NAV_GROUPS: нельзя удалить или перенести в JSX-компонент другого типа; уровни 4–5 (сетка, секции, карточки и доп. блоки) редактируются.',
  },
  {
    pageId: 'page.agent-history',
    tab: 'agent-journal',
    title: 'История диалогов',
    renderer: 'AgentHistoryPage',
    entryPoint: 'Кнопка истории диалогов из контекста рабочей станции / App.tsx',
    systemReason: 'Прямой системный маршрут (tab: "agent-journal"): не включён в NAV_GROUPS, связан с chat-сессиями.',
  },
  {
    pageId: 'page.operations-log-permissions',
    tab: 'permissions',
    title: 'Разрешения и политики',
    renderer: 'OperationsLogPage (initialView="permissions")',
    entryPoint: 'Быстрый переход из PageContextSidebar OCC («Открыть Библиотеку разрешений»)',
    systemReason: 'Прямой алиас вкладки журнала операций (tab: "permissions"): привязан к режиму фильтрации permissions.',
  },
  {
    pageId: 'page.operations-log-errors',
    tab: 'error-log',
    title: 'Журнал ошибок',
    renderer: 'OperationsLogPage (initialView="errors")',
    entryPoint: 'Быстрый системный переход (tab: "error-log")',
    systemReason: 'Прямой алиас вкладки журнала операций (tab: "error-log"): привязан к режиму фильтрации errors.',
  },
];

export const SYSTEM_GROUP_RULES: Record<string, {
  deleteLocked: SystemLockInfo;
  reorderLocked?: SystemLockInfo;
  visibilityLocked?: SystemLockInfo;
  subsectionsLocked?: SystemLockInfo;
}> = {
  'chat-group': {
    deleteLocked: {
      locked: true,
      reason: 'Раздел «Чат» (chat-group) является обязательным системным слотом в левой навигации.',
    },
    reorderLocked: {
      locked: true,
      reason: 'Закреплён первым слотом над основным списком разделов в AppNavigation.tsx (chatNavigationGroup).',
    },
    visibilityLocked: {
      locked: true,
      reason: 'Скрытие раздела «Чат» заблокировано: рабочая станция агента всегда должна оставаться доступной.',
    },
    subsectionsLocked: {
      locked: true,
      reason: 'Верхний слот chat-group в AppNavigation.tsx допускает ровно один прямой пункт (chat) без подразделов и вложенных пунктов.',
    },
  },
};

export const SYSTEM_ITEM_RULES: Record<string, {
  groupMoveLocked?: SystemLockInfo;
  visibilityLocked?: SystemLockInfo;
  directMoveApiLocked?: SystemLockInfo;
}> = {
  chat: {
    groupMoveLocked: {
      locked: true,
      reason: 'Пункт «Чат» (page.workstation) жёстко связан с верхним слотом chatNavigationGroup в AppNavigation.tsx и составной страницей WorkstationPage.',
    },
    visibilityLocked: {
      locked: true,
      reason: 'Скрытие основного чата заблокировано системным контрактом рабочего пространства.',
    },
    directMoveApiLocked: {
      locked: true,
      reason: 'Составная рабочая область (CenterAgentPane + RightInspectorPane) защищена от переноса через API.',
    },
  },
  projects: {
    directMoveApiLocked: {
      locked: true,
      reason: 'Страница «Проекты» связана с модальным окном плана (planModalOpen / onClosePlanModal) в прямом move-item API и защищена от внешних модульных блоков.',
    },
  },
  tasks: {
    directMoveApiLocked: {
      locked: true,
      reason: 'Страница «Задачи» зависит от внешнего состояния projectFilterId и callbacks синхронизации из App.tsx.',
    },
  },
  processes: {
    directMoveApiLocked: {
      locked: true,
      reason: 'Страница «Процессы» зависит от внешнего состояния projectFilterId и callbacks синхронизации из App.tsx.',
    },
  },
  'project-history': {
    directMoveApiLocked: {
      locked: true,
      reason: 'Страница «История проекта» зависит от внешнего состояния projectFilterId и callbacks синхронизации из App.tsx.',
    },
  },
  system: {
    directMoveApiLocked: {
      locked: true,
      reason: 'Страница «Система» объединяет системную диагностику, установку и параметры токенов.',
    },
  },
};

export const PAGE_BLOCK_ELEMENTS_META: Record<string, readonly StructureElementMeta[]> = {
  'block.system-health': [
    { id: 'elem.sys.cpu', label: 'Карточка CPU', kind: 'card', systemLocked: true, systemReason: 'Привязана к telemetry.system', allowedOperations: ['Открытие SystemPage'] },
    { id: 'elem.sys.ram', label: 'Карточка RAM', kind: 'card', systemLocked: true, systemReason: 'Привязана к telemetry.system', allowedOperations: ['Открытие SystemPage'] },
    { id: 'elem.sys.gpu', label: 'Карточка GPU / VRAM', kind: 'card', systemLocked: true, systemReason: 'Привязана к telemetry.system', allowedOperations: ['Открытие SystemPage'] },
    { id: 'elem.sys.disk', label: 'Карточка Диск', kind: 'card', systemLocked: true, systemReason: 'Привязана к telemetry.system', allowedOperations: ['Открытие SystemPage'] },
  ],
  'block.ai-infrastructure': [
    { id: 'elem.ai.models', label: 'Счётчик локальных моделей', kind: 'card', systemLocked: true, systemReason: 'Читает models.installed', allowedOperations: ['Переход в Провайдеры/Модели'] },
    { id: 'elem.ai.providers', label: 'Счётчик провайдеров', kind: 'card', systemLocked: true, systemReason: 'Читает providers.registry', allowedOperations: ['Переход в Провайдеры'] },
    { id: 'elem.ai.runtime', label: 'Статус inference-сервера', kind: 'card', systemLocked: true, systemReason: 'Читает serverStatus/agentActivity', allowedOperations: ['Просмотр'] },
  ],
  'block.work-activity': [
    { id: 'elem.act.projects', label: 'Сводка проектов', kind: 'card', systemLocked: true, systemReason: 'Читает projects.active', allowedOperations: ['Переход в Проекты'] },
    { id: 'elem.act.tasks', label: 'Задачи в работе', kind: 'card', systemLocked: true, systemReason: 'Читает tasks.list', allowedOperations: ['Переход в Задачи'] },
    { id: 'elem.act.processes', label: 'Активные процессы', kind: 'card', systemLocked: true, systemReason: 'Читает processes.list', allowedOperations: ['Переход в Процессы'] },
    { id: 'elem.act.connections', label: 'Подключения интеграций', kind: 'card', systemLocked: true, systemReason: 'Читает sshHosts/gateways/github', allowedOperations: ['Просмотр'] },
  ],
  'block.attention-issues': [
    { id: 'elem.issues.counter', label: 'Счётчик предупреждений и сбоев', kind: 'control', systemLocked: true, systemReason: 'Агрегирует ошибки runtime и реестра', allowedOperations: ['Просмотр'] },
    { id: 'elem.issues.link', label: 'Ссылка в Журнал операций', kind: 'control', systemLocked: true, systemReason: 'Навигация open:operations-log', allowedOperations: ['Переход'] },
  ],
  'block.quick-notes': [
    { id: 'elem.notes.list', label: 'Превью последних заметок (до 4)', kind: 'card', systemLocked: true, systemReason: 'Привязан к API /api/notes модуля notes', allowedOperations: ['Просмотр'] },
    { id: 'elem.notes.open', label: 'Кнопка «Открыть заметки»', kind: 'control', systemLocked: true, systemReason: 'Навигация open:notes', allowedOperations: ['Переход'] },
  ],
  'block.recent-operations': [
    { id: 'cfg.limit', label: 'Параметр: Лимит событий (limit: 1–20)', kind: 'config-field', systemLocked: false, allowedOperations: ['Редактирование', 'Сброс'] },
    { id: 'cfg.onlyErrors', label: 'Параметр: Фильтр «Только ошибки» (onlyErrors)', kind: 'config-field', systemLocked: false, allowedOperations: ['Переключение'] },
    { id: 'elem.ops.list', label: 'Лента записей /api/journal', kind: 'card', systemLocked: true, systemReason: 'Связана с модулем logs и API журнала', allowedOperations: ['Переход в Debug Flow'] },
  ],
  'block.active-tasks': [
    { id: 'cfg.limit', label: 'Параметр: Лимит задач (limit: 1–20)', kind: 'config-field', systemLocked: false, allowedOperations: ['Редактирование'] },
    { id: 'cfg.showCompleted', label: 'Параметр: Показывать выполненные (showCompleted)', kind: 'config-field', systemLocked: false, allowedOperations: ['Переключение'] },
    { id: 'elem.tasks.rows', label: 'Список задач projectWorkspace.tasks', kind: 'card', systemLocked: true, systemReason: 'Привязан к активному проекту в Zustand store', allowedOperations: ['Переход в Задачи'] },
  ],
  'block.module-status': [
    { id: 'elem.mod.active', label: 'Индикатор «Активны»', kind: 'card', systemLocked: true, systemReason: 'Синхронизирован с moduleStatusClient', allowedOperations: ['Просмотр'] },
    { id: 'elem.mod.disabled', label: 'Индикатор «Отключены»', kind: 'card', systemLocked: true, systemReason: 'Синхронизирован с moduleStatusClient', allowedOperations: ['Просмотр'] },
    { id: 'elem.mod.failed', label: 'Индикатор «Изолированы»', kind: 'card', systemLocked: true, systemReason: 'Синхронизирован с moduleStatusClient', allowedOperations: ['Переход в Систему → Модули'] },
  ],
  'block.workspace-banner': [
    { id: 'cfg.heading', label: 'Параметр: Заголовок памятки (heading)', kind: 'config-field', systemLocked: false, allowedOperations: ['Редактирование текста'] },
    { id: 'cfg.body', label: 'Параметр: Текст содержимого (body)', kind: 'config-field', systemLocked: false, allowedOperations: ['Редактирование текста'] },
  ],
  'block.workstation-agent-pane': [
    { id: 'elem.ws.stream', label: 'Полотно диалога и потока инструментов General Agent', kind: 'panel', systemLocked: true, systemReason: 'Привязано к WorkstationPage и RightInspectorPane (page.workstation)', allowedOperations: ['Просмотр', 'Настройка видимости в Интерфейсе'] },
    { id: 'elem.ws.composer', label: 'Область ввода, ролей и Checkpoints', kind: 'control', systemLocked: true, systemReason: 'Завязано на сессию агента и approval flow', allowedOperations: ['Просмотр'] },
  ],
  'block.projects-plan-host': [
    { id: 'elem.proj.modal', label: 'Контроллер модального окна плана проекта', kind: 'control', systemLocked: true, systemReason: 'Привязан к planModalOpen / onClosePlanModal на странице «Проекты»', allowedOperations: ['Просмотр'] },
  ],
};

function lockedTabs(
  items: ReadonlyArray<{ id: string; label: string }>,
  reason: string,
): StructureElementMeta[] {
  return items.map((item) => ({
    id: `tab.${item.id}`,
    label: `Вкладка: ${item.label}`,
    kind: 'tab',
    systemLocked: true,
    systemReason: reason,
    allowedOperations: ['Просмотр привязки к маршруту'],
  }));
}

function lockedControls(
  items: ReadonlyArray<{ id: string; label: string }>,
  reason: string,
): StructureElementMeta[] {
  return items.map((item) => ({
    id: item.id,
    label: item.label,
    kind: 'control',
    systemLocked: true,
    systemReason: reason,
    allowedOperations: ['Просмотр'],
  }));
}

export const BUILTIN_PAGE_STRUCTURE_CATALOG: readonly PageStructureMeta[] = [
  {
    pageId: 'page.dashboard',
    title: 'Дашборд',
    renderer: 'DashboardPage',
    standaloneRoute: true,
    routeHint: 'PageContextSidebar → «Дашборд системы» (tab: dashboard)',
    supportsModularBlocks: true,
    protectedTarget: false,
    blocks: [],
  },
  {
    pageId: 'page.workstation',
    navItemId: 'chat',
    title: 'Рабочая станция (Чат)',
    renderer: 'WorkstationPage',
    supportsModularBlocks: false,
    protectedTarget: true,
    systemLock: {
      locked: true,
      reason: 'Составная рабочая область (PROTECTED_TARGET_PAGES): CenterAgentPane и RightInspectorPane связаны общим состоянием mobileInspectorOpen, chatVisibility и активной сессией агента.',
    },
    blocks: [
      {
        id: 'ws.center-agent-pane',
        title: 'CenterAgentPane — Центральное полотно диалога и потока агента',
        kind: 'composite-pane',
        systemLocked: true,
        systemReason: 'Нельзя перенести или удалить отдельно от RightInspectorPane (constraints: keep-center-and-inspector-together). Видимость внутренних областей управляется через chatVisibility ниже на странице «Интерфейс».',
        allowedOperations: ['Просмотр элементов', 'Управление видимостью областей в Настройки → Интерфейс'],
        elements: lockedControls(
          [
            { id: 'ws.role-switcher', label: 'Шапка ролей агента (showRoleSwitcher)' },
            { id: 'ws.toolbar', label: 'Панель инструментов чата ACT/PLAN, путь проекта, браузер, терминал (showToolbar)' },
            { id: 'ws.task-banner', label: 'Панель задачи Cline (showTaskBanner)' },
            { id: 'ws.message-stream', label: 'Поток сообщений, read_file чипы, диффы, терминал и Checkpoints' },
            { id: 'ws.quick-prompts', label: 'Быстрые сценарии промптов (showQuickPrompts)' },
            { id: 'ws.composer', label: 'Область ввода сообщений и строка токенов (showComposerStatusRow)' },
          ],
          'Элементы диалога связаны с chatHistoryManager, approval flow и Zustand-сессиями.',
        ),
      },
      {
        id: 'ws.right-inspector-pane',
        title: 'RightInspectorPane — Правая панель телеметрии и контекста',
        kind: 'composite-pane',
        systemLocked: true,
        systemReason: 'Объединена с CenterAgentPane в WorkstationPage; скрытие целиком или по блокам выполняется через navigationVisibility / chatVisibility.',
        allowedOperations: ['Просмотр блоков инспектора', 'Управление видимостью блоков в разделе ниже'],
        elements: lockedControls(
          [
            { id: 'right.checkpoints', label: 'Контрольные точки (Checkpoints)' },
            { id: 'right.quick-actions', label: 'Быстрые действия' },
            { id: 'right.subagents', label: 'Субагенты' },
            { id: 'right.project', label: 'Проект и доступы' },
            { id: 'right.capabilities', label: 'Возможности модели' },
            { id: 'right.tokens', label: 'Токены и память' },
            { id: 'right.runtime', label: 'Локальный рантайм' },
            { id: 'right.inference', label: 'Параметры инференса' },
            { id: 'right.active-context', label: 'Активный контекст файлов' },
          ],
          'Порядок и состав телеметрии жёстко связаны с обработчиками RightInspectorPane.',
        ),
      },
    ],
  },
  {
    pageId: 'page.projects',
    navItemId: 'projects',
    title: 'Проекты',
    renderer: 'ProjectsPage',
    supportsModularBlocks: false,
    protectedTarget: true,
    systemLock: {
      locked: true,
      reason: 'Защищённый целевой контракт (PROTECTED_TARGET_PAGES): страница получает planModalOpen и onClosePlanModal из App.tsx + PageContextSidebar.',
    },
    blocks: [
      {
        id: 'projects.tabs',
        title: 'Переключатель разделов проектов (SecondaryTabBar)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Вкладки связаны с projectsSection в useOneCoreStore и компонентом ProjectAllowedToolsPage.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'list', label: 'Список проектов' },
            { id: 'allowed-tools', label: 'Разрешённые инструменты' },
          ],
          'Привязка к useProjectsFacade / projectsSection.',
        ),
      },
      {
        id: 'projects.plan-modal',
        title: 'Мастер / модальное окно плана проекта',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Управляется внешним состоянием planModalOpen из App.tsx и PageContextSidebar.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [{ id: 'projects.plan-btn', label: 'Форма создания и редактирования проекта / allowedTools' }],
          'Связана с API /api/projects.',
        ),
      },
    ],
  },
  {
    pageId: 'page.tasks',
    navItemId: 'tasks',
    title: 'Задачи',
    renderer: 'TasksPage',
    supportsModularBlocks: false,
    protectedTarget: true,
    systemLock: {
      locked: true,
      reason: 'Защищённый целевой контракт (PROTECTED_TARGET_PAGES): принимает projectFilterId и callbacks синхронизации списка проектов.',
    },
    blocks: [
      {
        id: 'tasks.workspace',
        title: 'Рабочая область задач проекта',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Фильтрация и создание задач завязаны на onProjectFilterChange и onProjectCountChange.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'tasks.form', label: 'Форма создания и редактирования задачи' },
            { id: 'tasks.list', label: 'Список и статусы задач проекта' },
          ],
          'Внутреннее состояние компонента TasksPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.processes',
    navItemId: 'processes',
    title: 'Процессы',
    renderer: 'ProcessesPage',
    supportsModularBlocks: false,
    protectedTarget: true,
    systemLock: {
      locked: true,
      reason: 'Защищённый целевой контракт (PROTECTED_TARGET_PAGES): принимает projectFilterId и callbacks синхронизации количества процессов.',
    },
    blocks: [
      {
        id: 'processes.stream',
        title: 'Монитор процессов и событий оркестрации',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связана с потоком событий и активным проектом.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'processes.nodes', label: 'Узлы и операции выполнения' },
            { id: 'processes.docs-btn', label: 'Переход к окну документов' },
          ],
          'Внутренняя разметка ProcessesPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.files',
    navItemId: 'files',
    title: 'Файлы',
    renderer: 'FilesPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: {
      locked: true,
      reason: 'Встроенная страница (FilesPage) с фиксированной JSX-разметкой без модульного слота PageBlockGrid в runtime.',
    },
    blocks: [
      {
        id: 'files.explorer',
        title: 'Проводник и поиск по файлам проекта',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязан к file API активного проекта.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'files.new-file', label: 'Создание файла' },
            { id: 'files.undo', label: 'Откат последнего изменения (/undo)' },
          ],
          'Обработчики FilesPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.project-history',
    navItemId: 'project-history',
    title: 'История проекта',
    renderer: 'ProjectHistoryPage',
    supportsModularBlocks: false,
    protectedTarget: true,
    systemLock: {
      locked: true,
      reason: 'Защищённый целевой контракт (PROTECTED_TARGET_PAGES): принимает projectFilterId и callbacks синхронизации из App.tsx.',
    },
    blocks: [
      {
        id: 'project-history.timeline',
        title: 'Журнал изменений и событий проекта',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Зависит от projectFilterId.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [{ id: 'project-history.entries', label: 'Лента записей истории проекта' }],
          'Внутренняя разметка ProjectHistoryPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.memory',
    navItemId: 'memory',
    title: 'Память',
    renderer: 'MemoryPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: {
      locked: true,
      reason: 'Встроенная страница (MemoryPage) с фиксированной JSX-разметкой без модульного слота PageBlockGrid.',
    },
    blocks: [
      {
        id: 'memory.global',
        title: 'Глобальная память OneCore (SOUL.md / MEMORY.md / USER.md)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связана с файлами памяти в DATA/MEMORY.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls([{ id: 'memory.global.editor', label: 'Редактор файлов глобальной памяти' }], 'Привязано к memory API.'),
      },
      {
        id: 'memory.project',
        title: 'Локальный MEMORY.md активного проекта',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Зависит от activeProjectId.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls([{ id: 'memory.project.editor', label: 'Редактор памяти проекта' }], 'Привязано к memory API.'),
      },
    ],
  },
  {
    pageId: 'page.providers',
    navItemId: 'provider-local',
    title: 'Провайдеры',
    renderer: 'ProvidersPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница провайдеров без слота PageBlockGrid в runtime.' },
    blocks: [
      {
        id: 'providers.categories',
        title: 'Категории и карточки AI-провайдеров (Local / Cloud / Compatible)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к aiSettingsCategory и freeProviders.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'local', label: 'Local' },
            { id: 'cloud', label: 'Cloud' },
            { id: 'compatible', label: 'Compatible' },
          ],
          'Привязано к категориям ProvidersPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.llama-settings',
    navItemId: 'llama-settings',
    title: 'LlamaServer',
    renderer: 'LlamaServerSettingsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница с 5 внутренними вкладками settingsSection.' },
    blocks: [
      {
        id: 'llama.settings-tabs',
        title: 'Секции управления LlamaServer',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к runtime llama.cpp и settingsSection.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'engine-paths', label: 'Настройки и установка' },
            { id: 'llama-launch', label: 'Управление запуском' },
            { id: 'llama-paged-attention', label: 'PagedAttention' },
            { id: 'llama-optimization', label: 'Оптимизация' },
            { id: 'llama-openai-api', label: 'API Console' },
            { id: 'llama-benchmark', label: 'Бенчмарк' },
          ],
          'Внутренние представления LlamaServerWorkspace.',
        ),
      },
    ],
  },
  {
    pageId: 'page.voice-providers',
    navItemId: 'voice-providers',
    title: 'Голосовой сервер',
    renderer: 'VoiceSettingsPage (view="providers")',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенное представление VoiceSettingsPage (view: providers).' },
    blocks: [
      {
        id: 'voice-providers.server',
        title: 'Локальный голосовой сервер STT/TTS и автоподключение',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с voiceRuntime API.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'vp.runtime', label: 'Локальный голосовой сервер' },
            { id: 'vp.stt', label: 'Провайдер STT' },
            { id: 'vp.tts', label: 'Нейро-TTS провайдер' },
          ],
          'Режим providers страницы VoiceSettingsPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.fallbacks',
    navItemId: 'fallback-settings',
    title: 'FALLBACKS',
    renderer: 'FallbacksPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница настройки резервных цепочек и квот провайдеров.' },
    blocks: [
      {
        id: 'fallbacks.workspace',
        title: 'Резервные маршруты, квоты и оповещения',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к FallbacksWorkspace и /api/providers/fallbacks/*.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'fallbacks.order', label: 'Порядок резервных провайдеров' },
            { id: 'fallbacks.availability', label: 'Проверка доступности и квот' },
            { id: 'fallbacks.alerts', label: 'Каналы и пороги оповещения' },
          ],
          'Страница управления Fallbacks.',
        ),
      },
    ],
  },
  {
    pageId: 'page.llama-gguf',
    navItemId: 'llama-gguf',
    title: 'Модели GGUF',
    renderer: 'ModelHubView',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница с 3 вкладками ggufHubTab и полосой активных загрузок.' },
    blocks: [
      {
        id: 'gguf.hub',
        title: 'Центр моделей GGUF (Поиск, Библиотека, Импорт)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с downloadQueue и HuggingFace/GGUF каталогом.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'search', label: 'Каталог' },
            { id: 'library', label: 'Библиотека' },
            { id: 'import', label: 'Импорт' },
          ],
          'Внутренние вкладки ModelHubView.',
        ),
      },
    ],
  },
  {
    pageId: 'page.llama-models',
    navItemId: 'llama-models',
    title: 'Установленные модели',
    renderer: 'LlamaServerModelsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница фильтрации и запуска установленных моделей.' },
    blocks: [
      {
        id: 'llama-models.filters',
        title: 'Фильтры и реестр локальных моделей',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с llamaModelsSection.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'all', label: 'Все модели' },
            { id: 'ready', label: 'Готовые' },
            { id: 'assigned', label: 'Назначенные' },
          ],
          'Внутренние вкладки LlamaServerModelsPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.voice-models',
    navItemId: 'voice-models',
    title: 'Голосовые модели',
    renderer: 'VoiceSettingsPage (view="models")',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенное представление VoiceSettingsPage (view: models).' },
    blocks: [
      {
        id: 'voice-models.catalog',
        title: 'Локальные и подключённые голосовые модели',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с voiceModelsManager API.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'vm.path', label: 'Указать путь к скачанной модели' },
            { id: 'vm.list', label: 'Список локальных STT/TTS моделей' },
          ],
          'Режим models страницы VoiceSettingsPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.agent-roles',
    navItemId: 'agent-roles',
    title: 'General Agent',
    renderer: 'AgentTeamPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница General Agent (5 секций в SecondaryTabBar).' },
    blocks: [
      {
        id: 'general-agent.sections',
        title: 'Вкладки конфигурации General Agent',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с generalAgentTab и runtime-политиками агента.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'permissions', label: 'Разрешения' },
            { id: 'directives', label: 'Системные указания' },
            { id: 'instructions', label: 'Инструкции' },
            { id: 'roles', label: 'Роли' },
            { id: 'tools', label: 'Инструменты агента' },
          ],
          'Внутренние представления AgentTeamPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.subagents-delegation',
    navItemId: 'subagents-delegation',
    title: 'SUB Agents',
    renderer: 'SubAgentsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница SUB Agents (4 вкладки оркестрации и правил делегирования).' },
    blocks: [
      {
        id: 'subagents.sections',
        title: 'Секции делегирования, правил и командного выполнения',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с subAgentsTab, subagentConfig и teamOrchestrator.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'delegation', label: 'Субагенты и делегирование' },
            { id: 'team-execution', label: 'Командное выполнение' },
            { id: 'registry', label: 'Реестр субагентов' },
            { id: 'settings', label: 'Параметры и правила' },
          ],
          'Внутренние представления SubAgentsPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.one-core-construct',
    navItemId: 'one-core-construct',
    title: 'One Core Construct',
    renderer: 'OneCoreConstructPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница OCC (5 вкладок occSubPage: constructor, general-agent, sub-agents, tool-access, starter-context).' },
    blocks: [
      {
        id: 'occ.tabs',
        title: 'Подстраницы One Core Construct',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к occSubPage и модулям /api/occ/*.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'constructor', label: 'Конструктор ядра' },
            { id: 'general-agent', label: 'General Agent' },
            { id: 'sub-agents', label: 'SUB Agents' },
            { id: 'tool-access', label: 'Доступ инструментов' },
            { id: 'starter-context', label: 'Стартовый контекст' },
          ],
          'Внутренние представления OneCoreConstructPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.diagnostics-tests',
    navItemId: 'diagnostics-tests',
    title: 'Диагностика и тесты',
    renderer: 'DiagnosticsTestsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Единая страница визуальных графов, Playbook Engine, модульной карты, диагностики и системных тестов.' },
    blocks: [
      {
        id: 'diagnostics-tests.tabs',
        title: 'Разделы диагностики и тестов',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к diagnosticsSection и эндпоинтам /api/occ/*, /api/intelligence/*, /api/system/tests.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'flows', label: 'Плеер и потоки' },
            { id: 'playbook', label: 'Playbook и схемы' },
            { id: 'modules', label: 'Модульная карта' },
            { id: 'diagnostics', label: 'Диагностика и откат' },
            { id: 'tests', label: 'Системные тесты' },
          ],
          'Вкладки DiagnosticsTestsPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.agent-scripts',
    navItemId: 'agent-scripts',
    title: 'Скрипты агентов',
    renderer: 'AgentScriptsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Страница автоматизации рутинных скриптов и делегирования субагенту-исследователю.' },
    blocks: [
      {
        id: 'agent-scripts.sections',
        title: 'Список скриптов и настройки делегирования',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к автоматизации задач и триггеров исследователя.',
        allowedOperations: ['Просмотр', 'Запуск', 'Настройка'],
        elements: lockedTabs(
          [
            { id: 'list', label: 'Список скриптов' },
            { id: 'settings', label: 'Настройки скриптов' },
          ],
          'Вкладки AgentScriptsPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.agent-tool-access',
    navItemId: 'agent-tool-access',
    title: 'Доступ инструментов',
    renderer: 'AgentToolAccessPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная модульная страница (модуль tool-access) управления 3-режимной политикой инструментов ядра.' },
    blocks: [
      {
        id: 'tool-access.matrix',
        title: 'Матрица доступа LITE / STANDARD / PROFI и права ролей (SYS)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к модулю tool-access и файлу ядра config/agent-tool-policy.json.',
        allowedOperations: ['Настройка режимов', 'Запись в ядро', 'Сброс'],
        elements: lockedControls(
          [
            { id: 'ta.tiers', label: 'Переключатели решений (Авто / Подтверждение / Запрет) для LITE, STANDARD, PROFI' },
            { id: 'ta.roles', label: 'Матрица capability ролей субагентов и (SYS)' },
          ],
          'Разметка AgentToolAccessPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.starter-context',
    navItemId: 'starter-context',
    title: 'Стартовый контекст',
    renderer: 'StarterContextPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница управления существующими источниками стартового контекста.' },
    blocks: [
      {
        id: 'starter-context.sources',
        title: 'Источники стартового контекста',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с общей функцией buildAgentSystemContext и существующими настройками приложения.',
        allowedOperations: ['Просмотр', 'Настройка источников'],
        elements: lockedControls(
          [
            { id: 'starter-context.instructions', label: 'Системный промпт, инструкции и схема поведения' },
            { id: 'starter-context.roles', label: 'Выбор роли запуска' },
            { id: 'starter-context.directives', label: 'Активные системные указания' },
            { id: 'starter-context.memory', label: 'Глобальная память' },
            { id: 'starter-context.skills', label: 'Активные навыки' },
            { id: 'starter-context.preview', label: 'Предпросмотр контекста и токенов' },
          ],
          'Управление источниками и предпросмотр на странице StarterContextPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.interface',
    navItemId: 'interface',
    title: 'Интерфейс',
    renderer: 'InterfaceSettingsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Постоянная страница настроек интерфейса; содержит «Редактор структуры».' },
    blocks: [
      {
        id: 'ui.styles',
        title: '6 вариантов стиля интерфейса и параметры шапки/ширины',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с uiStyle, pageHeaderStyle и appNavigationWidth в Zustand store.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'ui.presets', label: '6 вариантов стиля интерфейса' },
            { id: 'ui.header', label: 'Шапка страниц' },
            { id: 'ui.nav-width', label: 'Ширина левого меню (220–380 px)' },
          ],
          'Встроенные контролы InterfaceSettingsPage.',
        ),
      },
      {
        id: 'ui.structure-editor',
        title: 'Редактор структуры (TemporaryNavigationEditor)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Текущий инструмент редактирования 5 уровней; использует Configuration Engine.',
        allowedOperations: ['Редактирование через Configuration Engine'],
        elements: lockedControls(
          [{ id: 'ui.structure-tabs', label: 'Вкладки: Структура (1–3) / Блоки и элементы (4–5) / Ревизии' }],
          'Встроенный сервис настройки.',
        ),
      },
      {
        id: 'ui.visibility',
        title: 'Видимость элементов интерфейса и областей рабочей станции',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Управляет LEFT_MENU_VISIBILITY, RIGHT_MENU_VISIBILITY и chatVisibility.',
        allowedOperations: ['Настройка переключателей видимости ниже на этой странице'],
        elements: lockedControls(
          [
            { id: 'ui.nav-vis', label: 'Видимость элементов левого и правого меню (navigationVisibility)' },
            { id: 'ui.chat-vis', label: 'Видимые области в чате и рабочей станции (chatVisibility + пресеты)' },
          ],
          'Сохраняются через saveSettings (/api/settings).',
        ),
      },
    ],
  },
  {
    pageId: 'page.voice',
    navItemId: 'voice',
    title: 'Голос',
    renderer: 'VoiceSettingsPage (view="settings")',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенное представление VoiceSettingsPage (view: settings).' },
    blocks: [
      {
        id: 'voice.chat-settings',
        title: 'Голосовой режим в чате',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Режим settings страницы VoiceSettingsPage.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls([{ id: 'voice.mode', label: 'Активация, авточтение, горячие клавиши микрофона' }], 'Синхронизировано с /api/settings.'),
      },
    ],
  },
  {
    pageId: 'page.security',
    navItemId: 'security',
    title: 'Безопасность',
    renderer: 'SecurityPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница безопасности без слота PageBlockGrid.' },
    blocks: [
      {
        id: 'security.sections',
        title: 'Секции хранения секретов, API-ключей и шлюза',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Секреты управляются server/secretsManager.ts.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'sec.vault', label: 'Хранилище секретов' },
            { id: 'sec.ai-keys', label: 'API-ключи AI-провайдеров' },
            { id: 'sec.int-keys', label: 'Ключи интеграций' },
            { id: 'sec.gateway', label: 'Внешний OpenAI API шлюз (/v1/*)' },
          ],
          'Защищённые разделы SecurityPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.system',
    navItemId: 'system',
    title: 'Система',
    renderer: 'SystemPage',
    supportsModularBlocks: false,
    protectedTarget: true,
    systemLock: {
      locked: true,
      reason: 'Составная защищённая страница (PROTECTED_TARGET_PAGES, nested-system-views): объединяет 5 системных представлений.',
    },
    blocks: [
      {
        id: 'system.views',
        title: 'Системные представления (SecondaryTabBar)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Переключение через systemSection.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'installation', label: 'Установка приложения (GitHubInstallView)' },
            { id: 'ai-config', label: 'AI и диагностика (SystemConfigView)' },
            { id: 'tokens', label: 'Токены и контекст (SystemTokensView)' },
            { id: 'tests', label: 'Тесты системы (SystemTestsView)' },
            { id: 'chat-modes', label: 'Режимы чата (SystemChatModesView)' },
          ],
          'Системные вложенные представления SystemPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.updates',
    navItemId: 'updates',
    title: 'Обновления',
    renderer: 'UpdatesSettingsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница обновлений и синхронизации с GitHub.' },
    blocks: [
      {
        id: 'updates.panels',
        title: 'Секции обновлений и синхронизации',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к githubRepoSync.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'upd.available', label: 'Доступные обновления' },
            { id: 'upd.sync', label: 'Синхронизация файлов с GitHub' },
          ],
          'Секции UpdatesSettingsPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.storage',
    navItemId: 'storage',
    title: 'Хранение данных',
    renderer: 'StorageSettingsPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница настройки путей хранения DATA (/api/storage/paths).' },
    blocks: [
      {
        id: 'storage.paths',
        title: 'Корневой каталог DATA и переопределения директорий',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к server/paths.ts.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls([{ id: 'storage.form', label: 'Форма dataRoot и директорий хранения' }], 'Секция StorageSettingsPage.'),
      },
    ],
  },
  {
    pageId: 'page.terminal',
    navItemId: 'terminal',
    title: 'Терминал',
    renderer: 'TerminalPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная модульная страница (модуль terminal) с фиксированной разметкой без PageBlockGrid.' },
    blocks: [
      {
        id: 'terminal.shell',
        title: 'Интерактивная консоль проекта',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязана к API терминала и активному проекту.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'term.project', label: 'Выбор целевого проекта' },
            { id: 'term.output', label: 'Журнал и ввод команд' },
          ],
          'Разметка TerminalPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.browser',
    navItemId: 'browser',
    title: 'Браузер',
    renderer: 'BrowserPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная модульная страница (модуль browser) с фиксированной разметкой без PageBlockGrid.' },
    blocks: [
      {
        id: 'browser.workspace',
        title: 'Веб-поиск и чтение страниц',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязана к /api/browser/* (server/browserTools.ts).',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'browser.search', label: 'Форма веб-поиска и список результатов' },
            { id: 'browser.viewer', label: 'Просмотр извлечённого содержимого страницы' },
          ],
          'Разметка BrowserPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.notes',
    navItemId: 'notes',
    title: 'Заметки',
    renderer: 'NotesPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная модульная страница (модуль notes) с фиксированной разметкой без PageBlockGrid.' },
    blocks: [
      {
        id: 'notes.workspace',
        title: 'Список и редактор заметок',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязана к /api/notes.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'notes.sidebar', label: 'Список всех заметок' },
            { id: 'notes.editor', label: 'Редактор выбранной заметки' },
          ],
          'Разметка NotesPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.remote-connection',
    navItemId: 'remote-connection',
    title: 'Remote connection',
    renderer: 'SshGithubPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница (SshGithubPage) с 4 внутренними вкладками.' },
    blocks: [
      {
        id: 'remote.tabs',
        title: 'Вкладки SSH и GitHub',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Управляются через sshGithubSection.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'github', label: 'GitHub (SSH-ключ / PAT / GitHub CLI)' },
            { id: 'ssh-hosts', label: 'SSH-хосты' },
            { id: 'ssh-keys', label: 'SSH-ключи OpenSSH' },
            { id: 'configuration', label: 'Конфигурация (~/.ssh/config)' },
          ],
          'Внутренние представления SshGithubPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.gateway',
    navItemId: 'messenger-gateway',
    title: 'Messaging Gateway',
    renderer: 'GatewayPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница настройки шлюзов Telegram / Discord / Slack.' },
    blocks: [
      {
        id: 'gateway.platforms',
        title: 'Подключения мессенджеров',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязаны к gatewayPlatform и /api/gateways.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'telegram', label: 'Telegram' },
            { id: 'discord', label: 'Discord' },
            { id: 'slack', label: 'Slack' },
          ],
          'Платформы шлюза GatewayPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.execution-env',
    navItemId: 'execution-env',
    title: 'Execution Environments',
    renderer: 'ExecutionEnvPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница сред выполнения (Local / SSH / Docker).' },
    blocks: [
      {
        id: 'exec-env.panel',
        title: 'Панель настройки ExecutionEnvironmentPanel',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязана к параметрам выполнения команд.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls([{ id: 'exec.modes', label: 'Конфигурация локальной, SSH и Docker среды' }], 'Компонент ExecutionEnvironmentPanel.'),
      },
    ],
  },
  {
    pageId: 'page.hooks',
    navItemId: 'hooks-item',
    title: 'Hooks',
    renderer: 'ToolsHooksPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница Lifecycle Hooks без слота PageBlockGrid.' },
    blocks: [
      {
        id: 'hooks.list',
        title: 'Среды выполнения и Lifecycle Hooks',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к store.hooks и toolsHooksSection.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls([{ id: 'hooks.items', label: 'Список и правила lifecycle hooks' }], 'Секции ToolsHooksPage.'),
      },
    ],
  },
  {
    pageId: 'page.mcp',
    navItemId: 'mcp',
    title: 'MCP',
    renderer: 'McpPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница Model Context Protocol (McpPage).' },
    blocks: [
      {
        id: 'mcp.servers',
        title: 'Подключение и список MCP-серверов',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязано к /api/mcp.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'mcp.add', label: 'Форма «Подключить MCP-сервер»' },
            { id: 'mcp.list', label: 'Активные MCP-серверы и инструменты' },
          ],
          'Секции McpPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.skills',
    navItemId: 'skills',
    title: 'Skills',
    renderer: 'SkillsDirectoryPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница навыков SKILL.md (универсальный список и модальный просмотр/создание).' },
    blocks: [
      {
        id: 'skills.list',
        title: 'Каталог навыков',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Управляются через skillRegistry и универсальный список.',
        allowedOperations: ['Просмотр', 'Создание', 'Переключение статуса'],
        elements: lockedControls(
          [{ id: 'skills.catalog', label: 'Универсальный список навыков и модальный просмотр' }],
          'SkillsDirectoryPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.instructions',
    navItemId: 'instructions',
    title: 'Regulations',
    renderer: 'InstructionsCatalogPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница регламентов и JSON-схем (2 вкладки + модальный просмотр).' },
    blocks: [
      {
        id: 'instructions.tabs',
        title: 'Вкладки регламентов и схем',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Управляются через instructionsSection.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'catalog', label: 'Каталог' },
            { id: 'schemas', label: 'JSON-схемы' },
          ],
          'Вкладки InstructionsCatalogPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.intelligence-library',
    navItemId: 'intelligence-library',
    title: 'Вся документация',
    renderer: 'IntelligenceLibraryPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Единый реестр всей документации с универсальной шапкой поиска и фильтров (локальная, runtime, регламенты, справочники, документы и код).' },
    blocks: [
      {
        id: 'intelligence.unified',
        title: 'Единый список всей документации',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Объединяет локальные спецификации, Runtime-контракты, Regulations, References и все файлы репозитория.',
        allowedOperations: ['Просмотр', 'Фильтрация'],
        elements: lockedTabs(
          [
            { id: 'all', label: 'Все источники' },
            { id: 'local', label: 'Локальная документация (оффлайн)' },
            { id: 'runtime', label: 'Runtime-контракты' },
            { id: 'regulations', label: 'Regulations' },
            { id: 'references', label: 'References' },
            { id: 'files', label: 'Документы и Код' },
          ],
          'Группы фильтров IntelligenceLibraryPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.directories',
    navItemId: 'directories',
    title: 'References',
    renderer: 'DirectoriesPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Единая страница справочников с универсальным списком и модальным редактором.' },
    blocks: [
      {
        id: 'directories.unified',
        title: 'Единый реестр справочников (Таблицы, Термины, Константы, Внешние)',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Унифицированный список DirectoriesPage.',
        allowedOperations: ['Поиск', 'Фильтрация', 'Просмотр и редактирование'],
        elements: lockedControls(
          [{ id: 'directories.list', label: 'Универсальный список записей справочников и внешних источников' }],
          'DirectoriesPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.modules',
    navItemId: 'modules',
    title: 'Модули',
    renderer: 'ModulesPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Страница верхнего уровня управления модулями (Встроенные / Сторонние / Подключённые и детальная карточка модуля).' },
    blocks: [
      {
        id: 'modules.sections',
        title: 'Категории модулей и детальный экран модуля',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связана с moduleStatusClient и modulesSection.',
        allowedOperations: ['Просмотр', 'Включение / отключение', 'Детальный просмотр'],
        elements: lockedTabs(
          [
            { id: 'builtin', label: 'Встроенные' },
            { id: 'external', label: 'Сторонние' },
            { id: 'connected', label: 'Подключённые' },
          ],
          'Вкладки ModulesPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.operations-log',
    navItemId: 'operations-log',
    title: 'Журнал операций',
    renderer: 'OperationsLogPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница аудита операций, разрешений и ошибок.' },
    blocks: [
      {
        id: 'ops-log.sections',
        title: 'Блоки аудита и фильтрации событий',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязана к agentJournal и политике безопасности.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'all', label: 'Все события' },
            { id: 'errors', label: 'Ошибки' },
            { id: 'warnings', label: 'Предупреждения' },
            { id: 'execution', label: 'Выполнение' },
            { id: 'trace', label: 'Трассировка' },
            { id: 'permissions', label: 'Разрешения' },
          ],
          'Фильтры OperationsLogPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.tasks-history',
    navItemId: 'tasks-history',
    title: 'История задач',
    renderer: 'TasksHistoryPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница архива выполненных задач и действий.' },
    blocks: [
      {
        id: 'tasks-history.lists',
        title: 'Архив задач и журнал выполненных действий',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Привязана к projectWorkspace.tasks и истории.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'th.completed', label: 'Завершённые задачи проектов' },
            { id: 'th.actions', label: 'Журнал выполненных действий' },
          ],
          'Разметка TasksHistoryPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.error-registry',
    navItemId: 'error-registry',
    title: 'Реестр ошибок',
    renderer: 'ErrorRegistryPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница реестра ошибок (2 вкладки errorRegistrySection).' },
    blocks: [
      {
        id: 'error-registry.tabs',
        title: 'Секции реестра и устранения ошибок',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связано с errorRegistrySection и runtime устранения ошибок.',
        allowedOperations: ['Просмотр'],
        elements: lockedTabs(
          [
            { id: 'errors', label: 'Список ошибок' },
            { id: 'tasks', label: 'Рекомендации и задачи' },
          ],
          'Разметка ErrorRegistryPage.',
        ),
      },
    ],
  },
  {
    pageId: 'page.debug-flow',
    navItemId: 'debug-flow',
    title: 'Отладчик запросов',
    renderer: 'DebugFlowPage',
    supportsModularBlocks: false,
    protectedTarget: false,
    systemLock: { locked: true, reason: 'Встроенная страница live-трассировки запросов DebugFlowPage.' },
    blocks: [
      {
        id: 'debug-flow.monitor',
        title: 'Пульт режима отладки и поток трассировки',
        kind: 'builtin-section',
        systemLocked: true,
        systemReason: 'Связана с debugMode и SSE-потоком agentJournalStream.',
        allowedOperations: ['Просмотр'],
        elements: lockedControls(
          [
            { id: 'df.toggle', label: 'Переключатель Debug Flow' },
            { id: 'df.stream', label: 'Дерево трассировки шагов агента' },
          ],
          'Разметка DebugFlowPage.',
        ),
      },
    ],
  },
];

export function getBuiltinPageStructureMeta(pageId: string): PageStructureMeta | undefined {
  return BUILTIN_PAGE_STRUCTURE_CATALOG.find((entry) => entry.pageId === pageId);
}
