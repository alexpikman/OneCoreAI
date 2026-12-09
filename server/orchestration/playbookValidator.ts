import fs from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import {
  getEffectiveRoleContracts,
  intersectCapabilities,
  type RoleCapabilityContract,
} from './roleContracts';
import { formatSchemaRefKey, hasPayloadSchemaRef } from './playbookSchemaRegistry';
import { readCurrentSystemConfig } from '../settingsManager';

export type PlaybookTerminalState =
  | 'completed'
  | 'failed'
  | 'blocked'
  | 'cancelled'
  | 'escalated';

export type PlaybookActivityType = 'analysis' | 'execution' | 'verification';
export type PlaybookSelectionMode = 'fixed' | 'agent_choice' | 'system_choice';

export type PlaybookExpressionOperand =
  | { path: string }
  | { value: unknown };

export type PlaybookComparisonOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte';

export type PlaybookExpression =
  | { op: PlaybookComparisonOp; left: PlaybookExpressionOperand; right: PlaybookExpressionOperand }
  | { op: 'and' | 'or'; args: PlaybookExpression[] }
  | { op: 'not'; arg: PlaybookExpression }
  | { op: 'in'; value: PlaybookExpressionOperand; set: PlaybookExpressionOperand }
  | { op: 'exists'; path: string };

export interface PlaybookVersionedRef {
  id: string;
  version: string;
}

export interface PlaybookInputSpec {
  id: string;
  type: string;
  required: boolean;
  description: string;
  schema_ref: PlaybookVersionedRef;
  default_value?: unknown;
}

export interface PlaybookContextRequirement {
  source: 'artifacts' | 'context' | 'budgets';
  path: string;
  required: boolean;
  description: string;
  on_missing: 'block' | 'escalate' | 'continue';
}

export interface PlaybookTransition {
  when: 'always' | PlaybookExpression;
  target: string;
}

export interface PlaybookFailureTransition {
  target: string;
  reason?: string;
}

export interface PlaybookOutputSpec {
  id: string;
  schema_ref: PlaybookVersionedRef;
  required: boolean;
  description: string;
}

export interface PlaybookBudgetSpec {
  max_phases: number;
  max_tool_calls: number;
  max_tokens: number;
  max_duration_ms: number;
  max_retries: number;
}

export interface PlaybookFanOutBranch {
  id: string;
  name: string;
  objective?: string;
  phase_id?: string;
  role?: string;
  activity_type?: PlaybookActivityType;
  read_only?: boolean;
  input?: Record<string, unknown>;
}

export interface PlaybookFanOutSpec {
  branches?: PlaybookFanOutBranch[];
  source_path?: string;
  branch_role?: string;
  branch_activity_type?: PlaybookActivityType;
  max_concurrency: number;
  max_branches: number;
  allow_nested?: false;
  failure_policy?: 'fail_fast' | 'collect_all';
  merge_key?: string;
}

export interface PlaybookPhase {
  id: string;
  name: string;
  activity_type: PlaybookActivityType;
  required_competencies: string[];
  selection: PlaybookSelectionMode;
  fixed_specialization?: string;
  allowed_specializations?: string[];
  role: string;
  mode: string;
  skills: string[];
  required_tools: string[];
  required_capabilities: string[];
  read_only: boolean;
  entry_condition?: PlaybookExpression;
  exit_condition?: PlaybookExpression;
  next?: string;
  transitions?: PlaybookTransition[];
  on_failure?: PlaybookFailureTransition;
  expected_outputs: PlaybookOutputSpec[];
  budgets_override?: PlaybookBudgetSpec;
  retry_limit?: number;
  fan_out?: PlaybookFanOutSpec;
}

export interface PlaybookDecisionOption {
  id: string;
  description: string;
}

export interface PlaybookWaitPolicy {
  timeout_ms: number;
  on_timeout: 'blocked' | 'failed' | 'escalated';
  on_cancel: 'cancelled';
  on_revoked: 'blocked' | 'escalated';
}

export interface PlaybookDecisionPoint {
  id: string;
  phase_id: string;
  description: string;
  options: PlaybookDecisionOption[];
  default_option_id?: string;
  awaits_external_input: boolean;
  wait_policy?: PlaybookWaitPolicy;
}

export interface PlaybookEscalationPolicy {
  enabled: boolean;
  triggers: string[];
  target: string;
  channel: string;
  timeout_ms: number;
  on_no_response: 'blocked' | 'failed' | 'cancelled';
  resume_options: Array<'resume' | 'restart' | 'terminate'>;
}

export interface PlaybookObservabilitySpec {
  level: 'minimal' | 'standard' | 'verbose';
  events: string[];
  include_artifact_refs: boolean;
  include_expression_results: boolean;
  retention_days: number;
}

export interface PlaybookDefinition {
  schema_version: 1;
  id: string;
  version: string;
  name: string;
  description: string;
  status: 'draft' | 'review' | 'approved' | 'deprecated';
  intent: PlaybookVersionedRef;
  entry_phase_id: string;
  inputs: PlaybookInputSpec[];
  context_requirements: PlaybookContextRequirement[];
  phases: PlaybookPhase[];
  decision_points: PlaybookDecisionPoint[];
  escalation: PlaybookEscalationPolicy;
  observability: PlaybookObservabilitySpec;
  budgets: PlaybookBudgetSpec;
  metadata?: {
    author?: string;
    tags?: string[];
    compatibility?: string[];
  };
}

export interface RoleAdmissionProfile {
  roleKey: string;
  competencies: string[];
  skills: string[];
  specializations: string[];
}

export interface PhaseAdmissionResult {
  phaseId: string;
  roleId: string;
  admitted: boolean;
  contract: RoleCapabilityContract | null;
  effectiveCapabilities: string[];
  reasons: string[];
}

export interface PlaybookValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  playbook?: PlaybookDefinition;
  graphSummary: {
    phaseCount: number;
    reachablePhaseIds: string[];
    unreachablePhaseIds: string[];
    hasCycles: boolean;
    terminalTargetsUsed: PlaybookTerminalState[];
  };
  admissionByPhase: PhaseAdmissionResult[];
}

