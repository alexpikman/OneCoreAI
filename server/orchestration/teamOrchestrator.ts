import path from 'node:path';
import { getProjectById, getProjectWorkspaceData } from '../projectsManager';
import { listProjectFiles, readProjectFile, type RealProjectFileInfo } from '../projectAgent';
import { isProjectToolAllowed } from '../permissionManager';
import { listKnowledgeDocuments, readApprovedKnowledgeDocument, type KnowledgeDocument } from '../knowledgeManager';
import { GENERAL_AGENT_SYSTEM_PROMPT, INITIAL_GENERAL_AGENT_CONFIG } from '../../src/data/rolesAndRules';
import { buildAgentSystemContext } from '../../src/utils/agentSystemContext';
import { estimateTextTokens } from '../../src/utils/tokenEstimator';
import { getProviderConnection, readCurrentSettingsSnapshot, readCurrentSystemConfig } from '../settingsManager';
import { executeGeneralAgentTask } from '../agentOrchestrator';
import { runAutoScriptForSubagent } from '../agentScriptsManager';
import { recordAgentEvent } from '../agentJournal';
import { createDiagnosticError } from '../errorDiagnostics';
import { finishOperation, startOperation } from '../operationRegistry';
import { validateAgentHandoff, validateWorkerResult, type VerifiedWorkerEvidence } from './contractValidator';
import { getEffectiveRoleContracts, resolveRoleContract } from './roleContracts';
import { runLifecycleHooks } from './hookRunner';
import { buildProvisionedWorkerContext } from './contextBuilder';
import { buildTaskContextPackage, buildWorkerContextSubset } from './taskContextPackage';
import { getSkillRegistryEntry, matchSkillsForTask } from './skillRegistry';
import { resolveToolAccessInMode } from '../agentToolPolicyManager';
import {
  computeDelegatedPermissionScope,
  createDelegationHandoffV2,
  reconcileDelegationResults,
  validateDelegationGraph,
  type DelegationHandoffV2,
  type DelegationResultV2,
} from './delegationEngine';
import { recordDecisionTraceEvent } from './decisionTrace';
import { readOccConfig } from '../occ/occManager';
import type {
  AgentHandoffContract,
  AgentHandoffFileEntry,
  GeneralAgentAuthorityMode,
  TeamExecutionResult,
  TeamTaskExecutionRecord,
  WorkerResultContract,
} from '../../src/types/onecore';

const MAX_CYCLES = 4;
const MAX_TASKS_PER_CYCLE = 8;
const MAX_NEEDS_MORE_CONTEXT_RETRIES = 2;

const CAPABILITY_POLICY_TOOL_IDS: Record<string, string> = {
  list_files: 'list_project_files',
  read_file: 'read_project_file',
  search_code: 'search_project_code',
  read_knowledge: 'read_knowledge_document',
  write_file_proposal: 'write_project_file',
  run_command_proposal: 'run_project_command',
};

export function isCapabilityAvailableAtAuthority(capability: string, authorityMode: GeneralAgentAuthorityMode, rootDir: string): boolean {
  const policyToolId = CAPABILITY_POLICY_TOOL_IDS[capability] ?? capability;
  return resolveToolAccessInMode(policyToolId, authorityMode, { rootDir }).decision !== 'deny';
}

export function getEnabledTeamSpecialistRoleKeys(
  teamRoleSettings?: Record<string, { enabled?: boolean }>,
): string[] {
  return Object.values(getEffectiveRoleContracts())
    .filter((contract) =>
      !['coordinator', 'manager', 'dispatcher'].includes(contract.roleKey) &&
      teamRoleSettings?.[contract.roleKey]?.enabled !== false
    )
    .map((contract) => contract.roleKey);
}

export function normalizeTeamRoleKey(roleInput: string): string {
  return roleInput.trim().toLowerCase().replace(/^role[.-]/, '');
}

export function filterEnabledTeamTasks<T extends { roleKey: string }>(
  tasks: T[],
  enabledRoleKeys: readonly string[],
): T[] {
  const enabled = new Set(enabledRoleKeys);
  return tasks.filter((task) => enabled.has(task.roleKey));
}

const ROLE_TRIGGER_STOPWORDS = new Set([
  'task', 'workflow', 'stage', 'multi', 'specialist', 'assignment', 'role', 'user', 'general',
]);

function normalizeRoleTriggerToken(value: string): string {
  const token = value.toLowerCase();
  const aliases: Record<string, string> = {
    implementation: 'implement', implementing: 'implement', implemented: 'implement',
    analysis: 'analy', analyst: 'analy', analyze: 'analy', analyzing: 'analy',
    verification: 'verif', verify: 'verif', verified: 'verif',
    testing: 'test', tests: 'test', tester: 'test',
    reviewer: 'review', reviewing: 'review', researcher: 'research', researching: 'research',
    decomposition: 'decompos', decompose: 'decompos', architecture: 'architect', architectural: 'architect',
    assessment: 'assess', assessing: 'assess', authoring: 'author',
    discovery: 'discover', discovering: 'discover', preparation: 'prepare', preparing: 'prepare',
  };
  return aliases[token] ?? token.replace(/(?:ation|tion|ing|ed|es|s)$/, '');
}

export function matchRoleDocumentTriggers(objective: string, triggers: readonly string[]): { score: number; matchedTriggers: string[] } {
  const normalizedObjective = objective.toLowerCase().replace(/[^a-zа-я0-9]+/gi, ' ').trim();
  const objectiveTokens = new Set(normalizedObjective.split(/\s+/).filter(Boolean).map(normalizeRoleTriggerToken));
  const matchedTriggers: string[] = [];
  let score = 0;
  for (const trigger of triggers) {
    const triggerPhrase = trigger.toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-zа-я0-9]+/gi, ' ').trim();
    const meaningfulTokens = triggerPhrase.split(/\s+/).map(normalizeRoleTriggerToken)
      .filter((token) => token.length > 2 && !ROLE_TRIGGER_STOPWORDS.has(token));
    if (meaningfulTokens.length === 0) continue;
    const matchedTokens = meaningfulTokens.filter((token) => objectiveTokens.has(token));
    const exactPhrase = normalizedObjective.includes(triggerPhrase);
    if (matchedTokens.length === 0 && !exactPhrase) continue;
    matchedTriggers.push(trigger);
    score += matchedTokens.length * 2 + (exactPhrase ? 4 : 0);
    if (matchedTokens.length === meaningfulTokens.length && meaningfulTokens.length > 1) score += 2;
  }
  return { score, matchedTriggers };
}

export interface TeamRoleCandidate {
  roleKey: string;
  score: number;
  matchedTriggers: string[];
  matchedSkillIds: string[];
  selectionReason: string;
}

export function selectTeamRoleCandidate(candidates: readonly TeamRoleCandidate[], proposedRoleKey?: string): TeamRoleCandidate | null {
  if (candidates.length === 0) return null;
  const ordered = [...candidates].sort((a, b) =>
    b.score - a.score || (a.roleKey < b.roleKey ? -1 : a.roleKey > b.roleKey ? 1 : 0),
  );
  if (ordered[0].score <= 0) return null;
  const best = ordered.filter((candidate) => candidate.score === ordered[0].score);
  return best.find((candidate) => candidate.roleKey === proposedRoleKey) ?? best[0];
}

export function buildExplicitDependencyContext(executedTasks: TeamTaskExecutionRecord[], task: Pick<PlannedSubtask, 'taskId' | 'dependsOn'>, cycle: number): {
  findings: string[]; completedSteps: string[]; unresolvedQuestions: string[];
} {
  const dependencyIds = new Set(task.dependsOn ?? []);
  const dependencies = executedTasks.filter((previous) => previous.cycle === cycle && dependencyIds.has(previous.taskId));
  return {
    findings: dependencies.filter((previous) => previous.result.status === 'completed' && previous.validationOk)
      .flatMap((previous) => previous.result.findings.slice(0, 3).map((finding) => `[${previous.roleId}] ${finding.statement}`)).slice(0, 20),
    completedSteps: dependencies.map((previous) => `${previous.taskId} (${previous.roleId}): ${previous.result.status}${previous.validationOk ? ', validated' : ', not validated'}`),
    unresolvedQuestions: dependencies.flatMap((previous) => previous.result.unresolvedQuestions.map((question) => `[${previous.taskId} · ${previous.result.status}] ${question}`)).slice(0, 15),
  };
}

export function registerNeedsMoreContextRetry(
  taskId: string,
  retryCounts: Map<string, number>,
  limitOverride?: number,
): { retryAllowed: boolean; retryCount: number } {
  const sysCfg = readCurrentSystemConfig();
  const retryCount = retryCounts.get(taskId) ?? 0;
  if (limitOverride === undefined && sysCfg.unlimited.teamMaxContextRetries) {
    const nextRetryCount = retryCount + 1;
    retryCounts.set(taskId, nextRetryCount);
    return { retryAllowed: true, retryCount: nextRetryCount };
  }
  const occRetries = readOccConfig().orchestrationLimits.teamMaxContextRetries;
  const maxRetries =
    limitOverride ??
    (sysCfg.teamMaxContextRetries !== 2
      ? sysCfg.teamMaxContextRetries
      : occRetries ?? MAX_NEEDS_MORE_CONTEXT_RETRIES);
  if (retryCount >= maxRetries) return { retryAllowed: false, retryCount };
  const nextRetryCount = retryCount + 1;
  retryCounts.set(taskId, nextRetryCount);
  return { retryAllowed: true, retryCount: nextRetryCount };
}

export function prioritizePendingContextRetries<T extends { taskId: string }>(
  plannedTasks: T[],
  pendingRetries: Map<string, T>,
  limit = MAX_TASKS_PER_CYCLE,
): T[] {
  if (pendingRetries.size === 0) return plannedTasks.slice(0, limit);
  const pending = [...pendingRetries.values()];
  pendingRetries.clear();
  const pendingIds = new Set(pending.map((task) => task.taskId));
  return [...pending, ...plannedTasks.filter((task) => !pendingIds.has(task.taskId))].slice(0, limit);
}

export function getLatestTaskAttempts<T extends { taskId: string }>(attempts: T[]): T[] {
  const latest = new Map<string, T>();
  for (const attempt of attempts) latest.set(attempt.taskId, attempt);
  return [...latest.values()];
}

export function resolveTeamExecutionStatus(input: {
  cancelled: boolean;
  managerStatus?: 'completed' | 'partial' | 'blocked' | 'failed';
  allBlocked: boolean;
  anyFailed: boolean;
  anyCompleted: boolean;
}): TeamExecutionResult['status'] {
  if (input.cancelled) return 'cancelled';
  if (input.managerStatus === 'failed') return 'failed';
  if (input.managerStatus === 'blocked') return 'blocked';
  if (input.managerStatus === 'completed' || input.managerStatus === 'partial') return 'completed';
  if (input.allBlocked) return 'blocked';
  if (input.anyFailed && !input.anyCompleted) return 'failed';
  return 'completed';
}

export interface PlannedSubtask {
  taskId: string;
  roleKey: string;
  objective: string;
  acceptanceCriteria: string[];
  files: string[];
  dependsOn?: string[];
  roleSelectionReason?: string;
  matchedRoleTriggers?: string[];
  matchedSkillIds?: string[];
}

