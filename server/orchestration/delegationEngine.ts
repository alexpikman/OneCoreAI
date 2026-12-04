import fs from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import type { AgentHandoffContract, AgentHandoffFileEntry, WorkerResultContract } from '../../src/types/onecore';
import { validateWorkerResult, type VerifiedWorkerEvidence } from './contractValidator';
import { intersectCapabilities, resolveRoleContract, type RoleCapabilityContract } from './roleContracts';
import type { TaskContextPackage } from './taskContextPackage';

export type DelegationCancellationPolicy = 'cascade_children' | 'graceful_drain' | 'immediate_abort';
export type DelegationHandoffStatus = 'ready' | 'completed' | 'blocked' | 'needs_more_context' | 'failed' | 'cancelled';
export type DelegationAcceptanceState = 'pending_manager_review' | 'accepted' | 'rejected' | 'needs_revision';

export interface DelegationPermissionScopeRef {
  readOnly: boolean;
  allowedCapabilities: string[];
  projectAllowedTools: string[];
  effectiveOperations: string[];
}

export interface DelegationBudget {
  maxTokens: number;
  maxToolCalls: number;
  maxDurationMs: number;
}

export interface DelegationHandoffV2 {
  schemaVersion: 2;
  delegation_id: string;
  parent_delegation_id: string | null;
  execution_attempt_id: string;
  phase_id: string;
  taskId: string;
  operationId: string;
  parentOperationId?: string;
  fromRole: string;
  toRole: string;
  specialization_ref?: string;
  playbook_ref?: { id: string; version: string };
  instruction_refs?: Array<{ id: string; version: string }>;
  objective: string;
  acceptanceCriteria: string[];
  task_context_package_ref: {
    context_package_id: string;
    version: number;
    context_hash: string;
  };
  allowed_skill_refs: Array<{
    skill_id: string;
    version: string;
    content_hash: string;
  }>;
  allowed_tool_operations: string[];
  permission_scope_ref: DelegationPermissionScopeRef;
  dependency_ids: string[];
  deadline_at: string;
  budget: DelegationBudget;
  output_schema_ref: { id: string; version: string };
  cancellation_policy: DelegationCancellationPolicy;
  depth?: number;
  status: DelegationHandoffStatus;
}

export interface DelegationResultV2 {
  schemaVersion: 2;
  delegation_id: string;
  taskId: string;
  operationId: string;
  status: 'completed' | 'blocked' | 'needs_more_context' | 'failed' | 'cancelled';
  acceptance_state: DelegationAcceptanceState;
  accepted_by_manager?: boolean;
  summary: string;
  findings: WorkerResultContract['findings'];
  filesInspected: string[];
  checks: WorkerResultContract['checks'];
  evidence_refs: string[];
  unresolvedQuestions: string[];
  limitations: string[];
  manager_review?: {
    reviewer_id: string;
    reviewed_at: string;
    decision: 'accepted' | 'rejected' | 'needs_revision';
    notes: string[];
  };
}

export interface DelegationGraphNodeInput {
  delegation_id: string;
  parent_delegation_id: string | null;
  dependency_ids?: string[];
  depth?: number;
  cancellation_policy?: DelegationCancellationPolicy;
}

