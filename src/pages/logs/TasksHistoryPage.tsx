import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ClipboardList, History, RefreshCw } from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

interface CompletedTaskItem {
  id: string;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'done';
  projectId: string;
  projectName: string;
  updatedAt?: string;
  createdAt?: string;
}

interface ProjectHistoryEntry {
  id: string;
  projectId: string;
  projectName: string;
  timestamp: string;
  kind: string;
  summary: string;
  exitCode?: number;
  taskId?: string;
  taskExecution?: boolean;
  executionStatus?: 'completed' | 'failed' | 'cancelled' | 'awaiting_approval';
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
}

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.round(durationMs / 1000));
  if (totalSeconds < 60) return `${totalSeconds} сек.`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes} мин. ${seconds} сек.` : `${minutes} мин.`;
}

export const TasksHistoryPage: React.FC = () => {
  const { uiStyle, projects } = useOneCoreStore();
  const tokens = getPageUiTokens(uiStyle);

  const [tasks, setTasks] = useState<CompletedTaskItem[]>([]);
  const [historyEntries, setHistoryEntries] = useState<ProjectHistoryEntry[]>([]);
  const [projectFilterId, setProjectFilterId] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [tasksRes, historyRes] = await Promise.all([
        apiFetch('/api/tasks'),
        apiFetch('/api/project-history'),
      ]);
      const tasksData = (await tasksRes.json()) as { ok?: boolean; tasks?: CompletedTaskItem[]; error?: string };
      if (!tasksRes.ok || !tasksData.ok) throw new Error(tasksData.error || 'Не удалось загрузить задачи.');

      const historyData = (await historyRes.json()) as {
        ok?: boolean;
        entries?: ProjectHistoryEntry[];
      };

      setTasks((tasksData.tasks ?? []).filter((task) => task.status === 'done'));
      setHistoryEntries(historyData.entries ?? []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить историю задач.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((task) => {
      if (projectFilterId && task.projectId !== projectFilterId) return false;
      if (!q) return true;
      return `${task.title} ${task.description} ${task.projectName}`.toLowerCase().includes(q);
    });
  }, [tasks, projectFilterId, query]);

  const filteredHistory = useMemo(() => {
    const q = query.trim().toLowerCase();
    return historyEntries
      .filter((entry) => {
        if (projectFilterId && entry.projectId !== projectFilterId) return false;
        if (!q) return true;
        return `${entry.summary} ${entry.projectName} ${entry.kind}`.toLowerCase().includes(q);
      })
      .slice(0, 50);
  }, [historyEntries, projectFilterId, query]);

  const hasSearch = Boolean(query.trim());
  const hasFilters = Boolean(projectFilterId);

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'refresh-tasks-history',
            label: 'Обновить',
            icon: <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />,
            onClick: () => void refresh(),
            disabled: loading,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <ClipboardList className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          <h1 className="text-xl font-semibold">История выполненных задач</h1>
        </div>
      </PageHeader>
      <PageContent contentClassName="space-y-5 pb-5">
        <UniversalListToolbar
          searchValue={query}
          onSearchChange={setQuery}
          searchPlaceholder="Поиск по выполненным задачам и действиям…"
          searchAriaLabel="Поиск по истории выполненных задач"
          filters={[
            {
              id: 'tasks-history-project-filter',
              ariaLabel: 'Фильтр по проекту',
              value: projectFilterId,
              onChange: setProjectFilterId,
              options: [
                { value: '', label: 'Все проекты' },
                ...projects.map((p) => ({ value: p.id, label: p.name })),
              ],
            },
          ]}
        />

        <section className={cn('space-y-3 border p-5', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Завершённые задачи проектов ({filteredTasks.length})
            </h2>
          </div>

          <UniversalListStateView
            loading={loading}
            loadingText="Загрузка завершённых задач…"
            error={error}
            onRetry={() => void refresh()}
            totalCount={tasks.length}
            filteredCount={filteredTasks.length}
            hasSearch={hasSearch}
            hasActiveFilters={hasFilters}
            emptyIcon={<CheckCircle2 className="h-8 w-8 text-zinc-400" />}
            emptyTitle="Завершённых задач пока нет"
            emptyDescription="После перевода задач в статус «Готово» они отобразятся в этом разделе."
            onResetSearch={() => setQuery('')}
            onResetFilters={() => setProjectFilterId('')}
          >
            <div className="space-y-2.5">
              {filteredTasks.map((task) => (
                <UniversalListCard
                  key={task.id}
                  icon={<CheckCircle2 className="h-4 w-4 text-emerald-500" />}
                  title={task.title}
                  subtitle={task.description || undefined}
                  meta={
                    <>
                      <span>{task.projectName}</span>
                      <span>{task.updatedAt ? new Date(task.updatedAt).toLocaleString('ru-RU') : 'done'}</span>
                    </>
                  }
                />
              ))}
            </div>
          </UniversalListStateView>
        </section>

        <section className={cn('space-y-3 border p-5', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Журнал выполненных действий ({filteredHistory.length})
          </h2>

          <UniversalListStateView
            loading={loading}
            loadingText="Загрузка журнала действий…"
            error={error}
            onRetry={() => void refresh()}
            totalCount={historyEntries.length}
            filteredCount={filteredHistory.length}
            hasSearch={hasSearch}
            hasActiveFilters={hasFilters}
            emptyIcon={<History className="h-8 w-8 text-zinc-400" />}
            emptyTitle="Записей пока нет"
            emptyDescription="Выполненные действия в проектах появятся здесь автоматически."
            onResetSearch={() => setQuery('')}
            onResetFilters={() => setProjectFilterId('')}
          >
            <div className="space-y-2.5">
              {filteredHistory.map((entry) => (
                <UniversalListCard
                  key={entry.id}
                  icon={<History className="h-4 w-4 text-zinc-400" />}
                  title={entry.summary}
                  badges={
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {entry.kind}
                    </span>
                  }
                  meta={
                    <>
                      <span>{entry.projectName}</span>
                      <span>{new Date(entry.timestamp).toLocaleString('ru-RU')}</span>
                      {typeof entry.exitCode === 'number' && <span>exit {entry.exitCode}</span>}
                      {entry.taskExecution && typeof entry.durationMs === 'number' && (
                        <span>Время выполнения: {formatDuration(entry.durationMs)}</span>
                      )}
                    </>
                  }
                />
              ))}
            </div>
          </UniversalListStateView>
        </section>
      </PageContent>
    </PageLayout>
  );
};
