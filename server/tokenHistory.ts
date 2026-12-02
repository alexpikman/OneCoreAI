import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { TokenUsageHistoryEntry } from '../src/types/onecore';
import { getOneCoreHome } from './paths';

const MAX_TOKEN_HISTORY_RECORDS = 500;

function tokenHistoryPath(): string {
  return path.join(getOneCoreHome(), 'token-usage-history.json');
}

function readTokenHistoryFile(): TokenUsageHistoryEntry[] {
  try {
    const filePath = tokenHistoryPath();
    if (!fs.existsSync(filePath)) return [];
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is TokenUsageHistoryEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as TokenUsageHistoryEntry).id === 'string' &&
          typeof (item as TokenUsageHistoryEntry).timestamp === 'string' &&
          typeof (item as TokenUsageHistoryEntry).contextLimit === 'number',
      )
      .slice(-MAX_TOKEN_HISTORY_RECORDS);
  } catch {
    return [];
  }
}

function writeTokenHistoryFile(entries: TokenUsageHistoryEntry[]): void {
  const target = tokenHistoryPath();
  const tempPath = `${target}.tmp`;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(
    tempPath,
    JSON.stringify(entries.slice(-MAX_TOKEN_HISTORY_RECORDS), null, 2),
    { encoding: 'utf8', mode: 0o600 },
  );
  fs.renameSync(tempPath, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // chmod may be unavailable on Windows
  }
}

export function listTokenUsageHistory(limit = 100): TokenUsageHistoryEntry[] {
  const safeLimit = Number.isInteger(limit) ? Math.min(MAX_TOKEN_HISTORY_RECORDS, Math.max(1, limit)) : 100;
  return readTokenHistoryFile().slice(-safeLimit).reverse();
}

export function recordTokenUsage(
  input: Omit<TokenUsageHistoryEntry, 'id' | 'timestamp'> & { timestamp?: string },
): TokenUsageHistoryEntry {
  const entry: TokenUsageHistoryEntry = {
    id: crypto.randomUUID(),
    timestamp: input.timestamp ?? new Date().toISOString(),
    ...input,
  };
  try {
    const entries = readTokenHistoryFile();
    entries.push(entry);
    writeTokenHistoryFile(entries);
  } catch {
    // Token telemetry persistence must never interrupt model responses.
  }
  return entry;
}

export function clearTokenUsageHistory(): void {
  try {
    const target = tokenHistoryPath();
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  } catch {
    // Best-effort clear.
  }
}
