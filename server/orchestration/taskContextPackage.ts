import fs from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { computeCanonicalHash, scrubTraceSecrets, scrubTraceString } from './decisionTrace';
import { matchSkillsForTask, type SkillRegistryEntry } from './skillRegistry';

export interface ContextPackageInstructionRef {
  id: string;
  version: string;
  content_hash: string;
  tokens: number;
}

export interface ContextPackageSkillRef {
  skill_id: string;
  version: string;
  content_hash: string;
  inclusion_mode: 'metadata_only' | 'summary' | 'full_content' | 'referenced_resources';
  selection_reason: string;
  tokens: number;
}

export interface ContextPackageToolCapabilityRef {
  operation_id: string;
  capability: string;
  allowed: boolean;
  scope?: string;
}

export interface ContextPackageEvidenceRef {
  source: string;
  path: string;
  range?: string;
  timestamp: string;
  content_hash: string;
  excerpt?: string;
  tokens: number;
}

export interface ContextPackageArtifactRef {
  key: string;
  content_hash: string;
  tokens: number;
}

export interface ContextPackageExclusion {
  item: string;
  layer: string;
  reason: string;
}

export interface ContextPackageConflict {
  higher_layer: string;
  lower_layer: string;
  description: string;
  resolution: string;
}

export interface TaskContextPackage {
  schema_version: 1;
  context_package_id: string;
  parent_package_id?: string | null;
  version: number;
  created_at: string;
  execution_attempt_id: string;
  task_id: string;
  phase_id: string | null;
  intent_ref: { id: string; version: string } | null;
  playbook_ref: { id: string; version: string } | null;
  snapshot_id: string | null;
  objective: string;
  acceptance_criteria: string[];
  project_scope: {
    project_id: string | null;
    root_label: string;
    allowed_tools?: string[];
  };
  constraints: string[];
  instruction_refs: ContextPackageInstructionRef[];
  skill_refs: ContextPackageSkillRef[];
  specialization_ref: string | null;
  role_ref: string;
  mode: string;
  tool_capability_refs: ContextPackageToolCapabilityRef[];
  evidence_refs: ContextPackageEvidenceRef[];
  artifact_refs: ContextPackageArtifactRef[];
  delegation_refs: string[];
  token_budget: {
    total_limit: number;
    reserved: number;
    used: number;
    remaining: number;
    by_layer: Record<string, number>;
  };
  incomplete: boolean;
  incomplete_reasons?: string[];
  exclusions: ContextPackageExclusion[];
  conflicts: ContextPackageConflict[];
  secret_redacted_count: number;
  context_hash: string;
}

