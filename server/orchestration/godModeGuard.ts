import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CRITICAL_GOD_MODE_RULES,
  PROFI_CONTROL_PHRASE,
  type CriticalGodModeRule,
} from '../../src/data/generalAgentModes';
import type {
  AgentMode,
  CriticalActionConfirmationRequest,
  CustomSubagentBlueprint,
  GeneralAgentAuthorityMode,
  PersistedAppSettings,
} from '../../src/types/onecore';
import { recordAgentEvent } from '../agentJournal';
import {
  deleteProjectFile,
  execProjectCommand,
  readProjectFile,
  runProjectGit,
  writeProjectFile,
} from '../projectAgent';
import { getProjectById } from '../projectsManager';
import { assertProjectToolAllowed } from '../permissionManager';
import { readOccConfig } from '../occ/occManager';

export interface PendingConfirmationExecutionContext {
  mode: AgentMode;
  authorityMode: GeneralAgentAuthorityMode;
  providerId?: string;
  model?: string;
  knowledgeRoot?: string;
  sessionId?: string;
  messageId?: string;
  correlationId?: string;
  permissions?: {
    fsRead: 'allow' | 'ask' | 'deny';
    fsWrite: 'allow' | 'ask' | 'deny';
    subagentExec: 'allow' | 'ask' | 'deny';
    shellExec: 'allow' | 'ask' | 'deny';
    secEnv: 'allow' | 'ask' | 'deny';
    secOutside: 'allow' | 'ask' | 'deny';
  };
}

const pendingConfirmations = new Map<string, CriticalActionConfirmationRequest & { createdAtMs: number }>();
const pendingConfirmationContexts = new Map<string, PendingConfirmationExecutionContext>();

export function pruneExpiredPendingConfirmations(ttlMsOverride?: number, nowMs = Date.now()): number {
  const configuredTtl =
    typeof ttlMsOverride === 'number' && Number.isFinite(ttlMsOverride) && ttlMsOverride > 0
      ? ttlMsOverride
      : readOccConfig().orchestrationLimits.godModeConfirmTtlMs;
  let pruned = 0;
  for (const [id, entry] of pendingConfirmations.entries()) {
    if (nowMs - entry.createdAtMs >= configuredTtl) {
      pendingConfirmations.delete(id);
      pendingConfirmationContexts.delete(id);
      pruned += 1;
    }
  }
  return pruned;
}

export function getPendingCriticalConfirmationsCount(ttlMsOverride?: number): number {
  pruneExpiredPendingConfirmations(ttlMsOverride);
  return pendingConfirmations.size;
}

const DESTRUCTIVE_SHELL_RE =
  /(?:\brm\s+-[a-z]*r|\bformat(?:\.com|\s+[a-z]:|\s|$)|\bdiskpart\b|\bmkfs\b|\bdd\s+if=|\bshutdown\b|\breboot\b|\bpoweroff\b|\bhalt\b|\bdel\s+\/[sfq]|\brmdir\s+\/s|\bremove-item\b[^\n]*-recurse|\breg\s+(?:delete|add)\b|\bsudo\b|\bsu\s+-|\bkillall\b|\bpkill\b|\btaskkill\b|\bchown\b|\bchmod\s+777|\btruncate\s+-s\s+0|:\(\)\s*\{\s*:\|\:&\s*\}\s*;)/i;

export const ENV_SECRET_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.(?:pem|key|pfx|p12|crt)|secrets?\.(?:json|ya?ml|toml))$/i;

export const SENSITIVE_CONFIG_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.(?:pem|key|pfx|p12|crt)|settings\.json|package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|cargo\.toml|tsconfig\.json|server\.ts|tauri\.conf\.json|vite\.config\.[jt]s|firestore\.rules)$/i;

function findRule(ruleId: string): CriticalGodModeRule {
  return CRITICAL_GOD_MODE_RULES.find((rule) => rule.id === ruleId) ?? CRITICAL_GOD_MODE_RULES[0];
}

