import crypto from 'node:crypto';
import fs from 'node:fs';
import { readAgentJournal, recordAgentEvent, type AgentJournalEvent } from './agentJournal';
import { createDiagnosticError, redactDiagnosticText } from './errorDiagnostics';
import { getEffectiveRoleContracts } from './orchestration/roleContracts';
import { getErrorRegistryPath } from './paths';
import { listProjects } from './projectsManager';
import { getProviderConnection, readAppSettings } from './settingsManager';
import type {
  CustomSubagentBlueprint,
  DiagnosticCategory,
  DiagnosticError,
  ErrorRecordStatus,
  ErrorRegistryBindingSchema,
  ErrorRegistryEntry,
  ErrorRegistryOverviewResponse,
  ErrorRemediationSystemSettings,
  ErrorRemediationTask,
  ErrorRemediationTaskStatus,
  ErrorResolutionPlanStep,
  ErrorSubagentKind,
  ErrorSubagentOption,
  ErrorTriageRecord,
} from '../src/types/onecore';

interface ErrorRegistryManifest {
  schemaVersion: 1;
  savedAt: string;
  settings: ErrorRemediationSystemSettings;
  triageByErrorId: Record<string, ErrorTriageRecord>;
  tasks: ErrorRemediationTask[];
}

const VALID_ERROR_STATUSES = new Set<ErrorRecordStatus>(['open', 'in_progress', 'resolved', 'dismissed']);
const VALID_TASK_STATUSES = new Set<ErrorRemediationTaskStatus>([
  'pending',
  'planned',
  'in_progress',
  'completed',
  'failed',
  'cancelled',
]);
const VALID_STEP_STATUSES = new Set<ErrorResolutionPlanStep['status']>([
  'pending',
  'in_progress',
  'completed',
  'skipped',
]);

const ROLE_REMEDIATION_DESCRIPTIONS: Record<string, string> = {
  analyst: 'Разбирает диагностику, корневые причины, параметры запроса и формирует корректирующие шаги.',
  researcher: 'Собирает контекст по логам, моделям, ограничениям и подбирает оптимальные обходные решения.',
  architect: 'Проектирует изменения схемы оркестрации, контрактов ролей и потоков выполнения.',
  developer: 'Готовит конкретные технические правки файлов, инструментов и конфигурации.',
  coder: 'Выполняет точечные кодовые исправления и проверяет структуру модулей.',
  tester: 'Формирует план проверок, воспроизведения ошибки и регрессионного тестирования.',
  qa: 'Проверяет критерии качества, стабильность восстановления и отсутствие повторного сбоя.',
  reviewer: 'Проверяет безопасность, соблюдение политик доступа и полноту диагностики.',
  coordinator: 'Координирует многошаговый процесс устранения ошибки между этапами.',
  manager: 'Утверждает итоговый план устранения и контролирует закрытие инцидента.',
  dispatcher: 'Декомпозирует проблему на атомарные задачи и маршрутизирует исполнение.',
};

const DEFAULT_SETTINGS: ErrorRemediationSystemSettings = {
  autoCreateTasks: false,
  autoAssignSubagent: true,
  defaultSubagentId: 'auto',
};

function createEmptyManifest(): ErrorRegistryManifest {
  return {
    schemaVersion: 1,
    savedAt: new Date().toISOString(),
    settings: { ...DEFAULT_SETTINGS },
    triageByErrorId: {},
    tasks: [],
  };
}

function normalizeSettings(raw: unknown): ErrorRemediationSystemSettings {
  const input = raw && typeof raw === 'object' ? (raw as Partial<ErrorRemediationSystemSettings>) : {};
  return {
    autoCreateTasks: typeof input.autoCreateTasks === 'boolean' ? input.autoCreateTasks : DEFAULT_SETTINGS.autoCreateTasks,
    autoAssignSubagent: typeof input.autoAssignSubagent === 'boolean' ? input.autoAssignSubagent : DEFAULT_SETTINGS.autoAssignSubagent,
    defaultSubagentId:
      typeof input.defaultSubagentId === 'string' && input.defaultSubagentId.trim()
        ? input.defaultSubagentId.trim().slice(0, 120)
        : DEFAULT_SETTINGS.defaultSubagentId,
  };
}

function readManifest(): ErrorRegistryManifest {
  const filePath = getErrorRegistryPath();
  if (!fs.existsSync(filePath)) {
    return createEmptyManifest();
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<ErrorRegistryManifest>;
    if (!raw || typeof raw !== 'object') return createEmptyManifest();
    return {
      schemaVersion: 1,
      savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
      settings: normalizeSettings(raw.settings),
      triageByErrorId:
        raw.triageByErrorId && typeof raw.triageByErrorId === 'object' && !Array.isArray(raw.triageByErrorId)
          ? (raw.triageByErrorId as Record<string, ErrorTriageRecord>)
          : {},
      tasks: Array.isArray(raw.tasks) ? (raw.tasks as ErrorRemediationTask[]) : [],
    };
  } catch {
    return createEmptyManifest();
  }
}