export interface BuildTaskContextPackageInput {
  executionAttemptId: string;
  taskId: string;
  phaseId?: string | null;
  parentPackageId?: string | null;
  version?: number;
  intentRef?: { id: string; version: string } | null;
  playbookRef?: { id: string; version: string } | null;
  snapshotId?: string | null;
  objective: string;
  acceptanceCriteria?: string[];
  projectId?: string | null;
  rootLabel?: string;
  allowedTools?: string[];
  readOnly?: boolean;
  mode?: string;
  roleRef: string;
  specializationRef?: string | null;
  allowedCapabilities?: string[];
  requestedSkillIds?: string[];
  constraints?: string[];
  instructions?: Array<{ id: string; version: string; content: string }>;
  evidence?: Array<{ source: string; path: string; range?: string; excerpt?: string; required?: boolean }>;
  artifacts?: Record<string, unknown>;
  delegationRefs?: string[];
  tokenLimit?: number;
  reservedTokens?: number;
  rootDir?: string;
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
let cachedValidator: ValidateFunction | null = null;

function getPackageSchemaValidator(rootDir = process.cwd()): ValidateFunction | null {
  if (cachedValidator) return cachedValidator;
  const schemaPath = path.join(rootDir, 'docs', 'intelligence-architecture', 'schemas', 'task-context-package.v1.schema.json');
  if (!fs.existsSync(schemaPath)) return null;
  try {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>;
    cachedValidator = ajv.compile(schema);
    return cachedValidator;
  } catch {
    return null;
  }
}

export function validateTaskContextPackage(
  pkg: unknown,
  rootDir = process.cwd(),
): { ok: boolean; errors: string[] } {
  const validator = getPackageSchemaValidator(rootDir);
  if (!validator) {
    return {
      ok: false,
      errors: ['Не найдена схема docs/intelligence-architecture/schemas/task-context-package.v1.schema.json.'],
    };
  }
  const ok = Boolean(validator(pkg));
  return {
    ok,
    errors: ok
      ? []
      : (validator.errors ?? []).map((e) => `${e.instancePath || '/'}: ${e.message ?? 'invalid task context package'}`),
  };
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

function scrubAndCount(raw: string): { clean: string; redactedCount: number } {
  const clean = scrubTraceString(raw);
  const redactions = (clean.match(/\[REDACTED\]/g) ?? []).length - (raw.match(/\[REDACTED\]/g) ?? []).length;
  return { clean, redactedCount: Math.max(0, redactions) };
}

function mapCapabilityToOperationId(capability: string): string {
  const map: Record<string, string> = {
    list_files: 'fs.project.list_files',
    read_file: 'fs.project.read_file',
    search_code: 'fs.project.search_code',
    write_file_proposal: 'fs.project.write_file',
    run_command_proposal: 'process.project.exec',
    read_knowledge: 'knowledge.document.read',
    approve_graph: 'orchestration.graph.approve',
    decompose_tasks: 'orchestration.tasks.decompose',
  };
  return map[capability] ?? `capability.${capability}`;
}

export function buildTaskContextPackage(input: BuildTaskContextPackageInput): {
  package: TaskContextPackage;
  validation: { ok: boolean; errors: string[] };
} {
  const createdAt = new Date().toISOString();
  const exclusions: ContextPackageExclusion[] = [];
  const conflicts: ContextPackageConflict[] = [];
  let secretRedactedCount = 0;

  const sanitizeText = (text: string): string => {
    const res = scrubAndCount(text);
    secretRedactedCount += res.redactedCount;
    return res.clean;
  };

  const totalLimit = Math.max(64, input.tokenLimit ?? 16_000);
  const reserved = Math.min(totalLimit - 16, Math.max(0, input.reservedTokens ?? Math.min(256, Math.floor(totalLimit * 0.1))));
  const usableBudget = Math.max(32, totalLimit - reserved);

  const objectiveClean = sanitizeText(input.objective.trim() || 'Unspecified objective');
  const criteriaClean = (input.acceptanceCriteria ?? []).map((c) => sanitizeText(c));
  const constraintsClean = [
    'system_security: path_containment & secret_redaction',
    ...(input.readOnly ? ['playbook_phase: read_only=true'] : []),
    ...(input.mode ? [`mode_contract: ${input.mode}`] : []),
    ...(input.constraints ?? []).map((c) => sanitizeText(c)),
  ];

  // Conflict detection across strict priority tiers
  const mode = input.mode ?? (input.readOnly ? 'mode.read' : 'mode.act');
  const isReadOnlyPolicy = input.readOnly === true || mode === 'mode.read' || mode === 'mode.verify';
  if (
    isReadOnlyPolicy &&
    /\b(write|delete|modify|execute\s+shell|rm\b|запиш|удал|измен)\b/i.test(objectiveClean)
  ) {
    conflicts.push({
      higher_layer: mode === 'mode.read' || mode === 'mode.verify' ? 'mode_role_contract' : 'playbook_phase',
      lower_layer: 'user_task_input',
      description: `Задача содержит запрос на изменение/запись при активном ограничении ${input.readOnly ? 'read_only=true' : mode}.`,
      resolution: 'Приоритет отдан вышестоящему слою безопасности/фазы: мутации запрещены, разрешён только read-only анализ или proposal.',
    });
  }

  const allowedCapabilities = [...new Set(input.allowedCapabilities ?? [])];
  const toolCapabilityRefs: ContextPackageToolCapabilityRef[] = allowedCapabilities.map((cap) => ({
    operation_id: mapCapabilityToOperationId(cap),
    capability: cap,
    allowed: !(isReadOnlyPolicy && cap === 'write_file_proposal'),
    scope: input.projectId ? 'project_workspace' : 'session',
  }));

  if (isReadOnlyPolicy && allowedCapabilities.includes('write_file_proposal')) {
    conflicts.push({
      higher_layer: 'playbook_phase',
      lower_layer: 'mode_role_contract',
      description: 'Роль имеет capability write_file_proposal, но фаза/режим требует read-only.',
      resolution: 'Capability write_file_proposal отключена в tool_capability_refs (allowed=false).',
    });
  }

  // Instructions layer
  const instructionRefs: ContextPackageInstructionRef[] = (input.instructions ?? []).map((inst) => {
    const cleanContent = sanitizeText(inst.content);
    return {
      id: inst.id,
      version: inst.version,
      content_hash: computeCanonicalHash(cleanContent),
      tokens: estimateTokens(cleanContent),
    };
  });

  // Approved-only Skill matching & boundary checking
  const skillMatch = matchSkillsForTask({
    objective: objectiveClean,
    roleId: input.roleRef,
    requestedSkillIds: input.requestedSkillIds,
    allowedTools: input.allowedTools,
    maxSkills: 6,
    rootDir: input.rootDir,
  });

  for (const ex of skillMatch.excluded) {
    exclusions.push({
      item: ex.skill_id,
      layer: 'skills',
      reason: ex.reason,
    });
  }

  const skillEntriesById = new Map<string, SkillRegistryEntry>();
  const skillRefs: ContextPackageSkillRef[] = [];
  for (const matched of skillMatch.selected) {
    skillEntriesById.set(matched.entry.skill_id, matched.entry);
    if (isReadOnlyPolicy && matched.entry.declared_tools.includes('write_file')) {
      conflicts.push({
        higher_layer: 'playbook_phase',
        lower_layer: 'skills',
        description: `Навык "${matched.entry.skill_id}" декларирует write_file при активном read-only режиме.`,
        resolution: 'Навык включён в режиме metadata_only без активации write_file.',
      });
    }
    skillRefs.push({
      skill_id: matched.entry.skill_id,
      version: matched.entry.version,
      content_hash: matched.entry.content_hash,
      inclusion_mode: isReadOnlyPolicy && matched.entry.declared_tools.includes('write_file') ? 'metadata_only' : 'summary',
      selection_reason: matched.reason,
      tokens: isReadOnlyPolicy && matched.entry.declared_tools.includes('write_file')
        ? estimateTokens(`${matched.entry.skill_id} ${matched.entry.description}`)
        : Math.max(8, Math.min(matched.entry.estimated_context_tokens, 250)),
    });
  }

  // Evidence layer (scrub secrets)
  const timestampNow = createdAt;
  const evidenceRefs: Array<ContextPackageEvidenceRef & { _required?: boolean }> = (input.evidence ?? []).map((ev) => {
    const cleanExcerpt = ev.excerpt !== undefined ? sanitizeText(ev.excerpt) : undefined;
    const contentHash = computeCanonicalHash(cleanExcerpt ?? `${ev.source}:${ev.path}:${ev.range ?? ''}`);
    return {
      source: ev.source,
      path: ev.path,
      ...(ev.range ? { range: ev.range } : {}),
      timestamp: timestampNow,
      content_hash: contentHash,
      ...(cleanExcerpt !== undefined ? { excerpt: cleanExcerpt } : {}),
      tokens: estimateTokens(cleanExcerpt ?? `${ev.source}:${ev.path}`),
      _required: ev.required === true,
    };
  });

  // Artifacts layer (scrub secrets cleanly)
  const artifactRefs: ContextPackageArtifactRef[] = [];
  if (input.artifacts) {
    for (const [key, val] of Object.entries(input.artifacts)) {
      const scrubbed = scrubTraceSecrets(val);
      const serialized = JSON.stringify(scrubbed) ?? '';
      if (serialized.includes('[REDACTED]') && !JSON.stringify(val ?? '').includes('[REDACTED]')) {
        secretRedactedCount += 1;
      }
      artifactRefs.push({
        key,
        content_hash: computeCanonicalHash(scrubbed),
        tokens: estimateTokens(serialized.slice(0, 2000)),
      });
    }
  }

  // Token accounting & non-silent budget enforcement
  const layerCoreTokens =
    estimateTokens(objectiveClean) +
    estimateTokens(criteriaClean.join('\n')) +
    estimateTokens(constraintsClean.join('\n')) +
    estimateTokens(JSON.stringify(toolCapabilityRefs));

  const calcTotalTokens = () => {
    const instrT = instructionRefs.reduce((s, r) => s + r.tokens, 0);
    const skillT = skillRefs.reduce((s, r) => s + r.tokens, 0);
    const evT = evidenceRefs.reduce((s, r) => s + r.tokens, 0);
    const artT = artifactRefs.reduce((s, r) => s + r.tokens, 0);
    return {
      total: layerCoreTokens + instrT + skillT + evT + artT,
      by_layer: {
        core_mandates: layerCoreTokens,
        instructions: instrT,
        skills: skillT,
        project_evidence: evT,
        artifacts: artT,
      },
    };
  };

  let accounting = calcTotalTokens();

  // Drop lowest priority optional items first when over usableBudget (never truncate silently)
  while (accounting.total > usableBudget && artifactRefs.length > 0) {
    const removed = artifactRefs.pop()!;
    exclusions.push({
      item: `artifact:${removed.key}`,
      layer: 'project_evidence',
      reason: `Превышен бюджет токенов (${accounting.total} > ${usableBudget}): исключён необязательный артефакт.`,
    });
    accounting = calcTotalTokens();
  }

  while (accounting.total > usableBudget && evidenceRefs.some((e) => !e._required)) {
    const idx = [...evidenceRefs].reverse().findIndex((e) => !e._required);
    const realIdx = evidenceRefs.length - 1 - idx;
    const [removed] = evidenceRefs.splice(realIdx, 1);
    exclusions.push({
      item: `evidence:${removed.path}`,
      layer: 'project_evidence',
      reason: `Превышен бюджет токенов (${accounting.total} > ${usableBudget}): исключён фрагмент evidence.`,
    });
    accounting = calcTotalTokens();
  }

  while (accounting.total > usableBudget && skillRefs.length > 0) {
    const downgraded = skillRefs.find((s) => s.inclusion_mode !== 'metadata_only');
    if (downgraded) {
      downgraded.inclusion_mode = 'metadata_only';
      downgraded.tokens = estimateTokens(`${downgraded.skill_id}@${downgraded.version}`);
      exclusions.push({
        item: `skill:${downgraded.skill_id}:body`,
        layer: 'skills',
        reason: `Бюджет токенов: навык переведён в metadata_only.`,
      });
    } else {
      const removed = skillRefs.pop()!;
      exclusions.push({
        item: `skill:${removed.skill_id}`,
        layer: 'skills',
        reason: `Превышен бюджет токенов (${accounting.total} > ${usableBudget}): навык исключён из пакета.`,
      });
    }
    accounting = calcTotalTokens();
  }

  const incompleteReasons: string[] = [];
  if (accounting.total > usableBudget) {
    incompleteReasons.push(
      `Обязательные слои (${accounting.total} токенов) превышают доступный лимит (${usableBudget} при total_limit=${totalLimit}, reserved=${reserved}).`,
    );
  }

  const cleanEvidence: ContextPackageEvidenceRef[] = evidenceRefs.map(({ _required: _ignored, ...rest }) => rest);
  const incomplete = incompleteReasons.length > 0;

  const packageCore: Omit<TaskContextPackage, 'context_hash'> = {
    schema_version: 1,
    context_package_id: `ctxpkg-${Date.now().toString(36)}-${computeCanonicalHash(input.taskId + createdAt).slice(0, 8)}`,
    parent_package_id: input.parentPackageId ?? null,
    version: input.version ?? 1,
    created_at: createdAt,
    execution_attempt_id: input.executionAttemptId,
    task_id: input.taskId,
    phase_id: input.phaseId ?? null,
    intent_ref: input.intentRef ?? null,
    playbook_ref: input.playbookRef ?? null,
    snapshot_id: input.snapshotId ?? null,
    objective: objectiveClean,
    acceptance_criteria: criteriaClean,
    project_scope: {
      project_id: input.projectId ?? null,
      root_label: input.rootLabel || (input.projectId ? input.projectId : 'context-only'),
      ...(input.allowedTools ? { allowed_tools: [...input.allowedTools] } : {}),
    },
    constraints: constraintsClean,
    instruction_refs: instructionRefs,
    skill_refs: skillRefs,
    specialization_ref: input.specializationRef ?? null,
    role_ref: input.roleRef,
    mode,
    tool_capability_refs: toolCapabilityRefs,
    evidence_refs: cleanEvidence,
    artifact_refs: artifactRefs,
    delegation_refs: [...(input.delegationRefs ?? [])],
    token_budget: {
      total_limit: totalLimit,
      reserved,
      used: accounting.total,
      remaining: Math.max(0, usableBudget - accounting.total),
      by_layer: accounting.by_layer,
    },
    incomplete,
    ...(incompleteReasons.length > 0 ? { incomplete_reasons: incompleteReasons } : {}),
    exclusions,
    conflicts,
    secret_redacted_count: secretRedactedCount,
  };

  const contextHash = computeCanonicalHash(packageCore);
  const fullPackage: TaskContextPackage = {
    ...packageCore,
    context_hash: contextHash,
  };

  const validation = validateTaskContextPackage(fullPackage, input.rootDir);
  return { package: fullPackage, validation };
}

export function buildWorkerContextSubset(input: {
  parentPackage: TaskContextPackage;
  workerTaskId: string;
  workerRoleRef: string;
  workerSpecializationRef?: string | null;
  workerObjective: string;
  workerAcceptanceCriteria?: string[];
  workerAllowedCapabilities: string[];
  workerMode?: string;
  workerReadOnly?: boolean;
  focusFiles?: string[];
  workerEvidence?: Array<{ source: string; path: string; range?: string; excerpt?: string }>;
  tokenLimit?: number;
  rootDir?: string;
}): {
  package: TaskContextPackage;
  validation: { ok: boolean; errors: string[] };
} {
  const focusSet = input.focusFiles && input.focusFiles.length > 0 ? new Set(input.focusFiles) : null;
  const evidenceByPath = new Map<string, { source: string; path: string; range?: string; excerpt?: string; required: boolean }>();
  for (const evidence of input.parentPackage.evidence_refs) {
    if (focusSet && !focusSet.has(evidence.path)) continue;
    evidenceByPath.set(evidence.path, {
      source: evidence.source,
      path: evidence.path,
      ...(evidence.range ? { range: evidence.range } : {}),
      ...(evidence.excerpt !== undefined ? { excerpt: evidence.excerpt } : {}),
      required: false,
    });
  }
  for (const evidence of input.workerEvidence ?? []) {
    if (focusSet && !focusSet.has(evidence.path)) continue;
    const existing = evidenceByPath.get(evidence.path);
    if (!existing || (evidence.excerpt?.length ?? 0) > (existing.excerpt?.length ?? 0)) {
      evidenceByPath.set(evidence.path, {
        source: evidence.source,
        path: evidence.path,
        ...(evidence.range ? { range: evidence.range } : {}),
        ...(evidence.excerpt !== undefined ? { excerpt: evidence.excerpt } : {}),
        required: false,
      });
    }
  }
  const filteredEvidence = [...evidenceByPath.values()];

  const parentAllowedCapSet = new Set(
    input.parentPackage.tool_capability_refs.filter((c) => c.allowed).map((c) => c.capability),
  );
  const narrowedCapabilities = input.workerAllowedCapabilities.filter((cap) => parentAllowedCapSet.has(cap));

  // Re-run the existing Skill Registry against the isolated task and canonical worker role ID.
  // The parent Manager package is not the source of the worker's skill candidates.
  const compatibleSkillIds = matchSkillsForTask({
    objective: input.workerObjective,
    roleId: input.workerRoleRef,
    allowedTools: input.parentPackage.project_scope.allowed_tools,
    maxSkills: 6,
    rootDir: input.rootDir,
  }).selected.map((matched) => matched.entry.skill_id);

  const subset = buildTaskContextPackage({
    executionAttemptId: input.parentPackage.execution_attempt_id,
    taskId: input.workerTaskId,
    phaseId: input.parentPackage.phase_id,
    parentPackageId: input.parentPackage.context_package_id,
    version: 1,
    intentRef: input.parentPackage.intent_ref,
    playbookRef: input.parentPackage.playbook_ref,
    snapshotId: input.parentPackage.snapshot_id,
    objective: input.workerObjective,
    acceptanceCriteria: input.workerAcceptanceCriteria ?? input.parentPackage.acceptance_criteria,
    projectId: input.parentPackage.project_scope.project_id,
    rootLabel: input.parentPackage.project_scope.root_label,
    allowedTools: input.parentPackage.project_scope.allowed_tools,
    readOnly: input.workerReadOnly,
    mode: input.workerMode ?? (input.workerReadOnly ? 'mode.read' : input.parentPackage.mode),
    roleRef: input.workerRoleRef,
    specializationRef: input.workerSpecializationRef ?? null,
    allowedCapabilities: narrowedCapabilities,
    requestedSkillIds: compatibleSkillIds,
    constraints: input.parentPackage.constraints,
    evidence: filteredEvidence,
    tokenLimit: Math.min(input.parentPackage.token_budget.total_limit, input.tokenLimit ?? 8000),
    rootDir: input.rootDir,
  });

  // Record excluded items stripped due to subagent isolation
  const subsetFileSet = new Set(subset.package.evidence_refs.map((e) => e.path));
  for (const parentEv of input.parentPackage.evidence_refs) {
    if (!subsetFileSet.has(parentEv.path)) {
      subset.package.exclusions.push({
        item: `evidence:${parentEv.path}`,
        layer: 'delegation_isolation',
        reason: 'Файл не входит в focusFiles делегированной подзадачи.',
      });
    }
  }
  const subsetSkillSet = new Set(subset.package.skill_refs.map((s) => s.skill_id));
  for (const parentSkill of input.parentPackage.skill_refs) {
    if (!subsetSkillSet.has(parentSkill.skill_id)) {
      subset.package.exclusions.push({
        item: `skill:${parentSkill.skill_id}`,
        layer: 'delegation_isolation',
        reason: `Навык отфильтрован при изоляции контекста для роли "${input.workerRoleRef}".`,
      });
    }
  }
  subset.package.context_hash = computeCanonicalHash({
    ...subset.package,
    context_hash: undefined,
  });

  return {
    package: subset.package,
    validation: validateTaskContextPackage(subset.package, input.rootDir),
  };
}

export function createContextPackageRevision(
  previous: TaskContextPackage,
  patch: {
    objective?: string;
    addedEvidence?: Array<{ source: string; path: string; range?: string; excerpt?: string }>;
    addedConstraints?: string[];
    tokenLimit?: number;
    rootDir?: string;
  },
): {
  package: TaskContextPackage;
  validation: { ok: boolean; errors: string[] };
  diff: {
    previousPackageId: string;
    previousVersion: number;
    nextVersion: number;
    addedEvidencePaths: string[];
    addedConstraints: string[];
  };
} {
  const mergedEvidence = [
    ...previous.evidence_refs.map((ev) => ({
      source: ev.source,
      path: ev.path,
      range: ev.range,
      excerpt: ev.excerpt,
    })),
    ...(patch.addedEvidence ?? []),
  ];

  const mergedConstraints = [
    ...previous.constraints,
    ...(patch.addedConstraints ?? []),
  ];

  const rebuilt = buildTaskContextPackage({
    executionAttemptId: previous.execution_attempt_id,
    taskId: previous.task_id,
    phaseId: previous.phase_id,
    parentPackageId: previous.context_package_id,
    version: previous.version + 1,
    intentRef: previous.intent_ref,
    playbookRef: previous.playbook_ref,
    snapshotId: previous.snapshot_id,
    objective: patch.objective ?? previous.objective,
    acceptanceCriteria: previous.acceptance_criteria,
    projectId: previous.project_scope.project_id,
    rootLabel: previous.project_scope.root_label,
    allowedTools: previous.project_scope.allowed_tools,
    mode: previous.mode,
    roleRef: previous.role_ref,
    specializationRef: previous.specialization_ref,
    allowedCapabilities: previous.tool_capability_refs.filter((c) => c.allowed).map((c) => c.capability),
    requestedSkillIds: previous.skill_refs.map((s) => s.skill_id),
    constraints: mergedConstraints,
    evidence: mergedEvidence,
    tokenLimit: patch.tokenLimit ?? previous.token_budget.total_limit,
    reservedTokens: previous.token_budget.reserved,
    rootDir: patch.rootDir,
  });

  return {
    package: rebuilt.package,
    validation: rebuilt.validation,
    diff: {
      previousPackageId: previous.context_package_id,
      previousVersion: previous.version,
      nextVersion: rebuilt.package.version,
      addedEvidencePaths: (patch.addedEvidence ?? []).map((e) => e.path),
      addedConstraints: patch.addedConstraints ?? [],
    },
  };
}
