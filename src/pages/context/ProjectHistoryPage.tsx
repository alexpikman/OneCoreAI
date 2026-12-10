import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, History, RefreshCw } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { apiFetch } from '../../utils/apiFetch';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';

type HistoryKind = 'file_write' | 'command' | 'git' | 'undo' | 'task' | 'plan';

interface ProjectHistoryEntry {
  id: string;
  projectId: string;
  projectName: string;
  timestamp: string;
  kind: HistoryKind;
  summary: string;
  filePath?: string;
  command?: string;
  exitCode?: number;
}

interface ProjectHistoryPageProps {
  projectFilterId: string;
  onProjectFilterChange: (projectId: string) => void;
  onProjectCountChange: (count: number) => void;
}

const KIND_LABELS: Record<HistoryKind, string> = {
  file_write: 'Файлы',
  command: 'Команды',
  git: 'Git',
  undo: 'Откаты',
  task: 'Задачи',
  plan: 'План',
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('ru-RU');
}

function toLocalDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 10);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const ProjectHistoryPage: React.FC<ProjectHistoryPageProps> = ({
  projectFilterId,
  onProjectFilterChange,
  onProjectCountChange,
}) => {
  const { projects } = useOneCoreStore();
  const [entries, setEntries] = useState<ProjectHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<HistoryKind | 'all'>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const refreshHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch('/api/project-history');
      const data = (await response.json()) as {
        ok?: boolean;
        entries?: ProjectHistoryEntry[];
        error?: string;
      };
      if (!response.ok || !data.ok || !Array.isArray(data.entries)) {
        throw new Error(data.error || 'Не удалось загрузить историю проектов');
      }
      setEntries(data.entries);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить историю проектов');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  const visibleEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (projectFilterId && entry.projectId !== projectFilterId) return false;
      if (kindFilter !== 'all' && entry.kind !== kindFilter) return false;
      const entryDate = toLocalDate(entry.timestamp);
      if (dateFrom && entryDate < dateFrom) return false;
      if (dateTo && entryDate > dateTo) return false;
      if (!normalizedQuery) return true;
      return [entry.summary, entry.projectName, entry.filePath ?? '', entry.command ?? '']
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [entries, projectFilterId, kindFilter, dateFrom, dateTo, query]);

  useEffect(() => {
    onProjectCountChange(new Set(visibleEntries.map((entry) => entry.projectId)).size);
  }, [visibleEntries, onProjectCountChange]);

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'refresh-project-history',
            label: 'Обновить',
            icon: <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />,
            onClick: () => void refreshHistory(),
            disabled: loading,
            title: 'Обновить историю',
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <History className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">История проекта</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto py-5 space-y-4">
            <div className="space-y-2">
              <UniversalListToolbar
                searchValue={query}
                onSearchChange={setQuery}
                searchPlaceholder="Поиск по истории…"
                searchAriaLabel="Поиск по истории проектов"
                className="mb-0"
                filters={[
                  {
                    id: 'history-project-filter',
                    ariaLabel: 'Фильтр по проекту',
                    value: projectFilterId,
                    onChange: onProjectFilterChange,
                    options: [
                      { value: '', label: 'Все проекты' },
                      ...projects.map((project) => ({ value: project.id, label: project.name })),
                    ],
                  },
                  {
                    id: 'history-kind-filter',
                    ariaLabel: 'Фильтр по типу операции',
                    value: kindFilter,
                    onChange: (value) => setKindFilter(value as HistoryKind | 'all'),
                    options: [
                      { value: 'all', label: 'Все операции' },
                      ...Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label })),
                    ],
                  },
                ]}
              />

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                <span className="tabular-nums">
                  {visibleEntries.length} из {entries.length} операций
                  {loading && entries.length > 0 ? ' · Обновление…' : ''}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                    <CalendarDays className="h-3.5 w-3.5 text-zinc-400" />
                    <input
                      aria-label="Дата с"
                      type="date"
                      value={dateFrom}
                      onChange={(event) => setDateFrom(event.target.value)}
                      className="w-[112px] bg-transparent text-[11px] text-zinc-700 outline-none dark:text-zinc-300"
                    />
                  </label>
                  <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                    <CalendarDays className="h-3.5 w-3.5 text-zinc-400" />
                    <input
                      aria-label="Дата по"
                      type="date"
                      value={dateTo}
                      onChange={(event) => setDateTo(event.target.value)}
                      className="w-[112px] bg-transparent text-[11px] text-zinc-700 outline-none dark:text-zinc-300"
                    />
                  </label>
                </div>
              </div>
            </div>

            <UniversalListStateView
              loading={loading}
              loadingText="Загрузка истории…"
              error={error}
              onRetry={() => void refreshHistory()}
              totalCount={entries.length}
              filteredCount={visibleEntries.length}
              hasSearch={Boolean(query.trim())}
              hasActiveFilters={Boolean(projectFilterId) || kindFilter !== 'all' || Boolean(dateFrom) || Boolean(dateTo)}
              emptyIcon={<History className="h-8 w-8 text-zinc-400" />}
              emptyTitle="История операций пока пуста"
              emptyDescription="Записи появятся после изменений файлов, запусков команд и работы с задачами."
              onResetSearch={() => setQuery('')}
              onResetFilters={() => {
                onProjectFilterChange('');
                setKindFilter('all');
                setDateFrom('');
                setDateTo('');
              }}
            >
              <div className="space-y-2.5">
                {visibleEntries.map((entry) => (
                  <UniversalListCard
                    key={entry.id}
                    icon={<History className="h-4 w-4 text-blue-500" />}
                    title={entry.summary}
                    badges={
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                        {KIND_LABELS[entry.kind]}
                      </span>
                    }
                    meta={
                      <>
                        <span>{formatDate(entry.timestamp)}</span>
                        <span>{entry.projectName}</span>
                        {entry.filePath && <span className="font-mono">{entry.filePath}</span>}
                        {entry.command && <span className="font-mono">{entry.command}</span>}
                        {typeof entry.exitCode === 'number' && <span>Код завершения: {entry.exitCode}</span>}
                      </>
                    }
                  />
                ))}
              </div>
            </UniversalListStateView>
          </div>
        </div>
      </PageContent>
    </PageLayout>
  );
};
