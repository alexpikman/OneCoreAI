import React, { useState } from 'react';
import { CalendarClock, CheckCircle2, FileText, FolderKanban, Plus, Search, Trash2, Wrench } from 'lucide-react';
import { useNavigationFacade, useProjectsFacade } from '../../store/facades';
import type { ProjectFolderSource, ProjectRecord, ProjectsSectionId } from '../../types/onecore';
import { cn } from '../../utils/cn';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { ProjectModal } from '../../components/workstation/ProjectModal';
import { ProjectPlanModal } from '../../components/projects/ProjectPlanModal';
import { ProjectAllowedToolsPage } from './ProjectAllowedToolsPage';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { getPageUiTokens } from '../../utils/uiStyle';
import { requestDeleteWarning } from '../../utils/deleteWarning';

interface ProjectsPageProps {
  planModalOpen: boolean;
  onClosePlanModal: () => void;
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Дата неизвестна' : date.toLocaleDateString('ru-RU');
}

const SOURCE_LABELS: Record<ProjectRecord['folderSource'], string> = {
  local: 'Локальный',
  ssh: 'SSH',
  github: 'GitHub',
};

export const ProjectsPage: React.FC<ProjectsPageProps> = ({ planModalOpen, onClosePlanModal }) => {
  const {
    projects,
    activeProjectId,
    selectProject,
    deleteProject,
    projectsLoading,
    projectsWorkspaceLoading,
    projectWorkspace,
    projectWorkspaceError,
  } = useProjectsFacade();
  const { projectsSection, setProjectsSection } = useNavigationFacade();

  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectRecord | null>(null);
  const [projectSearch, setProjectSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | ProjectFolderSource>('all');
  const [selectionFilter, setSelectionFilter] = useState<'all' | 'active'>('all');
  const uiStyle = useOneCoreStore((state) => state.uiStyle);
  const tokens = getPageUiTokens(uiStyle);

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const filteredProjects = projects.filter((project) => {
    if (sourceFilter !== 'all' && project.folderSource !== sourceFilter) return false;
    if (selectionFilter === 'active' && project.id !== activeProjectId) return false;
    const query = projectSearch.trim().toLocaleLowerCase('ru-RU');
    if (!query) return true;
    return [project.name, project.description, project.folderPath]
      .some((value) => value?.toLocaleLowerCase('ru-RU').includes(query));
  });

  const openProjectModal = (project: ProjectRecord | null) => {
    setEditingProject(project);
    setProjectModalOpen(true);
  };

  const handleDeleteProject = async (project: ProjectRecord) => {
    const confirmed = await requestDeleteWarning({
      variant: 'confirmation',
      title: 'Удалить проект?',
      description: 'Проект будет удалён. Это действие нельзя отменить.',
      itemName: project.name,
      confirmLabel: 'Удалить',
    });
    if (confirmed) await deleteProject(project.id);
  };

  return (
    <PageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <FolderKanban className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <h1 className="text-xl font-semibold">Проекты</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Разделы проектов"
            selectedId={projectsSection}
            onSelect={(id) => setProjectsSection(id as ProjectsSectionId)}
            items={[
              { id: 'list', label: 'Список проектов', icon: <FolderKanban className="h-3.5 w-3.5" /> },
              { id: 'allowed-tools', label: 'Разрешённые инструменты', icon: <Wrench className="h-3.5 w-3.5" /> },
            ]}
            footer={
              <div className="mt-2 pb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    Всего проектов: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{projects.length}</strong>
                  </span>
                  <span>
                    Показано: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{filteredProjects.length}</strong>
                  </span>
                </div>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-violet-500" />
                  <span className="truncate">Активный проект: {activeProject?.name ?? 'не выбран'}</span>
                </span>
              </div>
            }
          />

          <div className="min-h-0 flex-1 overflow-y-auto py-5 space-y-5">
            {projectsSection === 'allowed-tools' ? (
              <ProjectAllowedToolsPage />
            ) : (
            <div>
                <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-[50fr_15fr_15fr_15fr] sm:gap-x-[1.6667%]">
                  <label className="relative min-w-0">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" aria-hidden="true" />
                    <input
                      type="search"
                      value={projectSearch}
                      onChange={(event) => setProjectSearch(event.target.value)}
                      placeholder="Поиск проектов"
                      aria-label="Поиск проектов"
                      className={cn(
                        'h-8 w-full min-w-0 border border-zinc-200 bg-white pl-8 pr-2 text-xs text-zinc-800 outline-none transition placeholder:text-zinc-400 focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200',
                        tokens.inputRadius,
                      )}
                    />
                  </label>
                  <select
                    aria-label="Фильтр по источнику"
                    value={sourceFilter}
                    onChange={(event) => setSourceFilter(event.target.value as 'all' | ProjectFolderSource)}
                    className={cn(
                      'h-8 min-w-0 w-full border border-zinc-200 bg-white px-2 text-xs text-zinc-700 focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все источники</option>
                    <option value="local">Локальный</option>
                    <option value="ssh">SSH</option>
                    <option value="github">GitHub</option>
                  </select>
                  <select
                    aria-label="Фильтр по статусу выбора"
                    value={selectionFilter}
                    onChange={(event) => setSelectionFilter(event.target.value as 'all' | 'active')}
                    className={cn(
                      'h-8 min-w-0 w-full border border-zinc-200 bg-white px-2 text-xs text-zinc-700 focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все проекты</option>
                    <option value="active">Только активный</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => openProjectModal(null)}
                    className="inline-flex h-8 min-w-0 items-center justify-center gap-2 rounded-lg bg-blue-600 px-2 text-xs font-medium text-white transition hover:bg-blue-500"
                  >
                    <Plus className="h-4 w-4 shrink-0" />
                    <span className="truncate">ДОБАВИТЬ</span>
                  </button>
                </div>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="inline-flex items-center gap-1.5">
                      <FolderKanban className="h-3.5 w-3.5 text-blue-500" />
                      {projects.length} проектов
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Search className="h-3.5 w-3.5 text-emerald-500" />
                      Показано: {filteredProjects.length}
                    </span>
                  </div>
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-violet-500" />
                    <span className="truncate">
                      Активный проект: {activeProject?.name ?? 'не выбран'}
                    </span>
                  </span>
                </div>
                {projectsLoading ? (
                  <div className="py-12 text-center text-sm text-zinc-500">Загрузка проектов…</div>
                ) : projects.length === 0 ? (
                  <div className="flex min-h-64 flex-col items-center justify-center text-center">
                    <FolderKanban className="h-9 w-9 text-zinc-400" />
                    <h2 className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">Проектов пока нет</h2>
                    <p className="mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
                      Создайте проект, чтобы связать с ним задачи, план и историю процессов.
                    </p>
                  </div>
                ) : filteredProjects.length === 0 ? (
                  <div className="py-10 text-center text-sm text-zinc-500">По вашему запросу проекты не найдены.</div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredProjects.map((project) => {
                      const selected = project.id === activeProjectId;
                      return (
                        <article
                          key={project.id}
                          className={cn(
                            'border bg-white dark:bg-zinc-950',
                            tokens.cardRadius,
                            selected
                              ? 'border-blue-300 bg-blue-50/60 dark:border-blue-900/70 dark:bg-blue-950/20'
                              : 'border-zinc-200 dark:border-zinc-800',
                          )}
                        >
                          <div className="flex items-start gap-3 p-3">
                            <span className={cn('mt-0.5 shrink-0', selected ? 'text-blue-500' : 'text-zinc-400')}>
                              <FolderKanban className="h-4 w-4" />
                            </span>
                            <button
                              type="button"
                              onClick={() => openProjectModal(project)}
                              aria-label={`Открыть проект ${project.name}`}
                              className="min-w-0 flex-1 text-left"
                            >
                              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                                  {project.name}
                                </span>
                                <span className="text-[10px] text-zinc-400">
                                  {SOURCE_LABELS[project.folderSource]}
                                </span>
                                {selected && (
                                  <span className="text-[10px] font-medium text-blue-600 dark:text-blue-400">
                                    Выбран
                                  </span>
                                )}
                              </span>
                              <span className="mt-1 block text-xs text-zinc-600 break-words dark:text-zinc-300">
                                {project.description || project.folderPath || 'Описание не задано'}
                              </span>
                              <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400">
                                <span className="truncate font-mono">{project.folderPath}</span>
                                <span className="inline-flex shrink-0 items-center gap-1">
                                  <CalendarClock className="h-3 w-3" />
                                  {formatUpdatedAt(project.updatedAt)}
                                </span>
                              </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void selectProject(project.id)}
                                aria-pressed={selected}
                                className={cn(
                                  'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                                  selected
                                    ? 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                                    : 'bg-zinc-100 text-zinc-600 hover:bg-blue-100 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-blue-950/60 dark:hover:text-blue-300',
                                )}
                              >
                                {selected ? 'ВЫБРАН' : 'ВЫБРАТЬ'}
                              </button>
                              <button
                                type="button"
                                title="Удалить проект"
                                aria-label={`Удалить проект ${project.name}`}
                                onClick={() => void handleDeleteProject(project)}
                                className="rounded p-1 text-rose-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
                {activeProject && projectsWorkspaceLoading && (
                  <p className="mt-3 text-xs text-zinc-500">Загрузка данных выбранного проекта…</p>
                )}
                {activeProject && projectWorkspaceError && (
                  <p className="mt-3 text-xs text-rose-500">{projectWorkspaceError}</p>
                )}
                {activeProject && !projectsWorkspaceLoading && !projectWorkspaceError && (
                  <p className="mt-3 flex items-center gap-1.5 text-[11px] text-zinc-400 dark:text-zinc-500">
                    <FileText className="h-3.5 w-3.5" />
                    Задач в выбранном проекте: {projectWorkspace.tasks.length}
                  </p>
                )}
                {activeProject?.folderSource === 'ssh' && (
                  <p className="mt-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                    Для SSH-проектов сейчас поддерживается проверка подключения; чтение/изменение файлов и терминал агента выполняются только при наличии локальной папки.
                  </p>
                )}
            </div>
            )}
          </div>
        </div>
      </PageContent>

      <ProjectModal
        open={projectModalOpen}
        editingProject={editingProject}
        onClose={() => {
          setProjectModalOpen(false);
          setEditingProject(null);
        }}
      />
      <ProjectPlanModal
        open={planModalOpen}
        project={activeProject}
        onClose={onClosePlanModal}
      />
    </PageLayout>
  );
};
