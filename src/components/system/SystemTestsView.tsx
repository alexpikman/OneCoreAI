import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Square,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  SYSTEM_TEST_CATEGORIES,
  type SystemTestCatalogEntry,
  type SystemTestCategoryId,
  type SystemTestCategoryMeta,
  type SystemTestExecutionStatus,
  type SystemTestResultEntry,
  type SystemTestRunSnapshot,
} from '../../../shared/contracts/systemTestsCatalog';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';

interface SystemTestsResponse {
  ok?: boolean;
  categories?: SystemTestCategoryMeta[];
  catalog?: SystemTestCatalogEntry[];
  run?: SystemTestRunSnapshot;
  error?: string;
}

type StatusFilter = 'all' | 'passed' | 'failed' | 'pending';

function formatDurationRu(ms: number | null): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} с`;
  return `${ms.toFixed(1)} мс`;
}

function getEffectiveStatus(
  entry: SystemTestCatalogEntry,
  result: SystemTestResultEntry | undefined,
): SystemTestExecutionStatus {
  if (result) return result.status;
  return 'idle';
}

const STATUS_DISPLAY: Record<
  SystemTestExecutionStatus,
  { label: string; textClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  passed: {
    label: 'Пройден',
    textClass: 'text-emerald-700 dark:text-emerald-400',
    Icon: CheckCircle2,
  },
  failed: {
    label: 'Сбой',
    textClass: 'text-rose-700 dark:text-rose-400',
    Icon: XCircle,
  },
  running: {
    label: 'Выполняется',
    textClass: 'text-blue-700 dark:text-blue-400',
    Icon: Loader2,
  },
  queued: {
    label: 'В очереди',
    textClass: 'text-amber-700 dark:text-amber-400',
    Icon: Clock3,
  },
  skipped: {
    label: 'Пропущен',
    textClass: 'text-zinc-500 dark:text-zinc-400',
    Icon: Clock3,
  },
  cancelled: {
    label: 'Отменён',
    textClass: 'text-amber-700 dark:text-amber-400',
    Icon: AlertCircle,
  },
  idle: {
    label: 'Не запускался',
    textClass: 'text-zinc-500 dark:text-zinc-400',
    Icon: Clock3,
  },
};

export const SystemTestsView: React.FC = () => {
  const [categories, setCategories] = useState<SystemTestCategoryMeta[]>([...SYSTEM_TEST_CATEGORIES]);
  const [catalog, setCatalog] = useState<SystemTestCatalogEntry[]>([]);
  const [run, setRun] = useState<SystemTestRunSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'all' | SystemTestCategoryId>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedNumbers, setSelectedNumbers] = useState<number[]>([]);
  const [showConsole, setShowConsole] = useState(false);

  const loadSnapshot = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const response = await apiFetch('/api/system/tests');
      const data = (await response.json()) as SystemTestsResponse;
      if (!response.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      if (Array.isArray(data.categories)) setCategories(data.categories);
      if (Array.isArray(data.catalog)) setCatalog(data.catalog);
      if (data.run) setRun(data.run);
      setErrorMessage('');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Не удалось загрузить каталог тестов');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot(false);
  }, [loadSnapshot]);

  const isRunning = run?.status === 'running';

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void loadSnapshot(true);
    }, 500);
    return () => window.clearInterval(timer);
  }, [isRunning, loadSnapshot]);

  const categoryLabelMap = useMemo(() => {
    const map = new Map<SystemTestCategoryId, string>();
    for (const cat of categories) map.set(cat.id, cat.label);
    return map;
  }, [categories]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: catalog.length };
    for (const cat of categories) counts[cat.id] = 0;
    for (const item of catalog) {
      counts[item.category] = (counts[item.category] ?? 0) + 1;
    }
    return counts;
  }, [catalog, categories]);

  const filteredTests = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return catalog.filter((entry) => {
      if (selectedCategory !== 'all' && entry.category !== selectedCategory) return false;
      const status = getEffectiveStatus(entry, run?.resultsByNumber?.[entry.number]);
      if (statusFilter === 'passed' && status !== 'passed') return false;
      if (statusFilter === 'failed' && status !== 'failed') return false;
      if (
        statusFilter === 'pending' &&
        status !== 'idle' &&
        status !== 'queued' &&
        status !== 'running' &&
        status !== 'cancelled'
      ) {
        return false;
      }
      if (!query) return true;
      return (
        entry.code.includes(query) ||
        String(entry.number) === query ||
        entry.titleRu.toLowerCase().includes(query) ||
        entry.descriptionRu.toLowerCase().includes(query) ||
        entry.rawName.toLowerCase().includes(query)
      );
    });
  }, [catalog, run?.resultsByNumber, searchQuery, selectedCategory, statusFilter]);

  const selectedSet = useMemo(() => new Set(selectedNumbers), [selectedNumbers]);

  const toggleSelectNumber = (num: number) => {
    setSelectedNumbers((prev) =>
      prev.includes(num) ? prev.filter((item) => item !== num) : [...prev, num].sort((a, b) => a - b),
    );
  };

  const toggleSelectVisible = () => {
    const visibleNumbers = filteredTests.map((entry) => entry.number);
    const allVisibleSelected =
      visibleNumbers.length > 0 && visibleNumbers.every((num) => selectedSet.has(num));
    if (allVisibleSelected) {
      const visibleSet = new Set(visibleNumbers);
      setSelectedNumbers((prev) => prev.filter((num) => !visibleSet.has(num)));
    } else {
      setSelectedNumbers((prev) => [...new Set([...prev, ...visibleNumbers])].sort((a, b) => a - b));
    }
  };

  const startRun = async (payload: {
    scope: 'all' | 'category' | 'selected';
    categoryId?: SystemTestCategoryId;
    numbers?: number[];
  }) => {
    setActionBusy(true);
    setErrorMessage('');
    try {
      const response = await apiFetch('/api/system/tests/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as { ok?: boolean; run?: SystemTestRunSnapshot; error?: string };
      if (!response.ok || !data.ok || !data.run) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      setRun(data.run);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Не удалось запустить тестирование');
    } finally {
      setActionBusy(false);
    }
  };

  const stopRun = async () => {
    setActionBusy(true);
    try {
      const response = await apiFetch('/api/system/tests/cancel', { method: 'POST' });
      const data = (await response.json()) as { ok?: boolean; run?: SystemTestRunSnapshot; error?: string };
      if (!response.ok || !data.ok || !data.run) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      setRun(data.run);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Не удалось остановить тестирование');
    } finally {
      setActionBusy(false);
    }
  };

  const progressText =
    run && run.totalExpected > 0
      ? `${run.completedCount} / ${run.totalExpected}`
      : `0 / ${catalog.length}`;

  const allVisibleSelected =
    filteredTests.length > 0 && filteredTests.every((entry) => selectedSet.has(entry.number));

  return (
    <div className="space-y-5">
      {/* Top Action Header & Summary Metrics */}
      <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Проверка работоспособности системы и расшифровка тестов
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Полный реестр интеграционных проверок с номерами 001–{String(catalog.length).padStart(3, '0')}, описанием проверяемых механизмов и запуском прямо из приложения.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isRunning ? (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => void stopRun()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-medium text-white transition-colors hover:bg-rose-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Остановить ({progressText})</span>
              </button>
            ) : (
              <>
                {selectedNumbers.length > 0 && (
                  <button
                    type="button"
                    disabled={actionBusy || loading}
                    onClick={() => void startRun({ scope: 'selected', numbers: selectedNumbers })}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-50 px-3.5 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-950/60 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Запустить выбранные ({selectedNumbers.length})</span>
                  </button>
                )}

                {selectedCategory !== 'all' && (
                  <button
                    type="button"
                    disabled={actionBusy || loading}
                    onClick={() => void startRun({ scope: 'category', categoryId: selectedCategory })}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Запустить категорию ({categoryCounts[selectedCategory] ?? 0})</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={actionBusy || loading || catalog.length === 0}
                  onClick={() => void startRun({ scope: 'all' })}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Запустить все тесты</span>
                </button>
              </>
            )}

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadSnapshot(false)}
              title="Обновить состояние"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-50 hover:text-zinc-900 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              <span>Обновить</span>
            </button>
          </div>
        </div>

        {/* Metrics Strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-zinc-200 pt-4 sm:grid-cols-4 dark:border-zinc-800">
          <div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Всего в каталоге</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {catalog.length}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Пройдено</div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
              {run?.passedCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Сбоев</div>
            <div
              className={cn(
                'mt-0.5 text-lg font-semibold tabular-nums',
                (run?.failedCount ?? 0) > 0
                  ? 'text-rose-700 dark:text-rose-400'
                  : 'text-zinc-900 dark:text-zinc-100',
              )}
            >
              {run?.failedCount ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {isRunning ? 'Прогресс выполнения' : 'Время последнего прогона'}
            </div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {isRunning ? progressText : formatDurationRu(run?.durationMs ?? null)}
            </div>
          </div>
        </div>

        {errorMessage && (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {run?.error && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{run.error}</span>
          </div>
        )}
      </div>

      {/* Category & Status Filters + Search */}
      <div className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedCategory('all')}
            className={cn(
              'rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap',
              selectedCategory === 'all'
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700',
            )}
          >
            Все разделы · {categoryCounts.all ?? 0}
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              title={cat.description}
              onClick={() => setSelectedCategory(cat.id)}
              className={cn(
                'rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap',
                selectedCategory === cat.id
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                  : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700',
              )}
            >
              {cat.label} · {categoryCounts[cat.id] ?? 0}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Поиск по номеру (020), названию или проверяемой функции..."
              className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 pl-8 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:bg-zinc-900"
            />
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-zinc-100 p-1 dark:bg-zinc-800">
            {(
              [
                { id: 'all', label: 'Все' },
                { id: 'passed', label: 'Пройдены' },
                { id: 'failed', label: 'Сбои' },
                { id: 'pending', label: 'Ожидают' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap',
                  statusFilter === item.id
                    ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          {run && run.logs.length > 0 && (
            <button
              type="button"
              onClick={() => setShowConsole((v) => !v)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>{showConsole ? 'Скрыть лог' : 'Показать лог'}</span>
            </button>
          )}
        </div>

        {showConsole && run && run.logs.length > 0 && (
          <pre className="max-h-56 overflow-auto rounded-lg border border-zinc-200 bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200 dark:border-zinc-800">
            {run.logs.join('\n')}
          </pre>
        )}
      </div>

      {/* Numbered Test Catalog & Live Results */}
      <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2.5 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          <label className="inline-flex cursor-pointer items-center gap-2 font-medium text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleSelectVisible}
              className="h-3.5 w-3.5 rounded border-zinc-300 accent-blue-600"
            />
            <span>Выбрать отображаемые ({filteredTests.length})</span>
          </label>
          {selectedNumbers.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedNumbers([])}
              className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
            >
              Снять выделение ({selectedNumbers.length})
            </button>
          )}
        </div>

        {loading && catalog.length === 0 ? (
          <div className="flex items-center justify-center gap-2 px-6 py-12 text-xs text-zinc-500 dark:text-zinc-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Загрузка каталога проверок…</span>
          </div>
        ) : filteredTests.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              По текущим фильтрам тесты не найдены.
            </p>
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('all');
                setStatusFilter('all');
                setSearchQuery('');
              }}
              className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              Сбросить фильтры
            </button>
          </div>
        ) : (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {filteredTests.map((entry) => {
              const result = run?.resultsByNumber?.[entry.number];
              const status = getEffectiveStatus(entry, result);
              const statusMeta = STATUS_DISPLAY[status];
              const StatusIcon = statusMeta.Icon;
              const checked = selectedSet.has(entry.number);

              return (
                <div
                  key={entry.number}
                  className={cn(
                    'flex flex-col gap-2 px-4 py-3 transition-colors hover:bg-zinc-50/80 dark:hover:bg-zinc-800/30',
                    status === 'failed' && 'bg-rose-50/40 dark:bg-rose-950/15',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <input
                        type="checkbox"
                        checked={checked}
                        aria-label={`Выбрать тест ${entry.code}`}
                        onChange={() => toggleSelectNumber(entry.number)}
                        className="mt-1 h-3.5 w-3.5 shrink-0 rounded border-zinc-300 accent-blue-600"
                      />

                      <span className="mt-0.5 shrink-0 font-mono text-xs font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">
                        № {entry.code}
                      </span>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {entry.titleRu}
                        </div>
                        <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                          {entry.descriptionRu}
                        </p>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                          <span>{categoryLabelMap.get(entry.category) ?? entry.category}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">строка {entry.lineNumber}</span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate font-mono max-w-[420px]" title={entry.rawName}>
                            {entry.rawName}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      <div className="text-right">
                        <div className={cn('inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap', statusMeta.textClass)}>
                          <StatusIcon className={cn('h-3.5 w-3.5', status === 'running' && 'animate-spin')} />
                          <span>{statusMeta.label}</span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                          {formatDurationRu(result?.durationMs ?? null)}
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={isRunning || actionBusy}
                        onClick={() => void startRun({ scope: 'selected', numbers: [entry.number] })}
                        title={`Запустить тест № ${entry.code}`}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:border-blue-500 hover:text-blue-600 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-300 dark:hover:border-blue-400 dark:hover:text-blue-400 whitespace-nowrap"
                      >
                        <Play className="h-3 w-3" />
                        <span>Запуск</span>
                      </button>
                    </div>
                  </div>

                  {status === 'failed' && result?.reason && (
                    <div className="ml-16 rounded-lg border border-rose-200/80 bg-rose-50/70 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
                      <span className="font-semibold">Причина: </span>
                      <span>{result.reason}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
