import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  FileCode2,
  Link2Off,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Unlink,
} from 'lucide-react';
import type { OccFileImpactAnalysis, OccWorkspaceFileEntry, OccWorkspaceState } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { grantScopedSideEffectClickApproval } from '../../utils/sideEffectApproval';
import { OccImportanceModal } from './OccImportanceModal';

interface OccDocsEditorTabProps {
  occState: OccWorkspaceState;
  selectedFilePath: string | null;
  onSelectFilePath: (path: string) => void;
  onStateUpdated: (nextState: OccWorkspaceState) => void;
}

type CategoryFilter = 'all' | OccWorkspaceFileEntry['category'];
type AnomalyFilter = 'all' | 'approved' | 'draft' | 'broken-links' | 'orphans';

export const OccDocsEditorTab: React.FC<OccDocsEditorTabProps> = ({
  occState,
  selectedFilePath,
  onSelectFilePath,
  onStateUpdated,
}) => {
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [anomalyFilter, setAnomalyFilter] = useState<AnomalyFilter>('all');
  const [showAllFiles, setShowAllFiles] = useState(false);

  const [loadedPath, setLoadedPath] = useState<string | null>(null);
  const [originalContent, setOriginalContent] = useState('');
  const [editorContent, setEditorContent] = useState('');
  const [fileImpact, setFileImpact] = useState<OccFileImpactAnalysis | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const filteredFiles = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return occState.files.filter((file) => {
      if (categoryFilter !== 'all' && file.category !== categoryFilter) return false;
      if (anomalyFilter === 'approved' && file.frontmatter?.status?.toLowerCase() !== 'approved') return false;
      if (anomalyFilter === 'draft' && file.frontmatter?.status?.toLowerCase() !== 'draft') return false;
      if (anomalyFilter === 'broken-links' && file.brokenRefs.length === 0) return false;
      if (anomalyFilter === 'orphans' && !file.isOrphan) return false;
      if (!normalized) return true;
      return (
        file.path.toLowerCase().includes(normalized) ||
        (file.frontmatter?.id ?? '').toLowerCase().includes(normalized) ||
        (file.frontmatter?.ownerRole ?? '').toLowerCase().includes(normalized)
      );
    });
  }, [occState.files, query, categoryFilter, anomalyFilter]);

  const displayedFiles = useMemo(
    () => (showAllFiles ? filteredFiles : filteredFiles.slice(0, 60)),
    [filteredFiles, showAllFiles],
  );

  const activeEntry = useMemo(
    () => occState.files.find((f) => f.path === selectedFilePath) ?? filteredFiles[0] ?? occState.files[0] ?? null,
    [occState.files, filteredFiles, selectedFilePath],
  );

  useEffect(() => {
    if (!selectedFilePath && activeEntry) {
      onSelectFilePath(activeEntry.path);
    }
  }, [selectedFilePath, activeEntry, onSelectFilePath]);

  const loadFileFromDisk = async (targetPath: string) => {
    setLoadingFile(true);
    setLoadError(null);
    setSaveFeedback(null);
    try {
      const res = await apiFetch(`/api/occ/file?path=${encodeURIComponent(targetPath)}`);
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        file?: {
          path: string;
          content: string;
          sizeBytes: number;
          lineCount: number;
          impact: OccFileImpactAnalysis;
        };
      };
      if (!res.ok || !data.ok || !data.file) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setLoadedPath(data.file.path);
      setOriginalContent(data.file.content);
      setEditorContent(data.file.content);
      setFileImpact(data.file.impact);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Не удалось загрузить файл с диска');
    } finally {
      setLoadingFile(false);
    }
  };

  useEffect(() => {
    const target = selectedFilePath ?? activeEntry?.path;
    if (target && target !== loadedPath) {
      void loadFileFromDisk(target);
    }
  }, [selectedFilePath, activeEntry?.path, loadedPath]);

  const isDirty = loadedPath !== null && editorContent !== originalContent;

  const handleConfirmSaveFile = async () => {
    if (!loadedPath) return;
    setSaveBusy(true);
    setSaveFeedback(null);
    try {
      grantScopedSideEffectClickApproval('occ.file.write', loadedPath);
      const res = await apiFetch('/api/occ/file', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: loadedPath,
          content: editorContent,
          summary: `Правка ${loadedPath} через One Core Construct`,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        state?: OccWorkspaceState;
        impact?: OccFileImpactAnalysis;
      };
      if (!res.ok || !data.ok || !data.state) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setOriginalContent(editorContent);
      if (data.impact) setFileImpact(data.impact);
      onStateUpdated(data.state);
      setSaveModalOpen(false);
      setSaveFeedback({
        kind: 'ok',
        text: `Файл "${loadedPath}" сохранён на диск с созданием резервной копии в истории OCC.`,
      });
    } catch (err) {
      setSaveFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Не удалось сохранить файл',
      });
    } finally {
      setSaveBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filters */}
      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск файла по пути, doc.id или ownerRole..."
              aria-label="Поиск файла в репозитории"
              className="h-9 w-full rounded-lg border border-zinc-200 bg-white pl-9 pr-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as CategoryFilter)}
            aria-label="Фильтр по категории файлов"
            className="h-9 rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <option value="all">Все категории ({occState.files.length})</option>
            <option value="doc">Документы ({occState.stats.docsCount})</option>
            <option value="schema">Схемы JSON ({occState.stats.schemasCount})</option>
            <option value="backend">Сервер ({occState.stats.backendFilesCount})</option>
            <option value="frontend">Фронтенд ({occState.stats.frontendFilesCount})</option>
            <option value="tauri">Tauri</option>
            <option value="designer">Designer</option>
            <option value="config">Конфиги</option>
          </select>

          <select
            value={anomalyFilter}
            onChange={(e) => setAnomalyFilter(e.target.value as AnomalyFilter)}
            aria-label="Фильтр по статусу и связям"
            className="h-9 rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <option value="all">Все статусы</option>
            <option value="approved">Approved ({occState.stats.approvedDocsCount})</option>
            <option value="draft">Draft ({occState.stats.draftDocsCount})</option>
            <option value="broken-links">Битые ссылки ({occState.stats.brokenLinksCount})</option>
            <option value="orphans">Документы без ссылок ({occState.stats.orphanDocsCount})</option>
          </select>
        </div>
      </section>

      {/* Natural Vertical Split Workspace */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* File Tree / Filtered List */}
        <section className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950 lg:col-span-4">
          <div className="flex items-center justify-between border-b border-zinc-200 pb-2.5 text-xs dark:border-zinc-800">
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
              Файлы проекта ({filteredFiles.length})
            </span>
            {filteredFiles.length > 60 && (
              <button
                type="button"
                onClick={() => setShowAllFiles((prev) => !prev)}
                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
              >
                {showAllFiles ? 'Свернуть до 60' : `Показать все ${filteredFiles.length}`}
              </button>
            )}
          </div>

          <div className="mt-2.5 space-y-1.5">
            {displayedFiles.length === 0 ? (
              <p className="py-6 text-center text-xs text-zinc-500">Файлы по фильтру не найдены.</p>
            ) : (
              displayedFiles.map((file) => {
                const selected = (selectedFilePath ?? activeEntry?.path) === file.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => onSelectFilePath(file.path)}
                    className={cn(
                      'w-full rounded-lg border px-2.5 py-2 text-left transition',
                      selected
                        ? 'border-blue-500 bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/35'
                        : 'border-zinc-200/70 bg-zinc-50/40 hover:border-zinc-300 dark:border-zinc-800/80 dark:bg-zinc-900/30',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[11.5px] font-medium text-zinc-900 dark:text-zinc-100">
                        {file.path}
                      </span>
                      <span
                        className={cn(
                          'shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] uppercase',
                          file.importanceLevel === 'critical'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : file.importanceLevel === 'high'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-300',
                        )}
                      >
                        {file.category}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500">
                      <span>{file.lineCount} стр.</span>
                      {file.frontmatter?.status && (
                        <span
                          className={
                            file.frontmatter.status.toLowerCase() === 'approved'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }
                        >
                          {file.frontmatter.status}
                        </span>
                      )}
                      {file.brokenRefs.length > 0 && (
                        <span className="text-rose-600 dark:text-rose-400">
                          битых ссылок: {file.brokenRefs.length}
                        </span>
                      )}
                      {file.isOrphan && (
                        <span className="text-amber-600 dark:text-amber-400">без входящих</span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Inspector + Live Disk Editor */}
        <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950 lg:col-span-8">
          {saveFeedback && (
            <div
              className={cn(
                'rounded-lg border px-3 py-2 text-xs',
                saveFeedback.kind === 'ok'
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200',
              )}
            >
              {saveFeedback.text}
            </div>
          )}

          {loadError && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              {loadError}
            </div>
          )}

          {activeEntry ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <FileCode2 className="h-4 w-4 text-blue-500 shrink-0" />
                    <h2 className="truncate font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      {activeEntry.path}
                    </h2>
                    {isDirty && (
                      <span className="rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                        Не сохранено
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-500">
                    <span>Важность: {activeEntry.importanceLevel}</span>
                    <span>Строк: {activeEntry.lineCount}</span>
                    <span>Входящих: {activeEntry.incomingRefs.length}</span>
                    <span>Исходящих: {activeEntry.outgoingRefs.length}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={loadingFile}
                    onClick={() => void loadFileFromDisk(activeEntry.path)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    {loadingFile ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                    Перечитать
                  </button>
                  <button
                    type="button"
                    disabled={!isDirty}
                    onClick={() => setEditorContent(originalContent)}
                    className="inline-flex h-8 items-center rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    Сбросить
                  </button>
                  <button
                    type="button"
                    disabled={!isDirty || !activeEntry.editable}
                    onClick={() => setSaveModalOpen(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white transition hover:bg-blue-500 disabled:opacity-40"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Сохранить на диск
                  </button>
                </div>
              </div>

              {/* Frontmatter & Cross-links */}
              {(activeEntry.frontmatter ||
                activeEntry.outgoingRefs.length > 0 ||
                activeEntry.incomingRefs.length > 0 ||
                activeEntry.brokenRefs.length > 0) && (
                <div className="grid gap-3 md:grid-cols-2">
                  {activeEntry.frontmatter && (
                    <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                      <div className="text-[10.5px] font-semibold uppercase text-zinc-500">
                        Frontmatter документа
                      </div>
                      <div className="mt-1.5 grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                        <span className="text-zinc-500">id:</span>
                        <span className="truncate text-zinc-900 dark:text-zinc-100">{activeEntry.frontmatter.id || '—'}</span>
                        <span className="text-zinc-500">status:</span>
                        <span className="text-zinc-900 dark:text-zinc-100">{activeEntry.frontmatter.status || '—'}</span>
                        <span className="text-zinc-500">version:</span>
                        <span className="text-zinc-900 dark:text-zinc-100">{activeEntry.frontmatter.version || '—'}</span>
                        <span className="text-zinc-500">ownerRole:</span>
                        <span className="text-zinc-900 dark:text-zinc-100">{activeEntry.frontmatter.ownerRole || '—'}</span>
                      </div>
                    </div>
                  )}

                  <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                    <div className="text-[10.5px] font-semibold uppercase text-zinc-500">
                      Перекрёстные ссылки
                    </div>
                    <div className="mt-1.5 space-y-2">
                      {activeEntry.brokenRefs.length > 0 && (
                        <div>
                          <div className="flex items-center gap-1 text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                            <Link2Off className="h-3.5 w-3.5" />
                            Битые ссылки ({activeEntry.brokenRefs.length}):
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {activeEntry.brokenRefs.map((ref) => (
                              <span key={ref} className="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10.5px] text-rose-700 dark:text-rose-300">
                                {ref}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {activeEntry.incomingRefs.length > 0 && (
                        <div>
                          <div className="text-[11px] text-zinc-500">Ссылаются сюда ({activeEntry.incomingRefs.length}):</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {activeEntry.incomingRefs.slice(0, 8).map((ref) => (
                              <button
                                key={ref}
                                type="button"
                                onClick={() => onSelectFilePath(ref)}
                                className="inline-flex items-center gap-0.5 rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-blue-600 hover:border-blue-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-blue-400"
                              >
                                {ref}
                                <ArrowUpRight className="h-2.5 w-2.5" />
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {activeEntry.outgoingRefs.length > 0 && (
                        <div>
                          <div className="text-[11px] text-zinc-500">Исходящие ({activeEntry.outgoingRefs.length}):</div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {activeEntry.outgoingRefs.slice(0, 8).map((ref) => (
                              <button
                                key={ref}
                                type="button"
                                onClick={() => onSelectFilePath(ref)}
                                className="inline-flex items-center gap-0.5 rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-emerald-700 hover:border-emerald-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-emerald-300"
                              >
                                {ref}
                                <ArrowUpRight className="h-2.5 w-2.5" />
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {activeEntry.isOrphan && (
                        <div className="flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                          <Unlink className="h-3.5 w-3.5" />
                          На этот документ пока нет входящих ссылок из индекса или кода.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {fileImpact && fileImpact.riskLevel !== 'medium' && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                  <span>{fileImpact.warningSummary}</span>
                </div>
              )}

              {/* Live File Source / Markdown Editor */}
              <div>
                <textarea
                  value={editorContent}
                  onChange={(e) => setEditorContent(e.target.value)}
                  disabled={loadingFile || !activeEntry.editable}
                  rows={24}
                  spellCheck={false}
                  aria-label={`Редактор файла ${activeEntry.path}`}
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 font-mono text-xs leading-5 text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>
            </>
          ) : (
            <p className="py-12 text-center text-xs text-zinc-500">Выберите файл слева для просмотра и редактирования.</p>
          )}
        </section>
      </div>

      <OccImportanceModal
        open={saveModalOpen}
        title={`Сохранить изменения в файле ${loadedPath ?? ''}`}
        description="Изменения будут записаны напрямую в файл репозитория с созданием резервной копии предыдущего содержимого в истории OCC."
        riskLevel={fileImpact?.riskLevel ?? activeEntry?.importanceLevel ?? 'medium'}
        impact={fileImpact}
        confirmLabel="Сохранить файл на диск"
        busy={saveBusy}
        onConfirm={handleConfirmSaveFile}
        onCancel={() => !saveBusy && setSaveModalOpen(false)}
      />
    </div>
  );
};
