import path from 'node:path';
import { recordAgentEvent, runWithAgentOperationContext } from '../agentJournal';
import { readApprovedKnowledgeDocument } from '../knowledgeManager';
import { cancelOperation, finishOperation, startOperation } from '../operationRegistry';
import { isProjectToolAllowed } from '../permissionManager';
import { getProjectById } from '../projectsManager';
import { readOccConfig } from '../occ/occManager';
import { readCurrentSystemConfig } from '../settingsManager';
import type { AgentHandoffContract, AgentHandoffFileEntry, WorkerResultContract } from '../../src/types/onecore';
import { validateAgentHandoff, validateWorkerResult } from './contractValidator';
import { validatePayloadAgainstSchemaRef } from './playbookSchemaRegistry';
import {
  createPlaybookExecutionSnapshot,
  resolvePhaseRuntimeCandidate,
  type AgentChoiceProposal,
  type RuntimeResolutionRecord,
} from './playbookResolver';
import {
  executeThroughControlLayer,
  resolveExecutionIntent,
  selectPlaybookForIntent,
  validateReadOnlyAuditCommand,
  type ExecutionFailureCategory,
  type ResolvedExecutionIntent,
} from './controlLayer';
import {
  computeCanonicalHash,
  recordDecisionTraceEvent,
  recordPreflightRefusal,
  scrubTraceString,
} from './decisionTrace';
import { buildTaskContextPackage, buildWorkerContextSubset } from './taskContextPackage';
import {
  computeDelegatedPermissionScope,
  createDelegationHandoffV2,
  reconcileDelegationResults,
  validateDelegationGraph,
  type DelegationHandoffV2,
  type DelegationResultV2,
} from './delegationEngine';
import { resolveRoleContract } from './roleContracts';
import type { VerifiedWorkerEvidence } from './contractValidator';
import {
  checkPhaseRoleAdmission,
  isPlaybookTerminalState,
  MAX_FAN_OUT_BRANCHES,
  MAX_FAN_OUT_CONCURRENCY,
  MAX_FAN_OUT_DEPTH,
  type PhaseAdmissionResult,
  type PlaybookActivityType,
  type PlaybookDecisionPoint,
  type PlaybookDefinition,
  type PlaybookExpression,
  type PlaybookExpressionOperand,
  type PlaybookPhase,
  type PlaybookTerminalState,
  type RoleAdmissionProfile,
  validatePlaybook,
} from './playbookValidator';

export type PlaybookTerminalOutcome = PlaybookTerminalState | 'partial';
export type PlaybookRunStatus = 'running' | 'waiting_decision' | PlaybookTerminalOutcome;

export interface PlaybookPendingDecision {
  decisionPointId: string;
  phaseId: string;
  description: string;
  options: Array<{ id: string; description: string }>;
  defaultOptionId?: string;
  enteredAt: string;
  timeoutMs: number;
  expiresAt: string;
  onTimeout: 'blocked' | 'failed' | 'escalated';
  onCancel: 'cancelled';
  onRevoked: 'blocked' | 'escalated';
}

export interface PlaybookDecisionRecord {
  decisionPointId: string;
  phaseId: string;
  optionId: string;
  outcome: 'resolved' | 'timeout' | 'cancelled' | 'revoked';
  resolvedBy?: 'external_user' | 'context' | 'default' | 'handler' | 'auto';
  actor?: string;
  rationale?: string;
  durationMs: number;
  timestamp: string;
}

export interface PlaybookExecutionAction {
  type: 'write_file' | 'run_command' | 'proposal';
  path?: string;
  content?: string;
  expectedSha256?: string | null;
  summary?: string;
  command?: string;
  timeoutMs?: number;
  dryRun?: boolean;
  allowCritical?: boolean;
  confirmationTicketId?: string;
  requireConfirmationTicket?: boolean;
  idempotencyKey?: string;
}

export interface PlaybookFanOutBranchRecord {
  branchId: string;
  branchName: string;
  taskId: string;
  phaseId: string;
  roleId: string;
  operationId: string;
  status: 'completed' | 'failed' | 'blocked' | 'cancelled';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  summary: string;
  artifacts: Record<string, unknown>;
  error?: string;
}

export interface PlaybookEscalationRecord {
  id: string;
  phaseId: string;
  targetRole: 'role.manager';
  trigger:
    | 'fan_out_max_branches'
    | 'fan_out_concurrency_limit'
    | 'fan_out_nested_forbidden'
    | 'fan_out_budget_limit';
  reason: string;
  outcomeStatus: 'blocked' | 'partial';
  completedBranchIds: string[];
  skippedBranchIds: string[];
  operationId: string;
  timestamp: string;
}

export interface PlaybookPhaseExecutionRecord {
  phaseId: string;
  phaseName: string;
  activityType: PlaybookActivityType;
  roleId: string;
  operationId: string;
  attempt: number;
  status: 'completed' | 'failed' | 'blocked' | 'cancelled' | 'partial';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  summary: string;
  handoff?: AgentHandoffContract;
  workerResult?: WorkerResultContract;
  validationErrors?: string[];
  runtimeResolution?: RuntimeResolutionRecord;
  decisionPoint?: PlaybookDecisionRecord;
  selectedTransition?: {
    when: string;
    target: string;
    matched: boolean;
  };
  fanOut?: {
    totalRequested: number;
    launchedCount: number;
    maxConcurrency: number;
    maxBranches: number;
    maxObservedConcurrency: number;
    truncatedByLimit: boolean;
    limitReason?: string;
    branches: PlaybookFanOutBranchRecord[];
  };
  error?: string;
}

export interface PlaybookTransitionRecord {
  step: number;
  fromPhaseId: string;
  toTarget: string;
  kind:
    | 'next'
    | 'transition'
    | 'unmatched_transition'
    | 'on_failure'
    | 'entry_blocked'
    | 'exit_blocked'
    | 'budget_limit'
    | 'fan_out_limit'
    | 'cancelled'
    | 'admission_denied'
    | 'decision_timeout'
    | 'decision_revoked';
  conditionResult?: boolean;
  reason?: string;
  timestamp: string;
}

export interface PlaybookRunState {
  runId: string;
  executionAttemptId: string;
  playbookId: string;
  playbookVersion: string;
  operationId: string;
  parentOperationId?: string;
  projectId?: string;
  status: PlaybookRunStatus;
  failureCategory?: ExecutionFailureCategory;
  intentResolution?: ResolvedExecutionIntent;
  currentPhaseId: string | null;
  snapshot: {
    snapshotId: string;
    createdAt: string;
    candidatesByPhase: Record<string, Array<{ roleId: string; specialization: string }>>;
  };
  runtimeResolutions: RuntimeResolutionRecord[];
  phaseHistory: PlaybookPhaseExecutionRecord[];
  transitionsHistory: PlaybookTransitionRecord[];
  decisionHistory: PlaybookDecisionRecord[];
  pendingDecision: PlaybookPendingDecision | null;
  escalations: PlaybookEscalationRecord[];
  context: Record<string, unknown>;
  artifacts: Record<string, unknown>;
  budgets: {
    maxPhases: number;
    maxToolCalls: number;
    maxTokens: number;
    maxDurationMs: number;
    maxRetries: number;
  };
  budgetsUsed: {
    phasesExecuted: number;
    toolCalls: number;
    tokensUsed: number;
    durationMs: number;
    retriesUsed: number;
  };
  childOperationIds: string[];
  stopReason: string | null;
  error: string | null;
  finalReport: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface PlaybookPhaseContext {
  runId: string;
  executionAttemptId?: string;
  snapshotId?: string | null;
  playbook: PlaybookDefinition;
  phase: PlaybookPhase;
  attempt: number;
  operationId: string;
  rootOperationId: string;
  projectId?: string;
  admission: PhaseAdmissionResult;
  handoff: AgentHandoffContract;
  context: Record<string, unknown>;
  artifacts: Record<string, unknown>;
  branchId?: string;
  branchName?: string;
  branchInput?: Record<string, unknown>;
  fanOutDepth: number;
  budgetsRemaining: {
    phases: number;
    toolCalls: number;
    tokens: number;
    retries: number;
  };
  signal: AbortSignal;
}

export interface PlaybookPhaseOutcome {
  status: 'completed' | 'failed' | 'blocked' | 'cancelled';
  summary: string;
  artifactsPatch?: Record<string, unknown>;
  confirmedReadFiles?: string[];
  confirmedWrittenFiles?: string[];
  confirmedChecks?: Array<{ command: string; exitCode: number }>;
  toolCallsUsed?: number;
  tokensUsed?: number;
  workerResult?: Partial<WorkerResultContract>;
  nestedFanOut?: unknown;
  spawnBranches?: unknown[];
  error?: string;
}

export type PlaybookPhaseExecutor = (
  ctx: PlaybookPhaseContext,
) => Promise<PlaybookPhaseOutcome>;

export interface RunPlaybookInput {
  playbook: unknown;
  projectId?: string;
  inputs?: Record<string, unknown>;
  context?: Record<string, unknown>;
  initialArtifacts?: Record<string, unknown>;
  parentOperationId?: string;
  sessionId?: string;
  messageId?: string;
  rootDir?: string;
  signal?: AbortSignal;
  roleProfiles?: Record<string, RoleAdmissionProfile>;
  payloadSchemas?: Record<string, Record<string, unknown>>;
  strictSchemaRef?: boolean;
  allowSideEffects?: boolean;
  allowCriticalActions?: boolean;
  strictAgentChoice?: boolean;
  phaseExecutors?: Partial<Record<PlaybookActivityType, PlaybookPhaseExecutor>>;
  phaseHandler?: PlaybookPhaseExecutor;
  runtimeResolverHandler?: (ctx: {
    runId: string;
    playbook: PlaybookDefinition;
    phase: PlaybookPhase;
    snapshotCandidates: Array<{ roleId: string; specialization: string }>;
    context: Record<string, unknown>;
    artifacts: Record<string, unknown>;
  }) => Promise<AgentChoiceProposal | null>;
  decisionHandler?: (ctx: {
    runId: string;
    playbook: PlaybookDefinition;
    phase: PlaybookPhase;
    decisionPoint: PlaybookDecisionPoint;
    context: Record<string, unknown>;
    artifacts: Record<string, unknown>;
  }) => Promise<{ optionId: string; actor?: string; rationale?: string } | null>;
  onWaitingDecision?: (run: PlaybookRunState) => void;
}

type DecisionWaitEvent =
  | { kind: 'resolved'; optionId: string; actor?: string; rationale?: string }
  | { kind: 'timeout'; reason: string }
  | { kind: 'revoked'; reason: string }
  | { kind: 'cancelled'; reason: string };

const MAX_STORED_RUNS = 100;
const runStore = new Map<string, PlaybookRunState>();
const runCompletionPromises = new Map<string, Promise<PlaybookRunState>>();
const activeControllers = new Map<string, {
  operationId: string;
  abort: (reason: string) => void;
}>();
const activeDecisionWaiters = new Map<string, {
  decisionPoint: PlaybookDecisionPoint;
  settle: (event: DecisionWaitEvent) => boolean;
}>();

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const SECRET_KEY_RE = /(api[_-]?key|token|secret|password|authorization|credential)/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeForObservability(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice(0, 20).map(sanitizeForObservability);
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : sanitizeForObservability(v);
  }
  return out;
}

function resolveExpressionPath(
  pathExpr: string,
  scope: {
    artifacts: Record<string, unknown>;
    context: Record<string, unknown>;
    budgets: Record<string, unknown>;
  },
): { exists: boolean; value: unknown } {
  const parts = pathExpr.split('.');
  const rootName = parts[0];
  if (rootName !== 'artifacts' && rootName !== 'context' && rootName !== 'budgets') {
    return { exists: false, value: undefined };
  }
  let current: unknown = scope[rootName];
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i];
    if (!seg || FORBIDDEN_PATH_SEGMENTS.has(seg)) {
      return { exists: false, value: undefined };
    }
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, seg)) {
      return { exists: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[seg];
  }
  return { exists: current !== undefined, value: current };
}

function resolveOperand(
  operand: PlaybookExpressionOperand,
  scope: {
    artifacts: Record<string, unknown>;
    context: Record<string, unknown>;
    budgets: Record<string, unknown>;
  },
): unknown {
  if ('path' in operand) {
    return resolveExpressionPath(operand.path, scope).value;
  }
  return operand.value;
}

export function evaluatePlaybookExpression(
  expression: PlaybookExpression,
  scope: {
    artifacts: Record<string, unknown>;
    context: Record<string, unknown>;
    budgets: Record<string, unknown>;
  },
): boolean {
  switch (expression.op) {
    case 'exists':
      return resolveExpressionPath(expression.path, scope).exists;
    case 'not':
      return !evaluatePlaybookExpression(expression.arg, scope);
    case 'and':
      return expression.args.every((arg) => evaluatePlaybookExpression(arg, scope));
    case 'or':
      return expression.args.some((arg) => evaluatePlaybookExpression(arg, scope));
    case 'in': {
      const needle = resolveOperand(expression.value, scope);
      const haystack = resolveOperand(expression.set, scope);
      if (Array.isArray(haystack)) {
        return haystack.some((item) => item === needle);
      }
      if (typeof haystack === 'string' && typeof needle === 'string') {
        return haystack.includes(needle);
      }
      return false;
    }
    case 'eq':
      return resolveOperand(expression.left, scope) === resolveOperand(expression.right, scope);
    case 'neq':
      return resolveOperand(expression.left, scope) !== resolveOperand(expression.right, scope);
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const left = resolveOperand(expression.left, scope);
      const right = resolveOperand(expression.right, scope);
      if (typeof left !== 'number' || typeof right !== 'number' || Number.isNaN(left) || Number.isNaN(right)) {
        return false;
      }
      if (expression.op === 'gt') return left > right;
      if (expression.op === 'gte') return left >= right;
      if (expression.op === 'lt') return left < right;
      return left <= right;
    }
    default:
      return false;
  }
}

function persistRunSnapshot(state: PlaybookRunState): PlaybookRunState {
  const snapshot = structuredClone(state);
  runStore.set(state.runId, snapshot);
  while (runStore.size > MAX_STORED_RUNS) {
    const oldestKey = runStore.keys().next().value;
    if (!oldestKey) break;
    runStore.delete(oldestKey);
  }
  return snapshot;
}

export function getPlaybookRun(runId: string): PlaybookRunState | null {
  const found = runStore.get(runId);
  return found ? structuredClone(found) : null;
}

export function listPlaybookRuns(limit = 50): PlaybookRunState[] {
  return [...runStore.values()]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, Math.max(1, limit))
    .map((item) => structuredClone(item));
}

export async function awaitPlaybookRun(runId: string): Promise<PlaybookRunState | null> {
  const promise = runCompletionPromises.get(runId);
  if (promise) {
    return promise;
  }
  return getPlaybookRun(runId);
}

export function submitPlaybookDecision(
  runId: string,
  input: {
    decisionPointId?: string;
    optionId: string;
    actor?: string;
    rationale?: string;
  },
): { ok: boolean; error?: string; statusCode?: number; run?: PlaybookRunState } {
  const run = runStore.get(runId);
  if (!run) {
    return { ok: false, statusCode: 404, error: 'Прогон Playbook не найден.' };
  }
  const waiter = activeDecisionWaiters.get(runId);
  if (run.status !== 'waiting_decision' || !waiter) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Прогон Playbook не находится в состоянии ожидания решения (waiting_decision).',
      run: getPlaybookRun(runId) ?? undefined,
    };
  }
  if (input.decisionPointId && input.decisionPointId !== waiter.decisionPoint.id) {
    return {
      ok: false,
      statusCode: 400,
      error: `Неверный decisionPointId "${input.decisionPointId}" (ожидается "${waiter.decisionPoint.id}").`,
    };
  }
  const optionId = typeof input.optionId === 'string' ? input.optionId.trim() : '';
  const optionExists = waiter.decisionPoint.options.some((opt) => opt.id === optionId);
  if (!optionId || !optionExists) {
    return {
      ok: false,
      statusCode: 400,
      error: `Недопустимый вариант решения "${optionId}" для DecisionPoint "${waiter.decisionPoint.id}".`,
    };
  }
  const accepted = waiter.settle({
    kind: 'resolved',
    optionId,
    ...(typeof input.actor === 'string' && input.actor.trim() ? { actor: input.actor.trim() } : {}),
    ...(typeof input.rationale === 'string' && input.rationale.trim() ? { rationale: input.rationale.trim() } : {}),
  });
  if (!accepted) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Решение уже обработано (race/timeout/cancel/revoke).',
      run: getPlaybookRun(runId) ?? undefined,
    };
  }
  return { ok: true, statusCode: 200, run: getPlaybookRun(runId) ?? undefined };
}

export function revokePlaybookDecisionAccess(
  runId: string,
  reason = 'Доступ к ресурсу или проекту отозван во время ожидания DecisionPoint.',
): { ok: boolean; error?: string; statusCode?: number; run?: PlaybookRunState } {
  const run = runStore.get(runId);
  if (!run) {
    return { ok: false, statusCode: 404, error: 'Прогон Playbook не найден.' };
  }
  const waiter = activeDecisionWaiters.get(runId);
  if (run.status !== 'waiting_decision' || !waiter) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Отзыв доступа применим только к прогону в статусе waiting_decision.',
      run: getPlaybookRun(runId) ?? undefined,
    };
  }
  const accepted = waiter.settle({ kind: 'revoked', reason });
  if (!accepted) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Ожидание решения уже завершено.',
      run: getPlaybookRun(runId) ?? undefined,
    };
  }
  return { ok: true, statusCode: 200, run: getPlaybookRun(runId) ?? undefined };
}

export function cancelPlaybookRun(runId: string, reason = 'Выполнение Playbook отменено.'): boolean {
  const waiter = activeDecisionWaiters.get(runId);
  if (waiter) {
    waiter.settle({ kind: 'cancelled', reason });
  }
  const active = activeControllers.get(runId);
  if (!active) return Boolean(waiter);
  active.abort(reason);
  cancelOperation(active.operationId, reason);
  return true;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    const reason = signal.reason instanceof Error
      ? signal.reason.message
      : typeof signal.reason === 'string' && signal.reason
        ? signal.reason
        : 'Операция Playbook отменена.';
    const error = new Error(reason);
    error.name = 'AbortError';
    throw error;
  }
}

function extractExecutionActions(ctx: PlaybookPhaseContext): PlaybookExecutionAction[] {
  const rawList: unknown[] = [];
  const pushFrom = (candidate: unknown) => {
    if (Array.isArray(candidate)) rawList.push(...candidate);
    else if (isPlainObject(candidate)) rawList.push(candidate);
  };

  if (ctx.branchInput) {
    pushFrom(ctx.branchInput.executionActions);
    pushFrom(ctx.branchInput.executionAction);
  }
  pushFrom(ctx.context.executionActions);
  pushFrom(ctx.context.executionAction);
  if (isPlainObject(ctx.artifacts.execution_plan)) {
    pushFrom(ctx.artifacts.execution_plan.actions);
  }

  return rawList
    .filter((item): item is Record<string, unknown> => isPlainObject(item))
    .map((item) => {
      const actionType =
        item.type === 'write_file' || item.type === 'run_command' || item.type === 'proposal'
          ? item.type
          : 'proposal';
      return {
        type: actionType,
        path: typeof item.path === 'string' ? item.path : undefined,
        content: typeof item.content === 'string' ? item.content : undefined,
        expectedSha256:
          typeof item.expectedSha256 === 'string' || item.expectedSha256 === null
            ? item.expectedSha256
            : undefined,
        summary: typeof item.summary === 'string' ? item.summary : undefined,
        command: typeof item.command === 'string' ? item.command : undefined,
        timeoutMs: typeof item.timeoutMs === 'number' && item.timeoutMs > 0 ? item.timeoutMs : undefined,
        dryRun: item.dryRun === true,
        allowCritical: item.allowCritical === true,
        confirmationTicketId: typeof item.confirmationTicketId === 'string' ? item.confirmationTicketId : undefined,
        requireConfirmationTicket: item.requireConfirmationTicket === true,
        idempotencyKey: typeof item.idempotencyKey === 'string' ? item.idempotencyKey : undefined,
      };
    });
}

type StaticAuditSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

interface StaticAuditFinding {
  id: string;
  severity: StaticAuditSeverity;
  title: string;
  file: string;
  line: number;
  evidence: string;
  impact: string;
  recommendation: string;
}

const AUDIT_CODE_EXT_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|json|yaml|yml|md)$/i;

function prioritizeAuditFiles<T extends { path: string; sizeBytes: number }>(files: T[]): T[] {
  const rank = (filePath: string): number => {
    const lower = filePath.toLowerCase();
    if (lower === 'package.json') return 0;
    if (/^src\/|^server\//.test(lower) && /\.(?:ts|tsx|js|jsx|mjs|cjs)$/i.test(lower)) return 1;
    if (AUDIT_CODE_EXT_RE.test(lower)) return 2;
    return 3;
  };
  return [...files].sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path));
}

