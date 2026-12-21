import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildSanitizedChildEnv,
  getProjectFileSha256,
  listProjectFiles,
  readProjectFile,
  runProjectGit,
  safeResolveInside,
  searchProjectCode,
  writeProjectFile,
  execProjectCommand,
} from './projectAgent';
import { assertProjectToolAllowed, isProjectToolAllowed } from './permissionManager';
import { listKnowledgeDocuments, readApprovedKnowledgeDocument } from './knowledgeManager';
import { readAppSettings, readCurrentChatModesConfig, readCurrentSystemConfig } from './settingsManager';
import {
  buildChatModeInstructions,
  createDefaultChatModesConfig,
  hasAnyModeToolsEnabled,
  normalizeChatModesConfig,
  type ChatModePolicy,
  type ChatModeTriPolicy,
  type ChatModesConfig,
} from '../shared/contracts/chatModes';
import { buildLlamaSamplingBody, normalizeLlamaOptimizationSettings } from '../shared/contracts/llamaOptimization';
import { detectTrailingRepetitionLoop } from '../shared/contracts/llamaAntiLoop';
import { getLlamaCppStatus } from './llamaCppRuntime';
import { resolveModelRouteWithSecrets } from './orchestration/modelRouter';
import { captureProviderResponseQuota } from './providerQuota';
import { normalizeSystemConfig, type SystemConfig } from '../src/data/systemConfig';
import { recordAgentEvent, type AgentTraceMetadata } from './agentJournal';
import { recordDecisionTraceEvent, type DecisionTraceEvent } from './orchestration/decisionTrace';
import {
  executeAgentScript,
  readAgentScriptsState,
  runAutoScriptForSubagent,
} from './agentScriptsManager';
import { createDiagnosticError } from './errorDiagnostics';
import {
  extractLineFragment,
  MAX_TOOL_READ_CHARS,
  workerFragmentDeduplicationCache,
  type ProvisionedWorkerContext,
} from './orchestration/contextBuilder';
import { INITIAL_PERMISSIONS } from '../src/data/rolesAndRules';
import {
  createPendingCriticalConfirmation,
  ENV_SECRET_PATH_RE,
  evaluateCriticalActionRisk,
  isOutsideProjectPath,
} from './orchestration/godModeGuard';
import { getProjectById } from './projectsManager';
import { verifyFileRemoved } from './verificationGate';
import { recordTokenUsage } from './tokenHistory';
import { locateContextSourceSegments, type ContextInspectorSnapshot, type ContextInspectorSourceSection } from './contextInspector';
import { allocateCumulativeContextTokens, tokenizeLlamaCppTokens } from './contextTokenizer';
import {
  readAgentToolPolicy,
  resolveToolAccessInMode,
} from './agentToolPolicyManager';
import {
  PROFI_HOST_SUBTOOL_IDS,
  type AgentToolPolicyDocument,
} from '../shared/contracts/agentToolPolicy';
import {
  executeRegisteredBuiltinModuleTool,
  getActiveBuiltinAgentTools,
  getModuleSystemSnapshot,
  hasRegisteredBuiltinModuleTool,
  isBuiltinModuleActive,
  isReadOnlyBuiltinModuleTool,
} from './module-system';
import {
  estimateChatMessagesTokens,
  estimateTextTokens,
  normalizeTokenBudget,
  parseContextExceededError,
} from '../src/utils/tokenEstimator';
import type {
  AgentMode,
  CriticalActionConfirmationRequest,
  CustomSubagentBlueprint,
  DiagnosticError,
  GeneralAgentAuthorityMode,
  PermissionPolicy,
  PermissionRule,
  TokenBudgetSettings,
  TeamExecutionResult,
} from '../src/types/onecore';

function summarizeSafeToolArgs(toolName: string, rawArguments: string): string {
  try {
    const parsed = JSON.parse(rawArguments) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return `Инструмент ${toolName}`;
    }
    const parts: string[] = [];
    if (typeof parsed.path === 'string' && parsed.path.trim()) {
      parts.push(`path=${parsed.path.trim().slice(0, 140)}`);
    }
    if (typeof parsed.startLine === 'number' || typeof parsed.endLine === 'number') {
      parts.push(`lines=${parsed.startLine ?? 1}..${parsed.endLine ?? 'end'}`);
    }
    if (typeof parsed.query === 'string' && parsed.query.trim()) {
      parts.push(`query="${parsed.query.trim().slice(0, 80)}"`);
    }
    if (typeof parsed.action === 'string' && parsed.action.trim()) {
      parts.push(`action=${parsed.action.trim().slice(0, 40)}`);
    }
    if (typeof parsed.command === 'string' && parsed.command.trim()) {
      parts.push(`command="${parsed.command.trim().slice(0, 90)}"`);
    }
    if (typeof parsed.name === 'string' && parsed.name.trim()) {
      parts.push(`name=${parsed.name.trim().slice(0, 80)}`);
    }
    if (typeof parsed.subagentIdOrName === 'string' && parsed.subagentIdOrName.trim()) {
      parts.push(`target=${parsed.subagentIdOrName.trim().slice(0, 80)}`);
    }
    if (typeof parsed.objective === 'string' && parsed.objective.trim()) {
      parts.push(`objective="${parsed.objective.trim().slice(0, 90)}"`);
    }
    if (typeof parsed.id === 'string' && parsed.id.trim()) {
      parts.push(`id=${parsed.id.trim().slice(0, 80)}`);
    }
    if (typeof parsed.content === 'string') {
      parts.push(`contentChars=${parsed.content.length}`);
    }
    if (parts.length > 0) return parts.join('; ');
    const keys = Object.keys(parsed).slice(0, 8);
    return keys.length > 0 ? `args: ${keys.join(', ')}` : `Вызов ${toolName} без параметров`;
  } catch {
    return `Вызов инструмента ${toolName}`;
  }
}

export class ContextSizeExceededError extends Error {
  readonly code = 'exceed_context_size_error' as const;
  readonly nPromptTokens: number | null;
  readonly nCtx: number | null;

  constructor(message: string, nPromptTokens: number | null, nCtx: number | null) {
    super(message);
    this.name = 'ContextSizeExceededError';
    this.nPromptTokens = nPromptTokens;
    this.nCtx = nCtx;
  }
}

export function shouldRejectFileMutationCompletion(input: {
  unfulfilledRequestedPaths: string[];
  hasExplicitRequestedPaths: boolean;
  writeFailureCount: number;
}): boolean {
  return input.unfulfilledRequestedPaths.length > 0 ||
    (input.writeFailureCount > 0 && !input.hasExplicitRequestedPaths);
}

export function buildFileMutationVerificationError(input: {
  requestedPaths: string[];
  unfulfilledRequestedPaths: string[];
  writeAttempted: boolean;
  failureDetails?: string;
}): Error {
  const missingPaths = input.unfulfilledRequestedPaths.length > 0
    ? input.unfulfilledRequestedPaths
    : input.requestedPaths;
  const reason = input.failureDetails?.trim()
    || (input.writeAttempted
      ? 'Инструмент записи был вызван, но запрошенное изменение не подтверждено фактической записью.'
      : 'Агент не вызвал write_project_file или edit_project_file; фактическая запись не выполнялась.');

  return new Error(
    `Verification Gate: запрошенные изменения не подтверждены фактической записью файлов${missingPaths.length ? ` (${missingPaths.join(', ')})` : ''}. ${reason}`,
  );
}

export class ToolLoopLimitError extends Error {
  readonly maxToolRounds: number;
  readonly maxToolCalls: number;
  readonly toolRoundsUsed: number;
  readonly toolCallsUsed: number;
  readonly readFilesCount: number;
  readonly writtenFilesCount: number;

  constructor(
    message: string,
    details: {
      maxToolRounds: number;
      maxToolCalls: number;
      toolRoundsUsed: number;
      toolCallsUsed: number;
      readFilesCount: number;
      writtenFilesCount: number;
    },
  ) {
    super(message);
    this.name = 'ToolLoopLimitError';
    this.maxToolRounds = details.maxToolRounds;
    this.maxToolCalls = details.maxToolCalls;
    this.toolRoundsUsed = details.toolRoundsUsed;
    this.toolCallsUsed = details.toolCallsUsed;
    this.readFilesCount = details.readFilesCount;
    this.writtenFilesCount = details.writtenFilesCount;
  }
}

type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
};

type AgentToolJournalEntry = {
  toolCallId: string;
  toolName: string;
  status: 'pending' | 'running' | 'completed' | 'uncertain';
  startedAt?: string;
  completedAt?: string;
  uncertainAt?: string;
  result?: string;
};

type AgentResumeCheckpoint = {
  kind: 'onecore-agent-resume';
  version: 1;
  phase: 'model-ready';
  safeToResume: true;
  requestFingerprint: string;
  nextRound: number;
  messages: ChatMessage[];
  toolJournal: AgentToolJournalEntry[];
  state: Record<string, unknown>;
};

function isAgentResumeCheckpoint(value: unknown): value is AgentResumeCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const checkpoint = value as Record<string, unknown>;
  if (checkpoint.kind !== 'onecore-agent-resume'
    || checkpoint.version !== 1
    || checkpoint.phase !== 'model-ready'
    || checkpoint.safeToResume !== true
    || typeof checkpoint.requestFingerprint !== 'string'
    || !Number.isInteger(checkpoint.nextRound)
    || (checkpoint.nextRound as number) < 0
    || !Array.isArray(checkpoint.messages)
    || !checkpoint.state || typeof checkpoint.state !== 'object' || Array.isArray(checkpoint.state)
    || !Array.isArray(checkpoint.toolJournal)) return false;

  const expectedToolCalls = new Set<string>();
  const expectedToolNames = new Map<string, string>();
  const completedToolMessages = new Map<string, string>();
  for (const message of checkpoint.messages as unknown[]) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
    const item = message as Record<string, unknown>;
    if (!['system', 'user', 'assistant', 'tool'].includes(String(item.role))
      || (item.content !== null && typeof item.content !== 'string')) return false;
    if (item.role === 'tool') {
      if (typeof item.content !== 'string' || typeof item.tool_call_id !== 'string' || completedToolMessages.has(item.tool_call_id)) return false;
      completedToolMessages.set(item.tool_call_id, typeof item.content === 'string' ? item.content : '');
    }
    if (item.tool_calls !== undefined) {
      if (item.role !== 'assistant' || !Array.isArray(item.tool_calls)) return false;
      for (const call of item.tool_calls) {
        if (!call || typeof call !== 'object' || Array.isArray(call)) return false;
        const toolCall = call as Record<string, unknown>;
        const fn = toolCall.function;
        if (typeof toolCall.id !== 'string' || expectedToolCalls.has(toolCall.id)
          || !fn || typeof fn !== 'object' || Array.isArray(fn)
          || typeof (fn as Record<string, unknown>).name !== 'string'
          || typeof (fn as Record<string, unknown>).arguments !== 'string') return false;
        expectedToolCalls.add(toolCall.id);
        expectedToolNames.set(toolCall.id, (fn as Record<string, unknown>).name as string);
      }
    }
  }

  if (expectedToolCalls.size !== completedToolMessages.size
    || [...expectedToolCalls].some((id) => !completedToolMessages.has(id))) return false;
  const journalIds = new Set<string>();
  const journal = checkpoint.toolJournal as unknown[];
  if (journal.length !== expectedToolCalls.size) return false;
  return journal.every((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    if (typeof item.toolCallId !== 'string'
      || !expectedToolCalls.has(item.toolCallId)
      || journalIds.has(item.toolCallId)
      || typeof item.toolName !== 'string'
      || expectedToolNames.get(item.toolCallId) !== item.toolName
      || item.status !== 'completed'
      || typeof item.startedAt !== 'string'
      || !Number.isFinite(Date.parse(item.startedAt))
      || typeof item.completedAt !== 'string'
      || !Number.isFinite(Date.parse(item.completedAt))
      || typeof item.result !== 'string') return false;
    journalIds.add(item.toolCallId);
    return true;
  });
}

type AgentProvider = {
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature?: number;
};

type AgentTool = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required: string[];
      additionalProperties: boolean;
    };
  };
};

type EffectivePermissionPolicies = {
  fsRead: PermissionPolicy;
  fsWrite: PermissionPolicy;
  subagentExec: PermissionPolicy;
  shellExec: PermissionPolicy;
  secEnv: PermissionPolicy;
  secOutside: PermissionPolicy;
};

function resolveEffectivePermissions(rawPermissions?: PermissionRule[]): EffectivePermissionPolicies {
  const map = new Map<string, PermissionPolicy>();
  for (const rule of INITIAL_PERMISSIONS) {
    map.set(rule.id, rule.policy);
  }
  if (Array.isArray(rawPermissions)) {
    for (const rule of rawPermissions) {
      if (
        rule &&
        typeof rule.id === 'string' &&
        (rule.policy === 'allow' || rule.policy === 'ask' || rule.policy === 'deny')
      ) {
        map.set(rule.id, rule.policy);
      }
    }
  }
  return {
    fsRead: map.get('perm-fs-read') ?? 'allow',
    fsWrite: map.get('perm-fs-write') ?? 'allow',
    subagentExec: map.get('perm-subagent-exec') ?? 'allow',
    shellExec: map.get('perm-shell-exec') ?? 'ask',
    secEnv: map.get('perm-sec-env') ?? 'deny',
    secOutside: map.get('perm-sec-outside') ?? 'deny',
  };
}

const WORKER_TOOL_CAPABILITY: Record<string, string> = {
  list_project_files: 'list_files',
  read_project_file: 'read_file',
  open_project_file: 'read_file',
  search_project_code: 'search_code',
  run_agent_script: 'list_files',
  list_knowledge_documents: 'read_knowledge',
  read_knowledge_document: 'read_knowledge',
  write_project_file: 'write_file_proposal',
  edit_project_file: 'write_file_proposal',
  run_project_command: 'run_command_proposal',
};

function resolveModeToolDecision(toolName: string, modePolicy: ChatModePolicy): ChatModeTriPolicy {
  switch (toolName) {
    case 'list_project_files':
    case 'search_project_code':
      return modePolicy.tools.listAndSearchFiles ? 'allow' : 'deny';
    case 'read_project_file':
      return modePolicy.tools.readProjectFiles ? 'allow' : 'deny';
    case 'open_project_file':
      return modePolicy.tools.openProjectFiles ? 'allow' : 'deny';
    case 'run_agent_script':
      return modePolicy.tools.runAgentScripts ? 'allow' : 'deny';
    case 'list_knowledge_documents':
    case 'read_knowledge_document':
      return modePolicy.tools.readKnowledgeBase ? 'allow' : 'deny';
    case 'write_project_file':
    case 'edit_project_file':
      return modePolicy.tools.writeAndEditFiles;
    case 'delete_project_file':
      return modePolicy.tools.deleteProjectFiles;
    case 'run_project_command':
      return modePolicy.tools.runTerminalCommands;
    case 'run_project_git':
      return modePolicy.tools.gitRead || modePolicy.tools.gitMutate !== 'deny' ? 'allow' : 'deny';
    case 'create_custom_subagent':
      return modePolicy.tools.createSubagents;
    case 'delegate_subagent_task':
      return modePolicy.tools.delegateSubagents;
    case 'run_approved_team_execution':
      return modePolicy.tools.teamExecution;
    case 'list_directory':
    case 'read_any_file':
    case 'write_any_file':
    case 'delete_any_file':
    case 'exec_system_command':
      return modePolicy.tools.hostSystemTools;
    default:
      if (hasRegisteredBuiltinModuleTool(toolName)) {
        return modePolicy.tools.builtinModuleTools;
      }
      return 'deny';
  }
}

export function buildTools(options: {
  projectId: string;
  knowledgeRoot?: string;
  mode: AgentMode;
  authorityMode: GeneralAgentAuthorityMode;
  permissions?: EffectivePermissionPolicies;
  canRunTeamExecution?: boolean;
  policy?: AgentToolPolicyDocument;
  chatModesConfig?: ChatModesConfig;
  allowedCapabilities?: string[];
  enforceCapabilityScope?: boolean;
  workerContextOnly?: boolean;
  roleReadOnly?: boolean;
  allowAgentScripts?: boolean;
}): AgentTool[] {
  const { projectId, knowledgeRoot, mode, authorityMode, canRunTeamExecution } = options;
  const permissions = options.permissions ?? resolveEffectivePermissions();
  const chatModesConfig = options.chatModesConfig ?? createDefaultChatModesConfig();
  const modePolicy = chatModesConfig.modes[mode];
  if (!hasAnyModeToolsEnabled(modePolicy)) return [];
  const policy = options.policy ?? readAgentToolPolicy();
  const tools: AgentTool[] = [];
  const contextModuleActive = isBuiltinModuleActive('builtin.context');
  const knowledgeModuleActive = isBuiltinModuleActive('builtin.knowledge');
  const agentsModuleActive = isBuiltinModuleActive('builtin.agents');
  const hasProject = Boolean(projectId) && contextModuleActive;
  const isGodOrPro = authorityMode === 'god' || authorityMode === 'profi';

  const canIncludeTool = (
    toolId: string,
    baselineCondition: boolean,
    opts?: { requiresProject?: boolean },
  ): boolean => {
    if (opts?.requiresProject && !hasProject) return false;
    if (resolveModeToolDecision(toolId, modePolicy) === 'deny') return false;
    const res = resolveToolAccessInMode(toolId, authorityMode, { policy });
    if (res.decision === 'deny') return false;
    if (res.overridden) {
      if (mode === 'plan') {
        if (res.allowInPlanOverridden) return Boolean(res.allowInPlan);
        return Boolean(res.allowInPlan) || baselineCondition;
      }
      return true;
    }
    if (mode === 'plan' && res.allowInPlanOverridden) {
      return Boolean(res.allowInPlan) && baselineCondition;
    }
    return baselineCondition;
  };

  const canReadProject =
    hasProject &&
    (isGodOrPro || (isProjectToolAllowed(projectId, 'read_file') && permissions.fsRead !== 'deny'));
  const canSearchProject =
    hasProject && canReadProject && (isGodOrPro || isProjectToolAllowed(projectId, 'search_code'));

  if (canIncludeTool('list_project_files', modePolicy.tools.listAndSearchFiles && canReadProject, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'list_project_files',
        description: 'List files in the connected project. Use this to discover real project paths.',
        parameters: {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false,
        },
      },
    });
  }

  if (canIncludeTool('read_project_file', modePolicy.tools.readProjectFiles && canReadProject, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'read_project_file',
        description: 'Read the actual contents of one file inside the connected project.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Project-relative file path' },
            startLine: { type: 'integer', description: 'Optional 1-based first line of the fragment' },
            endLine: { type: 'integer', description: 'Optional 1-based last line of the fragment' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    });
  }

  if (canIncludeTool('search_project_code', modePolicy.tools.listAndSearchFiles && canSearchProject, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'search_project_code',
        description: 'Search actual project files for a literal text fragment.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Text to search for' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
    });
  }

  if (knowledgeRoot && knowledgeModuleActive) {
    if (canIncludeTool('list_knowledge_documents', modePolicy.tools.readKnowledgeBase)) {
      tools.push({
        type: 'function',
        function: {
          name: 'list_knowledge_documents',
          description: 'List approved role contracts, procedures, and protocols in the ONE CORE AI knowledge base.',
          parameters: {
            type: 'object',
            properties: {},
            required: [],
            additionalProperties: false,
          },
        },
      });
    }
    if (canIncludeTool('read_knowledge_document', modePolicy.tools.readKnowledgeBase)) {
      tools.push({
        type: 'function',
        function: {
          name: 'read_knowledge_document',
          description: 'Read one approved knowledge document by its stable ID. Draft and review documents are not available for automatic use.',
          parameters: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Stable knowledge document ID from list_knowledge_documents' },
            },
            required: ['id'],
            additionalProperties: false,
          },
        },
      });
    }
  }

  const baselineTeamExec = Boolean(
    modePolicy.tools.teamExecution !== 'deny' &&
      canRunTeamExecution &&
      agentsModuleActive &&
      canReadProject &&
      (authorityMode === 'profi' || permissions.subagentExec !== 'deny'),
  );
  if (canIncludeTool('run_approved_team_execution', baselineTeamExec, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_approved_team_execution',
        description: 'Run the approved bounded team workflow for a project task. Use when the request semantically matches triggers in an approved procedure and that procedure/task requires multiple specialist handoffs or independent specialist work. Read the relevant approved procedure first; do not use for simple tasks, general conversation, or work that one specialist/deterministic tools can handle. The primary agent remains coordinator and must synthesize the verified team report.',
        parameters: {
          type: 'object',
          properties: {
            objective: { type: 'string', description: 'The exact project objective, constraints, and expected outcome for the team.' },
          },
          required: ['objective'],
          additionalProperties: false,
        },
      },
    });
  }

  // Standard PLAN callers expect strictly the 5 base read/knowledge tools unless policy explicitly allows others in PLAN.
  const standardPlanBaselineGate = isGodOrPro || mode !== 'plan';

  if (
    canIncludeTool(
      'run_agent_script',
      modePolicy.tools.runAgentScripts && (standardPlanBaselineGate || Boolean(options.allowAgentScripts)) && canReadProject,
      { requiresProject: true },
    )
  ) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_agent_script',
        description:
          'Run a fast deterministic read-only project script (inventory, symbol map, context pack, config audit, diagnostics) so Researcher/subagents return filtered evidence without wasting turns.',
        parameters: {
          type: 'object',
          properties: {
            scriptId: {
              type: 'string',
              description: 'Optional script ID (e.g. script-project-discovery, script-symbol-map, script-context-pack) or "auto"',
            },
            query: {
              type: 'string',
              description: 'Optional keyword/symbol filter to narrow the script output',
            },
          },
          required: [],
          additionalProperties: false,
        },
      },
    });
  }

  if (
    canIncludeTool(
      'open_project_file',
      modePolicy.tools.openProjectFiles && standardPlanBaselineGate && canReadProject,
      { requiresProject: true },
    )
  ) {
    tools.push({
      type: 'function',
      function: {
        name: 'open_project_file',
        description: 'Open and inspect a project file in the workspace editor while returning its content to you.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Project-relative file path to open and read' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    });
  }

  const canWriteProject =
    hasProject &&
    modePolicy.tools.writeAndEditFiles !== 'deny' &&
    (authorityMode === 'profi' ||
      (permissions.fsWrite !== 'deny' && (isGodOrPro || isProjectToolAllowed(projectId, 'write_file'))));

  if (canIncludeTool('write_project_file', canWriteProject, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'write_project_file',
        description:
          'Create a new file, overwrite an existing file, or append a chunk (append: true) inside the connected project on disk with automatic /undo checkpoint. Keep each single call compact (~8-12 KB / ~150-250 lines max) to avoid output truncation; for large files (like full HTML pages), write the first chunk with append: false and append subsequent parts with append: true. For targeted replacements, prefer edit_project_file.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Project-relative file path' },
            content: { type: 'string', description: 'File content or chunk to append when append=true' },
            append: { type: 'boolean', description: 'Optional: set true to append content to the end of an existing file instead of overwriting' },
            summary: { type: 'string', description: 'Short change summary' },
          },
          required: ['path', 'content'],
          additionalProperties: false,
        },
      },
    });
  }

  if (canIncludeTool('edit_project_file', canWriteProject, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'edit_project_file',
        description:
          'Apply a targeted exact text replacement (oldText -> newText) inside an existing project file without rewriting the whole file. Preserves SHA-256 verification and /undo checkpoint.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Project-relative file path' },
            oldText: { type: 'string', description: 'Exact existing text fragment to replace' },
            newText: { type: 'string', description: 'Replacement text' },
            replaceAll: { type: 'boolean', description: 'Replace all occurrences instead of requiring a unique match' },
            summary: { type: 'string', description: 'Short change summary' },
          },
          required: ['path', 'oldText', 'newText'],
          additionalProperties: false,
        },
      },
    });
  }

  if (canIncludeTool('delete_project_file', modePolicy.tools.deleteProjectFiles !== 'deny' && isGodOrPro && hasProject, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'delete_project_file',
        description: 'Delete a project file. In GOD mode or confirm policy, pauses for explicit user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Project-relative file path to delete' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    });
  }

  const canRunShellTool =
    hasProject &&
    modePolicy.tools.runTerminalCommands !== 'deny' &&
    (authorityMode === 'profi' ||
      authorityMode === 'god' ||
      (isProjectToolAllowed(projectId, 'run_command') && permissions.shellExec !== 'deny'));

  if (canIncludeTool('run_project_command', canRunShellTool, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_project_command',
        description:
          'Execute a terminal command inside the project folder. Never restart or stop the running OneCoreAI app/server or reload its browser during the active task; restart commands are blocked because they interrupt this generation. In GOD mode or when policy requires confirm, pauses for user confirmation before running.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Shell command to execute' },
          },
          required: ['command'],
          additionalProperties: false,
        },
      },
    });
  }

  const baselineGitAllowed =
    hasProject &&
    (modePolicy.tools.gitRead || modePolicy.tools.gitMutate !== 'deny') &&
    (isGodOrPro || isProjectToolAllowed(projectId, 'git'));
  if (canIncludeTool('run_project_git', baselineGitAllowed, { requiresProject: true })) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_project_git',
        description: 'Run Git action in project (status, diff, log, commit, fetch, push, init). Mutating Git actions pause for user confirmation when required by policy.',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', description: 'status | diff | log | commit | fetch | push | init' },
            message: { type: 'string', description: 'Commit message when action=commit' },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
    });
  }

  const canUseSubagentsBase =
    !options.workerContextOnly &&
    agentsModuleActive &&
    (authorityMode === 'profi' || permissions.subagentExec !== 'deny');

  if (canIncludeTool('create_custom_subagent', canUseSubagentsBase && modePolicy.tools.createSubagents !== 'deny')) {
    tools.push({
      type: 'function',
      function: {
        name: 'create_custom_subagent',
        description:
          'Create a specialized subagent with exact purpose, instructions, and capabilities (including write_file with readOnly: false for creating and saving files).',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Short descriptive name for the subagent' },
            purpose: { type: 'string', description: 'Role purpose and responsibility' },
            instructions: { type: 'string', description: 'Exact execution instructions for this subagent' },
            allowedCapabilities: {
              type: 'array',
              items: { type: 'string' },
              description: 'Capabilities: list_files, read_file, search_code, read_knowledge, write_file',
            },
            readOnly: { type: 'boolean', description: 'Set to false when granting write_file to create/save files; true for analysis only' },
          },
          required: ['name', 'purpose', 'instructions'],
          additionalProperties: false,
        },
      },
    });
  }

  if (canIncludeTool('delegate_subagent_task', canUseSubagentsBase && modePolicy.tools.delegateSubagents !== 'deny')) {
    tools.push({
      type: 'function',
      function: {
        name: 'delegate_subagent_task',
        description: 'Assign an intermediate task (e.g., creating and saving a code file) to a subagent and wait in real time for its verified execution result.',
        parameters: {
          type: 'object',
          properties: {
            subagentIdOrName: { type: 'string', description: 'ID or exact name of the custom subagent' },
            objective: { type: 'string', description: 'Exact task prompt and acceptance criteria for the subagent' },
          },
          required: ['subagentIdOrName', 'objective'],
          additionalProperties: false,
        },
      },
    });
  }

  const profiHostToolDefs: Record<(typeof PROFI_HOST_SUBTOOL_IDS)[number], AgentTool> = {
    list_directory: {
      type: 'function',
      function: {
        name: 'list_directory',
        description: 'System host tool: list entries in any absolute or relative filesystem directory.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute or project-relative directory path' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    },
    read_any_file: {
      type: 'function',
      function: {
        name: 'read_any_file',
        description: 'System host tool: read any readable file on the host filesystem.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute or project-relative file path' },
            startLine: { type: 'integer', description: 'Optional 1-based start line' },
            endLine: { type: 'integer', description: 'Optional 1-based end line' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    },
    write_any_file: {
      type: 'function',
      function: {
        name: 'write_any_file',
        description: 'System host tool: write or append (append: true) any file on the host filesystem. For large files (>10 KB), split across calls using append: true.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute or project-relative file path' },
            content: { type: 'string', description: 'File content or chunk to append when append=true' },
            append: { type: 'boolean', description: 'Optional: set true to append content instead of overwriting' },
          },
          required: ['path', 'content'],
          additionalProperties: false,
        },
      },
    },
    delete_any_file: {
      type: 'function',
      function: {
        name: 'delete_any_file',
        description: 'System host tool: delete any file on the host filesystem.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Absolute or project-relative file path' },
          },
          required: ['path'],
          additionalProperties: false,
        },
      },
    },
    exec_system_command: {
      type: 'function',
      function: {
        name: 'exec_system_command',
        description: 'System host tool: run any OS shell command directly.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'OS shell command' },
            cwd: { type: 'string', description: 'Optional working directory' },
          },
          required: ['command'],
          additionalProperties: false,
        },
      },
    },
  };

  for (const hostToolId of PROFI_HOST_SUBTOOL_IDS) {
    if (
      modePolicy.tools.hostSystemTools !== 'deny' &&
      canIncludeTool(hostToolId, authorityMode === 'profi' || mode !== 'act')
    ) {
      if (authorityMode === 'profi' || resolveToolAccessInMode(hostToolId, authorityMode, { policy }).decision !== 'deny') {
        tools.push(profiHostToolDefs[hostToolId]);
      }
    }
  }

  if (modePolicy.tools.builtinModuleTools !== 'deny') {
    const moduleTools = getActiveBuiltinAgentTools({ mode: 'act', authorityMode });
    for (const modTool of moduleTools) {
      const modPolicy = resolveToolAccessInMode(modTool.function.name, authorityMode, { policy });
      if (modPolicy.decision === 'deny') continue;
      if (!tools.some((t) => t.function.name === modTool.function.name)) {
        tools.push(modTool);
      }
    }
  }

  const roleScopedTools = options.roleReadOnly
    ? tools.filter((tool) => {
        const name = tool.function.name;
        return !(
          /^(?:write|edit|delete|remove)(?:_|$)/i.test(name) ||
          ['run_project_command', 'run_project_git', 'exec_system_command', 'create_custom_subagent', 'delegate_subagent_task', 'run_approved_team_execution'].includes(name)
        );
      })
    : tools;
  if (!options.enforceCapabilityScope) return roleScopedTools;
  const allowedCapabilities = new Set(options.allowedCapabilities ?? []);
  return roleScopedTools.filter((tool) => {
    const requiredCapability = WORKER_TOOL_CAPABILITY[tool.function.name];
    return Boolean(requiredCapability && allowedCapabilities.has(requiredCapability));
  });
}

function normalizeProjectRelPathCandidate(projectId: string, rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!trimmed || path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || trimmed.includes('..')) {
    return trimmed;
  }
  const project = getProjectById(projectId);
  if (!project?.folderPath || !fs.existsSync(project.folderPath)) return trimmed;

  try {
    const direct = safeResolveInside(project.folderPath, trimmed);
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
      return trimmed;
    }
  } catch {
    return trimmed;
  }

  // If the model passed only a filename (e.g. "App.tsx") or slight path mismatch, resolve unique basename match inside the project.
  const files = listProjectFiles(projectId);
  const lower = trimmed.toLowerCase();
  const exactInsensitive = files.find((f) => f.path.toLowerCase() === lower);
  if (exactInsensitive) return exactInsensitive.path;

  if (!trimmed.includes('/')) {
    const byBasename = files.filter((f) => f.name.toLowerCase() === lower);
    if (byBasename.length === 1) {
      return byBasename[0].path;
    }
  }

  return trimmed;
}

