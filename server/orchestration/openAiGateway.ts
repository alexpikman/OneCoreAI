import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureOneCoreDirs } from '../paths';
import { scrubTraceString } from './decisionTrace';

export type GatewayKeyScope = 'models:read' | 'chat:completions';

export interface GatewayApiKeyPublic {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: GatewayKeyScope[];
  allowedModels: string[];
  enabled: boolean;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

interface StoredGatewayApiKey extends GatewayApiKeyPublic {
  keyHash: string;
}

export interface GatewayAuditEntry {
  requestId: string;
  timestamp: string;
  keyId: string | null;
  keyPrefix: string | null;
  endpoint: string;
  method: string;
  requestedModel: string | null;
  resolvedProviderId: string | null;
  resolvedModel: string | null;
  stream: boolean;
  statusCode: number;
  durationMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  effectiveConfig?: {
    taskType: string;
    temperature: number | null;
    maxTokens: number | null;
    topP: number | null;
    fallbackEnabled: boolean;
    fallbackAttempts: number;
  };
  error?: string;
}

const VALID_SCOPES = new Set<GatewayKeyScope>(['models:read', 'chat:completions']);
export const MAX_GATEWAY_AUDIT_RECORDS = 5000;

function getGatewayKeysFilePath(): string {
  return path.join(ensureOneCoreDirs().settingsDir, 'gateway-keys.json');
}

function getGatewayAuditFilePath(): string {
  return path.join(ensureOneCoreDirs().logsDir, 'gateway-audit.jsonl');
}

function hashGatewayKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf-8').digest('hex');
}

function readStoredGatewayKeys(): StoredGatewayApiKey[] {
  const filePath = getGatewayKeysFilePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown;
    return Array.isArray(parsed) ? (parsed as StoredGatewayApiKey[]) : [];
  } catch {
    return [];
  }
}

function writeStoredGatewayKeys(records: StoredGatewayApiKey[]): void {
  const filePath = getGatewayKeysFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // chmod may be a no-op on Windows
  }
}

function toPublicKey(record: StoredGatewayApiKey): GatewayApiKeyPublic {
  const { keyHash: _hash, ...pub } = record;
  return pub;
}

export function listGatewayApiKeys(): GatewayApiKeyPublic[] {
  return readStoredGatewayKeys().map(toPublicKey);
}

