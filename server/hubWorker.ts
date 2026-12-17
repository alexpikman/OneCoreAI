import http from 'node:http';
import crypto from 'node:crypto';
import { getHubRuntime, initializeHubRuntime } from './hubRuntime';

const token = process.env.ONECORE_HUB_TOKEN ?? '';
const port = Number(process.env.ONECORE_HUB_PORT ?? 0);
const host = '127.0.0.1';

if (token.length < 32 || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('HUB service requires a valid private token and loopback port.');
}

const recovery = initializeHubRuntime();
const runtime = getHubRuntime();
const startedAt = new Date().toISOString();

const leaseRecoveryTimer = setInterval(() => {
  try { runtime.recoverExpiredLeases(); }
  catch (error) { console.error('[HUB] Lease recovery failed:', error); }
}, 5_000);
leaseRecoveryTimer.unref();

function authorized(request: http.IncomingMessage): boolean {
  const supplied = request.headers['x-onecore-hub-token'];
  if (typeof supplied !== 'string') return false;
  const left = Buffer.from(supplied);
  const right = Buffer.from(token);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function send(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

async function readBody(request: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 2 * 1024 * 1024) throw new Error('HUB RPC payload exceeds 2 MB.');
    chunks.push(buffer);
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid HUB RPC payload.');
  }
  return parsed as Record<string, unknown>;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`HUB RPC requires ${key}.`);
  return value;
}

async function dispatch(action: string, args: Record<string, unknown>): Promise<unknown> {
  switch (action) {
    case 'status':
      return { ok: true, service: 'onecore-hub', pid: process.pid, startedAt, recovery };
    case 'submit':
      return runtime.submit(args as Parameters<typeof runtime.submit>[0]);
    case 'get':
      return runtime.get(requiredString(args, 'operationId')) ?? null;
    case 'list':
      return runtime.list(typeof args.limit === 'number' ? args.limit : 200);
    case 'readEvents':
      return runtime.readEvents(requiredString(args, 'operationId'), typeof args.afterSequence === 'number' ? args.afterSequence : 0);
    case 'claim':
      return runtime.claim(requiredString(args, 'operationId'), requiredString(args, 'workerId')) ?? null;
    case 'appendEvent':
      return runtime.appendEvent(requiredString(args, 'operationId'), requiredString(args, 'type'), args.payload);
    case 'heartbeat':
      return runtime.heartbeat(requiredString(args, 'operationId'), requiredString(args, 'workerId'));
    case 'recoverExpiredLeases':
      return runtime.recoverExpiredLeases();
    case 'checkpoint':
      return runtime.checkpoint(requiredString(args, 'operationId'), requiredString(args, 'workerId'), args.value);
    case 'complete':
      return runtime.complete(requiredString(args, 'operationId'), requiredString(args, 'workerId'), args.result);
    case 'fail':
      return runtime.fail(requiredString(args, 'operationId'), requiredString(args, 'workerId'), requiredString(args, 'error'));
    case 'cancel':
      return runtime.cancel(requiredString(args, 'operationId'));
    default:
      throw new Error('Unknown HUB RPC action.');
  }
}

const server = http.createServer(async (request, response) => {
  if (request.url !== '/health' && request.url !== '/rpc') {
    send(response, 404, { ok: false, error: 'Not found.' });
    return;
  }
  if (!authorized(request)) {
    send(response, 401, { ok: false, error: 'Unauthorized.' });
    return;
  }
  if (request.url === '/health' && request.method === 'GET') {
    send(response, 200, { ok: true, service: 'onecore-hub', pid: process.pid, startedAt, recovery });
    return;
  }
  if (request.url !== '/rpc' || request.method !== 'POST') {
    send(response, 405, { ok: false, error: 'Method not allowed.' });
    return;
  }
  try {
    const body = await readBody(request);
    const action = requiredString(body, 'action');
    const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args)
      ? body.args as Record<string, unknown>
      : {};
    if (action === 'shutdown') {
      send(response, 200, { ok: true, result: true });
      server.close(() => process.exit(0));
      return;
    }
    const result = await dispatch(action, args);
    send(response, 200, { ok: true, result });
  } catch (error) {
    send(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

server.on('error', (error) => {
  console.error('[HUB] Service server error:', error);
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`[HUB] Independent service listening on http://${host}:${port} (pid ${process.pid})`);
});
