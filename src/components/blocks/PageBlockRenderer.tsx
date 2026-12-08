import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  Boxes,
  CheckSquare,
  Cpu,
  FileText,
  FolderKanban,
  HardDrive,
  Info,
  MemoryStick,
  Monitor,
  PowerOff,
  Server,
  Workflow,
} from 'lucide-react';
import {
  getPageBlockDefinition,
  type PageBlockPlacement,
} from '../../../shared/contracts/pageBlocks';
import { useModuleSystemStatus } from '../../modules/moduleStatusClient';
import {
  useAgentsFacade,
  useChatFacade,
  useIntegrationsFacade,
  useNavigationFacade,
  useProjectsFacade,
  useProvidersFacade,
} from '../../store/facades';
import { apiFetch } from '../../utils/apiFetch';

interface JournalSummaryItem {
  id: string;
  title: string;
  summary: string;
  status: string;
  level: string;
  category: string;
  timestamp: string;
  durationMs?: number;
}

interface NoteSummaryItem {
  id: string;
  title: string;
  updatedAt?: string;
}

const SPAN_CLASSES: Record<1 | 2 | 3, string> = {
  1: 'col-span-1',
  2: 'col-span-1 xl:col-span-2',
  3: 'col-span-1 xl:col-span-3',
};

const formatGb = (value?: number) =>
  typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)} ГБ` : '—';

interface SingleBlockProps {
  placement: PageBlockPlacement;
  compact?: boolean;
}

export const PageBlockCard: React.FC<SingleBlockProps> = ({ placement }) => {
  const def = getPageBlockDefinition(placement.blockId);
  const moduleStatus = useModuleSystemStatus();
  const {
    hardwareProfile: hardware,
    hardwareError,
    localModels,
    localModelsError,
    activeModelId,
    serverStatus,
    freeProviders,
    activeProviderId,
  } = useProvidersFacade();
  const { projects, projectWorkspace } = useProjectsFacade();
  const { subagentRuns } = useAgentsFacade();
  const { agentActivity } = useChatFacade();
  const { sshHosts, gateways, githubAccess } = useIntegrationsFacade();
  const { setActiveTab, setSettingsSection, setSystemSection } = useNavigationFacade();

  const [recentOps, setRecentOps] = useState<JournalSummaryItem[]>([]);
  const [notesPreview, setNotesPreview] = useState<NoteSummaryItem[]>([]);

  const activeModuleSet = new Set(
    moduleStatus.modules.filter((mod) => mod.enabled && mod.status === 'active').map((mod) => mod.id),
  );
  const isRequiredModuleInactive =
    Boolean(def?.requiredModuleId) &&
    moduleStatus.modules.length > 0 &&
    !activeModuleSet.has(def!.requiredModuleId!);

  const effectiveConfig = {
    ...(def?.defaultConfig ?? {}),
    ...(placement.config ?? {}),
  };

  useEffect(() => {
    if (!placement.visible || isRequiredModuleInactive) return;
    if (placement.blockId === 'block.recent-operations') {
      const limit = Number(effectiveConfig.limit) > 0 ? Math.min(Number(effectiveConfig.limit), 20) : 6;
      const controller = new AbortController();
      void apiFetch(`/api/journal?limit=${limit}`, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) return;
          const payload = (await res.json()) as { ok?: boolean; entries?: JournalSummaryItem[] };
          if (payload.ok && Array.isArray(payload.entries)) {
            setRecentOps(payload.entries);
          }
        })
        .catch(() => undefined);
      return () => controller.abort();
    }
    if (placement.blockId === 'block.quick-notes') {
      const controller = new AbortController();
      void apiFetch('/api/notes', { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) return;
          const payload = (await res.json()) as { ok?: boolean; notes?: NoteSummaryItem[] };
          if (payload.ok && Array.isArray(payload.notes)) {
            setNotesPreview(payload.notes.slice(0, 4));
          }
        })
        .catch(() => undefined);
      return () => controller.abort();
    }
    return undefined;
  }, [placement.blockId, placement.visible, isRequiredModuleInactive, effectiveConfig.limit]);

  if (!placement.visible) return null;

  const spanClass = SPAN_CLASSES[placement.span ?? def?.defaultSpan ?? 2];
  const title = placement.title?.trim() || def?.title || placement.blockId;
  const modeLabel = (placement.instanceMode ?? def?.defaultInstanceMode) === 'independent'
    ? 'Независимый экземпляр'
    : 'Общие данные';

  if (!def) {
    return (
      <section className={`${spanClass} rounded-2xl border border-amber-300 bg-amber-50/70 p-4 dark:border-amber-900 dark:bg-amber-950/20`}>
        <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4" />
          <span>Неизвестный блок: {placement.blockId}</span>
        </div>
      </section>
    );
  }

  if (isRequiredModuleInactive) {
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200 bg-zinc-50/80 p-4 dark:border-zinc-800 dark:bg-zinc-900/60`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
            <PowerOff className="h-4 w-4 text-zinc-500" />
            <span>{title}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setSystemSection('modules');
              setActiveTab('system');
            }}
            className="text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            Включить модуль «{def.requiredModuleId}»
          </button>
        </div>
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          Блок приостановлен, так как модуль «{def.requiredModuleId}» сейчас отключён.
        </p>
      </section>
    );
  }

  if (placement.blockId === 'block.system-health') {
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('system')}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400"
          >
            <span>Система</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><Cpu className="h-3.5 w-3.5" />CPU</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {hardware ? `${hardware.cpu.cores} ядер` : 'Нет данных'}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><MemoryStick className="h-3.5 w-3.5" />RAM</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {hardware ? formatGb(hardware.ram.totalGb - hardware.ram.freeGb) : 'Нет данных'}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><Monitor className="h-3.5 w-3.5" />GPU</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {hardware?.gpuDetected ? formatGb(hardware.totalVramGb - hardware.freeVramGb) : 'CPU'}
            </div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><HardDrive className="h-3.5 w-3.5" />Диск</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {hardware ? formatGb(hardware.disk.freeGb) : 'Нет данных'}
            </div>
          </div>
        </div>
      </section>
    );
  }

  if (placement.blockId === 'block.ai-infrastructure') {
    const readyModels = localModels.filter((m) => m.status === 'ready').length;
    const activeModel = localModels.find((m) => m.id === activeModelId);
    const connectedProviders = freeProviders.filter((p) => p.status === 'connected').length;
    const activeProvider = freeProviders.find((p) => p.id === activeProviderId);
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              setSettingsSection('providers');
              setActiveTab('models');
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400"
          >
            <span>Провайдеры</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="text-[11px] text-zinc-500">Локальные модели</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{readyModels} готовы</div>
            <div className="truncate text-[11px] text-zinc-500">{activeModel?.name ?? 'Не выбрана'}</div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="text-[11px] text-zinc-500">Провайдеры</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{connectedProviders} активно</div>
            <div className="truncate text-[11px] text-zinc-500">{activeProvider?.name ?? 'По умолчанию'}</div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="text-[11px] text-zinc-500">Inference-сервер</div>
            <div className="mt-1 text-sm font-semibold text-zinc-900 dark:text-zinc-100">{serverStatus}</div>
            <div className="truncate text-[11px] text-zinc-500">{agentActivity === 'idle' ? 'Ожидает' : 'Агент занят'}</div>
          </div>
        </div>
      </section>
    );
  }

  if (placement.blockId === 'block.work-activity') {
    const activeTasks = projectWorkspace.tasks.filter((t) => t.status === 'in-progress').length;
    const activeAgents =
      subagentRuns.filter((r) => r.status === 'running' || r.status === 'queued').length +
      Number(agentActivity !== 'idle');
    const connected =
      freeProviders.filter((p) => p.status === 'connected').length +
      sshHosts.filter((h) => h.status === 'connected').length +
      gateways.filter((g) => g.enabled && g.status === 'connected').length +
      Number(githubAccess.lastVerifyStatus === 'ok');

    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Workflow className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('projects')}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400"
          >
            <span>Проекты</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><FolderKanban className="h-3.5 w-3.5" />Проекты</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{projects.length}</div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><CheckSquare className="h-3.5 w-3.5" />В работе</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{activeTasks}</div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500"><Bot className="h-3.5 w-3.5" />Процессы</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{activeAgents + activeTasks}</div>
          </div>
          <div className="rounded-xl border border-zinc-200/70 p-2.5 dark:border-zinc-800">
            <div className="text-[11px] text-zinc-500">Подключения</div>
            <div className="mt-1 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{connected}</div>
          </div>
        </div>
      </section>
    );
  }

  if (placement.blockId === 'block.attention-issues') {
    const providerErrors = freeProviders.filter((p) => p.status === 'error').length;
    const failedAgents = subagentRuns.filter((r) => r.status === 'failed').length;
    const issueCount =
      Number(Boolean(hardwareError)) + Number(Boolean(localModelsError)) + providerErrors + failedAgents;
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className={`h-4 w-4 ${issueCount > 0 ? 'text-amber-500' : 'text-emerald-500'}`} />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('operations-log')}
            className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            Журнал операций
          </button>
        </div>
        <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">
          {issueCount > 0
            ? `Обнаружено сигналов внимания: ${issueCount}. Проверьте журнал и реестр ошибок.`
            : 'Активных сбоев в источниках состояния не обнаружено.'}
        </p>
      </section>
    );
  }

  if (placement.blockId === 'block.recent-operations') {
    const onlyErrors = Boolean(effectiveConfig.onlyErrors);
    const items = onlyErrors ? recentOps.filter((op) => op.level === 'error' || op.status === 'failed') : recentOps;
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
            <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
              {modeLabel}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('debug-flow')}
            className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            Debug Flow
          </button>
        </div>
        {items.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Событий по заданному фильтру пока нет.</p>
        ) : (
          <div className="space-y-1.5">
            {items.map((entry) => (
              <div key={entry.id} className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200/60 px-2.5 py-1.5 text-xs dark:border-zinc-800">
                <span className="min-w-0 flex-1 truncate font-medium text-zinc-800 dark:text-zinc-200">{entry.title}</span>
                <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                  {typeof entry.durationMs === 'number' ? `${entry.durationMs} мс` : entry.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  if (placement.blockId === 'block.active-tasks') {
    const showCompleted = Boolean(effectiveConfig.showCompleted);
    const limit = Number(effectiveConfig.limit) > 0 ? Number(effectiveConfig.limit) : 5;
    const filtered = projectWorkspace.tasks
      .filter((t) => (showCompleted ? true : t.status !== 'done'))
      .slice(0, limit);
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckSquare className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('tasks')}
            className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            Все задачи
          </button>
        </div>
        {filtered.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Активных задач нет.</p>
        ) : (
          <div className="space-y-1.5">
            {filtered.map((task) => (
              <div key={task.id} className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200/60 px-2.5 py-1.5 text-xs dark:border-zinc-800">
                <span className="min-w-0 flex-1 truncate text-zinc-800 dark:text-zinc-200">{task.title}</span>
                <span className="shrink-0 text-[10px] text-zinc-500">{task.status}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  if (placement.blockId === 'block.quick-notes') {
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('notes')}
            className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            Открыть заметки
          </button>
        </div>
        {notesPreview.length === 0 ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">Заметок пока нет.</p>
        ) : (
          <div className="space-y-1.5">
            {notesPreview.map((note) => (
              <div key={note.id} className="truncate rounded-lg border border-zinc-200/60 px-2.5 py-1.5 text-xs text-zinc-800 dark:border-zinc-800 dark:text-zinc-200">
                {note.title || 'Без названия'}
              </div>
            ))}
          </div>
        )}
      </section>
    );
  }

  if (placement.blockId === 'block.module-status') {
    const activeCount = moduleStatus.modules.filter((m) => m.enabled && m.status === 'active').length;
    const disabledCount = moduleStatus.modules.filter((m) => !m.enabled).length;
    const failedCount = moduleStatus.modules.filter((m) => m.status === 'failed').length;
    return (
      <section className={`${spanClass} rounded-2xl border border-zinc-200/80 bg-white/80 p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70`}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Boxes className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              setSystemSection('modules');
              setActiveTab('system');
            }}
            className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            Модули
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2 text-center text-xs">
          <div className="rounded-lg border border-zinc-200/70 p-2 dark:border-zinc-800">
            <div className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">{activeCount}</div>
            <div className="text-[10px] text-zinc-500">Активны</div>
          </div>
          <div className="rounded-lg border border-zinc-200/70 p-2 dark:border-zinc-800">
            <div className="font-semibold text-zinc-600 dark:text-zinc-300 tabular-nums">{disabledCount}</div>
            <div className="text-[10px] text-zinc-500">Отключены</div>
          </div>
          <div className="rounded-lg border border-zinc-200/70 p-2 dark:border-zinc-800">
            <div className="font-semibold text-amber-600 dark:text-amber-400 tabular-nums">{failedCount}</div>
            <div className="text-[10px] text-zinc-500">Изолированы</div>
          </div>
        </div>
      </section>
    );
  }

  if (placement.blockId === 'block.workspace-banner') {
    const heading = String(effectiveConfig.heading ?? title);
    const body = String(effectiveConfig.body ?? def.description);
    return (
      <section className={`${spanClass} rounded-2xl border border-blue-200/80 bg-blue-50/50 p-4 shadow-sm dark:border-blue-900/60 dark:bg-blue-950/20`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Info className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{heading}</h3>
          </div>
          <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
            {modeLabel}
          </span>
        </div>
        <p className="mt-2 whitespace-pre-wrap text-xs text-zinc-700 dark:text-zinc-300">{body}</p>
      </section>
    );
  }

  return (
    <section className={`${spanClass} rounded-2xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/20`}>
      <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
        <AlertTriangle className="h-4 w-4" />
        <span>{title}</span>
      </div>
      <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">
        {def.boundReason || def.description}
      </p>
    </section>
  );
};

export const PageBlockGrid: React.FC<{ placements: readonly PageBlockPlacement[] }> = ({ placements }) => {
  const ordered = [...placements]
    .filter((item) => item.visible)
    .sort((a, b) => a.order - b.order);
  if (ordered.length === 0) return null;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
      {ordered.map((placement) => (
        <PageBlockCard key={placement.instanceId} placement={placement} />
      ))}
    </div>
  );
};
