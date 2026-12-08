import React, { useEffect, useState } from 'react';
import { Check, FilePenLine, FileText, FolderKanban, GitBranch, Search, ShieldCheck, TerminalSquare, Wrench } from 'lucide-react';
import { useProjectsFacade } from '../../store/facades';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';
import { useOneCoreStore } from '../../store/useOneCoreStore';

interface ProjectToolDescriptor {
  id: 'read_file' | 'write_file' | 'search_code' | 'run_command' | 'git';
  label: string;
  description: string;
  icon: React.ReactNode;
  risk: 'low' | 'medium' | 'high';
}

const PROJECT_TOOL_OPTIONS: ProjectToolDescriptor[] = [
  {
    id: 'read_file',
    label: 'Чтение файлов',
    description: 'Чтение исходного кода, конфигурации и списка файлов проекта (read_file / list_files).',
    icon: <FileText className="h-4 w-4 text-emerald-500" />,
    risk: 'low',
  },
  {
    id: 'search_code',
    label: 'Поиск по коду',
    description: 'Полнотекстовый поиск и навигация по символам в рабочей директории проекта.',
    icon: <Search className="h-4 w-4 text-blue-500" />,
    risk: 'low',
  },
  {
    id: 'write_file',
    label: 'Запись и правка файлов',
    description: 'Создание и изменение файлов проекта агентом в рамках разрешённой директории.',
    icon: <FilePenLine className="h-4 w-4 text-amber-500" />,
    risk: 'medium',
  },
  {
    id: 'run_command',
    label: 'Запуск команд (Терминал)',
    description: 'Выполнение сборок, тестов и CLI-команд внутри каталога проекта (с политикой Runtime Guard).',
    icon: <TerminalSquare className="h-4 w-4 text-rose-500" />,
    risk: 'high',
  },
  {
    id: 'git',
    label: 'Git операции',
    description: 'Проверка статуса, diff, коммиты и ветвление в репозитории проекта.',
    icon: <GitBranch className="h-4 w-4 text-violet-500" />,
    risk: 'high',
  },
];

const RISK_LABELS: Record<ProjectToolDescriptor['risk'], string> = {
  low: 'Чтение',
  medium: 'Изменение',
  high: 'Исполнение',
};

