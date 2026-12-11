import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  FileCode2,
  FilePlus2,
  FolderCog,
  FolderOpen,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  X,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { ProjectModal } from '../../components/workstation/ProjectModal';
import { useProjectsFacade } from '../../store/facades';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { ProjectFile, ProjectRecord } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

interface CodeSearchMatch {
  path: string;
  line: number;
  preview: string;
}

interface ParsedFileOrigin {
  isExternal: boolean;
  readOnly: boolean;
  prefix: 'working' | `@info-${number}::`;
  externalIndex: number | null;
  relativePath: string;
  rootPath: string;
  comment: string;
  scopeLabel: string;
}

function getFolderBasename(folderPath: string): string {
  const cleaned = folderPath.replace(/[\\/]+$/, '');
  if (!cleaned) return folderPath;
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function formatBytes(sizeBytes?: number): string {
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes < 0) return '—';
  if (sizeBytes < 1024) return `${sizeBytes} Б`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} КБ`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} МБ`;
}

function parseFileOrigin(filePath: string, project: ProjectRecord | null): ParsedFileOrigin {
  const match = filePath.match(/^@info-(\d+)::([\s\S]*)$/);
  if (match) {
    const externalIndex = Number(match[1]);
    const relativePath = match[2] || filePath;
    const rootPath = project?.folderPathinfo?.[externalIndex - 1] ?? '';
    const comment = rootPath ? project?.folderPathinfoComments?.[rootPath] ?? '' : '';
    return {
      isExternal: true,
      readOnly: true,
      prefix: `@info-${externalIndex}::`,
      externalIndex,
      relativePath,
      rootPath,
      comment,
      scopeLabel: `Сторонняя #${externalIndex} · чтение`,
    };
  }
  return {
    isExternal: false,
    readOnly: false,
    prefix: 'working',
    externalIndex: null,
    relativePath: filePath,
    rootPath: project?.folderPath ?? '',
    comment: '',
    scopeLabel: 'Рабочая',
  };
}