export function isOutsideProjectPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  if (
    path.isAbsolute(trimmed) ||
    path.posix.isAbsolute(trimmed) ||
    path.win32.isAbsolute(trimmed) ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    return true;
  }
  const normalized = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized === '..' || normalized.startsWith('../') || normalized.includes('/../');
}

export function resolveVerifiedAuthorityMode(
  requestedMode: unknown,
  settings?: PersistedAppSettings | null,
): GeneralAgentAuthorityMode {
  const profiVerified = isVerifiedProfiSettings(settings);

  if (requestedMode === 'profi' || requestedMode === 'god-pro') {
    return profiVerified ? 'profi' : 'god';
  }
  if (requestedMode === 'god') return 'god';
  if (requestedMode === 'standard') return 'standard';
  return 'standard';
}

export function isVerifiedProfiSettings(settings?: PersistedAppSettings | null): boolean {
  const cfg = settings?.generalAgentConfig;
  const legacyCfg = cfg as unknown as Record<string, unknown> | undefined;
  const mode = typeof legacyCfg?.authorityMode === 'string' ? legacyCfg.authorityMode : cfg?.authorityMode;
  const activation =
    cfg?.profiActivation ??
    (legacyCfg?.godProActivation as NonNullable<PersistedAppSettings['generalAgentConfig']>['profiActivation']);
  return Boolean(
    (mode === 'profi' || mode === 'god-pro') &&
      activation?.controlPhraseVerified === true &&
      activation?.stage1Accepted === true &&
      activation?.stage3WaiverAccepted === true,
  );
}

export function verifyProfiActivationInput(input: {
  stage1Accepted?: unknown;
  typedPhrase?: unknown;
  stage3WaiverAccepted?: unknown;
}): { ok: true } | { ok: false; error: string } {
  if (input.stage1Accepted !== true) {
    return {
      ok: false,
      error: 'Этап 1 не подтверждён: необходимо принять полную ответственность за возможную потерю IT-инфраструктуры.',
    };
  }
  const phrase = typeof input.typedPhrase === 'string' ? input.typedPhrase.trim() : '';
  if (phrase !== PROFI_CONTROL_PHRASE) {
    return {
      ok: false,
      error: `Этап 2 не пройден: необходимо вручную ввести точную контрольную фразу «${PROFI_CONTROL_PHRASE}».`,
    };
  }
  if (input.stage3WaiverAccepted !== true) {
    return {
      ok: false,
      error: 'Этап 3 не подтверждён: необходимо принять отказ от ответственности разработчика.',
    };
  }
  return { ok: true };
}

export interface CriticalRiskEvaluation {
  critical: boolean;
  rule?: CriticalGodModeRule;
  targetSummary: string;
}

export function evaluateCriticalActionRisk(input: {
  toolName: string;
  args: Record<string, unknown>;
  authorityMode: GeneralAgentAuthorityMode;
}): CriticalRiskEvaluation {
  if (input.authorityMode === 'profi') {
    return { critical: false, targetSummary: '' };
  }

  const rawPath = typeof input.args.path === 'string' ? input.args.path.trim() : '';

  if (rawPath && isOutsideProjectPath(rawPath)) {
    return {
      critical: true,
      rule: findRule('god-rule-outside-project'),
      targetSummary: rawPath,
    };
  }

  if (input.toolName === 'delete_project_file') {
    return {
      critical: true,
      rule: findRule('god-rule-file-delete'),
      targetSummary: rawPath || '(не указан путь)',
    };
  }

  if (input.toolName === 'run_project_command') {
    const command = typeof input.args.command === 'string' ? input.args.command.trim() : '';
    const isDestructive = DESTRUCTIVE_SHELL_RE.test(command);
    return {
      critical: true,
      rule: findRule(isDestructive ? 'god-rule-destructive-shell' : 'god-rule-mutating-shell'),
      targetSummary: command || '(пустая команда)',
    };
  }

  if (input.toolName === 'run_project_git') {
    const action = typeof input.args.action === 'string' ? input.args.action.trim().toLowerCase() : '';
    if (['commit', 'fetch', 'push', 'init', 'reset', 'clean', 'rebase'].includes(action)) {
      return {
        critical: true,
        rule: findRule('god-rule-git-mutate'),
        targetSummary: `git ${action}`,
      };
    }
  }

  if (input.toolName === 'write_project_file' && rawPath) {
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (SENSITIVE_CONFIG_PATH_RE.test(normalized)) {
      return {
        critical: true,
        rule: findRule('god-rule-sensitive-configs'),
        targetSummary: normalized,
      };
    }
  }

  return { critical: false, targetSummary: rawPath };
}

