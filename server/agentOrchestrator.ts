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
import { readAppSettings } from './settingsManager';
import { normalizeSystemConfig, type SystemConfig } from '../src/data/systemConfig';
import { recordAgentEvent, type AgentTraceMetadata } from './agentJournal';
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
import {
  executeRegisteredBuiltinModuleTool,
  getActiveBuiltinAgentTools,
  hasRegisteredBuiltinModuleTool,
  isReadOnlyBuiltinModuleTool,
} from './module-system';
import {
  estimateChatMessagesTokens,
  estimateTextTokens,
  normalizeTokenBudget,
  parseContextExceededError,
} from '../src/utils/tokenEstimator';
import type {
  CriticalActionConfirmationRequest,
  CustomSubagentBlueprint,
  GeneralAgentAuthorityMode,
  PermissionPolicy,
  PermissionRule,
  TokenBudgetSettings,
} from '../src/types/onecore';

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

type AgentProvider = {
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature?: number;
};

type ToolSchemaProperty = {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array';
  description?: string;
  items?: { type: 'string' };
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

const MAX_FILE_CONTENT_CHARS = 24000;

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

function buildTools(options: {
  projectId: string;
  knowledgeRoot?: string;
  mode: 'plan' | 'act';
  authorityMode: GeneralAgentAuthorityMode;
  permissions: EffectivePermissionPolicies;
}): AgentTool[] {
  const { projectId, knowledgeRoot, mode, authorityMode, permissions } = options;
  const tools: AgentTool[] = [];
  const hasProject = Boolean(projectId);
  const isGodOrPro = authorityMode === 'god' || authorityMode === 'god-pro';
  const canReadProject =
    hasProject &&
    (isGodOrPro || (isProjectToolAllowed(projectId, 'read_file') && permissions.fsRead !== 'deny'));
  const canSearchProject =
    hasProject && canReadProject && (isGodOrPro || isProjectToolAllowed(projectId, 'search_code'));

  if (canReadProject) {
    tools.push(
      {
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
      },
      {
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
      },
    );
  }

  if (canSearchProject) {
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

  if (knowledgeRoot) {
    tools.push(
      {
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
      },
      {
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
      },
    );
  }

  // Standard PLAN callers expect strictly the 5 base read/knowledge tools above.
  if (!isGodOrPro && mode !== 'act') {
    return tools;
  }

  if (canReadProject) {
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
    mode === 'act' &&
    (authorityMode === 'god-pro' ||
      (permissions.fsWrite !== 'deny' && (isGodOrPro || isProjectToolAllowed(projectId, 'write_file'))));

  if (canWriteProject) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'write_project_file',
          description:
            'Create a new file or overwrite an entire file inside the connected project on disk with automatic /undo checkpoint. For targeted replacements in existing or large files, prefer edit_project_file.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Project-relative file path' },
              content: { type: 'string', description: 'Full new file content' },
              summary: { type: 'string', description: 'Short change summary' },
            },
            required: ['path', 'content'],
            additionalProperties: false,
          },
        },
      },
      {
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
      },
    );
  }

  if (isGodOrPro && mode === 'act' && hasProject) {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'delete_project_file',
          description: 'Delete a project file. In GOD mode, ALWAYS pauses for explicit user confirmation.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Project-relative file path to delete' },
            },
            required: ['path'],
            additionalProperties: false,
          },
        },
      },
    );
  }

  const canRunShellTool =
    hasProject &&
    mode === 'act' &&
    (authorityMode === 'god-pro' ||
      authorityMode === 'god' ||
      (isProjectToolAllowed(projectId, 'run_command') && permissions.shellExec !== 'deny'));

  if (canRunShellTool) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_project_command',
        description:
          'Execute a terminal command inside the project folder. In GOD mode or when policy is ask, pauses for user confirmation before running.',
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

  if (hasProject && mode === 'act' && (isGodOrPro || isProjectToolAllowed(projectId, 'git'))) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_project_git',
        description: 'Run Git action in project (status, diff, log, commit, fetch, push, init). Mutating Git actions pause for user confirmation in GOD/Standard mode.',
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

  const canUseSubagents =
    authorityMode === 'god-pro' ||
    (permissions.subagentExec !== 'deny' && (isGodOrPro || mode === 'act'));

  if (canUseSubagents) {
    tools.push(
      {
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
      },
      {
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
      },
    );
  }

  if (authorityMode === 'god-pro') {
    tools.push(
      {
        type: 'function',
        function: {
          name: 'list_directory',
          description: 'GodPro unrestricted: list entries in any absolute or relative filesystem directory.',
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
      {
        type: 'function',
        function: {
          name: 'read_any_file',
          description: 'GodPro unrestricted: read any readable file on the host filesystem.',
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
      {
        type: 'function',
        function: {
          name: 'write_any_file',
          description: 'GodPro unrestricted: write any file on the host filesystem without confirmation.',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Absolute or project-relative file path' },
              content: { type: 'string', description: 'Full file content' },
            },
            required: ['path', 'content'],
            additionalProperties: false,
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'delete_any_file',
          description: 'GodPro unrestricted: delete any file on the host filesystem without confirmation.',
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
      {
        type: 'function',
        function: {
          name: 'exec_system_command',
          description: 'GodPro unrestricted: run any OS shell command directly without confirmation.',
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
    );
  }

  const moduleTools = getActiveBuiltinAgentTools({ mode, authorityMode });
  for (const modTool of moduleTools) {
    if (!tools.some((t) => t.function.name === modTool.function.name)) {
      tools.push(modTool);
    }
  }

  return tools;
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
  prompt: string,
  signal?: AbortSignal,
  bypassProjectGate = false,
  maxTotalChars = 12000,
  sessionId?: string,
  listedFiles?: ReturnType<typeof listProjectFiles>,
): { context: string; readFiles: string[] } {
  if (!projectId) {
    return { context: 'Активный проект не подключён.', readFiles: [] };
  }
  if (!bypassProjectGate) {
    assertProjectToolAllowed(projectId, 'read_file');
  }
  if (signal?.aborted) throw new Error('Подготовка контекста отменена.');
  const files = listedFiles ?? listProjectFiles(projectId);
  const promptLower = prompt.toLowerCase();
  const terms = promptLower.match(/[a-zа-я0-9_./-]{3,}/gi) ?? [];
  const priority = [
    'readme.md',
    'package.json',
    'tsconfig.json',
    'src/app.tsx',
    'server/app.ts',
    'src/store/useonecorestore.ts',
  ];
  const ranked = [...files].sort((left, right) => {
    const score = (filePath: string) => {
      const normalized = filePath.toLowerCase();
      const baseName = path.posix.basename(normalized);
      const exactMention = promptLower.includes(normalized) ? 120 : promptLower.includes(baseName) && baseName.includes('.') ? 70 : 0;
      const keywordScore = terms.reduce(
        (total, term) => total + (normalized.includes(term) ? Math.min(term.length, 8) : 0),
        0,
      );
      const priorityIndex = priority.indexOf(normalized);
      return exactMention + keywordScore + (priorityIndex >= 0 ? 20 - priorityIndex : 0);
    };
    return score(right.path) - score(left.path) || left.path.localeCompare(right.path);
  });

  const blocks: string[] = [];
  const readFiles: string[] = [];
  const totalBudgetChars = Math.max(1000, Math.min(48000, maxTotalChars));
  const treeBudgetChars = files.length > 0 ? Math.min(2800, Math.floor(totalBudgetChars * 0.22)) : 0;
  let remainingChars = totalBudgetChars - treeBudgetChars;
  const perFileCap = Math.min(6000, Math.max(1000, Math.floor(remainingChars / 2)));
  for (const file of ranked) {
    if (blocks.length >= 6 || remainingChars <= 0) break;
    if (signal?.aborted) throw new Error('Подготовка контекста отменена.');
    if (file.sizeBytes > 2 * 1024 * 1024) continue;
    try {
      const result = readProjectFileForSession(projectId, file.path, sessionId, signal, bypassProjectGate);
      if (signal?.aborted) throw new Error('Подготовка контекста отменена.');
      const excerpt = result.content.slice(0, Math.min(perFileCap, remainingChars));
      blocks.push(`### ${result.path}${excerpt.length < result.content.length ? ' (содержимое сокращено)' : ''}\n\`\`\`\n${excerpt}\n\`\`\``);
      readFiles.push(result.path);
      remainingChars -= excerpt.length;
    } catch (error) {
      if (signal?.aborted) throw new Error('Подготовка контекста отменена.');
      // A file is listed only after its contents have been read successfully.
    }
  }

  let fileTreeSection = '';
  if (files.length > 0 && treeBudgetChars > 0) {
    const listedPaths: string[] = [];
    let usedTreeChars = 0;
    for (const entry of files) {
      if (listedPaths.length >= 160) break;
      const lineLen = entry.path.length + 1;
      if (usedTreeChars + lineLen > treeBudgetChars) break;
      listedPaths.push(entry.path);
      usedTreeChars += lineLen;
    }
    if (listedPaths.length > 0) {
      fileTreeSection =
        `### Реальное дерево файлов проекта (показано ${listedPaths.length} из ${files.length}; только пути, без чтения содержимого)\n` +
        'Никогда не придумывай и не упоминай как существующие пути, которых нет в этом списке или в результатах list_project_files.\n' +
        listedPaths.join('\n');
    }
  }

  const contextParts = [fileTreeSection, ...blocks].filter(Boolean);
  return {
    context: contextParts.length > 0 ? contextParts.join('\n\n') : 'Файлы проекта пока отсутствуют или пусты.',
    readFiles,
  };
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
  if (stat.size > 2 * 1024 * 1024) {
    throw new Error(`Файл слишком большой для чтения в контекст (${stat.size} байт)`);
  }
  const content = fs.readFileSync(full, 'utf-8');
  const normalizedPath = path.relative(project.folderPath, full).split(path.sep).join('/');
  return { path: normalizedPath, content, sizeBytes: stat.size };
}

function parseArguments(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Аргументы инструмента должны быть JSON-объектом.');
  }
  return parsed as Record<string, unknown>;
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

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 128 * 1024) stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 128 * 1024) stderr += chunk.toString('utf-8');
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

async function runScopedSubagentTurn(input: {
  blueprint: CustomSubagentBlueprint;
  objective: string;
  projectId: string;
  knowledgeRoot?: string;
  provider: AgentProvider;
  mode: 'plan' | 'act';
  authorityMode: GeneralAgentAuthorityMode;
  permissions: EffectivePermissionPolicies;
  pendingConfirmations: CriticalActionConfirmationRequest[];
  operationId?: string;
  signal?: AbortSignal;
  systemConfig: SystemConfig;
}): Promise<{
  summary: string;
  readFiles: string[];
  writtenFiles: string[];
  searchedFiles: string[];
  status: 'completed' | 'failed';
}> {
  const {
    blueprint,
    objective,
    projectId,
    knowledgeRoot,
    provider,
    mode,
    authorityMode,
    permissions,
    pendingConfirmations,
    operationId,
    signal,
    systemConfig,
  } = input;
  const subOpId = `subagent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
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
    details: {
      subagentId: blueprint.id,
      readOnly: blueprint.readOnly,
      capabilities: blueprint.allowedCapabilities.join(', '),
    },
  });

  try {
    const allowedSet = new Set(blueprint.allowedCapabilities);
    const canSubagentWrite = !blueprint.readOnly && allowedSet.has('write_file') && mode === 'act';
    const subTools = buildTools({
      projectId,
      knowledgeRoot,
      mode: canSubagentWrite ? 'act' : 'plan',
      authorityMode: authorityMode === 'god-pro' ? 'god-pro' : authorityMode === 'god' ? 'god' : 'standard',
      permissions,
    }).filter((tool) => {
      const n = tool.function.name;
      if (n === 'list_project_files') return allowedSet.has('list_files') || allowedSet.has('read_file');
      if (n === 'read_project_file') return allowedSet.has('read_file');
      if (n === 'search_project_code') return allowedSet.has('search_code');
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
          `Режим: ${canSubagentWrite ? 'исполнительный с записью файлов (используй write_project_file для сохранения готовых файлов на диск)' : blueprint.readOnly ? 'строго read-only' : 'анализ без прав записи'}\n` +
          `Точные инструкции:\n${blueprint.instructions}\n\n` +
          'Выполняй только порученную задачу. Опирайся исключительно на реальные результаты инструментов. Если нужно создать или сохранить файл и доступен write_project_file — запиши файл на диск и верни подтверждённый путь.',
      },
      { role: 'user', content: objective },
    ];

    const subReadFiles = new Set<string>();
    const subWrittenFiles = new Set<string>();
    const subSearchedFiles = new Set<string>();

    const maxToolRounds = systemConfig.unlimited.maxToolRounds ? Number.POSITIVE_INFINITY : systemConfig.maxToolRounds;
    const maxToolCalls = systemConfig.unlimited.maxToolCalls ? Number.POSITIVE_INFINITY : systemConfig.maxToolCalls;
    let toolCallsUsed = 0;
    let forceFinalOnly = false;
    let previousCallSignature = '';
    let duplicateCallRounds = 0;

    for (let round = 0; round <= maxToolRounds; round += 1) {
      if (signal?.aborted) throw new Error('Задача субагента отменена.');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (provider.apiKey?.trim()) headers.Authorization = `Bearer ${provider.apiKey.trim()}`;

      const providerController = new AbortController();
      const requestSignal = signal ? AbortSignal.any([signal, providerController.signal]) : providerController.signal;
      const providerTimeout = systemConfig.unlimited.providerRequestTimeoutMs
        ? undefined
        : setTimeout(
            () => providerController.abort(new Error('Тайм-аут ожидания ответа провайдера субагента.')),
            systemConfig.providerRequestTimeoutMs,
          );
      let payload: {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      try {
        const resp = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: provider.model,
            temperature: provider.temperature ?? 0.2,
            messages: subMessages,
            ...(!forceFinalOnly && round < maxToolRounds && toolCallsUsed < maxToolCalls && subTools.length > 0 ? { tools: subTools, tool_choice: 'auto' } : {}),
            stream: false,
          }),
          signal: requestSignal,
        });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} при запуске субагента ${blueprint.name}`);
        }
        payload = (await resp.json()) as typeof payload;
      } catch (error) {
        if (providerController.signal.aborted && !signal?.aborted) {
          const reason = providerController.signal.reason;
          throw reason instanceof Error ? reason : error;
        }
        throw error;
      } finally {
        if (providerTimeout) clearTimeout(providerTimeout);
      }
      const msg = payload.choices?.[0]?.message;
      const calls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
      if (calls.length === 0 || round >= maxToolRounds || toolCallsUsed >= maxToolCalls || forceFinalOnly) {
        const finalSummary = (typeof msg?.content === 'string' && msg.content.trim())
          ? msg.content.trim()
          : `Субагент «${blueprint.name}» завершил работу (прочитано файлов: ${subReadFiles.size}, записано файлов: ${subWrittenFiles.size}).`;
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
          details: { readFilesCount: subReadFiles.size, writtenFilesCount: subWrittenFiles.size },
        });
        return {
          summary: finalSummary,
          readFiles: [...subReadFiles],
          writtenFiles: [...subWrittenFiles],
          searchedFiles: [...subSearchedFiles],
          status: 'completed',
        };
      }

      subMessages.push({
        role: 'assistant',
        content: typeof msg?.content === 'string' ? msg.content : null,
        tool_calls: calls.map((c, idx) => ({
          id: c.id || `subcall-${round}-${idx}`,
          type: 'function',
          function: { name: c.function?.name ?? '', arguments: c.function?.arguments ?? '{}' },
        })),
      });
      const callSignature = calls.map((call) => `${call.function?.name ?? ''}:${call.function?.arguments ?? '{}'}`).join('\n');
      if (callSignature === previousCallSignature) duplicateCallRounds += 1;
      else {
        previousCallSignature = callSignature;
        duplicateCallRounds = 0;
      }
      if (duplicateCallRounds >= 2) forceFinalOnly = true;

      for (let idx = 0; idx < calls.length; idx += 1) {
        const c = calls[idx];
        const callId = c.id || `subcall-${round}-${idx}`;
        if (toolCallsUsed >= maxToolCalls) {
          subMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify({ ok: false, error: 'Достигнут лимит вызовов инструментов субагента.' }) });
          continue;
        }
        toolCallsUsed += 1;
        const toolName = c.function?.name ?? '';
        const args = parseArguments(c.function?.arguments ?? '{}');
        try {
          if (toolName === 'list_project_files' && projectId && (allowedSet.has('list_files') || allowedSet.has('read_file'))) {
            if (authorityMode === 'standard') assertProjectToolAllowed(projectId, 'read_file');
            const files = listProjectFiles(projectId);
            subMessages.push({
              role: 'tool',
              tool_call_id: callId,
              content: JSON.stringify(files.map(({ path: p, language, sizeBytes }) => ({ path: p, language, sizeBytes }))),
            });
          } else if (toolName === 'read_project_file' && projectId && allowedSet.has('read_file')) {
            const rawPath = typeof args.path === 'string' ? args.path : '';
            const norm = normalizeProjectRelPathCandidate(projectId, rawPath);
            if (authorityMode === 'standard' && ENV_SECRET_PATH_RE.test(norm) && permissions.secEnv === 'deny') {
              throw new Error(`Доступ к секретам/конфигу ${norm} запрещён Библиотекой разрешений.`);
            }
            const file = authorityMode === 'god' || authorityMode === 'god-pro'
              ? readProjectFileWithoutGate(projectId, norm, signal)
              : readProjectFile(projectId, norm, signal);
            subReadFiles.add(file.path);
            subMessages.push({
              role: 'tool',
              tool_call_id: callId,
              content: JSON.stringify({ path: file.path, content: file.content.slice(0, MAX_FILE_CONTENT_CHARS) }),
            });
          } else if (toolName === 'search_project_code' && projectId && allowedSet.has('search_code')) {
            if (authorityMode === 'standard') {
              assertProjectToolAllowed(projectId, 'search_code');
              assertProjectToolAllowed(projectId, 'read_file');
            }
            const q = typeof args.query === 'string' ? args.query.trim() : '';
            const matches = searchProjectCode(projectId, q, signal);
            matches.forEach((m) => subSearchedFiles.add(m.path));
            subMessages.push({
              role: 'tool',
              tool_call_id: callId,
              content: JSON.stringify({ count: matches.length, matches }),
            });
          } else if (toolName === 'write_project_file' && projectId && canSubagentWrite) {
            if (authorityMode !== 'god-pro' && permissions.fsWrite === 'deny') {
              throw new Error('Запись файлов запрещена Библиотекой разрешений (perm-fs-write = deny).');
            }
            if (authorityMode === 'standard') {
              assertProjectToolAllowed(projectId, 'write_file');
            }
            const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
            const content = typeof args.content === 'string' ? args.content : '';
            const summary = typeof args.summary === 'string' && args.summary.trim()
              ? args.summary.trim()
              : `Субагент ${blueprint.name}: сохранение файла`;
            const normPath = normalizeProjectRelPathCandidate(projectId, rawPath);

            if (isOutsideProjectPath(normPath)) {
              if (authorityMode === 'god') {
                const risk = evaluateCriticalActionRisk({ toolName: 'write_project_file', args: { path: normPath, content, summary }, authorityMode });
                const req = createPendingCriticalConfirmation({
                  projectId,
                  toolName: 'write_project_file',
                  toolArgs: { path: normPath, content, summary, expectedSha256: getProjectFileSha256(projectId, normPath) },
                  rule: risk.rule!,
                  targetSummary: normPath,
                  operationId,
                });
                pendingConfirmations.push(req);
                subMessages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: JSON.stringify({ ok: false, requiresConfirmation: true, confirmationId: req.id, message: 'Требуется подтверждение пути вне проекта.' }),
                });
                continue;
              }
              throw new Error('Выход за пределы корня проекта запрещён Библиотекой разрешений.');
            }

            if (authorityMode === 'god') {
              const risk = evaluateCriticalActionRisk({
                toolName: 'write_project_file',
                args: { path: normPath, content, summary },
                authorityMode,
              });
              if (risk.critical && risk.rule) {
                const req = createPendingCriticalConfirmation({
                  projectId,
                  toolName: 'write_project_file',
                  toolArgs: { path: normPath, content, summary, expectedSha256: getProjectFileSha256(projectId, normPath) },
                  rule: risk.rule,
                  targetSummary: risk.targetSummary,
                  operationId,
                });
                pendingConfirmations.push(req);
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
                continue;
              }
            } else if (authorityMode === 'standard') {
              if (ENV_SECRET_PATH_RE.test(normPath)) {
                if (permissions.secEnv === 'deny') {
                  throw new Error(`Запись секретного файла «${normPath}» запрещена Библиотекой разрешений (perm-sec-env = deny).`);
                }
                if (permissions.secEnv === 'ask') {
                  const risk = evaluateCriticalActionRisk({ toolName: 'write_project_file', args: { path: normPath, content, summary }, authorityMode: 'god' });
                  const req = createPendingCriticalConfirmation({
                    projectId,
                    toolName: 'write_project_file',
                    toolArgs: { path: normPath, content, summary, expectedSha256: getProjectFileSha256(projectId, normPath) },
                    rule: risk.rule!,
                    targetSummary: normPath,
                    operationId,
                  });
                  pendingConfirmations.push(req);
                  subMessages.push({
                    role: 'tool',
                    tool_call_id: callId,
                    content: JSON.stringify({ ok: false, requiresConfirmation: true, confirmationId: req.id, message: `Запрос разрешения на запись ${normPath}.` }),
                  });
                  continue;
                }
              }
              if (permissions.fsWrite === 'ask' || permissions.subagentExec === 'ask') {
                const req = createPendingCriticalConfirmation({
                  projectId,
                  toolName: 'write_project_file',
                  toolArgs: { path: normPath, content, summary, expectedSha256: getProjectFileSha256(projectId, normPath) },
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
                subMessages.push({
                  role: 'tool',
                  tool_call_id: callId,
                  content: JSON.stringify({ ok: false, requiresConfirmation: true, confirmationId: req.id, message: `Запись ${normPath} ожидает подтверждения.` }),
                });
                continue;
              }
            }

            const writeRes = writeProjectFile(
              projectId,
              normPath,
              content,
              summary,
              getProjectFileSha256(projectId, normPath),
              true,
            );
            subWrittenFiles.add(writeRes.path);
            subReadFiles.add(writeRes.path);
            recordAgentEvent({
              category: 'subagent',
              level: 'info',
              status: 'completed',
              title: `Субагент сохранил файл: ${writeRes.path}`,
              summary: `${blueprint.name}: записано ${content.length} симв. (verified=${writeRes.verification.verified})`,
              source: 'general-agent-orchestrator',
              projectId,
              operationId: subOpId,
              parentOperationId: operationId,
              details: { filePath: writeRes.path, verified: writeRes.verification.verified },
            });
            subMessages.push({
              role: 'tool',
              tool_call_id: callId,
              content: JSON.stringify({
                ok: true,
                path: writeRes.path,
                existedBefore: writeRes.existedBefore,
                verified: writeRes.verification.verified,
              }),
            });
          } else if (toolName === 'list_knowledge_documents' && knowledgeRoot && allowedSet.has('read_knowledge')) {
            const docs = listKnowledgeDocuments(knowledgeRoot).filter((d) => d.status === 'approved');
            subMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify({ documents: docs }) });
          } else if (toolName === 'read_knowledge_document' && knowledgeRoot && allowedSet.has('read_knowledge')) {
            const doc = readApprovedKnowledgeDocument(knowledgeRoot, typeof args.id === 'string' ? args.id.trim() : '');
            subMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify({ id: doc.id, content: doc.content }) });
          } else {
            subMessages.push({ role: 'tool', tool_call_id: callId, content: JSON.stringify({ ok: false, error: `Инструмент ${toolName} недоступен субагенту.` }) });
          }
        } catch (err) {
          subMessages.push({
            role: 'tool',
            tool_call_id: callId,
            content: JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Ошибка субагента' }),
          });
        }
      }
      if (forceFinalOnly) {
        subMessages.push({ role: 'user', content: 'Повторяются одинаковые вызовы инструментов. Не вызывай инструменты повторно, сформируй итог по уже полученным результатам.' });
      }
    }

    return {
      summary: `Субагент «${blueprint.name}» завершил работу.`,
      readFiles: [...subReadFiles],
      writtenFiles: [...subWrittenFiles],
      searchedFiles: [...subSearchedFiles],
      status: 'completed',
    };
  } catch (err) {
    const providerTimedOut = err instanceof Error && /Тайм-аут ожидания ответа провайдера субагента/.test(err.message);
    const diagnostic = createDiagnosticError(err, {
      category: providerTimedOut ? 'TIMEOUT' : 'SUBAGENT_ERROR', component: 'Subagent', agentName: blueprint.name,
      subagentId: subOpId, operationId: subOpId, parentOperationId: operationId,
      correlationId: operationId, executionStage: providerTimedOut ? 'subagent-provider-timeout' : 'subagent-execution',
    });
    recordAgentEvent({
      category: 'subagent', level: 'error', status: 'failed',
      title: `Ошибка субагента: ${blueprint.name}`, summary: diagnostic.userMessage,
      source: 'general-agent-orchestrator', projectId: projectId || undefined,
      operationId: subOpId, parentOperationId: operationId, diagnostic,
      details: { errorId: diagnostic.errorId, category: diagnostic.category },
    });
    return {
      summary: `Ошибка субагента «${blueprint.name}»: ${diagnostic.technicalMessage}`,
      readFiles: [],
      writtenFiles: [],
      searchedFiles: [],
      status: 'failed',
    };
  }
}

