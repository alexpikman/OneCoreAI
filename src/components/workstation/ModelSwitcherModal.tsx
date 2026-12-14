import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, Cloud, Cpu, Download, Loader2, PackageCheck, Play, PlayCircle, Save, Server, X } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { FreeProviderProfile, LocalModel } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { NavigationRibbon } from '../layout/NavigationRibbon';
import { STARTUP_DELAY_MAX_SECONDS, useLlamaStartupState } from '../layout/LlamaStartupControl';

type LlamaCheckState = 'pending' | 'checking' | 'success' | 'error';

type LlamaCheckStep = {
  label: string;
  state: LlamaCheckState;
  detail?: string;
};

type LlamaServerChecks = {
  downloaded: boolean;
  installed: boolean;
  running: boolean;
  version: string | null;
  executablePath: string | null;
};

type LocalAiAppId = 'ollama' | 'lmstudio';
type LocalAiAppStatus = { installed: boolean; running: boolean; executablePath: string | null; displayName: string | null };
type LocalAiAppsStatus = Record<LocalAiAppId, LocalAiAppStatus>;

type ModelChoice =
  | { key: string; kind: 'gguf'; model: LocalModel; label: string }
  | { key: string; kind: 'provider'; provider: FreeProviderProfile; modelName: string; label: string };

const isGguf = (model: LocalModel) =>
  model.status === 'ready' && model.sourceType !== 'ollama' && model.filename.toLowerCase().endsWith('.gguf');

type ModalPage = 'llama' | 'startup' | 'ollama' | 'lmstudio' | 'cloud';

