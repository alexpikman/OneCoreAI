import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'fs';
import path from 'path';
import type { ServerResponse } from 'http';
import { ensureOneCoreDirs } from './paths';
import { readCurrentLlamaOptimizationConfig, readCurrentSystemConfig } from './settingsManager';
import type { DiagnosticError } from '../src/types/onecore';

export type AgentJournalCategory =
  | 'agent'
  | 'model'
  | 'tool'
  | 'project'
  | 'terminal'
  | 'git'
  | 'subagent'
  | 'api'
  | 'system';

export type AgentJournalStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'info';

export interface AgentOperationContext {
  operationId: string;
  sessionId?: string;
  messageId?: string;
  correlationId?: string;
  parentOperationId?: string;
}

const operationContextStorage = new AsyncLocalStorage<AgentOperationContext>();

export function runWithAgentOperationContext<T>(
  context: AgentOperationContext,
  callback: () => T,
): T {
  return operationContextStorage.run(context, callback);
}

export function getAgentOperationContext(): AgentOperationContext | undefined {
  return operationContextStorage.getStore();
}

export interface AgentTraceMetrics {
  contextPrepMs?: number | null;
  modelTotalMs?: number | null;
  toolsTotalMs?: number | null;
  subagentTotalMs?: number | null;
  modelRounds?: number;
  toolCalls?: number;
  retryCount?: number;
  failedStage?: string | null;
  longestGapMs?: number | null;
}

export interface AgentTraceMetadata {
  stageId: string;
  stageLabel: string;
  actorType: 'runtime' | 'agent' | 'model' | 'tool' | 'verification';
  actorId?: string;
  providerId?: string;
  modelId?: string;
  instructionId?: string;
  instructionVersion?: string;
  inputSummary?: string;
  outputSummary?: string;
  handoffTarget?: string;
  handoffReason?: string;
  toolName?: string;
  operationKind?: 'http' | 'pipeline' | 'agent' | 'subagent' | 'tool' | 'model';
  stepKind?:
    | 'request-received'
    | 'context-system'
    | 'context-project'
    | 'provider-select'
    | 'model-round'
    | 'stream-start'
    | 'tool-call'
    | 'subagent-handoff'
    | 'subagent-return'
    | 'retry'
    | 'error'
    | 'completed'
    | 'http-single'
    | 'http-pipeline';
  singleStep?: boolean;
  round?: number;
  ttftMs?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  tokensPerSecond?: number | null;
  retryCount?: number;
  validationPassed?: boolean;
  validationErrors?: number;
  effectiveConfig?: {
    executionPath?: string;
    temperature?: number | null;
    contextLimit?: number | null;
    maxTokens?: number | null;
    stream?: boolean;
    requestTimeoutMs?: number | null;
    streamIdleTimeoutMs?: number | null;
    fallbackEnabled?: boolean;
    fallbackAttempts?: number;
  };
  httpMethod?: string;
  httpPath?: string;
  statusCode?: number;
  metrics?: AgentTraceMetrics;
}

export interface AgentJournalEvent {
  id: string;
  operationId: string;
  timestamp: string;
  category: AgentJournalCategory;
  level: 'info' | 'warning' | 'error';
  status: AgentJournalStatus;
  title: string;
  summary: string;
  source: string;
  origin?: 'server' | 'client';
  projectId?: string;
  parentOperationId?: string;
  sessionId?: string;
  messageId?: string;
  durationMs?: number;
  details?: Record<string, string | number | boolean | null>;
  trace?: AgentTraceMetadata;
  diagnostic?: DiagnosticError;
  correlationId?: string;
}

const subscribers = new Set<ServerResponse>();
let eventsCache: AgentJournalEvent[] | null = null;
let persistenceRequested = false;
let persistenceWorker: Promise<void> | null = null;
let persistenceError: unknown = null;

const JOURNAL_SECRET_KEY_RE =
  /(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|authorization|credential|private[-_]?key|client[-_]?secret)/i;