export const ProjectAllowedToolsPage: React.FC = () => {
  const { projects, activeProjectId, projectsLoading, updateProjectAllowedTools } = useProjectsFacade();
  const uiStyle = useOneCoreStore((state) => state.uiStyle);
  const tokens = getPageUiTokens(uiStyle);

  const [selectedProjectId, setSelectedProjectId] = useState<string>(activeProjectId || projects[0]?.id || '');
  const [savingToolId, setSavingToolId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!selectedProjectId && (activeProjectId || projects[0]?.id)) {
      setSelectedProjectId(activeProjectId || projects[0]?.id || '');
      return;
    }
    if (selectedProjectId && projects.length > 0 && !projects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId(activeProjectId || projects[0].id);
    }
  }, [activeProjectId, projects, selectedProjectId]);

  const targetProject =
    projects.find((project) => project.id === selectedProjectId) ??
    projects.find((project) => project.id === activeProjectId) ??
    projects[0] ??
    null;

  const allowedTools = targetProject?.allowedTools ?? [];

  const applyTools = async (nextTools: string[]) => {
    if (!targetProject) return;
    setSavingToolId('preset');
    setStatusMessage(null);
    try {
      await updateProjectAllowedTools(targetProject.id, nextTools);
      setStatusMessage({
        kind: 'success',
        text: `Разрешения инструментов для «${targetProject.name}» сохранены.`,
      });
    } catch (error) {
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Не удалось обновить разрешения проекта.',
      });
    } finally {
      setSavingToolId(null);
    }
  };

  const toggleTool = async (toolId: string) => {
    if (!targetProject) return;
    const exists = allowedTools.includes(toolId);
    const nextTools = exists
      ? allowedTools.filter((item) => item !== toolId)
      : [...allowedTools, toolId];
    setSavingToolId(toolId);
    setStatusMessage(null);
    try {
      await updateProjectAllowedTools(targetProject.id, nextTools);
      setStatusMessage({
        kind: 'success',
        text: `Инструмент «${toolId}» ${exists ? 'отключён' : 'разрешён'} для «${targetProject.name}».`,
      });
    } catch (error) {
      setStatusMessage({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Не удалось сохранить изменение инструмента.',
      });
    } finally {
      setSavingToolId(null);
    }
  };

  if (projectsLoading && projects.length === 0) {
    return <div className="py-12 text-center text-xs text-zinc-500">Загрузка проектов…</div>;
  }

  if (!targetProject) {
    return (
      <div className="flex min-h-60 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 p-6 text-center dark:border-zinc-700">
        <FolderKanban className="h-8 w-8 text-zinc-400" />
        <h2 className="mt-3 text-sm font-semibold text-zinc-900 dark:text-zinc-100">Нет доступных проектов</h2>
        <p className="mt-1 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
          Создайте проект во вкладке «Список проектов», чтобы настраивать для него белый список инструментов (allowedTools).
        </p>
      </div>
    );
  }

  return (
    <section className="space-y-4">
      <div className={cn('border p-4 space-y-3', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              <Wrench className="h-4 w-4 text-blue-500" />
              <span>Белый список инструментов проекта (allowedTools)</span>
            </h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Индивидуальные ограничения Runtime Guard для выбранного проекта. Запрещённый здесь инструмент блокируется для General Agent и субагентов независимо от общих правил.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            Активно: {allowedTools.length} / {PROJECT_TOOL_OPTIONS.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <label className="flex min-w-[220px] flex-1 items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
            <span className="shrink-0 font-medium">Проект:</span>
            <select
              aria-label="Выбор проекта для настройки инструментов"
              value={targetProject.id}
              onChange={(event) => {
                setSelectedProjectId(event.target.value);
                setStatusMessage(null);
              }}
              className={cn(
                'h-8 min-w-[200px] flex-1 max-w-md border border-zinc-200 bg-white px-2.5 text-xs text-zinc-800 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200',
                tokens.inputRadius,
              )}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name} ({project.id === activeProjectId ? 'активный' : project.folderSource})
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={savingToolId !== null}
              onClick={() => void applyTools(['read_file', 'search_code'])}
              className="h-8 rounded-lg border border-zinc-200 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Только чтение
            </button>
            <button
              type="button"
              disabled={savingToolId !== null}
              onClick={() => void applyTools(['read_file', 'search_code', 'write_file', 'git'])}
              className="h-8 rounded-lg border border-zinc-200 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Код и Git
            </button>
            <button
              type="button"
              disabled={savingToolId !== null}
              onClick={() => void applyTools(PROJECT_TOOL_OPTIONS.map((item) => item.id))}
              className="h-8 rounded-lg bg-blue-600 px-2.5 text-[11px] font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              Все инструменты
            </button>
          </div>
        </div>

        {statusMessage && (
          <div
            role={statusMessage.kind === 'error' ? 'alert' : 'status'}
            className={cn(
              'rounded-lg border px-3 py-2 text-xs',
              statusMessage.kind === 'error'
                ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300'
                : 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300',
            )}
          >
            {statusMessage.text}
          </div>
        )}
      </div>

      <div className="space-y-2.5">
        {PROJECT_TOOL_OPTIONS.map((tool) => {
          const enabled = allowedTools.includes(tool.id);
          const busy = savingToolId === tool.id || savingToolId === 'preset';
          return (
            <article
              key={tool.id}
              className={cn(
                'flex flex-wrap items-center justify-between gap-3 border p-3.5 transition-colors',
                tokens.cardRadius,
                enabled
                  ? 'border-blue-300/70 bg-blue-50/40 dark:border-blue-900/60 dark:bg-blue-950/20'
                  : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950',
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <span className="mt-0.5 shrink-0">{tool.icon}</span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">{tool.label}</span>
                    <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {tool.id}
                    </code>
                    <span className="rounded border border-zinc-200 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                      {RISK_LABELS[tool.risk]}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{tool.description}</p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={`Переключить разрешение ${tool.label}`}
                disabled={busy}
                onClick={() => void toggleTool(tool.id)}
                className={cn(
                  'inline-flex h-8 min-w-[120px] shrink-0 items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors disabled:opacity-50',
                  enabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
                    : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                )}
              >
                {enabled && <Check className="h-3.5 w-3.5" />}
                <span>{busy ? 'Сохранение…' : enabled ? 'Разрешён' : 'Отключён'}</span>
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
};