interface DispatcherPlanResponse {
  riskLevel?: 'low' | 'medium' | 'high';
  acceptanceCriteria?: string[];
  tasks?: Array<{
    taskId?: string;
    role?: string;
    objective?: string;
    acceptanceCriteria?: string[];
    files?: string[];
    dependsOn?: string[];
  }>;
}

function tryExtractJsonObject<T>(raw: string): T | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace <= firstBrace) return null;
  try {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
  } catch {
    return null;
  }
}

export function orderPlannedSubtasksByDependencies(
  tasks: PlannedSubtask[],
  cycle: number,
  rootOperationId: string,
): { tasks: PlannedSubtask[]; validation: ReturnType<typeof validateDelegationGraph>; usedSequentialFallback: boolean } {
  const delegationIdByTaskId = new Map(
    tasks.map((task) => [task.taskId, `del-${cycle}-${task.taskId}`]),
  );
  const nodes = tasks.map((task) => ({
    delegation_id: delegationIdByTaskId.get(task.taskId)!,
    parent_delegation_id: rootOperationId,
    dependency_ids: (task.dependsOn ?? []).map((taskId) => delegationIdByTaskId.get(taskId) ?? `del-${cycle}-${taskId}`),
    depth: 1,
  }));
  const validation = validateDelegationGraph(nodes, {
    maxDepth: 1,
    allowNested: false,
    rootParentId: rootOperationId,
  });

  if (!validation.ok) {
    const sequentialTasks = tasks.map((task, index) => ({
      ...task,
      dependsOn: index === 0 ? [] : [tasks[index - 1].taskId],
    }));
    return { tasks: sequentialTasks, validation, usedSequentialFallback: true };
  }

  const taskByDelegationId = new Map(
    tasks.map((task) => [delegationIdByTaskId.get(task.taskId)!, task]),
  );
  return {
    tasks: validation.topologicalOrder.flatMap((id) => {
      const task = taskByDelegationId.get(id);
      return task ? [task] : [];
    }),
    validation,
    usedSequentialFallback: false,
  };
}

function rankFilesForObjective(files: RealProjectFileInfo[], objective: string): RealProjectFileInfo[] {
  const terms = objective.toLowerCase().match(/[a-zа-я0-9_./-]{3,}/gi) ?? [];
  const priority = ['readme.md', 'package.json', 'tsconfig.json', 'src/app.tsx', 'server/app.ts'];
  return [...files].sort((left, right) => {
    const score = (filePath: string) => {
      const normalized = filePath.toLowerCase();
      const termHits = terms.reduce((sum, term) => sum + (normalized.includes(term) ? Math.min(term.length, 8) : 0), 0);
      const entryBonus = priority.includes(normalized) ? 15 : 0;
      return termHits + entryBonus;
    };
    return score(right.path) - score(left.path) || left.path.localeCompare(right.path);
  });
}

async function resolveRoleProvider(roleKey: string): Promise<{
  providerId: string;
  credentialScope: 'primary' | 'subagent';
  roleId?: string;
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature: number;
} | null> {
  const manifest = readCurrentSettingsSnapshot();
  if (!manifest) return null;
  const settings = manifest.settings;
  const contract = resolveRoleContract(roleKey);
  const teamRoleProfile = settings.subagentConfig?.teamRoleSettings?.[roleKey];
  if (teamRoleProfile?.providerId) {
    const teamProvider = settings.freeProviders.find(
      (provider) => provider.id === teamRoleProfile.providerId && provider.enabled !== false,
    );
    if (!teamProvider) return null;
    const connection = await getProviderConnection(teamProvider.id, 'primary');
    const selectedModel = teamRoleProfile.model?.trim() || teamProvider.selectedModel?.trim();
    if (!connection?.baseUrl || !selectedModel || (teamProvider.requiresKey && !connection.apiKey)) return null;
    return {
      providerId: teamProvider.id,
      credentialScope: 'primary',
      baseUrl: connection.baseUrl,
      apiKey: connection.apiKey ?? undefined,
      model: selectedModel,
      temperature: 0.2,
    };
  }

  const roleProfile = settings.subagentConfig?.providerProfilesByRole?.[contract.uiRoleId];
  const category = roleProfile?.providerCategory ?? settings.subagentConfig?.providerCategory;
  const selectedId = category ? roleProfile?.providerSelectionByCategory?.[category] : undefined;
  const roleProvider = (roleProfile?.providers ?? []).find(
    (p) => p.id === selectedId && p.enabled !== false && p.selectedModel?.trim(),
  );

  if (roleProvider) {
    const conn = await getProviderConnection(roleProvider.id, 'subagent', contract.uiRoleId);
    const primaryConn = !conn?.apiKey && roleProvider.requiresKey
      ? await getProviderConnection(roleProvider.id, 'primary')
      : null;
    const baseUrl = conn?.baseUrl || primaryConn?.baseUrl;
    const apiKey = conn?.apiKey ?? primaryConn?.apiKey ?? undefined;
    if (baseUrl && (!roleProvider.requiresKey || apiKey)) {
      return {
        providerId: roleProvider.id,
        credentialScope: primaryConn?.baseUrl ? 'primary' : 'subagent',
        ...(primaryConn?.baseUrl ? {} : { roleId: contract.uiRoleId }),
        baseUrl,
        apiKey,
        model: roleProvider.selectedModel.trim(),
        temperature: 0.2,
      };
    }
  }

  const primaryProvider =
    settings.freeProviders.find((p) => p.id === settings.activeProviderId && p.enabled !== false) ??
    settings.freeProviders.find((p) => p.enabled !== false);
  if (primaryProvider && primaryProvider.selectedModel?.trim()) {
    const conn = await getProviderConnection(primaryProvider.id, 'primary');
    if (conn?.baseUrl && (!primaryProvider.requiresKey || conn.apiKey)) {
      return {
        providerId: primaryProvider.id,
        credentialScope: 'primary',
        baseUrl: conn.baseUrl,
        apiKey: conn.apiKey ?? undefined,
        model: primaryProvider.selectedModel.trim(),
        temperature: 0.2,
      };
    }
  }

  return null;
}

function safeReadApproved(knowledgeRoot: string, id: string): KnowledgeDocument | null {
  try {
    return readApprovedKnowledgeDocument(knowledgeRoot, id);
  } catch {
    return null;
  }
}