function writeManifest(manifest: ErrorRegistryManifest): void {
  const filePath = getErrorRegistryPath();
  const tempPath = `${filePath}.${process.pid}.tmp`;
  manifest.savedAt = new Date().toISOString();
  fs.writeFileSync(tempPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  fs.renameSync(tempPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // chmod may be a no-op on Windows
  }
}

export async function listAvailableErrorSubagents(): Promise<ErrorSubagentOption[]> {
  const contracts = getEffectiveRoleContracts();
  const builtin: ErrorSubagentOption[] = Object.values(contracts).map((contract) => ({
    id: contract.roleKey,
    name: contract.title,
    kind: 'builtin',
    roleKey: contract.roleKey,
    uiRoleId: contract.uiRoleId,
    description: ROLE_REMEDIATION_DESCRIPTIONS[contract.roleKey] ?? `Встроенный субагент роли «${contract.title}».`,
    readOnly: contract.readOnly,
    allowedCapabilities: [...contract.allowedCapabilities],
  }));

  const settingsDoc = await readAppSettings().catch(() => null);
  const customList = Array.isArray(settingsDoc?.settings?.generalAgentConfig?.customSubagents)
    ? (settingsDoc!.settings.generalAgentConfig!.customSubagents as CustomSubagentBlueprint[])
    : [];

  const custom: ErrorSubagentOption[] = customList
    .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
    .map((item) => ({
      id: `custom:${item.id}`,
      name: item.name,
      kind: 'custom',
      description: item.purpose || item.instructions || 'Пользовательский субагент.',
      readOnly: Boolean(item.readOnly),
      allowedCapabilities: Array.isArray(item.allowedCapabilities) ? [...item.allowedCapabilities] : [],
    }));

  return [...builtin, ...custom];
}

function resolveSubagentSelection(
  subagents: ErrorSubagentOption[],
  requestedSubagentId: string | undefined,
  category: DiagnosticCategory,
): ErrorSubagentOption {
  const normalized = typeof requestedSubagentId === 'string' ? requestedSubagentId.trim() : '';
  if (normalized && normalized !== 'auto') {
    const exact = subagents.find((s) => s.id === normalized || s.roleKey === normalized);
    if (exact) return exact;
  }

  let preferredRoleKey = 'analyst';
  switch (category) {
    case 'FILE_ERROR':
      preferredRoleKey = 'developer';
      break;
    case 'AGENT_ERROR':
    case 'DISPATCHER_ERROR':
    case 'SUBAGENT_ERROR':
      preferredRoleKey = 'architect';
      break;
    case 'TOOL_EXECUTION_ERROR':
    case 'PERMISSION_ERROR':
    case 'CONFIGURATION_ERROR':
      preferredRoleKey = 'analyst';
      break;
    case 'MODEL_ERROR':
    case 'PROVIDER_ERROR':
    case 'CONTEXT_OVERFLOW':
    case 'TOKEN_LIMIT':
    case 'RATE_LIMIT':
    case 'TIMEOUT':
    case 'NETWORK_ERROR':
    case 'API_ERROR':
      preferredRoleKey = 'researcher';
      break;
    case 'MEMORY_ERROR':
    case 'UNKNOWN_ERROR':
    default:
      preferredRoleKey = 'qa';
      break;
  }

  return (
    subagents.find((s) => s.id === preferredRoleKey || s.roleKey === preferredRoleKey) ??
    subagents.find((s) => s.id === 'analyst') ??
    subagents[0] ?? {
      id: 'analyst',
      name: 'Аналитик',
      kind: 'builtin' as ErrorSubagentKind,
      roleKey: 'analyst',
      description: ROLE_REMEDIATION_DESCRIPTIONS.analyst,
      readOnly: true,
      allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge'],
    }
  );
}

function deterministicUuidFromSeed(seed: string): string {
  const hex = crypto.createHash('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function synthesizeDiagnosticFromJournalEvent(event: AgentJournalEvent): DiagnosticError {
  const created = createDiagnosticError(new Error(event.summary || event.title), {
    component: event.source || event.category,
    agentName:
      (typeof event.details?.role === 'string' && event.details.role) ||
      event.trace?.actorId ||
      'Основной агент',
    model:
      (typeof event.details?.model === 'string' && event.details.model) ||
      event.trace?.modelId ||
      null,
    provider:
      (typeof event.details?.provider === 'string' && event.details.provider) ||
      event.trace?.providerId ||
      null,
    operationId: event.operationId || null,
    parentOperationId: event.parentOperationId || null,
    correlationId: event.correlationId ?? event.parentOperationId ?? event.operationId ?? null,
    executionStage: event.trace?.stageId ?? event.category,
    durationMs: typeof event.durationMs === 'number' ? event.durationMs : null,
  });

  return {
    ...created,
    errorId: deterministicUuidFromSeed(`journal-event:${event.id}`),
    timestamp: event.timestamp,
    userMessage: event.title ? `${event.title}: ${event.summary}` : created.userMessage,
  };
}

function isChatOrOperationErrorEvent(event: AgentJournalEvent): boolean {
  if (event.diagnostic) return true;
  if (event.level !== 'error' && event.status !== 'failed') return false;
  if (event.source === 'server') {
    const pathVal = typeof event.details?.path === 'string' ? event.details.path : '';
    // Generic HTTP logs for chat/agent/project failures are paired with richer diagnostic events;
    // keep only chat/agent/project/provider execution routes if no diagnostic sibling was created.
    return (
      pathVal.startsWith('/agents/') ||
      pathVal.startsWith('/providers/chat') ||
      pathVal.includes('/task') ||
      pathVal.includes('/exec') ||
      pathVal.includes('/git')
    );
  }
  return ['agent', 'model', 'tool', 'subagent', 'project', 'terminal', 'git'].includes(event.category);
}

function computeLinkedTasksSummary(tasks: ErrorRemediationTask[]): ErrorRegistryEntry['linkedTasksSummary'] {
  const counts = {
    total: tasks.length,
    pending: 0,
    planned: 0,
    inProgress: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const task of tasks) {
    if (task.status === 'pending') counts.pending += 1;
    else if (task.status === 'planned') counts.planned += 1;
    else if (task.status === 'in_progress') counts.inProgress += 1;
    else if (task.status === 'completed') counts.completed += 1;
    else if (task.status === 'failed') counts.failed += 1;
    else if (task.status === 'cancelled') counts.cancelled += 1;
  }

  let dominantStatus: ErrorRemediationTaskStatus | null = null;
  if (counts.total > 0) {
    if (counts.inProgress > 0) dominantStatus = 'in_progress';
    else if (counts.failed > 0) dominantStatus = 'failed';
    else if (counts.planned > 0) dominantStatus = 'planned';
    else if (counts.pending > 0) dominantStatus = 'pending';
    else if (counts.completed > 0) dominantStatus = 'completed';
    else dominantStatus = 'cancelled';
  }

  return { ...counts, dominantStatus };
}

function normalizeErrorFingerprintText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, '<id>')
    .replace(/\b\d+\b/g, '#')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2000);
}

