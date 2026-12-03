import path from 'node:path';
import { recordAgentEvent, runWithAgentOperationContext } from '../agentJournal';
import { readApprovedKnowledgeDocument } from '../knowledgeManager';
import { cancelOperation, finishOperation, startOperation } from '../operationRegistry';
import { isProjectToolAllowed } from '../permissionManager';
import { listProjectFiles, readProjectFile } from '../projectAgent';
import { getProjectById } from '../projectsManager';
import type { AgentHandoffContract, AgentHandoffFileEntry, WorkerResultContract } from '../../src/types/onecore';
import { validateAgentHandoff, validateWorkerResult } from './contractValidator';
import {
  checkPhaseRoleAdmission,
  isPlaybookTerminalState,
  type PhaseAdmissionResult,
  type PlaybookActivityType,
  type PlaybookDefinition,
  type PlaybookExpression,
  type PlaybookExpressionOperand,
  type PlaybookPhase,
  type PlaybookTerminalState,
  type RoleAdmissionProfile,
  validatePlaybook,
} from './playbookValidator';

export type PlaybookRunStatus = 'running' | PlaybookTerminalState;

export interface PlaybookPhaseExecutionRecord {
  phaseId: string;
  phaseName: string;
  activityType: PlaybookActivityType;
  roleId: string;
  operationId: string;
  attempt: number;
  status: 'completed' | 'failed' | 'blocked' | 'cancelled';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  summary: string;
  handoff?: AgentHandoffContract;
  workerResult?: WorkerResultContract;
  validationErrors?: string[];
  selectedTransition?: {
    when: string;
    target: string;
    matched: boolean;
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
    | 'on_failure'
    | 'entry_blocked'
    | 'exit_blocked'
    | 'budget_limit'
    | 'cancelled'
    | 'admission_denied';
  conditionResult?: boolean;
  reason?: string;
  timestamp: string;
}

export interface PlaybookRunState {
  runId: string;
  playbookId: string;
  playbookVersion: string;
  operationId: string;
  parentOperationId?: string;
  projectId?: string;
  status: PlaybookRunStatus;
  currentPhaseId: string | null;
  phaseHistory: PlaybookPhaseExecutionRecord[];
  transitionsHistory: PlaybookTransitionRecord[];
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
  confirmedChecks?: Array<{ command: string; exitCode: number }>;
  toolCallsUsed?: number;
  tokensUsed?: number;
  workerResult?: Partial<WorkerResultContract>;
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
  phaseExecutors?: Partial<Record<PlaybookActivityType, PlaybookPhaseExecutor>>;
  phaseHandler?: PlaybookPhaseExecutor;
}

const MAX_STORED_RUNS = 100;
const runStore = new Map<string, PlaybookRunState>();
const activeControllers = new Map<string, {
  operationId: string;
  abort: (reason: string) => void;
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

export function cancelPlaybookRun(runId: string, reason = 'Выполнение Playbook отменено.'): boolean {
  const active = activeControllers.get(runId);
  if (!active) return false;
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

function buildDefaultPhaseExecutors(rootDir: string): Record<PlaybookActivityType, PlaybookPhaseExecutor> {
  return {
    analysis: async (ctx) => {
      throwIfAborted(ctx.signal);
      const confirmedReadFiles: string[] = [];
      let toolCallsUsed = 0;

      // Phase 1 / Discovery-style analysis or subsequent analysis over existing artifacts
      const hasExistingManifest = isPlainObject(ctx.artifacts.context_manifest);

      if (!hasExistingManifest && ctx.projectId) {
        const project = getProjectById(ctx.projectId);
        if (!project) {
          return {
            status: 'failed',
            summary: `Проект ${ctx.projectId} не найден.`,
            error: `Проект ${ctx.projectId} не найден.`,
          };
        }
        const canRead = isProjectToolAllowed(ctx.projectId, 'read_file');
        const files = canRead ? listProjectFiles(ctx.projectId, 40) : [];
        if (canRead) toolCallsUsed += 1;

        const maxReadCount = Math.min(5, Math.max(0, ctx.budgetsRemaining.toolCalls - toolCallsUsed));
        const excerpts: Array<{ path: string; language: string; sizeBytes: number; preview: string }> = [];

        if (canRead && maxReadCount > 0) {
          for (const file of files.slice(0, maxReadCount)) {
            throwIfAborted(ctx.signal);
            if (file.sizeBytes > 256 * 1024) continue;
            try {
              const read = readProjectFile(ctx.projectId, file.path, ctx.signal);
              confirmedReadFiles.push(read.path);
              toolCallsUsed += 1;
              excerpts.push({
                path: read.path,
                language: file.language,
                sizeBytes: file.sizeBytes,
                preview: read.content.slice(0, 600),
              });
            } catch {
              throwIfAborted(ctx.signal);
            }
          }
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

        return {
          status: 'completed',
          summary: canRead
            ? `Контекст проекта «${project.name}» собран: ${files.length} файлов в списке, прочитано ${confirmedReadFiles.length}.`
            : `Инспекция проекта «${project.name}» ограничена: чтение файлов (read_file) отключено.`,
          confirmedReadFiles,
          toolCallsUsed,
          artifactsPatch: {
            context_manifest: contextManifest,
            files_read: confirmedReadFiles,
            [`phase_${ctx.phase.id}`]: contextManifest,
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
        return {
          status: 'completed',
          summary: `Контекст Playbook собран без привязки к проекту (ключей: ${contextManifest.contextKeys.length}).`,
          confirmedReadFiles: [],
          toolCallsUsed: 0,
          artifactsPatch: {
            context_manifest: contextManifest,
            files_read: [],
            [`phase_${ctx.phase.id}`]: contextManifest,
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
      if (ctx.phase.read_only) {
        return {
          status: 'blocked',
          summary: `Фаза execution "${ctx.phase.id}" помечена read_only=true и не может выполнять побочные действия.`,
          error: 'Несовместимость activity_type=execution с read_only=true без пользовательского executor.',
        };
      }
      return {
        status: 'blocked',
        summary: `Для фазы execution "${ctx.phase.id}" не передан безопасный исполнитель шага.`,
        error: 'Исполнение побочных эффектов в Playbook Engine требует явного executor/разрешения.',
      };
    },

    verification: async (ctx) => {
      throwIfAborted(ctx.signal);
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

function mapTerminalToOpStatus(status: PlaybookTerminalState): 'completed' | 'failed' | 'cancelled' {
  if (status === 'completed') return 'completed';
  if (status === 'cancelled') return 'cancelled';
  return 'failed';
}

export async function runPlaybook(input: RunPlaybookInput): Promise<PlaybookRunState> {
  const rootDir = input.rootDir ?? process.cwd();
  const project = input.projectId ? getProjectById(input.projectId) : undefined;
  if (input.projectId && !project) {
    throw new Error(`Проект ${input.projectId} не найден.`);
  }

  const validation = validatePlaybook(input.playbook, {
    rootDir,
    projectAllowedTools: project?.allowedTools,
    roleProfiles: input.roleProfiles,
    strictAdmission: false,
  });

  if (!validation.ok || !validation.playbook) {
    throw new Error(`Playbook не прошёл валидацию: ${validation.errors.join('; ')}`);
  }

  const playbook = validation.playbook;
  const runId = `pb-run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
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

  const state: PlaybookRunState = {
    runId,
    playbookId: playbook.id,
    playbookVersion: playbook.version,
    operationId: rootOpId,
    parentOperationId: input.parentOperationId,
    projectId: input.projectId,
    status: 'running',
    currentPhaseId: playbook.entry_phase_id,
    phaseHistory: [],
    transitionsHistory: [],
    context: initialContext,
    artifacts: initialArtifacts,
    budgets: {
      maxPhases: playbook.budgets.max_phases,
      maxToolCalls: playbook.budgets.max_tool_calls,
      maxTokens: playbook.budgets.max_tokens,
      maxDurationMs: playbook.budgets.max_duration_ms,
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

  const timeoutHandle = setTimeout(() => {
    timedOutByBudget = true;
    const msg = `Превышен бюджет длительности Playbook (${playbook.budgets.max_duration_ms} мс).`;
    localController.abort(new Error(msg));
    cancelOperation(rootOpId, msg);
  }, Math.max(1, playbook.budgets.max_duration_ms));

  const recordLifecycleEvent = (params: {
    playbookEvent:
      | 'playbook.started'
      | 'phase.entered'
      | 'transition.evaluated'
      | 'phase.completed'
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
        ...(params.inputSummary ? { inputSummary: params.inputSummary.slice(0, 240) } : {}),
        ...(params.outputSummary ? { outputSummary: params.outputSummary.slice(0, 240) } : {}),
      },
    });
  };

  persistRunSnapshot(state);

  const finalize = (terminalStatus: PlaybookTerminalState, stopReason: string, errorMsg: string | null = null): PlaybookRunState => {
    clearTimeout(timeoutHandle);
    activeControllers.delete(runId);
    state.status = terminalStatus;
    state.currentPhaseId = null;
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
      },
      traceActorType: 'verification',
      outputSummary: `${terminalStatus}: ${stopReason}`,
    });

    return persistRunSnapshot(state);
  };

  return runWithAgentOperationContext(
    { operationId: rootOpId, sessionId: input.sessionId, messageId: input.messageId },
    async () => {
      recordLifecycleEvent({
        playbookEvent: 'playbook.started',
        operationId: rootOpId,
        parentOperationId: input.parentOperationId,
        level: 'info',
        status: 'running',
        title: `Playbook запущен: ${playbook.name}`,
        summary: `Старт ${playbook.id} v${playbook.version} с фазы "${playbook.entry_phase_id}"`,
        phaseId: playbook.entry_phase_id,
        inputSummary: JSON.stringify(sanitizeForObservability(initialContext)),
      });

      // Validate required inputs & context requirements before first phase
      for (const spec of playbook.inputs) {
        if (spec.required && state.context[spec.id] === undefined) {
          return finalize(
            'blocked',
            `Отсутствует обязательный вход Playbook "${spec.id}".`,
            `Отсутствует обязательный вход "${spec.id}".`,
          );
        }
      }

      const initialScope = {
        artifacts: state.artifacts,
        context: state.context,
        budgets: state.budgets as unknown as Record<string, unknown>,
      };
      for (const reqSpec of playbook.context_requirements) {
        const lookup = resolveExpressionPath(reqSpec.path, initialScope);
        if (reqSpec.required && !lookup.exists) {
          if (reqSpec.on_missing === 'block') {
            return finalize(
              'blocked',
              `Отсутствует обязательный контекст "${reqSpec.path}" (${reqSpec.description}).`,
              `Отсутствует контекст "${reqSpec.path}".`,
            );
          }
          if (reqSpec.on_missing === 'escalate') {
            return finalize(
              'escalated',
              `Требуется эскалация: отсутствует обязательный контекст "${reqSpec.path}".`,
              `Отсутствует контекст "${reqSpec.path}".`,
            );
          }
        }
      }

      const phaseMap = new Map(playbook.phases.map((p) => [p.id, p]));
      const phaseAttempts = new Map<string, number>();
      const defaultExecutors = buildDefaultPhaseExecutors(rootDir);
      let transitionStep = 0;

      const recordTransition = (entry: Omit<PlaybookTransitionRecord, 'step' | 'timestamp'>) => {
        transitionStep += 1;
        state.transitionsHistory.push({
          step: transitionStep,
          ...entry,
          timestamp: new Date().toISOString(),
        });
      };

      const applyTarget = (
        fromPhaseId: string,
        target: string,
        kind: PlaybookTransitionRecord['kind'],
        reason?: string,
        conditionResult?: boolean,
      ): PlaybookTerminalState | null => {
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
          level: kind === 'on_failure' || kind === 'budget_limit' || kind === 'admission_denied' ? 'warning' : 'info',
          status: 'info',
          title: `Переход: ${fromPhaseId} -> ${target}`,
          summary: reason || `Выбран переход (${kind}) к "${target}"`,
          phaseId: fromPhaseId,
          details: {
            fromPhaseId,
            toTarget: target,
            transitionKind: kind,
            ...(typeof conditionResult === 'boolean' ? { conditionResult } : {}),
          },
          outputSummary: `${fromPhaseId} -> ${target} (${kind})`,
        });

        if (isPlaybookTerminalState(target)) {
          return target;
        }
        if (!phaseMap.has(target)) {
          return 'failed';
        }
        state.currentPhaseId = target;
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

          // Admission check before phase execution
          const currentProjectTools = input.projectId ? getProjectById(input.projectId)?.allowedTools : undefined;
          const admission = checkPhaseRoleAdmission(phase, {
            projectAllowedTools: currentProjectTools,
            roleProfiles: input.roleProfiles,
          });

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
            playbookEvent: 'phase.entered',
            operationId: childOpId,
            parentOperationId: rootOpId,
            category: 'subagent',
            level: 'info',
            status: 'running',
            title: `Фаза [${phase.activity_type}]: ${phase.name}`,
            summary: `Вход в фазу "${phase.id}" (попытка ${currentAttempt}, роль ${phase.role})`,
            phaseId: phase.id,
            details: {
              activityType: phase.activity_type,
              role: phase.role,
              attempt: currentAttempt,
              readOnly: phase.read_only,
            },
            traceActorId: phase.role,
            traceActorType: 'agent',
          });

          if (!admission.admitted) {
            const admissionReason = admission.reasons.join('; ');
            finishOperation(childOpId, 'failed');
            state.phaseHistory.push({
              phaseId: phase.id,
              phaseName: phase.name,
              activityType: phase.activity_type,
              roleId: phase.role,
              operationId: childOpId,
              attempt: currentAttempt,
              status: 'blocked',
              startedAt: phaseStartedAt,
              finishedAt: new Date().toISOString(),
              durationMs: Date.now() - phaseStartedMs,
              summary: `Допуск роли отклонён: ${admissionReason}`,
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
              traceActorId: phase.role,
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
          const scopeNow = {
            artifacts: state.artifacts,
            context: state.context,
            budgets: state.budgets as unknown as Record<string, unknown>,
          };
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
            toRole: admission.contract?.knowledgeDocId ?? phase.role,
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

          // Check required expected_outputs when phase reported completed
          let missingRequiredOutput: string | null = null;
          if (effectiveStatus === 'completed') {
            for (const expectedOut of phase.expected_outputs) {
              if (expectedOut.required && !Object.hasOwn(state.artifacts, expectedOut.id)) {
                missingRequiredOutput = `Отсутствует обязательный результат фазы "${phase.id}": "${expectedOut.id}".`;
                break;
              }
            }
          }

          // Check exit_condition when phase reported completed
          let exitConditionFailed: string | null = null;
          if (effectiveStatus === 'completed' && !missingRequiredOutput && phase.exit_condition) {
            const exitScope = {
              artifacts: state.artifacts,
              context: state.context,
              budgets: state.budgets as unknown as Record<string, unknown>,
            };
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
            const transitionScope = {
              artifacts: state.artifacts,
              context: state.context,
              budgets: state.budgets as unknown as Record<string, unknown>,
            };
            let matchedTarget: string | null = null;
            let matchedWhen = '';
            for (const tr of phase.transitions) {
              if (tr.when === 'always') {
                matchedTarget = tr.target;
                matchedWhen = 'always';
                break;
              }
              const exprResult = evaluatePlaybookExpression(tr.when, transitionScope);
              if (exprResult) {
                matchedTarget = tr.target;
                matchedWhen = JSON.stringify(tr.when);
                break;
              }
            }

            if (!matchedTarget) {
              const noMatchTarget = phase.on_failure?.target ?? 'failed';
              const noMatchReason = phase.on_failure?.reason || `Ни одно условие transitions в фазе "${phase.id}" не сработало.`;
              const terminal = applyTarget(phase.id, noMatchTarget, 'on_failure', noMatchReason, false);
              if (terminal) {
                return finalize(terminal, noMatchReason, noMatchReason);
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
}
