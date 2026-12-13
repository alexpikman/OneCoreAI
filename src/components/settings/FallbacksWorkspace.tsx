import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  MessageSquare,
  Play,
  RefreshCw,
  ShieldAlert,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import {
  getOrderedProviderModels,
  isModelEnabledForFallback,
} from '../../data/providerModelFallback';
import {
  isModelFreeOnProvider,
  isProviderFreeTier,
  getDocumentedModelQuotaSpec,
} from '../../data/freeProviderQuotas';
import type {
  FreeProviderProfile,
  ProviderFallbackCheckResult,
  ProviderModelFallbackCheck,
  ProviderQuotaAlertChannel,
  ProviderQuotaSnapshot,
} from '../../types/onecore';
import { cn } from '../../utils/cn';

interface FallbackEntry {
  provider: FreeProviderProfile;
  scope: 'primary' | 'subagent' | 'role_profile';
  scopeLabel: string;
  roleId?: string;
}

const THRESHOLD_PRESETS = [10, 20, 30, 50] as const;

const ALERT_CHANNEL_OPTIONS: Array<{
  key: ProviderQuotaAlertChannel;
  label: string;
  description: string;
}> = [
  {
    key: 'toast',
    label: 'Всплывающие уведомления (Toast)',
    description: 'Показывать предупреждение поверх окна приложения сразу после проверки или ответа модели.',
  },
  {
    key: 'tray',
    label: 'Монитор в шапке (трей)',
    description: 'Добавлять непрочитанное уведомление со счётчиком на кнопку «Монитор».',
  },
  {
    key: 'banner',
    label: 'Баннер предупреждения на странице',
    description: 'Показывать заметный блок над списком провайдеров, если квота подходит к концу.',
  },
  {
    key: 'sound',
    label: 'Звуковой сигнал',
    description: 'Воспроизводить короткий звуковой сигнал в браузере при достижении порога.',
  },
  {
    key: 'journal',
    label: 'Журнал операций агента',
    description: 'Фиксировать события снижения и исчерпания квоты в серверном журнале операций.',
  },
];