export interface DelegationGraphValidationResult {
  ok: boolean;
  topologicalOrder: string[];
  depthById: Record<string, number>;
  errors: string[];
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
let cachedHandoffV2Validator: ValidateFunction | null = null;
let cachedResultV2Validator: ValidateFunction | null = null;

function compileSchema(filename: string, rootDir = process.cwd()): ValidateFunction | null {
  const schemaPath = path.join(rootDir, 'docs', 'intelligence-architecture', 'schemas', filename);
  if (!fs.existsSync(schemaPath)) return null;
  try {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>;
    return ajv.compile(schema);
  } catch {
    return null;
  }
}

function getHandoffV2Validator(rootDir = process.cwd()): ValidateFunction | null {
  if (!cachedHandoffV2Validator) {
    cachedHandoffV2Validator = compileSchema('delegation-handoff.v2.schema.json', rootDir);
  }
  return cachedHandoffV2Validator;
}

function getResultV2Validator(rootDir = process.cwd()): ValidateFunction | null {
  if (!cachedResultV2Validator) {
    cachedResultV2Validator = compileSchema('delegation-result.v2.schema.json', rootDir);
  }
  return cachedResultV2Validator;
}

const CAPABILITY_TO_OPERATION: Record<string, string> = {
  list_files: 'fs.project.list_files',
  read_file: 'fs.project.read_file',
  search_code: 'fs.project.search_code',
  write_file_proposal: 'fs.project.write_file',
  run_command_proposal: 'process.project.exec',
  read_knowledge: 'knowledge.document.read',
  approve_graph: 'orchestration.graph.approve',
  decompose_tasks: 'orchestration.tasks.decompose',
};

export function mapCapabilitiesToOperations(capabilities: string[]): string[] {
  const ops = new Set<string>();
  for (const cap of capabilities) {
    ops.add(CAPABILITY_TO_OPERATION[cap] ?? `capability.${cap}`);
  }
  return [...ops];
}

export function validateDelegationHandoffV2(
  payload: unknown,
  rootDir = process.cwd(),
): { ok: boolean; errors: string[] } {
  const validator = getHandoffV2Validator(rootDir);
  if (!validator) {
    return {
      ok: false,
      errors: ['Не найдена схема docs/intelligence-architecture/schemas/delegation-handoff.v2.schema.json.'],
    };
  }
  const ok = Boolean(validator(payload));
  const errors = ok
    ? []
    : (validator.errors ?? []).map((e) => `${e.instancePath || '/'}: ${e.message ?? 'invalid delegation handoff v2'}`);

  if (ok && payload && typeof payload === 'object') {
    const h = payload as DelegationHandoffV2;
    const effectiveOps = new Set(h.permission_scope_ref.effectiveOperations ?? []);
    if (h.permission_scope_ref.effectiveOperations) {
      for (const op of h.allowed_tool_operations) {
        if (!effectiveOps.has(op)) {
          errors.push(`allowed_tool_operations содержит операцию "${op}", отсутствующую в permission_scope_ref.effectiveOperations.`);
        }
      }
    }
    if (h.permission_scope_ref.readOnly && h.allowed_tool_operations.includes('fs.project.write_file')) {
      errors.push('Нарушение readOnly: allowed_tool_operations содержит fs.project.write_file при permission_scope_ref.readOnly=true.');
    }
  }

  return { ok: errors.length === 0, errors };
}

export function validateDelegationGraph(
  nodes: DelegationGraphNodeInput[],
  options?: {
    maxDepth?: number;
    allowNested?: boolean;
    rootParentId?: string | null;
    requireKnownDependencies?: boolean;
  },
): DelegationGraphValidationResult {
  const errors: string[] = [];
  if (nodes.length === 0) {
    return { ok: true, topologicalOrder: [], depthById: {}, errors: [] };
  }

  const maxDepth = options?.maxDepth ?? (options?.allowNested === true ? 3 : 1);
  const requireKnownDependencies = options?.requireKnownDependencies !== false;
  const nodeMap = new Map<string, DelegationGraphNodeInput>();

  for (const node of nodes) {
    const id = typeof node.delegation_id === 'string' ? node.delegation_id.trim() : '';
    if (!id) {
      errors.push('Узел графа делегирования не имеет delegation_id.');
      continue;
    }
    if (nodeMap.has(id)) {
      errors.push(`Дублирующийся delegation_id="${id}" в графе делегирования.`);
      continue;
    }
    nodeMap.set(id, node);
  }

  // Validate parent references and check cycles on parent + dependency edges
  const adj = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();
  for (const id of nodeMap.keys()) {
    adj.set(id, new Set<string>());
    inDegree.set(id, 0);
  }

  const addEdge = (from: string, to: string) => {
    const out = adj.get(from);
    if (!out || out.has(to)) return;
    out.add(to);
    inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
  };

  for (const [id, node] of nodeMap.entries()) {
    if (node.parent_delegation_id === id) {
      errors.push(`Самоссылка в parent_delegation_id для "${id}".`);
    } else if (
      node.parent_delegation_id !== null &&
      node.parent_delegation_id !== options?.rootParentId &&
      !nodeMap.has(node.parent_delegation_id)
    ) {
      errors.push(`Узел "${id}" ссылается на неизвестного родителя "${node.parent_delegation_id}".`);
    } else if (node.parent_delegation_id && nodeMap.has(node.parent_delegation_id)) {
      addEdge(node.parent_delegation_id, id);
    }

    for (const depId of node.dependency_ids ?? []) {
      if (depId === id) {
        errors.push(`Самозависимость dependency_ids в "${id}".`);
        continue;
      }
      if (!nodeMap.has(depId)) {
        if (requireKnownDependencies) {
          errors.push(`Узел "${id}" зависит от неизвестного delegation_id "${depId}".`);
        }
        continue;
      }
      addEdge(depId, id);
    }
  }

  // Kahn's algorithm for cycle detection & deterministic topological order
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    topologicalOrder.push(curr);
    for (const next of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (topologicalOrder.length !== nodeMap.size) {
    const cycleNodes = [...nodeMap.keys()].filter((id) => !topologicalOrder.includes(id));
    errors.push(`Обнаружен цикл в графе делегирования с участием узлов: ${cycleNodes.join(', ')}.`);
  }

  // Compute nesting depth across parent_delegation_id
  const depthById: Record<string, number> = {};
  const computing = new Set<string>();
  const resolveDepth = (id: string): number => {
    if (depthById[id] !== undefined) return depthById[id];
    if (computing.has(id)) return maxDepth + 1;
    computing.add(id);
    const node = nodeMap.get(id);
    let computed = 0;
    if (!node || node.parent_delegation_id === null) {
      computed = node?.depth ?? 0;
    } else if (node.parent_delegation_id === options?.rootParentId) {
      computed = node.depth ?? 1;
    } else if (nodeMap.has(node.parent_delegation_id)) {
      computed = resolveDepth(node.parent_delegation_id) + 1;
    } else {
      computed = node.depth ?? 1;
    }
    computing.delete(id);
    depthById[id] = computed;
    return computed;
  };

  for (const id of nodeMap.keys()) {
    const d = resolveDepth(id);
    if (d > maxDepth) {
      errors.push(`Глубина делегирования для "${id}" (${d}) превышает maxDepth=${maxDepth}.`);
    }
  }

  return {
    ok: errors.length === 0,
    topologicalOrder,
    depthById,
    errors,
  };
}

export function computeDelegatedPermissionScope(input: {
  sessionAllowedTools: string[];
  parentReadOnly?: boolean;
  parentCapabilities?: string[];
  phaseReadOnly?: boolean;
  phaseAllowedCapabilities?: string[];
  workerContract: RoleCapabilityContract;
  requestedOperations?: string[];
}): DelegationPermissionScopeRef {
  const effectiveReadOnly =
    Boolean(input.parentReadOnly) ||
    Boolean(input.phaseReadOnly) ||
    Boolean(input.workerContract.readOnly);

  const constrainedContract: RoleCapabilityContract = {
    ...input.workerContract,
    readOnly: effectiveReadOnly,
  };

  let caps = intersectCapabilities(input.sessionAllowedTools, constrainedContract);
  if (Array.isArray(input.parentCapabilities)) {
    const parentSet = new Set(input.parentCapabilities);
    caps = caps.filter((c) => parentSet.has(c));
  }
  if (Array.isArray(input.phaseAllowedCapabilities)) {
    const phaseSet = new Set(input.phaseAllowedCapabilities);
    caps = caps.filter((c) => phaseSet.has(c));
  }
  if (effectiveReadOnly) {
    caps = caps.filter((c) => c !== 'write_file_proposal');
  }

  let operations = mapCapabilitiesToOperations(caps);
  if (Array.isArray(input.requestedOperations)) {
    const reqSet = new Set(input.requestedOperations);
    operations = operations.filter((op) => reqSet.has(op));
  }
  if (effectiveReadOnly) {
    operations = operations.filter((op) => op !== 'fs.project.write_file' && op !== 'fs.project.delete_file');
  }

  const projectAllowedTools = effectiveReadOnly
    ? input.sessionAllowedTools.filter((t) => t !== 'write_file' && t !== 'delete_file')
    : [...input.sessionAllowedTools];

  return {
    readOnly: effectiveReadOnly,
    allowedCapabilities: caps,
    projectAllowedTools,
    effectiveOperations: operations,
  };
}

export function createDelegationHandoffV2(input: {
  delegationId: string;
  parentDelegationId: string | null;
  executionAttemptId: string;
  phaseId: string;
  taskId: string;
  operationId: string;
  parentOperationId?: string;
  fromRole: string;
  toRole: string;
  specializationRef?: string;
  playbookRef?: { id: string; version: string };
  instructionRefs?: Array<{ id: string; version: string }>;
  objective: string;
  acceptanceCriteria: string[];
  taskContextPackage: TaskContextPackage;
  permissionScope: DelegationPermissionScopeRef;
  dependencyIds?: string[];
  deadlineAt?: string;
  budget: DelegationBudget;
  outputSchemaRef?: { id: string; version: string };
  cancellationPolicy?: DelegationCancellationPolicy;
  depth?: number;
  status?: DelegationHandoffStatus;
  rootDir?: string;
}): {
  handoff: DelegationHandoffV2;
  validation: { ok: boolean; errors: string[] };
} {
  const allowedSkillRefs = input.taskContextPackage.skill_refs.map((s) => ({
    skill_id: s.skill_id,
    version: s.version,
    content_hash: s.content_hash,
  }));

  const handoff: DelegationHandoffV2 = {
    schemaVersion: 2,
    delegation_id: input.delegationId,
    parent_delegation_id: input.parentDelegationId,
    execution_attempt_id: input.executionAttemptId,
    phase_id: input.phaseId,
    taskId: input.taskId,
    operationId: input.operationId,
    ...(input.parentOperationId ? { parentOperationId: input.parentOperationId } : {}),
    fromRole: input.fromRole,
    toRole: input.toRole,
    ...(input.specializationRef ? { specialization_ref: input.specializationRef } : {}),
    ...(input.playbookRef ? { playbook_ref: input.playbookRef } : {}),
    ...(input.instructionRefs ? { instruction_refs: input.instructionRefs } : {}),
    objective: input.objective,
    acceptanceCriteria: input.acceptanceCriteria,
    task_context_package_ref: {
      context_package_id: input.taskContextPackage.context_package_id,
      version: input.taskContextPackage.version,
      context_hash: input.taskContextPackage.context_hash,
    },
    allowed_skill_refs: allowedSkillRefs,
    allowed_tool_operations: [...input.permissionScope.effectiveOperations],
    permission_scope_ref: input.permissionScope,
    dependency_ids: [...(input.dependencyIds ?? [])],
    deadline_at: input.deadlineAt ?? new Date(Date.now() + Math.max(1000, input.budget.maxDurationMs)).toISOString(),
    budget: input.budget,
    output_schema_ref: input.outputSchemaRef ?? { id: 'delegation-result.v2', version: '2.0.0' },
    cancellation_policy: input.cancellationPolicy ?? 'cascade_children',
    depth: input.depth ?? 1,
    status: input.status ?? 'ready',
  };

  return {
    handoff,
    validation: validateDelegationHandoffV2(handoff, input.rootDir),
  };
}

export function adaptHandoffV1ToV2(
  v1: AgentHandoffContract,
  meta: {
    delegationId: string;
    parentDelegationId?: string | null;
    executionAttemptId: string;
    phaseId: string;
    taskContextPackage: TaskContextPackage;
    sessionAllowedTools: string[];
    budget?: Partial<DelegationBudget>;
    dependencyIds?: string[];
    cancellationPolicy?: DelegationCancellationPolicy;
    rootDir?: string;
  },
): {
  handoff: DelegationHandoffV2;
  validation: { ok: boolean; errors: string[] };
} {
  const roleContract = resolveRoleContract(v1.toRole);
  const scope = computeDelegatedPermissionScope({
    sessionAllowedTools: meta.sessionAllowedTools,
    parentCapabilities: v1.allowedCapabilities,
    workerContract: roleContract,
  });

  return createDelegationHandoffV2({
    delegationId: meta.delegationId,
    parentDelegationId: meta.parentDelegationId ?? null,
    executionAttemptId: meta.executionAttemptId,
    phaseId: meta.phaseId,
    taskId: v1.taskId,
    operationId: v1.operationId,
    parentOperationId: v1.parentOperationId,
    fromRole: v1.fromRole,
    toRole: v1.toRole,
    instructionRefs: v1.procedureRefs,
    objective: v1.objective,
    acceptanceCriteria: v1.acceptanceCriteria,
    taskContextPackage: meta.taskContextPackage,
    permissionScope: scope,
    dependencyIds: meta.dependencyIds,
    budget: {
      maxTokens: meta.budget?.maxTokens ?? meta.taskContextPackage.token_budget.total_limit,
      maxToolCalls: meta.budget?.maxToolCalls ?? 25,
      maxDurationMs: meta.budget?.maxDurationMs ?? 60_000,
    },
    cancellationPolicy: meta.cancellationPolicy ?? 'cascade_children',
    status: v1.status,
    rootDir: meta.rootDir,
  });
}

export function adaptHandoffV2ToV1(
  v2: DelegationHandoffV2,
  options: {
    projectId: string;
    rootLabel: string;
    files?: AgentHandoffFileEntry[];
    findings?: string[];
    completedSteps?: string[];
    unresolvedQuestions?: string[];
  },
): AgentHandoffContract {
  return {
    schemaVersion: 1,
    taskId: v2.taskId,
    operationId: v2.operationId,
    ...(v2.parentOperationId ? { parentOperationId: v2.parentOperationId } : {}),
    fromRole: v2.fromRole,
    toRole: v2.toRole,
    objective: v2.objective,
    acceptanceCriteria: v2.acceptanceCriteria,
    procedureRefs: v2.instruction_refs ?? (v2.playbook_ref ? [v2.playbook_ref] : [{ id: 'delegation.v2', version: '2.0.0' }]),
    project: {
      projectId: options.projectId,
      rootLabel: options.rootLabel,
      constraints: [
        `readOnly=${String(v2.permission_scope_ref.readOnly)}`,
        `delegationId=${v2.delegation_id}`,
        `contextHash=${v2.task_context_package_ref.context_hash.slice(0, 12)}`,
      ],
    },
    files: options.files ?? [],
    findings: options.findings ?? [],
    completedSteps: options.completedSteps ?? [],
    unresolvedQuestions: options.unresolvedQuestions ?? [],
    allowedCapabilities: v2.permission_scope_ref.allowedCapabilities,
    outputFormat: 'worker-result.v1.schema.json',
    status: v2.status,
  };
}

export function validateDelegationResultV2(
  payload: unknown,
  expectedHandoff: DelegationHandoffV2,
  verifiedEvidence: VerifiedWorkerEvidence,
  options?: {
    allowManagerAcceptedState?: boolean;
    rootDir?: string;
  },
): {
  ok: boolean;
  value?: DelegationResultV2;
  errors: string[];
} {
  const validator = getResultV2Validator(options?.rootDir);
  if (!validator) {
    return {
      ok: false,
      errors: ['Не найдена схема docs/intelligence-architecture/schemas/delegation-result.v2.schema.json.'],
    };
  }
  const errors: string[] = [];
  if (!validator(payload)) {
    for (const err of validator.errors ?? []) {
      errors.push(`${err.instancePath || '/'}: ${err.message ?? 'invalid delegation result v2'}`);
    }
    return { ok: false, errors };
  }

  const res = payload as DelegationResultV2;
  if (res.delegation_id !== expectedHandoff.delegation_id) {
    errors.push(`delegation_id ("${res.delegation_id}") не совпадает с handoff ("${expectedHandoff.delegation_id}").`);
  }
  if (res.taskId !== expectedHandoff.taskId) {
    errors.push(`taskId ("${res.taskId}") не совпадает с handoff ("${expectedHandoff.taskId}").`);
  }
  if (res.operationId !== expectedHandoff.operationId) {
    errors.push(`operationId ("${res.operationId}") не совпадает с handoff ("${expectedHandoff.operationId}").`);
  }

  // Worker cannot mark own result as finally accepted by manager
  if (!options?.allowManagerAcceptedState) {
    if (res.accepted_by_manager === true || res.acceptance_state === 'accepted') {
      errors.push('Worker не имеет права самостоятельно устанавливать acceptance_state="accepted" или accepted_by_manager=true.');
    }
  }

  // Validate v1-compatible worker evidence invariants
  const v1Equivalent: WorkerResultContract = {
    schemaVersion: 1,
    taskId: res.taskId,
    operationId: res.operationId,
    status: res.status,
    summary: res.summary,
    findings: res.findings,
    filesInspected: res.filesInspected,
    checks: res.checks,
    unresolvedQuestions: res.unresolvedQuestions,
    limitations: res.limitations,
  };
  const v1HandoffDummy: AgentHandoffContract = {
    schemaVersion: 1,
    taskId: expectedHandoff.taskId,
    operationId: expectedHandoff.operationId,
    fromRole: expectedHandoff.fromRole,
    toRole: expectedHandoff.toRole,
    objective: expectedHandoff.objective,
    acceptanceCriteria: expectedHandoff.acceptanceCriteria,
    procedureRefs: [{ id: 'delegation.v2', version: '2.0.0' }],
    project: { projectId: 'delegation', rootLabel: 'delegation', constraints: [] },
    files: [],
    findings: [],
    completedSteps: [],
    unresolvedQuestions: [],
    allowedCapabilities: expectedHandoff.permission_scope_ref.allowedCapabilities,
    outputFormat: 'worker-result.v1.schema.json',
    status: expectedHandoff.status,
  };

  const evidenceCheck = validateWorkerResult(v1Equivalent, v1HandoffDummy, verifiedEvidence);
  if (!evidenceCheck.ok) {
    errors.push(...evidenceCheck.errors);
  }

  const confirmedReadSet = new Set(verifiedEvidence.confirmedReadFiles);
  for (const ref of res.evidence_refs) {
    if (ref.startsWith('file:')) {
      const filePath = ref.slice('file:'.length);
      if (!confirmedReadSet.has(filePath)) {
        errors.push(`evidence_refs ссылается на непроверенный файл "${filePath}".`);
      }
    }
  }

  return errors.length === 0
    ? { ok: true, value: res, errors: [] }
    : { ok: false, errors };
}

export interface ManagerReconciliationOutcome {
  ok: boolean;
  overallStatus: 'completed' | 'partial' | 'blocked' | 'failed';
  managerActorId: string;
  reconciledAt: string;
  results: DelegationResultV2[];
  acceptedIds: string[];
  rejectedIds: string[];
  needsRevisionIds: string[];
  conflicts: string[];
}

export function reconcileDelegationResults(input: {
  handoffs: DelegationHandoffV2[];
  results: DelegationResultV2[];
  verifiedEvidenceByDelegationId?: Record<string, VerifiedWorkerEvidence>;
  managerActorId?: string;
  rootDir?: string;
}): ManagerReconciliationOutcome {
  const managerActorId = input.managerActorId?.trim() || 'role.manager';
  const reconciledAt = new Date().toISOString();
  const handoffMap = new Map(input.handoffs.map((h) => [h.delegation_id, h]));
  const resultMap = new Map(input.results.map((r) => [r.delegation_id, r]));

  const reconciled: DelegationResultV2[] = [];
  const acceptedIds: string[] = [];
  const rejectedIds: string[] = [];
  const needsRevisionIds: string[] = [];
  const conflicts: string[] = [];

  for (const handoff of input.handoffs) {
    const raw = resultMap.get(handoff.delegation_id);
    if (!raw) {
      rejectedIds.push(handoff.delegation_id);
      reconciled.push({
        schemaVersion: 2,
        delegation_id: handoff.delegation_id,
        taskId: handoff.taskId,
        operationId: handoff.operationId,
        status: 'failed',
        acceptance_state: 'rejected',
        accepted_by_manager: false,
        summary: `Отсутствует результат worker для поручения ${handoff.delegation_id}.`,
        findings: [],
        filesInspected: [],
        checks: [],
        evidence_refs: [],
        unresolvedQuestions: [],
        limitations: ['Worker did not return a result payload.'],
        manager_review: {
          reviewer_id: managerActorId,
          reviewed_at: reconciledAt,
          decision: 'rejected',
          notes: ['Missing worker result payload.'],
        },
      });
      continue;
    }

    const evidence = input.verifiedEvidenceByDelegationId?.[handoff.delegation_id] ?? {
      confirmedReadFiles: raw.filesInspected,
      confirmedChecks: raw.checks
        .filter((c) => c.status === 'passed' && typeof c.exitCode === 'number')
        .map((c) => ({ command: c.command, exitCode: c.exitCode! })),
    };

    const validation = validateDelegationResultV2(raw, handoff, evidence, {
      allowManagerAcceptedState: false,
      rootDir: input.rootDir,
    });

    if (!validation.ok) {
      rejectedIds.push(handoff.delegation_id);
      reconciled.push({
        ...raw,
        acceptance_state: 'rejected',
        accepted_by_manager: false,
        limitations: [...raw.limitations, ...validation.errors],
        manager_review: {
          reviewer_id: managerActorId,
          reviewed_at: reconciledAt,
          decision: 'rejected',
          notes: validation.errors,
        },
      });
      continue;
    }

    if (raw.status === 'needs_more_context' || raw.status === 'blocked') {
      needsRevisionIds.push(handoff.delegation_id);
      reconciled.push({
        ...raw,
        acceptance_state: 'needs_revision',
        accepted_by_manager: false,
        manager_review: {
          reviewer_id: managerActorId,
          reviewed_at: reconciledAt,
          decision: 'needs_revision',
          notes: [`Worker завершился со статусом "${raw.status}" — требуется уточнение или повторное делегирование.`],
        },
      });
      continue;
    }

    if (raw.status === 'failed' || raw.status === 'cancelled') {
      rejectedIds.push(handoff.delegation_id);
      reconciled.push({
        ...raw,
        acceptance_state: 'rejected',
        accepted_by_manager: false,
        manager_review: {
          reviewer_id: managerActorId,
          reviewed_at: reconciledAt,
          decision: 'rejected',
          notes: [`Ошибка или отмена worker (status=${raw.status}) не может быть принята как успешная.`],
        },
      });
      continue;
    }

    // Completed & verified -> Manager accepts
    acceptedIds.push(handoff.delegation_id);
    reconciled.push({
      ...raw,
      acceptance_state: 'accepted',
      accepted_by_manager: true,
      manager_review: {
        reviewer_id: managerActorId,
        reviewed_at: reconciledAt,
        decision: 'accepted',
        notes: ['Схема v2, evidence и контрактные границы подтверждены Manager.'],
      },
    });
  }

  // Flag any stray result not belonging to known handoffs
  for (const raw of input.results) {
    if (!handoffMap.has(raw.delegation_id)) {
      conflicts.push(`Обнаружен посторонний результат для неизвестного delegation_id="${raw.delegation_id}".`);
    }
  }

  const allAccepted = acceptedIds.length === input.handoffs.length && input.handoffs.length > 0 && conflicts.length === 0;
  const anyAccepted = acceptedIds.length > 0;
  const overallStatus: ManagerReconciliationOutcome['overallStatus'] =
    allAccepted
      ? 'completed'
      : anyAccepted
        ? 'partial'
        : rejectedIds.length > 0
          ? 'failed'
          : 'blocked';

  return {
    ok: allAccepted || anyAccepted,
    overallStatus,
    managerActorId,
    reconciledAt,
    results: reconciled,
    acceptedIds,
    rejectedIds,
    needsRevisionIds,
    conflicts,
  };
}

export function collectCascadeCancellationIds(
  nodes: DelegationGraphNodeInput[],
  rootCancelledId: string,
): string[] {
  const childrenMap = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.parent_delegation_id) {
      const list = childrenMap.get(node.parent_delegation_id) ?? [];
      list.push(node.delegation_id);
      childrenMap.set(node.parent_delegation_id, list);
    }
    for (const dep of node.dependency_ids ?? []) {
      const list = childrenMap.get(dep) ?? [];
      list.push(node.delegation_id);
      childrenMap.set(dep, list);
    }
  }

  const visited = new Set<string>();
  const queue = [rootCancelledId];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const next of childrenMap.get(curr) ?? []) {
      if (!visited.has(next)) queue.push(next);
    }
  }
  visited.delete(rootCancelledId);
  return [...visited];
}
