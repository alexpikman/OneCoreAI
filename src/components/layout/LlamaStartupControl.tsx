import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LoaderCircle, Play, Save, X } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { LocalModel, ServerStatus } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { notifyError, notifySuccess, notifyInfo } from '../../utils/notifications';
import { cn } from '../../utils/cn';

const STARTUP_DELAY_MAX_SECONDS = 300;

const modelMatches = (model: LocalModel, selected: string) => {
  const normalize = (value: string) => value.replace(/\\/g, '/').toLowerCase();
  const target = normalize(selected);
  return Boolean(target) && [model.id, model.filename, model.name, model.localPath]
    .some((value) => normalize(value) === target || normalize(value).endsWith(`/${target}`));
};

export const LlamaStartupControl: React.FC = () => {
  const {
    hydrated,
    appSettings,
    serverStatus,
    updateAppSettings,
    saveSettings,
  } = useOneCoreStore();
  const [open, setOpen] = useState(false);
  const [autoStart, setAutoStart] = useState(appSettings.autoStartLlamaServer);
  const [delaySeconds, setDelaySeconds] = useState(appSettings.llamaServerStartupDelaySeconds);
  const [saving, setSaving] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState('');
  const countdownTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const startupChecked = useRef(false);
  const launchInProgress = useRef(false);

  const cancelScheduledLaunch = useCallback(() => {
    if (countdownTimer.current) clearInterval(countdownTimer.current);
    countdownTimer.current = null;
    setCountdown(null);
  }, []);

  const startLlamaServer = useCallback(async () => {
    if (launchInProgress.current) return;
    const state = useOneCoreStore.getState();
    if (state.serverStatus === 'ready' || state.serverStatus === 'generating') {
      notifyInfo('llama-server уже запущен', 'Активный сервер продолжает работу.');
      return;
    }

    launchInProgress.current = true;
    setLaunching(true);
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
      const modeLabel = current.agentMode === 'act' ? 'ACT' : 'PLAN';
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
      launchInProgress.current = false;
      setLaunching(false);
    }
  }, []);

  const scheduleLaunch = useCallback((seconds: number) => {
    cancelScheduledLaunch();
    const delay = Math.max(0, Math.min(STARTUP_DELAY_MAX_SECONDS, Math.round(seconds)));
    if (delay === 0) {
      setCountdown(0);
      void startLlamaServer().finally(() => setCountdown(null));
      return;
    }

    const deadline = Date.now() + delay * 1000;
    setCountdown(delay);
    countdownTimer.current = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setCountdown(remaining);
      if (remaining === 0) {
        cancelScheduledLaunch();
        void startLlamaServer();
      }
    }, 250);
  }, [cancelScheduledLaunch, startLlamaServer]);

  useEffect(() => {
    if (!hydrated || startupChecked.current) return;
    startupChecked.current = true;
    if (
      appSettings.autoStartLlamaServer &&
      serverStatus !== 'ready' &&
      serverStatus !== 'generating'
    ) {
      scheduleLaunch(appSettings.llamaServerStartupDelaySeconds);
    }
  }, [hydrated, appSettings.autoStartLlamaServer, appSettings.llamaServerStartupDelaySeconds, serverStatus, scheduleLaunch]);

  useEffect(() => () => {
    if (countdownTimer.current) clearInterval(countdownTimer.current);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving]);

  const openSettings = () => {
    setAutoStart(appSettings.autoStartLlamaServer);
    setDelaySeconds(appSettings.llamaServerStartupDelaySeconds);
    setError('');
    setOpen(true);
  };

  const saveStartupSettings = async () => {
    const boundedDelay = Math.max(0, Math.min(STARTUP_DELAY_MAX_SECONDS, Math.round(delaySeconds)));
    updateAppSettings({
      autoStartLlamaServer: autoStart,
      llamaServerStartupDelaySeconds: boundedDelay,
    });
    setSaving(true);
    setError('');
    const result = await saveSettings();
    setSaving(false);
    if (!result.ok) {
      setError(result.error || 'Не удалось сохранить настройки автозапуска.');
      return false;
    }
    setDelaySeconds(boundedDelay);
    return true;
  };

  const handleSave = async () => {
    if (await saveStartupSettings()) setOpen(false);
  };

  const handleSaveAndSchedule = async () => {
    if (!(await saveStartupSettings())) return;
    setOpen(false);
    scheduleLaunch(delaySeconds);
  };

  const buttonTitle = countdown !== null
    ? `Запуск llama-server через ${countdown} сек. Нажмите, чтобы открыть настройки`
    : 'Настроить запуск llama-server';

  return (
    <>
      <button
        type="button"
        onClick={openSettings}
        title={buttonTitle}
        aria-label={buttonTitle}
        className={cn(
          'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70',
          countdown !== null || serverStatus === 'ready' || serverStatus === 'generating'
            ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
            : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/70',
        )}
      >
        {launching
          ? <LoaderCircle className="h-4 w-4 animate-spin" />
          : countdown !== null && countdown > 0
            ? <span className="font-mono text-[10px] font-bold tabular-nums">{countdown}</span>
            : <Play className="h-4 w-4 fill-current" />}
      </button>

      {open && createPortal(
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !saving) setOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="llama-startup-title"
            className="flex h-[min(680px,calc(100vh-32px))] w-full max-w-2xl flex-col overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
          >
            <header className="mb-5 flex items-start justify-between gap-3">
              <div>
                <h2 id="llama-startup-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Запуск llama-server
                </h2>
                <p className="mt-1 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
                  Настройте запуск после полной загрузки приложения. Перед запуском появится запрос системного разрешения.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                disabled={saving}
                aria-label="Закрыть настройки запуска"
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <label className="flex items-start gap-3 rounded-xl border border-zinc-200 p-3 dark:border-zinc-700">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(event) => setAutoStart(event.target.checked)}
                className="mt-0.5 accent-emerald-600"
              />
              <span>
                <span className="block text-sm font-medium text-zinc-800 dark:text-zinc-200">Автозапуск после загрузки приложения</span>
                <span className="mt-1 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">
                  Отсчёт начинается после загрузки настроек и списка моделей.
                </span>
              </span>
            </label>

            <label className="mt-4 block">
              <span className="flex items-center justify-between text-xs font-medium text-zinc-700 dark:text-zinc-300">
                Задержка запуска
                <span className="font-mono tabular-nums">{delaySeconds} сек.</span>
              </span>
              <input
                type="range"
                min={0}
                max={STARTUP_DELAY_MAX_SECONDS}
                step={1}
                value={delaySeconds}
                onChange={(event) => setDelaySeconds(Number(event.target.value))}
                className="mt-3 w-full accent-emerald-600"
              />
              <span className="mt-1 flex justify-between text-[10px] text-zinc-400">
                <span>Сразу</span>
                <span>5 минут</span>
              </span>
            </label>

            {countdown !== null && (
              <div className="mt-4 flex items-center justify-between rounded-lg bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                <span>Запуск через {countdown} сек.</span>
                <button type="button" onClick={cancelScheduledLaunch} className="font-medium hover:underline">
                  Отменить
                </button>
              </div>
            )}
            {error && <p role="alert" className="mt-3 text-xs text-rose-600 dark:text-rose-400">{error}</p>}

            <footer className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                {saving ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Сохранить
              </button>
              <button
                type="button"
                onClick={() => void handleSaveAndSchedule()}
                disabled={saving || launching}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Сохранить и запустить
              </button>
            </footer>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