export const PLAYBOOK_TERMINAL_STATES = new Set<PlaybookTerminalState>([
  'completed',
  'failed',
  'blocked',
  'cancelled',
  'escalated',
]);

export const MAX_FAN_OUT_CONCURRENCY = 8;
export const MAX_FAN_OUT_BRANCHES = 16;
export const MAX_FAN_OUT_DEPTH = 1;

const FORBIDDEN_PHASE_IDS = new Set<string>([
  ...PLAYBOOK_TERMINAL_STATES,
  'done',
]);

const VALID_EXPR_OPERATORS = new Set([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'and',
  'or',
  'not',
  'in',
  'exists',
]);

const VALID_PATH_RE = /^(artifacts|context|budgets)\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

export const DEFAULT_ROLE_ADMISSION_PROFILES: Record<string, RoleAdmissionProfile> = {
  coordinator: {
    roleKey: 'coordinator',
    competencies: ['coordination', 'routing', 'analysis'],
    skills: ['skill.reasoning', 'skill.coordination'],
    specializations: ['specialist.coordination', 'specialist.analysis'],
  },
  manager: {
    roleKey: 'manager',
    competencies: ['acceptance', 'coordination', 'verification', 'analysis'],
    skills: ['skill.reasoning', 'skill.reconciliation'],
    specializations: ['specialist.management', 'specialist.verification'],
  },
  dispatcher: {
    roleKey: 'dispatcher',
    competencies: ['decomposition', 'planning', 'analysis'],
    skills: ['skill.reasoning', 'skill.planning'],
    specializations: ['specialist.dispatch', 'specialist.planning'],
  },
  researcher: {
    roleKey: 'researcher',
    competencies: ['context_discovery', 'analysis', 'code_inspection'],
    skills: ['skill.project_inspection', 'skill.reasoning'],
    specializations: ['specialist.research', 'specialist.context'],
  },
  analyst: {
    roleKey: 'analyst',
    competencies: ['analysis', 'code_analysis', 'architecture_analysis', 'architecture_review', 'synthesis'],
    skills: ['skill.reasoning', 'skill.analysis', 'skill.code_analysis'],
    specializations: ['specialist.analysis', 'specialist.review'],
  },
  architect: {
    roleKey: 'architect',
    competencies: ['architecture', 'analysis', 'design'],
    skills: ['skill.reasoning', 'skill.architecture'],
    specializations: ['specialist.architecture', 'specialist.analysis'],
  },
  developer: {
    roleKey: 'developer',
    competencies: ['implementation', 'execution', 'refactoring', 'analysis'],
    skills: ['skill.coding', 'skill.reasoning'],
    specializations: ['specialist.development', 'specialist.execution'],
  },
  coder: {
    roleKey: 'coder',
    competencies: ['implementation', 'execution', 'analysis'],
    skills: ['skill.coding'],
    specializations: ['specialist.coding', 'specialist.execution'],
  },
  tester: {
    roleKey: 'tester',
    competencies: ['testing', 'test_execution', 'regression_testing', 'verification', 'analysis'],
    skills: ['skill.verification', 'skill.testing'],
    specializations: ['specialist.testing', 'specialist.verification'],
  },
  qa: {
    roleKey: 'qa',
    competencies: ['verification', 'qa', 'reporting', 'analysis'],
    skills: ['skill.verification', 'skill.reporting', 'skill.reasoning'],
    specializations: ['specialist.qa', 'specialist.verification'],
  },
  reviewer: {
    roleKey: 'reviewer',
    competencies: ['code_review', 'quality_assessment', 'verification', 'analysis'],
    skills: ['skill.reasoning', 'skill.verification', 'skill.reporting'],
    specializations: ['specialist.review', 'specialist.verification'],
  },
};

const compiledValidatorCache = new Map<string, ValidateFunction>();

export function getPlaybookSchemaPath(rootDir: string = process.cwd()): string {
  return path.join(rootDir, 'docs', 'intelligence-architecture', 'schemas', 'playbook.v1.schema.json');
}

