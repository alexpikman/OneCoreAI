export type PageBlockPortability = 'portable' | 'page-bound' | 'reusable';

export type PageBlockInstanceMode = 'shared-data' | 'independent';

export type PageBlockCategory =
  | 'system'
  | 'ai'
  | 'context'
  | 'observability'
  | 'workspace'
  | 'custom';

export interface PageBlockDefinition {
  id: string;
  title: string;
  description: string;
  category: PageBlockCategory;
  portability: PageBlockPortability;
  defaultInstanceMode: PageBlockInstanceMode;
  allowedInstanceModes: readonly PageBlockInstanceMode[];
  inputs: readonly string[];
  outputs: readonly string[];
  dependencies: readonly string[];
  permissions: readonly string[];
  allowedPageIds?: readonly string[];
  requiredModuleId?: string;
  boundReason?: string;
  defaultSpan: 1 | 2 | 3;
  defaultConfig?: Record<string, string | number | boolean>;
}

export interface PageBlockPlacement {
  instanceId: string;
  blockId: string;
  title?: string;
  instanceMode?: PageBlockInstanceMode;
  visible: boolean;
  order: number;
  span?: 1 | 2 | 3;
  config?: Record<string, string | number | boolean>;
}

export interface PageBlockMoveValidation {
  allowed: boolean;
  code?:
    | 'ok'
    | 'unknown-block'
    | 'page-bound-mismatch'
    | 'duplicate-non-reusable'
    | 'unsupported-instance-mode'
    | 'missing-permission'
    | 'missing-dependency'
    | 'module-inactive'
    | 'protected-target-page';
  reasons: string[];
}

