import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getOneCoreHome } from './paths';
import type { HubEvent, HubTask } from './hubRuntime';

interface HubServiceStatus {
  ok: boolean;
  service: string;
  pid: number;
  recovery: { recovered: number; waitingForCore: number };
}

interface HubRpcResponse<T> {
  ok: boolean;
  result?: T;
  error?: string;
}

let hubDirectory: string | undefined;
let tokenPath: string | undefined;
let servicePort: number | undefined;
let serviceToken: string | undefined;

function configureServicePaths(): void {
  if (hubDirectory && tokenPath && servicePort) return;
  hubDirectory = path.join(getOneCoreHome(), 'HUB');
  tokenPath = path.join(hubDirectory, 'service-token');
  servicePort = Number(process.env.ONECORE_HUB_PORT) || (
    42_000 + (crypto.createHash('sha256').update(hubDirectory).digest().readUInt16BE(0) % 12_000)
  );
}
let startupPromise: Promise<HubServiceStatus> | undefined;
let requestQueue: Promise<unknown> = Promise.resolve();
let supervisorTimer: NodeJS.Timeout | undefined;
let supervisorRecoveryPromise: Promise<void> | undefined;

function readOrCreateToken(): string {
  configureServicePaths();
  fs.mkdirSync(hubDirectory!, { recursive: true });
  try {
    const existing = fs.readFileSync(tokenPath!, 'utf8').trim();
    if (existing.length >= 32) {
      try { fs.chmodSync(tokenPath!, 0o600); } catch { /* Windows ACLs are managed by the user account. */ }
      return existing;
    }
  } catch { /* Create the first service token below. */ }

  const token = crypto.randomBytes(32).toString('hex');
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(tokenPath!, 'wx', 0o600);
    fs.writeFileSync(descriptor, token, 'utf8');
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    return token;
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (fs.existsSync(tokenPath!)) {
      const existing = fs.readFileSync(tokenPath!, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    throw error;
  }
}

async function healthCheck(token: string): Promise<HubServiceStatus | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${servicePort!}/health`, {
      headers: { 'X-OneCore-Hub-Token': token },
      signal: AbortSignal.timeout(1500),
    });
    if (response.status === 401) throw new Error('HUB service token mismatch on the configured loopback port.');
    if (!response.ok) return undefined;
    const body = await response.json() as HubServiceStatus;
    return body.ok && body.service === 'onecore-hub' ? body : undefined;
  } catch (error) {
    if (error instanceof Error && error.message.includes('token mismatch')) throw error;
    return undefined;
  }
}

async function startService(token: string): Promise<void> {
  const bundledBackend = typeof __filename === 'string' && path.basename(__filename) === 'backend.cjs';
  const appRoot = path.resolve(process.env.ONECORE_APP_ROOT?.trim() || process.cwd());
  const workerPath = bundledBackend
    ? path.join(path.dirname(__filename), 'hub-worker.cjs')
    : path.join(appRoot, 'server', 'hubWorker.ts');
  if (!fs.existsSync(workerPath)) throw new Error(`HUB worker entrypoint not found: ${workerPath}`);
  const args = bundledBackend ? [workerPath] : ['--import', 'tsx', workerPath];
  const child = spawn(process.execPath, args, {
    cwd: appRoot,
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      ONECORE_HUB_TOKEN: token,
      ONECORE_HUB_PORT: String(servicePort!),
      ONECORE_APP_ROOT: appRoot,
    },
    windowsHide: true,
  });
  child.on('error', (error) => {
    console.error('[HUB] Не удалось запустить независимый процесс:', error);
  });
  child.unref();
}

function startServiceSupervisor(): void {
  if (supervisorTimer) return;
  supervisorTimer = setInterval(() => {
    if (!serviceToken || supervisorRecoveryPromise) return;
    supervisorRecoveryPromise = (async () => {
      const status = await healthCheck(serviceToken!);
      if (status) return;
      startupPromise = undefined;
      await initializeHubService();
    })().catch((error) => {
      console.error('[HUB] Не удалось восстановить независимый процесс:', error);
    }).finally(() => {
      supervisorRecoveryPromise = undefined;
    });
  }, 5_000);
  supervisorTimer.unref();
}

export async function initializeHubService(): Promise<HubServiceStatus> {
  if (startupPromise) return startupPromise;
  startupPromise = (async () => {
    serviceToken = readOrCreateToken();
    const existing = await healthCheck(serviceToken);
    if (existing) {
      startServiceSupervisor();
      return existing;
    }
    await startService(serviceToken);
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const status = await healthCheck(serviceToken);
      if (status) {
        startServiceSupervisor();
        return status;
      }
      await delay(250);
    }
    throw new Error('HUB independent process did not become healthy within 15 seconds.');
  })();
  try {
    return await startupPromise;
  } catch (error) {
    startupPromise = undefined;
    throw error;
  }
}

async function sendRpc<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!serviceToken) await initializeHubService();
  const token = serviceToken!;
  const response = await fetch(`http://127.0.0.1:${servicePort!}/rpc`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-OneCore-Hub-Token': token,
    },
    body: JSON.stringify({ action, args }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json() as HubRpcResponse<T>;
  if (!response.ok || !body.ok) throw new Error(body.error || `HUB RPC failed: ${response.status}`);
  return body.result as T;
}

function queuedRpc<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  const next = requestQueue.then(() => sendRpc<T>(action, args));
  requestQueue = next.catch(() => undefined);
  return next;
}

export const hubService = {
  status: () => queuedRpc<HubServiceStatus>('status'),
  submit: (input: { operationId: string; sessionId?: string; messageId?: string; parentOperationId?: string }) =>
    queuedRpc<HubTask>('submit', input),
  get: (operationId: string) => queuedRpc<HubTask | null>('get', { operationId }),
  list: (limit = 200) => queuedRpc<HubTask[]>('list', { limit }),
  readEvents: (operationId: string, afterSequence = 0) =>
    queuedRpc<HubEvent[]>('readEvents', { operationId, afterSequence }),
  claim: (operationId: string, workerId: string) =>
    queuedRpc<HubTask | null>('claim', { operationId, workerId }),
  appendEvent: (operationId: string, type: string, payload?: unknown) =>
    queuedRpc<HubEvent>('appendEvent', { operationId, type, payload }),
  heartbeat: (operationId: string, workerId: string) =>
    queuedRpc<HubTask>('heartbeat', { operationId, workerId }),
  recoverExpiredLeases: () => queuedRpc<number>('recoverExpiredLeases'),
  checkpoint: (operationId: string, workerId: string, value: unknown) =>
    queuedRpc<HubTask>('checkpoint', { operationId, workerId, value }),
  complete: (operationId: string, workerId: string, result?: unknown) =>
    queuedRpc<HubTask>('complete', { operationId, workerId, result }),
  fail: (operationId: string, workerId: string, error: string) =>
    queuedRpc<HubTask>('fail', { operationId, workerId, error }),
  cancel: (operationId: string) => queuedRpc<HubTask>('cancel', { operationId }),
};

export async function stopHubService(): Promise<void> {
  if (supervisorTimer) clearInterval(supervisorTimer);
  supervisorTimer = undefined;
  if (!serviceToken) return;
  try {
    await queuedRpc<boolean>('shutdown');
  } finally {
    serviceToken = undefined;
    startupPromise = undefined;
  }
}