function inspectCodeContentForDefects(filePath: string, content: string): StaticAuditFinding[] {
  const findings: StaticAuditFinding[] = [];
  const lines = content.split(/\r?\n/);
  const rules: Array<{
    code: string;
    severity: StaticAuditSeverity;
    title: string;
    pattern: RegExp;
    impact: string;
    recommendation: string;
    skipFiles?: RegExp;
  }> = [
    {
      code: 'TLS_DISABLED',
      severity: 'critical',
      title: 'Отключена проверка TLS-сертификатов',
      pattern: /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/,
      impact: 'Соединения HTTPS уязвимы к перехвату и подмене сертификатов (MITM).',
      recommendation: 'Удалить отключение проверки TLS и использовать доверенный CA bundle.',
    },
    {
      code: 'PRIVATE_KEY_EMBEDDED',
      severity: 'critical',
      title: 'Обнаружен встроенный приватный ключ в файле проекта',
      pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      impact: 'Компрометация приватного ключа при чтении репозитория или артефактов сборки.',
      recommendation: 'Удалить ключ из репозитория, отозвать его и перенести в защищённое хранилище секретов.',
    },
    {
      code: 'CREDENTIAL_EMBEDDED',
      severity: 'critical',
      title: 'Обнаружен возможный API-ключ или токен в исходном коде',
      pattern: /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|oc_live_[A-Za-z0-9._-]{16,})\b/,
      impact: 'Утечка учётных данных может привести к несанкционированному доступу.',
      recommendation: 'Вынести секрет в переменные окружения или keyring и выполнить ротацию ключа.',
    },
    {
      code: 'DYNAMIC_EVAL',
      severity: 'high',
      title: 'Динамическое выполнение кода (eval / new Function)',
      pattern: /(?:^|[^.\w$])(?:eval|new\s+Function)\s*\(/,
      impact: 'Потенциальная инъекция кода при попадании ненадёжных данных в аргумент.',
      recommendation: 'Заменить на детерминированный парсер, маппинг или безопасный AST-интерпретатор.',
    },
    {
      code: 'DOM_HTML_INJECTION',
      severity: 'high',
      title: 'Прямая вставка HTML в DOM (dangerouslySetInnerHTML / innerHTML)',
      pattern: /dangerouslySetInnerHTML\s*=|\.innerHTML\s*=/,
      impact: 'Риск XSS при отсутствии строгой санитизации входного HTML.',
      recommendation: 'Использовать декларативный рендеринг текста или обязательную библиотеку санитизации.',
    },
    {
      code: 'SHELL_TEMPLATE_INTERP',
      severity: 'high',
      title: 'Вызов shell-команды с шаблонной строкой',
      pattern: /\bexec(?:Sync)?\s*\(\s*`[^`]*\$\{/,
      impact: 'Риск command injection при подстановке неэкранированных переменных.',
      recommendation: 'Перейти на execFile/spawn с массивом аргументов без shell: true.',
    },
    {
      code: 'EMPTY_CATCH_BLOCK',
      severity: 'low',
      title: 'Пустой блок catch скрывает исключение',
      pattern: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/,
      impact: 'Ошибки выполнения могут оставаться незамеченными при диагностике.',
      recommendation: 'Добавить обработку ошибки, явный fallback или структурированный комментарий о допустимости игнорирования.',
    },
  ];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    for (const rule of rules) {
      if (rule.skipFiles && rule.skipFiles.test(filePath)) continue;
      if (rule.pattern.test(rawLine)) {
        findings.push({
          id: `${rule.code}:${filePath}:${i + 1}`,
          severity: rule.severity,
          title: rule.title,
          file: filePath,
          line: i + 1,
          evidence: scrubTraceString(trimmed).slice(0, 220),
          impact: rule.impact,
          recommendation: rule.recommendation,
        });
      }
    }
    if (findings.length >= 25) break;
  }
  return findings;
}