export interface PageBlocksLayoutDiagnostic {
  pageId: string;
  instanceId?: string;
  code: string;
  message: string;
}

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export const BUILTIN_PAGE_BLOCKS: readonly PageBlockDefinition[] = [
  {
    id: 'block.system-health',
    title: 'Состояние системы',
    description: 'Сводка CPU, оперативной памяти, GPU и дискового пространства.',
    category: 'system',
    portability: 'portable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['telemetry.system'],
    outputs: ['open:system'],
    dependencies: ['system-metrics-api'],
    permissions: [],
    defaultSpan: 2,
  },
  {
    id: 'block.ai-infrastructure',
    title: 'AI-инфраструктура',
    description: 'Активные провайдеры, локальные модели и состояние рантайма.',
    category: 'ai',
    portability: 'portable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['providers.registry', 'models.installed'],
    outputs: ['open:models', 'open:providers'],
    dependencies: ['providers-registry'],
    permissions: [],
    defaultSpan: 2,
  },
  {
    id: 'block.work-activity',
    title: 'Рабочая активность',
    description: 'Сводка проектов, задач в работе, фоновых процессов и подключений.',
    category: 'context',
    portability: 'reusable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['projects.active', 'tasks.list', 'processes.list'],
    outputs: ['open:projects', 'open:tasks', 'open:processes'],
    dependencies: ['projects-store'],
    permissions: [],
    defaultSpan: 2,
  },
  {
    id: 'block.attention-issues',
    title: 'Требует внимания',
    description: 'Оперативный список предупреждений, ошибок и узких мест платформы.',
    category: 'observability',
    portability: 'reusable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['journal.events', 'errorRegistry.items'],
    outputs: ['open:operations-log', 'open:error-registry'],
    dependencies: ['agent-journal'],
    permissions: [],
    defaultSpan: 2,
  },
  {
    id: 'block.quick-notes',
    title: 'Быстрые заметки',
    description: 'Просмотр последних пользовательских заметок и быстрый переход в модуль «Заметки».',
    category: 'workspace',
    portability: 'reusable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['notes.items'],
    outputs: ['open:notes'],
    dependencies: ['notes-storage'],
    permissions: ['ui.navigation'],
    requiredModuleId: 'notes',
    defaultSpan: 1,
  },
  {
    id: 'block.recent-operations',
    title: 'Последние операции и трассировка',
    description: 'Живая лента недавних операций API и шагов General Agent с длительностью.',
    category: 'observability',
    portability: 'reusable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data', 'independent'],
    inputs: ['journal.stream', 'filterCategory?'],
    outputs: ['open:debug-flow', 'open:operations-log'],
    dependencies: ['agent-journal'],
    permissions: [],
    requiredModuleId: 'logs',
    defaultSpan: 2,
    defaultConfig: { limit: 6, onlyErrors: false },
  },
  {
    id: 'block.active-tasks',
    title: 'Активные задачи проекта',
    description: 'Карточка текущих задач с возможностью независимой настройки фильтра.',
    category: 'context',
    portability: 'reusable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data', 'independent'],
    inputs: ['tasks.list', 'projectId?'],
    outputs: ['open:tasks'],
    dependencies: ['projects-store'],
    permissions: [],
    defaultSpan: 1,
    defaultConfig: { showCompleted: false, limit: 5 },
  },
  {
    id: 'block.module-status',
    title: 'Состояние модулей',
    description: 'Сводка активных, отключённых и изолированных модулей платформы.',
    category: 'system',
    portability: 'reusable',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['modules.snapshot'],
    outputs: ['open:system'],
    dependencies: ['module-system'],
    permissions: [],
    defaultSpan: 1,
  },
  {
    id: 'block.workspace-banner',
    title: 'Настраиваемый информационный блок',
    description: 'Независимый блок регламента, памятки или инструкций со своими параметрами на каждой странице.',
    category: 'custom',
    portability: 'reusable',
    defaultInstanceMode: 'independent',
    allowedInstanceModes: ['independent'],
    inputs: ['config.heading', 'config.body'],
    outputs: [],
    dependencies: [],
    permissions: [],
    defaultSpan: 2,
    defaultConfig: {
      heading: 'Рабочая заметка раздела',
      body: 'Независимый экземпляр блока: изменения параметров действуют только на текущей странице.',
    },
  },
  {
    id: 'block.workstation-agent-pane',
    title: 'Полотно диалога General Agent',
    description: 'Центральная рабочая область чата и потока выполнения агента.',
    category: 'ai',
    portability: 'page-bound',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['chat.session', 'project.active', 'stream.events'],
    outputs: ['prompt.submit', 'tool.confirmation'],
    dependencies: ['agent-session-context', 'right-inspector-sync'],
    permissions: ['agent.execute'],
    allowedPageIds: ['page.workstation'],
    boundReason: 'Полотно General Agent жёстко связано с контекстом инспектора страницы «Рабочая станция».',
    defaultSpan: 3,
  },
  {
    id: 'block.projects-plan-host',
    title: 'Панель плана проекта',
    description: 'Контекстный контроллер модального окна плана проекта.',
    category: 'context',
    portability: 'page-bound',
    defaultInstanceMode: 'shared-data',
    allowedInstanceModes: ['shared-data'],
    inputs: ['project.selected', 'planModalState'],
    outputs: ['planModal.toggle'],
    dependencies: ['plan-modal-controller'],
    permissions: ['projects.manage'],
    allowedPageIds: ['page.projects'],
    boundReason: 'Контроллер плана проекта зависит от состояния страницы «Проекты».',
    defaultSpan: 2,
  },
];

const BLOCK_MAP = new Map<string, PageBlockDefinition>(
  BUILTIN_PAGE_BLOCKS.map((block) => [block.id, block]),
);

export function getPageBlockDefinition(blockId: string): PageBlockDefinition | undefined {
  return BLOCK_MAP.get(blockId);
}

