import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getOneCoreHome } from './paths';

export type HubTaskStatus =
  | 'queued'
  | 'running'
  | 'waiting-core'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface HubTask {
  operationId: string;
  sessionId?: string;
  messageId?: string;
  parentOperationId?: string;
  status: HubTaskStatus;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  workerId?: string;
  leaseExpiresAt?: string;
  checkpointVersion: number;
  checkpoint?: unknown;
  result?: unknown;
  error?: string;
  cancelRequestedAt?: string;
}

export interface HubEvent {
  sequence: number;
  operationId: string;
  type: string;
  timestamp: string;
  payload?: unknown;
}

export interface HubRuntimeOptions {
  directory?: string;
  leaseDurationMs?: number;
  maxEventsPerTask?: number;
  maxTasks?: number;
}

const TERMINAL_STATUSES = new Set<HubTaskStatus>(['completed', 'failed', 'cancelled', 'interrupted']);

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validateTaskId(value: string): string {
  const id = value.trim();
  if (!id || id.length > 200 || id.includes('/') || id.includes('\\') || id.includes('\0')) {
    throw new Error('Некорректный operationId HUB.');
  }
  return id;
}

function atomicWrite(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(value), 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(tempPath, filePath);
    if (process.platform !== 'win32') {
      const directoryDescriptor = fs.openSync(path.dirname(filePath), 'r');
      try {
        fs.fsyncSync(directoryDescriptor);
      } finally {
        fs.closeSync(directoryDescriptor);
      }
    }
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(tempPath); } catch { /* best-effort cleanup */ }
    throw error;
  }
}

function isSafeAgentResumeCheckpoint(value: unknown): boolean {
  if (!isObject(value)
    || value.kind !== 'onecore-agent-resume'
    || value.version !== 1
    || value.phase !== 'model-ready'
    || value.safeToResume !== true
    || typeof value.requestFingerprint !== 'string'
    || !Number.isInteger(value.nextRound)
    || (value.nextRound as number) < 0
    || !Array.isArray(value.messages)
    || !isObject(value.state)
    || !Array.isArray(value.toolJournal)) return false;

  const state = value.state;
  const stateArrays = [
    'readFiles', 'openedFiles', 'searchedFiles', 'writtenFiles', 'fileWriteFailures',
    'unresolvedWriteFailures', 'pendingConfirmations', 'createdSubagents', 'subagentsPool', 'seenReadCalls',
  ];
  if (stateArrays.some((key) => !Array.isArray(state[key]))
    || !Number.isFinite(state.totalToolCalls)
    || !Number.isFinite(state.roundsExecuted)
    || !Number.isFinite(state.retryCount)
    || !Number.isFinite(state.totalModelDurationMs)
    || !Number.isFinite(state.toolsTotalMs)
    || !Number.isFinite(state.subagentTotalMs)
    || !Number.isFinite(state.totalPromptTokens)
    || !Number.isFinite(state.totalCompletionTokens)) return false;

  const expectedToolCalls = new Set<string>();
  const expectedToolNames = new Map<string, string>();
  const completedToolMessages = new Map<string, string>();
  for (const message of value.messages as unknown[]) {
    if (!isObject(message)
      || !['system', 'user', 'assistant', 'tool'].includes(String(message.role))
      || (message.content !== null && typeof message.content !== 'string')) return false;
    if (message.role === 'tool') {
      if (typeof message.content !== 'string' || typeof message.tool_call_id !== 'string' || completedToolMessages.has(message.tool_call_id)) return false;
      completedToolMessages.set(message.tool_call_id, typeof message.content === 'string' ? message.content : '');
    }
    if (message.tool_calls !== undefined) {
      if (message.role !== 'assistant' || !Array.isArray(message.tool_calls)) return false;
      for (const call of message.tool_calls) {
        if (!isObject(call)
          || typeof call.id !== 'string'
          || expectedToolCalls.has(call.id)
          || !isObject(call.function)
          || typeof call.function.name !== 'string'
          || typeof call.function.arguments !== 'string') return false;
        expectedToolCalls.add(call.id);
        expectedToolNames.set(call.id, call.function.name);
      }
    }
  }

  if (expectedToolCalls.size !== completedToolMessages.size
    || [...expectedToolCalls].some((id) => !completedToolMessages.has(id))) return false;

  const journal = value.toolJournal as unknown[];
  if (journal.length !== expectedToolCalls.size) return false;
  const journalIds = new Set<string>();
  return journal.every((entry) => {
    if (!isObject(entry)
      || typeof entry.toolCallId !== 'string'
      || !expectedToolCalls.has(entry.toolCallId)
      || journalIds.has(entry.toolCallId)
      || typeof entry.toolName !== 'string'
      || expectedToolNames.get(entry.toolCallId) !== entry.toolName
      || entry.status !== 'completed'
      || typeof entry.startedAt !== 'string'
      || !Number.isFinite(Date.parse(entry.startedAt))
      || typeof entry.completedAt !== 'string'
      || !Number.isFinite(Date.parse(entry.completedAt))
      || typeof entry.result !== 'string') return false;
    journalIds.add(entry.toolCallId);
    return true;
  });
}

