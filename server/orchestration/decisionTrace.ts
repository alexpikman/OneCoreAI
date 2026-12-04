import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { recordAgentEvent } from '../agentJournal';
import { ensureOneCoreDirs } from '../paths';

export type DecisionTraceEventType =
  | 'preflight_refusal'
  | 'intent_resolution'
  | 'playbook_selection'
  | 'specialization_selection'
  | 'phase_transition'
  | 'confirmation_request'
  | 'confirmation_response'
  | 'escalation'
  | 'tool_operation'
  | 'budget_event'
  | 'artifact_validation'
  | 'execution_completed'
  | 'execution_failed'
  | 'execution_cancelled';

export type DecisionTraceActorType = 'runtime' | 'general_agent' | 'specialization' | 'tool' | 'human' | 'verification';
export type DecisionTraceStatus = 'ok' | 'blocked' | 'failed' | 'cancelled' | 'waiting' | 'escalated' | 'partial';

export type PolicyCheckGate =
  | 'authorization'
  | 'guardrail'
  | 'confirmation'
  | 'preflight'
  | 'schema'
  | 'effects'
  | 'budget';

export type PolicyCheckOutcome =
  | 'allow'
  | 'deny'
  | 'pending'
  | 'approved'
  | 'denied'
  | 'timed_out'
  | 'revoked'
  | 'consumed'
  | 'pass'
  | 'fail';

export interface DecisionTracePolicyCheck {
  gate: PolicyCheckGate;
  outcome: PolicyCheckOutcome;
  rule_id?: string;
  policy_version?: string;
  reason: string;
}

export interface DecisionTraceAlternative {
  id: string;
  selected?: boolean;
  score?: number;
  reason: string;
}

export interface DecisionTraceToolOperation {
  tool_id: string;
  operation_id: string;
  version: string;
  args_hash: string;
  context_hash?: string;
  idempotency_key?: string;
  declared_effects: string[];
  observed_effects: string[];
  duration_ms: number;
  exit_status: string | number;
}

export interface DecisionTraceEvent {
  schema_version: 1;
  event_id: string;
  execution_attempt_id: string;
  snapshot_id: string | null;
  seq: number;
  timestamp: string;
  event_type: DecisionTraceEventType;
  actor: {
    type: DecisionTraceActorType;
    id: string;
  };
  phase_id: string | null;
  decision: string;
  alternatives: DecisionTraceAlternative[];
  evidence_refs: string[];
  policy_checks: DecisionTracePolicyCheck[];
  input_refs: string[];
  output_refs: string[];
  status: DecisionTraceStatus;
  failure_code?: string | null;
  model_rationale?: string | null;
  contract_versions: Record<string, string>;
  tool_operation?: DecisionTraceToolOperation;
}

export interface DecisionTraceAttemptSummary {
  execution_attempt_id: string;
  snapshot_id: string | null;
  event_count: number;
  status: DecisionTraceStatus;
  first_timestamp: string;
  last_timestamp: string;
  failure_codes: string[];
  tool_operations_count: number;
}

const MAX_TRACE_EVENTS = 2500;
const SECRET_KEY_RE =
  /(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|authorization|credential|private[-_]?key|client[-_]?secret)/i;

const ajv = new Ajv2020({ allErrors: true, strict: false });
let cachedTraceValidator: ValidateFunction | null = null;
let loadedTracePath: string | null = null;
let traceCache: DecisionTraceEvent[] | null = null;
const seqByAttempt = new Map<string, number>();

function getTraceFilePath(): string {
  return path.join(ensureOneCoreDirs().logsDir, 'decision-traces.json');
}

function getTraceValidator(rootDir = process.cwd()): ValidateFunction | null {
  if (cachedTraceValidator) return cachedTraceValidator;
  const schemaPath = path.join(rootDir, 'docs', 'intelligence-architecture', 'schemas', 'decision-trace.v1.schema.json');
  if (!fs.existsSync(schemaPath)) return null;
  try {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>;
    cachedTraceValidator = ajv.compile(schema);
    return cachedTraceValidator;
  } catch {
    return null;
  }
}

export function scrubTraceString(value: string): string {
  return value
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'Bearer [REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|oc_live_[A-Za-z0-9._-]{8,}|AIza[0-9A-Za-z_-]{16,})\b/g, '[REDACTED]')
    .replace(
      /((?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|authorization|credential|private[-_]?key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&,;]+)/gi,
      '$1[REDACTED]',
    );
}

