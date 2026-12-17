import React, { useEffect, useState } from 'react';
import { Calendar, ChevronRight, FileCode2, FolderOpen, ListTodo, Workflow, Wrench } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { AgentJournalEvent } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';

interface ProjectsContextPanelProps {
  onOpenPlan?: () => void;
  onNavigate: (tab: 'tasks' | 'processes' | 'project-history', projectId: string) => void;
}

function formatCreatedDate(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('ru-RU');
}

export const ProjectsContextPanel: React.FC<ProjectsContextPanelProps> = ({ onNavigate }) => {
  const {
    activeTab,
    projects,
    activeProjectId,
    files,
    filesLoading,
    projectWorkspace,
    projectsWorkspaceLoading,
    refreshProjectWorkspace,
    setActiveTab,
    setProjectsSection,
    setActiveNavSubItemId,
  } = useOneCoreStore();

  const [events, setEvents] = useState<AgentJournalEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);

  const project = projects.find((item) => item.id === activeProjectId) ?? null;

  useEffect(() => {
    if (!activeProjectId) {
      setEvents([]);
      setEventsLoading(false);
      return;
    }
    let active = true;
    setEventsLoading(true);
    void apiFetch('/api/agent-journal')
      .then(async (response) => {
        if (!response.ok) throw new Error('Не удалось загрузить процессы');
        const data = (await response.json()) as { ok?: boolean; events?: AgentJournalEvent[] };
        if (active && data.ok && Array.isArray(data.events)) {
          setEvents(data.events);
        }
      })
      .catch(() => {
        if (active) setEvents([]);
      })
      .finally(() => {
        if (active) setEventsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeProjectId, activeTab]);

  useEffect(() => {
    if (!activeProjectId) return;
    void refreshProjectWorkspace(activeProjectId);
  }, [activeProjectId, activeTab, refreshProjectWorkspace]);

  if (!project) {
    return (
      <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
          ВЫБРАННЫЙ ПРОЕКТ
        </div>
        <p className="mt-2 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          Проект не выбран. Выберите проект в разделе «Проекты», чтобы увидеть сводку и быстрые переходы.
        </p>
        <button
          type="button"
          onClick={() => {
            setProjectsSection('list');
            setActiveNavSubItemId('sub-projects-list');
            setActiveTab('projects');
          }}
          className="mt-3 inline-flex w-full items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:border-blue-400 hover:text-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-blue-400"
        >
          <span>Открыть список проектов</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  const totalTasks = projectWorkspace.tasks.length;
  const completedTasks = projectWorkspace.tasks.filter((task) => task.status === 'done').length;
  const actionCount = events.filter((event) => event.projectId === project.id).length;
  const allowedToolsCount = Array.isArray(project.allowedTools) ? project.allowedTools.length : 0;

  const metricRows: Array<{
    id: string;
    label: string;
    value: string;
    icon: React.ComponentType<{ className?: string }>;
    onClick: () => void;
    title: string;
  }> = [
    {
      id: 'files',
      label: 'Файлы',
      value: filesLoading && files.length === 0 ? '…' : String(files.length),
      icon: FileCode2,
      onClick: () => setActiveTab('files'),
      title: 'Перейти в раздел «Файлы»',
    },
    {
      id: 'tasks',
      label: 'Задачи',
      value: projectsWorkspaceLoading && totalTasks === 0 ? '…' : `${totalTasks} / ${completedTasks}`,
      icon: ListTodo,
      onClick: () => onNavigate('tasks', project.id),
      title: 'Перейти к задачам проекта (всего / выполнено)',
    },
    {
      id: 'actions',
      label: 'Действия',
      value: eventsLoading && events.length === 0 ? '…' : String(actionCount),
      icon: Workflow,
      onClick: () => onNavigate('processes', project.id),
      title: 'Перейти в раздел «Процессы»',
    },
    {
      id: 'tools',
      label: 'Инструменты',
      value: String(allowedToolsCount),
      icon: Wrench,
      onClick: () => {
        setProjectsSection('allowed-tools');
        setActiveNavSubItemId('sub-projects-tools');
        setActiveTab('projects');
      },
      title: 'Перейти к разрешённым инструментам проекта',
    },
  ];

  return (
    <div className="space-y-2.5">
      <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800 space-y-2.5">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
            ВЫБРАННЫЙ ПРОЕКТ
          </div>
          <div className="mt-1 break-words text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {project.name}
          </div>
        </div>

        <div className="space-y-1.5 border-t border-zinc-200 pt-2.5 text-[11px] dark:border-zinc-800">
          <div className="flex items-center justify-between gap-2 text-zinc-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1.5 shrink-0">
              <Calendar className="h-3.5 w-3.5 text-zinc-400" />
              Дата создания
            </span>
            <span className="font-mono text-[11px] tabular-nums text-zinc-800 dark:text-zinc-200">
              {formatCreatedDate(project.createdAt)}
            </span>
          </div>

          <div className="space-y-0.5">
            <div className="inline-flex items-center gap-1.5 text-zinc-500 dark:text-zinc-400">
              <FolderOpen className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
              <span>Путь к проекту</span>
            </div>
            <div className="break-all rounded-lg bg-zinc-50 px-2 py-1.5 font-mono text-[10px] leading-4 text-zinc-700 dark:bg-zinc-900/70 dark:text-zinc-300">
              {project.folderPath}
            </div>
          </div>
        </div>

        <div className="space-y-1.5 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
          {metricRows.map((row) => {
            const Icon = row.icon;
            return (
              <button
                key={row.id}
                type="button"
                onClick={row.onClick}
                title={row.title}
                className="flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white/80 px-2.5 py-2 text-left transition hover:border-blue-400 hover:bg-blue-50/70 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-blue-800 dark:hover:bg-blue-950/30"
              >
                <span className="inline-flex min-w-0 items-center gap-2 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                  <span className="truncate">{row.label}</span>
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  <span className="font-mono text-xs font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {row.value}
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