function formatRelativeOrTime(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatRemainingQuotaSummary(quota?: ProviderQuotaSnapshot | null): string | null {
  if (!quota) return null;
  if (quota.status === 'unlimited') return 'Без лимитов';
  if (quota.rateLimit?.requestsRemaining !== null && quota.rateLimit?.requestsRemaining !== undefined) {
    const reqText = quota.rateLimit.requestsLimit !== null
      ? `Запросов: ${quota.rateLimit.requestsRemaining} / ${quota.rateLimit.requestsLimit}`
      : `Осталось запросов: ${quota.rateLimit.requestsRemaining}`;
    if (quota.rateLimit.tokensRemaining !== null && quota.rateLimit.tokensRemaining !== undefined) {
      const tokText = quota.rateLimit.tokensLimit !== null
        ? `Токенов: ${quota.rateLimit.tokensRemaining} / ${quota.rateLimit.tokensLimit}`
        : `Осталось токенов: ${quota.rateLimit.tokensRemaining}`;
      return `${reqText} · ${tokText}`;
    }
    return reqText;
  }
  if (quota.rateLimit?.tokensRemaining !== null && quota.rateLimit?.tokensRemaining !== undefined) {
    return quota.rateLimit.tokensLimit !== null
      ? `Токенов: ${quota.rateLimit.tokensRemaining} / ${quota.rateLimit.tokensLimit}`
      : `Осталось токенов: ${quota.rateLimit.tokensRemaining}`;
  }
  if (quota.remainingValue !== null && quota.remainingValue !== undefined) {
    if (quota.unit === 'usd' || quota.unit === 'cny' || quota.unit === 'credits') {
      const cur = quota.currency || (quota.unit === 'cny' ? 'CNY' : 'USD');
      return quota.limitValue !== null
        ? `Остаток: ${quota.remainingValue.toFixed(2)} из ${quota.limitValue.toFixed(2)} ${cur}`
        : `Остаток: ${quota.remainingValue.toFixed(2)} ${cur}`;
    }
    return quota.limitValue !== null
      ? `Остаток: ${quota.remainingValue} из ${quota.limitValue}`
      : `Остаток: ${quota.remainingValue}`;
  }
  if (quota.remainingPercent !== null && quota.remainingPercent !== undefined) {
    return `Остаток: ${Math.round(quota.remainingPercent)}%`;
  }
  return null;
}

function getQuotaIndicatorMeta(
  provider: FreeProviderProfile,
  check?: ProviderFallbackCheckResult,
): {
  tone: 'emerald' | 'amber' | 'rose' | 'zinc';
  text: string;
} {
  if (provider.enabled === false) {
    return { tone: 'zinc', text: 'Квота: выкл.' };
  }
  if (provider.isLocal) {
    return { tone: 'emerald', text: 'Квота: без лимитов' };
  }
  const quota = check?.quota;
  if (!quota) {
    return { tone: 'zinc', text: 'Квота: не проверена' };
  }
  if (quota.status === 'exhausted' || check?.quotaAvailable === false && quota.status !== 'unavailable') {
    return { tone: 'rose', text: 'Квота: исчерпана' };
  }
  if (quota.status === 'warning') {
    return {
      tone: 'amber',
      text: quota.remainingPercent !== null
        ? `Квота: ${Math.round(quota.remainingPercent)}%`
        : 'Квота: заканчивается',
    };
  }
  if (quota.status === 'ok' || quota.status === 'unlimited' || check?.quotaAvailable === true) {
    if (quota.remainingPercent !== null) {
      return { tone: 'emerald', text: `Квота: ${Math.round(quota.remainingPercent)}%` };
    }
    return { tone: 'emerald', text: 'Квота: доступна' };
  }
  if (quota.status === 'unavailable') {
    return { tone: 'rose', text: 'Квота: недоступна' };
  }
  return { tone: 'zinc', text: 'Квота: не проверена' };
}

function getModelCheckMeta(modelCheck?: ProviderModelFallbackCheck): {
  tone: 'emerald' | 'amber' | 'rose' | 'zinc';
  label: string;
} {
  if (!modelCheck || modelCheck.status === 'untested') {
    return { tone: 'zinc', label: 'Не тестировалась' };
  }
  if (modelCheck.status === 'available') {
    return {
      tone: 'emerald',
      label: modelCheck.latencyMs ? `Доступна · ${modelCheck.latencyMs} мс` : 'Доступна',
    };
  }
  if (modelCheck.status === 'rate_limited') {
    return { tone: 'amber', label: `Лимит (HTTP ${modelCheck.httpStatus ?? 429})` };
  }
  if (modelCheck.status === 'exhausted') {
    return { tone: 'rose', label: `Квота исчерпана (HTTP ${modelCheck.httpStatus ?? 429})` };
  }
  if (modelCheck.status === 'unsupported') {
    return { tone: 'zinc', label: 'Нет /chat/completions' };
  }
  return {
    tone: 'rose',
    label: modelCheck.httpStatus ? `Ошибка HTTP ${modelCheck.httpStatus}` : 'Ошибка проверки',
  };
}

export const FallbacksWorkspace: React.FC = () => {
  const {
    freeProviders,
    subagentConfig,
    providerFallbackOrder,
    setProviderFallbackOrder,
    reorderProviderFallbackModels,
    toggleModelFallbackEnabled,
    activateFallbackModel,
    activeProviderId,
    providerQuotaAlerts,
    updateProviderQuotaAlerts,
    fallbackChecksByProviderId,
    fallbackCheckLoadingIds,
    fallbackCheckingAll,
    fallbackBannerDismissed,
    dismissFallbackQuotaBanner,
    refreshFallbackStatus,
    checkFallbackProviderAvailability,
    checkAllFallbackProvidersAvailability,
    testQuotaAlertChannels,
    saveSettings,
  } = useOneCoreStore();

  const [thresholdDraft, setThresholdDraft] = useState(String(providerQuotaAlerts.thresholdPercent));
  const [balanceDraft, setBalanceDraft] = useState(String(providerQuotaAlerts.lowBalanceThresholdUsd));
  const [savingAlerts, setSavingAlerts] = useState(false);
  const [expandedModelsByProvider, setExpandedModelsByProvider] = useState<Record<string, boolean>>({});
  const [checkingModelKey, setCheckingModelKey] = useState<string | null>(null);

  useEffect(() => {
    setThresholdDraft(String(providerQuotaAlerts.thresholdPercent));
  }, [providerQuotaAlerts.thresholdPercent]);

  useEffect(() => {
    setBalanceDraft(String(providerQuotaAlerts.lowBalanceThresholdUsd));
  }, [providerQuotaAlerts.lowBalanceThresholdUsd]);

  useEffect(() => {
    void refreshFallbackStatus();
  }, []);

  const fallbackEntriesMap = new Map<string, FallbackEntry>();
  for (const provider of freeProviders) {
    if (!fallbackEntriesMap.has(provider.id)) {
      fallbackEntriesMap.set(provider.id, {
        provider,
        scope: 'primary',
        scopeLabel: 'Основной',
      });
    }
  }
  for (const provider of subagentConfig.providers ?? []) {
    if (!fallbackEntriesMap.has(provider.id)) {
      fallbackEntriesMap.set(provider.id, {
        provider,
        scope: 'subagent',
        scopeLabel: 'Субагенты',
      });
    }
  }
  for (const [roleId, profile] of Object.entries(subagentConfig.providerProfilesByRole ?? {})) {
    for (const provider of profile.providers ?? []) {
      if (!fallbackEntriesMap.has(provider.id)) {
        fallbackEntriesMap.set(provider.id, {
          provider,
          scope: 'role_profile',
          scopeLabel: 'Профиль роли',
          roleId,
        });
      }
    }
  }

  const orderedEntries: FallbackEntry[] = [
    ...providerFallbackOrder.flatMap((id) => {
      const entry = fallbackEntriesMap.get(id);
      return entry ? [entry] : [];
    }),
    ...[...fallbackEntriesMap.values()].filter((entry) => !providerFallbackOrder.includes(entry.provider.id)),
  ];

  const moveFallbackProvider = async (providerId: string, direction: -1 | 1) => {
    const currentIndex = orderedEntries.findIndex((entry) => entry.provider.id === providerId);
    const nextIndex = currentIndex + direction;
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= orderedEntries.length) return;
    const nextOrder = orderedEntries.map((entry) => entry.provider.id);
    [nextOrder[currentIndex], nextOrder[nextIndex]] = [nextOrder[nextIndex], nextOrder[currentIndex]];
    setProviderFallbackOrder(nextOrder);
    await saveSettings();
  };

  const moveProviderModel = async (
    entry: FallbackEntry,
    orderedModels: string[],
    modelIndex: number,
    direction: -1 | 1,
  ) => {
    const nextIndex = modelIndex + direction;
    if (modelIndex < 0 || nextIndex < 0 || nextIndex >= orderedModels.length) return;
    const nextOrder = [...orderedModels];
    [nextOrder[modelIndex], nextOrder[nextIndex]] = [nextOrder[nextIndex], nextOrder[modelIndex]];
    reorderProviderFallbackModels(entry.provider.id, entry.scope, nextOrder, entry.roleId);
    await saveSettings();
  };

  const handleToggleModelAutoFallback = async (entry: FallbackEntry, modelName: string) => {
    toggleModelFallbackEnabled(entry.provider.id, entry.scope, modelName, entry.roleId);
    await saveSettings();
  };

  const handleTestSingleModel = async (entry: FallbackEntry, modelName: string) => {
    const key = `${entry.provider.id}::${modelName}`;
    setCheckingModelKey(key);
    try {
      await checkFallbackProviderAvailability(entry.provider.id, entry.scope, {
        roleId: entry.roleId,
        model: modelName,
      });
    } finally {
      setCheckingModelKey((prev) => (prev === key ? null : prev));
    }
  };

  const persistAlertPatch = async (
    patch: Parameters<typeof updateProviderQuotaAlerts>[0],
  ) => {
    updateProviderQuotaAlerts(patch);
    setSavingAlerts(true);
    try {
      await saveSettings();
    } finally {
      setSavingAlerts(false);
    }
  };

  const commitNumericThresholds = async () => {
    const parsedPct = Number(thresholdDraft);
    const parsedUsd = Number(balanceDraft);
    const nextPct = Number.isFinite(parsedPct) ? Math.max(1, Math.min(95, Math.round(parsedPct))) : providerQuotaAlerts.thresholdPercent;
    const nextUsd = Number.isFinite(parsedUsd) ? Math.max(0, Math.min(100000, Number(parsedUsd.toFixed(2)))) : providerQuotaAlerts.lowBalanceThresholdUsd;
    if (
      nextPct === providerQuotaAlerts.thresholdPercent &&
      nextUsd === providerQuotaAlerts.lowBalanceThresholdUsd
    ) {
      return;
    }
    await persistAlertPatch({
      thresholdPercent: nextPct,
      lowBalanceThresholdUsd: nextUsd,
    });
  };

  const alertedEntries = orderedEntries
    .map((entry) => ({ entry, check: fallbackChecksByProviderId[entry.provider.id] }))
    .filter(
      (item): item is { entry: FallbackEntry; check: ProviderFallbackCheckResult } =>
        Boolean(item.check?.alertTriggered && item.check.alertSeverity !== 'none'),
    );

  const availableCount = orderedEntries.filter(({ provider }) => {
    const check = fallbackChecksByProviderId[provider.id];
    if (check) return check.available;
    return provider.enabled !== false && provider.status === 'connected';
  }).length;

  const quotaAvailableCount = orderedEntries.filter(({ provider }) => {
    if (provider.enabled === false) return false;
    if (provider.isLocal) return true;
    const check = fallbackChecksByProviderId[provider.id];
    if (!check) return false;
    return check.quotaAvailable === true || check.quota.status === 'ok' || check.quota.status === 'warning' || check.quota.status === 'unlimited';
  }).length;

  return (
    <div className="space-y-5">
      {providerQuotaAlerts.enabled &&
        providerQuotaAlerts.channels.banner &&
        !fallbackBannerDismissed &&
        alertedEntries.length > 0 && (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-50/80 px-4 py-3 text-xs text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-100"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">
                  Приближение к исчерпанию квоты ({alertedEntries.length})
                </p>
                <ul className="space-y-0.5 text-[11px] text-amber-900/90 dark:text-amber-200/90">
                  {alertedEntries.map(({ entry, check }) => (
                    <li key={entry.provider.id}>
                      <strong>{entry.provider.name}</strong>: {check.alertMessage || check.quota.label}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <button
              type="button"
              onClick={dismissFallbackQuotaBanner}
              aria-label="Скрыть баннер о квоте"
              className="rounded-md p-1 text-amber-700 transition hover:bg-amber-200/60 dark:text-amber-300 dark:hover:bg-amber-900/50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Порядок резервных провайдеров, моделей и квоты
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              Маршрутизатор выбирает провайдеры и модели внутри них в заданном порядке, учитывая включённость для автозамены и остаток квоты по тестовым сообщениям.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
              {orderedEntries.length} пров. · доступно: {availableCount} · квота: {quotaAvailableCount}
            </span>
            <button
              type="button"
              disabled={fallbackCheckingAll || orderedEntries.length === 0}
              onClick={() =>
                void checkAllFallbackProvidersAvailability(orderedEntries.map((entry) => entry.provider.id))
              }
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 text-[11px] font-semibold text-blue-700 transition hover:bg-blue-500/20 disabled:opacity-50 dark:text-blue-300 whitespace-nowrap"
            >
              {fallbackCheckingAll ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {fallbackCheckingAll ? 'Проверка всех…' : 'Проверить все'}
            </button>
          </div>
        </div>

        {orderedEntries.length > 0 ? (
          <div className="flex flex-col gap-2.5">
            {orderedEntries.map((entry, index) => {
              const { provider, scope, scopeLabel, roleId } = entry;
              const check = fallbackChecksByProviderId[provider.id];
              const isChecking =
                fallbackCheckingAll ||
                fallbackCheckLoadingIds.includes(provider.id) ||
                provider.status === 'checking';
              const isDisabled = provider.enabled === false;
              const effectiveStatus = isChecking
                ? 'checking'
                : check
                  ? check.status
                  : isDisabled
                    ? 'disabled'
                    : provider.status === 'connected'
                      ? 'connected'
                      : provider.status === 'error'
                        ? 'error'
                        : 'idle';

              const quota = check?.quota;
              const quotaStatus = quota?.status ?? 'unknown';
              const quotaMeta = getQuotaIndicatorMeta(provider, check);
              const remainingSummary = formatRemainingQuotaSummary(quota);
              const hasPct = quota?.remainingPercent !== null && quota?.remainingPercent !== undefined;
              const pctClamped = hasPct
                ? Math.max(0, Math.min(100, quota!.remainingPercent!))
                : null;

              const orderedModels = getOrderedProviderModels(provider);
              const enabledFallbackModelsCount = orderedModels.filter((modelName) =>
                isModelEnabledForFallback(provider, modelName),
              ).length;
              const isExpanded =
                expandedModelsByProvider[provider.id] ?? orderedModels.length <= 5;
              const modelChecks = check?.modelChecks ?? {};

              return (
                <article
                  key={provider.id}
                  className={cn(
                    'flex flex-col gap-2.5 rounded-xl border bg-white px-4 py-3 transition-colors dark:bg-zinc-950/40',
                    check?.alertTriggered && check.alertSeverity === 'exhausted'
                      ? 'border-rose-500/40 dark:border-rose-500/35'
                      : check?.alertTriggered && check.alertSeverity === 'warning'
                        ? 'border-amber-500/40 dark:border-amber-500/35'
                        : 'border-zinc-200 dark:border-zinc-800',
                    isDisabled && 'opacity-75',
                  )}
                >
                  <div className="flex flex-col justify-between gap-3 md:flex-row md:items-start">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <span className="pt-0.5 text-xs font-semibold tabular-nums text-zinc-400">
                        {index + 1}.
                      </span>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {provider.name}
                          </span>
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            {provider.badgeText || provider.kind}
                          </span>
                          {scope !== 'primary' && (
                            <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                              · {scopeLabel}
                            </span>
                          )}
                          {isProviderFreeTier(provider) && (
                            <span className="inline-flex items-center rounded bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                              FREE
                            </span>
                          )}
                          {scope === 'primary' && activeProviderId === provider.id && (
                            <span className="inline-flex items-center rounded border border-blue-500/30 bg-blue-500/10 px-1.5 py-0.2 text-[10px] font-semibold text-blue-700 dark:text-blue-300">
                              Активный провайдер
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span
                            title="Доступность самого провайдера (соединение, авторизация, список моделей)"
                            className={cn(
                              'inline-flex items-center gap-1 text-[11px] font-medium',
                              effectiveStatus === 'connected'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : effectiveStatus === 'checking'
                                  ? 'text-blue-600 dark:text-blue-400'
                                  : effectiveStatus === 'error' ||
                                      effectiveStatus === 'unconfigured' ||
                                      effectiveStatus === 'disabled'
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-zinc-500 dark:text-zinc-400',
                            )}
                          >
                            {effectiveStatus === 'checking' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : effectiveStatus === 'connected' ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : effectiveStatus === 'error' ||
                              effectiveStatus === 'unconfigured' ||
                              effectiveStatus === 'disabled' ? (
                              <XCircle className="h-3 w-3" />
                            ) : null}
                            {effectiveStatus === 'checking'
                              ? 'Проверка…'
                              : effectiveStatus === 'disabled'
                                ? 'Выключен'
                                : effectiveStatus === 'unconfigured'
                                  ? 'Нет API-ключа'
                                  : effectiveStatus === 'connected'
                                    ? `Провайдер доступен${check?.latencyMs ? ` · ${check.latencyMs} мс` : ''}`
                                    : effectiveStatus === 'error'
                                      ? 'Провайдер недоступен'
                                      : 'Не проверен'}
                          </span>
                          <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">
                            ·
                          </span>
                          <span
                            title="Доступность квоты и лимитов на отправку сообщений"
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums',
                              quotaMeta.tone === 'emerald'
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : quotaMeta.tone === 'amber'
                                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                  : quotaMeta.tone === 'rose'
                                    ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                    : 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400',
                            )}
                          >
                            {quotaMeta.tone === 'emerald' ? (
                              <CheckCircle2 className="h-2.5 w-2.5" />
                            ) : quotaMeta.tone === 'amber' ? (
                              <AlertTriangle className="h-2.5 w-2.5" />
                            ) : quotaMeta.tone === 'rose' ? (
                              <XCircle className="h-2.5 w-2.5" />
                            ) : null}
                            {quotaMeta.text}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                          <span className="truncate font-mono">
                            Модель: {provider.selectedModel || 'Не выбрана'}
                          </span>
                          {(check?.message || provider.lastCheckMessage) && (
                            <span className="truncate">
                              · {check?.message || provider.lastCheckMessage}
                            </span>
                          )}
                          {check?.checkedAt && (
                            <span className="tabular-nums text-zinc-400">
                              · {formatRelativeOrTime(check.checkedAt)}
                            </span>
                          )}
                        </div>

                        <div className="pt-1">
                          {quota ? (
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                                <span
                                  className={cn(
                                    'font-medium tabular-nums',
                                    quotaStatus === 'exhausted'
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : quotaStatus === 'warning'
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : quotaStatus === 'ok' || quotaStatus === 'unlimited'
                                          ? 'text-emerald-700 dark:text-emerald-400'
                                          : 'text-zinc-500 dark:text-zinc-400',
                                  )}
                                >
                                  Квота: {quota.label}
                                </span>
                                {remainingSummary && (
                                  <span className="text-[10px] font-medium tabular-nums text-zinc-600 dark:text-zinc-300">
                                    · {remainingSummary}
                                  </span>
                                )}
                                {quota.detail && (
                                  <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                                    · {quota.detail}
                                  </span>
                                )}
                              </div>
                              {pctClamped !== null && (
                                <div className="h-1.5 w-full max-w-md overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                                  <div
                                    className={cn(
                                      'h-full rounded-full transition-all',
                                      quotaStatus === 'exhausted'
                                        ? 'bg-rose-500'
                                        : quotaStatus === 'warning'
                                          ? 'bg-amber-500'
                                          : 'bg-emerald-500',
                                    )}
                                    style={{ width: `${pctClamped}%` }}
                                  />
                                </div>
                              )}
                            </div>
                          ) : (
                            <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
                              Квота:{' '}
                              {provider.isLocal
                                ? 'Без лимитов (локально)'
                                : 'Нажмите «Проверить доступность», чтобы отправить тестовое сообщение и запросить квоту'}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={isChecking}
                        onClick={() =>
                          void checkFallbackProviderAvailability(provider.id, scope, { roleId })
                        }
                        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
                      >
                        {isChecking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Проверить доступность
                      </button>
                      {orderedModels.length > 1 && !provider.isLocal && (
                        <button
                          type="button"
                          disabled={isChecking}
                          title="Проверить доступность и квоту каждой включённой модели тестовым сообщением"
                          onClick={() =>
                            void checkFallbackProviderAvailability(provider.id, scope, {
                              roleId,
                              probeAllModels: true,
                            })
                          }
                          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
                        >
                          <MessageSquare className="h-3 w-3" />
                          Тест моделей
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={'Поднять ' + provider.name}
                        disabled={index === 0}
                        onClick={() => void moveFallbackProvider(provider.id, -1)}
                        className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={'Опустить ' + provider.name}
                        disabled={index === orderedEntries.length - 1}
                        onClick={() => void moveFallbackProvider(provider.id, 1)}
                        className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {orderedModels.length > 0 && (
                    <div className="border-t border-zinc-100 pt-2 pl-5 dark:border-zinc-800/80">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedModelsByProvider((prev) => ({
                              ...prev,
                              [provider.id]: !(prev[provider.id] ?? orderedModels.length <= 5),
                            }))
                          }
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          <span>
                            Модели внутри провайдера ({orderedModels.length} · для автозамены вкл: {enabledFallbackModelsCount})
                          </span>
                        </button>
                      </div>

                      {isExpanded && (
                        <div className="mt-2 max-h-65 space-y-1.5 overflow-y-auto pr-1">
                          {orderedModels.map((modelName, modelIdx) => {
                            const fallbackEnabled = isModelEnabledForFallback(provider, modelName);
                            const modelCheck = modelChecks[modelName];
                            const modelMeta = getModelCheckMeta(modelCheck);
                            const modelRemaining = formatRemainingQuotaSummary(modelCheck?.quota);
                            const isModelFree = isModelFreeOnProvider(provider, modelName);
                            const quotaSpec = getDocumentedModelQuotaSpec(provider, modelName);
                            const isModelTesting =
                              checkingModelKey === `${provider.id}::${modelName}`;
                            const isModelLaunching =
                              checkingModelKey === `launch::${provider.id}::${modelName}`;
                            const isActiveModel =
                              scope === 'primary' && provider.selectedModel === modelName && activeProviderId === provider.id;

                            return (
                              <div
                                key={modelName}
                                className={cn(
                                  'flex flex-col gap-1.5 rounded-lg border px-3 py-2 text-[11px]',
                                  fallbackEnabled
                                    ? 'border-zinc-200/80 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-900/50'
                                    : 'border-zinc-200/60 bg-zinc-100/60 opacity-65 dark:border-zinc-800/60 dark:bg-zinc-950/40',
                                )}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                                    <span className="w-4 shrink-0 text-[10px] font-semibold tabular-nums text-zinc-400">
                                      {modelIdx + 1}.
                                    </span>
                                    <span className="truncate font-mono text-[11px] font-medium text-zinc-900 dark:text-zinc-100">
                                      {modelName}
                                    </span>
                                    {isModelFree && (
                                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                                        FREE
                                      </span>
                                    )}
                                    {isActiveModel ? (
                                      <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                        Действующая
                                      </span>
                                    ) : modelName === provider.selectedModel ? (
                                      <span className="rounded border border-blue-500/30 bg-blue-500/10 px-1.5 py-0.2 text-[10px] font-medium text-blue-700 dark:text-blue-300">
                                        Выбрана у пров.
                                      </span>
                                    ) : null}
                                    <span
                                      className={cn(
                                        'inline-flex items-center gap-1 text-[10px] font-medium',
                                        modelMeta.tone === 'emerald'
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : modelMeta.tone === 'amber'
                                            ? 'text-amber-600 dark:text-amber-400'
                                            : modelMeta.tone === 'rose'
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-zinc-400 dark:text-zinc-500',
                                      )}
                                    >
                                      · {modelMeta.label}
                                    </span>
                                    {modelRemaining && (
                                      <span className="text-[10px] tabular-nums text-zinc-600 dark:text-zinc-300">
                                        · {modelRemaining}
                                      </span>
                                    )}
                                    {modelCheck && !modelCheck.available && modelCheck.message && (
                                      <span
                                        title={modelCheck.message}
                                        className="max-w-xs truncate text-[10px] text-rose-600/90 dark:text-rose-400/90"
                                      >
                                        · {modelCheck.message}
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={isDisabled || isModelLaunching || isChecking}
                                      onClick={async () => {
                                        const key = `launch::${provider.id}::${modelName}`;
                                        setCheckingModelKey(key);
                                        try {
                                          await activateFallbackModel(provider.id, scope, modelName, roleId);
                                        } finally {
                                          setCheckingModelKey((prev) => (prev === key ? null : prev));
                                        }
                                      }}
                                      title={`Запустить и установить модель ${modelName} как действующую`}
                                      className="inline-flex h-6 items-center gap-1 rounded border border-blue-500/35 bg-blue-500/10 px-2 text-[10px] font-semibold text-blue-700 transition hover:bg-blue-500/20 disabled:opacity-45 dark:text-blue-300"
                                    >
                                      {isModelLaunching ? (
                                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                      ) : (
                                        <Play className="h-2.5 w-2.5 fill-current" />
                                      )}
                                      Запуск
                                    </button>

                                    <button
                                      type="button"
                                      disabled={isDisabled || isModelTesting || isChecking}
                                      onClick={() => void handleTestSingleModel(entry, modelName)}
                                      title={`Отправить тестовое сообщение в ${modelName}`}
                                      className="inline-flex h-6 items-center gap-1 rounded border border-zinc-200 bg-white px-2 text-[10px] font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                                    >
                                      {isModelTesting ? (
                                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                      ) : (
                                        <MessageSquare className="h-2.5 w-2.5" />
                                      )}
                                      Тест
                                    </button>

                                    <button
                                      type="button"
                                      role="switch"
                                      aria-checked={fallbackEnabled}
                                      aria-label={`Автозамена для модели ${modelName}`}
                                      onClick={() => void handleToggleModelAutoFallback(entry, modelName)}
                                      className={cn(
                                        'inline-flex h-6 items-center rounded border px-2 text-[10px] font-semibold transition-colors',
                                        fallbackEnabled
                                          ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                          : 'border-zinc-300 bg-white text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400',
                                      )}
                                    >
                                      {fallbackEnabled ? 'Автозамена: ВКЛ' : 'Автозамена: ВЫКЛ'}
                                    </button>

                                    <button
                                      type="button"
                                      aria-label={`Поднять модель ${modelName}`}
                                      disabled={modelIdx === 0}
                                      onClick={() => void moveProviderModel(entry, orderedModels, modelIdx, -1)}
                                      className="rounded p-1 text-zinc-500 hover:bg-zinc-200/70 disabled:opacity-30 dark:hover:bg-zinc-800"
                                    >
                                      <ArrowUp className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Опустить модель ${modelName}`}
                                      disabled={modelIdx === orderedModels.length - 1}
                                      onClick={() => void moveProviderModel(entry, orderedModels, modelIdx, 1)}
                                      className="rounded p-1 text-zinc-500 hover:bg-zinc-200/70 disabled:opacity-30 dark:hover:bg-zinc-800"
                                    >
                                      <ArrowDown className="h-3 w-3" />
                                    </button>
                                  </div>
                                </div>

                                {quotaSpec && (
                                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                                    <span>Лимиты: {quotaSpec.summary}</span>
                                    {quotaSpec.note && <span className="text-zinc-400"> · {quotaSpec.note}</span>}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : (
          <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-8 text-center text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
            Добавьте провайдеры на вкладках LOCAL, CLOUD или COMPATIBLE, чтобы настроить резервный порядок и контроль квот.
          </p>
        )}
      </section>

      <section className="rounded-xl border border-zinc-200 bg-zinc-50/80 p-4 dark:border-zinc-800 dark:bg-zinc-950/50">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Варианты оповещения при приближении к концу квоты
              </h3>
              <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                Выберите порог срабатывания и способы оповещения при падении остатка лимита или баланса.
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => testQuotaAlertChannels()}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              <Bell className="h-3.5 w-3.5" />
              Проверить оповещение
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={providerQuotaAlerts.enabled}
              aria-label="Включить оповещения о квоте"
              disabled={savingAlerts}
              onClick={() => void persistAlertPatch({ enabled: !providerQuotaAlerts.enabled })}
              className={cn(
                'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-semibold transition-colors disabled:opacity-50 whitespace-nowrap',
                providerQuotaAlerts.enabled
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'border-zinc-300 bg-white text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400',
              )}
            >
              <span>{providerQuotaAlerts.enabled ? 'Оповещения: ВКЛ' : 'Оповещения: ВЫКЛ'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <span className="mb-1.5 block text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
              Порог остатка квоты (%)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-white p-1 dark:border-zinc-700 dark:bg-zinc-900">
                {THRESHOLD_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    disabled={!providerQuotaAlerts.enabled}
                    onClick={() => void persistAlertPatch({ thresholdPercent: pct })}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors disabled:opacity-40',
                      providerQuotaAlerts.thresholdPercent === pct
                        ? 'bg-blue-600 text-white'
                        : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800',
                    )}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
              <input
                type="number"
                min={1}
                max={95}
                disabled={!providerQuotaAlerts.enabled}
                aria-label="Порог остатка квоты в процентах"
                value={thresholdDraft}
                onChange={(event) => setThresholdDraft(event.target.value)}
                onBlur={() => void commitNumericThresholds()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void commitNumericThresholds();
                }}
                className="h-8 w-20 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs tabular-nums text-zinc-900 outline-none focus:border-blue-500 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
              Сработает, когда доступный остаток запросов, токенов или лимита ключа упадёт до {providerQuotaAlerts.thresholdPercent}% и ниже.
            </p>
          </div>

          <div>
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                Порог низкого денежного баланса ($ / ¥)
              </span>
              <input
                type="number"
                min={0}
                max={100000}
                step={0.5}
                disabled={!providerQuotaAlerts.enabled}
                value={balanceDraft}
                onChange={(event) => setBalanceDraft(event.target.value)}
                onBlur={() => void commitNumericThresholds()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void commitNumericThresholds();
                }}
                className="h-8 w-36 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs tabular-nums text-zinc-900 outline-none focus:border-blue-500 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">
              Для провайдеров с балансом без фиксированного лимита (например, DeepSeek API).
            </p>
          </div>
        </div>

        <div className="mt-4 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
              Каналы оповещения
            </span>
            {savingAlerts && (
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400">Сохранение…</span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {ALERT_CHANNEL_OPTIONS.map((option) => {
              const checked = providerQuotaAlerts.channels[option.key];
              return (
                <label
                  key={option.key}
                  className={cn(
                    'flex cursor-pointer items-start gap-2.5 rounded-lg border bg-white px-3 py-2 transition-colors dark:bg-zinc-900',
                    checked
                      ? 'border-blue-500/40 dark:border-blue-500/35'
                      : 'border-zinc-200 dark:border-zinc-800',
                    !providerQuotaAlerts.enabled && 'cursor-not-allowed opacity-55',
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!providerQuotaAlerts.enabled}
                    onChange={() =>
                      void persistAlertPatch({
                        channels: { [option.key]: !checked },
                      })
                    }
                    className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-800 dark:text-zinc-100">
                      {option.key === 'sound' && <Volume2 className="h-3 w-3 text-zinc-400" />}
                      <span>{option.label}</span>
                    </div>
                    <p className="mt-0.5 text-[10px] leading-snug text-zinc-500 dark:text-zinc-400">
                      {option.description}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
};
