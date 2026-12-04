import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowUpRight,
  BookOpen,
  Check,
  Code2,
  Copy,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  Loader2,
  Maximize2,
  Minimize2,
  Search,
  X,
} from 'lucide-react';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import type { LoadedSystemDocument } from '../../types/systemGraph';

export type IntelligenceDocStatus = 'Draft' | 'Approved' | 'Canonical';

export interface IntelligenceViewerCatalogItem {
  title: string;
  group: string;
  path: string;
  status: IntelligenceDocStatus;
  githubUrl?: string;
}

interface IntelligenceDocumentViewerModalProps {
  open: boolean;
  onClose: () => void;
  activePath: string | null;
  onSelectPath: (path: string) => void;
  catalog: IntelligenceViewerCatalogItem[];
}

function resolveRelativeRepoPath(currentFilePath: string, href: string): string | null {
  if (!href || /^https?:\/\//i.test(href) || href.startsWith('#') || href.startsWith('mailto:')) {
    return null;
  }
  const cleanHref = href.split('#')[0].split('?')[0].trim();
  if (!cleanHref) return null;

  const baseDir = currentFilePath.includes('/')
    ? currentFilePath.slice(0, currentFilePath.lastIndexOf('/'))
    : '';
  const combined = baseDir ? `${baseDir}/${cleanHref}` : cleanHref;
  const segments = combined.split('/');
  const normalized: string[] = [];
  for (const seg of segments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (normalized.length === 0) return null;
      normalized.pop();
    } else {
      normalized.push(seg);
    }
  }
  const resolved = normalized.join('/');
  if (
    !resolved.startsWith('docs/') &&
    !resolved.startsWith('server/') &&
    !resolved.startsWith('src/')
  ) {
    return null;
  }
  return resolved;
}

function statusBadgeClass(status: IntelligenceDocStatus | string): string {
  if (status === 'Approved') {
    return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
  }
  if (status === 'Canonical') {
    return 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300';
  }
  return 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300';
}

function stripFrontmatter(raw: string): { frontmatter: Record<string, string> | null; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) return { frontmatter: null, body: raw };
  const parsed: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.trim().match(/^([a-zA-Z0-9_]+):\s*(.+)$/);
    if (kv) parsed[kv[1]] = kv[2].trim();
  }
  return { frontmatter: parsed, body: match[2] };
}

interface MarkdownViewerProps {
  content: string;
  currentPath: string;
  onNavigateLocal: (targetPath: string) => void;
}

