import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  History,
  RefreshCw,
  Settings,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { cn } from '../../utils/cn';
import { CONTEXT_WINDOW_PRESETS, recommendContextSize } from '../../utils/tokenEstimator';

const formatPreset = (n: number) => (n >= 1024 ? `${Math.round(n / 1024)}K` : String(n));

export const ContextBudgetModal: React.FC = () => {
  const {
    contextBudgetAdvisory,
    closeContextBudgetModal,
    resolveContextBudgetAndSend,
    inferenceSettings,
    tokenBudget,
    tokenUsageHistory,
    refreshTokenUsageHistory,
    clearTokenUsageHistory,
    files,
    includeProjectTree,
    includeTerminalOutput,
    setActiveTab,
    setSystemSection,
  } = useOneCoreStore();

  const [tab, setTab] = useState<'advisor' | 'history'>('advisor');
  const [contextSize, setContextSize] = useState(inferenceSettings.contextSize);
  const [maxHistoryMessages, setMaxHistoryMessages] = useState(tokenBudget.maxHistoryMessages);
  const [maxInitialContextChars, setMaxInitialContextChars] = useState(tokenBudget.maxInitialContextChars);
  const [responseReserveTokens, setResponseReserveTokens] = useState(tokenBudget.responseReserveTokens);
  const [droppedFiles, setDroppedFiles] = useState<string[]>([]);
  const [treeEnabled, setTreeEnabled] = useState(includeProjectTree);
  const [terminalEnabled, setTerminalEnabled] = useState(includeTerminalOutput);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    const onOpenHistory = () => setTab('history');
    window.addEventListener('onecore:open-token-history', onOpenHistory);
    return () => window.removeEventListener('onecore:open-token-history', onOpenHistory);
  }, []);

  useEffect(() => {
    if (!contextBudgetAdvisory?.open) return;
    setTab((prev) => (contextBudgetAdvisory.reason === 'manual' ? prev : 'advisor'));
    const suggested = contextBudgetAdvisory.serverReportedPromptTokens
      ? recommendContextSize(contextBudgetAdvisory.serverReportedPromptTokens + tokenBudget.responseReserveTokens)
      : inferenceSettings.contextSize;
    setContextSize(Math.max(inferenceSettings.contextSize, suggested));
    setMaxHistoryMessages(tokenBudget.maxHistoryMessages);
    setMaxInitialContextChars(tokenBudget.maxInitialContextChars);
    setResponseReserveTokens(tokenBudget.responseReserveTokens);
    setDroppedFiles([]);
    setTreeEnabled(includeProjectTree);
    setTerminalEnabled(includeTerminalOutput);
    void refreshTokenUsageHistory();
  }, [
    contextBudgetAdvisory?.open,
    contextBudgetAdvisory?.reason,
    contextBudgetAdvisory?.serverReportedPromptTokens,
    inferenceSettings.contextSize,
    tokenBudget.maxHistoryMessages,
    tokenBudget.maxInitialContextChars,
    tokenBudget.responseReserveTokens,
    includeProjectTree,
    includeTerminalOutput,
    refreshTokenUsageHistory,
  ]);

  const inContextFiles = useMemo(() => files.filter((f) => f.inContext), [files]);

  const projection = useMemo(() => {
    if (!contextBudgetAdvisory) {
      return { promptTokens: 0, totalWithReserve: 0, pct: 0 };
    }
    const baseHistoryRatio =
      tokenBudget.maxHistoryMessages > 0
        ? Math.min(1.5, maxHistoryMessages / tokenBudget.maxHistoryMessages)
        : maxHistoryMessages > 0
          ? 1
          : 0;
    const scaledHistory = Math.round(contextBudgetAdvisory.historyTokens * baseHistoryRatio);

    const droppedTokens = inContextFiles
      .filter((f) => droppedFiles.includes(f.path))
      .reduce((sum, f) => sum + f.tokensEstimate, 0);
    const treeDelta = includeProjectTree && !treeEnabled ? 180 : 0;
    const termDelta = includeTerminalOutput && !terminalEnabled ? 120 : 0;
    const charRatio =
      tokenBudget.maxInitialContextChars > 0
        ? maxInitialContextChars / tokenBudget.maxInitialContextChars
        : 1;
    const scaledFiles = Math.max(
      0,
      Math.round((contextBudgetAdvisory.filesTokens - droppedTokens - treeDelta - termDelta) * Math.min(1.5, Math.max(0.15, charRatio))),
    );

    const promptTokens =
      contextBudgetAdvisory.systemTokens +
      scaledFiles +
      scaledHistory +
      contextBudgetAdvisory.draftTokens +
      contextBudgetAdvisory.toolSchemaTokens;
    const totalWithReserve = promptTokens + responseReserveTokens;
    const pct = Math.min(200, Math.round((promptTokens / Math.max(1, contextSize)) * 100));
    return { promptTokens, totalWithReserve, pct, scaledHistory, scaledFiles };
  }, [
    contextBudgetAdvisory,
    contextSize,
    maxHistoryMessages,
    maxInitialContextChars,
    responseReserveTokens,
    droppedFiles,
    treeEnabled,
    terminalEnabled,
    inContextFiles,
    includeProjectTree,
    includeTerminalOutput,
    tokenBudget.maxHistoryMessages,
    tokenBudget.maxInitialContextChars,
  ]);

  if (!contextBudgetAdvisory?.open || typeof document === 'undefined') return null;

  const isCritical = projection.pct >= 90 || projection.totalWithReserve > contextSize;
  const isWarning = !isCritical && projection.pct >= 75;

  const handleAutoOptimize = () => {
    const needed = projection.promptTokens + responseReserveTokens;
    const targetPct = 0.8;
    const neededCtx = recommendContextSize(Math.ceil(needed / targetPct));
    if (neededCtx <= 65536) {
      setContextSize(neededCtx);
    } else {
      setContextSize(Math.max(contextSize, 32768));
      setMaxHistoryMessages(Math.min(maxHistoryMessages, 6));
      setMaxInitialContextChars(Math.min(maxInitialContextChars, 6000));
    }
  };

  const handleApply = async () => {
    setApplying(true);
    await resolveContextBudgetAndSend({
      contextSize,
      tokenBudgetPatch: {
        responseReserveTokens,
        maxHistoryMessages,
        maxInitialContextChars,
      },
      resend: Boolean(contextBudgetAdvisory.pendingPrompt.trim() || contextBudgetAdvisory.pendingAttachments.length > 0),
      dropInContextFiles: droppedFiles,
      includeProjectTree: treeEnabled,
      includeTerminalOutput: terminalEnabled,
    });
    setApplying(false);
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Управление контекстом токенов"
      className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Основной агент · Прогноз и лимит токенов
              </h2>
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                  contextBudgetAdvisory.reason === 'server-exceeded'
                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    : contextBudgetAdvisory.reason === 'preflight-95'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
                )}
              >
                {contextBudgetAdvisory.reason === 'server-exceeded'
                  ? 'exceed_context_size_error'
                  : contextBudgetAdvisory.reason === 'preflight-95'
                    ? 'Предпроверка >=95%'
                    : 'Балансировка'}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Настройте лимит n_ctx и объём контекста ползунками, чтобы запрос гарантированно прошёл и вернул полный ответ без обрезки.
            </p>
          </div>
          <button
            type="button"
            onClick={closeContextBudgetModal}
            aria-label="Закрыть окно"
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/70 px-5 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTab('advisor')}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors',
                tab === 'advisor'
                  ? 'bg-white text-blue-600 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-blue-400 dark:ring-zinc-700'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
              )}
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>Ползунки и рекомендации</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors',
                tab === 'history'
                  ? 'bg-white text-blue-600 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-blue-400 dark:ring-zinc-700'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
              )}
            >
              <History className="h-3.5 w-3.5" />
              <span>История токенов ({tokenUsageHistory.length})</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              closeContextBudgetModal();
              setSystemSection('tokens');
              setActiveTab('system');
            }}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            <Settings className="h-3.5 w-3.5" />
            <span>Система → Токены</span>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'advisor' ? (
            <>
              {/* Live Meter */}
              <div
                className={cn(
                  'rounded-xl border p-4',
                  isCritical
                    ? 'border-rose-500/50 bg-rose-500/5'
                    : isWarning
                      ? 'border-orange-500/50 bg-orange-500/5'
                      : 'border-emerald-500/40 bg-emerald-500/5',
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 font-semibold',
                      isCritical
                        ? 'text-rose-700 dark:text-rose-300'
                        : isWarning
                          ? 'text-orange-700 dark:text-orange-300'
                          : 'text-emerald-700 dark:text-emerald-300',
                    )}
                  >
                    {isCritical ? (
                      <AlertCircle className="h-4 w-4 shrink-0" />
                    ) : isWarning ? (
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                    )}
                    <span>
                      {isCritical
                        ? 'Риск переполнения или неполного ответа'
                        : isWarning
                          ? 'Повышенная загрузка контекста (75–89%)'
                          : 'Контекст и резерв ответа сбалансированы'}
                    </span>
                  </span>
                  <span className="font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {projection.promptTokens.toLocaleString('ru-RU')} + {responseReserveTokens.toLocaleString('ru-RU')} рез. / {contextSize.toLocaleString('ru-RU')} ({projection.pct}%)
                  </span>
                </div>
                <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={cn(
                      'h-full transition-all duration-200',
                      isCritical ? 'bg-rose-500' : isWarning ? 'bg-orange-500' : 'bg-emerald-500',
                    )}
                    style={{ width: `${Math.min(100, projection.pct)}%` }}
                  />
                </div>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  <span>Системные: {contextBudgetAdvisory.systemTokens}</span>
                  <span>Файлы/дерево: {projection.scaledFiles ?? contextBudgetAdvisory.filesTokens}</span>
                  <span>История: {projection.scaledHistory ?? contextBudgetAdvisory.historyTokens}</span>
                  <span>Запрос: {contextBudgetAdvisory.draftTokens}</span>
                  {contextBudgetAdvisory.toolSchemaTokens > 0 && (
                    <span>Инструменты: {contextBudgetAdvisory.toolSchemaTokens}</span>
                  )}
                </div>
              </div>

              {/* Recommendations from General Agent */}
              {contextBudgetAdvisory.recommendations.length > 0 && (
                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/50 space-y-1.5">
                  <div className="font-semibold text-zinc-800 dark:text-zinc-200">
                    Рекомендации Основного агента
                  </div>
                  {contextBudgetAdvisory.recommendations.map((rec, idx) => (
                    <p key={idx} className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
                      • {rec}
                    </p>
                  ))}
                </div>
              )}

              {/* Interactive Sliders */}
              <div className="space-y-3">
                <div className="rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                      1. Максимальное окно контекста (n_ctx)
                    </span>
                    <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                      {contextSize.toLocaleString('ru-RU')} токенов
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Ползунок максимального окна контекста"
                    min={4096}
                    max={262144}
                    step={1024}
                    value={contextSize}
                    onChange={(e) => setContextSize(Number(e.target.value))}
                    className="mt-2.5 w-full accent-blue-600 cursor-pointer"
                  />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {CONTEXT_WINDOW_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setContextSize(preset)}
                        className={cn(
                          'h-6 rounded border px-2 font-mono text-[10.5px] tabular-nums transition-colors',
                          contextSize === preset
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-zinc-200 text-zinc-600 hover:border-blue-500 dark:border-zinc-700 dark:text-zinc-300',
                        )}
                      >
                        {formatPreset(preset)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-zinc-800 dark:text-zinc-200">2. История чата</span>
                      <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                        {maxHistoryMessages} сообщ.
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Ползунок глубины истории"
                      min={0}
                      max={40}
                      step={1}
                      value={maxHistoryMessages}
                      onChange={(e) => setMaxHistoryMessages(Number(e.target.value))}
                      className="mt-2 w-full accent-blue-600 cursor-pointer"
                    />
                  </div>

                  <div className="rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-zinc-800 dark:text-zinc-200">3. Авто-файлы</span>
                      <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                        {Math.round(maxInitialContextChars / 1000)}k симв.
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Ползунок лимита авто-контекста файлов"
                      min={1000}
                      max={48000}
                      step={1000}
                      value={maxInitialContextChars}
                      onChange={(e) => setMaxInitialContextChars(Number(e.target.value))}
                      className="mt-2 w-full accent-blue-600 cursor-pointer"
                    />
                  </div>

                  <div className="rounded-xl border border-zinc-200 p-3.5 dark:border-zinc-800">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-zinc-800 dark:text-zinc-200">4. Резерв ответа</span>
                      <span className="font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                        {responseReserveTokens} tok
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Ползунок резерва на полный ответ"
                      min={512}
                      max={8192}
                      step={256}
                      value={responseReserveTokens}
                      onChange={(e) => setResponseReserveTokens(Number(e.target.value))}
                      className="mt-2 w-full accent-blue-600 cursor-pointer"
                    />
                  </div>
                </div>
              </div>

              {/* Optional Context Checkboxes */}
              {(inContextFiles.length > 0 || includeProjectTree || includeTerminalOutput) && (
                <div className="rounded-xl border border-zinc-200 p-3.5 text-xs dark:border-zinc-800 space-y-2">
                  <div className="font-semibold text-zinc-800 dark:text-zinc-200">
                    Включённый контекст (снимите лишнее для экономии токенов)
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {includeProjectTree && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-zinc-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={treeEnabled}
                          onChange={(e) => setTreeEnabled(e.target.checked)}
                          className="rounded border-zinc-300 text-blue-600"
                        />
                        <span>Дерево проекта (~180 tok)</span>
                      </label>
                    )}
                    {includeTerminalOutput && (
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-zinc-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={terminalEnabled}
                          onChange={(e) => setTerminalEnabled(e.target.checked)}
                          className="rounded border-zinc-300 text-blue-600"
                        />
                        <span>Вывод терминала (~120 tok)</span>
                      </label>
                    )}
                    {inContextFiles.map((file) => {
                      const included = !droppedFiles.includes(file.path);
                      return (
                        <label
                          key={file.path}
                          className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-zinc-700 dark:text-zinc-300"
                        >
                          <input
                            type="checkbox"
                            checked={included}
                            onChange={(e) =>
                              setDroppedFiles((prev) =>
                                e.target.checked
                                  ? prev.filter((p) => p !== file.path)
                                  : [...prev, file.path],
                              )
                            }
                            className="rounded border-zinc-300 text-blue-600"
                          />
                          <span>
                            {file.path} ({file.tokensEstimate} tok)
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-600 dark:text-zinc-400">
                  Журнал расхода токенов по запросам
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void refreshTokenUsageHistory()}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-200 px-2.5 text-[11px] text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>Обновить</span>
                  </button>
                  {tokenUsageHistory.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void clearTokenUsageHistory()}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-200 px-2.5 text-[11px] text-rose-700 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-300 dark:hover:bg-rose-950/30"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Очистить</span>
                    </button>
                  )}
                </div>
              </div>
              {tokenUsageHistory.length === 0 ? (
                <p className="py-6 text-center text-xs text-zinc-500">
                  История использования токенов пока пуста.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-zinc-200 text-[11px] text-zinc-500 dark:border-zinc-800">
                      <tr>
                        <th className="py-2 pr-3">Время</th>
                        <th className="py-2 pr-3">Модель</th>
                        <th className="py-2 pr-3 text-right">Вход / Выход</th>
                        <th className="py-2 pr-3 text-right">Нагрузка</th>
                        <th className="py-2 text-right">Скорость</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                      {tokenUsageHistory.slice(0, 40).map((entry) => {
                        const promptUsed = entry.promptTokens ?? entry.estimatedPromptTokens ?? 0;
                        const pct = entry.usagePct ?? 0;
                        return (
                          <tr key={entry.id}>
                            <td className="py-2 pr-3 font-mono text-[11px] tabular-nums text-zinc-500 whitespace-nowrap">
                              {new Date(entry.timestamp).toLocaleTimeString('ru-RU')}
                            </td>
                            <td className="py-2 pr-3 font-mono text-[11px] text-zinc-800 dark:text-zinc-200 truncate max-w-[180px]">
                              {entry.model}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300 whitespace-nowrap">
                              {promptUsed.toLocaleString('ru-RU')} / {entry.completionTokens ?? '—'}
                            </td>
                            <td
                              className={cn(
                                'py-2 pr-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap',
                                pct >= 90 || entry.status === 'exceeded'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : pct >= 75
                                    ? 'text-orange-600 dark:text-orange-400'
                                    : 'text-zinc-700 dark:text-zinc-300',
                              )}
                            >
                              {pct}% ({entry.contextLimit.toLocaleString('ru-RU')})
                            </td>
                            <td className="py-2 text-right font-mono tabular-nums text-zinc-500 whitespace-nowrap">
                              {entry.tokensPerSecond !== null ? `${entry.tokensPerSecond} tok/s` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 px-5 py-3.5 dark:border-zinc-800">
          <button
            type="button"
            onClick={handleAutoOptimize}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-300"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Подобрать оптимально (Агент)</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeContextBudgetModal}
              className="h-9 rounded-lg border border-zinc-300 px-3.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Отмена
            </button>
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApply()}
              className="h-9 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {applying
                ? 'Применяю…'
                : contextBudgetAdvisory.pendingPrompt.trim() || contextBudgetAdvisory.pendingAttachments.length > 0
                  ? 'Применить и получить полный ответ'
                  : 'Сохранить настройки контекста'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
