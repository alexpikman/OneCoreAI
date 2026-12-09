import { createHash } from 'node:crypto';
import path from 'node:path';
import type { AgentHandoffFileEntry } from '../../src/types/onecore';
import { readCurrentSystemConfig } from '../settingsManager';

export const MAX_SOURCE_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_SEARCH_FILE_BYTES = 512 * 1024;
export const MAX_EXCERPT_CHARS = 6_000;
export const MAX_TOOL_READ_CHARS = 24_000;
export const MAX_HANDOFF_FILES = 8;
export const MAX_HANDOFF_EXCERPT_CHARS = 16_000;
export const MAX_WORKER_TOTAL_CHARS = 40_000;
const SESSION_FILE_CONTENT_TTL_MS = 60 * 60 * 1000;

export interface FragmentCacheInput {
  taskId: string;
  normalizedPath: string;
  startLine: number;
  endLine: number;
  content: string;
  contentHash?: string;
}

export interface FragmentCacheResult {
  content: string;
  contentHash: string;
  cacheHit: boolean;
}

interface CachedFragment extends FragmentCacheResult {
  identity: string;
  expiresAt: number;
}

export interface SessionFileContentCacheInput {
  sessionId: string;
  scopeId: string;
  normalizedPath: string;
  version: string;
  content: string;
  contentHash: string;
}

export interface SessionFileContentCacheLookup {
  status: 'hit' | 'miss' | 'stale';
  content?: string;
  contentHash?: string;
  sizeBytes?: number;
}

interface CachedSessionFileContent {
  identity: string;
  version: string;
  content: string;
  contentHash: string;
  sizeBytes: number;
  expiresAt: number;
}

export class FragmentDeduplicationCache {
  private readonly entries = new Map<string, CachedFragment>();
  private readonly latestKeys = new Map<string, string>();
  private readonly sessionFileEntries = new Map<string, CachedSessionFileContent>();
  private sessionFileContentBytes = 0;