function isHubTask(value: unknown): value is HubTask {
  if (!isObject(value)) return false;
  const statuses: HubTaskStatus[] = [
    'queued', 'running', 'waiting-core', 'completed', 'failed', 'cancelled', 'interrupted',
  ];
  return typeof value.operationId === 'string'
    && statuses.includes(value.status as HubTaskStatus)
    && typeof value.createdAt === 'string'
    && typeof value.updatedAt === 'string'
    && Number.isInteger(value.checkpointVersion)
    && (value.sessionId === undefined || typeof value.sessionId === 'string')
    && (value.messageId === undefined || typeof value.messageId === 'string')
    && (value.parentOperationId === undefined || typeof value.parentOperationId === 'string');
}

let sharedHubRuntime: ReturnType<typeof createHubRuntime> | undefined;

export function getHubRuntime(): ReturnType<typeof createHubRuntime> {
  if (!sharedHubRuntime) sharedHubRuntime = createHubRuntime();
  return sharedHubRuntime;
}

export function initializeHubRuntime(): { recovered: number; waitingForCore: number } {
  return getHubRuntime().initialize();
}

export function createHubRuntime(options: HubRuntimeOptions = {}) {
  const directory = path.resolve(options.directory || path.join(getOneCoreHome(), 'HUB'));
  const tasksDirectory = path.join(directory, 'tasks');
  const eventsDirectory = path.join(directory, 'events');
  const leaseDurationMs = Math.max(5_000, options.leaseDurationMs ?? 30_000);
  const maxEventsPerTask = Math.max(100, options.maxEventsPerTask ?? 10_000);
  const maxTasks = Math.max(100, options.maxTasks ?? 5_000);
  const inFlight = new Set<string>();
  const lastSequenceByOperation = new Map<string, number>();

  const taskPath = (operationId: string) =>
    path.join(tasksDirectory, `${crypto.createHash('sha256').update(operationId).digest('hex')}.json`);
  const eventPath = (operationId: string) =>
    path.join(eventsDirectory, `${crypto.createHash('sha256').update(operationId).digest('hex')}.jsonl`);

  function readTask(operationId: string): HubTask | undefined {
    const filePath = taskPath(operationId);
    if (!fs.existsSync(filePath)) return undefined;
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!isHubTask(parsed) || parsed.operationId !== operationId) {
      throw new Error(`Повреждена запись HUB для операции "${operationId}".`);
    }
    return parsed;
  }

  function writeTask(task: HubTask): HubTask {
    atomicWrite(taskPath(task.operationId), task);
    return { ...task };
  }

  function pruneTasks(): void {
    const records = fs.readdirSync(tasksDirectory)
      .filter((name) => /^[a-f0-9]{64}\.json$/i.test(name))
      .map((name) => ({
        fileName: name,
        task: JSON.parse(fs.readFileSync(path.join(tasksDirectory, name), 'utf8')) as HubTask,
      }));
    if (records.length <= maxTasks) return;
    const removable = records
      .filter((entry) => TERMINAL_STATUSES.has(entry.task.status))
      .sort((left, right) => left.task.updatedAt.localeCompare(right.task.updatedAt));
    while (records.length > maxTasks && removable.length > 0) {
      const entry = removable.shift()!;
      fs.unlinkSync(path.join(tasksDirectory, entry.fileName));
      try { fs.unlinkSync(eventPath(entry.task.operationId)); } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      }
      lastSequenceByOperation.delete(entry.task.operationId);
      inFlight.delete(entry.task.operationId);
      records.pop();
    }
  }

  function readEvents(operationId: string, afterSequence = 0): HubEvent[] {
    const filePath = eventPath(operationId);
    if (!fs.existsSync(filePath)) return [];
    return fs.readFileSync(filePath, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as HubEvent)
      .filter((event) => Number.isInteger(event.sequence) && event.sequence > afterSequence);
  }

  function appendEvent(operationId: string, type: string, payload?: unknown): HubEvent {
    let lastSequence = lastSequenceByOperation.get(operationId);
    if (lastSequence === undefined) {
      lastSequence = readEvents(operationId).at(-1)?.sequence ?? 0;
    }
    const event: HubEvent = {
      sequence: lastSequence + 1,
      operationId,
      type,
      timestamp: new Date().toISOString(),
      ...(payload === undefined ? {} : { payload }),
    };
    fs.mkdirSync(eventsDirectory, { recursive: true });
    const descriptor = fs.openSync(eventPath(operationId), 'a', 0o600);
    try {
      fs.writeSync(descriptor, `${JSON.stringify(event)}\n`, undefined, 'utf8');
      if (type !== 'content-delta' || event.sequence % 16 === 0) fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    lastSequenceByOperation.set(operationId, event.sequence);
    if (event.sequence > maxEventsPerTask) {
      const retained = readEvents(operationId, event.sequence - maxEventsPerTask);
      atomicWrite(eventPath(operationId), retained.map((item) => JSON.stringify(item)).join('\n') + '\n');
    }
    return event;
  }

  function transition(
    operationId: string,
    status: HubTaskStatus,
    patch: Partial<HubTask> = {},
  ): HubTask {
    const current = readTask(operationId);
    if (!current) throw new Error(`Операция "${operationId}" не найдена в HUB.`);
    if (TERMINAL_STATUSES.has(current.status)) {
      if (current.status === status) return current;
      throw new Error(`Нельзя изменить терминальный статус HUB: ${current.status}.`);
    }
    const now = new Date().toISOString();
    const next: HubTask = {
      ...current,
      ...patch,
      status,
      updatedAt: now,
      ...(TERMINAL_STATUSES.has(status) ? { finishedAt: now, leaseExpiresAt: undefined, workerId: undefined } : {}),
    };
    writeTask(next);
    appendEvent(operationId, 'status', { status });
    return next;
  }

  function initialize(): { recovered: number; waitingForCore: number } {
    fs.mkdirSync(tasksDirectory, { recursive: true });
    fs.mkdirSync(eventsDirectory, { recursive: true });
    let recovered = 0;
    let waitingForCore = 0;
    for (const fileName of fs.readdirSync(tasksDirectory).filter((name) => /^[a-f0-9]{64}\.json$/i.test(name))) {
      const parsed: unknown = JSON.parse(fs.readFileSync(path.join(tasksDirectory, fileName), 'utf8'));
      if (!isHubTask(parsed)) throw new Error(`Некорректная запись HUB: ${fileName}`);
      if (parsed.status === 'running') {
        const resumable = isSafeAgentResumeCheckpoint(parsed.checkpoint);
        const updated = transition(parsed.operationId, resumable ? 'waiting-core' : 'interrupted', {
          workerId: undefined,
          leaseExpiresAt: undefined,
          error: resumable
            ? 'HUB восстановил подтверждённый checkpoint; задача ожидает продолжения Core.'
            : 'Core перезапустился без подтверждённого безопасного checkpoint; автоматическое повторное выполнение запрещено.',
        });
        if (updated.status === 'waiting-core') waitingForCore += 1;
        recovered += 1;
      } else if (parsed.status === 'waiting-core' && !isSafeAgentResumeCheckpoint(parsed.checkpoint)) {
        transition(parsed.operationId, 'interrupted', {
          workerId: undefined,
          leaseExpiresAt: undefined,
          error: 'Старая задача waiting-core не содержит подтверждённого безопасного checkpoint; автоматическое повторное выполнение запрещено.',
        });
        recovered += 1;
      }
    }
    return { recovered, waitingForCore };
  }

  function submit(input: {
    operationId: string;
    sessionId?: string;
    messageId?: string;
    parentOperationId?: string;
    checkpoint?: unknown;
  }): HubTask {
    const operationId = validateTaskId(input.operationId);
    const existing = readTask(operationId);
    if (existing) return existing;
    const now = new Date().toISOString();
    const task: HubTask = {
      operationId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.messageId ? { messageId: input.messageId } : {}),
      ...(input.parentOperationId ? { parentOperationId: input.parentOperationId } : {}),
      status: 'queued',
      createdAt: now,
      updatedAt: now,
      checkpointVersion: 0,
      ...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint, checkpointVersion: 1 }),
    };
    writeTask(task);
    appendEvent(operationId, 'submitted');
    pruneTasks();
    return task;
  }

  function claim(operationId: string, workerId: string): HubTask | undefined {
    const id = workerId.trim();
    if (!id || id.length > 200) throw new Error('Некорректный идентификатор HUB worker.');
    const current = readTask(operationId);
    if (!current || (current.status !== 'queued' && current.status !== 'waiting-core')) return undefined;
    if (current.status === 'waiting-core' && !isSafeAgentResumeCheckpoint(current.checkpoint)) return undefined;
    if (inFlight.has(operationId)) return undefined;
    inFlight.add(operationId);
    try {
      const now = new Date();
      const claimed = transition(operationId, 'running', {
        workerId: id,
        startedAt: current.startedAt || now.toISOString(),
        leaseExpiresAt: new Date(now.getTime() + leaseDurationMs).toISOString(),
        error: undefined,
      });
      appendEvent(operationId, 'claimed', { workerId: id });
      return claimed;
    } catch (error) {
      inFlight.delete(operationId);
      throw error;
    }
  }

  function claimNext(workerId: string): HubTask | undefined {
    if (!fs.existsSync(tasksDirectory)) return undefined;
    const candidates = fs.readdirSync(tasksDirectory)
      .filter((name) => /^[a-f0-9]{64}\.json$/i.test(name))
      .map((name) => JSON.parse(fs.readFileSync(path.join(tasksDirectory, name), 'utf8')) as HubTask)
      .filter((task) => task.status === 'queued' || task.status === 'waiting-core')
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    for (const candidate of candidates) {
      const claimed = claim(candidate.operationId, workerId);
      if (claimed) return claimed;
    }
    return undefined;
  }

  function heartbeat(operationId: string, workerId: string): HubTask {
    const current = readTask(operationId);
    if (!current || current.status !== 'running' || current.workerId !== workerId) {
      throw new Error('HUB lease не принадлежит указанному worker.');
    }
    const next = writeTask({
      ...current,
      updatedAt: new Date().toISOString(),
      leaseExpiresAt: new Date(Date.now() + leaseDurationMs).toISOString(),
    });
    appendEvent(operationId, 'heartbeat', { workerId });
    return next;
  }

  function recoverExpiredLeases(): number {
    const now = Date.now();
    let recovered = 0;
    for (const task of list(maxTasks)) {
      if (task.status !== 'running' || !task.leaseExpiresAt || Date.parse(task.leaseExpiresAt) > now) continue;
      const resumable = isSafeAgentResumeCheckpoint(task.checkpoint);
      transition(task.operationId, resumable ? 'waiting-core' : 'interrupted', {
        workerId: undefined,
        leaseExpiresAt: undefined,
        error: resumable
          ? 'Истёк lease исполнителя; подтверждённый checkpoint ожидает продолжения Core.'
          : 'Истёк lease исполнителя без подтверждённого безопасного checkpoint; повторное выполнение запрещено.',
      });
      inFlight.delete(task.operationId);
      recovered += 1;
    }
    return recovered;
  }

  function checkpoint(operationId: string, workerId: string, value: unknown): HubTask {
    const current = readTask(operationId);
    if (!current || current.status !== 'running' || current.workerId !== workerId) {
      throw new Error('Нельзя сохранить checkpoint без действующего HUB lease.');
    }
    const next = writeTask({
      ...current,
      checkpoint: value,
      checkpointVersion: current.checkpointVersion + 1,
      updatedAt: new Date().toISOString(),
      leaseExpiresAt: new Date(Date.now() + leaseDurationMs).toISOString(),
    });
    appendEvent(operationId, 'checkpoint', { version: next.checkpointVersion });
    return next;
  }

  function complete(operationId: string, workerId: string, result?: unknown): HubTask {
    const current = readTask(operationId);
    if (!current || current.status !== 'running' || current.workerId !== workerId) {
      throw new Error('Нельзя завершить задачу без действующего HUB lease.');
    }
    inFlight.delete(operationId);
    return transition(operationId, 'completed', { result, error: undefined });
  }

  function fail(operationId: string, workerId: string, error: string): HubTask {
    const current = readTask(operationId);
    if (!current || current.status !== 'running' || current.workerId !== workerId) {
      throw new Error('Нельзя завершить задачу ошибкой без действующего HUB lease.');
    }
    inFlight.delete(operationId);
    return transition(operationId, 'failed', { error: error.slice(0, 2000) });
  }

  function cancel(operationId: string): HubTask {
    const current = readTask(operationId);
    if (!current) throw new Error(`Операция "${operationId}" не найдена в HUB.`);
    if (TERMINAL_STATUSES.has(current.status)) return current;
    inFlight.delete(operationId);
    return transition(operationId, 'cancelled', { cancelRequestedAt: new Date().toISOString() });
  }

  function get(operationId: string): HubTask | undefined {
    const task = readTask(operationId);
    return task ? { ...task } : undefined;
  }

  function list(limit = 500): HubTask[] {
    if (!fs.existsSync(tasksDirectory)) return [];
    return fs.readdirSync(tasksDirectory)
      .filter((name) => /^[a-f0-9]{64}\.json$/i.test(name))
      .map((name) => JSON.parse(fs.readFileSync(path.join(tasksDirectory, name), 'utf8')) as HubTask)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, Math.max(0, limit));
  }

  return {
    directory,
    initialize,
    submit,
    claimNext,
    claim,
    heartbeat,
    recoverExpiredLeases,
    checkpoint,
    appendEvent,
    readEvents,
    complete,
    fail,
    cancel,
    get,
    list,
  };
}