export function createDefaultDashboardPageBlocks(): PageBlockPlacement[] {
  return [
    { instanceId: 'dash-system-health', blockId: 'block.system-health', visible: true, order: 1, span: 2 },
    { instanceId: 'dash-ai-infra', blockId: 'block.ai-infrastructure', visible: true, order: 2, span: 2 },
    { instanceId: 'dash-work-activity', blockId: 'block.work-activity', visible: true, order: 3, span: 2 },
    { instanceId: 'dash-attention', blockId: 'block.attention-issues', visible: true, order: 4, span: 2 },
  ];
}

export const PROTECTED_TARGET_PAGES: ReadonlySet<string> = new Set([
  'page.workstation',
  'page.system',
  'page.projects',
  'page.tasks',
  'page.processes',
  'page.project-history',
]);

export function isModularBlockTargetPage(pageId: string): boolean {
  return pageId === 'page.dashboard' || pageId.startsWith('custom.');
}

export function validatePageBlockPlacement(options: {
  blockId: string;
  targetPageId: string;
  existingPlacements?: readonly PageBlockPlacement[];
  instanceMode?: PageBlockInstanceMode;
  grantedPermissions?: ReadonlySet<string> | readonly string[];
  availableDependencies?: ReadonlySet<string> | readonly string[];
  activeModuleIds?: ReadonlySet<string> | readonly string[];
}): PageBlockMoveValidation {
  const reasons: string[] = [];
  const def = BLOCK_MAP.get(options.blockId);
  if (!def) {
    return {
      allowed: false,
      code: 'unknown-block',
      reasons: [`Блок "${options.blockId}" не зарегистрирован в каталоге блоков платформы.`],
    };
  }

  if (PROTECTED_TARGET_PAGES.has(options.targetPageId) && (!def.allowedPageIds || !def.allowedPageIds.includes(options.targetPageId))) {
    reasons.push(
      `Целевая страница "${options.targetPageId}" имеет защищённый составной контракт (SYSTEM) и не принимает внешние блоки.`,
    );
    return { allowed: false, code: 'protected-target-page', reasons };
  }

  if (!isModularBlockTargetPage(options.targetPageId) && (!def.allowedPageIds || !def.allowedPageIds.includes(options.targetPageId))) {
    reasons.push(
      `Страница "${options.targetPageId}" имеет фиксированную встроенную разметку (SYSTEM) и не содержит слота PageBlockGrid в runtime.`,
    );
    return { allowed: false, code: 'protected-target-page', reasons };
  }

  if (def.portability === 'page-bound') {
    const allowedTargets = def.allowedPageIds ?? [];
    if (!allowedTargets.includes(options.targetPageId)) {
      reasons.push(
        def.boundReason ||
          `Блок «${def.title}» привязан к странице (${allowedTargets.join(', ')}) и не может быть перенесён на "${options.targetPageId}".`,
      );
      return { allowed: false, code: 'page-bound-mismatch', reasons };
    }
  } else if (def.allowedPageIds && def.allowedPageIds.length > 0 && !def.allowedPageIds.includes(options.targetPageId)) {
    reasons.push(
      `Блок «${def.title}» разрешён только для страниц: ${def.allowedPageIds.join(', ')}.`,
    );
    return { allowed: false, code: 'page-bound-mismatch', reasons };
  }

  const effectiveMode = options.instanceMode ?? def.defaultInstanceMode;
  if (!def.allowedInstanceModes.includes(effectiveMode)) {
    reasons.push(
      `Блок «${def.title}» не поддерживает режим экземпляра "${effectiveMode}" (допустимы: ${def.allowedInstanceModes.join(', ')}).`,
    );
    return { allowed: false, code: 'unsupported-instance-mode', reasons };
  }

  if (def.portability !== 'reusable') {
    const alreadyPlaced = (options.existingPlacements ?? []).some(
      (placement) => placement.blockId === def.id,
    );
    if (alreadyPlaced) {
      reasons.push(
        `Блок «${def.title}» не является переиспользуемым (${def.portability}) и уже размещён на целевой странице.`,
      );
      return { allowed: false, code: 'duplicate-non-reusable', reasons };
    }
  }

  if (def.requiredModuleId && options.activeModuleIds) {
    const activeSet = options.activeModuleIds instanceof Set
      ? options.activeModuleIds
      : new Set(options.activeModuleIds);
    if (!activeSet.has(def.requiredModuleId)) {
      reasons.push(
        `Для блока «${def.title}» требуется активный модуль "${def.requiredModuleId}".`,
      );
      return { allowed: false, code: 'module-inactive', reasons };
    }
  }

  if (options.grantedPermissions && def.permissions.length > 0) {
    const permSet = options.grantedPermissions instanceof Set
      ? options.grantedPermissions
      : new Set(options.grantedPermissions);
    const missingPerms = def.permissions.filter((perm) => !permSet.has(perm));
    if (missingPerms.length > 0) {
      reasons.push(
        `Отсутствуют необходимые разрешения для блока «${def.title}»: ${missingPerms.join(', ')}.`,
      );
      return { allowed: false, code: 'missing-permission', reasons };
    }
  }

  if (options.availableDependencies && def.dependencies.length > 0) {
    const depSet = options.availableDependencies instanceof Set
      ? options.availableDependencies
      : new Set(options.availableDependencies);
    const missingDeps = def.dependencies.filter((dep) => !depSet.has(dep));
    if (missingDeps.length > 0) {
      reasons.push(
        `На целевой странице не удовлетворены зависимости блока «${def.title}»: ${missingDeps.join(', ')}.`,
      );
      return { allowed: false, code: 'missing-dependency', reasons };
    }
  }

  return { allowed: true, code: 'ok', reasons: [] };
}

