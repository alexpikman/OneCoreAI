import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  History,
  Info,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type { OccChangeHistoryEntry, OccRecommendation, OccWorkspaceState } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { grantScopedSideEffectClickApproval } from '../../utils/sideEffectApproval';
import { OccImportanceModal } from './OccImportanceModal';

interface OccDiagnosticsTabProps {
  occState: OccWorkspaceState;
  onStateUpdated: (nextState: OccWorkspaceState) => void;
  onOpenFileInExplorer: (filePath: string) => void;
}

const SEVERITY_META: Record<
  OccRecommendation['severity'],
  { label: string; border: string; badge: string; icon: React.ReactNode }
> = {
  critical: {
    label: 'Критично',
    border: 'border-rose-300 dark:border-rose-900/70',
    badge: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    icon: <AlertCircle className="h-4 w-4 text-rose-500" />,
  },
  high: {
    label: 'Высокий приоритет',
    border: 'border-amber-300 dark:border-amber-900/70',
    badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
    icon: <AlertTriangle className="h-4 w-4 text-amber-500" />,
  },
  medium: {
    label: 'Средний приоритет',
    border: 'border-blue-200 dark:border-blue-900/60',
    badge: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
    icon: <Info className="h-4 w-4 text-blue-500" />,
  },
  info: {
    label: 'Информация',
    border: 'border-zinc-200 dark:border-zinc-800',
    badge: 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300',
    icon: <Sparkles className="h-4 w-4 text-zinc-500" />,
  },
};