const LocalMarkdownRenderer: React.FC<MarkdownViewerProps> = ({
  content,
  currentPath,
  onNavigateLocal,
}) => {
  const { frontmatter, body } = useMemo(() => stripFrontmatter(content), [content]);

  const renderInline = (text: string): React.ReactNode[] => {
    const tokenRe = /(\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
    const parts = text.split(tokenRe);
    return parts.map((part, idx) => {
      if (part.startsWith('[') && part.includes('](') && part.endsWith(')')) {
        const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (linkMatch) {
          const [, label, href] = linkMatch;
          const localTarget = resolveRelativeRepoPath(currentPath, href);
          if (localTarget) {
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onNavigateLocal(localTarget)}
                className="font-medium text-blue-600 underline decoration-blue-400/50 underline-offset-2 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
                title={`Открыть локально: ${localTarget}`}
              >
                {label}
              </button>
            );
          }
          if (/^https?:\/\//i.test(href)) {
            return (
              <a
                key={idx}
                href={href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-0.5 font-medium text-blue-600 underline underline-offset-2 hover:text-blue-700 dark:text-blue-400"
              >
                {label}
                <ArrowUpRight className="h-3 w-3" />
              </a>
            );
          }
          return (
            <span key={idx} className="font-mono text-zinc-700 dark:text-zinc-300">
              {label}
            </span>
          );
        }
      }
      if (part.startsWith('**') && part.endsWith('**')) {
        return (
          <strong key={idx} className="font-semibold text-zinc-950 dark:text-zinc-50">
            {part.slice(2, -2)}
          </strong>
        );
      }
      if (part.startsWith('*') && part.endsWith('*')) {
        return (
          <em key={idx} className="italic text-zinc-700 dark:text-zinc-300">
            {part.slice(1, -1)}
          </em>
        );
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <code
            key={idx}
            className="rounded border border-zinc-200/80 bg-zinc-100 px-1.5 py-0.5 font-mono text-[11.5px] text-blue-700 dark:border-zinc-700/60 dark:bg-zinc-800/90 dark:text-blue-300"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  };

  const blocks = useMemo(() => {
    const lines = body.split(/\r?\n/);
    const out: React.ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (line.trim().startsWith('```')) {
        const lang = line.trim().slice(3).trim() || 'text';
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        i += 1;
        out.push(
          <div
            key={`code-${i}`}
            className="my-3 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-950 text-zinc-100 dark:border-zinc-800"
          >
            <div className="border-b border-zinc-800 bg-zinc-900 px-3 py-1 font-mono text-[10px] text-zinc-400">
              {lang}
            </div>
            <pre className="overflow-x-auto p-3 font-mono text-[11.5px] leading-relaxed">
              {codeLines.join('\n')}
            </pre>
          </div>,
        );
        continue;
      }

      if (
        line.trim().startsWith('|') &&
        i + 1 < lines.length &&
        /^\|?[\s:|-]+\|/.test(lines[i + 1].trim())
      ) {
        const parseCells = (row: string) =>
          row
            .trim()
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((cell) => cell.trim());

        const headers = parseCells(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].trim().startsWith('|')) {
          rows.push(parseCells(lines[i]));
          i += 1;
        }
        out.push(
          <div
            key={`table-${i}`}
            className="my-3 overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800"
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-zinc-100/80 text-zinc-700 dark:bg-zinc-900 dark:text-zinc-200">
                <tr>
                  {headers.map((h, hIdx) => (
                    <th key={hIdx} className="border-b border-zinc-200 px-3 py-2 font-semibold dark:border-zinc-800">
                      {renderInline(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200/70 bg-white dark:divide-zinc-800/80 dark:bg-zinc-950/60">
                {rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {headers.map((_, cIdx) => (
                      <td
                        key={cIdx}
                        className="px-3 py-2 align-top text-zinc-700 dark:text-zinc-300"
                      >
                        {renderInline(row[cIdx] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      if (line.startsWith('# ')) {
        out.push(
          <h1 key={`h1-${i}`} className="mt-1 mb-3 text-lg font-bold text-zinc-950 dark:text-zinc-50">
            {renderInline(line.slice(2))}
          </h1>,
        );
        i += 1;
        continue;
      }
      if (line.startsWith('## ')) {
        out.push(
          <h2
            key={`h2-${i}`}
            className="mt-5 mb-2 border-b border-zinc-200/80 pb-1 text-sm font-semibold text-zinc-900 dark:border-zinc-800 dark:text-zinc-100"
          >
            {renderInline(line.slice(3))}
          </h2>,
        );
        i += 1;
        continue;
      }
      if (line.startsWith('### ')) {
        out.push(
          <h3 key={`h3-${i}`} className="mt-3.5 mb-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            {renderInline(line.slice(4))}
          </h3>,
        );
        i += 1;
        continue;
      }
      if (line.trim().startsWith('> ')) {
        out.push(
          <blockquote
            key={`bq-${i}`}
            className="my-2 border-l-2 border-blue-500/60 bg-blue-500/5 px-3 py-1.5 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300"
          >
            {renderInline(line.trim().slice(2))}
          </blockquote>,
        );
        i += 1;
        continue;
      }
      if (/^-\s+\[[ xX]\]\s+/.test(line.trim())) {
        const checked = /^-\s+\[[xX]\]/.test(line.trim());
        const text = line.trim().replace(/^-\s+\[[ xX]\]\s+/, '');
        out.push(
          <div key={`chk-${i}`} className="my-1 flex items-start gap-2 pl-2 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            <span
              className={cn(
                'mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px] font-bold',
                checked
                  ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'border-zinc-300 text-transparent dark:border-zinc-700',
              )}
            >
              ✓
            </span>
            <span>{renderInline(text)}</span>
          </div>,
        );
        i += 1;
        continue;
      }
      if (line.trim().startsWith('- ') || line.trim().startsWith('* ')) {
        out.push(
          <div key={`ul-${i}`} className="my-0.5 flex items-start gap-2 pl-2 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-zinc-400" />
            <span>{renderInline(line.trim().slice(2))}</span>
          </div>,
        );
        i += 1;
        continue;
      }
      if (/^\d+\.\s/.test(line.trim())) {
        const match = line.trim().match(/^(\d+\.)\s(.*)$/);
        out.push(
          <div key={`ol-${i}`} className="my-1 flex items-start gap-2 pl-1 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            <span className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-500">{match?.[1]}</span>
            <span>{renderInline(match?.[2] ?? line)}</span>
          </div>,
        );
        i += 1;
        continue;
      }
      if (line.trim() === '') {
        out.push(<div key={`sp-${i}`} className="h-1.5" />);
        i += 1;
        continue;
      }
      out.push(
        <p key={`p-${i}`} className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
          {renderInline(line)}
        </p>,
      );
      i += 1;
    }

    return out;
  }, [body, currentPath, onNavigateLocal]);

  return (
    <div className="space-y-1">
      {frontmatter && (
        <div className="mb-3 flex flex-wrap gap-2 rounded-lg border border-zinc-200 bg-zinc-100/70 p-2.5 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-900/60">
          {Object.entries(frontmatter).map(([k, v]) => (
            <span key={k} className="rounded bg-white px-2 py-0.5 text-zinc-700 dark:bg-zinc-950 dark:text-zinc-300">
              <span className="text-zinc-400">{k}:</span> {v}
            </span>
          ))}
        </div>
      )}
      {blocks}
    </div>
  );
};

export const IntelligenceDocumentViewerModal: React.FC<IntelligenceDocumentViewerModalProps> = ({
  open,
  onClose,
  activePath,
  onSelectPath,
  catalog,
}) => {
  const [maximized, setMaximized] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [loadedDoc, setLoadedDoc] = useState<LoadedSystemDocument | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !activePath) return;
    const controller = new AbortController();

    const fetchDocument = async () => {
      try {
        setLoading(true);
        setError(null);
        const response = await apiFetch(
          `/api/system-graph/document?path=${encodeURIComponent(activePath)}`,
          { signal: controller.signal },
        );
        const payload = (await response.json()) as {
          ok?: boolean;
          document?: LoadedSystemDocument;
          error?: string;
        };
        if (!response.ok || !payload.ok || !payload.document) {
          throw new Error(payload.error || `Не удалось открыть локальный документ (HTTP ${response.status}).`);
        }
        setLoadedDoc(payload.document);
      } catch (err) {
        if (controller.signal.aborted) return;
        setLoadedDoc(null);
        setError(err instanceof Error ? err.message : 'Ошибка чтения локального документа.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    void fetchDocument();
    return () => controller.abort();
  }, [open, activePath]);

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter((item) =>
      `${item.title} ${item.group} ${item.path} ${item.status}`.toLowerCase().includes(q),
    );
  }, [catalog, searchQuery]);

  const activeCatalogItem = useMemo(
    () => catalog.find((item) => item.path === activePath) ?? null,
    [catalog, activePath],
  );

  const handleCopyPath = () => {
    if (!activePath) return;
    navigator.clipboard?.writeText(activePath);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1600);
  };

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Локальный просмотр документов Intelligence Library"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 sm:p-5 backdrop-blur-[2px]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          'flex flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white text-zinc-900 shadow-2xl dark:border-zinc-800 dark:bg-[#0D0E12] dark:text-zinc-100',
          maximized ? 'h-[96vh] w-[98vw]' : 'h-[86vh] w-full max-w-6xl',
        )}
      >
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 bg-zinc-50 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex min-w-0 items-center gap-2.5">
            <FolderOpen className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold">
                Локальная документация проекта (оффлайн)
              </h2>
              <p className="truncate font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                Чтение напрямую из локального репозитория · документов в каталоге: {catalog.length}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setMaximized((prev) => !prev)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              {maximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              <span>{maximized ? 'Свернуть' : 'Во весь экран'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
              aria-label="Закрыть просмотр документа"
            >
              <X className="h-3.5 w-3.5" />
              <span>Закрыть</span>
            </button>
          </div>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
          <aside className="flex min-h-0 flex-col border-b border-zinc-200 bg-zinc-50/70 md:col-span-4 md:border-b-0 md:border-r dark:border-zinc-800 dark:bg-zinc-950/50">
            <div className="border-b border-zinc-200 p-3 dark:border-zinc-800">
              <label className="relative block">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Поиск по названию или пути…"
                  className="h-8 w-full rounded-lg border border-zinc-200 bg-white pl-8 pr-3 text-xs outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900"
                />
              </label>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2.5 space-y-1">
              {filteredCatalog.map((item) => {
                const selected = item.path === activePath;
                const isJson = item.path.endsWith('.json');
                return (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => onSelectPath(item.path)}
                    className={cn(
                      'w-full rounded-lg border px-2.5 py-2 text-left transition-colors',
                      selected
                        ? 'border-blue-500/50 bg-blue-500/10 text-zinc-950 dark:text-zinc-50'
                        : 'border-transparent hover:border-zinc-200 hover:bg-white dark:hover:border-zinc-800 dark:hover:bg-zinc-900',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium">
                        {isJson ? (
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                        ) : (
                          <FileText className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                        )}
                        <span className="truncate">{item.title}</span>
                      </span>
                      <span
                        className={cn(
                          'shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold',
                          statusBadgeClass(item.status),
                        )}
                      >
                        {item.status}
                      </span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                      {item.path}
                    </div>
                  </button>
                );
              })}
              {filteredCatalog.length === 0 && (
                <p className="px-2 py-6 text-center text-xs text-zinc-500">
                  Локальные документы не найдены.
                </p>
              )}
            </div>
          </aside>

          <div className="flex min-h-0 flex-col md:col-span-8">
            {activePath ? (
              <>
                <div className="border-b border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-[#111217]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <BookOpen className="h-3.5 w-3.5 shrink-0 text-blue-500" />
                        <span className="break-all font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          {activePath}
                        </span>
                        {activeCatalogItem && (
                          <span
                            className={cn(
                              'rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                              statusBadgeClass(activeCatalogItem.status),
                            )}
                          >
                            {activeCatalogItem.status}
                          </span>
                        )}
                      </div>
                      {loadedDoc && (
                        <div className="mt-1 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                          {loadedDoc.title} · {loadedDoc.lineCount} строк ·{' '}
                          {(loadedDoc.sizeBytes / 1024).toFixed(1)} КБ
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {loadedDoc?.format === 'markdown' && (
                        <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
                          <button
                            type="button"
                            onClick={() => setViewMode('rendered')}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                              viewMode === 'rendered'
                                ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400',
                            )}
                          >
                            <Eye className="h-3 w-3" />
                            Документ
                          </button>
                          <button
                            type="button"
                            onClick={() => setViewMode('raw')}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                              viewMode === 'raw'
                                ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400',
                            )}
                          >
                            <Code2 className="h-3 w-3" />
                            Исходник
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={handleCopyPath}
                        className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
                      >
                        {copiedPath ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-500" />
                            <span>Скопировано</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Путь</span>
                          </>
                        )}
                      </button>
                      {activeCatalogItem?.githubUrl && (
                        <a
                          href={activeCatalogItem.githubUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-600 hover:text-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 whitespace-nowrap"
                        >
                          GitHub
                          <ArrowUpRight className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto bg-zinc-50 p-4 dark:bg-[#090A0D]">
                  {loading && (
                    <div className="flex items-center gap-2 py-8 text-xs text-zinc-500">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Чтение локального файла из проекта…</span>
                    </div>
                  )}
                  {error && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{error}</span>
                    </div>
                  )}
                  {!loading && !error && loadedDoc && (
                    loadedDoc.format === 'markdown' && viewMode === 'rendered' ? (
                      <div className="rounded-lg border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
                        <LocalMarkdownRenderer
                          content={loadedDoc.content}
                          currentPath={loadedDoc.path}
                          onNavigateLocal={onSelectPath}
                        />
                      </div>
                    ) : (
                      <pre className="overflow-x-auto rounded-lg border border-zinc-200 bg-white p-4 font-mono text-[11.5px] leading-5 text-zinc-800 whitespace-pre-wrap break-words dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
                        {loadedDoc.content}
                      </pre>
                    )
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-8 text-xs text-zinc-500">
                Выберите документ слева для локального просмотра.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
