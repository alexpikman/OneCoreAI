import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  HardDrive,
  RefreshCw,
  Server,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';

interface DirCheck {
  path: string;
  ok: boolean;
}

interface HubStatusPayload {
  ok: boolean;
  service: string;
  hubPid: number;
  corePid: number;
  startedAt: string | null;
  recovery: {
    recovered: number;
    waitingForCore: number;
  };
  readiness?: {
    checkedAt: string;
    storage: {
      settings: DirCheck;
      logs: DirCheck;
      saves: DirCheck;
      models: DirCheck;
    };
    llamaServer: {
      status: string;
      modelId: string | null;
      baseUrl: string;
      pid: number | null;
      installedBackend?: string | null;
      gpu?: {
        activeBackend?: string | null;
        deviceName?: string | null;
        offloadedLayers?: number | null;
        totalLayers?: number | null;
        vramAllocatedMb?: number | null;
        cudaError?: string | null;
      } | null;
      error: string | null;
    };
    activeProvider: {
      id: string;
      name: string;
      kind: string;
      enabled: boolean;
      selectedModel: string | null;
    } | null;
    tasks: {
      total: number;
      running: number;
      queued: number;
      waitingCore: number;
      interrupted: number;
      failed: number;
    };
  };
}

interface HubTaskItem {
  operationId: string;
  sessionId?: string;
  messageId?: string;
  status: string;
  updatedAt: string;
  checkpointVersion?: number;
  error?: string;
}

const STORAGE_LABELS: Record<keyof NonNullable<HubStatusPayload['readiness']>['storage'], string> = {
  settings: 'Настройки',
  logs: 'Журналы',
  saves: 'Сохранения',
  models: 'Модели',
};

const TASK_STATUS_LABEL: Record<string, string> = {
  'waiting-core': 'Ожидает Core',
  interrupted: 'Прервана',
  running: 'Выполняется',
  queued: 'В очереди',
  failed: 'Ошибка',
  completed: 'Завершена',
  cancelled: 'Отменена',
};