export async function runTeamExecution(input: {
  projectId: string;
  objective: string;
  requestedRoles?: string[];
  maxCycles?: number;
  authorityMode?: GeneralAgentAuthorityMode;
  parentOperationId?: string;
  rootDir: string;
  signal?: AbortSignal;
}): Promise<TeamExecutionResult> {
  const startedAt = new Date().toISOString();
  const projectId = input.projectId.trim();
  const objective = input.objective.trim();
  if (!projectId) throw new Error('Для командного выполнения необходимо указать projectId.');
  if (!objective) throw new Error('Не задана цель командного выполнения.');

  const project = getProjectById(projectId);
  if (!project) throw new Error(`Проект ${projectId} не найден.`);

  const authorityMode: GeneralAgentAuthorityMode = input.authorityMode ?? 'standard';
  const approveGraphPolicy = resolveToolAccessInMode('approve_graph', authorityMode, { rootDir: input.rootDir });
  const decomposeTasksPolicy = resolveToolAccessInMode('decompose_tasks', authorityMode, { rootDir: input.rootDir });
  if (approveGraphPolicy.decision === 'deny') {
    throw new Error(
      `Системный инструмент approve_graph ((SYS)) запрещён политикой ядра для режима ${approveGraphPolicy.tier.toUpperCase()}.`,
    );
  }
  if (decomposeTasksPolicy.decision === 'deny') {
    throw new Error(
      `Системный инструмент decompose_tasks ((SYS)) запрещён политикой ядра для режима ${decomposeTasksPolicy.tier.toUpperCase()}.`,
    );
  }

  const effectiveContracts = getEffectiveRoleContracts();
  const graphApprovers = Object.values(effectiveContracts).filter((c) => c.allowedCapabilities.includes('approve_graph'));
  if (graphApprovers.length === 0) {
    throw new Error('Системная возможность approve_graph отозвана у всех ролей в политике ядра (config/agent-tool-policy.json).');
  }
  const taskDecomposers = Object.values(effectiveContracts).filter((c) => c.allowedCapabilities.includes('decompose_tasks'));
  if (taskDecomposers.length === 0) {
    throw new Error('Системная возможность decompose_tasks отозвана у всех ролей в политике ядра (config/agent-tool-policy.json).');
  }
  const primaryApproverRole = graphApprovers.find((c) => c.roleKey === 'manager') ?? graphApprovers[0];
  const primaryDecomposerRole = taskDecomposers.find((c) => c.roleKey === 'dispatcher') ?? taskDecomposers[0];

  const settingsManifest = readCurrentSettingsSnapshot();
  const sharedStarterContext = buildAgentSystemContext({
    baseSystemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
    generalAgentConfig: settingsManifest?.settings.generalAgentConfig ?? INITIAL_GENERAL_AGENT_CONFIG,
    enabledRoles: [],
    directives: settingsManifest?.settings.directives ?? [],
    memoryDocs: [],
    activeSkills: [],
    useDirectGeneralChat: true,
    useGeneralToolRuntime: true,
  });
  const sharedStarterContextTokens = estimateTextTokens(sharedStarterContext);
  if (settingsManifest?.settings.subagentConfig?.enabled === false) {
    throw new Error('Командное выполнение отключено в настройках SUB Agents.');
  }
  const enabledRoleKeys = getEnabledTeamSpecialistRoleKeys(
    settingsManifest?.settings.subagentConfig?.teamRoleSettings,
  );
  if (enabledRoleKeys.length === 0) {
    throw new Error('Нет включённых специалистов для командного выполнения.');
  }

  const sysCfg = readCurrentSystemConfig();
  const occLimits = readOccConfig().orchestrationLimits;
  const maxCyclesLimit = sysCfg.unlimited.teamMaxCycles
    ? Number.POSITIVE_INFINITY
    : Math.max(1, sysCfg.teamMaxCycles !== MAX_CYCLES ? sysCfg.teamMaxCycles : occLimits.teamMaxCycles || MAX_CYCLES);
  const maxTasksPerCycleLimit = sysCfg.unlimited.teamMaxTasksPerCycle
    ? Number.POSITIVE_INFINITY
    : Math.max(
        1,
        sysCfg.teamMaxTasksPerCycle !== MAX_TASKS_PER_CYCLE
          ? sysCfg.teamMaxTasksPerCycle
          : occLimits.teamMaxTasksPerCycle || MAX_TASKS_PER_CYCLE,
      );
  const maxContextRetriesLimit = sysCfg.unlimited.teamMaxContextRetries
    ? Number.POSITIVE_INFINITY
    : sysCfg.teamMaxContextRetries !== MAX_NEEDS_MORE_CONTEXT_RETRIES
      ? sysCfg.teamMaxContextRetries
      : occLimits.teamMaxContextRetries;
  const requestedMaxCycles = Math.max(Number(input.maxCycles ?? 1), 1);
  const maxCycles = Number.isFinite(maxCyclesLimit)
    ? Math.min(requestedMaxCycles, maxCyclesLimit)
    : requestedMaxCycles;
  const knowledgeRoot = path.join(input.rootDir, 'docs', 'knowledge');
  const rootOpId = input.parentOperationId || `team-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  let cancelled = Boolean(input.signal?.aborted);

  // Load approved governance documents dynamically from knowledge base
  const teamProcDoc = cancelled ? null : safeReadApproved(knowledgeRoot, 'procedure.team-execution');
  const handoffProtoDoc = cancelled ? null : safeReadApproved(knowledgeRoot, 'protocol.task-handoff');
  const resultProtoDoc = cancelled ? null : safeReadApproved(knowledgeRoot, 'protocol.worker-result');
  const managerDoc = cancelled ? null : safeReadApproved(knowledgeRoot, 'role.manager');
  const dispatcherDoc = cancelled ? null : safeReadApproved(knowledgeRoot, 'role.dispatcher');

  const procedureRefs: Array<{ id: string; version: string }> = [
    ...(teamProcDoc ? [{ id: teamProcDoc.id, version: teamProcDoc.version }] : []),
    ...(handoffProtoDoc ? [{ id: handoffProtoDoc.id, version: handoffProtoDoc.version }] : []),
    ...(resultProtoDoc ? [{ id: resultProtoDoc.id, version: resultProtoDoc.version }] : []),
  ];

  recordAgentEvent({
    operationId: rootOpId,
    category: 'agent',
    level: 'info',
    status: 'running',
    title: 'Командный запуск: стадия Manager',
    summary: `Оценка цели и регламентов для проекта «${project.name}»`,
    source: 'team-orchestrator',
    projectId,
    trace: {
      stageId: 'team-manager-intake',
      stageLabel: 'Manager: постановка цели и критериев',
      actorType: 'agent',
      actorId: 'role.manager',
      instructionId: managerDoc?.id ?? teamProcDoc?.id,
      instructionVersion: managerDoc?.version ?? teamProcDoc?.version,
      inputSummary: objective.slice(0, 240),
    },
  });

  await runLifecycleHooks({ event: 'team_run_start', projectId, signal: input.signal });

  // Deterministic Discovery stage (never spend LLM tokens scanning filesystem)
  const canRead = isProjectToolAllowed(projectId, 'read_file');
  const projectFiles = canRead && !cancelled ? listProjectFiles(projectId) : [];
  const rankedFiles = rankFilesForObjective(projectFiles, objective);
  const workspaceData = cancelled ? { tasks: [], plan: null } : getProjectWorkspaceData(projectId);

  const initialFilesManifest: AgentHandoffFileEntry[] = [];
  const verifiedReadPaths = new Set<string>();
  const handoffMaxFiles = sysCfg.unlimited.workerMaxHandoffFiles
    ? rankedFiles.length
    : sysCfg.workerMaxHandoffFiles;
  const maxSearchBytes = sysCfg.unlimited.maxSearchFileBytes
    ? Number.POSITIVE_INFINITY
    : sysCfg.maxSearchFileBytes;
  let remainingExcerptChars = sysCfg.unlimited.workerMaxHandoffExcerptChars
    ? Number.POSITIVE_INFINITY
    : sysCfg.workerMaxHandoffExcerptChars;
  for (const file of rankedFiles.slice(0, handoffMaxFiles)) {
    if (input.signal?.aborted) {
      cancelled = true;
      break;
    }
    if (canRead && file.sizeBytes <= maxSearchBytes && remainingExcerptChars > 0) {
      try {
        const read = readProjectFile(projectId, file.path, input.signal);
        if (input.signal?.aborted) {
          cancelled = true;
          break;
        }
        verifiedReadPaths.add(read.path);
        const snippet = Number.isFinite(remainingExcerptChars)
          ? read.content.slice(0, Math.min(3000, remainingExcerptChars))
          : read.content;
        if (Number.isFinite(remainingExcerptChars)) remainingExcerptChars -= snippet.length;
        initialFilesManifest.push({
          path: read.path,
          purpose: `Релевантный файл (${file.language}, ${file.sizeBytes} байт)`,
          evidence: 'read',
          excerpts: [{ startLine: 1, content: snippet }],
        });
      } catch {
        if (input.signal?.aborted) {
          cancelled = true;
          break;
        }
        initialFilesManifest.push({
          path: file.path,
          purpose: `Файл в списке проекта (${file.language})`,
          evidence: 'listed',
        });
      }
    } else {
      initialFilesManifest.push({
        path: file.path,
        purpose: `Файл в списке проекта (${file.language})`,
        evidence: 'listed',
      });
    }
  }

  const requestedRoleKeys = Array.isArray(input.requestedRoles) && input.requestedRoles.length > 0
    ? [...new Set(input.requestedRoles.map(normalizeTeamRoleKey).filter((roleKey) => enabledRoleKeys.includes(roleKey)))]
    : undefined;
  if (Array.isArray(input.requestedRoles) && input.requestedRoles.length > 0 && requestedRoleKeys?.length === 0) {
    throw new Error('Все запрошенные специалисты отключены или отсутствуют в реестре.');
  }
  const allowedRoleKeys = requestedRoleKeys ?? enabledRoleKeys;
  const roleTriggerDocuments = (() => {
    try {
      return listKnowledgeDocuments(knowledgeRoot).filter((document) => document.category === 'roles' && document.status === 'approved');
    } catch {
      return [];
    }
  })();
  const allowedRoleSet = new Set(allowedRoleKeys);
  const selectRoleForObjective = (
    taskObjective: string,
    proposedRoleKey?: string,
  ): { selected: TeamRoleCandidate | null; candidates: TeamRoleCandidate[] } => {
    const candidates: TeamRoleCandidate[] = allowedRoleKeys.flatMap((candidateRoleKey) => {
      const candidateContract = resolveRoleContract(candidateRoleKey);
      const candidateDoc = roleTriggerDocuments.find((document) => document.id === candidateContract.knowledgeDocId);
      const candidateScope = computeDelegatedPermissionScope({
        sessionAllowedTools: project.allowedTools,
        phaseReadOnly: candidateContract.readOnly,
        workerContract: candidateContract,
      });
      const availableCapabilities = candidateScope.allowedCapabilities.filter((capability) =>
        isCapabilityAvailableAtAuthority(capability, authorityMode, input.rootDir));
      if (availableCapabilities.length === 0) return [];
      const triggerMatch = matchRoleDocumentTriggers(taskObjective, candidateDoc?.triggers ?? []);
      const skillMatch = matchSkillsForTask({
        objective: taskObjective,
        roleId: candidateContract.knowledgeDocId,
        allowedTools: project.allowedTools,
        maxSkills: 6,
        rootDir: input.rootDir,
      });
      const roleSkillMatches = skillMatch.selected.filter((skill) =>
        skill.entry.compatible_roles.includes(candidateContract.knowledgeDocId));
      const skillScore = Math.min(40, roleSkillMatches.reduce((total, skill) => total + Math.min(10, skill.score), 0));
      return [{
        roleKey: candidateRoleKey,
        score: triggerMatch.score * 10 + skillScore,
        matchedTriggers: triggerMatch.matchedTriggers,
        matchedSkillIds: roleSkillMatches.map((skill) => skill.entry.skill_id),
        selectionReason: [
          ...(triggerMatch.matchedTriggers.length ? [`триггеры: ${triggerMatch.matchedTriggers.join(', ')}`] : []),
          ...(roleSkillMatches.length ? [`совместимые навыки: ${roleSkillMatches.map((skill) => skill.entry.skill_id).join(', ')}`] : []),
        ].join('; '),
      }];
    }).sort((a, b) =>
      b.score - a.score || (a.roleKey < b.roleKey ? -1 : a.roleKey > b.roleKey ? 1 : 0),
    );
    return {
      selected: selectTeamRoleCandidate(candidates, proposedRoleKey),
      candidates,
    };
  };

  const recordDispatcherSelectionTrace = (params: {
    cycleNumber: number;
    taskId: string;
    taskObjective: string;
    proposedRoleKey?: string;
    selected: TeamRoleCandidate | null;
    candidates: TeamRoleCandidate[];
    source: 'llm-plan' | 'deterministic-fallback';
  }) => {
    try {
      recordDecisionTraceEvent({
        execution_attempt_id: rootOpId,
        snapshot_id: null,
        event_type: 'specialization_selection',
        actor: { type: 'specialization', id: 'role.dispatcher' },
        phase_id: `team-dispatcher-${params.cycleNumber}`,
        decision: params.selected
          ? `Задача ${params.taskId}: назначен ${params.selected.roleKey} (score=${params.selected.score}, source=${params.source})`
          : `Задача ${params.taskId}: подходящий специалист не найден (source=${params.source})`,
        alternatives: params.candidates.map((candidate) => ({
          id: candidate.roleKey,
          selected: params.selected?.roleKey === candidate.roleKey,
          score: candidate.score,
          reason: candidate.selectionReason || (candidate.score <= 0 ? 'Нет совпадения ролевых триггеров или навыков.' : 'Более низкий приоритет.'),
        })),
        policy_checks: [
          {
            gate: 'authorization',
            outcome: params.selected ? 'allow' : 'deny',
            reason: params.selected
              ? `Роль ${params.selected.roleKey} прошла проверку enabled-ролей, project.allowedTools и authority=${authorityMode}.`
              : `Ни одна из ролей [${allowedRoleKeys.join(', ')}] не подошла по триггерам/навыкам и полномочиям.`,
          },
        ],
        input_refs: [
          `task:${params.taskId}`,
          ...(params.proposedRoleKey ? [`proposed_role:${params.proposedRoleKey}`] : []),
          `source:${params.source}`,
        ],
        output_refs: params.selected
          ? [`role:${params.selected.roleKey}`, ...params.selected.matchedSkillIds.map((skillId) => `skill:${skillId}`)]
          : [],
        evidence_refs: params.selected ? params.selected.matchedTriggers.map((trigger) => `trigger:${trigger}`) : [],
        status: params.selected ? 'ok' : 'blocked',
        failure_code: params.selected ? null : 'NO_MATCHING_SPECIALIST',
        contract_versions: { role_contracts: '1.0.0', skill_registry: '1.0.0' },
      }, { rootDir: input.rootDir });
    } catch {
      // Non-fatal: DecisionTrace errors must not break orchestration.
    }
  };

  const rootTeamCapabilities = Array.from(new Set([
    'read_file',
    'search_code',
    'list_files',
    'read_knowledge',
    'approve_graph',
    'decompose_tasks',
    ...allowedRoleKeys.flatMap((roleKey) => {
      const roleContract = resolveRoleContract(roleKey);
      const roleScope = computeDelegatedPermissionScope({
        sessionAllowedTools: project.allowedTools,
        phaseReadOnly: roleContract.readOnly,
        workerContract: roleContract,
      });
      return roleScope.allowedCapabilities.filter((capability) =>
        isCapabilityAvailableAtAuthority(capability, authorityMode, input.rootDir));
    }),
  ]));

  let riskLevel: 'low' | 'medium' | 'high' = 'medium';
  let acceptanceCriteria: string[] = [
    'Все выводы подтверждены реально прочитанными файлами проекта или выводами инструментов.',
    'Границы полномочий и разрешённые инструменты проекта строго соблюдены.',
    'Нерешённые вопросы и ограничения охвата явно зафиксированы.',
  ];

  const executedTasks: TeamTaskExecutionRecord[] = [];
  const delegationHandoffsV2: DelegationHandoffV2[] = [];
  const delegationResultsV2: DelegationResultV2[] = [];
  const verifiedEvidenceByDelegationId: Record<string, VerifiedWorkerEvidence> = {};
  const globalLimitations = new Set<string>();
  const globalQuestions = new Set<string>();
  const dispatcherTokenUsage = {
    promptTokens: 0,
    completionTokens: 0,
    estimatedPromptTokens: 0,
    estimatedCompletionTokens: 0,
    requests: 0,
    actualUsageRequests: 0,
    actualUsageComplete: true,
  };
  let cyclesExecuted = 0;
  const needsMoreContextRetries = new Map<string, number>();
  const pendingContextRetries = new Map<string, PlannedSubtask>();

  const rootContextBuild = buildTaskContextPackage({
    executionAttemptId: rootOpId,
    taskId: 'team-root',
    phaseId: 'team-intake',
    objective,
    acceptanceCriteria,
    projectId: project.id,
    rootLabel: project.name,
    allowedTools: project.allowedTools,
    mode: 'mode.act',
    roleRef: primaryApproverRole.knowledgeDocId,
    allowedCapabilities: rootTeamCapabilities,
    instructions: [
      ...(teamProcDoc ? [{ id: teamProcDoc.id, version: teamProcDoc.version, content: teamProcDoc.content.slice(0, 1200) }] : []),
      ...(managerDoc ? [{ id: managerDoc.id, version: managerDoc.version, content: managerDoc.content.slice(0, 1200) }] : []),
    ],
    evidence: initialFilesManifest.map((f) => ({
      source: 'project_fs',
      path: f.path,
      excerpt: f.excerpts?.map((ex) => ex.content).join('\n'),
      required: false,
    })),
    tokenLimit: 16000,
    rootDir: input.rootDir,
  });

  try {
    recordDecisionTraceEvent({
      execution_attempt_id: rootOpId,
      snapshot_id: null,
      event_type: 'intent_resolution',
      actor: { type: 'general_agent', id: `team-orchestrator.${primaryApproverRole.roleKey}` },
      phase_id: 'team-intake',
      decision: `Командный запуск: ${objective.slice(0, 180)} (ctx_pkg=${rootContextBuild.package.context_package_id})`,
      output_refs: [`context_package:${rootContextBuild.package.context_package_id}`],
      status: rootContextBuild.validation.ok ? 'ok' : 'failed',
      contract_versions: { task_context_package: '1.0.0' },
    }, { rootDir: input.rootDir });
  } catch {
    // Non-fatal trace recording fallback
  }

  for (let cycle = 1; cycle <= maxCycles; cycle += 1) {
    if (input.signal?.aborted) {
      cancelled = true;
      break;
    }
    cyclesExecuted = cycle;

    // Dispatcher: decompose objective into bounded tasks (max 8 per cycle)
    const dispatcherProvider = await resolveRoleProvider(primaryDecomposerRole.roleKey);
    let plannedSubtasks: PlannedSubtask[] = [];

    if (dispatcherProvider) {
      const dispatcherStartedAt = Date.now();
      const dispatcherRoleTriggerSummary = roleTriggerDocuments
        .filter((document) => allowedRoleKeys.some((roleKey) => document.id === `role.${roleKey}`))
        .map((document) => `${document.id.replace('role.', '')}: ${document.triggers.join(', ')}`)
        .join('; ');
      const dispatcherSystemPrompt = [
        sharedStarterContext,
        dispatcherDoc?.content ?? 'You are Dispatcher. Produce a concise JSON task graph.',
        `Active project: ${project.name}. Allowed tools: ${project.allowedTools.join(', ') || 'none'}.`,
        `Project tasks count: ${workspaceData.tasks.length}. Files found: ${projectFiles.length}.`,
        `Approved role triggers from role documents: ${dispatcherRoleTriggerSummary || 'not available'}. Choose the best matching enabled specialist; runtime revalidates triggers, Skill Registry compatibility and access policy.`,
        `Return strict JSON: {"riskLevel":"low|medium|high","acceptanceCriteria":["..."],"tasks":[{"taskId":"task-1","role":"${allowedRoleKeys.join('|')}","objective":"...","acceptanceCriteria":["..."],"files":["relative/path"],"dependsOn":["task-id"]}]}. Use only enabled specialist roles. Set dependsOn to task IDs that must finish first; use an empty array for independent tasks. Maximum 8 tasks.`,
      ].join('\n\n');
      const dispatcherUserPrompt = `Cycle ${cycle}. Objective: ${objective}\nAvailable top files: ${initialFilesManifest.map((f) => f.path).join(', ')}`;
      dispatcherTokenUsage.requests += 1;
      dispatcherTokenUsage.estimatedPromptTokens += estimateTextTokens(`${dispatcherSystemPrompt}\n\n${dispatcherUserPrompt}`);

      try {
        const res = await fetch(`${dispatcherProvider.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(dispatcherProvider.apiKey ? { Authorization: `Bearer ${dispatcherProvider.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: dispatcherProvider.model,
            temperature: 0.1,
            messages: [
              { role: 'system', content: dispatcherSystemPrompt },
              {
                role: 'user',
                content: dispatcherUserPrompt,
              },
            ],
            stream: false,
          }),
          signal: input.signal,
        });
        if (res.ok) {
          const json = (await res.json()) as {
            choices?: Array<{ message?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          };
          const dispatcherOutput = json.choices?.[0]?.message?.content ?? '';
          dispatcherTokenUsage.estimatedCompletionTokens += estimateTextTokens(dispatcherOutput);
          if (typeof json.usage?.prompt_tokens === 'number') dispatcherTokenUsage.promptTokens += json.usage.prompt_tokens;
          else dispatcherTokenUsage.actualUsageComplete = false;
          if (typeof json.usage?.completion_tokens === 'number') dispatcherTokenUsage.completionTokens += json.usage.completion_tokens;
          else dispatcherTokenUsage.actualUsageComplete = false;
          if (typeof json.usage?.prompt_tokens === 'number' && typeof json.usage?.completion_tokens === 'number') dispatcherTokenUsage.actualUsageRequests += 1;
          const dispatcherDurationMs = Math.max(0, Date.now() - dispatcherStartedAt);
          recordAgentEvent({
            category: 'model',
            level: 'info',
            status: 'completed',
            title: 'Запрос модели Dispatcher',
            summary: `Планирование команды завершено (${dispatcherDurationMs} мс)`,
            source: 'team-orchestrator',
            operationId: rootOpId,
            correlationId: rootOpId,
            durationMs: dispatcherDurationMs,
            trace: {
              stageId: `team-dispatcher-${cycle}`,
              stageLabel: 'Планирование задач Dispatcher',
              actorType: 'model',
              actorId: dispatcherProvider.model,
              providerId: dispatcherProvider.providerId,
              modelId: dispatcherProvider.model,
              operationKind: 'model',
              stepKind: 'model-round',
              round: cycle,
              effectiveConfig: {
                executionPath: 'team-dispatcher',
                temperature: 0.1,
                contextLimit: null,
                stream: false,
                fallbackEnabled: false,
                fallbackAttempts: 0,
              },
              promptTokens: typeof json.usage?.prompt_tokens === 'number' ? json.usage.prompt_tokens : null,
              completionTokens: typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : null,
              totalTokens: typeof json.usage?.total_tokens === 'number' ? json.usage.total_tokens : null,
              outputSummary: `HTTP ${res.status}; план получен`,
            },
          });
          const parsed = tryExtractJsonObject<DispatcherPlanResponse>(dispatcherOutput);
          if (parsed?.riskLevel && ['low', 'medium', 'high'].includes(parsed.riskLevel)) {
            riskLevel = parsed.riskLevel;
          }
          if (Array.isArray(parsed?.acceptanceCriteria) && parsed.acceptanceCriteria.length > 0) {
            acceptanceCriteria = parsed.acceptanceCriteria.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).slice(0, 10);
          }
          if (Array.isArray(parsed?.tasks)) {
            plannedSubtasks = filterEnabledTeamTasks(
              parsed.tasks.flatMap((task, idx) => {
                if (typeof task.objective !== 'string' || !task.objective.trim()) return [];
                const rawProposedRoleKey = typeof task.role === 'string' && task.role.trim()
                  ? normalizeTeamRoleKey(task.role)
                  : undefined;
                const proposedRoleKey = rawProposedRoleKey && allowedRoleSet.has(rawProposedRoleKey)
                  ? rawProposedRoleKey
                  : undefined;
                const taskId = typeof task.taskId === 'string' && task.taskId.trim() ? task.taskId.trim() : ['c', cycle, '-t', idx + 1].join('');
                const selection = selectRoleForObjective(task.objective!, proposedRoleKey);
                const selectedRole = selection.selected;
                recordDispatcherSelectionTrace({
                  cycleNumber: cycle,
                  taskId,
                  taskObjective: task.objective!.trim(),
                  proposedRoleKey,
                  selected: selectedRole,
                  candidates: selection.candidates,
                  source: 'llm-plan',
                });
                const roleKey = selectedRole?.roleKey;
                if (!roleKey) {
                  globalLimitations.add(`Подзадача ${task.taskId ?? idx + 1} пропущена: нет включённого специалиста с подходящими триггерами, навыками и разрешёнными полномочиями.`);
                  return [];
                }
                return [{
                  taskId,
                  roleKey,
                  roleSelectionReason: selectedRole?.selectionReason || 'Сохранено назначение Dispatcher: нет однозначного совпадения триггеров/навыков.',
                  matchedRoleTriggers: selectedRole?.matchedTriggers ?? [],
                  matchedSkillIds: selectedRole?.matchedSkillIds ?? [],
                  objective: task.objective.trim(),
                  acceptanceCriteria: Array.isArray(task.acceptanceCriteria) && task.acceptanceCriteria.length > 0
                    ? task.acceptanceCriteria.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 6)
                    : acceptanceCriteria,
                  files: Array.isArray(task.files) ? task.files.filter((file): file is string => typeof file === 'string' && file.trim().length > 0).slice(0, 15) : [],
                  dependsOn: Array.isArray(task.dependsOn)
                    ? [...new Set(task.dependsOn.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).map((id) => id.trim()))].slice(0, maxTasksPerCycleLimit)
                    : [],
                }];
              }),
              allowedRoleKeys,
            ).slice(0, maxTasksPerCycleLimit);
          }
        } else {
          dispatcherTokenUsage.actualUsageComplete = false;
          const dispatcherDurationMs = Math.max(0, Date.now() - dispatcherStartedAt);
          recordAgentEvent({
            category: 'model',
            level: 'error',
            status: 'failed',
            title: 'Запрос модели Dispatcher',
            summary: `HTTP ${res.status}`,
            source: 'team-orchestrator',
            operationId: rootOpId,
            correlationId: rootOpId,
            durationMs: dispatcherDurationMs,
            trace: {
              stageId: `team-dispatcher-${cycle}`,
              stageLabel: 'Планирование задач Dispatcher',
              actorType: 'model',
              actorId: dispatcherProvider.model,
              providerId: dispatcherProvider.providerId,
              modelId: dispatcherProvider.model,
              operationKind: 'model',
              stepKind: 'error',
              round: cycle,
              effectiveConfig: {
                executionPath: 'team-dispatcher',
                temperature: 0.1,
                contextLimit: null,
                stream: false,
                fallbackEnabled: false,
                fallbackAttempts: 0,
              },
              statusCode: res.status,
              outputSummary: `HTTP ${res.status}`,
            },
          });
        }
      } catch (err) {
        dispatcherTokenUsage.actualUsageComplete = false;
        const dispatcherDurationMs = Math.max(0, Date.now() - dispatcherStartedAt);
        const diagnostic = createDiagnosticError(err, {
          category: 'DISPATCHER_ERROR', component: 'Dispatcher', agentName: 'Dispatcher',
          operationId: rootOpId, correlationId: rootOpId, executionStage: 'dispatcher-planning',
          durationMs: dispatcherDurationMs,
        });
        recordAgentEvent({
          category: 'model',
          level: input.signal?.aborted ? 'warning' : 'error',
          status: input.signal?.aborted ? 'cancelled' : 'failed',
          title: 'Запрос модели Dispatcher',
          summary: diagnostic.userMessage,
          source: 'team-orchestrator',
          operationId: rootOpId,
          correlationId: rootOpId,
          durationMs: dispatcherDurationMs,
          diagnostic,
          trace: {
            stageId: `team-dispatcher-${cycle}`,
            stageLabel: 'Планирование задач Dispatcher',
            actorType: 'model',
            actorId: dispatcherProvider.model,
            providerId: dispatcherProvider.providerId,
            modelId: dispatcherProvider.model,
            operationKind: 'model',
            stepKind: 'error',
            round: cycle,
            outputSummary: diagnostic.technicalMessage.slice(0, 180),
          },
        });
        if (input.signal?.aborted) {
          cancelled = true;
          break;
        }
        recordAgentEvent({
          category: 'agent', level: 'warning', status: 'failed', title: 'Ошибка планирования Dispatcher',
          summary: diagnostic.userMessage, source: 'team-orchestrator', operationId: rootOpId,
          diagnostic, details: { errorId: diagnostic.errorId, fallback: 'deterministic-decomposition' },
        });
        globalLimitations.add(`Диспетчер не смог получить план от модели (${diagnostic.technicalMessage}), использована детерминированная декомпозиция.`);
      }
    }

    if (plannedSubtasks.length === 0) {
      const fallbackTaskId = `c${cycle}-t1`;
      const fallbackSelection = selectRoleForObjective(objective);
      const fallbackRole = fallbackSelection.selected;
      recordDispatcherSelectionTrace({
        cycleNumber: cycle,
        taskId: fallbackTaskId,
        taskObjective: objective,
        selected: fallbackRole,
        candidates: fallbackSelection.candidates,
        source: 'deterministic-fallback',
      });
      if (fallbackRole) {
        plannedSubtasks = [{
          taskId: fallbackTaskId,
          roleKey: fallbackRole.roleKey,
          objective,
          acceptanceCriteria,
          files: initialFilesManifest.map((f) => f.path),
          roleSelectionReason: fallbackRole.selectionReason || 'Детерминированный выбор по совместимым навыкам.',
          matchedRoleTriggers: fallbackRole.matchedTriggers,
          matchedSkillIds: fallbackRole.matchedSkillIds,
        }];
      } else {
        globalLimitations.add('Детерминированная декомпозиция не нашла включённого специалиста с совпадающими ролевыми триггерами или навыками и доступными полномочиями.');
      }
    }

    plannedSubtasks = prioritizePendingContextRetries(plannedSubtasks, pendingContextRetries, maxTasksPerCycleLimit);

    const orderedPlan = orderPlannedSubtasksByDependencies(plannedSubtasks, cycle, rootOpId);
    plannedSubtasks = orderedPlan.tasks;
    const cycleGraphCheck = orderedPlan.validation;
    if (orderedPlan.usedSequentialFallback) {
      globalLimitations.add(`Граф зависимостей Dispatcher в цикле ${cycle} некорректен: ${cycleGraphCheck.errors.join('; ')}. Применён безопасный последовательный порядок.`);
    }

    recordAgentEvent({
      operationId: rootOpId,
      category: 'agent',
      level: 'info',
      status: 'running',
      title: `Dispatcher · цикл ${cycle}`,
      summary: `Сформирован граф из ${plannedSubtasks.length} подзадач; независимых узлов: ${plannedSubtasks.filter((task) => !task.dependsOn?.length).length}`,
      source: 'team-orchestrator',
      projectId,
      trace: {
        stageId: `team-dispatcher-cycle-${cycle}`,
        stageLabel: `Dispatcher: цикл ${cycle}`,
        actorType: 'agent',
        actorId: 'role.dispatcher',
        instructionId: dispatcherDoc?.id,
        instructionVersion: dispatcherDoc?.version,
        outputSummary: plannedSubtasks.map((t) => `${t.taskId}:${t.roleKey}`).join(', '),
      },
    });

    // Execute specialists strictly sequentially
    for (const task of plannedSubtasks) {
      if (Number.isFinite(maxContextRetriesLimit) && (needsMoreContextRetries.get(task.taskId) ?? 0) > maxContextRetriesLimit) {
        globalLimitations.add(`Подзадача ${task.taskId} достигла лимита повторных запросов контекста (${maxContextRetriesLimit}).`);
        continue;
      }
      if (input.signal?.aborted) {
        cancelled = true;
        break;
      }

      const taskStarted = Date.now();
      const contract = resolveRoleContract(task.roleKey);
      const roleKnowledge = safeReadApproved(knowledgeRoot, contract.knowledgeDocId);
      const dependencyIds = task.dependsOn ?? [];
      if (dependencyIds.length > 0) {
        const blockingDeps = dependencyIds.flatMap((depId) => {
          const depRecord = executedTasks.find((prev) => prev.cycle === cycle && prev.taskId === depId);
          if (!depRecord) return [`${depId} (не выполнена)`];
          if (depRecord.result.status !== 'completed' || !depRecord.validationOk) {
            return [`${depId} (${depRecord.result.status}${depRecord.validationOk ? '' : ', не валидирована'})`];
          }
          return [];
        });
        if (blockingDeps.length > 0) {
          const blockReason = `Зависимости не выполнены успешно: ${blockingDeps.join(', ')}.`;
          const blockedOpId = `team-worker-${task.taskId}-blocked-${Date.now()}`;
          const blockedHandoff: AgentHandoffContract = {
            schemaVersion: 1,
            taskId: task.taskId,
            operationId: blockedOpId,
            parentOperationId: rootOpId,
            fromRole: 'role.dispatcher',
            toRole: contract.knowledgeDocId,
            objective: task.objective,
            acceptanceCriteria: task.acceptanceCriteria,
            procedureRefs,
            project: {
              projectId: project.id,
              rootLabel: project.name,
              constraints: [`readOnly=${String(contract.readOnly)}`, `blockedBy=${blockingDeps.join(',')}`],
            },
            files: [],
            ...buildExplicitDependencyContext(executedTasks, task, cycle),
            allowedCapabilities: [],
            outputFormat: 'worker-result.v1.schema.json',
            status: 'blocked',
          };
          const blockedResult: WorkerResultContract = {
            schemaVersion: 1,
            taskId: task.taskId,
            operationId: blockedOpId,
            status: 'blocked',
            summary: blockReason,
            findings: [],
            filesInspected: [],
            checks: [],
            unresolvedQuestions: [],
            limitations: [blockReason],
          };
          globalLimitations.add(`Подзадача ${task.taskId} (${contract.roleKey}) заблокирована: ${blockReason}`);
          executedTasks.push({
            cycle,
            taskId: task.taskId,
            operationId: blockedOpId,
            roleId: contract.roleKey,
            roleTitle: contract.title,
            knowledgeDocId: contract.knowledgeDocId,
            knowledgeVersion: roleKnowledge?.version ?? '1.0.0',
            modelTier: contract.modelTier,
            providerId: 'none',
            modelName: 'blocked-by-dependency',
            usedLiveLlm: false,
            handoff: blockedHandoff,
            result: blockedResult,
            validationOk: false,
            validationErrors: [blockReason],
            durationMs: Date.now() - taskStarted,
            tokenUsage: {
              promptTokens: null,
              completionTokens: null,
              totalTokens: null,
              estimatedPromptTokens: 0,
              contextPackageTokens: 0,
            },
          });
          recordAgentEvent({
            operationId: blockedOpId,
            parentOperationId: rootOpId,
            category: 'subagent',
            level: 'warning',
            status: 'failed',
            title: `Специалист заблокирован: ${contract.title}`,
            summary: blockReason,
            source: 'team-orchestrator',
            projectId,
          });
          try {
            recordDecisionTraceEvent({
              execution_attempt_id: rootOpId,
              snapshot_id: null,
              event_type: 'escalation',
              actor: { type: 'runtime', id: 'team-orchestrator' },
              phase_id: `team-cycle-${cycle}`,
              decision: `Подзадача ${task.taskId} заблокирована из-за зависимостей: ${blockingDeps.join(', ')}`,
              input_refs: dependencyIds.map((depId) => `task:${depId}`),
              output_refs: [`task:${task.taskId}`],
              status: 'blocked',
              failure_code: 'UPSTREAM_DEPENDENCY_FAILED',
              contract_versions: { delegation_engine: '2.0.0' },
            }, { rootDir: input.rootDir });
          } catch {
            // Non-fatal trace write.
          }
          continue;
        }
      }

      const baseDelegatedScope = computeDelegatedPermissionScope({
        sessionAllowedTools: project.allowedTools,
        phaseReadOnly: contract.readOnly,
        workerContract: contract,
      });
      const authorityAllowedCapabilities = baseDelegatedScope.allowedCapabilities.filter((capability) =>
        isCapabilityAvailableAtAuthority(capability, authorityMode, input.rootDir),
      );
      const delegatedScope = computeDelegatedPermissionScope({
        sessionAllowedTools: project.allowedTools,
        phaseReadOnly: contract.readOnly,
        phaseAllowedCapabilities: authorityAllowedCapabilities,
        workerContract: contract,
      });
      const allowedCapabilities = delegatedScope.allowedCapabilities;
      const delegationId = `del-${cycle}-${task.taskId}`;

      const childOpId = `team-worker-${task.taskId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const childSignal = startOperation({
        id: childOpId,
        method: 'TEAM_WORKER',
        path: `/api/agents/team-run/${task.taskId}`,
        parentOperationId: rootOpId,
      });

      const taskFilePaths = new Set(task.files);
      const taskFilesManifest = taskFilePaths.size > 0
        ? initialFilesManifest.filter((file) => taskFilePaths.has(file.path))
        : initialFilesManifest;
      const provisionedContext = buildProvisionedWorkerContext({
        workerId: childOpId,
        taskId: task.taskId,
        files: taskFilesManifest,
      });
      const dependencyContext = buildExplicitDependencyContext(executedTasks, task, cycle);
      const dependencyConstraints = [
        ...dependencyContext.completedSteps.map((step) => `Зависимость: ${step}`),
        ...dependencyContext.findings.map((finding) => `Вывод зависимости: ${finding.slice(0, 280)}`),
        ...dependencyContext.unresolvedQuestions.map((question) => `Открытый вопрос зависимости: ${question.slice(0, 220)}`),
      ];

      const workerContextBuild = buildWorkerContextSubset({
        parentPackage: rootContextBuild.package,
        workerTaskId: task.taskId,
        workerRoleRef: contract.knowledgeDocId,
        workerObjective: task.objective,
        workerAcceptanceCriteria: task.acceptanceCriteria,
        workerAllowedCapabilities: allowedCapabilities,
        workerReadOnly: delegatedScope.readOnly,
        focusFiles: taskFilesManifest.map((f) => f.path),
        workerConstraints: dependencyConstraints,
        workerEvidence: provisionedContext.files.flatMap((file) => {
          const excerpt = file.excerpts?.map((item) => item.content).join('\n');
          return excerpt ? [{ source: 'project_fs', path: file.path, excerpt }] : [];
        }),
        rootDir: input.rootDir,
      });

      const handoffV2Build = createDelegationHandoffV2({
        delegationId,
        parentDelegationId: rootOpId,
        executionAttemptId: rootOpId,
        phaseId: `team-cycle-${cycle}`,
        taskId: task.taskId,
        operationId: childOpId,
        parentOperationId: rootOpId,
        fromRole: 'role.dispatcher',
        toRole: contract.knowledgeDocId,
        instructionRefs: procedureRefs,
        objective: task.objective,
        acceptanceCriteria: task.acceptanceCriteria,
        taskContextPackage: workerContextBuild.package,
        permissionScope: delegatedScope,
        dependencyIds: (task.dependsOn ?? []).map((taskId) => `del-${cycle}-${taskId}`),
        budget: {
          maxTokens: workerContextBuild.package.token_budget.total_limit,
          maxToolCalls: sysCfg.unlimited.playbookMaxToolCalls
            ? 100000
            : sysCfg.playbookMaxToolCalls !== 25
              ? sysCfg.playbookMaxToolCalls
              : occLimits.playbookDefaultMaxToolCalls || 20,
          maxDurationMs: sysCfg.unlimited.playbookMaxDurationMs
            ? 3600000
            : sysCfg.playbookMaxDurationMs !== 120000
              ? sysCfg.playbookMaxDurationMs
              : occLimits.playbookDefaultMaxDurationMs || 60000,
        },
        cancellationPolicy: 'cascade_children',
        depth: 1,
        status: 'ready',
        rootDir: input.rootDir,
      });
      if (handoffV2Build.validation.ok) {
        delegationHandoffsV2.push(handoffV2Build.handoff);
      }

      const handoff: AgentHandoffContract = {
        schemaVersion: 1,
        taskId: task.taskId,
        operationId: childOpId,
        parentOperationId: rootOpId,
        fromRole: 'role.dispatcher',
        toRole: contract.knowledgeDocId,
        objective: task.objective,
        acceptanceCriteria: task.acceptanceCriteria,
        procedureRefs,
        project: {
          projectId: project.id,
          rootLabel: project.name,
          constraints: [
            `readOnly=${String(contract.readOnly)}`,
            `projectTools=${project.allowedTools.join(',') || 'none'}`,
          ],
        },
        files: taskFilesManifest,
        // Only explicit prerequisites may contribute context to this worker.
        ...dependencyContext,
        allowedCapabilities,
        outputFormat: 'worker-result.v1.schema.json',
        status: 'ready',
      };

      const handoffCheck = validateAgentHandoff(handoff);
      if (!handoffCheck.ok) {
        finishOperation(childOpId, 'failed');
        const failedResult: WorkerResultContract = {
          schemaVersion: 1,
          taskId: task.taskId,
          operationId: childOpId,
          status: 'failed',
          summary: `Handoff не прошёл валидацию схемы: ${handoffCheck.errors.join('; ')}`,
          findings: [],
          filesInspected: [],
          checks: [],
          unresolvedQuestions: [],
          limitations: handoffCheck.errors,
        };
        executedTasks.push({
          cycle,
          taskId: task.taskId,
          operationId: childOpId,
          roleId: contract.roleKey,
          roleTitle: contract.title,
          knowledgeDocId: contract.knowledgeDocId,
          knowledgeVersion: roleKnowledge?.version ?? '1.0.0',
          modelTier: contract.modelTier,
          providerId: 'none',
          modelName: 'unconfigured',
          usedLiveLlm: false,
          handoff,
          result: failedResult,
          validationOk: false,
          validationErrors: handoffCheck.errors,
          durationMs: Date.now() - taskStarted,
          tokenUsage: {
            promptTokens: null,
            completionTokens: null,
            totalTokens: null,
            estimatedPromptTokens: 0,
            contextPackageTokens: workerContextBuild.package.token_budget.used,
          },
        });
        continue;
      }

      recordAgentEvent({
        operationId: childOpId,
        parentOperationId: rootOpId,
        category: 'subagent',
        level: 'info',
        status: 'running',
        title: `Специалист: ${contract.title}`,
        summary: task.objective.slice(0, 240),
        source: 'team-orchestrator',
        projectId,
        trace: {
          stageId: `worker-${task.taskId}`,
          stageLabel: `${contract.title} (${task.taskId})`,
          actorType: 'agent',
          actorId: contract.knowledgeDocId,
          instructionId: roleKnowledge?.id ?? contract.knowledgeDocId,
          instructionVersion: roleKnowledge?.version ?? '1.0.0',
          handoffTarget: contract.knowledgeDocId,
          handoffReason: task.roleSelectionReason ?? task.objective.slice(0, 160),
          inputSummary: `capabilities=[${allowedCapabilities.join(', ')}], files=${handoff.files.length}`,
        },
      });

      const provider = await resolveRoleProvider(contract.roleKey);
      let workerResultRaw: WorkerResultContract;
      let usedLiveLlm = false;
      let workerTokenUsage: TeamTaskExecutionRecord['tokenUsage'];
      const confirmedReadForWorker = new Set<string>();
      const confirmedSearchForWorker = new Set<string>();

      if (childSignal.aborted) {
        workerResultRaw = {
          schemaVersion: 1,
          taskId: handoff.taskId,
          operationId: handoff.operationId,
          status: 'cancelled',
          summary: 'Дочерняя операция отменена.',
          findings: [],
          filesInspected: [],
          checks: [],
          unresolvedQuestions: [],
          limitations: ['Дочерняя операция отменена до запуска Worker.'],
        };
      } else if (!provider) {
        globalLimitations.add(`Для роли «${contract.title}» не настроен провайдер/модель с активным подключением.`);
        workerResultRaw = {
          schemaVersion: 1,
          taskId: task.taskId,
          operationId: childOpId,
          status: canRead ? 'blocked' : 'failed',
          summary: canRead
            ? `Провайдер модели не настроен; выполнена детерминированная инвентаризация (${projectFiles.length} файлов в проекте, прочитано ${verifiedReadPaths.size}).`
            : 'Провайдер не настроен и чтение файлов проекта запрещено политикой доступа.',
          findings: verifiedReadPaths.size > 0
            ? [{
                severity: 'info',
                statement: `Приложение прочитало ${verifiedReadPaths.size} ключевых файлов проекта.`,
                evidence: [...verifiedReadPaths].slice(0, 6),
                impact: 'Базовый контекст проекта собран без вызова LLM.',
                recommendation: 'Настройте активный провайдер и модель для выполнения LLM-анализа специалистом.',
              }]
            : [],
          filesInspected: [...confirmedReadForWorker],
          checks: [],
          unresolvedQuestions: ['Какой провайдер/модель использовать для этой роли специалиста?'],
          limitations: ['Нет активного LLM-провайдера для данной роли; выполнена только детерминированная проверка.'],
        };
      } else if (!canRead) {
        globalLimitations.add('Инструмент read_file отключён в разрешениях проекта.');
        workerResultRaw = {
          schemaVersion: 1,
          taskId: task.taskId,
          operationId: childOpId,
          status: 'blocked',
          summary: 'Выполнение заблокировано: в разрешениях проекта отключено чтение файлов (read_file).',
          findings: [],
          filesInspected: [],
          checks: [],
          unresolvedQuestions: [],
          limitations: ['Чтение файлов запрещено настройками проекта.'],
        };
      } else {
        try {
          const matchedSkillInstructions = workerContextBuild.package.skill_refs.flatMap((skillRef) => {
            const skill = getSkillRegistryEntry(skillRef.skill_id, skillRef.content_hash);
            if (!skill || skill.status !== 'approved') return [];
            const includeContent = skillRef.inclusion_mode !== 'metadata_only';
            return [{
              skillId: skill.skill_id,
              instructions: includeContent ? (skill.content_markdown ?? '').slice(0, Math.min(1200, Math.max(0, skillRef.tokens * 4))) : '',
            }];
          });
          const autoScriptResult =
            contract.roleKey === 'researcher' || contract.roleKey === 'analyst' || contract.roleKey === 'tester'
              ? runAutoScriptForSubagent({
                  agentRoleOrName: contract.roleKey,
                  agentAliases: [contract.title],
                  objective: handoff.objective ?? '',
                  projectId,
                  signal: input.signal ? AbortSignal.any([childSignal, input.signal]) : childSignal,
                })
              : null;
          if (autoScriptResult?.ok) {
            autoScriptResult.matchedFiles.forEach((p) => confirmedSearchForWorker.add(p));
            recordAgentEvent({
              category: 'tool',
              level: 'info',
              status: 'completed',
              title: `Pocket Script (${contract.title}): ${autoScriptResult.scriptName}`,
              summary: autoScriptResult.summary,
              source: 'agent-scripts',
              projectId,
              operationId: childOpId,
              parentOperationId: rootOpId,
              correlationId: rootOpId,
              durationMs: autoScriptResult.durationMs,
              details: {
                scriptId: autoScriptResult.scriptId,
                roleKey: contract.roleKey,
                matchedFiles: autoScriptResult.matchedFiles.length,
              },
            });
          }

          const workerPrompt = [
            `изолированный Worker ${handoff.taskId}. Выполняй только указанную задачу, не предполагай наличие истории родительского диалога.`,
            `TaskContextPackage (JSON):\n${JSON.stringify(workerContextBuild.package)}`,
            ...(autoScriptResult?.ok
              ? [
                  `Автоматически выполненный скрипт для роли «${contract.title}» (${autoScriptResult.scriptName}, ${autoScriptResult.durationMs} мс):\nСводка: ${autoScriptResult.summary}\nОтфильтруй этот результат под цель задачи и при необходимости точечно прочитай файлы:\n${autoScriptResult.output.slice(0, 4000)}`,
                ]
              : []),
            `Активированные навыки (подобраны по триггерам, совместимости роли и доступным инструментам):\n${JSON.stringify(matchedSkillInstructions)}`,
            `Handoff (JSON):\n${JSON.stringify({
              taskId: handoff.taskId,
              operationId: handoff.operationId,
            })}`,
            `ВЕРНИ СТРОГО ОДИН JSON-ОБЪЕКТ по схеме worker-result.v1.schema.json:\n` +
            `{"schemaVersion":1,"taskId":"${handoff.taskId}","operationId":"${handoff.operationId}","status":"completed|blocked|needs_more_context|failed","summary":"...","findings":[{"severity":"info|low|medium|high|critical","statement":"...","evidence":["path"],"impact":"...","recommendation":"..."}],"filesInspected":["только реально прочитанные пути"],"checks":[],"unresolvedQuestions":[],"limitations":[]}`,
          ].join('\n\n');

          const agentOutcome = await executeGeneralAgentTask({
            projectId,
            provider,
            providerId: provider.providerId,
            credentialScope: provider.credentialScope,
            roleId: provider.roleId,
            mode: 'act',
            authorityMode,
            contextSize: settingsManifest?.settings.inferenceSettings?.contextSize ?? 16384,
            allowedCapabilities,
            enforceCapabilityScope: true,
            workerContextOnly: true,
            messages: [
              {
                role: 'system',
                content: [
                  `Ты — изолированный Worker роли ${contract.title} (${contract.knowledgeDocId} v${roleKnowledge?.version ?? '1.0.0'}).`,
                  roleKnowledge?.content ?? '',
                  `Контекст ограничен TaskContextPackage и назначенной задачей. Не используй и не запрашивай историю основного агента. Не делегируй задачу другим агентам.`,
                ].filter(Boolean).join('\n\n'),
              },
              { role: 'user', content: workerPrompt },
            ],
            provisionedContext,
            operationId: childOpId,
            parentOperationId: rootOpId,
            correlationId: rootOpId,
            signal: input.signal ? AbortSignal.any([childSignal, input.signal]) : childSignal,
          });
          if (childSignal.aborted || input.signal?.aborted) throw new Error('Дочерняя операция отменена после выполнения Worker.');

          usedLiveLlm = true;
          workerTokenUsage = {
            promptTokens: agentOutcome.usage?.promptTokens ?? null,
            completionTokens: agentOutcome.usage?.completionTokens ?? null,
            totalTokens: agentOutcome.usage?.totalTokens ?? null,
            estimatedPromptTokens: agentOutcome.usage?.estimatedPromptTokens ?? workerContextBuild.package.token_budget.used,
            estimatedCompletionTokens: estimateTextTokens(agentOutcome.content),
            contextPackageTokens: workerContextBuild.package.token_budget.used,
          };
          agentOutcome.readFiles.forEach((p) => confirmedReadForWorker.add(p));
          agentOutcome.searchedFiles.forEach((p) => confirmedSearchForWorker.add(p));
          const parsedWorker = tryExtractJsonObject<Partial<WorkerResultContract>>(agentOutcome.content);

          if (parsedWorker) {
            workerResultRaw = {
              schemaVersion: 1,
              taskId: typeof parsedWorker.taskId === 'string' ? parsedWorker.taskId : handoff.taskId,
              operationId: typeof parsedWorker.operationId === 'string' ? parsedWorker.operationId : handoff.operationId,
              status: parsedWorker.status ?? 'completed',
              summary: typeof parsedWorker.summary === 'string' && parsedWorker.summary.trim()
                ? parsedWorker.summary.trim()
                : agentOutcome.content.slice(0, 1500),
              findings: Array.isArray(parsedWorker.findings) ? parsedWorker.findings : [],
              filesInspected: Array.isArray(parsedWorker.filesInspected) ? parsedWorker.filesInspected : [...confirmedReadForWorker],
              checks: Array.isArray(parsedWorker.checks) ? parsedWorker.checks : [],
              unresolvedQuestions: Array.isArray(parsedWorker.unresolvedQuestions) ? parsedWorker.unresolvedQuestions : [],
              limitations: Array.isArray(parsedWorker.limitations) ? parsedWorker.limitations : [],
            };
          } else {
            workerResultRaw = {
              schemaVersion: 1,
              taskId: handoff.taskId,
              operationId: handoff.operationId,
              status: 'completed',
              summary: agentOutcome.content.slice(0, 3000),
              findings: [],
              filesInspected: [...confirmedReadForWorker],
              checks: [],
              unresolvedQuestions: [],
              limitations: ['Ответ модели не был строгим JSON worker-result; текстовая сводка сохранена после проверки прочитанных файлов.'],
            };
          }
        } catch (err) {
          const isAbort = childSignal.aborted || Boolean(input.signal?.aborted);
          const diagnostic = isAbort ? null : createDiagnosticError(err, {
            category: 'SUBAGENT_ERROR', component: 'Subagent Worker', agentName: contract.roleKey,
            subagentId: handoff.taskId, operationId: handoff.operationId,
            parentOperationId: rootOpId, correlationId: rootOpId, executionStage: 'worker-execution',
          });
          if (diagnostic) recordAgentEvent({
            category: 'subagent', level: 'error', status: 'failed',
            title: `Ошибка специалиста: ${contract.roleKey}`, summary: diagnostic.userMessage,
            source: 'team-orchestrator', operationId: handoff.operationId,
            parentOperationId: rootOpId, diagnostic,
            details: { errorId: diagnostic.errorId, taskId: handoff.taskId },
          });
          const safeErrorMessage = diagnostic?.technicalMessage ?? (err instanceof Error ? err.message : 'Ошибка выполнения специалиста');
          workerResultRaw = {
            schemaVersion: 1,
            taskId: handoff.taskId,
            operationId: handoff.operationId,
            status: isAbort ? 'cancelled' : 'failed',
            summary: safeErrorMessage,
            findings: [],
            filesInspected: [...confirmedReadForWorker],
            checks: [],
            unresolvedQuestions: [],
            limitations: [safeErrorMessage],
          };
        }
      }

      const validation = validateWorkerResult(workerResultRaw, handoff, {
        confirmedReadFiles: [...confirmedReadForWorker],
        confirmedChecks: [],
      });

      let finalWorkerResult: WorkerResultContract = validation.ok
        ? validation.value!
        : {
            schemaVersion: 1,
            taskId: handoff.taskId,
            operationId: handoff.operationId,
            status: 'failed',
            summary: `Результат Worker отклонён проверкой контракта: ${validation.errors.join('; ')}`.slice(0, 1500),
            findings: [],
            filesInspected: [],
            checks: [],
            unresolvedQuestions: Array.isArray(workerResultRaw.unresolvedQuestions)
              ? workerResultRaw.unresolvedQuestions.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
              : [],
            limitations: [
              ...(Array.isArray(workerResultRaw.limitations)
                ? workerResultRaw.limitations.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
                : []),
              ...validation.errors,
            ],
          };

      if (finalWorkerResult.status === 'needs_more_context') {
        const retry = registerNeedsMoreContextRetry(task.taskId, needsMoreContextRetries);
        if (!retry.retryAllowed) {
          const limitation = `Подзадача ${task.taskId} заблокирована: исчерпан лимит из ${MAX_NEEDS_MORE_CONTEXT_RETRIES} повторных запросов контекста.`;
          finalWorkerResult = {
            ...finalWorkerResult,
            status: 'blocked',
            summary: limitation,
            limitations: [...finalWorkerResult.limitations, limitation],
          };
          globalLimitations.add(limitation);
        } else {
          pendingContextRetries.set(task.taskId, task);
        }
      }
      finalWorkerResult.filesInspected.forEach((p) => verifiedReadPaths.add(p));
      finalWorkerResult.limitations.forEach((l) => globalLimitations.add(l));
      finalWorkerResult.unresolvedQuestions.forEach((q) => globalQuestions.add(q));

      finishOperation(childOpId, finalWorkerResult.status === 'cancelled' ? 'cancelled' : finalWorkerResult.status === 'failed' ? 'failed' : 'completed');

      recordAgentEvent({
        operationId: childOpId,
        parentOperationId: rootOpId,
        category: 'subagent',
        level: validation.ok ? 'info' : 'warning',
        status: finalWorkerResult.status === 'cancelled' ? 'cancelled' : finalWorkerResult.status === 'failed' ? 'failed' : 'completed',
        title: `Результат специалиста: ${contract.title}`,
        summary: finalWorkerResult.summary.slice(0, 240),
        source: 'team-orchestrator',
        projectId,
        durationMs: Date.now() - taskStarted,
        trace: {
          stageId: `worker-validate-${task.taskId}`,
          stageLabel: `Валидация результата (${contract.title})`,
          actorType: 'verification',
          actorId: 'contractValidator',
          instructionId: resultProtoDoc?.id ?? 'protocol.worker-result',
          instructionVersion: resultProtoDoc?.version ?? '1.0.0',
          validationPassed: validation.ok,
          validationErrors: validation.errors.length,
          providerId: provider?.providerId,
          modelId: provider?.model,
          outputSummary: `${validation.ok ? `WorkerResult валиден (${finalWorkerResult.status})` : `Отклонены неподтверждённые утверждения: ${validation.errors.length}`}; searched=${confirmedSearchForWorker.size}`,
        },
      });

      const v2ResultCandidate: DelegationResultV2 = {
        schemaVersion: 2,
        delegation_id: delegationId,
        taskId: task.taskId,
        operationId: childOpId,
        status: finalWorkerResult.status,
        acceptance_state: 'pending_manager_review',
        summary: finalWorkerResult.summary,
        findings: finalWorkerResult.findings,
        filesInspected: finalWorkerResult.filesInspected,
        checks: finalWorkerResult.checks,
        evidence_refs: finalWorkerResult.filesInspected.map((p) => `file:${p}`),
        unresolvedQuestions: finalWorkerResult.unresolvedQuestions,
        limitations: finalWorkerResult.limitations,
      };
      if (handoffV2Build.validation.ok) {
        delegationResultsV2.push(v2ResultCandidate);
        verifiedEvidenceByDelegationId[delegationId] = {
          confirmedReadFiles: [...confirmedReadForWorker],
          confirmedChecks: [],
        };
      }

      try {
        recordDecisionTraceEvent({
          execution_attempt_id: rootOpId,
          snapshot_id: null,
          event_type: 'artifact_validation',
          actor: { type: 'verification', id: 'contractValidator' },
          phase_id: `team-cycle-${cycle}`,
          decision: `Worker ${contract.knowledgeDocId} (${task.taskId}): ${finalWorkerResult.status}, validation=${validation.ok}`,
          output_refs: [`delegation:${delegationId}`],
          status: validation.ok ? 'ok' : 'failed',
          failure_code: validation.ok ? null : 'validation_failure',
          contract_versions: { delegation: '2.0.0' },
        }, { rootDir: input.rootDir });
      } catch {
        // Non-fatal trace recording fallback
      }

      executedTasks.push({
        cycle,
        taskId: task.taskId,
        operationId: childOpId,
        roleId: contract.roleKey,
        roleTitle: contract.title,
        knowledgeDocId: contract.knowledgeDocId,
        knowledgeVersion: roleKnowledge?.version ?? '1.0.0',
        modelTier: contract.modelTier,
        providerId: provider?.providerId ?? 'none',
        modelName: provider?.model ?? 'unconfigured',
        usedLiveLlm,
        handoff,
        result: finalWorkerResult,
        validationOk: validation.ok,
        validationErrors: validation.errors,
        durationMs: Date.now() - taskStarted,
        tokenUsage: workerTokenUsage ?? {
          promptTokens: null,
          completionTokens: null,
          totalTokens: null,
          estimatedPromptTokens: workerContextBuild.package.token_budget.used,
          contextPackageTokens: workerContextBuild.package.token_budget.used,
        },
      });
    }

    // Stop early if cancelled or all specialists completed cleanly
    const anyNeedsMore = executedTasks.some((t) => t.cycle === cycle && t.result.status === 'needs_more_context');
    if (cancelled || !anyNeedsMore) break;
  }

  // Stage 4: Manager Reconciliation (v2 contract & evidence gate)
  const managerReconciliation = delegationHandoffsV2.length > 0
    ? reconcileDelegationResults({
        handoffs: delegationHandoffsV2,
        results: delegationResultsV2,
        verifiedEvidenceByDelegationId,
        managerActorId: 'role.manager',
        rootDir: input.rootDir,
      })
    : null;

  const latestTaskAttempts = getLatestTaskAttempts(executedTasks);
  const allBlocked = latestTaskAttempts.length > 0 && latestTaskAttempts.every((t) => t.result.status === 'blocked');
  const anyFailed = latestTaskAttempts.some((t) => t.result.status === 'failed');
  const anyCompleted = latestTaskAttempts.some((t) => t.result.status === 'completed');
  const finalStatus: TeamExecutionResult['status'] = resolveTeamExecutionStatus({
    cancelled,
    managerStatus: managerReconciliation?.overallStatus,
    allBlocked,
    anyFailed,
    anyCompleted,
  });

  const workerContextPackageTokens = executedTasks.reduce(
    (total, task) => total + (task.tokenUsage?.contextPackageTokens ?? 0),
    0,
  );
  const workerActualPromptTokens = executedTasks.reduce(
    (total, task) => total + (task.tokenUsage?.promptTokens ?? 0),
    0,
  );
  const workerEstimatedPromptTokens = executedTasks.reduce(
    (total, task) => total + (task.tokenUsage?.estimatedPromptTokens ?? 0),
    0,
  );
  const workerCompletionTokens = executedTasks.reduce(
    (total, task) => total + (task.tokenUsage?.completionTokens ?? 0),
    0,
  );
  const workerEstimatedCompletionTokens = executedTasks.reduce(
    (total, task) => total + (task.tokenUsage?.estimatedCompletionTokens ?? (task.usedLiveLlm ? estimateTextTokens(JSON.stringify(task.result)) : 0)),
    0,
  );
  const workerLlmRequests = executedTasks.filter((task) => task.usedLiveLlm).length;
  const workerActualUsageRequests = executedTasks.filter((task) => task.usedLiveLlm && typeof task.tokenUsage?.promptTokens === 'number' && typeof task.tokenUsage?.completionTokens === 'number').length;
  const workerActualUsageComplete = workerLlmRequests === workerActualUsageRequests;
  const workerResultTokens = estimateTextTokens(JSON.stringify(executedTasks.map((task) => task.result)));
  const mainAgentResultTokens = estimateTextTokens(JSON.stringify({
    status: finalStatus,
    riskLevel,
    acceptanceCriteria,
    tasks: executedTasks,
    verifiedFiles: [...verifiedReadPaths],
    unresolvedQuestions: [...globalQuestions],
    limitations: [...globalLimitations],
  }));
  const managerReportEstimateTokens = estimateTextTokens([
    `## Отчёт Manager по командному запуску (${finalStatus.toUpperCase()})`,
    `- Проект: ${project.name} (${project.id})`,
    `- Уровень риска: ${riskLevel}; циклов: ${cyclesExecuted}/${maxCycles}; задач: ${executedTasks.length}`,
    `- Проверенных файлов: ${verifiedReadPaths.size}`,
    ...executedTasks.map((task) => `- [${task.roleTitle}] (${task.taskId}, ${task.result.status}): ${task.result.summary}`),
    ...[...globalQuestions],
    ...[...globalLimitations],
  ].join('\n'));
  const multiAgentMainContextTokens = mainAgentResultTokens + managerReportEstimateTokens;
  const singleAgentTaskBriefTokens = estimateTextTokens(JSON.stringify(executedTasks.map((task) => ({
    taskId: task.taskId,
    objective: task.handoff.objective,
    acceptanceCriteria: task.handoff.acceptanceCriteria,
    files: task.handoff.files.map((file) => ({
      path: file.path,
      excerpts: file.excerpts?.map((excerpt) => excerpt.content) ?? [],
    })),
    findings: task.handoff.findings,
    completedSteps: task.handoff.completedSteps,
    unresolvedQuestions: task.handoff.unresolvedQuestions,
    allowedCapabilities: task.handoff.allowedCapabilities,
  }))));
  const singleAgentContextBaselineTokens =
    sharedStarterContextTokens + rootContextBuild.package.token_budget.used + singleAgentTaskBriefTokens + workerResultTokens;
  const estimatedTokensSavedInMainContext = singleAgentContextBaselineTokens - multiAgentMainContextTokens;
  const teamActualPromptTokens = dispatcherTokenUsage.promptTokens + workerActualPromptTokens;
  const teamActualCompletionTokens = dispatcherTokenUsage.completionTokens + workerCompletionTokens;
  const teamEstimatedPromptTokens = dispatcherTokenUsage.estimatedPromptTokens + workerEstimatedPromptTokens;
  const teamEstimatedCompletionTokens = dispatcherTokenUsage.estimatedCompletionTokens + workerEstimatedCompletionTokens;
  const teamActualUsageComplete = dispatcherTokenUsage.actualUsageComplete && workerActualUsageComplete;
  const teamLlmRequests = dispatcherTokenUsage.requests + workerLlmRequests;
  const repeatedParentContextTokensAvoided = sharedStarterContextTokens * executedTasks.filter((task) => task.usedLiveLlm).length;
  const contextIsolation = {
    workersCount: executedTasks.length,
    workerContextPackageTokens,
    workerActualPromptTokens,
    workerEstimatedPromptTokens,
    workerCompletionTokens,
    workerEstimatedCompletionTokens,
    dispatcherPromptTokens: dispatcherTokenUsage.promptTokens,
    dispatcherCompletionTokens: dispatcherTokenUsage.completionTokens,
    dispatcherEstimatedPromptTokens: dispatcherTokenUsage.estimatedPromptTokens,
    dispatcherEstimatedCompletionTokens: dispatcherTokenUsage.estimatedCompletionTokens,
    dispatcherRequests: dispatcherTokenUsage.requests,
    dispatcherActualUsageRequests: dispatcherTokenUsage.actualUsageRequests,
    teamActualPromptTokens,
    teamActualCompletionTokens,
    teamActualTotalTokens: teamActualPromptTokens + teamActualCompletionTokens,
    teamActualUsageComplete,
    teamLlmRequests,
    teamEstimatedPromptTokens,
    teamEstimatedCompletionTokens,
    teamEstimatedTotalTokens: teamEstimatedPromptTokens + teamEstimatedCompletionTokens,
    singleAgentContextBaselineTokens,
    singleAgentContextBaselineIsEstimate: true,
    multiAgentMainContextTokens,
    estimatedTokensSavedInMainContext,
    repeatedParentContextTokensAvoided,
  };

  const summaryLines = [
    `## Отчёт Manager по командному запуску (${finalStatus.toUpperCase()})`,
    `- Проект: **${project.name}** (\`${project.id}\`)`,
    `- Уровень риска: **${riskLevel}** · Циклов: **${cyclesExecuted}/${maxCycles}** · Задач выполнено: **${executedTasks.length}**`,
    `- Проверенных файлов (application-confirmed): **${verifiedReadPaths.size}**`,
    `- Изоляция контекста (оценка): Worker-пакеты **${workerContextPackageTokens}** токенов; основной контекст **${multiAgentMainContextTokens}**; экономия **${estimatedTokensSavedInMainContext}**; устранено повторение стартового контекста **${repeatedParentContextTokensAvoided}** токенов.`,
    ...(managerReconciliation
      ? [
          `- Приёмка Manager (Delegation v2): принято **${managerReconciliation.acceptedIds.length}**, отклонено **${managerReconciliation.rejectedIds.length}**, требует уточнения **${managerReconciliation.needsRevisionIds.length}**`,
        ]
      : []),
    '',
    '### Итоги специалистов:',
    ...executedTasks.map((t) =>
      `- **[${t.roleTitle}]** (\`${t.taskId}\`, ${t.result.status}, ${t.validationOk ? 'схема подтверждена' : `ошибок схемы: ${t.validationErrors.length}`}): ${t.result.summary}`,
    ),
    ...(globalQuestions.size > 0 ? ['', '### Нерешённые вопросы:', ...[...globalQuestions].map((q) => `- ${q}`)] : []),
    ...(globalLimitations.size > 0 ? ['', '### Ограничения:', ...[...globalLimitations].map((l) => `- ${l}`)] : []),
  ];

  const finalReport = summaryLines.join('\n');

  recordAgentEvent({
    operationId: rootOpId,
    category: 'agent',
    level: finalStatus === 'failed' ? 'error' : finalStatus === 'blocked' || finalStatus === 'cancelled' ? 'warning' : 'info',
    status: finalStatus === 'blocked' ? 'completed' : finalStatus,
    title: 'Командный запуск завершён (Manager)',
    summary: `Статус: ${finalStatus}; задач: ${executedTasks.length}; файлов подтверждено: ${verifiedReadPaths.size}`,
    source: 'team-orchestrator',
    projectId,
    trace: {
      stageId: 'team-manager-reconcile',
      stageLabel: 'Manager: финальная верификация',
      actorType: 'verification',
      actorId: 'role.manager',
      instructionId: managerDoc?.id ?? teamProcDoc?.id,
      instructionVersion: managerDoc?.version ?? teamProcDoc?.version,
      outputSummary: finalReport.slice(0, 260),
    },
  });

  try {
    recordDecisionTraceEvent({
      execution_attempt_id: rootOpId,
      snapshot_id: null,
      event_type: finalStatus === 'cancelled' ? 'execution_cancelled' : finalStatus === 'failed' ? 'execution_failed' : 'execution_completed',
      actor: { type: 'verification', id: 'role.manager' },
      phase_id: 'team-reconcile',
      decision: `Manager reconciliation: status=${finalStatus}, accepted=${managerReconciliation?.acceptedIds.length ?? 0}, rejected=${managerReconciliation?.rejectedIds.length ?? 0}`,
      status: finalStatus === 'completed' ? 'ok' : finalStatus === 'cancelled' ? 'cancelled' : finalStatus === 'blocked' ? 'blocked' : 'failed',
      failure_code: finalStatus === 'completed' ? null : finalStatus,
      contract_versions: { delegation: '2.0.0', task_context_package: '1.0.0' },
    }, { rootDir: input.rootDir });
  } catch {
    // Non-fatal trace recording fallback
  }

  await runLifecycleHooks({ event: 'team_run_finish', projectId, signal: input.signal });

  return {
    ok: finalStatus === 'completed' || finalStatus === 'blocked',
    operationId: rootOpId,
    projectId,
    objective,
    riskLevel,
    acceptanceCriteria,
    status: finalStatus,
    cyclesExecuted,
    maxCycles,
    maxTasksPerCycle: MAX_TASKS_PER_CYCLE,
    tasks: executedTasks,
    contextIsolation,
    verifiedFiles: [...verifiedReadPaths],
    unresolvedQuestions: [...globalQuestions],
    limitations: [...globalLimitations],
    finalReport,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}