export const OccDiagnosticsTab: React.FC<OccDiagnosticsTabProps> = ({
  occState,
  onStateUpdated,
  onOpenFileInExplorer,
}) => {
  const [expandedPreviewIds, setExpandedPreviewIds] = useState<string[]>([]);
  const [pendingRecommendation, setPendingRecommendation] = useState<OccRecommendation | null>(null);
  const [pendingRollback, setPendingRollback] = useState<OccChangeHistoryEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const togglePreview = (id: string) => {
    setExpandedPreviewIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleConfirmApplyRecommendation = async () => {
    if (!pendingRecommendation) return;
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      grantScopedSideEffectClickApproval('occ.config.write', `occ-rec:${pendingRecommendation.id}`);
      const res = await apiFetch(
        `/api/occ/recommendations/${encodeURIComponent(pendingRecommendation.id)}/apply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: OccWorkspaceState;
      };
      if (!res.ok || !data.ok || !data.state) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onStateUpdated(data.state);
      setActionSuccess(`Рекомендация «${pendingRecommendation.title}» применена с созданием точки отката.`);
      setPendingRecommendation(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось применить рекомендацию');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRollback = async () => {
    if (!pendingRollback) return;
    setBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      grantScopedSideEffectClickApproval('occ.history.rollback', `occ-rollback:${pendingRollback.id}`);
      const res = await apiFetch(
        `/api/occ/history/${encodeURIComponent(pendingRollback.id)}/rollback`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: OccWorkspaceState;
      };
      if (!res.ok || !data.ok || !data.state) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onStateUpdated(data.state);
      setActionSuccess(`Состояние «${pendingRollback.target}» восстановлено из истории изменений OCC.`);
      setPendingRollback(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось выполнить откат');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {actionError && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
          {actionError}
        </div>
      )}
      {actionSuccess && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
          {actionSuccess}
        </div>
      )}

      {/* Diagnostics & Semi-Auto Recommendations */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div>
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-blue-500" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Живая диагностика расхождений и рекомендации (полуавто)
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Реальные проверки состояния репозитория, контрактов ролей, битых ссылок и оркестратора без выдуманных заглушек.
            </p>
          </div>
          <span className="font-mono text-xs text-zinc-500 tabular-nums">
            Найдено: {occState.recommendations.length}
          </span>
        </div>

        {occState.recommendations.length === 0 ? (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            <span>Критических и предупреждающих расхождений не обнаружено.</span>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {occState.recommendations.map((rec) => {
              const sev = SEVERITY_META[rec.severity];
              const previewOpen = expandedPreviewIds.includes(rec.id);
              return (
                <article
                  key={rec.id}
                  className={cn(
                    'rounded-xl border bg-zinc-50/50 p-4 dark:bg-zinc-900/40',
                    sev.border,
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <span className="mt-0.5 shrink-0">{sev.icon}</span>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={cn('rounded px-2 py-0.5 text-[10px] font-semibold', sev.badge)}>
                            {sev.label}
                          </span>
                          <span className="font-mono text-[10px] text-zinc-500 uppercase">
                            {rec.category}
                          </span>
                        </div>
                        <h3 className="mt-1 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          {rec.title}
                        </h3>
                      </div>
                    </div>

                    {rec.canAutoFix && (
                      <div className="flex items-center gap-2">
                        {rec.autoFixPreview && (
                          <button
                            type="button"
                            onClick={() => togglePreview(rec.id)}
                            className="h-8 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                          >
                            {previewOpen ? 'Скрыть патч' : 'Показать патч'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPendingRecommendation(rec)}
                          className="h-8 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white transition hover:bg-blue-500"
                        >
                          {rec.autoFixLabel || 'Применить исправление'}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="mt-3 grid gap-2.5 text-xs md:grid-cols-3">
                    <div className="rounded-lg border border-zinc-200/80 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="text-[10px] font-semibold uppercase text-zinc-500">Что не так</div>
                      <p className="mt-1 leading-5 text-zinc-700 dark:text-zinc-300">{rec.whatsWrong}</p>
                    </div>
                    <div className="rounded-lg border border-zinc-200/80 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="text-[10px] font-semibold uppercase text-zinc-500">Почему важно</div>
                      <p className="mt-1 leading-5 text-zinc-700 dark:text-zinc-300">{rec.whyItMatters}</p>
                    </div>
                    <div className="rounded-lg border border-zinc-200/80 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="text-[10px] font-semibold uppercase text-zinc-500">Как исправить</div>
                      <p className="mt-1 leading-5 text-zinc-700 dark:text-zinc-300">{rec.howToFix}</p>
                    </div>
                  </div>

                  {rec.affectedFiles.length > 0 && (
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-zinc-500">Файлы:</span>
                      {rec.affectedFiles.map((filePath) => (
                        <button
                          key={filePath}
                          type="button"
                          onClick={() => onOpenFileInExplorer(filePath)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px] text-blue-600 hover:border-blue-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-blue-400"
                        >
                          <FileCode2 className="h-3 w-3" />
                          {filePath}
                        </button>
                      ))}
                    </div>
                  )}

                  {previewOpen && rec.autoFixPreview && (
                    <pre className="mt-3 max-h-52 overflow-auto rounded-lg border border-zinc-200 bg-zinc-950 p-3 font-mono text-[11px] leading-5 text-zinc-200 dark:border-zinc-800">
                      {rec.autoFixPreview}
                    </pre>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Change History & Real Rollback */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-violet-500" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              История изменений OCC и точный откат
            </h2>
          </div>
          <span className="font-mono text-xs text-zinc-500 tabular-nums">
            Записей: {occState.history.length}
          </span>
        </div>

        {occState.history.length === 0 ? (
          <p className="mt-4 text-xs text-zinc-500">
            Изменений конфигурации или файлов через One Core Construct ещё не выполнялось.
          </p>
        ) : (
          <div className="mt-4 space-y-2.5">
            {occState.history.map((entry) => {
              const canRollback =
                !entry.rolledBack && Boolean(entry.beforeSnapshot || entry.fileBackup);
              return (
                <div
                  key={entry.id}
                  className={cn(
                    'flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5',
                    entry.rolledBack
                      ? 'border-zinc-200 bg-zinc-50/50 opacity-75 dark:border-zinc-800 dark:bg-zinc-900/30'
                      : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-zinc-100 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                        {entry.kind}
                      </span>
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {entry.title}
                      </span>
                      {entry.rolledBack && (
                        <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          Откат выполнен
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{entry.summary}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[10.5px] text-zinc-400">
                      <span>{new Date(entry.timestamp).toLocaleString('ru-RU')}</span>
                      <span>Объект: {entry.target}</span>
                      <span>ID: {entry.id}</span>
                    </div>
                  </div>

                  {canRollback && (
                    <button
                      type="button"
                      onClick={() => setPendingRollback(entry)}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-medium text-amber-800 transition hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Откатить
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Importance Confirmation for Semi-Auto Fix */}
      <OccImportanceModal
        open={Boolean(pendingRecommendation)}
        title={pendingRecommendation ? `Применить рекомендацию: ${pendingRecommendation.title}` : ''}
        description={
          pendingRecommendation
            ? `${pendingRecommendation.howToFix} Будет создана резервная копия в истории изменений OCC.`
            : ''
        }
        riskLevel={
          pendingRecommendation?.severity === 'critical'
            ? 'critical'
            : pendingRecommendation?.severity === 'high'
              ? 'high'
              : 'medium'
        }
        previewDiff={pendingRecommendation?.autoFixPreview}
        confirmLabel="Применить с бэкапом"
        busy={busy}
        onConfirm={handleConfirmApplyRecommendation}
        onCancel={() => !busy && setPendingRecommendation(null)}
      />

      {/* Importance Confirmation for History Rollback */}
      <OccImportanceModal
        open={Boolean(pendingRollback)}
        title={pendingRollback ? `Откатить изменение: ${pendingRollback.title}` : ''}
        description={
          pendingRollback
            ? `Система восстановит точное состояние "${pendingRollback.target}" до применения правки от ${new Date(pendingRollback.timestamp).toLocaleString('ru-RU')}.`
            : ''
        }
        riskLevel={pendingRollback?.kind === 'file' ? 'high' : 'medium'}
        confirmLabel="Выполнить откат"
        busy={busy}
        onConfirm={handleConfirmRollback}
        onCancel={() => !busy && setPendingRollback(null)}
      />
    </div>
  );
};