  constructor(
    private readonly maxEntries = 512,
    private readonly ttlMs = 5 * 60 * 1000,
  ) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error('Лимит кэша фрагментов должен быть положительным целым числом.');
    }
    if (!Number.isFinite(ttlMs) || ttlMs < 1) {
      throw new Error('TTL кэша фрагментов должен быть положительным числом.');
    }
  }

  getFragment(input: FragmentCacheInput): FragmentCacheResult {
    const normalizedPath = path.posix.normalize(input.normalizedPath.replace(/\\/g, '/')).replace(/^\.\//, '');
    const identity = JSON.stringify([input.taskId, normalizedPath, input.startLine, input.endLine]);
    const contentHash = input.contentHash ?? createHash('sha256').update(input.content, 'utf-8').digest('hex');
    const key = JSON.stringify([input.taskId, normalizedPath, input.startLine, input.endLine, contentHash]);
    const now = Date.now();

    this.pruneExpired(now);
    const previousKey = this.latestKeys.get(identity);
    if (previousKey && previousKey !== key) this.entries.delete(previousKey);

    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > now) {
      this.entries.delete(key);
      this.entries.set(key, { ...cached, expiresAt: now + this.ttlMs });
      this.latestKeys.set(identity, key);
      return { content: input.content, contentHash, cacheHit: true };
    }

    this.entries.set(key, {
      identity,
      content: input.content,
      contentHash,
      cacheHit: false,
      expiresAt: now + this.ttlMs,
    });
    this.latestKeys.set(identity, key);

    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest && this.latestKeys.get(oldest.identity) === oldestKey) {
        this.latestKeys.delete(oldest.identity);
      }
    }

    return { content: input.content, contentHash, cacheHit: false };
  }

  getSessionFileContent(input: Pick<SessionFileContentCacheInput, 'sessionId' | 'scopeId' | 'normalizedPath' | 'version'>): SessionFileContentCacheLookup {
    const normalizedPath = input.normalizedPath.replace(/\\/g, '/');
    const identity = JSON.stringify([input.sessionId, input.scopeId, normalizedPath]);
    const now = Date.now();
    this.pruneSessionFileContent(now);
    const cached = this.sessionFileEntries.get(identity);
    if (!cached) return { status: 'miss' };
    if (cached.version !== input.version) {
      this.deleteSessionFileContent(identity);
      return { status: 'stale' };
    }
    this.sessionFileEntries.delete(identity);
    this.sessionFileEntries.set(identity, { ...cached, expiresAt: now + SESSION_FILE_CONTENT_TTL_MS });
    return {
      status: 'hit',
      content: cached.content,
      contentHash: cached.contentHash,
      sizeBytes: cached.sizeBytes,
    };
  }

  setSessionFileContent(input: SessionFileContentCacheInput): void {
    if (!input.sessionId || !input.scopeId || !input.normalizedPath) return;
    const sizeBytes = Buffer.byteLength(input.content, 'utf-8');
    const maxSessionFileEntries = Math.min(this.maxEntries, 128);
    const maxSessionFileContentBytes = 32 * 1024 * 1024;
    if (sizeBytes > 2 * 1024 * 1024 || sizeBytes > maxSessionFileContentBytes) return;
    const normalizedPath = input.normalizedPath.replace(/\\/g, '/');
    const identity = JSON.stringify([input.sessionId, input.scopeId, normalizedPath]);
    this.deleteSessionFileContent(identity);
    this.sessionFileEntries.set(identity, {
      identity,
      version: input.version,
      content: input.content,
      contentHash: input.contentHash,
      sizeBytes,
      expiresAt: Date.now() + SESSION_FILE_CONTENT_TTL_MS,
    });
    this.sessionFileContentBytes += sizeBytes;
    while (
      this.sessionFileEntries.size > maxSessionFileEntries ||
      this.sessionFileContentBytes > maxSessionFileContentBytes
    ) {
      const oldestIdentity = this.sessionFileEntries.keys().next().value;
      if (!oldestIdentity) break;
      this.deleteSessionFileContent(oldestIdentity);
    }
  }

  invalidateSessionFileContent(sessionId: string, scopeId?: string, normalizedPath?: string): number {
    let removed = 0;
    for (const [identity] of this.sessionFileEntries) {
      const [entrySessionId, entryScopeId, entryPath] = JSON.parse(identity) as string[];
      if (entrySessionId !== sessionId) continue;
      if (scopeId && entryScopeId !== scopeId) continue;
      if (normalizedPath && entryPath !== normalizedPath.replace(/\\/g, '/')) continue;
      this.deleteSessionFileContent(identity);
      removed += 1;
    }
    return removed;
  }

  private deleteSessionFileContent(identity: string): void {
    const cached = this.sessionFileEntries.get(identity);
    if (!cached) return;
    this.sessionFileEntries.delete(identity);
    this.sessionFileContentBytes = Math.max(0, this.sessionFileContentBytes - cached.sizeBytes);
  }

  private pruneSessionFileContent(now: number): void {
    for (const [identity, entry] of this.sessionFileEntries) {
      if (entry.expiresAt <= now) this.deleteSessionFileContent(identity);
    }
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
        if (this.latestKeys.get(entry.identity) === key) this.latestKeys.delete(entry.identity);
      }
    }
  }
}

export const workerFragmentDeduplicationCache = new FragmentDeduplicationCache();

export function extractLineFragment(
  content: string,
  requestedStartLine?: number,
  requestedEndLine?: number,
): { content: string; startLine: number; endLine: number } {
  const lineStarts = [0];
  const lineEnds: number[] = [];
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === '\r' || content[index] === '\n') {
      lineEnds.push(index);
      if (content[index] === '\r' && content[index + 1] === '\n') index += 1;
      lineStarts.push(index + 1);
    }
  }
  lineEnds.push(content.length);
  if ((content.endsWith('\n') || content.endsWith('\r')) && lineStarts.length > 1) {
    lineStarts.pop();
    lineEnds.pop();
  }
  const startLine = requestedStartLine ?? 1;
  const endLine = requestedEndLine ?? lineStarts.length;
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine) {
    throw new Error('Диапазон строк файла должен быть положительным и иметь endLine не меньше startLine.');
  }
  if (startLine > lineStarts.length || endLine > lineStarts.length) {
    throw new Error('Диапазон строк ' + startLine + '-' + endLine + ' выходит за границы файла (' + lineStarts.length + ' строк).');
  }
  return { content: content.slice(lineStarts[startLine - 1], lineEnds[endLine - 1]), startLine, endLine };
}

export interface ProvisionedWorkerContext {
  workerId: string;
  taskId: string;
  context: string;
  files: AgentHandoffFileEntry[];
  providedFiles: string[];
  omittedFiles: Array<{ path: string; reason: string }>;
  initialChars: number;
  maxTotalChars: number;
}