export function loadPlaybookDraftSchema(rootDir: string = process.cwd()): Record<string, unknown> {
  const schemaPath = getPlaybookSchemaPath(rootDir);
  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Схема Playbook не найдена: ${schemaPath}`);
  }
  return JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>;
}

function getCompiledPlaybookValidator(rootDir: string): ValidateFunction {
  const schemaPath = getPlaybookSchemaPath(rootDir);
  const cached = compiledValidatorCache.get(schemaPath);
  if (cached) return cached;

  const schema = loadPlaybookDraftSchema(rootDir);
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  compiledValidatorCache.set(schemaPath, validate);
  return validate;
}

export function isPlaybookTerminalState(value: string): value is PlaybookTerminalState {
  return PLAYBOOK_TERMINAL_STATES.has(value as PlaybookTerminalState);
}

export function resolveStrictRoleContract(roleInput: string): RoleCapabilityContract | null {
  const normalized = roleInput.trim().toLowerCase().replace(/^role[.-]/, '');
  if (!normalized) return null;
  const effectiveContracts = getEffectiveRoleContracts();
  return effectiveContracts[normalized] ?? null;
}

function normalizeToolToCapability(toolOrCapability: string): string {
  switch (toolOrCapability) {
    case 'list_project_files':
      return 'list_files';
    case 'read_project_file':
      return 'read_file';
    case 'search_project_code':
      return 'search_code';
    case 'write_file':
      return 'write_file_proposal';
    case 'run_command':
      return 'run_command_proposal';
    default:
      return toolOrCapability;
  }
}

export function checkPhaseRoleAdmission(
  phase: PlaybookPhase,
  options?: {
    projectAllowedTools?: string[];
    roleProfiles?: Record<string, RoleAdmissionProfile>;
  },
): PhaseAdmissionResult {
  const reasons: string[] = [];
  const contract = resolveStrictRoleContract(phase.role);
  if (!contract) {
    return {
      phaseId: phase.id,
      roleId: phase.role,
      admitted: false,
      contract: null,
      effectiveCapabilities: [],
      reasons: [`Роль "${phase.role}" не найдена в ROLE_CONTRACTS.`],
    };
  }

  // Rule: read_only compatibility against ROLE_CONTRACTS.readOnly
  if (phase.read_only && !contract.readOnly) {
    reasons.push(
      `Фаза "${phase.id}" требует read_only=true, но роль "${contract.roleKey}" имеет readOnly=false.`,
    );
  } else if (!phase.read_only && contract.readOnly) {
    reasons.push(
      `Фаза "${phase.id}" допускает побочные эффекты (read_only=false), но роль "${contract.roleKey}" является readOnly=true.`,
    );
  }

  // Rule: capabilities & tools checked strictly via ROLE_CONTRACTS.allowedCapabilities (+ project tools if scoped)
  const effectiveCapabilities = Array.isArray(options?.projectAllowedTools)
    ? intersectCapabilities(options.projectAllowedTools, contract)
    : [...contract.allowedCapabilities];
  const capabilitySet = new Set(effectiveCapabilities);
  const roleCapSet = new Set(contract.allowedCapabilities);

  for (const cap of phase.required_capabilities) {
    const normalized = normalizeToolToCapability(cap);
    if (!roleCapSet.has(normalized)) {
      reasons.push(
        `Роль "${contract.roleKey}" не обладает обязательным capability "${cap}" в ROLE_CONTRACTS.`,
      );
    } else if (!capabilitySet.has(normalized)) {
      reasons.push(
        `Capability "${cap}" отключён политикой разрешений проекта для роли "${contract.roleKey}".`,
      );
    }
  }

  for (const tool of phase.required_tools) {
    const normalized = normalizeToolToCapability(tool);
    if (!roleCapSet.has(normalized)) {
      reasons.push(
        `Роль "${contract.roleKey}" не поддерживает обязательный инструмент "${tool}" в ROLE_CONTRACTS.`,
      );
    } else if (!capabilitySet.has(normalized)) {
      reasons.push(
        `Инструмент "${tool}" отключён в разрешениях активного проекта.`,
      );
    }
  }

  // Rule: competencies, skills, and specialization matching (hasAll)
  const profileMap = options?.roleProfiles ?? DEFAULT_ROLE_ADMISSION_PROFILES;
  const profile = profileMap[contract.roleKey];
  if (!profile) {
    reasons.push(`Для роли "${contract.roleKey}" не зарегистрирован профиль компетенций.`);
  } else {
    const competencySet = new Set(profile.competencies);
    for (const competency of phase.required_competencies) {
      if (!competencySet.has(competency)) {
        reasons.push(
          `Роль "${contract.roleKey}" не покрывает обязательную компетенцию "${competency}".`,
        );
      }
    }

    const skillSet = new Set(profile.skills);
    for (const skill of phase.skills) {
      if (!skillSet.has(skill)) {
        reasons.push(`Роль "${contract.roleKey}" не содержит обязательный skill "${skill}".`);
      }
    }

    const specSet = new Set(profile.specializations);
    if (phase.selection === 'fixed' && phase.fixed_specialization) {
      if (!specSet.has(phase.fixed_specialization)) {
        reasons.push(
          `Роль "${contract.roleKey}" не соответствует fixed_specialization "${phase.fixed_specialization}".`,
        );
      }
    }
    if (
      (phase.selection === 'system_choice' || phase.selection === 'agent_choice') &&
      Array.isArray(phase.allowed_specializations) &&
      phase.allowed_specializations.length > 0
    ) {
      const hasAnyAllowedSpec = phase.allowed_specializations.some((spec) => specSet.has(spec));
      if (!hasAnyAllowedSpec) {
        reasons.push(
          `Роль "${contract.roleKey}" не входит в allowed_specializations (${phase.allowed_specializations.join(', ')}).`,
        );
      }
    }
  }

  return {
    phaseId: phase.id,
    roleId: contract.roleKey,
    admitted: reasons.length === 0,
    contract,
    effectiveCapabilities,
    reasons,
  };
}

function validateExpressionNode(
  expr: unknown,
  label: string,
  errors: string[],
  depth = 0,
): void {
  if (depth > 25) {
    errors.push(`${label}: превышена максимальная глубина вложенности Expression (25).`);
    return;
  }
  if (!expr || typeof expr !== 'object' || Array.isArray(expr)) {
    errors.push(`${label}: выражение должно быть объектом.`);
    return;
  }
  const obj = expr as Record<string, unknown>;
  const op = obj.op;
  if (typeof op !== 'string' || !VALID_EXPR_OPERATORS.has(op)) {
    errors.push(`${label}: недопустимый оператор "${String(op)}".`);
    return;
  }

  const validateOperand = (operand: unknown, opLabel: string) => {
    if (!operand || typeof operand !== 'object' || Array.isArray(operand)) {
      errors.push(`${opLabel}: операнд должен быть объектом { path } или { value }.`);
      return;
    }
    const keys = Object.keys(operand as Record<string, unknown>);
    const rec = operand as Record<string, unknown>;
    if (keys.length !== 1 || (!Object.hasOwn(rec, 'path') && !Object.hasOwn(rec, 'value'))) {
      errors.push(`${opLabel}: операнд должен содержать ровно одно поле path или value.`);
      return;
    }
    if (Object.hasOwn(rec, 'path')) {
      if (typeof rec.path !== 'string' || !VALID_PATH_RE.test(rec.path)) {
        errors.push(`${opLabel}: недопустимый путь "${String(rec.path)}" (разрешены только artifacts.*, context.*, budgets.*).`);
      }
    }
  };

  if (op === 'eq' || op === 'neq' || op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    validateOperand(obj.left, `${label}.left`);
    validateOperand(obj.right, `${label}.right`);
    return;
  }
  if (op === 'and' || op === 'or') {
    if (!Array.isArray(obj.args) || obj.args.length < 2) {
      errors.push(`${label}.args: требуется массив минимум из 2 выражений.`);
      return;
    }
    obj.args.forEach((child, idx) => validateExpressionNode(child, `${label}.args[${idx}]`, errors, depth + 1));
    return;
  }
  if (op === 'not') {
    validateExpressionNode(obj.arg, `${label}.arg`, errors, depth + 1);
    return;
  }
  if (op === 'in') {
    validateOperand(obj.value, `${label}.value`);
    validateOperand(obj.set, `${label}.set`);
    return;
  }
  if (op === 'exists') {
    if (typeof obj.path !== 'string' || !VALID_PATH_RE.test(obj.path)) {
      errors.push(`${label}.path: недопустимый путь "${String(obj.path)}".`);
    }
  }
}

export function validatePlaybook(
  candidate: unknown,
  options?: {
    rootDir?: string;
    projectAllowedTools?: string[];
    roleProfiles?: Record<string, RoleAdmissionProfile>;
    strictAdmission?: boolean;
    payloadSchemas?: Record<string, Record<string, unknown>>;
    strictSchemaRef?: boolean;
  },
): PlaybookValidationResult {
  const rootDir = options?.rootDir ?? process.cwd();
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return {
      ok: false,
      errors: ['Playbook должен быть JSON-объектом.'],
      warnings: [],
      graphSummary: {
        phaseCount: 0,
        reachablePhaseIds: [],
        unreachablePhaseIds: [],
        hasCycles: false,
        terminalTargetsUsed: [],
      },
      admissionByPhase: [],
    };
  }

  let schemaValidator: ValidateFunction;
  try {
    schemaValidator = getCompiledPlaybookValidator(rootDir);
  } catch (err) {
    return {
      ok: false,
      errors: [err instanceof Error ? err.message : 'Не удалось загрузить JSON Schema Playbook.'],
      warnings: [],
      graphSummary: {
        phaseCount: 0,
        reachablePhaseIds: [],
        unreachablePhaseIds: [],
        hasCycles: false,
        terminalTargetsUsed: [],
      },
      admissionByPhase: [],
    };
  }

  const schemaOk = schemaValidator(candidate);
  if (!schemaOk && Array.isArray(schemaValidator.errors)) {
    for (const err of schemaValidator.errors.slice(0, 25)) {
      const loc = err.instancePath || '$';
      errors.push(`Schema ${loc}: ${err.message ?? 'несоответствие схеме'}`);
    }
  }

  const pb = candidate as PlaybookDefinition;
  const phases = Array.isArray(pb.phases) ? pb.phases : [];
  const phaseMap = new Map<string, PlaybookPhase>();

  // 1. Unique phase IDs & forbidden terminal names
  for (const phase of phases) {
    if (!phase || typeof phase.id !== 'string') continue;
    if (FORBIDDEN_PHASE_IDS.has(phase.id)) {
      errors.push(`ID фазы "${phase.id}" зарезервирован для TerminalState и запрещён.`);
    }
    if (phaseMap.has(phase.id)) {
      errors.push(`Дублирующийся ID фазы "${phase.id}".`);
    } else {
      phaseMap.set(phase.id, phase);
    }
  }

  // 2. Unique input IDs & schema_ref registry verification
  const inputIds = new Set<string>();
  for (const inp of Array.isArray(pb.inputs) ? pb.inputs : []) {
    if (!inp || typeof inp.id !== 'string') continue;
    if (inputIds.has(inp.id)) {
      errors.push(`Дублирующийся ID входа "${inp.id}".`);
    }
    inputIds.add(inp.id);
    if (
      inp.schema_ref &&
      typeof inp.schema_ref.id === 'string' &&
      typeof inp.schema_ref.version === 'string' &&
      !hasPayloadSchemaRef(inp.schema_ref, {
        rootDir,
        customSchemas: options?.payloadSchemas,
      })
    ) {
      const schemaMsg = `Вход "${inp.id}": schema_ref "${formatSchemaRefKey(inp.schema_ref)}" не зарегистрирован в реестре схем Playbook.`;
      if (options?.strictSchemaRef) {
        errors.push(schemaMsg);
      } else {
        warnings.push(schemaMsg);
      }
    }
  }

  // 3. Entry phase must exist
  if (!pb.entry_phase_id || !phaseMap.has(pb.entry_phase_id)) {
    errors.push(`entry_phase_id "${String(pb.entry_phase_id)}" не ссылается на существующую фазу.`);
  }

  // 4. Validate each phase contracts, expressions, targets, and budgets_override
  const isValidTarget = (target: unknown): target is string =>
    typeof target === 'string' &&
    target !== 'done' &&
    (isPlaybookTerminalState(target) || phaseMap.has(target));

  const terminalTargetsUsed = new Set<PlaybookTerminalState>();
  const outgoingEdges = new Map<string, string[]>();
  const admissionByPhase: PhaseAdmissionResult[] = [];

  for (const phase of phases) {
    if (!phase || typeof phase.id !== 'string') continue;
    const phaseTargets: string[] = [];

    if (!Array.isArray(phase.required_competencies) || phase.required_competencies.length === 0) {
      errors.push(`Фаза "${phase.id}": required_competencies не может быть пустым.`);
    }

    if (phase.budgets_override && pb.budgets) {
      const fields: Array<keyof PlaybookBudgetSpec> = [
        'max_phases',
        'max_tool_calls',
        'max_tokens',
        'max_duration_ms',
        'max_retries',
      ];
      for (const field of fields) {
        if (phase.budgets_override[field] > pb.budgets[field]) {
          errors.push(
            `Фаза "${phase.id}": budgets_override.${field} (${phase.budgets_override[field]}) не может ослаблять общий бюджет Playbook (${pb.budgets[field]}).`,
          );
        }
      }
    }

    if (phase.entry_condition !== undefined) {
      validateExpressionNode(phase.entry_condition, `phase.${phase.id}.entry_condition`, errors);
    }
    if (phase.exit_condition !== undefined) {
      validateExpressionNode(phase.exit_condition, `phase.${phase.id}.exit_condition`, errors);
    }

    const hasNext = Object.hasOwn(phase, 'next') && phase.next !== undefined;
    const hasTransitions = Object.hasOwn(phase, 'transitions') && phase.transitions !== undefined;
    if (hasNext === hasTransitions) {
      errors.push(`Фаза "${phase.id}" должна задавать ровно одно из полей next или transitions.`);
    }

    if (hasNext) {
      if (!isValidTarget(phase.next)) {
        errors.push(`Фаза "${phase.id}": next "${String(phase.next)}" не является существующей фазой или TerminalState.`);
      } else if (isPlaybookTerminalState(phase.next)) {
        terminalTargetsUsed.add(phase.next);
      } else {
        phaseTargets.push(phase.next);
      }
    }

    if (hasTransitions) {
      const transitions = Array.isArray(phase.transitions) ? phase.transitions : [];
      if (transitions.length === 0) {
        errors.push(`Фаза "${phase.id}": массив transitions не может быть пустым.`);
      }
      let alwaysCount = 0;
      const seenBranches = new Set<string>();

      transitions.forEach((tr, idx) => {
        if (!tr || typeof tr !== 'object') return;
        if (!isValidTarget(tr.target)) {
          errors.push(
            `Фаза "${phase.id}": transitions[${idx}].target "${String(tr.target)}" не является существующей фазой или TerminalState.`,
          );
        } else if (isPlaybookTerminalState(tr.target)) {
          terminalTargetsUsed.add(tr.target);
        } else {
          phaseTargets.push(tr.target);
        }

        if (tr.when === 'always') {
          alwaysCount += 1;
          if (idx !== transitions.length - 1) {
            errors.push(`Фаза "${phase.id}": transition с when="always" может быть только последним.`);
          }
        } else {
          validateExpressionNode(tr.when, `phase.${phase.id}.transitions[${idx}].when`, errors);
        }

        const branchKey = `${JSON.stringify(tr.when)}->${String(tr.target)}`;
        if (seenBranches.has(branchKey)) {
          errors.push(`Фаза "${phase.id}": обнаружен дубликат перехода ${branchKey}.`);
        }
        seenBranches.add(branchKey);
      });

      if (alwaysCount > 1) {
        errors.push(`Фаза "${phase.id}": разрешён не более чем один переход with when="always".`);
      }
      if (alwaysCount === 0 && !phase.on_failure) {
        errors.push(
          `Фаза "${phase.id}": transitions без финального when="always" требуют явного on_failure (неявные переходы запрещены).`,
        );
      }
    }

    if (phase.on_failure) {
      if (!isValidTarget(phase.on_failure.target)) {
        errors.push(
          `Фаза "${phase.id}": on_failure.target "${String(phase.on_failure.target)}" не является существующей фазой или TerminalState.`,
        );
      } else if (isPlaybookTerminalState(phase.on_failure.target)) {
        terminalTargetsUsed.add(phase.on_failure.target);
      } else {
        phaseTargets.push(phase.on_failure.target);
      }
    }

    if (phase.fan_out) {
      const fanOut = phase.fan_out;
      const sysCfg = readCurrentSystemConfig();
      const maxFanOutConcurrency = sysCfg.unlimited.playbookMaxFanOutConcurrency
        ? Number.POSITIVE_INFINITY
        : sysCfg.playbookMaxFanOutConcurrency;
      const maxFanOutBranches = sysCfg.unlimited.playbookMaxFanOutBranches
        ? Number.POSITIVE_INFINITY
        : sysCfg.playbookMaxFanOutBranches;
      if (fanOut.allow_nested !== undefined && fanOut.allow_nested !== false) {
        errors.push(
          `Фаза "${phase.id}": вложенный fan_out запрещён (allow_nested должен быть false, max depth=${MAX_FAN_OUT_DEPTH}).`,
        );
      }
      if (
        !Number.isInteger(fanOut.max_concurrency) ||
        fanOut.max_concurrency < 1 ||
        (Number.isFinite(maxFanOutConcurrency) && fanOut.max_concurrency > maxFanOutConcurrency)
      ) {
        errors.push(
          `Фаза "${phase.id}": fan_out.max_concurrency (${String(fanOut.max_concurrency)}) должен быть в диапазоне 1..${Number.isFinite(maxFanOutConcurrency) ? maxFanOutConcurrency : '∞'}.`,
        );
      }
      if (
        !Number.isInteger(fanOut.max_branches) ||
        fanOut.max_branches < 1 ||
        (Number.isFinite(maxFanOutBranches) && fanOut.max_branches > maxFanOutBranches)
      ) {
        errors.push(
          `Фаза "${phase.id}": fan_out.max_branches (${String(fanOut.max_branches)}) должен быть в диапазоне 1..${Number.isFinite(maxFanOutBranches) ? maxFanOutBranches : '∞'}.`,
        );
      }
      if (fanOut.max_concurrency > fanOut.max_branches) {
        warnings.push(
          `Фаза "${phase.id}": fan_out.max_concurrency (${fanOut.max_concurrency}) превышает max_branches (${fanOut.max_branches}); фактическая параллельность будет ограничена max_branches.`,
        );
      }
      if (fanOut.source_path !== undefined) {
        if (!VALID_PATH_RE.test(fanOut.source_path) || (!fanOut.source_path.startsWith('context.') && !fanOut.source_path.startsWith('artifacts.'))) {
          errors.push(
            `Фаза "${phase.id}": fan_out.source_path "${fanOut.source_path}" должен указывать на context.* или artifacts.*.`,
          );
        }
      }
      const declaredBranches = Array.isArray(fanOut.branches) ? fanOut.branches : [];
      if (declaredBranches.length === 0 && !fanOut.source_path) {
        errors.push(`Фаза "${phase.id}": fan_out должен задавать non-empty branches или source_path.`);
      }
      if (declaredBranches.length > fanOut.max_branches) {
        errors.push(
          `Фаза "${phase.id}": количество веток fan_out (${declaredBranches.length}) превышает max_branches (${fanOut.max_branches}).`,
        );
      }
      if (fanOut.branch_role && !resolveStrictRoleContract(fanOut.branch_role)) {
        errors.push(`Фаза "${phase.id}": fan_out.branch_role "${fanOut.branch_role}" не найден в ROLE_CONTRACTS.`);
      }

      const branchIds = new Set<string>();
      for (const branch of declaredBranches) {
        if (!branch || typeof branch !== 'object') continue;
        if (branchIds.has(branch.id)) {
          errors.push(`Фаза "${phase.id}": дублирующийся ID ветки fan_out "${branch.id}".`);
        }
        branchIds.add(branch.id);

        if (branch.input !== undefined && (typeof branch.input !== 'object' || branch.input === null || Array.isArray(branch.input))) {
          errors.push(`Фаза "${phase.id}": fan_out ветка "${branch.id}".input должна быть JSON-объектом.`);
        }
        if (phase.read_only && branch.read_only === false) {
          errors.push(
            `Фаза "${phase.id}": ветка fan_out "${branch.id}" не может ослаблять read_only=true родительской фазы.`,
          );
        }
        if (branch.phase_id) {
          const targetPhase = phaseMap.get(branch.phase_id);
          if (!targetPhase) {
            errors.push(
              `Фаза "${phase.id}": ветка fan_out "${branch.id}" ссылается на несуществующую фазу "${branch.phase_id}".`,
            );
          } else {
            if (targetPhase.fan_out) {
              errors.push(
                `Фаза "${phase.id}": вложенный fan_out запрещён — целевая фаза "${branch.phase_id}" ветки "${branch.id}" уже содержит fan_out.`,
              );
            }
            phaseTargets.push(branch.phase_id);
          }
        }

        const effectiveRole = branch.role ?? fanOut.branch_role ?? phase.role;
        const effectiveActivity = branch.activity_type ?? fanOut.branch_activity_type ?? phase.activity_type;
        const effectiveReadOnly = branch.read_only ?? phase.read_only;
        if (
          effectiveRole !== phase.role ||
          effectiveActivity !== phase.activity_type ||
          effectiveReadOnly !== phase.read_only
        ) {
          const branchAdmission = checkPhaseRoleAdmission(
            {
              ...phase,
              id: `${phase.id}:${branch.id}`,
              role: effectiveRole,
              activity_type: effectiveActivity,
              read_only: effectiveReadOnly,
            },
            {
              projectAllowedTools: options?.projectAllowedTools,
              roleProfiles: options?.roleProfiles,
            },
          );
          if (!branchAdmission.admitted) {
            if (options?.strictAdmission) {
              errors.push(...branchAdmission.reasons);
            } else {
              warnings.push(...branchAdmission.reasons);
            }
          }
        }
      }
    }

    for (const outSpec of Array.isArray(phase.expected_outputs) ? phase.expected_outputs : []) {
      if (
        outSpec?.schema_ref &&
        typeof outSpec.schema_ref.id === 'string' &&
        typeof outSpec.schema_ref.version === 'string' &&
        !hasPayloadSchemaRef(outSpec.schema_ref, {
          rootDir,
          customSchemas: options?.payloadSchemas,
        })
      ) {
        const schemaMsg = `Фаза "${phase.id}", expected_output "${outSpec.id}": schema_ref "${formatSchemaRefKey(outSpec.schema_ref)}" не зарегистрирован в реестре схем Playbook.`;
        if (options?.strictSchemaRef) {
          errors.push(schemaMsg);
        } else {
          warnings.push(schemaMsg);
        }
      }
    }

    outgoingEdges.set(phase.id, phaseTargets);

    let admission = checkPhaseRoleAdmission(phase, {
      projectAllowedTools: options?.projectAllowedTools,
      roleProfiles: options?.roleProfiles,
    });

    if (!admission.admitted && (phase.selection === 'system_choice' || phase.selection === 'agent_choice')) {
      const candidateContracts = Object.keys(getEffectiveRoleContracts());
      for (const roleKey of candidateContracts) {
        const altAdmission = checkPhaseRoleAdmission(
          { ...phase, role: roleKey },
          {
            projectAllowedTools: options?.projectAllowedTools,
            roleProfiles: options?.roleProfiles,
          },
        );
        if (altAdmission.admitted) {
          admission = altAdmission;
          break;
        }
      }
    }

    admissionByPhase.push(admission);
    if (!admission.admitted) {
      if (options?.strictAdmission) {
        errors.push(...admission.reasons);
      } else {
        warnings.push(...admission.reasons);
      }
    }
  }

  // 5. Decision points validation
  const dpIds = new Set<string>();
  for (const dp of Array.isArray(pb.decision_points) ? pb.decision_points : []) {
    if (!dp || typeof dp !== 'object') continue;
    if (dpIds.has(dp.id)) {
      errors.push(`Дублирующийся ID точки выбора "${dp.id}".`);
    }
    dpIds.add(dp.id);

    if (!phaseMap.has(dp.phase_id)) {
      errors.push(`DecisionPoint "${dp.id}": phase_id "${dp.phase_id}" не существует.`);
    }

    const optIds = new Set<string>();
    for (const opt of Array.isArray(dp.options) ? dp.options : []) {
      if (optIds.has(opt.id)) {
        errors.push(`DecisionPoint "${dp.id}": дублирующийся ID варианта "${opt.id}".`);
      }
      optIds.add(opt.id);
    }
    if (dp.default_option_id && !optIds.has(dp.default_option_id)) {
      errors.push(
        `DecisionPoint "${dp.id}": default_option_id "${dp.default_option_id}" отсутствует в options.`,
      );
    }
    if (dp.awaits_external_input) {
      if (!dp.wait_policy || typeof dp.wait_policy.timeout_ms !== 'number' || dp.wait_policy.timeout_ms < 1) {
        errors.push(
          `DecisionPoint "${dp.id}": при awaits_external_input=true требуется wait_policy с положительным timeout_ms.`,
        );
      }
    }
  }

  // 6. Reachability check from entry_phase_id
  const reachableSet = new Set<string>();
  if (pb.entry_phase_id && phaseMap.has(pb.entry_phase_id)) {
    const queue: string[] = [pb.entry_phase_id];
    reachableSet.add(pb.entry_phase_id);
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const nextPhaseId of outgoingEdges.get(current) ?? []) {
        if (!reachableSet.has(nextPhaseId) && phaseMap.has(nextPhaseId)) {
          reachableSet.add(nextPhaseId);
          queue.push(nextPhaseId);
        }
      }
    }
  }

  const unreachablePhaseIds = phases
    .map((p) => p.id)
    .filter((id) => id && !reachableSet.has(id));
  for (const unreachableId of unreachablePhaseIds) {
    errors.push(`Фаза "${unreachableId}" недостижима из entry_phase_id "${pb.entry_phase_id}".`);
  }

  // 7. Cycle detection & explicit retry_limit / bounded check
  let hasCycles = false;
  if (pb.entry_phase_id && phaseMap.has(pb.entry_phase_id)) {
    const visitState = new Map<string, 'visiting' | 'visited'>();
    const stack: string[] = [];

    const dfs = (phaseId: string) => {
      visitState.set(phaseId, 'visiting');
      stack.push(phaseId);

      for (const nextId of outgoingEdges.get(phaseId) ?? []) {
        if (!phaseMap.has(nextId)) continue;
        const state = visitState.get(nextId);
        if (state === 'visiting') {
          hasCycles = true;
          const cycleStart = stack.indexOf(nextId);
          const cyclePhases = cycleStart >= 0 ? stack.slice(cycleStart) : [phaseId, nextId];
          const hasExplicitRetryBound = cyclePhases.some(
            (id) => typeof phaseMap.get(id)?.retry_limit === 'number',
          );
          if (!hasExplicitRetryBound) {
            errors.push(
              `Обнаружен неограниченный цикл (${cyclePhases.join(' -> ')} -> ${nextId}): укажите явный retry_limit на фазе цикла.`,
            );
          }
        } else if (!state) {
          dfs(nextId);
        }
      }

      stack.pop();
      visitState.set(phaseId, 'visited');
    };

    dfs(pb.entry_phase_id);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    playbook: errors.length === 0 ? pb : undefined,
    graphSummary: {
      phaseCount: phases.length,
      reachablePhaseIds: [...reachableSet],
      unreachablePhaseIds,
      hasCycles,
      terminalTargetsUsed: [...terminalTargetsUsed],
    },
    admissionByPhase,
  };
}

export function getBuiltinLinearAuditPlaybook(): PlaybookDefinition {
  return {
    schema_version: 1,
    id: 'playbook.project_audit_linear',
    version: '1.0.0',
    name: 'Линейный аудит проекта (v1)',
    description:
      'Минимальный линейный сценарий: 1) сбор контекста/файлов проекта, 2) аналитический разбор, 3) верификация артефактов и формирование итогового отчёта.',
    status: 'draft',
    intent: {
      id: 'intent.project_readonly_audit',
      version: '1.0.0',
    },
    entry_phase_id: 'inspect_context',
    inputs: [
      {
        id: 'objective',
        type: 'string',
        required: true,
        description: 'Цель проверки проекта.',
        schema_ref: { id: 'schema.objective', version: '1.0.0' },
        default_value: 'Провести базовую инвентаризацию и проверку проекта',
      },
    ],
    context_requirements: [
      {
        source: 'context',
        path: 'context.objective',
        required: true,
        description: 'Постановка задачи для линейного прогона.',
        on_missing: 'block',
      },
    ],
    phases: [
      {
        id: 'inspect_context',
        name: 'Сбор контекста и файлов проекта',
        activity_type: 'analysis',
        required_competencies: ['context_discovery', 'analysis'],
        selection: 'fixed',
        fixed_specialization: 'specialist.research',
        role: 'role.researcher',
        mode: 'mode.read',
        skills: ['skill.project_inspection'],
        required_tools: ['list_files', 'read_file'],
        required_capabilities: ['list_files', 'read_file'],
        read_only: true,
        next: 'analyze_findings',
        on_failure: {
          target: 'failed',
          reason: 'Не удалось собрать базовый контекст проекта.',
        },
        expected_outputs: [
          {
            id: 'context_manifest',
            schema_ref: { id: 'schema.context_manifest', version: '1.0.0' },
            required: true,
            description: 'Манифест обнаруженных и прочитанных файлов или входного контекста.',
          },
        ],
      },
      {
        id: 'analyze_findings',
        name: 'Аналитическая оценка контекста',
        activity_type: 'analysis',
        required_competencies: ['analysis', 'synthesis'],
        selection: 'fixed',
        fixed_specialization: 'specialist.analysis',
        role: 'role.analyst',
        mode: 'mode.read',
        skills: ['skill.analysis', 'skill.reasoning'],
        required_tools: ['read_file'],
        required_capabilities: ['read_file', 'read_knowledge'],
        read_only: true,
        entry_condition: {
          op: 'exists',
          path: 'artifacts.context_manifest',
        },
        next: 'verify_and_report',
        on_failure: {
          target: 'escalated',
          reason: 'Аналитический шаг завершился с ошибкой и требует эскалации.',
        },
        expected_outputs: [
          {
            id: 'analysis_summary',
            schema_ref: { id: 'schema.analysis_summary', version: '1.0.0' },
            required: true,
            description: 'Структурированное резюме анализа контекста.',
          },
        ],
      },
      {
        id: 'verify_and_report',
        name: 'Верификация и финальный отчёт',
        activity_type: 'verification',
        required_competencies: ['verification', 'reporting'],
        selection: 'fixed',
        fixed_specialization: 'specialist.qa',
        role: 'role.qa',
        mode: 'mode.verify',
        skills: ['skill.verification', 'skill.reporting'],
        required_tools: ['read_file'],
        required_capabilities: ['read_file', 'read_knowledge'],
        read_only: true,
        entry_condition: {
          op: 'exists',
          path: 'artifacts.analysis_summary',
        },
        transitions: [
          {
            when: {
              op: 'eq',
              left: { path: 'artifacts.verification_passed' },
              right: { value: true },
            },
            target: 'completed',
          },
          {
            when: 'always',
            target: 'failed',
          },
        ],
        on_failure: {
          target: 'failed',
          reason: 'Финальная проверка артефактов не пройдена.',
        },
        expected_outputs: [
          {
            id: 'final_report',
            schema_ref: { id: 'schema.final_report', version: '1.0.0' },
            required: true,
            description: 'Итоговый верифицированный отчёт по прогону Playbook.',
          },
        ],
      },
    ],
    decision_points: [],
    escalation: {
      enabled: true,
      triggers: ['phase_failure', 'admission_denied'],
      target: 'human.operator',
      channel: 'operations-log',
      timeout_ms: 60000,
      on_no_response: 'blocked',
      resume_options: ['resume', 'restart', 'terminate'],
    },
    observability: {
      level: 'standard',
      events: [
        'playbook.started',
        'phase.entered',
        'transition.evaluated',
        'phase.completed',
        'playbook.finished',
        'playbook.aborted',
      ],
      include_artifact_refs: true,
      include_expression_results: true,
      retention_days: 30,
    },
    budgets: {
      max_phases: 8,
      max_tool_calls: 20,
      max_tokens: 16000,
      max_duration_ms: 60000,
      max_retries: 2,
    },
    metadata: {
      author: 'ONE CORE AI',
      tags: ['linear', 'audit', 'readonly', 'prototype'],
      compatibility: ['playbook.v1'],
    },
  };
}

export function getBuiltinCodeAuditPlaybook(): PlaybookDefinition {
  return {
    schema_version: 1,
    id: 'playbook.code_audit',
    version: '1.0.0',
    name: 'Code Audit — read-only вертикальный аудит (v1)',
    description:
      'Утверждённый сквозной сценарий read-only аудита кода: 1) analyze (Analyst, Control Layer + статический анализ), 2) test (Tester, проверка read-only тестов), 3) review (Reviewer, проверка полноты, фильтрация ложных срабатываний и итоговый отчёт).',
    status: 'approved',
    intent: {
      id: 'intent.code_audit',
      version: '1.0.0',
    },
    entry_phase_id: 'analyze',
    inputs: [
      {
        id: 'objective',
        type: 'string',
        required: true,
        description: 'Цель read-only аудита кода.',
        schema_ref: { id: 'schema.objective', version: '1.0.0' },
        default_value: 'Провести read-only аудит кода проекта: найти подтверждённые дефекты, проверить тесты и оценить остаточные риски.',
      },
    ],
    context_requirements: [
      {
        source: 'context',
        path: 'context.objective',
        required: true,
        description: 'Постановка задачи аудита кода.',
        on_missing: 'block',
      },
    ],
    phases: [
      {
        id: 'analyze',
        name: 'Анализ кода и архитектуры (Analyst)',
        activity_type: 'analysis',
        required_competencies: ['code_analysis', 'architecture_analysis'],
        selection: 'system_choice',
        allowed_specializations: ['specialist.analysis'],
        role: 'role.analyst',
        mode: 'mode.read',
        skills: ['skill.code_analysis', 'skill.analysis'],
        required_tools: ['list_files', 'read_file'],
        required_capabilities: ['list_files', 'read_file'],
        read_only: true,
        next: 'test',
        on_failure: {
          target: 'failed',
          reason: 'Фаза анализа кода не смогла собрать подтверждённые данные.',
        },
        expected_outputs: [
          {
            id: 'analysis_report',
            schema_ref: { id: 'schema.analysis_report', version: '1.0.0' },
            required: true,
            description: 'Отчёт о найденных дефектах с severity, evidence, файлами/строками, impact и рекомендациями.',
          },
        ],
      },
      {
        id: 'test',
        name: 'Проверка read-only тестов (Tester)',
        activity_type: 'verification',
        required_competencies: ['test_execution', 'regression_testing'],
        selection: 'system_choice',
        allowed_specializations: ['specialist.testing'],
        role: 'role.tester',
        mode: 'mode.verify',
        skills: ['skill.verification', 'skill.testing'],
        required_tools: ['read_file'],
        required_capabilities: ['read_file'],
        read_only: true,
        entry_condition: {
          op: 'exists',
          path: 'artifacts.analysis_report',
        },
        next: 'review',
        on_failure: {
          target: 'escalated',
          reason: 'Фаза проверки тестов завершилась с критическим сбоем.',
        },
        expected_outputs: [
          {
            id: 'test_report',
            schema_ref: { id: 'schema.test_report', version: '1.0.0' },
            required: true,
            description: 'Отчёт о проверке/выполнении read-only тестов, exit code и ограничениях.',
          },
        ],
      },
      {
        id: 'review',
        name: 'Независимое ревью и приёмка (Reviewer)',
        activity_type: 'verification',
        required_competencies: ['code_review', 'quality_assessment'],
        selection: 'system_choice',
        allowed_specializations: ['specialist.review'],
        role: 'role.reviewer',
        mode: 'mode.verify',
        skills: ['skill.verification', 'skill.reporting'],
        required_tools: ['read_file'],
        required_capabilities: ['read_file', 'read_knowledge'],
        read_only: true,
        entry_condition: {
          op: 'and',
          args: [
            { op: 'exists', path: 'artifacts.analysis_report' },
            { op: 'exists', path: 'artifacts.test_report' },
          ],
        },
        transitions: [
          {
            when: {
              op: 'eq',
              left: { path: 'artifacts.verification_passed' },
              right: { value: true },
            },
            target: 'completed',
          },
          {
            when: 'always',
            target: 'failed',
          },
        ],
        on_failure: {
          target: 'failed',
          reason: 'Финальное ревью аудита не подтвердило полноту артефактов.',
        },
        expected_outputs: [
          {
            id: 'review_report',
            schema_ref: { id: 'schema.review_report', version: '1.0.0' },
            required: true,
            description: 'Отчёт ревьюера с проверкой полноты, фильтрацией ложных срабатываний и остаточными рисками.',
          },
          {
            id: 'final_report',
            schema_ref: { id: 'schema.final_report', version: '1.0.0' },
            required: true,
            description: 'Итоговый markdown-отчёт Code Audit.',
          },
        ],
      },
    ],
    decision_points: [],
    escalation: {
      enabled: true,
      triggers: ['phase_failure', 'admission_denied'],
      target: 'human.operator',
      channel: 'operations-log',
      timeout_ms: 60000,
      on_no_response: 'blocked',
      resume_options: ['resume', 'restart', 'terminate'],
    },
    observability: {
      level: 'standard',
      events: [
        'playbook.started',
        'phase.entered',
        'transition.evaluated',
        'phase.completed',
        'playbook.finished',
        'playbook.aborted',
      ],
      include_artifact_refs: true,
      include_expression_results: true,
      retention_days: 30,
    },
    budgets: {
      max_phases: 8,
      max_tool_calls: 30,
      max_tokens: 24000,
      max_duration_ms: 90000,
      max_retries: 2,
    },
    metadata: {
      author: 'ONE CORE AI',
      tags: ['code-audit', 'readonly', 'control-layer', 'approved'],
      compatibility: ['playbook.v1'],
    },
  };
}

