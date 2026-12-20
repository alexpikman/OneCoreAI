import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronRight,
  Cloud,
  Cpu,
  Info,
  Loader2,
  Play,
  Plug,
  RefreshCw,
  Server,
  Square,
} from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { AiProviderCategory, LocalModel, ServerStatus } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { notifyError, notifySuccess } from '../../utils/notifications';
import { getProviderCategory } from '../../utils/providerCategories';
import { startLlamaServerRuntime } from '../layout/LlamaStartupControl';

interface ProvidersContextSidebarPanelProps {
  onOpenQuantGuide: () => void;
}

interface ProcessHealthState {
  status: 'checking' | 'online' | 'offline';
  startedAt: string | null;
}

const PROVIDER_MODES: Array<{
  id: AiProviderCategory;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'local', label: 'Local (Ollama / LM Studio)', shortLabel: 'LOCAL', icon: Cpu },
  { id: 'cloud', label: 'Cloud (Облачные API)', shortLabel: 'CLOUD', icon: Cloud },
  { id: 'compatible', label: 'Compatible (OpenAI API)', shortLabel: 'COMPATIBLE', icon: Plug },
  { id: 'llama-server', label: 'LlamaServer (GGUF)', shortLabel: 'LLAMA', icon: Server },
];

const LLAMA_STATUS_META: Record<ServerStatus, { label: string; dotClass: string; textClass: string }> = {
  ready: {
    label: 'Работает',
    dotClass: 'bg-emerald-500',
    textClass: 'text-emerald-600 dark:text-emerald-400',
  },
  generating: {
    label: 'Генерация',
    dotClass: 'bg-blue-500',
    textClass: 'text-blue-600 dark:text-blue-400',
  },
  loading: {
    label: 'Загрузка…',
    dotClass: 'bg-amber-500',
    textClass: 'text-amber-600 dark:text-amber-400',
  },
  error: {
    label: 'Ошибка',
    dotClass: 'bg-rose-500',
    textClass: 'text-rose-600 dark:text-rose-400',
  },
  stopped: {
    label: 'Остановлен',
    dotClass: 'bg-zinc-400',
    textClass: 'text-zinc-500 dark:text-zinc-400',
  },
};

