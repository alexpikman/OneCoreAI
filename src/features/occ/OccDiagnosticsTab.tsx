import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  FileCode2,
  History,
  Info,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';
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

type KindFilter = 'all' | 'recommendations' | 'autofix' | 'history' | 'rollbackable';
type SeverityFilter = 'all' | OccRecommendation['severity'];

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

  const [searchQuery, setSearchQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [severityFilter, setSeverityFilter] = useState<SeverityFilter>('all');

  const togglePreview = (id: string) => {
    setExpandedPreviewIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const filteredRecommendations = useMemo(() => {
    if (kindFilter === 'history' || kindFilter === 'rollbackable') return [];
    const q = searchQuery.trim().toLowerCase();
    return occState.recommendations.filter((rec) => {
      if (kindFilter === 'autofix' && !rec.canAutoFix) return false;
      if (severityFilter !== 'all' && rec.severity !== severityFilter) return false;
      if (!q) return true;
      return `${rec.title} ${rec.category} ${rec.whatsWrong} ${rec.whyItMatters} ${rec.howToFix} ${rec.affectedFiles.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [occState.recommendations, kindFilter, severityFilter, searchQuery]);

  const filteredHistory = useMemo(() => {
    if (kindFilter === 'recommendations' || kindFilter === 'autofix' || severityFilter !== 'all') return [];
    const q = searchQuery.trim().toLowerCase();
    return occState.history.filter((entry) => {
      const canRollback = !entry.rolledBack && Boolean(entry.beforeSnapshot || entry.fileBackup);
      if (kindFilter === 'rollbackable' && !canRollback) return false;
      if (!q) return true;
      return `${entry.title} ${entry.summary} ${entry.target} ${entry.kind} ${entry.id}`
        .toLowerCase()
        .includes(q);
    });
  }, [occState.history, kindFilter, severityFilter, searchQuery]);

  const totalCount = occState.recommendations.length + occState.history.length;
  const filteredCount = filteredRecommendations.length + filteredHistory.length;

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
    <div className="space-y-4">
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

      <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <div>
            <div className="flex items-center gap-2">
              <Wrench className="h-4 w-4 text-blue-500" />
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Живая диагностика расхождений и история отката
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Реальные проверки состояния репозитория, контрактов ролей, битых ссылок, а также история изменений с точным откатом.
            </p>
          </div>
          <span className="font-mono text-xs text-zinc-500 tabular-nums">
            Находок: {occState.recommendations.length} · Истории: {occState.history.length}
          </span>
        </div>

        <UniversalListToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Поиск по диагностическим находкам, файлам, категориям и истории…"
          searchAriaLabel="Поиск в диагностике и истории отката"
          filters={[
            {
              id: 'occ-diag-kind-filter',
              ariaLabel: 'Тип записи',
              value: kindFilter,
              onChange: (val) => setKindFilter(val as KindFilter),
              options: [
                { value: 'all', label: `Все записи (${totalCount})` },
                { value: 'recommendations', label: `Диагностика (${occState.recommendations.length})` },
                { value: 'autofix', label: `С автоисправлением (${occState.recommendations.filter((r) => r.canAutoFix).length})` },
                { value: 'history', label: `История изменений (${occState.history.length})` },
                {
                  value: 'rollbackable',
                  label: `Доступные к откату (${occState.history.filter((h) => !h.rolledBack && (h.beforeSnapshot || h.fileBackup)).length})`,
                },
              ],
            },
            {
              id: 'occ-diag-severity-filter',
              ariaLabel: 'Приоритет находки',
              value: severityFilter,
              onChange: (val) => setSeverityFilter(val as SeverityFilter),
              options: [
                { value: 'all', label: 'Любой приоритет' },
                { value: 'critical', label: 'Критично' },
                { value: 'high', label: 'Высокий' },
                { value: 'medium', label: 'Средний' },
                { value: 'info', label: 'Информация' },
              ],
            },
          ]}
        />

        <UniversalListStateView
          totalCount={totalCount}
          filteredCount={filteredCount}
          hasSearch={Boolean(searchQuery.trim())}
          hasActiveFilters={kindFilter !== 'all' || severityFilter !== 'all'}
          emptyIcon={<Wrench className="h-8 w-8 text-zinc-400" />}
          emptyTitle="Расхождений и записей изменений нет"
          emptyDescription="Критических расхождений не обнаружено, история правок пуста."
          onResetSearch={() => setSearchQuery('')}
          onResetFilters={() => {
            setKindFilter('all');
            setSeverityFilter('all');
          }}
        >
          <div className="space-y-2.5">
            {filteredRecommendations.map((rec) => {
              const sev = SEVERITY_META[rec.severity];
              const previewOpen = expandedPreviewIds.includes(rec.id);
              return (
                <UniversalListCard
                  key={rec.id}
                  icon={sev.icon}
                  className={sev.border}
                  title={rec.title}
                  badges={
                    <>
                      <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold', sev.badge)}>
                        {sev.label}
                      </span>
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        {rec.category}
                      </span>
                    </>
                  }
                  subtitle={
                    <div className="space-y-1.5 pt-0.5">
                      <div>
                        <span className="font-semibold text-zinc-700 dark:text-zinc-200">Что не так: </span>
                        {rec.whatsWrong}
                      </div>
                      <div>
                        <span className="font-semibold text-zinc-700 dark:text-zinc-200">Почему важно: </span>
                        {rec.whyItMatters}
                      </div>
                      <div>
                        <span className="font-semibold text-zinc-700 dark:text-zinc-200">Как исправить: </span>
                        {rec.howToFix}
                      </div>
                      {previewOpen && rec.autoFixPreview && (
                        <pre className="mt-2 max-h-52 overflow-auto rounded-lg border border-zinc-200 bg-zinc-950 p-3 font-mono text-[11px] leading-5 text-zinc-200 dark:border-zinc-800">
                          {rec.autoFixPreview}
                        </pre>
                      )}
                    </div>
                  }
                  meta={
                    rec.affectedFiles.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {rec.affectedFiles.map((filePath) => (
                          <button
                            key={filePath}
                            type="button"
                            onClick={() => onOpenFileInExplorer(filePath)}
                            className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[10.5px] text-blue-600 hover:border-blue-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-blue-400"
                          >
                            <FileCode2 className="h-3 w-3" />
                            {filePath}
                          </button>
                        ))}
                      </div>
                    ) : undefined
                  }
                  actions={
                    rec.canAutoFix ? (
                      <div className="flex items-center gap-1.5">
                        {rec.autoFixPreview && (
                          <button
                            type="button"
                            onClick={() => togglePreview(rec.id)}
                            className="h-7 rounded-md border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
                          >
                            {previewOpen ? 'Скрыть патч' : 'Патч'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setPendingRecommendation(rec)}
                          className="h-7 rounded-md bg-blue-600 px-2.5 text-[11px] font-semibold text-white transition hover:bg-blue-500 whitespace-nowrap"
                        >
                          {rec.autoFixLabel || 'Исправить'}
                        </button>
                      </div>
                    ) : undefined
                  }
                />
              );
            })}

            {filteredHistory.map((entry) => {
              const canRollback =
                !entry.rolledBack && Boolean(entry.beforeSnapshot || entry.fileBackup);
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<History className="h-4 w-4 text-violet-500" />}
                  className={entry.rolledBack ? 'opacity-75' : undefined}
                  title={entry.title}
                  badges={
                    <>
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                        {entry.kind}
                      </span>
                      {entry.rolledBack && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                          Откат выполнен
                        </span>
                      )}
                    </>
                  }
                  subtitle={entry.summary}
                  meta={
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[10.5px] text-zinc-400">
                      <span>{new Date(entry.timestamp).toLocaleString('ru-RU')}</span>
                      <span>Объект: {entry.target}</span>
                      <span>ID: {entry.id}</span>
                    </div>
                  }
                  actions={
                    canRollback ? (
                      <button
                        type="button"
                        onClick={() => setPendingRollback(entry)}
                        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 text-[11px] font-medium text-amber-800 transition hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70 whitespace-nowrap"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Откатить
                      </button>
                    ) : undefined
                  }
                />
              );
            })}
          </div>
        </UniversalListStateView>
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
