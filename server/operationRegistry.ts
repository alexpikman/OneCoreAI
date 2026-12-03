import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getOperationRegistryPath } from './paths';

export type OperationLifecycleStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface OperationRecord {
  id: string;
  parentOperationId?: string;
  sessionId?: string;
  messageId?: string;
  method: string;
  path: string;
  status: OperationLifecycleStatus;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  cancelRequestedAt?: string;
  cancellationReason?: string;
  interruptionReason?: string;
}

type NewOperation = Omit<
  OperationRecord,
  | 'status'
  | 'startedAt'
  | 'finishedAt'
  | 'durationMs'
  | 'cancelRequestedAt'
  | 'cancellationReason'
  | 'interruptionReason'
>;

const MAX_OPERATION_RECORDS = 5000;
const operations = new Map<string, OperationRecord>();
const controllers = new Map<string, AbortController>();
const childOperations = new Map<string, Set<string>>();
const parentOperations = new Map<string, string>();
let registryFilePath: string | undefined;

function isRecord(value: unknown): value is OperationRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const validStatuses: OperationLifecycleStatus[] = ['running', 'completed', 'failed', 'cancelled', 'interrupted'];
  const optionalStrings = [
    'parentOperationId',
    'sessionId',
    'messageId',
    'finishedAt',
    'cancelRequestedAt',
    'cancellationReason',
    'interruptionReason',
  ];

  return (
    typeof record.id === 'string' &&
    typeof record.method === 'string' &&
    typeof record.path === 'string' &&
    validStatuses.includes(record.status as OperationLifecycleStatus) &&
    typeof record.startedAt === 'string' &&
    Number.isFinite(Date.parse(record.startedAt)) &&
    optionalStrings.every((key) => record[key] === undefined || typeof record[key] === 'string') &&
    (record.durationMs === undefined ||
      (typeof record.durationMs === 'number' && Number.isFinite(record.durationMs)))
  );
}

function operationFilePath(operationId: string): string {
  if (!registryFilePath) throw new Error('Operation registry has not been initialized.');
  const fileName = `${crypto.createHash('sha256').update(operationId).digest('hex')}.json`;
  return path.join(registryFilePath, fileName);
}