export const ModelSwitcherModal: React.FC = () => {
  const {
    localModels,
    refreshLocalModels,
    freeProviders,
    activeProviderId,
    activeModelId,
    serverStatus,
    appSettings,
    updateAppSettings,
    fetchProviderModels,
    updateFreeProvider,
    setActiveProvider,
    setModelCategory,
    saveSettings,
    refreshLlamaCppStatus,
    roles,
    activeRoleId,
    enabledRoleIds,
    setActiveRole,
  } = useOneCoreStore();
  const { countdown, launching, scheduleLaunch, cancelScheduledLaunch } = useLlamaStartupState();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<ModalPage>('llama');
  const [autoStart, setAutoStart] = useState(appSettings.autoStartLlamaServer);
  const [delaySeconds, setDelaySeconds] = useState(appSettings.llamaServerStartupDelaySeconds);
  const [startupSaving, setStartupSaving] = useState(false);
  const [startupSavedNotice, setStartupSavedNotice] = useState(false);
  const [startupError, setStartupError] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [connectingKey, setConnectingKey] = useState<string | null>(null);
  const [connectedKey, setConnectedKey] = useState<string | null>(null);
  const selectionLocked = useRef(false);
  const [expandedProviderId, setExpandedProviderId] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [checksFinished, setChecksFinished] = useState(false);
  const [llamaChecks, setLlamaChecks] = useState<LlamaServerChecks | null>(null);
  const [localAiAppsChecks, setLocalAiAppsChecks] = useState<LocalAiAppsStatus | null>(null);
  const [localAiAppsChecking, setLocalAiAppsChecking] = useState(false);
  const [installerBusy, setInstallerBusy] = useState<LocalAiAppId | null>(null);
  const [installerMessages, setInstallerMessages] = useState<Partial<Record<LocalAiAppId, string>>>({});
  const [checkSteps, setCheckSteps] = useState<LlamaCheckStep[]>([
    { label: 'Определение текущего состояния llama-server…', state: 'pending' },
    { label: 'Поиск системных файлов llama-server…', state: 'pending' },
    { label: 'Проверка установленных компонентов llama-server…', state: 'pending' },
    { label: 'Проверка состояния сервера…', state: 'pending' },
    { label: 'Проверка готовности к запуску…', state: 'pending' },
  ]);

  const inspectLlamaServer = useCallback(async () => {
    const initialSteps: LlamaCheckStep[] = [
      { label: 'Определение текущего состояния llama-server…', state: 'pending' },
      { label: 'Поиск системных файлов llama-server…', state: 'pending' },
      { label: 'Проверка установленных компонентов llama-server…', state: 'pending' },
      { label: 'Проверка состояния сервера…', state: 'pending' },
      { label: 'Запуск llama-server…', state: 'pending' },
    ];
    setChecksFinished(false);
    setLlamaChecks(null);
    setCheckSteps(initialSteps);
    let discoveredChecks: LlamaServerChecks | null = null;
    let runtimeWasRunning = false;
    const updateStep = (index: number, patch: Partial<LlamaCheckStep>) => {
      setCheckSteps((current) => current.map((step, stepIndex) =>
        stepIndex === index ? { ...step, ...patch } : step,
      ));
    };

    try {
      updateStep(0, { state: 'checking' });
      await refreshLocalModels();
      const initialResponse = await apiFetch('/api/models/llama-cpp/status');
      const initialStatus = await initialResponse.json() as { ok?: boolean; status?: string; error?: string };
      if (!initialResponse.ok || !initialStatus.ok) throw new Error(initialStatus.error || 'Не удалось определить состояние llama-server.');
      runtimeWasRunning = initialStatus.status === 'ready';
      updateStep(0, { state: 'success', detail: initialStatus.status === 'ready' ? 'Сервер уже запущен.' : 'Текущее состояние определено.' });

      updateStep(1, { state: 'checking' });
      const checksResponse = await apiFetch('/api/models/llama-cpp/checks');
      const checks = await checksResponse.json() as {
        ok?: boolean;
        downloaded?: boolean;
        installed?: boolean;
        running?: boolean;
        version?: string | null;
        executablePath?: string | null;
        error?: string;
      };
      if (!checksResponse.ok || !checks.ok) throw new Error(checks.error || 'Не удалось выполнить поиск системных файлов llama-server.');
      const installed = checks.installed === true;
      discoveredChecks = {
        downloaded: checks.downloaded === true,
        installed,
        running: checks.running === true || initialStatus.status === 'ready',
        version: checks.version ?? null,
        executablePath: checks.executablePath ?? null,
      };
      setLlamaChecks(discoveredChecks);
      const executableFound = Boolean(checks.executablePath && installed);
      updateStep(1, {
        state: executableFound ? 'success' : 'error',
        detail: executableFound ? checks.executablePath ?? undefined : 'Исполняемый файл llama-server не найден.',
      });

      updateStep(2, { state: 'checking' });
      updateStep(2, {
        state: installed ? 'success' : 'error',
        detail: installed ? checks.version || 'Компоненты llama-server установлены.' : 'Установленные компоненты llama-server не обнаружены.',
      });

      updateStep(3, { state: 'checking' });
      let running = checks.running === true || initialStatus.status === 'ready';
      updateStep(3, {
        state: 'success',
        detail: running ? 'Сервер запущен и отвечает.' : 'Сервер остановлен.',
      });

      updateStep(4, {
        state: 'success',
        detail: running
          ? 'Сервер уже работает.'
          : 'Проверка завершена. Для запуска используйте кнопку «Запуск».',
      });

      setLlamaChecks({
        downloaded: checks.downloaded === true,
        installed,
        running,
        version: checks.version ?? null,
        executablePath: checks.executablePath ?? null,
      });
      if (running) await refreshLlamaCppStatus();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Не удалось проверить llama-server.';
      setLlamaChecks(discoveredChecks
        ? { ...discoveredChecks, running: runtimeWasRunning || discoveredChecks.running }
        : { downloaded: false, installed: false, running: runtimeWasRunning, version: null, executablePath: null });
      setError(message);
      setCheckSteps((current) => current.map((step) =>
        step.state === 'checking' ? { ...step, state: 'error', detail: message } : step,
      ));
    } finally {
      setChecksFinished(true);
    }
  }, [refreshLocalModels, refreshLlamaCppStatus]);

  const inspectLocalAiApps = useCallback(async () => {
    setLocalAiAppsChecking(true);
    try {
      const response = await apiFetch('/api/models/local-apps/checks');
      const data = await response.json() as { ok?: boolean; apps?: LocalAiAppsStatus; error?: string };
      if (!response.ok || !data.ok || !data.apps) throw new Error(data.error || 'Не удалось проверить локальные приложения.');
      setLocalAiAppsChecks(data.apps);
      return data.apps;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось проверить локальные приложения.');
      return null;
    } finally {
      setLocalAiAppsChecking(false);
    }
  }, []);

  const downloadLocalAiApp = useCallback(async (app: LocalAiAppId) => {
    if (installerBusy) return;
    setInstallerBusy(app);
    setInstallerMessages((current) => ({ ...current, [app]: 'Скачивание официального установщика…' }));
    try {
      const response = await apiFetch(`/api/models/local-apps/${app}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await response.json() as { ok?: boolean; installerPath?: string; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось скачать установщик.');
      setInstallerMessages((current) => ({ ...current, [app]: `Установщик сохранён: ${data.installerPath || 'OneCoreAI\\installers'}` }));
    } catch (cause) {
      setInstallerMessages((current) => ({ ...current, [app]: cause instanceof Error ? cause.message : 'Не удалось скачать установщик.' }));
    } finally {
      setInstallerBusy(null);
    }
  }, [installerBusy]);

  useEffect(() => {
    const show = (event: Event) => {
      const detail = (event as CustomEvent<{ page?: ModalPage }>).detail;
      const requestedPage = detail?.page;
      const current = useOneCoreStore.getState();
      setOpen(true);
      setError('');
      setStartupError('');
      setStartupSavedNotice(false);
      setAutoStart(current.appSettings.autoStartLlamaServer);
      setDelaySeconds(current.appSettings.llamaServerStartupDelaySeconds);
      setPage(
        requestedPage && ['llama', 'startup', 'ollama', 'lmstudio', 'cloud'].includes(requestedPage)
          ? requestedPage
          : 'llama',
      );
      selectionLocked.current = false;
      setConnectedKey(null);
      const providersToCheck = current.freeProviders.filter(
        (provider) => provider.kind !== 'llama-cpp' && provider.enabled !== false
          && (provider.isLocal || provider.status === 'connected'),
      );
      void Promise.all(providersToCheck.map((provider) => fetchProviderModels(provider.id)));
      void inspectLocalAiApps();
      if (current.serverStatus === 'ready' || current.serverStatus === 'generating') {
        setLlamaChecks({ downloaded: true, installed: true, running: true, version: null, executablePath: null });
        setCheckSteps([
          { label: 'Сервер уже запущен', state: 'success', detail: 'Повторная проверка не требуется.' },
          { label: 'Исполняемый файл доступен', state: 'success' },
          { label: 'Компоненты llama-server доступны', state: 'success' },
          { label: 'Сервер отвечает', state: 'success' },
          { label: 'Автоматический запуск не требуется', state: 'success' },
        ]);
        setChecksFinished(true);
      } else {
        void inspectLlamaServer();
      }
    };
    window.addEventListener('onecore:open-model-switcher', show);
    return () => window.removeEventListener('onecore:open-model-switcher', show);
  }, [fetchProviderModels, inspectLlamaServer, inspectLocalAiApps]);

  const choices = useMemo<ModelChoice[]>(() => {
    const local: ModelChoice[] = (llamaChecks?.installed || llamaChecks?.running ? localModels.filter(isGguf) : []).map((model) => ({
      key: `gguf:${model.id}`,
      kind: 'gguf',
      model,
      label: model.name || model.filename,
    }));
    const providers: ModelChoice[] = freeProviders
      .filter((provider) => provider.kind !== 'llama-cpp' && provider.enabled !== false)
      .flatMap((provider) => provider.availableModels.map((modelName) => ({
        key: `provider:${provider.id}:${modelName}`,
        kind: 'provider' as const,
        provider,
        modelName,
        label: modelName,
      })));
    return [...local, ...providers];
  }, [localModels, freeProviders, llamaChecks]);

  const providerGroups = useMemo(() => {
    const groups = new Map<string, { id: string; name: string; choices: ModelChoice[] }>();
    freeProviders.filter((provider) => provider.enabled !== false).forEach((provider) => {
      const id = provider.kind === 'llama-cpp' ? 'llama-cpp' : provider.id;
      const label = provider.kind === 'llama-cpp' ? 'llama.cpp'
        : provider.kind === 'ollama' ? 'Ollama'
          : provider.kind === 'lmstudio' ? 'LM Studio' : provider.name;
      groups.set(id, {
        id,
        name: `${provider.isLocal ? 'Локальные модели' : 'Облачные модели'} · ${label}`,
        choices: [],
      });
    });
    choices.forEach((choice) => {
      const id = choice.kind === 'gguf' ? 'llama-cpp' : choice.provider.id;
      const group = groups.get(id);
      if (group) group.choices.push(choice);
    });
    return Array.from(groups.values());
  }, [choices, freeProviders]);

  useEffect(() => {
    if (!open || selectionLocked.current || busy) return;
    const active = choices.find((choice) =>
      choice.kind === 'gguf'
        ? choice.model.id === activeModelId && activeProviderId === freeProviders.find((provider) => provider.kind === 'llama-cpp')?.id
        : choice.provider.id === activeProviderId && choice.modelName === choice.provider.selectedModel,
    );
    setSelectedKey(active?.key ?? choices[0]?.key ?? '');
  }, [open, choices, activeModelId, activeProviderId, busy]);

  useEffect(() => {
    if (!open || !providerGroups.length) return;
    const activeGroup = providerGroups.find((group) => group.choices.some((choice) =>
      choice.kind === 'gguf'
        ? choice.model.id === activeModelId && activeProviderId === freeProviders.find((provider) => provider.kind === 'llama-cpp')?.id
        : choice.provider.id === activeProviderId && choice.modelName === choice.provider.selectedModel,
    ));
    setExpandedProviderId(activeGroup?.id ?? providerGroups[0].id);
  }, [open, providerGroups, activeModelId, activeProviderId, freeProviders]);

  const close = useCallback(() => {
    if (busy || startupSaving) return;
    setOpen(false);
    setError('');
    setStartupError('');
    setStartupSavedNotice(false);
  }, [busy, startupSaving]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  const saveStartupSettings = async () => {
    const boundedDelay = Math.max(0, Math.min(STARTUP_DELAY_MAX_SECONDS, Math.round(delaySeconds)));
    updateAppSettings({
      autoStartLlamaServer: autoStart,
      llamaServerStartupDelaySeconds: boundedDelay,
    });
    setStartupSaving(true);
    setStartupError('');
    setStartupSavedNotice(false);
    const result = await saveSettings();
    setStartupSaving(false);
    if (!result.ok) {
      setStartupError(result.error || 'Не удалось сохранить настройки автозапуска.');
      return null;
    }
    setDelaySeconds(boundedDelay);
    return boundedDelay;
  };

  const handleSaveStartup = async () => {
    const savedDelay = await saveStartupSettings();
    if (savedDelay !== null) {
      setStartupSavedNotice(true);
    }
  };

  const handleSaveAndScheduleStartup = async () => {
    const savedDelay = await saveStartupSettings();
    if (savedDelay === null) return;
    setOpen(false);
    scheduleLaunch(savedDelay);
  };

  const notify = (title: string, detail: string) => {
    useOneCoreStore.setState((state) => ({
      notifications: [
        { id: `model-switch-${Date.now()}`, title, detail, timestamp: new Date().toTimeString().slice(0, 8), read: false },
        ...state.notifications,
      ],
    }));
  };

  const connect = async () => {
    const choice = choices.find((item) => item.key === selectedKey);
    if (!choice || busy) return;

    const before = useOneCoreStore.getState();
    const previousProviderId = before.activeProviderId;
    const previousProvider = before.freeProviders.find((provider) => provider.id === previousProviderId);
    const previousModelName = previousProvider?.selectedModel || before.localModels.find((model) => model.id === before.activeModelId)?.filename || 'Не выбрана';
    const previousLlamaWasReady = before.serverStatus === 'ready' && previousProvider?.kind === 'llama-cpp';
    const llamaProvider = before.freeProviders.find((provider) => provider.kind === 'llama-cpp');

    selectionLocked.current = true;
    setSelectedKey(choice.key);
    setConnectingKey(choice.key);
    setConnectedKey(null);
    setBusy(true);
    setError('');
    try {
      if (choice.kind === 'gguf') {
        if (!llamaProvider) throw new Error('Провайдер llama.cpp не найден в настройках.');
        setStage('Активация GGUF-модели…');
        const activateResponse = await apiFetch(`/api/models/local/${encodeURIComponent(choice.model.id)}/activate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const activateData = await activateResponse.json() as { ok?: boolean; error?: string };
        if (!activateResponse.ok || !activateData.ok) {
          throw new Error(activateData.error || `HTTP ${activateResponse.status}`);
        }

        updateFreeProvider(llamaProvider.id, { selectedModel: choice.model.filename });
        setActiveProvider(llamaProvider.id);
        setModelCategory('llama-server');

        setStage('Сохранение выбора модели…');
        const saved = await saveSettings();
        if (!saved.ok) throw new Error(saved.error || 'Не удалось сохранить выбранную модель.');

        setStage('Запуск llama-server и загрузка GGUF-модели…');
        let startupPolling = true;
        const startupPollingPromise = (async () => {
          while (startupPolling) {
            try {
              const statusResponse = await apiFetch('/api/models/llama-cpp/status');
              if (statusResponse.ok) {
                const statusData = await statusResponse.json() as { status?: string };
                if (statusData.status === 'loading') {
                  setStage('Загрузка GGUF-модели в память llama-server…');
                } else if (statusData.status === 'ready') {
                  setStage('Модель загружена, завершаю подключение…');
                } else if (statusData.status === 'error') {
                  setStage('llama-server сообщил об ошибке запуска…');
                }
              }
            } catch {
              // The startup request remains authoritative if a status poll fails.
            }
            if (startupPolling) await new Promise<void>((resolve) => setTimeout(resolve, 1500));
          }
        })();
        let startData: { ok?: boolean; status?: string; error?: string } | null = null;
        let startResponseOk = false;
        try {
          const startResponse = await apiFetch('/api/models/llama-cpp/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          startResponseOk = startResponse.ok;
          startData = await startResponse.json() as { ok?: boolean; status?: string; error?: string };
        } finally {
          startupPolling = false;
          await startupPollingPromise;
        }
        if (!startResponseOk || !startData?.ok || startData.status !== 'ready') {
          throw new Error(startData?.error || 'llama-server не подтвердил готовность модели.');
        }
        await Promise.all([refreshLocalModels(), refreshLlamaCppStatus()]);
      } else {
        setStage('Проверка подключения к провайдеру…');
        const connected = await fetchProviderModels(choice.provider.id);
        const latestProvider = useOneCoreStore.getState().freeProviders.find((provider) => provider.id === choice.provider.id);
        if (!connected || !latestProvider?.availableModels.includes(choice.modelName)) {
          throw new Error(latestProvider?.lastCheckMessage || 'Модель больше не доступна у провайдера.');
        }
        updateFreeProvider(choice.provider.id, { selectedModel: choice.modelName });
        setActiveProvider(choice.provider.id);
        setStage('Сохранение выбора модели…');
        const saved = await saveSettings();
        if (!saved.ok) throw new Error(saved.error || 'Не удалось сохранить выбранную модель.');
      }

      notify('Модель изменена', `${previousModelName} → ${choice.label}`);
      setConnectedKey(choice.key);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Не удалось подключить модель.';
      setError(message);
      const current = useOneCoreStore.getState();
      if (choice.kind === 'gguf') {
        if (before.activeModelId && before.activeModelId !== choice.model.id) {
          await apiFetch(`/api/models/local/${encodeURIComponent(before.activeModelId)}/activate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
        }
        const currentLlama = current.freeProviders.find((provider) => provider.kind === 'llama-cpp');
        if (currentLlama && llamaProvider) updateFreeProvider(currentLlama.id, { selectedModel: llamaProvider.selectedModel });
      } else {
        updateFreeProvider(choice.provider.id, { selectedModel: choice.provider.selectedModel });
      }
      if (previousProvider) setActiveProvider(previousProviderId);
      const rollback = await saveSettings();
      if (!rollback.ok) notify('Ошибка восстановления настроек модели', rollback.error || message);
      if (previousLlamaWasReady) {
        const restoreResponse = await apiFetch('/api/models/llama-cpp/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (!restoreResponse.ok) notify('Не удалось восстановить предыдущую модель', 'llama-server не запустился после отката.');
      }
      notify('Не удалось подключить модель', message);
    } finally {
      setBusy(false);
      setConnectingKey(null);
      setStage('');
    }
  };

  const cloudGroups = providerGroups.filter((group) =>
    group.id !== 'llama-cpp' && !freeProviders.find((provider) => provider.id === group.id)?.isLocal,
  );
  const cloudProviders = freeProviders.filter((provider) => provider.kind !== 'llama-cpp' && !provider.isLocal && provider.enabled !== false);
  const cloudStatus = cloudProviders.some((provider) => provider.status === 'connected') ? 'connected' : cloudProviders.some((provider) => provider.status === 'checking') ? 'checking' : 'error';
  const llamaGroups = providerGroups.filter((group) => group.id === 'llama-cpp');
  const ollamaGroups = providerGroups.filter((group) => freeProviders.some((provider) => provider.id === group.id && provider.kind === 'ollama'));
  const lmStudioGroups = providerGroups.filter((group) => freeProviders.some((provider) => provider.id === group.id && provider.kind === 'lmstudio'));
  const pageGroups = page === 'llama' ? llamaGroups : page === 'ollama' ? ollamaGroups : page === 'lmstudio' ? lmStudioGroups : cloudGroups;
  const statusIconClass = (status: 'connected' | 'checking' | 'error') => status === 'connected' ? 'text-emerald-500' : status === 'checking' ? 'animate-pulse text-amber-500' : 'text-rose-500';
  const renderProviderGroups = (groups: typeof providerGroups) => groups.length ? groups.map((group) => {
    const expanded = expandedProviderId === group.id;
    const groupHasSelection = group.choices.some((choice) => choice.key === selectedKey);
    const groupHasActive = group.choices.some((choice) => choice.kind === 'gguf'
      ? choice.model.id === activeModelId && activeProviderId === 'prov-llama-cpp'
      : choice.provider.id === activeProviderId && choice.modelName === choice.provider.selectedModel);
    return (
      <section key={group.id} className="overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800">
        <button type="button" disabled={busy} aria-expanded={expanded} onClick={() => setExpandedProviderId(expanded ? '' : group.id)} className="flex w-full items-center gap-3 px-3 py-3 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">{group.name}</span>
            <span className="mt-0.5 block text-[10px] text-zinc-500 dark:text-zinc-400">{group.choices.length} моделей</span>
          </span>
          {groupHasActive
            ? <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">Активен</span>
            : <span className="text-[10px] text-zinc-400 dark:text-zinc-500">Неактивен</span>}
          {groupHasSelection && !groupHasActive && <span className="text-[10px] text-blue-600 dark:text-blue-400">Выбрано</span>}
          <span className="text-zinc-400"><span className={`inline-block transition-transform ${expanded ? 'rotate-180' : ''}`}>⌄</span></span>
        </button>
        {expanded && <div className="space-y-1 border-t border-zinc-200 p-2 dark:border-zinc-800">
          {group.choices.length === 0
            ? <p className="px-2 py-3 text-[10px] text-zinc-500 dark:text-zinc-400">Модели не обнаружены. Проверьте подключение провайдера.</p>
            : group.choices.map((choice) => {
              const selected = selectedKey === choice.key;
              const active = choice.kind === 'gguf'
                ? choice.model.id === activeModelId && activeProviderId === 'prov-llama-cpp'
                : choice.provider.id === activeProviderId && choice.modelName === choice.provider.selectedModel;
              return <button key={choice.key} type="button" disabled={busy} onClick={() => { selectionLocked.current = true; setSelectedKey(choice.key); setConnectedKey(null); }} className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${selected ? 'border-blue-400 bg-blue-50 dark:border-blue-500/60 dark:bg-blue-500/10' : 'border-transparent hover:bg-zinc-50 dark:hover:bg-zinc-800/60'}`}>
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-blue-500 bg-blue-500 text-white' : 'border-zinc-300 dark:border-zinc-600'}`}>{selected && <Check className="h-3 w-3" />}</span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">{choice.label}</span>
                {connectingKey === choice.key ? <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">Подключение…</span> : connectedKey === choice.key || active ? <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">Активная</span> : null}
              </button>;
            })}
        </div>}
      </section>
    );
  }) : <p className="px-3 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">Нет доступных моделей у этого типа провайдеров.</p>;

  const renderFlatChoices = (groups: typeof providerGroups) => {
    const choices = groups.flatMap((group) => group.choices);
    if (!choices.length) return <p className="px-3 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">Нет доступных локальных моделей.</p>;
    return <div className="space-y-1">{choices.map((choice) => {
      const selected = selectedKey === choice.key;
      const active = choice.kind === 'gguf'
        ? choice.model.id === activeModelId && activeProviderId === 'prov-llama-cpp'
        : choice.provider.id === activeProviderId && choice.modelName === choice.provider.selectedModel;
      return <button key={choice.key} type="button" disabled={busy} onClick={() => { selectionLocked.current = true; setSelectedKey(choice.key); setConnectedKey(null); }} className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition ${selected ? 'border-blue-400 bg-blue-50 dark:border-blue-500/60 dark:bg-blue-500/10' : 'border-zinc-200 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:bg-zinc-800/60'}`}>
        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${selected ? 'border-blue-500 bg-blue-500 text-white' : 'border-zinc-300 dark:border-zinc-600'}`}>{selected && <Check className="h-3 w-3" />}</span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">{choice.label}</span>
        {connectingKey === choice.key ? <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">Подключение…</span> : connectedKey === choice.key || active ? <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">Активная</span> : null}
      </button>;
    })}</div>;
  };

  const renderLocalAiAppStatus = (app: LocalAiAppId, label: string) => {
    const status = localAiAppsChecks?.[app];
    const states = [
      { key: 'installed', label: 'УСТАНОВЛЕН', value: status?.installed },
      { key: 'running', label: 'ЗАПУЩЕН', value: status?.running },
    ] as const;
    return <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
      <div className="mb-3 grid grid-cols-2 gap-2">
        {states.map(({ key, label: stateLabel, value }) => {
          const Icon = localAiAppsChecking ? Loader2 : value ? CheckCircle2 : AlertCircle;
          const stateClass = localAiAppsChecking ? 'animate-spin text-amber-500' : value
            ? 'text-emerald-600 drop-shadow-[0_0_7px_rgba(16,185,129,0.55)] dark:text-emerald-400'
            : 'text-rose-600 dark:text-rose-400';
          return <div key={key} className="flex flex-col items-center gap-1 rounded-lg bg-zinc-50 px-2 py-2 dark:bg-zinc-900/70">
            <span className="text-[9px] font-semibold tracking-wide text-zinc-500 dark:text-zinc-400">{stateLabel}</span>
            <Icon className={`h-5 w-5 transition-colors ${stateClass}`} aria-label={value === true ? `${stateLabel}: успешно` : value === false ? `${stateLabel}: не выполнено` : `${stateLabel}: проверяется`} />
          </div>;
        })}
      </div>
      {!localAiAppsChecking && !status?.installed && <button type="button" onClick={() => void downloadLocalAiApp(app)} disabled={installerBusy !== null} className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-[10px] font-semibold text-blue-700 transition hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-300 dark:hover:bg-blue-950/50">
        {installerBusy === app ? <><Loader2 className="mr-1 inline h-3 w-3 animate-spin" />Скачивание…</> : `Скачать установщик ${label}`}
      </button>}
      {installerMessages[app] && <p className="mt-2 break-all text-[10px] text-zinc-500 dark:text-zinc-400">{installerMessages[app]}</p>}
      {status?.executablePath && <p className="mt-2 truncate text-[10px] text-zinc-500 dark:text-zinc-400" title={status.executablePath}>{status.executablePath}</p>}
    </div>;
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="model-switcher-title" className="flex h-[min(680px,calc(100vh-32px))] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-[#12161d]">
        <header className="border-b border-zinc-200 dark:border-zinc-800">
          <div className="flex items-start justify-between gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <h2 id="model-switcher-title" className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Параметры основного Агента «OneCoreAI»
              </h2>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label htmlFor="model-switcher-role-select" className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  Роль агента
                </label>
                <select
                  id="model-switcher-role-select"
                  aria-label="Роль агента"
                  value={enabledRoleIds.length === 0 ? 'general-agent' : activeRoleId}
                  onChange={(event) => setActiveRole(event.target.value)}
                  className="w-full max-w-xs rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                >
                  <option value="general-agent">Основной агент</option>
                  {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                </select>
              </div>
            </div>
            <button type="button" onClick={close} disabled={busy || startupSaving} aria-label="Закрыть" className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="border-t border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
            <NavigationRibbon
              ariaLabel="Разделы параметров агента и моделей"
              items={[
                { id: 'llama', label: 'Локальный сервер', icon: <Server className={`h-3.5 w-3.5 ${llamaChecks?.running ? 'text-emerald-500' : checksFinished ? 'text-rose-500' : 'animate-pulse text-amber-500'}`} /> },
                {
                  id: 'startup',
                  label: 'Запуск',
                  ariaLabel: 'Запуск llama-server',
                  icon: (
                    <Play
                      className={`h-3.5 w-3.5 ${
                        launching
                          ? 'animate-pulse text-amber-500'
                          : countdown !== null || serverStatus === 'ready' || serverStatus === 'generating'
                            ? 'text-emerald-500'
                            : appSettings.autoStartLlamaServer
                              ? 'text-blue-500'
                              : 'text-zinc-400'
                      }`}
                    />
                  ),
                },
                { id: 'ollama', label: 'Ollama', icon: <Cpu className={`h-3.5 w-3.5 ${localAiAppsChecking ? 'animate-pulse text-amber-500' : localAiAppsChecks?.ollama.running ? 'text-emerald-500' : localAiAppsChecks?.ollama.installed ? 'text-amber-500' : 'text-rose-500'}`} /> },
                { id: 'lmstudio', label: 'LM Studio', icon: <Cpu className={`h-3.5 w-3.5 ${localAiAppsChecking ? 'animate-pulse text-amber-500' : localAiAppsChecks?.lmstudio.running ? 'text-emerald-500' : localAiAppsChecks?.lmstudio.installed ? 'text-amber-500' : 'text-rose-500'}`} /> },
                { id: 'cloud', label: 'Облачные модели', icon: <Cloud className={`h-3.5 w-3.5 ${statusIconClass(cloudStatus)}`} /> },
              ]}
              selectedId={page}
              onSelect={(id) => {
                setPage(id as ModalPage);
                setStartupSavedNotice(false);
              }}
            />
          </div>
        </header>
        {page === 'llama' && <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="mb-3 flex min-h-5 items-center justify-between gap-2 text-[10px]" role="status" aria-live="polite">
            {!checksFinished ? (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-500" />
                <span className="text-zinc-600 dark:text-zinc-400">
                  Статус проверки: {checkSteps.find((step) => step.state === 'checking')?.label ?? checkSteps[0]?.label}
                </span>
              </>
            ) : checkSteps.some((step) => step.state === 'error') ? (
              <>
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                <span className="text-rose-600 dark:text-rose-400">Статус проверки: Проверка завершена с ошибками</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <span className="text-emerald-600 dark:text-emerald-400">Статус проверки: Проверка завершена</span>
              </>
            )}
            <button type="button" onClick={() => { void inspectLlamaServer(); void inspectLocalAiApps(); }} disabled={busy || checkSteps.some((step) => step.state === 'checking')} className="shrink-0 rounded-lg border border-zinc-200 px-2.5 py-1.5 font-semibold text-zinc-600 transition hover:border-blue-400 hover:text-blue-600 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:text-blue-400">
              Проверить или Обновить
            </button>
          </div>
          <div className="mb-3 grid grid-cols-3 gap-2">
            {([
              { key: 'downloaded', label: 'СКАЧАН', Icon: Download },
              { key: 'installed', label: 'УСТАНОВЛЕН', Icon: PackageCheck },
              { key: 'running', label: 'ЗАПУЩЕН', Icon: PlayCircle },
            ] as const).map(({ key, label, Icon }) => {
              const value = llamaChecks?.[key];
              const checking = checkSteps.some((step) => step.state === 'checking');
              const stateClass = value === true
                ? 'text-emerald-600 drop-shadow-[0_0_7px_rgba(16,185,129,0.55)] dark:text-emerald-400'
                : value === false
                  ? 'text-rose-600 dark:text-rose-400'
                  : checking
                    ? 'animate-pulse text-amber-500 drop-shadow-[0_0_8px_rgba(245,158,11,0.65)]'
                    : 'text-zinc-300 opacity-60 dark:text-zinc-600';
              return (
                <div key={key} className="flex flex-col items-center gap-1 rounded-lg bg-zinc-50 px-2 py-2 dark:bg-zinc-900/70">
                  <span className="text-[9px] font-semibold tracking-wide text-zinc-500 dark:text-zinc-400">{label}</span>
                  <Icon className={`h-5 w-5 transition-colors ${stateClass}`} aria-label={value === true ? `${label}: успешно` : value === false ? `${label}: не выполнено` : `${label}: проверяется`} />
                </div>
              );
            })}
          </div>
        </div>}
        {page === 'llama' && <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{!checksFinished ? <div className="flex items-center justify-center gap-2 px-3 py-8 text-xs text-zinc-500 dark:text-zinc-400"><Loader2 className="h-4 w-4 animate-spin" />Определение доступных моделей…</div> : renderFlatChoices(llamaGroups)}</div>}
        {page === 'startup' && (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <div className="flex items-start justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="min-w-0">
                <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Запуск llama-server</h3>
                <p className="mt-1 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
                  Настройте автоматический запуск после полной загрузки приложения или выполните ручной старт сервера.
                </p>
              </div>
              <span
                className={`shrink-0 rounded-md px-2 py-1 text-[10px] font-semibold ${
                  launching
                    ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                    : countdown !== null
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : serverStatus === 'ready' || serverStatus === 'generating'
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'bg-zinc-200/70 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                }`}
              >
                {launching
                  ? 'Запуск…'
                  : countdown !== null
                    ? `Через ${countdown} сек.`
                    : serverStatus === 'ready' || serverStatus === 'generating'
                      ? 'Запущен'
                      : 'Остановлен'}
              </span>
            </div>

            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-zinc-200 px-4 py-3.5 transition-colors hover:bg-zinc-50/70 dark:border-zinc-800 dark:hover:bg-zinc-900/40">
              <input
                type="checkbox"
                checked={autoStart}
                onChange={(event) => {
                  setAutoStart(event.target.checked);
                  setStartupSavedNotice(false);
                }}
                className="mt-0.5 accent-emerald-600"
              />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                  Автозапуск после загрузки приложения
                </span>
                <span className="mt-1 block text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
                  Отсчёт начинается после загрузки настроек и списка моделей.
                </span>
              </span>
            </label>

            <label className="block rounded-xl border border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
              <span className="flex items-center justify-between text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Задержка запуска
                <span className="font-mono text-xs tabular-nums text-zinc-700 dark:text-zinc-300">{delaySeconds} сек.</span>
              </span>
              <input
                type="range"
                min={0}
                max={STARTUP_DELAY_MAX_SECONDS}
                step={1}
                value={delaySeconds}
                onChange={(event) => {
                  setDelaySeconds(Number(event.target.value));
                  setStartupSavedNotice(false);
                }}
                className="mt-3 w-full accent-emerald-600"
              />
              <span className="mt-1 flex justify-between text-[10px] text-zinc-400">
                <span>Сразу</span>
                <span>5 минут</span>
              </span>
            </label>

            {countdown !== null && (
              <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                <span>Запуск через {countdown} сек.</span>
                <button type="button" onClick={cancelScheduledLaunch} className="font-semibold hover:underline">
                  Отменить
                </button>
              </div>
            )}
          </div>
        )}
        {page === 'ollama' && <><div className="shrink-0">{renderLocalAiAppStatus('ollama', 'Ollama')}</div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{renderProviderGroups(ollamaGroups)}</div></>}
        {page === 'lmstudio' && <><div className="shrink-0">{renderLocalAiAppStatus('lmstudio', 'LM Studio')}</div><div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">{renderProviderGroups(lmStudioGroups)}</div></>}
        {page === 'cloud' && <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">{renderProviderGroups(cloudGroups)}</div>}
        {(page === 'startup' ? startupError : error) && (
          <p role="alert" className="border-t border-rose-200 px-5 py-3 text-xs text-rose-600 dark:border-rose-900/60 dark:text-rose-400">
            {page === 'startup' ? startupError : error}
          </p>
        )}
        {page === 'startup' ? (
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 px-5 py-4 dark:border-zinc-800">
            <span className={`min-w-0 truncate text-[11px] ${startupSavedNotice ? 'font-medium text-emerald-600 dark:text-emerald-400' : 'text-zinc-500 dark:text-zinc-400'}`}>
              {startupSavedNotice ? 'Настройки запуска сохранены' : 'Параметры автозапуска локального сервера'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSaveStartup()}
                disabled={startupSaving || busy}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                {startupSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                Сохранить
              </button>
              <button
                type="button"
                onClick={() => void handleSaveAndScheduleStartup()}
                disabled={startupSaving || launching || busy}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Сохранить и запустить
              </button>
            </div>
          </footer>
        ) : (
          <footer className="flex items-center justify-between gap-3 border-t border-zinc-200 px-5 py-4 dark:border-zinc-800">
            <span className="min-w-0 truncate text-[11px] text-zinc-500 dark:text-zinc-400">{busy ? stage : 'Выберите модель из доступного списка'}</span>
            <button type="button" onClick={() => void connect()} disabled={busy || !selectedKey || !pageGroups.some((group) => group.choices.some((choice) => choice.key === selectedKey))} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-[10px] font-bold tracking-[0.12em] text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-55">
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{busy ? 'ПОДКЛЮЧЕНИЕ…' : 'ПОДКЛЮЧИТЬ МОДЕЛЬ'}
            </button>
          </footer>
        )}
      </section>
    </div>
  );
};
