import React, { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Cpu, Gauge, History, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { useChatFacade, useProvidersFacade, useSystemFacade } from '../../store/facades';
import { cn } from '../../utils/cn';
import { CONTEXT_WINDOW_PRESETS, DEFAULT_TOKEN_BUDGET } from '../../utils/tokenEstimator';

const SOURCE_LABELS: Record<string, string> = {
  'general-agent': 'Основной агент',
  'provider-chat': 'Провайдер',
  'project-agent': 'Агент проекта',
  subagent: 'Субагент',
};

const formatPresetLabel = (tokens: number) =>
  tokens >= 1024 ? `${Math.round(tokens / 1024)}K` : String(tokens);

export const SystemTokensView: React.FC = () => {
  const { inferenceSettings, modelSource, serverStatus, tokensPerSec } = useProvidersFacade();
  const {
    tokenBudget,
    updateTokenBudget,
    tokenUsageHistory,
    refreshTokenUsageHistory,
    clearTokenUsageHistory,
    applyContextSizeAndRestartIfNeeded,
    lastTokenUsage,
  } = useChatFacade();
  useSystemFacade();

  const [draftContextSize, setDraftContextSize] = useState(inferenceSettings.contextSize);
  const [applying, setApplying] = useState(false);
  const [applyNotice, setApplyNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  useEffect(() => {
    setDraftContextSize(inferenceSettings.contextSize);
  }, [inferenceSettings.contextSize]);

  useEffect(() => {
    void refreshTokenUsageHistory();
  }, [refreshTokenUsageHistory]);

  const latestHistoryEntry = tokenUsageHistory[0] ?? null;
  const lastPromptTotal =
    lastTokenUsage?.totalTokens ??
    lastTokenUsage?.promptTokens ??
    latestHistoryEntry?.totalTokens ??
    latestHistoryEntry?.promptTokens ??
    null;

  const handleApplyAndRestart = async () => {
    setApplying(true);
    setApplyNotice(null);
    const res = await applyContextSizeAndRestartIfNeeded(draftContextSize);
    setApplying(false);
    if (res.ok) {
      setApplyNotice({
        ok: true,
        text:
          modelSource === 'llama-server' && ['ready', 'loading'].includes(serverStatus)
            ? `Лимит ${draftContextSize.toLocaleString('ru-RU')} токенов сохранён и применён к llama-server.`
            : `Лимит ${draftContextSize.toLocaleString('ru-RU')} токенов и бюджет контекста сохранены.`,
      });
    } else {
      setApplyNotice({
        ok: false,
        text: res.error || 'Не удалось применить лимит контекста.',
      });
    }
  };

  const handleReset = () => {
    setDraftContextSize(16384);
    updateTokenBudget({ ...DEFAULT_TOKEN_BUDGET });
    setApplyNotice(null);
  };

  const handleRefreshHistory = async () => {
    setHistoryLoading(true);
    await refreshTokenUsageHistory();
    setHistoryLoading(false);
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      {/* KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Макс. окно запроса (n_ctx)</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {inferenceSettings.contextSize.toLocaleString('ru-RU')}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Резерв на полный ответ</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {tokenBudget.responseReserveTokens.toLocaleString('ru-RU')} tok
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Последний запрос</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {lastPromptTotal !== null ? `${lastPromptTotal.toLocaleString('ru-RU')} tok` : 'Нет данных'}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Текущая скорость</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {tokensPerSec} tok/s
          </div>
        </div>
      </div>

      {/* Context Window & Budget Configuration */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Максимальное количество токенов для обработки запроса
              </h2>
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Настройте предельный размер контекста (n_ctx), резерв для полного ответа и авто-сжатие. При изменении лимита работающий llama-server автоматически перезапустится с новым параметром.
            </p>
          </div>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Сбросить
          </button>
        </div>

        <div className="mt-5 space-y-5">
          {/* Primary n_ctx slider + presets */}
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="system-nctx-input" className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Лимит контекста модели (n_ctx)
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="system-nctx-input"
                  type="number"
                  min={4096}
                  max={262144}
                  step={1024}
                  value={draftContextSize}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    if (Number.isFinite(num)) {
                      setDraftContextSize(Math.max(4096, Math.min(262144, Math.round(num))));
                    }
                  }}
                  className="h-8 w-28 rounded-lg border border-zinc-200 bg-white px-2.5 text-right font-mono text-xs font-semibold tabular-nums text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <span className="text-xs text-zinc-500">токенов</span>
              </div>
            </div>

            <input
              type="range"
              aria-label="Ползунок максимального количества токенов n_ctx"
              min={4096}
              max={262144}
              step={1024}
              value={draftContextSize}
              onChange={(e) => setDraftContextSize(Number(e.target.value))}
              className="mt-3 w-full accent-blue-600 cursor-pointer"
            />

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              {CONTEXT_WINDOW_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setDraftContextSize(preset)}
                  className={cn(
                    'h-7 rounded-lg border px-2.5 font-mono text-[11px] font-medium tabular-nums transition-colors',
                    draftContextSize === preset
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-zinc-200 bg-white text-zinc-700 hover:border-blue-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
                  )}
                >
                  {formatPresetLabel(preset)} ({preset.toLocaleString('ru-RU')})
                </button>
              ))}
            </div>
          </div>

          {/* 3 Secondary Budget Sliders */}
          <div className="grid gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/50">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-zinc-800 dark:text-zinc-200">Резерв ответа</span>
                <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                  {tokenBudget.responseReserveTokens} tok
                </span>
              </div>
              <input
                type="range"
                aria-label="Резерв токенов на ответ"
                min={512}
                max={16384}
                step={256}
                value={tokenBudget.responseReserveTokens}
                onChange={(e) => updateTokenBudget({ responseReserveTokens: Number(e.target.value) })}
                className="mt-2.5 w-full accent-blue-600 cursor-pointer"
              />
              <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                Гарантирует место для генерации полного, необрезанного ответа.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/50">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-zinc-800 dark:text-zinc-200">Глубина истории</span>
                <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                  {tokenBudget.maxHistoryMessages} сообщ.
                </span>
              </div>
              <input
                type="range"
                aria-label="Максимальное число сообщений истории"
                min={0}
                max={40}
                step={1}
                value={tokenBudget.maxHistoryMessages}
                onChange={(e) => updateTokenBudget({ maxHistoryMessages: Number(e.target.value) })}
                className="mt-2.5 w-full accent-blue-600 cursor-pointer"
              />
              <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                Сколько последних сообщений диалога передаётся в каждый запрос.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/50">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-zinc-800 dark:text-zinc-200">Авто-контекст файлов</span>
                <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                  {tokenBudget.maxInitialContextChars.toLocaleString('ru-RU')} симв.
                </span>
              </div>
              <input
                type="range"
                aria-label="Лимит символов начального контекста файлов"
                min={1000}
                max={48000}
                step={1000}
                value={tokenBudget.maxInitialContextChars}
                onChange={(e) => updateTokenBudget({ maxInitialContextChars: Number(e.target.value) })}
                className="mt-2.5 w-full accent-blue-600 cursor-pointer"
              />
              <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                Лимит автоматического чтения ключевых файлов проекта на старте задачи.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-4 dark:border-zinc-800">
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-xs text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={tokenBudget.autoCompactOnOverflow}
                onChange={(e) => updateTokenBudget({ autoCompactOnOverflow: e.target.checked })}
                className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
              />
              <span>Автоматически сжимать старые шаги контекста при переполнении (exceed_context_size_error)</span>
            </label>

            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApplyAndRestart()}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-50"
            >
              <Gauge className="h-3.5 w-3.5" />
              <span>{applying ? 'Применяю…' : 'Сохранить и применить'}</span>
            </button>
          </div>

          {applyNotice && (
            <div
              role="status"
              className={cn(
                'flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs',
                applyNotice.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-300'
                  : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300',
              )}
            >
              {applyNotice.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
              <span>{applyNotice.text}</span>
            </div>
          )}
        </div>
      </section>

      {/* Token Usage History */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              История использования токенов
            </h2>
            <span className="font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
              · {tokenUsageHistory.length} записей
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={historyLoading}
              onClick={() => void handleRefreshHistory()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', historyLoading && 'animate-spin')} />
              <span>Обновить</span>
            </button>
            {tokenUsageHistory.length > 0 && (
              <button
                type="button"
                onClick={() => void clearTokenUsageHistory()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-200 px-3 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/30"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Очистить</span>
              </button>
            )}
          </div>
        </div>

        {tokenUsageHistory.length === 0 ? (
          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            Записей об использовании токенов пока нет. После отправки сообщений в чате здесь появится детальная статистика по каждому запросу.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">Время</th>
                  <th className="py-2 pr-3 font-medium">Источник / Модель</th>
                  <th className="py-2 pr-3 font-medium text-right">Вход</th>
                  <th className="py-2 pr-3 font-medium text-right">Выход</th>
                  <th className="py-2 pr-3 font-medium text-right">Нагрузка</th>
                  <th className="py-2 pr-3 font-medium text-right">Скорость</th>
                  <th className="py-2 font-medium text-right">Статус</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                {tokenUsageHistory.slice(0, 60).map((entry) => {
                  const promptUsed = entry.promptTokens ?? entry.estimatedPromptTokens ?? 0;
                  const pct = entry.usagePct ?? (entry.contextLimit > 0 ? Math.round((promptUsed / entry.contextLimit) * 100) : 0);
                  const isCrit = pct >= 90 || entry.status === 'exceeded';
                  const isWarn = !isCrit && pct >= 75;
                  return (
                    <tr key={entry.id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/30">
                      <td className="py-2 pr-3 font-mono text-[11px] tabular-nums text-zinc-500 whitespace-nowrap">
                        {new Date(entry.timestamp).toLocaleString('ru-RU', {
                          day: '2-digit',
                          month: '2-digit',
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </td>
                      <td className="py-2 pr-3 min-w-[180px]">
                        <div className="font-medium text-zinc-800 dark:text-zinc-200">
                          {SOURCE_LABELS[entry.source] ?? entry.source}
                          {entry.compacted && (
                            <span className="ml-1.5 text-[10px] font-normal text-amber-600 dark:text-amber-400">
                              · сжато
                            </span>
                          )}
                        </div>
                        {entry.unit && (
                          <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                            {entry.unit === 'model-request' ? 'Отдельный запрос модели' : 'Полная задача агента'}
                          </div>
                        )}
                        <div
                          title={entry.operationId ? `Операция: ${entry.operationId}\nКорреляция: ${entry.correlationId ?? 'нет'}` : undefined}
                          className="truncate max-w-[240px] font-mono text-[10.5px] text-zinc-500"
                        >
                          {entry.model}
                        </div>
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                        {promptUsed.toLocaleString('ru-RU')}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                        {entry.completionTokens !== null ? entry.completionTokens.toLocaleString('ru-RU') : '—'}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 font-semibold',
                            isCrit
                              ? 'text-rose-600 dark:text-rose-400'
                              : isWarn
                                ? 'text-orange-600 dark:text-orange-400'
                                : 'text-zinc-700 dark:text-zinc-300',
                          )}
                        >
                          {isCrit && <AlertCircle className="h-3 w-3 shrink-0" />}
                          {isWarn && <AlertTriangle className="h-3 w-3 shrink-0" />}
                          <span>
                            {pct}% / {entry.contextLimit.toLocaleString('ru-RU')}
                          </span>
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-400 whitespace-nowrap">
                        {entry.tokensPerSecond !== null ? `${entry.tokensPerSecond} tok/s` : '—'}
                      </td>
                      <td className="py-2 text-right whitespace-nowrap">
                        <span
                          className={cn(
                            'font-mono text-[11px] font-medium',
                            entry.status === 'success'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : entry.status === 'exceeded' || entry.status === 'error'
                                ? 'text-rose-600 dark:text-rose-400'
                                : 'text-zinc-500',
                          )}
                        >
                          {entry.status === 'success'
                            ? 'Успешно'
                            : entry.status === 'exceeded'
                              ? 'Превышен контекст'
                              : entry.status === 'cancelled'
                                ? 'Отменено'
                                : 'Ошибка'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
