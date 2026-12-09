import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Infinity as InfinityIcon, RefreshCw, RotateCcw, Search } from 'lucide-react';
import {
  countUnlimitedSystemLimits,
  DEFAULT_SYSTEM_CONFIG,
  setAllSystemLimitsUnlimited,
  SYSTEM_LIMIT_CATEGORIES,
  SYSTEM_LIMIT_DEFINITIONS,
  TOKEN_BUDGET_UNLIMITED_DEFINITIONS,
  type SystemConfig,
  type SystemLimitCategory,
  type SystemLimitKey,
  type SystemTokenBudgetUnlimitedKey,
} from '../../data/systemConfig';
import { useChatFacade, useProvidersFacade, useSystemFacade } from '../../store/facades';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { DEFAULT_TOKEN_BUDGET } from '../../utils/tokenEstimator';

interface ModelMetrics {
  totalRequests: number;
  successfulRequests: number;
  failedRequests: number;
  fallbackRequests: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  averageLatencyMs: number | null;
  maxLatencyMs: number | null;
  lastRequestAt: string | null;
  lastError: string | null;
  startedAt: string;
}

type CategoryFilter = 'all' | SystemLimitCategory | 'tokens';

const TOKEN_BUDGET_FIELD_BOUNDS: Record<
  SystemTokenBudgetUnlimitedKey,
  { min: number; max: number; step: number; unit: string; shortLabel: string }
> = {
  responseReserveTokens: { min: 512, max: 16384, step: 256, unit: 'ток.', shortLabel: 'Резерв токенов ответа' },
  maxHistoryMessages: { min: 0, max: 40, step: 1, unit: 'сообщ.', shortLabel: 'Глубина истории сообщений в контексте' },
  maxInitialContextChars: { min: 2000, max: 48000, step: 1000, unit: 'симв.', shortLabel: 'Объём стартового контекста проекта' },
};

const Metric: React.FC<{ label: string; value: string | number }> = ({ label, value }) => (
  <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
    <div className="text-xs text-zinc-500 dark:text-zinc-400">{label}</div>
    <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{value}</div>
  </div>
);

