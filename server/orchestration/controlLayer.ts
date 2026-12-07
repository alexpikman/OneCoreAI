import fs from 'node:fs';
import path from 'node:path';
import { ensureOneCoreDirs } from '../paths';
import { isProjectToolAllowed, type ProjectTool } from '../permissionManager';
import {
  deleteProjectFile,
  execProjectCommand,
  listProjectFiles,
  readProjectFile,
  searchProjectCode,
  writeProjectFile,
} from '../projectAgent';
import { getProjectById } from '../projectsManager';
import {
  consumeConfirmationTicket,
  createConfirmationTicket,
  formatEffectsList,
  getCapabilityContractByOperation,
  validateOperationInput,
  validateOperationOutput,
  verifyObservedEffects,
  type CapabilityEffect,
  type CapabilityOperationContract,
} from './capabilityContracts';
import {
  computeCanonicalHash,
  recordDecisionTraceEvent,
  type DecisionTraceAlternative,
  type DecisionTracePolicyCheck,
} from './decisionTrace';
import { evaluateCriticalActionRisk, isOutsideProjectPath } from './godModeGuard';
import {
  getBuiltinCodeAuditPlaybook,
  getBuiltinLinearAuditPlaybook,
  type PhaseAdmissionResult,
  type PlaybookDefinition,
} from './playbookValidator';

export type ExecutionFailureCategory =
  | 'validation_failure'
  | 'authorization_denial'
  | 'guardrail_denial'
  | 'confirmation_denied'
  | 'confirmation_timeout'
  | 'confirmation_revoked'
  | 'tool_failure'
  | 'budget_exceeded'
  | 'cancellation'
  | 'output_validation_failure'
  | 'effect_violation';

export interface ResolvedExecutionIntent {
  intent: { id: string; version: string };
  confidence: number;
  matchedSignals: string[];
  candidates: DecisionTraceAlternative[];
}

export interface AuthorizationEvaluationInput {
  projectId?: string;
  readOnlyPhase?: boolean;
  readOnlyVerifiedCommand?: boolean;
  command?: string;
  mode?: string;
  allowSideEffects?: boolean;
  allowCriticalActions?: boolean;
  revokedResources?: string[];
  admission?: Pick<PhaseAdmissionResult, 'roleId' | 'admitted' | 'contract' | 'effectiveCapabilities' | 'reasons'>;
  operation: CapabilityOperationContract;
  declaredEffects: CapabilityEffect[];
}

export interface AuthorizationEvaluationResult {
  allowed: boolean;
  failureCategory?: ExecutionFailureCategory;
  reason: string;
  checks: DecisionTracePolicyCheck[];
}

export interface ControlLayerExecutionInput {
  executionAttemptId: string;
  snapshotId: string | null;
  phaseId?: string | null;
  operationId: string;
  projectId?: string;
  args: Record<string, unknown>;
  contextHash?: string;
  authorizationContext?: {
    readOnlyPhase?: boolean;
    readOnlyVerifiedCommand?: boolean;
    mode?: string;
    allowSideEffects?: boolean;
    allowCriticalActions?: boolean;
    revokedResources?: string[];
    admission?: Pick<PhaseAdmissionResult, 'roleId' | 'admitted' | 'contract' | 'effectiveCapabilities' | 'reasons'>;
  };
  confirmationTicketId?: string;
  requireConfirmationTicket?: boolean;
  idempotencyKey?: string;
  budgetsRemaining?: {
    toolCalls?: number;
  };
  signal?: AbortSignal;
  rootDir?: string;
  actorId?: string;
  summary?: string;
  customExecutor?: (args: Record<string, unknown>) => Promise<{
    data: Record<string, unknown>;
    observedEffects: CapabilityEffect[];
    exitStatus?: string | number;
  }>;
}

export interface ControlLayerExecutionResult {
  ok: boolean;
  status: 'completed' | 'blocked' | 'failed' | 'cancelled';
  failureCategory?: ExecutionFailureCategory;
  operationId: string;
  toolId: string;
  argsHash: string;
  contextHash: string;
  idempotencyKey?: string;
  idempotentReplay: boolean;
  declaredEffects: CapabilityEffect[];
  observedEffects: CapabilityEffect[];
  policyChecks: DecisionTracePolicyCheck[];
  confirmationTicketId?: string;
  data?: Record<string, unknown>;
  durationMs: number;
  exitStatus: string | number;
  error?: string;
}

interface CachedIdempotentEntry {
  argsHash: string;
  expiresAtMs: number;
  result: ControlLayerExecutionResult;
}

const idempotencyCache = new Map<string, CachedIdempotentEntry>();
let loadedIdempotencyPath: string | null = null;

function getIdempotencyFilePath(): string {
  return path.join(ensureOneCoreDirs().databaseDir, 'control-layer-idempotency.json');
}

function ensureIdempotencyLoaded(): void {
  const currentPath = getIdempotencyFilePath();
  if (loadedIdempotencyPath === currentPath) {
    const now = Date.now();
    for (const [key, entry] of idempotencyCache) {
      if (entry.expiresAtMs <= now) idempotencyCache.delete(key);
    }
    return;
  }
  loadedIdempotencyPath = currentPath;
  idempotencyCache.clear();
  if (!fs.existsSync(currentPath)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(currentPath, 'utf-8')) as Record<string, CachedIdempotentEntry>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const now = Date.now();
      for (const [key, entry] of Object.entries(parsed)) {
        if (
          entry &&
          typeof entry.argsHash === 'string' &&
          typeof entry.expiresAtMs === 'number' &&
          entry.expiresAtMs > now &&
          entry.result &&
          typeof entry.result === 'object'
        ) {
          idempotencyCache.set(key, entry);
        }
      }
    }
  } catch {
    idempotencyCache.clear();
  }
}

