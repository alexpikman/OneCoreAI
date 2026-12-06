import { useCallback, useEffect, useMemo, useState, type FC } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  ListChecks,
  MessageSquare,
  Network,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type {
  ErrorRecordStatus,
  ErrorRegistryEntry,
  ErrorRegistryOverviewResponse,
  ErrorRegistrySectionId,
  ErrorRemediationSystemSettings,
  ErrorRemediationTask,
  ErrorRemediationTaskStatus,
  ErrorResolutionPlanStep,
} from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

const SECTION_TABS: Array<{ id: ErrorRegistrySectionId; label: string }> = [
  { id: 'errors', label: 'Список ошибок' },
  { id: 'tasks', label: 'Рекомендации и задачи' },
];

const ERROR_STATUS_LABELS: Record<ErrorRecordStatus, string> = {
  open: 'Открыта',
  in_progress: 'В работе',
  resolved: 'Решена',
  dismissed: 'Отклонена',
};

const ERROR_STATUS_CLASSES: Record<ErrorRecordStatus, string> = {
  open: 'text-rose-600 dark:text-rose-400',
  in_progress: 'text-amber-600 dark:text-amber-400',
  resolved: 'text-emerald-600 dark:text-emerald-400',
  dismissed: 'text-zinc-500 dark:text-zinc-400',
};

const TASK_STATUS_LABELS: Record<ErrorRemediationTaskStatus, string> = {
  pending: 'Ожидает',
  planned: 'План готов',
  in_progress: 'В работе',
  completed: 'Выполнена',
  failed: 'Ошибка',
  cancelled: 'Отменена',
};

const TASK_STATUS_CLASSES: Record<ErrorRemediationTaskStatus, string> = {
  pending: 'text-zinc-600 dark:text-zinc-400',
  planned: 'text-blue-600 dark:text-blue-400',
  in_progress: 'text-amber-600 dark:text-amber-400',
  completed: 'text-emerald-600 dark:text-emerald-400',
  failed: 'text-rose-600 dark:text-rose-400',
  cancelled: 'text-zinc-500 dark:text-zinc-400',
};

const STEP_STATUS_LABELS: Record<ErrorResolutionPlanStep['status'], string> = {
  pending: 'Ожидает',
  in_progress: 'В работе',
  completed: 'Выполнен',
  skipped: 'Пропущен',
};

function formatTimecode(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso || '—';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatRecordPairs(record: Record<string, string | number | boolean | null> | undefined): string {
  if (!record) return 'Не определено';
  const entries = Object.entries(record).filter(([, value]) => value !== undefined && value !== null && value !== '');
  if (entries.length === 0) return 'Не определено';
  return entries.map(([key, value]) => `${key}: ${String(value)}`).join('; ');
}

function formatActivityCount(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word = mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
  return String(count) + ' ' + word;
}

function encodeModelChoice(providerId: string, modelName: string): string {
  return JSON.stringify([providerId, modelName]);
}

function decodeModelChoice(raw: string): { providerId: string | null; modelName: string | null } {
  if (!raw) return { providerId: null, modelName: null };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      Array.isArray(parsed) &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
    ) {
      return {
        providerId: parsed[0].trim() || null,
        modelName: parsed[1].trim() || null,
      };
    }
  } catch {
    // Ignore malformed value
  }
  return { providerId: null, modelName: null };
}

interface ExecutorModelGroup {
  groupId: string;
  groupLabel: string;
  options: Array<{
    value: string;
    providerId: string;
    modelName: string;
    label: string;
  }>;
}

