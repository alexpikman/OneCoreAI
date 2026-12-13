import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, ListTodo, Loader2, Pencil, Play } from 'lucide-react';
import { useProjectsFacade } from '../../store/facades';
import type { ProjectTask, ProjectTaskStatus } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { requestDeleteWarning } from '../../utils/deleteWarning';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';

interface TaskWithProject extends ProjectTask {
  projectId: string;
  projectName: string;
}

interface TasksPageProps {
  projectFilterId: string;
  onProjectFilterChange: (projectId: string) => void;
  onProjectCountChange: (count: number) => void;
}

const STATUS_LABELS: Record<ProjectTaskStatus, string> = {
  todo: 'К выполнению',
  'in-progress': 'В работе',
  done: 'Готово',
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('ru-RU');
}

export const TasksPage: React.FC<TasksPageProps> = ({
  projectFilterId,
  onProjectFilterChange,
  onProjectCountChange,
}) => {
  const { projects, activeProjectId, projectsLoading } = useProjectsFacade();
  const [tasks, setTasks] = useState<TaskWithProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ProjectTaskStatus | 'all'>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskWithProject | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [taskStatus, setTaskStatus] = useState<ProjectTaskStatus>('todo');
  const [formProjectId, setFormProjectId] = useState('');
  const [executingTaskIds, setExecutingTaskIds] = useState<string[]>([]);
  const [executionNotice, setExecutionNotice] = useState<string | null>(null);

  const refreshTasks = useCallback(async () => {
    if (projectsLoading) return;
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch('/api/tasks');
      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const data = (await response.json()) as { ok?: boolean; tasks?: TaskWithProject[]; error?: string };
        if (!response.ok || !data.ok || !Array.isArray(data.tasks)) {
          throw new Error(data.error || `Не удалось загрузить задачи (HTTP ${response.status})`);
        }
        setTasks(data.tasks);
        return;
      }

      const workspaceResults = await Promise.all(
        projects.map(async (project) => {
          const workspaceResponse = await apiFetch(
            `/api/projects/${encodeURIComponent(project.id)}/workspace`,
          );
          const workspaceContentType = workspaceResponse.headers.get('content-type') || '';
          if (!workspaceContentType.includes('application/json')) {
            throw new Error(
              `API проекта «${project.name}» вернул HTML вместо JSON (HTTP ${workspaceResponse.status})`,
            );
          }
          const workspaceData = (await workspaceResponse.json()) as {
            ok?: boolean;
            workspace?: { tasks?: ProjectTask[] };
            error?: string;
          };
          if (!workspaceResponse.ok || !workspaceData.ok || !Array.isArray(workspaceData.workspace?.tasks)) {
            throw new Error(workspaceData.error || `Не удалось загрузить задачи проекта «${project.name}»`);
          }
          return workspaceData.workspace.tasks.map((task) => ({
            ...task,
            projectId: project.id,
            projectName: project.name,
          }));
        }),
      );
      setTasks(workspaceResults.flat());
    } catch (err) {
      setTasks([]);
      setError(err instanceof Error ? err.message : 'Не удалось загрузить задачи');
    } finally {
      setLoading(false);
    }
  }, [projects, projectsLoading]);

  useEffect(() => {
    void refreshTasks();
  }, [refreshTasks]);

  const visibleTasks = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return tasks.filter((task) => {
      if (projectFilterId && task.projectId !== projectFilterId) return false;
      if (statusFilter !== 'all' && task.status !== statusFilter) return false;
      if (!normalizedQuery) return true;
      return [task.title, task.description, task.projectName].join(' ').toLowerCase().includes(normalizedQuery);
    });
  }, [tasks, projectFilterId, statusFilter, query]);

  useEffect(() => {
    onProjectCountChange(new Set(visibleTasks.map((task) => task.projectId)).size);
  }, [visibleTasks, onProjectCountChange]);

  const openNewTask = () => {
    setEditingTask(null);
    setTitle('');
    setDescription('');
    setTaskStatus('todo');
    setFormProjectId(projectFilterId || activeProjectId || projects[0]?.id || '');
    setFormOpen(true);
  };

  const openEditTask = (task: TaskWithProject) => {
    setEditingTask(task);
    setTitle(task.title);
    setDescription(task.description);
    setTaskStatus(task.status);
    setFormProjectId(task.projectId);
    setFormOpen(true);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const targetProjectId = editingTask?.projectId ?? formProjectId;
    if (!targetProjectId || !title.trim()) return;
    setError(null);
    try {
      const url = editingTask
        ? `/api/projects/${encodeURIComponent(targetProjectId)}/tasks/${encodeURIComponent(editingTask.id)}`
        : `/api/projects/${encodeURIComponent(targetProjectId)}/tasks`;
      const response = await apiFetch(url, {
        method: editingTask ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, description, status: taskStatus }),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось сохранить задачу');
      setFormOpen(false);
      setEditingTask(null);
      await refreshTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить задачу');
    }
  };

  const handleDelete = async (task: TaskWithProject) => {
    const confirmed = await requestDeleteWarning({
      variant: 'simple',
      title: 'Удалить задачу?',
      description: 'Задача будет удалена без возможности восстановления.',
      itemName: task.title,
    });
    if (!confirmed) return;
    try {
      const response = await apiFetch(
        `/api/projects/${encodeURIComponent(task.projectId)}/tasks/${encodeURIComponent(task.id)}`,
        { method: 'DELETE' },
      );
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось удалить задачу');
      await refreshTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось удалить задачу');
    }
  };

  const handleStatusChange = async (task: TaskWithProject, status: ProjectTaskStatus) => {
    try {
      const response = await apiFetch(
        `/api/projects/${encodeURIComponent(task.projectId)}/tasks/${encodeURIComponent(task.id)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: task.title, description: task.description, status }),
        },
      );
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось обновить статус');
      await refreshTasks();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось обновить статус');
    }
  };

  const handleExecute = async (task: TaskWithProject) => {
    if (executingTaskIds.includes(task.id)) return;
    setError(null);
    setExecutionNotice(null);
    setExecutingTaskIds((current) => [...current, task.id]);
    setTasks((current) => current.map((item) => item.id === task.id ? { ...item, status: 'in-progress' } : item));
    let notice: string | null = null;
    try {
      const response = await apiFetch(
        `/api/projects/${encodeURIComponent(task.projectId)}/tasks/${encodeURIComponent(task.id)}/execute`,
        { method: 'POST' },
      );
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        pendingConfirmations?: unknown[];
      };
      if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось выполнить задачу');
      if ((data.pendingConfirmations?.length ?? 0) > 0) {
        notice = `Задача «${task.title}» ожидает подтверждения критических действий. Статус оставлен «В работе».`;
      }
      await refreshTasks();
      if (notice) setExecutionNotice(notice);
    } catch (err) {
      await refreshTasks();
      setError(err instanceof Error ? err.message : 'Не удалось выполнить задачу');
    } finally {
      setExecutingTaskIds((current) => current.filter((id) => id !== task.id));
    }
  };

  return (
    <PageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <ListTodo className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Задачи</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto pb-5 space-y-4">
            <UniversalListToolbar
              searchValue={query}
              onSearchChange={setQuery}
              searchPlaceholder="Поиск задач…"
              searchAriaLabel="Поиск по задачам"
              filters={[
                {
                  id: 'task-project-filter',
                  ariaLabel: 'Фильтр по проекту',
                  value: projectFilterId,
                  onChange: onProjectFilterChange,
                  options: [
                    { value: '', label: 'Все проекты' },
                    ...projects.map((project) => ({ value: project.id, label: project.name })),
                  ],
                },
                {
                  id: 'task-status-filter',
                  ariaLabel: 'Фильтр по статусу',
                  value: statusFilter,
                  onChange: (val) => setStatusFilter(val as ProjectTaskStatus | 'all'),
                  options: [
                    { value: 'all', label: 'Все статусы' },
                    { value: 'todo', label: 'К выполнению' },
                    { value: 'in-progress', label: 'В работе' },
                    { value: 'done', label: 'Готово' },
                  ],
                },
              ]}
              addAction={{
                label: 'ДОБАВИТЬ',
                onClick: openNewTask,
                disabled: projects.length === 0,
                ariaLabel: 'Создать новую задачу',
              }}
            />

            {executionNotice && (
              <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                {executionNotice}
              </div>
            )}

            <div className="flex items-center justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
              <span>{visibleTasks.length} из {tasks.length} задач</span>
              {loading && tasks.length > 0 && <span>Обновление…</span>}
            </div>

            <UniversalListStateView
              loading={loading}
              loadingText="Загрузка задач…"
              error={error}
              onRetry={() => void refreshTasks()}
              totalCount={tasks.length}
              filteredCount={visibleTasks.length}
              hasSearch={Boolean(query.trim())}
              hasActiveFilters={Boolean(projectFilterId) || statusFilter !== 'all'}
              emptyIcon={<ListTodo className="h-8 w-8 text-zinc-400" />}
              emptyTitle="Задач пока нет"
              emptyDescription={
                projects.length === 0
                  ? 'Сначала добавьте хотя бы один проект, чтобы создавать в нём задачи.'
                  : 'Создайте первую задачу с помощью кнопки «+ ДОБАВИТЬ».'
              }
              emptyAction={
                projects.length > 0 ? (
                  <button
                    type="button"
                    onClick={openNewTask}
                    className="h-8 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 whitespace-nowrap"
                  >
                    + ДОБАВИТЬ
                  </button>
                ) : undefined
              }
              onResetSearch={() => setQuery('')}
              onResetFilters={() => {
                onProjectFilterChange('');
                setStatusFilter('all');
              }}
            >
              <div className="space-y-2.5">
                {visibleTasks.map((task) => (
                  <UniversalListCard
                    key={task.id}
                    icon={
                      <span
                        className={cn(
                          'mt-1 block h-2.5 w-2.5 rounded-full',
                          task.status === 'done'
                            ? 'bg-emerald-500'
                            : task.status === 'in-progress'
                              ? 'bg-blue-500'
                              : 'bg-zinc-400',
                        )}
                      />
                    }
                    title={task.title}
                    badges={
                      <>
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                          {task.projectName}
                        </span>
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                          {STATUS_LABELS[task.status]}
                        </span>
                      </>
                    }
                    subtitle={
                      task.description ? (
                        <span className="whitespace-pre-wrap">{task.description}</span>
                      ) : undefined
                    }
                    meta={<span>Обновлено: {formatDate(task.updatedAt)}</span>}
                    onOpen={() => openEditTask(task)}
                    openAriaLabel={`Открыть задачу «${task.title}»`}
                    actions={
                      <div className="flex items-center gap-1.5">
                        {task.status === 'todo' && (
                          <button
                            type="button"
                            onClick={() => void handleExecute(task)}
                            disabled={executingTaskIds.includes(task.id)}
                            title="Выполнить задачу"
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-blue-200 px-2 text-[11px] font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-wait disabled:opacity-60 dark:border-blue-900 dark:text-blue-300 dark:hover:bg-blue-950/40"
                          >
                            {executingTaskIds.includes(task.id)
                              ? <Loader2 className="h-3 w-3 animate-spin" />
                              : <Play className="h-3 w-3" />}
                            <span>{executingTaskIds.includes(task.id) ? 'Выполняется' : 'Выполнить'}</span>
                          </button>
                        )}
                        <select
                          aria-label={`Статус задачи ${task.title}`}
                          value={task.status}
                          onChange={(event) => void handleStatusChange(task, event.target.value as ProjectTaskStatus)}
                          className="h-7 rounded-lg border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
                        >
                          {Object.entries(STATUS_LABELS).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => openEditTask(task)}
                          title="Изменить задачу"
                          aria-label={`Изменить задачу «${task.title}»`}
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-blue-600 dark:hover:bg-zinc-800"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    }
                    onDelete={() => void handleDelete(task)}
                    deleteAriaLabel={`Удалить задачу «${task.title}»`}
                    deleteTitle="Удалить задачу"
                  />
                ))}
              </div>
            </UniversalListStateView>
          </div>
        </div>
      </PageContent>

      <UniversalModal
        open={formOpen}
        onClose={() => {
          setFormOpen(false);
          setEditingTask(null);
        }}
        title={editingTask ? 'Изменить задачу' : 'Новая задача'}
        subtitle={editingTask ? editingTask.projectName : 'Создание задачи проекта'}
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setEditingTask(null);
              }}
              className="h-8 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Отмена
            </button>
            <button
              type="submit"
              form="task-modal-form"
              disabled={!title.trim() || (!editingTask && !formProjectId)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              Сохранить
            </button>
          </>
        }
      >
        <form id="task-modal-form" onSubmit={handleSubmit} className="space-y-3">
          {!editingTask && (
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Проект</label>
              <select
                aria-label="Проект задачи"
                value={formProjectId}
                onChange={(event) => setFormProjectId(event.target.value)}
                required
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="">Выберите проект</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Название задачи</label>
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
              maxLength={160}
              placeholder="Название задачи"
              className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Статус</label>
            <select
              aria-label="Статус задачи"
              value={taskStatus}
              onChange={(event) => setTaskStatus(event.target.value as ProjectTaskStatus)}
              className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            >
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Описание и критерии выполнения
            </label>
            <textarea
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={4}
              placeholder="Описание и критерии выполнения"
              className="w-full resize-y rounded-lg border border-zinc-200 bg-white p-3 text-sm outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
        </form>
      </UniversalModal>
    </PageLayout>
  );
};