function persistIdempotencyCache(): void {
  const filePath = getIdempotencyFilePath();
  loadedIdempotencyPath = filePath;
  const now = Date.now();
  for (const [key, entry] of idempotencyCache) {
    if (entry.expiresAtMs <= now) idempotencyCache.delete(key);
  }
  const serialized: Record<string, CachedIdempotentEntry> = {};
  for (const [key, entry] of idempotencyCache) {
    serialized[key] = entry;
  }
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(serialized), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function clearControlLayerIdempotencyCacheForTests(removePersistedFile = true): void {
  idempotencyCache.clear();
  loadedIdempotencyPath = null;
  if (removePersistedFile) {
    const filePath = getIdempotencyFilePath();
    if (fs.existsSync(filePath)) {
      fs.rmSync(filePath, { force: true });
    }
  }
}

const READ_ONLY_AUDIT_ALLOWLIST: RegExp[] = [
  /^npm\s+test(?:\s|$)/i,
  /^npm\s+run\s+(?:test|lint|typecheck|check|check:encoding|diagnose:agent-docs|audit:ci|test:[a-z0-9:_-]+)(?:\s|$)/i,
  /^npx\s+(?:tsc\s+--noEmit|vitest\s+run|jest|eslint)(?:\s|$)/i,
  /^node\s+--test(?:\s|$)/i,
  /^pytest(?:\s|$)/i,
  /^cargo\s+(?:test|check)(?:\s|$)/i,
  /^go\s+test(?:\s|$)/i,
  /^python3?\s+-m\s+(?:unittest|pytest)(?:\s|$)/i,
];

const READ_ONLY_FORBIDDEN_FLAGS_RE =
  /(?:^|\s)(?:--write|--fix|-w|-u|--update|--update-snapshots|--delete|--install)(?:\s|=|$)/i;

export function validateReadOnlyAuditCommand(rawCommand: string): {
  safe: boolean;
  normalizedCommand: string;
  reason: string;
} {
  const normalizedCommand = rawCommand.trim();
  if (!normalizedCommand) {
    return {
      safe: false,
      normalizedCommand: '',
      reason: 'Пустая команда не может быть подтверждена как read-only.',
    };
  }
  if (/[\n\r;|&<>`]|\$\(/.test(normalizedCommand)) {
    return {
      safe: false,
      normalizedCommand,
      reason: 'Запрещены цепочки команд, подстановка shell и перенаправления ввода-вывода.',
    };
  }
  if (/\b(?:install|update|upgrade|migrate|rm|rmdir|del|curl|wget|git\s+(?:commit|push|reset|checkout|clean))\b/i.test(normalizedCommand)) {
    return {
      safe: false,
      normalizedCommand,
      reason: 'Команда содержит потенциально мутирующий или сетевой глагол.',
    };
  }
  if (READ_ONLY_FORBIDDEN_FLAGS_RE.test(normalizedCommand)) {
    return {
      safe: false,
      normalizedCommand,
      reason: 'Команда содержит флаг записи или обновления (--write/--fix/--update).',
    };
  }
  if (!READ_ONLY_AUDIT_ALLOWLIST.some((re) => re.test(normalizedCommand))) {
    return {
      safe: false,
      normalizedCommand,
      reason: 'Команда не входит в allowlist безопасных read-only тестовых и статических проверок.',
    };
  }
  return {
    safe: true,
    normalizedCommand,
    reason: 'Команда прошла проверку allowlist как read-only тестовая или typecheck-проверка.',
  };
}

const INTENT_RULES: Array<{ id: string; version: string; keywords: RegExp; weight: number }> = [
  { id: 'intent.code_audit', version: '1.0.0', keywords: /\b(audit|review|inspect|analyze|аудит|провер|анализ|инспекц|ревью)\b/i, weight: 0.9 },
  { id: 'intent.implementation', version: '1.0.0', keywords: /\b(implement|write|edit|fix|refactor|create|build|реализ|созда|измен|правк|исправ)\b/i, weight: 0.85 },
  { id: 'intent.verification', version: '1.0.0', keywords: /\b(test|verify|check|qa|тест|верифик|прогон)\b/i, weight: 0.8 },
  { id: 'intent.project_discovery', version: '1.0.0', keywords: /\b(list|search|discover|find|контекст|поиск|список)\b/i, weight: 0.75 },
];

export function resolveExecutionIntent(input: {
  objective?: string;
  explicitIntent?: { id: string; version: string };
}): ResolvedExecutionIntent {
  if (input.explicitIntent?.id && input.explicitIntent?.version) {
    return {
      intent: { id: input.explicitIntent.id, version: input.explicitIntent.version },
      confidence: 1,
      matchedSignals: ['explicit_intent'],
      candidates: [
        {
          id: `${input.explicitIntent.id}@${input.explicitIntent.version}`,
          selected: true,
          score: 1,
          reason: 'Явно указанный intent из Playbook или запроса.',
        },
      ],
    };
  }

  const objective = (input.objective ?? '').trim();
  const candidates: DecisionTraceAlternative[] = [];
  let best = { id: 'intent.code_audit', version: '1.0.0', score: 0.55, signals: [] as string[] };

  for (const rule of INTENT_RULES) {
    const matches = objective.match(rule.keywords);
    const hitCount = matches ? matches.length : 0;
    const score = hitCount > 0 ? Math.min(0.98, rule.weight + hitCount * 0.03) : 0.2;
    if (score > best.score || (hitCount > 0 && best.signals.length === 0)) {
      best = {
        id: rule.id,
        version: rule.version,
        score,
        signals: matches ? [matches[0]] : [],
      };
    }
    candidates.push({
      id: `${rule.id}@${rule.version}`,
      selected: false,
      score,
      reason: hitCount > 0 ? `Совпадение по ключевым сигналам (${matches?.[0]})` : 'Базовый эвристический приоритет',
    });
  }

  for (const c of candidates) {
    c.selected = c.id === `${best.id}@${best.version}`;
  }
  candidates.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  return {
    intent: { id: best.id, version: best.version },
    confidence: Number(best.score.toFixed(2)),
    matchedSignals: best.signals,
    candidates,
  };
}

export function selectPlaybookForIntent(input: {
  intent: { id: string; version: string };
  candidates?: PlaybookDefinition[];
}): {
  selected: PlaybookDefinition;
  candidates: DecisionTraceAlternative[];
  reason: string;
} {
  const pool =
    input.candidates && input.candidates.length > 0
      ? input.candidates
      : [getBuiltinCodeAuditPlaybook(), getBuiltinLinearAuditPlaybook()];
  const scored = pool.map((pb) => {
    const exactId = pb.intent.id === input.intent.id;
    const statusBonus = pb.status === 'approved' ? 0.3 : 0.1;
    const score = Number(((exactId ? 0.7 : 0.35) + statusBonus).toFixed(2));
    return { pb, score, exactId };
  });
  scored.sort((a, b) => b.score - a.score || a.pb.id.localeCompare(b.pb.id));

  const winner = scored[0];
  const alternatives: DecisionTraceAlternative[] = scored.map((item, idx) => ({
    id: `${item.pb.id}@${item.pb.version}`,
    selected: idx === 0,
    score: item.score,
    reason: item.exactId
      ? `Совпадение intent (${item.pb.intent.id}) и статус ${item.pb.status}`
      : `Fallback совместимый playbook (${item.pb.intent.id}, статус ${item.pb.status})`,
  }));

  return {
    selected: winner.pb,
    candidates: alternatives,
    reason: winner.exactId
      ? `Выбран playbook ${winner.pb.id}@${winner.pb.version} по точному совпадению intent ${input.intent.id}.`
      : `Выбран playbook ${winner.pb.id}@${winner.pb.version} как совместимый сценарий для intent ${input.intent.id}.`,
  };
}

export function evaluateAuthorization(input: AuthorizationEvaluationInput): AuthorizationEvaluationResult {
  const checks: DecisionTracePolicyCheck[] = [];
  const hasMutatingEffect = input.declaredEffects.some(
    (eff) =>
      eff.type === 'filesystem.write' ||
      eff.type === 'filesystem.delete' ||
      eff.type === 'process.exec' ||
      eff.type === 'external.side_effect',
  );
  const commandText = typeof input.command === 'string' ? input.command : '';
  const isVerifiedReadOnlyExec =
    input.operation.operation_id === 'process.project.exec' &&
    input.readOnlyVerifiedCommand === true &&
    input.mode === 'mode.verify' &&
    (input.admission?.contract?.roleKey === 'tester' || input.admission?.contract?.roleKey === 'qa') &&
    validateReadOnlyAuditCommand(commandText).safe;

  // 1. GlobalPolicy: resource revocation & global limits
  if (Array.isArray(input.revokedResources) && input.revokedResources.length > 0) {
    const reason = `GlobalPolicy deny: ресурс или сессия отозваны (${input.revokedResources.join(', ')}).`;
    checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'global.revoked_resources', policy_version: '1.0.0', reason });
    return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
  }
  checks.push({
    gate: 'authorization',
    outcome: 'allow',
    rule_id: 'global.policy',
    policy_version: '1.0.0',
    reason: 'GlobalPolicy: активных отзывов доступа нет.',
  });

  // 2. ModeRestrictions: mode.read cannot mutate; mode.verify only permits verified read-only test commands for tester/qa
  if (hasMutatingEffect && (input.mode === 'mode.read' || (input.mode === 'mode.verify' && !isVerifiedReadOnlyExec))) {
    const reason = `ModeRestrictions deny: режим "${input.mode}" не допускает мутирующих эффектов (${formatEffectsList(input.declaredEffects).join(', ')}).`;
    checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'mode.read_only_enforcement', policy_version: '1.0.0', reason });
    return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
  }
  checks.push({
    gate: 'authorization',
    outcome: 'allow',
    rule_id: 'mode.restrictions',
    policy_version: '1.0.0',
    reason: isVerifiedReadOnlyExec
      ? `ModeRestrictions (mode.verify) допускает подтверждённую read-only тестовую команду.`
      : `ModeRestrictions (${input.mode || 'default'}) совместим с заявленными эффектами.`,
  });

  // 3. PlaybookRestrictions: read_only phase + role admission + capabilities
  if (hasMutatingEffect && input.readOnlyPhase && !isVerifiedReadOnlyExec) {
    const reason = `PlaybookRestrictions deny: фаза помечена read_only=true и не может выполнять ${input.operation.operation_id}.`;
    checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'playbook.read_only_phase', policy_version: '1.0.0', reason });
    return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
  }

  if (input.admission) {
    if (!input.admission.admitted) {
      const reason = `PlaybookRestrictions deny: роль "${input.admission.roleId}" не допущена (${input.admission.reasons.join('; ')}).`;
      checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'playbook.role_admission', policy_version: '1.0.0', reason });
      return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
    }
    if (hasMutatingEffect && input.admission.contract?.readOnly && !isVerifiedReadOnlyExec) {
      const reason = `PlaybookRestrictions deny: контракт роли "${input.admission.roleId}" имеет readOnly=true.`;
      checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'role.read_only_contract', policy_version: '1.0.0', reason });
      return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
    }
    for (const authReq of input.operation.required_authorization) {
      if (authReq.capability && !input.admission.effectiveCapabilities.includes(authReq.capability)) {
        const reason = `PlaybookRestrictions deny: у роли "${input.admission.roleId}" отсутствует capability "${authReq.capability}" для ${input.operation.operation_id}.`;
        checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'playbook.required_capability', policy_version: '1.0.0', reason });
        return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
      }
    }
  }
  checks.push({
    gate: 'authorization',
    outcome: 'allow',
    rule_id: 'playbook.restrictions',
    policy_version: '1.0.0',
    reason: 'PlaybookRestrictions и контракт роли пройдены.',
  });

  // 4. UserSessionRights & Project allowedTools (deny-overrides)
  if (hasMutatingEffect && input.allowSideEffects !== true) {
    const reason = `UserSessionRights deny: операция "${input.operation.operation_id}" заблокирована (allowSideEffects=false).`;
    checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'session.allow_side_effects', policy_version: '1.0.0', reason });
    return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
  }

  for (const authReq of input.operation.required_authorization) {
    if (authReq.project_tool) {
      if (!input.projectId) {
        const reason = `ProjectRights deny: операция "${input.operation.operation_id}" требует подключённый projectId.`;
        checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'project.required', policy_version: '1.0.0', reason });
        return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
      }
      if (!isProjectToolAllowed(input.projectId, authReq.project_tool as ProjectTool)) {
        const reason = `ProjectRights deny: инструмент "${authReq.project_tool}" отключён в настройках проекта "${input.projectId}".`;
        checks.push({ gate: 'authorization', outcome: 'deny', rule_id: 'project.allowed_tools', policy_version: '1.0.0', reason });
        return { allowed: false, failureCategory: 'authorization_denial', reason, checks };
      }
    }
  }
  checks.push({
    gate: 'authorization',
    outcome: 'allow',
    rule_id: 'session.and_project_rights',
    policy_version: '1.0.0',
    reason: 'UserSessionRights и разрешения проекта (allowedTools) подтверждены.',
  });

  return {
    allowed: true,
    reason: `Authorization allow: все 4 слоя политики разрешают ${input.operation.operation_id}.`,
    checks,
  };
}

function mapCategoryToTraceStatus(category?: ExecutionFailureCategory): 'blocked' | 'failed' | 'cancelled' {
  if (category === 'cancellation') return 'cancelled';
  if (category === 'tool_failure' || category === 'output_validation_failure') return 'failed';
  return 'blocked';
}

export async function executeThroughControlLayer(
  input: ControlLayerExecutionInput,
): Promise<ControlLayerExecutionResult> {
  const startedMs = Date.now();
  const contextHash = input.contextHash ?? computeCanonicalHash({
    projectId: input.projectId ?? null,
    phaseId: input.phaseId ?? null,
    mode: input.authorizationContext?.mode ?? 'default',
  });
  const argsHash = computeCanonicalHash(input.args);
  const policyChecks: DecisionTracePolicyCheck[] = [];

  const emitToolTrace = (res: ControlLayerExecutionResult, modelSummary: string) => {
    try {
      recordDecisionTraceEvent(
        {
          execution_attempt_id: input.executionAttemptId,
          snapshot_id: input.snapshotId,
          event_type: 'tool_operation',
          actor: { type: 'tool', id: res.toolId },
          phase_id: input.phaseId ?? null,
          decision: modelSummary,
          policy_checks: res.policyChecks,
          input_refs: [`args_hash:${res.argsHash}`, `context_hash:${res.contextHash}`],
          output_refs: res.ok && res.data?.path ? [`project_file:${String(res.data.path)}`] : [],
          status: res.ok ? 'ok' : mapCategoryToTraceStatus(res.failureCategory),
          failure_code: res.failureCategory ?? null,
          contract_versions: {
            capability_contract: '1.0.0',
            decision_trace: '1.0.0',
          },
          tool_operation: {
            tool_id: res.toolId,
            operation_id: res.operationId,
            version: '1.0.0',
            args_hash: res.argsHash,
            context_hash: res.contextHash,
            ...(res.idempotencyKey ? { idempotency_key: res.idempotencyKey } : {}),
            declared_effects: formatEffectsList(res.declaredEffects),
            observed_effects: formatEffectsList(res.observedEffects),
            duration_ms: res.durationMs,
            exit_status: res.exitStatus,
          },
        },
        {
          rootDir: input.rootDir,
          forwardToAgentJournal: true,
          operationId: input.executionAttemptId,
          projectId: input.projectId,
        },
      );
    } catch {
      // Trace recording failure should not crash execution after side effect, though validation errors are prevented by construction
    }
    return res;
  };

  // Step 1: Lookup Capability Contract
  const lookup = getCapabilityContractByOperation(input.operationId);
  if (!lookup) {
    const error = `Control Layer: операция "${input.operationId}" не зарегистрирована в Capability Contracts.`;
    policyChecks.push({ gate: 'preflight', outcome: 'fail', rule_id: 'capability.lookup', reason: error });
    return emitToolTrace(
      {
        ok: false,
        status: 'blocked',
        failureCategory: 'validation_failure',
        operationId: input.operationId,
        toolId: 'tool.unknown',
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects: [],
        observedEffects: [],
        policyChecks,
        durationMs: Date.now() - startedMs,
        exitStatus: 'validation_failure',
        error,
      },
      error,
    );
  }

  const { contract, operation } = lookup;
  const declaredEffects = operation.effects;

  // Step 2: Check AbortSignal prior to checks/execution
  if (input.signal?.aborted) {
    const error = 'Выполнение операции отменено до старта по AbortSignal.';
    return emitToolTrace(
      {
        ok: false,
        status: 'cancelled',
        failureCategory: 'cancellation',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects: [],
        policyChecks,
        durationMs: Date.now() - startedMs,
        exitStatus: 'cancelled',
        error,
      },
      error,
    );
  }

  // Step 3: Schema Validation against operation.input_schema
  const inputValidation = validateOperationInput(operation, input.args);
  if (!inputValidation.ok) {
    const error = `Валидация входных аргументов не пройдена: ${inputValidation.errors.join('; ')}`;
    policyChecks.push({ gate: 'schema', outcome: 'fail', rule_id: `${operation.operation_id}.input_schema`, reason: error });
    return emitToolTrace(
      {
        ok: false,
        status: 'failed',
        failureCategory: 'validation_failure',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects: [],
        policyChecks,
        durationMs: Date.now() - startedMs,
        exitStatus: 'validation_failure',
        error,
      },
      error,
    );
  }
  policyChecks.push({
    gate: 'schema',
    outcome: 'pass',
    rule_id: `${operation.operation_id}.input_schema`,
    reason: 'Аргументы соответствуют Capability Contract input_schema.',
  });

  // Step 4: Budget Check
  if (input.budgetsRemaining && typeof input.budgetsRemaining.toolCalls === 'number' && input.budgetsRemaining.toolCalls <= 0) {
    const error = `Превышен остаток бюджета toolCalls для операции "${operation.operation_id}".`;
    policyChecks.push({ gate: 'budget', outcome: 'deny', rule_id: 'budget.tool_calls', reason: error });
    return emitToolTrace(
      {
        ok: false,
        status: 'blocked',
        failureCategory: 'budget_exceeded',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects: [],
        policyChecks,
        durationMs: Date.now() - startedMs,
        exitStatus: 'budget_exceeded',
        error,
      },
      error,
    );
  }

  // Step 5: Authorization Intersection (4 policy layers, deny-overrides)
  const auth = evaluateAuthorization({
    projectId: input.projectId,
    readOnlyPhase: input.authorizationContext?.readOnlyPhase,
    readOnlyVerifiedCommand: input.authorizationContext?.readOnlyVerifiedCommand,
    command: typeof input.args.command === 'string' ? input.args.command : undefined,
    mode: input.authorizationContext?.mode,
    allowSideEffects: input.authorizationContext?.allowSideEffects,
    allowCriticalActions: input.authorizationContext?.allowCriticalActions,
    revokedResources: input.authorizationContext?.revokedResources,
    admission: input.authorizationContext?.admission,
    operation,
    declaredEffects,
  });
  policyChecks.push(...auth.checks);
  if (!auth.allowed) {
    return emitToolTrace(
      {
        ok: false,
        status: 'blocked',
        failureCategory: auth.failureCategory ?? 'authorization_denial',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects: [],
        policyChecks,
        durationMs: Date.now() - startedMs,
        exitStatus: 'authorization_denial',
        error: auth.reason,
      },
      auth.reason,
    );
  }

  // Step 6: Guardrails
  const legacyToolName =
    operation.operation_id === 'fs.project.write_file'
      ? 'write_project_file'
      : operation.operation_id === 'fs.project.delete_file'
        ? 'delete_project_file'
        : operation.operation_id === 'process.project.exec'
          ? 'run_project_command'
          : operation.operation_id === 'fs.project.read_file'
            ? 'read_project_file'
            : operation.operation_id === 'vcs.project.git'
              ? 'run_project_git'
              : operation.operation_id;

  const allowCritical = Boolean(input.authorizationContext?.allowCriticalActions);
  const risk = evaluateCriticalActionRisk({
    toolName: legacyToolName,
    args: input.args,
    authorityMode: allowCritical ? 'god-pro' : 'standard',
  });

  const rawPath = typeof input.args.path === 'string' ? input.args.path.trim() : '';
  if (rawPath && isOutsideProjectPath(rawPath) && !allowCritical) {
    const error = `Control Layer (guardrail path_containment): путь "${rawPath}" выходит за пределы sandbox проекта.`;
    policyChecks.push({ gate: 'guardrail', outcome: 'deny', rule_id: 'path_containment', reason: error });
    return emitToolTrace(
      {
        ok: false,
        status: 'blocked',
        failureCategory: 'guardrail_denial',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects: [],
        policyChecks,
        durationMs: Date.now() - startedMs,
        exitStatus: 'guardrail_denial',
        error,
      },
      error,
    );
  }

  const isHardBlockedCommand =
    operation.operation_id === 'process.project.exec' &&
    risk.critical &&
    (risk.rule?.id === 'god-rule-destructive-shell' || risk.rule?.id === 'god-rule-outside-project');

  const isHardBlockedWrite =
    (operation.operation_id === 'fs.project.write_file' || operation.operation_id === 'fs.project.delete_file') &&
    risk.critical;

  if ((isHardBlockedCommand || isHardBlockedWrite) && !allowCritical && !input.confirmationTicketId) {
    const error = `Control Layer (guardrail ${risk.rule?.id ?? 'critical'}): действие "${risk.targetSummary}" заблокировано (${risk.rule?.titleRu ?? 'критическая операция'}).`;
    policyChecks.push({
      gate: 'guardrail',
      outcome: 'deny',
      rule_id: risk.rule?.id ?? 'critical_guardrail',
      reason: error,
    });
    return emitToolTrace(
      {
        ok: false,
        status: 'blocked',
        failureCategory: 'guardrail_denial',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects: [],
        policyChecks,
        durationMs: Date.now() - startedMs,
        exitStatus: 'guardrail_denial',
        error,
      },
      error,
    );
  }

  policyChecks.push({
    gate: 'guardrail',
    outcome: 'pass',
    rule_id: operation.guardrails.join(',') || 'guardrails.default',
    reason: 'Guardrails (path containment, symlink rejection, shell safety) пройдены.',
  });

  // Step 7: Confirmation Binding Policy
  if (input.confirmationTicketId || input.requireConfirmationTicket) {
    if (!input.confirmationTicketId) {
      const pending = createConfirmationTicket({
        executionAttemptId: input.executionAttemptId,
        operationId: operation.operation_id,
        argsHash,
        contextHash,
        riskLevel: risk.rule?.riskLevel ?? operation.confirmation_policy.risk_threshold,
        ttlMs: operation.confirmation_policy.ticket_ttl_ms,
      });
      const error = `Требуется confirmation_ticket (создан ${pending.ticketId}, state=pending).`;
      policyChecks.push({ gate: 'confirmation', outcome: 'pending', rule_id: 'confirmation.ticket_required', reason: error });
      return emitToolTrace(
        {
          ok: false,
          status: 'blocked',
          failureCategory: 'confirmation_denied',
          operationId: operation.operation_id,
          toolId: contract.tool_id,
          argsHash,
          contextHash,
          idempotentReplay: false,
          declaredEffects,
          observedEffects: [],
          policyChecks,
          confirmationTicketId: pending.ticketId,
          durationMs: Date.now() - startedMs,
          exitStatus: 'confirmation_pending',
          error,
        },
        error,
      );
    }

    const consumeRes = consumeConfirmationTicket(input.confirmationTicketId, {
      operationId: operation.operation_id,
      argsHash,
      contextHash,
      bindArgsHash: operation.confirmation_policy.bind_args_hash,
      bindContextHash: operation.confirmation_policy.bind_context_hash,
    });

    if (!consumeRes.ok) {
      const failureCategory: ExecutionFailureCategory =
        consumeRes.state === 'timed_out'
          ? 'confirmation_timeout'
          : consumeRes.state === 'revoked'
            ? 'confirmation_revoked'
            : consumeRes.state === 'mismatch'
              ? 'guardrail_denial'
              : 'confirmation_denied';
      const outcome =
        consumeRes.state === 'timed_out'
          ? 'timed_out'
          : consumeRes.state === 'revoked'
            ? 'revoked'
            : consumeRes.state === 'pending'
              ? 'pending'
              : 'denied';
      policyChecks.push({ gate: 'confirmation', outcome, rule_id: 'confirmation.ticket_verify', reason: consumeRes.reason });
      return emitToolTrace(
        {
          ok: false,
          status: 'blocked',
          failureCategory,
          operationId: operation.operation_id,
          toolId: contract.tool_id,
          argsHash,
          contextHash,
          idempotentReplay: false,
          declaredEffects,
          observedEffects: [],
          policyChecks,
          confirmationTicketId: input.confirmationTicketId,
          durationMs: Date.now() - startedMs,
          exitStatus: failureCategory,
          error: consumeRes.reason,
        },
        consumeRes.reason,
      );
    }

    policyChecks.push({
      gate: 'confirmation',
      outcome: 'consumed',
      rule_id: 'confirmation.ticket_verify',
      reason: `Confirmation ticket "${input.confirmationTicketId}" проверен по args_hash и context_hash и переведён в consumed.`,
    });
  } else {
    policyChecks.push({
      gate: 'confirmation',
      outcome: 'approved',
      rule_id: operation.confirmation_policy.approval_scope ?? 'session.preauthorized',
      reason: 'Подтверждение покрыто сессионным/фазовым допуском (policy mode satisfied).',
    });
  }

  // Step 8: Idempotency Check
  const effectiveIdemKey =
    input.idempotencyKey ??
    (operation.idempotency.supported && operation.idempotency.key_strategy === 'args_hash'
      ? `${operation.operation_id}:${argsHash}`
      : undefined);

  if (effectiveIdemKey && operation.idempotency.supported) {
    ensureIdempotencyLoaded();
    const cached = idempotencyCache.get(effectiveIdemKey);
    if (cached && Date.now() < cached.expiresAtMs) {
      if (cached.argsHash !== argsHash) {
        const error = `Конфликт идемпотентности: ключ "${effectiveIdemKey}" повторно использован с другим args_hash.`;
        policyChecks.push({ gate: 'preflight', outcome: 'fail', rule_id: 'idempotency.args_mismatch', reason: error });
        return emitToolTrace(
          {
            ok: false,
            status: 'failed',
            failureCategory: 'validation_failure',
            operationId: operation.operation_id,
            toolId: contract.tool_id,
            argsHash,
            contextHash,
            idempotencyKey: effectiveIdemKey,
            idempotentReplay: false,
            declaredEffects,
            observedEffects: [],
            policyChecks,
            durationMs: Date.now() - startedMs,
            exitStatus: 'idempotency_conflict',
            error,
          },
          error,
        );
      }
      const replayed: ControlLayerExecutionResult = {
        ...structuredClone(cached.result),
        idempotentReplay: true,
        observedEffects: [],
        durationMs: Date.now() - startedMs,
      };
      return emitToolTrace(replayed, `Idempotent replay для ${operation.operation_id} (key=${effectiveIdemKey}).`);
    }
  }

  // Step 9: Execute underlying local Engine action
  let rawData: Record<string, unknown> = {};
  let observedEffects: CapabilityEffect[] = [];
  let exitStatus: string | number = 0;

  try {
    if (input.customExecutor) {
      const customOut = await input.customExecutor(input.args);
      rawData = customOut.data;
      observedEffects = customOut.observedEffects;
      exitStatus = customOut.exitStatus ?? 0;
    } else if (operation.operation_id === 'fs.project.list_files') {
      const pid = String(input.args.projectId ?? input.projectId ?? '');
      const limit = typeof input.args.limit === 'number' ? input.args.limit : 40;
      const files = listProjectFiles(pid, limit);
      rawData = { files };
      observedEffects = [{ type: 'filesystem.read', scope: 'project_workspace' }];
    } else if (operation.operation_id === 'fs.project.read_file') {
      const pid = String(input.args.projectId ?? input.projectId ?? '');
      const rel = String(input.args.path ?? '');
      const read = readProjectFile(pid, rel, input.signal);
      rawData = { path: read.path, content: read.content, sizeBytes: read.sizeBytes, sha256: read.sha256 };
      observedEffects = [{ type: 'filesystem.read', scope: 'project_workspace' }];
    } else if (operation.operation_id === 'fs.project.search_code') {
      const pid = String(input.args.projectId ?? input.projectId ?? '');
      const query = String(input.args.query ?? '');
      const matches = searchProjectCode(pid, query, input.signal);
      rawData = { matches };
      observedEffects = [{ type: 'filesystem.read', scope: 'project_workspace' }];
    } else if (operation.operation_id === 'fs.project.write_file') {
      const pid = String(input.args.projectId ?? input.projectId ?? '');
      const rel = String(input.args.path ?? '');
      const content = String(input.args.content ?? '');
      const expectedSha256 =
        typeof input.args.expectedSha256 === 'string' || input.args.expectedSha256 === null
          ? input.args.expectedSha256
          : null;
      const writeRes = writeProjectFile(
        pid,
        rel,
        content,
        input.summary || `Control Layer write (${operation.operation_id})`,
        expectedSha256,
      );
      rawData = {
        path: writeRes.path,
        existedBefore: writeRes.existedBefore,
        verified: writeRes.verification.verified,
        logEntryId: writeRes.logEntry.id,
      };
      observedEffects = [{ type: 'filesystem.write', scope: 'project_workspace' }];
    } else if (operation.operation_id === 'fs.project.delete_file') {
      const pid = String(input.args.projectId ?? input.projectId ?? '');
      const rel = String(input.args.path ?? '');
      const sha = String(input.args.expectedSha256 ?? '');
      const delRes = deleteProjectFile(pid, rel, sha);
      rawData = { path: delRes.path, verified: delRes.verification.verified };
      observedEffects = [{ type: 'filesystem.delete', scope: 'project_workspace' }];
    } else if (operation.operation_id === 'process.project.exec') {
      const pid = String(input.args.projectId ?? input.projectId ?? '');
      const command = String(input.args.command ?? '');
      const timeoutMs = typeof input.args.timeoutMs === 'number' ? input.args.timeoutMs : 15_000;
      const cmdRes = await execProjectCommand(pid, command, timeoutMs, input.signal);
      observedEffects = [{ type: 'process.exec', scope: 'project_workspace' }];
      exitStatus = cmdRes.exitCode;
      rawData = {
        command: cmdRes.command,
        exitCode: cmdRes.exitCode,
        stdout: cmdRes.stdout,
        stderr: cmdRes.stderr,
        timedOut: cmdRes.timedOut,
        cancelled: cmdRes.cancelled,
        durationMs: cmdRes.durationMs,
        verified: cmdRes.verification.verified,
      };
      if (cmdRes.cancelled) {
        const error = `Команда "${cmdRes.command}" отменена по AbortSignal.`;
        return emitToolTrace(
          {
            ok: false,
            status: 'cancelled',
            failureCategory: 'cancellation',
            operationId: operation.operation_id,
            toolId: contract.tool_id,
            argsHash,
            contextHash,
            idempotentReplay: false,
            declaredEffects,
            observedEffects,
            policyChecks,
            confirmationTicketId: input.confirmationTicketId,
            data: rawData,
            durationMs: Date.now() - startedMs,
            exitStatus: cmdRes.exitCode,
            error,
          },
          error,
        );
      }
      if (cmdRes.exitCode !== 0 || cmdRes.timedOut) {
        const error = `Команда "${cmdRes.command}" завершилась с exitCode=${cmdRes.exitCode}${cmdRes.timedOut ? ' (timeout)' : ''}.`;
        return emitToolTrace(
          {
            ok: false,
            status: 'failed',
            failureCategory: 'tool_failure',
            operationId: operation.operation_id,
            toolId: contract.tool_id,
            argsHash,
            contextHash,
            idempotentReplay: false,
            declaredEffects,
            observedEffects,
            policyChecks,
            confirmationTicketId: input.confirmationTicketId,
            data: rawData,
            durationMs: Date.now() - startedMs,
            exitStatus: cmdRes.exitCode,
            error,
          },
          error,
        );
      }
    } else {
      const error = `Операция "${operation.operation_id}" не имеет встроенного обработчика в executeThroughControlLayer.`;
      return emitToolTrace(
        {
          ok: false,
          status: 'failed',
          failureCategory: 'tool_failure',
          operationId: operation.operation_id,
          toolId: contract.tool_id,
          argsHash,
          contextHash,
          idempotentReplay: false,
          declaredEffects,
          observedEffects: [],
          policyChecks,
          durationMs: Date.now() - startedMs,
          exitStatus: 'unsupported_operation',
          error,
        },
        error,
      );
    }
  } catch (err) {
    const project = input.projectId ? getProjectById(input.projectId) : undefined;
    const isCancelled = Boolean(input.signal?.aborted) || (err instanceof Error && err.name === 'AbortError');
    const errorMsg = err instanceof Error ? err.message : `Ошибка выполнения ${operation.operation_id}`;
    return emitToolTrace(
      {
        ok: false,
        status: isCancelled ? 'cancelled' : 'failed',
        failureCategory: isCancelled ? 'cancellation' : !project && contract.runtime_requirements.requires_project ? 'validation_failure' : 'tool_failure',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects,
        policyChecks,
        confirmationTicketId: input.confirmationTicketId,
        durationMs: Date.now() - startedMs,
        exitStatus: isCancelled ? 'cancelled' : 'exception',
        error: errorMsg,
      },
      errorMsg,
    );
  }

  // Step 10a: Verify observed_effects <= declared_effects
  if (operation.observability.verify_observed_effects) {
    const effectCheck = verifyObservedEffects(declaredEffects, observedEffects);
    if (!effectCheck.ok) {
      const error = `Нарушение безопасности Capability Contract (${operation.operation_id}): зафиксированы незадекларированные эффекты: ${formatEffectsList(effectCheck.unexpectedEffects).join(', ')}.`;
      policyChecks.push({
        gate: 'effects',
        outcome: 'fail',
        rule_id: 'effects.subset_enforcement',
        reason: error,
      });
      return emitToolTrace(
        {
          ok: false,
          status: 'blocked',
          failureCategory: 'effect_violation',
          operationId: operation.operation_id,
          toolId: contract.tool_id,
          argsHash,
          contextHash,
          idempotentReplay: false,
          declaredEffects,
          observedEffects,
          policyChecks,
          confirmationTicketId: input.confirmationTicketId,
          data: rawData,
          durationMs: Date.now() - startedMs,
          exitStatus: 'effect_violation',
          error,
        },
        error,
      );
    }
    policyChecks.push({
      gate: 'effects',
      outcome: 'pass',
      rule_id: 'effects.subset_enforcement',
      reason: `observed_effects (${effectCheck.observedEffectKeys.join(', ') || 'none'}) ⊆ declared_effects.`,
    });
  }

  // Step 10b: Output Schema validation
  const outValidation = validateOperationOutput(operation, rawData);
  if (!outValidation.ok) {
    const error = `Выход операции "${operation.operation_id}" нарушает output_schema: ${outValidation.errors.join('; ')}`;
    policyChecks.push({ gate: 'schema', outcome: 'fail', rule_id: `${operation.operation_id}.output_schema`, reason: error });
    return emitToolTrace(
      {
        ok: false,
        status: 'failed',
        failureCategory: 'output_validation_failure',
        operationId: operation.operation_id,
        toolId: contract.tool_id,
        argsHash,
        contextHash,
        idempotentReplay: false,
        declaredEffects,
        observedEffects,
        policyChecks,
        confirmationTicketId: input.confirmationTicketId,
        data: rawData,
        durationMs: Date.now() - startedMs,
        exitStatus: 'output_validation_failure',
        error,
      },
      error,
    );
  }

  const finalResult: ControlLayerExecutionResult = {
    ok: true,
    status: 'completed',
    operationId: operation.operation_id,
    toolId: contract.tool_id,
    argsHash,
    contextHash,
    ...(effectiveIdemKey ? { idempotencyKey: effectiveIdemKey } : {}),
    idempotentReplay: false,
    declaredEffects,
    observedEffects,
    policyChecks,
    confirmationTicketId: input.confirmationTicketId,
    data: rawData,
    durationMs: Date.now() - startedMs,
    exitStatus,
  };

  if (effectiveIdemKey && operation.idempotency.supported) {
    ensureIdempotencyLoaded();
    const ttlMs = Math.max(1000, operation.idempotency.ttl_ms ?? 30_000);
    idempotencyCache.set(effectiveIdemKey, {
      argsHash,
      expiresAtMs: Date.now() + ttlMs,
      result: structuredClone(finalResult),
    });
    while (idempotencyCache.size > 256) {
      const oldest = idempotencyCache.keys().next().value;
      if (!oldest) break;
      idempotencyCache.delete(oldest);
    }
    try {
      persistIdempotencyCache();
    } catch {
      // Do not fail completed operation if disk persistence encounters a transient error
    }
  }

  return emitToolTrace(
    finalResult,
    `Control Layer выполнил ${operation.operation_id} (duration=${finalResult.durationMs} мс).`,
  );
}