function buildDefaultPhaseExecutors(
  rootDir: string,
  runtimeOptions?: { allowSideEffects?: boolean; allowCriticalActions?: boolean },
): Record<PlaybookActivityType, PlaybookPhaseExecutor> {
  return {
    analysis: async (ctx) => {
      throwIfAborted(ctx.signal);
      const confirmedReadFiles: string[] = [];
      let toolCallsUsed = 0;
      const expectsAnalysisReport = ctx.phase.expected_outputs.some((out) => out.id === 'analysis_report');
      const hasExistingManifest = isPlainObject(ctx.artifacts.context_manifest);

      if ((!hasExistingManifest || expectsAnalysisReport) && ctx.projectId) {
        const project = getProjectById(ctx.projectId);
        if (!project) {
          return {
            status: 'failed',
            summary: `Проект ${ctx.projectId} не найден.`,
            error: `Проект ${ctx.projectId} не найден.`,
          };
        }
        const canRead = isProjectToolAllowed(ctx.projectId, 'read_file');
        const limitations: string[] = [];
        let files: Array<{ path: string; language: string; sizeBytes: number }> = [];

        if (canRead && ctx.budgetsRemaining.toolCalls > 0) {
          const listRes = await executeThroughControlLayer({
            executionAttemptId: ctx.executionAttemptId ?? ctx.runId,
            snapshotId: ctx.snapshotId ?? null,
            phaseId: ctx.phase.id,
            operationId: 'fs.project.list_files',
            projectId: ctx.projectId,
            args: { projectId: ctx.projectId, limit: expectsAnalysisReport ? 80 : 40 },
            authorizationContext: {
              readOnlyPhase: ctx.phase.read_only,
              mode: ctx.phase.mode,
              allowSideEffects: false,
              allowCriticalActions: false,
              admission: ctx.admission,
            },
            budgetsRemaining: { toolCalls: Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed) },
            signal: ctx.signal,
            rootDir,
          });
          if (!listRes.idempotentReplay) toolCallsUsed += 1;
          if (listRes.status === 'cancelled') {
            return {
              status: 'cancelled',
              summary: listRes.error || 'Инвентаризация файлов отменена.',
              toolCallsUsed,
              error: listRes.error,
            };
          }
          if (listRes.ok && listRes.data && Array.isArray(listRes.data.files)) {
            files = listRes.data.files as Array<{ path: string; language: string; sizeBytes: number }>;
          } else {
            limitations.push(listRes.error || 'Control Layer не выдал список файлов проекта.');
          }
        } else if (!canRead) {
          limitations.push('Чтение файлов (read_file) отключено в настройках проекта.');
        }

        const prioritized = expectsAnalysisReport ? prioritizeAuditFiles(files) : files;
        const maxReadCount = Math.min(expectsAnalysisReport ? 12 : 5, Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed));
        const excerpts: Array<{ path: string; language: string; sizeBytes: number; preview: string }> = [];
        const allFindings: StaticAuditFinding[] = [];

        if (canRead && maxReadCount > 0) {
          for (const file of prioritized) {
            if (confirmedReadFiles.length >= maxReadCount) break;
            throwIfAborted(ctx.signal);
            if (file.sizeBytes > 256 * 1024) {
              limitations.push(`Файл ${file.path} пропущен (размер > 256 KiB).`);
              continue;
            }
            const readRes = await executeThroughControlLayer({
              executionAttemptId: ctx.executionAttemptId ?? ctx.runId,
              snapshotId: ctx.snapshotId ?? null,
              phaseId: ctx.phase.id,
              operationId: 'fs.project.read_file',
              projectId: ctx.projectId,
              args: { projectId: ctx.projectId, path: file.path },
              authorizationContext: {
                readOnlyPhase: ctx.phase.read_only,
                mode: ctx.phase.mode,
                allowSideEffects: false,
                allowCriticalActions: false,
                admission: ctx.admission,
              },
              budgetsRemaining: { toolCalls: Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed) },
              signal: ctx.signal,
              rootDir,
            });
            if (!readRes.idempotentReplay) toolCallsUsed += 1;
            if (readRes.status === 'cancelled') {
              return {
                status: 'cancelled',
                summary: readRes.error || 'Чтение файла отменено.',
                confirmedReadFiles,
                toolCallsUsed,
                error: readRes.error,
              };
            }
            if (!readRes.ok || !readRes.data) {
              if (readRes.error) limitations.push(`${file.path}: ${readRes.error}`);
              continue;
            }
            const readPath = String(readRes.data.path ?? file.path);
            const readContent = String(readRes.data.content ?? '');
            confirmedReadFiles.push(readPath);
            excerpts.push({
              path: readPath,
              language: file.language,
              sizeBytes: file.sizeBytes,
              preview: readContent.slice(0, 600),
            });
            if (expectsAnalysisReport) {
              allFindings.push(...inspectCodeContentForDefects(readPath, readContent));
            }
          }
        }

        if (files.length > confirmedReadFiles.length) {
          limitations.push(
            `Прочитано ${confirmedReadFiles.length} из ${files.length} перечисленных файлов (в рамках бюджета tool_calls).`,
          );
        }

        const contextManifest = {
          projectId: project.id,
          projectName: project.name,
          canReadFiles: canRead,
          totalListedFiles: files.length,
          inspectedFiles: confirmedReadFiles,
          excerpts,
          objective: String(ctx.context.objective ?? ''),
        };

        const analysisReport = expectsAnalysisReport
          ? {
              phaseId: ctx.phase.id,
              roleId: ctx.admission.roleId,
              objective: String(ctx.context.objective ?? ''),
              totalListedFiles: files.length,
              inspectedFilesCount: confirmedReadFiles.length,
              inspectedFiles: confirmedReadFiles,
              findings: allFindings.slice(0, 50),
              limitations,
              summary: canRead
                ? `Статический read-only аудит «${project.name}»: перечислено ${files.length} файлов, прочитано ${confirmedReadFiles.length}, найдено замечаний: ${allFindings.length}.`
                : `Инспекция проекта «${project.name}» ограничена: чтение файлов (read_file) отключено.`,
            }
          : undefined;

        return {
          status: 'completed',
          summary: analysisReport
            ? analysisReport.summary
            : canRead
              ? `Контекст проекта «${project.name}» собран: ${files.length} файлов в списке, прочитано ${confirmedReadFiles.length}.`
              : `Инспекция проекта «${project.name}» ограничена: чтение файлов (read_file) отключено.`,
          confirmedReadFiles,
          toolCallsUsed,
          artifactsPatch: {
            context_manifest: contextManifest,
            files_read: confirmedReadFiles,
            ...(analysisReport ? { analysis_report: analysisReport } : {}),
            [`phase_${ctx.phase.id}`]: analysisReport ?? contextManifest,
          },
        };
      }

      if (!hasExistingManifest) {
        const contextManifest = {
          mode: 'context-only',
          objective: String(ctx.context.objective ?? ''),
          contextKeys: Object.keys(ctx.context),
          inspectedFiles: [],
        };
        const analysisReport = expectsAnalysisReport
          ? {
              phaseId: ctx.phase.id,
              roleId: ctx.admission.roleId,
              objective: String(ctx.context.objective ?? ''),
              totalListedFiles: 0,
              inspectedFilesCount: 0,
              inspectedFiles: [],
              findings: [],
              limitations: ['Проект не привязан (context-only режим): файлы на диске не инспектировались.'],
              summary: `Анализ без привязки к проекту: файлов на диске не проверялось (ключей контекста: ${contextManifest.contextKeys.length}).`,
            }
          : undefined;
        return {
          status: 'completed',
          summary: analysisReport
            ? analysisReport.summary
            : `Контекст Playbook собран без привязки к проекту (ключей: ${contextManifest.contextKeys.length}).`,
          confirmedReadFiles: [],
          toolCallsUsed: 0,
          artifactsPatch: {
            context_manifest: contextManifest,
            files_read: [],
            ...(analysisReport ? { analysis_report: analysisReport } : {}),
            [`phase_${ctx.phase.id}`]: analysisReport ?? contextManifest,
          },
        };
      }

      // Analytical evaluation over context_manifest
      const manifest = ctx.artifacts.context_manifest as Record<string, unknown>;
      const inspected = Array.isArray(manifest.inspectedFiles)
        ? manifest.inspectedFiles.filter((p): p is string => typeof p === 'string')
        : [];
      const analysisSummary = {
        phaseId: ctx.phase.id,
        roleId: ctx.admission.roleId,
        objective: String(ctx.context.objective ?? ''),
        inspectedFilesCount: inspected.length,
        inspectedFiles: inspected,
        observations: [
          inspected.length > 0
            ? `Проверено файлов проекта: ${inspected.length} (${inspected.slice(0, 5).join(', ')}).`
            : 'Файлы проекта не читались (context-only режим или read_file отключён).',
          `Активная цель: ${String(ctx.context.objective ?? 'не указана')}.`,
        ],
      };

      return {
        status: 'completed',
        summary: `Анализ завершён (${ctx.admission.roleId}): обработано файлов — ${inspected.length}.`,
        confirmedReadFiles: [],
        toolCallsUsed: 0,
        artifactsPatch: {
          analysis_summary: analysisSummary,
          [`phase_${ctx.phase.id}`]: analysisSummary,
        },
      };
    },

    execution: async (ctx) => {
      throwIfAborted(ctx.signal);
      const actions = extractExecutionActions(ctx);
      const mutatingActions = actions.filter((a) => !a.dryRun && (a.type === 'write_file' || a.type === 'run_command'));

      // Safe default when no side-effecting actions requested: structured dry-run proposal + execution_report
      if (mutatingActions.length === 0) {
        const proposals = actions.length > 0
          ? actions
          : [{ type: 'proposal', summary: ctx.handoff.objective, dryRun: true }];
        const executionReport = {
          phaseId: ctx.phase.id,
          roleId: ctx.admission.roleId,
          mode: 'dry_run_proposal' as const,
          status: 'completed' as const,
          summary: `Подготовлен контролируемый план выполнения (dry-run proposal) для фазы "${ctx.phase.name}" без прямых мутаций ФС.`,
          appliedActions: [],
          proposals,
          confirmedWrittenFiles: [],
          confirmedChecks: [],
        };
        return {
          status: 'completed',
          summary: executionReport.summary,
          confirmedReadFiles: [],
          confirmedWrittenFiles: [],
          confirmedChecks: [],
          toolCallsUsed: 0,
          artifactsPatch: {
            execution_report: executionReport,
            [`phase_${ctx.phase.id}`]: executionReport,
          },
        };
      }

      if (!runtimeOptions?.allowSideEffects) {
        // Record blocked attempt in Decision Trace via Control Layer before returning
        const firstMut = mutatingActions[0];
        const opId = firstMut.type === 'write_file' ? 'fs.project.write_file' : 'process.project.exec';
        await executeThroughControlLayer({
          executionAttemptId: ctx.executionAttemptId ?? ctx.runId,
          snapshotId: ctx.snapshotId ?? null,
          phaseId: ctx.phase.id,
          operationId: opId,
          projectId: ctx.projectId,
          args: {
            projectId: ctx.projectId ?? '',
            ...(firstMut.path ? { path: firstMut.path } : {}),
            ...(firstMut.content !== undefined ? { content: firstMut.content } : {}),
            ...(firstMut.command ? { command: firstMut.command } : {}),
          },
          authorizationContext: {
            readOnlyPhase: ctx.phase.read_only,
            mode: ctx.phase.mode,
            allowSideEffects: false,
            allowCriticalActions: false,
            revokedResources: Array.isArray(ctx.context.__revokedResources)
              ? (ctx.context.__revokedResources as string[])
              : undefined,
            admission: ctx.admission,
          },
          signal: ctx.signal,
          rootDir,
        });
        return {
          status: 'blocked',
          summary: `Control Layer заблокировал мутирующие действия фазы "${ctx.phase.id}": требуется явное разрешение allowSideEffects.`,
          error: 'Побочные эффекты execution заблокированы (allowSideEffects=false).',
        };
      }

      const appliedActions: Array<Record<string, unknown>> = [];
      const proposals: Array<Record<string, unknown>> = [];
      const confirmedWrittenFiles: string[] = [];
      const confirmedChecks: Array<{ command: string; exitCode: number }> = [];
      const workerChecks: WorkerResultContract['checks'] = [];
      let toolCallsUsed = 0;

      const revokedResources = Array.isArray(ctx.context.__revokedResources)
        ? (ctx.context.__revokedResources as string[])
        : undefined;
      const contextHash = computeCanonicalHash({
        projectId: ctx.projectId ?? null,
        phaseId: ctx.phase.id,
        mode: ctx.phase.mode,
        objective: ctx.handoff.objective,
      });

      for (const action of actions) {
        throwIfAborted(ctx.signal);

        if (action.type === 'proposal' || action.dryRun) {
          proposals.push({ ...action, dryRun: true });
          continue;
        }

        const operationId = action.type === 'write_file' ? 'fs.project.write_file' : 'process.project.exec';
        const args: Record<string, unknown> =
          action.type === 'write_file'
            ? {
                projectId: ctx.projectId ?? '',
                path: typeof action.path === 'string' ? action.path.trim() : '',
                content: action.content,
                summary: action.summary || `Playbook ${ctx.playbook.id} (${ctx.phase.id})`,
                ...(action.expectedSha256 !== undefined ? { expectedSha256: action.expectedSha256 } : {}),
              }
            : {
                projectId: ctx.projectId ?? '',
                command: typeof action.command === 'string' ? action.command.trim() : '',
                ...(action.timeoutMs !== undefined ? { timeoutMs: action.timeoutMs } : {}),
              };

        const clResult = await executeThroughControlLayer({
          executionAttemptId: ctx.executionAttemptId ?? ctx.runId,
          snapshotId: ctx.snapshotId ?? null,
          phaseId: ctx.phase.id,
          operationId,
          projectId: ctx.projectId,
          args,
          contextHash,
          authorizationContext: {
            readOnlyPhase: ctx.phase.read_only,
            mode: ctx.phase.mode,
            allowSideEffects: runtimeOptions?.allowSideEffects === true,
            allowCriticalActions: action.allowCritical === true && runtimeOptions?.allowCriticalActions === true,
            revokedResources,
            admission: ctx.admission,
          },
          confirmationTicketId: action.confirmationTicketId,
          requireConfirmationTicket: action.requireConfirmationTicket,
          idempotencyKey: action.idempotencyKey,
          budgetsRemaining: {
            toolCalls: Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed),
          },
          signal: ctx.signal,
          rootDir,
          summary: action.summary || `Playbook ${ctx.playbook.id} (${ctx.phase.id})`,
        });

        if (clResult.ok && !clResult.idempotentReplay) {
          toolCallsUsed += 1;
        } else if (!clResult.ok && (action.type === 'run_command' && clResult.data && typeof clResult.data.exitCode === 'number')) {
          toolCallsUsed += 1;
        }

        if (!clResult.ok) {
          if (clResult.status === 'cancelled') {
            return {
              status: 'cancelled',
              summary: clResult.error || `Операция ${operationId} отменена.`,
              confirmedWrittenFiles,
              confirmedChecks,
              toolCallsUsed,
              ...(workerChecks.length > 0 ? { workerResult: { checks: workerChecks } } : {}),
              error: clResult.error || 'Операция отменена.',
            };
          }

          if (action.type === 'run_command' && clResult.data && typeof clResult.data.exitCode === 'number') {
            const cmdStr = String(clResult.data.command ?? action.command ?? '');
            const exitCode = Number(clResult.data.exitCode);
            const timedOut = clResult.data.timedOut === true;
            confirmedChecks.push({ command: cmdStr, exitCode });
            workerChecks.push({
              command: cmdStr,
              status: 'failed',
              exitCode,
              output: String(clResult.data.stdout || clResult.data.stderr || '').slice(0, 500),
            });
            appliedActions.push({
              type: 'run_command',
              command: cmdStr,
              exitCode,
              timedOut,
              cancelled: false,
              durationMs: Number(clResult.data.durationMs ?? clResult.durationMs),
              stdout: String(clResult.data.stdout ?? '').slice(0, 500),
              stderr: String(clResult.data.stderr ?? '').slice(0, 500),
            });
            const failMsg = clResult.error || `Команда "${cmdStr}" завершилась с exitCode=${exitCode}.`;
            const failReport = {
              phaseId: ctx.phase.id,
              roleId: ctx.admission.roleId,
              mode: 'executed' as const,
              status: 'failed' as const,
              summary: failMsg,
              appliedActions,
              proposals,
              confirmedWrittenFiles,
              confirmedChecks,
            };
            return {
              status: 'failed',
              summary: failMsg,
              confirmedWrittenFiles,
              confirmedChecks,
              toolCallsUsed,
              workerResult: { checks: workerChecks },
              artifactsPatch: {
                execution_report: failReport,
                [`phase_${ctx.phase.id}`]: failReport,
              },
              error: failMsg,
            };
          }

          const mappedStatus = clResult.status === 'failed' ? 'failed' : 'blocked';
          return {
            status: mappedStatus,
            summary: clResult.error || `Control Layer отклонил ${operationId}.`,
            confirmedWrittenFiles,
            confirmedChecks,
            toolCallsUsed,
            error: clResult.error || `Control Layer отклонил ${operationId}.`,
          };
        }

        if (action.type === 'write_file' && clResult.data) {
          const writtenPath = String(clResult.data.path ?? '');
          if (writtenPath) confirmedWrittenFiles.push(writtenPath);
          appliedActions.push({
            type: 'write_file',
            path: writtenPath,
            existedBefore: Boolean(clResult.data.existedBefore),
            verified: Boolean(clResult.data.verified),
            idempotentReplay: clResult.idempotentReplay,
          });
        } else if (action.type === 'run_command' && clResult.data) {
          const cmdStr = String(clResult.data.command ?? '');
          const exitCode = Number(clResult.data.exitCode ?? 0);
          confirmedChecks.push({ command: cmdStr, exitCode });
          workerChecks.push({
            command: cmdStr,
            status: 'passed',
            exitCode,
            output: String(clResult.data.stdout || clResult.data.stderr || '').slice(0, 500),
          });
          appliedActions.push({
            type: 'run_command',
            command: cmdStr,
            exitCode,
            timedOut: Boolean(clResult.data.timedOut),
            cancelled: Boolean(clResult.data.cancelled),
            durationMs: Number(clResult.data.durationMs ?? clResult.durationMs),
            stdout: String(clResult.data.stdout ?? '').slice(0, 500),
            stderr: String(clResult.data.stderr ?? '').slice(0, 500),
            idempotentReplay: clResult.idempotentReplay,
          });
        }
      }

      const executionReport = {
        phaseId: ctx.phase.id,
        roleId: ctx.admission.roleId,
        mode: 'executed' as const,
        status: 'completed' as const,
        summary: `Control Layer выполнил шагов: ${appliedActions.length} (записано файлов: ${confirmedWrittenFiles.length}, проверок: ${confirmedChecks.length}).`,
        appliedActions,
        proposals,
        confirmedWrittenFiles,
        confirmedChecks,
      };

      return {
        status: 'completed',
        summary: executionReport.summary,
        confirmedReadFiles: [],
        confirmedWrittenFiles,
        confirmedChecks,
        toolCallsUsed,
        workerResult: { checks: workerChecks },
        artifactsPatch: {
          execution_report: executionReport,
          written_files: confirmedWrittenFiles,
          [`phase_${ctx.phase.id}`]: executionReport,
        },
      };
    },

    verification: async (ctx) => {
      throwIfAborted(ctx.signal);
      const expectsTestReport = ctx.phase.expected_outputs.some((out) => out.id === 'test_report');
      const expectsReviewReport = ctx.phase.expected_outputs.some((out) => out.id === 'review_report');

      if (expectsTestReport) {
        const confirmedReadFiles: string[] = [];
        const confirmedChecks: Array<{ command: string; exitCode: number }> = [];
        const workerChecks: WorkerResultContract['checks'] = [];
        const commands: Array<{
          command: string;
          status: 'passed' | 'failed' | 'skipped' | 'blocked';
          exitCode: number | null;
          durationMs: number | null;
          output: string;
          readOnlyVerified: boolean;
          reason?: string;
        }> = [];
        const limitations: string[] = [];
        let toolCallsUsed = 0;

        let candidateCommand =
          typeof ctx.context.testCommand === 'string' && ctx.context.testCommand.trim()
            ? ctx.context.testCommand.trim()
            : typeof ctx.context.command === 'string' && ctx.context.command.trim()
              ? ctx.context.command.trim()
              : '';
        let discoveredTestScript = '';

        if (ctx.projectId && isProjectToolAllowed(ctx.projectId, 'read_file') && ctx.budgetsRemaining.toolCalls > 0) {
          const pkgRes = await executeThroughControlLayer({
            executionAttemptId: ctx.executionAttemptId ?? ctx.runId,
            snapshotId: ctx.snapshotId ?? null,
            phaseId: ctx.phase.id,
            operationId: 'fs.project.read_file',
            projectId: ctx.projectId,
            args: { projectId: ctx.projectId, path: 'package.json' },
            authorizationContext: {
              readOnlyPhase: ctx.phase.read_only,
              mode: ctx.phase.mode,
              allowSideEffects: false,
              allowCriticalActions: false,
              admission: ctx.admission,
            },
            budgetsRemaining: { toolCalls: Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed) },
            signal: ctx.signal,
            rootDir,
          });
          if (!pkgRes.idempotentReplay) toolCallsUsed += 1;
          if (pkgRes.ok && pkgRes.data && typeof pkgRes.data.content === 'string') {
            confirmedReadFiles.push(String(pkgRes.data.path ?? 'package.json'));
            try {
              const pkgJson = JSON.parse(pkgRes.data.content) as { scripts?: Record<string, unknown> };
              if (pkgJson.scripts && typeof pkgJson.scripts.test === 'string') {
                discoveredTestScript = pkgJson.scripts.test.trim();
              }
            } catch {
              limitations.push('Не удалось распарсить package.json для обнаружения тестового скрипта.');
            }
          }
        }

        if (!candidateCommand && ctx.context.runTests !== false && discoveredTestScript) {
          if (/no test specified/i.test(discoveredTestScript)) {
            limitations.push('В package.json отсутствует настроенный скрипт test (no test specified).');
          } else {
            candidateCommand = 'npm test';
          }
        }

        if (!candidateCommand) {
          if (limitations.length === 0) {
            limitations.push(
              ctx.projectId
                ? 'Подтверждённая read-only тестовая команда не задана и не обнаружена в проекте.'
                : 'Проект не подключён (context-only режим): запуск тестов пропущен.',
            );
          }
          const testReport = {
            phaseId: ctx.phase.id,
            roleId: ctx.admission.roleId,
            status: 'skipped' as const,
            commands,
            limitations,
            summary: `Выполнение тестов пропущено: ${limitations[0]}`,
          };
          return {
            status: 'completed',
            summary: testReport.summary,
            confirmedReadFiles,
            confirmedChecks,
            toolCallsUsed,
            artifactsPatch: {
              test_report: testReport,
              [`phase_${ctx.phase.id}`]: testReport,
            },
          };
        }

        const cmdSafety = validateReadOnlyAuditCommand(candidateCommand);
        const canExecProjectCommand = Boolean(ctx.projectId && isProjectToolAllowed(ctx.projectId, 'run_command'));
        const canRunVerifiedSideEffect = runtimeOptions?.allowSideEffects === true;

        if (!cmdSafety.safe) {
          // Record the policy block through Control Layer in Decision Trace without executing
          if (ctx.projectId) {
            await executeThroughControlLayer({
              executionAttemptId: ctx.executionAttemptId ?? ctx.runId,
              snapshotId: ctx.snapshotId ?? null,
              phaseId: ctx.phase.id,
              operationId: 'process.project.exec',
              projectId: ctx.projectId,
              args: { projectId: ctx.projectId, command: candidateCommand },
              authorizationContext: {
                readOnlyPhase: ctx.phase.read_only,
                readOnlyVerifiedCommand: false,
                mode: ctx.phase.mode,
                allowSideEffects: false,
                allowCriticalActions: false,
                admission: ctx.admission,
              },
              budgetsRemaining: { toolCalls: Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed) },
              signal: ctx.signal,
              rootDir,
            });
          }
          limitations.push(`Команда "${candidateCommand}" заблокирована: ${cmdSafety.reason}`);
          commands.push({
            command: candidateCommand,
            status: 'blocked',
            exitCode: null,
            durationMs: null,
            output: '',
            readOnlyVerified: false,
            reason: cmdSafety.reason,
          });
          const testReport = {
            phaseId: ctx.phase.id,
            roleId: ctx.admission.roleId,
            status: 'blocked' as const,
            commands,
            limitations,
            summary: `Команда проверки отклонена политикой read-only аудита: ${cmdSafety.reason}`,
          };
          return {
            status: ctx.context.strictTestExecution === true ? 'blocked' : 'completed',
            summary: testReport.summary,
            confirmedReadFiles,
            confirmedChecks,
            toolCallsUsed,
            artifactsPatch: {
              test_report: testReport,
              [`phase_${ctx.phase.id}`]: testReport,
            },
            ...(ctx.context.strictTestExecution === true ? { error: testReport.summary } : {}),
          };
        }

        if (!canExecProjectCommand || !canRunVerifiedSideEffect) {
          const blockReason = !canExecProjectCommand
            ? 'Инструмент run_command отключён в настройках проекта.'
            : 'Запуск проверочной команды требует разрешения allowSideEffects=true.';
          limitations.push(blockReason);
          commands.push({
            command: cmdSafety.normalizedCommand,
            status: 'blocked',
            exitCode: null,
            durationMs: null,
            output: '',
            readOnlyVerified: true,
            reason: blockReason,
          });
          const testReport = {
            phaseId: ctx.phase.id,
            roleId: ctx.admission.roleId,
            status: 'blocked' as const,
            commands,
            limitations,
            summary: `Read-only проверка "${cmdSafety.normalizedCommand}" не запущена: ${blockReason}`,
          };
          return {
            status: 'completed',
            summary: testReport.summary,
            confirmedReadFiles,
            confirmedChecks,
            toolCallsUsed,
            artifactsPatch: {
              test_report: testReport,
              [`phase_${ctx.phase.id}`]: testReport,
            },
          };
        }

        const clTestRes = await executeThroughControlLayer({
          executionAttemptId: ctx.executionAttemptId ?? ctx.runId,
          snapshotId: ctx.snapshotId ?? null,
          phaseId: ctx.phase.id,
          operationId: 'process.project.exec',
          projectId: ctx.projectId,
          args: {
            projectId: ctx.projectId ?? '',
            command: cmdSafety.normalizedCommand,
            timeoutMs: typeof ctx.context.testTimeoutMs === 'number' ? ctx.context.testTimeoutMs : 30_000,
          },
          authorizationContext: {
            readOnlyPhase: ctx.phase.read_only,
            readOnlyVerifiedCommand: true,
            mode: ctx.phase.mode,
            allowSideEffects: true,
            allowCriticalActions: false,
            admission: ctx.admission,
          },
          budgetsRemaining: { toolCalls: Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed) },
          signal: ctx.signal,
          rootDir,
          summary: `Code Audit read-only test verification (${ctx.phase.id})`,
        });

        if (clTestRes.status === 'cancelled') {
          return {
            status: 'cancelled',
            summary: clTestRes.error || 'Выполнение проверочных тестов отменено.',
            confirmedReadFiles,
            confirmedChecks,
            toolCallsUsed,
            error: clTestRes.error,
          };
        }

        if (clTestRes.data && typeof clTestRes.data.exitCode === 'number') {
          if (!clTestRes.idempotentReplay) toolCallsUsed += 1;
          const cmdStr = String(clTestRes.data.command ?? cmdSafety.normalizedCommand);
          const exitCode = Number(clTestRes.data.exitCode);
          const stdout = String(clTestRes.data.stdout ?? '');
          const stderr = String(clTestRes.data.stderr ?? '');
          const combinedOutput = [stdout, stderr].filter(Boolean).join('\n').slice(0, 2000);
          const passed = clTestRes.ok && exitCode === 0;
          confirmedChecks.push({ command: cmdStr, exitCode });
          workerChecks.push({
            command: cmdStr,
            status: passed ? 'passed' : 'failed',
            exitCode,
            output: combinedOutput.slice(0, 500),
          });
          commands.push({
            command: cmdStr,
            status: passed ? 'passed' : 'failed',
            exitCode,
            durationMs: Number(clTestRes.data.durationMs ?? clTestRes.durationMs),
            output: scrubTraceString(combinedOutput),
            readOnlyVerified: true,
          });
          if (!passed) {
            limitations.push(`Проверочная команда "${cmdStr}" завершилась с exitCode=${exitCode}.`);
          }
          const testReport = {
            phaseId: ctx.phase.id,
            roleId: ctx.admission.roleId,
            status: passed ? ('passed' as const) : ('failed' as const),
            commands,
            limitations,
            summary: passed
              ? `Read-only проверка "${cmdStr}" успешно пройдена (exitCode=0).`
              : `Read-only проверка "${cmdStr}" выявила падение (exitCode=${exitCode}).`,
          };
          return {
            status: 'completed',
            summary: testReport.summary,
            confirmedReadFiles,
            confirmedChecks,
            toolCallsUsed,
            workerResult: { checks: workerChecks },
            artifactsPatch: {
              test_report: testReport,
              [`phase_${ctx.phase.id}`]: testReport,
            },
          };
        }

        const fallbackReason = clTestRes.error || 'Control Layer не допустил запуск проверочной команды.';
        limitations.push(fallbackReason);
        commands.push({
          command: cmdSafety.normalizedCommand,
          status: 'blocked',
          exitCode: null,
          durationMs: clTestRes.durationMs,
          output: '',
          readOnlyVerified: true,
          reason: fallbackReason,
        });
        const blockedTestReport = {
          phaseId: ctx.phase.id,
          roleId: ctx.admission.roleId,
          status: 'blocked' as const,
          commands,
          limitations,
          summary: `Запуск проверки "${cmdSafety.normalizedCommand}" заблокирован: ${fallbackReason}`,
        };
        return {
          status: 'completed',
          summary: blockedTestReport.summary,
          confirmedReadFiles,
          confirmedChecks,
          toolCallsUsed,
          artifactsPatch: {
            test_report: blockedTestReport,
            [`phase_${ctx.phase.id}`]: blockedTestReport,
          },
        };
      }

      if (expectsReviewReport) {
        const analysisReport = isPlainObject(ctx.artifacts.analysis_report) ? ctx.artifacts.analysis_report : null;
        const testReport = isPlainObject(ctx.artifacts.test_report) ? ctx.artifacts.test_report : null;
        const filesRead = Array.isArray(ctx.artifacts.files_read)
          ? ctx.artifacts.files_read.filter((p): p is string => typeof p === 'string')
          : [];
        const verifiedFileSet = new Set(filesRead);

        const rawFindings = analysisReport && Array.isArray(analysisReport.findings)
          ? (analysisReport.findings as Array<Record<string, unknown>>)
          : [];
        const confirmedDefects: Array<Record<string, unknown>> = [];
        const falsePositivesFiltered: Array<Record<string, unknown>> = [];
        const severityWeight: Record<string, number> = {
          critical: 5,
          high: 4,
          medium: 3,
          low: 2,
          info: 1,
        };

        for (const item of rawFindings) {
          const fileRef = typeof item.file === 'string' ? item.file : '';
          const evidence = typeof item.evidence === 'string' ? item.evidence.trim() : '';
          if (!fileRef || !verifiedFileSet.has(fileRef) || !evidence) {
            falsePositivesFiltered.push({
              ...item,
              filterReason: !fileRef || !verifiedFileSet.has(fileRef)
                ? 'Файл не подтверждён в списке реально прочитанных файлов (files_read).'
                : 'Отсутствует подтверждающий фрагмент evidence.',
            });
          } else {
            confirmedDefects.push(item);
          }
        }

        confirmedDefects.sort(
          (a, b) =>
            (severityWeight[String(b.severity ?? 'info')] ?? 0) -
            (severityWeight[String(a.severity ?? 'info')] ?? 0),
        );

        const hypothesesAndRisks: string[] = [];
        const residualRisks: string[] = [];
        const priorities: string[] = [];

        const analysisLimitations = analysisReport && Array.isArray(analysisReport.limitations)
          ? analysisReport.limitations.filter((x): x is string => typeof x === 'string')
          : [];
        const testLimitations = testReport && Array.isArray(testReport.limitations)
          ? testReport.limitations.filter((x): x is string => typeof x === 'string')
          : [];
        const testStatus = testReport && typeof testReport.status === 'string' ? testReport.status : 'missing';

        for (const lim of analysisLimitations) {
          residualRisks.push(lim);
        }
        if (testStatus === 'skipped' || testStatus === 'blocked') {
          hypothesesAndRisks.push(`Тестовое покрытие не подтверждено выполнением (status=${testStatus}).`);
          residualRisks.push(...testLimitations);
        } else if (testStatus === 'failed') {
          priorities.push('P0: Устранить падение автотестов, зафиксированное в test_report.');
        }

        for (const defect of confirmedDefects) {
          const sev = String(defect.severity ?? 'medium');
          const prefix = sev === 'critical' || sev === 'high' ? 'P0/P1' : 'P2';
          priorities.push(`${prefix}: ${String(defect.title ?? 'Дефект')} (${String(defect.file)}:${String(defect.line ?? '?')})`);
        }
        if (priorities.length === 0) {
          priorities.push('Критических подтверждённых дефектов по проверенным файлам не обнаружено.');
        }
        if (residualRisks.length === 0) {
          residualRisks.push('В проверенном read-only контуре непокрытых ограничений не зафиксировано.');
        }

        const completenessPassed = Boolean(analysisReport && testReport);
        const reportLines = [
          `## Code Audit — Итоговый отчёт (\`${ctx.playbook.id}\` v${ctx.playbook.version})`,
          `- Run ID: \`${ctx.runId}\``,
          `- Цель: ${String(ctx.context.objective ?? 'не указана')}`,
          `- Проверено файлов (read-only): **${filesRead.length}**`,
          `- Подтверждённых дефектов: **${confirmedDefects.length}** (отфильтровано ложных/неподтверждённых: **${falsePositivesFiltered.length}**)`,
          `- Статус тестов: **${testStatus}**`,
          `- Приоритеты:`,
          ...priorities.slice(0, 8).map((p) => `  - ${p}`),
          `- Остаточные риски и ограничения:`,
          ...residualRisks.slice(0, 8).map((r) => `  - ${r}`),
        ];
        const finalReport = reportLines.join('\n');

        const reviewReport = {
          phaseId: ctx.phase.id,
          roleId: ctx.admission.roleId,
          completenessPassed,
          confirmedDefects,
          hypothesesAndRisks,
          falsePositivesFiltered,
          priorities,
          residualRisks,
          summary: `Ревью аудита (${ctx.admission.roleId}): подтверждено дефектов ${confirmedDefects.length}, отфильтровано ${falsePositivesFiltered.length}, тест-статус ${testStatus}.`,
          finalReport,
        };

        return {
          status: completenessPassed ? 'completed' : 'failed',
          summary: reviewReport.summary,
          confirmedReadFiles: [],
          toolCallsUsed: 0,
          artifactsPatch: {
            verification_passed: completenessPassed,
            review_report: reviewReport,
            final_report: finalReport,
            [`phase_${ctx.phase.id}`]: reviewReport,
          },
          ...(completenessPassed ? {} : { error: 'Недостаточно обязательных артефактов Code Audit (analysis_report / test_report).' }),
        };
      }

      const manifest = isPlainObject(ctx.artifacts.context_manifest) ? ctx.artifacts.context_manifest : null;
      const analysis = isPlainObject(ctx.artifacts.analysis_summary) ? ctx.artifacts.analysis_summary : null;
      const filesRead = Array.isArray(ctx.artifacts.files_read)
        ? ctx.artifacts.files_read.filter((p): p is string => typeof p === 'string')
        : [];

      const verificationPassed = Boolean(manifest || analysis || Object.keys(ctx.artifacts).length > 0);
      const reportLines = [
        `## Итоговый отчёт Playbook: ${ctx.playbook.name} (\`${ctx.playbook.id}\` v${ctx.playbook.version})`,
        `- Run ID: \`${ctx.runId}\``,
        `- Цель: ${String(ctx.context.objective ?? 'не указана')}`,
        `- Подтверждённых прочитанных файлов: **${filesRead.length}**`,
        ...(filesRead.length > 0 ? [`- Файлы: ${filesRead.map((f) => `\`${f}\``).join(', ')}`] : []),
        `- Статус верификации: **${verificationPassed ? 'passed' : 'failed'}**`,
      ];
      const finalReport = reportLines.join('\n');

      // Ensure knowledgeRoot reference stays valid for approved protocol tracking
      let protocolVersion = '1.0.0';
      try {
        const doc = readApprovedKnowledgeDocument(path.join(rootDir, 'docs', 'knowledge'), 'protocol.worker-result');
        protocolVersion = doc.version;
      } catch {
        // Optional metadata lookup
      }

      return {
        status: verificationPassed ? 'completed' : 'failed',
        summary: verificationPassed
          ? `Верификация пройдена (protocol.worker-result v${protocolVersion}): артефакты подтверждены.`
          : 'Верификация не пройдена: отсутствуют обязательные артефакты предыдущих фаз.',
        confirmedReadFiles: [],
        toolCallsUsed: 0,
        artifactsPatch: {
          verification_passed: verificationPassed,
          final_report: finalReport,
          [`phase_${ctx.phase.id}`]: {
            verificationPassed,
            checkedKeys: Object.keys(ctx.artifacts),
          },
        },
        ...(verificationPassed ? {} : { error: 'Недостаточно артефактов для завершения верификации.' }),
      };
    },
  };
}

function mapTerminalToOpStatus(status: PlaybookTerminalOutcome): 'completed' | 'failed' | 'cancelled' {
  if (status === 'completed') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  return 'failed';
}

function isTerminalOutcome(target: string): target is PlaybookTerminalOutcome {
  return target === 'partial' || isPlaybookTerminalState(target);
}

function buildExpressionScope(
  playbook: PlaybookDefinition,
  state: PlaybookRunState,
): {
  artifacts: Record<string, unknown>;
  context: Record<string, unknown>;
  budgets: Record<string, unknown>;
} {
  return {
    artifacts: state.artifacts,
    context: state.context,
    budgets: {
      ...playbook.budgets,
      used_phases: state.budgetsUsed.phasesExecuted,
      used_tool_calls: state.budgetsUsed.toolCalls,
      used_tokens: state.budgetsUsed.tokensUsed,
      retries_used: state.budgetsUsed.retriesUsed,
      remaining_phases: Math.max(0, state.budgets.maxPhases - state.budgetsUsed.phasesExecuted),
      remaining_tool_calls: Math.max(0, state.budgets.maxToolCalls - state.budgetsUsed.toolCalls),
      remaining_tokens: Math.max(0, state.budgets.maxTokens - state.budgetsUsed.tokensUsed),
      remaining_retries: Math.max(0, state.budgets.maxRetries - state.budgetsUsed.retriesUsed),
    },
  };
}

export async function runPlaybook(input: RunPlaybookInput): Promise<PlaybookRunState> {
  const rootDir = input.rootDir ?? process.cwd();
  const runId = `pb-run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const executionAttemptId = runId;
  const project = input.projectId ? getProjectById(input.projectId) : undefined;
  if (input.projectId && !project) {
    recordPreflightRefusal({
      execution_attempt_id: executionAttemptId,
      decision: `Preflight refusal: проект "${input.projectId}" не найден.`,
      failure_code: 'validation_failure',
      policy_checks: [{ gate: 'preflight', outcome: 'fail', rule_id: 'project.exists', reason: `Проект ${input.projectId} не найден.` }],
    });
    throw new Error(`Проект ${input.projectId} не найден.`);
  }

  const validation = validatePlaybook(input.playbook, {
    rootDir,
    projectAllowedTools: project?.allowedTools,
    roleProfiles: input.roleProfiles,
    strictAdmission: false,
    payloadSchemas: input.payloadSchemas,
    strictSchemaRef: input.strictSchemaRef === true,
  });

  if (!validation.ok || !validation.playbook) {
    recordPreflightRefusal({
      execution_attempt_id: executionAttemptId,
      decision: `Preflight refusal: Playbook не прошёл валидацию (${validation.errors.join('; ')}).`,
      failure_code: 'validation_failure',
      policy_checks: [{ gate: 'preflight', outcome: 'fail', rule_id: 'playbook.validate', reason: validation.errors.join('; ') }],
      projectId: input.projectId,
    });
    throw new Error(`Playbook не прошёл валидацию: ${validation.errors.join('; ')}`);
  }

  const playbook = validation.playbook;
  const rootOpId = `playbook-${runId}`;
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  const initialContext: Record<string, unknown> = {
    ...(isPlainObject(input.context) ? input.context : {}),
    ...(isPlainObject(input.inputs) ? input.inputs : {}),
  };

  // Apply defaults for declared inputs
  for (const spec of playbook.inputs) {
    if (initialContext[spec.id] === undefined && Object.hasOwn(spec, 'default_value')) {
      initialContext[spec.id] = spec.default_value;
    }
  }

  const initialArtifacts: Record<string, unknown> = isPlainObject(input.initialArtifacts)
    ? { ...input.initialArtifacts }
    : {};

  const resolvedIntent = resolveExecutionIntent({
    objective: typeof initialContext.objective === 'string' ? initialContext.objective : playbook.description,
    explicitIntent: playbook.intent,
  });
  const playbookSelection = selectPlaybookForIntent({
    intent: resolvedIntent.intent,
    candidates: [playbook],
  });

  // Build immutable pre-run Execution Snapshot (without prematurely locking agent_choice / system_choice)
  const executionSnapshot = createPlaybookExecutionSnapshot(playbook, {
    projectAllowedTools: project?.allowedTools,
    roleProfiles: input.roleProfiles,
  });
  const snapshotCandidatesSummary: Record<string, Array<{ roleId: string; specialization: string }>> = {};
  for (const [pId, list] of Object.entries(executionSnapshot.candidatesByPhase)) {
    snapshotCandidatesSummary[pId] = list.map((c) => ({
      roleId: c.roleId,
      specialization: c.specialization,
    }));
  }

  const sysCfg = readCurrentSystemConfig();
  const occLimits = readOccConfig().orchestrationLimits;
  const effectiveMaxPhases = sysCfg.unlimited.playbookMaxPhases
    ? 1_000_000
    : sysCfg.playbookMaxPhases !== 24
      ? Math.min(playbook.budgets.max_phases, Math.max(1, sysCfg.playbookMaxPhases))
      : Math.min(playbook.budgets.max_phases, Math.max(1, occLimits.playbookDefaultMaxPhases));
  const effectiveMaxToolCalls = sysCfg.unlimited.playbookMaxToolCalls
    ? 1_000_000
    : sysCfg.playbookMaxToolCalls !== 25
      ? Math.min(playbook.budgets.max_tool_calls, Math.max(1, sysCfg.playbookMaxToolCalls))
      : Math.min(playbook.budgets.max_tool_calls, Math.max(1, occLimits.playbookDefaultMaxToolCalls));
  const effectiveMaxDurationMs = sysCfg.unlimited.playbookMaxDurationMs
    ? 86_400_000
    : sysCfg.playbookMaxDurationMs !== 120000
      ? Math.min(playbook.budgets.max_duration_ms, Math.max(1000, sysCfg.playbookMaxDurationMs))
      : Math.min(playbook.budgets.max_duration_ms, Math.max(1000, occLimits.playbookDefaultMaxDurationMs));

  const state: PlaybookRunState = {
    runId,
    executionAttemptId,
    playbookId: playbook.id,
    playbookVersion: playbook.version,
    operationId: rootOpId,
    parentOperationId: input.parentOperationId,
    projectId: input.projectId,
    status: 'running',
    intentResolution: resolvedIntent,
    currentPhaseId: playbook.entry_phase_id,
    snapshot: {
      snapshotId: executionSnapshot.snapshotId,
      createdAt: executionSnapshot.createdAt,
      candidatesByPhase: snapshotCandidatesSummary,
    },
    runtimeResolutions: [],
    phaseHistory: [],
    transitionsHistory: [],
    decisionHistory: [],
    pendingDecision: null,
    escalations: [],
    context: initialContext,
    artifacts: initialArtifacts,
    budgets: {
      maxPhases: effectiveMaxPhases,
      maxToolCalls: effectiveMaxToolCalls,
      maxTokens: playbook.budgets.max_tokens,
      maxDurationMs: effectiveMaxDurationMs,
      maxRetries: playbook.budgets.max_retries,
    },
    budgetsUsed: {
      phasesExecuted: 0,
      toolCalls: 0,
      tokensUsed: 0,
      durationMs: 0,
      retriesUsed: 0,
    },
    childOperationIds: [],
    stopReason: null,
    error: null,
    finalReport: null,
    startedAt,
    finishedAt: null,
  };

  const opSignal = startOperation({
    id: rootOpId,
    parentOperationId: input.parentOperationId,
    sessionId: input.sessionId,
    messageId: input.messageId,
    method: 'PLAYBOOK_RUN',
    path: `/api/intelligence/playbook/run/${playbook.id}`,
  });

  const localController = new AbortController();
  let timedOutByBudget = false;
  const combinedSignal = input.signal
    ? AbortSignal.any([opSignal, localController.signal, input.signal])
    : AbortSignal.any([opSignal, localController.signal]);

  activeControllers.set(runId, {
    operationId: rootOpId,
    abort: (reason: string) => {
      if (!localController.signal.aborted) {
        localController.abort(new Error(reason));
      }
    },
  });

  // Pausable budget duration timer (does not fire while suspended on awaits_external_input DecisionPoint)
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  let activeRunSegmentStartMs = Date.now();
  let accumulatedActiveMs = 0;

  const pauseBudgetTimer = () => {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
      accumulatedActiveMs += Math.max(0, Date.now() - activeRunSegmentStartMs);
    }
  };

  const resumeBudgetTimer = () => {
    if (sysCfg.unlimited.playbookMaxDurationMs) return;
    if (timeoutHandle || localController.signal.aborted) return;
    const remainingMs = Math.max(1, effectiveMaxDurationMs - accumulatedActiveMs);
    activeRunSegmentStartMs = Date.now();
    timeoutHandle = setTimeout(() => {
      timedOutByBudget = true;
      const msg = `Превышен бюджет длительности Playbook (${effectiveMaxDurationMs} мс).`;
      localController.abort(new Error(msg));
      cancelOperation(rootOpId, msg);
    }, remainingMs);
  };

  resumeBudgetTimer();

  const recordLifecycleEvent = (params: {
    playbookEvent:
      | 'playbook.started'
      | 'runtime.resolved'
      | 'phase.entered'
      | 'transition.evaluated'
      | 'phase.completed'
      | 'decision_point.waiting'
      | 'decision_point.resolved'
      | 'decision_point.timeout'
      | 'decision_point.revoked'
      | 'fan_out.started'
      | 'fan_out.branch_completed'
      | 'fan_out.limit_triggered'
      | 'playbook.escalated'
      | 'playbook.finished'
      | 'playbook.aborted';
    operationId: string;
    parentOperationId?: string;
    category?: 'agent' | 'subagent';
    level: 'info' | 'warning' | 'error';
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'info';
    title: string;
    summary: string;
    phaseId?: string;
    durationMs?: number;
    details?: Record<string, string | number | boolean | null>;
    traceActorId?: string;
    traceActorType?: 'runtime' | 'agent' | 'verification';
    handoffTarget?: string;
    handoffReason?: string;
    inputSummary?: string;
    outputSummary?: string;
  }) => {
    recordAgentEvent({
      operationId: params.operationId,
      parentOperationId: params.parentOperationId,
      category: params.category ?? 'agent',
      level: params.level,
      status: params.status,
      title: params.title,
      summary: params.summary,
      source: 'playbook-engine',
      projectId: input.projectId,
      sessionId: input.sessionId,
      messageId: input.messageId,
      durationMs: params.durationMs,
      details: {
        playbookEvent: params.playbookEvent,
        runId,
        playbookId: playbook.id,
        playbookVersion: playbook.version,
        ...(params.phaseId ? { phaseId: params.phaseId } : {}),
        ...(params.details ?? {}),
      },
      trace: {
        stageId: params.phaseId ? `${params.playbookEvent}:${params.phaseId}` : params.playbookEvent,
        stageLabel: params.title,
        actorType: params.traceActorType ?? 'runtime',
        actorId: params.traceActorId ?? 'playbook-engine',
        instructionId: playbook.id,
        instructionVersion: playbook.version,
        ...(params.handoffTarget ? { handoffTarget: params.handoffTarget } : {}),
        ...(params.handoffReason ? { handoffReason: params.handoffReason } : {}),
        ...(params.inputSummary ? { inputSummary: params.inputSummary.slice(0, 240) } : {}),
        ...(params.outputSummary ? { outputSummary: params.outputSummary.slice(0, 240) } : {}),
      },
    });

    const mappedTraceType =
      params.playbookEvent === 'runtime.resolved'
        ? ('specialization_selection' as const)
        : params.playbookEvent === 'transition.evaluated'
          ? ('phase_transition' as const)
          : params.playbookEvent === 'decision_point.waiting'
            ? ('confirmation_request' as const)
            : params.playbookEvent === 'decision_point.resolved' ||
                params.playbookEvent === 'decision_point.timeout' ||
                params.playbookEvent === 'decision_point.revoked'
              ? ('confirmation_response' as const)
              : params.playbookEvent === 'fan_out.limit_triggered'
                ? ('budget_event' as const)
                : params.playbookEvent === 'playbook.escalated'
                  ? ('escalation' as const)
                  : null;

    if (mappedTraceType) {
      try {
        recordDecisionTraceEvent(
          {
            execution_attempt_id: executionAttemptId,
            snapshot_id: executionSnapshot.snapshotId,
            event_type: mappedTraceType,
            actor: {
              type: params.traceActorType === 'agent' ? 'specialization' : 'runtime',
              id: params.traceActorId ?? 'playbook-engine',
            },
            phase_id: params.phaseId ?? null,
            decision: `${params.title}: ${params.summary}`,
            status:
              params.playbookEvent === 'decision_point.waiting'
                ? 'waiting'
                : params.playbookEvent === 'playbook.escalated'
                  ? 'escalated'
                  : params.status === 'failed'
                    ? 'blocked'
                    : params.status === 'cancelled'
                      ? 'cancelled'
                      : 'ok',
            contract_versions: { playbook: playbook.version },
          },
          { rootDir },
        );
      } catch {
        // Non-fatal trace recording fallback
      }
    }
  };

  persistRunSnapshot(state);

  const finalize = (
    terminalStatus: PlaybookTerminalOutcome,
    stopReason: string,
    errorMsg: string | null = null,
    failureCategory?: ExecutionFailureCategory,
  ): PlaybookRunState => {
    pauseBudgetTimer();
    activeDecisionWaiters.delete(runId);
    activeControllers.delete(runId);
    state.status = terminalStatus;
    state.failureCategory = failureCategory;
    state.currentPhaseId = null;
    state.pendingDecision = null;
    state.stopReason = stopReason;
    state.error = errorMsg;
    state.finishedAt = new Date().toISOString();
    state.budgetsUsed.durationMs = Date.now() - startedAtMs;
    if (typeof state.artifacts.final_report === 'string') {
      state.finalReport = state.artifacts.final_report;
    }

    finishOperation(rootOpId, mapTerminalToOpStatus(terminalStatus));

    const isSuccess = terminalStatus === 'completed';
    const isAborted = terminalStatus === 'cancelled' || terminalStatus === 'failed' || terminalStatus === 'blocked';
    recordLifecycleEvent({
      playbookEvent: terminalStatus === 'completed' ? 'playbook.finished' : isAborted ? 'playbook.aborted' : 'playbook.finished',
      operationId: rootOpId,
      parentOperationId: input.parentOperationId,
      level: isSuccess ? 'info' : terminalStatus === 'failed' ? 'error' : 'warning',
      status: mapTerminalToOpStatus(terminalStatus),
      title: isSuccess ? `Playbook завершён: ${playbook.name}` : `Playbook остановлен (${terminalStatus}): ${playbook.name}`,
      summary: stopReason,
      durationMs: state.budgetsUsed.durationMs,
      details: {
        terminalStatus,
        phasesExecuted: state.budgetsUsed.phasesExecuted,
        retriesUsed: state.budgetsUsed.retriesUsed,
        escalationsCount: state.escalations.length,
        decisionsCount: state.decisionHistory.length,
      },
      traceActorType: 'verification',
      outputSummary: `${terminalStatus}: ${stopReason}`,
    });

    try {
      recordDecisionTraceEvent({
        execution_attempt_id: executionAttemptId,
        snapshot_id: executionSnapshot.snapshotId,
        event_type:
          terminalStatus === 'completed'
            ? 'execution_completed'
            : terminalStatus === 'cancelled'
              ? 'execution_cancelled'
              : 'execution_failed',
        actor: { type: 'runtime', id: 'playbook-engine' },
        phase_id: null,
        decision: stopReason,
        output_refs: Object.keys(state.artifacts).map((k) => `artifact:${k}`),
        status:
          terminalStatus === 'completed'
            ? 'ok'
            : terminalStatus === 'cancelled'
              ? 'cancelled'
              : terminalStatus === 'partial'
                ? 'partial'
                : terminalStatus === 'escalated'
                  ? 'escalated'
                  : terminalStatus === 'blocked'
                    ? 'blocked'
                    : 'failed',
        failure_code: failureCategory ?? (terminalStatus === 'completed' ? null : terminalStatus),
        contract_versions: { playbook: playbook.version },
      }, { rootDir });
    } catch {
      // Keep run result resilient
    }

    return persistRunSnapshot(state);
  };

  const runPromise = runWithAgentOperationContext(
    { operationId: rootOpId, sessionId: input.sessionId, messageId: input.messageId },
    async () => {
      try {
        recordDecisionTraceEvent({
          execution_attempt_id: executionAttemptId,
          snapshot_id: executionSnapshot.snapshotId,
          event_type: 'intent_resolution',
          actor: { type: 'general_agent', id: 'execution-model.intent-resolver' },
          phase_id: null,
          decision: `Resolved intent ${resolvedIntent.intent.id}@${resolvedIntent.intent.version} (confidence=${resolvedIntent.confidence})`,
          alternatives: resolvedIntent.candidates,
          status: 'ok',
          contract_versions: { execution_model: '1.0.0' },
        }, { rootDir });
        recordDecisionTraceEvent({
          execution_attempt_id: executionAttemptId,
          snapshot_id: executionSnapshot.snapshotId,
          event_type: 'playbook_selection',
          actor: { type: 'general_agent', id: 'execution-model.playbook-selector' },
          phase_id: playbook.entry_phase_id,
          decision: playbookSelection.reason,
          alternatives: playbookSelection.candidates,
          status: 'ok',
          contract_versions: { playbook: playbook.version },
        }, { rootDir });
      } catch {
        // Non-fatal trace recording fallback
      }

      recordLifecycleEvent({
        playbookEvent: 'playbook.started',
        operationId: rootOpId,
        parentOperationId: input.parentOperationId,
        level: 'info',
        status: 'running',
        title: `Playbook запущен: ${playbook.name}`,
        summary: `Старт ${playbook.id} v${playbook.version} с фазы "${playbook.entry_phase_id}"`,
        phaseId: playbook.entry_phase_id,
        details: {
          snapshotId: executionSnapshot.snapshotId,
        },
        inputSummary: JSON.stringify(sanitizeForObservability(initialContext)),
      });

      // Validate required inputs & schema_ref payload schemas before first phase
      for (const spec of playbook.inputs) {
        if (spec.required && state.context[spec.id] === undefined) {
          const msg = `Отсутствует обязательный вход Playbook "${spec.id}".`;
          recordPreflightRefusal({
            execution_attempt_id: executionAttemptId,
            decision: msg,
            failure_code: 'validation_failure',
            policy_checks: [{ gate: 'preflight', outcome: 'fail', rule_id: `input.${spec.id}.required`, reason: msg }],
            projectId: input.projectId,
            operationId: rootOpId,
          });
          return finalize('blocked', msg, `Отсутствует обязательный вход "${spec.id}".`, 'validation_failure');
        }
        if (state.context[spec.id] !== undefined) {
          const inputCheck = validatePayloadAgainstSchemaRef({
            label: `input.${spec.id}`,
            value: state.context[spec.id],
            schemaRef: spec.schema_ref,
            declaredType: spec.type,
            rootDir,
            customSchemas: input.payloadSchemas,
            allowUnknownSchemaRef: input.strictSchemaRef === false,
          });
          if (!inputCheck.ok) {
            const schemaErr = inputCheck.errors.join('; ');
            const msg = `Вход Playbook "${spec.id}" не прошёл runtime-валидацию schema_ref: ${schemaErr}`;
            recordPreflightRefusal({
              execution_attempt_id: executionAttemptId,
              decision: msg,
              failure_code: 'validation_failure',
              policy_checks: [{ gate: 'schema', outcome: 'fail', rule_id: `input.${spec.id}.schema_ref`, reason: schemaErr }],
              projectId: input.projectId,
              operationId: rootOpId,
            });
            return finalize('blocked', msg, schemaErr, 'validation_failure');
          }
        }
      }

      const initialScope = buildExpressionScope(playbook, state);
      for (const reqSpec of playbook.context_requirements) {
        const lookup = resolveExpressionPath(reqSpec.path, initialScope);
        if (reqSpec.required && !lookup.exists) {
          if (reqSpec.on_missing === 'block') {
            const msg = `Отсутствует обязательный контекст "${reqSpec.path}" (${reqSpec.description}).`;
            recordPreflightRefusal({
              execution_attempt_id: executionAttemptId,
              decision: msg,
              failure_code: 'validation_failure',
              policy_checks: [{ gate: 'preflight', outcome: 'fail', rule_id: `context.${reqSpec.path}`, reason: msg }],
              projectId: input.projectId,
              operationId: rootOpId,
            });
            return finalize('blocked', msg, `Отсутствует контекст "${reqSpec.path}".`, 'validation_failure');
          }
          if (reqSpec.on_missing === 'escalate') {
            const msg = `Требуется эскалация: отсутствует обязательный контекст "${reqSpec.path}".`;
            recordPreflightRefusal({
              execution_attempt_id: executionAttemptId,
              decision: msg,
              failure_code: 'validation_failure',
              policy_checks: [{ gate: 'preflight', outcome: 'fail', rule_id: `context.${reqSpec.path}`, reason: msg }],
              projectId: input.projectId,
              operationId: rootOpId,
            });
            return finalize('escalated', msg, `Отсутствует контекст "${reqSpec.path}".`, 'validation_failure');
          }
        }
      }

      const phaseMap = new Map(playbook.phases.map((p) => [p.id, p]));
      const phaseAttempts = new Map<string, number>();
      const defaultExecutors = buildDefaultPhaseExecutors(rootDir, {
        allowSideEffects: input.allowSideEffects === true,
        allowCriticalActions: input.allowCriticalActions === true,
      });
      let transitionStep = 0;

      const recordTransition = (entry: Omit<PlaybookTransitionRecord, 'step' | 'timestamp'>) => {
        transitionStep += 1;
        state.transitionsHistory.push({
          step: transitionStep,
          ...entry,
          timestamp: new Date().toISOString(),
        });
      };

      const escalateToManager = (params: {
        phase: PlaybookPhase;
        parentOpId: string;
        trigger: PlaybookEscalationRecord['trigger'];
        reason: string;
        outcomeStatus: 'blocked' | 'partial';
        completedBranchIds: string[];
        skippedBranchIds: string[];
      }): PlaybookEscalationRecord => {
        const escalationOpId = `${params.parentOpId}-escalate-manager`;
        state.childOperationIds.push(escalationOpId);
        startOperation({
          id: escalationOpId,
          parentOperationId: rootOpId,
          sessionId: input.sessionId,
          messageId: input.messageId,
          method: 'PLAYBOOK_ESCALATE_MANAGER',
          path: `/api/intelligence/playbook/run/${playbook.id}/${params.phase.id}/escalate/role.manager`,
        });
        finishOperation(escalationOpId, 'completed');

        const escalationRecord: PlaybookEscalationRecord = {
          id: `esc-${runId}-${state.escalations.length + 1}`,
          phaseId: params.phase.id,
          targetRole: 'role.manager',
          trigger: params.trigger,
          reason: params.reason,
          outcomeStatus: params.outcomeStatus,
          completedBranchIds: params.completedBranchIds,
          skippedBranchIds: params.skippedBranchIds,
          operationId: escalationOpId,
          timestamp: new Date().toISOString(),
        };
        state.escalations.push(escalationRecord);
        state.artifacts.escalation = escalationRecord;

        recordLifecycleEvent({
          playbookEvent: 'fan_out.limit_triggered',
          operationId: params.parentOpId,
          parentOperationId: rootOpId,
          category: 'subagent',
          level: params.outcomeStatus === 'blocked' ? 'error' : 'warning',
          status: 'failed',
          title: `Сработал лимит fan_out (${params.outcomeStatus}): ${params.phase.name}`,
          summary: params.reason,
          phaseId: params.phase.id,
          details: {
            trigger: params.trigger,
            outcomeStatus: params.outcomeStatus,
            completedBranches: params.completedBranchIds.length,
            skippedBranches: params.skippedBranchIds.length,
          },
          traceActorType: 'runtime',
        });

        recordLifecycleEvent({
          playbookEvent: 'playbook.escalated',
          operationId: escalationOpId,
          parentOperationId: rootOpId,
          category: 'agent',
          level: params.outcomeStatus === 'blocked' ? 'error' : 'warning',
          status: 'info',
          title: `Эскалация на Manager: ${params.phase.name}`,
          summary: params.reason,
          phaseId: params.phase.id,
          details: {
            escalationId: escalationRecord.id,
            escalationTarget: 'role.manager',
            trigger: params.trigger,
            outcomeStatus: params.outcomeStatus,
            completedBranches: params.completedBranchIds.length,
            skippedBranches: params.skippedBranchIds.length,
          },
          traceActorType: 'runtime',
          handoffTarget: 'role.manager',
          handoffReason: params.reason,
          outputSummary: `Manager escalation (${params.outcomeStatus}): ${params.reason}`,
        });

        return escalationRecord;
      };

      const applyTarget = (
        fromPhaseId: string,
        target: string,
        kind: PlaybookTransitionRecord['kind'],
        reason?: string,
        conditionResult?: boolean,
        extraDetails?: Record<string, string | number | boolean | null>,
      ): PlaybookTerminalOutcome | null => {
        recordTransition({
          fromPhaseId,
          toTarget: target,
          kind,
          conditionResult,
          reason,
        });
        recordLifecycleEvent({
          playbookEvent: 'transition.evaluated',
          operationId: rootOpId,
          level:
            kind === 'on_failure' ||
            kind === 'budget_limit' ||
            kind === 'fan_out_limit' ||
            kind === 'unmatched_transition' ||
            kind === 'admission_denied'
              ? 'warning'
              : 'info',
          status: 'info',
          title: `Переход: ${fromPhaseId} -> ${target}`,
          summary: reason || `Выбран переход (${kind}) к "${target}"`,
          phaseId: fromPhaseId,
          details: {
            fromPhaseId,
            toTarget: target,
            transitionKind: kind,
            ...(typeof conditionResult === 'boolean' ? { conditionResult } : {}),
            ...(extraDetails ?? {}),
          },
          outputSummary: `${fromPhaseId} -> ${target} (${kind})`,
        });

        if (isTerminalOutcome(target)) {
          return target;
        }
        if (!phaseMap.has(target)) {
          return 'failed';
        }
        state.currentPhaseId = target;
        return null;
      };

      const evaluatePhaseDecisionPoints = async (
        phase: PlaybookPhase,
        phaseRecord: PlaybookPhaseExecutionRecord,
      ): Promise<{ terminal: PlaybookTerminalOutcome; reason: string; error: string | null } | null> => {
        const phaseDecisionPoints = playbook.decision_points.filter((dp) => dp.phase_id === phase.id);
        if (phaseDecisionPoints.length === 0) return null;

        if (!isPlainObject(state.artifacts.decisions)) {
          state.artifacts.decisions = {};
        }
        const decisionsArtifact = state.artifacts.decisions as Record<string, unknown>;

        for (const dp of phaseDecisionPoints) {
          if (!dp.awaits_external_input) {
            const startedDpMs = Date.now();
            let chosenOption: { optionId: string; resolvedBy: PlaybookDecisionRecord['resolvedBy']; actor?: string; rationale?: string } | null = null;

            if (input.decisionHandler) {
              const handlerChoice = await input.decisionHandler({
                runId,
                playbook,
                phase,
                decisionPoint: dp,
                context: structuredClone(state.context),
                artifacts: structuredClone(state.artifacts),
              });
              if (handlerChoice && dp.options.some((o) => o.id === handlerChoice.optionId)) {
                chosenOption = {
                  optionId: handlerChoice.optionId,
                  resolvedBy: 'handler',
                  actor: handlerChoice.actor,
                  rationale: handlerChoice.rationale,
                };
              }
            }

            if (!chosenOption && isPlainObject(state.context.decisions)) {
              const ctxChoice = state.context.decisions[dp.id];
              if (typeof ctxChoice === 'string' && dp.options.some((o) => o.id === ctxChoice)) {
                chosenOption = { optionId: ctxChoice, resolvedBy: 'context' };
              }
            }

            if (!chosenOption) {
              const fallbackId = dp.default_option_id ?? dp.options[0]?.id;
              if (!fallbackId) {
                return {
                  terminal: 'blocked',
                  reason: `DecisionPoint "${dp.id}" не содержит допустимых вариантов.`,
                  error: `DecisionPoint "${dp.id}" не имеет вариантов выбора.`,
                };
              }
              chosenOption = {
                optionId: fallbackId,
                resolvedBy: dp.default_option_id ? 'default' : 'auto',
              };
            }

            const ts = new Date().toISOString();
            const rec: PlaybookDecisionRecord = {
              decisionPointId: dp.id,
              phaseId: phase.id,
              optionId: chosenOption.optionId,
              outcome: 'resolved',
              resolvedBy: chosenOption.resolvedBy,
              ...(chosenOption.actor ? { actor: chosenOption.actor } : {}),
              ...(chosenOption.rationale ? { rationale: chosenOption.rationale } : {}),
              durationMs: Date.now() - startedDpMs,
              timestamp: ts,
            };
            state.decisionHistory.push(rec);
            phaseRecord.decisionPoint = rec;
            decisionsArtifact[dp.id] = {
              decisionPointId: dp.id,
              phaseId: phase.id,
              optionId: chosenOption.optionId,
              resolvedBy: chosenOption.resolvedBy ?? 'auto',
              ...(chosenOption.actor ? { actor: chosenOption.actor } : {}),
              ...(chosenOption.rationale ? { rationale: chosenOption.rationale } : {}),
              timestamp: ts,
            };
            state.artifacts.last_decision_option = chosenOption.optionId;
            recordLifecycleEvent({
              playbookEvent: 'decision_point.resolved',
              operationId: rootOpId,
              level: 'info',
              status: 'info',
              title: `Решение DecisionPoint (${dp.id}): ${chosenOption.optionId}`,
              summary: `Автоматический выбор (${chosenOption.resolvedBy}): ${chosenOption.optionId}`,
              phaseId: phase.id,
              details: { decisionPointId: dp.id, optionId: chosenOption.optionId, awaitsExternalInput: false },
            });
            continue;
          }

          // External DecisionPoint with WaitPolicy pause/resume & atomic race winner
          const waitPolicy = dp.wait_policy ?? {
            timeout_ms: 60000,
            on_timeout: 'blocked' as const,
            on_cancel: 'cancelled' as const,
            on_revoked: 'blocked' as const,
          };

          pauseBudgetTimer();
          const waitStartMs = Date.now();
          const enteredAt = new Date(waitStartMs).toISOString();
          const expiresAt = new Date(waitStartMs + waitPolicy.timeout_ms).toISOString();

          state.status = 'waiting_decision';
          state.currentPhaseId = phase.id;
          state.pendingDecision = {
            decisionPointId: dp.id,
            phaseId: phase.id,
            description: dp.description,
            options: dp.options.map((o) => ({ id: o.id, description: o.description })),
            ...(dp.default_option_id ? { defaultOptionId: dp.default_option_id } : {}),
            enteredAt,
            timeoutMs: waitPolicy.timeout_ms,
            expiresAt,
            onTimeout: waitPolicy.on_timeout,
            onCancel: waitPolicy.on_cancel,
            onRevoked: waitPolicy.on_revoked,
          };

          const waitingSnapshot = persistRunSnapshot(state);
          recordLifecycleEvent({
            playbookEvent: 'decision_point.waiting',
            operationId: rootOpId,
            level: 'warning',
            status: 'info',
            title: `Ожидание решения (${dp.id}): ${dp.description}`,
            summary: `Фаза "${phase.id}" переведена в waiting_decision (timeout=${waitPolicy.timeout_ms} мс, on_timeout=${waitPolicy.on_timeout}, on_revoked=${waitPolicy.on_revoked}).`,
            phaseId: phase.id,
            details: {
              decisionPointId: dp.id,
              timeoutMs: waitPolicy.timeout_ms,
              onTimeout: waitPolicy.on_timeout,
              onCancel: waitPolicy.on_cancel,
              onRevoked: waitPolicy.on_revoked,
            },
          });

          const waitEvent = await new Promise<DecisionWaitEvent>((resolveWait) => {
            let settled = false;
            let waitTimer: ReturnType<typeof setTimeout> | null = null;

            const onAbort = () => {
              const reason = combinedSignal.reason instanceof Error
                ? combinedSignal.reason.message
                : typeof combinedSignal.reason === 'string' && combinedSignal.reason
                  ? combinedSignal.reason
                  : 'Выполнение Playbook отменено во время ожидания решения.';
              settle({ kind: 'cancelled', reason });
            };

            const settle = (ev: DecisionWaitEvent): boolean => {
              if (settled) return false;
              settled = true;
              if (waitTimer) {
                clearTimeout(waitTimer);
                waitTimer = null;
              }
              combinedSignal.removeEventListener('abort', onAbort);
              activeDecisionWaiters.delete(runId);
              resolveWait(ev);
              return true;
            };

            if (combinedSignal.aborted) {
              onAbort();
              return;
            }

            activeDecisionWaiters.set(runId, {
              decisionPoint: dp,
              settle,
            });

            combinedSignal.addEventListener('abort', onAbort, { once: true });

            waitTimer = setTimeout(() => {
              settle({
                kind: 'timeout',
                reason: `Истёк таймаут ожидания DecisionPoint "${dp.id}" (${waitPolicy.timeout_ms} мс).`,
              });
            }, Math.max(1, waitPolicy.timeout_ms));

            try {
              input.onWaitingDecision?.(waitingSnapshot);
            } catch {
              // Do not crash engine if notification listener throws
            }

            if (input.decisionHandler) {
              void Promise.resolve(
                input.decisionHandler({
                  runId,
                  playbook,
                  phase,
                  decisionPoint: dp,
                  context: structuredClone(state.context),
                  artifacts: structuredClone(state.artifacts),
                }),
              )
                .then((choice) => {
                  if (choice && dp.options.some((o) => o.id === choice.optionId)) {
                    settle({
                      kind: 'resolved',
                      optionId: choice.optionId,
                      actor: choice.actor,
                      rationale: choice.rationale,
                    });
                  }
                })
                .catch(() => {
                  // Ignore handler error unless signal aborts or timeout fires
                });
            }
          });

          state.pendingDecision = null;
          const waitDurationMs = Date.now() - waitStartMs;
          const ts = new Date().toISOString();

          if (waitEvent.kind === 'resolved') {
            state.status = 'running';
            resumeBudgetTimer();
            const rec: PlaybookDecisionRecord = {
              decisionPointId: dp.id,
              phaseId: phase.id,
              optionId: waitEvent.optionId,
              outcome: 'resolved',
              resolvedBy: 'external_user',
              ...(waitEvent.actor ? { actor: waitEvent.actor } : {}),
              ...(waitEvent.rationale ? { rationale: waitEvent.rationale } : {}),
              durationMs: waitDurationMs,
              timestamp: ts,
            };
            state.decisionHistory.push(rec);
            phaseRecord.decisionPoint = rec;
            decisionsArtifact[dp.id] = {
              decisionPointId: dp.id,
              phaseId: phase.id,
              optionId: waitEvent.optionId,
              resolvedBy: 'external_user',
              ...(waitEvent.actor ? { actor: waitEvent.actor } : {}),
              ...(waitEvent.rationale ? { rationale: waitEvent.rationale } : {}),
              timestamp: ts,
            };
            state.artifacts.last_decision_option = waitEvent.optionId;
            persistRunSnapshot(state);
            recordLifecycleEvent({
              playbookEvent: 'decision_point.resolved',
              operationId: rootOpId,
              level: 'info',
              status: 'info',
              title: `DecisionPoint "${dp.id}" разрешён: ${waitEvent.optionId}`,
              summary: `Пользователь выбрал "${waitEvent.optionId}" через ${waitDurationMs} мс.`,
              phaseId: phase.id,
              durationMs: waitDurationMs,
              details: {
                decisionPointId: dp.id,
                optionId: waitEvent.optionId,
                ...(waitEvent.actor ? { actor: waitEvent.actor } : {}),
              },
            });
            continue;
          }

          if (waitEvent.kind === 'timeout') {
            const rec: PlaybookDecisionRecord = {
              decisionPointId: dp.id,
              phaseId: phase.id,
              optionId: '__timeout__',
              outcome: 'timeout',
              durationMs: waitDurationMs,
              timestamp: ts,
            };
            state.decisionHistory.push(rec);
            phaseRecord.decisionPoint = rec;
            recordLifecycleEvent({
              playbookEvent: 'decision_point.timeout',
              operationId: rootOpId,
              level: waitPolicy.on_timeout === 'failed' ? 'error' : 'warning',
              status: 'failed',
              title: `Таймаут DecisionPoint "${dp.id}" -> ${waitPolicy.on_timeout}`,
              summary: waitEvent.reason,
              phaseId: phase.id,
              durationMs: waitDurationMs,
              details: { decisionPointId: dp.id, onTimeout: waitPolicy.on_timeout },
            });
            const terminal = applyTarget(phase.id, waitPolicy.on_timeout, 'decision_timeout', waitEvent.reason);
            return {
              terminal: terminal ?? waitPolicy.on_timeout,
              reason: waitEvent.reason,
              error: waitEvent.reason,
            };
          }

          if (waitEvent.kind === 'revoked') {
            const prevRevoked = Array.isArray(state.context.__revokedResources)
              ? state.context.__revokedResources
              : [];
            state.context.__revokedResources = [...prevRevoked, dp.id];
            const rec: PlaybookDecisionRecord = {
              decisionPointId: dp.id,
              phaseId: phase.id,
              optionId: '__revoked__',
              outcome: 'revoked',
              rationale: waitEvent.reason,
              durationMs: waitDurationMs,
              timestamp: ts,
            };
            state.decisionHistory.push(rec);
            phaseRecord.decisionPoint = rec;
            recordLifecycleEvent({
              playbookEvent: 'decision_point.revoked',
              operationId: rootOpId,
              level: 'error',
              status: 'failed',
              title: `Доступ отозван для DecisionPoint "${dp.id}" -> ${waitPolicy.on_revoked}`,
              summary: waitEvent.reason,
              phaseId: phase.id,
              durationMs: waitDurationMs,
              details: { decisionPointId: dp.id, onRevoked: waitPolicy.on_revoked },
            });
            const terminal = applyTarget(phase.id, waitPolicy.on_revoked, 'decision_revoked', waitEvent.reason);
            return {
              terminal: terminal ?? waitPolicy.on_revoked,
              reason: waitEvent.reason,
              error: waitEvent.reason,
            };
          }

          // waitEvent.kind === 'cancelled'
          const rec: PlaybookDecisionRecord = {
            decisionPointId: dp.id,
            phaseId: phase.id,
            optionId: '__cancelled__',
            outcome: 'cancelled',
            rationale: waitEvent.reason,
            durationMs: waitDurationMs,
            timestamp: ts,
          };
          state.decisionHistory.push(rec);
          phaseRecord.decisionPoint = rec;
          cancelOperation(rootOpId, waitEvent.reason);
          applyTarget(phase.id, waitPolicy.on_cancel, 'cancelled', waitEvent.reason);
          return {
            terminal: waitPolicy.on_cancel,
            reason: waitEvent.reason,
            error: null,
          };
        }

        return null;
      };

      try {
        while (state.currentPhaseId) {
          if (combinedSignal.aborted) {
            const abortReason = timedOutByBudget
              ? `Превышен бюджет длительности Playbook (${playbook.budgets.max_duration_ms} мс).`
              : combinedSignal.reason instanceof Error
                ? combinedSignal.reason.message
                : 'Выполнение Playbook отменено.';
            recordTransition({
              fromPhaseId: state.currentPhaseId,
              toTarget: timedOutByBudget ? 'failed' : 'cancelled',
              kind: timedOutByBudget ? 'budget_limit' : 'cancelled',
              reason: abortReason,
            });
            return finalize(timedOutByBudget ? 'failed' : 'cancelled', abortReason, timedOutByBudget ? abortReason : null);
          }

          const phase = phaseMap.get(state.currentPhaseId);
          if (!phase) {
            return finalize('failed', `Фаза "${state.currentPhaseId}" не найдена в определении Playbook.`, 'Unknown phase');
          }

          // Enforce max_phases budget before entering phase
          if (state.budgetsUsed.phasesExecuted >= state.budgets.maxPhases) {
            const limitMsg = `Достигнут лимит шагов Playbook (budgets.max_phases=${state.budgets.maxPhases}).`;
            if (phase.fan_out) {
              escalateToManager({
                phase,
                parentOpId: rootOpId,
                trigger: 'fan_out_budget_limit',
                reason: limitMsg,
                outcomeStatus: 'blocked',
                completedBranchIds: [],
                skippedBranchIds: (phase.fan_out.branches ?? []).map((b) => b.id),
              });
            }
            applyTarget(phase.id, 'blocked', 'budget_limit', limitMsg);
            return finalize('blocked', limitMsg, limitMsg);
          }

          // Enforce phase retry_limit and global max_retries when revisiting a phase
          const prevAttempts = phaseAttempts.get(phase.id) ?? 0;
          if (prevAttempts > 0) {
            const phaseRetryLimit = typeof phase.retry_limit === 'number'
              ? phase.retry_limit
              : state.budgets.maxRetries;
            if (prevAttempts > phaseRetryLimit || state.budgetsUsed.retriesUsed >= state.budgets.maxRetries) {
              const retryMsg = `Исчерпан лимит повторов для фазы "${phase.id}" (retry_limit=${phaseRetryLimit}, max_retries=${state.budgets.maxRetries}).`;
              applyTarget(phase.id, 'blocked', 'budget_limit', retryMsg);
              return finalize('blocked', retryMsg, retryMsg);
            }
            state.budgetsUsed.retriesUsed += 1;
          }
          const currentAttempt = prevAttempts + 1;
          phaseAttempts.set(phase.id, currentAttempt);

          // Dynamic Runtime Resolver against immutable Execution Snapshot + live project constraints
          const currentProjectTools = input.projectId ? getProjectById(input.projectId)?.allowedTools : undefined;
          let agentProposal: AgentChoiceProposal | null = null;
          if (phase.selection === 'agent_choice') {
            if (input.runtimeResolverHandler) {
              agentProposal = await input.runtimeResolverHandler({
                runId,
                playbook,
                phase,
                snapshotCandidates: snapshotCandidatesSummary[phase.id] ?? [],
                context: structuredClone(state.context),
                artifacts: structuredClone(state.artifacts),
              });
            } else if (isPlainObject(state.context.agent_choices) && isPlainObject(state.context.agent_choices[phase.id])) {
              const rawProposal = state.context.agent_choices[phase.id] as Record<string, unknown>;
              agentProposal = {
                role: typeof rawProposal.role === 'string' ? rawProposal.role : undefined,
                specialization: typeof rawProposal.specialization === 'string' ? rawProposal.specialization : undefined,
                reason: typeof rawProposal.reason === 'string' ? rawProposal.reason : undefined,
              };
            }
          }

          const resolvedRuntime = resolvePhaseRuntimeCandidate({
            snapshot: executionSnapshot,
            phase,
            projectAllowedTools: currentProjectTools,
            agentChoice: agentProposal,
            context: state.context,
            strictAgentChoice: input.strictAgentChoice === true,
          });
          const admission = resolvedRuntime.admission;
          state.runtimeResolutions.push(resolvedRuntime.resolution);

          const resolvedRoleLabel = admission.admitted ? admission.roleId : phase.role;
          const childOpId = `${rootOpId}-${phase.id}-a${currentAttempt}`;
          state.childOperationIds.push(childOpId);
          const childSignal = startOperation({
            id: childOpId,
            parentOperationId: rootOpId,
            sessionId: input.sessionId,
            messageId: input.messageId,
            method: 'PLAYBOOK_PHASE',
            path: `/api/intelligence/playbook/run/${playbook.id}/${phase.id}`,
          });

          const phaseStartedMs = Date.now();
          const phaseStartedAt = new Date(phaseStartedMs).toISOString();

          recordLifecycleEvent({
            playbookEvent: 'runtime.resolved',
            operationId: childOpId,
            parentOperationId: rootOpId,
            category: 'subagent',
            level: resolvedRuntime.admitted ? 'info' : 'warning',
            status: resolvedRuntime.admitted ? 'info' : 'failed',
            title: `Runtime Resolver [${phase.selection}]: ${resolvedRuntime.admitted ? `${resolvedRuntime.candidate?.roleId}/${resolvedRuntime.candidate?.specialization}` : 'отклонён'}`,
            summary: resolvedRuntime.resolution.reason,
            phaseId: phase.id,
            details: {
              snapshotId: executionSnapshot.snapshotId,
              selectionMode: phase.selection,
              strategy: resolvedRuntime.resolution.strategy,
              selectedRoleId: resolvedRuntime.resolution.selectedRoleId,
              selectedSpecialization: resolvedRuntime.resolution.selectedSpecialization,
            },
            traceActorType: 'runtime',
          });

          recordLifecycleEvent({
            playbookEvent: 'phase.entered',
            operationId: childOpId,
            parentOperationId: rootOpId,
            category: 'subagent',
            level: 'info',
            status: 'running',
            title: `Фаза [${phase.activity_type}]: ${phase.name}`,
            summary: `Вход в фазу "${phase.id}" (попытка ${currentAttempt}, роль ${resolvedRoleLabel}${resolvedRuntime.candidate ? ` / ${resolvedRuntime.candidate.specialization}` : ''})`,
            phaseId: phase.id,
            details: {
              activityType: phase.activity_type,
              role: resolvedRoleLabel,
              selection: phase.selection,
              specialization: resolvedRuntime.candidate?.specialization ?? null,
              attempt: currentAttempt,
              readOnly: phase.read_only,
            },
            traceActorId: resolvedRoleLabel,
            traceActorType: 'agent',
          });

          if (!admission.admitted) {
            const admissionReason = admission.reasons.join('; ');
            finishOperation(childOpId, 'failed');
            state.phaseHistory.push({
              phaseId: phase.id,
              phaseName: phase.name,
              activityType: phase.activity_type,
              roleId: resolvedRoleLabel,
              operationId: childOpId,
              attempt: currentAttempt,
              status: 'blocked',
              startedAt: phaseStartedAt,
              finishedAt: new Date().toISOString(),
              durationMs: Date.now() - phaseStartedMs,
              summary: `Допуск роли отклонён: ${admissionReason}`,
              runtimeResolution: resolvedRuntime.resolution,
              error: admissionReason,
            });
            recordLifecycleEvent({
              playbookEvent: 'phase.completed',
              operationId: childOpId,
              parentOperationId: rootOpId,
              category: 'subagent',
              level: 'warning',
              status: 'failed',
              title: `Фаза заблокирована (допуск): ${phase.name}`,
              summary: admissionReason,
              phaseId: phase.id,
              durationMs: Date.now() - phaseStartedMs,
              traceActorId: resolvedRoleLabel,
              traceActorType: 'verification',
            });
            const fallbackTarget = phase.on_failure?.target ?? 'blocked';
            const terminal = applyTarget(phase.id, fallbackTarget, 'admission_denied', admissionReason);
            if (terminal) {
              return finalize(terminal, phase.on_failure?.reason || admissionReason, admissionReason);
            }
            persistRunSnapshot(state);
            continue;
          }

          // Check entry_condition
          const scopeNow = buildExpressionScope(playbook, state);
          if (phase.entry_condition) {
            const entryPassed = evaluatePlaybookExpression(phase.entry_condition, scopeNow);
            if (!entryPassed) {
              const entryMsg = `entry_condition фазы "${phase.id}" не выполнено.`;
              finishOperation(childOpId, 'failed');
              state.phaseHistory.push({
                phaseId: phase.id,
                phaseName: phase.name,
                activityType: phase.activity_type,
                roleId: admission.roleId,
                operationId: childOpId,
                attempt: currentAttempt,
                status: 'blocked',
                startedAt: phaseStartedAt,
                finishedAt: new Date().toISOString(),
                durationMs: Date.now() - phaseStartedMs,
                summary: entryMsg,
                runtimeResolution: resolvedRuntime.resolution,
                error: entryMsg,
              });
              const fallbackTarget = phase.on_failure?.target ?? 'blocked';
              const terminal = applyTarget(phase.id, fallbackTarget, 'entry_blocked', entryMsg, false);
              if (terminal) {
                return finalize(terminal, phase.on_failure?.reason || entryMsg, entryMsg);
              }
              persistRunSnapshot(state);
              continue;
            }
          }

          // Prepare agent-handoff.v1 contract for phase execution
          const filesManifest: AgentHandoffFileEntry[] = Array.isArray(state.artifacts.files_read)
            ? state.artifacts.files_read
                .filter((p): p is string => typeof p === 'string')
                .map((p) => ({
                  path: p,
                  purpose: 'Подтверждённый файл из предыдущей фазы Playbook',
                  evidence: 'read' as const,
                }))
            : [];

          const handoff: AgentHandoffContract = {
            schemaVersion: 1,
            taskId: `${runId}:${phase.id}:${currentAttempt}`,
            operationId: childOpId,
            parentOperationId: rootOpId,
            fromRole: 'playbook.engine',
            toRole: admission.contract?.knowledgeDocId ?? resolvedRoleLabel,
            objective: `[${phase.name}] ${String(state.context.objective ?? playbook.description)}`,
            acceptanceCriteria: phase.expected_outputs.length > 0
              ? phase.expected_outputs.map((o) => `${o.id}: ${o.description}`)
              : [`Выполнить фазу "${phase.name}" в рамках контракта роли ${admission.roleId}.`],
            procedureRefs: [{ id: playbook.id, version: playbook.version }],
            project: {
              projectId: input.projectId || 'context-only',
              rootLabel: project?.name ?? 'context-only',
              constraints: [
                `readOnly=${String(phase.read_only)}`,
                `activityType=${phase.activity_type}`,
                ...(resolvedRuntime.candidate ? [`specialization=${resolvedRuntime.candidate.specialization}`] : []),
              ],
            },
            files: filesManifest,
            findings: [],
            completedSteps: state.phaseHistory.map((h) => `${h.phaseId}:${h.status}`),
            unresolvedQuestions: [],
            allowedCapabilities: admission.effectiveCapabilities,
            outputFormat: 'worker-result.v1.schema.json',
            status: 'ready',
          };

          const handoffValidation = validateAgentHandoff(handoff);
          if (!handoffValidation.ok) {
            const handoffErr = `Handoff фазы "${phase.id}" не прошёл валидацию: ${handoffValidation.errors.join('; ')}`;
            finishOperation(childOpId, 'failed');
            return finalize('failed', handoffErr, handoffErr);
          }

          state.budgetsUsed.phasesExecuted += 1;
          const phaseSignal = AbortSignal.any([combinedSignal, childSignal]);

          // Controlled parallel fan_out branch execution when phase.fan_out is configured
          if (phase.fan_out) {
            const fanOutSpec = phase.fan_out;
            const latestSysCfg = readCurrentSystemConfig();
            const maxFanOutConcurrencyCap = latestSysCfg.unlimited.playbookMaxFanOutConcurrency
              ? Number.POSITIVE_INFINITY
              : latestSysCfg.playbookMaxFanOutConcurrency !== MAX_FAN_OUT_CONCURRENCY
                ? latestSysCfg.playbookMaxFanOutConcurrency
                : MAX_FAN_OUT_CONCURRENCY;
            const maxFanOutBranchesCap = latestSysCfg.unlimited.playbookMaxFanOutBranches
              ? Number.POSITIVE_INFINITY
              : latestSysCfg.playbookMaxFanOutBranches !== MAX_FAN_OUT_BRANCHES
                ? latestSysCfg.playbookMaxFanOutBranches
                : MAX_FAN_OUT_BRANCHES;
            const effectiveMaxConcurrency = Math.min(
              fanOutSpec.max_concurrency,
              maxFanOutConcurrencyCap,
              fanOutSpec.max_branches,
              maxFanOutBranchesCap,
            );
            const effectiveMaxBranches = latestSysCfg.unlimited.playbookMaxFanOutBranches
              ? Number.POSITIVE_INFINITY
              : Math.min(fanOutSpec.max_branches, maxFanOutBranchesCap);

            type PlannedBranch = {
              id: string;
              name: string;
              objective?: string;
              phase_id?: string;
              role: string;
              activity_type: PlaybookActivityType;
              read_only: boolean;
              input?: Record<string, unknown>;
            };

            const plannedBranches: PlannedBranch[] = [];
            const usedBranchIds = new Set<string>();
            const pushBranch = (raw: {
              id: string;
              name: string;
              objective?: string;
              phase_id?: string;
              role?: string;
              activity_type?: PlaybookActivityType;
              read_only?: boolean;
              input?: Record<string, unknown>;
            }) => {
              let uniqueId = raw.id;
              let suffix = 2;
              while (usedBranchIds.has(uniqueId)) {
                uniqueId = `${raw.id}_${suffix}`;
                suffix += 1;
              }
              usedBranchIds.add(uniqueId);
              plannedBranches.push({
                id: uniqueId,
                name: raw.name,
                objective: raw.objective,
                phase_id: raw.phase_id,
                role: raw.role ?? fanOutSpec.branch_role ?? phase.role,
                activity_type: raw.activity_type ?? fanOutSpec.branch_activity_type ?? phase.activity_type,
                read_only: raw.read_only ?? phase.read_only,
                input: raw.input,
              });
            };

            for (const b of fanOutSpec.branches ?? []) {
              pushBranch(b);
            }
            if (fanOutSpec.source_path) {
              const sourceLookup = resolveExpressionPath(fanOutSpec.source_path, buildExpressionScope(playbook, state));
              if (Array.isArray(sourceLookup.value)) {
                sourceLookup.value.forEach((entry, idx) => {
                  if (isPlainObject(entry)) {
                    const idCandidate = typeof entry.id === 'string' && entry.id.trim()
                      ? entry.id.trim()
                      : `item_${idx + 1}`;
                    const nameCandidate = typeof entry.name === 'string' && entry.name.trim()
                      ? entry.name.trim()
                      : idCandidate;
                    pushBranch({
                      id: idCandidate,
                      name: nameCandidate,
                      objective: typeof entry.objective === 'string' ? entry.objective : undefined,
                      role: typeof entry.role === 'string' ? entry.role : undefined,
                      activity_type:
                        entry.activity_type === 'analysis' ||
                        entry.activity_type === 'execution' ||
                        entry.activity_type === 'verification'
                          ? entry.activity_type
                          : undefined,
                      read_only: typeof entry.read_only === 'boolean' ? entry.read_only : undefined,
                      input: entry,
                    });
                  } else {
                    pushBranch({
                      id: `item_${idx + 1}`,
                      name: `Ветка ${idx + 1}: ${String(entry)}`,
                      input: { item: entry, index: idx },
                    });
                  }
                });
              }
            }

            recordLifecycleEvent({
              playbookEvent: 'fan_out.started',
              operationId: childOpId,
              parentOperationId: rootOpId,
              category: 'subagent',
              level: 'info',
              status: 'running',
              title: `Запуск fan_out: ${phase.name} (${plannedBranches.length} веток)`,
              summary: `max_concurrency=${effectiveMaxConcurrency}, max_branches=${effectiveMaxBranches}`,
              phaseId: phase.id,
              details: {
                totalRequested: plannedBranches.length,
                maxConcurrency: effectiveMaxConcurrency,
                maxBranches: effectiveMaxBranches,
                maxDepth: MAX_FAN_OUT_DEPTH,
              },
              traceActorType: 'runtime',
            });

            let limitTriggered: {
              trigger: PlaybookEscalationRecord['trigger'];
              reason: string;
            } | null = null;

            if (fanOutSpec.allow_nested !== undefined && fanOutSpec.allow_nested !== false) {
              limitTriggered = {
                trigger: 'fan_out_nested_forbidden',
                reason: `Вложенный fan_out запрещён на фазе "${phase.id}" (allow_nested=true).`,
              };
            } else if (plannedBranches.length > effectiveMaxBranches) {
              limitTriggered = {
                trigger: 'fan_out_max_branches',
                reason: `Превышен лимит веток fan_out на фазе "${phase.id}": запрошено ${plannedBranches.length}, разрешено max_branches=${effectiveMaxBranches}.`,
              };
            }

            const phaseContextPkg = buildTaskContextPackage({
              executionAttemptId,
              taskId: `${runId}:${phase.id}`,
              phaseId: phase.id,
              playbookRef: { id: playbook.id, version: playbook.version },
              snapshotId: executionSnapshot.snapshotId,
              objective: handoff.objective,
              acceptanceCriteria: handoff.acceptanceCriteria,
              projectId: input.projectId ?? null,
              rootLabel: project?.name ?? 'context-only',
              allowedTools: currentProjectTools,
              readOnly: phase.read_only,
              mode: phase.mode,
              roleRef: admission.contract?.knowledgeDocId ?? phase.role,
              specializationRef: resolvedRuntime.candidate?.specialization ?? null,
              allowedCapabilities: admission.effectiveCapabilities,
              evidence: filesManifest.map((f) => ({
                source: 'playbook_artifact',
                path: f.path,
                required: false,
              })),
              tokenLimit: Math.min(state.budgets.maxTokens, 16000),
              rootDir,
            });

            const branchGraphValidation = validateDelegationGraph(
              plannedBranches.map((b) => ({
                delegation_id: `${childOpId}::${b.id}`,
                parent_delegation_id: childOpId,
                dependency_ids: [],
                depth: 1,
              })),
              { maxDepth: MAX_FAN_OUT_DEPTH, allowNested: false, rootParentId: childOpId },
            );
            if (!branchGraphValidation.ok && !limitTriggered) {
              limitTriggered = {
                trigger: 'fan_out_nested_forbidden',
                reason: `Граф делегирования fan_out отклонил ветки: ${branchGraphValidation.errors.join('; ')}`,
              };
            }

            const branchResultsByIndex = new Map<number, PlaybookFanOutBranchRecord>();
            const branchHandoffsV2: DelegationHandoffV2[] = [];
            const branchResultsV2: DelegationResultV2[] = [];
            const branchVerifiedEvidence: Record<string, VerifiedWorkerEvidence> = {};
            const confirmedBranchReads: string[] = [];
            let maxObservedConcurrency = 0;
            let launchedCount = 0;

            if (!limitTriggered && plannedBranches.length > 0) {
              let nextIdx = 0;
              let activeCount = 0;
              let stopLaunching = false;
              const baseArtifactsSnapshot = structuredClone(state.artifacts);
              const baseContextSnapshot = structuredClone(state.context);

              await new Promise<void>((resolveAll) => {
                const trySchedule = () => {
                  if (stopLaunching || phaseSignal.aborted) {
                    if (activeCount === 0) resolveAll();
                    return;
                  }

                  while (!stopLaunching && !phaseSignal.aborted && activeCount < effectiveMaxConcurrency && nextIdx < plannedBranches.length) {
                    const idx = nextIdx;
                    const branch = plannedBranches[idx];

                    // Pre-launch runaway & budget checks
                    if (launchedCount >= effectiveMaxBranches) {
                      limitTriggered = {
                        trigger: 'fan_out_max_branches',
                        reason: `Остановлен runaway fan_out на фазе "${phase.id}": достигнут лимит веток max_branches=${effectiveMaxBranches}.`,
                      };
                      stopLaunching = true;
                      break;
                    }
                    if (state.budgetsUsed.phasesExecuted >= state.budgets.maxPhases) {
                      limitTriggered = {
                        trigger: 'fan_out_budget_limit',
                        reason: `Остановлен fan_out на фазе "${phase.id}": исчерпан глобальный бюджет шагов (budgets.max_phases=${state.budgets.maxPhases}).`,
                      };
                      stopLaunching = true;
                      break;
                    }

                    const targetRefPhase = branch.phase_id ? phaseMap.get(branch.phase_id) : undefined;
                    if (targetRefPhase?.fan_out) {
                      limitTriggered = {
                        trigger: 'fan_out_nested_forbidden',
                        reason: `Остановлен вложенный fan_out: ветка "${branch.id}" ссылается на фазу "${targetRefPhase.id}" с fan_out (max depth=${MAX_FAN_OUT_DEPTH}).`,
                      };
                      stopLaunching = true;
                      break;
                    }

                    nextIdx += 1;
                    launchedCount += 1;
                    state.budgetsUsed.phasesExecuted += 1;
                    activeCount += 1;
                    if (activeCount > maxObservedConcurrency) {
                      maxObservedConcurrency = activeCount;
                    }

                    const branchStartMs = Date.now();
                    const branchStartedAt = new Date(branchStartMs).toISOString();
                    const safeBranchId = branch.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32);
                    const branchOpId = `${childOpId}-b${idx + 1}-${safeBranchId}`;
                    state.childOperationIds.push(branchOpId);

                    const branchOpSignal = startOperation({
                      id: branchOpId,
                      parentOperationId: childOpId,
                      sessionId: input.sessionId,
                      messageId: input.messageId,
                      method: 'PLAYBOOK_FAN_OUT_BRANCH',
                      path: `/api/intelligence/playbook/run/${playbook.id}/${phase.id}/branches/${branch.id}`,
                    });
                    const branchSignal = AbortSignal.any([phaseSignal, branchOpSignal]);

                    const effectivePhaseForBranch: PlaybookPhase = {
                      ...(targetRefPhase ?? phase),
                      id: `${phase.id}::${branch.id}`,
                      name: branch.name,
                      role: branch.role,
                      activity_type: branch.activity_type,
                      read_only: phase.read_only ? true : branch.read_only,
                      fan_out: undefined,
                    };

                    const branchAdmission = checkPhaseRoleAdmission(effectivePhaseForBranch, {
                      projectAllowedTools: currentProjectTools,
                      roleProfiles: input.roleProfiles,
                    });

                    const branchContract = branchAdmission.contract ?? resolveRoleContract(branch.role);
                    const branchDelegatedScope = computeDelegatedPermissionScope({
                      sessionAllowedTools: currentProjectTools ?? [],
                      parentReadOnly: phase.read_only,
                      parentCapabilities: admission.effectiveCapabilities,
                      phaseReadOnly: effectivePhaseForBranch.read_only,
                      phaseAllowedCapabilities: branchAdmission.effectiveCapabilities,
                      workerContract: branchContract,
                    });
                    const branchContextBuild = buildWorkerContextSubset({
                      parentPackage: phaseContextPkg.package,
                      workerTaskId: `${runId}:${phase.id}:branch:${branch.id}:${currentAttempt}`,
                      workerRoleRef: branchContract.knowledgeDocId,
                      workerObjective: branch.objective || `[${phase.name} / ${branch.name}] ${String(baseContextSnapshot.objective ?? playbook.description)}`,
                      workerAllowedCapabilities: branchDelegatedScope.allowedCapabilities,
                      workerReadOnly: branchDelegatedScope.readOnly,
                      rootDir,
                    });
                    const branchHandoffV2Build = createDelegationHandoffV2({
                      delegationId: `${childOpId}::${branch.id}`,
                      parentDelegationId: childOpId,
                      executionAttemptId,
                      phaseId: phase.id,
                      taskId: `${runId}:${phase.id}:branch:${branch.id}:${currentAttempt}`,
                      operationId: branchOpId,
                      parentOperationId: childOpId,
                      fromRole: admission.contract?.knowledgeDocId ?? phase.role,
                      toRole: branchContract.knowledgeDocId,
                      playbookRef: { id: playbook.id, version: playbook.version },
                      objective: branch.objective || `[${phase.name} / ${branch.name}] ${String(baseContextSnapshot.objective ?? playbook.description)}`,
                      acceptanceCriteria: handoff.acceptanceCriteria,
                      taskContextPackage: branchContextBuild.package,
                      permissionScope: branchDelegatedScope,
                      budget: {
                        maxTokens: branchContextBuild.package.token_budget.total_limit,
                        maxToolCalls: Math.max(1, state.budgets.maxToolCalls - state.budgetsUsed.toolCalls),
                        maxDurationMs: state.budgets.maxDurationMs,
                      },
                      cancellationPolicy: 'cascade_children',
                      depth: 1,
                      status: 'ready',
                      rootDir,
                    });
                    if (branchHandoffV2Build.validation.ok) {
                      branchHandoffsV2.push(branchHandoffV2Build.handoff);
                    }

                    void (async () => {
                      let bOutcome: PlaybookPhaseOutcome;
                      const bHandoff: AgentHandoffContract = {
                        ...handoff,
                        taskId: `${runId}:${phase.id}:branch:${branch.id}:${currentAttempt}`,
                        operationId: branchOpId,
                        parentOperationId: childOpId,
                        toRole: branchAdmission.contract?.knowledgeDocId ?? branch.role,
                        objective: branch.objective || `[${phase.name} / ${branch.name}] ${String(baseContextSnapshot.objective ?? playbook.description)}`,
                        allowedCapabilities: branchDelegatedScope.allowedCapabilities,
                      };

                      if (!branchAdmission.admitted) {
                        const admReason = branchAdmission.reasons.join('; ');
                        bOutcome = {
                          status: 'blocked',
                          summary: `Допуск роли для ветки "${branch.id}" отклонён: ${admReason}`,
                          error: admReason,
                        };
                      } else if (branch.read_only === false && phase.read_only) {
                        bOutcome = {
                          status: 'blocked',
                          summary: `Ветка "${branch.id}" нарушает read_only=true родительской фазы.`,
                          error: 'Попытка ослабить read_only в ветке fan_out.',
                        };
                      } else {
                        const executor =
                          input.phaseHandler ??
                          input.phaseExecutors?.[effectivePhaseForBranch.activity_type] ??
                          defaultExecutors[effectivePhaseForBranch.activity_type];
                        try {
                          bOutcome = await runWithAgentOperationContext(
                            { operationId: branchOpId, sessionId: input.sessionId, messageId: input.messageId },
                            () =>
                              executor({
                                runId,
                                executionAttemptId,
                                snapshotId: executionSnapshot.snapshotId,
                                playbook,
                                phase: effectivePhaseForBranch,
                                attempt: currentAttempt,
                                operationId: branchOpId,
                                rootOperationId: rootOpId,
                                projectId: input.projectId,
                                admission: branchAdmission,
                                handoff: bHandoff,
                                context: {
                                  ...structuredClone(baseContextSnapshot),
                                  branchId: branch.id,
                                  branchName: branch.name,
                                  ...(branch.input ? { branchInput: structuredClone(branch.input) } : {}),
                                  ...(branch.objective ? { objective: branch.objective } : {}),
                                },
                                artifacts: structuredClone(baseArtifactsSnapshot),
                                branchId: branch.id,
                                branchName: branch.name,
                                branchInput: branch.input ? structuredClone(branch.input) : undefined,
                                fanOutDepth: 1,
                                budgetsRemaining: {
                                  phases: Math.max(0, state.budgets.maxPhases - state.budgetsUsed.phasesExecuted),
                                  toolCalls: Math.max(0, state.budgets.maxToolCalls - state.budgetsUsed.toolCalls),
                                  tokens: Math.max(0, state.budgets.maxTokens - state.budgetsUsed.tokensUsed),
                                  retries: Math.max(0, state.budgets.maxRetries - state.budgetsUsed.retriesUsed),
                                },
                                signal: branchSignal,
                              }),
                          );
                        } catch (err) {
                          const aborted = branchSignal.aborted || phaseSignal.aborted || combinedSignal.aborted;
                          const errMsg = err instanceof Error ? err.message : 'Исключение при выполнении ветки fan_out';
                          bOutcome = {
                            status: aborted ? 'cancelled' : 'failed',
                            summary: errMsg,
                            error: errMsg,
                          };
                        }
                      }

                      state.budgetsUsed.toolCalls += Math.max(0, bOutcome.toolCallsUsed ?? 0);
                      state.budgetsUsed.tokensUsed += Math.max(0, bOutcome.tokensUsed ?? 0);

                      const bCancelled = branchSignal.aborted || phaseSignal.aborted || combinedSignal.aborted || bOutcome.status === 'cancelled';
                      const attemptedNested =
                        bOutcome.nestedFanOut !== undefined ||
                        (Array.isArray(bOutcome.spawnBranches) && bOutcome.spawnBranches.length > 0);

                      let finalBranchStatus: PlaybookFanOutBranchRecord['status'];
                      let branchErr = bOutcome.error;

                      if (bCancelled) {
                        finalBranchStatus = 'cancelled';
                        finishOperation(branchOpId, 'cancelled');
                      } else if (attemptedNested) {
                        finalBranchStatus = 'blocked';
                        branchErr = `Ветка "${branch.id}" попыталась запустить вложенный fan_out (запрещено, max depth=${MAX_FAN_OUT_DEPTH}).`;
                        finishOperation(branchOpId, 'failed');
                        if (!limitTriggered) {
                          limitTriggered = {
                            trigger: 'fan_out_nested_forbidden',
                            reason: branchErr,
                          };
                        }
                        stopLaunching = true;
                      } else {
                        const bConfirmedReads = bOutcome.confirmedReadFiles ?? [];
                        const bConfirmedChecks = bOutcome.confirmedChecks ?? [];
                        const bWorker: WorkerResultContract = {
                          schemaVersion: 1,
                          taskId: bHandoff.taskId,
                          operationId: branchOpId,
                          status: bOutcome.status,
                          summary: bOutcome.summary || `Ветка "${branch.name}" завершена (${bOutcome.status})`,
                          findings: Array.isArray(bOutcome.workerResult?.findings) ? bOutcome.workerResult!.findings : [],
                          filesInspected: Array.isArray(bOutcome.workerResult?.filesInspected)
                            ? bOutcome.workerResult!.filesInspected
                            : bConfirmedReads,
                          checks: Array.isArray(bOutcome.workerResult?.checks) ? bOutcome.workerResult!.checks : [],
                          unresolvedQuestions: Array.isArray(bOutcome.workerResult?.unresolvedQuestions)
                            ? bOutcome.workerResult!.unresolvedQuestions
                            : [],
                          limitations: Array.isArray(bOutcome.workerResult?.limitations)
                            ? bOutcome.workerResult!.limitations
                            : bOutcome.error
                              ? [bOutcome.error]
                              : [],
                        };
                        const bCheck = validateWorkerResult(bWorker, bHandoff, {
                          confirmedReadFiles: bConfirmedReads,
                          confirmedChecks: bConfirmedChecks,
                        });
                        if (!bCheck.ok && bOutcome.status === 'completed') {
                          finalBranchStatus = 'failed';
                          branchErr = bCheck.errors.join('; ');
                        } else {
                          finalBranchStatus = bOutcome.status;
                        }
                        if (finalBranchStatus === 'completed') {
                          for (const f of bConfirmedReads) {
                            if (!confirmedBranchReads.includes(f)) confirmedBranchReads.push(f);
                          }
                        }
                        finishOperation(branchOpId, finalBranchStatus === 'completed' ? 'completed' : 'failed');
                      }

                      const branchDuration = Date.now() - branchStartMs;
                      const isolatedBranchArtifacts = isPlainObject(bOutcome.artifactsPatch)
                        ? structuredClone(bOutcome.artifactsPatch)
                        : {};

                      const bRecord: PlaybookFanOutBranchRecord = {
                        branchId: branch.id,
                        branchName: branch.name,
                        taskId: bHandoff.taskId,
                        phaseId: phase.id,
                        roleId: branchAdmission.roleId,
                        operationId: branchOpId,
                        status: finalBranchStatus,
                        startedAt: branchStartedAt,
                        finishedAt: new Date().toISOString(),
                        durationMs: branchDuration,
                        summary: bOutcome.summary,
                        artifacts: isolatedBranchArtifacts,
                        ...(branchErr ? { error: branchErr } : {}),
                      };
                      branchResultsByIndex.set(idx, bRecord);

                      if (branchHandoffV2Build.validation.ok) {
                        const bConfirmedReads = bOutcome.confirmedReadFiles ?? [];
                        const bConfirmedChecks = bOutcome.confirmedChecks ?? [];
                        const bChecks = Array.isArray(bOutcome.workerResult?.checks) ? bOutcome.workerResult!.checks : [];
                        branchVerifiedEvidence[branchHandoffV2Build.handoff.delegation_id] = {
                          confirmedReadFiles: bConfirmedReads,
                          confirmedChecks: bConfirmedChecks,
                        };
                        branchResultsV2.push({
                          schemaVersion: 2,
                          delegation_id: branchHandoffV2Build.handoff.delegation_id,
                          taskId: bHandoff.taskId,
                          operationId: branchOpId,
                          status: finalBranchStatus,
                          acceptance_state: 'pending_manager_review',
                          summary: bOutcome.summary || `Ветка "${branch.name}" завершена (${finalBranchStatus})`,
                          findings: Array.isArray(bOutcome.workerResult?.findings) ? bOutcome.workerResult!.findings : [],
                          filesInspected: Array.isArray(bOutcome.workerResult?.filesInspected)
                            ? bOutcome.workerResult!.filesInspected
                            : bConfirmedReads,
                          checks: bChecks,
                          evidence_refs: bConfirmedReads.map((p) => `file:${p}`),
                          unresolvedQuestions: Array.isArray(bOutcome.workerResult?.unresolvedQuestions)
                            ? bOutcome.workerResult!.unresolvedQuestions
                            : [],
                          limitations: branchErr ? [branchErr] : [],
                        });
                      }

                      recordLifecycleEvent({
                        playbookEvent: 'fan_out.branch_completed',
                        operationId: branchOpId,
                        parentOperationId: childOpId,
                        category: 'subagent',
                        level: finalBranchStatus === 'completed' ? 'info' : 'warning',
                        status:
                          finalBranchStatus === 'completed'
                            ? 'completed'
                            : finalBranchStatus === 'cancelled'
                              ? 'cancelled'
                              : 'failed',
                        title: `Ветка fan_out [${finalBranchStatus}]: ${branch.name}`,
                        summary: bOutcome.summary,
                        phaseId: phase.id,
                        durationMs: branchDuration,
                        details: {
                          branchId: branch.id,
                          branchStatus: finalBranchStatus,
                        },
                        traceActorId: branchAdmission.roleId,
                        traceActorType: 'agent',
                      });

                      if (fanOutSpec.failure_policy === 'fail_fast' && finalBranchStatus !== 'completed') {
                        stopLaunching = true;
                      }

                      activeCount -= 1;
                      if (activeCount === 0 && (stopLaunching || phaseSignal.aborted || nextIdx >= plannedBranches.length)) {
                        resolveAll();
                      } else {
                        trySchedule();
                      }
                    })();
                  }

                  if (activeCount === 0) {
                    resolveAll();
                  }
                };

                trySchedule();
              });
            }

            // Deterministic branch aggregation by input index (never clobbering across branches)
            const orderedRecords: PlaybookFanOutBranchRecord[] = [];
            const skippedBranchIds: string[] = [];
            for (let i = 0; i < plannedBranches.length; i += 1) {
              const rec = branchResultsByIndex.get(i);
              if (rec) orderedRecords.push(rec);
              else skippedBranchIds.push(plannedBranches[i].id);
            }

            const completedBranchIds = orderedRecords.filter((r) => r.status === 'completed').map((r) => r.branchId);
            const failedBranchIds = orderedRecords.filter((r) => r.status === 'failed').map((r) => r.branchId);
            const blockedBranchIds = orderedRecords.filter((r) => r.status === 'blocked').map((r) => r.branchId);
            const cancelledBranchIds = orderedRecords.filter((r) => r.status === 'cancelled').map((r) => r.branchId);

            if (!isPlainObject(state.artifacts.branches)) {
              state.artifacts.branches = {};
            }
            const branchesArtifactsMap = state.artifacts.branches as Record<string, unknown>;
            const branchesByIdSummary: Record<string, unknown> = {};
            for (const rec of orderedRecords) {
              const entry = {
                branchId: rec.branchId,
                branchName: rec.branchName,
                taskId: rec.taskId,
                status: rec.status,
                summary: rec.summary,
                artifacts: structuredClone(rec.artifacts),
                ...(rec.error ? { error: rec.error } : {}),
              };
              branchesArtifactsMap[rec.branchId] = entry;
              branchesByIdSummary[rec.branchId] = entry;
            }

            const aggregatedResults = orderedRecords.map((rec) => ({
              branchId: rec.branchId,
              branchName: rec.branchName,
              taskId: rec.taskId,
              status: rec.status,
              summary: rec.summary,
              artifacts: structuredClone(rec.artifacts),
            }));

            const branchReconciliation = branchHandoffsV2.length > 0
              ? reconcileDelegationResults({
                  handoffs: branchHandoffsV2,
                  results: branchResultsV2,
                  verifiedEvidenceByDelegationId: branchVerifiedEvidence,
                  managerActorId: 'role.manager',
                  rootDir,
                })
              : null;

            if (branchReconciliation) {
              try {
                recordDecisionTraceEvent({
                  execution_attempt_id: executionAttemptId,
                  snapshot_id: executionSnapshot.snapshotId,
                  event_type: 'artifact_validation',
                  actor: { type: 'verification', id: 'role.manager' },
                  phase_id: phase.id,
                  decision: `Reconciled fan_out (${phase.id}): accepted=${branchReconciliation.acceptedIds.length}, rejected=${branchReconciliation.rejectedIds.length}`,
                  output_refs: branchReconciliation.acceptedIds.map((id) => `delegation:${id}`),
                  status: branchReconciliation.rejectedIds.length === 0 ? 'ok' : 'partial',
                  contract_versions: { delegation: '2.0.0' },
                }, { rootDir });
              } catch {
                // Non-fatal trace recording fallback
              }
            }

            if (!isPlainObject(state.artifacts.fan_out)) {
              state.artifacts.fan_out = {};
            }
            const fanOutAggregate = {
              phaseId: phase.id,
              totalRequested: plannedBranches.length,
              launchedCount,
              skippedCount: skippedBranchIds.length,
              maxConcurrency: effectiveMaxConcurrency,
              maxBranches: effectiveMaxBranches,
              maxObservedConcurrency,
              truncatedByLimit: Boolean(limitTriggered),
              limitReason: limitTriggered?.reason ?? null,
              completedCount: completedBranchIds.length,
              failedCount: failedBranchIds.length,
              blockedCount: blockedBranchIds.length,
              cancelledCount: cancelledBranchIds.length,
              branchesOrder: orderedRecords.map((r) => r.branchId),
              branchesById: branchesByIdSummary,
              aggregatedResults,
              ...(branchReconciliation
                ? {
                    delegationReconciliation: {
                      acceptedIds: branchReconciliation.acceptedIds,
                      rejectedIds: branchReconciliation.rejectedIds,
                      needsRevisionIds: branchReconciliation.needsRevisionIds,
                      overallStatus: branchReconciliation.overallStatus,
                    },
                  }
                : {}),
            };
            (state.artifacts.fan_out as Record<string, unknown>)[phase.id] = fanOutAggregate;
            state.artifacts[`phase_${phase.id}`] = fanOutAggregate;
            if (fanOutSpec.merge_key) {
              state.artifacts[fanOutSpec.merge_key] = aggregatedResults;
            }
            if (confirmedBranchReads.length > 0) {
              const prevFiles = Array.isArray(state.artifacts.files_read)
                ? state.artifacts.files_read.filter((p): p is string => typeof p === 'string')
                : [];
              state.artifacts.files_read = [...new Set([...prevFiles, ...confirmedBranchReads])];
            }

            const phaseDurationMs = Date.now() - phaseStartedMs;

            // 1) Cancellation / timeout cascade wins
            if (combinedSignal.aborted || cancelledBranchIds.length > 0) {
              finishOperation(childOpId, 'cancelled');
              const cancelReason = timedOutByBudget
                ? `Превышен бюджет длительности Playbook (${playbook.budgets.max_duration_ms} мс).`
                : 'Выполнение параллельных веток fan_out отменено.';
              state.phaseHistory.push({
                phaseId: phase.id,
                phaseName: phase.name,
                activityType: phase.activity_type,
                roleId: admission.roleId,
                operationId: childOpId,
                attempt: currentAttempt,
                status: 'cancelled',
                startedAt: phaseStartedAt,
                finishedAt: new Date().toISOString(),
                durationMs: phaseDurationMs,
                summary: cancelReason,
                handoff,
                fanOut: {
                  totalRequested: plannedBranches.length,
                  launchedCount,
                  maxConcurrency: effectiveMaxConcurrency,
                  maxBranches: effectiveMaxBranches,
                  maxObservedConcurrency,
                  truncatedByLimit: Boolean(limitTriggered),
                  ...(limitTriggered ? { limitReason: limitTriggered.reason } : {}),
                  branches: orderedRecords,
                },
                error: cancelReason,
              });
              recordLifecycleEvent({
                playbookEvent: 'phase.completed',
                operationId: childOpId,
                parentOperationId: rootOpId,
                category: 'subagent',
                level: 'warning',
                status: 'cancelled',
                title: `Фаза fan_out отменена: ${phase.name}`,
                summary: cancelReason,
                phaseId: phase.id,
                durationMs: phaseDurationMs,
                traceActorId: admission.roleId,
              });
              const targetState: PlaybookTerminalState = timedOutByBudget ? 'failed' : 'cancelled';
              applyTarget(phase.id, targetState, timedOutByBudget ? 'budget_limit' : 'cancelled', cancelReason);
              return finalize(targetState, cancelReason, timedOutByBudget ? cancelReason : null);
            }

            // 2) Runaway / limit protection -> blocked (0 completed) or partial (>0 completed) + Manager escalation
            if (limitTriggered) {
              const outcomeStatus: 'blocked' | 'partial' = completedBranchIds.length > 0 ? 'partial' : 'blocked';
              finishOperation(childOpId, 'failed');

              escalateToManager({
                phase,
                parentOpId: childOpId,
                trigger: limitTriggered.trigger,
                reason: limitTriggered.reason,
                outcomeStatus,
                completedBranchIds,
                skippedBranchIds,
              });

              const fanOutPhaseRecord: PlaybookPhaseExecutionRecord = {
                phaseId: phase.id,
                phaseName: phase.name,
                activityType: phase.activity_type,
                roleId: admission.roleId,
                operationId: childOpId,
                attempt: currentAttempt,
                status: outcomeStatus,
                startedAt: phaseStartedAt,
                finishedAt: new Date().toISOString(),
                durationMs: phaseDurationMs,
                summary: `${limitTriggered.reason} (завершено веток: ${completedBranchIds.length}/${plannedBranches.length})`,
                handoff,
                fanOut: {
                  totalRequested: plannedBranches.length,
                  launchedCount,
                  maxConcurrency: effectiveMaxConcurrency,
                  maxBranches: effectiveMaxBranches,
                  maxObservedConcurrency,
                  truncatedByLimit: true,
                  limitReason: limitTriggered.reason,
                  branches: orderedRecords,
                },
                error: limitTriggered.reason,
              };
              state.phaseHistory.push(fanOutPhaseRecord);

              recordLifecycleEvent({
                playbookEvent: 'phase.completed',
                operationId: childOpId,
                parentOperationId: rootOpId,
                category: 'subagent',
                level: outcomeStatus === 'blocked' ? 'error' : 'warning',
                status: 'failed',
                title: `Фаза fan_out остановлена (${outcomeStatus}): ${phase.name}`,
                summary: fanOutPhaseRecord.summary,
                phaseId: phase.id,
                durationMs: phaseDurationMs,
                details: {
                  phaseStatus: outcomeStatus,
                  completedBranches: completedBranchIds.length,
                  skippedBranches: skippedBranchIds.length,
                },
                traceActorId: admission.roleId,
                traceActorType: 'runtime',
              });

              applyTarget(phase.id, outcomeStatus, 'fan_out_limit', limitTriggered.reason, false, {
                escalationTarget: 'role.manager',
                completedBranches: completedBranchIds.length,
                skippedBranches: skippedBranchIds.length,
              });
              return finalize(outcomeStatus, limitTriggered.reason, limitTriggered.reason);
            }

            // 3) Evaluate bounded fan_out completion / failure / outputs / exit_condition
            const hasBlockingOrFailedBranch = failedBranchIds.length > 0 || blockedBranchIds.length > 0;
            const fanOutStatus: 'completed' | 'failed' | 'blocked' =
              blockedBranchIds.length > 0 && completedBranchIds.length === 0
                ? 'blocked'
                : hasBlockingOrFailedBranch
                  ? 'failed'
                  : 'completed';

            let missingOutputErr: string | null = null;
            if (fanOutStatus === 'completed') {
              for (const expectedOut of phase.expected_outputs) {
                const hasOutput = Object.hasOwn(state.artifacts, expectedOut.id);
                if (expectedOut.required && !hasOutput) {
                  missingOutputErr = `Отсутствует обязательный результат фазы "${phase.id}": "${expectedOut.id}".`;
                  break;
                }
                if (hasOutput) {
                  const outputCheck = validatePayloadAgainstSchemaRef({
                    label: `artifacts.${expectedOut.id}`,
                    value: state.artifacts[expectedOut.id],
                    schemaRef: expectedOut.schema_ref,
                    rootDir,
                    customSchemas: input.payloadSchemas,
                    allowUnknownSchemaRef: input.strictSchemaRef === false,
                  });
                  if (!outputCheck.ok) {
                    missingOutputErr = `Результат фазы "${phase.id}.${expectedOut.id}" не прошёл проверку schema_ref: ${outputCheck.errors.join('; ')}`;
                    break;
                  }
                }
              }
            }
            let exitErr: string | null = null;
            if (fanOutStatus === 'completed' && !missingOutputErr && phase.exit_condition) {
              if (!evaluatePlaybookExpression(phase.exit_condition, buildExpressionScope(playbook, state))) {
                exitErr = `exit_condition фазы "${phase.id}" не выполнено.`;
              }
            }

            const finalFanOutStatus: 'completed' | 'failed' | 'blocked' = missingOutputErr
              ? 'blocked'
              : exitErr
                ? 'failed'
                : fanOutStatus;
            const fanOutSummary =
              `Параллельный fan_out (${phase.name}): завершено ${completedBranchIds.length}/${plannedBranches.length}` +
              (failedBranchIds.length > 0 ? `, ошибок: ${failedBranchIds.length}` : '') +
              (blockedBranchIds.length > 0 ? `, заблокировано: ${blockedBranchIds.length}` : '') +
              ` (maxConcurrency=${effectiveMaxConcurrency}, observed=${maxObservedConcurrency}).`;
            const fanOutErr = missingOutputErr || exitErr || (hasBlockingOrFailedBranch ? fanOutSummary : undefined);

            finishOperation(childOpId, finalFanOutStatus === 'completed' ? 'completed' : 'failed');

            const phaseRecord: PlaybookPhaseExecutionRecord = {
              phaseId: phase.id,
              phaseName: phase.name,
              activityType: phase.activity_type,
              roleId: admission.roleId,
              operationId: childOpId,
              attempt: currentAttempt,
              status: finalFanOutStatus,
              startedAt: phaseStartedAt,
              finishedAt: new Date().toISOString(),
              durationMs: phaseDurationMs,
              summary: fanOutSummary,
              handoff,
              runtimeResolution: resolvedRuntime.resolution,
              fanOut: {
                totalRequested: plannedBranches.length,
                launchedCount,
                maxConcurrency: effectiveMaxConcurrency,
                maxBranches: effectiveMaxBranches,
                maxObservedConcurrency,
                truncatedByLimit: false,
                branches: orderedRecords,
              },
              ...(fanOutErr ? { error: fanOutErr } : {}),
            };
            state.phaseHistory.push(phaseRecord);

            recordLifecycleEvent({
              playbookEvent: 'phase.completed',
              operationId: childOpId,
              parentOperationId: rootOpId,
              category: 'subagent',
              level: finalFanOutStatus === 'completed' ? 'info' : 'error',
              status: finalFanOutStatus === 'completed' ? 'completed' : 'failed',
              title: `Фаза fan_out ${finalFanOutStatus === 'completed' ? 'завершена' : 'остановлена'}: ${phase.name}`,
              summary: fanOutSummary,
              phaseId: phase.id,
              durationMs: phaseDurationMs,
              details: {
                phaseStatus: finalFanOutStatus,
                completedBranches: completedBranchIds.length,
                failedBranches: failedBranchIds.length,
                maxObservedConcurrency,
              },
              traceActorId: admission.roleId,
              traceActorType: 'agent',
              outputSummary: fanOutSummary,
            });

            if (finalFanOutStatus !== 'completed') {
              const failureTarget = phase.on_failure?.target ?? (finalFanOutStatus === 'blocked' ? 'blocked' : 'failed');
              const failureReason = phase.on_failure?.reason || fanOutErr || fanOutSummary;
              const terminal = applyTarget(
                phase.id,
                failureTarget,
                missingOutputErr ? 'exit_blocked' : 'on_failure',
                failureReason,
              );
              if (terminal) {
                return finalize(terminal, failureReason, fanOutErr || failureReason);
              }
              persistRunSnapshot(state);
              continue;
            }

            const decisionInterrupt = await evaluatePhaseDecisionPoints(phase, phaseRecord);
            if (decisionInterrupt) {
              return finalize(decisionInterrupt.terminal, decisionInterrupt.reason, decisionInterrupt.error);
            }

            // Transition routing after completed fan_out phase
            if (phase.next) {
              phaseRecord.selectedTransition = { when: 'next', target: phase.next, matched: true };
              const terminal = applyTarget(phase.id, phase.next, 'next', `Последовательный переход к "${phase.next}".`, true);
              if (terminal) {
                return finalize(terminal, `Сценарий "${playbook.name}" успешно завершён.`);
              }
              persistRunSnapshot(state);
              continue;
            }

            if (Array.isArray(phase.transitions)) {
              const transitionScope = buildExpressionScope(playbook, state);
              let matchedTarget: string | null = null;
              let matchedWhen = '';
              for (const tr of phase.transitions) {
                if (tr.when === 'always') {
                  matchedTarget = tr.target;
                  matchedWhen = 'always';
                  break;
                }
                if (evaluatePlaybookExpression(tr.when, transitionScope)) {
                  matchedTarget = tr.target;
                  matchedWhen = JSON.stringify(tr.when);
                  break;
                }
              }

              if (!matchedTarget) {
                const noMatchMsg = `Ни одно условие transitions в фазе "${phase.id}" не сработало и fallback when="always" отсутствует.`;
                const target = phase.on_failure?.target ?? 'blocked';
                const combinedReason = phase.on_failure?.reason ? `${noMatchMsg} (${phase.on_failure.reason})` : noMatchMsg;
                const terminal = applyTarget(phase.id, target, 'unmatched_transition', combinedReason, false, {
                  unmatchedTransitions: true,
                });
                if (terminal) {
                  return finalize(terminal, combinedReason, combinedReason);
                }
                persistRunSnapshot(state);
                continue;
              }

              phaseRecord.selectedTransition = { when: matchedWhen, target: matchedTarget, matched: true };
              const terminal = applyTarget(
                phase.id,
                matchedTarget,
                'transition',
                `Условие ${matchedWhen} -> "${matchedTarget}".`,
                true,
              );
              if (terminal) {
                return finalize(
                  terminal,
                  terminal === 'completed'
                    ? `Сценарий "${playbook.name}" завершён по переходу.`
                    : `Сценарий остановлен в состоянии "${terminal}" после фазы "${phase.id}".`,
                  terminal === 'failed' ? `Переход к состоянию failed после фазы "${phase.id}".` : null,
                );
              }
              persistRunSnapshot(state);
              continue;
            }

            return finalize('failed', `У фазы "${phase.id}" отсутствует выходной переход.`, 'Missing phase transition');
          }

          const executor =
            input.phaseHandler ??
            input.phaseExecutors?.[phase.activity_type] ??
            defaultExecutors[phase.activity_type];

          let outcome: PlaybookPhaseOutcome;
          try {
            outcome = await runWithAgentOperationContext(
              { operationId: childOpId, sessionId: input.sessionId, messageId: input.messageId },
              () =>
                executor({
                  runId,
                  executionAttemptId,
                  snapshotId: executionSnapshot.snapshotId,
                  playbook,
                  phase,
                  attempt: currentAttempt,
                  operationId: childOpId,
                  rootOperationId: rootOpId,
                  projectId: input.projectId,
                  admission,
                  handoff,
                  context: structuredClone(state.context),
                  artifacts: structuredClone(state.artifacts),
                  fanOutDepth: 0,
                  budgetsRemaining: {
                    phases: Math.max(0, state.budgets.maxPhases - state.budgetsUsed.phasesExecuted),
                    toolCalls: Math.max(0, state.budgets.maxToolCalls - state.budgetsUsed.toolCalls),
                    tokens: Math.max(0, state.budgets.maxTokens - state.budgetsUsed.tokensUsed),
                    retries: Math.max(0, state.budgets.maxRetries - state.budgetsUsed.retriesUsed),
                  },
                  signal: phaseSignal,
                }),
            );
          } catch (err) {
            const isAborted = combinedSignal.aborted || childSignal.aborted;
            const errMsg = err instanceof Error ? err.message : 'Исключение при выполнении фазы Playbook';
            outcome = {
              status: isAborted ? 'cancelled' : 'failed',
              summary: errMsg,
              error: errMsg,
            };
          }

          state.budgetsUsed.toolCalls += Math.max(0, outcome.toolCallsUsed ?? 0);
          state.budgetsUsed.tokensUsed += Math.max(0, outcome.tokensUsed ?? 0);

          if (combinedSignal.aborted || outcome.status === 'cancelled') {
            finishOperation(childOpId, 'cancelled');
            const phaseDuration = Date.now() - phaseStartedMs;
            const cancelReason = timedOutByBudget
              ? `Превышен бюджет длительности Playbook (${playbook.budgets.max_duration_ms} мс).`
              : outcome.error || 'Выполнение фазы отменено.';
            state.phaseHistory.push({
              phaseId: phase.id,
              phaseName: phase.name,
              activityType: phase.activity_type,
              roleId: admission.roleId,
              operationId: childOpId,
              attempt: currentAttempt,
              status: 'cancelled',
              startedAt: phaseStartedAt,
              finishedAt: new Date().toISOString(),
              durationMs: phaseDuration,
              summary: cancelReason,
              handoff,
              error: cancelReason,
            });
            recordLifecycleEvent({
              playbookEvent: 'phase.completed',
              operationId: childOpId,
              parentOperationId: rootOpId,
              category: 'subagent',
              level: 'warning',
              status: 'cancelled',
              title: `Фаза отменена: ${phase.name}`,
              summary: cancelReason,
              phaseId: phase.id,
              durationMs: phaseDuration,
              traceActorId: phase.role,
            });
            const targetState: PlaybookTerminalState = timedOutByBudget ? 'failed' : 'cancelled';
            applyTarget(phase.id, targetState, timedOutByBudget ? 'budget_limit' : 'cancelled', cancelReason);
            return finalize(targetState, cancelReason, timedOutByBudget ? cancelReason : null);
          }

          // Merge artifact outputs from phase outcome
          if (isPlainObject(outcome.artifactsPatch)) {
            Object.assign(state.artifacts, outcome.artifactsPatch);
          }

          // Construct and validate worker-result.v1
          const confirmedReads = outcome.confirmedReadFiles ?? [];
          const confirmedChecks = outcome.confirmedChecks ?? [];
          const rawWorkerResult: WorkerResultContract = {
            schemaVersion: 1,
            taskId: handoff.taskId,
            operationId: childOpId,
            status: outcome.status,
            summary: outcome.summary || `Фаза "${phase.name}" завершена со статусом ${outcome.status}`,
            findings: Array.isArray(outcome.workerResult?.findings) ? outcome.workerResult!.findings : [],
            filesInspected: Array.isArray(outcome.workerResult?.filesInspected)
              ? outcome.workerResult!.filesInspected
              : confirmedReads,
            checks: Array.isArray(outcome.workerResult?.checks) ? outcome.workerResult!.checks : [],
            unresolvedQuestions: Array.isArray(outcome.workerResult?.unresolvedQuestions)
              ? outcome.workerResult!.unresolvedQuestions
              : [],
            limitations: Array.isArray(outcome.workerResult?.limitations)
              ? outcome.workerResult!.limitations
              : outcome.error
                ? [outcome.error]
                : [],
          };

          const workerCheck = validateWorkerResult(rawWorkerResult, handoff, {
            confirmedReadFiles: confirmedReads,
            confirmedChecks,
          });
          const effectiveStatus: 'completed' | 'failed' | 'blocked' =
            !workerCheck.ok && outcome.status === 'completed'
              ? 'failed'
              : outcome.status;
          const phaseValidationErrors = workerCheck.ok ? undefined : workerCheck.errors;

          finishOperation(childOpId, effectiveStatus === 'completed' ? 'completed' : 'failed');
          const phaseDurationMs = Date.now() - phaseStartedMs;

          // Check required expected_outputs and runtime schema_ref validation when phase reported completed
          let missingRequiredOutput: string | null = null;
          if (effectiveStatus === 'completed') {
            for (const expectedOut of phase.expected_outputs) {
              const hasOutput = Object.hasOwn(state.artifacts, expectedOut.id);
              if (expectedOut.required && !hasOutput) {
                missingRequiredOutput = `Отсутствует обязательный результат фазы "${phase.id}": "${expectedOut.id}".`;
                break;
              }
              if (hasOutput) {
                const schemaCheck = validatePayloadAgainstSchemaRef({
                  label: `artifacts.${expectedOut.id}`,
                  value: state.artifacts[expectedOut.id],
                  schemaRef: expectedOut.schema_ref,
                  rootDir,
                  customSchemas: input.payloadSchemas,
                  allowUnknownSchemaRef: input.strictSchemaRef === false,
                });
                if (!schemaCheck.ok) {
                  missingRequiredOutput = `Результат фазы "${phase.id}.${expectedOut.id}" не прошёл проверку schema_ref: ${schemaCheck.errors.join('; ')}`;
                  break;
                }
              }
            }
          }

          // Check exit_condition when phase reported completed
          let exitConditionFailed: string | null = null;
          if (effectiveStatus === 'completed' && !missingRequiredOutput && phase.exit_condition) {
            const exitScope = buildExpressionScope(playbook, state);
            if (!evaluatePlaybookExpression(phase.exit_condition, exitScope)) {
              exitConditionFailed = `exit_condition фазы "${phase.id}" не выполнено.`;
            }
          }

          const finalPhaseStatus: 'completed' | 'failed' | 'blocked' =
            missingRequiredOutput
              ? 'blocked'
              : exitConditionFailed
                ? 'failed'
                : effectiveStatus;

          const phaseError = outcome.error || missingRequiredOutput || exitConditionFailed || (phaseValidationErrors ? phaseValidationErrors.join('; ') : undefined);

          const phaseRecord: PlaybookPhaseExecutionRecord = {
            phaseId: phase.id,
            phaseName: phase.name,
            activityType: phase.activity_type,
            roleId: admission.roleId,
            operationId: childOpId,
            attempt: currentAttempt,
            status: finalPhaseStatus,
            startedAt: phaseStartedAt,
            finishedAt: new Date().toISOString(),
            durationMs: phaseDurationMs,
            summary: outcome.summary,
            handoff,
            workerResult: workerCheck.value ?? rawWorkerResult,
            validationErrors: phaseValidationErrors,
            runtimeResolution: resolvedRuntime.resolution,
            ...(phaseError ? { error: phaseError } : {}),
          };
          state.phaseHistory.push(phaseRecord);

          recordLifecycleEvent({
            playbookEvent: 'phase.completed',
            operationId: childOpId,
            parentOperationId: rootOpId,
            category: 'subagent',
            level: finalPhaseStatus === 'completed' ? 'info' : finalPhaseStatus === 'blocked' ? 'warning' : 'error',
            status: finalPhaseStatus === 'completed' ? 'completed' : 'failed',
            title: `Фаза ${finalPhaseStatus === 'completed' ? 'завершена' : 'остановлена'}: ${phase.name}`,
            summary: outcome.summary,
            phaseId: phase.id,
            durationMs: phaseDurationMs,
            details: {
              phaseStatus: finalPhaseStatus,
              toolCallsUsed: outcome.toolCallsUsed ?? 0,
              ...(playbook.observability.include_artifact_refs
                ? { artifactKeys: Object.keys(state.artifacts).join(',') }
                : {}),
            },
            traceActorId: admission.roleId,
            traceActorType: 'agent',
            outputSummary: outcome.summary,
          });

          // Failure / blocked routing via on_failure
          if (finalPhaseStatus !== 'completed') {
            const failureTarget = phase.on_failure?.target ?? (finalPhaseStatus === 'blocked' ? 'blocked' : 'failed');
            const failureReason = phase.on_failure?.reason || phaseError || `Фаза "${phase.id}" завершилась со статусом ${finalPhaseStatus}.`;
            const terminal = applyTarget(
              phase.id,
              failureTarget,
              missingRequiredOutput ? 'exit_blocked' : 'on_failure',
              failureReason,
            );
            if (terminal) {
              return finalize(terminal, failureReason, phaseError || failureReason);
            }
            persistRunSnapshot(state);
            continue;
          }

          const decisionInterrupt = await evaluatePhaseDecisionPoints(phase, phaseRecord);
          if (decisionInterrupt) {
            return finalize(decisionInterrupt.terminal, decisionInterrupt.reason, decisionInterrupt.error);
          }

          // Normal transition evaluation: next XOR transitions[]
          if (phase.next) {
            phaseRecord.selectedTransition = {
              when: 'next',
              target: phase.next,
              matched: true,
            };
            const terminal = applyTarget(phase.id, phase.next, 'next', `Последовательный переход к "${phase.next}".`, true);
            if (terminal) {
              return finalize(terminal, `Сценарий "${playbook.name}" успешно завершён.`);
            }
            persistRunSnapshot(state);
            continue;
          }

          if (Array.isArray(phase.transitions)) {
            const transitionScope = buildExpressionScope(playbook, state);
            let matchedTarget: string | null = null;
            let matchedWhen = '';
            const evaluatedConditions: Array<{ when: string; matched: boolean }> = [];
            for (const tr of phase.transitions) {
              if (tr.when === 'always') {
                matchedTarget = tr.target;
                matchedWhen = 'always';
                evaluatedConditions.push({ when: 'always', matched: true });
                break;
              }
              const exprResult = evaluatePlaybookExpression(tr.when, transitionScope);
              evaluatedConditions.push({ when: JSON.stringify(tr.when), matched: exprResult });
              if (exprResult) {
                matchedTarget = tr.target;
                matchedWhen = JSON.stringify(tr.when);
                break;
              }
            }

            if (!matchedTarget) {
              const noMatchMsg = `Ни одно условие transitions в фазе "${phase.id}" не сработало и fallback when="always" отсутствует.`;
              const noMatchTarget = phase.on_failure?.target ?? 'blocked';
              const combinedReason = phase.on_failure?.reason
                ? `${noMatchMsg} (${phase.on_failure.reason})`
                : noMatchMsg;
              const terminal = applyTarget(
                phase.id,
                noMatchTarget,
                'unmatched_transition',
                combinedReason,
                false,
                {
                  unmatchedTransitions: true,
                  ...(playbook.observability.include_expression_results
                    ? { evaluatedCount: evaluatedConditions.length }
                    : {}),
                },
              );
              if (terminal) {
                return finalize(terminal, combinedReason, combinedReason);
              }
              persistRunSnapshot(state);
              continue;
            }

            phaseRecord.selectedTransition = {
              when: matchedWhen,
              target: matchedTarget,
              matched: true,
            };
            const terminal = applyTarget(
              phase.id,
              matchedTarget,
              'transition',
              `Условие ${matchedWhen} -> "${matchedTarget}".`,
              true,
              playbook.observability.include_expression_results
                ? { evaluatedCount: evaluatedConditions.length }
                : undefined,
            );
            if (terminal) {
              return finalize(
                terminal,
                terminal === 'completed'
                  ? `Сценарий "${playbook.name}" завершён по переходу.`
                  : `Сценарий остановлен в состоянии "${terminal}" после фазы "${phase.id}".`,
                terminal === 'failed' ? `Переход к состоянию failed после фазы "${phase.id}".` : null,
              );
            }
            persistRunSnapshot(state);
            continue;
          }

          return finalize('failed', `У фазы "${phase.id}" отсутствует выходной переход.`, 'Missing phase transition');
        }

        return finalize('completed', `Сценарий "${playbook.name}" завершён.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Неожиданная ошибка Playbook Engine';
        return finalize(combinedSignal.aborted && !timedOutByBudget ? 'cancelled' : 'failed', msg, msg);
      }
    },
  );

  runCompletionPromises.set(runId, runPromise);
  void runPromise.finally(() => {
    setTimeout(() => runCompletionPromises.delete(runId), 60_000);
  });
  return runPromise;
}