export function sanitizeJournalText(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer [REDACTED]')
    .replace(/\bBasic\s+[A-Za-z0-9+/=]{6,}/gi, 'Basic [REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{10,}|oc_live_[A-Za-z0-9._-]{8,}|AIza[0-9A-Za-z_-]{16,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g, '[REDACTED]')
    .replace(
      /((?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|authorization|credential|private[-_]?key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      '$1[REDACTED]',
    );
}

function sanitizeJournalDetails(
  details?: Record<string, string | number | boolean | null>,
): Record<string, string | number | boolean | null> | undefined {
  if (!details) return undefined;
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, val] of Object.entries(details)) {
    if (JOURNAL_SECRET_KEY_RE.test(key)) {
      out[key] = typeof val === 'boolean' ? val : '[REDACTED]';
    } else if (typeof val === 'string') {
      out[key] = sanitizeJournalText(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeTraceMetadata(trace?: AgentTraceMetadata): AgentTraceMetadata | undefined {
  if (!trace) return undefined;
  return {
    ...trace,
    stageLabel: sanitizeJournalText(trace.stageLabel),
    ...(trace.actorId !== undefined ? { actorId: sanitizeJournalText(trace.actorId) } : {}),
    ...(trace.inputSummary !== undefined ? { inputSummary: sanitizeJournalText(trace.inputSummary) } : {}),
    ...(trace.outputSummary !== undefined ? { outputSummary: sanitizeJournalText(trace.outputSummary) } : {}),
    ...(trace.handoffTarget !== undefined ? { handoffTarget: sanitizeJournalText(trace.handoffTarget) } : {}),
    ...(trace.handoffReason !== undefined ? { handoffReason: sanitizeJournalText(trace.handoffReason) } : {}),
    ...(trace.httpPath !== undefined ? { httpPath: sanitizeJournalText(trace.httpPath) } : {}),
  };
}

function getJournalPath(): string {
  return path.join(ensureOneCoreDirs().logsDir, 'agent-journal.json');
}

function readStoredEvents(): AgentJournalEvent[] {
  const journalPath = getJournalPath();
  if (!fs.existsSync(journalPath)) return [];
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(journalPath, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as AgentJournalEvent[]) : [];
  } catch {
    return [];
  }
}

function getEventsCache(): AgentJournalEvent[] {
  if (!eventsCache) eventsCache = readStoredEvents();
  return eventsCache;
}

export function recoverAgentJournal(): void {
  const events = getEventsCache();
  const recoveredAt = Date.now();
  let changed = false;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (event.status !== 'running') continue;
    const startedAt = Date.parse(event.timestamp);
    events[index] = {
      ...event,
      level: 'warning',
      status: 'interrupted',
      summary: 'Сервер перезапустился до завершения операции; повторное выполнение не запускалось.',
      ...(Number.isFinite(startedAt) ? { durationMs: Math.max(0, recoveredAt - startedAt) } : {}),
    };
    changed = true;
  }

  if (changed) persistEventsAsync();
}

let persistDebounceTimer: NodeJS.Timeout | null = null;

function startPersistWorker(): void {
  if (persistDebounceTimer) {
    clearTimeout(persistDebounceTimer);
    persistDebounceTimer = null;
  }
  if (persistenceWorker) return;

  persistenceWorker = (async () => {
    while (persistenceRequested) {
      persistenceRequested = false;

      try {
        const journalPath = getJournalPath();
        const temporaryPath = `${journalPath}.${process.pid}.tmp`;
        const cfg = readCurrentSystemConfig();
        const cachedEvents = getEventsCache();
        const snapshot = JSON.stringify(
          cfg.unlimited.maxJournalEvents ? cachedEvents : cachedEvents.slice(-cfg.maxJournalEvents),
        );
        await fs.promises.writeFile(temporaryPath, snapshot, 'utf-8');
        await fs.promises.rename(temporaryPath, journalPath);
        persistenceError = null;
      } catch (error) {
        persistenceError = error;
        console.error('Failed to persist agent journal:', error);
      }
    }
  })().finally(() => {
    persistenceWorker = null;
    if (persistenceRequested) persistEventsAsync();
  });
}

function persistEventsAsync(): void {
  persistenceRequested = true;
  if (persistenceWorker) return;

  const debounceMs = Math.max(0, readCurrentLlamaOptimizationConfig().journalPersistDebounceMs);
  if (debounceMs === 0) {
    startPersistWorker();
    return;
  }
  if (persistDebounceTimer) return;
  persistDebounceTimer = setTimeout(() => {
    persistDebounceTimer = null;
    if (persistenceRequested) startPersistWorker();
  }, debounceMs);
  persistDebounceTimer.unref?.();
}

export async function flushAgentJournal(): Promise<void> {
  if (persistDebounceTimer) {
    clearTimeout(persistDebounceTimer);
    persistDebounceTimer = null;
  }
  while (persistenceWorker || persistenceRequested) {
    if (!persistenceWorker && persistenceRequested) startPersistWorker();
    if (persistenceWorker) await persistenceWorker;
  }

  if (persistenceError) {
    const error = persistenceError;
    persistenceError = null;
    throw error;
  }
}

function publish(event: AgentJournalEvent): void {
  const payload = `id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`;
  for (const response of subscribers) {
    if (response.destroyed || response.writableEnded) {
      subscribers.delete(response);
      continue;
    }
    try {
      response.write(payload);
    } catch {
      subscribers.delete(response);
    }
  }
}

export function recordAgentEvent(
  event: Omit<AgentJournalEvent, 'id' | 'operationId' | 'timestamp'> & {
    id?: string;
    operationId?: string;
    timestamp?: string;
  },
): AgentJournalEvent {
  const context = operationContextStorage.getStore();
  const generatedId = `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const resolvedOperationId = event.operationId || context?.operationId || event.id || generatedId;
  const resolvedParentOperationId =
    event.parentOperationId !== undefined
      ? event.parentOperationId
      : context?.operationId && resolvedOperationId !== context.operationId
        ? context.operationId
        : context?.parentOperationId;
  const resolvedCorrelationId =
    event.correlationId ?? context?.correlationId ?? context?.operationId ?? resolvedParentOperationId ?? resolvedOperationId;

  const fullEvent: AgentJournalEvent = {
    ...context,
    ...event,
    origin: event.origin === 'client' ? 'client' : 'server',
    id: event.id || generatedId,
    operationId: resolvedOperationId,
    ...(resolvedParentOperationId ? { parentOperationId: resolvedParentOperationId } : {}),
    sessionId: event.sessionId ?? context?.sessionId,
    messageId: event.messageId ?? context?.messageId,
    correlationId: resolvedCorrelationId,
    title: sanitizeJournalText(event.title),
    summary: sanitizeJournalText(event.summary),
    ...(event.details ? { details: sanitizeJournalDetails(event.details) } : {}),
    ...(event.trace ? { trace: sanitizeTraceMetadata(event.trace) } : {}),
    timestamp: event.timestamp || new Date().toISOString(),
  };
  const events = getEventsCache();
  const existingIndex = events.findIndex((item) => item.id === fullEvent.id);
  if (existingIndex >= 0) events[existingIndex] = fullEvent;
  else events.push(fullEvent);
  const cfg = readCurrentSystemConfig();
  if (!cfg.unlimited.maxJournalEvents && events.length > cfg.maxJournalEvents) {
    events.splice(0, events.length - cfg.maxJournalEvents);
  }
  persistEventsAsync();
  publish(fullEvent);
  return fullEvent;
}

export function beginAgentEvent(
  event: Omit<AgentJournalEvent, 'id' | 'operationId' | 'timestamp' | 'status' | 'durationMs'> & {
    id?: string;
    operationId?: string;
  },
): string {
  const operationId = event.operationId || `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const id = event.id || operationId;
  recordAgentEvent({ ...event, id, operationId, status: 'running' });
  return id;
}

export function finishAgentEvent(
  eventOrOperationId: string,
  patch: Pick<AgentJournalEvent, 'status' | 'summary' | 'level'> & {
    durationMs?: number;
    details?: AgentJournalEvent['details'];
    trace?: Partial<AgentTraceMetadata>;
    diagnostic?: DiagnosticError;
  },
): void {
  const current = getEventsCache().find(
    (event) => event.id === eventOrOperationId || event.operationId === eventOrOperationId,
  );
  if (!current) return;
  const { trace: patchTrace, diagnostic: patchDiagnostic, details: patchDetails, ...restPatch } = patch;
  const mergedTrace: AgentTraceMetadata | undefined = patchTrace
    ? current.trace
      ? { ...current.trace, ...patchTrace }
      : (patchTrace as AgentTraceMetadata)
    : current.trace;
  recordAgentEvent({
    ...current,
    ...restPatch,
    details: { ...current.details, ...patchDetails },
    trace: mergedTrace,
    diagnostic: patchDiagnostic ?? current.diagnostic,
    id: current.id,
    operationId: current.operationId,
  });
}

export function readAgentJournal(limit = 500): AgentJournalEvent[] {
  const cfg = readCurrentSystemConfig();
  const cached = getEventsCache();
  const maxAllowed = cfg.unlimited.maxJournalEvents ? Math.max(limit, cached.length, 1) : cfg.maxJournalEvents;
  return [...cached]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, Math.max(1, Math.min(limit, maxAllowed)));
}

export function deleteAgentJournalEventsForProject(projectId: string): void {
  const events = getEventsCache();
  const retainedEvents = events.filter((event) => event.projectId !== projectId);
  if (retainedEvents.length === events.length) return;
  events.splice(0, events.length, ...retainedEvents);
  persistEventsAsync();
}

export function subscribeAgentJournal(response: ServerResponse): () => void {
  subscribers.add(response);
  return () => subscribers.delete(response);
}