export function validatePageBlockPlacementList(
  pageId: string,
  rawList: unknown,
): PageBlocksLayoutDiagnostic[] {
  const diagnostics: PageBlocksLayoutDiagnostic[] = [];
  if (!Array.isArray(rawList)) {
    diagnostics.push({
      pageId,
      code: 'invalid-block-list',
      message: `Список блоков страницы "${pageId}" должен быть массивом`,
    });
    return diagnostics;
  }

  const seenInstanceIds = new Set<string>();
  const validPlacements: PageBlockPlacement[] = [];

  for (const rawItem of rawList) {
    if (!isPlainRecord(rawItem)) {
      diagnostics.push({
        pageId,
        code: 'invalid-block-placement',
        message: `Размещение блока на странице "${pageId}" должно быть объектом`,
      });
      continue;
    }

    const keys = Object.keys(rawItem);
    const allowedKeys = new Set([
      'instanceId',
      'blockId',
      'title',
      'instanceMode',
      'visible',
      'order',
      'span',
      'config',
    ]);
    if (keys.some((k) => FORBIDDEN_KEYS.has(k) || !allowedKeys.has(k))) {
      diagnostics.push({
        pageId,
        code: 'invalid-block-keys',
        message: `Блок страницы "${pageId}" содержит недопустимые поля`,
      });
      continue;
    }

    if (
      typeof rawItem.instanceId !== 'string' ||
      !SAFE_ID.test(rawItem.instanceId) ||
      typeof rawItem.blockId !== 'string' ||
      !SAFE_ID.test(rawItem.blockId) ||
      typeof rawItem.visible !== 'boolean' ||
      typeof rawItem.order !== 'number' ||
      !Number.isInteger(rawItem.order) ||
      rawItem.order < 0 ||
      rawItem.order > 500
    ) {
      diagnostics.push({
        pageId,
        instanceId: typeof rawItem.instanceId === 'string' ? rawItem.instanceId : undefined,
        code: 'invalid-block-fields',
        message: `Блок на странице "${pageId}" содержит некорректный instanceId, blockId, order или visible`,
      });
      continue;
    }

    if (seenInstanceIds.has(rawItem.instanceId)) {
      diagnostics.push({
        pageId,
        instanceId: rawItem.instanceId,
        code: 'duplicate-instance-id',
        message: `Идентификатор экземпляра блока "${rawItem.instanceId}" повторяется на странице "${pageId}"`,
      });
      continue;
    }
    seenInstanceIds.add(rawItem.instanceId);

    if (rawItem.title !== undefined && (typeof rawItem.title !== 'string' || rawItem.title.length > 100)) {
      diagnostics.push({
        pageId,
        instanceId: rawItem.instanceId,
        code: 'invalid-block-title',
        message: `Заголовок экземпляра блока "${rawItem.instanceId}" некорректен`,
      });
      continue;
    }

    if (rawItem.span !== undefined && rawItem.span !== 1 && rawItem.span !== 2 && rawItem.span !== 3) {
      diagnostics.push({
        pageId,
        instanceId: rawItem.instanceId,
        code: 'invalid-block-span',
        message: `Ширина блока "${rawItem.instanceId}" должна быть 1, 2 или 3`,
      });
      continue;
    }

    if (
      rawItem.instanceMode !== undefined &&
      rawItem.instanceMode !== 'shared-data' &&
      rawItem.instanceMode !== 'independent'
    ) {
      diagnostics.push({
        pageId,
        instanceId: rawItem.instanceId,
        code: 'invalid-instance-mode',
        message: `Режим экземпляра "${String(rawItem.instanceMode)}" не поддерживается`,
      });
      continue;
    }

    if (rawItem.config !== undefined) {
      if (!isPlainRecord(rawItem.config)) {
        diagnostics.push({
          pageId,
          instanceId: rawItem.instanceId,
          code: 'invalid-block-config',
          message: `Конфигурация блока "${rawItem.instanceId}" должна быть объектом`,
        });
        continue;
      }
      const badConfigKey = Object.entries(rawItem.config).some(
        ([k, v]) =>
          FORBIDDEN_KEYS.has(k) ||
          !SAFE_ID.test(k) ||
          (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean'),
      );
      if (badConfigKey) {
        diagnostics.push({
          pageId,
          instanceId: rawItem.instanceId,
          code: 'invalid-block-config',
          message: `Конфигурация блока "${rawItem.instanceId}" содержит недопустимые значения`,
        });
        continue;
      }
    }

    const placementCheck = validatePageBlockPlacement({
      blockId: rawItem.blockId,
      targetPageId: pageId,
      existingPlacements: validPlacements,
      instanceMode: rawItem.instanceMode as PageBlockInstanceMode | undefined,
    });
    if (!placementCheck.allowed) {
      diagnostics.push({
        pageId,
        instanceId: rawItem.instanceId,
        code: placementCheck.code ?? 'invalid-block-placement',
        message: placementCheck.reasons.join(' '),
      });
      continue;
    }

    validPlacements.push(rawItem as unknown as PageBlockPlacement);
  }

  return diagnostics;
}

export function validatePageBlocksMap(value: unknown): {
  valid: boolean;
  diagnostics: PageBlocksLayoutDiagnostic[];
} {
  const diagnostics: PageBlocksLayoutDiagnostic[] = [];
  if (!isPlainRecord(value)) {
    return {
      valid: false,
      diagnostics: [
        {
          pageId: '*',
          code: 'invalid-page-blocks',
          message: 'Карта блоков страниц должна быть объектом',
        },
      ],
    };
  }

  for (const [pageId, placements] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(pageId) || !SAFE_ID.test(pageId)) {
      diagnostics.push({
        pageId,
        code: 'invalid-page-id',
        message: `Недопустимый идентификатор страницы "${pageId}" в карте блоков`,
      });
      continue;
    }
    diagnostics.push(...validatePageBlockPlacementList(pageId, placements));
  }

  return { valid: diagnostics.length === 0, diagnostics };
}