export const ErrorRegistryPage: FC = () => {
  const {
    uiStyle,
    errorRegistrySection,
    setErrorRegistrySection,
    errorRegistryTaskFilterErrorId,
    setErrorRegistryTaskFilterErrorId,
    openErrorTasksForError,
    setActiveNavSubItemId,
    freeProviders,
    localModels,
    subagentConfig,
    activeProviderId,
    sessions,
    setActiveSession,
    setActiveTab,
    startErrorRemediationChat,
  } = useOneCoreStore();

  const tokens = getPageUiTokens(uiStyle);
  const cardClass = cn('border', tokens.cardBg, tokens.cardBorder, tokens.cardRadius);

  const [overview, setOverview] = useState<ErrorRegistryOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [errorQuery, setErrorQuery] = useState('');
  const [errorStatusFilter, setErrorStatusFilter] = useState<'all' | ErrorRecordStatus>('all');
  const [errorProjectFilter, setErrorProjectFilter] = useState('all');
  const [focusedErrorId, setFocusedErrorId] = useState<string | null>(null);

  const [taskQuery, setTaskQuery] = useState('');
  const [taskStatusFilter, setTaskStatusFilter] = useState<'all' | ErrorRemediationTaskStatus>('all');
  const [taskSubagentFilter, setTaskSubagentFilter] = useState('all');

  const [managementOpen, setManagementOpen] = useState(false);
  const [schemaOpen, setSchemaOpen] = useState(false);

  const [openErrorRecs, setOpenErrorRecs] = useState<Record<string, boolean>>({});
  const [openErrorDiag, setOpenErrorDiag] = useState<Record<string, boolean>>({});
  const [selectedSubagentByError, setSelectedSubagentByError] = useState<Record<string, string>>({});

  const [openTaskPlan, setOpenTaskPlan] = useState<Record<string, boolean>>({});
  const [openTaskSubRecs, setOpenTaskSubRecs] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/error-registry');
      const data = (await res.json()) as ErrorRegistryOverviewResponse & { error?: string };
      if (!res.ok || !data.ok) {
        setFeedback({ kind: 'error', text: data.error || 'Не удалось загрузить реестр ошибок.' });
        return;
      }
      setOverview(data);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Сетевая ошибка при загрузке реестра ошибок.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const errors = overview?.errors ?? [];
  const tasks = overview?.tasks ?? [];
  const subagents = overview?.subagents ?? [];
  const settings = overview?.settings ?? {
    autoCreateTasks: false,
    autoAssignSubagent: true,
    defaultSubagentId: 'auto',
  };
  const stats = overview?.stats ?? {
    totalErrors: 0,
    openErrors: 0,
    inProgressErrors: 0,
    resolvedErrors: 0,
    totalTasks: 0,
    completedTasks: 0,
    activeTasks: 0,
  };
  const bindings = overview?.bindings ?? {
    schemaVersion: 1 as const,
    errorToTasks: {},
    taskToSubagent: {},
  };

  const tasksByErrorMap = useMemo(() => {
    const map = new Map<string, ErrorRemediationTask[]>();
    for (const task of tasks) {
      const arr = map.get(task.errorId) ?? [];
      arr.push(task);
      map.set(task.errorId, arr);
    }
    return map;
  }, [tasks]);

  const projectOptions = useMemo(() => {
    const names = new Set<string>();
    for (const entry of errors) {
      names.add(entry.projectName);
    }
    return Array.from(names);
  }, [errors]);

  const executorModelGroups = useMemo<ExecutorModelGroup[]>(() => {
    const groups: ExecutorModelGroup[] = [];
    const seenValues = new Set<string>();

    const readyLocalModels = localModels.filter((m) => m.status === 'ready');
    if (readyLocalModels.length > 0) {
      const llamaProviderId =
        freeProviders.find((p) => p.kind === 'llama-cpp')?.id ?? 'prov-llama-cpp';
      const opts = readyLocalModels
        .filter((m) => Boolean(m.filename?.trim()))
        .map((m) => {
          const value = encodeModelChoice(llamaProviderId, m.filename);
          seenValues.add(value);
          return {
            value,
            providerId: llamaProviderId,
            modelName: m.filename,
            label: m.name && m.name !== m.filename ? `${m.name} (${m.filename})` : m.filename,
          };
        });
      if (opts.length > 0) {
        groups.push({
          groupId: 'local-gguf',
          groupLabel: 'Локальный LlamaServer (GGUF)',
          options: opts,
        });
      }
    }

    const collectProviders = [
      ...freeProviders,
      ...(subagentConfig.providers ?? []),
      ...Object.values(subagentConfig.providerProfilesByRole ?? {}).flatMap((profile) => profile.providers ?? []),
    ];

    const byProvider = new Map<
      string,
      { name: string; kind: string; requiresKey: boolean; hasKey: boolean; models: Set<string> }
    >();

    for (const p of collectProviders) {
      if (!p || p.enabled === false || p.kind === 'llama-cpp') continue;
      let entry = byProvider.get(p.id);
      if (!entry) {
        entry = {
          name: p.name,
          kind: p.kind,
          requiresKey: p.requiresKey,
          hasKey: Boolean(p.secretConfigured || p.apiKey?.trim()),
          models: new Set<string>(),
        };
        byProvider.set(p.id, entry);
      } else if (p.secretConfigured || p.apiKey?.trim()) {
        entry.hasKey = true;
      }
      if (p.selectedModel?.trim()) entry.models.add(p.selectedModel.trim());
      for (const m of p.availableModels ?? []) {
        if (typeof m === 'string' && m.trim()) entry.models.add(m.trim());
      }
    }

    for (const [providerId, info] of byProvider.entries()) {
      if (info.models.size === 0) continue;
      const opts: ExecutorModelGroup['options'] = [];
      for (const modelName of info.models) {
        const value = encodeModelChoice(providerId, modelName);
        if (seenValues.has(value)) continue;
        seenValues.add(value);
        opts.push({
          value,
          providerId,
          modelName,
          label: `${modelName} · ${info.name}`,
        });
      }
      if (opts.length > 0) {
        const keyHint = info.requiresKey && !info.hasKey ? ' (нет ключа)' : '';
        groups.push({
          groupId: providerId,
          groupLabel: `${info.name}${keyHint}`,
          options: opts,
        });
      }
    }

    return groups;
  }, [freeProviders, localModels, subagentConfig]);

  const executorModelFlat = useMemo(
    () => executorModelGroups.flatMap((group) => group.options),
    [executorModelGroups],
  );

  const visibleErrors = useMemo(() => {
    const q = errorQuery.trim().toLowerCase();
    return errors.filter((entry) => {
      if (focusedErrorId && entry.errorId !== focusedErrorId) return false;
      if (errorStatusFilter !== 'all' && entry.status !== errorStatusFilter) return false;
      if (errorProjectFilter !== 'all' && entry.projectName !== errorProjectFilter) return false;
      if (!q) return true;
      const haystack = [
        entry.errorId,
        entry.projectName,
        entry.agentName,
        entry.title,
        entry.description,
        entry.diagnostic.category,
        entry.diagnostic.component,
        entry.diagnostic.model ?? '',
        entry.diagnostic.provider ?? '',
        entry.diagnostic.correlationId ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [errors, focusedErrorId, errorStatusFilter, errorProjectFilter, errorQuery]);

  const visibleTasks = useMemo(() => {
    const q = taskQuery.trim().toLowerCase();
    return tasks.filter((task) => {
      if (errorRegistryTaskFilterErrorId && task.errorId !== errorRegistryTaskFilterErrorId) return false;
      if (taskStatusFilter !== 'all' && task.status !== taskStatusFilter) return false;
      if (taskSubagentFilter !== 'all' && task.assignedSubagentId !== taskSubagentFilter) return false;
      if (!q) return true;
      const haystack = [
        task.title,
        task.recommendationText,
        task.projectName,
        task.agentName,
        task.assignedSubagentName,
        task.errorSummary,
        task.errorId,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [tasks, errorRegistryTaskFilterErrorId, taskStatusFilter, taskSubagentFilter, taskQuery]);

  const handleCopyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId((cur) => (cur === key ? null : cur)), 1500);
    } catch {
      setFeedback({ kind: 'error', text: 'Не удалось скопировать значение в буфер обмена.' });
    }
  };

  const handleSelectTab = (section: ErrorRegistrySectionId) => {
    setErrorRegistrySection(section);
    setActiveNavSubItemId(section === 'errors' ? 'sub-error-list' : 'sub-error-tasks');
    if (section === 'errors') {
      setErrorRegistryTaskFilterErrorId(null);
    }
  };

  const handleCreateTask = async (
    entry: ErrorRegistryEntry,
    recommendationIndex?: number,
    recommendationText?: string,
  ) => {
    const key = recommendationText ? `create:${entry.errorId}:${recommendationIndex}` : `create-all:${entry.errorId}`;
    setBusyAction(key);
    setFeedback(null);
    try {
      const subagentId = selectedSubagentByError[entry.errorId] ?? settings.defaultSubagentId;
      const res = await apiFetch('/api/error-registry/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          errorId: entry.errorId,
          ...(recommendationIndex !== undefined ? { recommendationIndices: [recommendationIndex] } : {}),
          ...(recommendationText ? { recommendationText } : {}),
          subagentId,
          generateInitialPlan: true,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        created?: ErrorRemediationTask[];
        overview?: ErrorRegistryOverviewResponse;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.overview) {
        setFeedback({ kind: 'error', text: data.error || 'Не удалось создать задачу по рекомендации.' });
        return;
      }
      setOverview(data.overview);
      setFeedback({
        kind: 'success',
        text: `Создано задач: ${data.created?.length ?? 1}. Назначен субагент и сформирован план решения.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка создания задачи по рекомендации.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateErrorStatus = async (errorId: string, status: ErrorRecordStatus) => {
    setBusyAction(`err-status:${errorId}`);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/error-registry/errors/${encodeURIComponent(errorId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = (await res.json()) as { ok?: boolean; overview?: ErrorRegistryOverviewResponse; error?: string };
      if (!res.ok || !data.ok || !data.overview) {
        setFeedback({ kind: 'error', text: data.error || 'Не удалось обновить статус ошибки.' });
        return;
      }
      setOverview(data.overview);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка обновления статуса ошибки.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateTask = async (
    taskId: string,
    patch: {
      status?: ErrorRemediationTaskStatus;
      assignedSubagentId?: string;
      providerId?: string | null;
      modelName?: string | null;
      executionSessionId?: string | null;
      resolutionPlan?: ErrorResolutionPlanStep[];
    },
  ) => {
    setBusyAction(`task-patch:${taskId}`);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/error-registry/tasks/${encodeURIComponent(taskId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as { ok?: boolean; overview?: ErrorRegistryOverviewResponse; error?: string };
      if (!res.ok || !data.ok || !data.overview) {
        setFeedback({ kind: 'error', text: data.error || 'Не удалось обновить задачу.' });
        return;
      }
      setOverview(data.overview);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка обновления задачи.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunSubagent = async (task: ErrorRemediationTask, useLiveLlm: boolean) => {
    setBusyAction(`task-run:${task.id}:${useLiveLlm ? 'ai' : 'plan'}`);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/error-registry/tasks/${encodeURIComponent(task.id)}/run-subagent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subagentId: task.assignedSubagentId,
          ...(task.providerId ? { providerId: task.providerId } : {}),
          ...(task.modelName ? { modelName: task.modelName } : {}),
          useLiveLlm,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; task?: ErrorRemediationTask; overview?: ErrorRegistryOverviewResponse; error?: string };
      if (!res.ok || !data.ok || !data.overview) {
        setFeedback({ kind: 'error', text: data.error || 'Не удалось выполнить анализ субагентом.' });
        return;
      }
      setOverview(data.overview);
      setOpenTaskPlan((prev) => ({ ...prev, [task.id]: true }));
      setOpenTaskSubRecs((prev) => ({ ...prev, [task.id]: true }));
      setFeedback({
        kind: 'success',
        text: data.task?.usedLiveLlm
          ? `Субагент «${data.task.assignedSubagentName}» обновил план с помощью ИИ-модели.`
          : `Субагент «${data.task?.assignedSubagentName ?? task.assignedSubagentName}» сформировал план и рекомендации.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка запуска субагента.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartExecution = async (task: ErrorRemediationTask) => {
    setBusyAction(`task-start:${task.id}`);
    setFeedback(null);
    try {
      const subagent = subagents.find((s) => s.id === task.assignedSubagentId);
      const errorEntry = errors.find((e) => e.errorId === task.errorId) ?? null;
      const launched = await startErrorRemediationChat({
        task,
        subagent,
        errorEntry,
        providerId: task.providerId ?? null,
        modelName: task.modelName ?? null,
      });
      if (!launched.ok || !launched.sessionId) {
        setFeedback({
          kind: 'error',
          text: launched.error || 'Не удалось создать чат и запустить агента для устранения ошибки.',
        });
        return;
      }

      const res = await apiFetch(`/api/error-registry/tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'in_progress',
          providerId: task.providerId ?? null,
          modelName: task.modelName ?? null,
          executionSessionId: launched.sessionId,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        overview?: ErrorRegistryOverviewResponse;
      };
      if (res.ok && data.ok && data.overview) {
        setOverview(data.overview);
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка запуска устранения в чате.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteTask = async (taskId: string) => {
    setBusyAction(`task-del:${taskId}`);
    setFeedback(null);
    try {
      const res = await apiFetch(`/api/error-registry/tasks/${encodeURIComponent(taskId)}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as { ok?: boolean; overview?: ErrorRegistryOverviewResponse; error?: string };
      if (!res.ok || !data.ok || !data.overview) {
        setFeedback({ kind: 'error', text: data.error || 'Не удалось удалить задачу.' });
        return;
      }
      setOverview(data.overview);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка удаления задачи.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleManageSystem = async (
    action: 'auto-assign-open' | 'sync-statuses' | 'update-settings',
    nextSettings?: Partial<ErrorRemediationSystemSettings>,
  ) => {
    setBusyAction(`manage:${action}`);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/error-registry/manage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          ...(nextSettings ? { settings: nextSettings } : {}),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        createdCount?: number;
        overview?: ErrorRegistryOverviewResponse;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.overview) {
        setFeedback({ kind: 'error', text: data.error || 'Не удалось выполнить операцию управления системой.' });
        return;
      }
      setOverview(data.overview);
      if (action === 'auto-assign-open') {
        setFeedback({
          kind: 'success',
          text:
            (data.createdCount ?? 0) > 0
              ? `Назначено задач для открытых ошибок: ${data.createdCount}.`
              : 'Все открытые ошибки уже имеют поставленные задачи.',
        });
      } else if (action === 'sync-statuses') {
        setFeedback({ kind: 'success', text: 'Статусы ошибок и связанных задач синхронизированы.' });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка управления системой устранения ошибок.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleTogglePlanStep = async (task: ErrorRemediationTask, stepId: string) => {
    const nextPlan = task.resolutionPlan.map((step) => {
      if (step.id !== stepId) return step;
      const nextStatus: ErrorResolutionPlanStep['status'] =
        step.status === 'completed' ? 'pending' : 'completed';
      return { ...step, status: nextStatus };
    });
    const allCompleted = nextPlan.length > 0 && nextPlan.every((s) => s.status === 'completed');
    const nextTaskStatus: ErrorRemediationTaskStatus = allCompleted
      ? 'completed'
      : task.status === 'completed'
        ? 'in_progress'
        : task.status;
    await handleUpdateTask(task.id, {
      resolutionPlan: nextPlan,
      status: nextTaskStatus,
    });
  };

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'toggle-system-manage',
            label: 'Управление системой',
            icon: <Settings2 className="h-3.5 w-3.5" />,
            variant: 'secondary',
            onClick: () => setManagementOpen((v) => !v),
          },
          {
            id: 'refresh-error-registry',
            label: 'Обновить',
            icon: <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />,
            variant: 'secondary',
            disabled: loading,
            onClick: () => void loadOverview(),
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <AlertTriangle className="h-5 w-5 text-amber-500" />
          <h1 className="text-xl font-semibold">Реестр ошибок</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Разделы реестра ошибок"
            items={SECTION_TABS}
            selectedId={errorRegistrySection}
            onSelect={(id) => handleSelectTab(id as ErrorRegistrySectionId)}
            rightSlot={
              <div className="flex items-center gap-4 text-[11px] text-zinc-500 dark:text-zinc-400">
                <span className="tabular-nums whitespace-nowrap">
                  Ошибок: <strong className="font-semibold text-zinc-900 dark:text-zinc-100">{stats.totalErrors}</strong>
                </span>
                <span className="tabular-nums whitespace-nowrap">
                  Открыто: <strong className="font-semibold text-rose-600 dark:text-rose-400">{stats.openErrors}</strong>
                </span>
                <span className="tabular-nums whitespace-nowrap">
                  Задач: <strong className="font-semibold text-zinc-900 dark:text-zinc-100">{stats.totalTasks}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setSchemaOpen((v) => !v)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
                    schemaOpen
                      ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                      : 'border-zinc-200 text-zinc-600 hover:border-zinc-300 dark:border-zinc-800 dark:text-zinc-300',
                  )}
                >
                  <Network className="h-3 w-3" />
                  <span>Схема связей</span>
                </button>
              </div>
            }
          />

          <div className="min-h-0 flex-1 overflow-y-auto py-4 space-y-4">
            {feedback && (
              <div
                role="status"
                className={cn(
                  'flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs',
                  feedback.kind === 'success'
                    ? 'border-emerald-200 bg-emerald-50/80 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300'
                    : 'border-rose-200 bg-rose-50/80 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300',
                )}
              >
                <span>{feedback.text}</span>
                <button
                  type="button"
                  onClick={() => setFeedback(null)}
                  className="text-[11px] underline opacity-75 hover:opacity-100"
                >
                  Скрыть
                </button>
              </div>
            )}

            {managementOpen && (
              <section className={cn(cardClass, 'p-4 space-y-3')}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200/80 pb-2.5 dark:border-zinc-800">
                  <div>
                    <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      Управление системой устранения ошибок
                    </h2>
                    <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                      Всего ошибок: {stats.totalErrors} · Открыто: {stats.openErrors} · В работе: {stats.inProgressErrors} · Решено: {stats.resolvedErrors} · Активных задач: {stats.activeTasks} · Выполнено: {stats.completedTasks}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleManageSystem('auto-assign-open')}
                      className={cn(
                        'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium disabled:opacity-50',
                        tokens.accentButton,
                      )}
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>Назначить задачи открытым ошибкам</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleManageSystem('sync-statuses')}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-900"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      <span>Синхронизировать статусы</span>
                    </button>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-3">
                  <label className="flex items-start gap-2.5 rounded-lg border border-zinc-200/80 p-3 text-xs dark:border-zinc-800">
                    <input
                      type="checkbox"
                      checked={settings.autoCreateTasks}
                      onChange={(e) =>
                        void handleManageSystem('update-settings', { autoCreateTasks: e.target.checked })
                      }
                      className="mt-0.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span>
                      <span className="block font-medium text-zinc-900 dark:text-zinc-100">
                        Автопостановка задач по открытым ошибкам
                      </span>
                      <span className="mt-0.5 block text-[11px] text-zinc-500 dark:text-zinc-400">
                        Автоматически создавать задачи устранения для новых ошибок без задач.
                      </span>
                    </span>
                  </label>

                  <label className="flex items-start gap-2.5 rounded-lg border border-zinc-200/80 p-3 text-xs dark:border-zinc-800">
                    <input
                      type="checkbox"
                      checked={settings.autoAssignSubagent}
                      onChange={(e) =>
                        void handleManageSystem('update-settings', { autoAssignSubagent: e.target.checked })
                      }
                      className="mt-0.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span>
                      <span className="block font-medium text-zinc-900 dark:text-zinc-100">
                        Автовыбор профильного субагента
                      </span>
                      <span className="mt-0.5 block text-[11px] text-zinc-500 dark:text-zinc-400">
                        Подбирать субагента по категории ошибки (аналитик, разработчик, исследователь, архитектор).
                      </span>
                    </span>
                  </label>

                  <div className="rounded-lg border border-zinc-200/80 p-3 text-xs dark:border-zinc-800">
                    <label
                      htmlFor="default-error-subagent"
                      className="block font-medium text-zinc-900 dark:text-zinc-100"
                    >
                      Субагент по умолчанию
                    </label>
                    <select
                      id="default-error-subagent"
                      value={settings.defaultSubagentId}
                      onChange={(e) =>
                        void handleManageSystem('update-settings', { defaultSubagentId: e.target.value })
                      }
                      className={cn(
                        'mt-1.5 h-8 w-full border border-zinc-200 bg-white px-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950',
                        tokens.inputRadius,
                      )}
                    >
                      <option value="auto">Автоматический подбор по типу ошибки</option>
                      {subagents.map((sa) => (
                        <option key={sa.id} value={sa.id}>
                          {sa.name} ({sa.kind === 'custom' ? 'пользовательский' : 'встроенный'})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </section>
            )}

            {schemaOpen && (
              <section className={cn(cardClass, 'p-4 space-y-3')}>
                <div className="flex items-center justify-between gap-2 border-b border-zinc-200/80 pb-2 dark:border-zinc-800">
                  <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Схема привязки: Ошибки ↔ Задачи устранения ↔ Субагенты (schemaVersion {bindings.schemaVersion})
                  </div>
                  <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                    Ошибок со связями: {Object.keys(bindings.errorToTasks).length} · Назначений субагентам: {Object.keys(bindings.taskToSubagent).length}
                  </span>
                </div>
                <div className="grid gap-3 md:grid-cols-3 text-xs">
                  <div className="rounded-lg border border-zinc-200/70 p-3 dark:border-zinc-800">
                    <div className="font-semibold text-zinc-800 dark:text-zinc-200">1. Источник ошибок (ErrorRegistryEntry)</div>
                    <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                      errorId · correlationId · projectId · agentName · recommendations[] · diagnostic
                    </div>
                  </div>
                  <div className="rounded-lg border border-zinc-200/70 p-3 dark:border-zinc-800">
                    <div className="font-semibold text-zinc-800 dark:text-zinc-200">2. Задачи устранения (errorToTasks)</div>
                    <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                      taskId ↔ errorId · recommendationText · resolutionPlan[] · status
                    </div>
                  </div>
                  <div className="rounded-lg border border-zinc-200/70 p-3 dark:border-zinc-800">
                    <div className="font-semibold text-zinc-800 dark:text-zinc-200">3. Субагенты (taskToSubagent)</div>
                    <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                      assignedSubagentId ({subagents.length} доступно) · subagentRecommendations[]
                    </div>
                  </div>
                </div>
              </section>
            )}

            {errorRegistrySection === 'errors' && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[220px] flex-1">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
                    <input
                      value={errorQuery}
                      onChange={(e) => setErrorQuery(e.target.value)}
                      placeholder="Поиск по ошибке, проекту, агенту, ID ошибки или Correlation ID…"
                      className={cn(
                        'h-9 w-full border border-zinc-200 bg-white pl-8 pr-3 text-xs dark:border-zinc-800 dark:bg-zinc-950',
                        tokens.inputRadius,
                      )}
                    />
                  </div>
                  <select
                    value={errorStatusFilter}
                    onChange={(e) => setErrorStatusFilter(e.target.value as 'all' | ErrorRecordStatus)}
                    aria-label="Фильтр по статусу ошибки"
                    className={cn(
                      'h-9 border border-zinc-200 bg-white px-3 text-xs dark:border-zinc-800 dark:bg-zinc-950',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все статусы</option>
                    <option value="open">Открыта</option>
                    <option value="in_progress">В работе</option>
                    <option value="resolved">Решена</option>
                    <option value="dismissed">Отклонена</option>
                  </select>
                  <select
                    value={errorProjectFilter}
                    onChange={(e) => setErrorProjectFilter(e.target.value)}
                    aria-label="Фильтр по проекту"
                    className={cn(
                      'h-9 border border-zinc-200 bg-white px-3 text-xs dark:border-zinc-800 dark:bg-zinc-950',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все проекты</option>
                    {projectOptions.map((projectName) => (
                      <option key={projectName} value={projectName}>
                        {projectName}
                      </option>
                    ))}
                  </select>
                  {focusedErrorId && (
                    <button
                      type="button"
                      onClick={() => setFocusedErrorId(null)}
                      className="h-9 rounded-lg border border-blue-500/40 bg-blue-50 px-3 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/30 dark:text-blue-300"
                    >
                      Показать все ошибки
                    </button>
                  )}
                </div>

                {loading && errors.length === 0 ? (
                  <div className={cn(cardClass, 'p-8 text-center text-xs text-zinc-500')}>
                    Загрузка списка ошибок…
                  </div>
                ) : visibleErrors.length === 0 ? (
                  <div className={cn(cardClass, 'p-8 text-center text-xs text-zinc-500')}>
                    Ошибок, соответствующих текущим фильтрам, пока не зафиксировано.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleErrors.map((entry) => {
                      const recsOpen = Boolean(openErrorRecs[entry.errorId]);
                      const diagOpen = Boolean(openErrorDiag[entry.errorId]);
                      const linkedTasks = tasksByErrorMap.get(entry.errorId) ?? [];
                      const selectedSubagentId = selectedSubagentByError[entry.errorId] ?? settings.defaultSubagentId;

                      const componentStage =
                        [entry.diagnostic.component, entry.diagnostic.executionStage].filter(Boolean).join(' / ') ||
                        'Не определено';
                      const modelProvider =
                        [entry.diagnostic.model, entry.diagnostic.provider].filter(Boolean).join(' / ') ||
                        'Не определено';
                      const limitsValue = formatRecordPairs(entry.diagnostic.configuredLimits);
                      const actualValue = formatRecordPairs(entry.diagnostic.actualValues);
                      const expectedValue = formatRecordPairs(entry.diagnostic.expectedValues);

                      return (
                        <article
                          key={entry.errorId}
                          className={cn(cardClass, 'overflow-hidden')}
                        >
                          <div className="p-4 space-y-3">
                            {/* Тайм код / Проект / Агент */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                                <span className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                                  {formatTimecode(entry.timestamp)}
                                </span>
                                <span aria-hidden="true">/</span>
                                <span className="font-medium text-zinc-800 dark:text-zinc-200">
                                  {entry.projectName}
                                </span>
                                <span aria-hidden="true">/</span>
                                <span className="font-medium text-zinc-800 dark:text-zinc-200">
                                  {entry.agentName}
                                </span>
                                <span aria-hidden="true">/</span>
                                <span className="font-medium text-blue-600 dark:text-blue-400">
                                  {formatActivityCount(entry.occurrenceCount, 'обнаружение', 'обнаружения', 'обнаружений')}
                                </span>
                              </div>

                              <div className="flex items-center gap-2">
                                <span className={cn('text-xs font-semibold', ERROR_STATUS_CLASSES[entry.status])}>
                                  {ERROR_STATUS_LABELS[entry.status]}
                                </span>
                                <select
                                  value={entry.status}
                                  disabled={busyAction === `err-status:${entry.errorId}`}
                                  onChange={(e) =>
                                    void handleUpdateErrorStatus(entry.errorId, e.target.value as ErrorRecordStatus)
                                  }
                                  aria-label={`Статус ошибки ${entry.errorId}`}
                                  className="h-7 rounded-md border border-zinc-200 bg-white px-2 text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
                                >
                                  <option value="open">Открыта</option>
                                  <option value="in_progress">В работе</option>
                                  <option value="resolved">Решена</option>
                                  <option value="dismissed">Отклонена</option>
                                </select>
                              </div>
                            </div>

                            {entry.occurrenceCount > 1 && (
                              <details className="rounded-lg border border-zinc-200/80 dark:border-zinc-800">
                                <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-900/50">
                                  История обнаружений ({entry.occurrenceCount})
                                  <span className="ml-2 font-normal text-zinc-500">
                                    {formatTimecode(entry.firstOccurrenceAt)} – {formatTimecode(entry.lastOccurrenceAt)}
                                  </span>
                                </summary>
                                <div className="space-y-1 border-t border-zinc-200/80 px-3 py-2 dark:border-zinc-800">
                                  {entry.occurrences.map((occurrence, index) => (
                                    <div key={occurrence.journalEventId} className="flex items-center justify-between gap-3 text-[11px]">
                                      <span className="text-zinc-500">Обнаружение #{index + 1}</span>
                                      <span className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                                        {formatTimecode(occurrence.timestamp)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </details>
                            )}

                            {/* Описание ошибки */}
                            <div className="space-y-1">
                              <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {entry.diagnostic.category.replace(/_/g, ' ')} · {entry.diagnostic.userMessage}
                              </div>
                              {entry.diagnostic.rootCause && (
                                <div className="text-xs text-zinc-600 dark:text-zinc-300">
                                  {entry.diagnostic.rootCause}
                                </div>
                              )}
                              {entry.diagnostic.technicalMessage &&
                                entry.diagnostic.technicalMessage !== entry.diagnostic.userMessage && (
                                  <div className="break-words font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                                    {entry.diagnostic.technicalMessage}
                                  </div>
                                )}
                            </div>

                            {/* Рекомендации для устранения (количество и выпадающий список) */}
                            <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800">
                              <button
                                type="button"
                                aria-expanded={recsOpen}
                                onClick={() =>
                                  setOpenErrorRecs((prev) => ({ ...prev, [entry.errorId]: !recsOpen }))
                                }
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:text-zinc-200 dark:hover:bg-zinc-900/50"
                              >
                                <span className="inline-flex items-center gap-2">
                                  {recsOpen ? (
                                    <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                                  )}
                                  <span>Рекомендации для устранения</span>
                                  <span className="font-mono tabular-nums text-zinc-500">
                                    ({entry.recommendations.length})
                                  </span>
                                </span>
                                <span className="text-[11px] text-zinc-400">
                                  {recsOpen ? 'Скрыть' : 'Раскрыть'}
                                </span>
                              </button>

                              {recsOpen && (
                                <div className="border-t border-zinc-200/80 p-3 space-y-2.5 dark:border-zinc-800">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <span className="text-[11px] text-zinc-500">Субагент для задач:</span>
                                      <select
                                        value={selectedSubagentId}
                                        onChange={(e) =>
                                          setSelectedSubagentByError((prev) => ({
                                            ...prev,
                                            [entry.errorId]: e.target.value,
                                          }))
                                        }
                                        className="h-7 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-800 dark:bg-zinc-950"
                                      >
                                        <option value="auto">Автоподбор субагента</option>
                                        {subagents.map((sa) => (
                                          <option key={sa.id} value={sa.id}>
                                            {sa.name}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                    <button
                                      type="button"
                                      disabled={busyAction !== null}
                                      onClick={() => void handleCreateTask(entry)}
                                      className="inline-flex h-7 items-center gap-1 rounded-md border border-blue-500/40 bg-blue-50 px-2.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:bg-blue-950/30 dark:text-blue-300"
                                    >
                                      <Plus className="h-3 w-3" />
                                      <span>Поставить задачи по всем ({entry.recommendations.length})</span>
                                    </button>
                                  </div>

                                  <ol className="space-y-2">
                                    {entry.recommendations.map((rec, idx) => {
                                      const existingTask = linkedTasks.find(
                                        (t) => t.recommendationText.trim() === rec.trim() && t.status !== 'cancelled',
                                      );
                                      return (
                                        <li
                                          key={`${entry.errorId}-rec-${idx}`}
                                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200/70 bg-zinc-50/70 px-2.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/40"
                                        >
                                          <span className="min-w-0 flex-1 text-zinc-800 dark:text-zinc-200">
                                            <span className="mr-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                                              {idx + 1}.
                                            </span>
                                            {rec}
                                          </span>
                                          {existingTask ? (
                                            <button
                                              type="button"
                                              onClick={() => openErrorTasksForError(entry.errorId)}
                                              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-50 px-2 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-300"
                                            >
                                              <span>Задача: {TASK_STATUS_LABELS[existingTask.status]}</span>
                                              <ArrowRight className="h-3 w-3" />
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              disabled={busyAction !== null}
                                              onClick={() => void handleCreateTask(entry, idx, rec)}
                                              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-700 hover:border-blue-500 hover:text-blue-600 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                                            >
                                              <Plus className="h-3 w-3" />
                                              <span>Поставить задачу</span>
                                            </button>
                                          )}
                                        </li>
                                      );
                                    })}
                                  </ol>
                                </div>
                              )}
                            </div>

                            {/* Подробности диагностики (выпадающий список) */}
                            <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800">
                              <button
                                type="button"
                                aria-expanded={diagOpen}
                                onClick={() =>
                                  setOpenErrorDiag((prev) => ({ ...prev, [entry.errorId]: !diagOpen }))
                                }
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:text-zinc-200 dark:hover:bg-zinc-900/50"
                              >
                                <span className="inline-flex items-center gap-2">
                                  {diagOpen ? (
                                    <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                                  )}
                                  <span>Подробности диагностики</span>
                                </span>
                                <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                                  {entry.errorId.slice(0, 8)}…
                                </span>
                              </button>

                              {diagOpen && (
                                <dl className="grid gap-x-4 gap-y-2 border-t border-zinc-200/80 p-3 text-xs sm:grid-cols-2 dark:border-zinc-800">
                                  <div>
                                    <dt className="text-[11px] text-zinc-500">Компонент / этап</dt>
                                    <dd className="mt-0.5 font-medium text-zinc-900 dark:text-zinc-100">
                                      {componentStage}
                                    </dd>
                                  </div>
                                  <div>
                                    <dt className="text-[11px] text-zinc-500">Модель / провайдер</dt>
                                    <dd className="mt-0.5 font-medium text-zinc-900 dark:text-zinc-100 break-all">
                                      {modelProvider}
                                    </dd>
                                  </div>
                                  <div>
                                    <dt className="text-[11px] text-zinc-500">Лимиты</dt>
                                    <dd className="mt-0.5 font-mono text-[11px] text-zinc-800 dark:text-zinc-200 tabular-nums">
                                      {limitsValue}
                                    </dd>
                                  </div>
                                  <div>
                                    <dt className="text-[11px] text-zinc-500">Фактические значения</dt>
                                    <dd className="mt-0.5 font-mono text-[11px] text-zinc-800 dark:text-zinc-200 tabular-nums">
                                      {actualValue}
                                    </dd>
                                  </div>
                                  <div>
                                    <dt className="text-[11px] text-zinc-500">Ожидалось</dt>
                                    <dd className="mt-0.5 font-mono text-[11px] text-zinc-800 dark:text-zinc-200 tabular-nums">
                                      {expectedValue}
                                    </dd>
                                  </div>
                                  <div>
                                    <dt className="text-[11px] text-zinc-500">ID ошибки</dt>
                                    <dd className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-zinc-800 dark:text-zinc-200 tabular-nums break-all">
                                      <span>{entry.errorId}</span>
                                      <button
                                        type="button"
                                        onClick={() => void handleCopyText(`eid:${entry.errorId}`, entry.errorId)}
                                        title="Копировать ID ошибки"
                                        className="shrink-0 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                                      >
                                        {copiedId === `eid:${entry.errorId}` ? (
                                          <Check className="h-3 w-3 text-emerald-500" />
                                        ) : (
                                          <Copy className="h-3 w-3" />
                                        )}
                                      </button>
                                    </dd>
                                  </div>
                                  <div className="sm:col-span-2">
                                    <dt className="text-[11px] text-zinc-500">Correlation ID</dt>
                                    <dd className="mt-0.5 font-mono text-[11px] text-zinc-800 dark:text-zinc-200 tabular-nums break-all">
                                      {entry.diagnostic.correlationId || 'Не задан'}
                                    </dd>
                                  </div>
                                </dl>
                              )}
                            </div>
                          </div>

                          {/* Нижняя полоса карточки: Поставленные задачи / статус задачи */}
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/80 bg-zinc-50/70 px-4 py-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
                            <div className="flex flex-wrap items-center gap-2">
                              {entry.linkedTasksSummary.total > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => openErrorTasksForError(entry.errorId)}
                                  className="inline-flex items-center gap-1.5 font-medium text-blue-600 hover:underline dark:text-blue-400"
                                >
                                  <span>Поставленные задачи ({entry.linkedTasksSummary.total})</span>
                                  <ArrowRight className="h-3.5 w-3.5" />
                                </button>
                              ) : (
                                <span className="text-zinc-500 dark:text-zinc-400">
                                  Поставленные задачи (0)
                                </span>
                              )}
                              <span className="text-zinc-400" aria-hidden="true">/</span>
                              <span
                                className={cn(
                                  'font-medium',
                                  entry.linkedTasksSummary.dominantStatus
                                    ? TASK_STATUS_CLASSES[entry.linkedTasksSummary.dominantStatus]
                                    : 'text-zinc-500 dark:text-zinc-400',
                                )}
                              >
                                {entry.linkedTasksSummary.dominantStatus
                                  ? `${TASK_STATUS_LABELS[entry.linkedTasksSummary.dominantStatus]} (выполнено ${entry.linkedTasksSummary.completed} из ${entry.linkedTasksSummary.total})`
                                  : 'Задачи не поставлены'}
                              </span>
                            </div>

                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => void handleCreateTask(entry)}
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:border-blue-500 hover:text-blue-600 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                            >
                              <Plus className="h-3 w-3" />
                              <span>{entry.linkedTasksSummary.total > 0 ? 'Добавить недостающие задачи' : 'Поставить задачи'}</span>
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {errorRegistrySection === 'tasks' && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[220px] flex-1">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-400" />
                    <input
                      value={taskQuery}
                      onChange={(e) => setTaskQuery(e.target.value)}
                      placeholder="Поиск по задаче, рекомендации, субагенту, проекту или ошибке…"
                      className={cn(
                        'h-9 w-full border border-zinc-200 bg-white pl-8 pr-3 text-xs dark:border-zinc-800 dark:bg-zinc-950',
                        tokens.inputRadius,
                      )}
                    />
                  </div>
                  <select
                    value={taskStatusFilter}
                    onChange={(e) => setTaskStatusFilter(e.target.value as 'all' | ErrorRemediationTaskStatus)}
                    aria-label="Фильтр по статусу задачи"
                    className={cn(
                      'h-9 border border-zinc-200 bg-white px-3 text-xs dark:border-zinc-800 dark:bg-zinc-950',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все статусы задач</option>
                    <option value="pending">Ожидает</option>
                    <option value="planned">План готов</option>
                    <option value="in_progress">В работе</option>
                    <option value="completed">Выполнена</option>
                    <option value="failed">Ошибка</option>
                    <option value="cancelled">Отменена</option>
                  </select>
                  <select
                    value={taskSubagentFilter}
                    onChange={(e) => setTaskSubagentFilter(e.target.value)}
                    aria-label="Фильтр по субагенту"
                    className={cn(
                      'h-9 border border-zinc-200 bg-white px-3 text-xs dark:border-zinc-800 dark:bg-zinc-950',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все субагенты</option>
                    {subagents.map((sa) => (
                      <option key={sa.id} value={sa.id}>
                        {sa.name}
                      </option>
                    ))}
                  </select>
                  {errorRegistryTaskFilterErrorId && (
                    <button
                      type="button"
                      onClick={() => setErrorRegistryTaskFilterErrorId(null)}
                      className="h-9 rounded-lg border border-blue-500/40 bg-blue-50 px-3 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:bg-blue-950/30 dark:text-blue-300"
                    >
                      Сбросить фильтр ошибки ({errorRegistryTaskFilterErrorId.slice(0, 8)}…)
                    </button>
                  )}
                </div>

                {loading && tasks.length === 0 ? (
                  <div className={cn(cardClass, 'p-8 text-center text-xs text-zinc-500')}>
                    Загрузка задач устранения…
                  </div>
                ) : visibleTasks.length === 0 ? (
                  <div className={cn(cardClass, 'p-8 text-center space-y-2 text-xs text-zinc-500')}>
                    <div>Связанных задач устранения не найдено.</div>
                    <button
                      type="button"
                      onClick={() => handleSelectTab('errors')}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:border-blue-500 hover:text-blue-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
                    >
                      <span>Перейти в «Список ошибок»</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleTasks.map((task) => {
                      const planOpen = Boolean(openTaskPlan[task.id]);
                      const subRecsOpen = Boolean(openTaskSubRecs[task.id]);
                      const completedStepsCount = task.resolutionPlan.filter((s) => s.status === 'completed').length;

                      return (
                        <article key={task.id} className={cn(cardClass, 'overflow-hidden')}>
                          <div className="p-4 space-y-3">
                            {/* Наименование задачи (Рекомендация для устранения) */}
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                  {task.title}
                                </h3>
                                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                                  Ошибка: {task.errorCategory.replace(/_/g, ' ')} · {task.errorSummary}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setFocusedErrorId(task.errorId);
                                  handleSelectTab('errors');
                                }}
                                className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                              >
                                <span>К ошибке</span>
                                <ArrowRight className="h-3.5 w-3.5" />
                              </button>
                            </div>

                            {/* Тайм код / Проект / Агент */}
                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                              <span className="font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                                {formatTimecode(task.errorTimestamp || task.timestamp)}
                              </span>
                              <span aria-hidden="true">/</span>
                              <span className="font-medium text-zinc-800 dark:text-zinc-200">{task.projectName}</span>
                              <span aria-hidden="true">/</span>
                              <span className="font-medium text-zinc-800 dark:text-zinc-200">{task.agentName}</span>
                            </div>

                            {/* Субагент исполнитель и модель */}
                            {(() => {
                              const matchedExistingOption =
                                task.modelName
                                  ? executorModelFlat.find(
                                      (opt) =>
                                        opt.modelName === task.modelName &&
                                        (!task.providerId || opt.providerId === task.providerId),
                                    )
                                  : undefined;
                              const selectedModelValue = task.modelName
                                ? matchedExistingOption?.value ??
                                  encodeModelChoice(
                                    task.providerId || activeProviderId || 'prov-llama-cpp',
                                    task.modelName,
                                  )
                                : '';
                              const needsFallbackOption =
                                Boolean(task.modelName) && !matchedExistingOption;
                              const linkedChatSession = task.executionSessionId
                                ? sessions.find(
                                    (sess) => sess.id === task.executionSessionId && !sess.archivedAt,
                                  )
                                : undefined;

                              return (
                                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-zinc-200/80 px-3 py-2 text-xs dark:border-zinc-800">
                                  <div className="flex flex-wrap items-center gap-3">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Bot className="h-3.5 w-3.5 text-blue-500" />
                                      <span className="text-zinc-500 dark:text-zinc-400">Субагент исполнитель:</span>
                                      <select
                                        value={task.assignedSubagentId}
                                        disabled={busyAction !== null}
                                        onChange={(e) =>
                                          void handleUpdateTask(task.id, { assignedSubagentId: e.target.value })
                                        }
                                        aria-label={`Субагент исполнитель для задачи ${task.title}`}
                                        className="h-7 rounded-md border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                                      >
                                        {subagents.map((sa) => (
                                          <option key={sa.id} value={sa.id}>
                                            {sa.name}
                                          </option>
                                        ))}
                                      </select>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Cpu className="h-3.5 w-3.5 text-zinc-400" />
                                      <span className="text-zinc-500 dark:text-zinc-400">Модель исполнителя:</span>
                                      <select
                                        value={selectedModelValue}
                                        disabled={busyAction !== null}
                                        onChange={(e) => {
                                          const decoded = decodeModelChoice(e.target.value);
                                          void handleUpdateTask(task.id, {
                                            providerId: decoded.providerId,
                                            modelName: decoded.modelName,
                                          });
                                        }}
                                        aria-label={`Модель исполнителя для задачи ${task.title}`}
                                        className="h-7 max-w-[260px] rounded-md border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                                      >
                                        <option value="">Авто (по профилю субагента)</option>
                                        {needsFallbackOption && task.modelName && (
                                          <optgroup label="Модель из задачи / диагностики">
                                            <option value={selectedModelValue}>
                                              {task.modelName}
                                              {task.providerId ? ` · ${task.providerId}` : ''}
                                            </option>
                                          </optgroup>
                                        )}
                                        {executorModelGroups.map((group) => (
                                          <optgroup key={group.groupId} label={group.groupLabel}>
                                            {group.options.map((opt) => (
                                              <option key={opt.value} value={opt.value}>
                                                {opt.label}
                                              </option>
                                            ))}
                                          </optgroup>
                                        ))}
                                      </select>
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={busyAction !== null}
                                      onClick={() => void handleRunSubagent(task, false)}
                                      className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:border-blue-500 hover:text-blue-600 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                                    >
                                      <ListChecks className="h-3 w-3" />
                                      <span>Обновить план</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busyAction !== null}
                                      onClick={() => void handleRunSubagent(task, true)}
                                      className="inline-flex h-7 items-center gap-1 rounded-md border border-blue-500/40 bg-blue-50 px-2.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:bg-blue-950/30 dark:text-blue-300"
                                    >
                                      <Sparkles className="h-3 w-3" />
                                      <span>Анализ ИИ-субагента</span>
                                    </button>
                                    {linkedChatSession && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setActiveSession(linkedChatSession.id);
                                          setActiveTab('workstation');
                                          setActiveNavSubItemId(null);
                                        }}
                                        className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:border-blue-500 hover:text-blue-600 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                                      >
                                        <MessageSquare className="h-3 w-3" />
                                        <span>Открыть чат</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={busyAction !== null}
                                      onClick={() => void handleStartExecution(task)}
                                      className={cn(
                                        'inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[11px] font-medium disabled:opacity-50',
                                        tokens.accentButton,
                                      )}
                                    >
                                      <Play className="h-3 w-3" />
                                      <span>Приступить к выполнению</span>
                                    </button>
                                  </div>
                                </div>
                              );
                            })()}

                            {/* План решения (выпадающий список) */}
                            <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800">
                              <button
                                type="button"
                                aria-expanded={planOpen}
                                onClick={() => setOpenTaskPlan((prev) => ({ ...prev, [task.id]: !planOpen }))}
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:text-zinc-200 dark:hover:bg-zinc-900/50"
                              >
                                <span className="inline-flex items-center gap-2">
                                  {planOpen ? (
                                    <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                                  )}
                                  <span>План решения</span>
                                  <span className="font-mono tabular-nums text-zinc-500">
                                    ({completedStepsCount}/{task.resolutionPlan.length})
                                  </span>
                                </span>
                                <span className="text-[11px] text-zinc-400">
                                  {planOpen ? 'Скрыть' : 'Раскрыть'}
                                </span>
                              </button>

                              {planOpen && (
                                <div className="border-t border-zinc-200/80 p-3 space-y-2 dark:border-zinc-800">
                                  {task.subagentAnalysisSummary && (
                                    <div className="text-xs text-zinc-600 dark:text-zinc-300">
                                      {task.subagentAnalysisSummary}
                                    </div>
                                  )}
                                  {task.resolutionPlan.length === 0 ? (
                                    <div className="text-xs text-zinc-500">
                                      План решения ещё не сформирован. Нажмите «Обновить план» или «Анализ ИИ-субагента».
                                    </div>
                                  ) : (
                                    <ol className="space-y-2">
                                      {task.resolutionPlan.map((step) => (
                                        <li
                                          key={step.id}
                                          className="flex items-start justify-between gap-3 rounded-md border border-zinc-200/70 bg-zinc-50/70 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/40"
                                        >
                                          <label className="flex min-w-0 flex-1 items-start gap-2 cursor-pointer">
                                            <input
                                              type="checkbox"
                                              checked={step.status === 'completed'}
                                              disabled={busyAction !== null}
                                              onChange={() => void handleTogglePlanStep(task, step.id)}
                                              className="mt-0.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                                            />
                                            <span className="min-w-0 flex-1">
                                              <span className="block font-medium text-zinc-900 dark:text-zinc-100">
                                                <span className="mr-1.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                                                  {step.stepNumber}.
                                                </span>
                                                {step.title}
                                              </span>
                                              {step.description && (
                                                <span className="mt-0.5 block text-[11px] text-zinc-600 dark:text-zinc-400">
                                                  {step.description}
                                                </span>
                                              )}
                                            </span>
                                          </label>
                                          <span className="shrink-0 text-[11px] text-zinc-500">
                                            {step.targetArea ? `${step.targetArea} · ` : ''}
                                            {STEP_STATUS_LABELS[step.status]}
                                          </span>
                                        </li>
                                      ))}
                                    </ol>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Рекомендации субагента для устранения (количество и выпадающий список) */}
                            <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800">
                              <button
                                type="button"
                                aria-expanded={subRecsOpen}
                                onClick={() =>
                                  setOpenTaskSubRecs((prev) => ({ ...prev, [task.id]: !subRecsOpen }))
                                }
                                className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:text-zinc-200 dark:hover:bg-zinc-900/50"
                              >
                                <span className="inline-flex items-center gap-2">
                                  {subRecsOpen ? (
                                    <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                                  )}
                                  <span>Рекомендации субагента для устранения</span>
                                  <span className="font-mono tabular-nums text-zinc-500">
                                    ({task.subagentRecommendations.length})
                                  </span>
                                </span>
                                <span className="text-[11px] text-zinc-400">
                                  {subRecsOpen ? 'Скрыть' : 'Раскрыть'}
                                </span>
                              </button>

                              {subRecsOpen && (
                                <div className="border-t border-zinc-200/80 p-3 dark:border-zinc-800">
                                  {task.subagentRecommendations.length === 0 ? (
                                    <div className="text-xs text-zinc-500">
                                      Рекомендации субагента ещё не сформированы.
                                    </div>
                                  ) : (
                                    <ul className="space-y-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                                      {task.subagentRecommendations.map((rec, idx) => (
                                        <li key={`${task.id}-srec-${idx}`} className="flex items-start gap-2">
                                          <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                                            {idx + 1}.
                                          </span>
                                          <span>{rec}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Нижняя полоса карточки: Статус задачи */}
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/80 bg-zinc-50/70 px-4 py-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/40">
                            <div className="flex items-center gap-2">
                              <span className="text-zinc-500 dark:text-zinc-400">Статус задачи:</span>
                              <span className={cn('font-semibold', TASK_STATUS_CLASSES[task.status])}>
                                {TASK_STATUS_LABELS[task.status]}
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              <select
                                value={task.status}
                                disabled={busyAction !== null}
                                onChange={(e) =>
                                  void handleUpdateTask(task.id, {
                                    status: e.target.value as ErrorRemediationTaskStatus,
                                  })
                                }
                                aria-label={`Статус задачи ${task.title}`}
                                className="h-7 rounded-md border border-zinc-200 bg-white px-2 text-[11px] text-zinc-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200"
                              >
                                <option value="pending">Ожидает</option>
                                <option value="planned">План готов</option>
                                <option value="in_progress">В работе</option>
                                <option value="completed">Выполнена</option>
                                <option value="failed">Ошибка</option>
                                <option value="cancelled">Отменена</option>
                              </select>
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => void handleDeleteTask(task.id)}
                                title="Удалить задачу"
                                aria-label={`Удалить задачу ${task.title}`}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-500 hover:border-rose-400 hover:text-rose-600 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </PageContent>
    </PageLayout>
  );
};