export const HubReadinessPanel: React.FC = () => {
  const [status, setStatus] = useState<HubStatusPayload | null>(null);
  const [tasks, setTasks] = useState<HubTaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [statusRes, tasksRes] = await Promise.all([
        apiFetch('/api/hub/status', { cache: 'no-store' }),
        apiFetch('/api/hub/tasks?limit=100', { cache: 'no-store' }),
      ]);
      if (!statusRes.ok) {
        throw new Error(`HUB status HTTP ${statusRes.status}`);
      }
      const statusData = (await statusRes.json()) as HubStatusPayload;
      if (statusData.ok) setStatus(statusData);
      if (tasksRes.ok) {
        const tasksData = (await tasksRes.json()) as { ok?: boolean; tasks?: HubTaskItem[] };
        if (tasksData.ok && Array.isArray(tasksData.tasks)) {
          setTasks(tasksData.tasks);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось получить статус готовности HUB/Core.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true);
    }, 10_000);
    const handleVisibilityChange = () => {
      if (!document.hidden) void load(true);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [load]);

  const handleCancelTask = async (operationId: string) => {
    setCancellingId(operationId);
    try {
      await apiFetch(`/api/hub/tasks/${encodeURIComponent(operationId)}/cancel`, { method: 'POST' });
      await load(true);
    } finally {
      setCancellingId(null);
    }
  };

  const attentionTasks = tasks.filter(
    (task) => task.status === 'waiting-core' || task.status === 'interrupted' || task.status === 'running',
  );
  const storageEntries = status?.readiness
    ? (Object.entries(status.readiness.storage) as Array<[keyof typeof STORAGE_LABELS, DirCheck]>)
    : [];
  const allStorageOk = storageEntries.length > 0 && storageEntries.every(([, info]) => info.ok);

  return (
    <section className="mb-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-100 dark:border-zinc-900">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            Готовность и восстановление (HUB / Core)
          </h2>
          {status && (
            <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
              PID {status.hubPid} · Core {status.corePid}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void load(false)}
          disabled={loading}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-200 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
        >
          <RefreshCw className={cn('h-3 w-3', loading && 'animate-spin')} />
          Обновить
        </button>
      </div>

      {error && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {status && (
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 p-3 dark:border-zinc-900 dark:bg-zinc-900/40">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
              <HardDrive className="h-3.5 w-3.5 text-zinc-500" />
              Хранилища данных
            </div>
            <div className="mt-2 space-y-1 text-[11px]">
              {storageEntries.map(([key, info]) => (
                <div key={key} className="flex items-center justify-between gap-2">
                  <span className="text-zinc-600 dark:text-zinc-400">{STORAGE_LABELS[key]}</span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 font-medium',
                      info.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
                    )}
                  >
                    {info.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                    {info.ok ? 'OK' : 'Нет доступа'}
                  </span>
                </div>
              ))}
              {storageEntries.length === 0 && (
                <span className="text-zinc-400">Данные недоступны</span>
              )}
            </div>
            {!allStorageOk && storageEntries.length > 0 && (
              <p className="mt-2 text-[10px] text-rose-600 dark:text-rose-400">
                Часть каталогов недоступна для чтения/записи.
              </p>
            )}
          </div>

          <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 p-3 dark:border-zinc-900 dark:bg-zinc-900/40">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
              <Cpu className="h-3.5 w-3.5 text-zinc-500" />
              Модельный контур
            </div>
            <div className="mt-2 space-y-1 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-600 dark:text-zinc-400">llama-server</span>
                <span className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                  {status.readiness?.llamaServer.status ?? 'unknown'}
                  {status.readiness?.llamaServer.installedBackend
                    ? ` · ${status.readiness.llamaServer.installedBackend}`
                    : ''}
                </span>
              </div>
              {status.readiness?.llamaServer.baseUrl && (
                <div className="truncate font-mono text-[10px] text-zinc-500">
                  {status.readiness.llamaServer.baseUrl}
                </div>
              )}
              {status.readiness?.llamaServer.gpu?.deviceName && (
                <div className="truncate text-[10px] text-zinc-500">
                  GPU: {status.readiness.llamaServer.gpu.deviceName}
                  {typeof status.readiness.llamaServer.gpu.vramAllocatedMb === 'number'
                    ? ` (${status.readiness.llamaServer.gpu.vramAllocatedMb} МБ)`
                    : ''}
                  {typeof status.readiness.llamaServer.gpu.offloadedLayers === 'number' &&
                  typeof status.readiness.llamaServer.gpu.totalLayers === 'number'
                    ? ` · ${status.readiness.llamaServer.gpu.offloadedLayers}/${status.readiness.llamaServer.gpu.totalLayers} сл.`
                    : ''}
                </div>
              )}
              {status.readiness?.llamaServer.gpu?.cudaError && (
                <div className="truncate text-[10px] text-rose-600 dark:text-rose-400" title={status.readiness.llamaServer.gpu.cudaError}>
                  CUDA: {status.readiness.llamaServer.gpu.cudaError}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-zinc-600 dark:text-zinc-400">Активный провайдер</span>
                <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                  {status.readiness?.activeProvider
                    ? `${status.readiness.activeProvider.name}${status.readiness.activeProvider.enabled ? '' : ' (выкл)'}`
                    : 'не выбран'}
                </span>
              </div>
              {status.readiness?.activeProvider?.selectedModel && (
                <div className="truncate font-mono text-[10px] text-zinc-500">
                  {status.readiness.activeProvider.selectedModel}
                </div>
              )}
              {status.readiness?.llamaServer.error && (
                <div className="truncate text-[10px] text-rose-600 dark:text-rose-400" title={status.readiness.llamaServer.error}>
                  {status.readiness.llamaServer.error}
                </div>
              )}
            </div>
          </div>

          <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 p-3 dark:border-zinc-900 dark:bg-zinc-900/40">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
              <AlertTriangle className="h-3.5 w-3.5 text-zinc-500" />
              Очередь и восстановление
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="text-zinc-600 dark:text-zinc-400">Восстановлено</span>
                <span className="font-mono font-medium">{status.recovery.recovered}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-600 dark:text-zinc-400">В работе</span>
                <span className="font-mono font-medium">{status.readiness?.tasks.running ?? 0}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-600 dark:text-zinc-400">Waiting-core</span>
                <span className={cn('font-mono font-medium', (status.readiness?.tasks.waitingCore ?? 0) > 0 && 'text-amber-600 dark:text-amber-400')}>
                  {status.readiness?.tasks.waitingCore ?? status.recovery.waitingForCore}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-600 dark:text-zinc-400">Прервано</span>
                <span className={cn('font-mono font-medium', (status.readiness?.tasks.interrupted ?? 0) > 0 && 'text-rose-600 dark:text-rose-400')}>
                  {status.readiness?.tasks.interrupted ?? 0}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {attentionTasks.length > 0 && (
        <div className="mt-3 rounded-lg border border-amber-200/80 bg-amber-50/40 p-3 dark:border-amber-900/50 dark:bg-amber-950/15">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
              Активные и требующие внимания задачи HUB ({attentionTasks.length})
            </span>
            <span className="text-[10px] text-amber-800/80 dark:text-amber-300/80">
              waiting-core продолжается только при повторном запросе с тем же Operation ID; interrupted не перезапускаются автоматически
            </span>
          </div>
          <div className="space-y-1.5 max-h-40 overflow-y-auto">
            {attentionTasks.slice(0, 20).map((task) => (
              <div
                key={task.operationId}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                      {TASK_STATUS_LABEL[task.status] ?? task.status}
                    </span>
                    <code className="truncate font-mono text-[10px] text-zinc-700 dark:text-zinc-300">
                      {task.operationId}
                    </code>
                    {typeof task.checkpointVersion === 'number' && task.checkpointVersion > 0 && (
                      <span className="text-[10px] text-zinc-400">cp v{task.checkpointVersion}</span>
                    )}
                  </div>
                  {task.error && (
                    <div className="mt-0.5 truncate text-[10px] text-zinc-500">{task.error}</div>
                  )}
                </div>
                {(task.status === 'running' || task.status === 'waiting-core') && (
                  <button
                    type="button"
                    disabled={cancellingId === task.operationId}
                    onClick={() => void handleCancelTask(task.operationId)}
                    className="rounded border border-rose-200 px-2 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/40"
                  >
                    {cancellingId === task.operationId ? 'Отмена…' : 'Отменить'}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