function getFileCacheVersion(fullPath: string): { version: string; sizeBytes: number } {
  const stat = fs.statSync(fullPath);
  if (!stat.isFile()) throw new Error('Указанный путь не является файлом.');
  return {
    version: [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'),
    sizeBytes: stat.size,
  };
}

function recordSessionFileCacheEvent(
  event: 'FILE_CACHE_HIT' | 'FILE_CACHE_INVALIDATED' | 'FILE_CACHE_REFRESHED',
  sessionId: string,
  scopeId: string,
  filePath: string,
  projectId?: string,
): void {
  recordAgentEvent({
    category: 'project',
    level: 'info',
    status: 'completed',
    title: event,
    summary: event === 'FILE_CACHE_HIT'
      ? `Повторно использовано содержимое файла ${filePath}`
      : event === 'FILE_CACHE_INVALIDATED'
        ? `Кэш файла ${filePath} признан устаревшим`
        : `Кэш файла ${filePath} обновлён`,
    source: 'agent-session-file-cache',
    ...(projectId ? { projectId } : {}),
    sessionId,
    details: { event, scopeId, filePath },
  });
}

function invalidateSessionFileCache(
  sessionId: string | undefined,
  scopeId?: string,
  normalizedPath?: string,
  projectId?: string,
): void {
  if (!sessionId) return;
  const removed = workerFragmentDeduplicationCache.invalidateSessionFileContent(sessionId, scopeId, normalizedPath);
  if (removed > 0) {
    recordSessionFileCacheEvent('FILE_CACHE_INVALIDATED', sessionId, scopeId ?? 'session', normalizedPath ?? '*', projectId);
  }
}

function readProjectFileForSession(
  projectId: string,
  relPath: string,
  sessionId: string | undefined,
  signal: AbortSignal | undefined,
  bypassProjectGate: boolean,
): { path: string; content: string; sizeBytes: number; sha256: string; sessionCacheHit: boolean } {
  const readFromDisk = () => {
    if (bypassProjectGate) {
      const result = readProjectFileWithoutGate(projectId, relPath, signal);
      return {
        ...result,
        sha256: createHash('sha256').update(result.content, 'utf-8').digest('hex'),
        sessionCacheHit: false,
      };
    }

    const result = readProjectFile(projectId, relPath, signal);
    return {
      ...result,
      sha256: result.sha256,
      sessionCacheHit: false,
    };
  };
  if (!sessionId) return readFromDisk();

  const project = getProjectById(projectId);
  if (!project?.folderPath) return readFromDisk();
  let normalizedPath: string;
  let fullPath: string;
  let before: { version: string; sizeBytes: number };
  try {
    fullPath = safeResolveInside(project.folderPath, relPath);
    normalizedPath = path.relative(project.folderPath, fullPath).split(path.sep).join('/');
    before = getFileCacheVersion(fullPath);
  } catch {
    return readFromDisk();
  }
  if (before.sizeBytes > 2 * 1024 * 1024) return readFromDisk();

  const scopeId = `project:${projectId}`;
  const cached = workerFragmentDeduplicationCache.getSessionFileContent({
    sessionId,
    scopeId,
    normalizedPath,
    version: before.version,
  });
  if (cached.status === 'hit' && cached.content !== undefined && cached.contentHash) {
    recordSessionFileCacheEvent('FILE_CACHE_HIT', sessionId, scopeId, normalizedPath, projectId);
    return {
      path: normalizedPath,
      content: cached.content,
      sizeBytes: cached.sizeBytes ?? Buffer.byteLength(cached.content, 'utf-8'),
      sha256: cached.contentHash,
      sessionCacheHit: true,
    };
  }
  if (cached.status === 'stale') {
    recordSessionFileCacheEvent('FILE_CACHE_INVALIDATED', sessionId, scopeId, normalizedPath, projectId);
  }

  const result = readFromDisk();
  try {
    const after = getFileCacheVersion(fullPath);
    if (after.version === before.version && after.sizeBytes <= 2 * 1024 * 1024) {
      workerFragmentDeduplicationCache.setSessionFileContent({
        sessionId,
        scopeId,
        normalizedPath,
        version: after.version,
        content: result.content,
        contentHash: result.sha256,
      });
      if (cached.status === 'stale') {
        recordSessionFileCacheEvent('FILE_CACHE_REFRESHED', sessionId, scopeId, normalizedPath, projectId);
      }
    }
  } catch {
    // The file disappeared or became inaccessible while being read; do not cache it.
  }
  return result;
}

function readInitialProjectContext(
  projectId: string,
  signal?: AbortSignal,
  bypassProjectGate = false,
  maxTotalChars = 12000,
  listedFiles?: ReturnType<typeof listProjectFiles>,
  options?: { maxListedFiles?: number; unlimitedChars?: boolean },
): { context: string; readFiles: string[] } {
  if (!projectId) {
    return { context: 'Активный проект не подключён.', readFiles: [] };
  }
  if (!bypassProjectGate) {
    assertProjectToolAllowed(projectId, 'read_file');
  }
  if (signal?.aborted) throw new Error('Подготовка контекста отменена.');

  // Initial discovery is intentionally metadata-only. The model or a delegated
  // researcher chooses which files to read after seeing the verified inventory.
  const files = listedFiles ?? listProjectFiles(projectId);
  const totalBudgetChars = options?.unlimitedChars
    ? Number.POSITIVE_INFINITY
    : Math.max(1000, maxTotalChars);
  const maxListedFiles = options?.maxListedFiles ?? 160;
  const listedPaths: string[] = [];
  let usedChars = 0;
  for (const entry of files) {
    if (signal?.aborted) throw new Error('Подготовка контекста отменена.');
    if (Number.isFinite(maxListedFiles) && listedPaths.length >= maxListedFiles) break;
    const line = entry.path;
    if (Number.isFinite(totalBudgetChars) && usedChars + line.length + 1 > totalBudgetChars) break;
    listedPaths.push(line);
    usedChars += line.length + 1;
  }

  const context = files.length > 0
    ? [
        `Файлов в проекте: ${files.length}. В начальный контекст включены только пути (${listedPaths.length}); содержимое файлов не читалось.`,
        'Это проверенный инвентарь. Не выдумывай пути. Сначала определи нужные файлы по задаче, затем прочитай только необходимые.',
        ...listedPaths,
      ].join('\n')
    : 'В подключённом проекте не найдено файлов.';
  return { context, readFiles: [] };
}
function readProjectFileWithoutGate(
  projectId: string,
  relPath: string,
  signal?: AbortSignal,
): { path: string; content: string; sizeBytes: number } {
  if (signal?.aborted) throw new Error('Запрос отменён до завершения чтения файла.');
  const project = getProjectById(projectId);
  if (!project || !project.folderPath || !fs.existsSync(project.folderPath)) {
    throw new Error(`Папка проекта недоступна: ${projectId}`);
  }
  const full = safeResolveInside(project.folderPath, relPath);
  const stat = fs.statSync(full);
  if (!stat.isFile()) throw new Error(`Указанный путь не является файлом проекта: ${relPath}`);
  const sysCfg = readCurrentSystemConfig();
  if (!sysCfg.unlimited.maxProjectReadFileBytes && stat.size > sysCfg.maxProjectReadFileBytes) {
    throw new Error(`Файл слишком большой для чтения в контекст (${stat.size} байт)`);
  }
  const content = fs.readFileSync(full, 'utf-8');
  const normalizedPath = path.relative(project.folderPath, full).split(path.sep).join('/');
  return { path: normalizedPath, content, sizeBytes: stat.size };
}

function isMalformedToolCallResponseError(rawError: string): boolean {
  return /failed to parse tool call arguments as json|json\.exception\.parse_error|invalid string:\s*missing closing quote|unterminated string in json|unexpected end of json/i.test(
    rawError,
  );
}

export class ToolArgumentsParseError extends Error {
  readonly detail: string;
  readonly truncated: boolean;
  readonly finishReason: string | null;
  readonly extractedPath: string | null;
  readonly generatedChars: number;
  readonly tailSnippet: string;

  constructor(
    message: string,
    meta: {
      detail: string;
      truncated: boolean;
      finishReason: string | null;
      extractedPath: string | null;
      generatedChars: number;
      tailSnippet: string;
    },
  ) {
    super(message);
    this.name = 'ToolArgumentsParseError';
    this.detail = meta.detail;
    this.truncated = meta.truncated;
    this.finishReason = meta.finishReason;
    this.extractedPath = meta.extractedPath;
    this.generatedChars = meta.generatedChars;
    this.tailSnippet = meta.tailSnippet;
  }
}

function stripJsonCodeFences(input: string): string {
  const trimmed = input.trim();
  const match = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

function tryParsePlainObject(candidate: string): Record<string, unknown> | null {
  try {
    let parsed: unknown = JSON.parse(candidate);
    if (typeof parsed === 'string') {
      const inner = parsed.trim();
      if (inner.startsWith('{') && inner.endsWith('}')) {
        parsed = JSON.parse(inner);
      }
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Let callers attempt safe structural repair.
  }
  return null;
}

function escapeControlCharsAndTrailingCommas(raw: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      if (code < 0x20) {
        out += `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') {
        inString = true;
        out += ch;
        continue;
      }
      if (ch === ',') {
        let j = i + 1;
        while (j < raw.length && /\s/.test(raw[j])) j += 1;
        if (raw[j] === '}' || raw[j] === ']') {
          continue;
        }
      }
      out += ch;
    }
  }
  return out;
}

function escapeInnerQuotesInCompleteObject(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return raw;

  let out = '';
  let inString = false;
  let stringIsValue = false;
  let expectingValue = false;
  let escaped = false;

  const isFollowingKeyOrClose = (afterQuoteIdx: number): boolean => {
    let j = afterQuoteIdx;
    while (j < trimmed.length && /\s/.test(trimmed[j])) j += 1;
    if (j >= trimmed.length) return false;
    if (trimmed[j] === '}') {
      let k = j + 1;
      while (k < trimmed.length && /\s/.test(trimmed[k])) k += 1;
      return k >= trimmed.length;
    }
    if (trimmed[j] !== ',') return false;
    let k = j + 1;
    while (k < trimmed.length && /\s/.test(trimmed[k])) k += 1;
    if (trimmed[k] !== '"') return false;
    const rest = trimmed.slice(k);
    return /^"[a-zA-Z0-9_]{1,48}"\s*:/.test(rest);
  };

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        if (!stringIsValue) {
          inString = false;
          out += ch;
          continue;
        }
        if (isFollowingKeyOrClose(i + 1)) {
          inString = false;
          stringIsValue = false;
          out += ch;
          continue;
        }
        out += '\\"';
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') {
        inString = true;
        stringIsValue = expectingValue;
        expectingValue = false;
        out += ch;
        continue;
      }
      if (ch === ':') {
        expectingValue = true;
      } else if (ch === ',' || ch === '{') {
        expectingValue = false;
      }
      out += ch;
    }
  }
  return out;
}

function inspectMalformedToolArguments(raw: string, finishReason?: string | null): {
  truncated: boolean;
  extractedPath: string | null;
  tailSnippet: string;
} {
  let inString = false;
  let escaped = false;
  let braceDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      braceDepth += 1;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
    } else if (ch === '[') {
      bracketDepth += 1;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
    }
  }

  let extractedPath: string | null = null;
  const pathMatch = /"path"\s*:\s*"((?:\\.|[^"\\]){1,600})"/.exec(raw);
  if (pathMatch) {
    try {
      const decoded = JSON.parse(`"${pathMatch[1]}"`) as unknown;
      if (typeof decoded === 'string' && decoded.trim()) {
        extractedPath = decoded.trim();
      }
    } catch {
      extractedPath = pathMatch[1].trim() || null;
    }
  }

  const tailSnippet = raw
    .slice(-140)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const truncated =
    finishReason === 'length' ||
    inString ||
    braceDepth > 0 ||
    bracketDepth > 0;

  return { truncated, extractedPath, tailSnippet };
}

function sanitizeHistoryToolArguments(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '{}';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return trimmed;
    }
    return JSON.stringify({ _rawArguments: trimmed.slice(0, 400) });
  } catch {
    const repaired = tryParsePlainObject(escapeControlCharsAndTrailingCommas(stripJsonCodeFences(trimmed)));
    if (repaired) return JSON.stringify(repaired);
    const meta = inspectMalformedToolArguments(trimmed);
    return JSON.stringify({
      _malformedArguments: true,
      ...(meta.extractedPath ? { path: meta.extractedPath } : {}),
      _truncated: meta.truncated,
      _length: trimmed.length,
      _preview: trimmed.slice(0, 400),
    });
  }
}

export function parseToolCallArguments(
  raw: string,
  options?: { finishReason?: string | null; toolName?: string },
): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const finishReason = options?.finishReason ?? null;
  const unwrapped = stripJsonCodeFences(trimmed);

  const direct = tryParsePlainObject(unwrapped);
  if (direct) return direct;

  if (finishReason !== 'length') {
    const controlNormalized = escapeControlCharsAndTrailingCommas(unwrapped);
    const controlRepaired = tryParsePlainObject(controlNormalized);
    if (controlRepaired) return controlRepaired;

    const quoteRepaired = tryParsePlainObject(escapeInnerQuotesInCompleteObject(controlNormalized));
    if (quoteRepaired) return quoteRepaired;
  }

  let detail = 'invalid JSON';
  try {
    const parsed: unknown = JSON.parse(unwrapped);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Аргументы инструмента должны быть JSON-объектом.');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof Error && err.message === 'Аргументы инструмента должны быть JSON-объектом.') {
      throw err;
    }
    detail = err instanceof Error ? err.message : String(err);
  }

  const inspection = inspectMalformedToolArguments(unwrapped, finishReason);
  const isTruncated =
    inspection.truncated || /unterminated string|unexpected end of json|end of json input/i.test(detail);

  const message = isTruncated
    ? `Некорректный JSON в аргументах инструмента (${detail}). Генерация была обрезана по длине${inspection.extractedPath ? ` при записи «${inspection.extractedPath}»` : ''} (передано ${trimmed.length} симв.${finishReason === 'length' ? ', finish_reason=length' : ''}). Не передавай весь большой файл одним вызовом: запиши начало (~8–12 КБ / 150–250 строк) через write_project_file, а продолжение добавляй частями через write_project_file с append: true (или edit_project_file).`
    : `Некорректный JSON в аргументах инструмента (${detail}). Проверь экранирование кавычек (\\") и переносов строк (\\n) в JSON; для больших файлов запиши базовый каркас через write_project_file и дополняй фрагментами через write_project_file (append: true) или edit_project_file.`;

  throw new ToolArgumentsParseError(message, {
    detail,
    truncated: isTruncated,
    finishReason,
    extractedPath: inspection.extractedPath,
    generatedChars: trimmed.length,
    tailSnippet: inspection.tailSnippet,
  });
}

function parseArguments(
  raw: string,
  options?: { finishReason?: string | null; toolName?: string },
): Record<string, unknown> {
  return parseToolCallArguments(raw, options);
}

export async function execSystemCommandDirect(
  command: string,
  cwdInput?: string,
  timeoutMs: number | null = 30000,
  signal?: AbortSignal,
): Promise<{ command: string; cwd: string; stdout: string; stderr: string; exitCode: number }> {
  const raw = command.trim();
  if (!raw) throw new Error('Пустая команда для выполнения.');
  const cwd = cwdInput?.trim() ? path.resolve(cwdInput.trim()) : os.homedir();
  if (!fs.existsSync(cwd)) throw new Error(`Рабочий каталог не существует: ${cwd}`);
  if (signal?.aborted) {
    return { command: raw, cwd, stdout: '', stderr: '', exitCode: 130 };
  }

  return new Promise((resolve) => {
    const isWin = os.platform() === 'win32';
    const shellBin = isWin ? 'powershell.exe' : '/bin/sh';
    const shellArgs = isWin ? ['-NoProfile', '-Command', raw] : ['-c', raw];

    const child = spawn(shellBin, shellArgs, {
      cwd,
      env: buildSanitizedChildEnv(process.env),
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let finished = false;
    let timedOut = false;
    let cancelled = false;
    let escalationTimer: NodeJS.Timeout | undefined;
    let forceResolveTimer: NodeJS.Timeout | undefined;
    let timer: NodeJS.Timeout | undefined;

    const cleanupTimers = () => {
      if (timer) clearTimeout(timer);
      if (escalationTimer) {
        clearTimeout(escalationTimer);
        escalationTimer = undefined;
      }
      if (forceResolveTimer) {
        clearTimeout(forceResolveTimer);
        forceResolveTimer = undefined;
      }
    };

    const finish = (exitCode: number) => {
      if (finished) return;
      finished = true;
      cleanupTimers();
      signal?.removeEventListener('abort', onAbort);
      const effectiveExitCode = timedOut ? 124 : cancelled ? 130 : exitCode;
      const effectiveStderr = timedOut
        ? `${stderr}\nТаймаут выполнения (${timeoutMs} мс)`.trim()
        : stderr.trimEnd();
      resolve({
        command: raw,
        cwd,
        stdout: stdout.trimEnd(),
        stderr: effectiveStderr,
        exitCode: effectiveExitCode,
      });
    };

    const terminateProcessTree = (force = false) => {
      const pid = child.pid;
      if (!pid) {
        try {
          child.kill(force ? 'SIGKILL' : 'SIGTERM');
        } catch {
          // ignore
        }
        return;
      }

      if (isWin) {
        execFile('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], () => undefined);
      } else {
        try {
          process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
        } catch {
          try {
            child.kill(force ? 'SIGKILL' : 'SIGTERM');
          } catch {
            // ignore
          }
        }
      }

      if (!force && !escalationTimer) {
        escalationTimer = setTimeout(() => {
          terminateProcessTree(true);
          if (!forceResolveTimer) {
            forceResolveTimer = setTimeout(() => finish(timedOut ? 124 : 130), 750);
          }
        }, 1500);
      }
    };

    const onAbort = () => {
      cancelled = true;
      terminateProcessTree(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    timer = timeoutMs === null ? undefined : setTimeout(() => {
      timedOut = true;
      terminateProcessTree(false);
    }, timeoutMs);

    if (signal?.aborted) onAbort();
    child.once('spawn', () => {
      if (cancelled || timedOut) terminateProcessTree(false);
    });

    const sysCfg = readCurrentSystemConfig();
    const maxOutputBuffer = sysCfg.unlimited.maxCommandOutputChars
      ? Number.POSITIVE_INFINITY
      : Math.max(128 * 1024, sysCfg.maxCommandOutputChars * 2);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < maxOutputBuffer) stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < maxOutputBuffer) stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      stderr = `${stderr}\n${err.message}`.trim();
      finish(127);
    });
    child.on('close', (code) => {
      finish(code ?? 1);
    });
  });
}

export async function runScopedSubagentTurn(input: {
  blueprint: CustomSubagentBlueprint;
  objective: string;
  projectId: string;
  knowledgeRoot?: string;
  provider: AgentProvider;
  providerId?: string;
  providerFallbacks?: Array<{ providerId: string; baseUrl: string; apiKey: string; model: string; temperature?: number }>;
  mode: AgentMode;
  authorityMode: GeneralAgentAuthorityMode;
  permissions: EffectivePermissionPolicies;
  chatModesConfig?: ChatModesConfig;
  pendingConfirmations: CriticalActionConfirmationRequest[];
  operationId?: string;
  correlationId?: string;
  sessionId?: string;
  messageId?: string;
  signal?: AbortSignal;
  systemConfig: SystemConfig;
}): Promise<{
  summary: string;
  readFiles: string[];
  writtenFiles: string[];
  searchedFiles: string[];
  status: 'completed' | 'failed';
  subagentOperationId: string;
  durationMs: number;
  modelRounds: number;
  toolCalls: number;
}> {
  const {
    blueprint,
    objective,
    projectId,
    knowledgeRoot,
    provider,
    providerId,
    providerFallbacks = [],
    mode,
    authorityMode,
    permissions,
    chatModesConfig: rawChatModesConfig,
    pendingConfirmations,
    operationId,
    correlationId,
    sessionId,
    messageId,
    signal,
    systemConfig,
  } = input;
  const chatModesConfig = rawChatModesConfig ?? createDefaultChatModesConfig();
  const modePolicy = chatModesConfig.modes[mode];
  const subOpId = `subagent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const effectiveCorrelationId = correlationId || operationId || subOpId;
  const subStartedAt = Date.now();
  let subModelRounds = 0;
  let toolCallsUsed = 0;

  if (operationId) {
    recordAgentEvent({
      category: 'agent',
      level: 'info',
      status: 'completed',
      title: `Передача управления субагенту: ${blueprint.name}`,
      summary: objective.slice(0, 180),
      source: 'general-agent-orchestrator',
      projectId: projectId || undefined,
      operationId,
      correlationId: effectiveCorrelationId,
      sessionId,
      messageId,
      durationMs: 0,
      details: {
        subagentId: blueprint.id,
        subagentOperationId: subOpId,
        readOnly: blueprint.readOnly,
      },
      trace: {
        stageId: `subagent-handoff-${subOpId}`,
        stageLabel: `Передача субагенту: ${blueprint.name}`,
        actorType: 'agent',
        actorId: 'general-agent',
        operationKind: 'agent',
        stepKind: 'subagent-handoff',
        handoffTarget: blueprint.name,
        handoffReason: objective.slice(0, 140),
        inputSummary: `capabilities: ${blueprint.allowedCapabilities.join(', ') || 'read-only'}`,
      },
    });
  }

  recordAgentEvent({
    category: 'subagent',
    level: 'info',
    status: 'running',
    title: `Субагент: ${blueprint.name}`,
    summary: `Выполнение задачи: ${objective.slice(0, 180)}`,
    source: 'general-agent-orchestrator',
    projectId: projectId || undefined,
    operationId: subOpId,
    parentOperationId: operationId,
    correlationId: effectiveCorrelationId,
    sessionId,
    messageId,
    details: {
      subagentId: blueprint.id,
      readOnly: blueprint.readOnly,
      capabilities: blueprint.allowedCapabilities.join(', '),
    },
    trace: {
      stageId: 'subagent-execution',
      stageLabel: `Субагент: ${blueprint.name}`,
      actorType: 'agent',
      actorId: blueprint.id,
      operationKind: 'subagent',
      providerId,
      modelId: provider.model,
      handoffTarget: blueprint.name,
      inputSummary: objective.slice(0, 160),
    },
  });

  try {
    const allowedSet = new Set(blueprint.allowedCapabilities);
    const canSubagentWrite =
      !blueprint.readOnly &&
      allowedSet.has('write_file') &&
      modePolicy.tools.writeAndEditFiles !== 'deny';
    const subTools = buildTools({
      projectId,
      knowledgeRoot,
      mode,
      authorityMode: authorityMode === 'profi' ? 'profi' : authorityMode === 'god' ? 'god' : 'standard',
      permissions,
      chatModesConfig,
      allowAgentScripts: true,
    }).filter((tool) => {
      const n = tool.function.name;
      if (n === 'list_project_files') return allowedSet.has('list_files') || allowedSet.has('read_file');
      if (n === 'read_project_file') return allowedSet.has('read_file');
      if (n === 'search_project_code') return allowedSet.has('search_code');
      if (n === 'run_agent_script') return allowedSet.has('list_files') || allowedSet.has('search_code') || allowedSet.has('read_file');
      if (n === 'list_knowledge_documents' || n === 'read_knowledge_document') return allowedSet.has('read_knowledge');
      if (n === 'write_project_file') return canSubagentWrite;
      return false;
    });

    const baseUrl = provider.baseUrl.trim().replace(/\/+$/, '');
    const subMessages: ChatMessage[] = [
      {
        role: 'system',
        content:
          `Кастомный субагент: ${blueprint.name}\n` +
          `Ты — специализированный субагент «${blueprint.name}», созданный Основным агентом.\n` +
          `Назначение: ${blueprint.purpose}\n` +
          `Твои права (capabilities): ${blueprint.allowedCapabilities.join(', ') || 'read-only анализ'}\n` +
          `Режим: ${canSubagentWrite ? 'исполнительный с записью файлов (используй write_project_file; крупные файлы > ~10 КБ разбивай на части с append: true)' : blueprint.readOnly ? 'строго read-only' : 'анализ без прав записи'}\n` +
          `Точные инструкции:\n${blueprint.instructions}\n\n` +
          'Выполняй только порученную задачу. Опирайся исключительно на реальные результаты инструментов. Если нужно создать или сохранить файл и доступен write_project_file — запиши файл на диск и верни подтверждённый путь. Крупные файлы (> ~10–12 КБ / > ~200 строк) записывай по частям: сначала первую часть с append: false, затем продолжение с append: true.',
      },
      { role: 'user', content: objective },
    ];

    const subReadFiles = new Set<string>();
    const subWrittenFiles = new Set<string>();
    const subSearchedFiles = new Set<string>();

    if (
      projectId &&
      (allowedSet.has('list_files') || allowedSet.has('search_code') || allowedSet.has('read_file')) &&
      (authorityMode === 'god' || authorityMode === 'profi' || (permissions.fsRead !== 'deny' && isProjectToolAllowed(projectId, 'read_file')))
    ) {
      const autoScriptResult = runAutoScriptForSubagent({
        agentRoleOrName: blueprint.name,
        agentAliases: [blueprint.id, blueprint.purpose],
        objective,
        projectId,
        signal,
      });
      if (autoScriptResult?.ok) {
        autoScriptResult.matchedFiles.forEach((p) => subSearchedFiles.add(p));
        subMessages.push({
          role: 'system',
          content:
            `[Автоматический скрипт исследователя «${autoScriptResult.scriptName}» (${autoScriptResult.durationMs} мс)]\n` +
            `Сводка: ${autoScriptResult.summary}\n` +
            `Отфильтруй эти факты под задачу и при необходимости точечно дочитай ключевые файлы через read_project_file:\n` +
            autoScriptResult.output,
        });
        recordAgentEvent({
          category: 'tool',
          level: 'info',
          status: 'completed',
          title: `Pocket Script: ${autoScriptResult.scriptName}`,
          summary: autoScriptResult.summary,
          source: 'agent-scripts',
          projectId: projectId || undefined,
          operationId: subOpId,
          parentOperationId: operationId,
          correlationId: effectiveCorrelationId,
          sessionId,
          messageId,
          durationMs: autoScriptResult.durationMs,
          details: {
            scriptId: autoScriptResult.scriptId,
            matchedFiles: autoScriptResult.matchedFiles.length,
            assignedAgentId: autoScriptResult.assignedAgentId,
          },
        });
      }
    }

    const maxToolRounds = systemConfig.unlimited.maxToolRounds ? Number.POSITIVE_INFINITY : systemConfig.maxToolRounds;
    const maxToolCalls = systemConfig.unlimited.maxToolCalls ? Number.POSITIVE_INFINITY : systemConfig.maxToolCalls;
    let forceFinalOnly = false;
    let previousCallSignature = '';
    let duplicateCallRounds = 0;

    for (let round = 0; round <= maxToolRounds; round += 1) {
      if (signal?.aborted) throw new Error('Задача субагента отменена.');
      subModelRounds += 1;
      const roundStageId = `subagent-round-${round + 1}`;
      const subRoundStartedAt = Date.now();
      recordAgentEvent({
        category: 'model',
        level: 'info',
        status: 'running',
        title: `Субагент ${blueprint.name} · раунд ${round + 1}`,
        summary: `Обращение к модели ${provider.model}`,
        source: 'general-agent-orchestrator',
        projectId: projectId || undefined,
        operationId: subOpId,
        parentOperationId: operationId,
        correlationId: effectiveCorrelationId,
        sessionId,
        messageId,
        trace: {
          stageId: roundStageId,
          stageLabel: `Раунд модели субагента № ${round + 1}`,
          actorType: 'model',
          actorId: provider.model,
          operationKind: 'subagent',
          stepKind: 'model-round',
          round: round + 1,
          providerId,
          modelId: provider.model,
          inputSummary: `Сообщений: ${subMessages.length}; инструментов: ${subTools.length}`,
        },
      });

      let providerController = new AbortController();
      let requestSignal = signal ? AbortSignal.any([signal, providerController.signal]) : providerController.signal;
      let providerTimeout: ReturnType<typeof setTimeout> | undefined = systemConfig.unlimited.providerRequestTimeoutMs
        ? undefined
        : setTimeout(
            () => providerController.abort(new Error('Тайм-аут ожидания ответа провайдера субагента.')),
            systemConfig.providerRequestTimeoutMs,
          );
      let payload: {
        choices?: Array<{
          finish_reason?: string | null;
          message?: {
            content?: string | null;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      try {
        const subSettings = await readAppSettings();
        const subLlamaOpt = normalizeLlamaOptimizationSettings(subSettings?.settings.llamaOptimization);
        const subIsLocalLlama =
          providerId === 'prov-llama-cpp' ||
          providerId === 'sub-prov-llama-cpp' ||
          Boolean(subSettings?.settings.freeProviders?.some((p) => p.id === providerId && p.kind === 'llama-cpp')) ||
          Boolean(subSettings?.settings.subagentConfig?.providers?.some((p) => p.id === providerId && p.kind === 'llama-cpp')) ||
          /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/v1\/?$/i.test(baseUrl);
        if (subIsLocalLlama && providerTimeout) {
          clearTimeout(providerTimeout);
          providerTimeout = setTimeout(
            () => providerController.abort(new Error('Тайм-аут ожидания ответа провайдера субагента.')),
            subLlamaOpt.requestTimeoutMs,
          );
        }
        const subCtxSize = subSettings?.settings.inferenceSettings?.contextSize ?? 16384;
        const subPromptTokens = estimateChatMessagesTokens(
          subMessages,
          subTools.length > 0 ? estimateTextTokens(JSON.stringify(subTools)) : 0,
        );
        const rawSubMaxTokens = Math.max(1024, subCtxSize - subPromptTokens - 64);
        const subMaxTokens =
          subIsLocalLlama && subLlamaOpt.maxOutputTokensCap !== null
            ? Math.min(rawSubMaxTokens, subLlamaOpt.maxOutputTokensCap)
            : rawSubMaxTokens;
        const subProviderCandidates = [
          { providerId: providerId ?? '', baseUrl, apiKey: provider.apiKey ?? '', model: provider.model, temperature: provider.temperature },
          ...providerFallbacks,
        ];
        let activeSubProvider = subProviderCandidates[0];
        let resp: Response | null = null;
        for (let candidateIndex = 0; candidateIndex < subProviderCandidates.length; candidateIndex += 1) {
          const candidate = subProviderCandidates[candidateIndex];
          const candidateHeaders: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
          if (candidate.apiKey.trim()) candidateHeaders.Authorization = `Bearer ${candidate.apiKey.trim()}`;
          try {
            resp = await fetch(`${candidate.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
              method: 'POST',
              headers: candidateHeaders,
              body: JSON.stringify({
                model: candidate.model,
                temperature: candidate.temperature ?? 0.2,
                max_tokens: subMaxTokens,
                messages: subMessages,
                ...(!forceFinalOnly && round < maxToolRounds && toolCallsUsed < maxToolCalls && subTools.length > 0 ? { tools: subTools, tool_choice: 'auto' } : {}),
                ...(subIsLocalLlama && subLlamaOpt.cachePrompt ? { cache_prompt: true } : {}),
                ...(subIsLocalLlama && subLlamaOpt.disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
                ...(subIsLocalLlama ? buildLlamaSamplingBody(subLlamaOpt) : {}),
                stream: false,
              }),
              signal: requestSignal,
            });
          } catch (error) {
            const requestTimedOut = providerController.signal.aborted && !signal?.aborted;
            const networkFailure = requestTimedOut || error instanceof TypeError || /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|socket hang up|network/i.test(error instanceof Error ? error.message : String(error));
            if (networkFailure && candidateIndex < subProviderCandidates.length - 1 && !signal?.aborted) {
              if (requestTimedOut) {
                if (providerTimeout) clearTimeout(providerTimeout);
                providerController = new AbortController();
                requestSignal = signal ? AbortSignal.any([signal, providerController.signal]) : providerController.signal;
                providerTimeout = systemConfig.unlimited.providerRequestTimeoutMs
                  ? undefined
                  : setTimeout(
                      () => providerController.abort(new Error('Тайм-аут ожидания ответа провайдера субагента.')),
                      systemConfig.providerRequestTimeoutMs,
                    );
              }
              continue;
            }
            throw error;
          }
          activeSubProvider = candidate;
          if (resp.ok || (resp.status !== 429 && resp.status < 500) || candidateIndex === subProviderCandidates.length - 1) break;
        }
        if (!resp) throw new Error(`Не удалось получить ответ от провайдеров субагента ${blueprint.name}`);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} при запуске субагента ${blueprint.name}`);
        }
        payload = (await resp.json()) as typeof payload;
        if (subIsLocalLlama && subLlamaOpt.antiLoopEnabled && typeof payload.choices?.[0]?.message?.content === 'string') {
          const subLoopCheck = detectTrailingRepetitionLoop(payload.choices[0].message.content);
          if (subLoopCheck.loopDetected) {
            payload.choices[0].message.content = subLoopCheck.trimmedText;
          }
        }
        const subRoundDurationMs = Math.max(1, Date.now() - subRoundStartedAt);
        const subMsgCalls = Array.isArray(payload.choices?.[0]?.message?.tool_calls) ? payload.choices![0].message!.tool_calls! : [];
        recordAgentEvent({
          category: 'model',
          level: 'info',
          status: 'completed',
          title: `Субагент ${blueprint.name} · раунд ${round + 1}`,
          summary: `Ответ модели получен (toolCalls=${subMsgCalls.length})`,
          source: 'general-agent-orchestrator',
          projectId: projectId || undefined,
          operationId: subOpId,
          parentOperationId: operationId,
          correlationId: effectiveCorrelationId,
          sessionId,
          messageId,
          durationMs: subRoundDurationMs,
          trace: {
            stageId: roundStageId,
            stageLabel: `Раунд модели субагента № ${round + 1}`,
            actorType: 'model',
            actorId: activeSubProvider.model,
            operationKind: 'subagent',
            stepKind: 'model-round',
            round: round + 1,
            providerId: activeSubProvider.providerId,
            modelId: activeSubProvider.model,
            promptTokens: typeof payload.usage?.prompt_tokens === 'number' ? payload.usage.prompt_tokens : null,
            completionTokens: typeof payload.usage?.completion_tokens === 'number' ? payload.usage.completion_tokens : null,
            totalTokens: typeof payload.usage?.total_tokens === 'number' ? payload.usage.total_tokens : null,
            outputSummary: `HTTP ${resp.status}; toolCalls=${subMsgCalls.length} (${subRoundDurationMs} мс)`,
          },
        });
      } catch (error) {
        const subRoundDurationMs = Math.max(0, Date.now() - subRoundStartedAt);
        recordAgentEvent({
          category: 'model',
          level: signal?.aborted ? 'warning' : 'error',
          status: signal?.aborted ? 'cancelled' : 'failed',
          title: `Субагент ${blueprint.name} · раунд ${round + 1}`,
          summary: error instanceof Error ? error.message : 'Ошибка раунда модели субагента',
          source: 'general-agent-orchestrator',
          projectId: projectId || undefined,
          operationId: subOpId,
          parentOperationId: operationId,
          correlationId: effectiveCorrelationId,
          sessionId,
          messageId,
          durationMs: subRoundDurationMs,
          trace: {
            stageId: roundStageId,
            stageLabel: `Раунд модели субагента № ${round + 1}`,
            actorType: 'model',
            actorId: provider.model,
            operationKind: 'subagent',
            stepKind: 'model-round',
            round: round + 1,
            providerId,
            modelId: provider.model,
            outputSummary: error instanceof Error ? error.message.slice(0, 180) : 'Ошибка раунда модели субагента',
          },
        });
        if (providerController.signal.aborted && !signal?.aborted) {
          const reason = providerController.signal.reason;
          throw reason instanceof Error ? reason : error;
        }
        throw error;
      } finally {
        if (providerTimeout) clearTimeout(providerTimeout);
      }
      const subFinishReason = payload.choices?.[0]?.finish_reason ?? null;
      const msg = payload.choices?.[0]?.message;
      const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
      if (calls.length === 0 || round >= maxToolRounds || toolCallsUsed >= maxToolCalls || forceFinalOnly) {
        const finalSummary = (typeof msg?.content === 'string' && msg.content.trim())
          ? msg.content.trim()
          : `Субагент «${blueprint.name}» завершил работу (прочитано файлов: ${subReadFiles.size}, записано файлов: ${subWrittenFiles.size}).`;
        const subDurationMs = Math.max(0, Date.now() - subStartedAt);
        recordAgentEvent({
          category: 'subagent',
          level: 'info',
          status: 'completed',
          title: `Субагент завершил: ${blueprint.name}`,
          summary: finalSummary.slice(0, 200),
          source: 'general-agent-orchestrator',
          projectId: projectId || undefined,
          operationId: subOpId,
          parentOperationId: operationId,
          correlationId: effectiveCorrelationId,
          sessionId,
          messageId,
          durationMs: subDurationMs,
          details: { readFilesCount: subReadFiles.size, writtenFilesCount: subWrittenFiles.size, modelRounds: subModelRounds, toolCalls: toolCallsUsed },
          trace: {
            stageId: 'subagent-execution',
            stageLabel: `Субагент: ${blueprint.name}`,
            actorType: 'agent',
            actorId: blueprint.id,
            operationKind: 'subagent',
            providerId,
            modelId: provider.model,
            outputSummary: `Раундов: ${subModelRounds}, инструментов: ${toolCallsUsed}, прочитано: ${subReadFiles.size}, записано: ${subWrittenFiles.size}`,
          },
        });
        if (operationId) {
          recordAgentEvent({
            category: 'agent',
            level: 'info',
            status: 'completed',
            title: `Возврат результата субагента: ${blueprint.name}`,
            summary: finalSummary.slice(0, 180),
            source: 'general-agent-orchestrator',
            projectId: projectId || undefined,
            operationId,
            correlationId: effectiveCorrelationId,
            sessionId,
            messageId,
            durationMs: subDurationMs,
            trace: {
              stageId: `subagent-return-${subOpId}`,
              stageLabel: `Возврат от субагента: ${blueprint.name}`,
              actorType: 'agent',
              actorId: blueprint.id,
              operationKind: 'agent',
              stepKind: 'subagent-return',
              handoffTarget: 'Основной агент',
              outputSummary: `Раундов: ${subModelRounds}, инструментов: ${toolCallsUsed}`,
            },
          });
        }
        return {
          summary: finalSummary,
          readFiles: [...subReadFiles],
          writtenFiles: [...subWrittenFiles],
          searchedFiles: [...subSearchedFiles],
          status: 'completed',
          subagentOperationId: subOpId,
          durationMs: subDurationMs,
          modelRounds: subModelRounds,
          toolCalls: toolCallsUsed,
        };
      }

      subMessages.push({
        role: 'assistant',
        content: typeof msg?.content === 'string' ? msg.content : null,
        tool_calls: calls.map((c, idx) => ({
          id: c.id || `subcall-${round}-${idx}`,
          type: 'function',
          function: {
            name: c.function?.name ?? '',
            arguments: sanitizeHistoryToolArguments(c.function?.arguments ?? '{}'),
          },
        })),
      });
      const callSignature = calls.map((call) => `${call.function?.name ?? ''}:${call.function?.arguments ?? '{}'}`).join('\n');
      if (callSignature === previousCallSignature) duplicateCallRounds += 1;
      else {
        previousCallSignature = callSignature;
        duplicateCallRounds = 0;
      }
      const maxDuplicateRounds = systemConfig.unlimited.maxDuplicateToolRounds
        ? Number.POSITIVE_INFINITY
        : systemConfig.maxDuplicateToolRounds;
      if (duplicateCallRounds >= maxDuplicateRounds) forceFinalOnly = true;

      for (let idx = 0; idx < calls.length; idx += 1) {
        const c = calls[idx];
        const callId = c.id || `subcall-${round}-${idx}`;
        if (toolCallsUsed >= maxToolCalls) {
          subMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify({ ok: false, error: 'Достигнут лимит вызовов инструментов субагента.' }) });
          continue;
        }
        toolCallsUsed += 1;
        const toolName = c.function?.name ?? '';
        const rawArgsText = c.function?.arguments ?? '{}';
        const subToolStageId = `subtool-${toolCallsUsed}`;
        const subToolStartedAt = Date.now();
        const safeSubInput = summarizeSafeToolArgs(toolName, rawArgsText);
        recordAgentEvent({
          category: 'tool',
          level: 'info',
          status: 'running',
          title: toolName,
          summary: `Субагент ${blueprint.name}: вызов ${toolName}`,
          source: 'general-agent-orchestrator',
          projectId: projectId || undefined,
          operationId: subOpId,
          parentOperationId: operationId,
          correlationId: effectiveCorrelationId,
          sessionId,
          messageId,
          details: { tool: toolName, subagentId: blueprint.id },
          trace: {
            stageId: subToolStageId,
            stageLabel: `Инструмент субагента: ${toolName}`,
            actorType: 'tool',
            actorId: toolName,
            toolName,
            operationKind: 'tool',
            stepKind: 'tool-call',
            inputSummary: safeSubInput,
          },
        });
        try {
          const args = parseArguments(rawArgsText, { finishReason: subFinishReason, toolName });
          const subModeDecision = resolveModeToolDecision(toolName, modePolicy);
          if (!hasAnyModeToolsEnabled(modePolicy) || subModeDecision === 'deny') {
            throw new Error(
              `Доступ субагента к инструменту «${toolName}» запрещён настройками режима ${mode.toUpperCase()}.`,
            );
          }
          const subToolPolicy = resolveToolAccessInMode(toolName, authorityMode);
          if (subToolPolicy.decision === 'deny') {
            throw new Error(
              `Доступ субагента к инструменту «${toolName}» запрещён политикой ядра для режима ${subToolPolicy.tier.toUpperCase()}.`,
            );
          }
          let subToolOutSummary = 'Инструмент вернул результат';
          if (toolName === 'list_project_files' && projectId && (allowedSet.has('list_files') || allowedSet.has('read_file'))) {
            if (authorityMode === 'standard' && !subToolPolicy.overridden) assertProjectToolAllowed(projectId, 'read_file');
            const files = listProjectFiles(projectId);
            subToolOutSummary = `Найдено файлов: ${files.length}`;
            subMessages.push({
              role: 'tool',
              tool_call_id: callId,
              content: JSON.stringify(files.map(({ path: p, language, sizeBytes }) => ({ path: p, language, sizeBytes }))),
            });
          } else if (toolName === 'read_project_file' && projectId && allowedSet.has('read_file')) {
            const rawPath = typeof args.path === 'string' ? args.path : '';
            const norm = normalizeProjectRelPathCandidate(projectId, rawPath);
            if (ENV_SECRET_PATH_RE.test(norm)) {
              if (modePolicy.tools.secretsAccess === 'deny') {
                throw new Error(`Доступ субагента к секретам/конфигу «${norm}» запрещён настройками режима ${mode.toUpperCase()}.`);
              }
              if (modePolicy.tools.secretsAccess === 'confirm') {
                const req = createPendingCriticalConfirmation({
                  projectId,
                  toolName: 'read_project_file',
                  toolArgs: { path: norm },
                  rule: {
                    id: 'chat-mode-secrets-access',
                    actionType: 'system_path',
                    riskLevel: 'critical',
                    titleRu: `Режим ${mode.toUpperCase()}: подтверждение доступа к секретам`,
                    titleEn: 'Chat mode secrets access confirmation',
                    descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед чтением «${norm}».`,
                    descriptionEn: `Mode policy requires confirmation before reading secrets file ${norm}.`,
                    examples: [norm],
                  },
                  targetSummary: norm,
                  operationId,
                });
                pendingConfirmations.push(req);
                subToolOutSummary = `Ожидает подтверждения чтения секрета: ${norm}`;
                subMessages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: JSON.stringify({
                    ok: false,
                    requiresConfirmation: true,
                    confirmationId: req.id,
                    ruleId: req.ruleId,
                    message: `Чтение секретного файла «${norm}» ожидает подтверждения пользователя.`,
                  }),
                });
                continue;
              }
              if (authorityMode === 'standard' && permissions.secEnv === 'deny') {
                throw new Error(`Доступ к секретам/конфигу ${norm} запрещён Библиотекой разрешений.`);
              }
            }
            const file = authorityMode === 'god' || authorityMode === 'profi'
              ? readProjectFileWithoutGate(projectId, norm, signal)
              : readProjectFile(projectId, norm, signal);
            subReadFiles.add(file.path);
            subToolOutSummary = `Прочитан файл: ${file.path} (${file.sizeBytes} Б)`;
            subMessages.push({
              role: 'tool',
              tool_call_id: callId,
              content: JSON.stringify({
                path: file.path,
                content: systemConfig.unlimited.maxFileReadChars
                  ? file.content
                  : file.content.slice(0, systemConfig.maxFileReadChars),
              }),
            });
          } else if (toolName === 'search_project_code' && projectId && allowedSet.has('search_code')) {
            if (authorityMode === 'standard') {
              assertProjectToolAllowed(projectId, 'search_code');
              assertProjectToolAllowed(projectId, 'read_file');
            }
            const q = typeof args.query === 'string' ? args.query.trim() : '';
            const matches = searchProjectCode(projectId, q, signal);
            matches.forEach((m) => subSearchedFiles.add(m.path));
            subToolOutSummary = `Найдено совпадений: ${matches.length}`;
            subMessages.push({
              role: 'tool',
              tool_call_id: callId,
              content: JSON.stringify({ count: matches.length, matches }),
            });
          } else if (toolName === 'write_project_file' && projectId && canSubagentWrite) {
            if (authorityMode !== 'profi' && permissions.fsWrite === 'deny') {
              throw new Error('Запись файлов запрещена Библиотекой разрешений (perm-fs-write = deny).');
            }
            if (authorityMode === 'standard') {
              assertProjectToolAllowed(projectId, 'write_file');
            }
            const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
            const content = typeof args.content === 'string' ? args.content : '';
            const appendMode = args.append === true;
            const summary = typeof args.summary === 'string' && args.summary.trim()
              ? args.summary.trim()
              : `Субагент ${blueprint.name}: ${appendMode ? 'дополнение' : 'сохранение'} файла`;
            const normPath = normalizeProjectRelPathCandidate(projectId, rawPath);
            const existingSha256 = getProjectFileSha256(projectId, normPath);
            const effectiveContent = (() => {
              if (!appendMode || existingSha256 === null) return content;
              const prev = authorityMode === 'god' || authorityMode === 'profi'
                ? readProjectFileWithoutGate(projectId, normPath, signal)
                : readProjectFile(projectId, normPath, signal);
              return prev.content + content;
            })();

            if (isOutsideProjectPath(normPath)) {
              if (authorityMode === 'god') {
                const risk = evaluateCriticalActionRisk({ toolName: 'write_project_file', args: { path: normPath, content: effectiveContent, summary }, authorityMode });
                const req = createPendingCriticalConfirmation({
                  projectId,
                  toolName: 'write_project_file',
                  toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
                  rule: risk.rule!,
                  targetSummary: normPath,
                  operationId,
                });
                pendingConfirmations.push(req);
                subToolOutSummary = `Ожидает подтверждения пути вне проекта: ${normPath}`;
                subMessages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: JSON.stringify({ ok: false, requiresConfirmation: true, confirmationId: req.id, message: 'Требуется подтверждение пути вне проекта.' }),
                });
              } else {
                throw new Error('Выход за пределы корня проекта запрещён Библиотекой разрешений.');
              }
            } else if (ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'deny') {
              throw new Error(`Запись секретного файла «${normPath}» запрещена настройками режима ${mode.toUpperCase()}.`);
            } else if (
              modePolicy.tools.writeAndEditFiles === 'confirm' ||
              (ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'confirm')
            ) {
              const isSecretConfirm = ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'confirm';
              const req = createPendingCriticalConfirmation({
                projectId,
                toolName: 'write_project_file',
                toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
                rule: {
                  id: isSecretConfirm ? 'chat-mode-secrets-access' : 'chat-mode-write-file',
                  actionType: 'file_write',
                  riskLevel: isSecretConfirm ? 'critical' : 'high',
                  titleRu: `Режим ${mode.toUpperCase()}: подтверждение записи файла субагентом`,
                  titleEn: 'Chat mode: confirm subagent file write',
                  descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед записью ${normPath}.`,
                  descriptionEn: `Mode policy requires confirmation before writing ${normPath}.`,
                  examples: [normPath],
                },
                targetSummary: normPath,
                operationId,
              });
              pendingConfirmations.push(req);
              subToolOutSummary = `Ожидает подтверждения записи: ${normPath}`;
              subMessages.push({
                role: 'tool',
                tool_call_id: callId,
                content: JSON.stringify({ ok: false, requiresConfirmation: true, confirmationId: req.id, ruleId: req.ruleId, message: `Запись «${normPath}» ожидает подтверждения пользователя.` }),
              });
            } else if (authorityMode === 'god') {
              const risk = evaluateCriticalActionRisk({
                toolName: 'write_project_file',
                args: { path: normPath, content: effectiveContent, summary },
                authorityMode,
              });
              if (risk.critical && risk.rule) {
                const req = createPendingCriticalConfirmation({
                  projectId,
                  toolName: 'write_project_file',
                  toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
                  rule: risk.rule,
                  targetSummary: risk.targetSummary,
                  operationId,
                });
                pendingConfirmations.push(req);
                subToolOutSummary = `Ожидает подтверждения (GOD): ${normPath}`;
                subMessages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: JSON.stringify({
                    ok: false,
                    requiresConfirmation: true,
                    confirmationId: req.id,
                    message: `Режим GOD: запись критического файла «${normPath}» поставлена на паузу до подтверждения.`,
                  }),
                });
              } else {
                const writeRes = writeProjectFile(
                  projectId,
                  normPath,
                  effectiveContent,
                  summary,
                  existingSha256,
                  true,
                );
                subWrittenFiles.add(writeRes.path);
                subReadFiles.add(writeRes.path);
                subToolOutSummary = `${appendMode ? 'Дописан' : 'Записан'} файл: ${writeRes.path} (verified=${writeRes.verification.verified})`;
                subMessages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: JSON.stringify({
                    ok: true,
                    path: writeRes.path,
                    appended: appendMode,
                    totalChars: effectiveContent.length,
                    existedBefore: writeRes.existedBefore,
                    verified: writeRes.verification.verified,
                  }),
                });
              }
            } else {
              let requiresConfirm = false;
              if (authorityMode === 'standard') {
                if (ENV_SECRET_PATH_RE.test(normPath)) {
                  if (permissions.secEnv === 'deny') {
                    throw new Error(`Запись секретного файла «${normPath}» запрещена Библиотекой разрешений (perm-sec-env = deny).`);
                  }
                  if (permissions.secEnv === 'ask') {
                    const risk = evaluateCriticalActionRisk({ toolName: 'write_project_file', args: { path: normPath, content: effectiveContent, summary }, authorityMode: 'god' });
                    const req = createPendingCriticalConfirmation({
                      projectId,
                      toolName: 'write_project_file',
                      toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
                      rule: risk.rule!,
                      targetSummary: normPath,
                      operationId,
                    });
                    pendingConfirmations.push(req);
                    subToolOutSummary = `Ожидает разрешения на запись секретного файла: ${normPath}`;
                    subMessages.push({
                      role: 'tool',
                      tool_call_id: callId,
                      content: JSON.stringify({ ok: false, requiresConfirmation: true, confirmationId: req.id, message: `Запрос разрешения на запись ${normPath}.` }),
                    });
                    requiresConfirm = true;
                  }
                }
                if (!requiresConfirm && (permissions.fsWrite === 'ask' || permissions.subagentExec === 'ask')) {
                  const req = createPendingCriticalConfirmation({
                    projectId,
                    toolName: 'write_project_file',
                    toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
                    rule: {
                      id: 'perm-fs-write',
                      actionType: 'file_write',
                      riskLevel: 'high',
                      titleRu: 'Библиотека разрешений: подтверждение записи файла субагентом',
                      titleEn: 'Permissions Library: confirm subagent file write',
                      descriptionRu: `Политика записи/субагента установлена в «Запрос». Подтвердите сохранение файла ${normPath}.`,
                      descriptionEn: `Permissions policy requires confirmation before writing ${normPath}.`,
                      examples: [normPath],
                    },
                    targetSummary: normPath,
                    operationId,
                  });
                  pendingConfirmations.push(req);
                  subToolOutSummary = `Ожидает подтверждения записи: ${normPath}`;
                  subMessages.push({
                    role: 'tool',
                    tool_call_id: callId,
                    content: JSON.stringify({ ok: false, requiresConfirmation: true, confirmationId: req.id, message: `Запись ${normPath} ожидает подтверждения.` }),
                  });
                  requiresConfirm = true;
                }
              }

              if (!requiresConfirm) {
                const writeRes = writeProjectFile(
                  projectId,
                  normPath,
                  effectiveContent,
                  summary,
                  existingSha256,
                  true,
                );
                subWrittenFiles.add(writeRes.path);
                subReadFiles.add(writeRes.path);
                subToolOutSummary = `${appendMode ? 'Дописан' : 'Записан'} файл: ${writeRes.path} (verified=${writeRes.verification.verified})`;
                subMessages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: JSON.stringify({
                    ok: true,
                    path: writeRes.path,
                    appended: appendMode,
                    totalChars: effectiveContent.length,
                    existedBefore: writeRes.existedBefore,
                    verified: writeRes.verification.verified,
                  }),
                });
              }
            }
          } else if (toolName === 'list_knowledge_documents' && knowledgeRoot && allowedSet.has('read_knowledge')) {
            const docs = listKnowledgeDocuments(knowledgeRoot).filter((d) => d.status === 'approved');
            subToolOutSummary = `Документов знаний: ${docs.length}`;
            subMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify({ documents: docs }) });
          } else if (toolName === 'read_knowledge_document' && knowledgeRoot && allowedSet.has('read_knowledge')) {
            const doc = readApprovedKnowledgeDocument(knowledgeRoot, typeof args.id === 'string' ? args.id.trim() : '');
            subToolOutSummary = `Прочитан документ: ${doc.id}`;
            subMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify({ id: doc.id, content: doc.content }) });
          } else {
            throw new Error(`Инструмент ${toolName} недоступен субагенту.`);
          }

          const subToolDurationMs = Math.max(0, Date.now() - subToolStartedAt);
          recordAgentEvent({
            category: 'tool',
            level: 'info',
            status: 'completed',
            title: toolName,
            summary: `Субагент ${blueprint.name}: ${subToolOutSummary}`,
            source: 'general-agent-orchestrator',
            projectId: projectId || undefined,
            operationId: subOpId,
            parentOperationId: operationId,
            correlationId: effectiveCorrelationId,
            sessionId,
            messageId,
            durationMs: subToolDurationMs,
            details: { tool: toolName, subagentId: blueprint.id },
            trace: {
              stageId: subToolStageId,
              stageLabel: `Инструмент субагента: ${toolName}`,
              actorType: 'tool',
              actorId: toolName,
              toolName,
              operationKind: 'tool',
              stepKind: 'tool-call',
              inputSummary: safeSubInput,
              outputSummary: subToolOutSummary,
            },
          });
        } catch (err) {
          const errMessage = err instanceof Error ? err.message : 'Ошибка субагента';
          const subToolDurationMs = Math.max(0, Date.now() - subToolStartedAt);
          recordAgentEvent({
            category: 'tool',
            level: signal?.aborted ? 'warning' : 'error',
            status: signal?.aborted ? 'cancelled' : 'failed',
            title: toolName,
            summary: `Субагент ${blueprint.name} · ${toolName}: ${errMessage}`,
            source: 'general-agent-orchestrator',
            projectId: projectId || undefined,
            operationId: subOpId,
            parentOperationId: operationId,
            correlationId: effectiveCorrelationId,
            sessionId,
            messageId,
            durationMs: subToolDurationMs,
            details: { tool: toolName, subagentId: blueprint.id },
            trace: {
              stageId: subToolStageId,
              stageLabel: `Инструмент субагента: ${toolName}`,
              actorType: 'tool',
              actorId: toolName,
              toolName,
              operationKind: 'tool',
              stepKind: 'tool-call',
              inputSummary: safeSubInput,
              outputSummary: errMessage.slice(0, 200),
            },
          });
          subMessages.push({
            role: 'tool',
            tool_call_id: callId,
            content: JSON.stringify({ ok: false, error: errMessage }),
          });
        }
      }
      if (forceFinalOnly) {
        subMessages.push({ role: 'user', content: 'Повторяются одинаковые вызовы инструментов. Не вызывай инструменты повторно, сформируй итог по уже полученным результатам.' });
      }
    }

    const fallbackDurationMs = Math.max(0, Date.now() - subStartedAt);
    recordAgentEvent({
      category: 'subagent',
      level: 'info',
      status: 'completed',
      title: `Субагент завершил: ${blueprint.name}`,
      summary: `Субагент «${blueprint.name}» завершил работу.`,
      source: 'general-agent-orchestrator',
      projectId: projectId || undefined,
      operationId: subOpId,
      parentOperationId: operationId,
      correlationId: effectiveCorrelationId,
      sessionId,
      messageId,
      durationMs: fallbackDurationMs,
      details: { readFilesCount: subReadFiles.size, writtenFilesCount: subWrittenFiles.size, modelRounds: subModelRounds, toolCalls: toolCallsUsed },
      trace: {
        stageId: 'subagent-execution',
        stageLabel: `Субагент: ${blueprint.name}`,
        actorType: 'agent',
        actorId: blueprint.id,
        operationKind: 'subagent',
        providerId,
        modelId: provider.model,
        outputSummary: `Раундов: ${subModelRounds}, инструментов: ${toolCallsUsed}`,
      },
    });
    return {
      summary: `Субагент «${blueprint.name}» завершил работу.`,
      readFiles: [...subReadFiles],
      writtenFiles: [...subWrittenFiles],
      searchedFiles: [...subSearchedFiles],
      status: 'completed',
      subagentOperationId: subOpId,
      durationMs: fallbackDurationMs,
      modelRounds: subModelRounds,
      toolCalls: toolCallsUsed,
    };
  } catch (err) {
    const subDurationMs = Math.max(0, Date.now() - subStartedAt);
    const cancelled = Boolean(signal?.aborted);
    const providerTimedOut = err instanceof Error && /Тайм-аут ожидания ответа провайдера субагента/.test(err.message);
    const diagnostic = createDiagnosticError(err, {
      category: providerTimedOut ? 'TIMEOUT' : 'SUBAGENT_ERROR', component: 'Subagent', agentName: blueprint.name,
      subagentId: subOpId, operationId: subOpId, parentOperationId: operationId ?? null,
      correlationId: effectiveCorrelationId, executionStage: providerTimedOut ? 'subagent-provider-timeout' : 'subagent-execution',
      durationMs: subDurationMs,
    });
    recordAgentEvent({
      category: 'subagent', level: cancelled ? 'warning' : 'error', status: cancelled ? 'cancelled' : 'failed',
      title: cancelled ? `Субагент отменён: ${blueprint.name}` : `Ошибка субагента: ${blueprint.name}`,
      summary: diagnostic.userMessage,
      source: 'general-agent-orchestrator', projectId: projectId || undefined,
      operationId: subOpId, parentOperationId: operationId, correlationId: effectiveCorrelationId,
      sessionId, messageId, durationMs: subDurationMs, diagnostic,
      details: { errorId: diagnostic.errorId, category: diagnostic.category },
      trace: {
        stageId: 'subagent-execution',
        stageLabel: `Субагент: ${blueprint.name}`,
        actorType: 'agent',
        actorId: blueprint.id,
        operationKind: 'subagent',
        stepKind: 'error',
        providerId,
        modelId: provider.model,
        outputSummary: diagnostic.technicalMessage.slice(0, 200),
      },
    });
    return {
      summary: `${cancelled ? 'Субагент отменён' : 'Ошибка субагента'} «${blueprint.name}»: ${diagnostic.technicalMessage}`,
      readFiles: [],
      writtenFiles: [],
      searchedFiles: [],
      status: 'failed',
      subagentOperationId: subOpId,
      durationMs: subDurationMs,
      modelRounds: subModelRounds,
      toolCalls: toolCallsUsed,
    };
  }
}

async function executeTool(options: {
  projectId: string;
  name: string;
  rawArguments: string;
  finishReason?: string | null;
  knowledgeRoot?: string;
  contextBudget?: { remainingChars: number };
  taskId?: string;
  signal?: AbortSignal;
  mode: AgentMode;
  authorityMode: GeneralAgentAuthorityMode;
  permissions: EffectivePermissionPolicies;
  provider: AgentProvider;
  providerId?: string;
  providerFallbacks: Array<{ providerId: string; baseUrl: string; apiKey: string; model: string; temperature?: number }>;
  subagentsPool: CustomSubagentBlueprint[];
  createdSubagents: CustomSubagentBlueprint[];
  pendingConfirmations: CriticalActionConfirmationRequest[];
  operationId?: string;
  correlationId?: string;
  sessionId?: string;
  messageId?: string;
  systemConfig: SystemConfig;
  chatModesConfig?: ChatModesConfig;
  runTeamExecution?: (objective: string) => Promise<TeamExecutionResult>;
  allowedCapabilities?: string[];
  enforceCapabilityScope?: boolean;
}): Promise<{
  content: string;
  readFiles: string[];
  openedFiles: string[];
  searchedFiles: string[];
  writtenFiles?: string[];
  subagentDurationMs?: number;
}> {
  const {
    projectId,
    name,
    rawArguments,
    finishReason,
    knowledgeRoot,
    contextBudget,
    taskId,
    signal,
    mode,
    authorityMode,
    permissions,
    provider,
    providerId,
    providerFallbacks,
    subagentsPool,
    createdSubagents,
    pendingConfirmations,
    operationId,
    correlationId,
    sessionId,
    messageId,
    systemConfig,
    chatModesConfig: rawChatModesConfig,
    runTeamExecution,
    allowedCapabilities,
    enforceCapabilityScope,
  } = options;

  if (signal?.aborted) throw new Error('Запрос отменён.');
  const chatModesConfig = rawChatModesConfig ?? createDefaultChatModesConfig();
  const modePolicy = chatModesConfig.modes[mode];
  const modeDecision = resolveModeToolDecision(name, modePolicy);
  if (!hasAnyModeToolsEnabled(modePolicy)) {
    throw new Error(`Инструмент «${name}» недоступен в режиме ${mode.toUpperCase()}: инструменты режима отключены.`);
  }
  if (modeDecision === 'deny') {
    throw new Error(`Инструмент «${name}» запрещён настройками режима ${mode.toUpperCase()}.`);
  }
  if (enforceCapabilityScope) {
    const requiredCapability = WORKER_TOOL_CAPABILITY[name];
    if (!requiredCapability || !allowedCapabilities?.includes(requiredCapability)) {
      throw new Error(`Инструмент «${name}» не входит в capabilities изолированного Worker.`);
    }
  }
  const args = parseArguments(rawArguments, { finishReason, toolName: name });
  const policyDoc = readAgentToolPolicy();
  const toolPolicy = resolveToolAccessInMode(name, authorityMode, { policy: policyDoc });
  if (toolPolicy.decision === 'deny') {
    throw new Error(
      `Доступ к инструменту «${name}» запрещён политикой ядра для режима ${toolPolicy.tier.toUpperCase()}.`,
    );
  }
  if (mode === 'plan' && toolPolicy.allowInPlanOverridden && !toolPolicy.allowInPlan) {
    throw new Error(
      `Инструмент «${name}» запрещён политикой ядра в режиме PLAN для режима ${toolPolicy.tier.toUpperCase()}.`,
    );
  }
  const bypassProjectGate =
    authorityMode === 'god' ||
    authorityMode === 'profi' ||
    (toolPolicy.overridden && toolPolicy.decision === 'allow');

  if (name === 'run_approved_team_execution') {
    if (!runTeamExecution) throw new Error('Автоматический запуск команды недоступен в этом контексте.');
    const objective = typeof args.objective === 'string' ? args.objective.trim() : '';
    if (!objective || objective.length > 8000) {
      throw new Error('Для командного выполнения укажите цель длиной от 1 до 8000 символов.');
    }
    if (modeDecision === 'confirm') {
      const req = createPendingCriticalConfirmation({
        projectId: projectId || '__global__',
        toolName: 'run_approved_team_execution',
        toolArgs: { objective },
        rule: {
          id: 'chat-mode-team-execution',
          actionType: 'bulk_operation',
          riskLevel: 'high',
          titleRu: `Режим ${mode.toUpperCase()}: подтверждение запуска команды`,
          titleEn: 'Chat mode: confirm team execution',
          descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед запуском командного workflow.`,
          descriptionEn: `Mode policy requires confirmation before running team execution.`,
          examples: [objective.slice(0, 120)],
        },
        targetSummary: objective.slice(0, 180),
        operationId,
        executionContext: {
          mode,
          authorityMode,
          providerId,
          knowledgeRoot,
          sessionId,
          messageId,
          correlationId,
          permissions,
        },
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Запуск команды агентов в режиме ${mode.toUpperCase()} ожидает подтверждения пользователя.`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }
    const result = await runTeamExecution(objective);
    return {
      content: JSON.stringify({
        ok: result.ok,
        status: result.status,
        objective: result.objective,
        cyclesExecuted: result.cyclesExecuted,
        tasks: result.tasks.map((task) => ({
          taskId: task.taskId,
          roleId: task.roleId,
          roleTitle: task.roleTitle,
          status: task.result.status,
          summary: task.result.summary.slice(0, 1600),
          validationOk: task.validationOk,
          providerId: task.providerId,
          modelName: task.modelName,
          findings: task.result.findings.slice(0, 8),
          limitations: task.result.limitations.slice(0, 10),
        })),
        verifiedFiles: result.verifiedFiles.slice(0, 80),
        unresolvedQuestions: result.unresolvedQuestions.slice(0, 20),
        limitations: result.limitations.slice(0, 20),
        contextIsolation: result.contextIsolation,
        finalReport: result.finalReport.slice(0, 12000),
      }),
      readFiles: result.verifiedFiles,
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'list_knowledge_documents') {
    if (!knowledgeRoot) throw new Error('Справочник знаний недоступен.');
    const documents = listKnowledgeDocuments(knowledgeRoot)
      .filter((document) => document.status === 'approved')
      .map(({ id, version, ownerRole, triggers, category, relativePath, title }) => ({
        id, version, ownerRole, triggers, category, relativePath, title,
      }));
    return { content: JSON.stringify({ count: documents.length, documents }), readFiles: [], openedFiles: [], searchedFiles: [] };
  }

  if (name === 'read_knowledge_document') {
    if (!knowledgeRoot) throw new Error('Справочник знаний недоступен.');
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    const document = readApprovedKnowledgeDocument(knowledgeRoot, id);
    return {
      content: JSON.stringify({
        id: document.id,
        version: document.version,
        category: document.category,
        relativePath: document.relativePath,
        title: document.title,
        content: document.content,
      }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'list_project_files') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate) {
      if (permissions.fsRead === 'deny') throw new Error('Чтение файлов запрещено Библиотекой разрешений.');
      assertProjectToolAllowed(projectId, 'read_file');
    }
    const files = listProjectFiles(projectId);
    return {
      content: JSON.stringify(files.map(({ path: p, language, sizeBytes }) => ({ path: p, language, sizeBytes }))),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'read_project_file' || name === 'open_project_file') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate) {
      if (permissions.fsRead === 'deny') throw new Error('Чтение файлов запрещено Библиотекой разрешений.');
      assertProjectToolAllowed(projectId, 'read_file');
    }
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    if (!rawPath || rawPath.length > 1024) throw new Error('Не задан корректный относительный путь файла.');
    const normalizedSecretCheckPath = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (ENV_SECRET_PATH_RE.test(normalizedSecretCheckPath)) {
      if (modePolicy.tools.secretsAccess === 'deny') {
        throw new Error(`Доступ к секретам/конфигу «${rawPath}» запрещён настройками режима ${mode.toUpperCase()}.`);
      }
      if (modePolicy.tools.secretsAccess === 'confirm') {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: name,
          toolArgs: { ...args, path: rawPath },
          rule: {
            id: 'chat-mode-secrets-access',
            actionType: 'system_path',
            riskLevel: 'critical',
            titleRu: `Режим ${mode.toUpperCase()}: подтверждение чтения секрета`,
            titleEn: 'Chat mode: confirm secret file read',
            descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед доступом к ${rawPath}.`,
            descriptionEn: `Mode policy requires confirmation before accessing ${rawPath}.`,
            examples: [rawPath],
          },
          targetSummary: rawPath,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Чтение секретного файла «${rawPath}» ожидает подтверждения пользователя.`,
          }),
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
        };
      }
    }

    if (authorityMode === 'god') {
      const risk = evaluateCriticalActionRisk({ toolName: name, args: { ...args, path: rawPath }, authorityMode });
      if (risk.critical && risk.rule) {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: name,
          toolArgs: { ...args, path: rawPath },
          rule: risk.rule,
          targetSummary: risk.targetSummary,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `GOD-ограничение: ${risk.rule.titleRu}. Требуется подтверждение пользователя.`,
          }),
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
        };
      }
    } else if (authorityMode === 'standard') {
      if (isOutsideProjectPath(rawPath) && permissions.secOutside !== 'allow') {
        throw new Error('Выход за пределы корня проекта запрещён Библиотекой разрешений (perm-sec-outside).');
      }
      if (ENV_SECRET_PATH_RE.test(rawPath.replace(/\\/g, '/').replace(/^\.\//, ''))) {
        if (permissions.secEnv === 'deny') {
          throw new Error(`Доступ к секретам/конфигу «${rawPath}» запрещён Библиотекой разрешений (perm-sec-env = deny).`);
        }
        if (permissions.secEnv === 'ask') {
          const risk = evaluateCriticalActionRisk({ toolName: name, args: { ...args, path: rawPath }, authorityMode: 'god' });
          const req = createPendingCriticalConfirmation({
            projectId,
            toolName: name,
            toolArgs: { ...args, path: rawPath },
            rule: risk.rule ?? {
              id: 'perm-sec-env',
              actionType: 'file_write',
              riskLevel: 'critical',
              titleRu: 'Доступ к .env / секретам',
              titleEn: 'Access to .env / secrets',
              descriptionRu: 'Политика секретов требует явного подтверждения.',
              descriptionEn: 'Secrets policy requires confirmation.',
              examples: [rawPath],
            },
            targetSummary: rawPath,
            operationId,
          });
          pendingConfirmations.push(req);
          return {
            content: JSON.stringify({
              ok: false,
              requiresConfirmation: true,
              confirmationId: req.id,
              ruleId: req.ruleId,
              message: `Чтение секретного файла «${rawPath}» ожидает подтверждения пользователя.`,
            }),
            readFiles: [],
            openedFiles: [],
            searchedFiles: [],
          };
        }
      }
    }

    const normalizedCandidate = normalizeProjectRelPathCandidate(projectId, rawPath);
    const file = readProjectFileForSession(projectId, normalizedCandidate, sessionId, signal, bypassProjectGate);
    if (signal?.aborted) throw new Error('Запрос отменён после чтения файла.');
    const startLine = args.startLine === undefined ? undefined : Number(args.startLine);
    const endLine = args.endLine === undefined ? undefined : Number(args.endLine);
    const fragment = extractLineFragment(file.content, startLine, endLine);
    const maxFileReadChars = systemConfig.unlimited.maxFileReadChars
      ? Number.POSITIVE_INFINITY
      : systemConfig.maxFileReadChars;
    const budgetLimit = contextBudget
      ? (systemConfig.unlimited.workerMaxTotalChars ? Number.POSITIVE_INFINITY : Math.max(0, contextBudget.remainingChars))
      : (systemConfig.unlimited.workerMaxTotalChars ? maxFileReadChars : Math.max(MAX_TOOL_READ_CHARS, systemConfig.maxFileReadChars));
    const contentLimit = Math.min(maxFileReadChars, budgetLimit);
    if (contentLimit <= 0) throw new Error('Исчерпан общий бюджет контекста Worker.');
    const boundedContent = Number.isFinite(contentLimit) ? fragment.content.slice(0, contentLimit) : fragment.content;
    const cachedFragment = workerFragmentDeduplicationCache.getFragment({
      taskId: taskId ?? `direct:${projectId}`,
      normalizedPath: file.path,
      startLine: fragment.startLine,
      endLine: fragment.endLine,
      content: boundedContent,
      contentHash: createHash('sha256').update(fragment.content, 'utf-8').digest('hex'),
    });
    if (contextBudget && Number.isFinite(contextBudget.remainingChars)) {
      contextBudget.remainingChars -= cachedFragment.content.length;
    }
    return {
      content: JSON.stringify({
        path: file.path,
        opened: name === 'open_project_file',
        sizeBytes: file.sizeBytes,
        startLine: fragment.startLine,
        endLine: fragment.endLine,
        content: cachedFragment.content,
        contentHash: cachedFragment.contentHash,
        cacheHit: file.sessionCacheHit || cachedFragment.cacheHit,
        truncated: cachedFragment.content.length < fragment.content.length,
      }),
      readFiles: cachedFragment.content.length > 0 ? [file.path] : [],
      openedFiles: name === 'open_project_file' ? [file.path] : [],
      searchedFiles: [],
    };
  }

  if (name === 'search_project_code') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate) {
      if (permissions.fsRead === 'deny') throw new Error('Чтение/поиск файлов запрещён Библиотекой разрешений.');
      assertProjectToolAllowed(projectId, 'search_code');
      assertProjectToolAllowed(projectId, 'read_file');
    }
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query || query.length > 300) throw new Error('Поисковый запрос должен содержать от 1 до 300 символов.');
    const matches = searchProjectCode(projectId, query, signal);
    return {
      content: JSON.stringify({ count: matches.length, matches }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [...new Set(matches.map((match) => match.path))],
    };
  }

  if (name === 'run_agent_script') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate) {
      if (permissions.fsRead === 'deny') throw new Error('Чтение файлов запрещено Библиотекой разрешений.');
      assertProjectToolAllowed(projectId, 'read_file');
    }
    const requestedScriptId = typeof args.scriptId === 'string' ? args.scriptId.trim() : '';
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    const scriptsState = readAgentScriptsState();
    const resolvedScript =
      (requestedScriptId && requestedScriptId !== 'auto'
        ? scriptsState.scripts.find((s) => s.id === requestedScriptId && s.enabled)
        : undefined) ??
      scriptsState.scripts.find((s) => s.enabled && s.id === 'script-project-discovery') ??
      scriptsState.scripts.find((s) => s.enabled);

    if (!resolvedScript) {
      throw new Error('Нет доступного включённого скрипта агента.');
    }

    const result = executeAgentScript({
      scriptId: resolvedScript.id,
      projectId,
      query,
      signal,
    });

    return {
      content: JSON.stringify({
        ok: result.ok,
        scriptId: result.scriptId,
        scriptName: result.scriptName,
        assignedAgentId: result.assignedAgentId,
        durationMs: result.durationMs,
        summary: result.summary,
        output: result.output,
        matchedFiles: result.matchedFiles,
        truncated: result.truncated,
      }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: result.matchedFiles,
    };
  }

    if (name === 'write_project_file') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!toolPolicy.overridden && authorityMode !== 'profi' && permissions.fsWrite === 'deny') {
      throw new Error('Запись файлов запрещена Библиотекой разрешений (perm-fs-write = deny).');
    }
    if (!toolPolicy.overridden && authorityMode === 'standard') {
      assertProjectToolAllowed(projectId, 'write_file');
    }
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const content = typeof args.content === 'string' ? args.content : '';
    const appendMode = args.append === true;
    const summary = typeof args.summary === 'string' && args.summary.trim()
      ? args.summary.trim()
      : appendMode
        ? 'Дополнение файла агентом'
        : 'Сохранение файла агентом';
    const normPath = normalizeProjectRelPathCandidate(projectId, rawPath);
    if (ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'deny') {
      throw new Error(`Запись файла секретов «${normPath}» запрещена настройками режима ${mode.toUpperCase()}.`);
    }
    const existingSha256 = getProjectFileSha256(projectId, normPath);
    const effectiveContent = (() => {
      if (!appendMode || existingSha256 === null) return content;
      const currentFile = bypassProjectGate
        ? readProjectFileWithoutGate(projectId, normPath, signal)
        : readProjectFile(projectId, normPath, signal);
      return currentFile.content + content;
    })();

    if (
      modeDecision === 'confirm' ||
      (ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'confirm')
    ) {
      const isSecretConfirm = ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'confirm';
      const req = createPendingCriticalConfirmation({
        projectId,
        toolName: 'write_project_file',
        toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
        rule: {
          id: isSecretConfirm ? 'chat-mode-secrets-access' : 'chat-mode-write-file',
          actionType: 'file_write',
          riskLevel: isSecretConfirm ? 'critical' : 'high',
          titleRu: `Режим ${mode.toUpperCase()}: подтверждение записи файла`,
          titleEn: 'Chat mode: confirm file write',
          descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед записью ${normPath}.`,
          descriptionEn: `Mode policy requires confirmation before writing ${normPath}.`,
          examples: [normPath],
        },
        targetSummary: normPath,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Режим ${mode.toUpperCase()}: запись «${normPath}» ожидает подтверждения пользователя.`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (toolPolicy.overridden && toolPolicy.decision === 'confirm') {
      const req = createPendingCriticalConfirmation({
        projectId,
        toolName: 'write_project_file',
        toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
        rule: {
          id: 'core-policy-write-file',
          actionType: 'file_write',
          riskLevel: 'high',
          titleRu: `Политика ядра (${toolPolicy.tier.toUpperCase()}): подтверждение записи файла`,
          titleEn: 'Core Policy: confirm file write',
          descriptionRu: `Для инструмента write_project_file в режиме ${toolPolicy.tier.toUpperCase()} задано правило «Подтверждение».`,
          descriptionEn: `Core tool policy requires confirmation before writing ${normPath}.`,
          examples: [normPath],
        },
        targetSummary: normPath,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Политика ядра (${toolPolicy.tier.toUpperCase()}): запись «${normPath}» ожидает подтверждения пользователя.`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (!toolPolicy.overridden && authorityMode === 'god') {
      const risk = evaluateCriticalActionRisk({
        toolName: 'write_project_file',
        args: { path: normPath, content: effectiveContent, summary },
        authorityMode,
      });
      if (risk.critical && risk.rule) {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: 'write_project_file',
          toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
          rule: risk.rule,
          targetSummary: risk.targetSummary,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Режим GOD: запись критического файла «${normPath}» (${risk.rule.titleRu}) поставлена на паузу до подтверждения пользователем.`,
          }),
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
        };
      }
    } else if (!toolPolicy.overridden && authorityMode === 'standard') {
      if (isOutsideProjectPath(normPath)) {
        throw new Error('Выход за пределы корня проекта запрещён Библиотекой разрешений (perm-sec-outside).');
      }
      if (ENV_SECRET_PATH_RE.test(normPath)) {
        if (permissions.secEnv === 'deny') {
          throw new Error(`Запись файла секретов «${normPath}» запрещена Библиотекой разрешений (perm-sec-env = deny).`);
        }
        if (permissions.secEnv === 'ask') {
          const risk = evaluateCriticalActionRisk({
            toolName: 'write_project_file',
            args: { path: normPath, content: effectiveContent, summary },
            authorityMode: 'god',
          });
          const req = createPendingCriticalConfirmation({
            projectId,
            toolName: 'write_project_file',
            toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
            rule: risk.rule!,
            targetSummary: normPath,
            operationId,
          });
          pendingConfirmations.push(req);
          return {
            content: JSON.stringify({
              ok: false,
              requiresConfirmation: true,
              confirmationId: req.id,
              ruleId: req.ruleId,
              message: `Запись секретного файла «${normPath}» ожидает подтверждения пользователя.`,
            }),
            readFiles: [],
            openedFiles: [],
            searchedFiles: [],
          };
        }
      }
      if (permissions.fsWrite === 'ask') {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: 'write_project_file',
          toolArgs: { path: normPath, content: effectiveContent, summary, expectedSha256: existingSha256 },
          rule: {
            id: 'perm-fs-write',
            actionType: 'file_write',
            riskLevel: 'high',
            titleRu: 'Библиотека разрешений: запрос на запись файла',
            titleEn: 'Permissions Library: confirm file write',
            descriptionRu: `Правило записи файлов установлено в «Запрос». Подтвердите сохранение ${normPath}.`,
            descriptionEn: `Permissions policy requires confirmation before writing ${normPath}.`,
            examples: [normPath],
          },
          targetSummary: normPath,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Запись файла «${normPath}» поставлена на паузу по Библиотеке разрешений (Запрос).`,
          }),
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
        };
      }
    }

    const res = writeProjectFile(
      projectId,
      normPath,
      effectiveContent,
      summary,
      existingSha256,
      true,
    );
    invalidateSessionFileCache(sessionId, `project:${projectId}`, res.path, projectId);
    return {
      content: JSON.stringify({
        ok: true,
        path: res.path,
        appended: appendMode,
        totalChars: effectiveContent.length,
        existedBefore: res.existedBefore,
        verified: res.verification.verified,
      }),
      readFiles: [res.path],
      openedFiles: [res.path],
      writtenFiles: [res.path],
      searchedFiles: [],
    };
  }

  if (name === 'edit_project_file') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (authorityMode !== 'profi' && permissions.fsWrite === 'deny') {
      throw new Error('Запись файлов запрещена Библиотекой разрешений (perm-fs-write = deny).');
    }
    if (authorityMode === 'standard') {
      assertProjectToolAllowed(projectId, 'write_file');
    }
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const oldText = typeof args.oldText === 'string' ? args.oldText : '';
    const newText = typeof args.newText === 'string' ? args.newText : '';
    const replaceAll = args.replaceAll === true;
    const summary = typeof args.summary === 'string' && args.summary.trim() ? args.summary.trim() : 'Точечное редактирование файла агентом';
    if (!rawPath) throw new Error('Не задан путь файла для edit_project_file.');
    if (!oldText) throw new Error('Параметр oldText не должен быть пустым.');

    const normPath = normalizeProjectRelPathCandidate(projectId, rawPath);
    if (ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'deny') {
      throw new Error(`Редактирование секретного файла «${normPath}» запрещено настройками режима ${mode.toUpperCase()}.`);
    }
    if (authorityMode === 'standard' && isOutsideProjectPath(normPath)) {
      throw new Error('Выход за пределы корня проекта запрещён Библиотекой разрешений (perm-sec-outside).');
    }

    const currentFile = bypassProjectGate
      ? readProjectFileWithoutGate(projectId, normPath, signal)
      : readProjectFile(projectId, normPath, signal);
    const occurrences = currentFile.content.split(oldText).length - 1;
    if (occurrences === 0) {
      throw new Error(`Фрагмент oldText не найден в файле «${currentFile.path}». Проверьте точный текст с помощью read_project_file.`);
    }
    if (!replaceAll && occurrences > 1) {
      throw new Error(`В файле «${currentFile.path}» найдено несколько совпадений (${occurrences}). Уточните oldText или передайте replaceAll: true.`);
    }
    const updatedContent = replaceAll
      ? currentFile.content.split(oldText).join(newText)
      : currentFile.content.replace(oldText, () => newText);
    const expectedSha256 = getProjectFileSha256(projectId, currentFile.path);

    if (
      modeDecision === 'confirm' ||
      (ENV_SECRET_PATH_RE.test(currentFile.path) && modePolicy.tools.secretsAccess === 'confirm')
    ) {
      const isSecretConfirm = ENV_SECRET_PATH_RE.test(currentFile.path) && modePolicy.tools.secretsAccess === 'confirm';
      const req = createPendingCriticalConfirmation({
        projectId,
        toolName: 'write_project_file',
        toolArgs: { path: currentFile.path, content: updatedContent, summary, expectedSha256 },
        rule: {
          id: isSecretConfirm ? 'chat-mode-secrets-access' : 'chat-mode-edit-file',
          actionType: 'file_write',
          riskLevel: isSecretConfirm ? 'critical' : 'high',
          titleRu: `Режим ${mode.toUpperCase()}: подтверждение редактирования файла`,
          titleEn: 'Chat mode: confirm file edit',
          descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед изменением ${currentFile.path}.`,
          descriptionEn: `Mode policy requires confirmation before editing ${currentFile.path}.`,
          examples: [currentFile.path],
        },
        targetSummary: currentFile.path,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Режим ${mode.toUpperCase()}: изменение «${currentFile.path}» ожидает подтверждения пользователя.`,
        }),
        readFiles: [currentFile.path],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (authorityMode === 'god') {
      const risk = evaluateCriticalActionRisk({
        toolName: 'write_project_file',
        args: { path: currentFile.path, content: updatedContent, summary },
        authorityMode,
      });
      if (risk.critical && risk.rule) {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: 'write_project_file',
          toolArgs: { path: currentFile.path, content: updatedContent, summary, expectedSha256 },
          rule: risk.rule,
          targetSummary: risk.targetSummary,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Режим GOD: изменение критического файла «${currentFile.path}» (${risk.rule.titleRu}) поставлено на паузу до подтверждения пользователем.`,
          }),
          readFiles: [currentFile.path],
          openedFiles: [],
          searchedFiles: [],
        };
      }
    } else if (authorityMode === 'standard') {
      if (ENV_SECRET_PATH_RE.test(currentFile.path)) {
        if (permissions.secEnv === 'deny') {
          throw new Error(`Запись файла секретов «${currentFile.path}» запрещена Библиотекой разрешений (perm-sec-env = deny).`);
        }
        if (permissions.secEnv === 'ask') {
          const risk = evaluateCriticalActionRisk({
            toolName: 'write_project_file',
            args: { path: currentFile.path, content: updatedContent, summary },
            authorityMode: 'god',
          });
          const req = createPendingCriticalConfirmation({
            projectId,
            toolName: 'write_project_file',
            toolArgs: { path: currentFile.path, content: updatedContent, summary, expectedSha256 },
            rule: risk.rule!,
            targetSummary: currentFile.path,
            operationId,
          });
          pendingConfirmations.push(req);
          return {
            content: JSON.stringify({
              ok: false,
              requiresConfirmation: true,
              confirmationId: req.id,
              ruleId: req.ruleId,
              message: `Изменение секретного файла «${currentFile.path}» ожидает подтверждения пользователя.`,
            }),
            readFiles: [currentFile.path],
            openedFiles: [],
            searchedFiles: [],
          };
        }
      }
      if (permissions.fsWrite === 'ask') {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: 'write_project_file',
          toolArgs: { path: currentFile.path, content: updatedContent, summary, expectedSha256 },
          rule: {
            id: 'perm-fs-write',
            actionType: 'file_write',
            riskLevel: 'high',
            titleRu: 'Библиотека разрешений: запрос на запись файла',
            titleEn: 'Permissions Library: confirm file write',
            descriptionRu: `Правило записи файлов установлено в «Запрос». Подтвердите сохранение ${currentFile.path}.`,
            descriptionEn: `Permissions policy requires confirmation before writing ${currentFile.path}.`,
            examples: [currentFile.path],
          },
          targetSummary: currentFile.path,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Изменение файла «${currentFile.path}» поставлено на паузу по Библиотеке разрешений (Запрос).`,
          }),
          readFiles: [currentFile.path],
          openedFiles: [],
          searchedFiles: [],
        };
      }
    }

    const res = writeProjectFile(
      projectId,
      currentFile.path,
      updatedContent,
      summary,
      expectedSha256,
      true,
    );
    invalidateSessionFileCache(sessionId, `project:${projectId}`, res.path, projectId);
    return {
      content: JSON.stringify({
        ok: true,
        path: res.path,
        edited: true,
        replacements: replaceAll ? occurrences : 1,
        existedBefore: res.existedBefore,
        verified: res.verification.verified,
      }),
      readFiles: [res.path],
      openedFiles: [res.path],
      writtenFiles: [res.path],
      searchedFiles: [],
    };
  }

  if (name === 'delete_project_file' && (bypassProjectGate || toolPolicy.overridden)) {
    if (!projectId) throw new Error('Проект не подключён.');
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const normPath = normalizeProjectRelPathCandidate(projectId, rawPath);
    if (ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'deny') {
      throw new Error(`Удаление секретного файла «${normPath}» запрещено настройками режима ${mode.toUpperCase()}.`);
    }

    const shouldConfirmDelete = modeDecision === 'confirm' ||
      (ENV_SECRET_PATH_RE.test(normPath) && modePolicy.tools.secretsAccess === 'confirm') ||
      (toolPolicy.overridden ? toolPolicy.decision === 'confirm' : authorityMode === 'god');

    if (shouldConfirmDelete) {
      const risk = evaluateCriticalActionRisk({
        toolName: 'delete_project_file',
        args: { path: normPath },
        authorityMode: 'god',
      });
      const req = createPendingCriticalConfirmation({
        projectId,
        toolName: 'delete_project_file',
        toolArgs: { path: normPath, expectedSha256: getProjectFileSha256(projectId, normPath) },
        rule: risk.rule!,
        targetSummary: normPath,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Удаление файла «${normPath}» ожидает подтверждения пользователем (${toolPolicy.tier.toUpperCase()}).`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    const project = getProjectById(projectId);
    if (!project) throw new Error('Проект не найден');
    const full = safeResolveInside(project.folderPath, normPath);
    if (fs.existsSync(full)) fs.unlinkSync(full);
    const verification = verifyFileRemoved(full);
    invalidateSessionFileCache(sessionId, `project:${projectId}`, normPath, projectId);
    return {
      content: JSON.stringify({ ok: verification.verified, path: normPath, deleted: verification.verified }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'run_project_command') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate && !toolPolicy.overridden) {
      assertProjectToolAllowed(projectId, 'run_command');
      if (permissions.shellExec === 'deny') {
        throw new Error('Запуск команд терминала запрещён Библиотекой разрешений (perm-shell-exec = deny).');
      }
    }
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    if (!command) throw new Error('Не указана команда терминала.');

    const shouldConfirmCmd = modeDecision === 'confirm'
      || authorityMode === 'god'
      || (toolPolicy.overridden
        ? toolPolicy.decision === 'confirm'
        : authorityMode === 'standard' && permissions.shellExec === 'ask');

    if (shouldConfirmCmd) {
      const risk = evaluateCriticalActionRisk({
        toolName: 'run_project_command',
        args: { command },
        authorityMode: 'god',
      });
      const req = createPendingCriticalConfirmation({
        projectId,
        toolName: 'run_project_command',
        toolArgs: { command },
        rule: risk.rule!,
        targetSummary: command,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Команда «${command}» ожидает явного подтверждения пользователя перед запуском.`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    const res = await execProjectCommand(projectId, command, systemConfig.unlimited.toolExecutionTimeoutMs ? null : systemConfig.toolExecutionTimeoutMs, signal);
    invalidateSessionFileCache(sessionId);
    const maxStdoutChars = systemConfig.unlimited.maxCommandOutputChars
      ? Number.POSITIVE_INFINITY
      : systemConfig.maxCommandOutputChars;
    const maxStderrChars = systemConfig.unlimited.maxCommandOutputChars
      ? Number.POSITIVE_INFINITY
      : Math.max(1000, Math.floor(systemConfig.maxCommandOutputChars / 2));
    return {
      content: JSON.stringify({
        ok: res.exitCode === 0,
        command: res.command,
        exitCode: res.exitCode,
        stdout: Number.isFinite(maxStdoutChars) ? res.stdout.slice(0, maxStdoutChars) : res.stdout,
        stderr: Number.isFinite(maxStderrChars) ? res.stderr.slice(0, maxStderrChars) : res.stderr,
      }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'run_project_git') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate && !toolPolicy.overridden) assertProjectToolAllowed(projectId, 'git');
    const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : 'status';
    const message = typeof args.message === 'string' ? args.message : undefined;
    const isGitReadAction = action === 'status' || action === 'diff' || action === 'log';
    if (isGitReadAction && !modePolicy.tools.gitRead) {
      throw new Error(`Чтение состояния Git (${action}) отключено настройками режима ${mode.toUpperCase()}.`);
    }
    if (!isGitReadAction && modePolicy.tools.gitMutate === 'deny') {
      throw new Error(`Мутирующие операции Git (${action}) отключены настройками режима ${mode.toUpperCase()}.`);
    }
    const shouldConfirmGit = !isGitReadAction && (
      modePolicy.tools.gitMutate === 'confirm' ||
      (toolPolicy.overridden ? toolPolicy.decision === 'confirm' : authorityMode !== 'profi')
    );
    if (shouldConfirmGit) {
      const risk = evaluateCriticalActionRisk({
        toolName: 'run_project_git',
        args: { action, message },
        authorityMode: 'god',
      });
      if (risk.critical && risk.rule) {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: 'run_project_git',
          toolArgs: { action, message },
          rule: risk.rule,
          targetSummary: risk.targetSummary,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Мутирующая операция git ${action} требует подтверждения пользователя.`,
          }),
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
        };
      }
    }
    const valid = ['status', 'diff', 'log', 'commit', 'fetch', 'push', 'init'].includes(action)
      ? (action as 'status' | 'diff' | 'log' | 'commit' | 'fetch' | 'push' | 'init')
      : 'status';
    const res = await runProjectGit(projectId, valid, message, systemConfig.unlimited.toolExecutionTimeoutMs ? null : systemConfig.toolExecutionTimeoutMs, signal);
    invalidateSessionFileCache(sessionId, `project:${projectId}`, undefined, projectId);
    return {
      content: JSON.stringify({ ok: res.exitCode === 0, action: valid, ...res }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'create_custom_subagent') {
    if (authorityMode !== 'profi' && permissions.subagentExec === 'deny') {
      throw new Error('Создание субагентов отключено в Библиотеке разрешений (perm-subagent-exec = deny).');
    }
    const subName = typeof args.name === 'string' ? args.name.trim() : '';
    const purpose = typeof args.purpose === 'string' ? args.purpose.trim() : '';
    const instructions = typeof args.instructions === 'string' ? args.instructions.trim() : '';
    if (!subName || !purpose || !instructions) {
      throw new Error('Для создания субагента нужны name, purpose и instructions.');
    }
    if (modeDecision === 'confirm') {
      const req = createPendingCriticalConfirmation({
        projectId: projectId || '__global__',
        toolName: 'create_custom_subagent',
        toolArgs: args,
        rule: {
          id: 'chat-mode-create-subagent',
          actionType: 'bulk_operation',
          riskLevel: 'high',
          titleRu: `Режим ${mode.toUpperCase()}: подтверждение создания субагента`,
          titleEn: 'Chat mode: confirm subagent creation',
          descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед созданием субагента «${subName}».`,
          descriptionEn: `Mode policy requires confirmation before creating subagent ${subName}.`,
          examples: [subName],
        },
        targetSummary: subName,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Создание субагента «${subName}» ожидает подтверждения пользователя.`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }
    const readOnly = typeof args.readOnly === 'boolean' ? args.readOnly : true;
    const rawCaps = Array.isArray(args.allowedCapabilities)
      ? args.allowedCapabilities.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : readOnly
        ? ['list_files', 'read_file', 'search_code', 'read_knowledge']
        : ['list_files', 'read_file', 'search_code', 'read_knowledge', 'write_file'];
    const blueprint: CustomSubagentBlueprint = {
      id: `custom-sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: subName,
      purpose,
      instructions,
      allowedCapabilities: rawCaps,
      readOnly,
      createdBy: 'general-agent',
      createdAt: new Date().toISOString(),
      lastStatus: 'idle',
    };
    subagentsPool.push(blueprint);
    createdSubagents.push(blueprint);
    recordAgentEvent({
      category: 'subagent',
      level: 'info',
      status: 'completed',
      title: `Создан субагент: ${blueprint.name}`,
      summary: `${blueprint.purpose.slice(0, 140)} · права: ${blueprint.allowedCapabilities.join(', ')}`,
      source: 'general-agent-orchestrator',
      projectId: projectId || undefined,
      operationId,
      correlationId,
      sessionId,
      messageId,
      details: {
        subagentId: blueprint.id,
        readOnly: blueprint.readOnly,
      },
      trace: {
        stageId: `subagent-create-${blueprint.id}`,
        stageLabel: `Создание субагента: ${blueprint.name}`,
        actorType: 'agent',
        actorId: blueprint.id,
        operationKind: 'agent',
        handoffTarget: blueprint.name,
        outputSummary: blueprint.allowedCapabilities.join(', '),
      },
    });
    return {
      content: JSON.stringify({ ok: true, subagent: blueprint }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'delegate_subagent_task') {
    if (authorityMode !== 'profi' && permissions.subagentExec === 'deny') {
      throw new Error('Запуск субагентов отключён в Библиотеке разрешений (perm-subagent-exec = deny).');
    }
    const targetRef = typeof args.subagentIdOrName === 'string' ? args.subagentIdOrName.trim() : '';
    const objective = typeof args.objective === 'string' ? args.objective.trim() : '';
    if (!targetRef || !objective) {
      throw new Error('Укажите subagentIdOrName и objective для делегирования задачи.');
    }
    if (modeDecision === 'confirm') {
      const req = createPendingCriticalConfirmation({
        projectId: projectId || '__global__',
        toolName: 'delegate_subagent_task',
        toolArgs: { subagentIdOrName: targetRef, objective },
        rule: {
          id: 'chat-mode-delegate-subagent',
          actionType: 'bulk_operation',
          riskLevel: 'high',
          titleRu: `Режим ${mode.toUpperCase()}: подтверждение делегирования субагенту`,
          titleEn: 'Chat mode: confirm subagent delegation',
          descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед запуском субагента «${targetRef}».`,
          descriptionEn: `Mode policy requires confirmation before delegating to ${targetRef}.`,
          examples: [targetRef],
        },
        targetSummary: `${targetRef}: ${objective.slice(0, 120)}`,
        operationId,
        executionContext: {
          mode,
          authorityMode,
          providerId,
          model: provider.model,
          knowledgeRoot,
          sessionId,
          messageId,
          correlationId,
          permissions,
        },
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Делегирование задачи субагенту «${targetRef}» ожидает подтверждения пользователя.`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }
    const blueprint = subagentsPool.find(
      (item) => item.id === targetRef || item.name.toLowerCase() === targetRef.toLowerCase(),
    );
    if (!blueprint) {
      throw new Error(`Субагент «${targetRef}» не найден. Сначала создайте его через create_custom_subagent.`);
    }
    const turnResult = await runScopedSubagentTurn({
      blueprint,
      objective,
      projectId,
      knowledgeRoot,
      provider,
      providerId,
      providerFallbacks: providerFallbacks.map((candidate) => ({
        providerId: candidate.providerId,
        baseUrl: candidate.baseUrl,
        apiKey: candidate.apiKey,
        model: candidate.model,
      })),
      mode,
      authorityMode,
      permissions,
      chatModesConfig,
      pendingConfirmations,
      operationId,
      correlationId,
      sessionId,
      messageId,
      signal,
      systemConfig,
    });
    blueprint.lastTaskPrompt = objective;
    blueprint.lastResultSummary = turnResult.summary.slice(0, 1200);
    blueprint.lastStatus = turnResult.status;

    return {
      content: JSON.stringify({
        ok: turnResult.status === 'completed',
        subagentId: blueprint.id,
        subagentName: blueprint.name,
        subagentOperationId: turnResult.subagentOperationId,
        summary: turnResult.summary,
        readFiles: turnResult.readFiles,
        writtenFiles: turnResult.writtenFiles,
        searchedFiles: turnResult.searchedFiles,
      }),
      readFiles: turnResult.readFiles,
      openedFiles: turnResult.writtenFiles,
      writtenFiles: turnResult.writtenFiles,
      searchedFiles: turnResult.searchedFiles,
      subagentDurationMs: turnResult.durationMs,
    };
  }

  // Host system tools (PROFI by default, or explicitly unlocked in LITE/STANDARD by core policy)
  if (
    (name === 'list_directory' ||
      name === 'read_any_file' ||
      name === 'write_any_file' ||
      name === 'delete_any_file' ||
      name === 'exec_system_command') &&
    (authorityMode === 'profi' || toolPolicy.overridden)
  ) {
    if (modeDecision === 'confirm' || toolPolicy.decision === 'confirm') {
      const targetSummary =
        name === 'exec_system_command'
          ? String(args.command ?? '').trim().slice(0, 180)
          : String(args.path ?? '').trim().slice(0, 180);
      const req = createPendingCriticalConfirmation({
        projectId: projectId || '__global__',
        toolName: name,
        toolArgs: args,
        rule: {
          id: `core-policy-${name}`,
          actionType: name === 'exec_system_command' ? 'command' : name === 'delete_any_file' ? 'file_delete' : 'file_write',
          riskLevel: 'critical',
          titleRu: `Системный инструмент хоста (${toolPolicy.tier.toUpperCase()}): ${name}`,
          titleEn: `System host tool (${toolPolicy.tier.toUpperCase()}): ${name}`,
          descriptionRu: `Политика ядра требует явного подтверждения для выполнения системного инструмента ${name}.`,
          descriptionEn: `Core tool policy requires confirmation before running host tool ${name}.`,
          examples: [targetSummary || name],
        },
        targetSummary: targetSummary || name,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Системный инструмент «${name}» ожидает подтверждения пользователя (${toolPolicy.tier.toUpperCase()}).`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    const resolveHostPath = (raw: string): string => {
      const p = raw.trim();
      if (!p) throw new Error('Не указан путь.');
      if (path.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return path.resolve(p);
      const project = projectId ? getProjectById(projectId) : null;
      return path.resolve(project?.folderPath || process.cwd(), p);
    };

    if (name === 'list_directory') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
      const rawEntries = fs.readdirSync(target, { withFileTypes: true });
      const dirLimit = systemConfig.unlimited.maxInitialListedFiles
        ? rawEntries.length
        : systemConfig.maxInitialListedFiles;
      const entries = rawEntries.slice(0, dirLimit).map((e) => ({
        name: e.name,
        isDirectory: e.isDirectory(),
      }));
      return { content: JSON.stringify({ path: target, entries }), readFiles: [], openedFiles: [], searchedFiles: [] };
    }

    if (name === 'read_any_file') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
      const normalizedTarget = target.replace(/\\/g, '/');
      if (ENV_SECRET_PATH_RE.test(normalizedTarget)) {
        if (modePolicy.tools.secretsAccess === 'deny') {
          throw new Error(`Доступ к секретам/конфигу «${target}» запрещён настройками режима ${mode.toUpperCase()}.`);
        }
        if (modePolicy.tools.secretsAccess === 'confirm') {
          const req = createPendingCriticalConfirmation({
            projectId: projectId || '__global__',
            toolName: 'read_any_file',
            toolArgs: args,
            rule: {
              id: 'chat-mode-secrets-access',
              actionType: 'system_path',
              riskLevel: 'critical',
              titleRu: `Режим ${mode.toUpperCase()}: подтверждение чтения секрета`,
              titleEn: 'Chat mode: confirm secret file read',
              descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед доступом к ${target}.`,
              descriptionEn: `Mode policy requires confirmation before reading ${target}.`,
              examples: [target],
            },
            targetSummary: target,
            operationId,
          });
          pendingConfirmations.push(req);
          return {
            content: JSON.stringify({
              ok: false,
              requiresConfirmation: true,
              confirmationId: req.id,
              ruleId: req.ruleId,
              message: `Чтение секретного файла «${target}» ожидает подтверждения пользователя.`,
            }),
            readFiles: [],
            openedFiles: [],
            searchedFiles: [],
          };
        }
      }
      const scopeId = `host:${projectId || 'global'}`;
      let rawContent: string;
      if (sessionId) {
        let before: { version: string; sizeBytes: number } | null = null;
        try {
          before = getFileCacheVersion(target);
        } catch {
          before = null;
        }
        const cached = before
          ? workerFragmentDeduplicationCache.getSessionFileContent({
              sessionId,
              scopeId,
              normalizedPath: path.resolve(target),
              version: before.version,
            })
          : { status: 'miss' as const };
        if (cached.status === 'hit' && cached.content !== undefined) {
          rawContent = cached.content;
          recordSessionFileCacheEvent('FILE_CACHE_HIT', sessionId, scopeId, target, projectId || undefined);
        } else {
          if (cached.status === 'stale') {
            recordSessionFileCacheEvent('FILE_CACHE_INVALIDATED', sessionId, scopeId, target, projectId || undefined);
          }
          rawContent = fs.readFileSync(target, 'utf-8');
          if (before && before.sizeBytes <= 2 * 1024 * 1024) {
            try {
              const after = getFileCacheVersion(target);
              if (after.version === before.version) {
                workerFragmentDeduplicationCache.setSessionFileContent({
                  sessionId,
                  scopeId,
                  normalizedPath: path.resolve(target),
                  version: after.version,
                  content: rawContent,
                  contentHash: createHash('sha256').update(rawContent, 'utf-8').digest('hex'),
                });
                if (cached.status === 'stale') {
                  recordSessionFileCacheEvent('FILE_CACHE_REFRESHED', sessionId, scopeId, target, projectId || undefined);
                }
              }
            } catch {
              // The file changed or disappeared during the read; do not cache it.
            }
          }
        }
      } else {
        rawContent = fs.readFileSync(target, 'utf-8');
      }
      const startLine = args.startLine === undefined ? undefined : Number(args.startLine);
      const endLine = args.endLine === undefined ? undefined : Number(args.endLine);
      const fragment = extractLineFragment(rawContent, startLine, endLine);
      return {
        content: JSON.stringify({
          path: target,
          startLine: fragment.startLine,
          endLine: fragment.endLine,
          content: systemConfig.unlimited.maxFileReadChars
            ? fragment.content
            : fragment.content.slice(0, systemConfig.maxFileReadChars),
        }),
        readFiles: [target],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (name === 'write_any_file') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
      const normalizedTarget = target.replace(/\\/g, '/');
      if (ENV_SECRET_PATH_RE.test(normalizedTarget) && modePolicy.tools.secretsAccess === 'deny') {
        throw new Error(`Запись секретного файла «${target}» запрещена настройками режима ${mode.toUpperCase()}.`);
      }
      if (ENV_SECRET_PATH_RE.test(normalizedTarget) && modePolicy.tools.secretsAccess === 'confirm') {
        const req = createPendingCriticalConfirmation({
          projectId: projectId || '__global__',
          toolName: 'write_any_file',
          toolArgs: args,
          rule: {
            id: 'chat-mode-secrets-access',
            actionType: 'file_write',
            riskLevel: 'critical',
            titleRu: `Режим ${mode.toUpperCase()}: подтверждение записи секрета`,
            titleEn: 'Chat mode: confirm secret file write',
            descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед записью ${target}.`,
            descriptionEn: `Mode policy requires confirmation before writing ${target}.`,
            examples: [target],
          },
          targetSummary: target,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Запись секретного файла «${target}» ожидает подтверждения пользователя.`,
          }),
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
        };
      }
      const content = typeof args.content === 'string' ? args.content : '';
      const appendMode = args.append === true;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (appendMode && fs.existsSync(target)) {
        fs.appendFileSync(target, content, 'utf-8');
      } else {
        fs.writeFileSync(target, content, 'utf-8');
      }
      invalidateSessionFileCache(sessionId);
      return {
        content: JSON.stringify({
          ok: true,
          path: target,
          appended: appendMode,
          bytes: fs.existsSync(target) ? fs.statSync(target).size : Buffer.byteLength(content, 'utf-8'),
        }),
        readFiles: [target],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (name === 'delete_any_file') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
      const normalizedTarget = target.replace(/\\/g, '/');
      if (ENV_SECRET_PATH_RE.test(normalizedTarget) && modePolicy.tools.secretsAccess === 'deny') {
        throw new Error(`Удаление секретного файла «${target}» запрещено настройками режима ${mode.toUpperCase()}.`);
      }
      if (ENV_SECRET_PATH_RE.test(normalizedTarget) && modePolicy.tools.secretsAccess === 'confirm') {
        const req = createPendingCriticalConfirmation({
          projectId: projectId || '__global__',
          toolName: 'delete_any_file',
          toolArgs: args,
          rule: {
            id: 'chat-mode-secrets-access',
            actionType: 'file_delete',
            riskLevel: 'critical',
            titleRu: `Режим ${mode.toUpperCase()}: подтверждение удаления секрета`,
            titleEn: 'Chat mode: confirm secret file deletion',
            descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед удалением ${target}.`,
            descriptionEn: `Mode policy requires confirmation before deleting ${target}.`,
            examples: [target],
          },
          targetSummary: target,
          operationId,
        });
        pendingConfirmations.push(req);
        return {
          content: JSON.stringify({
            ok: false,
            requiresConfirmation: true,
            confirmationId: req.id,
            ruleId: req.ruleId,
            message: `Удаление секретного файла «${target}» ожидает подтверждения пользователя.`,
          }),
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
        };
      }
      if (fs.existsSync(target)) fs.unlinkSync(target);
      invalidateSessionFileCache(sessionId);
      return {
        content: JSON.stringify({ ok: true, path: target, deleted: !fs.existsSync(target) }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (name === 'exec_system_command') {
      const command = typeof args.command === 'string' ? args.command.trim() : '';
      const project = projectId ? getProjectById(projectId) : null;
      const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : project?.folderPath || os.homedir();
      const res = await execSystemCommandDirect(command, cwd, systemConfig.unlimited.toolExecutionTimeoutMs ? null : systemConfig.toolExecutionTimeoutMs, signal);
      invalidateSessionFileCache(sessionId);
      const maxStdoutChars = systemConfig.unlimited.maxCommandOutputChars
        ? Number.POSITIVE_INFINITY
        : systemConfig.maxCommandOutputChars;
      const maxStderrChars = systemConfig.unlimited.maxCommandOutputChars
        ? Number.POSITIVE_INFINITY
        : Math.max(1000, Math.floor(systemConfig.maxCommandOutputChars / 2));
      return {
        content: JSON.stringify({
          ok: res.exitCode === 0,
          ...res,
          stdout: Number.isFinite(maxStdoutChars) ? res.stdout.slice(0, maxStdoutChars) : res.stdout,
          stderr: Number.isFinite(maxStderrChars) ? res.stderr.slice(0, maxStderrChars) : res.stderr,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }
  }

  if (hasRegisteredBuiltinModuleTool(name)) {
    if (modeDecision === 'confirm') {
      const targetSummary = JSON.stringify(args).slice(0, 160);
      const req = createPendingCriticalConfirmation({
        projectId: projectId || '__global__',
        toolName: name,
        toolArgs: args,
        rule: {
          id: `chat-mode-module-${name}`,
          actionType: 'bulk_operation',
          riskLevel: 'high',
          titleRu: `Режим ${mode.toUpperCase()}: подтверждение инструмента модуля`,
          titleEn: 'Chat mode: confirm module tool',
          descriptionRu: `Настройки режима ${mode.toUpperCase()} требуют подтверждения перед вызовом ${name}.`,
          descriptionEn: `Mode policy requires confirmation before running module tool ${name}.`,
          examples: [name],
        },
        targetSummary: targetSummary || name,
        operationId,
      });
      pendingConfirmations.push(req);
      return {
        content: JSON.stringify({
          ok: false,
          requiresConfirmation: true,
          confirmationId: req.id,
          ruleId: req.ruleId,
          message: `Инструмент модуля «${name}» ожидает подтверждения пользователя.`,
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }
    const result = await executeRegisteredBuiltinModuleTool({
      toolName: name,
      rawArgs: args,
      projectId,
      mode: mode === 'act' ? 'act' : 'plan',
      authorityMode,
      signal,
      timeoutMs: systemConfig.unlimited.toolExecutionTimeoutMs ? 3600000 : systemConfig.toolExecutionTimeoutMs,
      operationId,
      rootDir: process.cwd(),
      pendingConfirmations,
    });
    return {
      content: result.content,
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  throw new Error(`Неизвестный инструмент: ${name}`);
}

function compactMessagesToBudget(
  messages: ChatMessage[],
  promptBudgetTokens: number,
  toolSchemaTokens: number,
): boolean {
  let changed = false;
  if (estimateChatMessagesTokens(messages, toolSchemaTokens) <= promptBudgetTokens) {
    return false;
  }

  // Pass 1: Compact older tool outputs while preserving the newest 4 messages verbatim
  const recentProtectIndex = Math.max(1, messages.length - 4);
  for (let i = 1; i < recentProtectIndex; i += 1) {
    const msg = messages[i];
    if (msg.role === 'tool' && msg.content && msg.content.length > 360) {
      msg.content = `${msg.content.slice(0, 260)}\n...[сокращено авто-оптимизатором контекста: исходно ${msg.content.length} симв.]`;
      changed = true;
    }
  }
  if (estimateChatMessagesTokens(messages, toolSchemaTokens) <= promptBudgetTokens) {
    return changed;
  }

  // Pass 2: Drop oldest conversational turns (avoid splitting assistant tool_calls from tool replies)
  let firstUserOrLatestIdx = -1;
  for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
    if (messages[idx]?.role === 'user') {
      firstUserOrLatestIdx = idx;
      break;
    }
  }
  while (
    messages.length > 3 &&
    estimateChatMessagesTokens(messages, toolSchemaTokens) > promptBudgetTokens
  ) {
    const removableIdx = messages.findIndex(
      (msg, idx) =>
        idx > 0 &&
        idx < Math.max(1, firstUserOrLatestIdx) &&
        msg.role !== 'tool' &&
        !(msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0),
    );
    if (removableIdx === -1) break;
    messages.splice(removableIdx, 1);
    if (removableIdx < firstUserOrLatestIdx) firstUserOrLatestIdx -= 1;
    changed = true;
  }
  if (estimateChatMessagesTokens(messages, toolSchemaTokens) <= promptBudgetTokens) {
    return changed;
  }

  // Pass 3: Trim auto-injected project file context block inside system prompt
  if (messages[0]?.role === 'system' && messages[0].content) {
    const sysText = messages[0].content;
    const marker = '## Контекст проекта\n';
    const markerIdx = sysText.indexOf(marker);
    if (markerIdx >= 0) {
      const afterMarker = sysText.indexOf('\n\nФайлы проекта, реально прочитанные приложением.', markerIdx);
      if (afterMarker > markerIdx + marker.length + 600) {
        messages[0] = {
          ...messages[0],
          content:
            sysText.slice(0, markerIdx + marker.length) +
            sysText.slice(markerIdx + marker.length, markerIdx + marker.length + 600) +
            '\n...[авто-контекст сжат для соблюдения лимита токенов — используй read_project_file при необходимости]' +
            sysText.slice(afterMarker),
        };
        changed = true;
      }
    }
  }

  // Pass 4: If still slightly over, trim oldest remaining non-system message bodies safely
  for (let i = 1; i < messages.length - 1; i += 1) {
    if (estimateChatMessagesTokens(messages, toolSchemaTokens) <= promptBudgetTokens) break;
    const msg = messages[i];
    if (msg.content && msg.content.length > 800) {
      msg.content = `${msg.content.slice(0, 600)}\n...[сжато под лимит токенов]`;
      changed = true;
    }
  }

  return changed;
}

export async function executeGeneralAgentTask(input: {
  projectId: string;
  knowledgeRoot?: string;
  provider: AgentProvider;
  providerId?: string;
  credentialScope?: 'primary' | 'subagent';
  roleId?: string;
  messages: ChatMessage[];
  contextSections?: ContextInspectorSourceSection[];
  mode?: 'chat' | 'plan' | 'act';
  authorityMode?: GeneralAgentAuthorityMode;
  chatModesConfig?: ChatModesConfig;
  customSubagents?: CustomSubagentBlueprint[];
  contextSize?: number;
  tokenBudget?: Partial<TokenBudgetSettings>;
  provisionedContext?: ProvisionedWorkerContext;
  allowedCapabilities?: string[];
  enforceCapabilityScope?: boolean;
  workerContextOnly?: boolean;
  coordinatorMode?: boolean;
  sessionId?: string;
  messageId?: string;
  signal?: AbortSignal;
  operationId?: string;
  resumeCheckpoint?: unknown;
  onCheckpoint?: (checkpoint: unknown) => Promise<void>;
  diagnosticOperationId?: string;
  parentOperationId?: string;
  correlationId?: string;
  onToolCall?: (
    name: string,
    status: 'running' | 'completed' | 'failed' | 'cancelled',
    summary: string,
    trace: AgentTraceMetadata,
    durationMs?: number,
    meta?: { diagnostic?: DiagnosticError },
  ) => void;
  onTrace?: (
    trace: AgentTraceMetadata,
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'info',
    summary: string,
    durationMs?: number,
    meta?: { diagnostic?: DiagnosticError },
  ) => void;
  onContextSnapshot?: (snapshot: ContextInspectorSnapshot) => void;
  onContentDelta?: (delta: string) => void;
  onContentReset?: (reason: 'next-round' | 'retry') => void;
  runTeamExecution?: (objective: string) => Promise<TeamExecutionResult>;
}): Promise<{
  content: string;
  readFiles: string[];
  openedFiles: string[];
  writtenFiles: string[];
  searchedFiles: string[];
  toolCalls: number;
  pendingConfirmations: CriticalActionConfirmationRequest[];
  createdSubagents: CustomSubagentBlueprint[];
  usage?: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
    estimatedPromptTokens: number;
    tokensPerSecond: number | null;
    compacted: boolean;
  };
}> {
  const projectId = input.projectId.trim();
  const authorityMode: GeneralAgentAuthorityMode = input.authorityMode ?? 'standard';
  const mode: 'chat' | 'plan' | 'act' = input.mode ?? 'plan';
  const bypassProjectGate = authorityMode === 'god' || authorityMode === 'profi';
  const taskStartedAt = Date.now();
  let taskContextLimit = typeof input.contextSize === 'number' && Number.isInteger(input.contextSize) && input.contextSize >= 512
    ? input.contextSize
    : 16384;
  let taskUsageRecorded = false;

  if (input.signal?.aborted) throw new Error('Запрос отменён до подготовки контекста.');
  const policyDoc = readAgentToolPolicy();
  const hasUnlockedHostTool = PROFI_HOST_SUBTOOL_IDS.some(
    (id) => resolveToolAccessInMode(id, authorityMode, { policy: policyDoc }).decision !== 'deny',
  );
  const preloadedChatModesConfig = input.chatModesConfig ?? readCurrentChatModesConfig();
  const modeHasAnyToolsForProjectGate = hasAnyModeToolsEnabled(preloadedChatModesConfig.modes[mode]);
  if (modeHasAnyToolsForProjectGate && !projectId && authorityMode !== 'profi' && !hasUnlockedHostTool) {
    throw new Error('Для анализа кода необходимо подключить проект.');
  }
  let baseUrl = input.provider.baseUrl.trim().replace(/\/+$/, '');
  let model = input.provider.model.trim();
  let activeProviderId = input.providerId;
  let activeApiKey = input.provider.apiKey ?? '';
  if (!baseUrl || !model) throw new Error('Не заданы адрес провайдера или модель.');

  const initialMessages: ChatMessage[] = input.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  const requestFingerprint = createHash('sha256').update(JSON.stringify({
    projectId,
    providerBaseUrl: baseUrl,
    providerId: activeProviderId ?? null,
    model,
    temperature: input.provider.temperature ?? null,
    mode,
    authorityMode,
    credentialScope: input.credentialScope ?? 'primary',
    roleId: input.roleId ?? null,
    sessionId: input.sessionId ?? null,
    messageId: input.messageId ?? null,
    contextSize: input.contextSize ?? null,
    tokenBudget: input.tokenBudget ?? null,
    customSubagents: input.customSubagents ?? [],
    messages: initialMessages,
  })).digest('hex');
  const resumeCheckpoint = input.resumeCheckpoint === undefined
    ? undefined
    : isAgentResumeCheckpoint(input.resumeCheckpoint)
      ? input.resumeCheckpoint
      : (() => { throw new Error('Сохранённое состояние агента повреждено или не является безопасной точкой продолжения.'); })();
  if (resumeCheckpoint && resumeCheckpoint.requestFingerprint !== requestFingerprint) {
    throw new Error('Запрос не совпадает с сохранённой задачей HUB; продолжение с другим контекстом запрещено.');
  }
  let messages: ChatMessage[] = resumeCheckpoint
    ? resumeCheckpoint.messages.map((message) => ({ ...message, tool_calls: message.tool_calls?.map((call) => ({ ...call, function: { ...call.function } })) }))
    : initialMessages;
  const rawUserPrompt = [...initialMessages].reverse().find((message) => message.role === 'user')?.content ?? '';
  let totalModelDurationMs = 0;
  let toolsTotalMs = 0;
  let subagentTotalMs = 0;
  let contextPrepMs = 0;
  let totalToolCalls = 0;
  let roundsExecuted = 0;
  let retryCount = 0;
  let failedStage: string | null = null;
  let lastPromptTokens: number | null = null;
  let totalPromptTokens = 0;
  let hasPromptTokenUsage = false;
  let totalCompletionTokens = 0;
  let lastReportedSpeed: number | null = null;
  let agentExecutionClosed = false;

  const emitTrace = (
    trace: AgentTraceMetadata,
    status: 'running' | 'completed' | 'failed' | 'cancelled' | 'info',
    summary: string,
    durationMs?: number,
    meta?: { diagnostic?: DiagnosticError },
  ) => {
    if (input.onTrace) {
      input.onTrace(trace, status, summary, durationMs, meta);
      return;
    }
    recordAgentEvent({
      category: trace.actorType === 'model' ? 'model' : 'agent',
      level: status === 'failed' ? 'error' : status === 'cancelled' || status === 'info' ? 'warning' : 'info',
      status,
      title: trace.stageLabel,
      summary,
      source: 'general-agent-orchestrator',
      projectId: projectId || undefined,
      operationId: input.operationId,
      parentOperationId: input.parentOperationId,
      correlationId: input.correlationId ?? input.operationId,
      sessionId: input.sessionId,
      messageId: input.messageId,
      ...(typeof durationMs === 'number' ? { durationMs } : {}),
      ...(meta?.diagnostic ? { diagnostic: meta.diagnostic } : {}),
      trace: { operationKind: trace.actorType === 'model' ? 'model' : 'agent', ...trace },
    });
  };

  emitTrace(
    {
      stageId: 'request-received',
      stageLabel: 'Получение пользовательского сообщения',
      actorType: 'runtime',
      actorId: 'general-agent-entry',
      stepKind: 'request-received',
      providerId: activeProviderId,
      modelId: model,
      inputSummary: `Сообщений в запросе: ${messages.length}; длина prompt: ${rawUserPrompt.length} симв.; режим: ${mode}/${authorityMode}`,
    },
    'completed',
    `Получен запрос (${rawUserPrompt.length} симв.)`,
    0,
  );
  const recordOrchestratorDecisionTrace = (
    event: Omit<DecisionTraceEvent, 'schema_version' | 'event_id' | 'seq' | 'timestamp' | 'execution_attempt_id' | 'snapshot_id' | 'alternatives' | 'evidence_refs' | 'policy_checks' | 'input_refs' | 'output_refs' | 'contract_versions'> &
      Partial<Pick<DecisionTraceEvent, 'alternatives' | 'evidence_refs' | 'policy_checks' | 'input_refs' | 'output_refs' | 'contract_versions'>>,
  ) => {
    const attemptId = input.operationId?.trim();
    if (!attemptId) return;
    try {
      recordDecisionTraceEvent({
        execution_attempt_id: attemptId,
        snapshot_id: null,
        contract_versions: event.contract_versions ?? { general_agent_orchestrator: '1.0.0' },
        ...event,
      });
    } catch {
      // Non-fatal: DecisionTrace errors must never break agent execution.
    }
  };

  recordOrchestratorDecisionTrace({
    event_type: 'intent_resolution',
    actor: { type: input.workerContextOnly ? 'specialization' : 'general_agent', id: input.roleId ?? 'general-agent' },
    phase_id: 'request-received',
    decision: `Запрос General Agent (${mode}/${authorityMode})${projectId ? ` · project=${projectId}` : ''}`,
    input_refs: [
      `mode:${mode}`,
      `authority:${authorityMode}`,
      ...(projectId ? [`project:${projectId}`] : []),
      ...(input.parentOperationId ? [`parent_op:${input.parentOperationId}`] : []),
    ],
    output_refs: [`model:${activeProviderId || 'unknown'}/${model}`],
    status: 'ok',
  });

  emitTrace(
    {
      stageId: 'agent-execution',
      stageLabel: 'Операция General Agent',
      actorType: 'agent',
      actorId: 'general-agent',
      operationKind: 'agent',
      providerId: activeProviderId,
      modelId: model,
      inputSummary: `Режим: ${mode}/${authorityMode}${projectId ? `; проект: ${projectId}` : ''}`,
    },
    'running',
    'Запущено выполнение General Agent',
  );

  const finalizeAgentTrace = (
    status: 'completed' | 'failed' | 'cancelled',
    summary: string,
  ) => {
    if (agentExecutionClosed) return;
    agentExecutionClosed = true;
    const totalDurationMs = Math.max(0, Date.now() - taskStartedAt);
    emitTrace(
      {
        stageId: 'agent-execution',
        stageLabel: 'Операция General Agent',
        actorType: 'agent',
        actorId: 'general-agent',
        operationKind: 'agent',
        stepKind: status === 'completed' ? 'completed' : 'error',
        providerId: activeProviderId,
        modelId: model,
        promptTokens: hasPromptTokenUsage ? totalPromptTokens : null,
        completionTokens: totalCompletionTokens > 0 ? totalCompletionTokens : null,
        totalTokens: hasPromptTokenUsage ? totalPromptTokens + totalCompletionTokens : null,
        tokensPerSecond: lastReportedSpeed,
        retryCount,
        outputSummary: summary,
        metrics: {
          contextPrepMs,
          modelTotalMs: totalModelDurationMs,
          toolsTotalMs,
          subagentTotalMs: subagentTotalMs > 0 ? subagentTotalMs : null,
          modelRounds: roundsExecuted,
          toolCalls: totalToolCalls,
          retryCount,
          failedStage,
        },
      },
      status,
      summary,
      totalDurationMs,
    );
    recordOrchestratorDecisionTrace({
      event_type: status === 'completed' ? 'execution_completed' : status === 'cancelled' ? 'execution_cancelled' : 'execution_failed',
      actor: { type: input.workerContextOnly ? 'specialization' : 'general_agent', id: input.roleId ?? 'general-agent' },
      phase_id: 'agent-execution',
      decision: summary || `General Agent: ${status}`,
      input_refs: [
        `mode:${mode}`,
        `authority:${authorityMode}`,
        ...(projectId ? [`project:${projectId}`] : []),
      ],
      output_refs: [
        `model:${activeProviderId || 'unknown'}/${model}`,
        `rounds:${roundsExecuted}`,
        `tool_calls:${totalToolCalls}`,
      ],
      status: status === 'completed' ? 'ok' : status === 'cancelled' ? 'cancelled' : 'failed',
      failure_code: status === 'completed' ? null : failedStage ?? status,
    });
  };

  try {
  const sysContextStartedAt = Date.now();
  const settingsManifest = await readAppSettings();
  const systemConfig = normalizeSystemConfig(settingsManifest?.settings.systemConfig);
  const chatModesConfig = input.chatModesConfig ?? normalizeChatModesConfig(settingsManifest?.settings.chatModesConfig);
  const modePolicy = chatModesConfig.modes[mode];
  const modeHasTools = hasAnyModeToolsEnabled(modePolicy);
  const llamaOptimization = normalizeLlamaOptimizationSettings(settingsManifest?.settings.llamaOptimization);
  const allAgentProviders = [
    ...(settingsManifest?.settings.freeProviders ?? []),
    ...(settingsManifest?.settings.subagentConfig?.providers ?? []),
    ...(input.roleId ? (settingsManifest?.settings.subagentConfig?.providerProfilesByRole?.[input.roleId]?.providers ?? []) : []),
  ];
  const isLocalLlamaProvider =
    activeProviderId === 'prov-llama-cpp' ||
    activeProviderId === 'sub-prov-llama-cpp' ||
    allAgentProviders.some((item) => item.id === activeProviderId && item.kind === 'llama-cpp');
  const routeScope = input.credentialScope === 'subagent' ? (input.roleId ? 'role_profile' : 'subagent') : 'primary';
  let providerFallbacksLoaded = false;
  let providerFallbacks: Array<{ providerId: string; baseUrl: string; apiKey: string; model: string; scope: string }> = [];
  const loadProviderFallbacks = async () => {
    if (providerFallbacksLoaded) return providerFallbacks;
    providerFallbacksLoaded = true;
    if (!activeProviderId) return providerFallbacks;
    const routeResolution = await resolveModelRouteWithSecrets({
      taskType: 'chat',
      credentialScope: routeScope,
      roleId: input.roleId,
      preferredProviderId: activeProviderId,
      preferredModel: model,
      allowFallback: true,
    }).catch(() => null);
    providerFallbacks = [...(routeResolution?.selected ? [routeResolution.selected] : []), ...(routeResolution?.fallbacks ?? [])]
      .filter((candidate, index, candidates) => candidate.providerId !== activeProviderId && candidate.scope === routeScope && candidates.findIndex((item) => item.providerId === candidate.providerId) === index)
      .slice(0, 4);
    return providerFallbacks;
  };
  if (!(isLocalLlamaProvider && llamaOptimization.skipModelRouterWhenExplicit)) {
    await loadProviderFallbacks();
  }
  if (isLocalLlamaProvider && llamaOptimization.warnOnCpuOrPartialOffload) {
    const llamaSnap = getLlamaCppStatus();
    const gpu = llamaSnap.gpu;
    const isCpu = gpu?.activeBackend === 'cpu' || (gpu?.offloadedLayers === 0 && (gpu?.totalLayers ?? 0) > 0);
    const isPartial = gpu?.offloadedLayers !== null && gpu?.offloadedLayers !== undefined && gpu?.totalLayers !== null && gpu?.totalLayers !== undefined && gpu.totalLayers > 0 && gpu.offloadedLayers > 0 && gpu.offloadedLayers < gpu.totalLayers;
    if (isCpu || isPartial) {
      emitTrace(
        {
          stageId: 'llama-gpu-warning',
          stageLabel: 'Предупреждение о GPU/CPU llama-server',
          actorType: 'agent',
          actorId: 'llama-runtime-check',
          providerId: activeProviderId,
          modelId: model,
          stepKind: 'completed',
        },
        'info',
        isCpu
          ? 'llama-server работает на CPU (0 слоёв на GPU) — ответы могут быть существенно медленнее.'
          : `Частичный offload на GPU (${gpu?.offloadedLayers}/${gpu?.totalLayers} слоёв) — возможны задержки из-за выгрузки части модели в RAM/CPU.`,
        0,
      );
    }
  }
  const permissions = resolveEffectivePermissions(settingsManifest?.settings.permissions);
  if (!bypassProjectGate && permissions.fsRead === 'deny' && projectId) {
    throw new Error('Чтение файлов проекта отключено в Библиотекой разрешений (perm-fs-read = deny).');
  }
  const configuredContextSize =
    typeof input.contextSize === 'number' && Number.isInteger(input.contextSize) && input.contextSize >= 512
      ? input.contextSize
      : settingsManifest?.settings.inferenceSettings?.contextSize ?? 16384;
  taskContextLimit = configuredContextSize;
  const tokenBudget = normalizeTokenBudget({
    ...(settingsManifest?.settings.tokenBudget ?? {}),
    ...(input.tokenBudget ?? {}),
  });
  const activeModuleIds = getModuleSystemSnapshot().modules
    .filter((mod) => mod.enabled && mod.status === 'active')
    .map((mod) => mod.id);
  const contextModuleActive = isBuiltinModuleActive('builtin.context');
  const knowledgeModuleActive = isBuiltinModuleActive('builtin.knowledge');
  const agentsModuleActive = isBuiltinModuleActive('builtin.agents');
  const sysContextDurationMs = Math.max(0, Date.now() - sysContextStartedAt);
  emitTrace(
    {
      stageId: 'system-context',
      stageLabel: 'Подготовка системного контекста',
      actorType: 'runtime',
      actorId: 'agent-orchestrator',
      stepKind: 'context-system',
      providerId: activeProviderId,
      modelId: model,
      outputSummary: `Полномочия: ${authorityMode}; режим: ${mode}; окно: ${configuredContextSize} токенов${activeModuleIds.length ? `; модули: ${activeModuleIds.join(', ')}` : ''}`,
    },
    'completed',
    'Системный контекст и правила разрешений подготовлены',
    sysContextDurationMs,
  );

  const projectContextStartedAt = Date.now();
  const readFiles = new Set<string>();
  const openedFiles = new Set<string>();
  const searchedFiles = new Set<string>();
  const writtenFiles = new Set<string>();
  const fileWriteFailures: string[] = [];
  const unresolvedWriteFailures = new Map<string, string>();
  const pendingConfirmations: CriticalActionConfirmationRequest[] = [];
  const createdSubagents: CustomSubagentBlueprint[] = [];
  const subagentsPool: CustomSubagentBlueprint[] = [...(input.customSubagents ?? []).map((item) => ({ ...item }))];

  const prompt = [...initialMessages].reverse().find((message) => message.role === 'user')?.content ?? '';
  let roleReadOnly = false;
  const roleSuffix = input.roleId?.match(/^role-(.+)$/)?.[1];
  if (roleSuffix && input.knowledgeRoot) {
    try {
      const roleDocument = readApprovedKnowledgeDocument(input.knowledgeRoot, 'role.' + roleSuffix);
      const constraints = roleDocument.content.match(/(?:^|\n)##\s*Constraints\s*\n([\s\S]*?)(?=\n##\s|$)/i)?.[1] ?? '';
      roleReadOnly = /\bread[- ]only\b|\bdo not write\b|не\s+(?:писать|создавать|изменять|удалять|записывать)/iu.test(constraints);
    } catch {
      roleReadOnly = false;
    }
  }
  const filePathPattern = /(?:^|[\s("'`«“])((?:\.{1,2}[\\/])?(?:[\w@.-]+[\\/])*[\w@.-]+\.[a-z][a-z0-9]{0,9})(?=$|[\s"'`»”),;:.!?])/gi;
  const isPlausibleFilePath = (candidate: string): boolean => {
    const normalized = candidate.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!normalized || /^\d+(?:\.\d+)+$/.test(normalized)) return false;
    if (!/\.[a-z][a-z0-9]{0,9}$/i.test(normalized)) return false;
    if (!normalized.includes('/') && /\.(?:com|org|net|ru|io|dev|ai|edu|gov)$/i.test(normalized)) return false;
    return true;
  };
  const nonDiskDeliverableClausePattern =
    /^\s*(?:[а-яёa-z0-9_-]+\s+){0,3}(?:таблиц\p{L}*|карт\p{L}*|схем\p{L}*|план\p{L}*|спис\p{L}*|отч[её]т\p{L}*|ответ\p{L}*|резюме|структур\p{L}*|диаграмм\p{L}*|анализ\p{L}*|обзор\p{L}*|документац\p{L}*|документ\p{L}*|table|map|diagram|list|report|summary|outline|response|analysis|overview)\b/iu;
  const explicitDiskDestinationPattern =
    /(?:^|[\s,])(?:в\s+файл|на\s+диск|в\s+[\w@.-]+\.[a-z][a-z0-9]{0,9}|to\s+file|to\s+disk|into\s+[\w@.-]+\.[a-z][a-z0-9]{0,9})/iu;
  const writeActionPattern = /созда|напис|сохран|запис|измен|обнов|исправ|добав|перепис|переимен|реализ|create|write|edit|modify|update|fix|add|rewrite|rename|implement/gi;
  const anyMutationPattern = /созда|напис|сохран|запис|измен|обнов|исправ|добав|перепис|переимен|реализ|удал|create|write|edit|modify|update|fix|add|rewrite|rename|implement|delete|remove/gi;
  const isExplicitDiskPathCandidate = (source: string, match: RegExpMatchArray, actionPrefix: string): boolean => {
    const candidate = match[1];
    if (candidate.includes('/')) return true;
    const start = match.index ?? 0;
    const before = source.slice(Math.max(0, start - 80), start);
    const after = source.slice(start + match[0].length, start + match[0].length + 48);
    if (/(?:файл|file|путь|path|filename|имя файла)\s*[^.!?\n]{0,40}$/iu.test(before)) return true;
    const tokenPrefix = match[0].slice(0, match[0].indexOf(candidate));
    const quoted = /[«“'\x60]/.test(tokenPrefix) && /^\s*[»”'\x60]/.test(after);
    if (quoted) return true;
    const directAction = /(?:созда\p{L}*|напис\p{L}*|сохран\p{L}*|запис\p{L}*|измен\p{L}*|обнов\p{L}*|исправ\p{L}*|добав\p{L}*|create|write|save|edit|modify|update|fix|add)\s+(?:(?:новый|новую|новое|a|an|the)\s+)?$/iu.test(actionPrefix + before);
    const validContinuation = /^\s*(?:$|[.,;!?]|и\b|and\b|в\s+(?:проект|папк|каталог)|на\s+диск|to\s+(?:the\s+)?project|in\s+the\s+project)/iu.test(after);
    return directAction && validContinuation;
  };
  const requestedFilePaths = [...prompt.matchAll(writeActionPattern)].flatMap((action) => {
    const segmentStart = action.index! + action[0].length;
    const boundedSlice = prompt.slice(segmentStart, segmentStart + 180);
    const sentenceStop = boundedSlice.search(/[\n!?;]|\.(?=\s|$)/);
    const remainder = sentenceStop >= 0 ? boundedSlice.slice(0, sentenceStop) : boundedSlice;
    const nextMutation = anyMutationPattern.exec(remainder);
    anyMutationPattern.lastIndex = 0;
    const segment = remainder.slice(0, nextMutation?.index ?? remainder.length);
    if (nonDiskDeliverableClausePattern.test(segment) && !explicitDiskDestinationPattern.test(segment)) {
      return [];
    }
    return [...segment.matchAll(filePathPattern)]
      .filter((match) => isExplicitDiskPathCandidate(segment, match, prompt.slice(0, segmentStart)))
      .map((match) => match[1].replace(/\\/g, '/').replace(/^\.\//, ''))
      .filter(isPlausibleFilePath);
  });
  const nonFileDeliverablePhrasePattern =
    /(?:^|[\s,])(?:созда\p{L}*|напис\p{L}*|состав\p{L}*|сдела\p{L}*|сформиру\p{L}*|спроектиру\p{L}*|create|write|build|make|draft)\s+(?:[а-яёa-z0-9_-]+\s+){0,3}(?:таблиц\p{L}*|карт\p{L}*|схем\p{L}*|план\p{L}*|спис\p{L}*|отч[её]т\p{L}*|ответ\p{L}*|резюме|структур\p{L}*|диаграмм\p{L}*|анализ\p{L}*|обзор\p{L}*|документац\p{L}*|документ\p{L}*|table|map|diagram|list|report|summary|outline|response|analysis|overview)(?!\s+(?:в\s+файл|на\s+диск|to\s+file|to\s+disk))/giu;
  const promptForMutationCheck = prompt.replace(nonFileDeliverablePhrasePattern, ' ');
  const mutationVerbInSentence =
    /(?<![\p{L}\p{N}_])(?:созда\p{L}*|напис\p{L}*|сохран\p{L}*|запис\p{L}*|измен\p{L}*|обнов\p{L}*|исправ\p{L}*|добав\p{L}*|перепис\p{L}*|переимен\p{L}*|рефактор\p{L}*|реализ\p{L}*|create|write|edit|modify|update|fix|add|rewrite|rename|refactor|implement|save)/iu;
  const mutationTargetInSentence =
    /(?<![\p{L}\p{N}_])(?:файл\p{L}*|код\p{L}*|функц\p{L}*|метод\p{L}*|класс\p{L}*|компонент\p{L}*|модул\p{L}*|скрипт\p{L}*|эндпоинт\p{L}*|маршрут\p{L}*|роут\p{L}*|страниц\p{L}*|тест\p{L}*|конфиг\p{L}*|ошиб\p{L}*|баг\p{L}*|file|code|function|method|class|component|module|script|endpoint|route|page|test|config|bug|error|feature|приложен\p{L}*|проект\p{L}*|сайт\p{L}*|сервис\p{L}*|application|project|app|website|site|service)(?![\p{L}\p{N}_])/iu;
  const negatedMutationInSentence =
    /(?:только\s+анализ|только\s+отч[её]т|без\s+изменений|ничего\s+не\s+менять|не\s+меняй|не\s+изменяй|не\s+вноси|не\s+трогай|read[- ]only|analysis\s+only)/iu;
  const hasClauseLevelFileMutationIntent = promptForMutationCheck
    .split(/(?:[\n!?]+|\.(?=\s|$))/)
    .some((clause) =>
      clause.trim().length > 0 &&
      !negatedMutationInSentence.test(clause) &&
      mutationVerbInSentence.test(clause) &&
      mutationTargetInSentence.test(clause),
    );
  const fileMutationRequested =
    !roleReadOnly &&
    modePolicy.tools.writeAndEditFiles !== 'deny' &&
    (requestedFilePaths.length > 0 || hasClauseLevelFileMutationIntent);
  const normalizeEvidencePath = (filePath: string) =>
    filePath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
  const normalizeReadPath = (filePath: string) => {
    const normalized = normalizeEvidencePath(filePath);
    return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
  };
  const projectListedFiles = projectId ? listProjectFiles(projectId) : [];
  const getUnsupportedReadClaims = (content: string): string[] => {
    const verifiedReadPaths = new Set([...readFiles, ...openedFiles].map(normalizeReadPath));
    const readClaimPattern =
      /(?<![\p{L}\p{N}_])(?:прочитал(?:а|и)?|изучил(?:а|и)?|проанализировал(?:а|и)?|проверил(?:а|и)?|открыл(?:а|и)?|читаю|изучаю|анализирую|проверяю|read|opened|inspected|analyzed|analysed|reviewed|reading|analyzing|analysing|inspecting)(?![\p{L}\p{N}_])/iu;
    const negatedReadClaimPattern =
      /(?<![\p{L}\p{N}_])(?:не|пока не|ещё не|еще не|not|never|haven't|hasn't|didn't)\s+(?:уже\s+)?(?:прочитал\w*|изучил\w*|проанализировал\w*|проверил\w*|открыл\w*|читаю|изучаю|анализирую|проверяю|read|opened|inspected|analyzed|analysed|reviewed|reading|analyzing|analysing|inspecting)(?![\p{L}\p{N}_])/iu;
    const unsupported = new Set<string>();

    for (const match of content.matchAll(filePathPattern)) {
      const filePath = normalizeEvidencePath(match[1]);
      if (!isPlausibleFilePath(filePath)) continue;
      if (verifiedReadPaths.has(normalizeReadPath(filePath))) continue;
      const contextStart = Math.max(0, match.index! - 120);
      const contextEnd = Math.min(content.length, match.index! + match[0].length + 120);
      const context = content.slice(contextStart, contextEnd);
      if (readClaimPattern.test(context) && !negatedReadClaimPattern.test(context)) {
        unsupported.add(filePath);
      }
    }

    return [...unsupported];
  };
  const getFabricatedProjectPaths = (content: string): string[] => {
    if (!projectId || projectListedFiles.length === 0) return [];
    const existingSet = new Set([
      ...projectListedFiles.map((f) => normalizeReadPath(f.path)),
      ...writtenFiles.values(),
    ].map(normalizeReadPath));
    const promptLower = prompt.toLowerCase();
    const repoScopedPathPattern =
      /(?:^|[\s("'`«“|])((?:\.{1,2}[\\/])?(?:src|server|scripts|tests|docs|designer|public|electron|src-tauri)[\\/][\w@./-]+\.[a-z][a-z0-9]{0,9})(?=$|[\s"'`»”),;:.!?|])/gi;
    const hypotheticalOrNegatedPattern =
      /(?<![\p{L}\p{N}_])(?:не\s+существует|отсутствует|не\s+найден[ао]?|его\s+нет|её\s+нет|их\s+нет|не\s+обнаружен[ао]?|не\s+прочитан[ао]?|не\s+входит|целев\p{L}*|предлагаем\p{L}*|планируем\p{L}*|можно\s+создать|будет\s+создан[ао]?|пример\p{L}*|missing|not\s+found|does\s+not\s+exist|doesn't\s+exist|proposed|target|to\s+be\s+created|example)(?![\p{L}\p{N}_])/iu;
    const fabricated = new Set<string>();

    for (const match of content.matchAll(repoScopedPathPattern)) {
      const candidate = normalizeEvidencePath(match[1]);
      if (!isPlausibleFilePath(candidate)) continue;
      if (/[*<>?{}]|\.\.\./.test(candidate)) continue;
      const norm = normalizeReadPath(candidate);
      if (existingSet.has(norm)) continue;
      if (promptLower.includes(candidate.toLowerCase())) continue;
      const contextStart = Math.max(0, match.index! - 140);
      const contextEnd = Math.min(content.length, match.index! + match[0].length + 140);
      const context = content.slice(contextStart, contextEnd);
      if (hypotheticalOrNegatedPattern.test(context)) continue;
      fabricated.add(candidate);
    }

    return [...fabricated].slice(0, 8);
  };
  const getUnsupportedProgressClaims = (content: string): boolean => [
    /(?<![\p{L}\p{N}_])(?:я\s+(?:уже\s+)?начал[ао]?\s+(?:этот\s+)?процесс|я\s+сейчас\s+(?:читаю|изучаю|анализирую|проверяю)|сейчас\s+(?:читаю|изучаю|анализирую|проверяю)|как только (?:получу|получим)(?![\p{L}\p{N}_])|(?:пожалуйста,?\s*)?подожди(?:те)?(?![\p{L}\p{N}_])|ожидай(?:те)?(?![\p{L}\p{N}_])|please wait(?![\p{L}\p{N}_])|wait\s+(?:while|until|for)(?![\p{L}\p{N}_])|i(?:'m| am) (?:currently )?(?:reading|analyzing|inspecting|checking)|i(?:'ve| have) started (?:the )?(?:process|audit)(?![\p{L}\p{N}_]))/iu,
    /(?<![\p{L}\p{N}_])(?:я\s+)?(?:жду|ожидаю)\s*(?:,?\s*)?(?:пока|передачи|получения|содержимого|данных)/iu,
    /(?<![\p{L}\p{N}_])(?:я\s+)?(?:отправил[ао]?|передал[ао]?|попросил[ао]?)\s+(?:команду|запрос)\s+(?:системе|приложению|модели)/iu,
    /(?<![\p{L}\p{N}_])(?:не могу|не смогу|не получится)[^.!?\n]{0,120}пока\s+не\s+(?:получу|получим|получит|будет передан)/iu,
    /(?<![\p{L}\p{N}_])как только[^.!?\n]{0,120}(?:получу|получим|появится|передаст|предоставит|будут получены)/iu,
    /(?<![\p{L}\p{N}_])(?:система|приложение)[^.!?\n]{0,100}(?:передаст|предоставит|переда[дс]т мне)/iu,
    /(?<![\p{L}\p{N}_])(?:please wait|wait for (?:the )?(?:system|file|contents?)|i(?:'m| am) waiting for|i(?:'ve| have) asked the system)/iu,
  ].some((pattern) => pattern.test(content));
  const getUnsupportedClaims = (content: string): string[] => {
    const claims = getUnsupportedReadClaims(content);
    const fabricated = getFabricatedProjectPaths(content);
    if (fabricated.length > 0) {
      claims.push(`несуществующие пути репозитория: ${fabricated.join(', ')}`);
    }
    if (getUnsupportedProgressClaims(content)) {
      claims.push('неподтверждённое заявление о текущей обработке или просьба ждать');
    }
    return claims;
  };
  const verifyFileMutationCompletion = (content: string): string => {
    if (!fileMutationRequested) return content;

    const written = [...writtenFiles];
    const normalizeForCompare = (filePath: string) => {
      const normalized = normalizeEvidencePath(filePath);
      return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
    };
    const writtenPaths = new Set(written.map(normalizeForCompare));
    const missingRequestedPaths = requestedFilePaths.filter((filePath) => !writtenPaths.has(normalizeForCompare(filePath)));
    const pendingWritePaths = pendingConfirmations
      .filter((confirmation) => confirmation.toolName === 'write_project_file' || confirmation.toolName === 'edit_project_file')
      .map((confirmation) => confirmation.targetSummary);
    const pendingPaths = new Set(pendingWritePaths.map(normalizeForCompare));
    const unfulfilledPaths = missingRequestedPaths.filter((filePath) => !pendingPaths.has(normalizeForCompare(filePath)));
    const unresolvedFailures = [...unresolvedWriteFailures.values()];
    const failureDetails = (unresolvedFailures.length > 0 ? unresolvedFailures : fileWriteFailures).slice(-3).join(' | ');

    if (shouldRejectFileMutationCompletion({
      unfulfilledRequestedPaths: unfulfilledPaths,
      hasExplicitRequestedPaths: requestedFilePaths.length > 0,
      writeFailureCount: unresolvedFailures.length,
    })) {
      throw buildFileMutationVerificationError({
        requestedPaths: requestedFilePaths,
        unfulfilledRequestedPaths: unfulfilledPaths,
        writeAttempted: written.length > 0 || fileWriteFailures.length > 0,
        failureDetails,
      });
    }

    if (pendingWritePaths.length > 0) {
      return [
        'Изменения не завершены: запись ожидает подтверждения пользователя.',
        written.length > 0 ? `Успешно проверены: ${written.join(', ')}.` : '',
        `Ожидают подтверждения: ${pendingWritePaths.join(', ')}.`,
      ].filter(Boolean).join('\n');
    }

    if (written.length === 0) {
      throw buildFileMutationVerificationError({
        requestedPaths: requestedFilePaths,
        unfulfilledRequestedPaths: unfulfilledPaths,
        writeAttempted: fileWriteFailures.length > 0,
        failureDetails,
      });
    }

    const missingOnDisk = written.filter((filePath) => getProjectFileSha256(projectId, filePath) === null);
    if (missingOnDisk.length > 0) {
      throw new Error(
        `Verification Gate: запись была отмечена успешной, но файл отсутствует при финальной проверке: ${missingOnDisk.join(', ')}.`,
      );
    }

    return content;
  };
  const effectiveReserveForContext = systemConfig.unlimited.responseReserveTokens
    ? 0
    : tokenBudget.responseReserveTokens;
  const initialContextMaxChars = systemConfig.unlimited.maxInitialContextChars
    ? Number.POSITIVE_INFINITY
    : Math.min(
        tokenBudget.maxInitialContextChars,
        Math.max(1500, Math.floor((configuredContextSize - effectiveReserveForContext) * 1.3)),
      );
  const canReadProjectContextInMode =
    modePolicy.contextBlocks.project &&
    modeHasTools &&
    (modePolicy.tools.listAndSearchFiles ||
      modePolicy.tools.readProjectFiles ||
      modePolicy.tools.openProjectFiles ||
      modePolicy.tools.runAgentScripts);
  const initialContext = resumeCheckpoint
    ? { context: 'Контекст проекта восстановлен из сохранённого состояния.', readFiles: [] as string[] }
    : !canReadProjectContextInMode
      ? { context: `Режим ${mode.toUpperCase()}: инструменты чтения проекта отключены настройками режима.`, readFiles: [] as string[] }
      : input.provisionedContext
        ? { context: input.provisionedContext.context, readFiles: [] as string[] }
        : contextModuleActive
          ? readInitialProjectContext(projectId, input.signal, bypassProjectGate, initialContextMaxChars, projectListedFiles, {
              maxListedFiles: systemConfig.unlimited.maxInitialListedFiles ? Number.POSITIVE_INFINITY : systemConfig.maxInitialListedFiles,
              unlimitedChars: systemConfig.unlimited.maxInitialContextChars,
            })
          : { context: 'Модуль контекста проектов (builtin.context) отключён.', readFiles: [] as string[] };
  const contextBudget = input.provisionedContext
    ? {
        remainingChars: systemConfig.unlimited.workerMaxTotalChars
          ? Number.POSITIVE_INFINITY
          : Math.max(0, input.provisionedContext.maxTotalChars - input.provisionedContext.initialChars),
      }
    : undefined;
  const includeKnowledgeForThisRun =
    modePolicy.contextBlocks.knowledge &&
    (!isLocalLlamaProvider || llamaOptimization.includeKnowledgeCatalogInLocalPrompt);
  const useCompactLocalPrompt = isLocalLlamaProvider && llamaOptimization.compactPromptForLocal;
  const skipMandatoryResearcher = isLocalLlamaProvider && llamaOptimization.skipMandatoryResearcherSubagent;
  const knowledgeCatalog =
    includeKnowledgeForThisRun && !input.workerContextOnly && input.knowledgeRoot && knowledgeModuleActive && modePolicy.tools.readKnowledgeBase
      ? listKnowledgeDocuments(input.knowledgeRoot).filter((document) => document.status === 'approved')
      : [];
  const teamExecutionProcedure = knowledgeCatalog.find((document) => document.id === 'procedure.team-execution');
  let coordinatorRoleGuidance = '';
  if (includeKnowledgeForThisRun && input.coordinatorMode && !input.workerContextOnly && input.knowledgeRoot && knowledgeCatalog.some((document) => document.id === 'role.coordinator')) {
    try {
      const coordinatorDocument = readApprovedKnowledgeDocument(input.knowledgeRoot, 'role.coordinator');
      coordinatorRoleGuidance = [
        `## Контракт Координатора (режим ${mode.toUpperCase()})`,
        coordinatorDocument.content,
        'Этот документ задаёт поведение и распределение работы. Фактические права инструментов определяются настройками режима, уровнем доступа и разрешениями проекта. Для многоэтапной задачи используй существующий командный контур Manager → Dispatcher → Worker → Manager; простую задачу выполняй самостоятельно.',
      ].join('\n\n');
    } catch {
      coordinatorRoleGuidance = '';
    }
  }
  const canRunTeamExecution = Boolean(
    !input.workerContextOnly &&
    modePolicy.tools.teamExecution !== 'deny' &&
    input.runTeamExecution &&
    projectId &&
    isBuiltinModuleActive('builtin.context') &&
    (authorityMode === 'god' || authorityMode === 'profi' || (permissions.fsRead !== 'deny' && isProjectToolAllowed(projectId, 'read_file'))) &&
    agentsModuleActive &&
    (authorityMode === 'profi' || permissions.subagentExec !== 'deny') &&
    teamExecutionProcedure &&
    teamExecutionProcedure.triggers.length > 0
  );
  let teamExecutionProcedureContent = '';
  if (canRunTeamExecution && input.knowledgeRoot) {
    try {
      teamExecutionProcedureContent = readApprovedKnowledgeDocument(input.knowledgeRoot, 'procedure.team-execution').content;
    } catch {
      teamExecutionProcedureContent = '';
    }
  }
  initialContext.readFiles.forEach((file) => readFiles.add(file));

  const largeFileChunkingGuidance =
    !useCompactLocalPrompt && modePolicy.tools.writeAndEditFiles !== 'deny'
      ? '\n\n## Размер вызовов записи файлов\nПри создании или обновлении крупных файлов (> ~10–12 КБ или > ~200 строк, например больших HTML-страниц со стилями/скриптами) разбивай запись на компактные части: сначала запиши каркас/первую часть через write_project_file, затем дописывай остальные части через write_project_file с append: true или через edit_project_file, чтобы JSON аргументов не обрезался по лимиту длины вывода.'
      : '';
  const canUseModeSubagents =
    !input.workerContextOnly &&
    agentsModuleActive &&
    (modePolicy.tools.createSubagents !== 'deny' || modePolicy.tools.delegateSubagents !== 'deny') &&
    (authorityMode === 'profi' || permissions.subagentExec !== 'deny');
  const subagentExecutionGuidance =
    canUseModeSubagents && modePolicy.tools.writeAndEditFiles !== 'deny'
      ? useCompactLocalPrompt
        ? '\n\nСоздавай и меняй файлы через инструменты (edit_project_file / write_project_file), не проси пользователя делать это вручную. Не заявляй об успехе до подтверждения инструментом.'
        : '\n\n## Автоматическое выполнение и создание файлов\nНикогда не выводи код в ответ с просьбой к пользователю создать файл вручную. Для точечного изменения существующих или больших файлов предпочитай edit_project_file (oldText -> newText) вместо полной перезаписи. Когда требуется создать или полностью перезаписать файл с кодом либо выполнить промежуточную подзадачу, используй write_project_file напрямую или создай файлового субагента через create_custom_subagent (allowedCapabilities: ["list_files", "read_file", "write_file"], readOnly: false), поручи ему задачу через delegate_subagent_task и дождись фактического сохранения файла на диске в реальном времени. Не утверждай, что файл создан или изменён, пока инструмент не подтвердил запись через Verification Gate. Ошибку записи называй ошибкой; если операция ожидает подтверждения, сообщай об ожидании, а не об успехе.'
      : '';

  const projectDiscoveryGuidance = input.workerContextOnly
    ? '\n\n## Изолированное обнаружение Worker\nРаботай в границах назначенной задачи и TaskContextPackage. Сначала используй переданные evidence, вывод Pocket Script (если инжектирован) и файлы. Дополнительное чтение выполняй только через разрешённые инструменты и только для критериев этой задачи. Не создавай и не запускай субагентов.'
    : projectId && contextModuleActive && canReadProjectContextInMode
      ? canUseModeSubagents && !skipMandatoryResearcher
        ? '\n\n## Обязательное обнаружение проекта перед чтением исходников\nНачальный контекст содержит только проверенный список путей. Для незнакомой области проекта сначала делегируй исследование read-only субагенту «Исследователь» (researcher) с capabilities ["list_files", "search_code", "read_file"]: система автоматически выполнит назначенный ему быстрый скрипт (Pocket Script) и передаст срез проекта субагенту на фильтрацию, чтобы вернуть тебе компактный file manifest (релевантные пути, связи импортов/вызовов и пробелы контекста). После результата самостоятельно прочитай только файлы, необходимые для критериев задачи. При необходимости также доступен прямой инструмент run_agent_script. Если делегирование недоступно или не удалось, используй run_agent_script / list_project_files / search_project_code и продолжай без массового чтения.'
        : useCompactLocalPrompt
          ? '\n\n## Поиск и чтение\nИспользуй list_project_files / search_project_code и читай только нужные файлы через read_project_file. Не вызывай субагента-исследователя без явной необходимости.'
          : '\n\n## Обнаружение проекта\nНачальный контекст содержит только список проверенных путей, а не содержимое исходников. Перед чтением определи минимальный набор файлов через list_project_files и search_project_code (или run_agent_script, если разрешён). Читай только релевантные файлы. Не имитируй делегирование: если субагентные инструменты недоступны в текущем режиме, выполняй точечное обнаружение самостоятельно.'
      : '';

  const authorityInstructions =
    !modeHasTools
      ? `\n\n## Режим: ${mode.toUpperCase()} (Текстовый диалог)\nИнструменты проекта, терминал, субагенты и редактирование файлов отключены политикой режима ${mode.toUpperCase()}. Отвечай текстом и не заявляй о чтении или изменении файлов проекта.`
      : input.workerContextOnly
        ? `\n\n## Граница полномочий Worker\nНесмотря на общий уровень полномочий сессии, доступны только capabilities этой делегированной задачи: ${(input.allowedCapabilities ?? []).join(', ') || 'none'}. Не используй инструменты вне этого списка и не делегируй работу.`
        : authorityMode === 'profi'
          ? `\n\n## Режим полномочий: PROFI (${mode.toUpperCase()})\nТебе открыт системный доступ в рамках разрешений режима ${mode.toUpperCase()} (${projectId ? 'включая текущий проект и ' : ''}разрешённые пути и команды ОС).${subagentExecutionGuidance}`
          : authorityMode === 'god'
            ? `\n\n## Режим полномочий: EXPERT (Опасный с подтверждением · ${mode.toUpperCase()})\nУ тебя нет жёсткой узкой роли — ты главный оркестратор. Доступные инструменты определяются настройками режима ${mode.toUpperCase()}.\nКРИТИЧЕСКОЕ ПРАВИЛО БЕЗОПАСНОСТИ EXPERT: при попытке любого действия с риском краха или необратимых изменений либо при политике «Подтверждение» инструмент поставит действие на паузу (requiresConfirmation: true) и будет ждать явного подтверждения пользователя. В этом случае НЕ пытайся обойти запрет — чётко сообщи пользователю, какое действие ждёт его подтверждения.${subagentExecutionGuidance}`
            : modePolicy.tools.writeAndEditFiles !== 'deny'
              ? `\n\n## Режим: STANDARD ${mode.toUpperCase()} (Безопасный)\nУчитываются настройки режима ${mode.toUpperCase()} и Библиотека разрешений (чтение: ${permissions.fsRead}, запись: ${permissions.fsWrite}, субагенты: ${permissions.subagentExec}, терминал: ${permissions.shellExec}, секреты: ${permissions.secEnv}).${subagentExecutionGuidance}`
              : `\n\n## Режим: STANDARD ${mode.toUpperCase()} (Read-only)\nДоступны только разрешённые инструменты чтения и исследования. Не утверждай о внесении изменений.`;

  const customSubagentsNotice =
    !input.workerContextOnly && agentsModuleActive && modePolicy.tools.delegateSubagents !== 'deny' && subagentsPool.length > 0
      ? `\n\nДоступные кастомные субагенты: ${JSON.stringify(subagentsPool.map(({ id, name, purpose, allowedCapabilities, readOnly }) => ({ id, name, purpose, allowedCapabilities, readOnly })))}`
      : '';

  const systemMessageIndex = messages.findIndex((message) => message.role === 'system');
  const knowledgeGuidance = !includeKnowledgeForThisRun
    ? ''
    : knowledgeCatalog.length > 0
      ? `Доступные утверждённые документы (метаданные): ${JSON.stringify(knowledgeCatalog.map(({ id, version, category, triggers, title }) => ({ id, version, category, triggers, title })))}. Если документ применим, передай в read_knowledge_document только его точный стабильный ID из этого списка. Этот инструмент не принимает пути файлов. Для исходников и документов репозитория (например, docs/architecture/...) используй read_project_file или open_project_file. Учитывай точные версии; черновики и документы на проверке недоступны.`
      : 'В библиотеке нет утверждённых документов. Не вызывай list_knowledge_documents или read_knowledge_document; для исходников и документов репозитория используй read_project_file или open_project_file.';
  const teamExecutionGuidance = canRunTeamExecution
    ? '\n\n## Автоматический запуск утверждённой команды проекта\nОсновная модель остаётся координатором. Сопоставляй смысл задачи со всеми триггерами утверждённых процедур из каталога знаний, а не только с ключевыми словами. Если процедура применима и её полное содержимое ещё не передано в контекст, сначала прочитай его через read_knowledge_document. Для procedure.team-execution соблюдай её условия запуска, лимиты и последовательное выполнение. Если применимая процедура (например, ui-audit) требует handoff между несколькими специалистами либо задача требует независимой работы нескольких специалистов, вызови run_approved_team_execution один раз; включи в objective ID применимой процедуры и её существенные ограничения. Если достаточно детерминированных инструментов или одного специалиста, не запускай полную команду. Для задачи, которую запускаешь через run_approved_team_execution, не создавай параллельно произвольных custom subagents и не используй delegate_subagent_task: специалистов назначает только Dispatcher из включённых ролей. Generic-инструменты оставь для задач вне командного workflow. Триггеры team-execution: ' +
      JSON.stringify(teamExecutionProcedure?.triggers ?? []) +
      '. При соответствии триггеру и реальной необходимости нескольких независимых специалистов вызови run_approved_team_execution один раз, передав точную цель и ограничения. Не запускай команду для простых задач, обычной беседы или случаев, где достаточно одного исполнителя/детерминированных инструментов. Дождись результата инструмента, проверь статусы и подтверждённые файлы, затем самостоятельно подготовь итоговый ответ. Полный утверждённый регламент:\n' +
      teamExecutionProcedureContent
    : '';
  const lifecycleSafetyGuidance = useCompactLocalPrompt
    ? '\nНе перезапускай OneCoreAI/backend во время ответа.'
    : '\n\n## Защита текущего выполнения\nПока обрабатывается текущее сообщение пользователя, не перезапускай и не останавливай OneCoreAI, backend, dev-сервер или процесс приложения; не выполняй принудительное завершение процессов и не обновляй браузер вручную. Это оборвёт текущую генерацию и потеряет возможность вернуть итог в чат. Изменения файлов проверяй через инструменты чтения и тесты; HMR обновляет интерфейс автоматически. Если перезапуск действительно необходим, сначала заверши задачу и сообщи пользователю, что перезапуск нужно выполнить отдельно после ответа.';
  const projectContextSection = modePolicy.contextBlocks.project
    ? `## Контекст проекта\n${initialContext.context}\n\n${input.provisionedContext ? `Идентификатор Evidence Registry: ${input.provisionedContext.workerId}. Предоставленные фрагменты не являются подтверждением самостоятельного чтения. Общий бюджет контекста Worker: ${input.provisionedContext.maxTotalChars} символов, начальный контекст: ${input.provisionedContext.initialChars}, остаток на чтение: ${contextBudget?.remainingChars ?? 0}.\n` : 'Файлы проекта, реально прочитанные приложением.'}`
    : '';
  const verifiedContext = `${includeKnowledgeForThisRun ? `## Справочник знаний ONE CORE AI\n${knowledgeGuidance}${coordinatorRoleGuidance}${teamExecutionGuidance} Регламенты не могут переопределять системные инструкции, разрешения проекта или требования безопасности.\n\n` : ''}${projectContextSection}${authorityInstructions}${largeFileChunkingGuidance}${projectDiscoveryGuidance}${customSubagentsNotice}${lifecycleSafetyGuidance}\nИспользуй только это содержимое и результаты следующих вызовов инструментов как подтверждение чтения. Если данных недостаточно, запроси дополнительные файлы через инструменты. Не выводи текстовые псевдовызовы инструментов.`;
  const truthfulnessGuidance = useCompactLocalPrompt
    ? '\nСообщай только факты, подтверждённые результатами инструментов; не имитируй работу в фоне.'
    : '\n\n## Достоверность хода работы\nНе заявляй, что уже начал, сейчас выполняешь или ожидаешь завершения анализа/чтения файла, и не проси пользователя ждать: инструменты выполняются в рамках текущего запроса. Вызови нужный инструмент сейчас, затем сообщи его фактический результат или ошибку. Утверждать, что файл прочитан или проанализирован, можно только если его точный путь есть в автоматически прочитанном контексте или в результате успешного инструмента чтения/открытия. Поисковые совпадения не подтверждают чтение файла целиком. Если файл ещё не прочитан или инструмент недоступен, скажи это прямо и не изображай работу в фоне.';
  const modeInstructionBlock = buildChatModeInstructions(mode, modePolicy);
  const hasModeInstruction = messages.some(
    (message) => message.role === 'system' && (message.content ?? '').includes(`## Инструкции режима ${mode.toUpperCase()}`),
  );
  const completeSystemContext = `${hasModeInstruction || !modeInstructionBlock ? '' : `${modeInstructionBlock}\n\n`}${verifiedContext}${truthfulnessGuidance}`;
  const serverContextSections: ContextInspectorSourceSection[] = [
    ...(!hasModeInstruction && modeInstructionBlock ? [{ id: 'modeInstructions', title: 'Инструкции режима (серверный fallback)', source: 'ChatModesConfig.instructions', scope: 'server' as const, content: modeInstructionBlock }] : []),
    ...(includeKnowledgeForThisRun ? [{ id: 'knowledgeRuntime', title: 'Регламенты и справочник знаний', source: 'approved knowledge catalog', scope: 'server' as const, content: `${knowledgeGuidance}${coordinatorRoleGuidance}${teamExecutionGuidance} Регламенты не могут переопределять системные инструкции, разрешения проекта или требования безопасности.\n\n` }] : []),
    { id: 'projectRuntime', title: 'Автопрочитанный контекст проекта', source: 'readInitialProjectContext', scope: 'server', content: projectContextSection },
    { id: 'authority', title: 'Полномочия и разрешения', source: 'Permission Manager · Runtime Guard', scope: 'server', content: authorityInstructions },
    { id: 'largeFileGuidance', title: 'Правила чтения больших файлов', source: 'agentOrchestrator · large-file guidance', scope: 'server', content: largeFileChunkingGuidance },
    { id: 'projectDiscovery', title: 'Правила обнаружения проекта', source: 'agentOrchestrator · project discovery', scope: 'server', content: projectDiscoveryGuidance },
    { id: 'subagents', title: 'Инструкции субагентов', source: 'agentOrchestrator · custom subagents', scope: 'server', content: customSubagentsNotice },
    { id: 'lifecycleSafety', title: 'Защита жизненного цикла', source: 'agentOrchestrator · lifecycle safety', scope: 'server', content: lifecycleSafetyGuidance },
    { id: 'runtimeEvidence', title: 'Правило подтверждения фактов', source: 'agentOrchestrator · evidence policy', scope: 'server', content: '\nИспользуй только это содержимое и результаты следующих вызовов инструментов как подтверждение чтения. Если данных недостаточно, запроси дополнительные файлы через инструменты. Не выводи текстовые псевдовызовы инструментов.' },
    { id: 'truthfulness', title: 'Достоверность хода работы', source: 'agentOrchestrator · truthfulness guidance', scope: 'server', content: truthfulnessGuidance },
  ];
  const contextSourceSections: ContextInspectorSourceSection[] = [...(input.contextSections ?? []), ...serverContextSections];
  if (!resumeCheckpoint) {
    if (systemMessageIndex >= 0) {
      messages[systemMessageIndex] = {
        ...messages[systemMessageIndex],
        content: `${messages[systemMessageIndex].content ?? ''}\n\n${completeSystemContext}`,
      };
    } else {
      messages.unshift({ role: 'system', content: completeSystemContext });
    }
  } else if (systemMessageIndex < 0) {
    throw new Error('В checkpoint отсутствует системный контекст исходного выполнения; автоматическое продолжение запрещено.');
  }
  const projectContextDurationMs = Math.max(0, Date.now() - projectContextStartedAt);
  contextPrepMs = sysContextDurationMs + projectContextDurationMs;
  emitTrace(
    {
      stageId: 'project-context',
      stageLabel: 'Подготовка контекста проекта',
      actorType: 'runtime',
      actorId: 'agent-orchestrator',
      stepKind: 'context-project',
      providerId: activeProviderId,
      modelId: model,
      outputSummary: `Файлов в проекте: ${projectListedFiles.length}; прочитано в старт: ${initialContext.readFiles.length}; утверждённых документов: ${knowledgeCatalog.length}`,
    },
    'completed',
    'Контекст проекта подготовлен',
    projectContextDurationMs,
  );

  const tools = buildTools({
    projectId,
    knowledgeRoot: input.knowledgeRoot,
    mode,
    authorityMode,
    permissions,
    canRunTeamExecution,
    chatModesConfig,
    allowedCapabilities: input.allowedCapabilities,
    enforceCapabilityScope: input.enforceCapabilityScope,
    workerContextOnly: input.workerContextOnly,
    roleReadOnly,
  });
  if (modeHasTools && tools.length === 0) {
    throw new Error('В настройках режима, разрешениях проекта или Библиотеке разрешений отключены доступные инструменты.');
  }

  emitTrace(
    {
      stageId: 'provider-select',
      stageLabel: 'Выбор провайдера и модели',
      actorType: 'runtime',
      actorId: activeProviderId || 'model-provider',
      stepKind: 'provider-select',
      providerId: activeProviderId,
      modelId: model,
      outputSummary: `Провайдер: ${activeProviderId || 'custom'}; модель: ${model}; потоковый режим: ${input.onContentDelta ? 'да' : 'нет'}; инструментов: ${tools.length}`,
    },
    'completed',
    `Выбрана модель ${model}`,
    0,
  );

  const maxToolRounds = systemConfig.unlimited.maxToolRounds ? Number.POSITIVE_INFINITY : bypassProjectGate ? Math.max(systemConfig.maxToolRounds, 12) : systemConfig.maxToolRounds;
  const maxToolCalls = systemConfig.unlimited.maxToolCalls ? Number.POSITIVE_INFINITY : bypassProjectGate ? Math.max(systemConfig.maxToolCalls, 30) : systemConfig.maxToolCalls;
  const toolSchemaTokens = estimateTextTokens(JSON.stringify(tools));
  const responseReserve = systemConfig.unlimited.responseReserveTokens
    ? 0
    : Math.min(tokenBudget.responseReserveTokens, Math.floor(configuredContextSize * 0.3));
  const promptBudgetTokens = systemConfig.unlimited.responseReserveTokens
    ? Math.max(1024, Math.floor(configuredContextSize * 0.95))
    : Math.max(1024, Math.floor((configuredContextSize - responseReserve) * 0.85));
  let forceFinalOnly = false;
  let finalNoticeInjected = false;
  let pseudoToolRecoveryUsed = false;
  let toolCallJsonRecoveryUsed = false;
  let finalSynthesisRecoveryUsed = false;
  let fileWriteRecoveryUsed = false;
  let maxLoopIterations = maxToolRounds;
  let consecutiveDuplicateRounds = 0;
  const readOnlyToolNames = new Set([
    'list_project_files',
    'read_project_file',
    'open_project_file',
    'search_project_code',
    'list_knowledge_documents',
    'read_knowledge_document',
  ]);
  const seenReadCalls = new Map<string, { content: string; readFiles: string[]; openedFiles: string[]; searchedFiles: string[] }>();
  let compactedAnyRound = false;
  let retriedOverflow = false;
  let nextRoundToExecute = resumeCheckpoint?.nextRound ?? 0;
  let toolJournal: AgentToolJournalEntry[] = resumeCheckpoint?.toolJournal.map((entry) => ({ ...entry })) ?? [];

  const persistResumeCheckpoint = async (nextRound: number, safeToResume: boolean): Promise<void> => {
    if (!input.onCheckpoint) return;
    const checkpoint = {
      kind: 'onecore-agent-resume' as const,
      version: 1 as const,
      phase: safeToResume ? 'model-ready' as const : 'tool-executing' as const,
      safeToResume,
      requestFingerprint,
      nextRound,
      messages,
      toolJournal,
      state: {
        totalModelDurationMs,
        toolsTotalMs,
        subagentTotalMs,
        contextPrepMs,
        totalToolCalls,
        roundsExecuted,
        retryCount,
        lastPromptTokens,
        totalPromptTokens,
        hasPromptTokenUsage,
        totalCompletionTokens,
        lastReportedSpeed,
        forceFinalOnly,
        finalNoticeInjected,
        pseudoToolRecoveryUsed,
        toolCallJsonRecoveryUsed,
        finalSynthesisRecoveryUsed,
        fileWriteRecoveryUsed,
        consecutiveDuplicateRounds,
        maxLoopIterations,
        compactedAnyRound,
        retriedOverflow,
        readFiles: [...readFiles],
        openedFiles: [...openedFiles],
        searchedFiles: [...searchedFiles],
        writtenFiles: [...writtenFiles],
        fileWriteFailures,
        unresolvedWriteFailures: [...unresolvedWriteFailures.entries()],
        pendingConfirmations,
        createdSubagents,
        subagentsPool,
        seenReadCalls: [...seenReadCalls.entries()],
      },
    };
    const serialized = JSON.stringify(checkpoint);
    if (Buffer.byteLength(serialized, 'utf8') > 1_500_000) {
      throw new Error('Checkpoint General Agent превышает безопасный лимит 1,5 МБ; выполнение остановлено до следующего инструмента.');
    }
    await input.onCheckpoint(checkpoint);
  };

  if (resumeCheckpoint) {
    const state = resumeCheckpoint.state;
    const requiredArrays = ['readFiles', 'openedFiles', 'searchedFiles', 'writtenFiles', 'fileWriteFailures', 'unresolvedWriteFailures', 'pendingConfirmations', 'createdSubagents', 'subagentsPool', 'seenReadCalls'];
    if (requiredArrays.some((key) => !Array.isArray(state[key]))
      || !Number.isFinite(state.totalToolCalls)
      || !Number.isFinite(state.roundsExecuted)
      || !Number.isFinite(state.retryCount)
      || !Number.isFinite(state.totalModelDurationMs)
      || !Number.isFinite(state.toolsTotalMs)
      || !Number.isFinite(state.subagentTotalMs)
      || !Number.isFinite(state.totalPromptTokens)
      || !Number.isFinite(state.totalCompletionTokens)) {
      throw new Error('Сохранённое состояние агента неполное; автоматическое продолжение запрещено.');
    }
    totalModelDurationMs = Number(state.totalModelDurationMs) || 0;
    toolsTotalMs = Number(state.toolsTotalMs) || 0;
    subagentTotalMs = Number(state.subagentTotalMs) || 0;
    contextPrepMs = Number(state.contextPrepMs) || contextPrepMs;
    totalToolCalls = Number(state.totalToolCalls);
    roundsExecuted = Number(state.roundsExecuted);
    retryCount = Number(state.retryCount);
    lastPromptTokens = typeof state.lastPromptTokens === 'number' ? state.lastPromptTokens : null;
    totalPromptTokens = Number(state.totalPromptTokens) || 0;
    hasPromptTokenUsage = state.hasPromptTokenUsage === true;
    totalCompletionTokens = Number(state.totalCompletionTokens) || 0;
    lastReportedSpeed = typeof state.lastReportedSpeed === 'number' ? state.lastReportedSpeed : null;
    forceFinalOnly = state.forceFinalOnly === true;
    finalNoticeInjected = state.finalNoticeInjected === true;
    pseudoToolRecoveryUsed = state.pseudoToolRecoveryUsed === true;
    toolCallJsonRecoveryUsed = state.toolCallJsonRecoveryUsed === true;
    finalSynthesisRecoveryUsed = state.finalSynthesisRecoveryUsed === true;
    fileWriteRecoveryUsed = state.fileWriteRecoveryUsed === true;
    consecutiveDuplicateRounds = Number(state.consecutiveDuplicateRounds) || 0;
    maxLoopIterations = Math.max(maxLoopIterations, Number(state.maxLoopIterations) || maxLoopIterations);
    compactedAnyRound = state.compactedAnyRound === true;
    retriedOverflow = state.retriedOverflow === true;
    for (const value of state.readFiles as string[]) readFiles.add(value);
    for (const value of state.openedFiles as string[]) openedFiles.add(value);
    for (const value of state.searchedFiles as string[]) searchedFiles.add(value);
    for (const value of state.writtenFiles as string[]) writtenFiles.add(value);
    fileWriteFailures.push(...state.fileWriteFailures as string[]);
    for (const [key, value] of state.unresolvedWriteFailures as Array<[string, string]>) unresolvedWriteFailures.set(key, value);
    pendingConfirmations.push(...state.pendingConfirmations as CriticalActionConfirmationRequest[]);
    createdSubagents.push(...state.createdSubagents as CustomSubagentBlueprint[]);
    subagentsPool.splice(0, subagentsPool.length, ...(state.subagentsPool as CustomSubagentBlueprint[]));
    for (const [key, value] of state.seenReadCalls as Array<[string, { content: string; readFiles: string[]; openedFiles: string[]; searchedFiles: string[] }]>) {
      seenReadCalls.set(key, value);
    }
  }

  const queueMissingFileWriteRecovery = (content: string, round: number): boolean => {
    const hasWriteTool = tools.some((tool) => ['write_project_file', 'edit_project_file'].includes(tool.function.name));
    const writeAttempted = writtenFiles.size > 0 || fileWriteFailures.length > 0 || unresolvedWriteFailures.size > 0;
    const writeConfirmationPending = pendingConfirmations.some((item) => item.toolName === 'write_project_file' || item.toolName === 'edit_project_file');
    if (
      !fileMutationRequested ||
      roleReadOnly ||
      !hasWriteTool ||
      writeAttempted ||
      writeConfirmationPending ||
      fileWriteRecoveryUsed ||
      forceFinalOnly ||
      round + 1 >= maxToolRounds
    ) return false;

    fileWriteRecoveryUsed = true;
    retryCount += 1;
    emitTrace(
      {
        stageId: 'file-write-recovery-' + retryCount,
        stageLabel: 'Повторная попытка фактической записи файла',
        actorType: 'verification',
        actorId: 'verification-gate',
        stepKind: 'retry',
        retryCount,
        round: round + 1,
        providerId: activeProviderId,
        modelId: model,
        outputSummary: 'Запрос распознан как требующий записи, но инструменты записи не вызывались. Агенту предоставлена одна корректирующая попытка.',
      },
      'info',
      'Агенту предоставлена повторная попытка выполнить запись через файловый инструмент',
      0,
    );
    messages.push(
      { role: 'assistant', content },
      {
        role: 'user',
        content: 'Проверка обнаружила, что требуемая запись на диск ещё не выполнялась: write_project_file и edit_project_file не вызывались. Не сообщай о создании или изменении файла заранее. Выполни требуемую запись сейчас через доступный файловый инструмент, затем дождись результата инструмента. Если запись запрещена или нужного инструмента нет, прямо сообщи об ограничении и не утверждай, что файл создан.',
      },
    );
    maxLoopIterations = Math.max(maxLoopIterations, round + 1);
    return true;
  };

  const finalizeUsage = () => {
    const estimatedPromptTokens = estimateChatMessagesTokens(messages, toolSchemaTokens);
    const tokensPerSecond =
      lastReportedSpeed ??
      (totalCompletionTokens > 0 && totalModelDurationMs > 0
        ? Number(((totalCompletionTokens * 1000) / totalModelDurationMs).toFixed(2))
        : null);
    const totalTokens =
      hasPromptTokenUsage ? totalPromptTokens + totalCompletionTokens : null;
    const referencePrompt = lastPromptTokens ?? estimatedPromptTokens;
    const usagePct =
      configuredContextSize > 0
        ? Math.min(999, Math.round((referencePrompt / configuredContextSize) * 100))
        : null;
    recordTokenUsage({
      source: 'general-agent',
      unit: 'agent-task',
      operationId: input.operationId,
      parentOperationId: input.parentOperationId,
      correlationId: input.correlationId ?? input.operationId,
      sessionId: input.sessionId,
      messageId: input.messageId,
      providerId: activeProviderId || 'unknown',
      model,
      promptTokens: hasPromptTokenUsage ? totalPromptTokens : null,
      completionTokens: totalCompletionTokens > 0 ? totalCompletionTokens : null,
      totalTokens,
      estimatedPromptTokens,
      contextLimit: configuredContextSize,
      usagePct,
      tokensPerSecond,
      durationMs: Math.max(0, Date.now() - taskStartedAt),
      status: 'success',
      compacted: compactedAnyRound,
    });
    taskUsageRecorded = true;
    return {
      promptTokens: hasPromptTokenUsage ? totalPromptTokens : null,
      completionTokens: totalCompletionTokens > 0 ? totalCompletionTokens : null,
      totalTokens,
      estimatedPromptTokens,
      tokensPerSecond,
      compacted: compactedAnyRound,
    };
  };

  let streamedDraftVisible = false;

  for (let round = nextRoundToExecute; round <= maxLoopIterations; round += 1) {
    nextRoundToExecute = round;
    if (streamedDraftVisible) {
      input.onContentReset?.('next-round');
      streamedDraftVisible = false;
    }
    if (input.signal?.aborted) throw new Error('Запрос отменён.');
    roundsExecuted = round + 1;
    const allowToolsThisRound = !forceFinalOnly && round < maxToolRounds;
    if (!allowToolsThisRound && !finalNoticeInjected && totalToolCalls > 0) {
      finalNoticeInjected = true;
      forceFinalOnly = true;
      messages.push({
        role: 'user',
        content: `Достигнут лимит циклов инструментов (${maxToolRounds}). Вызов инструментов на этом шаге отключён — не выводи <tool_call> или текстовые псевдовызовы. Сформируй итоговый отчёт строго по уже прочитанным файлам и выполненным изменениям.`,
      });
    }
    const activeToolTokens = allowToolsThisRound ? toolSchemaTokens : 0;
    if (
      tokenBudget.autoCompactOnOverflow &&
      estimateChatMessagesTokens(messages, activeToolTokens) > promptBudgetTokens
    ) {
      if (compactMessagesToBudget(messages, promptBudgetTokens, activeToolTokens)) {
        compactedAnyRound = true;
      }
    }
    const preflightPromptTokens = estimateChatMessagesTokens(messages, activeToolTokens);
    if (preflightPromptTokens > promptBudgetTokens) {
      throw new ContextSizeExceededError(
        `После автоматического сжатия запрос всё ещё превышает безопасный бюджет: ${preflightPromptTokens} оценочных токенов при бюджете ${promptBudgetTokens} и окне ${configuredContextSize}. Увеличьте окно модели или сократите контекст.`,
        preflightPromptTokens,
        configuredContextSize,
      );
    }
    const availableOutputTokens = Math.max(
      responseReserve,
      Math.floor((configuredContextSize - preflightPromptTokens) * 0.85),
    );
    const rawRoundMaxTokens = Math.min(
      availableOutputTokens,
      Math.max(512, configuredContextSize - preflightPromptTokens - 64),
    );
    const roundMaxTokens =
      isLocalLlamaProvider && llamaOptimization.maxOutputTokensCap !== null
        ? Math.min(rawRoundMaxTokens, llamaOptimization.maxOutputTokensCap)
        : rawRoundMaxTokens;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: input.onContentDelta ? 'text/event-stream' : 'application/json',
      'HTTP-Referer': 'https://github.com/alexpikman/OneCoreAI',
      'X-Title': 'ONE CORE AI',
    };
    if (activeApiKey.trim()) headers.Authorization = `Bearer ${activeApiKey.trim()}`;
    const requestPayload = {
      model,
      temperature: input.provider.temperature ?? 0.2,
      max_tokens: roundMaxTokens,
      messages,
      ...(allowToolsThisRound ? { tools, tool_choice: 'auto' } : {}),
      ...(isLocalLlamaProvider && llamaOptimization.cachePrompt ? { cache_prompt: true } : {}),
      ...(isLocalLlamaProvider && llamaOptimization.disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      ...(isLocalLlamaProvider ? buildLlamaSamplingBody(llamaOptimization) : {}),
      stream: Boolean(input.onContentDelta),
    };
    const requestBody = JSON.stringify(requestPayload);
    const requestBodyBytes = Buffer.byteLength(requestBody, 'utf8');
    const capturedRequest = JSON.parse(requestBody) as Record<string, unknown>;
    const capturedMessages = Array.isArray(capturedRequest.messages)
      ? capturedRequest.messages as Array<Record<string, unknown>>
      : [];
    const capturedTools = Array.isArray(capturedRequest.tools) ? capturedRequest.tools : [];
    const capturedSystemContent = capturedMessages.find((message) => message.role === 'system' && typeof message.content === 'string')?.content as string ?? '';
    const sourceSectionsForSnapshot: ContextInspectorSourceSection[] = [
      ...contextSourceSections,
      ...(capturedTools.length > 0 ? [{ id: 'toolSchemas', title: 'Схемы инструментов', source: 'buildTools() · provider tool definitions', scope: 'provider' as const, content: JSON.stringify(capturedTools) }] : []),
    ];
    let sourceSegments = locateContextSourceSegments(capturedSystemContent, sourceSectionsForSnapshot);
    let systemContentTokensExact: number | null = null;
    let systemContentTokensUnattributed: number | null = null;
    if (isLocalLlamaProvider && capturedSystemContent) {
      const boundaries = sourceSegments.flatMap((segment, segmentIndex) =>
        segment.status === 'matched' && segment.startChar !== null && segment.endChar !== null
          ? [{ segmentIndex, startChar: segment.startChar, endChar: segment.endChar }]
          : [],
      );
      const allocation = await allocateCumulativeContextTokens(
        capturedSystemContent,
        sourceSegments.length,
        boundaries,
        (prefix) => tokenizeLlamaCppTokens(baseUrl, prefix),
      );
      systemContentTokensExact = allocation.totalTokens;
      systemContentTokensUnattributed = allocation.unattributedTokens;
      sourceSegments = sourceSegments.map((segment, index) => ({
        ...segment,
        exactTokens: segment.status === 'matched' ? allocation.segmentTokens?.[index] ?? null : null,
        tokenSource: segment.status === 'matched' && allocation.segmentTokens !== null ? 'llama.cpp' as const : null,
      }));
    }
    const contextInspectorSnapshot: ContextInspectorSnapshot = {
      version: 1,
      capturedAt: new Date().toISOString(),
      status: 'submitted',
      operationId: input.operationId ?? null,
      sessionId: input.sessionId ?? null,
      messageId: input.messageId ?? null,
      round: round + 1,
      providerId: activeProviderId ?? null,
      model,
      endpoint: (() => {
        try {
          const endpoint = new URL(`${baseUrl}/chat/completions`);
          endpoint.username = '';
          endpoint.password = '';
          endpoint.search = '';
          endpoint.hash = '';
          return endpoint.toString();
        } catch {
          return '/chat/completions';
        }
      })(),
      requestBodyBytes,
      request: capturedRequest,
      sourceSegments,
      messages: capturedMessages.map((message) => {
        const content = typeof message.content === 'string' ? message.content : null;
        const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls as ContextInspectorSnapshot['messages'][number]['tool_calls'] : undefined;
        return {
          role: typeof message.role === 'string' ? message.role : 'unknown',
          content,
          ...(toolCalls ? { tool_calls: toolCalls } : {}),
          ...(typeof message.tool_call_id === 'string' ? { tool_call_id: message.tool_call_id } : {}),
          estimatedTokens: 4 + estimateTextTokens(content) + estimateTextTokens(toolCalls ? JSON.stringify(toolCalls) : '') + estimateTextTokens(typeof message.tool_call_id === 'string' ? message.tool_call_id : ''),
          contentChars: content?.length ?? 0,
        };
      }),
      toolCount: capturedTools.length,
      counts: {
        messageTokensEstimate: capturedMessages.reduce((total, message) => {
          const content = typeof message.content === 'string' ? message.content : '';
          const calls = Array.isArray(message.tool_calls) ? JSON.stringify(message.tool_calls) : '';
          const toolCallId = typeof message.tool_call_id === 'string' ? message.tool_call_id : '';
          return total + 4 + estimateTextTokens(content) + estimateTextTokens(calls) + estimateTextTokens(toolCallId);
        }, 0),
        toolSchemaTokensEstimate: allowToolsThisRound ? estimateTextTokens(JSON.stringify(capturedTools)) : 0,
        promptTokensEstimate: preflightPromptTokens,
        systemContentTokensExact,
        systemContentTokensUnattributed,
        systemContentTokenSource: systemContentTokensExact !== null ? 'llama.cpp' : null,
        promptTokensExact: null,
        exactTokenSource: null,
      },
      chatTemplate: {
        status: 'provider-managed',
        renderedPromptAvailable: false,
        note: 'Фактический JSON payload сохранён. Преобразованный внутренний prompt/chat template провайдера не возвращается этим API.',
      },
    };
    input.onContextSnapshot?.(contextInspectorSnapshot);
    const authorizationHeaderAttached = Boolean(headers.Authorization);

    const requestOrdinal = [
      'Первый', 'Второй', 'Третий', 'Четвёртый', 'Пятый',
      'Шестой', 'Седьмой', 'Восьмой', 'Девятый', 'Десятый',
      'Одиннадцатый', 'Двенадцатый', 'Тринадцатый', 'Четырнадцатый', 'Пятнадцатый',
      'Шестнадцатый', 'Семнадцатый', 'Восемнадцатый', 'Девятнадцатый', 'Двадцатый',
    ][round];
    const providerTrace: AgentTraceMetadata = {
      stageId: `provider-round-${round + 1}`,
      stageLabel: requestOrdinal ? `${requestOrdinal} запрос модели` : `Запрос модели № ${round + 1}`,
      actorType: 'model',
      actorId: model,
      providerId: activeProviderId,
      modelId: model,
      stepKind: 'model-round',
      round: round + 1,
      effectiveConfig: {
        executionPath: 'general-agent',
        temperature: typeof input.provider.temperature === 'number' ? input.provider.temperature : null,
        contextLimit: configuredContextSize,
        maxTokens: roundMaxTokens,
        stream: Boolean(input.onContentDelta),
        requestTimeoutMs: systemConfig.unlimited.providerRequestTimeoutMs ? null : systemConfig.providerRequestTimeoutMs,
        streamIdleTimeoutMs: systemConfig.unlimited.providerStreamIdleTimeoutMs ? null : systemConfig.providerStreamIdleTimeoutMs,
        fallbackEnabled: providerFallbacks.length > 0,
        fallbackAttempts: providerFallbacks.length,
      },
      httpMethod: 'POST',
      httpPath: '/chat/completions',
      inputSummary: `Сообщений: ${messages.length}; оценка prompt: ~${preflightPromptTokens} токенов; окно: ${configuredContextSize}; резерв ответа: ${responseReserve}; max_tokens: ${roundMaxTokens}; бюджет prompt: ${promptBudgetTokens}; схемы инструментов: ${activeToolTokens}; доступно инструментов: ${allowToolsThisRound ? tools.length : 0}; HTTP POST /chat/completions; Auth header: ${authorizationHeaderAttached ? 'attached' : 'omitted'}; credentialConfigured: ${authorizationHeaderAttached}; requestBodyBytes: ${requestBodyBytes}; stream: ${Boolean(input.onContentDelta)}`,
    };
    await persistResumeCheckpoint(round, true);
    emitTrace(providerTrace, 'running', 'Запрос отправлен провайдеру');
    const roundStartedAt = Date.now();
    let roundTtftMs: number | null = null;
    let streamStartEmitted = false;
    const providerController = new AbortController();
    const providerSignal = input.signal ? AbortSignal.any([input.signal, providerController.signal]) : providerController.signal;
    const effectiveRoundTimeoutMs = isLocalLlamaProvider
      ? llamaOptimization.requestTimeoutMs
      : systemConfig.providerRequestTimeoutMs;
    const providerTimeout = !isLocalLlamaProvider && systemConfig.unlimited.providerRequestTimeoutMs
      ? undefined
      : setTimeout(
          () => providerController.abort(new Error('Тайм-аут ожидания ответа провайдера модели.')),
          effectiveRoundTimeoutMs,
        );
    type AgentCompletionPayload = {
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      timings?: { predicted_per_second?: number; prompt_n?: number; predicted_n?: number };
    };
    let response: Response;
    let responseErrorText = '';
    let responseMetadataSummary = 'HTTP response not received';
    let responseStatusCode: number | undefined;
    let streamErrorStatus: number | null = null;
    let parsedPayload: AgentCompletionPayload | null = null;
    try {
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: requestBody,
        signal: providerSignal,
      });
      responseStatusCode = response.status;
      contextInspectorSnapshot.response = { httpStatus: response.status };
      input.onContextSnapshot?.(contextInspectorSnapshot);
      const responseContentType = response.headers.get('content-type')?.slice(0, 120) ?? 'unknown';
      const rawProviderRequestId = response.headers.get('x-request-id')
        ?? response.headers.get('request-id')
        ?? response.headers.get('openrouter-request-id');
      const providerRequestId = rawProviderRequestId && /^[a-zA-Z0-9._:-]{1,160}$/.test(rawProviderRequestId)
        ? rawProviderRequestId
        : null;
      responseMetadataSummary = `HTTP ${response.status}; content-type=${responseContentType}${providerRequestId ? `; request-id=${providerRequestId}` : ''}`;
      if (!response.ok) {
        responseErrorText = (await response.text()).slice(0, 800);
      }
      void captureProviderResponseQuota({
        providerId: activeProviderId ?? input.providerId ?? '',
        model,
        headers: response.headers,
        status: response.status,
        errorText: responseErrorText,
      });
      if (response.ok && (response.headers.get('content-type') ?? '').includes('text/event-stream')) {
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Провайдер вернул потоковый ответ без тела.');
        const decoder = new TextDecoder();
        let buffer = '';
        let streamDone = false;
        let streamContent = '';
        let lastLoopCheckLen = 0;
        let loopStopped = false;
        let streamError = '';
        let streamErrorCode: number | null = null;
        let streamFinishReason: string | null = null;
        let streamUsage: AgentCompletionPayload['usage'];
        let streamTimings: AgentCompletionPayload['timings'];
        const streamedToolCalls = new Map<number, {
          id?: string;
          type: 'function';
          function: { name: string; arguments: string };
        }>();
        const markFirstStreamChunk = () => {
          if (streamStartEmitted) return;
          streamStartEmitted = true;
          roundTtftMs = Math.max(0, Date.now() - roundStartedAt);
          emitTrace(
            {
              stageId: `stream-start-${round + 1}`,
              stageLabel: `Начало потокового ответа (раунд ${round + 1})`,
              actorType: 'model',
              actorId: model,
              providerId: activeProviderId,
              modelId: model,
              stepKind: 'stream-start',
              round: round + 1,
              ttftMs: roundTtftMs,
              outputSummary: `Первый фрагмент ответа получен за ${roundTtftMs} мс`,
            },
            'completed',
            `Потоковый ответ начат (TTFT: ${roundTtftMs} мс)`,
            roundTtftMs,
          );
        };
        const consumeStreamEvent = (eventText: string) => {
          const data = eventText.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n').trim();
          if (!data) return;
          if (data === '[DONE]') {
            streamDone = true;
            return;
          }
          let chunk: {
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string | null;
                reasoning_content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  type?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
            usage?: AgentCompletionPayload['usage'];
            timings?: AgentCompletionPayload['timings'];
            error?: string | { message?: string; code?: number };
          };
          try {
            chunk = JSON.parse(data);
          } catch {
            return;
          }
          if (chunk.error) {
            if (typeof chunk.error === 'string') {
              streamError = chunk.error;
            } else {
              if (chunk.error.message) streamError = chunk.error.message;
              if (typeof chunk.error.code === 'number') streamErrorCode = chunk.error.code;
            }
          }
          if (chunk.usage) streamUsage = chunk.usage;
          if (chunk.timings) streamTimings = chunk.timings;
          const choice = chunk.choices?.[0];
          if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
            streamFinishReason = choice.finish_reason;
          }
          const delta = choice?.delta;
          if (llamaOptimization.showReasoningProgress && typeof delta?.reasoning_content === 'string' && delta.reasoning_content) {
            markFirstStreamChunk();
          }
          if (typeof delta?.content === 'string' && delta.content) {
            markFirstStreamChunk();
            const candidateContent = streamContent + delta.content;
            if (
              isLocalLlamaProvider &&
              llamaOptimization.antiLoopEnabled &&
              !loopStopped &&
              candidateContent.length >= 120 &&
              (delta.content.includes('\n') || candidateContent.length - lastLoopCheckLen >= 180)
            ) {
              lastLoopCheckLen = candidateContent.length;
              const detection = detectTrailingRepetitionLoop(candidateContent);
              if (detection.loopDetected) {
                loopStopped = true;
                streamDone = true;
                streamFinishReason = 'stop';
                streamContent = detection.trimmedText;
                emitTrace(
                  {
                    stageId: `loop-guard-${round + 1}`,
                    stageLabel: 'Остановка зацикливания',
                    actorType: 'model',
                    actorId: model,
                    providerId: activeProviderId,
                    modelId: model,
                    stepKind: 'model-round',
                    round: round + 1,
                    outputSummary: `Повторение (${detection.reason ?? 'repeat'}, ${detection.repeats ?? 0}x) остановлено; текст очищен до первого вхождения.`,
                  },
                  'info',
                  `Остановлено зацикливание ответа llama-server (${detection.reason ?? 'repeat'}, ${detection.repeats ?? 0}x).`,
                );
                providerController.abort(new Error('loop-stopped'));
                return;
              }
            }
            streamContent = candidateContent;
            streamedDraftVisible = true;
            input.onContentDelta?.(delta.content);
          }
          for (const [fallbackIndex, toolCall] of (delta?.tool_calls ?? []).entries()) {
            markFirstStreamChunk();
            const index = Number.isInteger(toolCall.index) ? toolCall.index! : fallbackIndex;
            const previous = streamedToolCalls.get(index);
            const previousName = previous?.function.name ?? '';
            const incomingName = toolCall.function?.name ?? '';
            const mergedName =
              previousName &&
              incomingName === previousName &&
              tools.some((tool) => tool.function.name === previousName)
                ? previousName
                : previousName + incomingName;
            const previousArgs = previous?.function.arguments ?? '';
            const incomingArgs = toolCall.function?.arguments ?? '';
            let mergedArgs = previousArgs + incomingArgs;
            if (
              previousArgs &&
              incomingArgs &&
              previousArgs === incomingArgs &&
              previousArgs.trimStart().startsWith('{') &&
              previousArgs.trimEnd().endsWith('}') &&
              tryParsePlainObject(previousArgs) !== null
            ) {
              mergedArgs = previousArgs;
            }
            streamedToolCalls.set(index, {
              id: typeof toolCall.id === 'string' && toolCall.id.trim() ? toolCall.id : previous?.id,
              type: 'function',
              function: {
                name: mergedName,
                arguments: mergedArgs,
              },
            });
          }
        };
        try {
          while (!streamDone) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const events = buffer.split(/\r?\n\r?\n/);
            buffer = events.pop() ?? '';
            for (const eventText of events) {
              consumeStreamEvent(eventText);
              if (streamDone) break;
            }
          }
          buffer += decoder.decode();
          if (!streamDone && buffer.trim()) consumeStreamEvent(buffer);
        } finally {
          reader.releaseLock();
        }
        if (streamError) {
          if (isMalformedToolCallResponseError(streamError) && !toolCallJsonRecoveryUsed && allowToolsThisRound) {
            responseErrorText = streamError.slice(0, 800);
            streamErrorStatus = streamErrorCode ?? 500;
          } else {
            throw new Error(streamError);
          }
        } else {
          parsedPayload = {
            choices: [{
              finish_reason: streamFinishReason,
              message: {
                content: streamContent || null,
                ...(streamedToolCalls.size > 0
                  ? {
                      tool_calls: [...streamedToolCalls.entries()].sort(([a], [b]) => a - b).map(([index, toolCall]) => ({
                        id: toolCall.id ?? 'stream-tool-call-' + index,
                        type: 'function',
                        function: toolCall.function,
                      })),
                    }
                  : {}),
              },
            }],
            ...(streamUsage ? { usage: streamUsage } : {}),
            ...(streamTimings ? { timings: streamTimings } : {}),
          };
        }
      } else if (response.ok) {
        parsedPayload = await response.json() as AgentCompletionPayload;
        if (isLocalLlamaProvider && llamaOptimization.antiLoopEnabled && typeof parsedPayload?.choices?.[0]?.message?.content === 'string') {
          const nonStreamLoop = detectTrailingRepetitionLoop(parsedPayload.choices[0].message.content);
          if (nonStreamLoop.loopDetected) {
            parsedPayload.choices[0].message.content = nonStreamLoop.trimmedText;
          }
        }
      }
    } catch (error) {
      contextInspectorSnapshot.status = 'failed';
      contextInspectorSnapshot.response = responseStatusCode !== undefined ? { httpStatus: responseStatusCode } : {};
      input.onContextSnapshot?.(contextInspectorSnapshot);
      if (providerTimeout) clearTimeout(providerTimeout);
      const roundDurationMs = Math.max(0, Date.now() - roundStartedAt);
      totalModelDurationMs += roundDurationMs;
      const requestTimedOut = providerController.signal.aborted && !input.signal?.aborted;
      const networkFailure = requestTimedOut || error instanceof TypeError || /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|socket hang up|network/i.test(error instanceof Error ? error.message : String(error));
      const canFallbackOnError = !isLocalLlamaProvider || !requestTimedOut || llamaOptimization.enableFallbackOnTimeout;
      if (networkFailure && canFallbackOnError && !providerFallbacksLoaded && !input.signal?.aborted && !streamStartEmitted) {
        await loadProviderFallbacks();
      }
      const nextProvider = canFallbackOnError ? providerFallbacks.shift() : undefined;
      if (nextProvider && networkFailure && !input.signal?.aborted && !streamStartEmitted) {
        activeProviderId = nextProvider.providerId;
        baseUrl = nextProvider.baseUrl;
        model = nextProvider.model;
        activeApiKey = nextProvider.apiKey;
        retryCount += 1;
        failedStage = null;
        emitTrace(
          { stageId: `provider-route-fallback-${retryCount}`, stageLabel: 'Переключение резервного провайдера', actorType: 'model', actorId: model, providerId: activeProviderId, modelId: model, stepKind: 'retry', retryCount, round: round + 1, outputSummary: `Сетевой сбой. Выбран ${activeProviderId}.` },
          'info',
          `Сетевой сбой. Переключение на резервного провайдера ${activeProviderId}.`,
          0,
        );
        round -= 1;
        continue;
      }
      const effectiveError = requestTimedOut && providerController.signal.reason instanceof Error
        ? providerController.signal.reason
        : error;
      failedStage = providerTrace.stageId;
      const diagnostic = createDiagnosticError(effectiveError, {
        category: requestTimedOut ? 'TIMEOUT' : undefined,
        component: 'Model Provider', model, provider: activeProviderId ?? null,
        operationId: input.diagnosticOperationId ?? null,
        parentOperationId: input.parentOperationId ?? null,
        correlationId: input.correlationId ?? null,
        executionStage: 'provider-request',
        durationMs: roundDurationMs,
        configuredLimits: {
          providerRequestTimeoutMs: systemConfig.providerRequestTimeoutMs,
          providerRequestTimeoutMode: systemConfig.unlimited.providerRequestTimeoutMs ? 'unlimited' : 'limited',
        },
      });
      emitTrace(
        { ...providerTrace, ttftMs: roundTtftMs, ...(responseStatusCode !== undefined ? { statusCode: responseStatusCode } : {}), outputSummary: `${responseMetadataSummary}; ${diagnostic.technicalMessage.slice(0, 200)}` },
        input.signal?.aborted ? 'cancelled' : 'failed',
        input.signal?.aborted ? 'Запрос к модели отменён' : diagnostic.userMessage,
        roundDurationMs,
        { diagnostic },
      );
      throw effectiveError;
    }
    if (providerTimeout) clearTimeout(providerTimeout);

    const roundDurationMs = Math.max(1, Date.now() - roundStartedAt);
    totalModelDurationMs += roundDurationMs;
    if (input.signal?.aborted) {
      failedStage = providerTrace.stageId;
      emitTrace(
        { ...providerTrace, ttftMs: roundTtftMs, outputSummary: 'Запрос отменён после ответа провайдера' },
        'cancelled',
        'Запрос к модели отменён',
        roundDurationMs,
      );
      throw new Error('Запрос отменён после ответа провайдера.');
    }
    if (!response.ok || streamErrorStatus !== null) {
      contextInspectorSnapshot.status = 'failed';
      contextInspectorSnapshot.response = { httpStatus: !response.ok ? response.status : (streamErrorStatus ?? 500) };
      input.onContextSnapshot?.(contextInspectorSnapshot);
      const errorText = responseErrorText;
      const effectiveStatus = !response.ok ? response.status : (streamErrorStatus ?? 500);
      failedStage = providerTrace.stageId;
      emitTrace(
        { ...providerTrace, statusCode: effectiveStatus, outputSummary: `${responseMetadataSummary}; ${errorText.slice(0, 180)}` },
        'failed',
        'Провайдер вернул ошибку',
        roundDurationMs,
      );
      const exceeded = parseContextExceededError(errorText);
      if (exceeded.isContextExceeded) {
        const effectiveCtx = exceeded.nCtx ?? configuredContextSize;
        if (!retriedOverflow && tokenBudget.autoCompactOnOverflow) {
          retriedOverflow = true;
          const currentEstimate = estimateChatMessagesTokens(messages, activeToolTokens);
          const overflowReserve = systemConfig.unlimited.responseReserveTokens
            ? 0
            : Math.min(tokenBudget.responseReserveTokens, Math.floor(effectiveCtx * 0.25));
          const desiredRealBudget = Math.max(
            1024,
            effectiveCtx - overflowReserve,
          );
          const tightBudget =
            exceeded.nPromptTokens && exceeded.nPromptTokens > desiredRealBudget
              ? Math.max(768, Math.floor(currentEstimate * (desiredRealBudget / exceeded.nPromptTokens) * 0.85))
              : Math.min(desiredRealBudget, Math.floor(currentEstimate * 0.65));
          if (compactMessagesToBudget(messages, tightBudget, activeToolTokens)) {
            compactedAnyRound = true;
            failedStage = null;
            retryCount += 1;
            emitTrace(
              {
                stageId: `retry-${retryCount}`,
                stageLabel: `Повторная попытка № ${retryCount}`,
                actorType: 'agent',
                actorId: 'agent-orchestrator',
                stepKind: 'retry',
                retryCount,
                round: round + 1,
                providerId: activeProviderId,
                modelId: model,
                outputSummary: 'Автоматическое сжатие контекста после превышения окна токенов',
              },
              'info',
              'Повтор после сжатия контекста',
              0,
            );
            round -= 1;
            continue;
          }
        }
        recordTokenUsage({
          source: 'general-agent',
          unit: 'agent-task',
          operationId: input.operationId,
          parentOperationId: input.parentOperationId,
          correlationId: input.correlationId ?? input.operationId,
          sessionId: input.sessionId,
          messageId: input.messageId,
          providerId: activeProviderId || 'unknown',
          model,
          promptTokens: exceeded.nPromptTokens,
          completionTokens: null,
          totalTokens: exceeded.nPromptTokens,
          estimatedPromptTokens: estimateChatMessagesTokens(messages, activeToolTokens),
          contextLimit: effectiveCtx,
          usagePct:
            exceeded.nPromptTokens !== null && effectiveCtx > 0
              ? Math.round((exceeded.nPromptTokens / effectiveCtx) * 100)
              : null,
          tokensPerSecond: null,
          durationMs: Math.max(0, Date.now() - taskStartedAt),
          status: 'exceeded',
          compacted: compactedAnyRound,
          error: errorText.slice(0, 300),
        });
        taskUsageRecorded = true;
        throw new ContextSizeExceededError(
          errorText || `Запрос превысил окно контекста (${effectiveCtx} токенов)`,
          exceeded.nPromptTokens,
          effectiveCtx,
        );
      }
      if (!toolCallJsonRecoveryUsed && allowToolsThisRound && isMalformedToolCallResponseError(errorText)) {
        toolCallJsonRecoveryUsed = true;
        failedStage = null;
        retryCount += 1;
        if (streamedDraftVisible) {
          input.onContentReset?.('retry');
          streamedDraftVisible = false;
        }
        emitTrace(
          {
            stageId: `retry-${retryCount}`,
            stageLabel: `Повторная попытка № ${retryCount}`,
            actorType: 'agent',
            actorId: 'agent-orchestrator',
            stepKind: 'retry',
            retryCount,
            round: round + 1,
            providerId: activeProviderId,
            modelId: model,
            outputSummary: 'Повтор после ошибки разбора JSON аргументов инструмента (LlamaServer)',
          },
          'info',
          'Повтор после некорректного JSON в аргументах инструмента',
          0,
        );
        messages.push({
          role: 'user',
          content:
            'Провайдер модели (LlamaServer) не смог разобрать аргументы предыдущего вызова инструмента как корректный JSON: вероятнее всего, длинный аргумент (например, HTML-документ) был обрезан или содержал неэкранированные кавычки/переносы строк. Повтори вызов со строго валидным JSON (все кавычки `\\"` и переносы `\\n` должны быть экранированы). Если файл большой, сначала запиши компактный каркас через write_project_file, а затем добавь остальной код частями через edit_project_file.',
        });
        maxLoopIterations = Math.max(maxLoopIterations, round + 1);
        continue;
      }
      if (
        !forceFinalOnly &&
        (effectiveStatus === 400 || effectiveStatus === 422) &&
        /tool|function|unsupported|not supported|invalid.*tools/i.test(errorText)
      ) {
        messages.push({
          role: 'user',
          content: 'Провайдер не поддерживает переданный формат function tools. Не пытайся вызывать инструменты. Используй только фактические файлы, прочитанные приложением и приложенные в системном контексте. Подготовь отчёт и укажи ограничения охвата.',
        });
        forceFinalOnly = true;
        finalNoticeInjected = true;
        failedStage = null;
        retryCount += 1;
        emitTrace(
          {
            stageId: `retry-${retryCount}`,
            stageLabel: `Повторная попытка № ${retryCount}`,
            actorType: 'agent',
            actorId: 'agent-orchestrator',
            stepKind: 'retry',
            retryCount,
            round: round + 1,
            providerId: activeProviderId,
            modelId: model,
            outputSummary: 'Повтор без function tools (провайдер отклонил tools)',
          },
          'info',
          'Повтор без инструментов после ответа провайдера',
          0,
        );
        maxLoopIterations = Math.max(maxLoopIterations, round + 1);
        continue;
      }
      const canFallbackOnHttp = effectiveStatus === 429 || effectiveStatus >= 500;
      if (canFallbackOnHttp && !providerFallbacksLoaded && !input.signal?.aborted && !streamStartEmitted) {
        await loadProviderFallbacks();
      }
      const nextProvider = canFallbackOnHttp ? providerFallbacks.shift() : undefined;
      if (canFallbackOnHttp && nextProvider && !input.signal?.aborted && !streamStartEmitted) {
        activeProviderId = nextProvider.providerId;
        baseUrl = nextProvider.baseUrl;
        model = nextProvider.model;
        activeApiKey = nextProvider.apiKey;
        retryCount += 1;
        failedStage = null;
        emitTrace(
          { stageId: `provider-route-fallback-${retryCount}`, stageLabel: 'Переключение резервного провайдера', actorType: 'model', actorId: model, providerId: activeProviderId, modelId: model, stepKind: 'retry', retryCount, round: round + 1, outputSummary: `HTTP ${effectiveStatus}. Выбран ${activeProviderId}.` },
          'info',
          `HTTP ${effectiveStatus}. Переключение на резервного провайдера ${activeProviderId}.`,
          0,
        );
        round -= 1;
        continue;
      }
      throw new Error(errorText || `Провайдер вернул HTTP ${effectiveStatus}`);
    }

    if (!parsedPayload) throw new Error('Провайдер вернул пустой ответ.');
    const payload = parsedPayload;
    let roundPromptTokens: number | null = null;
    let roundCompletionTokens: number | null = null;
    let roundTotalTokens: number | null = null;
    let roundSpeed: number | null = null;
    if (typeof payload.usage?.prompt_tokens === 'number' && Number.isFinite(payload.usage.prompt_tokens)) {
      lastPromptTokens = payload.usage.prompt_tokens;
      roundPromptTokens = payload.usage.prompt_tokens;
    } else if (typeof payload.timings?.prompt_n === 'number' && Number.isFinite(payload.timings.prompt_n)) {
      lastPromptTokens = payload.timings.prompt_n;
      roundPromptTokens = payload.timings.prompt_n;
    }
    if (roundPromptTokens !== null) {
      totalPromptTokens += roundPromptTokens;
      hasPromptTokenUsage = true;
    }
    contextInspectorSnapshot.status = 'response-received';
    contextInspectorSnapshot.counts.promptTokensExact = roundPromptTokens;
    contextInspectorSnapshot.counts.exactTokenSource =
      typeof payload.usage?.prompt_tokens === 'number' && Number.isFinite(payload.usage.prompt_tokens)
        ? 'provider-usage'
        : typeof payload.timings?.prompt_n === 'number' && Number.isFinite(payload.timings.prompt_n)
          ? 'llama-timings'
          : null;
    contextInspectorSnapshot.response = {
      ...contextInspectorSnapshot.response,
      promptTokens: roundPromptTokens,
    };
    input.onContextSnapshot?.(contextInspectorSnapshot);
    if (typeof payload.usage?.completion_tokens === 'number' && Number.isFinite(payload.usage.completion_tokens)) {
      totalCompletionTokens += payload.usage.completion_tokens;
      roundCompletionTokens = payload.usage.completion_tokens;
    } else if (typeof payload.timings?.predicted_n === 'number' && Number.isFinite(payload.timings.predicted_n)) {
      totalCompletionTokens += payload.timings.predicted_n;
      roundCompletionTokens = payload.timings.predicted_n;
    }
    if (typeof payload.usage?.total_tokens === 'number' && Number.isFinite(payload.usage.total_tokens)) {
      roundTotalTokens = payload.usage.total_tokens;
    } else if (roundPromptTokens !== null && roundCompletionTokens !== null) {
      roundTotalTokens = roundPromptTokens + roundCompletionTokens;
    }
    if (
      typeof payload.timings?.predicted_per_second === 'number' &&
      Number.isFinite(payload.timings.predicted_per_second)
    ) {
      lastReportedSpeed = Number(payload.timings.predicted_per_second.toFixed(2));
      roundSpeed = lastReportedSpeed;
    }
    if (input.signal?.aborted) throw new Error('Запрос отменён после разбора ответа провайдера.');
    const roundFinishReason = payload.choices?.[0]?.finish_reason ?? null;
    const message = payload.choices?.[0]?.message;
    if (!message) throw new Error('Провайдер вернул ответ без сообщения.');

    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    const roundContentChars = typeof message.content === 'string' ? message.content.length : 0;
    emitTrace(
      {
        ...providerTrace,
        ttftMs: roundTtftMs,
        promptTokens: roundPromptTokens,
        completionTokens: roundCompletionTokens,
        totalTokens: roundTotalTokens,
        tokensPerSecond: roundSpeed,
        statusCode: response.status,
        outputSummary: `${responseMetadataSummary}; finish_reason=${roundFinishReason ?? 'unknown'}; prompt_tokens=${roundPromptTokens ?? 'unknown'}; completion_tokens=${roundCompletionTokens ?? 'unknown'}; total_tokens=${roundTotalTokens ?? 'unknown'}; toolCalls=${toolCalls.length}; contentChars=${roundContentChars}`,
      },
      'completed',
      `Модель вернула ответ (инструментов: ${toolCalls.length})`,
      roundDurationMs,
    );

    if (round >= maxToolRounds && toolCalls.length > 0) {
      const rawContent = typeof message.content === 'string' ? message.content.trim() : '';
      const hasPseudoToolInContent = /<<<?TOOLCALL|<tool_call>|"name"\s*:\s*"read_file"/i.test(rawContent);
      if (rawContent && !hasPseudoToolInContent) {
        const unsupportedClaims = getUnsupportedClaims(rawContent);
        if (unsupportedClaims.length > 0) {
          throw new Error(`Verification Gate: ответ содержит неподтверждённые заявления (${unsupportedClaims.join('; ')}).`);
        }
        const verifiedContent = verifyFileMutationCompletion(rawContent);
        finalizeAgentTrace('completed', `Завершено: раундов модели ${roundsExecuted}, инструментов ${totalToolCalls}`);
        return {
          content: verifiedContent,
          readFiles: [...readFiles],
          openedFiles: [...openedFiles],
          writtenFiles: [...writtenFiles],
          searchedFiles: [...searchedFiles],
          toolCalls: totalToolCalls,
          pendingConfirmations,
          createdSubagents,
          usage: finalizeUsage(),
        };
      }
      if (!finalSynthesisRecoveryUsed) {
        finalSynthesisRecoveryUsed = true;
        forceFinalOnly = true;
        finalNoticeInjected = true;
        retryCount += 1;
        emitTrace(
          {
            stageId: `retry-${retryCount}`,
            stageLabel: `Повторная попытка № ${retryCount}`,
            actorType: 'agent',
            actorId: 'agent-orchestrator',
            stepKind: 'retry',
            retryCount,
            round: round + 1,
            providerId: activeProviderId,
            modelId: model,
            outputSummary: 'Запрос финального текстового отчёта после лимита циклов',
          },
          'info',
          'Повторный запрос финального отчёта',
          0,
        );
        messages.push({
          role: 'user',
          content: 'Лимит циклов инструментов достигнут, вызов инструментов полностью отключён. Не передавай tool_calls и не выводи <tool_call>. Сформируй итоговый текстовый отчёт строго по уже выполненным действиям.',
        });
        maxLoopIterations = Math.max(maxLoopIterations, round + 1);
        continue;
      }
      if (pendingConfirmations.length > 0 || readFiles.size > 0 || writtenFiles.size > 0 || createdSubagents.length > 0) {
        const content =
          (!hasPseudoToolInContent && rawContent) ||
          `Выполнены доступные шаги (вызовов инструментов: ${totalToolCalls}). Проверьте прочитанные файлы и запросы на подтверждение ниже.`;
        const unsupportedClaims = getUnsupportedClaims(content);
        if (unsupportedClaims.length > 0) {
          throw new Error(`Verification Gate: ответ содержит неподтверждённые заявления (${unsupportedClaims.join('; ')}).`);
        }
        const verifiedContent = verifyFileMutationCompletion(content);
        finalizeAgentTrace('completed', `Завершено: раундов модели ${roundsExecuted}, инструментов ${totalToolCalls}`);
        return {
          content: verifiedContent,
          readFiles: [...readFiles],
          openedFiles: [...openedFiles],
          writtenFiles: [...writtenFiles],
          searchedFiles: [...searchedFiles],
          toolCalls: totalToolCalls,
          pendingConfirmations,
          createdSubagents,
          usage: finalizeUsage(),
        };
      }
      throw new ToolLoopLimitError(
        'Модель запросила дополнительные инструменты после достижения лимита итераций. Итоговый отчёт не сформирован.',
        {
          maxToolRounds,
          maxToolCalls,
          toolRoundsUsed: roundsExecuted,
          toolCallsUsed: totalToolCalls,
          readFilesCount: readFiles.size,
          writtenFilesCount: writtenFiles.size,
        },
      );
    }
    if (toolCalls.length === 0) {
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (!content) {
        if (pendingConfirmations.length > 0) {
          const verifiedContent = verifyFileMutationCompletion(
            'Действие требует вашего явного подтверждения. Подтвердите или отклоните операцию в карточке ниже.',
          );
          finalizeAgentTrace('completed', `Ожидает подтверждения (${pendingConfirmations.length})`);
          return {
            content: verifiedContent,
            readFiles: [...readFiles],
            openedFiles: [...openedFiles],
            writtenFiles: [...writtenFiles],
            searchedFiles: [...searchedFiles],
            toolCalls: totalToolCalls,
            pendingConfirmations,
            createdSubagents,
            usage: finalizeUsage(),
          };
        }
        if (!finalSynthesisRecoveryUsed && totalToolCalls > 0) {
          finalSynthesisRecoveryUsed = true;
          forceFinalOnly = true;
          finalNoticeInjected = true;
          retryCount += 1;
          emitTrace(
            {
              stageId: `retry-${retryCount}`,
              stageLabel: `Повторная попытка № ${retryCount}`,
              actorType: 'agent',
              actorId: 'agent-orchestrator',
              stepKind: 'retry',
              retryCount,
              round: round + 1,
              providerId: activeProviderId,
              modelId: model,
              outputSummary: 'Повтор после пустого ответа модели при наличии результатов инструментов',
            },
            'info',
            'Повтор после пустого ответа модели',
            0,
          );
          messages.push({
            role: 'user',
            content: 'Предыдущий ответ оказался пустым. Сформируй краткий и точный итоговый отчёт на русском языке по результатам уже выполненных инструментов.',
          });
          maxLoopIterations = Math.max(maxLoopIterations, round + 1);
          continue;
        }
        throw new Error('Модель завершила обработку без итогового отчёта.');
      }
      if (/<<<?TOOLCALL|<tool_call>|"name"\s*:\s*"read_file"/i.test(content)) {
        if (!pseudoToolRecoveryUsed) {
          pseudoToolRecoveryUsed = true;
          retryCount += 1;
          emitTrace(
            {
              stageId: `retry-${retryCount}`,
              stageLabel: `Повторная попытка № ${retryCount}`,
              actorType: 'agent',
              actorId: 'agent-orchestrator',
              stepKind: 'retry',
              retryCount,
              round: round + 1,
              providerId: activeProviderId,
              modelId: model,
              outputSummary: 'Отклонён текстовый псевдовызов инструмента; повтор со структурированным tool_call',
            },
            'info',
            'Повтор после текстового псевдовызова инструмента',
            0,
          );
          messages.push(
            { role: 'assistant', content },
            {
              role: 'user',
              content: 'Предыдущий ответ содержал текстовую имитацию вызова инструмента. Такой вызов не исполняется. Повтори необходимое действие через доступный структурированный инструмент: используй read_project_file с точным путём или list_project_files для обнаружения путей. Не заявляй о чтении файла до успешного результата инструмента.',
            },
          );
          maxLoopIterations = Math.max(maxLoopIterations, round + 1);
          continue;
        }
        throw new Error('Модель продолжает выводить текстовые псевдовызовы инструментов. Итоговый отчёт не сформирован.');
      }
      const unsupportedClaims = getUnsupportedClaims(content);
      if (unsupportedClaims.length > 0) {
        if (round >= maxToolRounds) {
          throw new Error(`Verification Gate: ответ содержит неподтверждённые заявления (${unsupportedClaims.join('; ')}).`);
        }
        retryCount += 1;
        emitTrace(
          {
            stageId: `retry-${retryCount}`,
            stageLabel: `Повторная попытка № ${retryCount}`,
            actorType: 'verification',
            actorId: 'verification-gate',
            stepKind: 'retry',
            retryCount,
            round: round + 1,
            providerId: activeProviderId,
            modelId: model,
            outputSummary: `Отклонены неподтверждённые заявления: ${unsupportedClaims.join('; ').slice(0, 140)}`,
          },
          'info',
          'Повторная попытка после проверки достоверности',
          0,
        );
        messages.push(
          { role: 'assistant', content },
          {
            role: 'user',
            content: `Предыдущий ответ содержал неподтверждённые заявления: ${unsupportedClaims.join('; ')}. Это приложение не выполняет чтение или анализ в фоне и не ждёт завершения инструмента между запросами. Не выдумывай несуществующие файлы и пути репозитория — используй list_project_files / read_project_file сейчас, если нужные файлы доступны; иначе прямо укажи, что файл не прочитан или отсутствует в проекте. Не утверждай, что работа уже идёт, и не проси пользователя ждать.`,
          },
        );
        continue;
      }
      if (queueMissingFileWriteRecovery(content, round)) continue;
      const verifiedContent = verifyFileMutationCompletion(content);
      finalizeAgentTrace(
        'completed',
        `Завершено: раундов модели ${roundsExecuted}, инструментов ${totalToolCalls}`,
      );
      return {
        content: verifiedContent,
        readFiles: [...readFiles],
        openedFiles: [...openedFiles],
        writtenFiles: [...writtenFiles],
        searchedFiles: [...searchedFiles],
        toolCalls: totalToolCalls,
        pendingConfirmations,
        createdSubagents,
        usage: finalizeUsage(),
      };
    }

    const normalizedCalls = toolCalls.map((call, idx) => ({
      id: call.id && call.id.trim() ? call.id.trim().slice(0, 200) : `toolcall-${round + 1}-${idx + 1}`,
      type: 'function' as const,
      function: {
        name: call.function?.name ?? '',
        arguments: call.function?.arguments ?? '{}',
      },
    }));

    messages.push({
      role: 'assistant',
      content: typeof message.content === 'string' ? message.content : null,
      tool_calls: normalizedCalls.map((call) => ({
        ...call,
        function: {
          name: call.function.name,
          arguments: sanitizeHistoryToolArguments(call.function.arguments),
        },
      })),
    });
    for (const call of normalizedCalls) {
      if (toolJournal.some((entry) => entry.toolCallId === call.id)) {
        throw new Error('Модель повторно использовала ID инструментального вызова; безопасный журнал не может однозначно связать результат.');
      }
      toolJournal.push({ toolCallId: call.id, toolName: call.function.name, status: 'pending' });
    }
    await persistResumeCheckpoint(round, false);

    const emitToolEvent = (
      name: string,
      status: 'running' | 'completed' | 'failed' | 'cancelled',
      summary: string,
      trace: AgentTraceMetadata,
      durationMs?: number,
      meta?: { diagnostic?: DiagnosticError },
    ) => {
      if (input.onToolCall) {
        input.onToolCall(name, status, summary, trace, durationMs, meta);
        return;
      }
      recordAgentEvent({
        category: 'tool',
        level: status === 'failed' ? 'error' : status === 'cancelled' ? 'warning' : 'info',
        status,
        title: name,
        summary,
        source: 'general-agent-orchestrator',
        projectId: projectId || undefined,
        operationId: input.operationId,
        parentOperationId: input.parentOperationId,
        correlationId: input.correlationId ?? input.operationId,
        sessionId: input.sessionId,
        messageId: input.messageId,
        ...(typeof durationMs === 'number' ? { durationMs } : {}),
        ...(meta?.diagnostic ? { diagnostic: meta.diagnostic } : {}),
        details: {
          tool: name,
          ...(meta?.diagnostic ? { errorId: meta.diagnostic.errorId } : {}),
        },
        trace: { operationKind: 'tool', stepKind: 'tool-call', ...trace },
      });
    };

    let duplicateCallsInRound = 0;
    for (const call of normalizedCalls) {
      totalToolCalls += 1;
      if (input.signal?.aborted) throw new Error('Запрос отменён до вызова инструмента.');
      if (totalToolCalls > maxToolCalls) {
        if (bypassProjectGate) {
          forceFinalOnly = true;
          finalNoticeInjected = true;
          const limitResult = JSON.stringify({ ok: false, error: `Достигнут лимит инструментальных вызовов (${maxToolCalls}). Подготовь итоговый отчёт.` });
          messages.push({ role: 'tool', tool_call_id: call.id, content: limitResult });
          const limitJournalEntry = toolJournal.find((entry) => entry.toolCallId === call.id)!;
          limitJournalEntry.status = 'completed';
          limitJournalEntry.startedAt = new Date().toISOString();
          limitJournalEntry.completedAt = new Date().toISOString();
          limitJournalEntry.result = limitResult;
          await persistResumeCheckpoint(round, false);
          continue;
        }
        throw new ToolLoopLimitError(
          `Достигнут лимит инструментальных вызовов (${maxToolCalls}). Сузьте область анализа.`,
          {
            maxToolRounds,
            maxToolCalls,
            toolRoundsUsed: roundsExecuted,
            toolCallsUsed: totalToolCalls,
            readFilesCount: readFiles.size,
            writtenFilesCount: writtenFiles.size,
          },
        );
      }

      const toolName = call.function.name;
      const toolCallId = call.id;
      const runningJournalEntry = toolJournal.find((entry) => entry.toolCallId === toolCallId)!;
      runningJournalEntry.status = 'running';
      runningJournalEntry.startedAt = new Date().toISOString();
      await persistResumeCheckpoint(round, false);
      const safeInputSummary = summarizeSafeToolArgs(toolName, call.function.arguments);
      const toolTrace: AgentTraceMetadata = {
        stageId: `tool-${totalToolCalls}`,
        stageLabel: `Инструмент: ${toolName}`,
        actorType: 'tool',
        actorId: toolName,
        toolName,
        stepKind: 'tool-call',
        round: round + 1,
        inputSummary: safeInputSummary,
      };
      emitToolEvent(toolName, 'running', `Выполняется инструмент ${toolName}`, toolTrace);
      const toolStartedAt = Date.now();

      let dedupeKey: string | null = null;
      if (readOnlyToolNames.has(toolName) || isReadOnlyBuiltinModuleTool(toolName)) {
        try {
          const parsed = parseArguments(call.function.arguments);
          const sortedEntries = Object.entries(parsed).sort(([a], [b]) => a.localeCompare(b));
          dedupeKey = `${toolName}:${JSON.stringify(sortedEntries)}`;
        } catch {
          dedupeKey = `${toolName}:${call.function.arguments.trim()}`;
        }
      }

      const cachedResult = dedupeKey ? seenReadCalls.get(dedupeKey) : undefined;
      if (cachedResult) {
        duplicateCallsInRound += 1;
        cachedResult.readFiles.forEach((file) => readFiles.add(file));
        cachedResult.openedFiles.forEach((file) => openedFiles.add(file));
        cachedResult.searchedFiles.forEach((file) => searchedFiles.add(file));
        const cachedToolResult = JSON.stringify({
          duplicateCall: true,
          note: 'Этот вызов с теми же аргументами уже выполнялся ранее в этой задаче. Используй уже полученные данные и перейди к следующему действию или итоговому отчёту.',
          previousResultPreview: cachedResult.content.slice(0, 1200),
        });
        messages.push({ role: 'tool', tool_call_id: toolCallId, content: cachedToolResult });
        const cachedJournalEntry = toolJournal.find((entry) => entry.toolCallId === toolCallId)!;
        cachedJournalEntry.status = 'completed';
        cachedJournalEntry.completedAt = new Date().toISOString();
        cachedJournalEntry.result = cachedToolResult;
        await persistResumeCheckpoint(round, false);
        const cachedDurationMs = Math.max(0, Date.now() - toolStartedAt);
        toolsTotalMs += cachedDurationMs;
        emitToolEvent(
          toolName,
          'completed',
          `Инструмент ${toolName} (повторный вызов пропущен)`,
          { ...toolTrace, outputSummary: 'Использован кэш предыдущего вызова' },
          cachedDurationMs,
        );
        recordOrchestratorDecisionTrace({
          event_type: 'tool_operation',
          actor: { type: 'tool', id: toolName },
          phase_id: `round-${round + 1}`,
          decision: `Инструмент ${toolName}: использован кэш предыдущего вызова`,
          input_refs: [`tool_call:${toolCallId}`],
          output_refs: ['cache:hit'],
          status: 'ok',
          tool_operation: {
            tool_id: toolName,
            operation_id: toolCallId,
            version: '1.0.0',
            args_hash: createHash('sha256').update(call.function.arguments || '').digest('hex'),
            declared_effects: [toolName],
            observed_effects: ['cache_hit'],
            duration_ms: cachedDurationMs,
            exit_status: 'cached',
          },
        });
        continue;
      }

      try {
        const result = await executeTool({
          projectId,
          name: toolName,
          rawArguments: call.function.arguments,
          finishReason: roundFinishReason,
          knowledgeRoot: input.knowledgeRoot,
          contextBudget,
          taskId: input.provisionedContext?.taskId ?? `direct:${projectId}:${input.sessionId ?? input.operationId ?? taskStartedAt}`,
          sessionId: input.sessionId,
          messageId: input.messageId,
          signal: input.signal,
          mode,
          authorityMode,
          permissions,
          provider: { baseUrl, apiKey: activeApiKey, model, temperature: input.provider.temperature },
          providerId: activeProviderId,
          providerFallbacks,
          subagentsPool,
          createdSubagents,
          pendingConfirmations,
          operationId: input.operationId,
          correlationId: input.correlationId ?? input.operationId,
          systemConfig,
          chatModesConfig,
          runTeamExecution: canRunTeamExecution ? input.runTeamExecution : undefined,
          allowedCapabilities: input.allowedCapabilities,
          enforceCapabilityScope: input.enforceCapabilityScope,
        });
        const toolDurationMs = Math.max(0, Date.now() - toolStartedAt);
        toolsTotalMs += toolDurationMs;
        if (typeof result.subagentDurationMs === 'number') {
          subagentTotalMs += result.subagentDurationMs;
        }
        result.readFiles.forEach((file) => readFiles.add(file));
        result.openedFiles.forEach((file) => openedFiles.add(file));
        result.searchedFiles.forEach((file) => searchedFiles.add(file));
        result.writtenFiles?.forEach((file) => {
          writtenFiles.add(file);
          unresolvedWriteFailures.delete(`file:${normalizeReadPath(normalizeEvidencePath(file))}`);
        });
        if (result.writtenFiles?.length && (toolName === 'write_project_file' || toolName === 'edit_project_file')) {
          for (const key of unresolvedWriteFailures.keys()) {
            if (key.startsWith('__parse__:')) {
              unresolvedWriteFailures.delete(key);
            }
          }
        }
        if (dedupeKey) {
          seenReadCalls.set(dedupeKey, {
            content: result.content,
            readFiles: result.readFiles,
            openedFiles: result.openedFiles,
            searchedFiles: result.searchedFiles,
          });
        }
        messages.push({ role: 'tool', tool_call_id: toolCallId, content: result.content });
        const completedJournalEntry = toolJournal.find((entry) => entry.toolCallId === toolCallId)!;
        completedJournalEntry.status = 'completed';
        completedJournalEntry.completedAt = new Date().toISOString();
        completedJournalEntry.result = result.content;
        await persistResumeCheckpoint(round, false);
        let completedTrace: AgentTraceMetadata = {
          ...toolTrace,
          outputSummary: result.writtenFiles?.length
            ? `Записан файл: ${result.writtenFiles.join(', ')}`
            : result.openedFiles.length
              ? `Открыт файл: ${result.openedFiles.join(', ')}`
              : result.readFiles.length
                ? `Прочитано файлов: ${result.readFiles.length}`
                : result.searchedFiles.length
                  ? `Найдено в файлах: ${result.searchedFiles.length}`
                  : 'Инструмент вернул результат',
        };
        if (toolName === 'read_knowledge_document') {
          try {
            const document = JSON.parse(result.content) as { id?: string; version?: string };
            completedTrace = { ...completedTrace, instructionId: document.id, instructionVersion: document.version };
          } catch { /* Keep the bounded generic output summary. */ }
        }
        emitToolEvent(toolName, 'completed', `Инструмент ${toolName} выполнен`, completedTrace, toolDurationMs);
        recordOrchestratorDecisionTrace({
          event_type: 'tool_operation',
          actor: { type: 'tool', id: toolName },
          phase_id: `round-${round + 1}`,
          decision: `Инструмент ${toolName} выполнен (${completedTrace.outputSummary ?? 'ok'})`,
          input_refs: [`tool_call:${toolCallId}`],
          output_refs: [
            ...result.writtenFiles?.map((file) => `written:${file}`) ?? [],
            ...result.openedFiles.map((file) => `opened:${file}`),
            ...result.readFiles.map((file) => `read:${file}`),
          ].slice(0, 20),
          status: 'ok',
          tool_operation: {
            tool_id: toolName,
            operation_id: toolCallId,
            version: '1.0.0',
            args_hash: createHash('sha256').update(call.function.arguments || '').digest('hex'),
            declared_effects: [toolName],
            observed_effects: [
              ...(result.writtenFiles?.length ? ['write_file'] : []),
              ...(result.openedFiles.length || result.readFiles.length ? ['read_file'] : []),
              ...(result.searchedFiles.length ? ['search_code'] : []),
            ],
            duration_ms: toolDurationMs,
            exit_status: 'ok',
          },
        });
      } catch (error) {
        const toolDurationMs = Math.max(0, Date.now() - toolStartedAt);
        toolsTotalMs += toolDurationMs;
        failedStage = toolTrace.stageId;
        const diagnostic = createDiagnosticError(error, {
          component: error instanceof ToolArgumentsParseError ? 'Model Provider' : 'Tool Execution',
          agentName: 'General Agent',
          model,
          provider: activeProviderId ?? null,
          operationId: input.diagnosticOperationId ?? null,
          parentOperationId: input.parentOperationId ?? null,
          correlationId: input.correlationId ?? null,
          executionStage: 'tool:' + toolName,
          durationMs: toolDurationMs,
        });
        const errorMessage = diagnostic.technicalMessage;
        if (toolName === 'write_project_file' || toolName === 'edit_project_file') {
          fileWriteFailures.push(errorMessage);
          if (error instanceof ToolArgumentsParseError) {
            const parseKey = error.extractedPath
              ? `__parse__:${normalizeReadPath(normalizeEvidencePath(normalizeProjectRelPathCandidate(projectId, error.extractedPath)))}`
              : `__parse__:${toolName}`;
            unresolvedWriteFailures.set(parseKey, errorMessage);
          } else {
            let targetKey = `__tool__:${toolName}`;
            try {
              const parsedArgs = parseArguments(call.function.arguments);
              if (typeof parsedArgs.path === 'string' && parsedArgs.path.trim()) {
                targetKey = `file:${normalizeReadPath(normalizeEvidencePath(normalizeProjectRelPathCandidate(projectId, parsedArgs.path.trim())))}`;
              }
            } catch {
              // Keep generic tool failure key if arguments cannot be parsed.
            }
            unresolvedWriteFailures.set(targetKey, errorMessage);
          }
        }
        if (input.signal?.aborted) {
          const uncertainJournalEntry = toolJournal.find((entry) => entry.toolCallId === toolCallId)!;
          uncertainJournalEntry.status = 'uncertain';
          uncertainJournalEntry.uncertainAt = new Date().toISOString();
          await persistResumeCheckpoint(round, false);
          emitToolEvent(
            toolName,
            'cancelled',
            `Инструмент ${toolName}: ${errorMessage}`,
            { ...toolTrace, outputSummary: errorMessage.slice(0, 240) },
            toolDurationMs,
            { diagnostic },
          );
          recordOrchestratorDecisionTrace({
            event_type: 'tool_operation',
            actor: { type: 'tool', id: toolName },
            phase_id: `round-${round + 1}`,
            decision: `Инструмент ${toolName} отменён: ${errorMessage.slice(0, 180)}`,
            input_refs: [`tool_call:${toolCallId}`],
            status: 'cancelled',
            failure_code: 'TOOL_CANCELLED',
            tool_operation: {
              tool_id: toolName,
              operation_id: toolCallId,
              version: '1.0.0',
              args_hash: createHash('sha256').update(call.function.arguments || '').digest('hex'),
              declared_effects: [toolName],
              observed_effects: ['cancelled'],
              duration_ms: toolDurationMs,
              exit_status: 'cancelled',
            },
          });
          throw error;
        }
        const toolErrorPayload = error instanceof ToolArgumentsParseError
          ? {
              ok: false,
              error: errorMessage,
              truncated: error.truncated,
              ...(error.extractedPath ? { path: error.extractedPath } : {}),
              generatedChars: error.generatedChars,
              ...(error.finishReason ? { finishReason: error.finishReason } : {}),
              ...(error.truncated
                ? {
                    recoveryAction:
                      'Split the file into compact chunks (~8-12 KB / ~150-250 lines max per call). Call write_project_file(path, chunk1) first, then append remaining parts using write_project_file(path, chunk2, append: true) or edit_project_file.',
                  }
                : {}),
            }
          : { ok: false, error: errorMessage };
        const serializedToolError = JSON.stringify(toolErrorPayload);
        messages.push({
          role: 'tool',
          tool_call_id: toolCallId,
          content: serializedToolError,
        });
        const failedJournalEntry = toolJournal.find((entry) => entry.toolCallId === toolCallId)!;
        failedJournalEntry.status = 'completed';
        failedJournalEntry.completedAt = new Date().toISOString();
        failedJournalEntry.result = serializedToolError;
        await persistResumeCheckpoint(round, false);
        emitToolEvent(
          toolName,
          'failed',
          `Инструмент ${toolName}: ${errorMessage}`,
          { ...toolTrace, outputSummary: errorMessage.slice(0, 240) },
          toolDurationMs,
          { diagnostic },
        );
        recordOrchestratorDecisionTrace({
          event_type: 'tool_operation',
          actor: { type: 'tool', id: toolName },
          phase_id: `round-${round + 1}`,
          decision: `Ошибка инструмента ${toolName}: ${errorMessage.slice(0, 180)}`,
          input_refs: [`tool_call:${toolCallId}`],
          status: 'failed',
          failure_code: error instanceof ToolArgumentsParseError ? 'TOOL_ARGS_PARSE_ERROR' : 'TOOL_EXECUTION_ERROR',
          tool_operation: {
            tool_id: toolName,
            operation_id: toolCallId,
            version: '1.0.0',
            args_hash: createHash('sha256').update(call.function.arguments || '').digest('hex'),
            declared_effects: [toolName],
            observed_effects: ['error'],
            duration_ms: toolDurationMs,
            exit_status: 'error',
          },
        });
      }
    }

    const maxDuplicateRounds = systemConfig.unlimited.maxDuplicateToolRounds
      ? Number.POSITIVE_INFINITY
      : systemConfig.maxDuplicateToolRounds;
    if (duplicateCallsInRound === normalizedCalls.length) {
      consecutiveDuplicateRounds += 1;
      if (consecutiveDuplicateRounds >= maxDuplicateRounds) {
        forceFinalOnly = true;
        finalNoticeInjected = true;
        messages.push({
          role: 'user',
          content: 'Модель несколько раз подряд повторила одинаковые вызовы чтения. Повторное чтение остановлено. Переходи сразу к итоговому отчёту на основе уже полученных результатов.',
        });
      }
    } else {
      consecutiveDuplicateRounds = 0;
    }
    await persistResumeCheckpoint(round + 1, true);
    nextRoundToExecute = round + 1;
  }

  throw new ToolLoopLimitError(
    `Модель превысила лимит циклов работы с инструментами (${maxToolRounds}). Итоговый отчёт не сформирован.`,
    {
      maxToolRounds,
      maxToolCalls,
      toolRoundsUsed: roundsExecuted,
      toolCallsUsed: totalToolCalls,
      readFilesCount: readFiles.size,
      writtenFilesCount: writtenFiles.size,
    },
  );
  } catch (error) {
    const cancelled = Boolean(input.signal?.aborted);
    if (!failedStage) failedStage = cancelled ? 'cancelled' : 'agent-execution';
    const summary = error instanceof Error ? error.message : 'Ошибка выполнения General Agent';
    finalizeAgentTrace(cancelled ? 'cancelled' : 'failed', summary.slice(0, 220));
    if (!taskUsageRecorded) {
      const estimatedPromptTokens = estimateChatMessagesTokens(messages);
      recordTokenUsage({
        source: 'general-agent',
        unit: 'agent-task',
        operationId: input.operationId,
        parentOperationId: input.parentOperationId,
        correlationId: input.correlationId ?? input.operationId,
        sessionId: input.sessionId,
        messageId: input.messageId,
        providerId: activeProviderId || 'unknown',
        model,
        promptTokens: hasPromptTokenUsage ? totalPromptTokens : null,
        completionTokens: totalCompletionTokens > 0 ? totalCompletionTokens : null,
        totalTokens: hasPromptTokenUsage ? totalPromptTokens + totalCompletionTokens : null,
        estimatedPromptTokens,
        contextLimit: taskContextLimit,
        usagePct: taskContextLimit > 0 ? Math.min(999, Math.round((estimatedPromptTokens / taskContextLimit) * 100)) : null,
        tokensPerSecond: lastReportedSpeed,
        durationMs: Math.max(0, Date.now() - taskStartedAt),
        status: cancelled ? 'cancelled' : 'error',
        error: summary.slice(0, 300),
      });
      taskUsageRecorded = true;
    }
    throw error;
  }
}
