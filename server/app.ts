import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { browseDirectory, createDirectory, tryNativeFolderPicker } from './fsBrowse';
import { detectHardware, getLiveResourceMetrics, recommendModelForHardware } from './hardware';
import {
  activateLocalModel,
  deleteLocalModel,
  getLocalModel,
  importLocalModelFile,
  listLocalModels,
  scanLocalModels,
  pauseModelDownload,
  resumeModelDownload,
  startModelDownload,
  startOllamaModelPull,
} from './modelsManager';
import {
  deleteProjectActionLog,
  execProjectCommand,
  executeProjectTask,
  listProjectFiles,
  listProjectCheckpoints,
  rollbackProjectCheckpoint,
  readProjectActionLog,
  readProjectFile,
  ProjectFileConflictError,
  ProjectFileLockError,
  recordProjectMemory,
  recordProjectPlanMemory,
  recordProjectTaskExecution,
  runProjectGit,
  safeResolveInside,
  searchProjectCode,
  undoLastProjectAction,
  writeProjectFile,
} from './projectAgent';
import {
  createOrUpdateProject,
  deleteProjectRecord,
  deleteProjectTask,
  getProjectById,
  getProjectWorkspaceData,
  listProjects,
  saveProjectPlan,
  applyProjectTaskProposal,
  ProjectTaskProposalConflictError,
  saveProjectTask,
  setActiveProjectId,
  verifySshConnectionAndPath,
} from './projectsManager';
import {
  clearIntegrationSecret,
  clearProviderSecret,
  clearSubagentProviderSecret,
  clearVoiceRuntimeSecret,
  getIntegrationSecret,
  getProviderConnection,
  type ProviderConnectionResolutionEvent,
  readAppSettings,
  readCurrentChatModesConfig,
  readCurrentSettingsSnapshot,
  readCurrentSystemConfig,
  readVoiceSettingsSnapshot,
  saveAppSettings,
  saveGeneralAgentAuthorityState,
  setIntegrationSecret,
  setProviderSecret,
  setSubagentProviderSecret,
} from './settingsManager';
import {
  hasAnyModeToolsEnabled,
  normalizeChatModesConfig,
} from '../shared/contracts/chatModes';
import {
  captureProviderResponseQuota,
  checkAllFallbackProviders,
  checkSingleFallbackProvider,
  getCachedFallbackCheckResults,
  getFallbackStatusOverview,
} from './providerQuota';
import { getEnabledFallbackModels } from '../src/data/providerModelFallback';
import {
  assertProjectToolAllowed,
  createApprovalTicketRegistry,
  evaluateSideEffectApproval,
  isProjectToolAllowed,
  normalizeApprovalResource,
  type SideEffectPermissionScope,
} from './permissionManager';
import {
  beginAgentEvent,
  deleteAgentJournalEventsForProject,
  finishAgentEvent,
  flushAgentJournal,
  readAgentJournal,
  recordAgentEvent,
  runWithAgentOperationContext,
  sanitizeJournalText,
  subscribeAgentJournal,
} from './agentJournal';
import { cancelOperation, finishOperation, getOperation, getOperationSignal, listOperations, startOperation } from './operationRegistry';
import { hubService } from './hubService';
import { ContextSizeExceededError, executeGeneralAgentTask, ToolLoopLimitError } from './agentOrchestrator';
import { getLatestContextInspectorSnapshot, recordLatestContextInspectorSnapshot, type ContextInspectorSourceSection } from './contextInspector';
import { createDiagnosticError } from './errorDiagnostics';
import {
  createRemediationTasksForError,
  deleteRemediationTask,
  getErrorRegistryOverview,
  manageErrorRemediationSystem,
  reportClientChatError,
  runSubagentForRemediationTask,
  updateErrorTriage,
  updateRemediationTask,
} from './errorRegistryManager';
import { readChatHistory, saveChatHistory } from './chatHistoryManager';
import { normalizeSystemConfig } from '../src/data/systemConfig';
import { getModelMetrics, recordModelRequest } from './modelMetrics';
import { listLlamaRequestHistory, recordLlamaRequest as appendLlamaRequestRecord } from './llamaRequestHistory';
import { clearTokenUsageHistory, listTokenUsageHistory, recordTokenUsage } from './tokenHistory';
import { SYSTEM_TEST_CATEGORIES } from '../shared/contracts/systemTestsCatalog';
import {
  cancelSystemTestsRun,
  getSystemTestsCatalog,
  getSystemTestsSnapshot,
  startSystemTestsRun,
} from './systemTestsRunner';
import { estimateChatMessagesTokens, parseContextExceededError } from '../src/utils/tokenEstimator';
import { warmOllamaModel } from './ollamaRuntime';
import { downloadLocalAiAppInstaller, getLocalAiAppStatus } from './localAppInstaller';
import { getLlamaCppStatus, startLlamaCppServer, stopLlamaCppServer } from './llamaCppRuntime';
import { downloadLlamaCppRuntime, getLlamaCppInstallationStatus, getLlamaCppOperationHistory, getLlamaCppOperationProgress, installLlamaCppArchive, installLlamaCppRuntime, removeDownloadedLlamaCppRuntime, uninstallLlamaCppRuntime, updateLlamaCppOperationProgress } from './llamaCppInstaller';
import { buildLlamaSamplingBody, normalizeLlamaOptimizationSettings } from '../shared/contracts/llamaOptimization';
import { detectTrailingRepetitionLoop } from '../shared/contracts/llamaAntiLoop';
import { deleteExternalReference, listExternalReferences, saveExternalReference } from './externalReferences';
import { listKnowledgeDocuments, readApprovedKnowledgeDocument } from './knowledgeManager';
import { loadKnowledgeSchemas } from './orchestration/contractValidator';
import { runTeamExecution } from './orchestration/teamOrchestrator';
import {
  getBuiltinCodeAuditPlaybook,
  getBuiltinLinearAuditPlaybook,
  validatePlaybook,
} from './orchestration/playbookValidator';
import {
  awaitPlaybookRun,
  cancelPlaybookRun,
  getPlaybookRun,
  listPlaybookRuns,
  revokePlaybookDecisionAccess,
  runPlaybook,
  submitPlaybookDecision,
} from './orchestration/playbookEngine';
import { listBuiltinPayloadSchemaIds } from './orchestration/playbookSchemaRegistry';
import { getEffectiveRoleContracts, resolveRoleContract } from './orchestration/roleContracts';
import { listCapabilityContracts } from './orchestration/capabilityContracts';
import { resolveExecutionIntent } from './orchestration/controlLayer';
import {
  computeCanonicalHash,
  getDecisionTraceByAttempt,
  listDecisionTraceAttempts,
  recordDecisionTraceEvent,
  scrubTraceString,
} from './orchestration/decisionTrace';
import {
  approveSkillRegistryEntry,
  importSkillToQuarantine,
  listSkillRegistryEntries,
  matchSkillsForTask,
  revokeSkillRegistryEntry,
  type SkillRegistryStatus,
} from './orchestration/skillRegistry';
import { buildTaskContextPackage, buildWorkerContextSubset } from './orchestration/taskContextPackage';
import {
  computeDelegatedPermissionScope,
  reconcileDelegationResults,
  validateDelegationGraph,
  validateDelegationHandoffV2,
} from './orchestration/delegationEngine';
import { inspectMcpServer } from './orchestration/mcpInspector';
import { runLifecycleHooks } from './orchestration/hookRunner';
import { buildAgentToolsRegistry } from './orchestration/toolsRegistry';
import {
  createAgentScript,
  deleteAgentScript,
  executeAgentScript,
  listAvailableScriptAgents,
  readAgentScriptsState,
  updateAgentScript,
  updateAgentScriptsSettings,
} from './agentScriptsManager';
import { readSystemGraphDocument, scanSystemWorkflowGraph } from './orchestration/workflowGraphScanner';
import {
  getModelRouterOverview,
  resolveModelRoute,
  resolveModelRouteWithSecrets,
  type ModelRouterTaskType,
} from './orchestration/modelRouter';
import {
  appendGatewayAuditEntry,
  MAX_GATEWAY_AUDIT_RECORDS,
  createGatewayApiKey,
  isModelAllowedForGatewayKey,
  listGatewayApiKeys,
  listGatewayAuditEntries,
  revokeGatewayApiKey,
  verifyGatewayBearerToken,
  type GatewayKeyScope,
} from './orchestration/openAiGateway';
import {
  executeConfirmedCriticalAction,
  getPendingCriticalConfirmationsCount,
  isVerifiedProfiSettings,
  rejectPendingCriticalConfirmation,
  resolveVerifiedAuthorityMode,
  verifyProfiActivationInput,
} from './orchestration/godModeGuard';
import {
  appendOccHistory,
  readOccConfig,
  readOccHistory,
  rollbackOccHistoryEntry,
  saveOccConfig,
} from './occ/occManager';
import {
  analyzeOccFileImpact,
  readOccWorkspaceFile,
  restoreOccWorkspaceFile,
  scanOccWorkspace,
  writeOccWorkspaceFile,
} from './occ/occScanner';
import { applyOccRecommendation, runOccDiagnostics } from './occ/occDiagnostics';
import type { CustomSubagentBlueprint } from '../src/types/onecore';
import { ensureOneCoreDirs, getStorageConfiguration, saveStorageConfiguration } from './paths';
import {
  ensureModuleSystemReady,
  getBuiltinModuleServices,
  getModuleContributionAdapters,
  getModuleSystemSnapshot,
  isBuiltinModuleActive,
  listBuiltinServerKeys,
  markBuiltinModuleMountFailures,
  mountBuiltinModuleRoutes,
  setModuleEnabledAndReload,
  uninstallModuleAndReload,
} from './module-system';
import { BUILTIN_SERVER_MODULES, BUILTIN_UI_NAV_IDS } from '../modules/builtin';
import type { BuiltinApprovalPreview } from '../modules/sdk';
import { NAV_GROUPS } from '../shared/contracts/appNavigation';
import { BUILTIN_NAVIGATION_ICON_IDS, BUILTIN_NAVIGATION_REGISTRY, getBuiltInComponentRegistry, validateBuiltInComponentRegistry } from '../shared/contracts/componentRegistry';
import { createDefaultNavigationLayout, validateNavigationLayout, type NavigationLayoutConfig } from '../shared/contracts/navigationLayout';
import { validateDashboardLayout } from '../shared/contracts/dashboardLayout';
import { validatePageBlockPlacement } from '../shared/contracts/pageBlocks';
import { createAppearanceStylesheet, DEFAULT_APPEARANCE_TOKENS, validateAppearanceTokens } from '../shared/contracts/appearanceTokens';
import {
  analyzeConfigurationDraft,
  createConfigurationDocument,
  createConfigurationDraft,
  type ConfigurationDraft,
  type ConfigurationObject,
  type ConfigurationScope,
} from './configurationEngine';
import {
  applyConfigurationDraft,
  ConfigurationRevisionConflictError,
  listConfigurationHistory,
  readConfigurationDocument,
  restoreConfigurationRevision,
  syncGlobalStructureFromPortableFiles,
} from './configurationManager';
import {
  checkRepoSyncDiff,
  getRepoSyncConfig,
  pullFromGitHub,
  pushToGitHub,
  saveRepoSyncConfig,
  type RepoPullStrategy,
  type RepoSyncAuthMethod,
  type RepoSyncTargetType,
} from './githubRepoSync';
import {
  deleteVoiceModel,
  importLocalVoiceModelFile,
  listVoiceModels,
  pauseVoiceModelDownload,
  resumeVoiceModelDownload,
  startVoiceModelDownload,
  verifyVoiceModelIntegrity,
} from './voiceModelsManager';
import {
  probeVoiceRuntime,
  synthesizeSpeechAudio,
  transcribeAudioBuffer,
} from './voiceRuntime';
import { getVoiceInstallationStatus, installVoiceEngineRuntime } from './voiceInstaller';
import {
  connectVoiceToProject,
  getVoiceServerStatus,
  startVoiceServer,
  stopVoiceServer,
} from './voiceServerRuntime';

function decodeHeaderValue(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (!/%[0-9A-Fa-f]{2}/.test(trimmed)) return trimmed;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

interface HFModelRaw {
  id: string;
  author?: string;
  downloads?: number;
  likes?: number;
  tags?: string[];
  lastModified?: string;
}

interface HFSiblingRaw {
  rfilename: string;
  size?: number;
  lfs?: {
    sha256?: string;
    size?: number;
  };
}

interface HFModelDetailRaw extends HFModelRaw {
  siblings?: HFSiblingRaw[];
  cardData?: {
    license?: string | string[];
  };
}

const searchCache = new Map<string, { ts: number; data: unknown }>();
const detailCache = new Map<string, { ts: number; data: unknown }>();
const CACHE_TTL_MS = 1000 * 60 * 3;

function extractLicense(tags: string[] = [], cardLicense?: string | string[]): string {
  if (typeof cardLicense === 'string' && cardLicense.trim()) {
    return cardLicense;
  }
  if (Array.isArray(cardLicense) && cardLicense.length > 0) {
    return cardLicense[0];
  }
  const licenseTag = tags.find((t) => t.startsWith('license:'));
  return licenseTag ? licenseTag.replace('license:', '') : 'open-weights';
}

function inferQuantizations(tags: string[] = [], id: string): string[] {
  const known = ['Q4_K_M', 'Q5_K_M', 'Q6_K', 'Q8_0', 'IQ4_XS'];
  const upperId = id.toUpperCase();
  const matched = known.filter((q) => upperId.includes(q) || tags.some((t) => t.toUpperCase().includes(q)));
  return matched.length > 0 ? matched : ['Q4_K_M', 'Q5_K_M'];
}

function estimateParamsBillions(id: string): number {
  const match = id.match(/(\d+(?:\.\d+)?)\s*[bB](?![a-zA-Z])/);
  if (match) {
    const val = parseFloat(match[1]);
    if (!Number.isNaN(val) && val > 0 && val <= 200) return val;
  }
  return 7;
}

export function createApiApp(
  rootDir: string = process.cwd(),
  options: { allowBrowserDevBootstrap?: boolean } = {},
): express.Express {
  const browserDevBootstrapDisabled =
    process.env.ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP?.trim().toLowerCase() === 'false';
  const allowBrowserDevBootstrap =
    options.allowBrowserDevBootstrap === true &&
    process.env.NODE_ENV !== 'production' &&
    !browserDevBootstrapDisabled;
  const app = express();
  const moduleInitPromise = ensureModuleSystemReady({
    modulesDir: ensureOneCoreDirs().modulesDir,
    builtinModules: BUILTIN_SERVER_MODULES,
    connectedUiNavIds: BUILTIN_UI_NAV_IDS,
    connectedServerKeys: listBuiltinServerKeys(BUILTIN_SERVER_MODULES),
  }).catch((error) => {
    console.error('[ModuleSystem] Failed to initialize module system:', error);
    return undefined;
  });
  try {
    syncGlobalStructureFromPortableFiles();
  } catch (error) {
    console.error('[StructureConfig] Failed to sync portable structure files:', error);
  }
  recordAgentEvent({
    category: 'system',
    level: 'info',
    status: 'info',
    title: 'Инициализация серверного API',
    summary: 'Серверный API OneCoreAI инициализирован',
    source: 'server',
  });
  const tauriOrigins = new Set(['tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost']);
  const designerDevOrigins = new Set(['http://127.0.0.1:4174']);
  const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1']);
  const apiSessions = new Map<string, { expiresAt: number; scope: 'full' | 'designer' }>();
  const API_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
  const configuredApiToken = process.env.ONECORE_API_TOKEN?.trim() || undefined;
  const approvalTickets = createApprovalTicketRegistry();
  const hashApprovalAction = (req: express.Request): string => {
    const canonicalize = (value: unknown): string => {
      if (Buffer.isBuffer(value)) {
        return JSON.stringify({
          binarySha256: crypto.createHash('sha256').update(value).digest('hex'),
        });
      }
      if (Array.isArray(value)) {
        return `[${value.map(canonicalize).join(',')}]`;
      }
      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        const entries = Object.keys(record)
          .sort()
          .filter((key) => !(value === req.body && key === 'approvalTicket'))
          .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`);
        return `{${entries.join(',')}}`;
      }
      return JSON.stringify(value) ?? 'null';
    };

    const action = {
      method: req.method.toUpperCase(),
      path: req.path,
      query: req.query,
      body: req.body,
    };
    return crypto.createHash('sha256').update(canonicalize(action)).digest('hex');
  };
  const moduleApprovalPreviewHandlers: Array<(req: express.Request) => BuiltinApprovalPreview | undefined> = [];
  const buildApprovalPreview = (
    req: express.Request,
  ): { title: string; details: string[] } | undefined => {
    const body = req.body && typeof req.body === 'object'
      ? req.body as Record<string, unknown>
      : {};
    const text = (key: string, fallback: string, limit = 180): string => {
      const value = body[key];
      return typeof value === 'string' && value.trim()
        ? normalizeApprovalResource(value.trim()).slice(0, limit)
        : fallback;
    };
    if (
      req.path === '/api/repo-sync/check' ||
      req.path === '/api/repo-sync/pull' ||
      req.path === '/api/repo-sync/push'
    ) {
      const target = body.targetType === 'project' ? 'Проект' : 'Приложение';
      const details = [
        `Назначение: ${target}`,
        `Репозиторий: ${text('repo', 'из сохранённых настроек')}`,
        `Ветка: ${text('branch', 'из сохранённых настроек')}`,
      ];

      if (req.path === '/api/repo-sync/check') {
        return { title: 'Проверить синхронизацию с GitHub', details };
      }
      if (req.path === '/api/repo-sync/pull') {
        const strategy = body.strategy === 'rebase-stash' || body.strategy === 'overwrite-from-remote'
          ? body.strategy
          : 'ff-only';
        details.push(`Стратегия получения: ${strategy}`);
        if (strategy === 'overwrite-from-remote') {
          details.push('Локальные файлы могут быть перезаписаны');
        }
        return { title: 'Получить изменения из GitHub', details };
      }

      details.push(`Сообщение коммита: ${text('commitMessage', 'автоматическое')}`);
      details.push(`Принудительная отправка: ${body.forcePush === true ? 'да' : 'нет'}`);
      return { title: 'Отправить изменения в GitHub', details };
    }

    const localModelLoadMatch = req.path.match(/^\/api\/models\/local\/([^/]+)\/load$/);
    if (localModelLoadMatch && req.method === 'POST') {
      return {
        title: 'Загрузить GGUF-модель и запустить llama-server',
        details: [
          `Модель ID: ${normalizeApprovalResource(decodeURIComponent(localModelLoadMatch[1]))}`,
          'Модель будет активирована, а llama-server запущен или переключён на неё',
        ],
      };
    }

    const llamaCppActions: Record<string, { title: string; details: string[] }> = {
      '/api/models/llama-cpp/start': {
        title: 'Запустить локальный llama-server',
        details: ['Будет запущен настроенный runtime и активная GGUF-модель'],
      },
      '/api/models/llama-cpp/stop': {
        title: 'Остановить локальный llama-server',
        details: ['Активный inference runtime будет остановлен'],
      },
      '/api/models/llama-cpp/download': {
        title: 'Скачать runtime llama.cpp',
        details: ['Будут загружены исполняемые файлы runtime для этой системы'],
      },
      '/api/models/llama-cpp/download/remove': {
        title: 'Удалить загруженный архив llama.cpp',
        details: ['Будет удалён локальный архив runtime'],
      },
      '/api/models/llama-cpp/uninstall': {
        title: 'Удалить установленный runtime llama.cpp',
        details: ['Локальные файлы установленного runtime будут удалены'],
      },
      '/api/models/llama-cpp/install': {
        title: 'Установить runtime llama.cpp',
        details: ['Будет установлен локальный runtime из подготовленного пакета'],
      },
    };
    if (req.path === '/api/models/llama-cpp/archive') {
      const archiveName = decodeHeaderValue(req.header('X-Archive-Name')).slice(0, 180) || 'имя не указано';
      return {
        title: 'Установить загруженный архив llama.cpp',
        details: [
          `Архив: ${archiveName}`,
          'Содержимое архива будет распаковано в папку runtime',
        ],
      };
    }
    if (llamaCppActions[req.path]) return llamaCppActions[req.path];

    const localAppMatch = req.path.match(/^\/api\/models\/local-apps\/([^/]+)\/download$/);
    if (localAppMatch) {
      return {
        title: 'Скачать установщик локального AI-приложения',
        details: [`Приложение: ${localAppMatch[1].slice(0, 100)}`],
      };
    }
    if (req.path === '/api/models/download') {
      return {
        title: 'Скачать локальную модель',
        details: [
          `Модель: ${text('repoId', text('filename', 'идентификатор из формы', 120), 120)}`,
          'Источник и параметры загрузки будут обработаны сервером',
        ],
      };
    }
    if (req.path === '/api/models/ollama/pull') {
      return {
        title: 'Загрузить модель через Ollama',
        details: [`Модель: ${text('modelName', 'имя не указано', 120)}`],
      };
    }
    if (req.path === '/api/models/import') {
      return {
        title: 'Импортировать локальную модель',
        details: [`Файл: ${text('filePath', 'путь не указан', 240)}`],
      };
    }
    const modelActionMatch = req.path.match(/^\/api\/models\/local\/([^/]+)$/);
    if (modelActionMatch && req.method === 'DELETE') {
      return {
        title: 'Удалить локальную модель',
        details: [`Модель ID: ${modelActionMatch[1].slice(0, 120)}`],
      };
    }
    const activationMatch = req.path.match(/^\/api\/models\/local\/([^/]+)\/activate$/);
    if (activationMatch) {
      return {
        title: 'Активировать локальную модель',
        details: [`Модель ID: ${activationMatch[1].slice(0, 120)}`],
      };
    }
    const modelDownloadActionMatch = req.path.match(/^\/api\/models\/download\/([^/]+)\/(pause|resume)$/);
    if (modelDownloadActionMatch) {
      return {
        title: modelDownloadActionMatch[2] === 'pause' ? 'Приостановить загрузку модели' : 'Продолжить загрузку модели',
        details: [`Загрузка ID: ${modelDownloadActionMatch[1].slice(0, 120)}`],
      };
    }

    const projectRouteMatch = req.path.match(/^\/api\/projects\/([^/]+)(?:\/(.*))?$/);
    if (projectRouteMatch) {
      const projectId = normalizeApprovalResource(projectRouteMatch[1]);
      const projectRoute = projectRouteMatch[2] ?? '';
      if (req.method === 'DELETE' && !projectRoute) {
        const projectName = getProjectById(projectRouteMatch[1])?.name;
        return {
          title: 'Удалить запись проекта',
          details: [
            `Проект: ${normalizeApprovalResource(projectName || projectId)}`,
            'Рабочая папка проекта не удаляется',
          ],
        };
      }
      if (req.method === 'PUT' && projectRoute === 'file') {
        return {
          title: 'Записать файл проекта',
          details: [
            `Проект ID: ${projectId}`,
            `Путь из запроса (будет проверен сервером): ${text('path', 'не указан', 240)}`,
          ],
        };
      }
      if (projectRoute === 'models/memory') {
        return {
          title: req.method === 'DELETE' ? 'Удалить модель из памяти проекта' : 'Добавить модель в память проекта',
          details: [
            `Проект ID: ${projectId}`,
            `Модель: ${text(req.method === 'DELETE' ? 'localPath' : 'modelId', 'не указана', 180)}`,
          ],
        };
      }
      if (req.method === 'POST' && projectRoute === 'exec') {
        return {
          title: 'Запустить команду проекта',
          details: [
            `Проект ID: ${projectId}`,
            `Команда из запроса (будет проверена сервером): ${text('command', 'не указана', 240)}`,
          ],
        };
      }
      if (req.method === 'POST' && projectRoute === 'git') {
        return {
          title: 'Выполнить Git-операцию проекта',
          details: [
            `Проект ID: ${projectId}`,
            `Операция: ${text('action', 'не указана', 80)}`,
            ...(body.action === 'commit' ? [`Сообщение коммита: ${text('message', 'не указано', 180)}`] : []),
          ],
        };
      }
      if (req.method === 'POST' && projectRoute === 'undo') {
        return { title: 'Откатить последнее изменение файла проекта', details: [`Проект ID: ${projectId}`] };
      }
      if (req.method === 'POST' && projectRoute === 'task' && body.prompt === '/undo') {
        return { title: 'Откатить последнее изменение файла проекта', details: [`Проект ID: ${projectId}`] };
      }
      if (req.method === 'POST' && projectRoute === 'tasks/apply-agent-proposal') {
        const createCount = Array.isArray(body.createTasks) ? body.createTasks.length : 0;
        const updateCount = Array.isArray(body.updateTasks) ? body.updateTasks.length : 0;
        return {
          title: 'Применить подтверждённое предложение задач',
          details: [
            `Проект ID: ${projectId}`,
            `Новые задачи: ${createCount}; обновления: ${updateCount}`,
            'Содержимое предложения также показано в карточке задач',
          ],
        };
      }
    }

    if (req.path === '/api/ssh/test') {
      return {
        title: 'Проверить SSH-подключение',
        details: [
          `Хост: ${text('hostName', text('host', 'не указан', 160), 160)}`,
          `Пользователь: ${text('user', 'не указан', 100)}`,
          `Удалённый путь: ${text('remotePath', '/tmp', 180)}`,
          'Ключ и пароль в подтверждение не включаются',
        ],
      };
    }
    if (req.path === '/api/github/verify') {
      return {
        title: 'Проверить доступ к GitHub',
        details: [`Репозиторий из запроса: ${text('repo', 'не указан', 160)}`],
      };
    }
    if (req.path === '/api/mcp/inspect') {
      let endpointHost = 'не указан';
      if (typeof body.endpoint === 'string') {
        try {
          const endpoint = new URL(body.endpoint);
          endpointHost = `${endpoint.protocol}//${endpoint.host}`;
        } catch {
          endpointHost = 'адрес из запроса (будет проверен сервером)';
        }
      }
      return {
        title: 'Подключиться к MCP-серверу для инспекции',
        details: [
          `Транспорт: ${body.transport === 'stdio' ? 'stdio' : 'HTTP'}`,
          `Сервер: ${normalizeApprovalResource(endpointHost)}`,
          'Секреты и параметры URL не показываются',
        ],
      };
    }
    if (req.path === '/api/fs/mkdir') {
      return {
        title: 'Создать папку',
        details: [
          `Родительский путь из запроса: ${text('parentDir', 'не указан', 180)}`,
          `Имя папки из запроса: ${text('name', 'не указано', 120)}`,
          'Путь будет проверен сервером до создания',
        ],
      };
    }
    if (req.path === '/api/intelligence/playbook/run') {
      const playbook = body.playbook && typeof body.playbook === 'object'
        ? body.playbook as Record<string, unknown>
        : {};
      const playbookId = typeof playbook.id === 'string'
        ? normalizeApprovalResource(playbook.id).slice(0, 100)
        : body.playbookId === 'playbook.code_audit' || body.useBuiltinCodeAudit === true
          ? 'playbook.code_audit'
          : body.useBuiltin === true || body.playbook === undefined
            ? 'builtin-linear-audit'
            : 'custom-playbook';
      return {
        title: 'Запустить Playbook',
        details: [
          `Playbook: ${playbookId}`,
          `Проект ID: ${text('projectId', 'контекст без проекта', 120)}`,
          'Playbook проходит серверную валидацию перед выполнением',
        ],
      };
    }
    const playbookCancelMatch = req.path.match(/^\/api\/intelligence\/playbook\/runs\/([^/]+)\/cancel$/);
    if (playbookCancelMatch) {
      return {
        title: 'Отменить выполнение Playbook',
        details: [`Запуск ID: ${normalizeApprovalResource(playbookCancelMatch[1])}`],
      };
    }
    if (req.path === '/api/intelligence/skills/import') {
      return {
        title: 'Импортировать навык в карантин (Skill Registry)',
        details: [
          `Идентификатор: ${text('skillId', 'автоопределение из SKILL.md', 80)}`,
          `Источник: ${text('sourceUri', 'local-markdown', 120)}`,
          'Импортированный навык помещается строго в quarantined (untrusted)',
        ],
      };
    }
    const skillManageMatch = req.path.match(/^\/api\/intelligence\/skills\/([^/]+)\/(approve|revoke)$/);
    if (skillManageMatch) {
      return {
        title: skillManageMatch[2] === 'approve' ? 'Утвердить навык в Skill Registry' : 'Отозвать навык в Skill Registry',
        details: [
          `Навык ID: ${normalizeApprovalResource(skillManageMatch[1])}`,
          `Рецензент: ${text('reviewer', 'human.operator', 80)}`,
        ],
      };
    }
    if (req.path === '/api/gateway/keys') {
      return {
        title: 'Создать API-ключ внешнего OpenAI-шлюза',
        details: [
          `Имя ключа: ${text('name', 'External Client', 80)}`,
          'Секретный ключ будет показан один раз после создания',
        ],
      };
    }
    const gatewayRevokeMatch = req.path.match(/^\/api\/gateway\/keys\/([^/]+)\/revoke$/);
    if (gatewayRevokeMatch) {
      return {
        title: 'Отозвать API-ключ внешнего OpenAI-шлюза',
        details: [`Ключ ID: ${normalizeApprovalResource(gatewayRevokeMatch[1])}`],
      };
    }
    if (req.path === '/api/designer/navigation/move-item') {
      const itemId = typeof body.itemId === 'string' ? body.itemId : '';
      const targetGroupId = typeof body.targetGroupId === 'string' ? body.targetGroupId : '';
      const binding = BUILTIN_NAVIGATION_REGISTRY.find((item) => item.id === itemId);
      const current = readConfigurationDocument({ type: 'global' });
      const navigation = current?.config.navigation;
      const layout = navigation === undefined
        ? createDefaultNavigationLayout()
        : navigation as unknown as NavigationLayoutConfig;
      const sourceGroup = layout.groups.find((group) => group.items.some((item) => item.id === itemId));
      const targetGroup = layout.groups.find((group) => group.id === targetGroupId);
      const item = sourceGroup?.items.find((candidate) => candidate.id === itemId);
      if (!binding || !sourceGroup || !targetGroup || !item) return undefined;
      return {
        title: 'Переместить страницу в другую группу',
        details: [
          `Страница: ${item.label} (${itemId})`,
          `Группа: ${sourceGroup.label} → ${targetGroup.label}`,
          `Позиция в целевой группе: ${targetGroup.items.length + 1}`,
          `Ожидаемая ревизия: ${text('expectedRevision', 'не указана', 32)}`,
        ],
      };
    }
    if (req.path === '/api/designer/configuration/apply') {
      const draft = body.draft && typeof body.draft === 'object'
        ? body.draft as Record<string, unknown>
        : {};
      const scope = draft.scope && typeof draft.scope === 'object'
        ? draft.scope as Record<string, unknown>
        : {};
      return {
        title: 'Применить конфигурацию Designer',
        details: [
          `Область: ${scope.type === 'project' ? `проект ${normalizeApprovalResource(String(scope.projectId ?? 'не указан'))}` : 'глобальная'}`,
          'Содержимое конфигурации можно проверить в окне Designer; сервер проверит схему и ревизию',
        ],
      };
    }
    if (req.path === '/api/designer/configuration/restore') {
      return {
        title: 'Восстановить ревизию конфигурации Designer',
        details: [
          `Целевая ревизия: ${text('targetRevision', 'не указана', 80)}`,
          `Ожидаемая текущая ревизия: ${text('expectedCurrentRevision', 'не указана', 80)}`,
        ],
      };
    }
    if (req.path === '/api/agents/profi/activate') {
      return {
        title: 'Активировать режим PROFI',
        details: ['Будет запрошено повышение полномочий после серверной проверки трёх этапов подтверждения'],
      };
    }
    if (req.path === '/api/agents/god-confirm') {
      return {
        title: body.decision === 'reject' ? 'Отклонить критическое действие' : 'Подтвердить критическое действие',
        details: [`Подтверждение ID: ${text('confirmationId', 'не указано', 120)}`],
      };
    }
    if (req.path === '/api/agents/team-run') {
      const roles = Array.isArray(body.requestedRoles)
        ? body.requestedRoles
            .filter((role): role is string => typeof role === 'string')
            .map((role) => normalizeApprovalResource(role).slice(0, 80))
            .slice(0, 8)
        : [];
      return {
        title: 'Запустить командную работу агентов',
        details: [
          `Проект ID: ${text('projectId', 'контекст без проекта', 120)}`,
          `Роли: ${roles.length ? roles.join(', ') : 'автоматический выбор'}`,
          'Цель и контекст остаются в запросе и не копируются в журнал подтверждений',
        ],
      };
    }
    if (req.path === '/api/gateway/telegram/verify') {
      return {
        title: 'Проверить Telegram-бота',
        details: ['Сервер использует сохранённый токен; токен не показывается в подтверждении'],
      };
    }
    if (req.path === '/api/voice/status/probe') {
      return {
        title: 'Проверить голосовые endpoint’ы с Vault credentials',
        details: [
          'Сервер проверит настроенные STT/TTS endpoint’ы и может передать им сохранённые в Vault ключи',
          'Аудио и текст запроса не отправляются; адреса endpoint’ов и ключи не копируются в подтверждение',
        ],
      };
    }
    if (req.path === '/api/voice/models/download') {
      return {
        title: 'Скачать голосовую модель',
        details: [
          `Тип: ${text('kind', 'не указан', 24)}`,
          `Модель: ${text('name', text('catalogId', text('filename', 'не указана', 120), 120), 120)}`,
          'URL загрузки и ключи не отображаются',
        ],
      };
    }
    if (req.path === '/api/voice/models/import') {
      return {
        title: 'Импортировать локальную голосовую модель',
        details: [
          `Тип: ${text('kind', 'tts', 24)}`,
          `Файл из запроса (будет проверен сервером): ${text('filePath', 'не указан', 220)}`,
        ],
      };
    }
    const voiceDownloadMatch = req.path.match(/^\/api\/voice\/models\/download\/([^/]+)\/(pause|resume)$/);
    if (voiceDownloadMatch) {
      return {
        title: voiceDownloadMatch[2] === 'pause' ? 'Приостановить загрузку голосовой модели' : 'Продолжить загрузку голосовой модели',
        details: [`Модель ID: ${normalizeApprovalResource(voiceDownloadMatch[1])}`],
      };
    }
    const voiceModelMatch = req.path.match(/^\/api\/voice\/models\/([^/]+)$/);
    if (voiceModelMatch && req.method === 'DELETE') {
      return {
        title: 'Удалить голосовую модель',
        details: [`Модель ID: ${normalizeApprovalResource(voiceModelMatch[1])}`],
      };
    }
    const voiceSecretMatch = req.path.match(/^\/api\/voice\/secrets\/([^/]+)$/);
    if (voiceSecretMatch) {
      return {
        title: 'Удалить голосовой ключ из хранилища',
        details: [`Тип секрета: ${normalizeApprovalResource(voiceSecretMatch[1])}`],
      };
    }
    if (req.path === '/api/voice/stt' || req.path === '/api/voice/tts') {
      return {
        title: req.path.endsWith('/stt') ? 'Распознать речь из аудио' : 'Синтезировать голосовое аудио',
        details: ['Аудио и текстовое содержимое не копируются в подтверждение'],
      };
    }
    if (req.path === '/api/voice/runtime/install') {
      return {
        title: 'Установить голосовой runtime',
        details: [`Движок из запроса (будет проверен сервером): ${text('engine', 'не указан', 24)}`],
      };
    }
    if (req.path === '/api/voice/server/start' || req.path === '/api/voice/server/stop') {
      return {
        title: req.path.endsWith('/start') ? 'Запустить голосовой сервер' : 'Остановить голосовой сервер',
        details: ['Будут изменены состояние локального runtime и его процесс'],
      };
    }
    if (req.path === '/api/voice/project/connect') {
      return {
        title: 'Подключить проект к голосовому runtime',
        details: [
          `Проект ID: ${text('projectId', 'активный проект', 120)}`,
          `Порт: ${typeof body.port === 'number' ? body.port : 'порт по умолчанию'}`,
        ],
      };
    }
    if (req.path === '/api/occ/config') {
      return {
        title: 'Сохранить конфигурацию One Core Construct',
        details: [
          'Будут обновлены переопределения ролей, лимиты оркестрации и настройки отображения UI/журнала',
          'Предыдущее состояние будет сохранено в истории изменений OCC для отката',
        ],
      };
    }
    if (req.path === '/api/occ/file') {
      return {
        title: 'Записать файл через One Core Construct',
        details: [
          `Файл: ${text('path', 'не указан', 220)}`,
          'Перед записью будет сохранена резервная копия в истории OCC',
        ],
      };
    }
    const occRecMatch = req.path.match(/^\/api\/occ\/recommendations\/([^/]+)\/apply$/);
    if (occRecMatch) {
      return {
        title: 'Применить рекомендацию One Core Construct',
        details: [`Рекомендация ID: ${normalizeApprovalResource(occRecMatch[1])}`],
      };
    }
    const occRollbackMatch = req.path.match(/^\/api\/occ\/history\/([^/]+)\/rollback$/);
    if (occRollbackMatch) {
      return {
        title: 'Выполнить откат изменения One Core Construct',
        details: [`Запись истории ID: ${normalizeApprovalResource(occRollbackMatch[1])}`],
      };
    }
    const moduleToggleMatch = req.path.match(/^\/api\/modules\/([^/]+)\/(enable|disable)$/);
    if (moduleToggleMatch) {
      const targetModuleId = normalizeApprovalResource(decodeURIComponent(moduleToggleMatch[1]));
      const enableTarget = moduleToggleMatch[2] === 'enable';
      return {
        title: enableTarget ? 'Включить встроенный модуль' : 'Отключить встроенный модуль',
        details: [
          `Модуль: ${targetModuleId}`,
          enableTarget
            ? 'Будут активированы UI, серверные маршруты, инструменты и конфигурация модуля'
            : 'UI, серверные маршруты и инструменты модуля будут отключены без удаления пользовательских данных',
        ],
      };
    }
    const moduleConfigMatch = req.path.match(/^\/api\/modules\/([^/]+)\/config\/([^/]+)$/);
    if (moduleConfigMatch && req.method === 'PATCH') {
      return {
        title: 'Изменить конфигурацию модуля',
        details: [
          `Модуль: ${normalizeApprovalResource(decodeURIComponent(moduleConfigMatch[1]))}`,
          `Пространство настроек: ${normalizeApprovalResource(decodeURIComponent(moduleConfigMatch[2]))}`,
        ],
      };
    }
    if (req.path === '/api/storage/paths') {
      return {
        title: 'Изменить пути хранения данных',
        details: [
          ...(typeof req.body?.dataRoot === 'string' && req.body.dataRoot.trim()
            ? [`Корневой каталог: ${normalizeApprovalResource(req.body.dataRoot)}`]
            : []),
          'Изменение вступит в силу после перезапуска приложения',
        ],
      };
    }
    const secIntegrationMatch = req.path.match(/^\/api\/security\/integrations\/([^/]+)\/([^/]+)$/);
    if (secIntegrationMatch) {
      return {
        title: req.method === 'DELETE' ? 'Удалить секрет интеграции' : 'Сохранить секрет интеграции',
        details: [
          `Тип: ${normalizeApprovalResource(secIntegrationMatch[1])}`,
          `Идентификатор: ${normalizeApprovalResource(secIntegrationMatch[2])}`,
        ],
      };
    }
    const secProviderKeyMatch = req.path.match(/^\/api\/security\/providers\/([^/]+)\/key$/);
    if (secProviderKeyMatch) {
      return {
        title: req.method === 'DELETE' ? 'Удалить API-ключ провайдера' : 'Сохранить API-ключ провайдера',
        details: [
          `Провайдер: ${normalizeApprovalResource(secProviderKeyMatch[1])}`,
          ...(req.query.scope === 'subagent' ? ['Контур: субагенты'] : ['Контур: основной провайдер']),
        ],
      };
    }
    for (const previewHandler of moduleApprovalPreviewHandlers) {
      const preview = previewHandler(req);
      if (preview) return preview;
    }
    return undefined;
  };
  const requireSideEffectApproval = (
    req: express.Request,
    res: express.Response,
    scope: SideEffectPermissionScope,
    resource: string,
  ): boolean => {
    const effectiveResource = normalizeApprovalResource(resource) || scope;
    const sessionPrincipal =
      typeof res.locals.oneCoreSessionPrincipal === 'string' && res.locals.oneCoreSessionPrincipal
        ? res.locals.oneCoreSessionPrincipal
        : 'anonymous';
    const rawTicket =
      req.header('X-OneCore-Approval-Ticket') ??
      (typeof req.body?.approvalTicket === 'string' ? req.body.approvalTicket : undefined);
    const ticketResult = approvalTickets.consume({
      ticket: rawTicket,
      sessionPrincipal,
      scope,
      resource: effectiveResource,
      actionHash: hashApprovalAction(req),
    });
    const decision = evaluateSideEffectApproval({
      approved: ticketResult.ok,
      scope,
      resource: effectiveResource,
    });
    const summary = ticketResult.ok
      ? 'Побочное действие подтверждено одноразовым серверным тикетом'
      : ticketResult.reason === 'replayed'
        ? 'Побочное действие отклонено: повторное использование одноразового тикета'
        : 'Побочное действие отклонено: требуется одноразовый тикет подтверждения';
    recordAgentEvent({
      category: 'tool',
      level: decision.allowed ? 'info' : 'warning',
      status: decision.allowed ? 'completed' : 'failed',
      title: 'Permission Manager',
      summary,
      source: 'permission-manager',
      details: {
        actor: decision.actor,
        scope: decision.scope,
        resource: decision.resource,
        decision: decision.allowed ? 'approved' : 'denied',
        reason: ticketResult.ok ? 'ticket_consumed' : ticketResult.reason,
        decidedAt: decision.decidedAt,
      },
    });
    if (!ticketResult.ok) {
      const challenge = ticketResult.reason === 'replayed'
        ? undefined
        : approvalTickets.createChallenge({
            sessionPrincipal,
            scope,
            resource: effectiveResource,
            actionHash: hashApprovalAction(req),
          });
      if (ticketResult.reason === 'replayed') {
        res.status(409).json({
          ok: false,
          code: 'approval_ticket_replayed',
          reason: ticketResult.reason,
          error: 'Одноразовый тикет подтверждения уже использован. Запросите новое подтверждение действия пользователем.',
          permission: decision,
        });
        return false;
      }
      res.status(403).json({
        ok: false,
        code: 'approval_required',
        reason: ticketResult.reason,
        error: 'Требуется явное подтверждение действия пользователем (одноразовый тикет).',
        challenge: {
          scope,
          resource: effectiveResource,
          challengeId: challenge?.challengeId,
          preview: buildApprovalPreview(req),
        },
        permission: decision,
      });
      return false;
    }
    return true;
  };
  const hashApiSession = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

  app.use((req, res, next) => {
    const requestHost = req.hostname.toLowerCase();
    const strictLoopback =
      process.env.ONECORE_STRICT_LOOPBACK === 'true' || allowBrowserDevBootstrap;
    if (strictLoopback && !loopbackHosts.has(requestHost)) {
      res.status(403).json({ ok: false, error: 'The local OneCore API only accepts loopback hosts' });
      return;
    }

    const effectiveHostHeader = (req.header('x-forwarded-host') || req.header('host') || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const origin = req.header('Origin');
    const fetchSite = req.header('Sec-Fetch-Site');
    const isTauriOrigin = origin ? tauriOrigins.has(origin) : false;
    const isDesignerDevOrigin =
      allowBrowserDevBootstrap &&
      Boolean(origin && designerDevOrigins.has(origin));
    let isAllowedOrigin = isTauriOrigin || isDesignerDevOrigin;

    const matchesRequestAuthority = (parsed: URL): boolean => {
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (parsed.username || parsed.password) return false;
      if (effectiveHostHeader && parsed.host.toLowerCase() === effectiveHostHeader) {
        return true;
      }
      const authorityPort = parsed.port
        ? Number(parsed.port)
        : parsed.protocol === 'https:'
          ? 443
          : 80;
      return parsed.hostname.toLowerCase() === requestHost && authorityPort === req.socket.localPort;
    };

    if (origin && !isTauriOrigin && !isDesignerDevOrigin) {
      try {
        const parsedOrigin = new URL(origin);
        const isBrowserSameOrigin =
          fetchSite === 'same-origin' &&
          (parsedOrigin.protocol === 'http:' || parsedOrigin.protocol === 'https:') &&
          !parsedOrigin.username &&
          !parsedOrigin.password;
        isAllowedOrigin = matchesRequestAuthority(parsedOrigin) || isBrowserSameOrigin;
      } catch {
        isAllowedOrigin = false;
      }
    }

    if (origin && !isAllowedOrigin) {
      res.status(403).json({ ok: false, error: 'Origin is not allowed to access the local OneCore API' });
      return;
    }

    let isTrustedClient = Boolean(origin && isAllowedOrigin);
    if (!origin) {
      if (fetchSite === 'same-origin') {
        isTrustedClient = true;
      } else {
        const referer = req.header('Referer');
        if (referer) {
          try {
            const parsedReferer = new URL(referer);
            isTrustedClient =
              tauriOrigins.has(parsedReferer.origin) || matchesRequestAuthority(parsedReferer);
          } catch {
            isTrustedClient = false;
          }
        }
      }
    }
    res.locals.oneCoreTrustedClient = isTrustedClient;

    if (
      req.path.startsWith('/api') &&
      fetchSite &&
      fetchSite !== 'same-origin' &&
      fetchSite !== 'none' &&
      !isTauriOrigin &&
      !isDesignerDevOrigin
    ) {
      res.status(403).json({ ok: false, error: 'Cross-site requests are not allowed' });
      return;
    }

    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-OneCore-Approval-Ticket, X-Archive-Name, X-OneCore-Operation-Id, X-OneCore-Message-Id, X-OneCore-Session-Id, X-OneCore-Project-Id, X-OneCore-Agent-Name',
      );
      if (req.header('Access-Control-Request-Private-Network') === 'true') {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
    }

    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });
  app.use(express.json({ limit: '5mb' }));

  app.use('/api', (req, res, next) => {
    if (
      (req.path === '/auth/session' && req.method === 'GET') ||
      (req.path === '/designer/session' && req.method === 'POST') ||
      (req.path === '/health' && req.method === 'GET')
    ) {
      next();
      return;
    }

    const authorization = req.header('Authorization') ?? '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    const tokenMatchesConfiguredSecret = Boolean(
      configuredApiToken &&
      token.length === configuredApiToken.length &&
      crypto.timingSafeEqual(Buffer.from(token), Buffer.from(configuredApiToken)),
    );
    const tokenHash = token ? hashApiSession(token) : '';
    const apiSession = tokenHash ? apiSessions.get(tokenHash) : undefined;
    const sessionIsValid = Boolean(apiSession && apiSession.expiresAt > Date.now());

    if (configuredApiToken && tokenMatchesConfiguredSecret) {
      res.locals.oneCoreSessionPrincipal = `configured:${tokenHash}`;
      res.locals.oneCoreSessionScope = 'full';
      next();
      return;
    }

    if (!sessionIsValid || !apiSession) {
      if (tokenHash && apiSession) apiSessions.delete(tokenHash);
      res.status(401).json({ ok: false, error: 'Требуется действующая сессия OneCoreAI' });
      return;
    }

    res.locals.oneCoreSessionPrincipal = `session:${tokenHash}`;
    res.locals.oneCoreSessionScope = apiSession.scope;

    const isDesignerConfigurationRoute =
      (req.method === 'GET' && [
        '/designer/registry',
        '/designer/theme.css',
        '/designer/configuration',
        '/designer/configuration/history',
      ].includes(req.path)) ||
      (req.method === 'POST' && [
        '/designer/navigation/validate',
        '/designer/blocks/validate-move',
        '/designer/appearance/validate',
        '/designer/layout/validate',
        '/designer/configuration/drafts',
        '/designer/configuration/apply',
        '/designer/configuration/restore',
        '/approvals/tickets',
      ].includes(req.path));
    if (apiSession.scope === 'designer' && !isDesignerConfigurationRoute) {
      res.status(403).json({ ok: false, error: 'Сессия Designer не имеет доступа к этому API-разделу' });
      return;
    }
    next();
  });

  app.post('/api/designer/session', (req, res) => {
    const origin = req.header('Origin');
    if (!origin || (!tauriOrigins.has(origin) && !(allowBrowserDevBootstrap && designerDevOrigins.has(origin))) || res.locals.oneCoreTrustedClient !== true) {
      res.status(403).json({ ok: false, error: 'Связать Designer можно только из доверенного desktop-приложения' });
      return;
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const sessionExpiresAt = now + API_SESSION_TTL_MS;
    apiSessions.set(hashApiSession(token), { expiresAt: sessionExpiresAt, scope: 'designer' });
    while (apiSessions.size > 256) {
      const oldest = apiSessions.keys().next().value;
      if (!oldest) break;
      apiSessions.delete(oldest);
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, token, expiresAt: new Date(sessionExpiresAt).toISOString() });
  });

  app.get('/api/auth/session', (_req, res) => {
    if (configuredApiToken) {
      res.status(403).json({ ok: false, error: 'Выпуск сессий выполняется через нативный интерфейс приложения' });
      return;
    }
    if (!allowBrowserDevBootstrap) {
      res.status(403).json({
        ok: false,
        error: 'Браузерный dev-bootstrap отключён. Используйте desktop-клиент с нативной API-сессией.',
      });
      return;
    }
    if (res.locals.oneCoreTrustedClient !== true) {
      res.status(403).json({ ok: false, error: 'Сессия доступна только доверенному приложению OneCoreAI' });
      return;
    }

    const now = Date.now();
    for (const [sessionHash, session] of apiSessions) {
      if (session.expiresAt <= now) apiSessions.delete(sessionHash);
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = now + API_SESSION_TTL_MS;
    apiSessions.set(hashApiSession(token), { expiresAt, scope: 'full' });
    while (apiSessions.size > 256) {
      const oldest = apiSessions.keys().next().value;
      if (!oldest) break;
      apiSessions.delete(oldest);
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, token, expiresAt: new Date(expiresAt).toISOString() });
  });

  app.use('/api', (req, res, next) => {
    if (req.path === '/agent-journal' || req.path === '/agent-journal/stream' || req.path === '/agent-journal/events' || req.path === '/chats' || req.path === '/health') {
      next();
      return;
    }

    const startedAt = Date.now();
    const route = req.route?.path || req.path;
    const category = req.path.includes('/git')
      ? 'git'
      : req.path.includes('/exec')
        ? 'terminal'
        : req.path.includes('/projects/')
          ? 'project'
          : req.path.includes('/providers/') || req.path.includes('/models')
            ? 'model'
            : req.path.includes('/browser/') || req.path.includes('/github/') || req.path.includes('/ssh/')
              ? 'tool'
              : 'api';
    const projectIdMatch = req.path.match(/^\/projects\/([^/]+)/);
    const projectId = projectIdMatch ? decodeURIComponent(projectIdMatch[1]) : undefined;
    const operationIdPattern = /^[a-zA-Z0-9._:-]{1,120}$/;
    const parentOperationIdHeader = req.headers['x-onecore-operation-id'];
    const messageIdHeader = req.headers['x-onecore-message-id'];
    const sessionIdHeader = req.headers['x-onecore-session-id'];
    const parentOperationId = typeof parentOperationIdHeader === 'string' && operationIdPattern.test(parentOperationIdHeader)
      ? parentOperationIdHeader
      : undefined;
    const messageId = typeof messageIdHeader === 'string' && operationIdPattern.test(messageIdHeader)
      ? messageIdHeader
      : undefined;
    const sessionId = typeof sessionIdHeader === 'string' && operationIdPattern.test(sessionIdHeader)
      ? sessionIdHeader
      : undefined;
    const operationId = beginAgentEvent({
      category,
      level: 'info',
      title: `${req.method} ${route}`,
      summary: 'API-операция выполняется',
      source: 'server',
      projectId,
      parentOperationId,
      sessionId,
      messageId,
      details: {
        method: req.method,
        path: req.path,
        ...(typeof req.body?.model === 'string' ? { model: req.body.model } : {}),
      },
      trace: {
        stageId: 'http-request',
        stageLabel: `${req.method} ${route}`,
        actorType: 'runtime',
        actorId: 'http-router',
        operationKind: 'http',
        stepKind: 'http-single',
        singleStep: true,
        httpMethod: req.method,
        httpPath: req.path,
        ...(projectId
          ? { inputSummary: `Проект: ${projectId}` }
          : typeof req.query?.targetType === 'string'
            ? { inputSummary: `target=${req.query.targetType}` }
            : {}),
      },
    });

    res.locals.operationId = operationId;
    res.locals.parentOperationId = parentOperationId ?? null;
    res.locals.correlationId = parentOperationId ?? operationId;
    res.locals.sessionId = sessionId ?? null;
    res.locals.messageId = messageId ?? null;
    res.locals.isPipelineOperation = false;
    res.locals.httpOutputSummary = '';
    startOperation({
      id: operationId,
      parentOperationId,
      sessionId,
      messageId,
      method: req.method,
      path: req.path,
    });
    res.locals.operationSignal = getOperationSignal(operationId);
    let operationFinalized = false;
    const requestPath = req.originalUrl.split('?')[0];
    const preserveOperationOnDisconnect =
      requestPath === '/api/agents/chat' || requestPath === '/api/agents/team-run';
    const finalizeHttpTrace = (cancelled: boolean, failed: boolean, durationMs: number) => {
      const correlationId = String(res.locals.correlationId ?? operationId);
      const hasChildStages =
        Boolean(res.locals.isPipelineOperation) ||
        readAgentJournal(80).some((ev) => ev.id !== operationId && ev.correlationId === correlationId);
      const customOutput =
        typeof res.locals.httpOutputSummary === 'string' && res.locals.httpOutputSummary.trim()
          ? res.locals.httpOutputSummary.trim()
          : undefined;
      finishAgentEvent(operationId, {
        status: cancelled ? 'cancelled' : failed ? 'failed' : 'completed',
        level: cancelled ? 'warning' : failed ? 'error' : 'info',
        summary: cancelled
          ? 'Операция отменена до завершения'
          : customOutput
            ? `HTTP ${res.statusCode} · ${customOutput}`
            : failed
              ? `HTTP ${res.statusCode}`
              : `HTTP ${res.statusCode} · выполнено`,
        durationMs,
        details: { method: req.method, path: req.path, statusCode: res.statusCode },
        trace: {
          stageId: 'http-request',
          stageLabel: `${req.method} ${route}`,
          actorType: 'runtime',
          actorId: 'http-router',
          operationKind: hasChildStages ? 'pipeline' : 'http',
          stepKind: hasChildStages ? 'http-pipeline' : 'http-single',
          singleStep: !hasChildStages,
          httpMethod: req.method,
          httpPath: req.path,
          statusCode: res.statusCode,
          outputSummary: cancelled
            ? 'Клиент закрыл соединение или отменил операцию'
            : customOutput
              ? `HTTP ${res.statusCode} · ${customOutput} (${durationMs} мс)`
              : `HTTP ${res.statusCode} · ${durationMs} мс`,
        },
      });
    };
    const finalizeHttpOperation = (status: 'completed' | 'failed' | 'cancelled') => {
      if (operationFinalized) return;
      operationFinalized = true;
      try {
        finishOperation(operationId, status);
      } catch (error) {
        console.error(`Failed to persist API operation "${operationId}":`, error);
      }
      const finalStatus = getOperation(operationId)?.status;
      finalizeHttpTrace(finalStatus === 'cancelled', status === 'failed', Date.now() - startedAt);
    };
    res.locals.finalizeOperation = finalizeHttpOperation;
    res.on('finish', () => {
      const failed = res.statusCode >= 400;
      finalizeHttpOperation(failed ? 'failed' : 'completed');
    });
    res.on('close', () => {
      if (operationFinalized || res.writableEnded || preserveOperationOnDisconnect) return;
      finalizeHttpOperation('cancelled');
    });
    runWithAgentOperationContext({
      operationId: parentOperationId ?? operationId,
      parentOperationId: parentOperationId ? undefined : undefined,
      sessionId,
      messageId,
      correlationId: parentOperationId ?? operationId,
    }, next);
  });

  app.post('/api/approvals/tickets', (req, res) => {
    const confirmed = req.body?.confirmed === true;
    const sessionPrincipal =
      typeof res.locals.oneCoreSessionPrincipal === 'string' && res.locals.oneCoreSessionPrincipal
        ? res.locals.oneCoreSessionPrincipal
        : '';
    const sessionScope = res.locals.oneCoreSessionScope === 'designer' ? 'designer' : 'full';

    if (!sessionPrincipal) {
      res.status(401).json({ ok: false, error: 'Требуется действующая сессия OneCoreAI' });
      return;
    }
    if (!confirmed) {
      res.status(403).json({ ok: false, error: 'Для выпуска одноразового тикета требуется подтверждение пользователя.' });
      return;
    }
    const issued = approvalTickets.issue({
      challengeId: req.body?.challengeId,
      sessionPrincipal,
      allowedScopes: sessionScope === 'designer' ? ['configuration.apply'] : undefined,
    });
    if (!issued.ok) {
      res.status(403).json({
        ok: false,
        code: 'approval_challenge_rejected',
        reason: issued.reason,
        error: 'Запрос подтверждения недействителен, истёк или принадлежит другой сессии.',
      });
      return;
    }
    recordAgentEvent({
      category: 'tool',
      level: 'info',
      status: 'completed',
      title: 'Approval Ticket Issued',
      summary: `Выпущен одноразовый тикет подтверждения для ${issued.ticket.scope}`,
      source: 'permission-manager',
      details: {
        scope: issued.ticket.scope,
        resource: issued.ticket.resource,
        expiresAt: issued.ticket.expiresAt,
      },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...issued.ticket });
  });

  app.get('/api/system-map', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      operations: listOperations(500),
      events: readAgentJournal(1000),
      coverage: {
        projectAgent: 'instrumented',
        providerChat: 'instrumented',
        managerDispatcher: 'implemented',
        instructionBinding: 'runtime-enforced',
      },
    });
  });

  app.get('/api/system-graph', async (_req, res) => {
    try {
      const graph = await scanSystemWorkflowGraph(rootDir);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, graph });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось просканировать граф системы.' });
    }
  });

  app.get('/api/system-graph/document', (req, res) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const document = readSystemGraphDocument(rootDir, requestedPath);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, document });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось прочитать документ графа.' });
    }
  });

  app.get('/api/knowledge', (_req, res) => {
    try {
      const knowledgeRoot = path.join(rootDir, 'docs', 'knowledge');
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, documents: listKnowledgeDocuments(knowledgeRoot) });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось прочитать справочник знаний.' });
    }
  });

  app.get('/api/agents/registry', (_req, res) => {
    try {
      const knowledgeRoot = path.join(rootDir, 'docs', 'knowledge');
      const documents = listKnowledgeDocuments(knowledgeRoot);
      const documentsById = new Map(documents.map((document) => [document.id, document]));
      const roles = Object.values(getEffectiveRoleContracts()).map((contract) => {
        const summary = documentsById.get(contract.knowledgeDocId);
        let knowledgeContent: string | null = null;
        if (summary?.status === 'approved') {
          try {
            knowledgeContent = readApprovedKnowledgeDocument(knowledgeRoot, contract.knowledgeDocId).content;
          } catch {
            knowledgeContent = null;
          }
        }
        return {
          ...contract,
          runtimeKind: contract.roleKey === 'coordinator'
            ? 'primary-agent'
            : contract.roleKey === 'manager' || contract.roleKey === 'dispatcher'
              ? 'orchestration'
              : 'specialist',
          knowledgeDocument: summary
            ? {
                id: summary.id,
                version: summary.version,
                status: summary.status,
                relativePath: summary.relativePath,
                title: summary.title,
                content: knowledgeContent,
              }
            : null,
        };
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, roles });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось загрузить реестр ролей агентов.' });
    }
  });

  app.get('/api/modules', async (_req, res) => {
    await moduleInitPromise;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, ...getModuleSystemSnapshot() });
  });

  const handleModuleToggle = async (req: express.Request, res: express.Response, enabled: boolean) => {
    const moduleId = String(req.params.id ?? '').trim();
    if (!moduleId || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(moduleId)) {
      res.status(400).json({ ok: false, error: 'Некорректный идентификатор модуля.' });
      return;
    }
    if (!requireSideEffectApproval(req, res, 'module.manage', `module:${moduleId}:${enabled ? 'enable' : 'disable'}`)) {
      return;
    }
    try {
      await moduleInitPromise;
      const result = await setModuleEnabledAndReload(moduleId, enabled);
      recordAgentEvent({
        category: 'system',
        level: 'info',
        status: 'completed',
        title: enabled ? `Модуль «${moduleId}» включён` : `Модуль «${moduleId}» отключён`,
        summary: `Состояние модуля "${moduleId}" изменено на ${enabled ? 'active' : 'disabled'}`,
        source: 'module-system',
        details: { moduleId, enabled },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...result.snapshot });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось изменить состояние модуля.';
      const statusCode =
        message.includes('не найден')
          ? 404
          : message.includes('зависит') ||
              message.includes('зависимость') ||
              message.includes('сторонн') ||
              message.includes('Не удалось включить') ||
              message.includes('Не удалось отключить')
            ? 409
            : 400;
      res.status(statusCode).json({ ok: false, error: message });
    }
  };

  app.post('/api/modules/:id/enable', (req, res) => {
    void handleModuleToggle(req, res, true);
  });

  app.post('/api/modules/:id/disable', (req, res) => {
    void handleModuleToggle(req, res, false);
  });

  app.post('/api/modules/:id/uninstall', async (req, res) => {
    const moduleId = String(req.params.id ?? '').trim();
    if (!moduleId || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(moduleId)) {
      res.status(400).json({ ok: false, error: 'Некорректный идентификатор модуля.' });
      return;
    }
    if (!requireSideEffectApproval(req, res, 'module.manage', `module:${moduleId}:uninstall`)) {
      return;
    }
    const removeConfig = req.body?.removeConfig === true;
    const removeData = req.body?.removeData === true;
    try {
      await moduleInitPromise;
      const result = await uninstallModuleAndReload(moduleId, { removeConfig, removeData });
      recordAgentEvent({
        category: 'system',
        level: 'warning',
        status: 'completed',
        title: `Удаление / деактивация модуля «${moduleId}»`,
        summary: `Код: ${result.uninstallResult.codeRemoved ? 'удалён' : 'встроен в ядро (отключён)'}, конфигурация: ${result.uninstallResult.configRemoved ? 'удалена' : 'сохранена'}, данные: ${result.uninstallResult.dataRemoved ? 'удалены' : 'сохранены'}`,
        source: 'module-system',
        details: {
          moduleId: String(moduleId),
          codeRemoved: Boolean(result.uninstallResult.codeRemoved),
          configRemoved: Boolean(result.uninstallResult.configRemoved),
          dataRemoved: Boolean(result.uninstallResult.dataRemoved),
          disabledBuiltin: Boolean(result.uninstallResult.disabledBuiltin),
        },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, uninstallResult: result.uninstallResult, ...result.snapshot });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось удалить модуль.';
      const statusCode =
        message.includes('не найден')
          ? 404
          : message.includes('зависят')
            ? 409
            : 400;
      res.status(statusCode).json({ ok: false, error: message });
    }
  });

  app.get('/api/modules/:id/config/:namespace', async (req, res) => {
    await moduleInitPromise;
    const moduleId = String(req.params.id ?? '').trim();
    const namespace = String(req.params.namespace ?? '').trim();
    const adapters = getModuleContributionAdapters();
    if (!adapters) {
      res.status(503).json({ ok: false, error: 'Адаптеры модульной конфигурации не инициализированы.' });
      return;
    }
    try {
      const configuration = adapters.readConfiguration(moduleId, namespace);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, moduleId, namespace, configuration });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось прочитать конфигурацию модуля.';
      const statusCode = message.includes('не активен') || message.includes('отключён') ? 409 : 400;
      res.status(statusCode).json({ ok: false, error: message });
    }
  });

  app.patch('/api/modules/:id/config/:namespace', async (req, res) => {
    await moduleInitPromise;
    const moduleId = String(req.params.id ?? '').trim();
    const namespace = String(req.params.namespace ?? '').trim();
    if (!requireSideEffectApproval(req, res, 'module.manage', `module-config:${moduleId}:${namespace}`)) {
      return;
    }
    const adapters = getModuleContributionAdapters();
    if (!adapters) {
      res.status(503).json({ ok: false, error: 'Адаптеры модульной конфигурации не инициализированы.' });
      return;
    }
    const changes = req.body?.changes;
    const expectedRevision = req.body?.expectedRevision;
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
      res.status(400).json({ ok: false, error: 'Поле changes должно быть объектом.' });
      return;
    }
    if (typeof expectedRevision !== 'number' || !Number.isInteger(expectedRevision) || expectedRevision < 1) {
      res.status(400).json({ ok: false, error: 'Укажите корректный expectedRevision (целое число >= 1).' });
      return;
    }
    try {
      const configuration = await adapters.writeConfiguration(
        moduleId,
        namespace,
        changes as ConfigurationObject,
        expectedRevision,
      );
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, moduleId, namespace, configuration });
    } catch (error) {
      if (error instanceof ConfigurationRevisionConflictError) {
        res.status(409).json({
          ok: false,
          code: 'revision_conflict',
          error: error.message,
        });
        return;
      }
      const message = error instanceof Error ? error.message : 'Не удалось обновить конфигурацию модуля.';
      const statusCode = message.includes('не активен') || message.includes('отключён') ? 409 : 400;
      res.status(statusCode).json({ ok: false, error: message });
    }
  });

  app.get('/api/tools/registry', async (_req, res) => {
    try {
      await moduleInitPromise;
      const registry = buildAgentToolsRegistry(rootDir);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...registry });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось загрузить реестр инструментов агентов.' });
    }
  });

  app.get('/api/knowledge/schemas', (_req, res) => {
    try {
      const knowledgeRoot = path.join(rootDir, 'docs', 'knowledge');
      const schemas = loadKnowledgeSchemas(knowledgeRoot);
      const documents = listKnowledgeDocuments(knowledgeRoot);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        schemas,
        enforcement: {
          handoffSchemaLoaded: Boolean(schemas.agentHandoff),
          workerResultSchemaLoaded: Boolean(schemas.workerResult),
          approvedDocumentsCount: documents.filter((d) => d.status === 'approved').length,
          totalDocumentsCount: documents.length,
        },
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось загрузить JSON-схемы регламентов.' });
    }
  });

  app.get('/api/knowledge/documents/:id', (req, res) => {
    try {
      const knowledgeRoot = path.join(rootDir, 'docs', 'knowledge');
      const document = readApprovedKnowledgeDocument(knowledgeRoot, String(req.params.id ?? ''));
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, document });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось прочитать документ знаний.';
      const status = message.includes('не найден') ? 404 : message.includes('не утверждён') ? 403 : 400;
      res.status(status).json({ ok: false, error: message });
    }
  });

  app.get('/api/intelligence/playbook', (_req, res) => {
    try {
      const markdownRel = 'docs/intelligence-architecture/playbook-schema.md';
      const schemaRel = 'docs/intelligence-architecture/schemas/playbook.v1.schema.json';
      const markdownPath = path.join(rootDir, markdownRel);
      const schemaPath = path.join(rootDir, schemaRel);
      const markdown = fs.existsSync(markdownPath) ? fs.readFileSync(markdownPath, 'utf-8') : null;
      const schema = fs.existsSync(schemaPath)
        ? (JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>)
        : null;
      const linearPlaybook = getBuiltinLinearAuditPlaybook();
      const codeAuditPlaybook = getBuiltinCodeAuditPlaybook();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        draftOnly: false,
        engineImplemented: true,
        runtimeStatus: 'implemented',
        validatorImplemented: true,
        experimentalRunnerImplemented: true,
        conditionalTransitionsImplemented: true,
        fanOutImplemented: true,
        decisionPointWaitImplemented: true,
        schemaRefValidationImplemented: true,
        executionControlLayerImplemented: true,
        runtimeResolverImplemented: true,
        codeAuditImplemented: true,
        builtinPayloadSchemas: listBuiltinPayloadSchemaIds(),
        markdownPath: markdownRel,
        schemaPath: schemaRel,
        markdown,
        schema,
        builtinPlaybook: linearPlaybook,
        codeAuditPlaybook,
        builtinPlaybooks: [codeAuditPlaybook, linearPlaybook],
        recentRunsCount: listPlaybookRuns().length,
      });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось загрузить спецификацию Playbook.' });
    }
  });

  app.post('/api/intelligence/playbook/validate', (req, res) => {
    try {
      const requestedBuiltinId = typeof req.body?.playbookId === 'string' ? req.body.playbookId.trim() : '';
      const useCodeAudit = requestedBuiltinId === 'playbook.code_audit' || req.body?.useBuiltinCodeAudit === true;
      const useBuiltin = req.body?.useBuiltin === true || req.body?.playbook === undefined;
      const candidate = useCodeAudit
        ? getBuiltinCodeAuditPlaybook()
        : useBuiltin
          ? getBuiltinLinearAuditPlaybook()
          : req.body?.playbook;
      const projectId = typeof req.body?.projectId === 'string' && req.body.projectId.trim()
        ? req.body.projectId.trim()
        : undefined;
      const project = projectId ? getProjectById(projectId) : undefined;
      if (projectId && !project) {
        res.status(404).json({ ok: false, error: `Проект ${projectId} не найден.` });
        return;
      }
      const validation = validatePlaybook(candidate, {
        rootDir,
        projectAllowedTools: project?.allowedTools,
        strictAdmission: req.body?.strictAdmission === true,
        strictSchemaRef: req.body?.strictSchemaRef === true,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(validation.ok ? 200 : 400).json({
        ok: validation.ok,
        valid: validation.ok,
        errors: validation.errors,
        warnings: validation.warnings,
        graphSummary: validation.graphSummary,
        admissionByPhase: validation.admissionByPhase,
      });
    } catch (error) {
      res.status(400).json({
        ok: false,
        valid: false,
        error: error instanceof Error ? error.message : 'Не удалось проверить Playbook.',
      });
    }
  });

  app.post('/api/intelligence/playbook/run', async (req, res) => {
    const projectId = typeof req.body?.projectId === 'string' && req.body.projectId.trim()
      ? req.body.projectId.trim()
      : undefined;
    const requestedBuiltinId = typeof req.body?.playbookId === 'string' ? req.body.playbookId.trim() : '';
    const useCodeAudit = requestedBuiltinId === 'playbook.code_audit' || req.body?.useBuiltinCodeAudit === true;
    const useBuiltin = req.body?.useBuiltin === true || req.body?.playbook === undefined;
    const candidate = useCodeAudit
      ? getBuiltinCodeAuditPlaybook()
      : useBuiltin
        ? getBuiltinLinearAuditPlaybook()
        : req.body?.playbook;
    const rawPlaybookId =
      candidate && typeof candidate === 'object' && typeof (candidate as { id?: unknown }).id === 'string'
        ? (candidate as { id: string }).id
        : 'custom-playbook';

    if (!requireSideEffectApproval(req, res, 'agent.playbook-run', `${rawPlaybookId}:${projectId || 'context-only'}`)) {
      return;
    }

    if (projectId && !getProjectById(projectId)) {
      res.status(404).json({ ok: false, error: `Проект ${projectId} не найден.` });
      return;
    }

    const validation = validatePlaybook(candidate, {
      rootDir,
      projectAllowedTools: projectId ? getProjectById(projectId)?.allowedTools : undefined,
      strictAdmission: false,
      strictSchemaRef: req.body?.strictSchemaRef !== false,
    });
    if (!validation.ok) {
      res.status(400).json({
        ok: false,
        error: `Playbook не прошёл валидацию: ${validation.errors.join('; ')}`,
        validationErrors: validation.errors,
      });
      return;
    }

    const controller = new AbortController();
    const operationSignal = res.locals.operationSignal as AbortSignal | undefined;
    const requestSignal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
    let respondedWaiting = false;
    res.on('close', () => {
      if (!res.writableEnded && !respondedWaiting) {
        controller.abort(new Error('Клиент прервал запуск Playbook.'));
      }
    });

    try {
      const inputs = req.body?.inputs && typeof req.body.inputs === 'object' && !Array.isArray(req.body.inputs)
        ? (req.body.inputs as Record<string, unknown>)
        : undefined;
      const context = req.body?.context && typeof req.body.context === 'object' && !Array.isArray(req.body.context)
        ? (req.body.context as Record<string, unknown>)
        : undefined;
      const run = await runPlaybook({
        playbook: validation.playbook,
        projectId,
        inputs,
        context,
        allowSideEffects: req.body?.allowSideEffects !== false,
        allowCriticalActions: req.body?.allowCriticalActions === true,
        strictSchemaRef: req.body?.strictSchemaRef !== false,
        strictAgentChoice: req.body?.strictAgentChoice === true,
        parentOperationId: res.locals.operationId as string | undefined,
        sessionId: req.header('X-OneCore-Session-Id') || undefined,
        messageId: req.header('X-OneCore-Message-Id') || undefined,
        rootDir,
        signal: requestSignal,
        onWaitingDecision: (pausedRun) => {
          if (!respondedWaiting && !res.destroyed && !res.writableEnded) {
            respondedWaiting = true;
            res.json({
              ok: true,
              waitingDecision: true,
              run: pausedRun,
            });
          }
        },
      });
      if (!respondedWaiting && !res.destroyed && !res.writableEnded) {
        res.json({
          ok: run.status === 'completed',
          waitingDecision: false,
          run,
        });
      }
    } catch (error) {
      if (respondedWaiting || res.destroyed || res.writableEnded) return;
      res.status(400).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Ошибка выполнения Playbook Engine.',
      });
    }
  });

  app.get('/api/intelligence/playbook/runs', (req, res) => {
    const rawLimit = Number(req.query.limit ?? 30);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), 100) : 30;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, runs: listPlaybookRuns(limit) });
  });

  app.get('/api/intelligence/playbook/runs/:runId', (req, res) => {
    const run = getPlaybookRun(String(req.params.runId ?? ''));
    if (!run) {
      res.status(404).json({ ok: false, error: 'Прогон Playbook не найден.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, run });
  });

  app.post('/api/intelligence/playbook/runs/:runId/decision', async (req, res) => {
    const runId = String(req.params.runId ?? '').trim();
    if (!requireSideEffectApproval(req, res, 'agent.playbook-run', `decision:${runId || 'unknown'}`)) {
      return;
    }
    const optionId = typeof req.body?.optionId === 'string' ? req.body.optionId.trim() : '';
    if (!optionId) {
      res.status(400).json({ ok: false, error: 'Требуется непустой optionId для DecisionPoint.' });
      return;
    }
    const result = submitPlaybookDecision(runId, {
      decisionPointId: typeof req.body?.decisionPointId === 'string' ? req.body.decisionPointId.trim() : undefined,
      optionId,
      actor: typeof req.body?.actor === 'string' ? req.body.actor : 'human.operator',
      rationale: typeof req.body?.rationale === 'string' ? req.body.rationale : undefined,
    });
    if (!result.ok) {
      res.status(result.statusCode || 400).json({
        ok: false,
        error: result.error || 'Не удалось применить решение.',
        ...(result.run ? { run: result.run } : {}),
      });
      return;
    }
    await Promise.race([
      awaitPlaybookRun(runId),
      new Promise<void>((resolve) => setTimeout(resolve, 400)),
    ]);
    res.json({
      ok: true,
      run: getPlaybookRun(runId),
    });
  });

  app.post('/api/intelligence/playbook/runs/:runId/revoke', async (req, res) => {
    const runId = String(req.params.runId ?? '').trim();
    if (!requireSideEffectApproval(req, res, 'agent.playbook-run', `revoke:${runId || 'unknown'}`)) {
      return;
    }
    const reason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim()
        : 'Доступ отозван оператором во время ожидания DecisionPoint.';
    const result = revokePlaybookDecisionAccess(runId, reason);
    if (!result.ok) {
      res.status(result.statusCode || 400).json({
        ok: false,
        error: result.error || 'Не удалось отозвать доступ.',
        ...(result.run ? { run: result.run } : {}),
      });
      return;
    }
    await Promise.race([
      awaitPlaybookRun(runId),
      new Promise<void>((resolve) => setTimeout(resolve, 400)),
    ]);
    res.json({
      ok: true,
      run: getPlaybookRun(runId),
    });
  });

  app.post('/api/intelligence/playbook/runs/:runId/cancel', (req, res) => {
    const runId = String(req.params.runId ?? '').trim();
    if (!requireSideEffectApproval(req, res, 'agent.playbook-run', `cancel:${runId || 'unknown'}`)) {
      return;
    }
    const existing = getPlaybookRun(runId);
    if (!existing) {
      res.status(404).json({ ok: false, error: 'Прогон Playbook не найден.' });
      return;
    }
    if (existing.status !== 'running' && existing.status !== 'waiting_decision') {
      res.status(409).json({ ok: false, error: 'Прогон Playbook уже завершён.', run: existing });
      return;
    }
    const cancelled = cancelPlaybookRun(runId, 'Отмена запрошена пользователем через API.');
    res.json({ ok: cancelled, run: getPlaybookRun(runId) });
  });

  app.get('/api/intelligence/capabilities', (_req, res) => {
    try {
      const data = listCapabilityContracts(rootDir);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...data });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось загрузить Capability Contracts.' });
    }
  });

  app.get('/api/intelligence/traces', (req, res) => {
    const rawLimit = Number(req.query.limit ?? 30);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), 200) : 30;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, attempts: listDecisionTraceAttempts(limit) });
  });

  app.get('/api/intelligence/traces/:attemptId', (req, res) => {
    const attemptId = String(req.params.attemptId ?? '').trim();
    if (!attemptId) {
      res.status(400).json({ ok: false, error: 'Не указан attemptId.' });
      return;
    }
    const events = getDecisionTraceByAttempt(attemptId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, attemptId, events });
  });

  app.get('/api/intelligence/skills', (req, res) => {
    const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const allowedStatuses = new Set(['discovered', 'quarantined', 'review', 'approved', 'disabled', 'deprecated', 'rejected']);
    const status = allowedStatuses.has(rawStatus) ? (rawStatus as SkillRegistryStatus) : undefined;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, entries: listSkillRegistryEntries({ status, rootDir }) });
  });

  app.post('/api/intelligence/skills/import', (req, res) => {
    const rawSkillId = typeof req.body?.skillId === 'string' && req.body.skillId.trim()
      ? req.body.skillId.trim()
      : 'auto';
    if (!requireSideEffectApproval(req, res, 'agent.skill-manage', `skill-import:${rawSkillId}`)) {
      return;
    }
    const contentMarkdown = typeof req.body?.contentMarkdown === 'string' ? req.body.contentMarkdown : '';
    if (!contentMarkdown.trim()) {
      res.status(400).json({ ok: false, error: 'Требуется непустое содержимое contentMarkdown.' });
      return;
    }
    const result = importSkillToQuarantine(
      {
        skillId: typeof req.body?.skillId === 'string' ? req.body.skillId : undefined,
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        description: typeof req.body?.description === 'string' ? req.body.description : undefined,
        version: typeof req.body?.version === 'string' ? req.body.version : undefined,
        sourceUri: typeof req.body?.sourceUri === 'string' ? req.body.sourceUri : 'local-manual',
        author: typeof req.body?.author === 'string' ? req.body.author : undefined,
        license: typeof req.body?.license === 'string' ? req.body.license : undefined,
        compatibleRoles: Array.isArray(req.body?.compatibleRoles) ? req.body.compatibleRoles.map(String) : undefined,
        declaredTools: Array.isArray(req.body?.declaredTools) ? req.body.declaredTools.map(String) : undefined,
        tags: Array.isArray(req.body?.tags) ? req.body.tags.map(String) : undefined,
        triggers: Array.isArray(req.body?.triggers) ? req.body.triggers.map(String) : undefined,
        contentMarkdown,
      },
      rootDir,
    );
    res.status(result.ok ? (result.deduplicated ? 200 : 201) : 400).json(result);
  });

  app.post('/api/intelligence/skills/:skillId/approve', (req, res) => {
    const skillId = String(req.params.skillId ?? '').trim();
    if (!requireSideEffectApproval(req, res, 'agent.skill-manage', `skill-approve:${skillId || 'unknown'}`)) {
      return;
    }
    const reviewer = typeof req.body?.reviewer === 'string' && req.body.reviewer.trim()
      ? req.body.reviewer.trim()
      : 'human.operator';
    const result = approveSkillRegistryEntry(
      skillId,
      {
        reviewer,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
        trustLevel: req.body?.trustLevel === 'community_reviewed' ? 'community_reviewed' : 'verified_local',
        allowUnsafeOverride: false,
      },
      rootDir,
    );
    if (!result.ok) {
      res.status(result.error?.includes('не найден') ? 404 : 400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/intelligence/skills/:skillId/revoke', (req, res) => {
    const skillId = String(req.params.skillId ?? '').trim();
    if (!requireSideEffectApproval(req, res, 'agent.skill-manage', `skill-revoke:${skillId || 'unknown'}`)) {
      return;
    }
    const reviewer = typeof req.body?.reviewer === 'string' && req.body.reviewer.trim()
      ? req.body.reviewer.trim()
      : 'human.operator';
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : 'Отозвано пользователем через Skill Registry API.';
    const targetStatus =
      req.body?.targetStatus === 'deprecated' || req.body?.targetStatus === 'rejected'
        ? req.body.targetStatus
        : 'disabled';
    const result = revokeSkillRegistryEntry(skillId, { reviewer, reason, targetStatus }, rootDir);
    if (!result.ok) {
      res.status(result.error?.includes('не найден') ? 404 : 400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/intelligence/skills/match', (req, res) => {
    const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : '';
    if (!objective) {
      res.status(400).json({ ok: false, error: 'Требуется непустой objective для сопоставления навыков.' });
      return;
    }
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const project = projectId ? getProjectById(projectId) : undefined;
    const allowedTools = Array.isArray(req.body?.allowedTools)
      ? req.body.allowedTools.map(String)
      : project?.allowedTools;
    const matched = matchSkillsForTask({
      objective,
      roleId: typeof req.body?.roleId === 'string' ? req.body.roleId.trim() : undefined,
      requestedSkillIds: Array.isArray(req.body?.requestedSkillIds) ? req.body.requestedSkillIds.map(String) : undefined,
      allowedTools,
      maxSkills: typeof req.body?.maxSkills === 'number' ? req.body.maxSkills : 6,
      rootDir,
    });
    res.json({ ok: true, ...matched });
  });

  app.post('/api/intelligence/context-package/build', (req, res) => {
    const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : '';
    if (!objective) {
      res.status(400).json({ ok: false, error: 'Требуется objective для сборки TaskContextPackage.' });
      return;
    }
    const projectId = typeof req.body?.projectId === 'string' && req.body.projectId.trim()
      ? req.body.projectId.trim()
      : null;
    const project = projectId ? getProjectById(projectId) : undefined;
    const built = buildTaskContextPackage({
      executionAttemptId: typeof req.body?.executionAttemptId === 'string' && req.body.executionAttemptId.trim()
        ? req.body.executionAttemptId.trim()
        : `ctx-${Date.now().toString(36)}`,
      taskId: typeof req.body?.taskId === 'string' && req.body.taskId.trim() ? req.body.taskId.trim() : 'preview-task',
      phaseId: typeof req.body?.phaseId === 'string' ? req.body.phaseId : 'preview-phase',
      objective,
      acceptanceCriteria: Array.isArray(req.body?.acceptanceCriteria) ? req.body.acceptanceCriteria.map(String) : [],
      projectId,
      rootLabel: project?.name ?? (typeof req.body?.rootLabel === 'string' ? req.body.rootLabel : 'context-only'),
      allowedTools: Array.isArray(req.body?.allowedTools)
        ? req.body.allowedTools.map(String)
        : project?.allowedTools ?? ['read_file', 'search_code'],
      readOnly: typeof req.body?.readOnly === 'boolean' ? req.body.readOnly : true,
      mode: typeof req.body?.mode === 'string' ? req.body.mode : undefined,
      roleRef: typeof req.body?.roleRef === 'string' && req.body.roleRef.trim() ? req.body.roleRef.trim() : 'role.architect',
      allowedCapabilities: Array.isArray(req.body?.allowedCapabilities)
        ? req.body.allowedCapabilities.map(String)
        : ['read_file', 'search_code', 'list_files', 'read_knowledge'],
      requestedSkillIds: Array.isArray(req.body?.requestedSkillIds) ? req.body.requestedSkillIds.map(String) : undefined,
      constraints: Array.isArray(req.body?.constraints) ? req.body.constraints.map(String) : undefined,
      evidence: Array.isArray(req.body?.evidence) ? req.body.evidence : undefined,
      artifacts: req.body?.artifacts && typeof req.body.artifacts === 'object' ? req.body.artifacts : undefined,
      tokenLimit: typeof req.body?.tokenLimit === 'number' ? req.body.tokenLimit : 4000,
      rootDir,
    });

    let workerSubset: ReturnType<typeof buildWorkerContextSubset> | null = null;
    if (typeof req.body?.workerRoleRef === 'string' && req.body.workerRoleRef.trim()) {
      workerSubset = buildWorkerContextSubset({
        parentPackage: built.package,
        workerTaskId: `${built.package.task_id}:worker`,
        workerRoleRef: req.body.workerRoleRef.trim(),
        workerObjective: typeof req.body?.workerObjective === 'string' && req.body.workerObjective.trim()
          ? req.body.workerObjective.trim()
          : objective,
        workerAllowedCapabilities: Array.isArray(req.body?.workerAllowedCapabilities)
          ? req.body.workerAllowedCapabilities.map(String)
          : ['read_file', 'list_files'],
        workerReadOnly: true,
        focusFiles: Array.isArray(req.body?.focusFiles) ? req.body.focusFiles.map(String) : undefined,
        rootDir,
      });
    }

    res.json({
      ok: built.validation.ok,
      package: built.package,
      validation: built.validation,
      ...(workerSubset ? { workerSubset } : {}),
    });
  });

  app.post('/api/intelligence/delegation/validate', (req, res) => {
    const graphValidation = Array.isArray(req.body?.nodes)
      ? validateDelegationGraph(req.body.nodes, {
          maxDepth: typeof req.body?.maxDepth === 'number' ? req.body.maxDepth : undefined,
          allowNested: req.body?.allowNested === true,
          rootParentId: typeof req.body?.rootParentId === 'string' ? req.body.rootParentId : undefined,
        })
      : null;

    const handoffValidation = req.body?.handoffV2
      ? validateDelegationHandoffV2(req.body.handoffV2, rootDir)
      : null;

    const permissionScope = req.body?.scopeInput && typeof req.body.scopeInput === 'object'
      ? computeDelegatedPermissionScope({
          sessionAllowedTools: Array.isArray(req.body.scopeInput.sessionAllowedTools)
            ? req.body.scopeInput.sessionAllowedTools.map(String)
            : ['read_file', 'search_code'],
          parentReadOnly: Boolean(req.body.scopeInput.parentReadOnly),
          parentCapabilities: Array.isArray(req.body.scopeInput.parentCapabilities)
            ? req.body.scopeInput.parentCapabilities.map(String)
            : undefined,
          phaseReadOnly: Boolean(req.body.scopeInput.phaseReadOnly),
          workerContract: resolveRoleContract(String(req.body.scopeInput.workerRole ?? 'researcher')),
        })
      : null;

    const reconciliation = req.body?.reconcile && Array.isArray(req.body.reconcile.handoffs) && Array.isArray(req.body.reconcile.results)
      ? reconcileDelegationResults({
          handoffs: req.body.reconcile.handoffs,
          results: req.body.reconcile.results,
          managerActorId: typeof req.body.reconcile.managerActorId === 'string' ? req.body.reconcile.managerActorId : 'role.manager',
          rootDir,
        })
      : null;

    const allOk =
      (graphValidation ? graphValidation.ok : true) &&
      (handoffValidation ? handoffValidation.ok : true);

    res.status(allOk ? 200 : 400).json({
      ok: allOk,
      ...(graphValidation ? { graphValidation } : {}),
      ...(handoffValidation ? { handoffValidation } : {}),
      ...(permissionScope ? { permissionScope } : {}),
      ...(reconciliation ? { reconciliation } : {}),
    });
  });

  app.get('/api/intelligence/model-router', async (_req, res) => {
    try {
      const overview = await getModelRouterOverview();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...overview });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Не удалось получить состояние Model Router.',
      });
    }
  });

  app.post('/api/intelligence/model-router/resolve', async (req, res) => {
    try {
      const allowedTasks = new Set<ModelRouterTaskType>(['analysis', 'coding', 'verification', 'chat', 'general']);
      const taskType: ModelRouterTaskType =
        typeof req.body?.taskType === 'string' && allowedTasks.has(req.body.taskType as ModelRouterTaskType)
          ? (req.body.taskType as ModelRouterTaskType)
          : 'general';
      const resolution = await resolveModelRoute({
        taskType,
        roleId: typeof req.body?.roleId === 'string' ? req.body.roleId : undefined,
        preferredProviderId: typeof req.body?.preferredProviderId === 'string' ? req.body.preferredProviderId : undefined,
        preferredModel: typeof req.body?.preferredModel === 'string' ? req.body.preferredModel : undefined,
        requiredContextTokens:
          typeof req.body?.requiredContextTokens === 'number' && Number.isFinite(req.body.requiredContextTokens)
            ? req.body.requiredContextTokens
            : undefined,
        requiredCapabilities: Array.isArray(req.body?.requiredCapabilities)
          ? req.body.requiredCapabilities.filter((x: unknown): x is string => typeof x === 'string')
          : undefined,
        allowFallback: req.body?.allowFallback !== false,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(resolution);
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Ошибка маршрутизации модели.',
      });
    }
  });

  app.get('/api/external-references', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, references: listExternalReferences() });
  });

  app.post('/api/external-references', (req, res) => {
    try {
      const reference = saveExternalReference(req.body ?? {});
      res.status(201).json({ ok: true, reference });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось сохранить внешний материал.' });
    }
  });

  app.put('/api/external-references/:id', (req, res) => {
    try {
      const reference = saveExternalReference(req.body ?? {}, req.params.id);
      res.json({ ok: true, reference });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось обновить внешний материал.' });
    }
  });

  app.delete('/api/external-references/:id', (req, res) => {
    if (!deleteExternalReference(req.params.id)) {
      res.status(404).json({ ok: false, error: 'Внешний материал не найден.' });
      return;
    }
    res.json({ ok: true });
  });

  app.get('/api/operations', (_req, res) => {
    res.json({ ok: true, operations: listOperations() });
  });

  app.get('/api/operations/:id', (req, res) => {
    const operation = getOperation(req.params.id);
    if (!operation) {
      res.status(404).json({ ok: false, error: 'Операция не найдена' });
      return;
    }
    res.json({ ok: true, operation });
  });

  app.post('/api/operations/:id/cancel', (req, res) => {
    const operation = getOperation(req.params.id);
    if (!operation) {
      res.status(404).json({ ok: false, error: 'Операция не найдена' });
      return;
    }
    if (operation.status !== 'running') {
      res.status(409).json({ ok: false, error: 'Операция уже завершена', operation });
      return;
    }
    const cancelled = cancelOperation(req.params.id, 'Отмена запрошена через API.');
    res.json({ ok: cancelled, operation: getOperation(req.params.id) });
  });

  const respondHubUnavailable = (res: express.Response, error: unknown) => {
    console.error('[HUB] RPC request failed:', error);
    if (!res.headersSent) res.status(503).json({ ok: false, error: 'Сервис HUB временно недоступен.' });
  };

  app.get('/api/hub/status', async (_req, res) => {
    try {
      const [status, recentTasks] = await Promise.all([
        hubService.status(),
        hubService.list(200).catch(() => []),
      ]);
      const dirs = ensureOneCoreDirs();
      const checkDir = (dirPath: string) => {
        try {
          fs.accessSync(dirPath, fs.constants.R_OK | fs.constants.W_OK);
          return { path: dirPath, ok: true };
        } catch {
          return { path: dirPath, ok: false };
        }
      };
      const llama = getLlamaCppStatus();
      const settingsSnap = readCurrentSettingsSnapshot()?.settings;
      const activeProviderObj = settingsSnap?.freeProviders?.find(
        (provider) => provider.id === settingsSnap.activeProviderId,
      );
      const taskCounts = {
        total: recentTasks.length,
        running: 0,
        queued: 0,
        waitingCore: 0,
        interrupted: 0,
        failed: 0,
      };
      for (const task of recentTasks) {
        if (task.status === 'running') taskCounts.running += 1;
        else if (task.status === 'queued') taskCounts.queued += 1;
        else if (task.status === 'waiting-core') taskCounts.waitingCore += 1;
        else if (task.status === 'interrupted') taskCounts.interrupted += 1;
        else if (task.status === 'failed') taskCounts.failed += 1;
      }
      res.json({
        ok: true,
        service: status.service,
        hubPid: status.pid,
        corePid: process.pid,
        startedAt: status.startedAt ?? null,
        recovery: status.recovery ?? { recovered: 0, waitingForCore: 0 },
        readiness: {
          checkedAt: new Date().toISOString(),
          storage: {
            settings: checkDir(dirs.settingsDir),
            logs: checkDir(dirs.logsDir),
            saves: checkDir(dirs.savesDir),
            models: checkDir(dirs.modelsDir),
          },
          llamaServer: {
            status: llama.status,
            modelId: llama.modelId ?? null,
            baseUrl: llama.baseUrl,
            pid: llama.pid ?? null,
            installedBackend: llama.installedBackend ?? null,
            gpu: llama.gpu ?? null,
            error: llama.error ?? null,
          },
          activeProvider: activeProviderObj
            ? {
                id: activeProviderObj.id,
                name: activeProviderObj.name,
                kind: activeProviderObj.kind,
                enabled: activeProviderObj.enabled !== false,
                selectedModel: activeProviderObj.selectedModel || null,
              }
            : null,
          tasks: taskCounts,
        },
      });
    } catch (error) {
      respondHubUnavailable(res, error);
    }
  });

  app.get('/api/hub/tasks', async (req, res) => {
    try {
      const rawLimit = Number(req.query.limit);
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 200;
      res.json({ ok: true, tasks: await hubService.list(limit) });
    } catch (error) {
      respondHubUnavailable(res, error);
    }
  });

  app.get('/api/hub/tasks/:id', async (req, res) => {
    try {
      const task = await hubService.get(req.params.id);
      if (!task) {
        res.status(404).json({ ok: false, error: 'Задача HUB не найдена.' });
        return;
      }
      res.json({ ok: true, task });
    } catch (error) {
      respondHubUnavailable(res, error);
    }
  });

  app.get('/api/hub/tasks/:id/events', async (req, res) => {
    try {
      const task = await hubService.get(req.params.id);
      if (!task) {
        res.status(404).json({ ok: false, error: 'Задача HUB не найдена.' });
        return;
      }
      const rawAfter = Number(req.query.after ?? 0);
      const after = Number.isInteger(rawAfter) && rawAfter >= 0 ? rawAfter : 0;
      res.json({ ok: true, events: await hubService.readEvents(req.params.id, after) });
    } catch (error) {
      respondHubUnavailable(res, error);
    }
  });

  app.post('/api/hub/tasks/:id/cancel', async (req, res) => {
    try {
      const operationId = req.params.id;
      const task = await hubService.get(operationId);
      if (task && (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled' || task.status === 'interrupted')) {
        res.status(409).json({ ok: false, error: 'Задача HUB уже завершена.', task });
        return;
      }
      const matchingOperations = listOperations(5000).filter((operation) =>
        operation.status === 'running' &&
        (operation.id === operationId || operation.parentOperationId === operationId),
      );
      const cancelledTask = task ? await hubService.cancel(operationId) : null;
      const cancelledOperations = matchingOperations.filter((operation) =>
        cancelOperation(operation.id, 'Отмена запрошена пользователем через HUB.'),
      );
      if (!task && cancelledOperations.length === 0) {
        res.status(404).json({ ok: false, error: 'Активная задача HUB или связанная операция не найдена.' });
        return;
      }
      res.json({
        ok: true,
        cancelled: Boolean(cancelledTask?.status === 'cancelled' || cancelledOperations.length > 0),
        task: cancelledTask,
        cancelledOperationIds: cancelledOperations.map((operation) => operation.id),
      });
    } catch (error) {
      respondHubUnavailable(res, error);
    }
  });

  app.get('/api/agent-journal', (_req, res) => {
    const fullExport = _req.query.full === '1';
    const events = readAgentJournal(fullExport ? Number.MAX_SAFE_INTEGER : 5000);
    const knownProjectLogIds = new Set(
      events.map((event) => event.details?.projectLogId).filter((id): id is string => typeof id === 'string'),
    );
    const legacyEvents = listProjects().projects.flatMap((project) =>
      readProjectActionLog(project.id)
        .filter((log) => !knownProjectLogIds.has(log.id))
        .map((log) => ({
          id: `legacy-${log.id}`,
          operationId: log.id,
          timestamp: log.timestamp,
          category: log.kind === 'command' ? 'terminal' as const : log.kind === 'git' ? 'git' as const : 'project' as const,
          level: typeof log.exitCode === 'number' && log.exitCode !== 0 ? 'error' as const : 'info' as const,
          status: typeof log.exitCode === 'number' && log.exitCode !== 0 ? 'failed' as const : 'completed' as const,
          title: log.kind === 'file_write'
            ? 'Изменение файла проекта'
            : log.kind === 'command'
              ? 'Команда проекта'
              : log.kind === 'git'
                ? 'Операция Git'
                : log.kind === 'undo'
                  ? 'Откат изменения'
                  : 'Событие проекта',
          summary: log.kind === 'command'
            ? `Команда завершена с кодом ${log.exitCode ?? '—'}`
            : log.kind === 'git'
              ? `Операция Git завершена с кодом ${log.exitCode ?? '—'}`
              : log.kind === 'file_write'
                ? 'Файл проекта записан'
                : log.kind === 'undo'
                  ? 'Изменение проекта отменено'
                  : 'Обновлено состояние проекта',
          source: 'project-action-log',
          projectId: project.id,
          details: {
            kind: log.kind,
            ...(log.filePath ? { filePath: log.filePath } : {}),
            ...(typeof log.exitCode === 'number' ? { exitCode: log.exitCode } : {}),
          },
        })),
    );
    res.json({
      ok: true,
      events: fullExport
        ? [...events, ...legacyEvents].sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        : [...events, ...legacyEvents].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 500),
    });
  });

  app.get('/api/agent-journal/stream', (_req, res) => {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write(': connected\n\n');
    const unsubscribe = subscribeAgentJournal(res);
    const heartbeat = setInterval(() => {
      if (res.destroyed || res.writableEnded) {
        clearInterval(heartbeat);
        unsubscribe();
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
        unsubscribe();
      }
    }, 20000);
    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
    };
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  app.post('/api/agent-journal/events', (req, res) => {
    const category = req.body?.category;
    const status = req.body?.status;
    const level = req.body?.level;
    const operationId = typeof req.body?.operationId === 'string' ? req.body.operationId.trim() : '';
    const parentOperationId = typeof req.body?.parentOperationId === 'string' ? req.body.parentOperationId.trim() : undefined;
    const correlationId = typeof req.body?.correlationId === 'string' ? req.body.correlationId.trim() : undefined;
    const messageId = typeof req.body?.messageId === 'string' ? req.body.messageId.trim() : undefined;
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : undefined;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 120) : '';
    const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim().slice(0, 240) : '';

    if (
      (category !== 'agent' && category !== 'subagent') ||
      !['running', 'completed', 'failed', 'cancelled', 'info'].includes(status) ||
      !['info', 'warning', 'error'].includes(level) ||
      !/^[a-zA-Z0-9._:-]{1,120}$/.test(operationId) ||
      (parentOperationId !== undefined && !/^[a-zA-Z0-9._:-]{1,120}$/.test(parentOperationId)) ||
      (correlationId !== undefined && !/^[a-zA-Z0-9._:-]{1,120}$/.test(correlationId)) ||
      (messageId !== undefined && !/^[a-zA-Z0-9._:-]{1,120}$/.test(messageId)) ||
      (sessionId !== undefined && !/^[a-zA-Z0-9._:-]{1,120}$/.test(sessionId)) ||
      !title ||
      !summary
    ) {
      res.status(400).json({ ok: false, error: 'Некорректные данные события журнала' });
      return;
    }

    const details: Record<string, string | number | boolean | null> = {};
    for (const key of ['model', 'provider', 'role']) {
      const value = req.body?.details?.[key];
      if (typeof value === 'string') details[key] = value.slice(0, 160);
    }

    recordAgentEvent({
      id: `client-${operationId}`,
      operationId,
      category,
      status,
      level,
      title,
      summary,
      source: category === 'subagent' ? 'subagent-runner' : 'agent-client',
      origin: 'client',
      projectId: typeof req.body?.projectId === 'string' ? req.body.projectId.slice(0, 120) : undefined,
      parentOperationId,
      correlationId: correlationId || parentOperationId || operationId,
      sessionId,
      messageId,
      durationMs: typeof req.body?.durationMs === 'number' && req.body.durationMs >= 0 ? req.body.durationMs : undefined,
      details,
      trace: {
        stageId: `client-${operationId}`,
        stageLabel: title,
        actorType: 'agent',
        actorId: details.role ? String(details.role) : 'general-agent-client',
        ...(typeof details.provider === 'string' ? { providerId: details.provider } : {}),
        ...(typeof details.model === 'string' ? { modelId: details.model } : {}),
        operationKind: category === 'subagent' ? 'subagent' : 'agent',
        stepKind: status === 'running' ? 'request-received' : status === 'cancelled' || status === 'failed' ? 'error' : 'completed',
        outputSummary: summary,
      },
    });
    res.json({ ok: true });
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'onecore-ai-backend',
      timestamp: Date.now(),
      startedAt: getModelMetrics().startedAt,
    });
  });

  app.get('/api/chats', (_req, res) => {
    try {
      const history = readChatHistory();
      res.json({
        ok: true,
        sessions: history?.sessions ?? [],
        activeSessionId: history?.activeSessionId ?? '',
        savedAt: history?.savedAt ?? null,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось загрузить историю чатов',
      });
    }
  });

  app.put('/api/chats', (req, res) => {
    try {
      const history = saveChatHistory({
        activeSessionId: req.body?.activeSessionId,
        sessions: req.body?.sessions,
      });
      res.json({
        ok: true,
        activeSessionId: history.activeSessionId,
        savedAt: history.savedAt,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось сохранить историю чатов',
      });
    }
  });

  const moduleMountResult = mountBuiltinModuleRoutes(BUILTIN_SERVER_MODULES, {
    app,
    rootDir,
    requireSideEffectApproval,
    registerApprovalPreview: (handler) => {
      moduleApprovalPreviewHandlers.push(handler);
    },
    normalizeApprovalResource,
    recordDecisionTraceEvent,
    recordAgentEvent,
    computeCanonicalHash,
    scrubTraceString,
    isModuleActive: isBuiltinModuleActive,
    getModuleServices: getBuiltinModuleServices,
  });
  void moduleInitPromise.then(() => {
    if (moduleMountResult.failedModules.length > 0) {
      markBuiltinModuleMountFailures(moduleMountResult.failedModules);
    }
  });

  app.get('/api/system/metrics', (_req, res) => {
    res.json({ ok: true, metrics: getModelMetrics() });
  });

  app.get('/api/system/analytics', async (_req, res) => {
    const events = readAgentJournal(5000);
    const measurableStatuses = new Set(['completed', 'failed', 'cancelled', 'interrupted']);
    const modelEvents = events.filter((event) =>
      event.category === 'model' &&
      event.trace?.actorType === 'model' &&
      event.trace.stepKind !== 'stream-start' &&
      Boolean(event.trace.modelId) &&
      measurableStatuses.has(event.status),
    );
    const modelGroups = new Map<string, typeof modelEvents>();
    for (const event of modelEvents) {
      const key = `${event.trace?.providerId ?? 'unknown'}:${event.trace?.modelId ?? 'unknown'}:${event.trace?.effectiveConfig?.executionPath ?? 'unknown'}`;
      const group = modelGroups.get(key) ?? [];
      group.push(event);
      modelGroups.set(key, group);
    }
    const average = (values: number[]) =>
      values.length > 0 ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
    const modelIdentityByOperation = new Map<string, { providerId: string; modelId: string; executionPath: string }>();
    for (const event of modelEvents) {
      if (!event.operationId || modelIdentityByOperation.has(event.operationId)) continue;
      if (event.trace?.providerId && event.trace.modelId) {
        modelIdentityByOperation.set(event.operationId, {
          providerId: event.trace.providerId,
          modelId: event.trace.modelId,
          executionPath: event.trace.effectiveConfig?.executionPath ?? 'unknown',
        });
      }
    }
    const qualityGroups = new Map<string, { passed: number; total: number }>();
    for (const event of events) {
      if (event.trace?.actorType !== 'verification' || typeof event.trace.validationPassed !== 'boolean') continue;
      const linkedModel = modelIdentityByOperation.get(event.operationId);
      const providerId = linkedModel?.providerId ?? event.trace.providerId;
      const modelId = linkedModel?.modelId ?? event.trace.modelId;
      const executionPath = linkedModel?.executionPath ?? event.trace.effectiveConfig?.executionPath ?? 'unknown';
      if (!providerId || !modelId) continue;
      const key = `${providerId}:${modelId}:${executionPath}`;
      const quality = qualityGroups.get(key) ?? { passed: 0, total: 0 };
      quality.total += 1;
      if (event.trace.validationPassed) quality.passed += 1;
      qualityGroups.set(key, quality);
    }
    const modelStats = [...modelGroups.values()].map((group) => {
      const first = group[0];
      const durations = group.map((event) => event.durationMs).filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
      const ttft = group.map((event) => event.trace?.ttftMs).filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
      const speeds = group.map((event) => event.trace?.tokensPerSecond).filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
      const promptTokens = group.map((event) => event.trace?.promptTokens).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      const completionTokens = group.map((event) => event.trace?.completionTokens).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      const completed = group.filter((event) => event.status === 'completed').length;
      const failed = group.filter((event) => event.status === 'failed' || event.status === 'interrupted').length;
      const cancelled = group.filter((event) => event.status === 'cancelled').length;
      const executionPath = first.trace?.effectiveConfig?.executionPath ?? 'unknown';
      const quality = qualityGroups.get(`${first.trace?.providerId ?? 'unknown'}:${first.trace?.modelId ?? 'unknown'}:${executionPath}`);
      const qualityPassed = quality?.passed ?? 0;
      const qualityChecks = quality?.total ?? 0;
      return {
        providerId: first.trace?.providerId ?? 'unknown',
        modelId: first.trace?.modelId ?? 'unknown',
        executionPath,
        requests: group.length,
        completed,
        failed,
        cancelled,
        successRate: group.length > 0 ? Math.round((completed / group.length) * 100) : null,
        averageLatencyMs: average(durations),
        latencySamples: durations.length,
        averageTtftMs: average(ttft),
        ttftSamples: ttft.length,
        averageTokensPerSecond: speeds.length > 0
          ? Number((speeds.reduce((sum, value) => sum + value, 0) / speeds.length).toFixed(2))
          : null,
        throughputSamples: speeds.length,
        promptTokens: promptTokens.length > 0 ? promptTokens.reduce((sum, value) => sum + value, 0) : null,
        promptTokenSamples: promptTokens.length,
        completionTokens: completionTokens.length > 0 ? completionTokens.reduce((sum, value) => sum + value, 0) : null,
        completionTokenSamples: completionTokens.length,
        qualityScore: qualityChecks > 0 ? Math.round((qualityPassed / qualityChecks) * 100) : null,
        qualityChecks,
      };
    });
    const taskEvents = events.filter((event) =>
      (event.category === 'agent' || event.category === 'subagent') &&
      event.trace?.operationKind === 'agent' &&
      measurableStatuses.has(event.status),
    );
    const taskGroups = new Map<string, typeof taskEvents>();
    for (const event of taskEvents) {
      const key = event.trace?.actorId ?? event.source;
      const group = taskGroups.get(key) ?? [];
      group.push(event);
      taskGroups.set(key, group);
    }
    const taskStats = [...taskGroups.entries()].map(([agentId, group]) => ({
      agentId,
      tasks: group.length,
      completed: group.filter((event) => event.status === 'completed').length,
      failed: group.filter((event) => event.status === 'failed' || event.status === 'interrupted').length,
      cancelled: group.filter((event) => event.status === 'cancelled').length,
      successRate: group.length > 0 ? Math.round((group.filter((event) => event.status === 'completed').length / group.length) * 100) : null,
      averageDurationMs: average(group.map((event) => event.durationMs).filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0)),
      durationSamples: group.filter((event) => typeof event.durationMs === 'number' && Number.isFinite(event.durationMs) && event.durationMs >= 0).length,
    }));
    const projectTaskExecutionEvents = events.filter((event) => event.details?.taskExecution === true && typeof event.details.executionStatus === 'string');
    const measurableProjectTaskExecutionEvents = projectTaskExecutionEvents.filter((event) => measurableStatuses.has(event.status));
    const projectTaskExecutionDurations = measurableProjectTaskExecutionEvents
      .map((event) => event.durationMs)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0);
    const projectTaskExecutions = {
      attempts: projectTaskExecutionEvents.length,
      completed: measurableProjectTaskExecutionEvents.filter((event) => event.status === 'completed').length,
      failed: measurableProjectTaskExecutionEvents.filter((event) => event.status === 'failed' || event.status === 'interrupted').length,
      cancelled: measurableProjectTaskExecutionEvents.filter((event) => event.status === 'cancelled').length,
      awaitingApproval: projectTaskExecutionEvents.filter((event) => event.details?.executionStatus === 'awaiting_approval').length,
      averageDurationMs: average(projectTaskExecutionDurations),
      durationSamples: projectTaskExecutionDurations.length,
    };
    const gatewayEntries = listGatewayAuditEntries(500);
    const gatewayModelGroups = new Map<string, typeof gatewayEntries>();
    for (const entry of gatewayEntries) {
      if (!entry.resolvedProviderId || !entry.resolvedModel) continue;
      const key = `${entry.resolvedProviderId}:${entry.resolvedModel}:${entry.effectiveConfig?.taskType ?? 'unknown'}`;
      const group = gatewayModelGroups.get(key) ?? [];
      group.push(entry);
      gatewayModelGroups.set(key, group);
    }
    const gatewayModels = [...gatewayModelGroups.values()].map((group) => {
      const first = group[0];
      const completed = group.filter((entry) => entry.statusCode >= 200 && entry.statusCode < 400).length;
      const durations = group.map((entry) => entry.durationMs).filter((value) => Number.isFinite(value) && value >= 0);
      const promptTokens = group.map((entry) => entry.promptTokens).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      const completionTokens = group.map((entry) => entry.completionTokens).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      return {
        providerId: first.resolvedProviderId ?? 'unknown',
        modelId: first.resolvedModel ?? 'unknown',
        taskType: first.effectiveConfig?.taskType ?? 'unknown',
        requests: group.length,
        completed,
        failed: group.length - completed,
        successRate: Math.round((completed / group.length) * 100),
        averageLatencyMs: average(durations),
        latencySamples: durations.length,
        promptTokens: promptTokens.length > 0 ? promptTokens.reduce((sum, value) => sum + value, 0) : null,
        promptTokenSamples: promptTokens.length,
        completionTokens: completionTokens.length > 0 ? completionTokens.reduce((sum, value) => sum + value, 0) : null,
        completionTokenSamples: completionTokens.length,
      };
    });
    const analyticsSystemConfig = readCurrentSystemConfig();
    let hardware: {
      cpu: { model: string; cores: number };
      ram: { totalGb: number; freeGb: number };
      gpus: Array<{ vendor: string; name: string; vramTotalGb: number; vramFreeGb: number }>;
      totalVramGb: number;
      freeVramGb: number;
      recommendedBackend: string;
    } | null = null;
    try {
      const detected = await detectHardware();
      hardware = {
        cpu: detected.cpu,
        ram: detected.ram,
        gpus: detected.gpus.map((gpu) => ({
          vendor: gpu.vendor,
          name: gpu.name,
          vramTotalGb: gpu.vramTotalGb,
          vramFreeGb: gpu.vramFreeGb,
        })),
        totalVramGb: detected.totalVramGb,
        freeVramGb: detected.freeVramGb,
        recommendedBackend: detected.recommendedBackend,
      };
    } catch {
      // Hardware detection is optional; missing measurements remain unavailable.
    }
    let localModels: Array<{
      id: string;
      name: string;
      quant: string;
      sizeGb: number;
      status: string;
      sha256Verified: boolean;
      totalBytes: number;
    }> = [];
    try {
      localModels = listLocalModels().models.map((model) => ({
        id: model.id,
        name: model.name,
        quant: model.quant,
        sizeGb: model.sizeGb,
        status: model.status,
        sha256Verified: model.sha256Verified,
        totalBytes: model.totalBytes,
      }));
    } catch {
      // Local model inventory is optional for analytics.
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      generatedAt: new Date().toISOString(),
      hardware,
      localModels,
      coverage: {
        modelRequests: modelEvents.length,
        agentTasks: taskEvents.length,
        projectTaskExecutions: projectTaskExecutions.attempts,
        objectiveVerifications: events.filter((event) => event.trace?.actorType === 'verification' && typeof event.trace.validationPassed === 'boolean').length,
        gatewayRequests: gatewayEntries.length,
        journalLimit: 5000,
      },
      models: modelStats,
      tasks: taskStats,
      projectTaskExecutions,
      gateway: {
        requests: gatewayEntries.length,
        completed: gatewayEntries.filter((entry) => entry.statusCode >= 200 && entry.statusCode < 400).length,
        failed: gatewayEntries.filter((entry) => entry.statusCode >= 400).length,
        models: gatewayModels,
      },
      retention: {
        agentJournal: { maxRecords: analyticsSystemConfig.unlimited.maxJournalEvents ? null : analyticsSystemConfig.maxJournalEvents, persisted: true },
        operations: { maxRecords: 5000, persisted: true },
        tokenHistory: { maxRecords: 500, persisted: true },
        llamaRequests: { maxRecords: 1000, persisted: true },
        decisionTrace: { maxRecords: 2500, persisted: true },
        gatewayAudit: { maxRecords: MAX_GATEWAY_AUDIT_RECORDS, persisted: true },
        playbookRuns: { maxRecords: 100, persisted: false },
        modelMetrics: { maxRecords: null, persisted: false, resetOnRestart: true },
      },
    });
  });

  app.get('/api/system/token-history', (req, res) => {
    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 100;
    const limit = Number.isInteger(rawLimit) ? rawLimit : 100;
    const entries = listTokenUsageHistory(limit);
    res.json({ ok: true, entries, history: entries });
  });

  app.delete('/api/system/token-history', (_req, res) => {
    clearTokenUsageHistory();
    res.json({ ok: true });
  });

  app.get('/api/system/tests', (_req, res) => {
    const catalog = getSystemTestsCatalog(rootDir);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      categories: SYSTEM_TEST_CATEGORIES,
      catalog,
      run: getSystemTestsSnapshot(),
    });
  });

  app.post('/api/system/tests/run', (req, res) => {
    const result = startSystemTestsRun(rootDir, {
      scope: req.body?.scope,
      categoryId: req.body?.categoryId,
      numbers: req.body?.numbers,
    });
    if (!result.ok) {
      res.status(result.statusCode).json({ ok: false, error: result.error });
      return;
    }
    res.status(202).json({ ok: true, run: result.run });
  });

  app.post('/api/system/tests/cancel', (_req, res) => {
    const run = cancelSystemTestsRun();
    res.json({ ok: true, run });
  });

  const parseDesignerScope = (scopeValue: unknown, projectIdValue: unknown): ConfigurationScope => {
    if (scopeValue === 'global' && projectIdValue === undefined) return { type: 'global' };
    if (scopeValue === 'project' && typeof projectIdValue === 'string' && projectIdValue.trim()) {
      return { type: 'project', projectId: projectIdValue.trim() };
    }
    throw new Error('Укажите область global либо project с projectId');
  };

  app.get('/api/designer/registry', (_req, res) => {
    const registryValidation = validateBuiltInComponentRegistry();
    const defaultNavigationLayout = createDefaultNavigationLayout();
    const navigationValidation = validateNavigationLayout(defaultNavigationLayout);
    if (!registryValidation.valid || !navigationValidation.valid) {
      res.status(500).json({
        ok: false,
        error: 'Реестр встроенных компонентов или макет навигации некорректен',
        diagnostics: [...registryValidation.diagnostics, ...navigationValidation.diagnostics.map((item) => item.message)],
      });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      registry: getBuiltInComponentRegistry(),
      navigationIcons: BUILTIN_NAVIGATION_ICON_IDS,
      defaultNavigationLayout,
      defaultAppearanceTokens: DEFAULT_APPEARANCE_TOKENS,
    });
  });

  app.post('/api/designer/navigation/validate', (req, res) => {
    const validation = validateNavigationLayout(req.body?.layout);
    res.json({ ok: true, validation });
  });

  app.post('/api/designer/appearance/validate', (req, res) => {
    const validation = validateAppearanceTokens(req.body?.appearance);
    res.json({
      ok: true,
      validation,
      ...(validation.valid ? { css: createAppearanceStylesheet(req.body.appearance) } : {}),
    });
  });

  app.post('/api/designer/layout/validate', (req, res) => {
    const validation = validateDashboardLayout(req.body?.layout);
    res.json({ ok: true, validation });
  });

  app.post('/api/designer/blocks/validate-move', (req, res) => {
    const blockId = typeof req.body?.blockId === 'string' ? req.body.blockId.trim() : '';
    const targetPageId = typeof req.body?.targetPageId === 'string' ? req.body.targetPageId.trim() : '';
    const instanceMode = req.body?.instanceMode === 'shared-data' || req.body?.instanceMode === 'independent'
      ? req.body.instanceMode
      : undefined;
    if (!blockId || !targetPageId) {
      res.status(400).json({
        ok: false,
        error: 'Укажите blockId и targetPageId для проверки переносимости блока',
      });
      return;
    }

    const current = readConfigurationDocument({ type: 'global' });
    const navConfig = (current?.config.navigation ?? null) as NavigationLayoutConfig | null;
    const customPageId = targetPageId.startsWith('custom.') ? targetPageId.slice('custom.'.length) : null;
    const customPageBlocks = customPageId && navConfig
      ? navConfig.groups
          .flatMap((g) => g.items)
          .find((item) => item.id === customPageId && item.kind === 'custom')
          ?.customPage?.blocks
      : undefined;
    const bodyPlacements = Array.isArray(req.body?.existingPlacements) ? req.body.existingPlacements : undefined;
    const existingPlacements = bodyPlacements ?? customPageBlocks ?? navConfig?.pageBlocks?.[targetPageId] ?? [];

    const snapshot = getModuleSystemSnapshot();
    const activeModuleIds = new Set(
      snapshot.modules.filter((mod) => mod.enabled && mod.status === 'active').map((mod) => mod.id),
    );
    const grantedPermissions = Array.isArray(req.body?.grantedPermissions)
      ? req.body.grantedPermissions.filter((p: unknown): p is string => typeof p === 'string')
      : undefined;
    const availableDependencies = Array.isArray(req.body?.availableDependencies)
      ? req.body.availableDependencies.filter((d: unknown): d is string => typeof d === 'string')
      : undefined;

    const validation = validatePageBlockPlacement({
      blockId,
      targetPageId,
      existingPlacements,
      instanceMode,
      activeModuleIds,
      ...(grantedPermissions ? { grantedPermissions } : {}),
      ...(availableDependencies ? { availableDependencies } : {}),
    });

    res.json({ ok: true, validation });
  });

  app.get('/api/designer/theme.css', (_req, res) => {
    try {
      const configuration = readConfigurationDocument({ type: 'global' });
      const appearance = configuration?.config.appearance;
      res.setHeader('Cache-Control', 'no-store');
      if (appearance === undefined) {
        res.status(204).end();
        return;
      }
      res.type('text/css').send(createAppearanceStylesheet(appearance));
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось загрузить тему Designer',
      });
    }
  });

  app.get('/api/designer/configuration', (req, res) => {
    try {
      const scope = parseDesignerScope(req.query.scope, req.query.projectId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, configuration: readConfigurationDocument(scope) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось прочитать конфигурацию' });
    }
  });

  app.get('/api/designer/configuration/history', (req, res) => {
    try {
      const scope = parseDesignerScope(req.query.scope, req.query.projectId);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, revisions: listConfigurationHistory(scope) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось прочитать историю конфигурации' });
    }
  });

  app.post('/api/designer/navigation/move-item', async (req, res) => {
    try {
      const itemId = req.body?.itemId;
      const targetGroupId = req.body?.targetGroupId;
      const targetSubsectionIdRaw = req.body?.targetSubsectionId;
      const expectedRevisionValue = req.body?.expectedRevision;
      const targetPosition = req.body?.targetPosition;
      const builtinTargetGroupIds = new Set(
        NAV_GROUPS.filter((group) => group.id !== 'chat-group').map((group) => group.id),
      );

      if (typeof itemId !== 'string' || !itemId.trim()) {
        res.status(400).json({ ok: false, code: 'invalid_item_id', error: 'Требуется корректный itemId' });
        return;
      }
      if (itemId.trim() === 'chat') {
        res.status(403).json({
          ok: false,
          code: 'protected_page',
          error: 'Пункт «Чат» (page.workstation) имеет статус SYSTEM и закреплён в слоте chat-group.',
          protectedReason: 'Составная рабочая область (CenterAgentPane + RightInspectorPane) закреплена в слоте chat-group.',
        });
        return;
      }
      if (typeof targetGroupId !== 'string' || !targetGroupId.trim() || targetGroupId === 'chat-group') {
        res.status(400).json({ ok: false, code: 'invalid_target_group', error: 'Целевая группа недопустима: слот chat-group защищён (SYSTEM)' });
        return;
      }
      if (targetSubsectionIdRaw !== undefined && targetSubsectionIdRaw !== null && typeof targetSubsectionIdRaw !== 'string') {
        res.status(400).json({ ok: false, code: 'invalid_target_subsection', error: 'targetSubsectionId должен быть строкой' });
        return;
      }
      const targetSubsectionId = typeof targetSubsectionIdRaw === 'string' && targetSubsectionIdRaw.trim()
        ? targetSubsectionIdRaw.trim()
        : undefined;

      if (targetPosition !== undefined && (!Number.isSafeInteger(targetPosition) || targetPosition < 0)) {
        res.status(400).json({ ok: false, code: 'invalid_target_position', error: 'targetPosition должна быть неотрицательным целым числом' });
        return;
      }

      if (typeof expectedRevisionValue !== 'string' || !/^(0|[1-9]\d*)$/.test(expectedRevisionValue)) {
        res.status(400).json({ ok: false, code: 'invalid_expected_revision', error: 'expectedRevision должна быть строкой с номером ревизии' });
        return;
      }
      const expectedRevision = Number(expectedRevisionValue);
      if (!Number.isSafeInteger(expectedRevision)) {
        res.status(400).json({ ok: false, code: 'invalid_expected_revision', error: 'expectedRevision вне допустимого диапазона' });
        return;
      }
      const scope: ConfigurationScope = { type: 'global' };
      const current = readConfigurationDocument(scope);
      const currentRevision = current?.revision ?? 0;
      if (currentRevision !== expectedRevision) {
        res.status(409).json({
          ok: false,
          code: 'configuration_revision_conflict',
          error: 'Конфигурация меню изменилась. Обновите её и повторите перенос.',
          revision: currentRevision,
        });
        return;
      }

      const savedNavigation = current?.config.navigation;
      const layout = savedNavigation === undefined
        ? createDefaultNavigationLayout()
        : savedNavigation as unknown as NavigationLayoutConfig;
      const navigationValidation = validateNavigationLayout(layout);
      if (!navigationValidation.valid) {
        res.status(400).json({
          ok: false,
          code: 'invalid_navigation_layout',
          error: navigationValidation.diagnostics.map((item) => item.message).join('; '),
        });
        return;
      }

      const sourceGroup = layout.groups.find((group) => group.items.some((item) => item.id === itemId));
      const movedItem = sourceGroup?.items.find((item) => item.id === itemId);

      const navigationBinding = BUILTIN_NAVIGATION_REGISTRY.find((item) => item.id === itemId);
      const isCustomItem = movedItem?.kind === 'custom';
      if (!navigationBinding && !isCustomItem) {
        res.status(400).json({ ok: false, code: 'invalid_item_id', error: 'Пункт отсутствует в BUILTIN_NAVIGATION_REGISTRY' });
        return;
      }

      if (navigationBinding) {
        const component = getBuiltInComponentRegistry().components.find(
          (candidate) => candidate.id === navigationBinding.componentId,
        );
        if (!component) {
          res.status(404).json({ ok: false, code: 'component_not_found', error: 'Связанная страница не найдена в реестре компонентов' });
          return;
        }
        if (component.protected) {
          res.status(403).json({
            ok: false,
            code: 'protected_page',
            error: component.protectedReason || 'Перемещение этой страницы запрещено',
            protectedReason: component.protectedReason || 'Страница защищена от перемещения',
          });
          return;
        }
      }

      if (!sourceGroup || !movedItem) {
        res.status(404).json({ ok: false, code: 'navigation_item_not_found', error: 'Пункт не найден в текущей конфигурации меню' });
        return;
      }

      const targetGroup = layout.groups.find((group) => group.id === targetGroupId);
      if (!targetGroup || (!builtinTargetGroupIds.has(targetGroupId) && targetGroup.kind !== 'custom')) {
        res.status(400).json({
          ok: false,
          code: targetGroup ? 'invalid_target_group' : 'target_group_not_found',
          error: targetGroup ? 'Целевая группа недопустима' : 'Целевая группа отсутствует в конфигурации меню',
        });
        return;
      }
      if (targetSubsectionId && !(targetGroup.subsections ?? []).some((sub) => sub.id === targetSubsectionId)) {
        res.status(400).json({
          ok: false,
          code: 'target_subsection_not_found',
          error: 'Указанный подраздел отсутствует в целевом разделе',
        });
        return;
      }
      if (sourceGroup.id === targetGroup.id && movedItem.subsectionId === targetSubsectionId) {
        res.status(400).json({ ok: false, code: 'same_navigation_group', error: 'Пункт уже находится в выбранной группе' });
        return;
      }
      if (sourceGroup.id !== targetGroup.id && targetPosition !== undefined && targetPosition !== targetGroup.items.length) {
        res.status(400).json({
          ok: false,
          code: 'unsupported_target_position',
          error: 'Перемещение поддерживает только добавление в конец целевой группы',
        });
        return;
      }

      const updatedMovedItem = targetSubsectionId
        ? { ...movedItem, subsectionId: targetSubsectionId }
        : (() => {
            const { subsectionId: _drop, ...rest } = movedItem;
            return rest;
          })();
      const position = sourceGroup.id === targetGroup.id
        ? targetGroup.items.findIndex((i) => i.id === itemId) + 1
        : targetGroup.items.length + 1;
      const diff = {
        itemId,
        label: movedItem.label,
        fromGroup: { id: sourceGroup.id, label: sourceGroup.label },
        toGroup: { id: targetGroup.id, label: targetGroup.label },
        subsectionId: targetSubsectionId ?? null,
        position,
      };
      const nextLayout: NavigationLayoutConfig = {
        ...layout,
        groups: layout.groups.map((group) => {
          if (sourceGroup.id === targetGroup.id && group.id === targetGroup.id) {
            return {
              ...group,
              items: group.items.map((item) => (item.id === itemId ? updatedMovedItem : item)),
            };
          }
          if (group.id === sourceGroup.id) {
            return { ...group, items: group.items.filter((item) => item.id !== itemId) };
          }
          if (group.id === targetGroup.id) {
            return { ...group, items: [...group.items, updatedMovedItem] };
          }
          return group;
        }),
      };
      if (!requireSideEffectApproval(req, res, 'configuration.apply', 'designer-navigation-move')) return;

      const latest = readConfigurationDocument(scope);
      if ((latest?.revision ?? 0) !== expectedRevision) {
        res.status(409).json({
          ok: false,
          code: 'configuration_revision_conflict',
          error: 'Конфигурация меню изменилась после подтверждения. Перенос не применён.',
          revision: latest?.revision ?? 0,
        });
        return;
      }

      const base = createConfigurationDocument(
        scope,
        { ...(current?.config ?? {}), navigation: layout as unknown as ConfigurationObject['navigation'] },
        currentRevision,
      );
      const draft = createConfigurationDraft(base, { navigation: nextLayout as unknown as ConfigurationObject['navigation'] });
      const analysis = analyzeConfigurationDraft(draft);
      if (!analysis.canApply) {
        res.status(400).json({
          ok: false,
          code: 'configuration_validation_failed',
          error: analysis.diagnostics.map((item) => item.message).join('; '),
        });
        return;
      }

      const document = await applyConfigurationDraft(draft);
      recordAgentEvent({
        category: 'system',
        level: 'info',
        status: 'completed',
        title: 'Страница перемещена между группами',
        summary: `Пункт "${movedItem.label}" перемещён в группу "${targetGroup.label}"`,
        source: 'configuration-manager',
        details: { itemId, fromGroupId: sourceGroup.id, toGroupId: targetGroup.id, subsectionId: targetSubsectionId ?? null, revision: document.revision },
      });
      res.json({
        ok: true,
        applied: true,
        revisionId: String(document.revision),
        revision: document.revision,
        diff,
        configuration: document,
      });
    } catch (err) {
      const status = err instanceof ConfigurationRevisionConflictError ? 409 : 400;
      res.status(status).json({
        ok: false,
        code: status === 409 ? 'configuration_revision_conflict' : 'navigation_move_failed',
        error: err instanceof Error ? err.message : 'Не удалось переместить пункт меню',
      });
    }
  });

  app.post('/api/designer/configuration/drafts', (req, res) => {
    try {
      const scope = parseDesignerScope(req.body?.scope?.type, req.body?.scope?.projectId);
      const current = readConfigurationDocument(scope);
      const base = current ?? createConfigurationDocument(scope, {});
      const draft = createConfigurationDraft(base, req.body?.changes);
      const analysis = analyzeConfigurationDraft(draft);
      const navigationValidation = draft.config.navigation === undefined
        ? null
        : validateNavigationLayout(draft.config.navigation);
      const appearanceValidation = draft.config.appearance === undefined
        ? null
        : validateAppearanceTokens(draft.config.appearance);
      const layoutValidation = scope.type !== 'global' || draft.config.layout === undefined
        ? null
        : validateDashboardLayout(draft.config.layout);
      res.json({ ok: true, draft, analysis, navigationValidation, appearanceValidation, layoutValidation });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось создать черновик' });
    }
  });

  app.post('/api/designer/configuration/apply', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'configuration.apply', 'designer-configuration')) return;
    try {
      const draft = req.body?.draft as ConfigurationDraft;
      if (draft?.scope?.type === 'global' && draft.config?.layout !== undefined) {
        const layoutValidation = validateDashboardLayout(draft.config.layout);
        if (!layoutValidation.valid) {
          res.status(400).json({ ok: false, error: layoutValidation.diagnostics.join('; ') });
          return;
        }
      }
      const document = await applyConfigurationDraft(draft);
      recordAgentEvent({
        category: 'system',
        level: 'info',
        status: 'completed',
        title: 'Конфигурация Designer сохранена',
        summary: `Сохранена ревизия конфигурации ${document.revision}`,
        source: 'configuration-manager',
        details: { revision: document.revision, scopeType: document.scope.type, projectId: document.scope.projectId ?? null },
      });
      res.json({ ok: true, configuration: document });
    } catch (err) {
      const status = err instanceof ConfigurationRevisionConflictError ? 409 : 400;
      res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось сохранить конфигурацию' });
    }
  });

  app.post('/api/designer/configuration/restore', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'configuration.apply', 'designer-configuration-restore')) return;
    try {
      const scope = parseDesignerScope(req.body?.scope?.type, req.body?.scope?.projectId);
      const targetRevision = req.body?.targetRevision;
      const targetDocument = listConfigurationHistory(scope).find((item) => item.revision === targetRevision);
      if (scope.type === 'global' && targetDocument?.config.layout !== undefined) {
        const layoutValidation = validateDashboardLayout(targetDocument.config.layout);
        if (!layoutValidation.valid) {
          res.status(400).json({ ok: false, error: layoutValidation.diagnostics.join('; ') });
          return;
        }
      }
      const document = await restoreConfigurationRevision(
        scope,
        targetRevision,
        req.body?.expectedCurrentRevision,
      );
      recordAgentEvent({
        category: 'system',
        level: 'warning',
        status: 'completed',
        title: 'Конфигурация Designer восстановлена',
        summary: `Создана ревизия ${document.revision} на основе предыдущей конфигурации`,
        source: 'configuration-manager',
        details: { revision: document.revision, scopeType: document.scope.type, projectId: document.scope.projectId ?? null },
      });
      res.json({ ok: true, configuration: document });
    } catch (err) {
      const status = err instanceof ConfigurationRevisionConflictError ? 409 : 400;
      res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось восстановить конфигурацию' });
    }
  });

  app.get('/api/storage/paths', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...getStorageConfiguration() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось прочитать пути хранения' });
    }
  });

  app.put('/api/storage/paths', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'storage.paths.write', 'storage-paths')) return;
    try {
      const result = saveStorageConfiguration({
        dataRoot: req.body?.dataRoot,
        overrides: req.body?.overrides,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, ...result, restartRequired: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось сохранить пути хранения' });
    }
  });

  app.get('/api/settings', async (_req, res) => {
    try {
      res.json({ ok: true, ...(await readAppSettings()) });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка чтения настроек',
      });
    }
  });

  app.get('/api/security/secrets', async (_req, res) => {
    try {
      const manifest = await readAppSettings();
      const settings = manifest?.settings;
      res.json({ ok: true, vault: { configured: Boolean(manifest), backend: 'os-keychain-with-encrypted-vault-fallback' }, integrations: [
        { kind: 'github', id: 'default', label: 'GitHub Personal Access Token', configured: Boolean((settings as typeof settings & { security?: { githubTokenConfigured?: boolean } })?.security?.githubTokenConfigured) },
        { kind: 'cloud-fallback', id: 'default', label: 'Cloud fallback API key', configured: Boolean((settings as typeof settings & { security?: { cloudFallbackConfigured?: boolean } })?.security?.cloudFallbackConfigured) },
        ...(settings?.gateways ?? []).map((g) => ({ kind: 'gateway', id: g.id, label: `${g.name} bot token`, configured: Boolean((g as typeof g & { secretConfigured?: boolean }).secretConfigured) })),
      ], providers: [
        ...(settings?.freeProviders ?? []).map((p) => ({ id: p.id, kind: p.kind, name: p.name, requiresKey: p.requiresKey, configured: Boolean((p as typeof p & { secretConfigured?: boolean }).secretConfigured), scope: 'primary' })),
        ...(settings?.subagentConfig?.providers ?? []).map((p) => ({ id: p.id, kind: p.kind, name: p.name, requiresKey: p.requiresKey, configured: Boolean((p as typeof p & { secretConfigured?: boolean }).secretConfigured), scope: 'subagent' })),
        ...Object.entries(settings?.subagentConfig?.providerProfilesByRole ?? {}).flatMap(([roleId, profile]) => profile.providers.map((p) => ({ id: p.id, kind: p.kind, name: p.name, requiresKey: p.requiresKey, configured: Boolean((p as typeof p & { secretConfigured?: boolean }).secretConfigured), scope: 'subagent', roleId }))),
      ] });
    } catch (err) { res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось прочитать статус секретов' }); }
  });
  app.put('/api/security/integrations/:kind/:id', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'security.secret.write', `integration:${req.params.kind}:${req.params.id}`)) return;
    try { const kind = req.params.kind; if (kind !== 'github' && kind !== 'cloud-fallback' && kind !== 'gateway') { res.status(400).json({ ok: false, error: 'Неизвестный тип секрета' }); return; } await setIntegrationSecret(kind, req.params.id, typeof req.body?.secret === 'string' ? req.body.secret : ''); res.json({ ok: true, configured: true }); }
    catch (err) { res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось сохранить секрет' }); }
  });
  app.delete('/api/security/integrations/:kind/:id', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'security.secret.write', `integration:${req.params.kind}:${req.params.id}`)) return;
    try { const kind = req.params.kind; if (kind !== 'github' && kind !== 'cloud-fallback' && kind !== 'gateway') { res.status(400).json({ ok: false, error: 'Неизвестный тип секрета' }); return; } await clearIntegrationSecret(kind, req.params.id); res.json({ ok: true, configured: false }); }
    catch (err) { res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось удалить секрет' }); }
  });

  app.put('/api/security/providers/:providerId/key', async (req, res) => {
    const scopePrefix = req.query.scope === 'subagent' ? 'subagent-provider' : 'provider';
    if (!requireSideEffectApproval(req, res, 'security.secret.write', `${scopePrefix}:${req.params.providerId}`)) return;
    try { if (req.query.scope === 'subagent') await setSubagentProviderSecret(req.params.providerId, typeof req.body?.apiKey === 'string' ? req.body.apiKey : '', typeof req.query.roleId === 'string' ? req.query.roleId : undefined); else await setProviderSecret(req.params.providerId, typeof req.body?.apiKey === 'string' ? req.body.apiKey : ''); res.json({ ok: true, configured: true }); }
    catch (err) { res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось сохранить ключ' }); }
  });
  app.delete('/api/security/providers/:providerId/key', async (req, res) => {
    const scopePrefix = req.query.scope === 'subagent' ? 'subagent-provider' : 'provider';
    if (!requireSideEffectApproval(req, res, 'security.secret.write', `${scopePrefix}:${req.params.providerId}`)) return;
    try { if (req.query.scope === 'subagent') await clearSubagentProviderSecret(req.params.providerId, typeof req.query.roleId === 'string' ? req.query.roleId : undefined); else await clearProviderSecret(req.params.providerId); res.json({ ok: true, configured: false }); }
    catch (err) { res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось удалить ключ' }); }
  });

  app.put('/api/settings', async (req, res) => {
    try {
      const saved = await saveAppSettings(req.body?.settings);
      const activeProvider = saved.settings.freeProviders.find(
        (provider) => provider.id === saved.settings.activeProviderId,
      );
      const ollamaProvider = activeProvider?.kind === 'ollama' && activeProvider.selectedModel?.trim()
        ? activeProvider
        : undefined;
      if (ollamaProvider) {
        void warmOllamaModel(ollamaProvider).then(() => {
          recordAgentEvent({
            category: 'model',
            level: 'info',
            status: 'completed',
            title: 'Модель Ollama прогрета',
            summary: `Модель ${ollamaProvider.selectedModel} загружена и удерживается в памяти 30 минут`,
            source: 'ollama-runtime',
          });
        }).catch((error) => {
          recordAgentEvent({
            category: 'model',
            level: 'warning',
            status: 'failed',
            title: 'Не удалось прогреть Ollama',
            summary: error instanceof Error ? error.message.slice(0, 240) : 'Ошибка прогрева модели',
            source: 'ollama-runtime',
          });
        });
      }
      recordAgentEvent({
        category: 'system',
        level: 'info',
        status: 'completed',
        title: 'Настройки сохранены',
        summary: `Настройки приложения сохранены · ${new Date(saved.savedAt).toLocaleString('ru-RU')}`,
        source: 'settings',
        details: { savedAt: saved.savedAt },
      });
      res.json({ ok: true, ...saved });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка сохранения настроек',
      });
    }
  });

  // =========================================================================
  // 1. Hardware Detection & Model Recommendation (§1)
  // =========================================================================
  app.get('/api/hardware', async (req, res) => {
    try {
      const targetDir = typeof req.query.dir === 'string' ? req.query.dir : undefined;
      const profile = await detectHardware(targetDir);
      res.json({ ok: true, hardware: profile });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка детекта железа' });
    }
  });

  app.get('/api/hardware/live', async (_req, res) => {
    try {
      const metrics = await getLiveResourceMetrics();
      const llama = getLlamaCppStatus();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        metrics,
        llama: {
          status: llama.status,
          pid: llama.pid,
          modelId: llama.modelId,
          installedBackend: llama.installedBackend ?? null,
          gpu: llama.gpu ?? null,
        },
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка чтения метрик ПК' });
    }
  });

  app.post('/api/hardware/recommend', async (req, res) => {
    try {
      const models = Array.isArray(req.body?.models) ? req.body.models : [];
      const hw = req.body?.hardware ?? (await detectHardware());
      const recommendations = models.map((m: {
        id: string;
        name: string;
        quant?: string;
        sizeGb: number;
        minVramGb?: number;
        minRamGb?: number;
      }) =>
        recommendModelForHardware(
          {
            id: m.id,
            name: m.name,
            quant: m.quant || 'Q4_K_M',
            sizeGb: Number(m.sizeGb) || 4,
            minVramGb: m.minVramGb,
            minRamGb: m.minRamGb,
          },
          hw,
        ),
      );
      res.json({ ok: true, hardware: hw, recommendations });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка подбора моделей' });
    }
  });

  // =========================================================================
  // 2. Real Local Model Manager & Resumable Streaming Downloads (§2)
  // =========================================================================
  app.get('/api/models/local', async (_req, res) => {
    try {
      const state = await scanLocalModels();
      res.json({ ok: true, ...state });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка сканирования папки моделей' });
    }
  });

  app.get('/api/models/local/status', (_req, res) => {
    try {
      res.json({ ok: true, ...listLocalModels() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось получить состояние локальных моделей' });
    }
  });

  const getLocalLlamaApiBaseUrl = (): string => {
    const runtime = getLlamaCppStatus();
    if (runtime.status !== 'ready') throw new Error('llama-server не запущен или ещё не подтвердил готовность.');
    const parsed = new URL(runtime.baseUrl);
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' ||
      parsed.pathname.replace(/\/+$/, '') !== '/v1' || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error('Разрешён только локальный llama-server endpoint на 127.0.0.1 с путём /v1.');
    }
    return parsed.origin + '/v1';
  };
  const benchmarkHistoryPath = path.join(ensureOneCoreDirs().logsDir, 'benchmarks', 'llama-server.json');
  const readBenchmarkHistory = (): Array<Record<string, unknown>> => {
    try {
      if (!fs.existsSync(benchmarkHistoryPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(benchmarkHistoryPath, 'utf8')) as unknown;
      return Array.isArray(parsed) ? parsed.slice(-20) as Array<Record<string, unknown>> : [];
    } catch {
      return [];
    }
  };
  const writeBenchmarkHistory = (history: Array<Record<string, unknown>>): void => {
    fs.mkdirSync(path.dirname(benchmarkHistoryPath), { recursive: true });
    const temporaryPath = `${benchmarkHistoryPath}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(history.slice(-20), null, 2), 'utf8');
    fs.renameSync(temporaryPath, benchmarkHistoryPath);
  };
  const sampleLlamaRuntimeUsage = async (): Promise<{
    activeSlots: number;
    totalSlots: number;
    usedContextTokens: number;
    totalContextTokens: number;
  } | null> => {
    try {
      const baseUrl = getLocalLlamaApiBaseUrl();
      const response = await fetch(`${new URL(baseUrl).origin}/slots`, {
        signal: AbortSignal.timeout(1500),
        redirect: 'error',
      });
      if (!response.ok) return null;
      const payload = await response.json() as unknown;
      if (!Array.isArray(payload)) return null;
      const slots = payload.map((entry: unknown) => {
        const slot = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        const params = slot.params && typeof slot.params === 'object' ? slot.params as Record<string, unknown> : {};
        const nCtx = typeof slot.n_ctx === 'number' ? slot.n_ctx : typeof params.n_ctx === 'number' ? params.n_ctx : null;
        const nPast = typeof slot.n_past === 'number' ? slot.n_past : typeof slot.n_past_tokens === 'number' ? slot.n_past_tokens : null;
        return {
          active: slot.is_processing === true || slot.isProcessing === true,
          nCtx: nCtx !== null && Number.isFinite(nCtx) && nCtx >= 0 ? nCtx : null,
          nPast: nPast !== null && Number.isFinite(nPast) && nPast >= 0 ? nPast : null,
        };
      });
      return {
        activeSlots: slots.filter((slot) => slot.active).length,
        totalSlots: slots.length,
        usedContextTokens: slots.reduce((sum, slot) => sum + (slot.nPast ?? 0), 0),
        totalContextTokens: slots.reduce((sum, slot) => sum + (slot.nCtx ?? 0), 0),
      };
    } catch {
      return null;
    }
  };

  app.get('/api/models/llama-cpp/telemetry', async (_req, res) => {
    try {
      const baseUrl = getLocalLlamaApiBaseUrl();
      const response = await fetch(`${new URL(baseUrl).origin}/slots`, { signal: AbortSignal.timeout(2500), redirect: 'error' });
      if (!response.ok) {
        res.status(502).json({ ok: false, error: `llama-server /slots вернул HTTP ${response.status}.` });
        return;
      }
      const payload = await response.json() as unknown;
      if (!Array.isArray(payload)) {
        res.status(502).json({ ok: false, error: 'llama-server /slots вернул неожиданный формат.' });
        return;
      }
      const slots = payload.map((entry: unknown, index: number) => {
        const slot = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        const params = slot.params && typeof slot.params === 'object' ? slot.params as Record<string, unknown> : {};
        const numeric = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0;
        return {
          id: numeric(slot.id) || index,
          isProcessing: slot.is_processing === true || slot.isProcessing === true,
          state: typeof slot.state === 'string' ? slot.state : null,
          nCtx: typeof slot.n_ctx === 'number' ? numeric(slot.n_ctx) : typeof params.n_ctx === 'number' ? numeric(params.n_ctx) : null,
          nPast: typeof slot.n_past === 'number' ? numeric(slot.n_past) : typeof slot.n_past_tokens === 'number' ? numeric(slot.n_past_tokens) : null,
          nTokens: typeof slot.n_tokens === 'number' ? numeric(slot.n_tokens) : null,
        };
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, baseUrl, slots, sampledAt: new Date().toISOString() });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось получить телеметрию llama-server.';
      res.status(message.includes('не запущен') ? 409 : 502).json({ ok: false, error: message });
    }
  });

  app.get('/api/models/llama-cpp/requests', (req, res) => {
    const parsedLimit = Number(req.query.limit ?? 100);
    const limit = Number.isInteger(parsedLimit) ? Math.min(500, Math.max(1, parsedLimit)) : 100;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, history: listLlamaRequestHistory(limit) });
  });

  app.get('/api/models/llama-cpp/benchmark/history', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, history: readBenchmarkHistory() });
  });

  app.post('/api/models/llama-cpp/benchmark/history', (req, res) => {
    const candidate = req.body?.run;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      res.status(400).json({ ok: false, error: 'Не передан результат benchmark.' });
      return;
    }
    const item = candidate as Record<string, unknown>;
    const results = Array.isArray(item.results) ? item.results : [];
    const validNumber = (value: unknown): value is number =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0;
    if (
      typeof item.id !== 'string' || item.id.length > 100 ||
      typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt)) ||
      typeof item.model !== 'string' || item.model.length > 200 ||
      !Number.isInteger(item.requestCount) || Number(item.requestCount) < 1 || Number(item.requestCount) > 6 ||
      !Number.isInteger(item.successful) || !Number.isInteger(item.failed) ||
      Number(item.successful) + Number(item.failed) !== Number(item.requestCount) ||
      !(item.totalTokens === null || validNumber(item.totalTokens)) || !validNumber(item.totalDurationMs) ||
      !(item.aggregateTokensPerSecond === null || validNumber(item.aggregateTokensPerSecond)) || results.length !== Number(item.requestCount)
    ) {
      res.status(400).json({ ok: false, error: 'Результат benchmark содержит некорректные поля.' });
      return;
    }
    const validResults = results.every((entry: unknown, index: number) => {
      const result = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
      return result.index === index + 1 &&
        typeof result.prompt === 'string' && result.prompt.length <= 3000 &&
        validNumber(result.latencyMs) && (result.completionTokens === null || validNumber(result.completionTokens)) &&
        (result.tokensPerSecond === null || validNumber(result.tokensPerSecond)) &&
        (result.error === undefined || (typeof result.error === 'string' && result.error.length <= 500));
    });
    if (!validResults) {
      res.status(400).json({ ok: false, error: 'Строка benchmark содержит некорректные поля.' });
      return;
    }
    const safeResults = results.map((entry: unknown) => {
      const result = entry as Record<string, unknown>;
      return {
        index: result.index, prompt: result.prompt, latencyMs: result.latencyMs,
        completionTokens: result.completionTokens, tokensPerSecond: result.tokensPerSecond,
        ...(typeof result.error === 'string' ? { error: result.error } : {}),
      };
    });
    const run = {
      id: item.id, createdAt: item.createdAt, model: item.model,
      requestCount: item.requestCount, successful: item.successful, failed: item.failed,
      totalTokens: item.totalTokens, totalDurationMs: item.totalDurationMs,
      aggregateTokensPerSecond: item.aggregateTokensPerSecond, results: safeResults,
    };
    const history = [...readBenchmarkHistory(), run as unknown as Record<string, unknown>].slice(-20);
    writeBenchmarkHistory(history);
    res.json({ ok: true, history });
  });

  app.get('/api/models/llama-cpp/status', (_req, res) => {
    res.json({ ok: true, ...getLlamaCppStatus() });
  });

  app.get('/api/models/llama-cpp/operation', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, operation: getLlamaCppOperationProgress(), history: getLlamaCppOperationHistory() });
  });

  app.get('/api/models/llama-cpp/checks', async (req, res) => {
    try {
      const force = req.query.force === '1' || req.query.force === 'true';
      const manifest = await readAppSettings();
      const settings = manifest?.settings;
      const executablePath = settings?.appSettings?.llamaServerPath || 'llama-server';
      const installation = await getLlamaCppInstallationStatus(executablePath, { force });
      const provider = settings?.freeProviders?.find((item) => item.kind === 'llama-cpp');
      const baseUrl = provider?.baseUrl || getLlamaCppStatus().baseUrl || 'http://127.0.0.1:8080/v1';
      let healthUrl: string;
      try {
        const parsed = new URL(baseUrl);
        healthUrl = `http://127.0.0.1:${parsed.port || '80'}/health`;
      } catch {
        healthUrl = 'http://127.0.0.1:8080/health';
      }
      let running = false;
      try {
        const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
        running = response.ok;
        await response.body?.cancel().catch(() => undefined);
      } catch {
        running = false;
      }
      res.json({ ok: true, ...installation, running });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось проверить llama-server.' });
    }
  });

  app.get('/api/models/local-apps/checks', async (_req, res) => {
    try {
      const [ollama, lmstudio] = await Promise.all([getLocalAiAppStatus('ollama'), getLocalAiAppStatus('lmstudio')]);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, apps: { ollama, lmstudio } });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось проверить локальные приложения.' });
    }
  });

  app.post('/api/models/local-apps/:app/download', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.download', String(req.params.app || 'local-app-installer'))) return;
    try {
      const result = await downloadLocalAiAppInstaller(req.params.app);
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось скачать установщик.' });
    }
  });

  app.get('/api/models/llama-cpp/diagnostics', async (_req, res) => {
    try {
      const manifest = await readAppSettings();
      const settings = manifest?.settings;
      const configuredPath = settings?.appSettings?.llamaServerPath || 'llama-server';
      const [installation, hardware] = await Promise.all([
        getLlamaCppInstallationStatus(configuredPath),
        detectHardware(),
      ]);
      const runtime = getLlamaCppStatus();
      const report = {
        generatedAt: new Date().toISOString(),
        application: {
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
        },
        llamaServer: installation,
        inferenceSettings: settings?.inferenceSettings ?? null,
        runtime: {
          status: runtime.status,
          pid: runtime.pid,
          modelId: runtime.modelId,
          modelPath: runtime.modelPath,
          baseUrl: runtime.baseUrl,
          error: runtime.error,
          requestedGpuBackend: runtime.requestedGpuBackend ?? null,
          requestedGpuLayers: runtime.requestedGpuLayers ?? null,
          installedBackend: runtime.installedBackend ?? installation.backend,
          gpu: runtime.gpu ?? null,
          output: runtime.output,
        },
        hardware,
        operation: getLlamaCppOperationProgress(),
        operationHistory: getLlamaCppOperationHistory(),
      };
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'attachment; filename="onecoreai-llama-server-diagnostics.json"');
      res.type('application/json').send(JSON.stringify(report, null, 2));
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Не удалось собрать диагностику llama-server.',
      });
    }
  });

  app.post('/api/models/llama-cpp/archive', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', 'llama-cpp-runtime-archive-install')) return;
    if (['ready', 'loading'].includes(getLlamaCppStatus().status)) {
      res.status(409).json({ ok: false, error: 'Остановите llama-server перед установкой архива.' });
      return;
    }

    const rawName = decodeHeaderValue(req.header('X-Archive-Name'));
    const fileName = path.basename(rawName);
    if (!/\.(zip|tar\.gz)$/i.test(fileName) || fileName !== rawName) {
      res.status(400).json({ ok: false, error: 'Передайте имя архива с расширением .zip или .tar.gz в заголовке X-Archive-Name.' });
      return;
    }
    const contentLength = Number(req.header('Content-Length') || 0);
    if (contentLength > 2 * 1024 * 1024 * 1024) {
      res.status(413).json({ ok: false, error: 'Размер архива превышает 2 GB.' });
      return;
    }

    const tempBase = ensureOneCoreDirs().tempDir;
    const uploadDir = fs.mkdtempSync(path.join(tempBase, 'onecore-llama-archive-'));
    const archivePath = path.join(uploadDir, fileName);
    const output = fs.createWriteStream(archivePath, { flags: 'wx' });
    let receivedBytes = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        const onData = (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (receivedBytes > 2 * 1024 * 1024 * 1024) {
            req.pause();
            req.unpipe(output);
            output.destroy();
            reject(new Error('Размер архива превышает 2 GB.'));
          }
        };
        req.on('data', onData);
        req.once('error', reject);
        output.once('error', reject);
        output.once('finish', resolve);
        req.pipe(output);
      });
      if (receivedBytes === 0) throw new Error('Получен пустой архив.');
      const result = await installLlamaCppArchive(archivePath);
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Не удалось загрузить или установить архив llama-server.',
      });
    } finally {
      output.destroy();
      fs.rmSync(uploadDir, { recursive: true, force: true });
    }
  });

  app.post('/api/models/llama-cpp/start', async (_req, res) => {
    updateLlamaCppOperationProgress({ active: true, action: 'start', phase: 'starting', message: 'Запускаю llama-server…', sourcePath: null, targetPath: null, percent: null });
    try {
      const state = await startLlamaCppServer();
      updateLlamaCppOperationProgress({ active: false, action: null, phase: 'completed', message: 'llama-server запущен и отвечает на проверку готовности.' });
      res.json({ ok: true, ...state });
    } catch (err) {
      const state = getLlamaCppStatus();
      updateLlamaCppOperationProgress({ active: false, action: null, phase: 'error', message: err instanceof Error ? err.message : 'Не удалось запустить llama-server.' });
      res.status(400).json({
        ok: false,
        ...state,
        error: err instanceof Error ? err.message : 'Не удалось запустить llama-server.',
      });
    }
  });

  app.post('/api/models/llama-cpp/stop', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', 'llama-cpp-server')) return;
    updateLlamaCppOperationProgress({ active: true, action: 'stop', phase: 'stopping', message: 'Останавливаю llama-server…', percent: null });
    try {
      const state = await stopLlamaCppServer();
      updateLlamaCppOperationProgress({ active: false, action: null, phase: 'completed', message: 'llama-server остановлен.' });
      res.json({ ok: true, ...state });
    } catch (err) {
      updateLlamaCppOperationProgress({ active: false, action: null, phase: 'error', message: err instanceof Error ? err.message : 'Не удалось остановить llama-server.' });
      res.status(500).json({
        ok: false,
        ...getLlamaCppStatus(),
        error: err instanceof Error ? err.message : 'Не удалось остановить llama-server.',
      });
    }
  });

  app.post('/api/models/llama-cpp/download', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', 'llama-cpp-runtime-download')) return;
    if (['ready', 'loading'].includes(getLlamaCppStatus().status)) {
      res.status(409).json({ ok: false, error: 'Остановите llama-server перед заменой архива llama.cpp.' });
      return;
    }
    try {
      const [hardware, manifest] = await Promise.all([detectHardware(), readAppSettings()]);
      const gpuBackend = manifest?.settings.inferenceSettings?.gpuBackend ?? 'auto';
      const hasNvidiaGpu = hardware.gpus.some((gpu) => gpu.vendor === 'nvidia');
      if (gpuBackend === 'cuda' && !hasNvidiaGpu) {
        throw new Error('Выбран backend CUDA, но NVIDIA GPU не обнаружена через nvidia-smi.');
      }
      if (gpuBackend === 'vulkan') {
        throw new Error('Автоматический установщик OneCoreAI сейчас не поставляет Vulkan-сборку llama.cpp. CPU-сборка вместо неё не будет выбрана.');
      }
      const cudaVersionMatch = hardware.backendVersion?.match(/(\d+\.\d+)/);
      const result = await downloadLlamaCppRuntime(
        gpuBackend === 'cuda' || (gpuBackend === 'auto' && hasNvidiaGpu),
        hasNvidiaGpu ? cudaVersionMatch?.[1] ?? null : null,
      );
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось скачать llama.cpp.' });
    }
  });

  app.post('/api/models/llama-cpp/download/remove', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', 'llama-cpp-runtime-download-remove')) return;
    try {
      removeDownloadedLlamaCppRuntime();
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось удалить архив llama.cpp.' });
    }
  });

  app.post('/api/models/llama-cpp/uninstall', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', 'llama-cpp-runtime-uninstall')) return;
    if (['ready', 'loading'].includes(getLlamaCppStatus().status)) {
      res.status(409).json({ ok: false, error: 'Сначала остановите llama-server.' });
      return;
    }
    try {
      await uninstallLlamaCppRuntime();
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось удалить установленный runtime.' });
    }
  });

  app.post('/api/models/llama-cpp/install', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', 'llama-cpp-runtime-install')) return;
    if (['ready', 'loading'].includes(getLlamaCppStatus().status)) {
      res.status(409).json({ ok: false, error: 'Остановите llama-server перед установкой runtime.' });
      return;
    }
    try {
      const keepManualPath = req.body?.keepManualPath === true;
      const result = await installLlamaCppRuntime({ forceSelect: !keepManualPath });
      res.json({ ok: true, ...result });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'Не удалось установить llama.cpp.' });
    }
  });

  app.post('/api/models/download', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.download', String(req.body?.repoId || req.body?.filename || 'model-download'))) return;
    try {
      const {
        repoId,
        name,
        quant,
        filename,
        downloadUrl,
        sizeGb,
        totalBytes,
        minVramGb,
        minRamGb,
        license,
        expectedSha256,
        targetDir,
      } = req.body ?? {};

      if (!downloadUrl || typeof downloadUrl !== 'string') {
        res.status(400).json({ ok: false, error: 'Не указан downloadUrl для скачивания модели' });
        return;
      }

      const record = startModelDownload({
        repoId: typeof repoId === 'string' && repoId ? repoId : `direct/${filename || 'model.gguf'}`,
        name: typeof name === 'string' && name ? name : filename || 'GGUF Model',
        quant: typeof quant === 'string' ? quant : 'GGUF',
        filename: typeof filename === 'string' && filename ? filename : 'model.gguf',
        downloadUrl,
        sizeGb: typeof sizeGb === 'number' ? sizeGb : undefined,
        totalBytes: typeof totalBytes === 'number' ? totalBytes : undefined,
        minVramGb: typeof minVramGb === 'number' ? minVramGb : undefined,
        minRamGb: typeof minRamGb === 'number' ? minRamGb : undefined,
        license: typeof license === 'string' ? license : 'open-weights',
        expectedSha256: typeof expectedSha256 === 'string' ? expectedSha256 : null,
        targetDir: typeof targetDir === 'string' ? targetDir : undefined,
      });

      res.status(202).json({ ok: true, model: record });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка запуска загрузки' });
    }
  });

  app.post('/api/models/download/:id/pause', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', req.params.id)) return;
    const model = pauseModelDownload(req.params.id);
    if (!model) {
      res.status(404).json({ ok: false, error: 'Загрузка не найдена' });
      return;
    }
    res.json({ ok: true, model });
  });

  app.post('/api/models/download/:id/resume', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', req.params.id)) return;
    const model = resumeModelDownload(req.params.id);
    if (!model) {
      res.status(404).json({ ok: false, error: 'Модель не найдена' });
      return;
    }
    res.json({ ok: true, model });
  });

  app.post('/api/models/ollama/pull', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.download', String(req.body?.modelName || 'ollama-pull'))) return;
    try {
      const modelName = typeof req.body?.modelName === 'string' ? req.body.modelName : '';
      const ollamaUrl = typeof req.body?.ollamaUrl === 'string' ? req.body.ollamaUrl : undefined;
      const model = startOllamaModelPull({ modelName, ollamaUrl });
      res.status(202).json({ ok: true, model });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка Ollama pull' });
    }
  });

  app.post('/api/models/import', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', String(req.body?.filePath || 'model-import'))) return;
    try {
      const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath : '';
      const model = await importLocalModelFile(filePath);
      res.json({ ok: true, model });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка импорта файла' });
    }
  });

  app.post('/api/models/local/:id/activate', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', req.params.id)) return;
    const previousActiveModelId = listLocalModels().activeModelId;
    const result = activateLocalModel(req.params.id);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    const runtime = getLlamaCppStatus();
    if (runtime.modelId && runtime.modelId !== req.params.id && runtime.status !== 'stopped') {
      try {
        await stopLlamaCppServer();
      } catch (error) {
        if (previousActiveModelId) activateLocalModel(previousActiveModelId);
        res.status(500).json({
          ok: false,
          error: error instanceof Error ? error.message : 'Не удалось остановить текущий llama-server.',
        });
        return;
      }
    }
    res.json(result);
  });

  app.post('/api/models/local/:id/load', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', req.params.id)) return;
    const previousActiveModelId = listLocalModels().activeModelId;
    const result = activateLocalModel(req.params.id);
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }

    const runtime = getLlamaCppStatus();
    if (runtime.modelId && runtime.modelId !== req.params.id && runtime.status !== 'stopped') {
      try {
        await stopLlamaCppServer();
      } catch (error) {
        if (previousActiveModelId) activateLocalModel(previousActiveModelId);
        res.status(500).json({
          ok: false,
          error: error instanceof Error ? error.message : 'Не удалось остановить текущий llama-server.',
        });
        return;
      }
    }

    updateLlamaCppOperationProgress({
      active: true,
      action: 'start',
      phase: 'starting',
      message: 'Запускаю выбранную GGUF-модель в llama-server…',
      sourcePath: null,
      targetPath: null,
      percent: null,
    });
    try {
      const state = await startLlamaCppServer();
      updateLlamaCppOperationProgress({
        active: false,
        action: null,
        phase: 'completed',
        message: 'Выбранная GGUF-модель загружена и llama-server готов.',
      });
      res.json({ ok: true, activeModelId: req.params.id, ...state });
    } catch (error) {
      const state = getLlamaCppStatus();
      const message = error instanceof Error ? error.message : 'Не удалось загрузить модель в llama-server.';
      updateLlamaCppOperationProgress({
        active: false,
        action: null,
        phase: 'error',
        message,
      });
      res.status(400).json({ ok: false, ...state, error: message });
    }
  });

  app.delete('/api/models/local/:id', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'model.manage', req.params.id)) return;
    const runtime = getLlamaCppStatus();
    if (runtime.modelId === req.params.id && runtime.status !== 'stopped') {
      try {
        await stopLlamaCppServer();
      } catch (error) {
        res.status(500).json({
          ok: false,
          error: error instanceof Error ? error.message : 'Не удалось остановить текущий llama-server.',
        });
        return;
      }
    }
    try {
      const result = deleteLocalModel(req.params.id);
      res.json({ ok: result.deleted, ...result });
    } catch (error) {
      res.status(500).json({
        ok: false,
        error: error instanceof Error ? error.message : 'Не удалось удалить модель.',
      });
    }
  });

  // =========================================================================
  // 3. Hugging Face Search & Model File Blobs Proxy (§1 & §2)
  // =========================================================================
  app.get('/api/hf/models', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const filterMode = typeof req.query.mode === 'string' ? req.query.mode : 'llama.cpp';
    const rawSort = typeof req.query.sort === 'string' ? req.query.sort : 'downloads';
    const sortBy = ['downloads', 'likes', 'lastModified'].includes(rawSort) ? rawSort : 'downloads';
    const cacheKey = `${filterMode}::${sortBy}::${q.toLowerCase()}`;

    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      res.json(cached.data);
      return;
    }

    try {
      const url = new URL('https://huggingface.co/api/models');
      if (filterMode === 'llama.cpp') {
        url.searchParams.set('apps', 'llama.cpp');
      } else {
        url.searchParams.set('filter', 'gguf');
      }
      url.searchParams.set('sort', sortBy);
      url.searchParams.set('direction', '-1');
      url.searchParams.set('limit', '24');
      url.searchParams.set('search', q || 'coder gguf');

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7500);
      const response = await fetch(url.toString(), {
        headers: { Accept: 'application/json', 'User-Agent': 'ONECOREAI/1.0' },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!response.ok) {
        throw new Error(`Hugging Face API returned ${response.status}`);
      }

      const rawModels = (await response.json()) as HFModelRaw[];
      const normalized = rawModels
        .filter((m) => m.id)
        .slice(0, 24)
        .map((m) => {
          const paramsB = estimateParamsBillions(m.id);
          const estQ4SizeGb = Number((paramsB * 0.62 + 0.4).toFixed(1));
          const estVramGb = Number((estQ4SizeGb + 1.1).toFixed(1));
          const estRamGb = Number((estVramGb + 2.0).toFixed(1));
          const author = m.author || m.id.split('/')[0] || 'community';
          const name = m.id.includes('/') ? m.id.split('/')[1] : m.id;

          return {
            id: m.id,
            repoId: m.id,
            name,
            author,
            downloads: m.downloads ?? 0,
            likes: m.likes ?? 0,
            license: extractLicense(m.tags),
            lastModified: m.lastModified ?? new Date().toISOString(),
            tags: (m.tags ?? []).slice(0, 8),
            quantizations: inferQuantizations(m.tags, m.id),
            defaultQuant: 'Q4_K_M',
            sizeGb: estQ4SizeGb,
            minVramGb: estVramGb,
            minRamGb: estRamGb,
            source: 'huggingface' as const,
            url: `https://huggingface.co/${m.id}`,
          };
        });

      const payload = {
        source: 'huggingface-live',
        query: q,
        count: normalized.length,
        models: normalized,
      };
      searchCache.set(cacheKey, { ts: Date.now(), data: payload });
      res.json(payload);
    } catch (err) {
      res.status(502).json({
        source: 'huggingface-error',
        error: err instanceof Error ? err.message : 'Network error',
        models: [],
      });
    }
  });

  app.get('/api/hf/model', async (req, res) => {
    const repoId = typeof req.query.repoId === 'string' ? req.query.repoId.trim() : '';
    if (!repoId || !repoId.includes('/')) {
      res.status(400).json({ error: 'Valid repoId (owner/model) is required' });
      return;
    }

    const cached = detailCache.get(repoId);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      res.json(cached.data);
      return;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      const encodedRepo = repoId.split('/').map((s) => encodeURIComponent(s)).join('/');

      const response = await fetch(`https://huggingface.co/api/models/${encodedRepo}?blobs=true`, {
        headers: { Accept: 'application/json', 'User-Agent': 'ONECOREAI/1.0' },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!response.ok) {
        throw new Error(`Hugging Face model API returned ${response.status}`);
      }

      const raw = (await response.json()) as HFModelDetailRaw;
      const ggufFiles = (raw.siblings ?? [])
        .filter((s) => s.rfilename.toLowerCase().endsWith('.gguf'))
        .map((s) => {
          const bytes = s.lfs?.size ?? s.size ?? 0;
          const sizeGb = Number((bytes / (1024 * 1024 * 1024)).toFixed(2));
          const quantMatch = s.rfilename.match(/(Q\d_[A-Z0-9_]+|IQ\d_[A-Z0-9_]+|F16|BF16)/i);
          return {
            filename: s.rfilename,
            quant: quantMatch ? quantMatch[1].toUpperCase() : 'GGUF',
            sizeBytes: bytes,
            sizeGb,
            sha256: s.lfs?.sha256 ?? null,
            downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${s.rfilename}`,
          };
        })
        .sort((a, b) => a.sizeBytes - b.sizeBytes);

      const payload = {
        repoId: raw.id,
        license: extractLicense(raw.tags, raw.cardData?.license),
        downloads: raw.downloads ?? 0,
        likes: raw.likes ?? 0,
        files: ggufFiles,
      };
      detailCache.set(repoId, { ts: Date.now(), data: payload });
      res.json(payload);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Network error', files: [] });
    }
  });

  // =========================================================================
  // 4. Filesystem Directory Browser & Native Folder Picker (§4.2)
  // =========================================================================
  app.get('/api/fs/browse', async (req, res) => {
    try {
      const dir = typeof req.query.path === 'string' ? req.query.path : undefined;
      const result = await browseDirectory(dir);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка обзора папок' });
    }
  });

  app.post('/api/fs/mkdir', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'filesystem.create-directory', String(req.body?.parentDir || '') + '/' + String(req.body?.name || ''))) return;
    try {
      const parentDir = typeof req.body?.parentDir === 'string' ? req.body.parentDir : '';
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const created = await createDirectory(parentDir, name);
      res.json({ ok: true, ...created });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка создания папки' });
    }
  });

  app.post('/api/fs/pick-native', async (_req, res) => {
    const result = await tryNativeFolderPicker();
    res.json(result);
  });

  // =========================================================================
  // 5. Real Projects CRUD & Real Workspace Operations (§3 & §4)
  // =========================================================================
  app.get('/api/projects', (_req, res) => {
    res.json({ ok: true, ...listProjects() });
  });

  app.post('/api/projects', async (req, res) => {
    try {
      const project = await createOrUpdateProject(req.body ?? {});
      recordProjectMemory(project.id, 'Проект создан');
      res.status(201).json({ ok: true, project });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка сохранения проекта' });
    }
  });

  app.put('/api/projects/:id', async (req, res) => {
    try {
      const project = await createOrUpdateProject({ ...(req.body ?? {}), id: req.params.id });
      recordProjectMemory(project.id, 'Настройки проекта обновлены');
      res.json({ ok: true, project });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка обновления проекта' });
    }
  });

  app.post('/api/projects/activate', (req, res) => {
    try {
      const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : '';
      const result = setActiveProjectId(projectId);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка выбора проекта' });
    }
  });

  app.post('/api/projects/:id/activate', (req, res) => {
    try {
      const result = setActiveProjectId(req.params.id);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : 'Проект не найден' });
    }
  });

  app.delete('/api/projects/:id', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'project.delete', req.params.id)) return;
    const result = await deleteProjectRecord(req.params.id);
    if (result.deleted) {
      deleteProjectActionLog(req.params.id);
      deleteAgentJournalEventsForProject(req.params.id);
      await flushAgentJournal();
    }
    res.json({ ok: result.deleted, ...result });
  });

  app.get('/api/projects/:id/workspace', (req, res) => {
    try {
      res.json({ ok: true, workspace: getProjectWorkspaceData(req.params.id) });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : 'Проект не найден' });
    }
  });

  app.get('/api/tasks', (_req, res) => {
    try {
      const projects = listProjects().projects;
      const tasks = projects.flatMap((project) =>
        getProjectWorkspaceData(project.id).tasks.map((task) => ({
          ...task,
          projectId: project.id,
          projectName: project.name,
        })),
      );
      res.json({ ok: true, tasks });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка чтения задач' });
    }
  });

  app.get('/api/project-history', (_req, res) => {
    try {
      const projects = listProjects().projects;
      const entries = projects.flatMap((project) =>
        readProjectActionLog(project.id).map((entry) => ({ ...entry, projectName: project.name })),
      ).sort((left, right) => right.timestamp.localeCompare(left.timestamp));
      res.json({ ok: true, entries });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка чтения истории проектов' });
    }
  });

  app.post('/api/projects/:id/tasks', (req, res) => {
    try {
      const task = saveProjectTask(req.params.id, req.body ?? {});
      recordProjectMemory(req.params.id, `Добавлена задача: ${task.title}`);
      res.status(201).json({ ok: true, task, workspace: getProjectWorkspaceData(req.params.id) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка сохранения задачи' });
    }
  });

  app.put('/api/projects/:id/tasks/:taskId', (req, res) => {
    try {
      const task = saveProjectTask(req.params.id, { ...(req.body ?? {}), id: req.params.taskId });
      recordProjectMemory(req.params.id, `Изменена задача: ${task.title}`);
      res.json({ ok: true, task, workspace: getProjectWorkspaceData(req.params.id) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка обновления задачи' });
    }
  });

  app.post('/api/projects/:id/tasks/:taskId/execute', async (req, res) => {
    const projectId = req.params.id;
    const taskId = req.params.taskId;
    const operationId = String(res.locals.operationId ?? '') || `task-run-${crypto.randomBytes(8).toString('hex')}`;
    const operationSignal = res.locals.operationSignal as AbortSignal | undefined;
    const startedAt = getOperation(operationId)?.startedAt ?? new Date().toISOString();
    let task: ReturnType<typeof getProjectWorkspaceData>['tasks'][number] | null = null;
    let executionStarted = false;
    let contextPackageId = '';
    let contextHash = '';

    try {
      const project = getProjectById(projectId);
      if (!project) throw new Error('Проект не найден.');
      if (project.folderSource !== 'local') {
        throw new Error('Автоматическое выполнение задач пока поддерживается только для локальных проектов.');
      }

      const currentTask = getProjectWorkspaceData(projectId).tasks.find((item) => item.id === taskId);
      if (!currentTask) throw new Error('Задача проекта не найдена.');
      task = currentTask;
      if (currentTask.status === 'done') {
        res.status(409).json({ ok: false, error: 'Задача уже отмечена как выполненная.' });
        return;
      }
      const duplicateRun = listOperations(5000).some((operation) =>
        operation.id !== operationId && operation.status === 'running' && operation.path === req.path,
      );
      if (duplicateRun) {
        res.status(409).json({ ok: false, error: 'Эта задача уже выполняется.' });
        return;
      }

      const settingsManifest = await readAppSettings();
      const systemConfig = normalizeSystemConfig(settingsManifest?.settings.systemConfig);
      const authorityMode = resolveVerifiedAuthorityMode(undefined, settingsManifest?.settings);
      const routeResolution = await resolveModelRouteWithSecrets({
        taskType: 'coding',
        credentialScope: 'primary',
        allowFallback: true,
      });
      const selectedProvider = routeResolution.selected;
      if (!selectedProvider) {
        throw new Error(routeResolution.policyNotes.join(' ') || 'Не найден доступный провайдер для выполнения задачи.');
      }

      const contextSize = Math.max(512, settingsManifest?.settings.inferenceSettings?.contextSize ?? 16384);
      const acceptanceCriteria = currentTask.description
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
        .filter(Boolean);
      const allowedCapabilityMap: Array<{ tool: string; capability: string }> = [
        { tool: 'list_files', capability: 'list_files' },
        { tool: 'read_file', capability: 'read_file' },
        { tool: 'search_code', capability: 'search_code' },
        { tool: 'read_knowledge', capability: 'read_knowledge' },
        { tool: 'write_file', capability: 'write_file_proposal' },
        { tool: 'run_command', capability: 'run_command_proposal' },
      ];
      const allowedCapabilities = allowedCapabilityMap
        .filter((item) => project.allowedTools.includes(item.tool))
        .map((item) => item.capability);
      const builtContext = buildTaskContextPackage({
        executionAttemptId: operationId,
        taskId,
        objective: currentTask.title,
        acceptanceCriteria,
        projectId,
        rootLabel: project.name,
        allowedTools: project.allowedTools,
        readOnly: false,
        mode: 'mode.act',
        roleRef: 'role.architect',
        allowedCapabilities,
        constraints: [
          'Выполняй только указанную задачу, не выполняй соседние задачи проекта.',
          'Не изменяй содержание и статусы других задач.',
          'Не расширяй область работ без необходимости.',
          'Не обходи ограничения разрешений и обязательные подтверждения.',
        ],
        tokenLimit: contextSize,
        rootDir,
      });
      if (!builtContext.validation.ok) {
        throw new Error(`TaskContextPackage не прошёл проверку: ${builtContext.validation.errors.join('; ')}`);
      }
      contextPackageId = builtContext.package.context_package_id;
      contextHash = builtContext.package.context_hash;
      const taskContextText = [
        '# Контекст одной задачи',
        `Проект: ${project.name} (${projectId})`,
        `Задача: ${currentTask.title} [${taskId}]`,
        currentTask.description ? `Описание и критерии:\n${currentTask.description}` : 'Описание не задано.',
        'Не загружай общий список задач, план проекта или историю проекта. Запрашивай через инструменты только данные, необходимые для этой задачи.',
        '## TaskContextPackage',
        JSON.stringify(builtContext.package, null, 2),
      ].join('\n\n');
      const provisionedContext = {
        workerId: `project-task-${taskId}`,
        taskId,
        context: taskContextText,
        files: [],
        providedFiles: [],
        omittedFiles: [],
        initialChars: taskContextText.length,
        maxTotalChars: Math.max(
          taskContextText.length,
          systemConfig.unlimited.workerMaxTotalChars ? Number.POSITIVE_INFINITY : systemConfig.workerMaxTotalChars,
        ),
      };

      task = saveProjectTask(projectId, { id: taskId, title: currentTask.title, description: currentTask.description, status: 'in-progress' });
      executionStarted = true;
      recordAgentEvent({
        category: 'agent',
        level: 'info',
        status: 'running',
        title: 'Запуск задачи проекта',
        summary: `Начато выполнение задачи «${currentTask.title}».`,
        source: 'project-task-runner',
        projectId,
        operationId,
        correlationId: operationId,
        details: { taskExecution: true, taskId, contextPackageId, contextHash },
        trace: {
          stageId: 'project-task-execution',
          stageLabel: 'Выполнение задачи проекта',
          actorType: 'agent',
          actorId: 'project-task-runner',
          operationKind: 'agent',
          stepKind: 'request-received',
          inputSummary: currentTask.title,
        },
      });

      const result = await executeGeneralAgentTask({
        projectId,
        knowledgeRoot: path.join(rootDir, 'docs', 'knowledge'),
        provider: {
          baseUrl: selectedProvider.baseUrl,
          apiKey: selectedProvider.apiKey,
          model: selectedProvider.model,
          temperature: 0.2,
        },
        providerId: selectedProvider.providerId,
        credentialScope: 'primary',
        messages: [
          {
            role: 'system',
            content: 'Ты исполнитель одной задачи проекта OneCoreAI. Работай строго в границах переданного контекста задачи. Самостоятельно изучай только необходимые для неё файлы через разрешённые инструменты. Не выполняй другие задачи и не обходи подтверждения действий.',
          },
          {
            role: 'user',
            content: [
              `Выполни задачу: ${currentTask.title}`,
              currentTask.description ? `Описание и критерии выполнения:\n${currentTask.description}` : '',
            ].filter(Boolean).join('\n\n'),
          },
        ],
        mode: 'act',
        authorityMode,
        contextSize,
        provisionedContext,
        operationId,
        diagnosticOperationId: operationId,
        correlationId: operationId,
        signal: operationSignal,
      });

      const finishedAt = new Date().toISOString();
      const durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt));
      const awaitingApproval = result.pendingConfirmations.length > 0;
      task = saveProjectTask(projectId, {
        id: taskId,
        title: currentTask.title,
        description: currentTask.description,
        status: awaitingApproval ? 'in-progress' : 'done',
      });
      recordProjectTaskExecution({
        projectId,
        taskId,
        taskTitle: currentTask.title,
        executionStatus: awaitingApproval ? 'awaiting_approval' : 'completed',
        startedAt,
        finishedAt,
        durationMs,
        contextPackageId,
        contextHash,
      });
      res.locals.httpOutputSummary = awaitingApproval
        ? `Задача ожидает подтверждения · ${durationMs} мс`
        : `Задача выполнена · ${durationMs} мс`;
      res.json({
        ok: true,
        task,
        reply: result.content,
        pendingConfirmations: result.pendingConfirmations,
        readFiles: result.readFiles,
        writtenFiles: result.writtenFiles,
        toolCalls: result.toolCalls,
        usage: result.usage,
        contextPackage: {
          id: contextPackageId,
          hash: contextHash,
          tokens: builtContext.package.token_budget.used,
          tokenLimit: builtContext.package.token_budget.total_limit,
        },
      });
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt));
      if (executionStarted && task) {
        const executionStatus = operationSignal?.aborted ? 'cancelled' : 'failed';
        try {
          saveProjectTask(projectId, {
            id: taskId,
            title: task.title,
            description: task.description,
            status: 'todo',
          });
        } catch {
          // Preserve the original execution error if status recovery also fails.
        }
        try {
          recordProjectTaskExecution({
            projectId,
            taskId,
            taskTitle: task.title,
            executionStatus,
            startedAt,
            finishedAt,
            durationMs,
            contextPackageId: contextPackageId || operationId,
            contextHash: contextHash || 'unavailable',
          });
        } catch {
          // Preserve the original execution error if history persistence also fails.
        }
      }
      const message = error instanceof Error ? error.message : 'Не удалось выполнить задачу проекта.';
      const timedOut = /тайм-аут|превышено время|timeout/i.test(message);
      res.status(timedOut ? 504 : 502).json({ ok: false, error: message });
    }
  });

  app.delete('/api/projects/:id/tasks/:taskId', (req, res) => {
    try {
      const currentTask = getProjectWorkspaceData(req.params.id).tasks.find(
        (task) => task.id === req.params.taskId,
      );
      if (!currentTask) throw new Error('Задача проекта не найдена');
      const workspace = deleteProjectTask(req.params.id, req.params.taskId);
      recordProjectMemory(req.params.id, `Удалена задача: ${currentTask.title}`);
      res.json({ ok: true, workspace });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка удаления задачи' });
    }
  });

  app.post('/api/projects/:id/tasks/apply-agent-proposal', (req, res) => {
    const createTasks = req.body?.createTasks;
    const updateTasks = req.body?.updateTasks;
    if (!Array.isArray(createTasks) || !Array.isArray(updateTasks) || createTasks.length + updateTasks.length === 0) {
      res.status(400).json({ ok: false, error: 'Укажите непустое предложение задач в поддерживаемом формате.' });
      return;
    }
    if (!requireSideEffectApproval(req, res, 'project.task.mutate', req.params.id)) return;
    try {
      const result = applyProjectTaskProposal(req.params.id, { createTasks, updateTasks });
      recordProjectMemory(
        req.params.id,
        `Агентское предложение задач подтверждено: создано ${result.createdTasks.length}, обновлено ${result.updatedTasks.length}`,
      );
      res.json({ ok: true, ...result });
    } catch (error) {
      const conflict = error instanceof ProjectTaskProposalConflictError;
      res.status(conflict ? 409 : 400).json({
        ok: false,
        ...(conflict ? { code: 'task_proposal_conflict' } : {}),
        error: error instanceof Error ? error.message : 'Не удалось применить предложение задач.',
      });
    }
  });

  app.put('/api/projects/:id/plan', (req, res) => {
    try {
      const hadPlan = Boolean(getProjectWorkspaceData(req.params.id).plan);
      const workspace = saveProjectPlan(req.params.id, req.body ?? {});
      recordProjectPlanMemory(req.params.id, `${hadPlan ? 'План проекта обновлён' : 'План проекта создан'} (${workspace.plan?.progress ?? 0}% выполнено)`);
      res.json({ ok: true, workspace });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка сохранения плана' });
    }
  });

  app.delete('/api/projects/:id/plan', (req, res) => {
    try {
      const workspace = saveProjectPlan(req.params.id, null);
      recordProjectPlanMemory(req.params.id, 'План проекта удалён');
      res.json({ ok: true, workspace });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка удаления плана' });
    }
  });

  app.get('/api/projects/:id/files', (req, res) => {
    if (!isProjectToolAllowed(req.params.id, 'read_file')) {
      res.status(403).json({ ok: false, error: 'Чтение файлов отключено в разрешениях проекта' });
      return;
    }
    try {
      const files = listProjectFiles(req.params.id);
      res.json({ ok: true, files });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка списка файлов' });
    }
  });

  app.get('/api/projects/:id/file', (req, res) => {
    if (!isProjectToolAllowed(req.params.id, 'read_file')) {
      res.status(403).json({ ok: false, error: 'Чтение файлов отключено в разрешениях проекта' });
      return;
    }
    try {
      const relPath = typeof req.query.path === 'string' ? req.query.path : '';
      const file = readProjectFile(req.params.id, relPath);
      res.json({ ok: true, ...file });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка чтения файла' });
    }
  });

  app.put('/api/projects/:id/file', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'project.file.write', req.params.id)) return;
    if (!isProjectToolAllowed(req.params.id, 'write_file')) {
      res.status(403).json({ ok: false, error: 'Запись файлов отключена в разрешениях проекта' });
      return;
    }
    if (
      !Object.prototype.hasOwnProperty.call(req.body ?? {}, 'expectedSha256') ||
      (req.body.expectedSha256 !== null &&
        (typeof req.body.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(req.body.expectedSha256)))
    ) {
      res.status(400).json({
        ok: false,
        error: 'Перед записью требуется SHA-256 исходного файла или null для создания нового файла.',
      });
      return;
    }
    try {
      assertProjectToolAllowed(req.params.id, 'write_file');
      const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      const summary = typeof req.body?.summary === 'string' ? req.body.summary : undefined;
      await runLifecycleHooks({ event: 'pre_file_write', projectId: req.params.id, signal: res.locals.operationSignal as AbortSignal | undefined });
      const result = writeProjectFile(req.params.id, filePath, content, summary, req.body.expectedSha256, req.body.agentChange === true);
      const hookOutcomes = await runLifecycleHooks({ event: 'post_file_write', projectId: req.params.id, signal: res.locals.operationSignal as AbortSignal | undefined });
      res.json({ ok: true, ...result, ...(hookOutcomes.length > 0 ? { hookOutcomes } : {}) });
    } catch (err) {
      const conflict = err instanceof ProjectFileConflictError || err instanceof ProjectFileLockError;
      res.status(conflict ? 409 : 400).json({
        ok: false,
        ...(conflict ? { code: err instanceof ProjectFileLockError ? 'file_lock_conflict' : 'file_version_conflict' } : {}),
        error: err instanceof Error ? err.message : 'Ошибка записи файла',
      });
    }
  });

  app.get('/api/projects/:id/models/memory', (req, res) => {
    try {
      const project = getProjectById(req.params.id);
      if (!project || !project.folderPath || !fs.existsSync(project.folderPath)) {
        res.status(404).json({ ok: false, error: 'Проект или его папка не найдены' });
        return;
      }
      const memoryFullPath = safeResolveInside(project.folderPath, 'MEMORY.md');
      if (!fs.existsSync(memoryFullPath) || !fs.statSync(memoryFullPath).isFile()) {
        res.json({ ok: true, memoryExists: false, registeredPaths: [] });
        return;
      }
      const content = fs.readFileSync(memoryFullPath, 'utf-8');
      const registeredPaths: string[] = [];
      for (const line of content.split(/\r?\n/)) {
        if (!line.trim().startsWith('- ')) continue;
        const match = line.match(/`([^`]+\.(?:gguf|safetensors))`/i);
        if (match?.[1]) registeredPaths.push(match[1]);
      }
      res.json({ ok: true, memoryExists: true, registeredPaths });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка чтения памяти проекта' });
    }
  });

  app.post('/api/projects/:id/models/memory', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'project.file.write', req.params.id)) return;
    if (!isProjectToolAllowed(req.params.id, 'write_file')) {
      res.status(403).json({ ok: false, error: 'Запись файлов отключена в разрешениях проекта' });
      return;
    }
    try {
      assertProjectToolAllowed(req.params.id, 'write_file');
      const project = getProjectById(req.params.id);
      if (!project || !project.folderPath || !fs.existsSync(project.folderPath)) {
        res.status(404).json({ ok: false, error: 'Проект или его папка не найдены' });
        return;
      }

      const modelId = typeof req.body?.modelId === 'string' ? req.body.modelId.trim() : '';
      const model = modelId ? getLocalModel(modelId) : null;
      if (!model) {
        res.status(404).json({ ok: false, error: 'Модель не найдена в локальной библиотеке' });
        return;
      }
      if (model.status !== 'ready') {
        res.status(400).json({ ok: false, error: 'В память проекта можно добавить только полностью готовую модель' });
        return;
      }

      const memoryFullPath = safeResolveInside(project.folderPath, 'MEMORY.md');
      const existingBytes = fs.existsSync(memoryFullPath) && fs.statSync(memoryFullPath).isFile()
        ? fs.readFileSync(memoryFullPath)
        : null;
      const existingContent = existingBytes
        ? existingBytes.toString('utf-8')
        : `# Память проекта ${project.name}\n`;
      const expectedSha256 = existingBytes
        ? crypto.createHash('sha256').update(existingBytes).digest('hex')
        : null;

      const dateTag = new Date().toISOString().slice(0, 10);
      const shaLabel = model.computedSha256 ? ` · SHA256 ${model.computedSha256.slice(0, 12)}` : '';
      const entryLine = `- **${model.name}** (${model.quant}, ${model.sizeGb} GB) — \`${model.localPath}\` · VRAM ≥ ${model.minVramGb} GB · RAM ≥ ${model.minRamGb} GB${shaLabel} · добавлена ${dateTag}`;
      const sectionHeader = '## Установленные GGUF модели';

      const lines = existingContent.split(/\r?\n/);
      const filteredLines = lines.filter((line) => !line.includes(`\`${model.localPath}\``));
      const headerIdx = filteredLines.findIndex((line) => line.trim() === sectionHeader);

      let nextContent: string;
      if (headerIdx >= 0) {
        let insertAt = headerIdx + 1;
        while (insertAt < filteredLines.length && !filteredLines[insertAt].startsWith('## ')) {
          insertAt += 1;
        }
        while (insertAt > headerIdx + 1 && filteredLines[insertAt - 1].trim() === '') {
          insertAt -= 1;
        }
        filteredLines.splice(insertAt, 0, entryLine);
        nextContent = `${filteredLines.join('\n').trimEnd()}\n`;
      } else {
        const base = filteredLines.join('\n').trimEnd();
        nextContent = `${base ? `${base}\n\n` : ''}${sectionHeader}\n\n${entryLine}\n`;
      }

      await runLifecycleHooks({ event: 'pre_file_write', projectId: req.params.id, signal: res.locals.operationSignal as AbortSignal | undefined });
      const result = writeProjectFile(
        req.params.id,
        'MEMORY.md',
        nextContent,
        `Установка GGUF модели в память проекта: ${model.name} (${model.quant})`,
        expectedSha256,
      );
      recordProjectMemory(req.params.id, `Модель ${model.name} (${model.quant}) записана в MEMORY.md`);
      await runLifecycleHooks({ event: 'post_file_write', projectId: req.params.id, signal: res.locals.operationSignal as AbortSignal | undefined });

      const registeredPaths: string[] = [];
      for (const line of nextContent.split(/\r?\n/)) {
        if (!line.trim().startsWith('- ')) continue;
        const match = line.match(/`([^`]+\.(?:gguf|safetensors))`/i);
        if (match?.[1]) registeredPaths.push(match[1]);
      }

      res.json({ ok: true, ...result, registeredPaths });
    } catch (err) {
      const conflict = err instanceof ProjectFileConflictError || err instanceof ProjectFileLockError;
      res.status(conflict ? 409 : 400).json({
        ok: false,
        ...(conflict ? { code: err instanceof ProjectFileLockError ? 'file_lock_conflict' : 'file_version_conflict' } : {}),
        error: err instanceof Error ? err.message : 'Ошибка записи модели в память проекта',
      });
    }
  });

  app.delete('/api/projects/:id/models/memory', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'project.file.write', req.params.id)) return;
    if (!isProjectToolAllowed(req.params.id, 'write_file')) {
      res.status(403).json({ ok: false, error: 'Запись файлов отключена в разрешениях проекта' });
      return;
    }
    try {
      assertProjectToolAllowed(req.params.id, 'write_file');
      const project = getProjectById(req.params.id);
      if (!project || !project.folderPath || !fs.existsSync(project.folderPath)) {
        res.status(404).json({ ok: false, error: 'Проект или его папка не найдены' });
        return;
      }
      const localPath = typeof req.body?.localPath === 'string' ? req.body.localPath.trim() : '';
      if (!localPath) {
        res.status(400).json({ ok: false, error: 'Укажите localPath модели для удаления из памяти проекта' });
        return;
      }
      const memoryFullPath = safeResolveInside(project.folderPath, 'MEMORY.md');
      if (!fs.existsSync(memoryFullPath)) {
        res.json({ ok: true, registeredPaths: [] });
        return;
      }
      const currentBytes = fs.readFileSync(memoryFullPath);
      const current = currentBytes.toString('utf-8');
      const expectedSha256 = crypto.createHash('sha256').update(currentBytes).digest('hex');
      const nextLines = current.split(/\r?\n/).filter((line) => !line.includes(`\`${localPath}\``));
      const nextContent = `${nextLines.join('\n').trimEnd()}\n`;
      writeProjectFile(
        req.params.id,
        'MEMORY.md',
        nextContent,
        `Удаление модели из памяти проекта: ${path.basename(localPath)}`,
        expectedSha256,
      );
      const registeredPaths: string[] = [];
      for (const line of nextContent.split(/\r?\n/)) {
        if (!line.trim().startsWith('- ')) continue;
        const match = line.match(/`([^`]+\.(?:gguf|safetensors))`/i);
        if (match?.[1]) registeredPaths.push(match[1]);
      }
      res.json({ ok: true, registeredPaths });
    } catch (err) {
      const conflict = err instanceof ProjectFileConflictError || err instanceof ProjectFileLockError;
      res.status(conflict ? 409 : 400).json({
        ok: false,
        ...(conflict ? { code: err instanceof ProjectFileLockError ? 'file_lock_conflict' : 'file_version_conflict' } : {}),
        error: err instanceof Error ? err.message : 'Ошибка обновления памяти проекта',
      });
    }
  });

  app.get('/api/projects/:id/search', (req, res) => {
    if (!isProjectToolAllowed(req.params.id, 'search_code')) {
      res.status(403).json({ ok: false, error: 'Поиск по коду отключён в разрешениях проекта' });
      return;
    }
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const matches = searchProjectCode(req.params.id, q);
      res.json({ ok: true, matches });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка поиска по коду' });
    }
  });

  app.post('/api/projects/:id/exec', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'project.terminal', req.params.id)) return;
    if (!isProjectToolAllowed(req.params.id, 'run_command')) {
      res.status(403).json({ ok: false, error: 'Выполнение команд отключено в разрешениях проекта' });
      return;
    }
    try {
      assertProjectToolAllowed(req.params.id, 'run_command');
      const command = typeof req.body?.command === 'string' ? req.body.command : '';
      const systemConfig = readCurrentSystemConfig();
      const timeoutMs = typeof req.body?.timeoutMs === 'number'
        ? req.body.timeoutMs
        : systemConfig.unlimited.toolExecutionTimeoutMs ? null : systemConfig.toolExecutionTimeoutMs;
      const signal = res.locals.operationSignal as AbortSignal | undefined;
      await runLifecycleHooks({ event: 'pre_command', projectId: req.params.id, signal });
      const result = await execProjectCommand(req.params.id, command, timeoutMs, signal, { allowApplicationRestart: true });
      const hookOutcomes = await runLifecycleHooks({ event: 'post_command', projectId: req.params.id, signal });
      res.json({ ok: result.exitCode === 0, ...result, ...(hookOutcomes.length > 0 ? { hookOutcomes } : {}) });
    } catch (err) {
      if (res.destroyed) return;
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка выполнения команды' });
    }
  });

  app.post('/api/projects/:id/git', async (req, res) => {
    try {
      const action = req.body?.action;
      const allowedActions = ['status', 'diff', 'log', 'commit', 'fetch', 'push', 'init'];
      if (typeof action !== 'string' || !allowedActions.includes(action)) {
        res.status(400).json({ ok: false, error: 'Неизвестная операция Git' });
        return;
      }
      if (!isProjectToolAllowed(req.params.id, 'git')) {
        res.status(403).json({ ok: false, error: 'Git отключён в разрешениях проекта' });
        return;
      }
      if (['commit', 'fetch', 'push', 'init'].includes(action) && !requireSideEffectApproval(req, res, 'project.git.mutate', req.params.id)) return;
      assertProjectToolAllowed(req.params.id, 'git');
      const commitMessage = typeof req.body?.message === 'string' ? req.body.message : undefined;
      const systemConfig = readCurrentSystemConfig();
      const signal = res.locals.operationSignal as AbortSignal | undefined;
      const result = await runProjectGit(
        req.params.id,
        action as 'status' | 'diff' | 'log' | 'commit' | 'fetch' | 'push' | 'init',
        commitMessage,
        systemConfig.unlimited.toolExecutionTimeoutMs ? null : systemConfig.toolExecutionTimeoutMs,
        signal,
      );
      res.json({ ok: result.exitCode === 0, ...result });
    } catch (err) {
      if (res.destroyed) return;
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка git' });
    }
  });

  app.get('/api/projects/:id/checkpoints', (req, res) => {
    if (!isProjectToolAllowed(req.params.id, 'read_file')) {
      res.status(403).json({ ok: false, error: 'Чтение файлов отключено в разрешениях проекта' });
      return;
    }
    try {
      res.json({ ok: true, checkpoints: listProjectCheckpoints(req.params.id) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка чтения контрольных точек' });
    }
  });

  app.post('/api/projects/:id/checkpoints/:checkpointId/rollback', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'project.undo', req.params.id)) return;
    if (!isProjectToolAllowed(req.params.id, 'write_file')) {
      res.status(403).json({ ok: false, error: 'Откат файлов отключён в разрешениях проекта' });
      return;
    }
    try {
      const result = rollbackProjectCheckpoint(req.params.id, req.params.checkpointId);
      res.json(result);
    } catch (err) {
      const conflict = err instanceof ProjectFileConflictError || err instanceof ProjectFileLockError;
      res.status(conflict ? 409 : 400).json({
        ok: false,
        ...(conflict ? { code: err instanceof ProjectFileLockError ? 'file_lock_conflict' : 'file_version_conflict' } : {}),
        message: err instanceof Error ? err.message : 'Ошибка восстановления контрольной точки',
      });
    }
  });

  app.get('/api/projects/:id/logs', (req, res) => {
    try {
      const logs = readProjectActionLog(req.params.id);
      res.json({ ok: true, logs });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка чтения лога' });
    }
  });

  app.post('/api/projects/:id/undo', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'project.undo', req.params.id)) return;
    if (!isProjectToolAllowed(req.params.id, 'write_file')) {
      res.status(403).json({ ok: false, error: 'Откат файлов отключён в разрешениях проекта' });
      return;
    }
    try {
      const result = undoLastProjectAction(req.params.id);
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      const conflict = err instanceof ProjectFileConflictError || err instanceof ProjectFileLockError;
      res.status(conflict ? 409 : 400).json({
        ok: false,
        ...(conflict ? { code: err instanceof ProjectFileLockError ? 'file_lock_conflict' : 'file_version_conflict' } : {}),
        message: err instanceof Error ? err.message : 'Ошибка отката',
      });
    }
  });

  app.post('/api/projects/:id/task', async (req, res) => {
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (prompt === '/undo' && !requireSideEffectApproval(req, res, 'project.undo', req.params.id)) return;
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : '';
      const mode: 'chat' | 'plan' | 'act' =
        req.body?.mode === 'chat' ? 'chat' : req.body?.mode === 'plan' ? 'plan' : 'act';
      const chatModesConfig = readCurrentChatModesConfig();
      const modePolicy = chatModesConfig.modes[mode];
      if (!modePolicy.projectRouting) {
        res.status(403).json({
          ok: false,
          error: `В режиме ${mode.toUpperCase()} маршрутизация к проектным задачам и инструментам отключена настройками режима.`,
        });
        return;
      }
      const provider = req.body?.provider;
      const providerConnection = provider && typeof provider.providerId === 'string'
        ? await getProviderConnection(provider.providerId, provider.credentialScope === 'subagent' ? 'subagent' : 'primary', typeof provider.roleId === 'string' ? provider.roleId : undefined)
        : null;
      if ((mode === 'plan' || (mode === 'chat' && modePolicy.tools.writeAndEditFiles === 'deny')) && provider && providerConnection && typeof provider.model === 'string') {
        const systemConfig = readCurrentSystemConfig();
        const controller = new AbortController();
        const operationSignal = res.locals.operationSignal as AbortSignal | undefined;
        const requestSignal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
        const timeout = systemConfig.unlimited.agentOperationTimeoutMs
          ? undefined
          : setTimeout(
              () => controller.abort(new Error('Превышено время анализа проекта.')),
              systemConfig.agentOperationTimeoutMs,
            );
        res.on('close', () => {
          if (!res.writableEnded) controller.abort(new Error('Клиент отменил анализ проекта.'));
        });
        res.locals.isPipelineOperation = true;
        try {
          const planAgentOpId = String(res.locals.parentOperationId || res.locals.operationId || '') || undefined;
          const planHttpOpId = String(res.locals.operationId ?? '') || undefined;
          const planCorrelationId = String(res.locals.correlationId ?? planAgentOpId ?? '') || undefined;
          const planSessionId = typeof res.locals.sessionId === 'string' ? res.locals.sessionId : undefined;
          const planMessageId = typeof res.locals.messageId === 'string' ? res.locals.messageId : undefined;
          const agentResult = await executeGeneralAgentTask({
            projectId: req.params.id,
            mode,
            chatModesConfig,
            sessionId: planSessionId,
            messageId: planMessageId,
            knowledgeRoot: path.join(rootDir, 'docs', 'knowledge'),
            providerId: typeof provider.providerId === 'string' ? provider.providerId : undefined,
            credentialScope: provider.credentialScope === 'subagent' ? 'subagent' : 'primary',
            roleId: typeof provider.roleId === 'string' ? provider.roleId : undefined,
            operationId: planAgentOpId,
            diagnosticOperationId: planHttpOpId,
            parentOperationId: undefined,
            correlationId: planCorrelationId,
            provider: {
              baseUrl: providerConnection.baseUrl,
              apiKey: providerConnection.apiKey ?? undefined,
              model: provider.model,
              temperature: typeof provider.temperature === 'number' ? provider.temperature : 0.2,
            },
            messages: [
              {
                role: 'system',
                content: typeof provider.systemPrompt === 'string'
                  ? provider.systemPrompt
                  : 'Ты инженерный агент ONE CORE AI. Выполни read-only анализ проекта и подготовь структурированный отчёт.',
              },
              { role: 'user', content: prompt },
            ],
            signal: requestSignal,
            onToolCall: (name, status, summary, trace, durationMs, meta) => {
              recordAgentEvent({
                category: 'tool',
                level: status === 'failed' ? 'error' : status === 'cancelled' ? 'warning' : 'info',
                status: status === 'running' ? 'running' : status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'completed',
                title: name,
                summary,
                source: 'project-agent-orchestrator',
                projectId: req.params.id,
                operationId: planAgentOpId,
                correlationId: planCorrelationId,
                sessionId: planSessionId,
                messageId: planMessageId,
                ...(typeof durationMs === 'number' ? { durationMs } : {}),
                ...(meta?.diagnostic ? { diagnostic: meta.diagnostic } : {}),
                details: { tool: name, ...(meta?.diagnostic ? { errorId: meta.diagnostic.errorId } : {}) },
                trace: { operationKind: 'tool', stepKind: 'tool-call', ...trace },
              });
            },
            onTrace: (trace, status, summary, durationMs, meta) => {
              recordAgentEvent({
                category: trace.actorType === 'model' ? 'model' : 'agent',
                level: status === 'failed' ? 'error' : status === 'cancelled' || status === 'info' ? 'warning' : 'info',
                status,
                title: trace.stageLabel,
                summary,
                source: 'project-agent-orchestrator',
                projectId: req.params.id,
                operationId: planAgentOpId,
                correlationId: planCorrelationId,
                sessionId: planSessionId,
                messageId: planMessageId,
                ...(typeof durationMs === 'number' ? { durationMs } : {}),
                ...(meta?.diagnostic ? { diagnostic: meta.diagnostic } : {}),
                trace: { operationKind: trace.actorType === 'model' ? 'model' : 'agent', ...trace },
              });
            },
          });
          if (!res.destroyed) {
            res.json({
              ok: true,
              replyText: agentResult.content,
              readFiles: agentResult.readFiles,
              usedLiveLlm: true,
            });
          }
        } catch (err) {
          if (res.destroyed) return;
          const errorMessage = requestSignal.aborted && requestSignal.reason instanceof Error
            ? requestSignal.reason.message
            : err instanceof Error
              ? err.message
              : 'Ошибка анализа проекта';
          const timedOut = requestSignal.aborted || /Тайм-аут ожидания ответа провайдера модели/.test(errorMessage);
          const agentNameHeader =
            (typeof req.body?.agentName === 'string' ? req.body.agentName.trim() : '') ||
            decodeHeaderValue(req.header('X-OneCore-Agent-Name')) ||
            'Агент проекта';
          const diagnostic = createDiagnosticError(err instanceof Error ? err : new Error(errorMessage), {
            category: timedOut ? 'TIMEOUT' : undefined,
            component: 'Project Agent',
            agentName: agentNameHeader,
            model: typeof provider?.model === 'string' ? provider.model : null,
            provider: typeof provider?.providerId === 'string' ? provider.providerId : null,
            operationId: String(res.locals.operationId ?? '') || null,
            parentOperationId: String(res.locals.parentOperationId ?? '') || null,
            correlationId: String(res.locals.correlationId ?? '') || null,
            executionStage: 'project-plan-analysis',
          });
          recordAgentEvent({
            category: 'project',
            level: 'error',
            status: 'failed',
            title: 'Ошибка анализа проекта',
            summary: diagnostic.userMessage,
            source: 'project-agent-api',
            projectId: req.params.id,
            operationId: String(res.locals.operationId ?? '') || undefined,
            correlationId: diagnostic.correlationId ?? undefined,
            diagnostic,
            details: { errorId: diagnostic.errorId, role: agentNameHeader, model: provider?.model, provider: provider?.providerId },
          });
          res.status(timedOut ? 504 : 502).json({ ok: false, error: errorMessage, diagnostic });
        } finally {
          if (timeout) clearTimeout(timeout);
        }
        return;
      }

      const systemConfig = readCurrentSystemConfig();
      const controller = new AbortController();
      const operationSignal = res.locals.operationSignal as AbortSignal | undefined;
      const requestSignal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
      const timeout = systemConfig.unlimited.agentOperationTimeoutMs
        ? undefined
        : setTimeout(
            () => controller.abort(new Error('Превышено общее время выполнения агентской операции.')),
            systemConfig.agentOperationTimeoutMs,
          );
      res.on('close', () => {
        if (!res.writableEnded) controller.abort(new Error('Клиент отменил агентскую операцию.'));
      });
      try {
        const routeScope = provider?.credentialScope === 'subagent'
          ? (typeof provider.roleId === 'string' && provider.roleId ? 'role_profile' : 'subagent')
          : 'primary';
        const projectRouteResolution = providerConnection && typeof provider?.providerId === 'string'
          ? await resolveModelRouteWithSecrets({
              taskType: mode === 'plan' ? 'analysis' : 'coding',
              credentialScope: routeScope,
              roleId: typeof provider.roleId === 'string' ? provider.roleId : undefined,
              preferredProviderId: provider.providerId,
              preferredModel: typeof provider.model === 'string' ? provider.model : undefined,
              allowFallback: true,
            }).catch(() => null)
          : null;
        const projectProviderFallbacks = [...(projectRouteResolution?.selected ? [projectRouteResolution.selected] : []), ...(projectRouteResolution?.fallbacks ?? [])]
          .filter((candidate, index, candidates) => candidate.providerId !== provider?.providerId && candidate.scope === routeScope && candidates.findIndex((item) => item.providerId === candidate.providerId) === index)
          .map((candidate) => ({
            providerId: candidate.providerId,
            baseUrl: candidate.baseUrl,
            apiKey: candidate.apiKey,
            model: candidate.model,
          }));
        const result = await executeProjectTask({
          projectId: req.params.id,
          prompt,
          mode,
          chatModesConfig,
          operationId: String(res.locals.operationId ?? '') || undefined,
          parentOperationId: String(res.locals.parentOperationId ?? '') || undefined,
          correlationId: String(res.locals.correlationId ?? '') || undefined,
          sessionId: typeof res.locals.sessionId === 'string' ? res.locals.sessionId : undefined,
          messageId: typeof res.locals.messageId === 'string' ? res.locals.messageId : undefined,
          provider: providerConnection && provider
            ? {
                providerId: provider.providerId,
                baseUrl: providerConnection.baseUrl,
                apiKey: providerConnection.apiKey ?? undefined,
                model: provider.model,
                temperature: typeof provider.temperature === 'number' ? provider.temperature : 0.2,
                systemPrompt: typeof provider.systemPrompt === 'string' ? provider.systemPrompt : undefined,
              }
            : provider,
          providerFallbacks: projectProviderFallbacks,
          signal: requestSignal,
          providerRequestTimeoutMs: systemConfig.providerRequestTimeoutMs,
          providerRequestTimeoutUnlimited: systemConfig.unlimited.providerRequestTimeoutMs,
          toolExecutionTimeoutMs: systemConfig.toolExecutionTimeoutMs,
          toolExecutionTimeoutUnlimited: systemConfig.unlimited.toolExecutionTimeoutMs,
        });
        if (!res.destroyed) res.json({ ok: true, ...result });
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    } catch (err) {
      if (res.destroyed) return;
      const conflict = err instanceof ProjectFileConflictError || err instanceof ProjectFileLockError;
      const errorMessage = err instanceof Error ? err.message : 'Ошибка выполнения задачи';
      const timedOut = /Превышено общее время выполнения агентской операции|Тайм-аут ожидания ответа провайдера/.test(errorMessage);
      const agentNameHeader =
        (typeof req.body?.agentName === 'string' ? req.body.agentName.trim() : '') ||
        decodeHeaderValue(req.header('X-OneCore-Agent-Name')) ||
        'Агент проекта';
      const diagnostic = createDiagnosticError(err instanceof Error ? err : new Error(errorMessage), {
        category: timedOut ? 'TIMEOUT' : undefined,
        component: 'Project Agent',
        agentName: agentNameHeader,
        model: typeof req.body?.provider?.model === 'string' ? req.body.provider.model : null,
        provider: typeof req.body?.provider?.providerId === 'string' ? req.body.provider.providerId : null,
        operationId: String(res.locals.operationId ?? '') || null,
        parentOperationId: String(res.locals.parentOperationId ?? '') || null,
        correlationId: String(res.locals.correlationId ?? '') || null,
        executionStage: timedOut ? 'project-task-timeout' : 'project-task-execution',
      });
      recordAgentEvent({
        category: 'project',
        level: 'error',
        status: 'failed',
        title: 'Ошибка выполнения задачи проекта',
        summary: diagnostic.userMessage,
        source: 'project-agent-api',
        projectId: req.params.id,
        operationId: String(res.locals.operationId ?? '') || undefined,
        correlationId: diagnostic.correlationId ?? undefined,
        diagnostic,
        details: { errorId: diagnostic.errorId, role: agentNameHeader },
      });
      res.status(conflict ? 409 : timedOut ? 504 : 400).json({
        ok: false,
        ...(conflict ? { code: err instanceof ProjectFileLockError ? 'file_lock_conflict' : 'file_version_conflict' } : {}),
        error: errorMessage,
        diagnostic,
      });
    }
  });

  // =========================================================================
  // 6. Real SSH Host Test (§4.2) & GitHub Verification
  // =========================================================================
  app.post('/api/ssh/test', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'ssh.connect', String(req.body?.hostName || req.body?.host || 'ssh-host'))) return;
    const result = await verifySshConnectionAndPath({
      host: String(req.body?.hostName || req.body?.host || ''),
      port: Number(req.body?.port || 22),
      user: String(req.body?.user || ''),
      remotePath: String(req.body?.remotePath || '/tmp'),
      authType: req.body?.authType || 'key',
      keyPath: typeof req.body?.identityFile === 'string' ? req.body.identityFile : undefined,
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.get('/install.ps1', async (_req, res) => {
    try {
      const scriptPath = path.resolve(rootDir, 'scripts', 'install.ps1');
      const content = fs.readFileSync(scriptPath, 'utf-8');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="install-onecore-ai.ps1"');
      res.send(content);
    } catch {
      res.status(404).send('# install.ps1 not found');
    }
  });

  app.post('/api/github/verify', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'github.verify', String(req.body?.repo || 'github-repository'))) return;
    const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
    const token = await getIntegrationSecret('github') ?? '';

    const cleanRepo = rawRepo.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
    if (!cleanRepo || !cleanRepo.includes('/')) {
      res.status(400).json({ ok: false, error: 'Укажите репозиторий в формате owner/repo' });
      return;
    }

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ONECOREAI/1.0',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7500);

      let authUser: string | null = null;
      let grantedScopes: string[] = [];

      if (token) {
        const userResp = await fetch('https://api.github.com/user', { headers, signal: controller.signal });
        if (!userResp.ok) {
          clearTimeout(timeout);
          res.status(userResp.status).json({
            ok: false,
            error: `Токен отклонён GitHub API (HTTP ${userResp.status})`,
          });
          return;
        }
        const userData = (await userResp.json()) as { login?: string };
        authUser = userData.login ?? null;
        const rawScopes = userResp.headers.get('x-oauth-scopes') || '';
        grantedScopes = rawScopes.split(',').map((s) => s.trim()).filter(Boolean);
      }

      const [owner, repoName] = cleanRepo.split('/');
      const repoResp = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`,
        { headers, signal: controller.signal },
      );
      clearTimeout(timeout);

      if (!repoResp.ok) {
        res.status(repoResp.status).json({
          ok: false,
          authUser,
          grantedScopes,
          error:
            repoResp.status === 404
              ? `Репозиторий ${cleanRepo} не найден или приватный (нужен токен / SSH)`
              : `GitHub API вернул HTTP ${repoResp.status}`,
        });
        return;
      }

      const repoData = (await repoResp.json()) as {
        full_name?: string;
        private?: boolean;
        default_branch?: string;
        stargazers_count?: number;
      };

      res.json({
        ok: true,
        authUser,
        grantedScopes,
        repo: {
          fullName: repoData.full_name ?? cleanRepo,
          isPrivate: Boolean(repoData.private),
          defaultBranch: repoData.default_branch ?? 'main',
          stars: repoData.stargazers_count ?? 0,
        },
      });
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'Network error' });
    }
  });

  app.get('/api/repo-sync/config', async (req, res) => {
    try {
      const targetType: RepoSyncTargetType = req.query.targetType === 'project' ? 'project' : 'app';
      const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
      const config = await getRepoSyncConfig(rootDir, { targetType, projectId });
      res.locals.httpOutputSummary = `target=${config.targetType}, repo=${config.repo}, branch=${config.branch}, git=${config.hasGitRepo ? 'repo' : 'no-git'}`;
      res.json({ ok: true, config });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось прочитать настройки синхронизации' });
    }
  });

  app.put('/api/repo-sync/config', async (req, res) => {
    const startedAt = Date.now();
    try {
      const targetType: RepoSyncTargetType = req.body?.targetType === 'project' ? 'project' : 'app';
      const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : undefined;
      const repo = typeof req.body?.repo === 'string' ? req.body.repo : '';
      const branch = typeof req.body?.branch === 'string' ? req.body.branch : 'main';
      const authMethod: RepoSyncAuthMethod =
        req.body?.authMethod === 'ssh' || req.body?.authMethod === 'public' || req.body?.authMethod === 'pat'
          ? req.body.authMethod
          : 'pat';
      const config = await saveRepoSyncConfig(rootDir, {
        targetType,
        projectId,
        repo,
        branch,
        authMethod,
        gitUserName: typeof req.body?.gitUserName === 'string' ? req.body.gitUserName : undefined,
        gitUserEmail: typeof req.body?.gitUserEmail === 'string' ? req.body.gitUserEmail : undefined,
        token: typeof req.body?.token === 'string' ? req.body.token : undefined,
        clearToken: req.body?.clearToken === true,
      });
      res.locals.isPipelineOperation = true;
      res.locals.httpOutputSummary = `saved target=${config.targetType}, repo=${config.repo}, branch=${config.branch}`;
      recordAgentEvent({
        category: 'git',
        level: 'info',
        status: 'completed',
        title: 'Сохранение настроек GitHub Repo Sync',
        summary: `Конфигурация обновлена: ${config.repo} (${config.branch}, ${config.authMethod})`,
        source: 'github-repo-sync',
        projectId,
        durationMs: Math.max(0, Date.now() - startedAt),
        trace: {
          stageId: 'repo-sync-save-config',
          stageLabel: 'Сохранение настроек синхронизации',
          actorType: 'runtime',
          actorId: 'github-repo-sync',
          operationKind: 'pipeline',
          stepKind: 'completed',
          outputSummary: `repo=${config.repo}; branch=${config.branch}; tokenConfigured=${String(config.tokenConfigured)}`,
        },
      });
      res.json({ ok: true, config });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось сохранить настройки синхронизации' });
    }
  });

  app.post('/api/repo-sync/check', async (req, res) => {
    const targetType: RepoSyncTargetType = req.body?.targetType === 'project' ? 'project' : 'app';
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : undefined;
    if (!requireSideEffectApproval(req, res, 'github.verify', projectId || 'app-repo-sync')) return;
    res.locals.isPipelineOperation = true;
    const startedAt = Date.now();
    const checkStageId = `repo-sync-check-${Date.now().toString(36)}`;
    recordAgentEvent({
      id: checkStageId,
      category: 'git',
      level: 'info',
      status: 'running',
      title: 'Проверка расхождений с GitHub',
      summary: `Сравнение локального состояния (${targetType}) с удалённой веткой`,
      source: 'github-repo-sync',
      projectId,
      trace: {
        stageId: 'repo-sync-check',
        stageLabel: 'Проверка статуса и diff с GitHub',
        actorType: 'tool',
        actorId: 'git',
        operationKind: 'pipeline',
        stepKind: 'tool-call',
        inputSummary: `target=${targetType}${projectId ? `, project=${projectId}` : ''}`,
      },
    });
    try {
      const diff = await checkRepoSyncDiff(rootDir, {
        targetType,
        projectId,
        repo: typeof req.body?.repo === 'string' ? req.body.repo : undefined,
        branch: typeof req.body?.branch === 'string' ? req.body.branch : undefined,
        authMethod:
          req.body?.authMethod === 'ssh' || req.body?.authMethod === 'public' || req.body?.authMethod === 'pat'
            ? req.body.authMethod
            : undefined,
      });
      const durationMs = Math.max(0, Date.now() - startedAt);
      res.locals.httpOutputSummary = `repo=${diff.repo}, branch=${diff.branch}, diffFiles=${diff.allDiffFiles.length}`;
      finishAgentEvent(checkStageId, {
        status: 'completed',
        level: 'info',
        summary: diff.summary.slice(0, 240),
        durationMs,
        trace: {
          outputSummary: `ahead=${diff.aheadCommits}, behind=${diff.behindCommits}, diffFiles=${diff.allDiffFiles.length}`,
        },
      });
      res.json({ ok: true, diff });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка проверки различий с GitHub';
      finishAgentEvent(checkStageId, {
        status: 'failed',
        level: 'error',
        summary: msg.slice(0, 240),
        durationMs: Math.max(0, Date.now() - startedAt),
        trace: { outputSummary: msg.slice(0, 200) },
      });
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post('/api/repo-sync/pull', async (req, res) => {
    const targetType: RepoSyncTargetType = req.body?.targetType === 'project' ? 'project' : 'app';
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : undefined;
    if (!requireSideEffectApproval(req, res, 'project.git.mutate', projectId || 'app-repo-sync')) return;
    res.locals.isPipelineOperation = true;
    const startedAt = Date.now();
    const pullStageId = `repo-sync-pull-${Date.now().toString(36)}`;
    recordAgentEvent({
      id: pullStageId,
      category: 'git',
      level: 'info',
      status: 'running',
      title: 'Получение изменений с GitHub (pull)',
      summary: `Синхронизация ${targetType} из удалённого репозитория`,
      source: 'github-repo-sync',
      projectId,
      trace: {
        stageId: 'repo-sync-pull',
        stageLabel: 'GitHub Pull',
        actorType: 'tool',
        actorId: 'git',
        operationKind: 'pipeline',
        stepKind: 'tool-call',
        inputSummary: `target=${targetType}${projectId ? `, project=${projectId}` : ''}`,
      },
    });
    try {
      const strategy: RepoPullStrategy =
        req.body?.strategy === 'rebase-stash' || req.body?.strategy === 'overwrite-from-remote'
          ? req.body.strategy
          : 'ff-only';
      const result = await pullFromGitHub(rootDir, {
        targetType,
        projectId,
        repo: typeof req.body?.repo === 'string' ? req.body.repo : undefined,
        branch: typeof req.body?.branch === 'string' ? req.body.branch : undefined,
        authMethod:
          req.body?.authMethod === 'ssh' || req.body?.authMethod === 'public' || req.body?.authMethod === 'pat'
            ? req.body.authMethod
            : undefined,
        strategy,
        gitUserName: typeof req.body?.gitUserName === 'string' ? req.body.gitUserName : undefined,
        gitUserEmail: typeof req.body?.gitUserEmail === 'string' ? req.body.gitUserEmail : undefined,
      });
      const durationMs = Math.max(0, Date.now() - startedAt);
      res.locals.httpOutputSummary = `pull ok=${String(result.ok)}`;
      finishAgentEvent(pullStageId, {
        status: result.ok ? 'completed' : 'failed',
        level: result.ok ? 'info' : 'warning',
        summary: result.message.slice(0, 240),
        durationMs,
        trace: { outputSummary: result.message.slice(0, 200) },
      });
      res.status(result.ok ? 200 : 409).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка обновления с GitHub';
      finishAgentEvent(pullStageId, {
        status: 'failed',
        level: 'error',
        summary: msg.slice(0, 240),
        durationMs: Math.max(0, Date.now() - startedAt),
        trace: { outputSummary: msg.slice(0, 200) },
      });
      res.status(400).json({ ok: false, action: 'pull', message: msg });
    }
  });

  app.post('/api/repo-sync/push', async (req, res) => {
    const targetType: RepoSyncTargetType = req.body?.targetType === 'project' ? 'project' : 'app';
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : undefined;
    if (!requireSideEffectApproval(req, res, 'project.git.mutate', projectId || 'app-repo-sync')) return;
    res.locals.isPipelineOperation = true;
    const startedAt = Date.now();
    const pushStageId = `repo-sync-push-${Date.now().toString(36)}`;
    recordAgentEvent({
      id: pushStageId,
      category: 'git',
      level: 'info',
      status: 'running',
      title: 'Выгрузка изменений на GitHub (push)',
      summary: `Подготовка коммита и отправка изменений (${targetType})`,
      source: 'github-repo-sync',
      projectId,
      trace: {
        stageId: 'repo-sync-push',
        stageLabel: 'GitHub Push',
        actorType: 'tool',
        actorId: 'git',
        operationKind: 'pipeline',
        stepKind: 'tool-call',
        inputSummary: `target=${targetType}${projectId ? `, project=${projectId}` : ''}`,
      },
    });
    try {
      const result = await pushToGitHub(rootDir, {
        targetType,
        projectId,
        repo: typeof req.body?.repo === 'string' ? req.body.repo : undefined,
        branch: typeof req.body?.branch === 'string' ? req.body.branch : undefined,
        authMethod:
          req.body?.authMethod === 'ssh' || req.body?.authMethod === 'public' || req.body?.authMethod === 'pat'
            ? req.body.authMethod
            : undefined,
        gitUserName: typeof req.body?.gitUserName === 'string' ? req.body.gitUserName : undefined,
        gitUserEmail: typeof req.body?.gitUserEmail === 'string' ? req.body.gitUserEmail : undefined,
        commitMessage: typeof req.body?.commitMessage === 'string' ? req.body.commitMessage : undefined,
        forcePush: req.body?.forcePush === true,
      });
      const durationMs = Math.max(0, Date.now() - startedAt);
      res.locals.httpOutputSummary = `push ok=${String(result.ok)}${result.commitHash ? `, commit=${result.commitHash}` : ''}`;
      finishAgentEvent(pushStageId, {
        status: result.ok ? 'completed' : 'failed',
        level: result.ok ? 'info' : 'warning',
        summary: result.message.slice(0, 240),
        durationMs,
        trace: { outputSummary: result.message.slice(0, 200) },
      });
      res.status(result.ok ? 200 : 409).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка выгрузки на GitHub';
      finishAgentEvent(pushStageId, {
        status: 'failed',
        level: 'error',
        summary: msg.slice(0, 240),
        durationMs: Math.max(0, Date.now() - startedAt),
        trace: { outputSummary: msg.slice(0, 200) },
      });
      res.status(400).json({ ok: false, action: 'push', message: msg });
    }
  });

  // =========================================================================
  // 7. Free AI Providers Proxy & Telegram Bot Verify
  // =========================================================================
  app.post('/api/providers/models', async (req, res) => {
    const kind = typeof req.body?.kind === 'string' ? req.body.kind : 'custom';

    if (kind === 'llama-cpp') {
      try {
        const state = await scanLocalModels();
        const models = state.models
          .filter((model) => {
            if (model.status !== 'ready' || path.extname(model.localPath).toLowerCase() !== '.gguf') return false;
            const relativePath = path.relative(state.modelsDir, model.localPath);
            if (relativePath.startsWith('..') || path.isAbsolute(relativePath) || !fs.existsSync(model.localPath)) return false;
            const fd = fs.openSync(model.localPath, 'r');
            const magic = Buffer.alloc(4);
            try {
              return fs.readSync(fd, magic, 0, magic.length, 0) === magic.length
                && magic.toString('ascii') === 'GGUF';
            } finally {
              fs.closeSync(fd);
            }
          })
          .map((model) => path.relative(state.modelsDir, model.localPath).split(path.sep).join('/'))
          .sort((left, right) => left.localeCompare(right));
        res.json({ ok: true, count: models.length, models });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Не удалось прочитать каталог GGUF-моделей',
          models: [],
        });
      }
      return;
    }
    const providerConnection = await getProviderConnection(typeof req.body?.providerId === 'string' ? req.body.providerId : '', 'primary');
    const rawBaseUrl = providerConnection?.baseUrl ?? '';
    const apiKey = providerConnection?.apiKey ?? '';

    if (!rawBaseUrl) {
      res.status(400).json({ ok: false, error: 'Не указан baseUrl провайдера', models: [] });
      return;
    }
    if (/(?:YOUR_ACCOUNT_ID|<ACCOUNT_ID>)/i.test(rawBaseUrl)) {
      res.status(400).json({
        ok: false,
        error: 'Замените YOUR_ACCOUNT_ID в Base URL на ваш Cloudflare Account ID',
        models: [],
      });
      return;
    }

    const cleanBase = rawBaseUrl.replace(/\/+$/, '');
    const modelsEndpoint = `${cleanBase}/models`;
    const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'ONECOREAI/1.0' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const systemConfig = readCurrentSystemConfig();
    const controller = new AbortController();
    let timedOut = false;
    const timeout = systemConfig.unlimited.providerRequestTimeoutMs
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          controller.abort(new Error('Тайм-аут запроса списка моделей провайдера.'));
        }, systemConfig.providerRequestTimeoutMs);
    res.on('close', () => {
      if (!res.writableEnded) controller.abort(new Error('Клиент отменил запрос списка моделей.'));
    });
    try {
      const response = await fetch(modelsEndpoint, { headers, signal: controller.signal });

      if (!response.ok) {
        if (timeout) clearTimeout(timeout);
        res.status(response.status).json({
          ok: false,
          error: `Провайдер вернул HTTP ${response.status} на ${modelsEndpoint}`,
          models: [],
        });
        return;
      }

      const data = (await response.json()) as {
        data?: Array<{ id?: string; pricing?: { prompt?: string; completion?: string } }>;
      };
      if (timeout) clearTimeout(timeout);
      if (typeof req.body?.providerId === 'string' && req.body.providerId) {
        void captureProviderResponseQuota({
          providerId: req.body.providerId,
          headers: response.headers,
          status: response.status,
        });
      }
      let list = (data.data ?? []).filter((m) => Boolean(m.id));
      if (kind === 'openrouter-free') {
        list = list.filter(
          (m) => m.id?.endsWith(':free') || (m.pricing?.prompt === '0' && m.pricing?.completion === '0'),
        );
      }
      const modelIds = list.map((m) => m.id as string).filter(Boolean).slice(0, 60);
      res.json({ ok: true, count: modelIds.length, models: modelIds });
    } catch (err) {
      if (timeout) clearTimeout(timeout);
      if (res.destroyed) return;
      const msg = err instanceof Error ? err.message : 'Сервер провайдера недоступен';
      res.status(timedOut ? 504 : 502).json({
        ok: false,
        error:
          msg.includes('fetch failed') || msg.includes('ECONNREFUSED')
            ? `Локальный сервер ${cleanBase} сейчас не запущен на этом хосте`
            : msg,
        models: [],
      });
    }
  });

  app.get('/api/providers/fallbacks/status', async (_req, res) => {
    try {
      const overview = await getFallbackStatusOverview();
      res.json({ ok: true, ...overview });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось получить статус и квоты провайдеров',
      });
    }
  });

  app.post('/api/providers/fallbacks/check', async (req, res) => {
    try {
      const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : '';
      const checkAll = req.body?.all === true || !providerId;
      const scope =
        req.body?.scope === 'primary' || req.body?.scope === 'subagent' || req.body?.scope === 'role_profile'
          ? req.body.scope
          : undefined;
      const roleId = typeof req.body?.roleId === 'string' ? req.body.roleId.trim() : undefined;
      const model = typeof req.body?.model === 'string' ? req.body.model.trim() : undefined;
      const probeAllModels = req.body?.probeAllModels === true;

      if (!checkAll && providerId) {
        const result = await checkSingleFallbackProvider(providerId, {
          scope,
          roleId,
          ...(model ? { model } : {}),
          ...(probeAllModels ? { probeAllModels } : {}),
        });
        if (!result) {
          res.status(404).json({ ok: false, error: 'Провайдер не найден в настройках' });
          return;
        }
        res.json({ ok: true, result, results: [result] });
        return;
      }

      const providerIds = Array.isArray(req.body?.providerIds)
        ? req.body.providerIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
        : undefined;
      const results = await checkAllFallbackProviders(providerIds, {
        ...(probeAllModels ? { probeAllModels } : {}),
      });
      res.json({ ok: true, results });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось проверить доступность провайдеров',
      });
    }
  });

  app.post('/api/providers/capabilities', async (req, res) => {
    const providerConnection = await getProviderConnection(typeof req.body?.providerId === 'string' ? req.body.providerId : '', 'primary');
    const baseUrl = providerConnection?.baseUrl ?? '';
    const apiKey = providerConnection?.apiKey ?? '';
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : '';
    if (!baseUrl || !model) {
      res.status(400).json({ ok: false, error: 'Не заданы провайдер или модель' });
      return;
    }

    const project = projectId ? getProjectById(projectId) : null;
    const projectWorkspaceReady = Boolean(project?.folderPath && fs.existsSync(project.folderPath));
    const canUse = (tool: 'read_file' | 'write_file' | 'run_command' | 'git') =>
      Boolean(projectWorkspaceReady && project && isProjectToolAllowed(project.id, tool));
    const application = {
      readFiles: { available: canUse('read_file'), reason: project ? (canUse('read_file') ? 'Разрешено политикой проекта и открытием через General Agent' : 'Отключено в разрешениях проекта') : 'Нет активного проекта' },
      writeFiles: { available: canUse('write_file'), reason: project ? (canUse('write_file') ? 'Доступно через diff и подтверждение пользователя' : 'Отключено в разрешениях проекта') : 'Нет активного проекта' },
      deleteFiles: { available: Boolean(projectWorkspaceReady && project), reason: project ? 'Доступно в режиме EXPERT (с подтверждением) или PROFI' : 'Нет активного проекта' },
      runCommands: { available: canUse('run_command'), reason: project ? (canUse('run_command') ? 'Команды требуют явного подтверждения' : 'Отключено в разрешениях проекта') : 'Нет активного проекта' },
      git: { available: canUse('git'), reason: project ? (canUse('git') ? 'Git доступен; изменяющие операции требуют подтверждения' : 'Git отключён в разрешениях проекта') : 'Нет активного проекта' },
      ssh: { available: false, reason: 'SSH ещё не подключён к инструментам проектного агента' },
      github: { available: false, reason: 'Прямые GitHub-действия проектного агента ещё не реализованы' },
      web: { available: true, reason: 'Встроенный браузер публичных страниц доступен' },
      functionCalling: { available: Boolean(projectWorkspaceReady && project), reason: project ? 'Поддерживается оркестратором General Agent (OpenAI tools)' : 'Для проектных инструментов нужен подключённый проект' },
      vision: { available: false, reason: 'Визуальный ввод не проверяется этим endpoint' },
    };

    const systemConfig = readCurrentSystemConfig();
    const controller = new AbortController();
    let timedOut = false;
    const timeout = systemConfig.unlimited.providerRequestTimeoutMs
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          controller.abort(new Error('Тайм-аут проверки возможностей модели.'));
        }, systemConfig.providerRequestTimeoutMs);
    res.on('close', () => {
      if (!res.writableEnded) controller.abort(new Error('Клиент отменил проверку возможностей модели.'));
    });
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 500,
          messages: [
            {
              role: 'system',
              content: 'Проведи самооценку только собственных возможностей модели. Не учитывай инструменты, плагины, API или права приложения. Верни только JSON: {"contextWindowTokens": число или null, "capabilities": {"readFiles": boolean или null, "writeFiles": boolean или null, "deleteFiles": boolean или null, "runCommands": boolean или null, "git": boolean или null, "ssh": boolean или null, "github": boolean или null, "web": boolean или null, "functionCalling": boolean или null, "vision": boolean или null}, "notes": "коротко"}. Если не знаешь точного ответа, используй null. Не выдумывай лимиты.',
            },
            { role: 'user', content: `Укажи возможности модели ${model}. Отвечай строго JSON.` },
          ],
          stream: false,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const detail = await response.text();
        if (timeout) clearTimeout(timeout);
        res.status(response.status).json({ ok: false, error: detail.slice(0, 300) || `HTTP ${response.status}` });
        return;
      }
      const payload = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
      if (timeout) clearTimeout(timeout);
      const raw = payload.choices?.[0]?.message?.content ?? '';
      const candidate = raw.match(/\{[\s\S]*\}/)?.[0];
      let parsed: { contextWindowTokens?: number | null; capabilities?: Record<string, unknown>; notes?: string } = {};
      if (candidate) {
        try { parsed = JSON.parse(candidate) as typeof parsed; } catch { /* unknown self-report */ }
      }
      const keys = ['readFiles', 'writeFiles', 'deleteFiles', 'runCommands', 'git', 'ssh', 'github', 'web', 'functionCalling', 'vision'] as const;
      const selfReported = Object.fromEntries(keys.map((key) => [
        key,
        typeof parsed.capabilities?.[key] === 'boolean' ? parsed.capabilities[key] as boolean : null,
      ]));
      res.json({
        ok: true,
        report: {
          providerId: typeof req.body?.providerId === 'string' ? req.body.providerId : '',
          projectId,
          modelId: model,
          checkedAt: new Date().toISOString(),
          contextWindowTokens: Number.isSafeInteger(parsed.contextWindowTokens) && Number(parsed.contextWindowTokens) > 0 ? Number(parsed.contextWindowTokens) : null,
          selfReported,
          application,
          notes: typeof parsed.notes === 'string' ? parsed.notes.slice(0, 500) : 'Модель не вернула пояснение.',
        },
      });
    } catch (err) {
      if (timeout) clearTimeout(timeout);
      if (res.destroyed) return;
      res.status(timedOut ? 504 : 502).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось проверить возможности модели' });
    }
  });

  app.post('/api/agents/profi/activate', async (req, res) => {
    try {
      const check = verifyProfiActivationInput(req.body ?? {});
      if (!check.ok) {
        res.status(400).json({ ok: false, error: check.error });
        return;
      }
      if (!requireSideEffectApproval(req, res, 'agent.profi', 'profi-activation')) return;
      const profiActivation = {
        activatedAt: new Date().toISOString(),
        controlPhraseVerified: true,
        stage1Accepted: true,
        stage3WaiverAccepted: true,
      };
      await saveGeneralAgentAuthorityState({
        authorityMode: 'profi',
        profiActivation,
      });
      recordAgentEvent({
        category: 'agent',
        level: 'warning',
        status: 'completed',
        title: 'Активирован режим PROFI (полные системные права)',
        summary: 'Пользователь прошёл 3-этапное предупреждение, ввёл контрольную фразу вручную и принял отказ от ответственности разработчика.',
        source: 'god-mode-guard',
        details: { authorityMode: 'profi', activatedAt: profiActivation.activatedAt },
      });
      res.json({ ok: true, authorityMode: 'profi', profiActivation });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось активировать PROFI' });
    }
  });

  app.post('/api/agents/profi/deactivate', async (req, res) => {
    try {
      const nextMode = req.body?.authorityMode === 'standard' ? 'standard' : 'god';
      await saveGeneralAgentAuthorityState({
        authorityMode: nextMode,
        profiActivation: null,
      });
      recordAgentEvent({
        category: 'agent',
        level: 'info',
        status: 'completed',
        title: `Режим PROFI отключён (активен ${nextMode === 'standard' ? 'LITE' : 'EXPERT'})`,
        summary: 'Ограничения безопасности восстановлены.',
        source: 'god-mode-guard',
      });
      res.json({ ok: true, authorityMode: nextMode });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось отключить PROFI' });
    }
  });

  app.post('/api/agents/god-confirm', async (req, res) => {
    const confirmationId = typeof req.body?.confirmationId === 'string' ? req.body.confirmationId.trim() : '';
    const decision = req.body?.decision === 'reject' ? 'reject' : 'confirm';
    if (!confirmationId) {
      res.status(400).json({ ok: false, error: 'Не указан confirmationId.' });
      return;
    }
    if (decision === 'reject') {
      rejectPendingCriticalConfirmation(confirmationId);
      res.json({ ok: true, status: 'rejected', output: 'Критическое действие отклонено пользователем в режиме EXPERT.' });
      return;
    }
    if (!requireSideEffectApproval(req, res, 'agent.god-confirm', confirmationId)) return;
    try {
      const execResult = await executeConfirmedCriticalAction({
        confirmationId,
        signal: res.locals.operationSignal as AbortSignal | undefined,
      });
      res.json({ ...execResult, status: 'confirmed' });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Ошибка выполнения подтверждённого действия GOD' });
    }
  });

  app.get('/api/agents/context-inspector/latest', (req, res) => {
    const sessionId = typeof req.query.sessionId === 'string' && /^[a-zA-Z0-9._:-]{1,120}$/.test(req.query.sessionId)
      ? req.query.sessionId
      : undefined;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, snapshot: getLatestContextInspectorSnapshot(sessionId) });
  });

  app.post('/api/agents/chat', async (req, res) => {
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const sessionIdHeader = req.header('X-OneCore-Session-Id');
    const sessionId = sessionIdHeader && /^[a-zA-Z0-9._:-]{1,120}$/.test(sessionIdHeader)
      ? sessionIdHeader
      : undefined;
    const provider = req.body?.provider;
    const providerScope = provider?.credentialScope === 'subagent' ? 'subagent' : 'primary';
    const providerRoleId = typeof provider?.roleId === 'string' ? provider.roleId : undefined;
    const providerOperationId = String(res.locals.operationId ?? '') || undefined;
    const providerCorrelationId = String(res.locals.correlationId ?? providerOperationId ?? '') || undefined;
    let providerResolutionEventCount = 0;
    const recordProviderResolution = (resolution: ProviderConnectionResolutionEvent) => {
      providerResolutionEventCount += 1;
      const credentialStage = resolution.stage === 'provider-credentials';
      const configured = resolution.credentialConfigured === true;
      const credentialRequired = resolution.credentialRequired !== false;
      const title = credentialStage ? 'Разрешение учётных данных провайдера' : 'Разрешение профиля провайдера';
      const summary = credentialStage
        ? configured
          ? 'Секрет провайдера доступен.'
          : !credentialRequired
            ? 'Секрет провайдера не требуется.'
            : 'Секрет провайдера отсутствует или недоступен.'
        : resolution.status === 'completed' ? 'Профиль провайдера найден.' : 'Профиль провайдера не найден или не настроен.';
      recordAgentEvent({
        category: 'api',
        level: resolution.status === 'failed' ? 'warning' : 'info',
        status: resolution.status,
        title,
        summary,
        source: 'provider-settings',
        operationId: providerOperationId,
        correlationId: providerCorrelationId,
        sessionId,
        messageId: typeof res.locals.messageId === 'string' ? res.locals.messageId : undefined,
        details: {
          providerId: typeof provider?.providerId === 'string' ? provider.providerId : 'unknown',
          credentialScope: providerScope,
          roleId: providerRoleId ?? null,
          ...(resolution.providerFound !== undefined ? { providerFound: resolution.providerFound } : {}),
          ...(resolution.baseUrlConfigured !== undefined ? { baseUrlConfigured: resolution.baseUrlConfigured } : {}),
          ...(resolution.credentialConfigured !== undefined ? { credentialConfigured: resolution.credentialConfigured } : {}),
          ...(resolution.credentialRequired !== undefined ? { credentialRequired: resolution.credentialRequired } : {}),
          reason: resolution.reason ?? null,
        },
        trace: {
          stageId: credentialStage ? 'provider-credentials-resolution' : 'provider-profile-resolution',
          stageLabel: title,
          actorType: 'runtime',
          actorId: 'provider-settings',
          providerId: typeof provider?.providerId === 'string' ? provider.providerId : undefined,
          operationKind: 'model',
          stepKind: 'provider-select',
          outputSummary: summary,
        },
      });
    };
    let providerConnection: Awaited<ReturnType<typeof getProviderConnection>> = null;
    if (provider && typeof provider.providerId === 'string') {
      try {
        providerConnection = await getProviderConnection(provider.providerId, providerScope, providerRoleId, recordProviderResolution);
      } catch (error) {
        if (providerResolutionEventCount === 0) {
          recordProviderResolution({ stage: 'provider-profile', status: 'failed', scope: providerScope, providerFound: false, baseUrlConfigured: false, reason: 'settings-manifest-unavailable' });
        }
        throw error;
      }
    }
    const settingsManifest = await readAppSettings();
    const systemConfig = normalizeSystemConfig(settingsManifest?.settings.systemConfig);
    const chatModesConfig = normalizeChatModesConfig(settingsManifest?.settings.chatModesConfig);
    const authorityMode = resolveVerifiedAuthorityMode(req.body?.authorityMode, settingsManifest?.settings);
    const mode = req.body?.mode === 'act' ? 'act' : req.body?.mode === 'chat' ? 'chat' : 'plan';
    const modePolicy = chatModesConfig.modes[mode];
    const modeHasTools = hasAnyModeToolsEnabled(modePolicy);
    if (!modePolicy.textChat && !modeHasTools && !modePolicy.webSearchAndBrowse) {
      res.status(403).json({
        ok: false,
        error: `В режиме ${mode.toUpperCase()} отключены текстовый диалог, веб-поиск и все инструменты. Включите хотя бы одну возможность на странице «Режимы чата».`,
      });
      return;
    }
    const rawMessages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const contextSections: ContextInspectorSourceSection[] = [];
    if (Array.isArray(req.body?.contextSections)) {
      let remainingContextSectionChars = 300_000;
      for (const rawSection of req.body.contextSections.slice(0, 40)) {
        if (!rawSection || typeof rawSection !== 'object' || Array.isArray(rawSection)) continue;
        const section = rawSection as Record<string, unknown>;
        if (typeof section.id !== 'string' || typeof section.title !== 'string' ||
          typeof section.source !== 'string' || typeof section.content !== 'string' ||
          !['client', 'server', 'provider'].includes(String(section.scope))) continue;
        const content = section.content.slice(0, Math.max(0, remainingContextSectionChars));
        remainingContextSectionChars -= content.length;
        contextSections.push({ id: section.id.slice(0, 80), title: section.title.slice(0, 160),
          source: section.source.slice(0, 200), scope: section.scope as ContextInspectorSourceSection['scope'], content });
        if (remainingContextSectionChars <= 0) break;
      }
    }
    const customSubagents = Array.isArray(req.body?.customSubagents)
      ? (req.body.customSubagents as CustomSubagentBlueprint[])
      : [];
    const streamResponse = req.body?.stream === true;

    if (((modeHasTools || modePolicy.projectRouting) && !projectId && authorityMode !== 'profi') || !provider || !providerConnection || typeof provider.model !== 'string' || rawMessages.length === 0) {
      res.status(400).json({ ok: false, error: 'Не заданы projectId, provider или messages' });
      return;
    }

    const maxInputMessages = systemConfig.unlimited.maxAgentInputMessages
      ? Number.POSITIVE_INFINITY
      : systemConfig.maxAgentInputMessages;
    if (rawMessages.length > maxInputMessages || rawMessages.some((message: unknown) => {
      const item = message && typeof message === 'object' ? message as Record<string, unknown> : {};
      return (
        (item.role !== 'system' && item.role !== 'user' && item.role !== 'assistant') ||
        typeof item.content !== 'string'
      );
    })) {
      res.status(400).json({ ok: false, error: 'Некорректная история сообщений агента.' });
      return;
    }
    const messages = rawMessages.map((message: unknown) => {
      const item = message as { role: 'system' | 'user' | 'assistant'; content: string };
      return {
        role: item.role,
        content: systemConfig.unlimited.maxAgentMessageChars
          ? item.content
          : item.content.slice(0, systemConfig.maxAgentMessageChars),
      };
    });

    const requestedContextSize =
      typeof req.body?.contextSize === 'number' && Number.isInteger(req.body.contextSize) && req.body.contextSize >= 512
        ? req.body.contextSize
        : undefined;
    const requestedTokenBudget =
      req.body?.tokenBudget && typeof req.body.tokenBudget === 'object'
        ? (req.body.tokenBudget as Record<string, unknown>)
        : undefined;

    const operationStartedAt = Date.now();
    const controller = new AbortController();
    const operationSignal = res.locals.operationSignal as AbortSignal | undefined;
    const requestSignal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
    let timedOut = false;
    let executionStatus: 'completed' | 'failed' | 'cancelled' = 'completed';
    const timeout = systemConfig.unlimited.agentOperationTimeoutMs
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          controller.abort(new Error('Превышено общее время выполнения агентской операции.'));
        }, systemConfig.agentOperationTimeoutMs);
    const sendStreamEvent = (event: string, payload: unknown) => {
      if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };
    if (streamResponse) {
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders();
    }

    res.locals.isPipelineOperation = true;
    const effectiveAgentOpId = String(res.locals.parentOperationId || res.locals.operationId || '') || undefined;
    const httpOpId = String(res.locals.operationId ?? '') || undefined;
    const correlationId = String(res.locals.correlationId ?? effectiveAgentOpId ?? '') || undefined;
    const messageId = typeof res.locals.messageId === 'string' ? res.locals.messageId : undefined;
    const hubRuntime = hubService;
    const hubWorkerId = `core-${process.pid}`;
    let hubTaskClaimed = false;
    let hubResumeCheckpoint: unknown;
    let hubHeartbeat: NodeJS.Timeout | undefined;
    const llamaOptimization = normalizeLlamaOptimizationSettings(settingsManifest?.settings.llamaOptimization);
    const persistHubEvent = (type: string, payload?: unknown) => {
      if (!hubTaskClaimed || !effectiveAgentOpId) return;
      void hubRuntime.appendEvent(effectiveAgentOpId, type, payload).catch((error) => {
        console.error('[HUB] Не удалось сохранить событие задачи:', error);
      });
    };

    try {
      if (effectiveAgentOpId) {
        let existingHubTask = await hubRuntime.get(effectiveAgentOpId);
        if (existingHubTask?.status === 'running'
          && existingHubTask.leaseExpiresAt
          && Date.parse(existingHubTask.leaseExpiresAt) <= Date.now()) {
          try {
            await hubRuntime.recoverExpiredLeases();
            existingHubTask = await hubRuntime.get(effectiveAgentOpId);
          } catch (recoveryError) {
            console.error('[HUB] Не удалось сверить просроченный lease перед продолжением чата:', recoveryError);
          }
        }
        if (!existingHubTask) {
          await hubRuntime.submit({
            operationId: effectiveAgentOpId,
            ...(sessionId ? { sessionId } : {}),
            ...(messageId ? { messageId } : {}),
          });
        } else if (existingHubTask.status === 'waiting-core') {
          if (existingHubTask.sessionId !== sessionId || existingHubTask.messageId !== messageId) {
            throw new Error('Идентификаторы сессии или сообщения не совпадают с незавершённой задачей HUB; продолжение запрещено.');
          }
          hubResumeCheckpoint = existingHubTask.checkpoint;
        }
        const claimedTask = await hubRuntime.claim(effectiveAgentOpId, hubWorkerId);
        hubTaskClaimed = Boolean(claimedTask);
        if (!hubTaskClaimed) throw new Error('HUB не смог закрепить задачу: операция уже выполняется, прервана или завершена.');
      }
      if (hubTaskClaimed && effectiveAgentOpId) {
        hubHeartbeat = setInterval(() => {
          void hubRuntime.heartbeat(effectiveAgentOpId, hubWorkerId).catch(async (error) => {
            console.error('[HUB] Не удалось обновить lease задачи:', error);
            try {
              const currentTask = await hubRuntime.get(effectiveAgentOpId);
              if (currentTask?.status === 'waiting-core') {
                await hubRuntime.claim(effectiveAgentOpId, hubWorkerId);
              }
            } catch (recoveryError) {
              console.error('[HUB] Не удалось повторно получить lease задачи:', recoveryError);
            }
          });
        }, 10_000);
      }
      let automaticTeamRunStarted = false;
      const result = await executeGeneralAgentTask({
        projectId,
        runTeamExecution: projectId && settingsManifest?.settings.subagentConfig?.enabled !== false
          ? async (objective) => {
              if (automaticTeamRunStarted) {
                throw new Error('В рамках одного сообщения уже был запущен командный цикл.');
              }
              automaticTeamRunStarted = true;
              return runTeamExecution({
                projectId,
                objective,
                authorityMode,
                parentOperationId: effectiveAgentOpId,
                rootDir,
                signal: requestSignal,
              });
            }
          : undefined,
        sessionId,
        messageId,
        knowledgeRoot: path.join(rootDir, 'docs', 'knowledge'),
        mode,
        authorityMode,
        chatModesConfig,
        coordinatorMode: modePolicy.tools.teamExecution !== 'deny',
        customSubagents,
        providerId: typeof provider.providerId === 'string' ? provider.providerId : undefined,
        credentialScope: provider.credentialScope === 'subagent' ? 'subagent' : 'primary',
        roleId: typeof provider.roleId === 'string' ? provider.roleId : undefined,
        contextSize: requestedContextSize,
        tokenBudget: requestedTokenBudget,
        operationId: effectiveAgentOpId,
        resumeCheckpoint: hubResumeCheckpoint,
        onCheckpoint: hubTaskClaimed && effectiveAgentOpId
          ? async (checkpoint) => {
              await hubRuntime.checkpoint(effectiveAgentOpId, hubWorkerId, checkpoint);
            }
          : undefined,
        diagnosticOperationId: httpOpId,
        parentOperationId: undefined,
        correlationId,
        provider: {
          baseUrl: providerConnection.baseUrl,
          apiKey: providerConnection.apiKey ?? undefined,
          model: provider.model,
          temperature: typeof provider.temperature === 'number' ? provider.temperature : 0.2,
        },
        messages,
        contextSections,
        signal: requestSignal,
        onContextSnapshot: (snapshot) => {
          recordLatestContextInspectorSnapshot(snapshot);
        },
        onContentDelta: streamResponse ? (delta) => {
          if (llamaOptimization.persistStreamDeltasToHub) {
            persistHubEvent('content-delta', { delta });
          }
          sendStreamEvent('delta', { delta });
        } : undefined,
        onContentReset: streamResponse ? (reason) => {
          persistHubEvent('content-reset', { reason });
          sendStreamEvent('reset', { reason });
        } : undefined,
        onToolCall: (name, status, summary, trace, durationMs, meta) => {
          persistHubEvent('tool', { name, status, summary, ...(typeof durationMs === 'number' ? { durationMs } : {}) });
          recordAgentEvent({
            category: 'tool',
            level: status === 'failed' ? 'error' : status === 'cancelled' ? 'warning' : 'info',
            status: status === 'running' ? 'running' : status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'completed',
            title: name,
            summary,
            source: 'agent-orchestrator',
            projectId: projectId || undefined,
            operationId: effectiveAgentOpId,
            correlationId,
            sessionId,
            messageId,
            ...(typeof durationMs === 'number' ? { durationMs } : {}),
            ...(meta?.diagnostic ? { diagnostic: meta.diagnostic } : {}),
            details: { tool: name, authorityMode, ...(meta?.diagnostic ? { errorId: meta.diagnostic.errorId } : {}) },
            trace: { operationKind: 'tool', stepKind: 'tool-call', ...trace },
          });
        },
        onTrace: (trace, status, summary, durationMs, meta) => {
          persistHubEvent('trace', { stageId: trace.stageId, stageLabel: trace.stageLabel, actorType: trace.actorType, status, summary, ...(typeof durationMs === 'number' ? { durationMs } : {}) });
          recordAgentEvent({
            category: trace.actorType === 'model' ? 'model' : 'agent',
            level: status === 'failed' ? 'error' : status === 'cancelled' || status === 'info' ? 'warning' : 'info',
            status,
            title: trace.stageLabel,
            summary,
            source: 'agent-orchestrator',
            projectId: projectId || undefined,
            operationId: effectiveAgentOpId,
            correlationId,
            sessionId,
            messageId,
            ...(typeof durationMs === 'number' ? { durationMs } : {}),
            ...(meta?.diagnostic ? { diagnostic: meta.diagnostic } : {}),
            trace: { operationKind: trace.actorType === 'model' ? 'model' : 'agent', ...trace },
          });
        },
      });
      res.locals.httpOutputSummary = `toolCalls=${result.toolCalls}, duration=${Date.now() - operationStartedAt}мс`;
      recordAgentEvent({
        category: 'agent',
        level: 'info',
        status: 'completed',
        title: 'Результат агента сформирован',
        summary: `Ответ сформирован (${result.content.length} символов; вызовов инструментов: ${result.toolCalls}).`,
        source: 'general-agent-api',
        projectId: projectId || undefined,
        operationId: effectiveAgentOpId ?? httpOpId,
        correlationId,
        sessionId,
        messageId,
        details: {
          contentLength: result.content.length,
          toolCalls: result.toolCalls,
          pendingConfirmations: result.pendingConfirmations.length,
          deliveryMode: streamResponse ? 'sse' : 'json',
        },
        trace: {
          stageId: 'agent-result',
          stageLabel: 'Результат агента',
          actorType: 'agent',
          actorId: 'general-agent',
          operationKind: 'agent',
          stepKind: 'completed',
          outputSummary: `contentLength=${result.content.length}; toolCalls=${result.toolCalls}`,
        },
      });
      if (hubTaskClaimed && effectiveAgentOpId) {
        try { await hubRuntime.complete(effectiveAgentOpId, hubWorkerId, { content: result.content, toolCalls: result.toolCalls, contentLength: result.content.length }); }
        catch (hubError) { console.error('[HUB] Не удалось зафиксировать завершение задачи:', hubError); }
      }
      if (!res.destroyed) {
        if (streamResponse) {
          sendStreamEvent('result', { ok: true, authorityMode, ...result });
          res.end();
        } else {
          res.json({ ok: true, authorityMode, ...result });
        }
      }
    } catch (err) {
      executionStatus = requestSignal.aborted ? 'cancelled' : 'failed';
      if (hubTaskClaimed && effectiveAgentOpId) {
        try {
          const hubTask = await hubRuntime.get(effectiveAgentOpId);
          if (hubTask?.status === 'running') {
            if (requestSignal.aborted) await hubRuntime.cancel(effectiveAgentOpId);
            else await hubRuntime.fail(effectiveAgentOpId, hubWorkerId, err instanceof Error ? err.message : String(err));
          }
          persistHubEvent(requestSignal.aborted ? 'execution-cancelled' : 'execution-error', { message: err instanceof Error ? err.message : String(err) });
        } catch (hubError) {
          console.error('[HUB] Не удалось зафиксировать ошибку задачи:', hubError);
        }
      }
      if (res.destroyed) return;
      const durationMs = Math.max(0, Date.now() - operationStartedAt);
      const providerTimedOut = err instanceof Error && /Тайм-аут ожидания ответа провайдера модели/.test(err.message);
      const effectiveError = timedOut && requestSignal.reason instanceof Error ? requestSignal.reason : err;
      const contextError = err instanceof ContextSizeExceededError ? err : null;
      const loopError = err instanceof ToolLoopLimitError ? err : null;
      const agentChatName =
        (typeof req.body?.agentName === 'string' ? req.body.agentName.trim() : '') ||
        decodeHeaderValue(req.header('X-OneCore-Agent-Name')) ||
        'General Agent';
      const diagnostic = createDiagnosticError(effectiveError, {
        category: timedOut || providerTimedOut ? 'TIMEOUT' : contextError ? 'CONTEXT_OVERFLOW' : loopError ? 'AGENT_ERROR' : undefined,
        component: 'General Agent', agentName: agentChatName,
        model: typeof provider.model === 'string' ? provider.model : null,
        provider: typeof provider.providerId === 'string' ? provider.providerId : null,
        operationId: String(res.locals.operationId ?? '') || null,
        parentOperationId: String(res.locals.parentOperationId ?? '') || null,
        correlationId: String(res.locals.correlationId ?? '') || null,
        executionStage: timedOut ? 'agent-operation-timeout' : providerTimedOut ? 'provider-request-timeout' : contextError ? 'model-context-validation' : loopError ? 'agent-tool-loop-limit' : 'agent-execution',
        durationMs,
        rootCause: timedOut
          ? 'Сработал общий timeout агентской операции, значение которого взято из systemConfig.agentOperationTimeoutMs.'
          : providerTimedOut
            ? 'Истекло время ожидания ответа модели, заданное systemConfig.providerRequestTimeoutMs.'
            : loopError
              ? 'Модель исчерпала допустимый лимит циклов/вызовов инструментов (systemConfig.maxToolRounds / maxToolCalls) до формирования итогового отчёта.'
              : undefined,
        configuredLimits: {
          agentOperationTimeoutMs: systemConfig.agentOperationTimeoutMs,
          contextSize: requestedContextSize ?? null,
          maxToolRounds: loopError?.maxToolRounds ?? systemConfig.maxToolRounds,
          maxToolCalls: loopError?.maxToolCalls ?? systemConfig.maxToolCalls,
        },
        actualValues: {
          durationMs,
          ...(contextError?.nPromptTokens !== null && contextError?.nPromptTokens !== undefined ? { promptTokens: contextError.nPromptTokens } : {}),
          ...(loopError ? {
            toolRoundsUsed: loopError.toolRoundsUsed,
            toolCallsUsed: loopError.toolCallsUsed,
            readFilesCount: loopError.readFilesCount,
            writtenFilesCount: loopError.writtenFilesCount,
          } : {}),
        },
        expectedValues: timedOut
          ? { timeoutMs: systemConfig.agentOperationTimeoutMs }
          : providerTimedOut
            ? { timeoutMs: systemConfig.providerRequestTimeoutMs }
            : contextError?.nCtx !== null && contextError?.nCtx !== undefined
              ? { contextSize: contextError.nCtx }
              : loopError
                ? { maxToolRounds: loopError.maxToolRounds, maxToolCalls: loopError.maxToolCalls }
                : {},
      });
      recordAgentEvent({
        category: contextError ? 'model' : 'agent', level: 'error', status: 'failed',
        title: diagnostic.category === 'TIMEOUT' ? 'Превышено время выполнения General Agent' : 'Ошибка выполнения General Agent',
        summary: diagnostic.userMessage, source: 'general-agent-api',
        projectId: projectId || undefined,
        operationId: effectiveAgentOpId ?? httpOpId,
        parentOperationId: httpOpId,
        sessionId,
        messageId,
        correlationId: diagnostic.correlationId ?? correlationId,
        durationMs,
        trace: {
          stageId: 'general-agent-error',
          stageLabel: diagnostic.category === 'TIMEOUT' ? 'Превышено время выполнения General Agent' : 'Ошибка выполнения General Agent',
          actorType: contextError ? 'model' : 'agent',
          actorId: agentChatName,
          providerId: typeof provider.providerId === 'string' ? provider.providerId : undefined,
          modelId: typeof provider.model === 'string' ? provider.model : undefined,
          operationKind: 'agent',
          stepKind: 'error',
          outputSummary: sanitizeJournalText(diagnostic.userMessage),
        },
        diagnostic, details: { errorId: diagnostic.errorId, category: diagnostic.category, durationMs, role: agentChatName },
      });
      const errorPayload = {
        ok: false,
        ...(contextError ? { code: contextError.code, nPromptTokens: contextError.nPromptTokens, nCtx: contextError.nCtx } : {}),
        error: diagnostic.technicalMessage,
        diagnostic,
      };
      if (streamResponse && res.headersSent) {
        sendStreamEvent('error', errorPayload);
        res.end();
      } else {
        res.status(contextError ? 400 : timedOut || providerTimedOut ? 504 : 502).json(errorPayload);
      }
    } finally {
      const finalizeOperation = res.locals.finalizeOperation as ((status: 'completed' | 'failed' | 'cancelled') => void) | undefined;
      finalizeOperation?.(executionStatus);
      if (timeout) clearTimeout(timeout);
      if (hubHeartbeat) clearInterval(hubHeartbeat);
    }
  });

  app.post('/api/agents/team-run', async (req, res) => {
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : '';
    if (!requireSideEffectApproval(req, res, 'agent.team-run', projectId || 'team-execution')) return;
    const requestedRoles = Array.isArray(req.body?.requestedRoles)
      ? req.body.requestedRoles.filter((r: unknown): r is string => typeof r === 'string' && r.trim().length > 0)
      : undefined;
    const maxCycles = typeof req.body?.maxCycles === 'number' ? req.body.maxCycles : undefined;
    if (!projectId || !objective) {
      res.status(400).json({ ok: false, error: 'Не заданы projectId или objective для командного запуска.' });
      return;
    }

    const systemConfig = readCurrentSystemConfig();
    const operationStartedAt = Date.now();
    const controller = new AbortController();
    const operationSignal = res.locals.operationSignal as AbortSignal | undefined;
    const requestSignal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
    let timedOut = false;
    let executionStatus: 'completed' | 'failed' | 'cancelled' = 'completed';
    const timeout = systemConfig.unlimited.agentOperationTimeoutMs
      ? undefined
      : setTimeout(() => {
          timedOut = true;
          controller.abort(new Error('Превышено время командного выполнения.'));
        }, systemConfig.agentOperationTimeoutMs);

    const hubOperationId = String(res.locals.operationId ?? '') || undefined;
    const hubWorkerId = `core-team-${process.pid}`;
    let hubTaskClaimed = false;
    let hubHeartbeat: NodeJS.Timeout | undefined;

    try {
      if (hubOperationId) {
        const existingTask = await hubService.get(hubOperationId);
        if (!existingTask) {
          await hubService.submit({
            operationId: hubOperationId,
            ...(typeof res.locals.sessionId === 'string' ? { sessionId: res.locals.sessionId } : {}),
            ...(typeof res.locals.messageId === 'string' ? { messageId: res.locals.messageId } : {}),
            ...(typeof res.locals.parentOperationId === 'string' && res.locals.parentOperationId !== hubOperationId
              ? { parentOperationId: res.locals.parentOperationId }
              : {}),
          });
        }
        hubTaskClaimed = Boolean(await hubService.claim(hubOperationId, hubWorkerId));
        if (!hubTaskClaimed) throw new Error('HUB не смог закрепить командную задачу: операция уже выполняется или завершена.');
        void hubService.appendEvent(hubOperationId, 'team-run-started', { projectId, objectiveLength: objective.length });
        hubHeartbeat = setInterval(() => {
          void hubService.heartbeat(hubOperationId, hubWorkerId).catch(async (error) => {
            console.error('[HUB] Не удалось обновить lease командной задачи:', error);
            try {
              const currentTask = await hubService.get(hubOperationId);
              if (currentTask?.status === 'waiting-core') await hubService.claim(hubOperationId, hubWorkerId);
            } catch (recoveryError) {
              console.error('[HUB] Не удалось повторно получить lease командной задачи:', recoveryError);
            }
          });
        }, 10_000);
      }

      const settingsSnap = (await readAppSettings())?.settings;
      const effectiveAuthorityMode = resolveVerifiedAuthorityMode(
        req.body?.authorityMode ?? settingsSnap?.generalAgentConfig?.authorityMode,
        settingsSnap ? { generalAgentConfig: settingsSnap.generalAgentConfig } as never : undefined,
      );
      const result = await runTeamExecution({
        projectId,
        objective,
        requestedRoles,
        maxCycles,
        authorityMode: effectiveAuthorityMode,
        parentOperationId: res.locals.operationId as string | undefined,
        rootDir,
        signal: requestSignal,
      });
      if (hubTaskClaimed && hubOperationId) {
        try {
          await hubService.complete(hubOperationId, hubWorkerId, { completed: true });
        } catch (hubError) {
          console.error('[HUB] Не удалось зафиксировать завершение командной задачи:', hubError);
        }
      }
      if (!res.destroyed) res.json(result);
    } catch (err) {
      executionStatus = requestSignal.aborted ? 'cancelled' : 'failed';
      if (hubTaskClaimed && hubOperationId) {
        try {
          const task = await hubService.get(hubOperationId);
          if (task?.status === 'running') {
            if (requestSignal.aborted) await hubService.cancel(hubOperationId);
            else await hubService.fail(hubOperationId, hubWorkerId, err instanceof Error ? err.message : String(err));
          }
          await hubService.appendEvent(hubOperationId, requestSignal.aborted ? 'team-run-cancelled' : 'team-run-error', {
            message: err instanceof Error ? err.message : String(err),
          });
        } catch (hubError) {
          console.error('[HUB] Не удалось зафиксировать ошибку командной задачи:', hubError);
        }
      }
      if (res.destroyed) return;
      const durationMs = Math.max(0, Date.now() - operationStartedAt);
      const diagnostic = createDiagnosticError(err, {
        category: timedOut ? 'TIMEOUT' : 'AGENT_ERROR', component: 'Team Orchestrator', agentName: 'Team Orchestrator',
        operationId: String(res.locals.operationId ?? '') || null,
        parentOperationId: String(res.locals.parentOperationId ?? '') || null,
        correlationId: String(res.locals.correlationId ?? '') || null,
        executionStage: timedOut ? 'team-operation-timeout' : 'team-execution', durationMs,
        rootCause: timedOut ? 'Сработал общий timeout командной операции, значение которого взято из systemConfig.agentOperationTimeoutMs.' : undefined,
        configuredLimits: { agentOperationTimeoutMs: systemConfig.agentOperationTimeoutMs },
        actualValues: { durationMs }, expectedValues: timedOut ? { timeoutMs: systemConfig.agentOperationTimeoutMs } : {},
      });
      recordAgentEvent({
        category: 'agent', level: 'error', status: 'failed', title: 'Ошибка командного оркестратора',
        summary: diagnostic.userMessage, source: 'team-orchestrator-api',
        operationId: String(res.locals.operationId ?? '') || undefined,
        diagnostic, details: { errorId: diagnostic.errorId, category: diagnostic.category },
      });
      res.status(timedOut ? 504 : 400).json({ ok: false, error: diagnostic.technicalMessage, diagnostic });
    } finally {
      const finalizeOperation = res.locals.finalizeOperation as ((status: 'completed' | 'failed' | 'cancelled') => void) | undefined;
      finalizeOperation?.(executionStatus);
      if (timeout) clearTimeout(timeout);
      if (hubHeartbeat) clearInterval(hubHeartbeat);
    }
  });

  app.post('/api/mcp/inspect', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'browser.network', String(req.body?.endpoint || req.body?.command || 'mcp-server'))) return;
    const startedMs = Date.now();
    const attemptId = String(res.locals.operationId || `mcp-inspect-${startedMs}`);
    const transport = req.body?.transport === 'stdio' ? 'stdio' : 'http';
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    const command = typeof req.body?.command === 'string' ? req.body.command : '';
    const argsHash = computeCanonicalHash({
      transport,
      endpoint: scrubTraceString(endpoint),
      command: scrubTraceString(command),
    });
    const declaredEffect = transport === 'stdio' ? 'process.exec:mcp_stdio' : 'external.network:mcp_http';
    const result = await inspectMcpServer({
      transport,
      endpoint,
      command,
      signal: res.locals.operationSignal as AbortSignal | undefined,
    });
    try {
      recordDecisionTraceEvent({
        execution_attempt_id: attemptId,
        snapshot_id: null,
        event_type: 'tool_operation',
        actor: { type: 'tool', id: 'tool.mcp.inspect' },
        phase_id: null,
        decision: result.ok
          ? `MCP inspect (${transport}) succeeded`
          : `MCP inspect (${transport}) failed: ${scrubTraceString(String(result.message ?? 'error'))}`,
        policy_checks: [{ gate: 'confirmation', outcome: 'approved', rule_id: 'browser.network', reason: 'Approval verified for MCP inspect' }],
        input_refs: [`args_hash:${argsHash}`],
        status: result.ok ? 'ok' : 'failed',
        ...(result.ok ? {} : { failure_code: 'tool_failure' }),
        contract_versions: { decision_trace: '1.0.0' },
        tool_operation: {
          tool_id: 'tool.mcp.inspect',
          operation_id: 'mcp.server.inspect',
          version: '1.0.0',
          args_hash: argsHash,
          declared_effects: [declaredEffect],
          observed_effects: [declaredEffect],
          duration_ms: Math.max(0, Date.now() - startedMs),
          exit_status: result.ok ? 0 : 'error',
        },
      }, { rootDir });
    } catch {
      // Non-fatal trace recording fallback
    }
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/providers/chat', async (req, res) => {
    let providerId = typeof req.body?.providerId === 'string' ? req.body.providerId : '';
    const requestedProviderId = providerId;
    const credentialScope = req.body?.credentialScope === 'subagent' ? 'subagent' : 'primary';
    const roleId = typeof req.body?.roleId === 'string' ? req.body.roleId : undefined;
    const chatProjectId =
      (typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '') ||
      decodeHeaderValue(req.header('X-OneCore-Project-Id'));
    const chatAgentName =
      (typeof req.body?.agentName === 'string' ? req.body.agentName.trim() : '') ||
      decodeHeaderValue(req.header('X-OneCore-Agent-Name')) ||
      'Основной агент';
    const providerConnection = await getProviderConnection(providerId, credentialScope, roleId);
    const settingsManifest = await readAppSettings();
    const systemConfig = normalizeSystemConfig(settingsManifest?.settings.systemConfig);
    const subagentProviders = settingsManifest?.settings.subagentConfig?.providers ?? [];
    const roleProfileProviders = roleId
      ? (settingsManifest?.settings.subagentConfig?.providerProfilesByRole?.[roleId]?.providers ?? [])
      : [];
    const allKnownProviders = [
      ...(settingsManifest?.settings.freeProviders ?? []),
      ...subagentProviders,
      ...roleProfileProviders,
    ];
    const matchedProvider = allKnownProviders.find((provider) => provider.id === providerId);
    let isLlamaCppRequest =
      matchedProvider?.kind === 'llama-cpp' ||
      providerId === 'prov-llama-cpp' ||
      providerId === 'sub-prov-llama-cpp';
    let ollamaProvider = matchedProvider?.kind === 'ollama' ? matchedProvider : undefined;
    const refreshOllamaKeepAlive = () => {
      if (!ollamaProvider) return;
      void warmOllamaModel(ollamaProvider).catch((error) => {
        recordAgentEvent({
          category: 'model',
          level: 'warning',
          status: 'failed',
          title: 'Не удалось продлить время жизни модели Ollama',
          summary: error instanceof Error ? error.message.slice(0, 240) : 'Ошибка удержания модели',
          source: 'ollama-runtime',
        });
      });
    };
    const llamaOptimization = normalizeLlamaOptimizationSettings(settingsManifest?.settings.llamaOptimization);
    const requestStartedAt = Date.now();
    const shouldSampleSlots = isLlamaCppRequest && llamaOptimization.sampleSlotsPerRequest;
    const runtimeUsageAtStartPromise = shouldSampleSlots ? sampleLlamaRuntimeUsage() : Promise.resolve(null);
    const recordLlamaHistory = async (input: {
      status: 'success' | 'error' | 'cancelled';
      usedModel: string;
      ttftMs: number | null;
      promptTokens: number | null;
      completionTokens: number | null;
      error?: string;
    }) => {
      if (!isLlamaCppRequest) return;
      const finishedAt = new Date().toISOString();
      const durationMs = Math.max(0, Date.now() - requestStartedAt);
      const completionTokens = input.completionTokens;
      const generationMs = input.ttftMs === null ? durationMs : Math.max(0, durationMs - input.ttftMs);
      const [runtimeUsageAtStart, runtimeUsageAtEnd] = shouldSampleSlots
        ? await Promise.all([runtimeUsageAtStartPromise, sampleLlamaRuntimeUsage()])
        : [null, null];
      appendLlamaRequestRecord({
        startedAt: new Date(requestStartedAt).toISOString(),
        finishedAt,
        operationId: providerChatOpId,
        parentOperationId: providerHttpOpId,
        correlationId: providerCorrelationId,
        sessionId: providerSessionId,
        messageId: providerMessageId,
        providerId,
        requestedModel: model,
        usedModel: input.usedModel,
        stream,
        status: input.status,
        durationMs,
        ttftMs: input.ttftMs,
        promptTokens: input.promptTokens,
        completionTokens,
        totalTokens: input.promptTokens !== null && completionTokens !== null
          ? input.promptTokens + completionTokens
          : null,
        tokensPerSecond: completionTokens !== null && generationMs > 0
          ? Number((completionTokens * 1000 / generationMs).toFixed(2))
          : null,
        runtimeUsageAtStart,
        runtimeUsageAtEnd,
        ...(input.error ? { error: input.error.slice(0, 500) } : {}),
      });
    };
    const rawBaseUrl = providerConnection?.baseUrl ?? '';
    const apiKey = providerConnection?.apiKey ?? '';
    const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const temperature = typeof req.body?.temperature === 'number' ? req.body.temperature : 0.2;
    const stream = req.body?.stream === true;
    const effectiveContextLimit = settingsManifest?.settings.inferenceSettings?.contextSize ?? 16384;

    if (!rawBaseUrl || !model || messages.length === 0) {
      res.status(400).json({ ok: false, error: 'Не заданы baseUrl, model или messages' });
      return;
    }

    let activeBaseUrl = rawBaseUrl.replace(/\/+$/, '');
    let activeProviderId = providerId;
    let activeApiKey = apiKey;
    const routeScope = credentialScope === 'subagent' ? (roleId ? 'role_profile' : 'subagent') : 'primary';
    let fallbackRoutesLoaded = false;
    let fallbackRoutes: Array<{ providerId: string; providerKind: string; baseUrl: string; apiKey: string; model: string }> = [];
    const loadFallbackRoutes = async () => {
      if (fallbackRoutesLoaded) return fallbackRoutes;
      fallbackRoutesLoaded = true;
      const routeResolution = await resolveModelRouteWithSecrets({
        taskType: 'chat',
        credentialScope: routeScope,
        roleId,
        preferredProviderId: providerId,
        preferredModel: model,
        allowFallback: true,
      }).catch(() => null);
      fallbackRoutes = [...(routeResolution?.selected ? [routeResolution.selected] : []), ...(routeResolution?.fallbacks ?? [])]
        .filter((candidate, index, candidates) => candidate.providerId !== providerId && candidates.findIndex((item) => item.providerId === candidate.providerId) === index);
      return fallbackRoutes;
    };
    if (!(isLlamaCppRequest && llamaOptimization.skipModelRouterWhenExplicit)) {
      await loadFallbackRoutes();
    }
    let fallbackRouteIndex = 0;
    const buildProviderHeaders = (key: string) => {
      const result: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
        'HTTP-Referer': 'https://github.com/alexpikman/OneCoreAI',
        'X-Title': 'ONE CORE AI',
      };
      if (key) result.Authorization = `Bearer ${key}`;
      return result;
    };
    let activeHeaders = buildProviderHeaders(activeApiKey);

    let controller = new AbortController();
    const operationSignal = res.locals.operationSignal as AbortSignal | undefined;
    let requestSignal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let timeoutMessage = 'Тайм-аут ожидания ответа провайдера';

    const armTimeout = (message: string, delayMs: number, unlimited = false) => {
      if (timeout) clearTimeout(timeout);
      timeout = undefined;
      timeoutMessage = message;
      if (!unlimited) {
        timeout = setTimeout(() => {
          controller.abort(new Error(message));
        }, delayMs);
      }
    };
    const clearRequestTimeout = () => {
      if (timeout) clearTimeout(timeout);
      timeout = undefined;
    };

    res.on('close', () => {
      if (!res.writableEnded) {
        clearRequestTimeout();
        controller.abort(new Error('Клиент закрыл соединение'));
      }
    });

    const chatTraceAttemptId = String(res.locals.operationId || `provider-chat-${requestStartedAt}`);
    const emitChatTrace = (
      eventType: 'execution_completed' | 'execution_failed' | 'execution_cancelled',
      summary: string,
      status: 'ok' | 'failed' | 'cancelled',
      failureCode?: string | null,
      extraOutputRefs?: string[],
    ) => {
      try {
        recordDecisionTraceEvent({
          execution_attempt_id: chatTraceAttemptId,
          snapshot_id: null,
          event_type: eventType,
          actor: { type: 'general_agent', id: providerId || 'provider-chat' },
          phase_id: null,
          decision: scrubTraceString(summary),
          output_refs: extraOutputRefs ?? [],
          status,
          failure_code: failureCode ?? null,
          contract_versions: { decision_trace: '1.0.0' },
        }, { rootDir });
      } catch {
        // Non-fatal trace recording fallback
      }
    };

    try {
      const chatIntent = resolveExecutionIntent({
        objective: roleId ? `chat ${roleId} ${model}` : `chat ${model}`,
      });
      recordDecisionTraceEvent({
        execution_attempt_id: chatTraceAttemptId,
        snapshot_id: null,
        event_type: 'intent_resolution',
        actor: { type: 'general_agent', id: 'providers.chat' },
        phase_id: null,
        decision: `Chat intent ${chatIntent.intent.id}@${chatIntent.intent.version} (messages=${messages.length}, stream=${String(stream)})`,
        alternatives: chatIntent.candidates,
        status: 'ok',
        contract_versions: { decision_trace: '1.0.0' },
      }, { rootDir });
      recordDecisionTraceEvent({
        execution_attempt_id: chatTraceAttemptId,
        snapshot_id: null,
        event_type: 'specialization_selection',
        actor: { type: 'general_agent', id: 'model-selector' },
        phase_id: null,
        decision: `Selected provider=${providerId} model=${model} (${credentialScope}${roleId ? `:${roleId}` : ''})`,
        alternatives: [{ id: `${providerId}:${model}`, selected: true, score: 1, reason: 'Caller-selected provider profile and model' }],
        status: 'ok',
        contract_versions: { decision_trace: '1.0.0' },
      }, { rootDir });
    } catch {
      // Non-fatal trace recording fallback
    }

    res.locals.isPipelineOperation = true;
    const providerChatOpId = String(res.locals.parentOperationId || res.locals.operationId || '') || undefined;
    const providerHttpOpId = String(res.locals.operationId ?? '') || undefined;
    const providerCorrelationId = String(res.locals.correlationId ?? providerChatOpId ?? '') || undefined;
    const providerSessionId = typeof res.locals.sessionId === 'string' ? res.locals.sessionId : undefined;
    const providerMessageId = typeof res.locals.messageId === 'string' ? res.locals.messageId : undefined;
    const providerChatEventId = beginAgentEvent({
      category: 'model',
      level: 'info',
      title: 'Запрос к провайдеру чата',
      summary: `Модель ${model} (${credentialScope}${roleId ? `:${roleId}` : ''})`,
      source: 'provider-chat',
      projectId: chatProjectId || undefined,
      operationId: providerChatOpId,
      parentOperationId: providerHttpOpId,
      correlationId: providerCorrelationId,
      sessionId: providerSessionId,
      messageId: providerMessageId,
      details: { providerId, model, stream },
      trace: {
        stageId: 'provider-chat',
        stageLabel: 'Provider Chat',
        actorType: 'model',
        actorId: model,
        providerId,
        modelId: model,
        operationKind: 'model',
        stepKind: 'model-round',
        effectiveConfig: {
          executionPath: 'provider-chat',
          temperature,
          contextLimit: effectiveContextLimit,
          stream,
          requestTimeoutMs: systemConfig.unlimited.providerRequestTimeoutMs ? null : systemConfig.providerRequestTimeoutMs,
          streamIdleTimeoutMs: systemConfig.unlimited.providerStreamIdleTimeoutMs ? null : systemConfig.providerStreamIdleTimeoutMs,
          fallbackEnabled: fallbackRoutes.length > 0,
          fallbackAttempts: fallbackRoutes.length,
        },
        inputSummary: `Сообщений: ${messages.length}; stream=${String(stream)}`,
      },
    });

    const effectiveProviderTimeoutMs = isLlamaCppRequest
      ? llamaOptimization.requestTimeoutMs
      : systemConfig.providerRequestTimeoutMs;
    const effectiveProviderTimeoutUnlimited = isLlamaCppRequest
      ? false
      : systemConfig.unlimited.providerRequestTimeoutMs;
    let activeModelForTrace = model;
    try {
      armTimeout('Провайдер не ответил за установленное время', effectiveProviderTimeoutMs, effectiveProviderTimeoutUnlimited);
      let activeModel = model;
      let response: Response;
      let responseErrorText = '';
      let fallbackReason = '';
      const attemptedModels = new Set([model]);
      while (true) {
        armTimeout('Провайдер не ответил за установленное время', effectiveProviderTimeoutMs, effectiveProviderTimeoutUnlimited);
        const llamaExtraBody = isLlamaCppRequest
          ? {
              ...(llamaOptimization.cachePrompt ? { cache_prompt: true } : {}),
              ...(llamaOptimization.maxOutputTokensCap !== null ? { max_tokens: llamaOptimization.maxOutputTokensCap } : {}),
              ...(llamaOptimization.disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
              ...buildLlamaSamplingBody(llamaOptimization),
            }
          : {};
        try {
          response = await fetch(`${activeBaseUrl}/chat/completions`, {
            method: 'POST',
            headers: activeHeaders,
            body: JSON.stringify({ model: activeModel, messages, temperature, stream, ...llamaExtraBody }),
            signal: requestSignal,
          });
        } catch (error) {
          const requestTimedOut = requestSignal.aborted && !operationSignal?.aborted && controller.signal.aborted;
          const networkFailure = requestTimedOut || error instanceof TypeError || /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|socket hang up|network/i.test(error instanceof Error ? error.message : String(error));
          const canFallback = !isLlamaCppRequest || !requestTimedOut || llamaOptimization.enableFallbackOnTimeout;
          if (networkFailure && canFallback && !fallbackRoutesLoaded) {
            await loadFallbackRoutes();
          }
          const nextRoute = canFallback ? fallbackRoutes[fallbackRouteIndex++] : undefined;
          if (networkFailure && nextRoute && (!requestSignal.aborted || requestTimedOut)) {
            if (requestTimedOut) {
              clearRequestTimeout();
              controller = new AbortController();
              requestSignal = operationSignal ? AbortSignal.any([controller.signal, operationSignal]) : controller.signal;
            }
            const previousProviderId = activeProviderId;
            providerId = nextRoute.providerId;
            activeProviderId = nextRoute.providerId;
            activeBaseUrl = nextRoute.baseUrl;
            activeApiKey = nextRoute.apiKey;
            activeModel = nextRoute.model;
            activeModelForTrace = nextRoute.model;
            isLlamaCppRequest = nextRoute.providerKind === 'llama-cpp';
            const fallbackProfile = allKnownProviders.find((item) => item.id === activeProviderId);
            ollamaProvider = fallbackProfile?.kind === 'ollama' ? fallbackProfile : undefined;
            activeHeaders = buildProviderHeaders(activeApiKey);
            fallbackReason = `Сетевой сбой провайдера ${previousProviderId}; переключение на ${activeProviderId}.`;
            recordAgentEvent({
              category: 'model',
              level: 'warning',
              status: 'info',
              title: `Переключение на резервного провайдера: ${activeProviderId}`,
              summary: fallbackReason,
              source: 'provider-chat',
              projectId: chatProjectId || undefined,
              operationId: providerChatOpId,
              parentOperationId: providerHttpOpId,
              correlationId: providerCorrelationId,
              sessionId: providerSessionId,
              messageId: providerMessageId,
            });
            continue;
          }
          throw error;
        }
        if (response.ok || (response.status !== 429 && response.status < 500)) break;

        armTimeout('Провайдер не завершил тело ошибки за установленное время', systemConfig.providerRequestTimeoutMs, systemConfig.unlimited.providerRequestTimeoutMs);
        responseErrorText = await response.text();
        clearRequestTimeout();
        void captureProviderResponseQuota({
          providerId: activeProviderId,
          model: activeModel,
          headers: response.headers,
          status: response.status,
          errorText: responseErrorText,
        });

        const settingsManifest = await readAppSettings();
        const providerProfiles = credentialScope === 'subagent'
          ? roleId
            ? settingsManifest?.settings.subagentConfig?.providerProfilesByRole?.[roleId]?.providers ?? []
            : settingsManifest?.settings.subagentConfig?.providers ?? []
          : settingsManifest?.settings.freeProviders ?? [];
        const providerProfile = providerProfiles.find((item) => item.id === activeProviderId);
        let parsedRateLimit: {
          error?: string | { message?: string; metadata?: { provider_code?: string; limit_source?: string; error_type?: string } };
          message?: string;
        } = {};
        try {
          parsedRateLimit = JSON.parse(responseErrorText) as typeof parsedRateLimit;
        } catch {
          // Some OpenAI-compatible providers return plain-text errors.
        }
        const rateLimitMessage = typeof parsedRateLimit.error === 'string'
          ? parsedRateLimit.error
          : parsedRateLimit.error?.message ?? parsedRateLimit.message ?? responseErrorText;
        const rateLimitMetadata = typeof parsedRateLimit.error === 'object' ? parsedRateLimit.error?.metadata : undefined;
        const isOpenRouterFree = providerProfile?.kind === 'openrouter-free';
        const isSharedFreeQuota = /free-models-per-(day|min)|openrouter_free_tier_(daily|per_minute)/i.test(
          `${rateLimitMessage} ${rateLimitMetadata?.limit_source ?? ''}`,
        );
        const isProviderSpecificLimit = response.headers.get('x-openrouter-error-origin') === 'provider' ||
          rateLimitMetadata?.limit_source === 'upstream_provider_shared_pool' ||
          Boolean(rateLimitMetadata?.provider_code);
        const skipSameProviderFallback = response.status >= 500 || (isOpenRouterFree && (isSharedFreeQuota || !isProviderSpecificLimit));
        const configuredModels = providerProfile
          ? getEnabledFallbackModels(providerProfile)
          : [];
        const cachedProviderChecks = getCachedFallbackCheckResults()[activeProviderId]?.modelChecks;
        const eligibleSameProviderCandidates = configuredModels.filter((candidate) =>
          !attemptedModels.has(candidate) &&
          (!isOpenRouterFree || candidate.endsWith(':free')),
        );
        const nonExhaustedCandidate = eligibleSameProviderCandidates.find(
          (candidate) => cachedProviderChecks?.[candidate]?.status !== 'exhausted',
        );
        const nextModel = skipSameProviderFallback
          ? undefined
          : nonExhaustedCandidate ?? eligibleSameProviderCandidates[0];
        if (!nextModel || (!systemConfig.unlimited.modelFallbackAttempts && attemptedModels.size >= systemConfig.modelFallbackAttempts)) {
          const nextRoute = fallbackRoutes[fallbackRouteIndex++];
          if (!nextRoute) break;
          const previousProviderId = activeProviderId;
          providerId = nextRoute.providerId;
          activeProviderId = nextRoute.providerId;
          isLlamaCppRequest = nextRoute.providerKind === 'llama-cpp';
          const fallbackProfile = allKnownProviders.find((item) => item.id === activeProviderId);
          ollamaProvider = fallbackProfile?.kind === 'ollama' ? fallbackProfile : undefined;
          activeBaseUrl = nextRoute.baseUrl;
          activeApiKey = nextRoute.apiKey;
          activeModel = nextRoute.model;
            activeModelForTrace = nextRoute.model;
          activeHeaders = buildProviderHeaders(activeApiKey);
          attemptedModels.add(activeModel);
          fallbackReason = `Провайдер ${previousProviderId} вернул HTTP ${response.status}; переключение на ${activeProviderId}.`;
          recordAgentEvent({
            category: 'model',
            level: 'warning',
            status: 'info',
            title: `Переключение на резервного провайдера: ${activeProviderId}`,
            summary: fallbackReason,
            source: 'provider-chat',
            projectId: chatProjectId || undefined,
            operationId: providerChatOpId,
            parentOperationId: providerHttpOpId,
            correlationId: providerCorrelationId,
            sessionId: providerSessionId,
            messageId: providerMessageId,
            trace: {
              stageId: `provider-route-fallback-${fallbackRouteIndex}`,
              stageLabel: 'Переключение резервного провайдера',
              actorType: 'model',
              actorId: activeModel,
              providerId: activeProviderId,
              modelId: activeModel,
              operationKind: 'model',
              stepKind: 'retry',
              retryCount: fallbackRouteIndex,
              inputSummary: `Предыдущий провайдер: ${previousProviderId}`,
              outputSummary: `Выбран провайдер: ${activeProviderId}`,
            },
          });
          continue;
        }

        attemptedModels.add(nextModel);
        fallbackReason = 'Провайдер вернул HTTP 429: лимит запросов выбранной модели исчерпан.';
        recordAgentEvent({
          category: 'model',
          level: 'warning',
          status: 'info',
          title: `Повторный запрос к резервной модели: ${nextModel}`,
          summary: `${fallbackReason} Переключение ${activeModel} -> ${nextModel}`,
          source: 'provider-chat',
          projectId: chatProjectId || undefined,
          operationId: providerChatOpId,
          parentOperationId: providerHttpOpId,
          correlationId: providerCorrelationId,
          sessionId: providerSessionId,
          messageId: providerMessageId,
          trace: {
            stageId: `provider-fallback-${attemptedModels.size}`,
            stageLabel: 'Повтор с резервной моделью',
            actorType: 'model',
            actorId: nextModel,
            providerId,
            modelId: nextModel,
            operationKind: 'model',
            stepKind: 'retry',
            retryCount: attemptedModels.size - 1,
            inputSummary: `Исходная модель: ${activeModel}`,
            outputSummary: `Выбрана модель: ${nextModel}`,
          },
        });
        activeModel = nextModel;
            activeModelForTrace = nextModel;
      }

      if (!response.ok) {
        armTimeout('Провайдер не завершил тело ошибки за установленное время', systemConfig.providerRequestTimeoutMs, systemConfig.unlimited.providerRequestTimeoutMs);
        const text = responseErrorText || await response.text();
        clearRequestTimeout();
        await captureProviderResponseQuota({
          providerId: activeProviderId,
          model: activeModel,
          headers: response.headers,
          status: response.status,
          errorText: text,
        });
        let upstreamMessage = '';
        try {
          const payload = JSON.parse(text) as { error?: string | { message?: string }; message?: string };
          upstreamMessage = typeof payload.error === 'string'
            ? payload.error
            : payload.error?.message ?? payload.message ?? '';
        } catch {
          upstreamMessage = text;
        }
        const configuredCtx = settingsManifest?.settings.inferenceSettings?.contextSize ?? 16384;
        const estimatedPromptTokens = estimateChatMessagesTokens(
          messages.map((m: unknown) => {
            const item = m && typeof m === 'object' ? (m as { role?: string; content?: string }) : {};
            return { role: typeof item.role === 'string' ? item.role : 'user', content: typeof item.content === 'string' ? item.content : '' };
          }),
        );
        const exceeded = parseContextExceededError(text);
        const isOpenRouterDailyLimit = /free-models-per-day|openrouter_free_tier_daily/i.test(text);
        const error = isOpenRouterDailyLimit
          ? 'Дневной лимит OpenRouter для всех бесплатных моделей (:free) исчерпан. Переключение на другую бесплатную модель не поможет. Дождитесь сброса квоты или вручную выберите платную модель.'
          : response.status === 429
            ? `Провайдер ограничил запросы для доступных моделей. ${upstreamMessage || 'Попробуйте позже или выберите другую модель.'}`
            : upstreamMessage || `HTTP ${response.status}`;
        const durationMs = Math.max(0, Date.now() - requestStartedAt);
        const diagnostic = createDiagnosticError(new Error(`HTTP ${response.status}: ${error}`), {
          category: exceeded.isContextExceeded ? 'CONTEXT_OVERFLOW' : response.status === 429 ? 'RATE_LIMIT' : undefined,
          component: 'Model Provider',
          agentName: chatAgentName,
          model: activeModel,
          provider: providerId,
          operationId: String(res.locals.operationId ?? '') || null,
          parentOperationId: String(res.locals.parentOperationId ?? '') || null,
          correlationId: String(res.locals.correlationId ?? '') || null,
          executionStage: 'provider-response',
          durationMs,
          rootCause: isOpenRouterDailyLimit ? 'Провайдер сообщил об исчерпании дневной квоты бесплатных моделей.' : undefined,
          configuredLimits: {
            providerRequestTimeoutMs: systemConfig.providerRequestTimeoutMs,
            modelFallbackAttempts: systemConfig.modelFallbackAttempts,
            contextSize: configuredCtx,
          },
          actualValues: {
            httpStatus: response.status,
            fallbackAttempts: attemptedModels.size,
            ...(exceeded.nPromptTokens !== null ? { promptTokens: exceeded.nPromptTokens } : {}),
          },
          expectedValues: exceeded.nCtx !== null ? { contextSize: exceeded.nCtx } : {},
        });
        finishAgentEvent(providerChatEventId, {
          status: 'failed',
          level: 'error',
          summary: diagnostic.userMessage,
          durationMs,
          diagnostic,
          details: { errorId: diagnostic.errorId, httpStatus: response.status, providerId, model: activeModel, role: chatAgentName },
          trace: {
            providerId,
            modelId: activeModel,
            statusCode: response.status,
            stepKind: 'error',
            outputSummary: diagnostic.technicalMessage.slice(0, 200),
          },
        });
        recordModelRequest({ success: false, latencyMs: durationMs, fallback: attemptedModels.size > 1, error: diagnostic.technicalMessage });
        recordTokenUsage({
          source: 'provider-chat',
        unit: 'model-request',
          operationId: providerChatOpId,
          parentOperationId: providerHttpOpId,
          correlationId: providerCorrelationId,
          sessionId: providerSessionId,
          messageId: providerMessageId,
          providerId,
          model: activeModel,
          promptTokens: exceeded.nPromptTokens,
          completionTokens: null,
          totalTokens: exceeded.nPromptTokens,
          estimatedPromptTokens,
          contextLimit: exceeded.nCtx ?? configuredCtx,
          usagePct: exceeded.nPromptTokens !== null && (exceeded.nCtx ?? configuredCtx) > 0
            ? Math.round((exceeded.nPromptTokens / (exceeded.nCtx ?? configuredCtx)) * 100)
            : null,
          tokensPerSecond: null,
          durationMs: Math.max(0, Date.now() - requestStartedAt),
          status: exceeded.isContextExceeded ? 'exceeded' : 'error',
          error: diagnostic.technicalMessage.slice(0, 300),
        });
        await recordLlamaHistory({
          status: 'error', usedModel: activeModel, ttftMs: null,
          promptTokens: exceeded.nPromptTokens, completionTokens: null, error: diagnostic.technicalMessage,
        });
        emitChatTrace(
          'execution_failed',
          `Provider chat failed (${activeModel}): HTTP ${response.status} — ${diagnostic.technicalMessage.slice(0, 220)}`,
          'failed',
          exceeded.isContextExceeded ? 'exceed_context_size_error' : response.status === 429 ? 'provider_rate_limit' : 'provider_error',
          [`provider:${providerId}`, `model:${activeModel}`],
        );
        if (!res.destroyed) {
          res.status(response.status).json({
            ok: false,
            error: diagnostic.technicalMessage.slice(0, 500),
            diagnostic,
            code: exceeded.isContextExceeded
              ? 'exceed_context_size_error'
              : isOpenRouterDailyLimit
                ? 'openrouter_free_daily_limit'
                : response.status === 429
                  ? 'provider_rate_limit'
                  : 'provider_error',
            ...(exceeded.isContextExceeded ? { nPromptTokens: exceeded.nPromptTokens, nCtx: exceeded.nCtx ?? configuredCtx } : {}),
            requestedModel: model,
          });
        }
        return;
      }

      const configuredCtx = settingsManifest?.settings.inferenceSettings?.contextSize ?? 16384;
      const estimatedPromptTokens = estimateChatMessagesTokens(
        messages.map((m: unknown) => {
          const item = m && typeof m === 'object' ? (m as { role?: string; content?: string }) : {};
          return { role: typeof item.role === 'string' ? item.role : 'user', content: typeof item.content === 'string' ? item.content : '' };
        }),
      );

      const liveQuotaResult = await captureProviderResponseQuota({
        providerId: activeProviderId,
        model: activeModel,
        headers: response.headers,
        status: response.status,
      });

      if (stream) {
        res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        if (
          providerId !== requestedProviderId ||
          activeModel !== model ||
          (liveQuotaResult?.alertTriggered && liveQuotaResult.alertMessage)
        ) {
          res.write(`data: ${JSON.stringify({
            oneCore: {
              ...(providerId !== requestedProviderId || activeModel !== model
                ? { requestedModel: model, usedModel: activeModel, reason: fallbackReason }
                : {}),
              ...(liveQuotaResult?.alertTriggered && liveQuotaResult.alertMessage
                ? {
                    quotaWarning: {
                      providerId: liveQuotaResult.providerId,
                      severity: liveQuotaResult.alertSeverity,
                      message: liveQuotaResult.alertMessage,
                    },
                  }
                : {}),
            },
          })}\n\n`);
        }
        const reader = response.body?.getReader();
        if (!reader) {
          clearRequestTimeout();
          await recordLlamaHistory({
            status: 'error', usedModel: activeModel, ttftMs: null,
            promptTokens: null, completionTokens: null, error: 'Провайдер не вернул тело потокового ответа.',
          });
          res.end();
          return;
        }
        let firstTokenAt: number | null = null;
        let promptTokens: number | null = null;
        let completionTokens: number | null = null;
        let reportedTokensPerSec: number | null = null;
        let streamBuffer = '';
        let accumulatedStreamContent = '';
        let lastLoopCheckLen = 0;
        let loopStopped = false;
        let loopStopInfo: { reason?: string; repeats?: number; periodLines?: number; cleanContent: string } | null = null;
        const decoder = new TextDecoder('utf-8');
        const inspectStreamText = (text: string) => {
          streamBuffer += text;
          const lines = streamBuffer.split(/\r?\n/);
          streamBuffer = lines.pop() ?? '';
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              const event = JSON.parse(payload) as {
                choices?: Array<{ delta?: { content?: unknown; reasoning_content?: unknown } }>;
                usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
                timings?: { predicted_per_second?: unknown; prompt_n?: unknown; predicted_n?: unknown };
              };
              const delta = event.choices?.[0]?.delta?.content;
              const reasoningDelta = event.choices?.[0]?.delta?.reasoning_content;
              if (
                ((typeof delta === 'string' && delta.length > 0) ||
                  (llamaOptimization.showReasoningProgress && typeof reasoningDelta === 'string' && reasoningDelta.length > 0)) &&
                firstTokenAt === null
              ) {
                firstTokenAt = Date.now();
              }
              if (isLlamaCppRequest && llamaOptimization.antiLoopEnabled && typeof delta === 'string' && delta.length > 0) {
                accumulatedStreamContent += delta;
                if (
                  !loopStopped &&
                  accumulatedStreamContent.length >= 120 &&
                  (delta.includes('\n') || accumulatedStreamContent.length - lastLoopCheckLen >= 180)
                ) {
                  lastLoopCheckLen = accumulatedStreamContent.length;
                  const detection = detectTrailingRepetitionLoop(accumulatedStreamContent);
                  if (detection.loopDetected) {
                    loopStopped = true;
                    loopStopInfo = {
                      reason: detection.reason,
                      repeats: detection.repeats,
                      periodLines: detection.periodLines,
                      cleanContent: detection.trimmedText,
                    };
                  }
                }
              }
              if (typeof event.usage?.prompt_tokens === 'number' && Number.isFinite(event.usage.prompt_tokens)) promptTokens = event.usage.prompt_tokens;
              else if (typeof event.timings?.prompt_n === 'number' && Number.isFinite(event.timings.prompt_n)) promptTokens = event.timings.prompt_n;
              if (typeof event.usage?.completion_tokens === 'number' && Number.isFinite(event.usage.completion_tokens)) completionTokens = event.usage.completion_tokens;
              else if (typeof event.timings?.predicted_n === 'number' && Number.isFinite(event.timings.predicted_n)) completionTokens = event.timings.predicted_n;
              if (typeof event.timings?.predicted_per_second === 'number' && Number.isFinite(event.timings.predicted_per_second)) {
                reportedTokensPerSec = Number(event.timings.predicted_per_second.toFixed(2));
              }
            } catch {
              // Ignore non-JSON SSE lines; the original stream is forwarded unchanged.
            }
          }
        };
        try {
          while (true) {
            armTimeout('Поток провайдера не прислал следующий фрагмент за установленное время', systemConfig.providerStreamIdleTimeoutMs, systemConfig.unlimited.providerStreamIdleTimeoutMs);
            const { done, value } = await reader.read();
            if (done) break;
            if (res.destroyed) {
              controller.abort(new Error('Клиент закрыл соединение'));
              break;
            }
            inspectStreamText(decoder.decode(value, { stream: true }));
            if (loopStopped && loopStopInfo) {
              const stopDetails = loopStopInfo as { reason?: string; repeats?: number; periodLines?: number; cleanContent: string };
              res.write(`data: ${JSON.stringify({
                oneCore: {
                  loopStopped: true,
                  cleanContent: stopDetails.cleanContent,
                  reason: stopDetails.reason,
                },
              })}\n\n`);
              res.write(`data: ${JSON.stringify({
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              })}\n\n`);
              res.write('data: [DONE]\n\n');
              recordAgentEvent({
                category: 'model',
                level: 'warning',
                status: 'completed',
                title: 'Остановлено зацикливание ответа llama-server',
                summary: `Обнаружено повторение (${stopDetails.reason ?? 'repeat'}, ${stopDetails.repeats ?? 0}x); поток остановлен и хвост очищен.`,
                source: 'provider-chat',
                projectId: chatProjectId || undefined,
                operationId: providerChatOpId,
                parentOperationId: providerHttpOpId,
                correlationId: providerCorrelationId,
                sessionId: providerSessionId,
                messageId: providerMessageId,
              });
              controller.abort(new Error('loop-stopped'));
              break;
            }
            res.write(Buffer.from(value));
          }
          if (!loopStopped) {
            inspectStreamText(decoder.decode());
          }
        } catch (err) {
          if (!loopStopped) {
            if (!res.destroyed) res.destroy();
            throw err;
          }
        } finally {
          clearRequestTimeout();
          reader.releaseLock();
          if (!res.writableEnded && !res.destroyed && (!controller.signal.aborted || loopStopped)) res.end();
        }
        const streamStatus = controller.signal.aborted && !loopStopped ? 'cancelled' : 'success';
        const ttftMs = firstTokenAt === null ? null : Math.max(0, firstTokenAt - requestStartedAt);
        const durationMs = Math.max(0, Date.now() - requestStartedAt);
        const genMs = ttftMs === null ? durationMs : Math.max(1, durationMs - ttftMs);
        const finalSpeed = reportedTokensPerSec ?? (completionTokens !== null && genMs > 0 ? Number(((completionTokens * 1000) / genMs).toFixed(2)) : null);
        await recordLlamaHistory({
          status: streamStatus, usedModel: activeModel, ttftMs,
          promptTokens, completionTokens,
          ...(streamStatus === 'cancelled' ? { error: 'Поток прерван клиентом.' } : {}),
        });
        recordTokenUsage({
          source: 'provider-chat',
        unit: 'model-request',
          operationId: providerChatOpId,
          parentOperationId: providerHttpOpId,
          correlationId: providerCorrelationId,
          sessionId: providerSessionId,
          messageId: providerMessageId,
          providerId,
          model: activeModel,
          promptTokens,
          completionTokens,
          totalTokens: promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null,
          estimatedPromptTokens,
          contextLimit: configuredCtx,
          usagePct: configuredCtx > 0 ? Math.min(999, Math.round(((promptTokens ?? estimatedPromptTokens) / configuredCtx) * 100)) : null,
          tokensPerSecond: finalSpeed,
          durationMs,
          status: streamStatus === 'cancelled' ? 'cancelled' : 'success',
        });
        recordModelRequest({ success: !controller.signal.aborted, latencyMs: durationMs, fallback: (providerId !== requestedProviderId || activeModel !== model), promptTokens, completionTokens });
        finishAgentEvent(providerChatEventId, {
          status: streamStatus === 'cancelled' ? 'cancelled' : 'completed',
          level: streamStatus === 'cancelled' ? 'warning' : 'info',
          summary:
            streamStatus === 'cancelled'
              ? `Поток модели ${activeModel} отменён (${durationMs} мс)`
              : `Поток модели ${activeModel} завершён (${durationMs} мс${ttftMs !== null ? `, TTFT ${ttftMs} мс` : ''})`,
          durationMs,
          details: { providerId, model: activeModel, stream: true, ttftMs, promptTokens, completionTokens },
          trace: {
            providerId,
            modelId: activeModel,
            ttftMs,
            promptTokens,
            completionTokens,
            totalTokens: promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null,
            tokensPerSecond: finalSpeed,
            stepKind: streamStatus === 'cancelled' ? 'error' : 'completed',
            outputSummary: `Поток ${streamStatus === 'cancelled' ? 'отменён' : 'завершён'}; токенов ответа: ${completionTokens ?? 'неизвестно'}`,
          },
        });
        emitChatTrace(
          streamStatus === 'cancelled' ? 'execution_cancelled' : 'execution_completed',
          streamStatus === 'cancelled'
            ? `Provider chat stream cancelled (${activeModel})`
            : `Provider chat stream completed (${activeModel}, duration=${durationMs}ms)`,
          streamStatus === 'cancelled' ? 'cancelled' : 'ok',
          streamStatus === 'cancelled' ? 'cancellation' : null,
          [`provider:${providerId}`, `model:${activeModel}`],
        );
        refreshOllamaKeepAlive();
        return;
      }

      armTimeout('Провайдер не завершил ответ за установленное время', systemConfig.providerRequestTimeoutMs, systemConfig.unlimited.providerRequestTimeoutMs);
      const json = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        timings?: { predicted_per_second?: number; prompt_n?: number; predicted_n?: number };
      };
      clearRequestTimeout();
      if (res.destroyed) return;
      const durationMs = Math.max(0, Date.now() - requestStartedAt);
      const promptTok = json.usage?.prompt_tokens ?? json.timings?.prompt_n ?? null;
      const completionTok = json.usage?.completion_tokens ?? json.timings?.predicted_n ?? null;
      const totalTok = json.usage?.total_tokens ?? (promptTok !== null && completionTok !== null ? promptTok + completionTok : null);
      const speed = typeof json.timings?.predicted_per_second === 'number' && Number.isFinite(json.timings.predicted_per_second)
        ? Number(json.timings.predicted_per_second.toFixed(2))
        : completionTok !== null && durationMs > 0
          ? Number(((completionTok * 1000) / durationMs).toFixed(2))
          : null;
      recordModelRequest({
        success: true,
        latencyMs: durationMs,
        fallback: (providerId !== requestedProviderId || activeModel !== model),
        promptTokens: promptTok,
        completionTokens: completionTok,
      });
      recordTokenUsage({
        source: 'provider-chat',
        unit: 'model-request',
        operationId: providerChatOpId,
        parentOperationId: providerHttpOpId,
        correlationId: providerCorrelationId,
        sessionId: providerSessionId,
        messageId: providerMessageId,
        providerId,
        model: json.model ?? activeModel,
        promptTokens: promptTok,
        completionTokens: completionTok,
        totalTokens: totalTok,
        estimatedPromptTokens,
        contextLimit: configuredCtx,
        usagePct: configuredCtx > 0 ? Math.min(999, Math.round(((promptTok ?? estimatedPromptTokens) / configuredCtx) * 100)) : null,
        tokensPerSecond: speed,
        durationMs,
        status: 'success',
      });
      await recordLlamaHistory({
        status: 'success', usedModel: json.model ?? activeModel, ttftMs: null,
        promptTokens: promptTok,
        completionTokens: completionTok,
      });
      const rawJsonContent = json.choices?.[0]?.message?.content ?? '';
      const cleanedJsonResult =
        isLlamaCppRequest && llamaOptimization.antiLoopEnabled && rawJsonContent
          ? detectTrailingRepetitionLoop(rawJsonContent)
          : { loopDetected: false, trimmedText: rawJsonContent };
      res.json({
        ok: true,
        content: cleanedJsonResult.trimmedText,
        model: json.model ?? activeModel,
        requestedModel: model,
        ...((providerId !== requestedProviderId || activeModel !== model) ? { fallback: { requestedModel: model, usedModel: json.model ?? activeModel, reason: fallbackReason } } : {}),
        ...(liveQuotaResult?.alertTriggered && liveQuotaResult.alertMessage
          ? {
              quotaWarning: {
                providerId: liveQuotaResult.providerId,
                severity: liveQuotaResult.alertSeverity,
                message: liveQuotaResult.alertMessage,
              },
            }
          : {}),
        promptTokens: promptTok,
        completionTokens: completionTok,
        totalTokens: totalTok,
      });
      finishAgentEvent(providerChatEventId, {
        status: 'completed',
        level: 'info',
        summary: `Ответ модели ${json.model ?? activeModel} получен (${durationMs} мс)`,
        durationMs,
        details: { providerId, model: json.model ?? activeModel, stream: false, promptTokens: promptTok, completionTokens: completionTok },
        trace: {
          providerId,
          modelId: json.model ?? activeModel,
          promptTokens: promptTok,
          completionTokens: completionTok,
          totalTokens: totalTok,
          tokensPerSecond: speed,
          stepKind: 'completed',
          outputSummary: `Ответ получен за ${durationMs} мс; токенов: ${totalTok ?? completionTok ?? 'неизвестно'}`,
        },
      });
      emitChatTrace(
        'execution_completed',
        `Provider chat completed (${json.model ?? activeModel}, duration=${durationMs}ms)`,
        'ok',
        null,
        [`provider:${providerId}`, `model:${json.model ?? activeModel}`],
      );
      refreshOllamaKeepAlive();
    } catch (err) {
      clearRequestTimeout();
      const abortReason = requestSignal.reason instanceof Error ? requestSignal.reason : null;
      const timedOut = Boolean(requestSignal.aborted && abortReason && abortReason.message === timeoutMessage);
      const shouldDiagnose = !requestSignal.aborted || timedOut;
      const durationMs = Math.max(0, Date.now() - requestStartedAt);
      const diagnostic = shouldDiagnose ? createDiagnosticError(timedOut && abortReason ? abortReason : err, {
        category: timedOut ? 'TIMEOUT' : undefined,
        component: 'Model Provider',
        agentName: chatAgentName,
        model: activeModelForTrace,
        provider: providerId,
        operationId: String(res.locals.operationId ?? '') || null,
        parentOperationId: String(res.locals.parentOperationId ?? '') || null,
        correlationId: String(res.locals.correlationId ?? '') || null,
        executionStage: stream ? 'provider-stream' : 'provider-request',
        durationMs,
        rootCause: timedOut ? 'Провайдер не ответил в пределах systemConfig.providerRequestTimeoutMs.' : undefined,
        configuredLimits: { providerRequestTimeoutMs: systemConfig.providerRequestTimeoutMs },
        actualValues: { durationMs },
        expectedValues: timedOut ? { timeoutMs: systemConfig.providerRequestTimeoutMs } : {},
      }) : null;
      const errorMessage = diagnostic?.technicalMessage ?? (abortReason?.message || (err instanceof Error ? err.message : 'Ошибка потокового ответа.'));
      finishAgentEvent(providerChatEventId, {
        status: requestSignal.aborted && !timedOut ? 'cancelled' : 'failed',
        level: requestSignal.aborted && !timedOut ? 'warning' : 'error',
        summary: diagnostic ? diagnostic.userMessage : errorMessage.slice(0, 240),
        durationMs,
        ...(diagnostic ? { diagnostic } : {}),
        details: { ...(diagnostic ? { errorId: diagnostic.errorId } : {}), providerId, model: activeModelForTrace, durationMs, role: chatAgentName },
        trace: {
          providerId,
          modelId: activeModelForTrace,
          stepKind: 'error',
          outputSummary: errorMessage.slice(0, 200),
        },
      });
      const failedPromptEstimate = estimateChatMessagesTokens(
        messages.map((m: unknown) => {
          const item = m && typeof m === 'object' ? (m as { role?: string; content?: string }) : {};
          return { role: typeof item.role === 'string' ? item.role : 'user', content: typeof item.content === 'string' ? item.content : '' };
        }),
      );
      recordModelRequest({
        success: false,
        latencyMs: durationMs,
        fallback: providerId !== requestedProviderId || activeModelForTrace !== model,
        error: errorMessage,
      });
      recordTokenUsage({
        source: 'provider-chat',
        unit: 'model-request',
        operationId: providerChatOpId,
        parentOperationId: providerHttpOpId,
        correlationId: providerCorrelationId,
        sessionId: providerSessionId,
        messageId: providerMessageId,
        providerId,
        model: activeModelForTrace,
        promptTokens: null,
        completionTokens: null,
        totalTokens: null,
        estimatedPromptTokens: failedPromptEstimate,
        contextLimit: effectiveContextLimit,
        usagePct: effectiveContextLimit > 0 ? Math.min(999, Math.round((failedPromptEstimate / effectiveContextLimit) * 100)) : null,
        tokensPerSecond: null,
        durationMs,
        status: requestSignal.aborted && !timedOut ? 'cancelled' : 'error',
        error: errorMessage.slice(0, 300),
      });
      if (res.headersSent) {
        await recordLlamaHistory({
          status: requestSignal.aborted ? 'cancelled' : 'error', usedModel: activeModelForTrace, ttftMs: null,
          promptTokens: null, completionTokens: null,
          error: errorMessage,
        });
        emitChatTrace(
          requestSignal.aborted ? 'execution_cancelled' : 'execution_failed',
          `Provider chat stream interrupted (${activeModelForTrace}): ${errorMessage}`,
          requestSignal.aborted ? 'cancelled' : 'failed',
          requestSignal.aborted ? 'cancellation' : 'stream_error',
          [`provider:${providerId}`, `model:${activeModelForTrace}`],
        );
        if (!res.destroyed && !res.writableEnded) res.end();
        return;
      }
      if (res.destroyed || res.writableEnded) return;
      await recordLlamaHistory({
        status: requestSignal.aborted ? 'cancelled' : 'error', usedModel: activeModelForTrace, ttftMs: null,
        promptTokens: null, completionTokens: null, error: errorMessage,
      });
      emitChatTrace(
        requestSignal.aborted ? 'execution_cancelled' : 'execution_failed',
        `Provider chat error (${model}): ${errorMessage}`,
        requestSignal.aborted ? 'cancelled' : 'failed',
        requestSignal.aborted ? 'cancellation' : 'network_error',
        [`provider:${providerId}`, `model:${model}`],
      );
      res.status(timedOut ? 504 : 502).json({
        ok: false,
        localOffline: true,
        error: errorMessage,
        ...(diagnostic ? { diagnostic } : {}),
      });
    }
  });

  app.get('/api/gateway/keys', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, keys: listGatewayApiKeys() });
  });

  app.post('/api/gateway/keys', (req, res) => {
    const keyName = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : 'External Client';
    if (!requireSideEffectApproval(req, res, 'gateway.verify', `gateway-key:create:${keyName}`)) return;
    const rawScopes = Array.isArray(req.body?.scopes) ? req.body.scopes : undefined;
    const scopes = rawScopes
      ? rawScopes.filter((s: unknown): s is GatewayKeyScope => s === 'models:read' || s === 'chat:completions')
      : undefined;
    const allowedModels = Array.isArray(req.body?.allowedModels)
      ? req.body.allowedModels.filter((m: unknown): m is string => typeof m === 'string')
      : undefined;
    const created = createGatewayApiKey({ name: keyName, scopes, allowedModels });
    res.status(201).json({ ok: true, key: created.key, apiKey: created.apiKey });
  });

  app.post('/api/gateway/keys/:keyId/revoke', (req, res) => {
    const keyId = String(req.params.keyId ?? '').trim();
    if (!requireSideEffectApproval(req, res, 'gateway.verify', `gateway-key:revoke:${keyId || 'unknown'}`)) return;
    const revoked = revokeGatewayApiKey(keyId);
    if (!revoked) {
      res.status(404).json({ ok: false, error: 'API-ключ шлюза не найден.' });
      return;
    }
    res.json({ ok: true, key: revoked });
  });

  app.get('/api/gateway/audit', (req, res) => {
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), 500) : 50;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, entries: listGatewayAuditEntries(limit) });
  });

  app.get('/v1/models', async (req, res) => {
    const startedMs = Date.now();
    const requestId = `gw-models-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const auth = verifyGatewayBearerToken(req.header('Authorization'), 'models:read');
    if (!auth.ok) {
      appendGatewayAuditEntry({
        requestId,
        timestamp: new Date().toISOString(),
        keyId: null,
        keyPrefix: null,
        endpoint: '/v1/models',
        method: 'GET',
        requestedModel: null,
        resolvedProviderId: null,
        resolvedModel: null,
        stream: false,
        statusCode: auth.statusCode,
        durationMs: Math.max(0, Date.now() - startedMs),
        promptTokens: null,
        completionTokens: null,
        error: auth.error,
      });
      res.status(auth.statusCode).json({
        error: { message: auth.error, type: 'authentication_error', code: auth.statusCode === 401 ? 'invalid_api_key' : 'insufficient_scope' },
      });
      return;
    }

    const overview = await getModelRouterOverview();
    const createdTs = Math.floor(Date.now() / 1000);
    const seen = new Set<string>();
    const modelsData: Array<{ id: string; object: 'model'; created: number; owned_by: string; permission: []; root: string }> = [];
    for (const item of overview.availableModels) {
      if (!item.ready) continue;
      if (!isModelAllowedForGatewayKey(auth.key, item.model)) continue;
      if (seen.has(item.model)) continue;
      seen.add(item.model);
      modelsData.push({
        id: item.model,
        object: 'model',
        created: createdTs,
        owned_by: item.providerId,
        permission: [],
        root: item.model,
      });
    }

    const durationMs = Math.max(0, Date.now() - startedMs);
    appendGatewayAuditEntry({
      requestId,
      timestamp: new Date().toISOString(),
      keyId: auth.key.id,
      keyPrefix: auth.key.keyPrefix,
      endpoint: '/v1/models',
      method: 'GET',
      requestedModel: null,
      resolvedProviderId: null,
      resolvedModel: null,
      stream: false,
      statusCode: 200,
      durationMs,
      promptTokens: null,
      completionTokens: null,
    });
    try {
      recordDecisionTraceEvent({
        execution_attempt_id: requestId,
        snapshot_id: null,
        event_type: 'tool_operation',
        actor: { type: 'tool', id: 'gateway.openai.models' },
        phase_id: null,
        decision: `OpenAI Gateway /v1/models returned ${modelsData.length} model(s) for key ${auth.key.id}`,
        input_refs: [`args_hash:${computeCanonicalHash({ endpoint: '/v1/models', keyId: auth.key.id })}`],
        status: 'ok',
        contract_versions: { decision_trace: '1.0.0' },
        tool_operation: {
          tool_id: 'gateway.openai.models',
          operation_id: 'gateway.v1.models',
          version: '1.0.0',
          args_hash: computeCanonicalHash({ endpoint: '/v1/models', keyId: auth.key.id }),
          declared_effects: ['external.gateway:read_models'],
          observed_effects: ['external.gateway:read_models'],
          duration_ms: durationMs,
          exit_status: 200,
        },
      }, { rootDir });
    } catch {
      // Non-fatal trace recording fallback
    }

    res.json({ object: 'list', data: modelsData });
  });

  app.post('/v1/chat/completions', async (req, res) => {
    const startedMs = Date.now();
    const requestId = `gw-chatcmpl-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const stream = req.body?.stream === true;
    const requestedModel = typeof req.body?.model === 'string' ? req.body.model.trim() : '';

    const auth = verifyGatewayBearerToken(req.header('Authorization'), 'chat:completions');
    if (!auth.ok) {
      appendGatewayAuditEntry({
        requestId,
        timestamp: new Date().toISOString(),
        keyId: null,
        keyPrefix: null,
        endpoint: '/v1/chat/completions',
        method: 'POST',
        requestedModel: requestedModel || null,
        resolvedProviderId: null,
        resolvedModel: null,
        stream,
        statusCode: auth.statusCode,
        durationMs: Math.max(0, Date.now() - startedMs),
        promptTokens: null,
        completionTokens: null,
        error: auth.error,
      });
      res.status(auth.statusCode).json({
        error: { message: auth.error, type: 'authentication_error', code: auth.statusCode === 401 ? 'invalid_api_key' : 'insufficient_scope' },
      });
      return;
    }

    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    if (messages.length === 0) {
      appendGatewayAuditEntry({
        requestId,
        timestamp: new Date().toISOString(),
        keyId: auth.key.id,
        keyPrefix: auth.key.keyPrefix,
        endpoint: '/v1/chat/completions',
        method: 'POST',
        requestedModel: requestedModel || null,
        resolvedProviderId: null,
        resolvedModel: null,
        stream,
        statusCode: 400,
        durationMs: Math.max(0, Date.now() - startedMs),
        promptTokens: null,
        completionTokens: null,
        error: 'messages must be a non-empty array.',
      });
      res.status(400).json({
        error: { message: 'messages must be a non-empty array.', type: 'invalid_request_error', code: 'invalid_messages' },
      });
      return;
    }

    if (requestedModel && !isModelAllowedForGatewayKey(auth.key, requestedModel)) {
      const msg = `Model "${requestedModel}" is not allowed for this API gateway key.`;
      appendGatewayAuditEntry({
        requestId,
        timestamp: new Date().toISOString(),
        keyId: auth.key.id,
        keyPrefix: auth.key.keyPrefix,
        endpoint: '/v1/chat/completions',
        method: 'POST',
        requestedModel,
        resolvedProviderId: null,
        resolvedModel: null,
        stream,
        statusCode: 403,
        durationMs: Math.max(0, Date.now() - startedMs),
        promptTokens: null,
        completionTokens: null,
        error: msg,
      });
      res.status(403).json({
        error: { message: msg, type: 'permission_error', code: 'model_not_allowed' },
      });
      return;
    }

    const allowedTaskTypes = new Set<ModelRouterTaskType>(['analysis', 'coding', 'verification', 'chat', 'general']);
    const taskType: ModelRouterTaskType =
      typeof req.body?.task_type === 'string' && allowedTaskTypes.has(req.body.task_type as ModelRouterTaskType)
        ? (req.body.task_type as ModelRouterTaskType)
        : 'chat';

    const routeRes = await resolveModelRouteWithSecrets({
      taskType,
      roleId: typeof req.body?.role_id === 'string' ? req.body.role_id : undefined,
      preferredModel: requestedModel || undefined,
      preferredProviderId: typeof req.body?.provider_id === 'string' ? req.body.provider_id : undefined,
      allowFallback: true,
    });

    const routeCandidates = [
      ...(routeRes.selected ? [routeRes.selected] : []),
      ...routeRes.fallbacks,
    ].filter((c) => isModelAllowedForGatewayKey(auth.key, c.model));
    const gatewayEffectiveConfig = {
      taskType,
      temperature: typeof req.body?.temperature === 'number' ? req.body.temperature : null,
      maxTokens: typeof req.body?.max_tokens === 'number' ? req.body.max_tokens : null,
      topP: typeof req.body?.top_p === 'number' ? req.body.top_p : null,
      fallbackEnabled: routeCandidates.length > 1,
      fallbackAttempts: Math.max(0, routeCandidates.length - 1),
    };

    if (routeCandidates.length === 0) {
      const msg = 'No eligible model provider is available for this gateway request.';
      appendGatewayAuditEntry({
        requestId,
        timestamp: new Date().toISOString(),
        keyId: auth.key.id,
        keyPrefix: auth.key.keyPrefix,
        endpoint: '/v1/chat/completions',
        method: 'POST',
        requestedModel: requestedModel || null,
        resolvedProviderId: null,
        resolvedModel: null,
        effectiveConfig: gatewayEffectiveConfig,
        stream,
        statusCode: 503,
        durationMs: Math.max(0, Date.now() - startedMs),
        promptTokens: null,
        completionTokens: null,
        error: msg,
      });
      res.status(503).json({
        error: { message: msg, type: 'service_unavailable', code: 'no_eligible_provider' },
      });
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort(new Error('Gateway client disconnected'));
      }
    });

    try {
      recordDecisionTraceEvent({
        execution_attempt_id: requestId,
        snapshot_id: null,
        event_type: 'intent_resolution',
        actor: { type: 'general_agent', id: 'gateway.openai.chat' },
        phase_id: null,
        decision: `Gateway chat request via key ${auth.key.id} (task=${taskType}, stream=${String(stream)})`,
        alternatives: routeCandidates.map((c, idx) => ({
          id: `${c.providerId}:${c.model}`,
          selected: idx === 0,
          score: c.score,
          reason: c.reasons.join('; ') || 'Eligible route candidate',
        })),
        status: 'ok',
        contract_versions: { decision_trace: '1.0.0' },
      }, { rootDir });
    } catch {
      // Non-fatal trace recording fallback
    }

    const upstreamPayload: Record<string, unknown> = {
      messages,
      stream,
      ...(typeof req.body?.temperature === 'number' ? { temperature: req.body.temperature } : {}),
      ...(typeof req.body?.max_tokens === 'number' ? { max_tokens: req.body.max_tokens } : {}),
      ...(typeof req.body?.top_p === 'number' ? { top_p: req.body.top_p } : {}),
      ...(req.body?.stop !== undefined ? { stop: req.body.stop } : {}),
    };

    let lastStatus = 502;
    let lastError = 'Upstream model provider error.';

    for (let idx = 0; idx < routeCandidates.length; idx += 1) {
      const candidate = routeCandidates[idx];
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: stream ? 'text/event-stream' : 'application/json',
      };
      if (candidate.apiKey) {
        headers.Authorization = `Bearer ${candidate.apiKey}`;
      }

      try {
        const upstreamResp = await fetch(`${candidate.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...upstreamPayload, model: candidate.model }),
          signal: controller.signal,
        });

        if (!upstreamResp.ok) {
          lastStatus = upstreamResp.status;
          lastError = await upstreamResp.text().catch(() => `HTTP ${upstreamResp.status}`);
          void captureProviderResponseQuota({
            providerId: candidate.providerId,
            model: candidate.model,
            headers: upstreamResp.headers,
            status: upstreamResp.status,
            errorText: lastError,
          });
          if ((upstreamResp.status === 429 || upstreamResp.status >= 500) && idx < routeCandidates.length - 1) {
            continue;
          }
          const durationMs = Math.max(0, Date.now() - startedMs);
          recordModelRequest({ success: false, latencyMs: durationMs, fallback: idx > 0, error: lastError });
          appendGatewayAuditEntry({
            requestId,
            timestamp: new Date().toISOString(),
            keyId: auth.key.id,
            keyPrefix: auth.key.keyPrefix,
            endpoint: '/v1/chat/completions',
            method: 'POST',
            requestedModel: requestedModel || null,
            resolvedProviderId: candidate.providerId,
            resolvedModel: candidate.model,
            effectiveConfig: gatewayEffectiveConfig,
            stream,
            statusCode: upstreamResp.status,
            durationMs,
            promptTokens: null,
            completionTokens: null,
            error: lastError,
          });
          try {
            recordDecisionTraceEvent({
              execution_attempt_id: requestId,
              snapshot_id: null,
              event_type: 'execution_failed',
              actor: { type: 'general_agent', id: candidate.providerId },
              phase_id: null,
              decision: scrubTraceString(`Gateway upstream HTTP ${upstreamResp.status}: ${lastError.slice(0, 200)}`),
              status: 'failed',
              failure_code: 'provider_error',
              contract_versions: { decision_trace: '1.0.0' },
            }, { rootDir });
          } catch {
            // Non-fatal trace recording fallback
          }
          res.status(upstreamResp.status).json({
            error: { message: scrubTraceString(lastError).slice(0, 400), type: 'upstream_error', code: 'provider_error' },
          });
          return;
        }

        void captureProviderResponseQuota({
          providerId: candidate.providerId,
          model: candidate.model,
          headers: upstreamResp.headers,
          status: upstreamResp.status,
        });

        if (stream) {
          res.status(200).set({
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
          });
          const reader = upstreamResp.body?.getReader();
          let promptTokens: number | null = null;
          let completionTokens: number | null = null;
          if (reader) {
            const decoder = new TextDecoder('utf-8');
            let buf = '';
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (res.destroyed) {
                  controller.abort(new Error('Client disconnected'));
                  break;
                }
                buf += decoder.decode(value, { stream: true });
                const lines = buf.split(/\r?\n/);
                buf = lines.pop() ?? '';
                for (const rawLine of lines) {
                  const trimmed = rawLine.trim();
                  if (!trimmed.startsWith('data:')) continue;
                  const payload = trimmed.slice(5).trim();
                  if (!payload || payload === '[DONE]') continue;
                  try {
                    const parsed = JSON.parse(payload) as {
                      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
                    };
                    if (typeof parsed.usage?.prompt_tokens === 'number') promptTokens = parsed.usage.prompt_tokens;
                    if (typeof parsed.usage?.completion_tokens === 'number') completionTokens = parsed.usage.completion_tokens;
                  } catch {
                    // Ignore partial or non-JSON SSE data chunks
                  }
                }
                res.write(Buffer.from(value));
              }
            } finally {
              reader.releaseLock();
            }
          }
          if (!res.writableEnded && !res.destroyed) res.end();
          const durationMs = Math.max(0, Date.now() - startedMs);
          recordModelRequest({ success: !controller.signal.aborted, latencyMs: durationMs, fallback: idx > 0, promptTokens, completionTokens });
          appendGatewayAuditEntry({
            requestId,
            timestamp: new Date().toISOString(),
            keyId: auth.key.id,
            keyPrefix: auth.key.keyPrefix,
            endpoint: '/v1/chat/completions',
            method: 'POST',
            requestedModel: requestedModel || null,
            resolvedProviderId: candidate.providerId,
            resolvedModel: candidate.model,
            effectiveConfig: gatewayEffectiveConfig,
            stream: true,
            statusCode: 200,
            durationMs,
            promptTokens,
            completionTokens,
          });
          try {
            recordDecisionTraceEvent({
              execution_attempt_id: requestId,
              snapshot_id: null,
              event_type: controller.signal.aborted ? 'execution_cancelled' : 'execution_completed',
              actor: { type: 'general_agent', id: candidate.providerId },
              phase_id: null,
              decision: `Gateway stream finished (${candidate.providerId}:${candidate.model}, fallback=${idx > 0})`,
              output_refs: [`provider:${candidate.providerId}`, `model:${candidate.model}`],
              status: controller.signal.aborted ? 'cancelled' : 'ok',
              contract_versions: { decision_trace: '1.0.0' },
            }, { rootDir });
          } catch {
            // Non-fatal trace recording fallback
          }
          return;
        }

        const json = (await upstreamResp.json()) as {
          id?: string;
          object?: string;
          created?: number;
          model?: string;
          choices?: unknown[];
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const durationMs = Math.max(0, Date.now() - startedMs);
        const promptTokens = typeof json.usage?.prompt_tokens === 'number' ? json.usage.prompt_tokens : null;
        const completionTokens = typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : null;
        const usedModel = json.model || candidate.model;
        recordModelRequest({ success: true, latencyMs: durationMs, fallback: idx > 0, promptTokens, completionTokens });
        appendGatewayAuditEntry({
          requestId,
          timestamp: new Date().toISOString(),
          keyId: auth.key.id,
          keyPrefix: auth.key.keyPrefix,
          endpoint: '/v1/chat/completions',
          method: 'POST',
          requestedModel: requestedModel || null,
          resolvedProviderId: candidate.providerId,
          resolvedModel: usedModel,
          effectiveConfig: gatewayEffectiveConfig,
          stream: false,
          statusCode: 200,
          durationMs,
          promptTokens,
          completionTokens,
        });
        try {
          recordDecisionTraceEvent({
            execution_attempt_id: requestId,
            snapshot_id: null,
            event_type: 'execution_completed',
            actor: { type: 'general_agent', id: candidate.providerId },
            phase_id: null,
            decision: `Gateway completion succeeded (${candidate.providerId}:${usedModel}, fallback=${idx > 0})`,
            output_refs: [`provider:${candidate.providerId}`, `model:${usedModel}`],
            status: 'ok',
            contract_versions: { decision_trace: '1.0.0' },
          }, { rootDir });
        } catch {
          // Non-fatal trace recording fallback
        }
        res.json({
          id: json.id || requestId,
          object: json.object || 'chat.completion',
          created: json.created || Math.floor(Date.now() / 1000),
          model: usedModel,
          choices: Array.isArray(json.choices) ? json.choices : [],
          ...(json.usage ? { usage: json.usage } : {}),
        });
        return;
      } catch (err) {
        lastStatus = 502;
        lastError = err instanceof Error ? err.message : 'Upstream connection failure';
        if (idx < routeCandidates.length - 1 && !controller.signal.aborted && !res.headersSent) {
          continue;
        }
      }
    }

    const durationMs = Math.max(0, Date.now() - startedMs);
    recordModelRequest({ success: false, latencyMs: durationMs, fallback: routeCandidates.length > 1, error: lastError });
    appendGatewayAuditEntry({
      requestId,
      timestamp: new Date().toISOString(),
      keyId: auth.key.id,
      keyPrefix: auth.key.keyPrefix,
      endpoint: '/v1/chat/completions',
      method: 'POST',
      requestedModel: requestedModel || null,
      resolvedProviderId: routeCandidates[0]?.providerId ?? null,
      resolvedModel: routeCandidates[0]?.model ?? null,
      effectiveConfig: gatewayEffectiveConfig,
      stream,
      statusCode: lastStatus,
      durationMs,
      promptTokens: null,
      completionTokens: null,
      error: lastError,
    });
    if (!res.headersSent) {
      res.status(lastStatus).json({
        error: { message: scrubTraceString(lastError).slice(0, 400), type: 'api_connection_error', code: 'upstream_unreachable' },
      });
    }
  });

  app.post('/api/gateway/telegram/verify', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'gateway.verify', 'telegram')) return;
    const token = await getIntegrationSecret('gateway', 'telegram') ?? '';
    if (!token || !token.includes(':')) {
      res.status(400).json({ ok: false, error: 'Укажите корректный Telegram Bot Token вида 123456:ABC...' });
      return;
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      const response = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/getMe`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);
      const json = (await response.json()) as {
        ok?: boolean;
        description?: string;
        result?: { id?: number; username?: string; first_name?: string };
      };

      if (!response.ok || !json.ok || !json.result) {
        res.status(400).json({
          ok: false,
          error: json.description || `Telegram API вернул HTTP ${response.status}`,
        });
        return;
      }

      res.json({
        ok: true,
        botId: json.result.id,
        username: json.result.username,
        firstName: json.result.first_name,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка соединения с api.telegram.org',
      });
    }
  });

  app.get('/api/voice/status', async (_req, res) => {
    try {
      const probe = await probeVoiceRuntime();
      res.json({ ok: true, probe });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось проверить голосовой контур',
      });
    }
  });

  app.post('/api/voice/status/preview', async (req, res) => {
    try {
      const probe = await probeVoiceRuntime(req.body?.voiceConfig);
      res.json({ ok: true, probe });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка проверки голосового контура',
      });
    }
  });

  app.post('/api/voice/status/probe', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.runtime-probe', 'configured-endpoints')) return;
    try {
      const probe = await probeVoiceRuntime(req.body?.voiceConfig, { includeVaultCredentials: true });
      res.json({ ok: true, probe });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка проверки голосового контура',
      });
    }
  });

  app.get('/api/voice/models', (_req, res) => {
    try {
      const state = listVoiceModels();
      res.json({ ok: true, ...state });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось прочитать список голосовых моделей',
      });
    }
  });

  app.post('/api/voice/models/download', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.model-download', String(req.body?.catalogId || req.body?.filename || 'voice-model-download'))) return;
    try {
      const {
        catalogId,
        kind,
        engine,
        name,
        filename,
        downloadUrl,
        companionConfigUrl,
        languages,
        license,
        sizeMb,
        expectedSha256,
        targetDir,
      } = req.body ?? {};

      if (kind !== 'stt' && kind !== 'tts') {
        res.status(400).json({ ok: false, error: 'Укажите тип модели: stt или tts.' });
        return;
      }
      if (!downloadUrl || typeof downloadUrl !== 'string') {
        res.status(400).json({ ok: false, error: 'Не указан URL для загрузки голосовой модели.' });
        return;
      }
      if (!filename || typeof filename !== 'string') {
        res.status(400).json({ ok: false, error: 'Не указано имя файла голосовой модели.' });
        return;
      }

      const model = startVoiceModelDownload({
        catalogId: typeof catalogId === 'string' ? catalogId : undefined,
        kind,
        engine:
          engine === 'whisper-cpp' || engine === 'piper' || engine === 'kokoro-http' || engine === 'openai-compatible'
            ? engine
            : kind === 'stt'
              ? 'whisper-cpp'
              : 'piper',
        name: typeof name === 'string' && name.trim() ? name : filename,
        filename,
        downloadUrl,
        companionConfigUrl: typeof companionConfigUrl === 'string' ? companionConfigUrl : undefined,
        languages: Array.isArray(languages) ? languages.filter((item): item is string => typeof item === 'string') : undefined,
        license: typeof license === 'string' ? license : 'open-weights',
        sizeMb: typeof sizeMb === 'number' ? sizeMb : undefined,
        expectedSha256: typeof expectedSha256 === 'string' ? expectedSha256 : null,
        targetDir: typeof targetDir === 'string' ? targetDir : undefined,
      });

      res.status(202).json({ ok: true, model });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось запустить загрузку голосовой модели',
      });
    }
  });

  app.post('/api/voice/models/download/:id/pause', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.model-manage', req.params.id)) return;
    const model = pauseVoiceModelDownload(req.params.id);
    if (!model) {
      res.status(404).json({ ok: false, error: 'Загрузка голосовой модели не найдена' });
      return;
    }
    res.json({ ok: true, model });
  });

  app.post('/api/voice/models/download/:id/resume', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.model-manage', req.params.id)) return;
    const model = resumeVoiceModelDownload(req.params.id);
    if (!model) {
      res.status(404).json({ ok: false, error: 'Голосовая модель не найдена' });
      return;
    }
    res.json({ ok: true, model });
  });

  app.post('/api/voice/models/:id/verify', async (req, res) => {
    try {
      const model = await verifyVoiceModelIntegrity(req.params.id);
      if (!model) {
        res.status(404).json({ ok: false, error: 'Голосовая модель не найдена' });
        return;
      }
      res.json({ ok: true, model });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка проверки целостности голосовой модели',
      });
    }
  });

  app.post('/api/voice/models/import', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.model-manage', String(req.body?.filePath || 'voice-model-import'))) return;
    try {
      const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath : '';
      const kind = req.body?.kind === 'stt' || req.body?.kind === 'tts' ? req.body.kind : 'tts';
      const engine =
        req.body?.engine === 'whisper-cpp' ||
        req.body?.engine === 'piper' ||
        req.body?.engine === 'kokoro-http' ||
        req.body?.engine === 'openai-compatible'
          ? req.body.engine
          : kind === 'stt'
            ? 'whisper-cpp'
            : 'piper';
      const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
      const languages = Array.isArray(req.body?.languages)
        ? req.body.languages.filter((item: unknown): item is string => typeof item === 'string')
        : undefined;

      const model = await importLocalVoiceModelFile({
        filePath,
        kind,
        engine,
        name,
        languages,
      });
      res.json({ ok: true, model });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка подключения локальной голосовой модели',
      });
    }
  });

  app.delete('/api/voice/models/:id', (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.model-manage', req.params.id)) return;
    const result = deleteVoiceModel(req.params.id);
    if (!result.deleted) {
      res.status(404).json({ ok: false, error: 'Голосовая модель не найдена' });
      return;
    }
    res.json({ ok: true, ...result });
  });

  app.delete('/api/voice/secrets/:kind', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.model-manage', `voice-secret-${req.params.kind}`)) return;
    if (req.params.kind !== 'stt' && req.params.kind !== 'tts') {
      res.status(400).json({ ok: false, error: 'Неизвестный тип голосового ключа' });
      return;
    }
    await clearVoiceRuntimeSecret(req.params.kind);
    res.json({ ok: true });
  });

  app.post(
    '/api/voice/stt',
    express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '20mb' }),
    async (req, res) => {
      if (!requireSideEffectApproval(req, res, 'voice.audio', 'stt-transcribe')) return;
      try {
        let audioBuffer: Buffer;
        let mimeType = req.header('Content-Type') || 'audio/wav';
        let language = typeof req.query.language === 'string' ? req.query.language : undefined;

        if (Buffer.isBuffer(req.body)) {
          audioBuffer = req.body;
        } else if (typeof req.body?.audioBase64 === 'string') {
          audioBuffer = Buffer.from(req.body.audioBase64, 'base64');
          if (typeof req.body?.mimeType === 'string') mimeType = req.body.mimeType;
          if (typeof req.body?.language === 'string') language = req.body.language;
        } else {
          res.status(400).json({ ok: false, error: 'Передайте аудиоданные для распознавания речи.' });
          return;
        }

        const result = await transcribeAudioBuffer({ audioBuffer, mimeType, language });
        res.json({ ok: true, ...result });
      } catch (err) {
        res.status(409).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Ошибка распознавания речи',
        });
      }
    },
  );

  app.post('/api/voice/tts', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'voice.audio', 'tts-synthesize')) return;
    try {
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const voiceId = typeof req.body?.voiceId === 'string' ? req.body.voiceId : undefined;
      const speed = typeof req.body?.speed === 'number' ? req.body.speed : undefined;
      const stylePrompt = typeof req.body?.stylePrompt === 'string' ? req.body.stylePrompt : undefined;

      const result = await synthesizeSpeechAudio({ text, voiceId, speed, stylePrompt });
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('X-OneCore-Voice-Adapter', result.adapter);
      res.setHeader('Cache-Control', 'no-store');
      res.send(result.audioBuffer);
    } catch (err) {
      res.status(409).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Ошибка синтеза речи',
      });
    }
  });

  app.get('/api/voice/runtime/checks', async (_req, res) => {
    try {
      const voiceCfg = readVoiceSettingsSnapshot();
      const [install, server] = await Promise.all([
        getVoiceInstallationStatus(voiceCfg.sttBinaryPath, voiceCfg.ttsBinaryPath),
        getVoiceServerStatus(),
      ]);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, install, server });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось проверить голосовые движки',
      });
    }
  });

  app.post('/api/voice/runtime/install', async (req, res) => {
    const engine = req.body?.engine === 'whisper' ? 'whisper' : req.body?.engine === 'piper' ? 'piper' : null;
    if (!engine) {
      res.status(400).json({ ok: false, error: 'Укажите движок: piper или whisper.' });
      return;
    }
    if (!requireSideEffectApproval(req, res, 'voice.server-manage', `voice-install-${engine}`)) return;
    try {
      const result = await installVoiceEngineRuntime(engine);
      const [probe, server] = await Promise.all([
        probeVoiceRuntime(),
        getVoiceServerStatus(),
      ]);
      const voiceCfg = readVoiceSettingsSnapshot();
      const install = await getVoiceInstallationStatus(voiceCfg.sttBinaryPath, voiceCfg.ttsBinaryPath);
      res.json({ ok: true, result, install, probe, server });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : `Не удалось установить голосовой движок ${engine}`,
      });
    }
  });

  app.get('/api/voice/server/status', async (_req, res) => {
    try {
      const server = await getVoiceServerStatus();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, server });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось получить статус голосового сервера',
      });
    }
  });

  app.post('/api/voice/server/start', async (req, res) => {
    try {
      const port = typeof req.body?.port === 'number' ? req.body.port : undefined;
      const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : undefined;
      const server = await startVoiceServer({ port, projectId });
      const probe = await probeVoiceRuntime();
      res.json({ ok: true, server, probe });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось запустить голосовой сервер',
      });
    }
  });

  app.post('/api/voice/server/stop', async (_req, res) => {
    try {
      const server = await stopVoiceServer();
      const probe = await probeVoiceRuntime();
      res.json({ ok: true, server, probe });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось остановить голосовой сервер',
      });
    }
  });

  app.post('/api/voice/project/connect', async (req, res) => {
    try {
      const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : undefined;
      const startServer = req.body?.startServer !== false;
      const enableVoiceMode = req.body?.enableVoiceMode !== false;
      const port = typeof req.body?.port === 'number' ? req.body.port : undefined;
      const result = await connectVoiceToProject({ projectId, startServer, enableVoiceMode, port });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось подключить голосовой контур к проекту',
      });
    }
  });

  const buildOccStatePayload = async () => {
    const manifest = readCurrentSettingsSnapshot();
    const settings = manifest?.settings ?? null;
    const config = readOccConfig();
    const files = scanOccWorkspace(rootDir);
    const fsWritePerm = settings?.permissions?.find((rule) => rule.id === 'perm-fs-write');
    const fsWriteDenied = fsWritePerm?.policy === 'deny';
    const authorityMode = resolveVerifiedAuthorityMode(settings?.generalAgentConfig?.authorityMode, settings);
    const profiVerified = isVerifiedProfiSettings(settings);
    const recommendations = runOccDiagnostics({
      rootDir,
      files,
      config,
      fsWriteDeniedInGlobalPermissions: fsWriteDenied,
      authorityMode,
    });
    const effectiveContracts = getEffectiveRoleContracts();
    const effectiveRoles = Object.values(effectiveContracts).map((contract) => ({
      roleKey: contract.roleKey,
      knowledgeDocId: contract.knowledgeDocId,
      uiRoleId: contract.uiRoleId,
      title: contract.title,
      readOnly: contract.readOnly,
      modelTier: contract.modelTier,
      allowedCapabilities: contract.allowedCapabilities,
      overridden: Boolean(config.roleOverrides[contract.roleKey]),
    }));

    const docs = files.filter((f) => f.category === 'doc');
    return {
      generatedAt: new Date().toISOString(),
      rootDir,
      config,
      effectiveRoles,
      authorityMode,
      profiVerified,
      pendingConfirmationsCount: getPendingCriticalConfirmationsCount(config.orchestrationLimits.godModeConfirmTtlMs),
      files,
      stats: {
        totalFiles: files.length,
        docsCount: docs.length,
        draftDocsCount: docs.filter((d) => d.frontmatter?.status?.toLowerCase() === 'draft').length,
        approvedDocsCount: docs.filter((d) => d.frontmatter?.status?.toLowerCase() === 'approved').length,
        orphanDocsCount: docs.filter((d) => d.isOrphan).length,
        brokenLinksCount: files.reduce((acc, item) => acc + item.brokenRefs.length, 0),
        schemasCount: files.filter((f) => f.category === 'schema').length,
        backendFilesCount: files.filter((f) => f.category === 'backend').length,
        frontendFilesCount: files.filter((f) => f.category === 'frontend').length,
      },
      recommendations,
      history: readOccHistory(120),
    };
  };

  app.get('/api/occ/state', async (_req, res) => {
    try {
      const state = await buildOccStatePayload();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, state });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось загрузить состояние One Core Construct',
      });
    }
  });

  app.get('/api/occ/file', (req, res) => {
    try {
      const requestedPath = typeof req.query.path === 'string' ? req.query.path : '';
      const file = readOccWorkspaceFile(rootDir, requestedPath);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, file });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось прочитать файл репозитория',
      });
    }
  });

  app.put('/api/occ/file', async (req, res) => {
    const requestedPath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
    const resourceKey = requestedPath || 'occ-file';
    if (!requireSideEffectApproval(req, res, 'occ.file.write', resourceKey)) return;
    try {
      const content = req.body?.content;
      if (typeof content !== 'string') {
        res.status(400).json({ ok: false, error: 'Поле content должно быть строкой.' });
        return;
      }
      const summary = typeof req.body?.summary === 'string' && req.body.summary.trim()
        ? req.body.summary.trim().slice(0, 200)
        : `Редактирование ${requestedPath} через One Core Construct`;
      const impact = analyzeOccFileImpact(rootDir, requestedPath);
      const writeRes = writeOccWorkspaceFile(rootDir, requestedPath, content);
      const historyEntry = appendOccHistory({
        kind: 'file',
        title: impact.isCriticalCoreFile ? `Критическая правка файла: ${writeRes.path}` : `Правка файла: ${writeRes.path}`,
        target: writeRes.path,
        summary,
        fileBackup: {
          path: writeRes.path,
          existedBefore: writeRes.existedBefore,
          previousContent: writeRes.previousContent,
          afterContent: content,
        },
      });
      recordAgentEvent({
        category: 'system',
        level: impact.isCriticalCoreFile ? 'warning' : 'info',
        status: 'completed',
        title: `OCC · Сохранение файла ${writeRes.path}`,
        summary,
        source: 'one-core-construct',
        details: { path: writeRes.path, riskLevel: impact.riskLevel, historyId: historyEntry.id },
      });
      const state = await buildOccStatePayload();
      res.json({ ok: true, file: writeRes, impact, historyEntry, state });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось сохранить файл через One Core Construct',
      });
    }
  });

  app.put('/api/occ/config', async (req, res) => {
    if (!requireSideEffectApproval(req, res, 'occ.config.write', 'occ-config')) return;
    try {
      const incoming = req.body?.config ?? req.body;
      const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim().slice(0, 200) : undefined;
      const saved = saveOccConfig(incoming, { kind: 'config', summary });
      recordAgentEvent({
        category: 'system',
        level: 'info',
        status: 'completed',
        title: 'OCC · Конфигурация ядра обновлена',
        summary: saved.historyEntry.summary,
        source: 'one-core-construct',
        details: { historyId: saved.historyEntry.id },
      });
      const state = await buildOccStatePayload();
      res.json({ ok: true, config: saved.config, historyEntry: saved.historyEntry, state });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось сохранить конфигурацию One Core Construct',
      });
    }
  });

  app.post('/api/occ/recommendations/:id/apply', async (req, res) => {
    const recId = String(req.params.id || '').trim();
    if (!requireSideEffectApproval(req, res, 'occ.config.write', `occ-rec:${recId || 'unknown'}`)) return;
    try {
      const manifest = readCurrentSettingsSnapshot();
      const settings = manifest?.settings ?? null;
      const fsWriteDenied = settings?.permissions?.find((rule) => rule.id === 'perm-fs-write')?.policy === 'deny';
      const files = scanOccWorkspace(rootDir);
      const applied = applyOccRecommendation(recId, {
        rootDir,
        files,
        config: readOccConfig(),
        fsWriteDeniedInGlobalPermissions: fsWriteDenied,
      });
      recordAgentEvent({
        category: 'system',
        level: 'info',
        status: 'completed',
        title: `OCC · Применена рекомендация ${recId}`,
        summary: applied.historyEntry.summary,
        source: 'one-core-construct',
        details: { recommendationId: recId, historyId: applied.historyEntry.id },
      });
      const state = await buildOccStatePayload();
      res.json({ ok: true, applied, state });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось применить рекомендацию One Core Construct',
      });
    }
  });

  app.post('/api/occ/history/:id/rollback', async (req, res) => {
    const entryId = String(req.params.id || '').trim();
    if (!requireSideEffectApproval(req, res, 'occ.history.rollback', `occ-rollback:${entryId || 'unknown'}`)) return;
    try {
      const rolled = rollbackOccHistoryEntry(entryId, rootDir, restoreOccWorkspaceFile);
      recordAgentEvent({
        category: 'system',
        level: 'warning',
        status: 'completed',
        title: `OCC · Откат изменения ${entryId}`,
        summary: `Восстановлено состояние ${rolled.restoredTarget}`,
        source: 'one-core-construct',
        details: { historyId: entryId, target: rolled.restoredTarget },
      });
      const state = await buildOccStatePayload();
      res.json({ ok: true, rollback: rolled, state });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось выполнить откат изменения One Core Construct',
      });
    }
  });

  app.get('/api/agent-scripts', async (_req, res) => {
    try {
      const state = readAgentScriptsState();
      const availableAgents = await listAvailableScriptAgents();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, state, availableAgents });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось загрузить систему скриптов агентов',
      });
    }
  });

  app.post('/api/agent-scripts', async (req, res) => {
    try {
      const created = createAgentScript(req.body ?? {});
      const state = readAgentScriptsState();
      const availableAgents = await listAvailableScriptAgents();
      res.status(201).json({ ok: true, script: created, state, availableAgents });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось создать скрипт агента',
      });
    }
  });

  app.put('/api/agent-scripts/settings', async (req, res) => {
    try {
      const state = updateAgentScriptsSettings(req.body ?? {});
      const availableAgents = await listAvailableScriptAgents();
      res.json({ ok: true, state, availableAgents });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось сохранить настройки скриптов агентов',
      });
    }
  });

  app.patch('/api/agent-scripts/:id', async (req, res) => {
    try {
      const updated = updateAgentScript(String(req.params.id || '').trim(), req.body ?? {});
      const state = readAgentScriptsState();
      const availableAgents = await listAvailableScriptAgents();
      res.json({ ok: true, script: updated, state, availableAgents });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось обновить скрипт агента';
      res.status(msg.includes('не найден') ? 404 : 400).json({ ok: false, error: msg });
    }
  });

  app.delete('/api/agent-scripts/:id', async (req, res) => {
    try {
      deleteAgentScript(String(req.params.id || '').trim());
      const state = readAgentScriptsState();
      const availableAgents = await listAvailableScriptAgents();
      res.json({ ok: true, state, availableAgents });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось удалить скрипт агента';
      res.status(msg.includes('не найден') ? 404 : 400).json({ ok: false, error: msg });
    }
  });

  app.post('/api/agent-scripts/:id/run', async (req, res) => {
    try {
      const scriptId = String(req.params.id || '').trim();
      const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : undefined;
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : undefined;
      const result = executeAgentScript({ scriptId, projectId, query });
      const state = readAgentScriptsState();
      res.json({ ok: result.ok, result, state });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось выполнить скрипт агента';
      res.status(msg.includes('не найден') ? 404 : 400).json({ ok: false, error: msg });
    }
  });

  app.get('/api/error-registry', async (_req, res) => {
    try {
      const overview = await getErrorRegistryOverview();
      res.json(overview);
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось загрузить реестр ошибок',
      });
    }
  });

  app.post('/api/error-registry/report', (req, res) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      if (!message) {
        res.status(400).json({ ok: false, error: 'Не указано сообщение об ошибке.' });
        return;
      }
      const diagnostic = reportClientChatError({
        message: message.slice(0, 2000),
        title: typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 160) : undefined,
        projectId: typeof req.body?.projectId === 'string' ? req.body.projectId.trim().slice(0, 120) : undefined,
        agentName: typeof req.body?.agentName === 'string' ? req.body.agentName.trim().slice(0, 160) : undefined,
        model: typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 160) : undefined,
        provider: typeof req.body?.provider === 'string' ? req.body.provider.trim().slice(0, 160) : undefined,
        operationId: typeof req.body?.operationId === 'string' ? req.body.operationId.trim().slice(0, 160) : undefined,
        sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim().slice(0, 160) : undefined,
        messageId: typeof req.body?.messageId === 'string' ? req.body.messageId.trim().slice(0, 160) : undefined,
        executionStage: typeof req.body?.executionStage === 'string' ? req.body.executionStage.trim().slice(0, 120) : undefined,
      });
      res.status(201).json({ ok: true, diagnostic });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось зафиксировать ошибку в реестре',
      });
    }
  });

  app.post('/api/error-registry/tasks', async (req, res) => {
    try {
      const errorId = typeof req.body?.errorId === 'string' ? req.body.errorId.trim() : '';
      if (!errorId) {
        res.status(400).json({ ok: false, error: 'Не указан errorId.' });
        return;
      }
      const recommendationIndices = Array.isArray(req.body?.recommendationIndices)
        ? req.body.recommendationIndices.filter((item: unknown): item is number => typeof item === 'number' && Number.isInteger(item))
        : undefined;
      const recommendationText = typeof req.body?.recommendationText === 'string' ? req.body.recommendationText.trim() : undefined;
      const subagentId = typeof req.body?.subagentId === 'string' ? req.body.subagentId.trim() : undefined;
      const generateInitialPlan = req.body?.generateInitialPlan !== false;

      const result = await createRemediationTasksForError({
        errorId,
        recommendationIndices,
        recommendationText,
        subagentId,
        generateInitialPlan,
      });
      res.status(201).json({ ok: true, created: result.created, overview: result.overview });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось поставить задачу по рекомендации',
      });
    }
  });

  app.patch('/api/error-registry/tasks/:taskId', async (req, res) => {
    try {
      const taskId = String(req.params.taskId || '').trim();
      if (!taskId) {
        res.status(400).json({ ok: false, error: 'Не указан taskId.' });
        return;
      }
      const result = await updateRemediationTask(taskId, {
        ...(req.body?.status !== undefined ? { status: req.body.status } : {}),
        ...(typeof req.body?.assignedSubagentId === 'string' ? { assignedSubagentId: req.body.assignedSubagentId } : {}),
        ...(typeof req.body?.title === 'string' ? { title: req.body.title } : {}),
        ...(req.body?.providerId !== undefined ? { providerId: req.body.providerId } : {}),
        ...(req.body?.modelName !== undefined ? { modelName: req.body.modelName } : {}),
        ...(req.body?.executionSessionId !== undefined ? { executionSessionId: req.body.executionSessionId } : {}),
        ...(Array.isArray(req.body?.resolutionPlan) ? { resolutionPlan: req.body.resolutionPlan } : {}),
        ...(Array.isArray(req.body?.subagentRecommendations) ? { subagentRecommendations: req.body.subagentRecommendations } : {}),
        ...(typeof req.body?.subagentAnalysisSummary === 'string' ? { subagentAnalysisSummary: req.body.subagentAnalysisSummary } : {}),
      });
      res.json({ ok: true, task: result.task, overview: result.overview });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось обновить задачу устранения',
      });
    }
  });

  app.post('/api/error-registry/tasks/:taskId/run-subagent', async (req, res) => {
    try {
      const taskId = String(req.params.taskId || '').trim();
      if (!taskId) {
        res.status(400).json({ ok: false, error: 'Не указан taskId.' });
        return;
      }
      const result = await runSubagentForRemediationTask(taskId, {
        subagentId: typeof req.body?.subagentId === 'string' ? req.body.subagentId.trim() : undefined,
        ...(req.body?.providerId !== undefined
          ? { providerId: typeof req.body.providerId === 'string' ? req.body.providerId.trim() : null }
          : {}),
        ...(req.body?.modelName !== undefined
          ? { modelName: typeof req.body.modelName === 'string' ? req.body.modelName.trim() : null }
          : {}),
        useLiveLlm: req.body?.useLiveLlm === true,
        markCompleted: req.body?.markCompleted === true,
      });
      res.json({ ok: true, task: result.task, overview: result.overview });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось выполнить анализ субагентом',
      });
    }
  });

  app.delete('/api/error-registry/tasks/:taskId', async (req, res) => {
    try {
      const taskId = String(req.params.taskId || '').trim();
      if (!taskId) {
        res.status(400).json({ ok: false, error: 'Не указан taskId.' });
        return;
      }
      const result = await deleteRemediationTask(taskId);
      res.json({ ok: true, overview: result.overview });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось удалить задачу устранения',
      });
    }
  });

  app.patch('/api/error-registry/errors/:errorId', async (req, res) => {
    try {
      const errorId = String(req.params.errorId || '').trim();
      if (!errorId) {
        res.status(400).json({ ok: false, error: 'Не указан errorId.' });
        return;
      }
      const result = await updateErrorTriage(errorId, {
        status: req.body?.status,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      res.json({ ok: true, overview: result.overview });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось обновить статус ошибки',
      });
    }
  });

  app.post('/api/error-registry/manage', async (req, res) => {
    try {
      const action = req.body?.action;
      if (action !== 'auto-assign-open' && action !== 'sync-statuses' && action !== 'update-settings') {
        res.status(400).json({ ok: false, error: 'Недопустимое действие управления реестром ошибок.' });
        return;
      }
      const result = await manageErrorRemediationSystem({
        action,
        settings: req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : undefined,
        errorId: typeof req.body?.errorId === 'string' ? req.body.errorId.trim() : undefined,
        subagentId: typeof req.body?.subagentId === 'string' ? req.body.subagentId.trim() : undefined,
      });
      res.json({ ok: true, createdCount: result.createdCount, overview: result.overview });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Не удалось выполнить управление системой устранения ошибок',
      });
    }
  });

  return app;
}