function createErrorFingerprint(diagnostic: DiagnosticError, projectId: string | null): string {
  const identity = {
    category: diagnostic.category,
    errorCode: diagnostic.errorCode,
    component: normalizeErrorFingerprintText(diagnostic.component),
    provider: normalizeErrorFingerprintText(diagnostic.provider),
    rootCause: normalizeErrorFingerprintText(diagnostic.rootCause),
    message: normalizeErrorFingerprintText(diagnostic.technicalMessage || diagnostic.userMessage),
    projectId,
  };
  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function deriveErrorStatus(
  triage: ErrorTriageRecord | undefined,
  tasks: ErrorRemediationTask[],
  lastOccurrenceAt: string,
): ErrorRecordStatus {
  const completedTaskTimes = tasks
    .filter((task) => task.status === 'completed')
    .map((task) => task.executedAt || task.updatedAt)
    .filter((value): value is string => Boolean(value));
  const resolutionTimes = [
    ...(triage?.status === 'resolved' || triage?.status === 'dismissed' ? [triage.updatedAt] : []),
    ...completedTaskTimes,
  ];
  const latestResolutionAt = resolutionTimes.sort().at(-1);
  const reopenedAfterResolution = Boolean(latestResolutionAt && lastOccurrenceAt > latestResolutionAt);

  if (triage?.status === 'dismissed' && !reopenedAfterResolution) return 'dismissed';

  if (tasks.length > 0) {
    const activeTasks = tasks.filter((task) => task.status !== 'cancelled' && task.status !== 'completed');
    if (activeTasks.length > 0) return 'in_progress';
    if (!reopenedAfterResolution && tasks.some((task) => task.status === 'completed')) return 'resolved';
  }

  if (reopenedAfterResolution) return 'open';
  return triage?.status ?? 'open';
}

function collectNormalizedErrors(manifest: ErrorRegistryManifest): ErrorRegistryEntry[] {
  const events = readAgentJournal(5000);
  const projectMap = new Map(listProjects().projects.map((p) => [p.id, p.name]));

  const diagnosticEvents = events.filter((event) => Boolean(event.diagnostic));
  const coveredCorrelationKeys = new Set<string>();
  const projectByCorrelation = new Map<string, string>();
  const agentByCorrelation = new Map<string, string>();

  for (const event of events) {
    const keys = [event.operationId, event.parentOperationId, event.correlationId].filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );
    if (event.projectId) {
      for (const k of keys) {
        if (!projectByCorrelation.has(k)) projectByCorrelation.set(k, event.projectId);
      }
    }
    const roleVal =
      (typeof event.details?.role === 'string' && event.details.role.trim()) ||
      event.diagnostic?.agentName ||
      undefined;
    if (roleVal) {
      for (const k of keys) {
        if (!agentByCorrelation.has(k)) agentByCorrelation.set(k, roleVal);
      }
    }
  }

  for (const event of diagnosticEvents) {
    for (const k of [event.operationId, event.parentOperationId, event.correlationId, event.diagnostic?.operationId, event.diagnostic?.correlationId]) {
      if (typeof k === 'string' && k.trim()) coveredCorrelationKeys.add(k.trim());
    }
  }

  const seenErrorIds = new Set<string>();
  const rawPairs: Array<{ event: AgentJournalEvent; diagnostic: DiagnosticError }> = [];

  for (const event of diagnosticEvents) {
    const diag = event.diagnostic!;
    if (seenErrorIds.has(diag.errorId)) continue;
    seenErrorIds.add(diag.errorId);
    rawPairs.push({ event, diagnostic: diag });
  }

  for (const event of events) {
    if (event.diagnostic) continue;
    if (!isChatOrOperationErrorEvent(event)) continue;
    const opKeys = [event.operationId, event.parentOperationId, event.correlationId].filter(
      (v): v is string => typeof v === 'string' && v.trim().length > 0,
    );
    if (opKeys.some((k) => coveredCorrelationKeys.has(k))) continue;

    const synth = synthesizeDiagnosticFromJournalEvent(event);
    if (seenErrorIds.has(synth.errorId)) continue;
    seenErrorIds.add(synth.errorId);
    for (const k of opKeys) coveredCorrelationKeys.add(k);
    rawPairs.push({ event, diagnostic: synth });
  }

  const tasksByErrorId = new Map<string, ErrorRemediationTask[]>();
  for (const task of manifest.tasks) {
    const list = tasksByErrorId.get(task.errorId) ?? [];
    list.push(task);
    tasksByErrorId.set(task.errorId, list);
  }

  const normalizedEntries: ErrorRegistryEntry[] = rawPairs.map(({ event, diagnostic }) => {
    const corrKeys = [
      event.projectId,
      event.correlationId ? projectByCorrelation.get(event.correlationId) : undefined,
      event.operationId ? projectByCorrelation.get(event.operationId) : undefined,
      diagnostic.correlationId ? projectByCorrelation.get(diagnostic.correlationId) : undefined,
      diagnostic.operationId ? projectByCorrelation.get(diagnostic.operationId) : undefined,
    ];
    const resolvedProjectId = corrKeys.find((v): v is string => typeof v === 'string' && v.trim().length > 0) ?? null;
    const resolvedProjectName = resolvedProjectId
      ? projectMap.get(resolvedProjectId) ?? resolvedProjectId
      : 'Без проекта';

    const resolvedAgentName =
      diagnostic.agentName ||
      (typeof event.details?.role === 'string' && event.details.role) ||
      (diagnostic.correlationId ? agentByCorrelation.get(diagnostic.correlationId) : undefined) ||
      (event.operationId ? agentByCorrelation.get(event.operationId) : undefined) ||
      diagnostic.component ||
      'Основной агент';

    const recommendations =
      diagnostic.recoverySuggestions.length > 0
        ? [...diagnostic.recoverySuggestions]
        : ['Проверить диагностические поля и журнал операции по ID ошибки.'];

    const descriptionParts = [
      diagnostic.userMessage || event.summary || event.title,
      diagnostic.rootCause ? 'Первопричина: ' + diagnostic.rootCause : '',
      diagnostic.technicalMessage && diagnostic.technicalMessage !== diagnostic.userMessage
        ? 'Техническое сообщение: ' + diagnostic.technicalMessage
        : '',
    ].filter(Boolean);

    const fingerprint = createErrorFingerprint(diagnostic, resolvedProjectId);
    return {
      errorId: diagnostic.errorId,
      fingerprint,
      journalEventId: event.id,
      timestamp: diagnostic.timestamp || event.timestamp,
      firstOccurrenceAt: diagnostic.timestamp || event.timestamp,
      lastOccurrenceAt: diagnostic.timestamp || event.timestamp,
      occurrenceCount: 1,
      occurrences: [{
        journalEventId: event.id,
        timestamp: diagnostic.timestamp || event.timestamp,
        diagnosticErrorId: diagnostic.errorId,
      }],
      projectId: resolvedProjectId,
      projectName: resolvedProjectName,
      agentId: diagnostic.agentId,
      agentName: resolvedAgentName,
      title: diagnostic.category.replace(/_/g, ' ') + ' · ' + diagnostic.userMessage,
      description: descriptionParts.join('\n'),
      recommendations,
      diagnostic,
      status: 'open',
      linkedTaskIds: [],
      linkedTasksSummary: computeLinkedTasksSummary([]),
    };
  });

  const groupedEntries = new Map<string, ErrorRegistryEntry[]>();
  for (const entry of normalizedEntries) {
    const group = groupedEntries.get(entry.fingerprint) ?? [];
    group.push(entry);
    groupedEntries.set(entry.fingerprint, group);
  }

  const entries: ErrorRegistryEntry[] = [];
  for (const [fingerprint, group] of groupedEntries) {
    group.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const first = group[0];
    const latest = group[group.length - 1];
    const canonicalErrorId = first.errorId;
    const groupedErrorIds = new Set(group.map((entry) => entry.errorId));

    for (const task of manifest.tasks) {
      if (groupedErrorIds.has(task.errorId) && task.errorId !== canonicalErrorId) {
        task.errorId = canonicalErrorId;
      }
    }

    let triage = manifest.triageByErrorId[canonicalErrorId];
    if (triage?.fingerprint !== fingerprint) {
      const legacyTriage = group
        .map((entry) => manifest.triageByErrorId[entry.errorId])
        .filter((item): item is ErrorTriageRecord => Boolean(item));
      if (legacyTriage.length > 0) {
        const allResolved = legacyTriage.length === group.length && legacyTriage.every((item) => item.status === 'resolved');
        const allDismissed = legacyTriage.length === group.length && legacyTriage.every((item) => item.status === 'dismissed');
        const hasInProgress = legacyTriage.some((item) => item.status === 'in_progress');
        const status: ErrorRecordStatus = allResolved
          ? 'resolved'
          : allDismissed
            ? 'dismissed'
            : hasInProgress
              ? 'in_progress'
              : 'open';
        const updatedAt = legacyTriage.map((item) => item.updatedAt).sort().at(-1) || first.timestamp;
        const notes = legacyTriage.find((item) => item.notes)?.notes;
        triage = {
          errorId: canonicalErrorId,
          status,
          updatedAt,
          fingerprint,
          ...(notes ? { notes } : {}),
          ...(legacyTriage.every((item) => item.autoManaged) ? { autoManaged: true } : {}),
        };
        manifest.triageByErrorId[canonicalErrorId] = triage;
      } else if (triage) {
        triage = { ...triage, fingerprint };
        manifest.triageByErrorId[canonicalErrorId] = triage;
      }
    }

    const linkedTasks = manifest.tasks
      .filter((task) => task.errorId === canonicalErrorId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const occurrences = group.map((entry) => ({
      journalEventId: entry.journalEventId,
      timestamp: entry.timestamp,
      diagnosticErrorId: entry.diagnostic.errorId,
    }));
    const recommendations = [...new Set(group.flatMap((entry) => entry.recommendations))];

    entries.push({
      ...latest,
      errorId: canonicalErrorId,
      fingerprint,
      journalEventId: first.journalEventId,
      timestamp: first.timestamp,
      firstOccurrenceAt: first.timestamp,
      lastOccurrenceAt: latest.timestamp,
      occurrenceCount: group.length,
      occurrences,
      recommendations,
      status: deriveErrorStatus(triage, linkedTasks, latest.timestamp),
      linkedTaskIds: linkedTasks.map((task) => task.id),
      linkedTasksSummary: computeLinkedTasksSummary(linkedTasks),
    });
  }

  return entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

function buildBindingsSchema(tasks: ErrorRemediationTask[]): ErrorRegistryBindingSchema {
  const errorToTasks: Record<string, string[]> = {};
  const taskToSubagent: ErrorRegistryBindingSchema['taskToSubagent'] = {};
  for (const task of tasks) {
    if (!errorToTasks[task.errorId]) errorToTasks[task.errorId] = [];
    errorToTasks[task.errorId].push(task.id);
    taskToSubagent[task.id] = {
      subagentId: task.assignedSubagentId,
      subagentName: task.assignedSubagentName,
      subagentKind: task.assignedSubagentKind,
      assignedAt: task.updatedAt || task.createdAt,
    };
  }
  return {
    schemaVersion: 1,
    errorToTasks,
    taskToSubagent,
  };
}

function buildStructuredPlanAndRecommendations(
  errorEntry: ErrorRegistryEntry | null,
  recommendationText: string,
  subagent: ErrorSubagentOption,
): {
  summary: string;
  resolutionPlan: ErrorResolutionPlanStep[];
  subagentRecommendations: string[];
} {
  const diag = errorEntry?.diagnostic;
  const category = diag?.category ?? 'UNKNOWN_ERROR';
  const componentLabel = [diag?.component, diag?.executionStage].filter(Boolean).join(' / ') || 'исполнительный контур';
  const modelLabel = [diag?.model, diag?.provider].filter(Boolean).join(' / ') || 'текущий провайдер';
  const limitsText = diag && Object.keys(diag.configuredLimits).length > 0
    ? Object.entries(diag.configuredLimits).map(([k, v]) => `${k}=${v ?? 'не задано'}`).join(', ')
    : 'лимиты не зафиксированы';
  const actualText = diag && Object.keys(diag.actualValues).length > 0
    ? Object.entries(diag.actualValues).map(([k, v]) => `${k}=${v ?? '—'}`).join(', ')
    : 'метрики отсутствуют';

  const categorySpecificStep: Omit<ErrorResolutionPlanStep, 'id' | 'stepNumber' | 'status'> = (() => {
    switch (category) {
      case 'TOOL_EXECUTION_ERROR':
        return {
          title: 'Проверить параметры и разрешения инструмента',
          description: `Сверить входные аргументы, политику доступа проекта (${errorEntry?.projectName ?? 'без проекта'}) и результат выполнения в ${componentLabel}.`,
          targetArea: 'Инструменты и разрешения',
        };
      case 'CONTEXT_OVERFLOW':
      case 'TOKEN_LIMIT':
        return {
          title: 'Согласовать бюджет токенов и окно контекста',
          description: `Сопоставить фактический объём (${actualText}) с ограничениями (${limitsText}) и скорректировать историю/контекст.`,
          targetArea: 'Контекст и токены',
        };
      case 'TIMEOUT':
      case 'NETWORK_ERROR':
      case 'PROVIDER_ERROR':
      case 'RATE_LIMIT':
        return {
          title: 'Проверить доступность и таймауты провайдера',
          description: `Проверить состояние ${modelLabel}, задержки ответа (${actualText}) и конфигурацию лимитов (${limitsText}).`,
          targetArea: 'Провайдер и сеть',
        };
      case 'AGENT_ERROR':
      case 'SUBAGENT_ERROR':
      case 'DISPATCHER_ERROR':
        return {
          title: 'Оптимизировать цикл агента и делегирование',
          description: `Проанализировать этап «${diag?.executionStage ?? 'agent-execution'}», лимиты итераций (${limitsText}) и состав передаваемых инструментов.`,
          targetArea: 'Логика агента',
        };
      default:
        return {
          title: 'Выполнить целевую проверку компонента',
          description: `Провести диагностику компонента ${componentLabel} по ID ошибки ${diag?.errorId ?? '—'}.`,
          targetArea: componentLabel,
        };
    }
  })();

  const steps: ErrorResolutionPlanStep[] = [
    {
      id: `step-${crypto.randomBytes(4).toString('hex')}-1`,
      stepNumber: 1,
      title: 'Анализ диагностического снимка и первопричины',
      description: `Изучить ошибку ${diag?.errorId ?? '—'} (Correlation ID: ${diag?.correlationId ?? '—'}), компонент ${componentLabel}${diag?.rootCause ? `. Первопричина: ${diag.rootCause}` : ''}.`,
      targetArea: 'Диагностика',
      status: 'completed',
    },
    {
      id: `step-${crypto.randomBytes(4).toString('hex')}-2`,
      stepNumber: 2,
      title: categorySpecificStep.title,
      description: categorySpecificStep.description,
      targetArea: categorySpecificStep.targetArea,
      status: 'pending',
    },
    {
      id: `step-${crypto.randomBytes(4).toString('hex')}-3`,
      stepNumber: 3,
      title: 'Реализация рекомендации по устранению',
      description: `Выполнить мероприятие: «${recommendationText}» с учётом полномочий субагента «${subagent.name}».`,
      targetArea: errorEntry?.projectName ?? 'Система',
      status: 'pending',
    },
    {
      id: `step-${crypto.randomBytes(4).toString('hex')}-4`,
      stepNumber: 4,
      title: 'Верификация и закрытие инцидента',
      description: 'Повторно проверить операцию в чате/проекте и убедиться в отсутствии повторения ошибки в журнале.',
      targetArea: 'Контроль качества',
      status: 'pending',
    },
  ];

  const subagentRecommendations: string[] = [
    `[${subagent.name}] Приоритетно проверить узел «${componentLabel}» (${actualText}).`,
    ...(diag?.rootCause ? [`Устранить выявленную причину: ${diag.rootCause}`] : []),
    `После выполнения шага «${recommendationText}» зафиксировать подтверждение и обновить статус задачи.`,
  ];

  if (category === 'TOOL_EXECUTION_ERROR') {
    subagentRecommendations.push('Сверить белый список инструментов проекта (allowedTools) и права на запись/выполнение команд.');
  } else if (category === 'AGENT_ERROR') {
    subagentRecommendations.push('Проверить, не зацикливается ли модель на повторном вызове одного и того же инструмента, и при необходимости уточнить системную инструкцию.');
  } else if (category === 'TIMEOUT' || category === 'PROVIDER_ERROR') {
    subagentRecommendations.push(`Проверить работоспособность ${modelLabel} и соответствие таймаутов (${limitsText}).`);
  }

  return {
    summary: `Субагент «${subagent.name}» подготовил план устранения из ${steps.length} шагов для задачи «${recommendationText}».`,
    resolutionPlan: steps,
    subagentRecommendations: Array.from(new Set(subagentRecommendations)).slice(0, 5),
  };
}

function createTaskObject(params: {
  errorEntry: ErrorRegistryEntry;
  recommendationIndex: number;
  recommendationText: string;
  subagent: ErrorSubagentOption;
  generateInitialPlan?: boolean;
}): ErrorRemediationTask {
  const now = new Date().toISOString();
  const generated = params.generateInitialPlan
    ? buildStructuredPlanAndRecommendations(params.errorEntry, params.recommendationText, params.subagent)
    : null;

  return {
    id: `errtask-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    errorId: params.errorEntry.errorId,
    journalEventId: params.errorEntry.journalEventId,
    operationId: params.errorEntry.diagnostic.operationId,
    correlationId: params.errorEntry.diagnostic.correlationId,
    recommendationIndex: params.recommendationIndex,
    recommendationText: params.recommendationText,
    title: params.recommendationText,
    timestamp: now,
    errorTimestamp: params.errorEntry.timestamp,
    projectId: params.errorEntry.projectId,
    projectName: params.errorEntry.projectName,
    agentName: params.errorEntry.agentName,
    errorCategory: params.errorEntry.diagnostic.category,
    errorSummary: params.errorEntry.diagnostic.userMessage,
    assignedSubagentId: params.subagent.id,
    assignedSubagentName: params.subagent.name,
    assignedSubagentKind: params.subagent.kind,
    resolutionPlan: generated?.resolutionPlan ?? [],
    subagentRecommendations: generated?.subagentRecommendations ?? [],
    subagentAnalysisSummary: generated?.summary ?? null,
    usedLiveLlm: false,
    providerId: params.errorEntry.diagnostic.provider,
    modelName: params.errorEntry.diagnostic.model,
    executionSessionId: null,
    status: generated ? 'planned' : 'pending',
    createdAt: now,
    updatedAt: now,
    executedAt: null,
  };
}

function createTaskFromAllOpenErrorsInternal(
  manifest: ErrorRegistryManifest,
  errors: ErrorRegistryEntry[],
  subagents: ErrorSubagentOption[],
  preferredSubagentId?: string,
  onlyErrorId?: string,
): ErrorRemediationTask[] {
  const created: ErrorRemediationTask[] = [];
  for (const errorEntry of errors) {
    if (onlyErrorId && errorEntry.errorId !== onlyErrorId) continue;
    if (errorEntry.status === 'dismissed' || errorEntry.status === 'resolved') continue;
    const existingTasks = manifest.tasks.filter((t) => t.errorId === errorEntry.errorId);
    const existingTexts = new Set(existingTasks.map((t) => t.recommendationText.trim()));
    const chosenSubagent = resolveSubagentSelection(
      subagents,
      preferredSubagentId ?? manifest.settings.defaultSubagentId,
      errorEntry.diagnostic.category,
    );

    errorEntry.recommendations.forEach((recText, idx) => {
      const trimmed = recText.trim();
      if (!trimmed || existingTexts.has(trimmed)) return;
      const task = createTaskObject({
        errorEntry,
        recommendationIndex: idx,
        recommendationText: trimmed,
        subagent: chosenSubagent,
        generateInitialPlan: true,
      });
      manifest.tasks.unshift(task);
      created.push(task);
      existingTexts.add(trimmed);
    });
  }
  return created;
}

export async function getErrorRegistryOverview(): Promise<ErrorRegistryOverviewResponse> {
  const manifest = readManifest();
  const subagents = await listAvailableErrorSubagents();
  const manifestBeforeNormalization = JSON.stringify(manifest);
  let errors = collectNormalizedErrors(manifest);
  if (JSON.stringify(manifest) !== manifestBeforeNormalization) {
    writeManifest(manifest);
  }

  if (manifest.settings.autoCreateTasks) {
    const openWithoutTasks = errors.filter(
      (entry) => entry.status === 'open' && entry.linkedTaskIds.length === 0,
    );
    if (openWithoutTasks.length > 0) {
      const created = createTaskFromAllOpenErrorsInternal(
        manifest,
        openWithoutTasks,
        subagents,
        manifest.settings.defaultSubagentId,
      );
      if (created.length > 0) {
        writeManifest(manifest);
        errors = collectNormalizedErrors(manifest);
      }
    }
  }

  const tasks = [...manifest.tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const bindings = buildBindingsSchema(tasks);

  return {
    ok: true,
    errors,
    tasks,
    subagents,
    bindings,
    settings: manifest.settings,
    stats: {
      totalErrors: errors.length,
      openErrors: errors.filter((e) => e.status === 'open').length,
      inProgressErrors: errors.filter((e) => e.status === 'in_progress').length,
      resolvedErrors: errors.filter((e) => e.status === 'resolved').length,
      totalTasks: tasks.length,
      completedTasks: tasks.filter((t) => t.status === 'completed').length,
      activeTasks: tasks.filter((t) => t.status === 'pending' || t.status === 'planned' || t.status === 'in_progress').length,
    },
  };
}

export async function createRemediationTasksForError(input: {
  errorId: string;
  recommendationIndices?: number[];
  recommendationText?: string;
  subagentId?: string;
  generateInitialPlan?: boolean;
}): Promise<{ created: ErrorRemediationTask[]; overview: ErrorRegistryOverviewResponse }> {
  const errorId = typeof input.errorId === 'string' ? input.errorId.trim() : '';
  if (!errorId) throw new Error('Не указан errorId для создания задачи.');

  const manifest = readManifest();
  const subagents = await listAvailableErrorSubagents();
  const errors = collectNormalizedErrors(manifest);
  const errorEntry = errors.find((item) => item.errorId === errorId);
  if (!errorEntry) throw new Error(`Ошибка с ID "${errorId}" не найдена в реестре.`);

  const subagent = resolveSubagentSelection(
    subagents,
    input.subagentId ?? manifest.settings.defaultSubagentId,
    errorEntry.diagnostic.category,
  );
  const generatePlan = input.generateInitialPlan !== false;

  const targets: Array<{ index: number; text: string }> = [];
  if (typeof input.recommendationText === 'string' && input.recommendationText.trim()) {
    const text = input.recommendationText.trim().slice(0, 500);
    const idx = errorEntry.recommendations.findIndex((r) => r.trim() === text);
    targets.push({ index: idx >= 0 ? idx : 0, text });
  } else if (Array.isArray(input.recommendationIndices) && input.recommendationIndices.length > 0) {
    for (const idx of input.recommendationIndices) {
      if (Number.isInteger(idx) && idx >= 0 && idx < errorEntry.recommendations.length) {
        targets.push({ index: idx, text: errorEntry.recommendations[idx] });
      }
    }
  } else {
    errorEntry.recommendations.forEach((text, index) => targets.push({ index, text }));
  }

  if (targets.length === 0) {
    throw new Error('Не выбрано ни одной рекомендации для постановки задачи.');
  }

  const created: ErrorRemediationTask[] = [];
  for (const target of targets) {
    const existing = manifest.tasks.find(
      (t) =>
        t.errorId === errorId &&
        t.recommendationText.trim() === target.text.trim() &&
        t.status !== 'cancelled',
    );
    if (existing) {
      created.push(existing);
      continue;
    }
    const task = createTaskObject({
      errorEntry,
      recommendationIndex: target.index,
      recommendationText: target.text,
      subagent,
      generateInitialPlan: generatePlan,
    });
    manifest.tasks.unshift(task);
    created.push(task);
  }

  if (manifest.tasks.length > 1000) {
    manifest.tasks = manifest.tasks.slice(0, 1000);
  }

  writeManifest(manifest);

  recordAgentEvent({
    category: 'subagent',
    level: 'info',
    status: 'completed',
    title: 'Поставлены задачи по устранению ошибки',
    summary: `Ошибка ${errorId}: задач ${created.length}, субагент «${subagent.name}»`,
    source: 'error-registry',
    projectId: errorEntry.projectId ?? undefined,
    correlationId: errorEntry.diagnostic.correlationId ?? undefined,
    details: {
      errorId,
      subagentId: subagent.id,
      tasksCount: created.length,
    },
  });

  const overview = await getErrorRegistryOverview();
  return { created, overview };
}

export async function updateRemediationTask(
  taskId: string,
  patch: {
    status?: ErrorRemediationTaskStatus;
    assignedSubagentId?: string;
    title?: string;
    providerId?: string | null;
    modelName?: string | null;
    executionSessionId?: string | null;
    resolutionPlan?: ErrorResolutionPlanStep[];
    subagentRecommendations?: string[];
    subagentAnalysisSummary?: string;
  },
): Promise<{ task: ErrorRemediationTask; overview: ErrorRegistryOverviewResponse }> {
  const manifest = readManifest();
  const taskIndex = manifest.tasks.findIndex((item) => item.id === taskId);
  if (taskIndex < 0) throw new Error(`Задача устранения "${taskId}" не найдена.`);

  const subagents = await listAvailableErrorSubagents();
  const current = manifest.tasks[taskIndex];
  const next = { ...current };

  if (patch.status !== undefined) {
    if (!VALID_TASK_STATUSES.has(patch.status)) {
      throw new Error(`Недопустимый статус задачи: ${String(patch.status)}`);
    }
    next.status = patch.status;
    if (patch.status === 'completed') {
      next.executedAt = new Date().toISOString();
    }
  }

  if (typeof patch.title === 'string' && patch.title.trim()) {
    next.title = patch.title.trim().slice(0, 500);
  }

  if (patch.providerId !== undefined) {
    next.providerId =
      typeof patch.providerId === 'string' && patch.providerId.trim()
        ? patch.providerId.trim().slice(0, 160)
        : null;
  }

  if (patch.modelName !== undefined) {
    next.modelName =
      typeof patch.modelName === 'string' && patch.modelName.trim()
        ? patch.modelName.trim().slice(0, 240)
        : null;
  }

  if (patch.executionSessionId !== undefined) {
    next.executionSessionId =
      typeof patch.executionSessionId === 'string' && patch.executionSessionId.trim()
        ? patch.executionSessionId.trim().slice(0, 160)
        : null;
  }

  if (typeof patch.assignedSubagentId === 'string' && patch.assignedSubagentId.trim()) {
    const selected = resolveSubagentSelection(subagents, patch.assignedSubagentId, current.errorCategory);
    next.assignedSubagentId = selected.id;
    next.assignedSubagentName = selected.name;
    next.assignedSubagentKind = selected.kind;
  }

  if (Array.isArray(patch.resolutionPlan)) {
    next.resolutionPlan = patch.resolutionPlan
      .slice(0, 20)
      .map((step, idx) => ({
        id: typeof step.id === 'string' && step.id.trim() ? step.id.trim() : `step-${idx + 1}`,
        stepNumber: idx + 1,
        title: typeof step.title === 'string' ? step.title.trim().slice(0, 200) : `Шаг ${idx + 1}`,
        description: typeof step.description === 'string' ? step.description.trim().slice(0, 1000) : '',
        ...(typeof step.targetArea === 'string' && step.targetArea.trim()
          ? { targetArea: step.targetArea.trim().slice(0, 120) }
          : {}),
        status: VALID_STEP_STATUSES.has(step.status) ? step.status : 'pending',
      }));
  }

  if (Array.isArray(patch.subagentRecommendations)) {
    next.subagentRecommendations = patch.subagentRecommendations
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim().slice(0, 500))
      .slice(0, 15);
  }

  if (typeof patch.subagentAnalysisSummary === 'string') {
    next.subagentAnalysisSummary = patch.subagentAnalysisSummary.trim().slice(0, 1000);
  }

  next.updatedAt = new Date().toISOString();
  manifest.tasks[taskIndex] = next;
  writeManifest(manifest);

  const overview = await getErrorRegistryOverview();
  return { task: next, overview };
}

export async function deleteRemediationTask(taskId: string): Promise<{ overview: ErrorRegistryOverviewResponse }> {
  const manifest = readManifest();
  const nextTasks = manifest.tasks.filter((item) => item.id !== taskId);
  if (nextTasks.length === manifest.tasks.length) {
    throw new Error(`Задача устранения "${taskId}" не найдена.`);
  }
  manifest.tasks = nextTasks;
  writeManifest(manifest);
  const overview = await getErrorRegistryOverview();
  return { overview };
}

async function tryRunLiveSubagentRemediation(
  errorEntry: ErrorRegistryEntry | null,
  task: ErrorRemediationTask,
  subagent: ErrorSubagentOption,
  override?: { providerId?: string | null; modelName?: string | null },
): Promise<{
  summary: string;
  resolutionPlan: ErrorResolutionPlanStep[];
  subagentRecommendations: string[];
  providerId: string;
  modelName: string;
} | null> {
  const settingsDoc = await readAppSettings().catch(() => null);
  const settings = settingsDoc?.settings;
  if (!settings) return null;

  const roleProfileKey =
    (subagent.uiRoleId && settings.subagentConfig?.providerProfilesByRole?.[subagent.uiRoleId]
      ? subagent.uiRoleId
      : undefined) ??
    (subagent.roleKey && settings.subagentConfig?.providerProfilesByRole?.[subagent.roleKey]
      ? subagent.roleKey
      : undefined);
  const roleProfile = roleProfileKey
    ? settings.subagentConfig?.providerProfilesByRole?.[roleProfileKey]
    : undefined;
  const rolePreferredId = roleProfile?.providerSelectionByCategory?.[roleProfile.providerCategory];
  const subagentConfig = settings.subagentConfig;
  const subagentPreferredId =
    subagentConfig?.providerSelectionByCategory?.[subagentConfig.providerCategory] ??
    subagentConfig?.defaultProviderId;

  const requestedProviderId =
    (override?.providerId !== undefined ? override.providerId : task.providerId) ?? null;
  const requestedModelName =
    (override?.modelName !== undefined ? override.modelName : task.modelName) ?? null;

  let activeProvider:
    | NonNullable<typeof settings.freeProviders>[number]
    | undefined;
  let conn: { baseUrl: string; apiKey: string | null } | null = null;

  if (requestedProviderId) {
    const roleMatch = roleProfile?.providers?.find((p) => p.id === requestedProviderId && p.enabled !== false);
    if (roleMatch && roleProfileKey) {
      const roleConn = await getProviderConnection(roleMatch.id, 'subagent', roleProfileKey).catch(() => null);
      if (roleConn?.baseUrl) {
        activeProvider = roleMatch;
        conn = roleConn;
      }
    }
    if (!conn?.baseUrl) {
      const subMatch = subagentConfig?.providers?.find((p) => p.id === requestedProviderId && p.enabled !== false);
      if (subMatch) {
        const subConn = await getProviderConnection(subMatch.id, 'subagent').catch(() => null);
        if (subConn?.baseUrl) {
          activeProvider = subMatch;
          conn = subConn;
        }
      }
    }
    if (!conn?.baseUrl) {
      const primaryMatch = settings.freeProviders?.find((p) => p.id === requestedProviderId && p.enabled !== false);
      if (primaryMatch) {
        const primaryConn = await getProviderConnection(primaryMatch.id, 'primary').catch(() => null);
        if (primaryConn?.baseUrl) {
          activeProvider = primaryMatch;
          conn = primaryConn;
        }
      }
    }
  }

  if (!conn?.baseUrl) {
    const subagentProvider =
      roleProfile?.providers?.find((p) => p.id === rolePreferredId && p.selectedModel) ??
      roleProfile?.providers?.find((p) => p.enabled !== false && p.selectedModel) ??
      subagentConfig?.providers?.find((p) => p.id === subagentPreferredId && p.selectedModel) ??
      subagentConfig?.providers?.find((p) => p.enabled !== false && p.selectedModel);

    const primaryProvider =
      settings.freeProviders?.find((p) => p.id === settings.activeProviderId && p.selectedModel) ??
      settings.freeProviders?.find((p) => p.enabled !== false && p.selectedModel);

    activeProvider = subagentProvider ?? primaryProvider;
    conn = subagentProvider
      ? await getProviderConnection(subagentProvider.id, 'subagent', roleProfileKey).catch(() => null)
      : null;
    if (!conn?.baseUrl && primaryProvider) {
      activeProvider = primaryProvider;
      conn = await getProviderConnection(primaryProvider.id, 'primary').catch(() => null);
    }
  }

  const effectiveModel =
    (requestedModelName && requestedModelName.trim()) ||
    activeProvider?.selectedModel?.trim() ||
    '';

  if (!activeProvider || !effectiveModel || !conn?.baseUrl) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const cleanBase = conn.baseUrl.replace(/\/+$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (conn.apiKey) headers.Authorization = `Bearer ${conn.apiKey}`;

    const safeDiag = errorEntry
      ? redactDiagnosticText(
          JSON.stringify({
            category: errorEntry.diagnostic.category,
            userMessage: errorEntry.diagnostic.userMessage,
            technicalMessage: errorEntry.diagnostic.technicalMessage,
            rootCause: errorEntry.diagnostic.rootCause,
            component: errorEntry.diagnostic.component,
            executionStage: errorEntry.diagnostic.executionStage,
            model: errorEntry.diagnostic.model,
            provider: errorEntry.diagnostic.provider,
            configuredLimits: errorEntry.diagnostic.configuredLimits,
            actualValues: errorEntry.diagnostic.actualValues,
            expectedValues: errorEntry.diagnostic.expectedValues,
          }),
        )
      : task.errorSummary;

    const response = await fetch(`${cleanBase}/chat/completions`, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: effectiveModel,
        temperature: 0.2,
        stream: false,
        messages: [
          {
            role: 'system',
            content:
              `Ты субагент «${subagent.name}» (${subagent.description}). ` +
              'Подготовь краткий план устранения ошибки и список конкретных рекомендаций. ' +
              'Ответь строго в JSON: {"summary": string, "steps": [{"title": string, "description": string, "targetArea": string}], "recommendations": [string]}.',
          },
          {
            role: 'user',
            content: `Задача: ${task.recommendationText}\nПроект: ${task.projectName}\nДиагностика: ${safeDiag}`,
          },
        ],
      }),
    });

    if (!response.ok) return null;
    const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const rawContent = payload.choices?.[0]?.message?.content?.trim();
    if (!rawContent) return null;

    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;

    const parsed = JSON.parse(jsonMatch[0]) as {
      summary?: unknown;
      steps?: Array<{ title?: unknown; description?: unknown; targetArea?: unknown }>;
      recommendations?: unknown[];
    };

    const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
    const resolutionPlan: ErrorResolutionPlanStep[] = rawSteps
      .filter((s) => s && typeof s.title === 'string' && s.title.trim())
      .slice(0, 8)
      .map((s, idx) => ({
        id: `step-${crypto.randomBytes(4).toString('hex')}-${idx + 1}`,
        stepNumber: idx + 1,
        title: String(s.title).trim().slice(0, 180),
        description: typeof s.description === 'string' ? s.description.trim().slice(0, 600) : '',
        ...(typeof s.targetArea === 'string' && s.targetArea.trim()
          ? { targetArea: s.targetArea.trim().slice(0, 100) }
          : {}),
        status: idx === 0 ? 'in_progress' : 'pending',
      }));

    const subagentRecommendations = Array.isArray(parsed.recommendations)
      ? parsed.recommendations
          .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
          .map((r) => r.trim().slice(0, 400))
          .slice(0, 6)
      : [];

    if (resolutionPlan.length === 0 || subagentRecommendations.length === 0) {
      return null;
    }

    return {
      summary:
        typeof parsed.summary === 'string' && parsed.summary.trim()
          ? parsed.summary.trim().slice(0, 500)
          : `Субагент «${subagent.name}» подготовил план устранения ошибки.`,
      resolutionPlan,
      subagentRecommendations,
      providerId: activeProvider.id,
      modelName: effectiveModel,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export async function runSubagentForRemediationTask(
  taskId: string,
  options: {
    subagentId?: string;
    providerId?: string | null;
    modelName?: string | null;
    useLiveLlm?: boolean;
    markCompleted?: boolean;
  } = {},
): Promise<{ task: ErrorRemediationTask; overview: ErrorRegistryOverviewResponse }> {
  const manifest = readManifest();
  const taskIndex = manifest.tasks.findIndex((item) => item.id === taskId);
  if (taskIndex < 0) throw new Error(`Задача устранения "${taskId}" не найдена.`);

  const subagents = await listAvailableErrorSubagents();
  const current = manifest.tasks[taskIndex];
  const subagent = resolveSubagentSelection(
    subagents,
    options.subagentId ?? current.assignedSubagentId,
    current.errorCategory,
  );
  const errors = collectNormalizedErrors(manifest);
  const errorEntry = errors.find((e) => e.errorId === current.errorId) ?? null;

  const liveResult =
    options.useLiveLlm === true
      ? await tryRunLiveSubagentRemediation(errorEntry, current, subagent, {
          providerId: options.providerId,
          modelName: options.modelName,
        })
      : null;

  const generated =
    liveResult ??
    buildStructuredPlanAndRecommendations(errorEntry, current.recommendationText, subagent);

  const now = new Date().toISOString();
  const nextStatus: ErrorRemediationTaskStatus = options.markCompleted
    ? 'completed'
    : 'planned';

  const resolvedProviderId =
    liveResult?.providerId ??
    (options.providerId !== undefined ? options.providerId : current.providerId) ??
    null;
  const resolvedModelName =
    liveResult?.modelName ??
    (options.modelName !== undefined ? options.modelName : current.modelName) ??
    null;

  const updatedTask: ErrorRemediationTask = {
    ...current,
    assignedSubagentId: subagent.id,
    assignedSubagentName: subagent.name,
    assignedSubagentKind: subagent.kind,
    resolutionPlan: options.markCompleted
      ? generated.resolutionPlan.map((step) => ({ ...step, status: 'completed' }))
      : generated.resolutionPlan,
    subagentRecommendations: generated.subagentRecommendations,
    subagentAnalysisSummary: generated.summary,
    usedLiveLlm: Boolean(liveResult),
    providerId: resolvedProviderId,
    modelName: resolvedModelName,
    status: nextStatus,
    updatedAt: now,
    executedAt: now,
  };

  manifest.tasks[taskIndex] = updatedTask;
  writeManifest(manifest);

  recordAgentEvent({
    category: 'subagent',
    level: 'info',
    status: 'completed',
    title: `Субагент «${subagent.name}» обновил план устранения`,
    summary: updatedTask.subagentAnalysisSummary || updatedTask.title,
    source: 'error-registry',
    projectId: updatedTask.projectId ?? undefined,
    correlationId: updatedTask.correlationId ?? undefined,
    details: {
      taskId: updatedTask.id,
      errorId: updatedTask.errorId,
      subagentId: subagent.id,
      usedLiveLlm: Boolean(liveResult),
      ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
      ...(resolvedModelName ? { model: resolvedModelName } : {}),
    },
  });

  const overview = await getErrorRegistryOverview();
  return { task: updatedTask, overview };
}

export async function updateErrorTriage(
  errorId: string,
  input: { status: ErrorRecordStatus; notes?: string },
): Promise<{ overview: ErrorRegistryOverviewResponse }> {
  if (!VALID_ERROR_STATUSES.has(input.status)) {
    throw new Error(`Недопустимый статус ошибки: ${String(input.status)}`);
  }
  const manifest = readManifest();
  const errors = collectNormalizedErrors(manifest);
  const errorEntry = errors.find((entry) => entry.errorId === errorId);
  if (!errorEntry) throw new Error(`Ошибка с ID "${errorId}" не найдена.`);

  const now = new Date().toISOString();
  manifest.triageByErrorId[errorId] = {
    errorId,
    status: input.status,
    fingerprint: errorEntry.fingerprint,
    ...(typeof input.notes === 'string' ? { notes: input.notes.trim().slice(0, 1000) } : {}),
    updatedAt: now,
  };

  if (input.status === 'resolved') {
    for (const task of manifest.tasks) {
      if (task.errorId === errorId && task.status !== 'cancelled' && task.status !== 'completed') {
        task.status = 'completed';
        task.updatedAt = now;
        task.executedAt = now;
        task.resolutionPlan = task.resolutionPlan.map((step) => ({ ...step, status: 'completed' }));
      }
    }
  }

  writeManifest(manifest);
  const overview = await getErrorRegistryOverview();
  return { overview };
}

export async function manageErrorRemediationSystem(input: {
  action: 'auto-assign-open' | 'sync-statuses' | 'update-settings';
  settings?: Partial<ErrorRemediationSystemSettings>;
  errorId?: string;
  subagentId?: string;
}): Promise<{ createdCount: number; overview: ErrorRegistryOverviewResponse }> {
  const manifest = readManifest();
  const subagents = await listAvailableErrorSubagents();
  let createdCount = 0;

  if (input.settings && typeof input.settings === 'object') {
    manifest.settings = normalizeSettings({ ...manifest.settings, ...input.settings });
  }

  if (input.action === 'auto-assign-open') {
    const errors = collectNormalizedErrors(manifest);
    const created = createTaskFromAllOpenErrorsInternal(
      manifest,
      errors,
      subagents,
      input.subagentId ?? manifest.settings.defaultSubagentId,
      input.errorId,
    );
    createdCount = created.length;
  } else if (input.action === 'sync-statuses') {
    const errors = collectNormalizedErrors(manifest);
    const now = new Date().toISOString();
    for (const entry of errors) {
      const linked = manifest.tasks.filter((t) => t.errorId === entry.errorId && t.status !== 'cancelled');
      if (linked.length > 0 && linked.every((t) => t.status === 'completed')) {
        manifest.triageByErrorId[entry.errorId] = {
          errorId: entry.errorId,
          status: 'resolved',
          updatedAt: now,
          autoManaged: true,
        };
      }
    }
  }

  writeManifest(manifest);
  const overview = await getErrorRegistryOverview();
  return { createdCount, overview };
}

export function reportClientChatError(input: {
  message: string;
  title?: string;
  projectId?: string;
  agentName?: string;
  model?: string;
  provider?: string;
  operationId?: string;
  sessionId?: string;
  messageId?: string;
  executionStage?: string;
}): DiagnosticError {
  const diagnostic = createDiagnosticError(new Error(input.message || 'Ошибка выполнения запроса в чате'), {
    component: input.agentName || 'Chat Client',
    agentName: input.agentName || 'Основной агент',
    model: input.model || null,
    provider: input.provider || null,
    operationId: input.operationId || null,
    correlationId: input.operationId || null,
    executionStage: input.executionStage || 'chat-client',
  });

  recordAgentEvent({
    category: 'agent',
    level: 'error',
    status: 'failed',
    title: input.title?.trim().slice(0, 120) || 'Ошибка операции в чате',
    summary: diagnostic.userMessage,
    source: 'chat-client-diagnostic',
    projectId: input.projectId || undefined,
    operationId: input.operationId || undefined,
    sessionId: input.sessionId || undefined,
    messageId: input.messageId || undefined,
    correlationId: diagnostic.correlationId ?? undefined,
    diagnostic,
    details: {
      errorId: diagnostic.errorId,
      category: diagnostic.category,
      ...(input.model ? { model: input.model.slice(0, 160) } : {}),
      ...(input.provider ? { provider: input.provider.slice(0, 160) } : {}),
      ...(input.agentName ? { role: input.agentName.slice(0, 160) } : {}),
    },
  });

  return diagnostic;
}