function persistOperation(operation: OperationRecord): void {
  if (!registryFilePath) throw new Error('Operation registry has not been initialized.');
  fs.mkdirSync(registryFilePath, { recursive: true });
  const destinationPath = operationFilePath(operation.id);
  const tempPath = `${destinationPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let descriptor: number | undefined;

  try {
    descriptor = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(descriptor, JSON.stringify(operation), 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(tempPath, destinationPath);
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try {
      fs.unlinkSync(tempPath);
    } catch (cleanupError) {
      if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) {
        console.error('Failed to remove temporary operation registry file:', cleanupError);
      }
    }
    throw error;
  }
}

function persistTransition(operationId: string): void {
  const operation = operations.get(operationId);
  if (!operation) throw new Error(`Operation "${operationId}" is missing from the registry.`);
  try {
    persistOperation(operation);
  } catch (error) {
    console.error('Failed to persist operation registry:', error);
    throw error;
  }
}

function ensureInitialized(): void {
  if (!registryFilePath) initializeOperationRegistry();
}

export function initializeOperationRegistry(filePath = getOperationRegistryPath()): void {
  for (const controller of controllers.values()) {
    if (!controller.signal.aborted) {
      controller.abort(new Error('Operation registry is being reinitialized.'));
    }
  }

  registryFilePath = filePath;
  operations.clear();
  controllers.clear();
  childOperations.clear();
  parentOperations.clear();

  fs.mkdirSync(registryFilePath, { recursive: true });
  let fileNames: string[];
  try {
    fileNames = fs.readdirSync(registryFilePath);
  } catch (error) {
    throw error;
  }

  const persistedRecords: OperationRecord[] = [];
  for (const fileName of fileNames.filter((name) => /^[a-f0-9]{64}\.json$/i.test(name))) {
    const recordPath = path.join(registryFilePath, fileName);
    const parsed: unknown = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
    if (!isRecord(parsed) || operationFilePath(parsed.id) !== recordPath) {
      throw new Error(`Operation registry record at ${recordPath} has an invalid format.`);
    }
    persistedRecords.push(parsed);
  }

  persistedRecords.sort((left, right) => left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id));
  const boundedRecords = persistedRecords.slice(-MAX_OPERATION_RECORDS);
  for (const operation of boundedRecords) {
    if (operation.status === 'running') {
      const finishedAt = new Date().toISOString();
      const recovered: OperationRecord = {
        ...operation,
        status: 'interrupted',
        finishedAt,
        durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(operation.startedAt)),
        interruptionReason: 'Сервер перезапустился до завершения операции; повторное выполнение не запускалось.',
      };
      operations.set(operation.id, recovered);
      persistTransition(operation.id);
    } else {
      operations.set(operation.id, operation);
    }
  }

  for (const discarded of persistedRecords.slice(0, persistedRecords.length - boundedRecords.length)) {
    fs.unlinkSync(operationFilePath(discarded.id));
  }
}

export function startOperation(operation: NewOperation): AbortSignal {
  ensureInitialized();
  if (operations.has(operation.id)) {
    throw new Error(`Operation ID "${operation.id}" is already registered.`);
  }

  const controller = new AbortController();
  controllers.set(operation.id, controller);
  operations.set(operation.id, {
    ...operation,
    status: 'running',
    startedAt: new Date().toISOString(),
  });

  if (operation.parentOperationId) {
    const siblings = childOperations.get(operation.parentOperationId) ?? new Set<string>();
    siblings.add(operation.id);
    childOperations.set(operation.parentOperationId, siblings);
    parentOperations.set(operation.id, operation.parentOperationId);

    const parentController = controllers.get(operation.parentOperationId);
    if (parentController?.signal.aborted) {
      controller.abort(parentController.signal.reason);
    } else if (parentController) {
      parentController.signal.addEventListener(
        'abort',
        () => controller.abort(parentController.signal.reason),
        { once: true },
      );
    }
  }

  try {
    persistTransition(operation.id);
  } catch (error) {
    operations.delete(operation.id);
    controllers.delete(operation.id);
    parentOperations.delete(operation.id);
    if (operation.parentOperationId) {
      const siblings = childOperations.get(operation.parentOperationId);
      siblings?.delete(operation.id);
      if (siblings?.size === 0) childOperations.delete(operation.parentOperationId);
    }
    throw error;
  }

  while (operations.size > MAX_OPERATION_RECORDS) {
    const oldestId = operations.keys().next().value;
    if (!oldestId) break;
    try {
      fs.unlinkSync(operationFilePath(oldestId));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.error(`Failed to prune operation "${oldestId}" from the registry:`, error);
      }
    }
    operations.delete(oldestId);
    controllers.delete(oldestId);
    const parentId = parentOperations.get(oldestId);
    if (parentId) childOperations.get(parentId)?.delete(oldestId);
    parentOperations.delete(oldestId);
    childOperations.delete(oldestId);
  }

  return controller.signal;
}

export function getOperationSignal(operationId: string): AbortSignal | undefined {
  ensureInitialized();
  return controllers.get(operationId)?.signal;
}

export function cancelOperation(operationId: string, reason = 'Операция отменена пользователем.'): boolean {
  ensureInitialized();
  const current = operations.get(operationId);
  const controller = controllers.get(operationId);
  if (!current || current.status !== 'running' || !controller) return false;

  const cancellationReason = reason.slice(0, 240);
  if (!current.cancelRequestedAt) {
    operations.set(operationId, {
      ...current,
      cancelRequestedAt: new Date().toISOString(),
      cancellationReason,
    });
    try {
      persistTransition(operationId);
    } catch (error) {
      operations.set(operationId, current);
      throw error;
    }
  }
  if (!controller.signal.aborted) {
    controller.abort(new Error(cancellationReason));
  }

  for (const childId of childOperations.get(operationId) ?? []) {
    cancelOperation(childId, reason);
  }
  return true;
}

export function finishOperation(
  operationId: string,
  status: Exclude<OperationLifecycleStatus, 'running' | 'interrupted'>,
): void {
  ensureInitialized();
  const current = operations.get(operationId);
  if (!current || current.status !== 'running') return;

  if (status === 'cancelled') {
    cancelOperation(operationId, current.cancellationReason || 'Операция отменена.');
  }

  const controller = controllers.get(operationId);
  const finalStatus = controller?.signal.aborted ? 'cancelled' : status;
  const finishedAt = new Date().toISOString();
  operations.set(operationId, {
    ...current,
    ...(operations.get(operationId)?.cancelRequestedAt
      ? {
          cancelRequestedAt: operations.get(operationId)?.cancelRequestedAt,
          cancellationReason: operations.get(operationId)?.cancellationReason,
        }
      : {}),
    status: finalStatus,
    finishedAt,
    durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(current.startedAt)),
  });

  const finalOperation = operations.get(operationId);
  controllers.delete(operationId);
  const parentId = parentOperations.get(operationId);
  if (parentId) childOperations.get(parentId)?.delete(operationId);
  parentOperations.delete(operationId);
  childOperations.delete(operationId);
  if (finalOperation) persistTransition(operationId);
}

export function getOperation(operationId: string): OperationRecord | undefined {
  ensureInitialized();
  const operation = operations.get(operationId);
  return operation ? { ...operation } : undefined;
}

export function listOperations(limit = 500): OperationRecord[] {
  ensureInitialized();
  return [...operations.values()]
    .slice(-Math.max(0, limit))
    .reverse()
    .map((operation) => ({ ...operation }));
}
