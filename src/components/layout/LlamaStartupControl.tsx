import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { LoaderCircle, Play } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { LocalModel, ServerStatus } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { notifyError, notifyInfo, notifySuccess } from '../../utils/notifications';
import { cn } from '../../utils/cn';

export const STARTUP_DELAY_MAX_SECONDS = 300;

type LlamaStartupSnapshot = {
  countdown: number | null;
  launching: boolean;
};

let snapshot: LlamaStartupSnapshot = {
  countdown: null,
  launching: false,
};
let countdownTimer: ReturnType<typeof setInterval> | null = null;
let launchInProgress = false;
const listeners = new Set<() => void>();

const emitSnapshot = (patch: Partial<LlamaStartupSnapshot>) => {
  snapshot = { ...snapshot, ...patch };
  listeners.forEach((listener) => listener());
};

const modelMatches = (model: LocalModel, selected: string) => {
  const normalize = (value: string) => value.replace(/\\/g, '/').toLowerCase();
  const target = normalize(selected);
  return Boolean(target) && [model.id, model.filename, model.name, model.localPath]
    .some((value) => normalize(value) === target || normalize(value).endsWith(`/${target}`));
};

export const cancelScheduledLlamaLaunch = () => {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (snapshot.countdown !== null) {
    emitSnapshot({ countdown: null });
  }
};

export const startLlamaServerRuntime = async () => {
  if (launchInProgress) return;
  const state = useOneCoreStore.getState();
  if (state.serverStatus === 'ready' || state.serverStatus === 'generating') {
    notifyInfo('llama-server уже запущен', 'Активный сервер продолжает работу.');
    return;
  }

  launchInProgress = true;
  emitSnapshot({ launching: true });
  useOneCoreStore.setState({ serverStatus: 'loading', llamaServerError: null });
  try {
    const response = await apiFetch('/api/models/llama-cpp/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const result = await response.json() as {
      ok?: boolean;
      status?: ServerStatus;
      modelId?: string | null;
      error?: string;
    };
    if (!response.ok || !result.ok || result.status !== 'ready') {
      throw new Error(result.error || `llama-server не подтвердил готовность (HTTP ${response.status}).`);
    }

    await useOneCoreStore.getState().refreshLlamaCppStatus();
    const current = useOneCoreStore.getState();
    const provider = current.freeProviders.find((item) => item.id === current.activeProviderId && item.kind === 'llama-cpp')
      ?? current.freeProviders.find((item) => item.kind === 'llama-cpp' && item.enabled !== false);
    const requestedModel = result.modelId || provider?.selectedModel || '';
    const model = current.localModels.find((item) => modelMatches(item, requestedModel));
    const role = current.roles.find((item) => item.id === current.activeRoleId);
    const modeLabel = current.agentMode.toUpperCase();
    const agentLabel = role?.name ?? 'Основной агент';
    const modelLabel = model?.name || model?.filename || requestedModel || 'модель из настроек llama-server';
    useOneCoreStore.setState({ serverStatus: 'ready', llamaServerError: null });
    notifySuccess(
      'llama-server запущен',
      `Модель: ${modelLabel} · режим: ${modeLabel} · агент: ${agentLabel} · провайдер: ${provider?.name ?? 'llama.cpp'}`,
    );
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Не удалось запустить llama-server.';
    useOneCoreStore.setState({ serverStatus: 'error', llamaServerError: message });
    notifyError('Не удалось запустить llama-server', message);
  } finally {
    launchInProgress = false;
    emitSnapshot({ launching: false });
  }
};

export const scheduleLlamaLaunch = (seconds: number) => {
  cancelScheduledLlamaLaunch();
  const delay = Math.max(0, Math.min(STARTUP_DELAY_MAX_SECONDS, Math.round(seconds)));
  if (delay === 0) {
    emitSnapshot({ countdown: 0 });
    void startLlamaServerRuntime().finally(() => emitSnapshot({ countdown: null }));
    return;
  }

  const deadline = Date.now() + delay * 1000;
  emitSnapshot({ countdown: delay });
  countdownTimer = setInterval(() => {
    const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    emitSnapshot({ countdown: remaining });
    if (remaining === 0) {
      cancelScheduledLlamaLaunch();
      void startLlamaServerRuntime();
    }
  }, 250);
};

export const useLlamaStartupState = () => {
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => snapshot,
    () => snapshot,
  );

  return {
    ...state,
    startLlamaServer: startLlamaServerRuntime,
    scheduleLaunch: scheduleLlamaLaunch,
    cancelScheduledLaunch: cancelScheduledLlamaLaunch,
  };
};

interface LlamaStartupControlProps {
  visible?: boolean;
}

export const LlamaStartupControl: React.FC<LlamaStartupControlProps> = ({ visible = true }) => {
  const {
    hydrated,
    appSettings,
    serverStatus,
    agentMode,
  } = useOneCoreStore();
  const { countdown, launching } = useLlamaStartupState();
  const startupChecked = useRef(false);

  useEffect(() => {
    if (!hydrated || startupChecked.current) return;
    startupChecked.current = true;
    if (
      appSettings.autoStartLlamaServer &&
      serverStatus !== 'ready' &&
      serverStatus !== 'generating'
    ) {
      scheduleLlamaLaunch(appSettings.llamaServerStartupDelaySeconds);
    }
  }, [hydrated, appSettings.autoStartLlamaServer, appSettings.llamaServerStartupDelaySeconds, serverStatus]);

  useEffect(() => () => {
    cancelScheduledLlamaLaunch();
  }, []);

  if (!visible) return null;

  const buttonTitle = countdown !== null
    ? `Запуск llama-server через ${countdown} сек. Нажмите, чтобы открыть параметры агента и запуска`
    : 'Параметры основного Агента «OneCoreAI» и запуск llama-server';

  return (
    <button
      type="button"
      onClick={() => {
        window.dispatchEvent(new CustomEvent('onecore:open-model-switcher', {
          detail: { page: countdown !== null ? 'startup' : 'llama' },
        }));
      }}
      title={buttonTitle}
      aria-label={buttonTitle}
      className={cn(
        'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2',
        agentMode === 'plan'
          ? 'border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400 focus-visible:ring-amber-500/70'
          : agentMode === 'act'
            ? 'border-blue-500/50 bg-blue-500/10 text-blue-600 dark:text-blue-400 focus-visible:ring-blue-500/70'
            : 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 focus-visible:ring-emerald-500/70',
        countdown === null && serverStatus !== 'ready' && serverStatus !== 'generating' && (
          agentMode === 'plan'
            ? 'hover:bg-amber-500/15'
            : agentMode === 'act'
              ? 'hover:bg-blue-500/15'
              : 'hover:bg-emerald-500/15'
        ),
      )}
    >
      {launching
        ? <LoaderCircle className="h-4 w-4 animate-spin" />
        : countdown !== null && countdown > 0
          ? <span className="font-mono text-[10px] font-bold tabular-nums">{countdown}</span>
          : <Play className="h-4 w-4 fill-current" />}
    </button>
  );
};
