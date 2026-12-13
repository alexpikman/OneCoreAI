import React, { useCallback, useEffect, useState } from 'react';
import { Brain, FileText, RefreshCw, Save } from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

export const MemoryPage: React.FC = () => {
  const { uiStyle, projects, activeProjectId } = useOneCoreStore();
  const tokens = getPageUiTokens(uiStyle);

  const [projectMemoryContent, setProjectMemoryContent] = useState('');
  const [projectMemoryStatus, setProjectMemoryStatus] = useState<string | null>(null);
  const [loadingProjectMemory, setLoadingProjectMemory] = useState(false);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const loadProjectMemory = useCallback(async () => {
    if (!activeProject) {
      setProjectMemoryContent('');
      setProjectMemoryStatus(null);
      return;
    }
    setLoadingProjectMemory(true);
    setProjectMemoryStatus(null);
    try {
      const response = await apiFetch(
        `/api/projects/${encodeURIComponent(activeProject.id)}/file?path=${encodeURIComponent('MEMORY.md')}`,
      );
      if (response.status === 404) {
        setProjectMemoryContent('');
        setProjectMemoryStatus('Файл MEMORY.md в корне проекта пока не создан.');
        return;
      }
      const data = (await response.json()) as { ok?: boolean; content?: string; error?: string };
      if (!response.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      setProjectMemoryContent(data.content ?? '');
      setProjectMemoryStatus('Загружен реальный MEMORY.md активного проекта.');
    } catch (cause) {
      setProjectMemoryStatus(cause instanceof Error ? cause.message : 'Не удалось прочитать MEMORY.md проекта.');
    } finally {
      setLoadingProjectMemory(false);
    }
  }, [activeProject]);

  useEffect(() => {
    void loadProjectMemory();
  }, [loadProjectMemory]);

  const handleSaveProjectMemory = async () => {
    if (!activeProject) return;
    setProjectMemoryStatus(null);
    try {
      const response = await apiFetch(`/api/projects/${encodeURIComponent(activeProject.id)}/file`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          path: 'MEMORY.md',
          content: projectMemoryContent,
        }),
      });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
      setProjectMemoryStatus('MEMORY.md сохранён в каталоге проекта.');
    } catch (cause) {
      setProjectMemoryStatus(cause instanceof Error ? cause.message : 'Ошибка сохранения MEMORY.md.');
    }
  };

  return (
    <PageLayout>
      <PageHeader>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Brain className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          <h1 className="text-xl font-semibold">Трёхслойная память агента</h1>
        </div>
      </PageHeader>
      <PageContent contentClassName="space-y-6 pb-6">
        <div className={cn('p-5 border space-y-3', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
                <FileText className="h-4 w-4 text-blue-500" />
                <span>Локальный MEMORY.md активного проекта</span>
              </h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                {activeProject ? `Проект: ${activeProject.name} (${activeProject.folderPath})` : 'Активный проект не выбран'}
              </p>
            </div>
            {activeProject && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadProjectMemory()}
                  disabled={loadingProjectMemory}
                  className="h-8 rounded-lg border border-zinc-200 px-2.5 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', loadingProjectMemory && 'animate-spin')} />
                  Обновить
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveProjectMemory()}
                  className="h-8 rounded-lg bg-emerald-600 px-3 text-xs font-medium text-white hover:bg-emerald-500 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Save className="h-3.5 w-3.5" />
                  Записать в проект
                </button>
              </div>
            )}
          </div>

          {projectMemoryStatus && <p className="text-xs text-zinc-600 dark:text-zinc-300">{projectMemoryStatus}</p>}

          {activeProject && (
            <textarea
              rows={7}
              value={projectMemoryContent}
              onChange={(e) => setProjectMemoryContent(e.target.value)}
              placeholder="# Память проекта&#10;Записывайте архитектурные решения и договорённости проекта..."
              className={cn(
                'w-full p-3 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 font-mono text-xs leading-relaxed text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-blue-500',
                tokens.inputRadius,
              )}
            />
          )}
        </div>
      </PageContent>
    </PageLayout>
  );
};