export const SystemConfigView: React.FC = () => {
  const { systemConfig, updateSystemConfig } = useSystemFacade();
  const { inferenceSettings, updateInferenceSettings } = useProvidersFacade();
  const { tokenBudget, updateTokenBudget } = useChatFacade();
  const [metrics, setMetrics] = useState<ModelMetrics | null>(null);
  const [metricsError, setMetricsError] = useState('');
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const refreshMetrics = useCallback(async () => {
    setMetricsLoading(true);
    setMetricsError('');
    try {
      const response = await apiFetch('/api/system/metrics');
      const data = await response.json() as { ok?: boolean; metrics?: ModelMetrics; error?: string };
      if (!response.ok || !data.ok || !data.metrics) throw new Error(data.error || `HTTP ${response.status}`);
      setMetrics(data.metrics);
    } catch (error) {
      setMetricsError(error instanceof Error ? error.message : 'Не удалось загрузить метрики');
    } finally {
      setMetricsLoading(false);
    }
  }, []);

  useEffect(() => { void refreshMetrics(); }, [refreshMetrics]);

  const unlimitedSummary = useMemo(() => countUnlimitedSystemLimits(systemConfig), [systemConfig]);
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredCategories = useMemo(() => {
    return SYSTEM_LIMIT_CATEGORIES.filter(
      (cat) => selectedCategory === 'all' || selectedCategory === cat.id,
    )
      .map((cat) => {
        const fields = SYSTEM_LIMIT_DEFINITIONS.filter((field) => {
          if (field.category !== cat.id) return false;
          if (!normalizedQuery) return true;
          return (
            field.label.toLowerCase().includes(normalizedQuery) ||
            field.description.toLowerCase().includes(normalizedQuery) ||
            field.key.toLowerCase().includes(normalizedQuery)
          );
        });
        return { ...cat, fields };
      })
      .filter((cat) => cat.fields.length > 0);
  }, [normalizedQuery, selectedCategory]);

  const filteredTokenFields = useMemo(() => {
    if (selectedCategory !== 'all' && selectedCategory !== 'tokens') return [];
    return TOKEN_BUDGET_UNLIMITED_DEFINITIONS.filter((item) => {
      if (!normalizedQuery) return true;
      return (
        item.label.toLowerCase().includes(normalizedQuery) ||
        item.description.toLowerCase().includes(normalizedQuery) ||
        item.key.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [normalizedQuery, selectedCategory]);

  const showContextWindowCard =
    (selectedCategory === 'all' || selectedCategory === 'tokens') &&
    (!normalizedQuery ||
      'n_ctx контекст токенов окно модели contextSize'.toLowerCase().includes(normalizedQuery));

  const resetDefaults = () => {
    updateSystemConfig({ ...DEFAULT_SYSTEM_CONFIG });
    updateTokenBudget({ ...DEFAULT_TOKEN_BUDGET });
  };

  const toggleAllUnlimited = (enabled: boolean) => {
    updateSystemConfig(setAllSystemLimitsUnlimited(systemConfig, enabled));
  };

  const setCategoryUnlimited = (category: SystemLimitCategory, enabled: boolean) => {
    const patch = { ...systemConfig.unlimited };
    for (const field of SYSTEM_LIMIT_DEFINITIONS) {
      if (field.category === category) patch[field.key] = enabled;
    }
    updateSystemConfig({ unlimited: patch });
  };

  const setTokensUnlimited = (enabled: boolean) => {
    const patch = { ...systemConfig.unlimited };
    for (const item of TOKEN_BUDGET_UNLIMITED_DEFINITIONS) {
      patch[item.key] = enabled;
    }
    updateSystemConfig({ unlimited: patch });
  };

  const updateNumber = (key: SystemLimitKey, raw: string) => {
    const field = SYSTEM_LIMIT_DEFINITIONS.find((item) => item.key === key);
    if (!field) return;
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const snapped = Math.max(field.min, Math.min(field.max, Math.round(value / field.step) * field.step));
    updateSystemConfig({ [key]: snapped } as Partial<SystemConfig>);
  };

  const updateTokenBudgetNumber = (key: SystemTokenBudgetUnlimitedKey, raw: string) => {
    const bounds = TOKEN_BUDGET_FIELD_BOUNDS[key];
    const value = Number(raw);
    if (!Number.isFinite(value)) return;
    const clamped = Math.max(bounds.min, Math.min(bounds.max, Math.round(value)));
    updateTokenBudget({ [key]: clamped });
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <section className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Параметры AI-системы</h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Все системные ограничения модели, агента, файлов, оркестрации, сети и хранилища. Изменения сохраняются общей кнопкой в шапке.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => toggleAllUnlimited(!unlimitedSummary.allUnlimited)}
              aria-pressed={unlimitedSummary.allUnlimited}
              className={cn(
                'inline-flex h-8 items-center gap-2 rounded-lg border px-3 text-xs font-medium transition',
                unlimitedSummary.allUnlimited
                  ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
                  : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 dark:border-blue-900/60 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-950/70',
              )}
            >
              <InfinityIcon className="h-3.5 w-3.5" />
              {unlimitedSummary.allUnlimited
                ? 'Вернуть ограничения для всех'
                : 'Без ограничений для всех параметров'}
            </button>
            <button
              type="button"
              onClick={resetDefaults}
              className="inline-flex h-8 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              По умолчанию
            </button>
          </div>
        </div>

        {/* Summary + Search + Category filter */}
        <div className="mt-4 flex flex-col gap-3 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-zinc-600 dark:text-zinc-300">
              Режим без ограничений:{' '}
              <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                {unlimitedSummary.active} / {unlimitedSummary.total}
              </span>{' '}
              параметров
            </div>
            <label className="relative flex w-full items-center sm:w-72">
              <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Поиск по названию или ключу…"
                aria-label="Поиск системных ограничений"
                className="h-8 w-full rounded-lg border border-zinc-200 bg-zinc-50 pl-8 pr-3 text-xs text-zinc-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-blue-500 dark:focus:ring-blue-950"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Категории ограничений">
            <button
              type="button"
              onClick={() => setSelectedCategory('all')}
              className={cn(
                'h-7 rounded-lg border px-2.5 text-xs font-medium transition',
                selectedCategory === 'all'
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800',
              )}
            >
              Все ({SYSTEM_LIMIT_DEFINITIONS.length + TOKEN_BUDGET_UNLIMITED_DEFINITIONS.length})
            </button>
            {SYSTEM_LIMIT_CATEGORIES.map((category) => {
              const count = SYSTEM_LIMIT_DEFINITIONS.filter((item) => item.category === category.id).length;
              return (
                <button
                  key={category.id}
                  type="button"
                  onClick={() => setSelectedCategory(category.id)}
                  className={cn(
                    'h-7 rounded-lg border px-2.5 text-xs font-medium transition',
                    selectedCategory === category.id
                      ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                      : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800',
                  )}
                >
                  {category.title} ({count})
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setSelectedCategory('tokens')}
              className={cn(
                'h-7 rounded-lg border px-2.5 text-xs font-medium transition',
                selectedCategory === 'tokens'
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800',
              )}
            >
              Токены и контекст ({TOKEN_BUDGET_UNLIMITED_DEFINITIONS.length + 1})
            </button>
          </div>
        </div>

        {/* Limit categories */}
        <div className="mt-6 space-y-6">
          {filteredCategories.map((category) => {
            const categoryAllUnlimited = category.fields.every((field) => systemConfig.unlimited[field.key]);
            return (
              <div
                key={category.id}
                className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-950/40"
              >
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-200/70 pb-3 dark:border-zinc-800">
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">{category.title}</h3>
                    <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">{category.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCategoryUnlimited(category.id, !categoryAllUnlimited)}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <InfinityIcon className="h-3 w-3" />
                    {categoryAllUnlimited ? 'Включить лимиты группы' : 'Без ограничений в группе'}
                  </button>
                </div>

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  {category.fields.map((field) => {
                    const isUnlimited = systemConfig.unlimited[field.key];
                    return (
                      <div key={field.key} className="block min-w-0 rounded-lg border border-zinc-200/80 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200">{field.label}</span>
                          <span className="font-mono text-[10px] text-zinc-400">{field.key}</span>
                        </div>
                        <span className="mt-1 block text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">{field.description}</span>
                        <span className="mt-2 flex items-center gap-2">
                          <input
                            type="number"
                            aria-label={field.label}
                            min={field.min}
                            max={field.max}
                            step={field.step}
                            value={systemConfig[field.key]}
                            disabled={isUnlimited}
                            onChange={(event) => updateNumber(field.key, event.target.value)}
                            className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm tabular-nums text-zinc-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-blue-500 dark:focus:ring-blue-950"
                          />
                          <span className="w-16 shrink-0 text-xs text-zinc-500">{field.unit}</span>
                        </span>
                        <div className="mt-2 flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                            <input
                              type="checkbox"
                              checked={isUnlimited}
                              onChange={(event) =>
                                updateSystemConfig({
                                  unlimited: { ...systemConfig.unlimited, [field.key]: event.target.checked },
                                })
                              }
                              className="h-3.5 w-3.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
                            />
                            Без ограничений
                          </label>
                          <span className="text-[10px] text-zinc-400">
                            {isUnlimited
                              ? 'Числовой лимит отключён'
                              : `${field.min.toLocaleString('ru-RU')}–${field.max.toLocaleString('ru-RU')}`}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {(filteredTokenFields.length > 0 || showContextWindowCard) && (
            <div className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-zinc-200/70 pb-3 dark:border-zinc-800">
                <div>
                  <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Токены, бюджет и контекст модели</h3>
                  <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    Связанные ограничения окна контекста (n_ctx) и бюджета токенов. Аппаратный потолок n_ctx задаётся моделью/сервером.
                  </p>
                </div>
                {filteredTokenFields.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setTokensUnlimited(
                        !TOKEN_BUDGET_UNLIMITED_DEFINITIONS.every((item) => systemConfig.unlimited[item.key]),
                      )
                    }
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <InfinityIcon className="h-3 w-3" />
                    {TOKEN_BUDGET_UNLIMITED_DEFINITIONS.every((item) => systemConfig.unlimited[item.key])
                      ? 'Включить лимиты группы'
                      : 'Без ограничений в группе'}
                  </button>
                )}
              </div>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                {showContextWindowCard && (
                  <div className="block min-w-0 rounded-lg border border-zinc-200/80 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200">Окно контекста модели (n_ctx)</span>
                      <span className="font-mono text-[10px] text-zinc-400">contextSize</span>
                    </div>
                    <span className="mt-1 block text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
                      Размер окна токенов активной модели. Для перезапуска локального llama-server также доступна вкладка «Токены и контекст».
                    </span>
                    <span className="mt-2 flex items-center gap-2">
                      <input
                        type="number"
                        aria-label="Окно контекста модели (n_ctx)"
                        min={4096}
                        max={262144}
                        step={1024}
                        value={inferenceSettings.contextSize}
                        onChange={(event) => {
                          const value = Number(event.target.value);
                          if (Number.isFinite(value)) {
                            updateInferenceSettings({
                              contextSize: Math.max(4096, Math.min(262144, Math.round(value))),
                            });
                          }
                        }}
                        className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm tabular-nums text-zinc-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-blue-500 dark:focus:ring-blue-950"
                      />
                      <span className="w-16 shrink-0 text-xs text-zinc-500">ток.</span>
                    </span>
                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-zinc-400">
                      <span>Аппаратный предел окна задаётся моделью</span>
                      <span>4 096–262 144</span>
                    </div>
                  </div>
                )}

                {filteredTokenFields.map((item) => {
                  const bounds = TOKEN_BUDGET_FIELD_BOUNDS[item.key];
                  const isUnlimited = systemConfig.unlimited[item.key];
                  return (
                    <div key={item.key} className="block min-w-0 rounded-lg border border-zinc-200/80 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200">{bounds.shortLabel}</span>
                        <span className="font-mono text-[10px] text-zinc-400">{item.key}</span>
                      </div>
                      <span className="mt-1 block text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">{item.description}</span>
                      <span className="mt-2 flex items-center gap-2">
                        <input
                          type="number"
                          aria-label={bounds.shortLabel}
                          min={bounds.min}
                          max={bounds.max}
                          step={bounds.step}
                          value={tokenBudget[item.key]}
                          disabled={isUnlimited}
                          onChange={(event) => updateTokenBudgetNumber(item.key, event.target.value)}
                          className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-sm tabular-nums text-zinc-900 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-blue-500 dark:focus:ring-blue-950"
                        />
                        <span className="w-16 shrink-0 text-xs text-zinc-500">{bounds.unit}</span>
                      </span>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <label className="flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                          <input
                            type="checkbox"
                            checked={isUnlimited}
                            onChange={(event) =>
                              updateSystemConfig({
                                unlimited: { ...systemConfig.unlimited, [item.key]: event.target.checked },
                              })
                            }
                            className="h-3.5 w-3.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
                          />
                          Без ограничений
                        </label>
                        <span className="text-[10px] text-zinc-400">
                          {isUnlimited
                            ? 'Числовой лимит отключён'
                            : `${bounds.min.toLocaleString('ru-RU')}–${bounds.max.toLocaleString('ru-RU')}`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {filteredCategories.length === 0 && filteredTokenFields.length === 0 && !showContextWindowCard && (
            <p className="rounded-xl border border-dashed border-zinc-200 py-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              По запросу «{searchQuery}» системные ограничения не найдены.
            </p>
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Мониторинг запросов моделей</h2>
            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">С момента запуска сервера</span>
          </div>
          <button type="button" onClick={() => void refreshMetrics()} disabled={metricsLoading} className="inline-flex h-8 items-center gap-2 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800">
            <RefreshCw className={`h-3.5 w-3.5 ${metricsLoading ? 'animate-spin' : ''}`} />
            Обновить
          </button>
        </div>
        {metricsError ? <p role="alert" className="mt-4 text-xs text-rose-600 dark:text-rose-400">{metricsError}</p> : null}
        {metrics ? (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Metric label="Всего запросов" value={metrics.totalRequests} />
              <Metric label="Успешных" value={metrics.successfulRequests} />
              <Metric label="Ошибок" value={metrics.failedRequests} />
              <Metric label="Переключений модели" value={metrics.fallbackRequests} />
              <Metric label="Среднее время" value={metrics.averageLatencyMs === null ? 'Нет данных' : `${metrics.averageLatencyMs} мс`} />
              <Metric label="Максимальное время" value={metrics.maxLatencyMs === null ? 'Нет данных' : `${metrics.maxLatencyMs} мс`} />
              <Metric label="Входные токены" value={metrics.totalPromptTokens.toLocaleString('ru-RU')} />
              <Metric label="Выходные токены" value={metrics.totalCompletionTokens.toLocaleString('ru-RU')} />
            </div>
            <div className="mt-4 grid gap-2 text-xs text-zinc-500 dark:text-zinc-400 sm:grid-cols-2">
              <p>Последний запрос: {metrics.lastRequestAt ? new Date(metrics.lastRequestAt).toLocaleString('ru-RU') : 'Нет данных'}</p>
              <p>Сбор метрик начат: {new Date(metrics.startedAt).toLocaleString('ru-RU')}</p>
              {metrics.lastError ? <p className="sm:col-span-2 text-rose-600 dark:text-rose-400">Последняя ошибка: {metrics.lastError}</p> : null}
            </div>
          </>
        ) : !metricsError ? <p className="mt-4 text-xs text-zinc-500">Загрузка метрик…</p> : null}
        <p className="mt-4 border-t border-zinc-100 pt-3 text-[11px] text-zinc-400 dark:border-zinc-800">Содержимое запросов и секреты не записываются. Счётчики хранятся в памяти и обнуляются при перезапуске сервера. TTFT и скорость токенов пока не доступны для всех провайдеров.</p>
      </section>
    </div>
  );
};