export const FilesPage: React.FC = () => {
  const uiStyle = useOneCoreStore((state) => state.uiStyle);
  const tokens = getPageUiTokens(uiStyle);

  const {
    projects,
    activeProjectId,
    selectProject,
    refreshProjectFiles,
    files,
    filesLoading,
    filesError,
    projectFileLoading,
    projectFileError,
    selectFile,
    toggleFileContext,
    createOrWriteProjectFile,
    undoLastProjectAction,
  } = useProjectsFacade();

  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;

  const [searchQuery, setSearchQuery] = useState('');
  const [folderScope, setFolderScope] = useState<'all' | 'working' | `@info-${number}::`>('all');
  const [projectModalOpen, setProjectModalOpen] = useState(false);

  const [codeSearchOpen, setCodeSearchOpen] = useState(false);
  const [contentQuery, setContentQuery] = useState('');
  const [searchMatches, setSearchMatches] = useState<CodeSearchMatch[]>([]);
  const [searching, setSearching] = useState(false);

  const [modalFilePath, setModalFilePath] = useState<string | null>(null);
  const [draftContent, setDraftContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copiedModal, setCopiedModal] = useState(false);
  const [modalFeedback, setModalFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState('');
  const [newFileContent, setNewFileContent] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setFolderScope('all');
    setModalFilePath(null);
    setDirty(false);
    setModalFeedback(null);
    setSearchMatches([]);
    setFeedback(null);
  }, [activeProjectId]);

  const modalFile: ProjectFile | null = useMemo(
    () => (modalFilePath ? files.find((item) => item.path === modalFilePath) ?? null : null),
    [files, modalFilePath],
  );

  const modalOrigin = useMemo(
    () => (modalFilePath ? parseFileOrigin(modalFilePath, activeProject) : null),
    [activeProject, modalFilePath],
  );

  useEffect(() => {
    if (!modalFilePath) return;
    if (!dirty && modalFile) {
      setDraftContent(modalFile.content ?? '');
    }
  }, [dirty, modalFile, modalFilePath]);

  const externalFolderRoots = useMemo(() => {
    const map = new Map<`@info-${number}::`, { prefix: `@info-${number}::`; index: number; folderPath: string; comment: string }>();

    (activeProject?.folderPathinfo ?? []).forEach((folderPath, idx) => {
      const index = idx + 1;
      const prefix = `@info-${index}::` as `@info-${number}::`;
      map.set(prefix, {
        prefix,
        index,
        folderPath,
        comment: activeProject?.folderPathinfoComments?.[folderPath] ?? '',
      });
    });

    for (const file of files) {
      const origin = parseFileOrigin(file.path, activeProject);
      if (origin.isExternal && origin.externalIndex !== null && !map.has(origin.prefix as `@info-${number}::`)) {
        map.set(origin.prefix as `@info-${number}::`, {
          prefix: origin.prefix as `@info-${number}::`,
          index: origin.externalIndex,
          folderPath: origin.rootPath,
          comment: origin.comment,
        });
      }
    }

    return [...map.values()].sort((a, b) => a.index - b.index);
  }, [activeProject, files]);

  const folderCounts = useMemo(() => {
    let workingCount = 0;
    let externalCount = 0;
    let inContextCount = 0;
    for (const file of files) {
      if (file.inContext) inContextCount += 1;
      if (file.path.startsWith('@info-')) externalCount += 1;
      else workingCount += 1;
    }
    return { workingCount, externalCount, inContextCount };
  }, [files]);

  const folderFilterOptions = useMemo(() => {
    const workingBase = activeProject?.folderPath
      ? getFolderBasename(activeProject.folderPath)
      : 'корень';
    return [
      { value: 'all', label: 'Все папки' },
      { value: 'working', label: `Рабочая: ${workingBase}` },
      ...externalFolderRoots.map((ext) => {
        const base = ext.folderPath ? getFolderBasename(ext.folderPath) : '';
        return {
          value: ext.prefix,
          label: `Сторонняя #${ext.index}${base ? `: ${base}` : ''} (чтение)`,
        };
      }),
    ];
  }, [activeProject?.folderPath, externalFolderRoots]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('ru-RU');
    return files.filter((file) => {
      const origin = parseFileOrigin(file.path, activeProject);
      if (folderScope === 'working' && origin.isExternal) return false;
      if (folderScope !== 'all' && folderScope !== 'working' && origin.prefix !== folderScope) {
        return false;
      }
      if (!q) return true;
      return [
        file.path,
        file.name,
        file.folder,
        file.language,
        origin.relativePath,
        origin.rootPath,
        origin.scopeLabel,
      ]
        .join(' ')
        .toLocaleLowerCase('ru-RU')
        .includes(q);
    });
  }, [activeProject, files, folderScope, searchQuery]);

  const openFileModal = async (filePath: string) => {
    setModalFilePath(filePath);
    setDirty(false);
    setModalFeedback(null);
    setCopiedModal(false);
    const existing = files.find((item) => item.path === filePath);
    setDraftContent(existing?.content ?? '');
    await selectFile(filePath, false);
  };

  const closeFileModal = () => {
    setModalFilePath(null);
    setDirty(false);
    setModalFeedback(null);
  };

  const handleSaveModalFile = async () => {
    if (!modalFilePath || modalOrigin?.readOnly) return;
    setSaving(true);
    setModalFeedback(null);
    try {
      const res = await createOrWriteProjectFile(
        modalFilePath,
        draftContent,
        `Редактирование ${modalFilePath}`,
        modalFile?.sha256 ?? null,
        undefined,
        false,
        false,
      );
      if (!res.ok) throw new Error(res.error || 'Не удалось сохранить файл');
      setDirty(false);
      setModalFeedback({ kind: 'success', text: `Файл ${modalFilePath} сохранён.` });
    } catch (err) {
      setModalFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка сохранения файла',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCreateFile = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = newFilePath.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('@info-')) {
      setCreateError('Сторонние информационные папки доступны только для чтения. Укажите путь внутри рабочей папки.');
      return;
    }
    setSaving(true);
    setCreateError(null);
    setFeedback(null);
    try {
      const res = await createOrWriteProjectFile(
        trimmed,
        newFileContent,
        `Создание файла ${trimmed}`,
        null,
        undefined,
        false,
        false,
      );
      if (!res.ok) throw new Error(res.error || 'Не удалось создать файл');
      setCreateModalOpen(false);
      setNewFilePath('');
      setNewFileContent('');
      setFeedback({ kind: 'success', text: `Создан файл: ${trimmed}` });
      await openFileModal(trimmed);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Ошибка создания файла');
    } finally {
      setSaving(false);
    }
  };

  const handleContentSearch = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeProject || !contentQuery.trim()) {
      setSearchMatches([]);
      return;
    }
    setSearching(true);
    setFeedback(null);
    try {
      const resp = await apiFetch(
        `/api/projects/${encodeURIComponent(activeProject.id)}/search?q=${encodeURIComponent(contentQuery.trim())}`,
      );
      const data = (await resp.json()) as {
        ok?: boolean;
        matches?: CodeSearchMatch[];
        error?: string;
      };
      if (!resp.ok || !data.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      setSearchMatches(data.matches ?? []);
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Ошибка поиска по содержимому',
      });
    } finally {
      setSearching(false);
    }
  };

  const handleUndo = async () => {
    const res = await undoLastProjectAction();
    setFeedback({ kind: res.ok ? 'success' : 'error', text: res.message });
  };

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'project-folders',
            label: 'Папки проекта',
            icon: <FolderCog className="h-3.5 w-3.5" />,
            onClick: () => setProjectModalOpen(true),
            disabled: !activeProject,
            variant: 'secondary',
          },
          {
            id: 'refresh-files',
            label: 'Обновить',
            icon: <RefreshCw className={cn('h-3.5 w-3.5', filesLoading && 'animate-spin')} />,
            onClick: () => void refreshProjectFiles(activeProjectId),
            disabled: !activeProject || filesLoading,
            variant: 'secondary',
          },
          {
            id: 'undo-file',
            label: 'Откат (/undo)',
            icon: <RotateCcw className="h-3.5 w-3.5" />,
            onClick: () => void handleUndo(),
            disabled: !activeProject,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <FileCode2 className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
          <h1 className="text-xl font-semibold">Файлы</h1>
        </div>
      </PageHeader>

      <PageContent scrollable contentClassName="space-y-4 pb-6">
        <UniversalListToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Поиск файлов по имени, пути, языку или папке…"
          searchAriaLabel="Поиск файлов проекта"
          className="mb-0"
          filters={[
            {
              id: 'files-project-filter',
              ariaLabel: 'Активный проект',
              value: activeProjectId,
              onChange: (projectId) => void selectProject(projectId),
              options: [
                { value: '', label: 'Выберите проект…' },
                ...projects.map((project) => ({
                  value: project.id,
                  label: `${project.name} (${project.folderSource})`,
                })),
              ],
            },
            {
              id: 'files-folder-filter',
              ariaLabel: 'Папка проекта',
              value: folderScope,
              onChange: (value) =>
                setFolderScope(value as 'all' | 'working' | `@info-${number}::`),
              options: folderFilterOptions,
            },
          ]}
          addAction={{
            label: 'Новый файл',
            icon: <FilePlus2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
            onClick: () => {
              setCreateError(null);
              setCreateModalOpen(true);
            },
            disabled: !activeProject || activeProject.folderSource === 'ssh',
            ariaLabel: 'Создать файл в рабочей папке',
          }}
        />

        {/* Шапка списка: сводка, рабочая/сторонние папки и поиск по содержимому */}
        <section
          aria-label="Сводка и подключённые папки проекта"
          className={cn(
            'border border-zinc-200 bg-white/80 p-3 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-2.5',
            tokens.cardRadius,
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                Всего файлов:{' '}
                <strong className="font-medium text-zinc-700 dark:text-zinc-200">{files.length}</strong>
              </span>
              <span>
                Рабочая папка:{' '}
                <strong className="font-medium text-zinc-700 dark:text-zinc-200">
                  {folderCounts.workingCount}
                </strong>
              </span>
              {(externalFolderRoots.length > 0 || folderCounts.externalCount > 0) && (
                <span>
                  Сторонние (чтение):{' '}
                  <strong className="font-medium text-amber-700 dark:text-amber-300">
                    {folderCounts.externalCount}
                  </strong>
                </span>
              )}
              <span>
                В контексте:{' '}
                <strong className="font-medium text-emerald-700 dark:text-emerald-300">
                  {folderCounts.inContextCount}
                </strong>
              </span>
              <span>
                Показано:{' '}
                <strong className="font-medium text-zinc-700 dark:text-zinc-200">
                  {filteredFiles.length}
                </strong>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeProject && (
                <button
                  type="button"
                  onClick={() => setCodeSearchOpen((open) => !open)}
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium whitespace-nowrap transition-colors',
                    codeSearchOpen
                      ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                      : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                  )}
                >
                  <Search className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>Поиск внутри файлов</span>
                </button>
              )}
            </div>
          </div>

          {activeProject && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-zinc-200/70 pt-2 dark:border-zinc-800/70">
              <button
                type="button"
                onClick={() => setFolderScope('all')}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors',
                  folderScope === 'all'
                    ? 'border-blue-300 bg-blue-50 font-medium text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                )}
              >
                <span>Все папки</span>
              </button>

              <button
                type="button"
                onClick={() => setFolderScope('working')}
                title={`Рабочая папка (чтение и запись): ${activeProject.folderPath}`}
                className={cn(
                  'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors',
                  folderScope === 'working'
                    ? 'border-blue-300 bg-blue-50 font-medium text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                )}
              >
                <FolderOpen className="h-3 w-3 shrink-0 text-blue-500" aria-hidden="true" />
                <span className="truncate font-mono">
                  Рабочая: {activeProject.folderPath || 'не задана'}
                </span>
              </button>

              {externalFolderRoots.map((ext) => (
                <button
                  key={ext.prefix}
                  type="button"
                  onClick={() => setFolderScope(ext.prefix)}
                  title={`Сторонняя папка #${ext.index} (только чтение): ${ext.folderPath}${ext.comment ? ` · ${ext.comment}` : ''}`}
                  className={cn(
                    'inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors',
                    folderScope === ext.prefix
                      ? 'border-amber-300 bg-amber-50 font-medium text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                      : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                  )}
                >
                  <Lock className="h-3 w-3 shrink-0 text-amber-500" aria-hidden="true" />
                  <span className="truncate font-mono">
                    Сторонняя #{ext.index}: {ext.folderPath || ext.prefix}
                  </span>
                  {ext.comment && (
                    <span className="hidden sm:inline truncate text-[10px] text-zinc-400">
                      · {ext.comment}
                    </span>
                  )}
                </button>
              ))}

              <button
                type="button"
                onClick={() => setProjectModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-dashed border-zinc-300 px-2 py-1 text-[11px] text-zinc-600 hover:border-blue-400 hover:text-blue-600 dark:border-zinc-700 dark:text-zinc-400 dark:hover:border-blue-500 dark:hover:text-blue-300 whitespace-nowrap"
              >
                <FolderCog className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Настроить папки</span>
              </button>
            </div>
          )}

          {codeSearchOpen && activeProject && (
            <div className="space-y-2 border-t border-zinc-200/70 pt-2.5 dark:border-zinc-800/70">
              <form onSubmit={handleContentSearch} className="flex flex-wrap items-center gap-2">
                <label className="relative min-w-[220px] flex-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
                    aria-hidden="true"
                  />
                  <input
                    value={contentQuery}
                    onChange={(event) => setContentQuery(event.target.value)}
                    placeholder="Поиск текста внутри файлов (рабочая и сторонние папки)…"
                    aria-label="Поиск по содержимому файлов"
                    className={cn(
                      'h-8 w-full border border-zinc-200 bg-white pl-8 pr-3 text-xs text-zinc-800 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                      tokens.inputRadius,
                    )}
                  />
                </label>
                <button
                  type="submit"
                  disabled={!contentQuery.trim() || searching}
                  className={cn(
                    'inline-flex h-8 shrink-0 items-center gap-1.5 px-3 text-xs font-medium whitespace-nowrap disabled:opacity-50',
                    tokens.inputRadius,
                    tokens.accentButton,
                  )}
                >
                  {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  <span>{searching ? 'Поиск…' : 'Искать'}</span>
                </button>
                {searchMatches.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchMatches([]);
                      setContentQuery('');
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-zinc-200 px-2.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    <X className="h-3.5 w-3.5" />
                    <span>Сбросить</span>
                  </button>
                )}
              </form>

              {searchMatches.length > 0 && (
                <div className="max-h-52 space-y-1 overflow-y-auto pt-1">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 tabular-nums">
                    Найдено совпадений: {searchMatches.length}
                  </div>
                  {searchMatches.slice(0, 30).map((match, idx) => (
                    <button
                      key={`${match.path}:${match.line}:${idx}`}
                      type="button"
                      onClick={() => void openFileModal(match.path)}
                      className="w-full rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1.5 text-left text-[11px] transition-colors hover:border-blue-400 dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <div className="font-mono text-blue-600 dark:text-blue-400">
                        {match.path}:{match.line}
                      </div>
                      <div className="truncate font-mono text-[10px] text-zinc-500">{match.preview}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {feedback && (
          <div
            role={feedback.kind === 'error' ? 'alert' : 'status'}
            className={cn(
              'flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs',
              feedback.kind === 'error'
                ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300'
                : 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300',
            )}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Скрыть уведомление"
              className="rounded p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {activeProject?.folderSource === 'ssh' && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            Для SSH-проектов редактирование файлов доступно только при наличии локальной рабочей папки.
          </div>
        )}

        <UniversalListStateView
          loading={Boolean(activeProject) && filesLoading}
          loadingText="Загрузка файлов рабочей и сторонних папок…"
          error={activeProject ? filesError : null}
          onRetry={activeProject ? () => void refreshProjectFiles(activeProject.id) : undefined}
          totalCount={activeProject ? files.length : 0}
          filteredCount={filteredFiles.length}
          hasSearch={Boolean(searchQuery.trim())}
          hasActiveFilters={folderScope !== 'all'}
          onResetSearch={() => setSearchQuery('')}
          onResetFilters={() => setFolderScope('all')}
          emptyIcon={<FolderOpen className="h-8 w-8 text-zinc-400" aria-hidden="true" />}
          emptyTitle={activeProject ? 'В проекте пока нет файлов' : 'Проект не выбран'}
          emptyDescription={
            activeProject
              ? 'Создайте файл в рабочей папке или подключите сторонние папки через настройки проекта.'
              : 'Выберите проект в фильтре выше, чтобы просмотреть файлы рабочей и подключённых сторонних папок.'
          }
          emptyAction={
            activeProject ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {activeProject.folderSource !== 'ssh' && (
                  <button
                    type="button"
                    onClick={() => setCreateModalOpen(true)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 px-3 text-xs font-medium whitespace-nowrap',
                      tokens.inputRadius,
                      tokens.accentButton,
                    )}
                  >
                    <FilePlus2 className="h-3.5 w-3.5" />
                    <span>Новый файл</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setProjectModalOpen(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
                >
                  <FolderCog className="h-3.5 w-3.5" />
                  <span>Папки проекта</span>
                </button>
              </div>
            ) : undefined
          }
        >
          {filteredFiles.map((file) => {
            const origin = parseFileOrigin(file.path, activeProject);
            return (
              <UniversalListCard
                key={file.path}
                selected={modalFilePath === file.path}
                icon={
                  origin.isExternal ? (
                    <Lock className="h-4 w-4 text-amber-500" aria-hidden="true" />
                  ) : (
                    <FileCode2 className="h-4 w-4" aria-hidden="true" />
                  )
                }
                title={<span className="font-mono">{origin.relativePath}</span>}
                badges={
                  <>
                    <span
                      className={cn(
                        'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                        origin.isExternal
                          ? 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300'
                          : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300',
                      )}
                    >
                      {origin.scopeLabel}
                    </span>
                    <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                      {file.language}
                    </span>
                    {file.inContext && (
                      <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                        В контексте
                      </span>
                    )}
                  </>
                }
                subtitle={
                  <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                    {origin.isExternal && origin.rootPath
                      ? `${origin.rootPath} · ${file.path}`
                      : file.path}
                  </span>
                }
                meta={
                  <>
                    <span className="tabular-nums">~{file.tokensEstimate} токенов</span>
                    <span className="tabular-nums">{formatBytes(file.sizeBytes)}</span>
                    <span>{origin.readOnly ? 'Только чтение' : 'Чтение и запись'}</span>
                  </>
                }
                onOpen={() => void openFileModal(file.path)}
                openAriaLabel={`Открыть файл ${file.path}`}
                actions={
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => toggleFileContext(file.path)}
                      aria-pressed={file.inContext}
                      className={cn(
                        'h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap',
                        file.inContext
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-zinc-100 text-zinc-600 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-blue-950/40 dark:hover:text-blue-300',
                      )}
                    >
                      {file.inContext ? 'В контексте' : 'В контекст'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void openFileModal(file.path)}
                      className="h-7 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-blue-950/40 dark:hover:text-blue-300 whitespace-nowrap"
                    >
                      {origin.readOnly ? 'Просмотр' : 'Открыть'}
                    </button>
                  </div>
                }
              />
            );
          })}
        </UniversalListStateView>
      </PageContent>

      {/* Модальное окно просмотра и редактирования файла */}
      <UniversalModal
        open={Boolean(modalFilePath)}
        onClose={closeFileModal}
        maxWidthClass="max-w-4xl"
        title={
          <span className="flex items-center gap-2 font-mono">
            {modalOrigin?.readOnly && (
              <Lock className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
            )}
            <span className="truncate">{modalOrigin?.relativePath || modalFilePath}</span>
          </span>
        }
        subtitle={
          modalFilePath && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums">
              <span>{modalOrigin?.scopeLabel}</span>
              {modalOrigin?.rootPath && (
                <span className="font-mono text-zinc-400">{modalOrigin.rootPath}</span>
              )}
              {modalFile && <span>Язык: {modalFile.language}</span>}
              {modalFile && <span>~{modalFile.tokensEstimate} токенов</span>}
              {modalFile && <span>{formatBytes(modalFile.sizeBytes)}</span>}
              <span>
                {modalOrigin?.readOnly
                  ? 'Режим просмотра'
                  : dirty
                    ? 'Есть несохранённые изменения'
                    : 'Синхронизировано с диском'}
              </span>
            </div>
          )
        }
        footer={
          modalFilePath && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {modalFile && (
                  <button
                    type="button"
                    onClick={() => toggleFileContext(modalFile.path)}
                    className={cn(
                      'inline-flex h-8 items-center rounded-lg border px-3 text-xs font-medium whitespace-nowrap transition-colors',
                      modalFile.inContext
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800',
                    )}
                  >
                    {modalFile.inContext ? 'Убрать из контекста' : 'Добавить в контекст'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(draftContent);
                    setCopiedModal(true);
                    window.setTimeout(() => setCopiedModal(false), 1600);
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
                >
                  {copiedModal ? (
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedModal ? 'Скопировано' : 'Копировать'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!modalOrigin?.readOnly && dirty && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftContent(modalFile?.content ?? '');
                      setDirty(false);
                      setModalFeedback(null);
                    }}
                    className="inline-flex h-8 items-center rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
                  >
                    Сбросить
                  </button>
                )}
                {!modalOrigin?.readOnly && (
                  <button
                    type="button"
                    disabled={!dirty || saving || projectFileLoading}
                    onClick={() => void handleSaveModalFile()}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 px-3 text-xs font-medium whitespace-nowrap disabled:opacity-50',
                      tokens.inputRadius,
                      tokens.accentButton,
                    )}
                  >
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    <span>{saving ? 'Сохранение…' : 'Сохранить'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeFileModal}
                  className="inline-flex h-8 items-center rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
                >
                  Закрыть
                </button>
              </div>
            </div>
          )
        }
      >
        <div className="space-y-3">
          {modalOrigin?.readOnly && (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
              <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Файл относится к сторонней информационной папке и открыт только для чтения.
              </span>
            </div>
          )}

          {modalFeedback && (
            <div
              role={modalFeedback.kind === 'error' ? 'alert' : 'status'}
              className={cn(
                'rounded-lg border px-3 py-2 text-xs',
                modalFeedback.kind === 'error'
                  ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300'
                  : 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300',
              )}
            >
              {modalFeedback.text}
            </div>
          )}

          {projectFileLoading ? (
            <div className="flex min-h-[260px] flex-col items-center justify-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
              <Loader2 className="h-5 w-5 animate-spin text-blue-500" aria-hidden="true" />
              <span>Загрузка содержимого файла…</span>
            </div>
          ) : projectFileError ? (
            <div
              role="alert"
              className="flex min-h-[200px] flex-col items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50/70 p-6 text-center text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/20 dark:text-rose-300"
            >
              <AlertCircle className="h-6 w-6 text-rose-500" aria-hidden="true" />
              <div className="font-medium">Не удалось открыть файл</div>
              <div className="max-w-md">{projectFileError}</div>
              {modalFilePath && (
                <button
                  type="button"
                  onClick={() => void selectFile(modalFilePath, false)}
                  className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:bg-zinc-900 dark:text-rose-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Повторить</span>
                </button>
              )}
            </div>
          ) : (
            <textarea
              value={draftContent}
              readOnly={Boolean(modalOrigin?.readOnly)}
              onChange={(event) => {
                if (modalOrigin?.readOnly) return;
                setDraftContent(event.target.value);
                setDirty(true);
              }}
              aria-label="Содержимое файла"
              spellCheck={false}
              className={cn(
                'h-[52vh] min-h-[280px] w-full resize-y rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 font-mono text-xs leading-relaxed text-zinc-800 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-200',
                modalOrigin?.readOnly && 'cursor-default opacity-90',
              )}
            />
          )}
        </div>
      </UniversalModal>

      {/* Модальное окно создания нового файла в рабочей папке */}
      <UniversalModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        title="Создать файл в рабочей папке"
        subtitle={
          activeProject
            ? `Рабочая папка: ${activeProject.folderPath}`
            : 'Файл будет создан внутри активного проекта.'
        }
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleCreateFile} className="space-y-3">
          {createError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300"
            >
              {createError}
            </div>
          )}
          <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            <span>Относительный путь файла *</span>
            <input
              type="text"
              required
              value={newFilePath}
              onChange={(event) => setNewFilePath(event.target.value)}
              placeholder="Например: src/utils/helper.ts"
              className={cn(
                'h-9 w-full border border-zinc-200 bg-white px-2.5 font-mono text-xs text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                tokens.inputRadius,
              )}
            />
          </label>
          <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            <span>Начальное содержимое (необязательно)</span>
            <textarea
              rows={6}
              value={newFileContent}
              onChange={(event) => setNewFileContent(event.target.value)}
              placeholder="Начальный код или заметки для нового файла…"
              spellCheck={false}
              className={cn(
                'w-full border border-zinc-200 bg-white p-2.5 font-mono text-xs text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                tokens.inputRadius,
              )}
            />
          </label>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setCreateModalOpen(false)}
              className="h-8 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={!newFilePath.trim() || saving}
              className={cn(
                'h-8 px-3 text-xs font-medium disabled:opacity-50',
                tokens.inputRadius,
                tokens.accentButton,
              )}
            >
              {saving ? 'Создание…' : 'Создать и открыть'}
            </button>
          </div>
        </form>
      </UniversalModal>

      <ProjectModal
        open={projectModalOpen}
        editingProject={activeProject}
        onClose={() => setProjectModalOpen(false)}
      />
    </PageLayout>
  );
};