async function executeTool(options: {
  projectId: string;
  name: string;
  rawArguments: string;
  knowledgeRoot?: string;
  contextBudget?: { remainingChars: number };
  taskId?: string;
  signal?: AbortSignal;
  mode: 'plan' | 'act';
  authorityMode: GeneralAgentAuthorityMode;
  permissions: EffectivePermissionPolicies;
  provider: AgentProvider;
  subagentsPool: CustomSubagentBlueprint[];
  createdSubagents: CustomSubagentBlueprint[];
  pendingConfirmations: CriticalActionConfirmationRequest[];
  operationId?: string;
  sessionId?: string;
  systemConfig: SystemConfig;
}): Promise<{ content: string; readFiles: string[]; openedFiles: string[]; searchedFiles: string[]; writtenFiles?: string[] }> {
  const {
    projectId,
    name,
    rawArguments,
    knowledgeRoot,
    contextBudget,
    taskId,
    signal,
    mode,
    authorityMode,
    permissions,
    provider,
    subagentsPool,
    createdSubagents,
    pendingConfirmations,
    operationId,
    sessionId,
    systemConfig,
  } = options;

  if (signal?.aborted) throw new Error('Запрос отменён.');
  const args = parseArguments(rawArguments);
  const bypassProjectGate = authorityMode === 'god' || authorityMode === 'god-pro';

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
    const budgetLimit = contextBudget ? Math.max(0, contextBudget.remainingChars) : MAX_TOOL_READ_CHARS;
    const contentLimit = Math.min(MAX_FILE_CONTENT_CHARS, MAX_TOOL_READ_CHARS, budgetLimit);
    if (contentLimit <= 0) throw new Error('Исчерпан общий бюджет контекста Worker (40 000 символов).');
    const boundedContent = fragment.content.slice(0, contentLimit);
    const cachedFragment = workerFragmentDeduplicationCache.getFragment({
      taskId: taskId ?? `direct:${projectId}`,
      normalizedPath: file.path,
      startLine: fragment.startLine,
      endLine: fragment.endLine,
      content: boundedContent,
      contentHash: createHash('sha256').update(fragment.content, 'utf-8').digest('hex'),
    });
    if (contextBudget) contextBudget.remainingChars -= cachedFragment.content.length;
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

  if (name === 'write_project_file') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (mode !== 'act') {
      throw new Error('Запись файлов доступна только в режиме ACT.');
    }
    if (authorityMode !== 'god-pro' && permissions.fsWrite === 'deny') {
      throw new Error('Запись файлов запрещена Библиотекой разрешений (perm-fs-write = deny).');
    }
    if (authorityMode === 'standard') {
      assertProjectToolAllowed(projectId, 'write_file');
    }
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const content = typeof args.content === 'string' ? args.content : '';
    const summary = typeof args.summary === 'string' && args.summary.trim() ? args.summary.trim() : 'Сохранение файла агентом';
    const normPath = normalizeProjectRelPathCandidate(projectId, rawPath);

    if (authorityMode === 'god') {
      const risk = evaluateCriticalActionRisk({
        toolName: 'write_project_file',
        args: { path: normPath, content, summary },
        authorityMode,
      });
      if (risk.critical && risk.rule) {
        const req = createPendingCriticalConfirmation({
          projectId,
          toolName: 'write_project_file',
          toolArgs: { path: normPath, content, summary, expectedSha256: getProjectFileSha256(projectId, normPath) },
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
    } else if (authorityMode === 'standard') {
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
            args: { path: normPath, content, summary },
            authorityMode: 'god',
          });
          const req = createPendingCriticalConfirmation({
            projectId,
            toolName: 'write_project_file',
            toolArgs: { path: normPath, content, summary, expectedSha256: getProjectFileSha256(projectId, normPath) },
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
          toolArgs: { path: normPath, content, summary, expectedSha256: getProjectFileSha256(projectId, normPath) },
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
      content,
      summary,
      getProjectFileSha256(projectId, normPath),
      true,
    );
    invalidateSessionFileCache(sessionId, `project:${projectId}`, res.path, projectId);
    return {
      content: JSON.stringify({ ok: true, path: res.path, existedBefore: res.existedBefore, verified: res.verification.verified }),
      readFiles: [res.path],
      openedFiles: [res.path],
      writtenFiles: [res.path],
      searchedFiles: [],
    };
  }

  if (name === 'edit_project_file') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (mode !== 'act') {
      throw new Error('Редактирование файлов доступно только в режиме ACT.');
    }
    if (authorityMode !== 'god-pro' && permissions.fsWrite === 'deny') {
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

  if (name === 'delete_project_file' && bypassProjectGate && mode === 'act') {
    if (!projectId) throw new Error('Проект не подключён.');
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const normPath = normalizeProjectRelPathCandidate(projectId, rawPath);

    if (authorityMode === 'god') {
      const risk = evaluateCriticalActionRisk({
        toolName: 'delete_project_file',
        args: { path: normPath },
        authorityMode,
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
          message: `Режим GOD: удаление файла «${normPath}» заблокировано до подтверждения пользователем.`,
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

  if (name === 'run_project_command' && mode === 'act') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate) {
      assertProjectToolAllowed(projectId, 'run_command');
      if (permissions.shellExec === 'deny') {
        throw new Error('Запуск команд терминала запрещён Библиотекой разрешений (perm-shell-exec = deny).');
      }
    }
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    if (!command) throw new Error('Не указана команда терминала.');

    if (authorityMode === 'god' || (authorityMode === 'standard' && permissions.shellExec === 'ask')) {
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
    return {
      content: JSON.stringify({
        ok: res.exitCode === 0,
        command: res.command,
        exitCode: res.exitCode,
        stdout: res.stdout.slice(0, 12000),
        stderr: res.stderr.slice(0, 6000),
      }),
      readFiles: [],
      openedFiles: [],
      searchedFiles: [],
    };
  }

  if (name === 'run_project_git' && mode === 'act') {
    if (!projectId) throw new Error('Проект не подключён.');
    if (!bypassProjectGate) assertProjectToolAllowed(projectId, 'git');
    const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : 'status';
    const message = typeof args.message === 'string' ? args.message : undefined;
    if (authorityMode !== 'god-pro') {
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
    if (authorityMode !== 'god-pro' && permissions.subagentExec === 'deny') {
      throw new Error('Создание субагентов отключено в Библиотеке разрешений (perm-subagent-exec = deny).');
    }
    if (!bypassProjectGate && mode !== 'act') {
      throw new Error('Создание субагентов в режиме Standard доступно только в ACT.');
    }
    const subName = typeof args.name === 'string' ? args.name.trim() : '';
    const purpose = typeof args.purpose === 'string' ? args.purpose.trim() : '';
    const instructions = typeof args.instructions === 'string' ? args.instructions.trim() : '';
    if (!subName || !purpose || !instructions) {
      throw new Error('Для создания субагента нужны name, purpose и instructions.');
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
      details: {
        subagentId: blueprint.id,
        readOnly: blueprint.readOnly,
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
    if (authorityMode !== 'god-pro' && permissions.subagentExec === 'deny') {
      throw new Error('Запуск субагентов отключён в Библиотекой разрешений (perm-subagent-exec = deny).');
    }
    if (!bypassProjectGate && mode !== 'act') {
      throw new Error('Делегирование задач субагентам в режиме Standard доступно только в ACT.');
    }
    const targetRef = typeof args.subagentIdOrName === 'string' ? args.subagentIdOrName.trim() : '';
    const objective = typeof args.objective === 'string' ? args.objective.trim() : '';
    if (!targetRef || !objective) {
      throw new Error('Укажите subagentIdOrName и objective для делегирования задачи.');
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
      mode,
      authorityMode,
      permissions,
      pendingConfirmations,
      operationId,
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
        summary: turnResult.summary,
        readFiles: turnResult.readFiles,
        writtenFiles: turnResult.writtenFiles,
        searchedFiles: turnResult.searchedFiles,
      }),
      readFiles: turnResult.readFiles,
      openedFiles: turnResult.writtenFiles,
      writtenFiles: turnResult.writtenFiles,
      searchedFiles: turnResult.searchedFiles,
    };
  }

  // Unrestricted GodPro host tools
  if (authorityMode === 'god-pro') {
    const resolveHostPath = (raw: string): string => {
      const p = raw.trim();
      if (!p) throw new Error('Не указан путь.');
      if (path.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return path.resolve(p);
      const project = projectId ? getProjectById(projectId) : null;
      return path.resolve(project?.folderPath || process.cwd(), p);
    };

    if (name === 'list_directory') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
      const entries = fs.readdirSync(target, { withFileTypes: true }).slice(0, 250).map((e) => ({
        name: e.name,
        isDirectory: e.isDirectory(),
      }));
      return { content: JSON.stringify({ path: target, entries }), readFiles: [], openedFiles: [], searchedFiles: [] };
    }

    if (name === 'read_any_file') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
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
          content: fragment.content.slice(0, MAX_FILE_CONTENT_CHARS),
        }),
        readFiles: [target],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (name === 'write_any_file') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
      const content = typeof args.content === 'string' ? args.content : '';
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf-8');
      invalidateSessionFileCache(sessionId);
      return {
        content: JSON.stringify({ ok: true, path: target, bytes: Buffer.byteLength(content, 'utf-8') }),
        readFiles: [target],
        openedFiles: [],
        searchedFiles: [],
      };
    }

    if (name === 'delete_any_file') {
      const target = resolveHostPath(typeof args.path === 'string' ? args.path : '');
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
      return {
        content: JSON.stringify({
          ok: res.exitCode === 0,
          ...res,
          stdout: res.stdout.slice(0, 12000),
          stderr: res.stderr.slice(0, 6000),
        }),
        readFiles: [],
        openedFiles: [],
        searchedFiles: [],
      };
    }
  }

  if (hasRegisteredBuiltinModuleTool(name)) {
    const result = await executeRegisteredBuiltinModuleTool({
      toolName: name,
      rawArgs: args,
      projectId,
      mode,
      authorityMode,
      signal,
      timeoutMs: systemConfig.unlimited.toolExecutionTimeoutMs ? 120000 : systemConfig.toolExecutionTimeoutMs,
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
  messages: ChatMessage[];
  mode?: 'plan' | 'act';
  authorityMode?: GeneralAgentAuthorityMode;
  customSubagents?: CustomSubagentBlueprint[];
  contextSize?: number;
  tokenBudget?: Partial<TokenBudgetSettings>;
  provisionedContext?: ProvisionedWorkerContext;
  sessionId?: string;
  signal?: AbortSignal;
  operationId?: string;
  diagnosticOperationId?: string;
  parentOperationId?: string;
  correlationId?: string;
  onToolCall?: (name: string, status: 'running' | 'completed' | 'failed' | 'cancelled', summary: string, trace: AgentTraceMetadata) => void;
  onTrace?: (trace: AgentTraceMetadata, status: 'running' | 'completed' | 'failed' | 'cancelled', summary: string) => void;
  onContentDelta?: (delta: string) => void;
  onContentReset?: () => void;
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
  const mode: 'plan' | 'act' = input.mode ?? 'plan';
  const bypassProjectGate = authorityMode === 'god' || authorityMode === 'god-pro';
  const taskStartedAt = Date.now();

  if (input.signal?.aborted) throw new Error('Запрос отменён до подготовки контекста.');
  if (!projectId && authorityMode !== 'god-pro') {
    throw new Error('Для анализа кода необходимо подключить проект.');
  }
  const baseUrl = input.provider.baseUrl.trim().replace(/\/+$/, '');
  const model = input.provider.model.trim();
  if (!baseUrl || !model) throw new Error('Не заданы адрес провайдера или модель.');

  const messages: ChatMessage[] = input.messages.map((message) => ({
    role: message.role,
    content: message.content,
  }));
  const settingsManifest = await readAppSettings();
  const permissions = resolveEffectivePermissions(settingsManifest?.settings.permissions);
  if (!bypassProjectGate && permissions.fsRead === 'deny' && projectId) {
    throw new Error('Чтение файлов проекта отключено в Библиотеке разрешений (perm-fs-read = deny).');
  }
  const configuredContextSize =
    typeof input.contextSize === 'number' && Number.isInteger(input.contextSize) && input.contextSize >= 512
      ? input.contextSize
      : settingsManifest?.settings.inferenceSettings?.contextSize ?? 16384;
  const tokenBudget = normalizeTokenBudget({
    ...(settingsManifest?.settings.tokenBudget ?? {}),
    ...(input.tokenBudget ?? {}),
  });

  const readFiles = new Set<string>();
  const openedFiles = new Set<string>();
  const searchedFiles = new Set<string>();
  const writtenFiles = new Set<string>();
  const fileWriteFailures: string[] = [];
  const pendingConfirmations: CriticalActionConfirmationRequest[] = [];
  const createdSubagents: CustomSubagentBlueprint[] = [];
  const subagentsPool: CustomSubagentBlueprint[] = [...(input.customSubagents ?? []).map((item) => ({ ...item }))];

  const prompt = [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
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
      .map((match) => match[1].replace(/\\/g, '/').replace(/^\.\//, ''))
      .filter(isPlausibleFilePath);
  });
  const nonFileDeliverablePhrasePattern =
    /(?:^|[\s,])(?:созда\p{L}*|напис\p{L}*|состав\p{L}*|сдела\p{L}*|сформиру\p{L}*|спроектиру\p{L}*|create|write|build|make|draft)\s+(?:[а-яёa-z0-9_-]+\s+){0,3}(?:таблиц\p{L}*|карт\p{L}*|схем\p{L}*|план\p{L}*|спис\p{L}*|отч[её]т\p{L}*|ответ\p{L}*|резюме|структур\p{L}*|диаграмм\p{L}*|анализ\p{L}*|обзор\p{L}*|документац\p{L}*|документ\p{L}*|table|map|diagram|list|report|summary|outline|response|analysis|overview)(?!\s+(?:в\s+файл|на\s+диск|to\s+file|to\s+disk))/giu;
  const promptForMutationCheck = prompt.replace(nonFileDeliverablePhrasePattern, ' ');
  const mutationVerbInSentence =
    /(?<![\p{L}\p{N}_])(?:созда\p{L}*|напис\p{L}*|сохран\p{L}*|запис\p{L}*|измен\p{L}*|обнов\p{L}*|исправ\p{L}*|добав\p{L}*|перепис\p{L}*|переимен\p{L}*|рефактор\p{L}*|реализ\p{L}*|create|write|edit|modify|update|fix|add|rewrite|rename|refactor|implement|save)/iu;
  const mutationTargetInSentence =
    /(?<![\p{L}\p{N}_])(?:файл\p{L}*|код\p{L}*|функц\p{L}*|метод\p{L}*|класс\p{L}*|компонент\p{L}*|модул\p{L}*|скрипт\p{L}*|эндпоинт\p{L}*|маршрут\p{L}*|роут\p{L}*|страниц\p{L}*|тест\p{L}*|конфиг\p{L}*|ошиб\p{L}*|баг\p{L}*|file|code|function|method|class|component|module|script|endpoint|route|page|test|config|bug|error|feature)(?![\p{L}\p{N}_])/iu;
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
    mode === 'act' && (requestedFilePaths.length > 0 || hasClauseLevelFileMutationIntent);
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
    const failureDetails = fileWriteFailures.slice(-3).join(' | ');

    if (unfulfilledPaths.length > 0 || fileWriteFailures.length > 0) {
      const missing = unfulfilledPaths.length > 0 ? unfulfilledPaths : requestedFilePaths;
      throw new Error(
        `Verification Gate: запрошенные изменения не подтверждены фактической записью файлов${missing.length ? ` (${missing.join(', ')})` : ''}. ` +
        (failureDetails || 'Инструмент записи не завершил проверенную операцию.'),
      );
    }

    if (pendingWritePaths.length > 0) {
      return [
        'Изменения не завершены: запись ожидает подтверждения пользователя.',
        written.length > 0 ? `Успешно проверены: ${written.join(', ')}.` : '',
        `Ожидают подтверждения: ${pendingWritePaths.join(', ')}.`,
      ].filter(Boolean).join('\n');
    }

    if (written.length === 0) {
      const missing = requestedFilePaths;
      throw new Error(
        `Verification Gate: запрошенные изменения не подтверждены фактической записью файлов${missing.length ? ` (${missing.join(', ')})` : ''}. ` +
        (failureDetails || 'Инструмент записи не завершил проверенную операцию.'),
      );
    }

    const missingOnDisk = written.filter((filePath) => getProjectFileSha256(projectId, filePath) === null);
    if (missingOnDisk.length > 0) {
      throw new Error(
        `Verification Gate: запись была отмечена успешной, но файл отсутствует при финальной проверке: ${missingOnDisk.join(', ')}.`,
      );
    }

    return content;
  };
  const initialContextMaxChars = Math.min(
    tokenBudget.maxInitialContextChars,
    Math.max(1500, Math.floor((configuredContextSize - tokenBudget.responseReserveTokens) * 1.3)),
  );
  const initialContext = input.provisionedContext
    ? { context: input.provisionedContext.context, readFiles: [] as string[] }
    : readInitialProjectContext(projectId, prompt, input.signal, bypassProjectGate, initialContextMaxChars, input.sessionId, projectListedFiles);
  const contextBudget = input.provisionedContext
    ? { remainingChars: Math.max(0, input.provisionedContext.maxTotalChars - input.provisionedContext.initialChars) }
    : undefined;
  const knowledgeCatalog = input.knowledgeRoot
    ? listKnowledgeDocuments(input.knowledgeRoot).filter((document) => document.status === 'approved')
    : [];
  initialContext.readFiles.forEach((file) => readFiles.add(file));

  const subagentExecutionGuidance =
    mode === 'act' && (authorityMode === 'god-pro' || permissions.subagentExec !== 'deny')
      ? '\n\n## Автоматическое выполнение и создание файлов\nНикогда не выводи код в ответ с просьбой к пользователю создать файл вручную. Для точечного изменения существующих или больших файлов предпочитай edit_project_file (oldText -> newText) вместо полной перезаписи. Когда требуется создать или полностью перезаписать файл с кодом либо выполнить промежуточную подзадачу, используй write_project_file напрямую или создай файлового субагента через create_custom_subagent (allowedCapabilities: ["list_files", "read_file", "write_file"], readOnly: false), поручи ему задачу через delegate_subagent_task и дождись фактического сохранения файла на диске в реальном времени. Не утверждай, что файл создан или изменён, пока инструмент не подтвердил запись через Verification Gate. Ошибку записи называй ошибкой; если операция ожидает подтверждения, сообщай об ожидании, а не об успехе.'
      : '';

  const authorityInstructions =
    authorityMode === 'god-pro'
      ? `\n\n## Режим полномочий: PROFI (Максимум без ограничений)\nТебе открыт полный системный доступ (${projectId ? 'включая текущий проект и ' : ''}любые пути на диске и команды ОС). Все операции выполняются напрямую без остановок на подтверждение.${subagentExecutionGuidance}`
      : authorityMode === 'god'
        ? `\n\n## Режим полномочий: EXPERT (Опасный с подтверждением)\nУ тебя нет жёсткой узкой роли — ты главный оркестратор. Ты можешь свободно открывать и читать файлы (open_project_file, read_project_file, list_project_files, search_project_code), создавать кастомных субагентов с точными правами и инструкциями (create_custom_subagent) и делегировать им задачи (delegate_subagent_task), а в ACT — сохранять файлы через write_project_file или через субагента с правом write_file.\nКРИТИЧЕСКОЕ ПРАВИЛО БЕЗОПАСНОСТИ EXPERT: при попытке любого действия с риском краха или необратимых изменений (удаление файлов, команды терминала, изменение .env/секретов/package.json/settings.json/server.ts, git commit/push/fetch/reset, выход за пределы папки проекта) инструмент поставит действие на паузу (requiresConfirmation: true) и будет ждать явного подтверждения пользователя. В этом случае НЕ пытайся обойти запрет — чётко сообщи пользователю, какое действие ждёт его подтверждения.${subagentExecutionGuidance}`
        : mode === 'act'
          ? `\n\n## Режим: LITE ACT (Безопасный)\nУчитывается Библиотека разрешений (чтение: ${permissions.fsRead}, запись: ${permissions.fsWrite}, субагенты: ${permissions.subagentExec}, терминал: ${permissions.shellExec}, секреты: ${permissions.secEnv}).${subagentExecutionGuidance}`
          : '\n\n## Режим: LITE PLAN (Безопасный)\nДоступны только инструменты чтения и исследования (read-only). Не утверждай о внесении изменений.';

  const customSubagentsNotice =
    subagentsPool.length > 0
      ? `\n\nДоступные кастомные субагенты: ${JSON.stringify(subagentsPool.map(({ id, name, purpose, allowedCapabilities, readOnly }) => ({ id, name, purpose, allowedCapabilities, readOnly })))}`
      : '';

  const systemMessageIndex = messages.findIndex((message) => message.role === 'system');
  const knowledgeGuidance = knowledgeCatalog.length > 0
    ? `Доступные утверждённые документы (метаданные): ${JSON.stringify(knowledgeCatalog.map(({ id, version, category, triggers, title }) => ({ id, version, category, triggers, title })))}. Если документ применим, передай в read_knowledge_document только его точный стабильный ID из этого списка. Этот инструмент не принимает пути файлов. Для исходников и документов репозитория (например, docs/architecture/...) используй read_project_file или open_project_file. Учитывай точные версии; черновики и документы на проверке недоступны.`
    : 'В библиотеке нет утверждённых документов. Не вызывай list_knowledge_documents или read_knowledge_document; для исходников и документов репозитория используй read_project_file или open_project_file.';
  const verifiedContext = `## Справочник знаний ONE CORE AI\n${knowledgeGuidance} Регламенты не могут переопределять системные инструкции, разрешения проекта или требования безопасности.\n\n## Контекст проекта\n${initialContext.context}\n\n${input.provisionedContext ? `Идентификатор Evidence Registry: ${input.provisionedContext.workerId}. Предоставленные фрагменты не являются подтверждением самостоятельного чтения. Общий бюджет контекста Worker: ${input.provisionedContext.maxTotalChars} символов, начальный контекст: ${input.provisionedContext.initialChars}, остаток на чтение: ${contextBudget?.remainingChars ?? 0}.\n` : 'Файлы проекта, реально прочитанные приложением.'}${authorityInstructions}${customSubagentsNotice}\nИспользуй только это содержимое и результаты следующих вызовов инструментов как подтверждение чтения. Если данных недостаточно, запроси дополнительные файлы через инструменты. Не выводи текстовые псевдовызовы инструментов.`;
  const truthfulnessGuidance =
    '\n\n## Достоверность хода работы\nНе заявляй, что уже начал, сейчас выполняешь или ожидаешь завершения анализа/чтения файла, и не проси пользователя ждать: инструменты выполняются в рамках текущего запроса. Вызови нужный инструмент сейчас, затем сообщи его фактический результат или ошибку. Утверждать, что файл прочитан или проанализирован, можно только если его точный путь есть в автоматически прочитанном контексте или в результате успешного инструмента чтения/открытия. Поисковые совпадения не подтверждают чтение файла целиком. Если файл ещё не прочитан или инструмент недоступен, скажи это прямо и не изображай работу в фоне.';
  const completeSystemContext = `${verifiedContext}${truthfulnessGuidance}`;
  if (systemMessageIndex >= 0) {
    messages[systemMessageIndex] = {
      ...messages[systemMessageIndex],
      content: `${messages[systemMessageIndex].content ?? ''}\n\n${completeSystemContext}`,
    };
  } else {
    messages.unshift({ role: 'system', content: completeSystemContext });
  }
  input.onTrace?.({
    stageId: 'project-context',
    stageLabel: 'Подготовка контекста проекта',
    actorType: 'runtime',
    actorId: 'agent-orchestrator',
    outputSummary: `Режим: ${authorityMode}; прочитано файлов: ${initialContext.readFiles.length}; утверждённых документов: ${knowledgeCatalog.length}`,
  }, 'completed', 'Контекст проекта подготовлен');

  const tools = buildTools({
    projectId,
    knowledgeRoot: input.knowledgeRoot,
    mode,
    authorityMode,
    permissions,
  });
  if (tools.length === 0) {
    throw new Error('В разрешениях проекта или Библиотеке разрешений отключены доступные инструменты.');
  }

  const systemConfig = normalizeSystemConfig(settingsManifest?.settings.systemConfig);
  const maxToolRounds = systemConfig.unlimited.maxToolRounds ? Number.POSITIVE_INFINITY : bypassProjectGate ? Math.max(systemConfig.maxToolRounds, 12) : systemConfig.maxToolRounds;
  const maxToolCalls = systemConfig.unlimited.maxToolCalls ? Number.POSITIVE_INFINITY : bypassProjectGate ? Math.max(systemConfig.maxToolCalls, 30) : systemConfig.maxToolCalls;
  const toolSchemaTokens = estimateTextTokens(JSON.stringify(tools));
  const promptBudgetTokens = Math.max(1536, configuredContextSize - tokenBudget.responseReserveTokens);
  let totalToolCalls = 0;
  let forceFinalOnly = false;
  let finalNoticeInjected = false;
  let pseudoToolRecoveryUsed = false;
  let finalSynthesisRecoveryUsed = false;
  let maxLoopIterations = maxToolRounds;
  let roundsExecuted = 0;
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
  let lastPromptTokens: number | null = null;
  let totalCompletionTokens = 0;
  let lastReportedSpeed: number | null = null;
  let totalModelDurationMs = 0;
  let compactedAnyRound = false;
  let retriedOverflow = false;

  const finalizeUsage = () => {
    const estimatedPromptTokens = estimateChatMessagesTokens(messages, toolSchemaTokens);
    const tokensPerSecond =
      lastReportedSpeed ??
      (totalCompletionTokens > 0 && totalModelDurationMs > 0
        ? Number(((totalCompletionTokens * 1000) / totalModelDurationMs).toFixed(2))
        : null);
    const totalTokens =
      lastPromptTokens !== null ? lastPromptTokens + totalCompletionTokens : null;
    const referencePrompt = lastPromptTokens ?? estimatedPromptTokens;
    const usagePct =
      configuredContextSize > 0
        ? Math.min(999, Math.round((referencePrompt / configuredContextSize) * 100))
        : null;
    recordTokenUsage({
      source: 'general-agent',
      providerId: input.providerId || 'unknown',
      model,
      promptTokens: lastPromptTokens,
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
    return {
      promptTokens: lastPromptTokens,
      completionTokens: totalCompletionTokens > 0 ? totalCompletionTokens : null,
      totalTokens,
      estimatedPromptTokens,
      tokensPerSecond,
      compacted: compactedAnyRound,
    };
  };

  let streamedDraftVisible = false;

  for (let round = 0; round <= maxLoopIterations; round += 1) {
    if (streamedDraftVisible) {
      input.onContentReset?.();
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

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: input.onContentDelta ? 'text/event-stream' : 'application/json',
      'HTTP-Referer': 'https://github.com/alexpikman/OneCoreAI',
      'X-Title': 'ONE CORE AI',
    };
    if (input.provider.apiKey?.trim()) headers.Authorization = `Bearer ${input.provider.apiKey.trim()}`;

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
      modelId: model,
      inputSummary: `Сообщений в контексте: ${messages.length}; оценка токенов: ~${estimateChatMessagesTokens(messages, activeToolTokens)}; инструменты: ${allowToolsThisRound ? tools.length : 0}`,
    };
    input.onTrace?.(providerTrace, 'running', 'Запрос отправлен провайдеру');
    const roundStartedAt = Date.now();
    const providerController = new AbortController();
    const providerSignal = input.signal ? AbortSignal.any([input.signal, providerController.signal]) : providerController.signal;
    const providerTimeout = systemConfig.unlimited.providerRequestTimeoutMs
      ? undefined
      : setTimeout(
          () => providerController.abort(new Error('Тайм-аут ожидания ответа провайдера модели.')),
          systemConfig.providerRequestTimeoutMs,
        );
    type AgentCompletionPayload = {
      choices?: Array<{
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
    let parsedPayload: AgentCompletionPayload | null = null;
    try {
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          temperature: input.provider.temperature ?? 0.2,
          messages,
          ...(allowToolsThisRound ? { tools, tool_choice: 'auto' } : {}),
          stream: Boolean(input.onContentDelta),
        }),
        signal: providerSignal,
      });
      if (!response.ok) {
        responseErrorText = (await response.text()).slice(0, 800);
      } else if ((response.headers.get('content-type') ?? '').includes('text/event-stream')) {
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Провайдер вернул потоковый ответ без тела.');
        const decoder = new TextDecoder();
        let buffer = '';
        let streamDone = false;
        let streamContent = '';
        let streamError = '';
        let streamUsage: AgentCompletionPayload['usage'];
        let streamTimings: AgentCompletionPayload['timings'];
        const streamedToolCalls = new Map<number, {
          id?: string;
          type: 'function';
          function: { name: string; arguments: string };
        }>();
        const consumeStreamEvent = (eventText: string) => {
          const data = eventText.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n').trim();
          if (!data) return;
          if (data === '[DONE]') {
            streamDone = true;
            return;
          }
          let chunk: {
            choices?: Array<{
              delta?: {
                content?: string | null;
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
            error?: { message?: string };
          };
          try {
            chunk = JSON.parse(data);
          } catch {
            return;
          }
          if (chunk.error?.message) streamError = chunk.error.message;
          if (chunk.usage) streamUsage = chunk.usage;
          if (chunk.timings) streamTimings = chunk.timings;
          const delta = chunk.choices?.[0]?.delta;
          if (typeof delta?.content === 'string' && delta.content) {
            streamContent += delta.content;
            streamedDraftVisible = true;
            input.onContentDelta?.(delta.content);
          }
          for (const [fallbackIndex, toolCall] of (delta?.tool_calls ?? []).entries()) {
            const index = Number.isInteger(toolCall.index) ? toolCall.index! : fallbackIndex;
            const previous = streamedToolCalls.get(index);
            streamedToolCalls.set(index, {
              id: toolCall.id ?? previous?.id,
              type: 'function',
              function: {
                name: (previous?.function.name ?? '') + (toolCall.function?.name ?? ''),
                arguments: (previous?.function.arguments ?? '') + (toolCall.function?.arguments ?? ''),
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
          if (buffer.trim()) consumeStreamEvent(buffer);
        } finally {
          reader.releaseLock();
        }
        if (streamError) throw new Error(streamError);
        parsedPayload = {
          choices: [{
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
      } else {
        parsedPayload = await response.json() as AgentCompletionPayload;
      }
    } catch (error) {
      if (providerTimeout) clearTimeout(providerTimeout);
      const requestTimedOut = providerController.signal.aborted && !input.signal?.aborted;
      const effectiveError = requestTimedOut && providerController.signal.reason instanceof Error
        ? providerController.signal.reason
        : error;
      const diagnostic = createDiagnosticError(effectiveError, {
        category: requestTimedOut ? 'TIMEOUT' : undefined,
        component: 'Model Provider', model, provider: input.providerId ?? null,
        operationId: input.diagnosticOperationId ?? null,
        parentOperationId: input.parentOperationId ?? null,
        correlationId: input.correlationId ?? null,
        executionStage: 'provider-request',
        durationMs: Math.max(0, Date.now() - roundStartedAt),
        configuredLimits: {
          providerRequestTimeoutMs: systemConfig.providerRequestTimeoutMs,
          providerRequestTimeoutMode: systemConfig.unlimited.providerRequestTimeoutMs ? 'unlimited' : 'limited',
        },
      });
      recordAgentEvent({
        category: 'model', level: 'error', status: input.signal?.aborted ? 'cancelled' : 'failed',
        title: 'Ошибка запроса к провайдеру модели', summary: diagnostic.userMessage,
        source: 'general-agent-orchestrator', diagnostic,
        details: { errorId: diagnostic.errorId, provider: input.providerId ?? 'unknown', model },
      });
      input.onTrace?.({ ...providerTrace, outputSummary: diagnostic.technicalMessage.slice(0, 200) }, input.signal?.aborted ? 'cancelled' : 'failed', input.signal?.aborted ? 'Запрос к модели отменён' : 'Запрос к модели завершился ошибкой');
      throw effectiveError;
    }
    if (providerTimeout) clearTimeout(providerTimeout);

    if (input.signal?.aborted) throw new Error('Запрос отменён после ответа провайдера.');
    if (!response.ok) {
      const errorText = responseErrorText;
      input.onTrace?.({ ...providerTrace, outputSummary: `HTTP ${response.status} · ${errorText.slice(0, 180)}` }, 'failed', 'Провайдер вернул ошибку');
      const exceeded = parseContextExceededError(errorText);
      if (exceeded.isContextExceeded) {
        const effectiveCtx = exceeded.nCtx ?? configuredContextSize;
        if (!retriedOverflow && tokenBudget.autoCompactOnOverflow) {
          retriedOverflow = true;
          const currentEstimate = estimateChatMessagesTokens(messages, activeToolTokens);
          const desiredRealBudget = Math.max(
            1024,
            effectiveCtx - Math.min(tokenBudget.responseReserveTokens, Math.floor(effectiveCtx * 0.25)),
          );
          const tightBudget =
            exceeded.nPromptTokens && exceeded.nPromptTokens > desiredRealBudget
              ? Math.max(768, Math.floor(currentEstimate * (desiredRealBudget / exceeded.nPromptTokens) * 0.85))
              : Math.min(desiredRealBudget, Math.floor(currentEstimate * 0.65));
          if (compactMessagesToBudget(messages, tightBudget, activeToolTokens)) {
            compactedAnyRound = true;
            round -= 1;
            continue;
          }
        }
        recordTokenUsage({
          source: 'general-agent',
          providerId: input.providerId || 'unknown',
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
        throw new ContextSizeExceededError(
          errorText || `Запрос превысил окно контекста (${effectiveCtx} токенов)`,
          exceeded.nPromptTokens,
          effectiveCtx,
        );
      }
      if (
        !forceFinalOnly &&
        (response.status === 400 || response.status === 422) &&
        /tool|function|unsupported|not supported|invalid.*tools/i.test(errorText)
      ) {
        messages.push({
          role: 'user',
          content: 'Провайдер не поддерживает переданный формат function tools. Не пытайся вызывать инструменты. Используй только фактические файлы, прочитанные приложением и приложенные в системном контексте. Подготовь отчёт и укажи ограничения охвата.',
        });
        forceFinalOnly = true;
        finalNoticeInjected = true;
        maxLoopIterations = Math.max(maxLoopIterations, round + 1);
        continue;
      }
      throw new Error(errorText || `Провайдер вернул HTTP ${response.status}`);
    }

    totalModelDurationMs += Math.max(1, Date.now() - roundStartedAt);
    if (!parsedPayload) throw new Error('Провайдер вернул пустой ответ.');
    const payload = parsedPayload;
    if (typeof payload.usage?.prompt_tokens === 'number' && Number.isFinite(payload.usage.prompt_tokens)) {
      lastPromptTokens = payload.usage.prompt_tokens;
    } else if (typeof payload.timings?.prompt_n === 'number' && Number.isFinite(payload.timings.prompt_n)) {
      lastPromptTokens = payload.timings.prompt_n;
    }
    if (typeof payload.usage?.completion_tokens === 'number' && Number.isFinite(payload.usage.completion_tokens)) {
      totalCompletionTokens += payload.usage.completion_tokens;
    } else if (typeof payload.timings?.predicted_n === 'number' && Number.isFinite(payload.timings.predicted_n)) {
      totalCompletionTokens += payload.timings.predicted_n;
    }
    if (
      typeof payload.timings?.predicted_per_second === 'number' &&
      Number.isFinite(payload.timings.predicted_per_second)
    ) {
      lastReportedSpeed = Number(payload.timings.predicted_per_second.toFixed(2));
    }
    if (input.signal?.aborted) throw new Error('Запрос отменён после разбора ответа провайдера.');
    input.onTrace?.({ ...providerTrace, outputSummary: `HTTP ${response.status} · ответ получен` }, 'completed', 'Модель вернула ответ');
    const message = payload.choices?.[0]?.message;
    if (!message) throw new Error('Провайдер вернул ответ без сообщения.');

    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (round >= maxToolRounds && toolCalls.length > 0) {
      const rawContent = typeof message.content === 'string' ? message.content.trim() : '';
      const hasPseudoToolInContent = /<<<?TOOLCALL|<tool_call>|"name"\s*:\s*"read_file"/i.test(rawContent);
      if (rawContent && !hasPseudoToolInContent) {
        const unsupportedClaims = getUnsupportedClaims(rawContent);
        if (unsupportedClaims.length > 0) {
          throw new Error(`Verification Gate: ответ содержит неподтверждённые заявления (${unsupportedClaims.join('; ')}).`);
        }
        return {
          content: verifyFileMutationCompletion(rawContent),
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
        return {
          content: verifyFileMutationCompletion(content),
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
          return {
            content: verifyFileMutationCompletion(
              'Действие требует вашего явного подтверждения. Подтвердите или отклоните операцию в карточке ниже.',
            ),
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
          forceFinalOnly = true;
          finalNoticeInjected = true;
          messages.push(
            { role: 'assistant', content },
            {
              role: 'user',
              content: 'Предыдущий ответ содержал текстовую имитацию вызова инструмента. Такой вызов не исполняется. Файлы, реально прочитанные приложением, уже приложены в системном контексте. Не выводи псевдовызовы и не заявляй о чтении других файлов. Сформируй итоговый отчёт только по подтверждённым материалам и перечисли ограничения проверки.',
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
        messages.push(
          { role: 'assistant', content },
          {
            role: 'user',
            content: `Предыдущий ответ содержал неподтверждённые заявления: ${unsupportedClaims.join('; ')}. Это приложение не выполняет чтение или анализ в фоне и не ждёт завершения инструмента между запросами. Не выдумывай несуществующие файлы и пути репозитория — используй list_project_files / read_project_file сейчас, если нужные файлы доступны; иначе прямо укажи, что файл не прочитан или отсутствует в проекте. Не утверждай, что работа уже идёт, и не проси пользователя ждать.`,
          },
        );
        continue;
      }
      return {
        content: verifyFileMutationCompletion(content),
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
      tool_calls: normalizedCalls,
    });

    let duplicateCallsInRound = 0;
    for (const call of normalizedCalls) {
      totalToolCalls += 1;
      if (input.signal?.aborted) throw new Error('Запрос отменён до вызова инструмента.');
      if (totalToolCalls > maxToolCalls) {
        if (bypassProjectGate) {
          forceFinalOnly = true;
          finalNoticeInjected = true;
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: JSON.stringify({ ok: false, error: `Достигнут лимит инструментальных вызовов (${maxToolCalls}). Подготовь итоговый отчёт.` }),
          });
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
      const toolTrace: AgentTraceMetadata = {
        stageId: `tool-${totalToolCalls}`,
        stageLabel: `Инструмент: ${toolName}`,
        actorType: 'tool',
        actorId: toolName,
        toolName,
        inputSummary: `Вызов инструмента ${toolName}`,
      };
      input.onToolCall?.(toolName, 'running', `Выполняется инструмент ${toolName}`, toolTrace);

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
        messages.push({
          role: 'tool',
          tool_call_id: toolCallId,
          content: JSON.stringify({
            duplicateCall: true,
            note: 'Этот вызов с теми же аргументами уже выполнялся ранее в этой задаче. Используй уже полученные данные и перейди к следующему действию или итоговому отчёту.',
            previousResultPreview: cachedResult.content.slice(0, 1200),
          }),
        });
        input.onToolCall?.(toolName, 'completed', `Инструмент ${toolName} (повторный вызов пропущен)`, {
          ...toolTrace,
          outputSummary: 'Использован кэш предыдущего вызова',
        });
        continue;
      }

      try {
        const result = await executeTool({
          projectId,
          name: toolName,
          rawArguments: call.function.arguments,
          knowledgeRoot: input.knowledgeRoot,
          contextBudget,
          taskId: input.provisionedContext?.taskId ?? `direct:${projectId}:${input.sessionId ?? input.operationId ?? taskStartedAt}`,
          sessionId: input.sessionId,
          signal: input.signal,
          mode,
          authorityMode,
          permissions,
          provider: input.provider,
          subagentsPool,
          createdSubagents,
          pendingConfirmations,
          operationId: input.operationId,
          systemConfig,
        });
        result.readFiles.forEach((file) => readFiles.add(file));
        result.openedFiles.forEach((file) => openedFiles.add(file));
        result.searchedFiles.forEach((file) => searchedFiles.add(file));
        result.writtenFiles?.forEach((file) => writtenFiles.add(file));
        if (dedupeKey) {
          seenReadCalls.set(dedupeKey, {
            content: result.content,
            readFiles: result.readFiles,
            openedFiles: result.openedFiles,
            searchedFiles: result.searchedFiles,
          });
        }
        messages.push({ role: 'tool', tool_call_id: toolCallId, content: result.content });
        let completedTrace = {
          ...toolTrace,
          outputSummary: result.writtenFiles?.length
            ? `Записан файл: ${result.writtenFiles.join(', ')}`
            : result.openedFiles.length
              ? `Открыт файл: ${result.openedFiles.join(', ')}`
              : result.readFiles.length
                ? `Прочитано файлов: ${result.readFiles.length}`
                : 'Инструмент вернул результат',
        };
        if (toolName === 'read_knowledge_document') {
          try {
            const document = JSON.parse(result.content) as { id?: string; version?: string };
            completedTrace = { ...completedTrace, instructionId: document.id, instructionVersion: document.version };
          } catch { /* Keep the bounded generic output summary. */ }
        }
        input.onToolCall?.(toolName, 'completed', `Инструмент ${toolName} выполнен`, completedTrace);
      } catch (error) {
        const diagnostic = createDiagnosticError(error, {
          component: 'Tool Execution', agentName: 'General Agent',
          operationId: input.diagnosticOperationId ?? null,
          parentOperationId: input.parentOperationId ?? null,
          correlationId: input.correlationId ?? null,
          executionStage: 'tool:' + toolName,
        });
        recordAgentEvent({
          category: 'tool', level: 'error', status: input.signal?.aborted ? 'cancelled' : 'failed',
          title: 'Ошибка инструмента: ' + toolName, summary: diagnostic.userMessage,
          source: 'general-agent-orchestrator', diagnostic,
          details: { errorId: diagnostic.errorId, tool: toolName },
        });
        const errorMessage = diagnostic.technicalMessage;
        if (toolName === 'write_project_file' || toolName === 'edit_project_file') fileWriteFailures.push(errorMessage);
        if (input.signal?.aborted) {
          input.onToolCall?.(toolName, 'cancelled', `Инструмент ${toolName}: ${errorMessage}`, { ...toolTrace, outputSummary: errorMessage.slice(0, 240) });
          throw error;
        }
        messages.push({
          role: 'tool',
          tool_call_id: toolCallId,
          content: JSON.stringify({ ok: false, error: errorMessage }),
        });
        input.onToolCall?.(toolName, 'failed', `Инструмент ${toolName}: ${errorMessage}`, { ...toolTrace, outputSummary: errorMessage.slice(0, 240) });
      }
    }

    if (duplicateCallsInRound === normalizedCalls.length) {
      consecutiveDuplicateRounds += 1;
      if (consecutiveDuplicateRounds >= 2) {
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
}