export function scrubTraceSecrets(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (typeof value === 'string') return scrubTraceString(value);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => scrubTraceSecrets(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : scrubTraceSecrets(v, depth + 1);
  }
  return out;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function computeCanonicalHash(value: unknown): string {
  const canonical = stableStringify(value ?? {});
  return crypto.createHash('sha256').update(canonical, 'utf-8').digest('hex');
}

function ensureTraceStoreLoaded(): DecisionTraceEvent[] {
  const currentPath = getTraceFilePath();
  if (traceCache && loadedTracePath === currentPath) {
    return traceCache;
  }
  loadedTracePath = currentPath;
  seqByAttempt.clear();
  if (!fs.existsSync(currentPath)) {
    traceCache = [];
    return traceCache;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(currentPath, 'utf-8'));
    traceCache = Array.isArray(parsed) ? (parsed as DecisionTraceEvent[]) : [];
  } catch {
    traceCache = [];
  }
  for (const ev of traceCache) {
    const prev = seqByAttempt.get(ev.execution_attempt_id) ?? 0;
    if (ev.seq > prev) seqByAttempt.set(ev.execution_attempt_id, ev.seq);
  }
  return traceCache;
}

function persistTraceStore(events: DecisionTraceEvent[]): void {
  const tracePath = getTraceFilePath();
  const dir = path.dirname(tracePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${tracePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(events.slice(-MAX_TRACE_EVENTS)), 'utf-8');
  fs.renameSync(tmp, tracePath);
}

export function validateDecisionTraceEvent(
  event: unknown,
  rootDir = process.cwd(),
): { ok: boolean; errors: string[] } {
  const validator = getTraceValidator(rootDir);
  if (!validator) {
    return {
      ok: false,
      errors: ['Не найдена схема docs/intelligence-architecture/schemas/decision-trace.v1.schema.json.'],
    };
  }
  const ok = Boolean(validator(event));
  return {
    ok,
    errors: ok
      ? []
      : (validator.errors ?? []).map((e) => `${e.instancePath || '/'}: ${e.message ?? 'invalid decision trace event'}`),
  };
}

export interface RecordDecisionTraceInput {
  execution_attempt_id: string;
  snapshot_id: string | null;
  event_type: DecisionTraceEventType;
  actor: { type: DecisionTraceActorType; id: string };
  phase_id?: string | null;
  decision: string;
  alternatives?: DecisionTraceAlternative[];
  evidence_refs?: string[];
  policy_checks?: DecisionTracePolicyCheck[];
  input_refs?: string[];
  output_refs?: string[];
  status: DecisionTraceStatus;
  failure_code?: string | null;
  model_rationale?: string | null;
  contract_versions?: Record<string, string>;
  tool_operation?: DecisionTraceToolOperation;
}

export function recordDecisionTraceEvent(
  input: RecordDecisionTraceInput,
  options?: {
    rootDir?: string;
    forwardToAgentJournal?: boolean;
    operationId?: string;
    parentOperationId?: string;
    projectId?: string;
  },
): DecisionTraceEvent {
  const events = ensureTraceStoreLoaded();
  const attemptId = input.execution_attempt_id.trim();
  if (!attemptId) {
    throw new Error('DecisionTraceEvent requires non-empty execution_attempt_id.');
  }

  const nextSeq = (seqByAttempt.get(attemptId) ?? 0) + 1;
  seqByAttempt.set(attemptId, nextSeq);

  const event: DecisionTraceEvent = {
    schema_version: 1,
    event_id: `dt-${Date.now().toString(36)}-${nextSeq}-${crypto.randomBytes(3).toString('hex')}`,
    execution_attempt_id: attemptId,
    snapshot_id: input.snapshot_id ?? null,
    seq: nextSeq,
    timestamp: new Date().toISOString(),
    event_type: input.event_type,
    actor: {
      type: input.actor.type,
      id: scrubTraceString(input.actor.id),
    },
    phase_id: input.phase_id ?? null,
    decision: scrubTraceString(input.decision),
    alternatives: (input.alternatives ?? []).map((alt) => ({
      ...alt,
      id: scrubTraceString(alt.id),
      reason: scrubTraceString(alt.reason),
    })),
    evidence_refs: (input.evidence_refs ?? []).map((r) => scrubTraceString(r)),
    policy_checks: (input.policy_checks ?? []).map((chk) => ({
      ...chk,
      reason: scrubTraceString(chk.reason),
    })),
    input_refs: (input.input_refs ?? []).map((r) => scrubTraceString(r)),
    output_refs: (input.output_refs ?? []).map((r) => scrubTraceString(r)),
    status: input.status,
    ...(input.failure_code !== undefined ? { failure_code: input.failure_code } : { failure_code: null }),
    ...(input.model_rationale !== undefined
      ? { model_rationale: input.model_rationale === null ? null : scrubTraceString(input.model_rationale) }
      : { model_rationale: null }),
    contract_versions: {
      decision_trace: '1.0.0',
      ...(input.contract_versions ?? {}),
    },
    ...(input.tool_operation
      ? {
          tool_operation: {
            ...input.tool_operation,
            declared_effects: [...input.tool_operation.declared_effects],
            observed_effects: [...input.tool_operation.observed_effects],
          },
        }
      : {}),
  };

  const check = validateDecisionTraceEvent(event, options?.rootDir);
  if (!check.ok) {
    throw new Error(`DecisionTraceEvent failed schema validation: ${check.errors.join('; ')}`);
  }

  events.push(event);
  if (events.length > MAX_TRACE_EVENTS) {
    events.splice(0, events.length - MAX_TRACE_EVENTS);
  }
  persistTraceStore(events);

  if (options?.forwardToAgentJournal) {
    const journalStatus =
      event.status === 'ok'
        ? 'completed'
        : event.status === 'cancelled'
          ? 'cancelled'
          : event.status === 'waiting'
            ? 'running'
            : 'failed';
    recordAgentEvent({
      operationId: options.operationId ?? attemptId,
      parentOperationId: options.parentOperationId,
      projectId: options.projectId,
      category: event.event_type === 'tool_operation' ? 'tool' : 'agent',
      level: event.status === 'ok' ? 'info' : event.status === 'waiting' || event.status === 'partial' ? 'warning' : 'error',
      status: journalStatus,
      title: `DecisionTrace [${event.event_type}]`,
      summary: event.decision.slice(0, 240),
      source: 'decision-trace',
      details: {
        executionAttemptId: event.execution_attempt_id,
        snapshotId: event.snapshot_id,
        seq: event.seq,
        eventType: event.event_type,
        status: event.status,
        failureCode: event.failure_code ?? null,
      },
    });
  }

  return structuredClone(event);
}

export function recordPreflightRefusal(input: {
  execution_attempt_id: string;
  actorId?: string;
  phase_id?: string | null;
  decision: string;
  failure_code: string;
  policy_checks: DecisionTracePolicyCheck[];
  input_refs?: string[];
  contract_versions?: Record<string, string>;
  projectId?: string;
  operationId?: string;
}): DecisionTraceEvent {
  return recordDecisionTraceEvent(
    {
      execution_attempt_id: input.execution_attempt_id,
      snapshot_id: null,
      event_type: 'preflight_refusal',
      actor: { type: 'runtime', id: input.actorId ?? 'control-layer.preflight' },
      phase_id: input.phase_id ?? null,
      decision: input.decision,
      policy_checks: input.policy_checks,
      input_refs: input.input_refs ?? [],
      status: 'blocked',
      failure_code: input.failure_code,
      contract_versions: input.contract_versions,
    },
    {
      forwardToAgentJournal: true,
      projectId: input.projectId,
      operationId: input.operationId ?? input.execution_attempt_id,
    },
  );
}

export function getDecisionTraceByAttempt(attemptId: string): DecisionTraceEvent[] {
  const events = ensureTraceStoreLoaded();
  return events
    .filter((ev) => ev.execution_attempt_id === attemptId)
    .sort((a, b) => a.seq - b.seq)
    .map((ev) => structuredClone(ev));
}

export function listDecisionTraceAttempts(limit = 30): DecisionTraceAttemptSummary[] {
  const events = ensureTraceStoreLoaded();
  const grouped = new Map<string, DecisionTraceEvent[]>();
  for (const ev of events) {
    const list = grouped.get(ev.execution_attempt_id);
    if (list) list.push(ev);
    else grouped.set(ev.execution_attempt_id, [ev]);
  }

  const summaries: DecisionTraceAttemptSummary[] = [];
  for (const [attemptId, group] of grouped.entries()) {
    group.sort((a, b) => a.seq - b.seq);
    const first = group[0];
    const last = group[group.length - 1];
    const snapshotEvent = group.find((ev) => ev.snapshot_id !== null);
    const failureCodes = [...new Set(group.map((ev) => ev.failure_code).filter((c): c is string => Boolean(c)))];
    const toolOps = group.filter((ev) => ev.event_type === 'tool_operation').length;
    summaries.push({
      execution_attempt_id: attemptId,
      snapshot_id: snapshotEvent?.snapshot_id ?? null,
      event_count: group.length,
      status: last.status,
      first_timestamp: first.timestamp,
      last_timestamp: last.timestamp,
      failure_codes: failureCodes,
      tool_operations_count: toolOps,
    });
  }

  return summaries
    .sort((a, b) => b.last_timestamp.localeCompare(a.last_timestamp))
    .slice(0, Math.max(1, Math.min(limit, 200)));
}