export function createPendingCriticalConfirmation(input: {
  projectId: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  rule: CriticalGodModeRule;
  targetSummary: string;
  operationId?: string;
  createdAtMs?: number;
  executionContext?: PendingConfirmationExecutionContext;
}): CriticalActionConfirmationRequest {
  pruneExpiredPendingConfirmations();
  const id = `god-confirm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const entry: CriticalActionConfirmationRequest = {
    id,
    operationId: input.operationId,
    actionType: input.rule.actionType,
    ruleId: input.rule.id,
    riskLevel: input.rule.riskLevel,
    titleRu: input.rule.titleRu,
    titleEn: input.rule.titleEn,
    descriptionRu: input.rule.descriptionRu,
    descriptionEn: input.rule.descriptionEn,
    targetSummary: input.targetSummary,
    toolName: input.toolName,
    toolArgs: input.toolArgs,
    projectId: input.projectId,
    status: 'pending',
  };

  pendingConfirmations.set(id, { ...entry, createdAtMs: input.createdAtMs ?? Date.now() });
  if (input.executionContext) {
    pendingConfirmationContexts.set(id, input.executionContext);
  }
  while (pendingConfirmations.size > 256) {
    const oldest = pendingConfirmations.keys().next().value;
    if (!oldest) break;
    pendingConfirmations.delete(oldest);
    pendingConfirmationContexts.delete(oldest);
  }

  recordAgentEvent({
    category: 'agent',
    level: 'warning',
    status: 'info',
    title: `GOD · Ожидание подтверждения: ${input.rule.titleRu}`,
    summary: `${input.toolName}: ${input.targetSummary.slice(0, 180)}`,
    source: 'god-mode-guard',
    projectId: input.projectId,
    details: {
      confirmationId: id,
      ruleId: input.rule.id,
      riskLevel: input.rule.riskLevel,
      toolName: input.toolName,
    },
  });

  return entry;
}

export function rejectPendingCriticalConfirmation(confirmationId: string): CriticalActionConfirmationRequest | null {
  pruneExpiredPendingConfirmations();
  const existing = pendingConfirmations.get(confirmationId);
  if (!existing) return null;
  pendingConfirmations.delete(confirmationId);
  pendingConfirmationContexts.delete(confirmationId);
  return {
    ...existing,
    status: 'rejected',
  };
}

export async function executeConfirmedCriticalAction(input: {
  confirmationId: string;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  output: string;
  filePath?: string;
  commandResult?: Awaited<ReturnType<typeof execProjectCommand>>;
  createdSubagent?: CustomSubagentBlueprint;
}> {
  pruneExpiredPendingConfirmations();
  const stored = pendingConfirmations.get(input.confirmationId);
  if (!stored || stored.status !== 'pending') {
    throw new Error('Запрос на подтверждение не найден или уже устарел.');
  }
  const executionContext = pendingConfirmationContexts.get(input.confirmationId);
  pendingConfirmations.delete(input.confirmationId);
  pendingConfirmationContexts.delete(input.confirmationId);

  const projectId = stored.projectId.trim();
  const toolName = stored.toolName.trim();
  const toolArgs = stored.toolArgs;

  if (!projectId || !toolName || !toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs)) {
    throw new Error('Сохранённый запрос на подтверждение повреждён.');
  }

  const moduleSystem = await import('../module-system');
  if (moduleSystem.hasRegisteredBuiltinModuleTool(toolName)) {
    const res = await moduleSystem.executeRegisteredBuiltinModuleTool({
      toolName,
      rawArgs: toolArgs as Record<string, unknown>,
      projectId: projectId === '__global__' ? '' : projectId,
      mode: 'act',
      authorityMode: 'profi',
      signal: input.signal,
      timeoutMs: 30000,
      rootDir: process.cwd(),
      bypassConfirmation: true,
    });
    return {
      ok: true,
      output: res.content,
    };
  }

  if (
    toolName === 'list_directory' ||
    toolName === 'read_any_file' ||
    toolName === 'write_any_file' ||
    toolName === 'delete_any_file' ||
    toolName === 'exec_system_command'
  ) {
    const project = projectId !== '__global__' ? getProjectById(projectId) : null;
    const baseDir = project?.folderPath || process.cwd();
    const resolveHostTarget = (raw: unknown): string => {
      const p = typeof raw === 'string' ? raw.trim() : '';
      if (!p) throw new Error('Не указан путь для подтверждённой операции.');
      if (path.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) return path.resolve(p);
      return path.resolve(baseDir, p);
    };

    if (toolName === 'list_directory') {
      const target = resolveHostTarget(toolArgs.path);
      const entries = fs.readdirSync(target, { withFileTypes: true }).map((e) => ({
        name: e.name,
        isDirectory: e.isDirectory(),
      }));
      return {
        ok: true,
        filePath: target,
        output: JSON.stringify({ path: target, entries }),
      };
    }

    if (toolName === 'read_any_file') {
      const target = resolveHostTarget(toolArgs.path);
      const content = fs.readFileSync(target, 'utf-8').slice(0, 24000);
      return {
        ok: true,
        filePath: target,
        output: `Содержимое файла ${target} (после подтверждения):\n\`\`\`\n${content}\n\`\`\``,
      };
    }

    if (toolName === 'write_any_file') {
      const target = resolveHostTarget(toolArgs.path);
      const content = typeof toolArgs.content === 'string' ? toolArgs.content : '';
      const appendMode = toolArgs.append === true;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (appendMode && fs.existsSync(target)) {
        fs.appendFileSync(target, content, 'utf-8');
      } else {
        fs.writeFileSync(target, content, 'utf-8');
      }
      return {
        ok: true,
        filePath: target,
        output: `Файл ${target} записан после подтверждения (${Buffer.byteLength(content, 'utf-8')} байт).`,
      };
    }

    if (toolName === 'delete_any_file') {
      const target = resolveHostTarget(toolArgs.path);
      if (fs.existsSync(target)) fs.unlinkSync(target);
      return {
        ok: true,
        filePath: target,
        output: `Файл ${target} удалён после подтверждения.`,
      };
    }

    if (toolName === 'exec_system_command') {
      const command = typeof toolArgs.command === 'string' ? toolArgs.command.trim() : '';
      if (!command) throw new Error('Не указана системная команда.');
      const cwd =
        typeof toolArgs.cwd === 'string' && toolArgs.cwd.trim()
          ? toolArgs.cwd.trim()
          : project?.folderPath || os.homedir();
      const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh';
      const shellArgs =
        process.platform === 'win32' ? ['-NoProfile', '-Command', command] : ['-lc', command];
      const execResult = await new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
        execFile(shell, shellArgs, { cwd, timeout: 30000, maxBuffer: 512 * 1024 }, (error, stdout, stderr) => {
          const code =
            error && typeof (error as { code?: unknown }).code === 'number'
              ? ((error as { code: number }).code)
              : error
                ? 1
                : 0;
          resolve({ exitCode: code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
        });
      });
      return {
        ok: execResult.exitCode === 0,
        output: `Системная команда \`${command}\` (после подтверждения) завершена с кодом ${execResult.exitCode}.\n${execResult.stdout || execResult.stderr || ''}`.trim(),
      };
    }
  }

  if (toolName === 'create_custom_subagent') {
    const subName = typeof toolArgs.name === 'string' ? toolArgs.name.trim() : '';
    const purpose = typeof toolArgs.purpose === 'string' ? toolArgs.purpose.trim() : '';
    const instructions = typeof toolArgs.instructions === 'string' ? toolArgs.instructions.trim() : '';
    if (!subName || !purpose || !instructions) {
      throw new Error('Для создания субагента нужны name, purpose и instructions.');
    }
    const readOnly = typeof toolArgs.readOnly === 'boolean' ? toolArgs.readOnly : true;
    const rawCaps = Array.isArray(toolArgs.allowedCapabilities)
      ? toolArgs.allowedCapabilities.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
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
    const { readInternalAppSettings, saveAppSettings } = await import('../settingsManager');
    const manifest = await readInternalAppSettings();
    if (manifest?.settings) {
      const prevCfg = manifest.settings.generalAgentConfig ?? {
        instructions: '',
        behaviorSchema: '',
        systemPrompt: '',
        authorityMode: 'standard' as const,
        customSubagents: [],
      };
      const existing = Array.isArray(prevCfg.customSubagents) ? prevCfg.customSubagents : [];
      await saveAppSettings({
        ...manifest.settings,
        generalAgentConfig: {
          ...prevCfg,
          customSubagents: [...existing, blueprint],
        },
      });
    }
    recordAgentEvent({
      category: 'subagent',
      level: 'info',
      status: 'completed',
      title: `Создан субагент после подтверждения: ${blueprint.name}`,
      summary: `${blueprint.purpose.slice(0, 140)} · права: ${blueprint.allowedCapabilities.join(', ')}`,
      source: 'god-mode-guard',
      projectId: projectId === '__global__' ? undefined : projectId,
      details: { subagentId: blueprint.id, readOnly: blueprint.readOnly, confirmationId: input.confirmationId },
    });
    return {
      ok: true,
      createdSubagent: blueprint,
      output: `Субагент «${blueprint.name}» (${blueprint.id}) создан и сохранён после подтверждения.`,
    };
  }

  if (toolName === 'run_approved_team_execution') {
    const objective = typeof toolArgs.objective === 'string' ? toolArgs.objective.trim() : '';
    if (!objective) throw new Error('Не указана цель командного выполнения.');
    if (projectId === '__global__') {
      throw new Error('Для командного выполнения требуется подключённый проект.');
    }
    const { readCurrentSettingsSnapshot } = await import('../settingsManager');
    const { runTeamExecution } = await import('./teamOrchestrator');
    const settingsManifest = readCurrentSettingsSnapshot();
    const authorityMode = executionContext?.authorityMode
      ?? resolveVerifiedAuthorityMode(settingsManifest?.settings?.generalAgentConfig?.authorityMode, settingsManifest?.settings);
    const result = await runTeamExecution({
      projectId,
      objective,
      authorityMode,
      parentOperationId: stored.operationId,
      rootDir: process.cwd(),
      signal: input.signal,
    });
    const taskLines = result.tasks.map(
      (t) => `• ${t.roleTitle}: ${t.result.status}${t.result.summary ? ` — ${t.result.summary.slice(0, 200)}` : ''}`,
    );
    return {
      ok: result.ok,
      output: [
        `Командное выполнение завершено со статусом «${result.status}» (циклов: ${result.cyclesExecuted}).`,
        ...taskLines,
      ].join('\n'),
    };
  }

  if (toolName === 'delegate_subagent_task') {
    const targetRef = typeof toolArgs.subagentIdOrName === 'string' ? toolArgs.subagentIdOrName.trim() : '';
    const objective = typeof toolArgs.objective === 'string' ? toolArgs.objective.trim() : '';
    if (!targetRef || !objective) {
      throw new Error('Укажите subagentIdOrName и objective для подтверждённого запуска субагента.');
    }
    const {
      getProviderConnection,
      readCurrentChatModesConfig,
      readCurrentSystemConfig,
      readInternalAppSettings,
      saveAppSettings,
    } = await import('../settingsManager');
    const manifest = await readInternalAppSettings();
    const customSubagents = Array.isArray(manifest?.settings?.generalAgentConfig?.customSubagents)
      ? (manifest!.settings.generalAgentConfig!.customSubagents as CustomSubagentBlueprint[])
      : [];
    const blueprint = customSubagents.find(
      (item) => item.id === targetRef || item.name.toLowerCase() === targetRef.toLowerCase(),
    );
    if (!blueprint) {
      throw new Error(`Субагент «${targetRef}» не найден в сохранённых настройках.`);
    }
    const resolvedProviderId = executionContext?.providerId || manifest?.settings?.activeProviderId || '';
    const savedProvider = Array.isArray(manifest?.settings?.freeProviders)
      ? manifest!.settings.freeProviders.find((item) => item.id === resolvedProviderId)
      : undefined;
    const resolvedModel = executionContext?.model || savedProvider?.selectedModel || '';
    const connection = resolvedProviderId ? await getProviderConnection(resolvedProviderId, 'primary') : null;
    if (!connection || !connection.baseUrl || !resolvedModel) {
      throw new Error('Не удалось определить активного провайдера или модель для запуска подтверждённого субагента.');
    }
    const { runScopedSubagentTurn } = await import('../agentOrchestrator');
    const chatModesConfig = readCurrentChatModesConfig();
    const systemConfig = readCurrentSystemConfig();
    const turnResult = await runScopedSubagentTurn({
      blueprint,
      objective,
      projectId: projectId === '__global__' ? '' : projectId,
      knowledgeRoot: executionContext?.knowledgeRoot ?? path.join(process.cwd(), 'docs', 'knowledge'),
      provider: {
        baseUrl: connection.baseUrl,
        apiKey: connection.apiKey ?? undefined,
        model: resolvedModel,
      },
      providerId: resolvedProviderId,
      mode: executionContext?.mode ?? 'plan',
      authorityMode: executionContext?.authorityMode ?? resolveVerifiedAuthorityMode(manifest?.settings?.generalAgentConfig?.authorityMode, manifest?.settings),
      permissions: executionContext?.permissions ?? {
        fsRead: 'allow',
        fsWrite: 'allow',
        subagentExec: 'allow',
        shellExec: 'ask',
        secEnv: 'deny',
        secOutside: 'deny',
      },
      chatModesConfig,
      pendingConfirmations: [],
      operationId: stored.operationId,
      correlationId: executionContext?.correlationId,
      sessionId: executionContext?.sessionId,
      messageId: executionContext?.messageId,
      signal: input.signal,
      systemConfig,
    });
    if (manifest?.settings) {
      const prevCfg = manifest.settings.generalAgentConfig ?? {
        instructions: '',
        behaviorSchema: '',
        systemPrompt: '',
        authorityMode: 'standard' as const,
        customSubagents: [],
      };
      const updated = customSubagents.map((item) =>
        item.id === blueprint.id
          ? {
              ...item,
              lastTaskPrompt: objective,
              lastResultSummary: turnResult.summary.slice(0, 1200),
              lastStatus: turnResult.status,
            }
          : item,
      );
      await saveAppSettings({
        ...manifest.settings,
        generalAgentConfig: {
          ...prevCfg,
          customSubagents: updated,
        },
      });
    }
    return {
      ok: turnResult.status === 'completed',
      output: `Субагент «${blueprint.name}» завершил задачу (${turnResult.status}):\n${turnResult.summary}`,
    };
  }

  const project = getProjectById(projectId);
  if (!project || !project.folderPath || !fs.existsSync(project.folderPath)) {
    throw new Error(`Проект ${projectId} или его папка недоступны.`);
  }

  if (toolName === 'delete_project_file') {
    assertProjectToolAllowed(projectId, 'write_file');
    const relPath = typeof toolArgs.path === 'string' ? toolArgs.path.trim().replace(/^\.\//, '') : '';
    const expectedSha256 = typeof toolArgs.expectedSha256 === 'string' ? toolArgs.expectedSha256 : null;
    if (!expectedSha256) {
      throw new Error(`Файл ${relPath} изменился после запроса подтверждения. Обновите контекст и повторите действие.`);
    }
    deleteProjectFile(projectId, relPath, expectedSha256);
    recordAgentEvent({
      category: 'project',
      level: 'warning',
      status: 'completed',
      title: 'GOD · Файл удалён после подтверждения',
      summary: `Удалён файл ${relPath}`,
      source: 'god-mode-guard',
      projectId,
      details: { filePath: relPath, confirmationId: input.confirmationId },
    });
    return {
      ok: true,
      filePath: relPath,
      output: `Файл ${relPath} удалён с диска после явного подтверждения пользователя.`,
    };
  }

  if (toolName === 'write_project_file') {
    const relPath = typeof toolArgs.path === 'string' ? toolArgs.path.trim().replace(/^\.\//, '') : '';
    const content = typeof toolArgs.content === 'string' ? toolArgs.content : '';
    const summary = typeof toolArgs.summary === 'string' && toolArgs.summary.trim()
      ? toolArgs.summary.trim()
      : 'GOD · подтверждённая запись критического файла';
    const expectedSha256 = toolArgs.expectedSha256;
    if (expectedSha256 !== null && typeof expectedSha256 !== 'string') {
      throw new Error('В запросе подтверждения отсутствует корректная исходная версия файла.');
    }
    const result = writeProjectFile(projectId, relPath, content, summary, expectedSha256);
    return {
      ok: true,
      filePath: result.path,
      output: `Файл ${result.path} записан после подтверждения (${content.length} символов).`,
    };
  }

  if (toolName === 'run_project_command') {
    const command = typeof toolArgs.command === 'string' ? toolArgs.command.trim() : '';
    const result = await execProjectCommand(projectId, command, 30000, input.signal);
    const combined = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    return {
      ok: result.exitCode === 0,
      commandResult: result,
      output: `Команда \`${result.command}\` завершена с кодом ${result.exitCode}.${combined ? `\n\n${combined}` : ''}`,
    };
  }

  if (toolName === 'run_project_git') {
    const action = typeof toolArgs.action === 'string' ? toolArgs.action : 'status';
    if (!['status', 'diff', 'log', 'commit', 'fetch', 'push', 'init'].includes(action)) {
      throw new Error(`Неподдерживаемое действие Git: ${action}`);
    }
    const commitMessage = typeof toolArgs.message === 'string' ? toolArgs.message : undefined;
    const result = await runProjectGit(
      projectId,
      action as 'status' | 'diff' | 'log' | 'commit' | 'fetch' | 'push' | 'init',
      commitMessage,
    );
    return {
      ok: result.exitCode === 0,
      output: `Git ${action} (код ${result.exitCode}):\n${result.stdout || result.stderr || '(пустой вывод)'}`,
    };
  }

  if (toolName === 'read_project_file' || toolName === 'open_project_file') {
    const relPath = typeof toolArgs.path === 'string' ? toolArgs.path.trim() : '';
    if (isOutsideProjectPath(relPath)) {
      const resolved = path.resolve(project.folderPath, relPath);
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) throw new Error(`Путь не является файлом: ${resolved}`);
      const content = fs.readFileSync(resolved, 'utf-8').slice(0, 24000);
      return {
        ok: true,
        filePath: resolved,
        output: `Содержимое внешнего файла ${resolved}:\n\`\`\`\n${content}\n\`\`\``,
      };
    }
    const file = readProjectFile(projectId, relPath, input.signal);
    return {
      ok: true,
      filePath: file.path,
      output: `Файл ${file.path} прочитан (${file.sizeBytes} байт).`,
    };
  }

  throw new Error(`Подтверждение для инструмента ${toolName} не поддерживается.`);
}
