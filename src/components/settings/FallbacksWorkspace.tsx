import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bell,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type {
  FreeProviderProfile,
  ProviderFallbackCheckResult,
  ProviderQuotaAlertChannel,
} from '../../types/onecore';
import { cn } from '../../utils/cn';

interface FallbackEntry {
  provider: FreeProviderProfile;
  scope: 'primary' | 'subagent' | 'role_profile';
  scopeLabel: string;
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

export const FallbacksWorkspace: React.FC = () => {
  const {
    freeProviders,
    subagentConfig,
    providerFallbackOrder,
    setProviderFallbackOrder,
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

  useEffect(() => {
    setThresholdDraft(String(providerQuotaAlerts.thresholdPercent));
  }, [providerQuotaAlerts.thresholdPercent]);

  useEffect(() => {
    setBalanceDraft(String(providerQuotaAlerts.lowBalanceThresholdUsd));
  }, [providerQuotaAlerts.lowBalanceThresholdUsd]);

  useEffect(() => {
    void refreshFallbackStatus();
  }, [refreshFallbackStatus]);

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
  for (const profile of Object.values(subagentConfig.providerProfilesByRole ?? {})) {
    for (const provider of profile.providers ?? []) {
      if (!fallbackEntriesMap.has(provider.id)) {
        fallbackEntriesMap.set(provider.id, {
          provider,
          scope: 'role_profile',
          scopeLabel: 'Профиль роли',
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

  return (
    <div className="space-y-5 px-1 pb-6">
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
              Порядок резервных провайдеров и квоты
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              Маршрутизатор проверяет доступные профили в этом порядке. Квоты и лимиты запрашиваются у провайдера или считываются из заголовков ответов.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
              {orderedEntries.length} пров. · доступно: {availableCount}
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
              const { provider, scope, scopeLabel } = entry;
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
              const hasPct = quota?.remainingPercent !== null && quota?.remainingPercent !== undefined;
              const pctClamped = hasPct
                ? Math.max(0, Math.min(100, quota!.remainingPercent!))
                : null;

              return (
                <article
                  key={provider.id}
                  className={cn(
                    'flex flex-col justify-between gap-3 rounded-xl border bg-white px-4 py-3 transition-colors dark:bg-zinc-950/40 md:flex-row md:items-center',
                    check?.alertTriggered && check.alertSeverity === 'exhausted'
                      ? 'border-rose-500/40 dark:border-rose-500/35'
                      : check?.alertTriggered && check.alertSeverity === 'warning'
                        ? 'border-amber-500/40 dark:border-amber-500/35'
                        : 'border-zinc-200 dark:border-zinc-800',
                    isDisabled && 'opacity-75',
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span className="pt-0.5 text-xs font-semibold tabular-nums text-zinc-400">
                      {index + 1}.
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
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
                        <span className="text-zinc-300 dark:text-zinc-700" aria-hidden="true">
                          ·
                        </span>
                        <span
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
                                  ? `Доступен${check?.latencyMs ? ` · ${check.latencyMs} мс` : ''}`
                                  : effectiveStatus === 'error'
                                    ? 'Недоступен'
                                    : 'Не проверен'}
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
                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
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
                              : 'Нажмите «Проверить доступность», чтобы запросить лимит и статус'}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={isChecking}
                      onClick={() =>
                        void checkFallbackProviderAvailability(provider.id, scope)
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