export function createGatewayApiKey(input: {
  name: string;
  scopes?: GatewayKeyScope[];
  allowedModels?: string[];
}): { key: GatewayApiKeyPublic; apiKey: string } {
  const cleanName = typeof input.name === 'string' && input.name.trim()
    ? input.name.trim().slice(0, 80)
    : 'External Client';
  const scopes = Array.isArray(input.scopes)
    ? input.scopes.filter((s): s is GatewayKeyScope => VALID_SCOPES.has(s))
    : (['models:read', 'chat:completions'] as GatewayKeyScope[]);
  const effectiveScopes: GatewayKeyScope[] = scopes.length > 0 ? scopes : ['models:read', 'chat:completions'];
  const allowedModels = Array.isArray(input.allowedModels)
    ? [...new Set(input.allowedModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0).map((m) => m.trim()))]
    : [];

  const rawSecret = `oc_live_${crypto.randomBytes(24).toString('base64url')}`;
  const keyPrefix = `${rawSecret.slice(0, 14)}...`;
  const id = `gw-key-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const record: StoredGatewayApiKey = {
    id,
    name: cleanName,
    keyPrefix,
    keyHash: hashGatewayKey(rawSecret),
    scopes: effectiveScopes,
    allowedModels,
    enabled: true,
    createdAt: new Date().toISOString(),
    revokedAt: null,
    lastUsedAt: null,
  };

  const keys = readStoredGatewayKeys();
  keys.push(record);
  writeStoredGatewayKeys(keys);

  return {
    key: toPublicKey(record),
    apiKey: rawSecret,
  };
}

export function revokeGatewayApiKey(keyId: string): GatewayApiKeyPublic | null {
  const id = keyId.trim();
  if (!id) return null;
  const keys = readStoredGatewayKeys();
  const idx = keys.findIndex((k) => k.id === id);
  if (idx === -1) return null;
  const updated: StoredGatewayApiKey = {
    ...keys[idx],
    enabled: false,
    revokedAt: keys[idx].revokedAt ?? new Date().toISOString(),
  };
  keys[idx] = updated;
  writeStoredGatewayKeys(keys);
  return toPublicKey(updated);
}

export function verifyGatewayBearerToken(
  authorizationHeader: string | undefined,
  requiredScope: GatewayKeyScope,
):
  | { ok: true; key: GatewayApiKeyPublic }
  | { ok: false; statusCode: 401 | 403; error: string } {
  const rawAuth = typeof authorizationHeader === 'string' ? authorizationHeader.trim() : '';
  const rawToken = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  if (!rawToken) {
    return { ok: false, statusCode: 401, error: 'Missing Authorization: Bearer <api_key> header.' };
  }

  const presentedHashBuf = Buffer.from(hashGatewayKey(rawToken), 'hex');
  const keys = readStoredGatewayKeys();
  let matchedIndex = -1;
  for (let i = 0; i < keys.length; i += 1) {
    const candidateHash = Buffer.from(keys[i].keyHash, 'hex');
    if (
      candidateHash.length === presentedHashBuf.length &&
      crypto.timingSafeEqual(candidateHash, presentedHashBuf)
    ) {
      matchedIndex = i;
      break;
    }
  }

  if (matchedIndex === -1) {
    return { ok: false, statusCode: 401, error: 'Invalid API gateway key.' };
  }

  const matched = keys[matchedIndex];
  if (!matched.enabled || matched.revokedAt) {
    return { ok: false, statusCode: 401, error: 'API gateway key has been revoked or disabled.' };
  }

  if (!matched.scopes.includes(requiredScope)) {
    return {
      ok: false,
      statusCode: 403,
      error: `API gateway key lacks required scope "${requiredScope}".`,
    };
  }

  keys[matchedIndex] = {
    ...matched,
    lastUsedAt: new Date().toISOString(),
  };
  try {
    writeStoredGatewayKeys(keys);
  } catch {
    // Non-fatal metadata timestamp update
  }

  return { ok: true, key: toPublicKey(keys[matchedIndex]) };
}

export function isModelAllowedForGatewayKey(key: GatewayApiKeyPublic, modelId: string): boolean {
  if (!Array.isArray(key.allowedModels) || key.allowedModels.length === 0) {
    return true;
  }
  return key.allowedModels.includes(modelId) || key.allowedModels.includes('*');
}

export function appendGatewayAuditEntry(entry: GatewayAuditEntry): void {
  try {
    const filePath = getGatewayAuditFilePath();
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const sanitized: GatewayAuditEntry = {
      ...entry,
      ...(entry.error ? { error: scrubTraceString(entry.error).slice(0, 400) } : {}),
    };
    const serialized = JSON.stringify(sanitized);
    if (fs.existsSync(filePath)) {
      const existing = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/).filter(Boolean);
      if (existing.length >= MAX_GATEWAY_AUDIT_RECORDS) {
        const retained = existing.slice(-(MAX_GATEWAY_AUDIT_RECORDS - 1));
        const temporaryPath = `${filePath}.${process.pid}.tmp`;
        fs.writeFileSync(temporaryPath, `${[...retained, serialized].join('\n')}\n`, { encoding: 'utf-8', mode: 0o600 });
        fs.renameSync(temporaryPath, filePath);
        try {
          fs.chmodSync(filePath, 0o600);
        } catch {
          // chmod may be unavailable on Windows.
        }
        return;
      }
    }
    fs.appendFileSync(filePath, `${serialized}\n`, { encoding: 'utf-8', mode: 0o600 });
  } catch {
    // Audit append failure must not crash request handling
  }
}

export function listGatewayAuditEntries(limit = 50): GatewayAuditEntry[] {
  const filePath = getGatewayAuditFilePath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf-8').trim();
    if (!raw) return [];
    const lines = raw.split(/\r?\n/);
    const slice = lines.slice(-Math.max(1, Math.min(limit, 500)));
    const parsed: GatewayAuditEntry[] = [];
    for (let i = slice.length - 1; i >= 0; i -= 1) {
      try {
        parsed.push(JSON.parse(slice[i]) as GatewayAuditEntry);
      } catch {
        // skip malformed line
      }
    }
    return parsed;
  } catch {
    return [];
  }
}