export function buildProvisionedWorkerContext(input: {
  workerId: string;
  taskId?: string;
  files: AgentHandoffFileEntry[];
}): ProvisionedWorkerContext {
  const sysCfg = readCurrentSystemConfig();
  const maxHandoffFiles = sysCfg.unlimited.workerMaxHandoffFiles
    ? Number.POSITIVE_INFINITY
    : sysCfg.workerMaxHandoffFiles;
  const maxHandoffExcerptChars = sysCfg.unlimited.workerMaxHandoffExcerptChars
    ? Number.POSITIVE_INFINITY
    : sysCfg.workerMaxHandoffExcerptChars;
  const maxSingleExcerptChars = sysCfg.unlimited.workerMaxHandoffExcerptChars
    ? Number.POSITIVE_INFINITY
    : sysCfg.workerMaxHandoffExcerptChars === MAX_HANDOFF_EXCERPT_CHARS
      ? MAX_EXCERPT_CHARS
      : Math.max(MAX_EXCERPT_CHARS, sysCfg.workerMaxHandoffExcerptChars);
  const maxWorkerTotalChars = sysCfg.unlimited.workerMaxTotalChars
    ? Number.POSITIVE_INFINITY
    : sysCfg.workerMaxTotalChars;

  const files: AgentHandoffFileEntry[] = [];
  const providedFiles: string[] = [];
  const omittedFiles: Array<{ path: string; reason: string }> = [];
  let remainingChars = maxHandoffExcerptChars;
  let initialChars = 0;

  const includedFiles = Number.isFinite(maxHandoffFiles) ? input.files.slice(0, maxHandoffFiles) : input.files;
  for (const file of includedFiles) {
    const excerpts: NonNullable<AgentHandoffFileEntry['excerpts']> = [];
    let remainingFileChars = maxSingleExcerptChars;
    for (const sourceExcerpt of file.excerpts ?? []) {
      if (remainingChars <= 0 || remainingFileChars <= 0) {
        omittedFiles.push({
          path: file.path,
          reason: `Исчерпан лимит фрагментов: ${Number.isFinite(maxSingleExcerptChars) ? maxSingleExcerptChars.toLocaleString('ru-RU') : '∞'} символов на файл и ${Number.isFinite(maxHandoffExcerptChars) ? maxHandoffExcerptChars.toLocaleString('ru-RU') : '∞'} символов на handoff.`,
        });
        break;
      }
      const sliceLimit = Math.min(remainingFileChars, remainingChars);
      const excerpt = Number.isFinite(sliceLimit) ? sourceExcerpt.content.slice(0, sliceLimit) : sourceExcerpt.content;
      if (excerpt.length > 0) {
        excerpts.push({ ...sourceExcerpt, content: excerpt });
        if (Number.isFinite(remainingChars)) remainingChars -= excerpt.length;
        if (Number.isFinite(remainingFileChars)) remainingFileChars -= excerpt.length;
        initialChars += excerpt.length;
      }
      if (excerpt.length < sourceExcerpt.content.length) {
        omittedFiles.push({ path: file.path, reason: 'Фрагмент усечён лимитом handoff.' });
      }
    }
    files.push({ ...file, ...(excerpts.length > 0 ? { excerpts } : {}) });
    if (excerpts.length > 0) providedFiles.push(file.path);
    else {
      omittedFiles.push({ path: file.path, reason: 'В handoff отсутствует содержимое файла; требуется самостоятельное чтение Worker.' });
    }
  }

  if (Number.isFinite(maxHandoffFiles)) {
    for (const file of input.files.slice(maxHandoffFiles)) {
      omittedFiles.push({ path: file.path, reason: `Превышен лимит handoff: максимум ${maxHandoffFiles} файлов.` });
    }
  }

  const context = [
    '## Evidence Registry Worker',
    `Worker ID: ${input.workerId}`,
    'Предоставленные фрагменты перечислены в Handoff (JSON). Они не являются подтверждением самостоятельного чтения Worker и не добавляются в filesInspected.',
    `Начальный контекст: ${initialChars} символов. Общий бюджет: ${Number.isFinite(maxWorkerTotalChars) ? `${maxWorkerTotalChars} символов` : 'без ограничений'}.`,
    omittedFiles.length > 0
      ? `## Файлы и фрагменты, не включённые полностью\n${omittedFiles.map((file) => `- ${file.path}: ${file.reason}`).join('\n')}`
      : '',
  ].filter(Boolean).join('\n\n');

  return {
    workerId: input.workerId,
    taskId: input.taskId ?? input.workerId,
    context,
    files,
    providedFiles,
    omittedFiles,
    initialChars,
    maxTotalChars: maxWorkerTotalChars,
  };
}
