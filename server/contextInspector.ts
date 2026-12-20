import { createHash } from 'node:crypto';

export interface ContextInspectorSourceSection { id: string; title: string; source: string; scope: 'client' | 'server' | 'provider'; content: string; }
export interface ContextInspectorSourceSegment {
  id: string; title: string; source: string; scope: 'client' | 'server' | 'provider';
  status: 'matched' | 'missing' | 'provider-only' | 'empty'; startChar: number | null; endChar: number | null;
  contentChars: number; sha256: string; exactTokens: number | null; tokenSource: 'llama.cpp' | null;
}
export function locateContextSourceSegments(systemContent: string, sections: ContextInspectorSourceSection[]): ContextInspectorSourceSegment[] {
  let cursor = 0;
  return sections.map((section) => {
    const content = typeof section.content === 'string' ? section.content : '';
    const sha256 = createHash('sha256').update(content, 'utf8').digest('hex');
    const base = { id: section.id, title: section.title, source: section.source, scope: section.scope, contentChars: content.length, sha256, exactTokens: null, tokenSource: null } as const;
    if (!content.trim()) return { ...base, status: 'empty' as const, startChar: null, endChar: null };
    if (section.scope === 'provider') return { ...base, status: 'provider-only' as const, startChar: null, endChar: null };
    const startChar = systemContent.indexOf(content, cursor);
    if (startChar < 0) return { ...base, status: 'missing' as const, startChar: null, endChar: null };
    const endChar = startChar + content.length; cursor = endChar;
    return { ...base, status: 'matched' as const, startChar, endChar };
  });
}

export interface ContextInspectorMessageSnapshot {
  role: string;
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  estimatedTokens: number;
  contentChars: number;
}

export interface ContextInspectorSnapshot {
  version: 1;
  capturedAt: string;
  status: 'submitted' | 'response-received' | 'failed';
  operationId: string | null;
  sessionId: string | null;
  messageId: string | null;
  round: number;
  providerId: string | null;
  model: string;
  endpoint: string;
  requestBodyBytes: number;
  request: Record<string, unknown>;
  messages: ContextInspectorMessageSnapshot[];
  sourceSegments?: ContextInspectorSourceSegment[];
  toolCount: number;
  counts: {
    messageTokensEstimate: number;
    toolSchemaTokensEstimate: number;
    promptTokensEstimate: number;
    systemContentTokensExact?: number | null;
    systemContentTokensUnattributed?: number | null;
    systemContentTokenSource?: 'llama.cpp' | null;
    promptTokensExact: number | null;
    exactTokenSource: 'provider-usage' | 'llama-timings' | null;
  };
  chatTemplate: {
    status: 'provider-managed';
    renderedPromptAvailable: false;
    note: string;
  };
  response?: {
    httpStatus?: number;
    promptTokens?: number | null;
    requestId?: string | null;
  };
}

const snapshotsBySession = new Map<string, ContextInspectorSnapshot>();
let latestSnapshot: ContextInspectorSnapshot | null = null;

export function recordLatestContextInspectorSnapshot(snapshot: ContextInspectorSnapshot): void {
  const key = snapshot.sessionId || snapshot.operationId || 'global';
  snapshotsBySession.delete(key);
  snapshotsBySession.set(key, snapshot);
  while (snapshotsBySession.size > 20) {
    const oldestKey = snapshotsBySession.keys().next().value;
    if (!oldestKey) break;
    snapshotsBySession.delete(oldestKey);
  }
  latestSnapshot = snapshot;
}

export function getLatestContextInspectorSnapshot(sessionId?: string): ContextInspectorSnapshot | null {
  if (sessionId) return snapshotsBySession.get(sessionId) ?? null;
  return latestSnapshot;
}