function formatUptime(startedAt: string | null, nowMs: number): string {
  if (!startedAt) return '—';
  const startedMs = Date.parse(startedAt);
  if (Number.isNaN(startedMs)) return '—';
  const totalSeconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return days > 0
    ? `${days}д ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

function isReadyGgufModel(model: LocalModel): boolean {
  return model.status === 'ready' && model.sourceType !== 'ollama' && model.filename.toLowerCase().endsWith('.gguf');
}

function modelMatchesValue(model: LocalModel, value: string): boolean {
  const normalized = value.replace(/\\/g, '/').toLowerCase();
  if (!normalized) return false;
  return [model.id, model.filename, model.name, model.localPath].some((candidate) => {
    const clean = candidate.replace(/\\/g, '/').toLowerCase();
    return clean === normalized || clean.endsWith(`/${normalized}`);
  });
}

export const ProvidersContextSidebarPanel: React.FC<ProvidersContextSidebarPanelProps> = ({
  onOpenQuantGuide,
}) => {
  const {
    freeProviders,
    activeProviderId,
    setActiveProvider,
    updateFreeProvider,
    fetchProviderModels,
    modelCategory,
    setModelCategory,
    localModels,
    activeModelId,
    refreshLocalModels,
    refreshLlamaCppStatus,
    serverStatus,
    hardwareProfile,
    hardwareLoading,
    hardwareError,
    saveSettings,
  } = useOneCoreStore();

  const [hubHealth, setHubHealth] = useState<ProcessHealthState>({ status: 'checking', startedAt: null });
  const [centralHealth, setCentralHealth] = useState<ProcessHealthState>({ status: 'checking', startedAt: null });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [llamaStopping, setLlamaStopping] = useState(false);
  const [modelsRefreshing, setModelsRefreshing] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);

  const pollServerHealth = useCallback(async () => {
    const [hubRes, centralRes] = await Promise.allSettled([
      apiFetch('/api/hub/status', { cache: 'no-store' }),
      apiFetch('/api/health', { cache: 'no-store' }),
    ]);

    if (hubRes.status === 'fulfilled') {
      try {
        const data = (await hubRes.value.json()) as { ok?: boolean; startedAt?: string | null };
        setHubHealth({
          status: hubRes.value.ok && data.ok ? 'online' : 'offline',
          startedAt: typeof data.startedAt === 'string' ? data.startedAt : null,
        });
      } catch {
        setHubHealth({ status: 'offline', startedAt: null });
      }
    } else {
      setHubHealth({ status: 'offline', startedAt: null });
    }

    if (centralRes.status === 'fulfilled') {
      try {
        const data = (await centralRes.value.json()) as { ok?: boolean; startedAt?: string | null };
        setCentralHealth({
          status: centralRes.value.ok && data.ok ? 'online' : 'offline',
          startedAt: typeof data.startedAt === 'string' ? data.startedAt : null,
        });
      } catch {
        setCentralHealth({ status: 'offline', startedAt: null });
      }
    } else {
      setCentralHealth({ status: 'offline', startedAt: null });
    }
  }, []);

  useEffect(() => {
    void pollServerHealth();
    void refreshLlamaCppStatus();
    const pollTimer = setInterval(() => {
      if (!document.hidden) void pollServerHealth();
    }, 10_000);
    const handleVisibilityChange = () => {
      if (!document.hidden) void pollServerHealth();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [pollServerHealth, refreshLlamaCppStatus]);

  const hasLiveUptime =
    (hubHealth.status === 'online' && Boolean(hubHealth.startedAt)) ||
    (centralHealth.status === 'online' && Boolean(centralHealth.startedAt));

  useEffect(() => {
    if (!hasLiveUptime) return;
    const tickTimer = setInterval(() => {
      if (!document.hidden) setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(tickTimer);
  }, [hasLiveUptime]);

  const handleStopLlamaServer = async () => {
    if (llamaStopping || serverStatus === 'stopped') return;
    setLlamaStopping(true);
    try {
      const response = await apiFetch('/api/models/llama-cpp/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      await refreshLlamaCppStatus();
      notifySuccess('llama-server остановлен', 'Локальный runtime завершил работу.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось остановить llama-server.';
      notifyError('Ошибка остановки llama-server', message);
    } finally {
      setLlamaStopping(false);
    }
  };

  const activeProvider = useMemo(
    () => freeProviders.find((provider) => provider.id === activeProviderId) ?? null,
    [freeProviders, activeProviderId],
  );

  const availableProviders = useMemo(
    () => freeProviders.filter((provider) => provider.enabled !== false || provider.id === activeProviderId),
    [freeProviders, activeProviderId],
  );

  const readyGgufModels = useMemo(
    () => localModels.filter(isReadyGgufModel),
    [localModels],
  );

  const isLlamaCppProvider = activeProvider?.kind === 'llama-cpp';

  const activeProviderModels = useMemo(() => {
    if (!activeProvider) return [];
    if (isLlamaCppProvider) {
      return readyGgufModels.map((model) => ({
        value: model.id,
        label: model.name || model.filename,
        ggufModel: model,
      }));
    }
    const unique = new Set<string>();
    for (const modelName of activeProvider.availableModels ?? []) {
      const trimmed = modelName.trim();
      if (trimmed) unique.add(trimmed);
    }
    if (activeProvider.selectedModel?.trim()) {
      unique.add(activeProvider.selectedModel.trim());
    }
    return Array.from(unique).map((modelName) => ({
      value: modelName,
      label: modelName,
      ggufModel: null as LocalModel | null,
    }));
  }, [activeProvider, isLlamaCppProvider, readyGgufModels]);

  const activeModelSelectValue = useMemo(() => {
    if (!activeProvider) return '';
    if (isLlamaCppProvider) {
      const matchedById = readyGgufModels.find((model) => model.id === activeModelId);
      if (matchedById) return matchedById.id;
      const matchedBySelected = readyGgufModels.find((model) =>
        modelMatchesValue(model, activeProvider.selectedModel),
      );
      return matchedBySelected?.id ?? '';
    }
    return activeProvider.selectedModel || '';
  }, [activeProvider, isLlamaCppProvider, readyGgufModels, activeModelId]);

  const availableModelCount = isLlamaCppProvider
    ? readyGgufModels.length
    : (activeProvider?.availableModels?.length ?? 0);

  const currentMode: AiProviderCategory = activeProvider
    ? getProviderCategory(activeProvider.kind)
    : modelCategory;

  const llamaStatusMeta = LLAMA_STATUS_META[serverStatus];
  const canStartLlama = (serverStatus === 'stopped' || serverStatus === 'error') && !llamaStopping;
  const canStopLlama = serverStatus !== 'stopped' && !llamaStopping;

  const handleRefreshProviderModels = async () => {
    if (!activeProvider || modelsRefreshing) return;
    setModelsRefreshing(true);
    try {
      if (isLlamaCppProvider) {
        await refreshLocalModels();
      } else {
        await fetchProviderModels(activeProvider.id);
      }
    } finally {
      setModelsRefreshing(false);
    }
  };

  const handleSelectModel = async (nextValue: string) => {
    if (!activeProvider || !nextValue || switchingModel) return;
    if (isLlamaCppProvider) {
      const chosen = readyGgufModels.find((model) => model.id === nextValue);
      if (!chosen) return;
      setSwitchingModel(true);
      try {
        const res = await apiFetch(`/api/models/local/${encodeURIComponent(chosen.id)}/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        updateFreeProvider(activeProvider.id, { selectedModel: chosen.filename });
        await saveSettings();
        await Promise.all([refreshLocalModels(), refreshLlamaCppStatus()]);
      } catch (error) {
        notifyError(
          'Не удалось переключить модель',
          error instanceof Error ? error.message : 'Ошибка активации GGUF-модели.',
        );
      } finally {
        setSwitchingModel(false);
      }
      return;
    }

    updateFreeProvider(activeProvider.id, { selectedModel: nextValue });
    void saveSettings();
  };

  return (
    <div className="space-y-3">
      {/* Блок 1: Состояние серверов, управление llama-server и 4-иконочный тумблер режима */}
      <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800 space-y-2.5">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-200">
              <span
                className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  hubHealth.status === 'online'
                    ? 'bg-emerald-500'
                    : hubHealth.status === 'offline'
                      ? 'bg-rose-500'
                      : 'bg-amber-400',
                )}
              />
              <span className="truncate">PROVIDER HUB</span>
            </span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
              {hubHealth.status === 'online'
                ? formatUptime(hubHealth.startedAt, nowMs)
                : hubHealth.status === 'checking'
                  ? 'Проверка…'
                  : 'Недоступен'}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-200">
              <span
                className={cn(
                  'h-2 w-2 shrink-0 rounded-full',
                  centralHealth.status === 'online'
                    ? 'bg-emerald-500'
                    : centralHealth.status === 'offline'
                      ? 'bg-rose-500'
                      : 'bg-amber-400',
                )}
              />
              <span className="truncate">CENTRAL PROVIDER</span>
            </span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
              {centralHealth.status === 'online'
                ? formatUptime(centralHealth.startedAt, nowMs)
                : centralHealth.status === 'checking'
                  ? 'Проверка…'
                  : 'Недоступен'}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-zinc-700 dark:text-zinc-200">
              <span className={cn('h-2 w-2 shrink-0 rounded-full', llamaStatusMeta.dotClass)} />
              <span className="truncate">llama-server</span>
            </span>
            <span className={cn('shrink-0 text-[11px] font-medium', llamaStatusMeta.textClass)}>
              {llamaStopping ? 'Остановка…' : llamaStatusMeta.label}
            </span>
          </div>
        </div>

        {/* Двойная кнопка запуска / остановки llama-server */}
        <div
          className="grid grid-cols-2 overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800"
          role="group"
          aria-label="Управление сервером llama-server"
        >
          <button
            type="button"
            disabled={!canStartLlama}
            onClick={() => void startLlamaServerRuntime()}
            className={cn(
              'inline-flex h-8 items-center justify-center gap-1.5 px-2 text-xs font-medium transition-colors border-r border-zinc-200 dark:border-zinc-800',
              canStartLlama
                ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/70'
                : 'cursor-not-allowed bg-zinc-50 text-zinc-400 dark:bg-zinc-900/40 dark:text-zinc-600',
            )}
          >
            {serverStatus === 'loading' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span>Запустить</span>
          </button>
          <button
            type="button"
            disabled={!canStopLlama}
            onClick={() => void handleStopLlamaServer()}
            className={cn(
              'inline-flex h-8 items-center justify-center gap-1.5 px-2 text-xs font-medium transition-colors',
              canStopLlama
                ? 'bg-rose-50 text-rose-700 hover:bg-rose-100 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70'
                : 'cursor-not-allowed bg-zinc-50 text-zinc-400 dark:bg-zinc-900/40 dark:text-zinc-600',
            )}
          >
            {llamaStopping ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Square className="h-3.5 w-3.5" />
            )}
            <span>Остановить</span>
          </button>
        </div>

        {/* Тумблер из 4 иконок (выбор режима провайдера) */}
        <div className="space-y-1.5 pt-1 border-t border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between text-[10px] text-zinc-500 dark:text-zinc-400">
            <span className="uppercase tracking-wider font-semibold">Режим провайдера</span>
            <span className="font-medium text-zinc-700 dark:text-zinc-200">
              {PROVIDER_MODES.find((mode) => mode.id === currentMode)?.shortLabel ?? '—'}
            </span>
          </div>
          <div
            className="grid grid-cols-4 gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900/60"
            role="group"
            aria-label="Выбор режима провайдера"
          >
            {PROVIDER_MODES.map((mode) => {
              const Icon = mode.icon;
              const isSelected = currentMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  title={mode.label}
                  aria-label={mode.label}
                  aria-pressed={isSelected}
                  onClick={() => {
                    setModelCategory(mode.id);
                    void saveSettings();
                  }}
                  className={cn(
                    'flex h-8 items-center justify-center rounded-md transition-colors',
                    isSelected
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                  )}
                >
                  <Icon className="h-4 w-4" />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Разделитель перед Блоком 2 */}
      <div className="border-t border-zinc-200 dark:border-zinc-800" />

      {/* Блок 2: Выбранный провайдер, выбранная модель, Памятка по квантованию */}
      <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800 space-y-3">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              ВЫБРАННЫЙ ПРОВАЙДЕР
            </span>
            <span className="font-mono text-[11px] font-semibold tabular-nums text-blue-600 dark:text-blue-400">
              ({availableModelCount})
            </span>
          </div>
          <select
            aria-label="Выбранный провайдер"
            value={activeProvider?.id ?? ''}
            onChange={(event) => {
              const nextId = event.target.value;
              if (!nextId) return;
              setActiveProvider(nextId);
              void saveSettings();
            }}
            className="h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 outline-none transition focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
          >
            {availableProviders.length === 0 && (
              <option value="">Нет доступных провайдеров</option>
            )}
            {availableProviders.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              ВЫБРАННАЯ МОДЕЛЬ
            </span>
            {activeProvider && (
              <button
                type="button"
                onClick={() => void handleRefreshProviderModels()}
                disabled={modelsRefreshing}
                title="Обновить список моделей провайдера"
                aria-label="Обновить список моделей провайдера"
                className="inline-flex h-5 w-5 items-center justify-center rounded text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-50 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <RefreshCw className={cn('h-3 w-3', modelsRefreshing && 'animate-spin')} />
              </button>
            )}
          </div>
          <select
            aria-label="Выбранная модель"
            disabled={!activeProvider || switchingModel || activeProviderModels.length === 0}
            value={activeModelSelectValue}
            onChange={(event) => void handleSelectModel(event.target.value)}
            className="h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 outline-none transition focus:border-blue-500 disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
          >
            {activeProviderModels.length === 0 ? (
              <option value="">Модели не обнаружены</option>
            ) : (
              activeProviderModels.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))
            )}
          </select>
        </div>

        <button
          type="button"
          onClick={onOpenQuantGuide}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-2 text-left text-xs font-medium text-zinc-800 transition-colors hover:border-blue-500 hover:text-blue-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:hover:border-blue-500 dark:hover:text-blue-400"
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            <Info className="h-4 w-4 shrink-0 text-blue-500" />
            <span className="truncate">Памятка по квантованию</span>
          </span>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        </button>
      </div>

      {/* Разделитель перед Блоком 3 */}
      <div className="border-t border-zinc-200 dark:border-zinc-800" />

      {/* Блок 3: Реальный профиль системы */}
      <div className="space-y-2.5">
        <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
          Реальный профиль системы
        </div>
        <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <div className="mb-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">Видеокарта</div>
          {hardwareLoading && !hardwareProfile ? (
            <div className="text-xs text-zinc-500">Определение GPU…</div>
          ) : hardwareProfile?.gpus.length ? (
            hardwareProfile.gpus.map((gpu) => (
              <div key={gpu.name} className="space-y-1">
                <div className="break-words text-xs font-semibold text-zinc-900 dark:text-zinc-100">{gpu.name}</div>
                <div className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  VRAM: {gpu.vramFreeGb} / {gpu.vramTotalGb} GB
                </div>
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                  {gpu.driverOrRuntime || 'Драйвер не определён'}
                </div>
              </div>
            ))
          ) : (
            <div className="text-xs text-zinc-500 dark:text-zinc-400">{hardwareError || 'GPU не обнаружен'}</div>
          )}
          {hardwareProfile && (
            <div className="mt-2 border-t border-zinc-200 pt-2 text-[10px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              Бэкенд: {hardwareProfile.recommendedBackend.toUpperCase()} · {hardwareProfile.backendVersion}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
          <div className="mb-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">Остальные характеристики</div>
          {hardwareProfile ? (
            <div className="space-y-2 text-[11px] text-zinc-600 dark:text-zinc-300">
              <div><span className="text-zinc-500">ОС:</span> {hardwareProfile.os.platform} {hardwareProfile.os.release} · {hardwareProfile.os.arch}</div>
              <div><span className="text-zinc-500">CPU:</span> {hardwareProfile.cpu.model} · {hardwareProfile.cpu.cores} ядер</div>
              <div><span className="text-zinc-500">RAM:</span> {hardwareProfile.ram.freeGb} / {hardwareProfile.ram.totalGb} GB свободно</div>
              <div><span className="text-zinc-500">Диск:</span> {hardwareProfile.disk.freeGb} / {hardwareProfile.disk.totalGb} GB свободно</div>
              <div className="break-all text-[10px] text-zinc-500">{hardwareProfile.disk.path}</div>
            </div>
          ) : (
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              {hardwareLoading ? 'Определение системы…' : hardwareError || 'Данные системы недоступны'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
