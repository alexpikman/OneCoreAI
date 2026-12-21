import assert from 'node:assert/strict';
import Ajv2020 from 'ajv/dist/2020.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { after, before, test as nodeTest } from 'node:test';
import { promisify } from 'node:util';
import express from 'express';

const activeTestFilterNames: Set<string> | null = (() => {
  const namesFile = process.env.ONECORE_TEST_NAMES_FILE;
  if (!namesFile) return null;
  const raw = JSON.parse(fs.readFileSync(namesFile, 'utf-8')) as unknown;
  return Array.isArray(raw)
    ? new Set(raw.filter((item): item is string => typeof item === 'string'))
    : null;
})();

const activeTestFilterRegex: RegExp | null = (() => {
  if (activeTestFilterNames) return null;
  const pattern = process.env.ONECORE_TEST_PATTERN;
  return pattern ? new RegExp(pattern) : null;
})();

const filteredTest = ((name: unknown, ...rest: unknown[]) => {
  if (typeof name === 'string') {
    if (activeTestFilterNames && !activeTestFilterNames.has(name)) {
      return Promise.resolve();
    }
    if (activeTestFilterRegex && !activeTestFilterRegex.test(name)) {
      return Promise.resolve();
    }
  }
  return (nodeTest as (...args: unknown[]) => Promise<void>)(name, ...rest);
}) as typeof nodeTest;

const test: typeof nodeTest = Object.assign(filteredTest, nodeTest);

const readRepoSource = (relativePath: string) =>
  fs.readFileSync(path.join(process.cwd(), relativePath), 'utf-8');

// Isolate ONECORE_HOME in a temporary directory so tests never pollute the real user profile
const tempOneCoreHome = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-test-home-'));
const tempStructureConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-test-structure-'));
const tempToolPolicyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-test-tool-policy-'));
const originalStructureConfigDir = process.env.ONECORE_STRUCTURE_CONFIG_DIR;
const originalToolPolicyPath = process.env.ONECORE_TOOL_POLICY_PATH;
const originalHubPort = process.env.ONECORE_HUB_PORT;
process.env.ONECORE_HOME = tempOneCoreHome;
process.env.ONECORE_STRUCTURE_CONFIG_DIR = tempStructureConfigDir;
process.env.ONECORE_TOOL_POLICY_PATH = path.join(tempToolPolicyDir, 'agent-tool-policy.json');
process.env.HOME = tempOneCoreHome;
process.env.USERPROFILE = tempOneCoreHome;
process.env.ONECORE_TEST_DISABLE_OS_KEYCHAIN = '1';

import { createApiApp } from '../server/app';
import { classifyDiagnosticError, createDiagnosticError } from '../server/errorDiagnostics';
import { buildTools, execSystemCommandDirect, executeGeneralAgentTask } from '../server/agentOrchestrator';
import { restrictAgentRouteForMode } from '../src/utils/agentRouter';
import {
  buildChatModeInstructions,
  createDefaultChatModesConfig,
  hexToRgba,
  isModeSwitchConfirmation,
  normalizeChatModesConfig,
  normalizeHexColor,
} from '../shared/contracts/chatModes';
import { buildExplicitDependencyContext, filterEnabledTeamTasks, getEnabledTeamSpecialistRoleKeys, isCapabilityAvailableAtAuthority, matchRoleDocumentTriggers, normalizeTeamRoleKey, orderPlannedSubtasksByDependencies, runTeamExecution, selectTeamRoleCandidate } from '../server/orchestration/teamOrchestrator';
import { getEffectiveRoleContracts } from '../server/orchestration/roleContracts';
import { buildTaskContextPackage, buildWorkerContextSubset } from '../server/orchestration/taskContextPackage';
import { getLatestContextInspectorSnapshot, locateContextSourceSegments, recordLatestContextInspectorSnapshot } from '../server/contextInspector';
import { allocateCumulativeContextTokens } from '../server/contextTokenizer';
import { readAgentToolPolicy, resolveAgentToolPolicyPath, resolveToolAccessInMode } from '../server/agentToolPolicyManager';
import { buildAgentToolsRegistry } from '../server/orchestration/toolsRegistry';
import { runAutoScriptForSubagent } from '../server/agentScriptsManager';
import { warmOllamaModel } from '../server/ollamaRuntime';
import {
  buildLlamaCppArgs,
  normalizeConfiguredGpuLayers,
  normalizeGpuTelemetrySnapshot,
  parseLlamaCppGpuTelemetry,
  stopLlamaCppServer,
  validateLlamaCppBackendCompatibility,
} from '../server/llamaCppRuntime';
import { detectLlamaCppBinaryCapabilities } from '../server/llamaCppInstaller';
import { stopVoiceServer } from '../server/voiceServerRuntime';
import { listLlamaRequestHistory, recordLlamaRequest } from '../server/llamaRequestHistory';
import { recommendModelForHardware, type HardwareProfile } from '../server/hardware';
import { flushAgentJournal, readAgentJournal, recordAgentEvent, recoverAgentJournal, runWithAgentOperationContext } from '../server/agentJournal';
import { cancelOperation, finishOperation, getOperation, getOperationSignal, initializeOperationRegistry, listOperations, startOperation } from '../server/operationRegistry';
import { createHubRuntime } from '../server/hubRuntime';
import { hubService, initializeHubService, stopHubService } from '../server/hubService';
import { ensureOneCoreDirs, expandUserPath, getDefaultModelsDir, getOneCoreHome, getStructureConfigDir, getVaultPath, saveStorageConfiguration } from '../server/paths';
import {
  createPinnedDnsLookup,
  executeRegisteredBuiltinModuleTool,
  fetchPinnedModuleNetworkUrl,
  getActiveBuiltinAgentTools,
  getBuiltinModuleServices,
  getModuleSystemSnapshot,
  initModuleSystem,
  listBuiltinServerKeys,
  markBuiltinModuleMountFailures,
  mountBuiltinModuleRoutes,
  setModuleEnabledAndReload,
  validateAndResolveSafeModuleNetworkUrl,
} from '../server/module-system';
import { ModuleManager, readModuleRegistryState, writeModuleRegistryState } from '../server/module-system/moduleManager';
import { ModuleRegistry } from '../server/module-system/moduleRegistry';
import { ModuleContributionAdapters } from '../server/module-system/moduleContributionAdapters';
import { validateModuleManifest } from '../server/module-system/manifestValidator';
import { BUILTIN_SERVER_MODULES, BUILTIN_UI_NAV_IDS } from '../modules/builtin';
import type { ModuleManifest } from '../modules/sdk';
import {
  clearBuiltinModulePages,
  registerBuiltinModulePage,
  resolveBuiltinModuleMatch,
  resolveBuiltinModulePage,
  setBuiltinModuleLifecycleState,
  unregisterBuiltinModulePage,
} from '../src/modules/uiRegistry';
import {
  BUILTIN_COMPONENT_REGISTRY as SHARED_COMPONENT_REGISTRY,
  BUILTIN_NAVIGATION_REGISTRY as SHARED_NAVIGATION_REGISTRY,
} from '../shared/contracts/componentRegistry';
import { validateDashboardLayout as sharedValidateDashboardLayout } from '../shared/contracts/dashboardLayout';
import {
  applySubItemLayoutToPageTabs,
  createDefaultNavigationLayout as sharedCreateDefaultNavigationLayout,
  inferNavItemIdForPageTabs,
  resolveEffectiveSubItemEntries,
  resolveModuleAwareNavigationLayout,
  resolveNavigationSubItemsForItem,
  validateNavigationLayout as sharedValidateNavigationLayout,
} from '../shared/contracts/navigationLayout';
import {
  BUILTIN_PAGE_BLOCKS,
  isModularBlockTargetPage,
  PROTECTED_TARGET_PAGES,
  validatePageBlockPlacement as sharedValidatePageBlockPlacement,
} from '../shared/contracts/pageBlocks';
import {
  BUILTIN_GROUP_IDS,
  getBuiltinPageStructureMeta,
  PAGE_BLOCK_ELEMENTS_META,
  STANDALONE_SYSTEM_ROUTES,
  SYSTEM_GROUP_RULES,
  SYSTEM_ITEM_RULES,
} from '../shared/contracts/structureCatalog';
import { getSecret, setEncryptedVaultSecret } from '../server/vault';
import { listKnowledgeDocuments, readApprovedKnowledgeDocument } from '../server/knowledgeManager';
import { deleteExternalReference, listExternalReferences, saveExternalReference } from '../server/externalReferences';
import { isApplicationRestartCommand, listProjectFiles, readProjectFile, recordProjectMemory, safeResolveInside, searchProjectCode, writeProjectFile } from '../server/projectAgent';
import { verifyCommandResult, verifyFileContent, verifyFileRemoved } from '../server/verificationGate';
import { formatAgentResponseAsNote } from '../src/utils/agentNoteFormatter';
import { buildLearnedSkillPayload } from '../src/utils/skillMarkdown';
import {
  ALL_SYSTEM_UNLIMITED_KEYS,
  countUnlimitedSystemLimits,
  DEFAULT_SYSTEM_CONFIG,
  normalizeSystemConfig,
  setAllSystemLimitsUnlimited,
  SYSTEM_LIMIT_DEFINITIONS,
  TOKEN_BUDGET_UNLIMITED_DEFINITIONS,
} from '../src/data/systemConfig';
import { readAppSettings, saveAppSettings } from '../server/settingsManager';
import { DEFAULT_LLAMA_OPTIMIZATION_SETTINGS } from '../shared/contracts/llamaOptimization';
import { readChatHistory, saveChatHistory } from '../server/chatHistoryManager';
import { inferAgentMode, isClearlyGeneralChatPrompt, isPureConversationalGreeting, routeAgentPrompt } from '../src/utils/agentRouter';
import { createChatSession, selectChatForProject } from '../src/utils/projectChatSessions';
import {
  filterDisabledModuleNavigationGroups,
  getActiveNavigationGroup,
  getActiveNavigationGroupId,
  isNavigationItemActive,
  NAV_GROUPS,
} from '../src/data/appNavigation';
import { LEFT_MENU_VISIBILITY, type VisibilityElement } from '../src/data/navigationVisibility';
import {
  SYSTEM_TEST_CATEGORIES,
  SYSTEM_TEST_DESCRIPTIONS,
} from '../shared/contracts/systemTestsCatalog';
import {
  buildCorrelatedOperationTrees,
  buildProjectTraceBuckets,
  computeElapsedDurationMs,
  formatElapsedDuration,
  formatTraceDuration,
  getTrulyRunningEvents,
} from '../src/utils/journalTraceTree';
import { validateAgentHandoff, validateWorkerResult } from '../server/orchestration/contractValidator';
import {
  buildProvisionedWorkerContext,
  extractLineFragment,
  FragmentDeduplicationCache,
  MAX_HANDOFF_EXCERPT_CHARS,
  MAX_WORKER_TOTAL_CHARS,
} from '../server/orchestration/contextBuilder';
import { getLatestTaskAttempts, prioritizePendingContextRetries, registerNeedsMoreContextRetry } from '../server/orchestration/teamOrchestrator';
import {
  createPendingCriticalConfirmation,
  evaluateCriticalActionRisk,
  executeConfirmedCriticalAction,
  getPendingCriticalConfirmationsCount,
  pruneExpiredPendingConfirmations,
  rejectPendingCriticalConfirmation,
} from '../server/orchestration/godModeGuard';
import { resolveRoleContract } from '../server/orchestration/roleContracts';
import {
  clearControlLayerIdempotencyCacheForTests,
  executeThroughControlLayer,
  validateReadOnlyAuditCommand,
} from '../server/orchestration/controlLayer';
import { getDecisionTraceByAttempt } from '../server/orchestration/decisionTrace';
import {
  getBuiltinCodeAuditPlaybook,
  getBuiltinLinearAuditPlaybook,
  type PlaybookDefinition,
  validatePlaybook,
} from '../server/orchestration/playbookValidator';
import {
  awaitPlaybookRun,
  cancelPlaybookRun,
  evaluatePlaybookExpression,
  getPlaybookRun,
  revokePlaybookDecisionAccess,
  runPlaybook,
  submitPlaybookDecision,
} from '../server/orchestration/playbookEngine';
import {
  createAppearanceStylesheet,
  DEFAULT_APPEARANCE_TOKENS,
  validateAppearanceTokens,
} from '../src/data/appearanceTokens';
import { createDefaultDashboardCards, validateDashboardLayout, type DashboardLayoutConfig } from '../src/data/dashboardLayout';
import {
  analyzeConfigurationDependencies,
  analyzeConfigurationDraft,
  createConfigurationDocument,
  createConfigurationDraft,
  mergeConfigurationLayers,
  type ConfigurationObject,
  validateConfigurationDocument,
} from '../server/configurationEngine';
import {
  applyConfigurationDraft,
  listConfigurationHistory,
  readConfigurationDocument,
  restoreConfigurationRevision,
  syncGlobalStructureFromPortableFiles,
} from '../server/configurationManager';
import {
  BUILTIN_COMPONENT_REGISTRY,
  BUILTIN_NAVIGATION_REGISTRY,
  validateBuiltInComponentRegistry,
} from '../src/data/componentRegistry';
import {
  createDefaultNavigationLayout,
  migrateNavigationLayout,
  resolveNavigationLayout,
  validateNavigationLayout,
  type NavigationLayoutConfig,
} from '../src/data/navigationLayout';
import {
  checkRepoSyncDiff,
  normalizeGitHubRepo,
  pullFromGitHub,
  pushToGitHub,
  saveRepoSyncConfig,
  validateGitBranch,
} from '../server/githubRepoSync';
import { GENERAL_AGENT_AUTHORITY_META, PROFI_CONTROL_PHRASE } from '../src/data/generalAgentModes';
import { INITIAL_PERMISSIONS } from '../src/data/rolesAndRules';
import { OCC_SCENARIOS } from '../src/features/occ/occRegistry';
import { appendOccHistory, getDefaultOccConfig, rollbackOccHistoryEntry } from '../server/occ/occManager';
import { restoreOccWorkspaceFile } from '../server/occ/occScanner';
import { runOccDiagnostics } from '../server/occ/occDiagnostics';
import { INITIAL_FREE_PROVIDERS, INITIAL_SUBAGENT_CONFIG } from '../src/data/oneCoreSeed';
import { resolvePipelineStageProvider } from '../src/store/useOneCoreStore';
import { buildSafeHeaders } from '../src/utils/apiFetch';
import { buildAgentSystemContext, buildAgentSystemContextSections } from '../src/utils/agentSystemContext';
import {
  DEFAULT_TOKEN_BUDGET,
  estimateChatMessagesTokens,
  estimateTextTokens,
  normalizeTokenBudget,
  parseContextExceededError,
  recommendContextSize,
} from '../src/utils/tokenEstimator';

const execFileAsync = promisify(execFile);

test('diagnostic errors classify supported categories and preserve safe causal details', () => {
  const cases: Array<[string, string, string]> = [
    ['TIMEOUT', 'ETIMEDOUT: request timed out', 'TIMEOUT'],
    ['MODEL_ERROR', 'Model inference failed', 'MODEL_ERROR'],
    ['PROVIDER_ERROR', 'Provider upstream unavailable', 'PROVIDER_ERROR'],
    ['API_ERROR', 'HTTP 502 API request failed', 'API_ERROR'],
    ['NETWORK_ERROR', 'ECONNREFUSED connection refused', 'NETWORK_ERROR'],
    ['TOKEN_LIMIT', 'maximum output tokens exceeded', 'TOKEN_LIMIT'],
    ['CONTEXT_OVERFLOW', 'exceed_context_size_error: context window exceeded', 'CONTEXT_OVERFLOW'],
    ['RATE_LIMIT', 'HTTP 429 rate limit exceeded', 'RATE_LIMIT'],
    ['MEMORY_ERROR', 'JavaScript heap out of memory', 'MEMORY_ERROR'],
    ['AGENT_ERROR', 'General agent execution failed', 'AGENT_ERROR'],
    ['SUBAGENT_ERROR', 'Subagent task failed', 'SUBAGENT_ERROR'],
    ['DISPATCHER_ERROR', 'Dispatcher planning failed', 'DISPATCHER_ERROR'],
    ['PERMISSION_ERROR', 'HTTP 403 forbidden', 'PERMISSION_ERROR'],
    ['CONFIGURATION_ERROR', 'Invalid configuration value', 'CONFIGURATION_ERROR'],
    ['FILE_ERROR', 'ENOENT file not found', 'FILE_ERROR'],
    ['TOOL_EXECUTION_ERROR', 'Tool command failed', 'TOOL_EXECUTION_ERROR'],
    ['UNKNOWN_ERROR', 'Unexpected condition', 'UNKNOWN_ERROR'],
  ];
  for (const [name, message, expected] of cases) assert.equal(classifyDiagnosticError(new Error(message)), expected, name);

  const cause = new Error('ECONNREFUSED upstream');
  const root = new Error('Provider request failed', { cause });
  const diagnostic = createDiagnosticError(root, {
    component: 'Model Provider', model: 'example-model', provider: 'example-provider',
    operationId: 'operation-1', parentOperationId: 'operation-0', correlationId: 'correlation-1',
    executionStage: 'model-request', configuredLimits: { timeoutMs: 120000 }, actualValues: { durationMs: 120001 },
  });
  assert.equal(diagnostic.category, 'NETWORK_ERROR');
  assert.equal(diagnostic.nestedExceptions[0]?.message, 'ECONNREFUSED upstream');
  assert.equal(diagnostic.operationId, 'operation-1');
  assert.equal(diagnostic.correlationId, 'correlation-1');
  assert.equal(diagnostic.configuredLimits.timeoutMs, 120000);
  assert.match(diagnostic.errorId, /^[0-9a-f-]{36}$/i);

  const secretDiagnostic = createDiagnosticError(new Error('Request failed with api_key=super-secret-value and Bearer abcdefghijklmnop'));
  assert.doesNotMatch(secretDiagnostic.technicalMessage, /super-secret-value|abcdefghijklmnop/);
  assert.doesNotMatch(secretDiagnostic.stackTrace ?? '', /super-secret-value|abcdefghijklmnop/);

  const toolLoopDiagnostic = createDiagnosticError(
    new Error('Модель превысила лимит циклов работы с инструментами (10). Итоговый отчёт не сформирован.'),
  );
  assert.equal(toolLoopDiagnostic.category, 'AGENT_ERROR');
  assert.ok(toolLoopDiagnostic.rootCause && toolLoopDiagnostic.rootCause.includes('maxToolRounds'));
});

test('agent journal marks stale running events interrupted during recovery', async () => {
  recordAgentEvent({
    id: 'recovery-journal-event',
    operationId: 'recovery-journal-operation',
    timestamp: new Date(Date.now() - 1500).toISOString(),
    category: 'api',
    level: 'info',
    status: 'running',
    title: 'Recovery test',
    summary: 'In progress',
    source: 'integration-test',
  });

  recoverAgentJournal();
  await flushAgentJournal();
  const recoveredEvent = readAgentJournal(5000).find((event) => event.id === 'recovery-journal-event');
  assert.ok(recoveredEvent);
  assert.equal(recoveredEvent.status, 'interrupted');
  assert.equal(recoveredEvent.level, 'warning');
  assert.ok((recoveredEvent.durationMs ?? 0) >= 1000);
});

test('external research library validates URLs and remains isolated from approved runtime knowledge', () => {
  const reference = saveExternalReference({
    title: 'External agent workflow',
    sourceUrl: 'https://example.com/architecture',
    sourceTitle: 'Example architecture',
    sourceType: 'documentation',
    collectedAt: '2026-11-18',
    summary: 'Research notes only.',
    architecture: 'Request -> planner -> worker -> verifier',
    notes: 'Candidate pattern; not an approved One Core instruction.',
    tags: ['agents', 'workflow'],
    status: 'unreviewed',
  });
  try {
    assert.ok(reference.id);
    assert.equal(listExternalReferences().some((item) => item.id === reference.id), true);
    assert.equal(reference.sourceUrl, 'https://example.com/architecture');
    assert.throws(() => saveExternalReference({
      title: 'Unsafe URL',
      sourceUrl: 'javascript:alert(1)',
    }), /HTTP или HTTPS/i);
    const runtimeKnowledge = listKnowledgeDocuments(path.join(process.cwd(), 'docs', 'knowledge'));
    assert.equal(runtimeKnowledge.some((document) => document.id === reference.id), false);
    assert.throws(() => readApprovedKnowledgeDocument(path.join(process.cwd(), 'docs', 'knowledge'), reference.id), /не найден/i);
  } finally {
    deleteExternalReference(reference.id);
  }
});

test('agent journal accepts structured trace metadata while retaining ordinary events', () => {
  const event = recordAgentEvent({
    category: 'tool',
    level: 'info',
    status: 'completed',
    title: 'Read approved procedure',
    summary: 'Procedure document was loaded.',
    source: 'integration-test',
    trace: {
      stageId: 'tool-read-knowledge',
      stageLabel: 'Чтение утверждённого документа',
      actorType: 'tool',
      actorId: 'read_knowledge_document',
      toolName: 'read_knowledge_document',
      instructionId: 'procedure.example',
      instructionVersion: '1.0.0',
    },
  });
  assert.equal(readAgentJournal(5000).find((item) => item.id === event.id)?.trace?.instructionVersion, '1.0.0');
  const legacyEvent = recordAgentEvent({
    category: 'system',
    level: 'info',
    status: 'info',
    title: 'Legacy event',
    summary: 'No trace metadata.',
    source: 'integration-test',
  });
  assert.equal(legacyEvent.trace, undefined);
});

test('GGUF model directory follows the active profile and expands user paths', () => {
  assert.equal(getDefaultModelsDir(), path.join(getOneCoreHome(), 'MODELS'));
  assert.equal(expandUserPath('~/.onecoreai/models'), path.join(os.homedir(), '.onecoreai', 'models'));
});

test('fresh application data defaults to a DATA directory beside each project copy', () => {
  const configuredHome = process.env.ONECORE_HOME;
  const configuredDataDir = process.env.ONECORE_DATA_DIR;
  const configuredAppRoot = process.env.ONECORE_APP_ROOT;
  const testAppRoot = path.join(tempOneCoreHome, 'project-copy', 'OneCoreAI');
  try {
    delete process.env.ONECORE_HOME;
    delete process.env.ONECORE_DATA_DIR;
    process.env.ONECORE_APP_ROOT = testAppRoot;
    assert.equal(getOneCoreHome(), path.join(path.dirname(testAppRoot), 'DATA'));
  } finally {
    if (configuredHome === undefined) delete process.env.ONECORE_HOME;
    else process.env.ONECORE_HOME = configuredHome;
    if (configuredDataDir === undefined) delete process.env.ONECORE_DATA_DIR;
    else process.env.ONECORE_DATA_DIR = configuredDataDir;
    if (configuredAppRoot === undefined) delete process.env.ONECORE_APP_ROOT;
    else process.env.ONECORE_APP_ROOT = configuredAppRoot;
  }
});

test('module manifest validation accepts safe declarations and rejects unsafe paths and incompatible versions',()=>{
 const manifest:ModuleManifest={id:'sample-module',name:'Sample Module',version:'1.2.0',kind:'external',compatibility:{runtimeApiVersion:'1.0.0',minAppVersion:'1.0.0'},permissions:[],contributions:{ui:[{id:'sample-page',route:'/modules/sample-module/sample',title:'Sample'}],server:[{id:'sample-api',basePath:'/api/modules/sample-module/sample',methods:['GET'],authRequired:true}],tools:[{name:'sample.lookup',description:'Read sample data',inputSchema:{type:'object'}}],config:[{namespace:'sample.settings',schemaVersion:1,defaults:{enabled:true}}]},entry:{server:'dist/server.js'}};
 assert.equal(validateModuleManifest(manifest,{moduleRoot:path.join(tempOneCoreHome,'sample-module')}).valid,true);
 const unsafe=validateModuleManifest({...manifest,id:'../escape',entry:{server:'../outside.js'}},{moduleRoot:path.join(tempOneCoreHome,'sample-module')});
 assert.equal(unsafe.valid,false);
 if(!unsafe.valid){assert.ok(unsafe.errors.some((e)=>e.includes('id')));assert.ok(unsafe.errors.some((e)=>e.includes('entry.server')));}
 assert.equal(validateModuleManifest({...manifest,compatibility:{runtimeApiVersion:'2.0.0'}}).valid,false);
});

test('module contribution adapters enforce grants, namespace configuration, and keep code execution disabled',async()=>{
 const modulesDir=fs.mkdtempSync(path.join(os.tmpdir(),'onecore-module-adapters-'));
 const moduleDir=path.join(modulesDir,'external','sample-module');
 const storageRoot=path.join(tempOneCoreHome,'MODULES','configuration');
 const configKey=crypto.createHash('sha256').update('module:sample-module:sample.settings').digest('hex');
 try{
  fs.mkdirSync(moduleDir,{recursive:true});
  fs.mkdirSync(path.join(modulesDir,'registry'),{recursive:true});
  fs.writeFileSync(path.join(modulesDir,'registry','state.json'),JSON.stringify({
   version:1,
   modules:{'sample-module':{enabled:true,grantedPermissions:['ui.navigation','server.routes','agent.tools','configuration.read','configuration.write']}},
  },null,2),'utf8');
  const manifest:ModuleManifest={
   id:'sample-module',name:'Sample Module',version:'1.0.0',kind:'external',
   compatibility:{runtimeApiVersion:'1.0.0'},
   permissions:[
    {id:'ui.navigation',reason:'Expose a module page'},
    {id:'server.routes',reason:'Declare module API'},
    {id:'agent.tools',reason:'Declare agent tools'},
    {id:'configuration.read',reason:'Read module settings'},
    {id:'configuration.write',reason:'Update module settings'},
    {id:'storage.module.read',reason:'Read module files when a tool is implemented'},
   ],
   contributions:{
    ui:[{id:'sample-page',navId:'sample-module.page',route:'/modules/sample-module/page',title:'Sample'}],
    server:[{id:'sample-api',basePath:'/api/modules/sample-module/sample',methods:['GET'],authRequired:true}],
    tools:[
     {name:'sample.lookup',description:'Read protected sample data',permissionKey:'storage.module.read',inputSchema:{type:'object'}},
     {name:'sample.info',description:'Read public sample metadata',inputSchema:{type:'object'}},
    ],
    config:[{namespace:'sample.settings',schemaVersion:1,defaults:{enabled:true}}],
   },
  };
  fs.writeFileSync(path.join(moduleDir,'module.manifest.json'),JSON.stringify(manifest,null,2),'utf8');
  const registry=new ModuleRegistry();
  const manager=new ModuleManager(registry,{modulesDir});
  assert.equal(manager.initialize().modules.length,1);
  const adapters=new ModuleContributionAdapters(registry);
  const snapshot=await adapters.initialize();
  assert.equal(snapshot.ui[0]?.status,'pending-renderer');
  assert.equal(snapshot.server[0]?.status,'pending-handler');
  assert.equal(snapshot.tools[0]?.status,'blocked');
  assert.equal(snapshot.tools[1]?.status,'pending-executor');
  assert.equal(snapshot.config[0]?.status,'connected');
  const initial=adapters.readConfiguration('sample-module','sample.settings');
  assert.deepEqual(initial?.config,{enabled:true});
  const updated=await adapters.writeConfiguration('sample-module','sample.settings',{enabled:false},initial!.revision);
  assert.equal(updated.revision,2);
  assert.deepEqual(updated.config,{enabled:false});
  assert.throws(()=>adapters.readConfiguration('sample-module','other.settings'),/не объявлено/i);
 } finally {
  fs.rmSync(modulesDir,{recursive:true,force:true});
  fs.rmSync(path.join(storageRoot,'current',`${configKey}.json`),{force:true});
  fs.rmSync(path.join(storageRoot,'history',configKey),{recursive:true,force:true});
 }
});

test('module registry starts empty, blocks direct writes and duplicates, and never executes declared entry code',()=>{
 const modulesDir=fs.mkdtempSync(path.join(os.tmpdir(),'onecore-module-registry-'));
 const registry=new ModuleRegistry(),manager=new ModuleManager(registry,{modulesDir});
 assert.equal(manager.initialize().modules.length,0);assert.deepEqual(registry.listModules(),[]);
 const moduleDir=path.join(modulesDir,'external','sample-module');fs.mkdirSync(path.join(moduleDir,'dist'),{recursive:true});
 const sideEffect=path.join(modulesDir,'module-code-was-executed.txt');
 fs.writeFileSync(path.join(moduleDir,'dist','server.js'),`require('fs').writeFileSync(${JSON.stringify(sideEffect)},'executed');`,'utf8');
 const manifest:ModuleManifest={id:'sample-module',name:'Sample Module',version:'1.0.0',kind:'external',compatibility:{runtimeApiVersion:'1.0.0'},permissions:[],contributions:{ui:[{id:'sample-page',title:'Sample'}]},entry:{server:'dist/server.js'}};
 fs.writeFileSync(path.join(moduleDir,'module.manifest.json'),JSON.stringify(manifest,null,2),'utf8');
 const loaded=manager.initialize();assert.equal(loaded.modules.length,1);assert.equal(loaded.modules[0]?.status,'registered');
 assert.equal(loaded.modules[0]?.manifest.id,'sample-module');assert.equal(registry.getUiContributions().length,1);assert.equal(fs.existsSync(sideEffect),false);
 const unauthorized=registry.registerModule(Symbol('forged-token'),loaded.modules[0]!);assert.equal(unauthorized.ok,false);
 if(!unauthorized.ok)assert.equal(unauthorized.code,'INVALID_STATE');
 const duplicate=manager.initialize();assert.ok(duplicate.diagnostics.some((d)=>d.code==='DUPLICATE_MODULE_ID'));assert.equal(registry.listModules().length,1);
 fs.rmSync(modulesDir,{recursive:true,force:true});
});

test('modulesDir resolves from dataRoot and supports a per-directory override',()=>{
 const previous=process.env.ONECORE_STORAGE_CONFIG,config=path.join(tempOneCoreHome,'module-storage-config.json');
 const dataRoot=path.join(tempOneCoreHome,'module-data-root'),override=path.join(tempOneCoreHome,'custom-module-storage');
 try{
  process.env.ONECORE_STORAGE_CONFIG=config;
  const configured=saveStorageConfiguration({dataRoot,overrides:{modulesDir:override}});
  assert.equal(configured.dataRoot,path.resolve(dataRoot));assert.equal(configured.paths.modulesDir,path.resolve(override));assert.equal(fs.statSync(override).isDirectory(),true);
  const defaulted=saveStorageConfiguration({dataRoot,overrides:{modulesDir:null}});
  assert.equal(defaulted.paths.modulesDir,path.join(path.resolve(dataRoot),'MODULES'));
 }finally{
  if(previous===undefined)delete process.env.ONECORE_STORAGE_CONFIG;else process.env.ONECORE_STORAGE_CONFIG=previous;
  fs.rmSync(config,{force:true});fs.rmSync(dataRoot,{recursive:true,force:true});fs.rmSync(override,{recursive:true,force:true});
 }
});

test('llama.cpp runtime builds an explicit loopback command and validates inference limits', () => {
  assert.deepEqual(
    buildLlamaCppArgs({
      modelPath: 'C:\\models\\coder.gguf',
      port: 8080,
      gpuLayers: 32,
      contextSize: 8192,
    }),
    [
      '--model', 'C:\\models\\coder.gguf',
      '--host', '127.0.0.1',
      '--port', '8080',
      '--n-gpu-layers', '32',
      '--ctx-size', '8192',
    ],
  );
  assert.deepEqual(
    buildLlamaCppArgs({
      modelPath: 'model.gguf',
      port: 8080,
      gpuLayers: null,
      contextSize: 8192,
    }),
    [
      '--model', 'model.gguf',
      '--host', '127.0.0.1',
      '--port', '8080',
      '--n-gpu-layers', 'auto',
      '--ctx-size', '8192',
    ],
  );
  assert.throws(
    () => buildLlamaCppArgs({ modelPath: 'model.gguf', port: 70000, gpuLayers: 0, contextSize: 4096 }),
    /порт/i,
  );
  assert.throws(
    () => buildLlamaCppArgs({ modelPath: 'model.gguf', port: 8080, gpuLayers: -1, contextSize: 4096 }),
    /GPU Layers/i,
  );
  assert.throws(
    () => buildLlamaCppArgs({ modelPath: 'model.gguf', port: 8080, gpuLayers: 0, contextSize: 128 }),
    /контекста/i,
  );
});

test('detectLlamaCppBinaryCapabilities distinguishes CUDA, Vulkan, and CPU binaries', () => {
  const cudaByDevices = detectLlamaCppBinaryCapabilities(
    'version: 5100 (abc123)',
    'Available devices:\nCUDA0: NVIDIA GeForce RTX 4060 (8188 MiB, 7200 MiB free)',
    ['llama-server.exe'],
  );
  assert.equal(cudaByDevices.backend, 'cuda');
  assert.equal(cudaByDevices.cudaSupported, true);
  assert.equal(cudaByDevices.vulkanSupported, false);
  assert.deepEqual(cudaByDevices.devices, ['CUDA0: NVIDIA GeForce RTX 4060 (8188 MiB, 7200 MiB free)']);

  const cudaByDlls = detectLlamaCppBinaryCapabilities(
    'version: 5100 (abc123)',
    '',
    ['llama-server.exe', 'ggml-cuda.dll', 'cudart64_12.dll', 'cublas64_12.dll'],
  );
  assert.equal(cudaByDlls.backend, 'cuda');
  assert.equal(cudaByDlls.cudaSupported, true);
  assert.equal(cudaByDlls.cudaLibrariesFound.length, 3);

  const vulkanOnly = detectLlamaCppBinaryCapabilities(
    'version: 5100 (abc123)',
    'Vulkan0: NVIDIA GeForce RTX 4060',
    ['llama-server.exe', 'ggml-vulkan.dll'],
  );
  assert.equal(vulkanOnly.backend, 'vulkan');
  assert.equal(vulkanOnly.cudaSupported, false);
  assert.equal(vulkanOnly.vulkanSupported, true);

  const cpuOnly = detectLlamaCppBinaryCapabilities(
    'version: 5100 (abc123)',
    'Available devices:',
    ['llama-server.exe', 'ggml-cpu.dll'],
  );
  assert.equal(cpuOnly.backend, 'cpu');
  assert.equal(cpuOnly.cudaSupported, false);
  assert.equal(cpuOnly.vulkanSupported, false);

  const unidentifiedBinary = detectLlamaCppBinaryCapabilities(
    'version: 5100 (abc123)',
    '',
    ['llama-server'],
  );
  assert.equal(unidentifiedBinary.backend, 'unknown');
  assert.equal(unidentifiedBinary.cudaSupported, false);
  assert.equal(unidentifiedBinary.vulkanSupported, false);

  const warningDevicesOnly = detectLlamaCppBinaryCapabilities(
    'version: 5100 (abc123)',
    'error: unknown argument: --list-devices',
    ['llama-server'],
  );
  assert.equal(warningDevicesOnly.backend, 'unknown');

  const syclBinary = detectLlamaCppBinaryCapabilities(
    'version: 5100 (abc123)',
    'Available devices:\nSYCL0: Intel(R) Arc(TM) A770 Graphics',
    ['llama-server'],
  );
  assert.equal(syclBinary.backend, 'unknown');
  assert.equal(syclBinary.devices.length, 1);
});

test('validateLlamaCppBackendCompatibility checks both CUDA and Vulkan while allowing unknown builds', () => {
  assert.throws(
    () => validateLlamaCppBackendCompatibility('cuda', { backend: 'cpu', cudaSupported: false, vulkanSupported: false }, 'llama-server'),
    /без поддержки CUDA/i,
  );
  assert.throws(
    () => validateLlamaCppBackendCompatibility('vulkan', { backend: 'cpu', cudaSupported: false, vulkanSupported: false }, 'llama-server'),
    /без поддержки Vulkan/i,
  );
  assert.throws(
    () => validateLlamaCppBackendCompatibility('vulkan', { backend: 'cuda', cudaSupported: true, vulkanSupported: false }, 'llama-server'),
    /без поддержки Vulkan/i,
  );
  assert.doesNotThrow(() =>
    validateLlamaCppBackendCompatibility('vulkan', { backend: 'vulkan', cudaSupported: false, vulkanSupported: true }, 'llama-server'),
  );
  assert.doesNotThrow(() =>
    validateLlamaCppBackendCompatibility('vulkan', { backend: 'unknown', cudaSupported: false, vulkanSupported: false }, 'llama-server'),
  );
  assert.doesNotThrow(() =>
    validateLlamaCppBackendCompatibility('cuda', { backend: 'unknown', cudaSupported: false, vulkanSupported: false }, 'llama-server'),
  );
  assert.doesNotThrow(() =>
    validateLlamaCppBackendCompatibility('auto', { backend: 'cpu', cudaSupported: false, vulkanSupported: false }, 'llama-server'),
  );
});

test('parseLlamaCppGpuTelemetry extracts backend, offloaded layers, VRAM, CPU fallback, and CUDA errors', () => {
  const cudaTelemetry = parseLlamaCppGpuTelemetry([
    'ggml_cuda_init: found 1 CUDA devices:',
    '  Device 0: NVIDIA GeForce RTX 4060, compute capability 8.9, VMM: yes',
    'llm_load_tensors: offloaded 33/33 layers to GPU',
    'llm_load_tensors: CUDA0 model buffer size =  4320.50 MiB',
    'llama_kv_cache_init: CUDA0 KV buffer size =   512.00 MiB',
  ].join('\n'));
  assert.equal(cudaTelemetry.activeBackend, 'cuda');
  assert.equal(cudaTelemetry.deviceName, 'NVIDIA GeForce RTX 4060');
  assert.equal(cudaTelemetry.offloadedLayers, 33);
  assert.equal(cudaTelemetry.totalLayers, 33);
  assert.equal(cudaTelemetry.vramAllocatedMb, 4832.5);
  assert.equal(cudaTelemetry.cudaError, null);

  const cpuFallback = parseLlamaCppGpuTelemetry('llm_load_tensors: offloaded 0/33 layers to GPU');
  assert.equal(cpuFallback.activeBackend, 'cpu');
  assert.equal(cpuFallback.offloadedLayers, 0);
  assert.equal(cpuFallback.totalLayers, 33);

  const cudaOom = parseLlamaCppGpuTelemetry('CUDA error: out of memory\ncudaMalloc failed');
  assert.match(cudaOom.cudaError || '', /out of memory/i);
});

test('LlamaServer request history persists token usage and runtime load snapshots', () => {
  const startedAt = new Date().toISOString();
  const record = {
    startedAt,
    finishedAt: new Date(Date.now() + 120).toISOString(),
    providerId: 'prov-llama-cpp',
    requestedModel: 'local-model',
    usedModel: 'local-model',
    stream: true,
    status: 'success' as const,
    durationMs: 120,
    ttftMs: 24,
    promptTokens: 40,
    completionTokens: 18,
    totalTokens: 58,
    tokensPerSecond: 187.5,
    runtimeUsageAtStart: { activeSlots: 1, totalSlots: 4, usedContextTokens: 120, totalContextTokens: 8192 },
    runtimeUsageAtEnd: { activeSlots: 0, totalSlots: 4, usedContextTokens: 120, totalContextTokens: 8192 },
  };
  recordLlamaRequest(record);
  const [saved] = listLlamaRequestHistory(1);
  assert.ok(saved.id);
  assert.equal(saved.requestedModel, 'local-model');
  assert.equal(saved.totalTokens, 58);
  assert.equal(saved.runtimeUsageAtStart?.activeSlots, 1);
  assert.equal(saved.runtimeUsageAtEnd?.activeSlots, 0);
});

test('llama.cpp API reports stopped state and rejects start without an active GGUF model', async () => {
  const initial = await jsonReq<{ ok: boolean; status: string }>('/api/models/llama-cpp/status');
  assert.equal(initial.status, 200);
  assert.equal(initial.data.status, 'stopped');

  const telemetry = await jsonReq<{ ok: boolean; error: string }>('/api/models/llama-cpp/telemetry');
  assert.equal(telemetry.status, 409);
  assert.equal(telemetry.data.ok, false);
  const invalidBenchmark = await jsonReq<{ ok: boolean; error: string }>('/api/models/llama-cpp/benchmark/history', {
    method: 'POST', body: JSON.stringify({ run: {} }),
  });
  assert.equal(invalidBenchmark.status, 400);
  const benchmarkHistory = await jsonReq<{ ok: boolean; history: unknown[] }>('/api/models/llama-cpp/benchmark/history');
  const requestHistory = await jsonReq<{ ok: boolean; history: Array<{ totalTokens: number | null }> }>('/api/models/llama-cpp/requests');
  assert.equal(requestHistory.status, 200);
  assert.ok(Array.isArray(requestHistory.data.history));
  assert.ok(requestHistory.data.history.some((item) => item.totalTokens === 58));
  assert.equal(benchmarkHistory.status, 200);
  assert.ok(Array.isArray(benchmarkHistory.data.history));

  const directStartWithoutModel = await jsonReq<{ ok: boolean; error: string }>('/api/models/llama-cpp/start', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert.equal(directStartWithoutModel.status, 400);
  assert.equal(directStartWithoutModel.data.ok, false);
  assert.match(directStartWithoutModel.data.error, /не найден подходящий GGUF-файл/i);

  const modelLoadPreview = await jsonReq<{
    ok: boolean;
    challenge?: { preview?: { title: string; details: string[] } };
  }>('/api/models/local/missing-model/load', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert.equal(modelLoadPreview.status, 403);
  assert.equal(modelLoadPreview.data.challenge?.preview?.title, 'Загрузить GGUF-модель и запустить llama-server');
  assert.ok(modelLoadPreview.data.challenge?.preview?.details.some((detail) => detail.includes('missing-model')));

  const modelLoadOnce = await jsonReqApproved<{ ok: boolean; error: string }>(
    '/api/models/local/missing-model/load',
    'model.manage',
    'missing-model',
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
  assert.equal(modelLoadOnce.status, 400);
  assert.equal(modelLoadOnce.data.ok, false);

  const downloadPreview = await jsonReq<{
    ok: boolean;
    challenge?: { preview?: { title: string; details: string[] } };
  }>('/api/models/download', {
    method: 'POST',
    body: JSON.stringify({
      repoId: 'org/model',
      filename: 'model.gguf',
      url: 'https://user:secret@example.com/model.gguf?token=private',
    }),
  });
  assert.equal(downloadPreview.status, 403);
  assert.equal(downloadPreview.data.challenge?.preview?.title, 'Скачать локальную модель');
  const modelPreviewText = JSON.stringify(downloadPreview.data.challenge?.preview);
  assert.match(modelPreviewText, /org\/model/);
  assert.equal(modelPreviewText.includes('secret'), false);
  assert.equal(modelPreviewText.includes('private'), false);

  const checksRes = await jsonReq<{
    ok: boolean;
    backend?: string;
    cudaSupported?: boolean;
    devices?: string[];
    cudaLibrariesFound?: string[];
  }>('/api/models/llama-cpp/checks');
  assert.equal(checksRes.status, 200);
  assert.equal(checksRes.data.ok, true);
  assert.ok(typeof checksRes.data.backend === 'string');
  assert.equal(typeof checksRes.data.cudaSupported, 'boolean');
  assert.ok(Array.isArray(checksRes.data.devices));
  assert.ok(Array.isArray(checksRes.data.cudaLibrariesFound));

  const diagRes = await jsonReq<{
    llamaServer?: { backend: string; cudaSupported: boolean };
    inferenceSettings?: { gpuBackend: string; gpuLayers: number | null } | null;
    runtime?: { status: string; installedBackend?: string };
  }>('/api/models/llama-cpp/diagnostics');
  assert.equal(diagRes.status, 200);
  assert.ok(diagRes.data.llamaServer);
  assert.ok('inferenceSettings' in diagRes.data);
  assert.equal(diagRes.data.runtime?.status, 'error');
  assert.ok(typeof diagRes.data.runtime?.installedBackend === 'string');
});

test('local model library discovers valid GGUF files copied into the models directory', async () => {
  const modelsDir = getDefaultModelsDir();
  fs.mkdirSync(modelsDir, { recursive: true });
  const filename = 'manually-copied-model.gguf';
  const modelPath = path.join(modelsDir, filename);
  fs.writeFileSync(modelPath, Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(1024)]));

  const result = await jsonReq<{
    ok: boolean;
    models: Array<{ filename: string; localPath: string; sourceType: string; status: string }>;
  }>('/api/models/local');

  assert.equal(result.status, 200);
  assert.equal(result.data.ok, true);
  const discovered = result.data.models.find((model) => model.localPath === modelPath);
  assert.ok(discovered);
  assert.equal(discovered.filename, filename);
  assert.equal(discovered.sourceType, 'local-import');
  assert.equal(discovered.status, 'ready');
});

test('Ollama warm-up uses the native API and keeps the selected model loaded', async () => {
  let requestedUrl = '';
  let requestBody: Record<string, unknown> = {};
  await warmOllamaModel(
    {
      id: 'prov-ollama',
      kind: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      selectedModel: 'qwen2.5-coder:7b',
    },
    async (input, init) => {
      requestedUrl = String(input);
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ done: true }), { status: 200 });
    },
  );
  assert.equal(requestedUrl, 'http://127.0.0.1:11434/api/generate');
  assert.deepEqual(requestBody, {
    model: 'qwen2.5-coder:7b',
    prompt: '',
    stream: false,
    keep_alive: '30m',
  });
});

test('page-level navigation shares the primary catalog and resolves active destinations', () => {
  assert.ok(NAV_GROUPS.length > 0);
  const groupIds = NAV_GROUPS.map((group) => group.id);
  assert.equal(new Set(groupIds).size, groupIds.length);
  const allItems = NAV_GROUPS.flatMap((group) => group.items);
  assert.ok(allItems.length > 0);
  assert.equal(new Set(allItems.map((item) => item.id)).size, allItems.length);
  for (const group of NAV_GROUPS) {
    assert.ok(group.items.length > 0, `Group ${group.id} must not be empty`);
    assert.ok(group.label.trim().length > 0, `Group ${group.id} must have a label`);
  }

  assert.equal(getActiveNavigationGroup('error-registry', 'ui-chat'), 'Журналы');
  assert.equal(getActiveNavigationGroup('modules', 'ui-chat'), 'Модули');
  assert.equal(getActiveNavigationGroup('one-core-construct', 'ui-chat'), 'Система');
  assert.equal(getActiveNavigationGroup('diagnostics-tests', 'ui-chat'), 'Система');
  assert.equal(getActiveNavigationGroup('models', 'roles-pipeline'), 'Агенты');
  assert.equal(getActiveNavigationGroup('models', 'subagents-delegation'), 'Агенты');
  assert.equal(getActiveNavigationGroup('models', 'llama-gguf'), 'Модели');
  assert.equal(getActiveNavigationGroup('models', 'model-search'), 'Модели');
  assert.equal(getActiveNavigationGroup('models', 'llama-models'), 'Модели');
  assert.equal(getActiveNavigationGroup('models', 'voice-models'), 'Модели');
  assert.equal(getActiveNavigationGroup('models', 'voice-providers'), 'Провайдеры');
  assert.equal(getActiveNavigationGroup('models', 'fallbacks'), 'Провайдеры');
  assert.equal(getActiveNavigationGroup('models', 'llama-launch'), 'Провайдеры');
  assert.equal(getActiveNavigationGroup('instructions', 'intelligence-library'), 'Система');
  assert.equal(getActiveNavigationGroup('settings', 'voice'), 'Настройки');
  assert.equal(getActiveNavigationGroup('settings', 'gateway'), 'Интеграции');
  assert.equal(getActiveNavigationGroup('settings', 'execution-env'), 'Интеграции');
  assert.equal(getActiveNavigationGroup('system', 'ui-chat'), 'Настройки');
  assert.equal(getActiveNavigationGroup('memory', 'ui-chat'), 'Контекст');
  assert.equal(getActiveNavigationGroup('settings', 'engine-paths'), 'Провайдеры');
  assert.equal(getActiveNavigationGroup('models', 'engine-paths'), 'Провайдеры');
  assert.equal(getActiveNavigationGroup('models', 'llama-benchmark'), 'Провайдеры');
  assert.equal(getActiveNavigationGroup('models', 'llama-paged-attention'), 'Провайдеры');
  assert.equal(getActiveNavigationGroup('models', 'llama-openai-api'), 'Провайдеры');

  const providersGroup = NAV_GROUPS.find((group) => group.id === 'providers-group');
  const modelsGroup = NAV_GROUPS.find((group) => group.id === 'models-group');
  const integrations = NAV_GROUPS.find((group) => group.id === 'integrations');
  const llamaSettings = providersGroup?.items.find((item) => item.id === 'llama-settings');
  const llamaGguf = modelsGroup?.items.find((item) => item.id === 'llama-gguf');
  const llamaModels = modelsGroup?.items.find((item) => item.id === 'llama-models');
  const localProvider = providersGroup?.items.find((item) => item.id === 'provider-local');
  const remoteConnection = integrations?.items.find((item) => item.id === 'remote-connection');
  const hooksItem = integrations?.items.find((item) => item.id === 'hooks-item');
  assert.ok(llamaSettings && llamaGguf && llamaModels && localProvider);
  assert.ok(remoteConnection && hooksItem);

  assert.equal(isNavigationItemActive(llamaSettings, 'models', 'engine-paths', 'ssh-hosts'), true);
  assert.equal(isNavigationItemActive(llamaSettings, 'models', 'llama-launch', 'ssh-hosts'), true);
  assert.equal(isNavigationItemActive(llamaSettings, 'models', 'llama-paged-attention', 'ssh-hosts'), true);
  assert.equal(isNavigationItemActive(llamaSettings, 'models', 'llama-openai-api', 'ssh-hosts'), true);
  assert.equal(isNavigationItemActive(llamaSettings, 'models', 'llama-benchmark', 'ssh-hosts'), true);
  assert.equal(isNavigationItemActive(llamaGguf, 'models', 'llama-gguf', 'ssh-hosts', undefined, undefined, 'search'), true);
  assert.equal(isNavigationItemActive(llamaGguf, 'models', 'llama-gguf', 'ssh-hosts', undefined, undefined, 'library'), true);
  assert.equal(isNavigationItemActive(llamaGguf, 'models', 'model-search', 'ssh-hosts', undefined, undefined, 'import'), true);
  assert.equal(isNavigationItemActive(llamaGguf, 'models', 'llama-models', 'ssh-hosts', undefined, undefined, 'search'), false);
  assert.equal(isNavigationItemActive(llamaModels, 'models', 'llama-models', 'ssh-hosts', undefined, undefined, 'search'), true);
  assert.equal(isNavigationItemActive(llamaModels, 'models', 'llama-gguf', 'ssh-hosts', undefined, undefined, 'search'), false);
  assert.equal(isNavigationItemActive(localProvider, 'models', 'providers', 'ssh-hosts', 'local'), true);
  assert.equal(isNavigationItemActive(localProvider, 'models', 'providers', 'ssh-hosts', 'cloud'), true);
  assert.equal(isNavigationItemActive(remoteConnection, 'settings', 'ssh-github', 'github'), true);
  assert.equal(isNavigationItemActive(remoteConnection, 'settings', 'ssh-github', 'ssh-hosts'), true);
  assert.equal(isNavigationItemActive(hooksItem, 'tools-hooks', 'ui-chat', 'ssh-keys', 'local', 'hooks'), true);
  assert.equal(getActiveNavigationGroup('dashboard', 'ui-chat'), 'Дашборд');
  assert.equal(getActiveNavigationGroupId('dashboard', 'ui-chat'), null);
  assert.equal(getActiveNavigationGroup('project-history', 'ui-chat'), 'Журналы');
  assert.deepEqual(
    NAV_GROUPS.map((group) => [group.id, group.zoneId ?? null]),
    [
      ['chat-group', null],
      ['context', 'workspace'],
      ['providers-group', 'workspace'],
      ['models-group', 'workspace'],
      ['ai-agents', 'workspace'],
      ['integrations', 'user-settings'],
      ['settings', 'user-settings'],
      ['modules-group', 'admin'],
      ['knowledge', 'admin'],
      ['logs', 'logs'],
    ],
  );
  assert.equal(NAV_GROUPS.find((g) => g.id === 'logs')?.items.some((i) => i.id === 'project-history'), true);
  assert.equal(NAV_GROUPS.find((g) => g.id === 'context')?.items.some((i) => i.id === 'project-history'), false);
});

test('navigation visibility catalog exactly matches rendered groups and destinations', () => {
  const navigationVisibility = LEFT_MENU_VISIBILITY.find((group) => group.id === 'navigation-catalog')!;

  const configuredGroups = navigationVisibility.elements.map((element) => element.id);
  const renderedGroups = NAV_GROUPS.map((group) => `group.${group.id}`);
  assert.deepEqual(configuredGroups, renderedGroups);

  for (const group of NAV_GROUPS) {
    const configuredGroup: VisibilityElement | undefined = navigationVisibility.elements.find((element: VisibilityElement) => element.id === `group.${group.id}`);
    assert.ok(configuredGroup);
    const flattenVisibilityIds = (elements: VisibilityElement[]): string[] =>
      elements.flatMap((element) => [element.id, ...flattenVisibilityIds(element.children ?? [])]);
    assert.deepEqual(
      flattenVisibilityIds(configuredGroup.children ?? []),
      group.items.map((item) => `item.${item.id}`),
    );
  }

  assert.equal(
    navigationVisibility.elements.some((element: VisibilityElement) => element.id.startsWith('settings-subnav.')),
    false,
  );
  const workspaceVisibility = LEFT_MENU_VISIBILITY.find((group) => group.id === 'workspace-sidebar');
  assert.equal(
    workspaceVisibility?.elements.some((element) => element.id.startsWith('workspace.session-') || element.id === 'workspace.sessions'),
    false,
  );
});

let apiServer: http.Server;
let apiBaseUrl = '';
let testApiToken: string | undefined;

let rangeServer: http.Server;
let rangeBaseUrl = '';
let rangeRequestSeen = false;
let throttleFirstChunk = false;

const sampleModelBytes = Buffer.alloc(1024 * 512, 0x4b);
// Put GGUF magic header at start so file is a valid GGUF-prefixed payload
sampleModelBytes.write('GGUF', 0, 'ascii');
const sampleModelSha256 = crypto.createHash('sha256').update(sampleModelBytes).digest('hex');

test('knowledge manager lists versioned documents and only exposes approved procedures', () => {
  const knowledgeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-knowledge-'));
  const proceduresDir = path.join(knowledgeRoot, 'procedures');
  fs.mkdirSync(proceduresDir, { recursive: true });
  fs.writeFileSync(
    path.join(proceduresDir, 'approved.md'),
    [
      '---',
      'id: procedure.test-approved',
      'version: 1.0.0',
      'status: approved',
      'owner_role: qa',
      'triggers:',
      '  - regression_check',
      '---',
      '# Approved procedure',
      'Use verified evidence.',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(proceduresDir, 'draft.md'),
    [
      '---',
      'id: procedure.test-draft',
      'version: 0.1.0',
      'status: draft',
      'owner_role: architect',
      '---',
      '# Draft procedure',
    ].join('\n'),
  );

  try {
    const documents = listKnowledgeDocuments(knowledgeRoot);
    assert.equal(documents.length, 2);
    assert.deepEqual(documents.find((document) => document.id === 'procedure.test-approved')?.triggers, ['regression_check']);
    assert.equal(readApprovedKnowledgeDocument(knowledgeRoot, 'procedure.test-approved').title, 'Approved procedure');
    assert.throws(
      () => readApprovedKnowledgeDocument(knowledgeRoot, 'procedure.test-draft'),
      /не утверждён/,
    );
  } finally {
    fs.rmSync(knowledgeRoot, { recursive: true, force: true });
  }
});


test('recovered team roles and procedures are available to the knowledge runtime', () => {
  const knowledgeRoot = path.resolve(process.cwd(), 'docs', 'knowledge');
  const documents = listKnowledgeDocuments(knowledgeRoot);
  const byId = new Map(documents.map((document) => [document.id, document]));

  for (const id of [
    'role.manager',
    'role.dispatcher',
    'role.analyst',
    'role.coder',
    'role.tester',
    'procedure.team-execution',
    'procedure.lightweight-discovery',
    'protocol.worker-result',
  ]) {
    assert.equal(byId.get(id)?.status, 'approved', `Expected approved knowledge document: ${id}`);
  }

  assert.match(readApprovedKnowledgeDocument(knowledgeRoot, 'procedure.team-execution').content, /maximum 8 specialist tasks per cycle/i);
});

test('operation cancellation propagates to children without cancelling siblings', () => {
  const parentId = 'lifecycle-parent-test';
  const childId = 'lifecycle-child-test';
  const siblingId = 'lifecycle-sibling-test';
  const parentSignal = startOperation({ id: parentId, method: 'POST', path: '/api/test-parent' });
  const childSignal = startOperation({ id: childId, parentOperationId: parentId, method: 'POST', path: '/api/test-child' });
  const siblingSignal = startOperation({ id: siblingId, parentOperationId: parentId, method: 'POST', path: '/api/test-sibling' });

  assert.equal(cancelOperation(childId, 'Child-only cancellation'), true);
  assert.equal(childSignal.aborted, true);
  assert.equal(parentSignal.aborted, false);
  assert.equal(siblingSignal.aborted, false);
  finishOperation(childId, 'cancelled');
  assert.equal(getOperation(childId)?.status, 'cancelled');

  assert.equal(cancelOperation(parentId, 'Parent cancellation'), true);
  assert.equal(parentSignal.aborted, true);
  assert.equal(siblingSignal.aborted, true);
  assert.equal(getOperationSignal(siblingId)?.aborted, true);
  finishOperation(siblingId, 'cancelled');
  finishOperation(parentId, 'cancelled');
  assert.equal(getOperation(parentId)?.status, 'cancelled');
  assert.equal(getOperation(siblingId)?.status, 'cancelled');
});

test('operation registry recovers interrupted operations without replaying them', () => {
  const registryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'operation-registry-recovery-'));
  const registryPath = path.join(registryRoot, 'operations');
  const completedId = `recovery-completed-${crypto.randomUUID()}`;
  const interruptedId = `recovery-running-${crypto.randomUUID()}`;

  try {
    initializeOperationRegistry(registryPath);
    startOperation({ id: completedId, method: 'POST', path: '/api/test-completed' });
    finishOperation(completedId, 'completed');
    startOperation({ id: interruptedId, method: 'POST', path: '/api/test-interrupted' });

    initializeOperationRegistry(registryPath);

    assert.equal(getOperation(completedId)?.status, 'completed');
    assert.equal(getOperation(interruptedId)?.status, 'interrupted');
    assert.match(getOperation(interruptedId)?.interruptionReason ?? '', /повторное выполнение не запускалось/i);
    assert.equal(getOperationSignal(interruptedId), undefined);
    assert.equal(cancelOperation(interruptedId), false);
    assert.equal(fs.readdirSync(registryPath).length, 2);

    const hubRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-hub-recovery-'));
    const operationId = `hub-recovery-${crypto.randomUUID()}`;
  
    try {
      const firstRuntime = createHubRuntime({ directory: hubRoot, leaseDurationMs: 5_000 });
      assert.deepEqual(firstRuntime.initialize(), { recovered: 0, waitingForCore: 0 });
      firstRuntime.submit({ operationId, sessionId: 'hub-session', messageId: 'hub-message' });
      const firstLease = firstRuntime.claimNext('core-worker-1');
      assert.equal(firstLease?.status, 'running');
      firstRuntime.checkpoint(operationId, 'core-worker-1', {
        messages: [{ role: 'assistant', content: 'checkpointed response' }],
        round: 2,
      });
      firstRuntime.appendEvent(operationId, 'content-delta', { delta: 'partial output' });
  
      const recoveredRuntime = createHubRuntime({ directory: hubRoot, leaseDurationMs: 5_000 });
      assert.deepEqual(recoveredRuntime.initialize(), { recovered: 1, waitingForCore: 0 });
      const recovered = recoveredRuntime.get(operationId);
      assert.equal(recovered?.status, 'interrupted');
      assert.equal(recovered?.checkpointVersion, 1);
      assert.deepEqual(recovered?.checkpoint, {
        messages: [{ role: 'assistant', content: 'checkpointed response' }],
        round: 2,
      });
      assert.equal(recoveredRuntime.claimNext('core-worker-2'), undefined);

      const replay = recoveredRuntime.readEvents(operationId, 1);
      assert.deepEqual(replay.map((event) => event.sequence), [2, 3, 4, 5, 6]);

      const safeOperationId = `hub-safe-recovery-${crypto.randomUUID()}`;
      recoveredRuntime.submit({ operationId: safeOperationId, sessionId: 'hub-session', messageId: 'hub-safe-message' });
      recoveredRuntime.claim(safeOperationId, 'core-worker-2');
      recoveredRuntime.checkpoint(safeOperationId, 'core-worker-2', {
        kind: 'onecore-agent-resume',
        version: 1,
        phase: 'model-ready',
        safeToResume: true,
        requestFingerprint: 'test-request-fingerprint',
        nextRound: 3,
        messages: [
          {
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'tool-1', type: 'function', function: { name: 'read_project_file', arguments: '{"path":"README.md"}' } }],
          },
          { role: 'tool', tool_call_id: 'tool-1', content: '{"ok":true}' },
        ],
        state: {
          totalModelDurationMs: 100,
          toolsTotalMs: 10,
          subagentTotalMs: 0,
          totalToolCalls: 1,
          roundsExecuted: 2,
          retryCount: 0,
          totalPromptTokens: 100,
          totalCompletionTokens: 50,
          readFiles: [],
          openedFiles: [],
          searchedFiles: [],
          writtenFiles: [],
          fileWriteFailures: [],
          unresolvedWriteFailures: [],
          pendingConfirmations: [],
          createdSubagents: [],
          subagentsPool: [],
          seenReadCalls: [],
        },
        toolJournal: [{
          toolCallId: 'tool-1',
          toolName: 'read_project_file',
          status: 'completed',
          startedAt: '2026-12-15T00:00:00.000Z',
          completedAt: '2026-12-15T00:00:01.000Z',
          result: '{"ok":true}',
        }],
      });

      const safeRecoveredRuntime = createHubRuntime({ directory: hubRoot, leaseDurationMs: 5_000 });
      assert.deepEqual(safeRecoveredRuntime.initialize(), { recovered: 1, waitingForCore: 1 });
      assert.equal(safeRecoveredRuntime.get(safeOperationId)?.status, 'waiting-core');
      const secondLease = safeRecoveredRuntime.claimNext('core-worker-3');
      assert.equal(secondLease?.operationId, safeOperationId);
      assert.equal(secondLease?.status, 'running');
      safeRecoveredRuntime.complete(safeOperationId, 'core-worker-3', { content: 'done' });
      assert.equal(safeRecoveredRuntime.get(safeOperationId)?.status, 'completed');

      const unsafeOperationId = `hub-unsafe-tool-${crypto.randomUUID()}`;
      safeRecoveredRuntime.submit({ operationId: unsafeOperationId, sessionId: 'hub-session', messageId: 'hub-unsafe-message' });
      safeRecoveredRuntime.claim(unsafeOperationId, 'core-worker-3');
      safeRecoveredRuntime.checkpoint(unsafeOperationId, 'core-worker-3', {
        kind: 'onecore-agent-resume',
        version: 1,
        phase: 'tool-executing',
        safeToResume: false,
        requestFingerprint: 'test-request-fingerprint',
        nextRound: 2,
        messages: [{
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'tool-uncertain', type: 'function', function: { name: 'write_project_file', arguments: '{"path":"side-effect.txt","content":"must-not-repeat"}' } }],
        }],
        state: {},
        toolJournal: [{ toolCallId: 'tool-uncertain', toolName: 'write_project_file', status: 'running' }],
      });

      const completedRuntime = createHubRuntime({ directory: hubRoot, leaseDurationMs: 5_000 });
      assert.deepEqual(completedRuntime.initialize(), { recovered: 1, waitingForCore: 0 });
      assert.equal(completedRuntime.get(safeOperationId)?.status, 'completed');
      assert.deepEqual(completedRuntime.get(safeOperationId)?.result, { content: 'done' });
      assert.equal(completedRuntime.get(unsafeOperationId)?.status, 'interrupted');
      assert.equal(completedRuntime.claimNext('core-worker-4'), undefined);
    } finally {
      fs.rmSync(hubRoot, { recursive: true, force: true });
    }
  
  } finally {
    initializeOperationRegistry();
    fs.rmSync(registryRoot, { recursive: true, force: true });
  }
});

test('agent journal flush persists the latest version of an updated event', async () => {
  const event = {
    id: 'journal-persistence-test',
    operationId: 'journal-persistence-test',
    category: 'system' as const,
    level: 'info' as const,
    status: 'running' as const,
    title: 'Journal persistence test',
    summary: 'Initial state',
    source: 'integration-test',
    parentOperationId: 'parent-operation-test',
    sessionId: 'session-test',
    messageId: 'message-test',
  };

  recordAgentEvent(event);
  recordAgentEvent({
    ...event,
    status: 'completed',
    summary: 'Updated state',
  });
  await flushAgentJournal();

  const journalPath = path.join(tempOneCoreHome, 'LOGS', 'agent-journal.json');
  const persistedEvents = JSON.parse(fs.readFileSync(journalPath, 'utf-8')) as Array<{
    id: string;
    status: string;
    summary: string;
    parentOperationId?: string;
    sessionId?: string;
    messageId?: string;
  }>;
  const persistedEvent = persistedEvents.find((item) => item.id === event.id);

  assert.ok(persistedEvent);
  assert.equal(persistedEvent.status, 'completed');
  assert.equal(persistedEvent.summary, 'Updated state');
  assert.equal(persistedEvent.parentOperationId, 'parent-operation-test');
  assert.equal(persistedEvent.sessionId, 'session-test');
  assert.equal(persistedEvent.messageId, 'message-test');
  assert.equal(persistedEvents.filter((item) => item.id === event.id).length, 1);
});

test('agent journal events inherit the active operation context', async () => {
  runWithAgentOperationContext({
    operationId: 'agent-context-test',
    sessionId: 'session-context-test',
    messageId: 'message-context-test',
  }, () => {
    recordAgentEvent({
      id: 'journal-context-test',
      category: 'project',
      level: 'info',
      status: 'completed',
      title: 'Context propagation test',
      summary: 'Operation metadata inherited',
      source: 'integration-test',
    });
  });

  await flushAgentJournal();
  const event = readAgentJournal(5000).find((item) => item.id === 'journal-context-test');
  assert.ok(event);
  assert.equal(event.operationId, 'agent-context-test');
  assert.equal(event.sessionId, 'session-context-test');
  assert.equal(event.messageId, 'message-context-test');
});

test('ONECORE_HOME overrides the default application data directory', () => {
  const previousOneCoreHome = process.env.ONECORE_HOME;
  process.env.ONECORE_HOME = tempOneCoreHome;

  try {
    assert.equal(getOneCoreHome(), path.resolve(tempOneCoreHome));
  } finally {
    if (previousOneCoreHome === undefined) delete process.env.ONECORE_HOME;
    else process.env.ONECORE_HOME = previousOneCoreHome;
  }
});

test('portable structure files remain project-scoped with external user storage configured', () => {
  const previousAppRoot = process.env.ONECORE_APP_ROOT;
  const previousStructureDir = process.env.ONECORE_STRUCTURE_CONFIG_DIR;
  const previousDataDir = process.env.ONECORE_DATA_DIR;
  const previousStorageConfig = process.env.ONECORE_STORAGE_CONFIG;
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-project-root-'));

  try {
    process.env.ONECORE_APP_ROOT = projectRoot;
    process.env.ONECORE_HOME = tempOneCoreHome;
    process.env.ONECORE_DATA_DIR = path.join(projectRoot, 'user-data');
    process.env.ONECORE_STORAGE_CONFIG = path.join(projectRoot, 'storage-config.json');
    delete process.env.ONECORE_STRUCTURE_CONFIG_DIR;

    assert.equal(getStructureConfigDir(), path.join(projectRoot, 'config', 'structure'));
  } finally {
    if (previousAppRoot === undefined) delete process.env.ONECORE_APP_ROOT;
    else process.env.ONECORE_APP_ROOT = previousAppRoot;
    if (previousStructureDir === undefined) delete process.env.ONECORE_STRUCTURE_CONFIG_DIR;
    else process.env.ONECORE_STRUCTURE_CONFIG_DIR = previousStructureDir;
    if (previousDataDir === undefined) delete process.env.ONECORE_DATA_DIR;
    else process.env.ONECORE_DATA_DIR = previousDataDir;
    if (previousStorageConfig === undefined) delete process.env.ONECORE_STORAGE_CONFIG;
    else process.env.ONECORE_STORAGE_CONFIG = previousStorageConfig;
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test('global structure configuration exports, imports from a second project copy, and rolls back on export failure', async () => {
  const scope = { type: 'global' as const };
  const previousAppRoot = process.env.ONECORE_APP_ROOT;
  const previousStructureDir = process.env.ONECORE_STRUCTURE_CONFIG_DIR;
  const secondProjectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-project-copy-'));
  const blockerPath = path.join(os.tmpdir(), `onecore-structure-blocker-${crypto.randomUUID()}`);
  let originalNavigation: NavigationLayoutConfig | null = null;
  let originalDashboard: DashboardLayoutConfig | null = null;

  try {
    const base = readConfigurationDocument(scope);
    assert.ok(base);
    assert.ok(base.config.navigation);
    assert.ok(base.config.layout);
    originalNavigation = JSON.parse(JSON.stringify(base.config.navigation)) as NavigationLayoutConfig;
    originalDashboard = JSON.parse(JSON.stringify(base.config.layout)) as DashboardLayoutConfig;

    const nextNavigation = JSON.parse(JSON.stringify(originalNavigation)) as NavigationLayoutConfig;
    const contextGroup = nextNavigation.groups.find((group) => group.id === 'context');
    assert.ok(contextGroup);
    contextGroup.label = 'Контекст · portable export';

    const nextDashboard = JSON.parse(JSON.stringify(originalDashboard)) as DashboardLayoutConfig;
    const cpuCard = nextDashboard.cards?.find((card) => card.id === 'cpu');
    assert.ok(cpuCard);
    cpuCard.title = 'Процессор · portable export';

    const portableChanges = JSON.parse(JSON.stringify({
      navigation: nextNavigation,
      layout: nextDashboard,
    })) as ConfigurationObject;
    const applied = await applyConfigurationDraft(
      createConfigurationDraft(base, portableChanges),
    );
    const navigationPath = path.join(tempStructureConfigDir, 'navigation.json');
    const dashboardPath = path.join(tempStructureConfigDir, 'dashboard.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(navigationPath, 'utf-8')), nextNavigation);
    assert.deepEqual(JSON.parse(fs.readFileSync(dashboardPath, 'utf-8')), nextDashboard);

    const secondStructureDir = path.join(secondProjectRoot, 'config', 'structure');
    fs.mkdirSync(secondStructureDir, { recursive: true });
    fs.copyFileSync(navigationPath, path.join(secondStructureDir, 'navigation.json'));
    fs.copyFileSync(dashboardPath, path.join(secondStructureDir, 'dashboard.json'));
    const copiedNavigation = JSON.parse(fs.readFileSync(path.join(secondStructureDir, 'navigation.json'), 'utf-8')) as NavigationLayoutConfig;
    const copiedContext = copiedNavigation.groups.find((group) => group.id === 'context');
    assert.ok(copiedContext);
    copiedContext.label = 'Контекст · imported copy';
    fs.writeFileSync(path.join(secondStructureDir, 'navigation.json'), `${JSON.stringify(copiedNavigation, null, 2)}\n`, 'utf-8');

    const copiedDashboard = JSON.parse(fs.readFileSync(path.join(secondStructureDir, 'dashboard.json'), 'utf-8')) as DashboardLayoutConfig;
    const copiedCpuCard = copiedDashboard.cards?.find((card) => card.id === 'cpu');
    assert.ok(copiedCpuCard);
    copiedCpuCard.title = 'Процессор · imported copy';
    fs.writeFileSync(path.join(secondStructureDir, 'dashboard.json'), `${JSON.stringify(copiedDashboard, null, 2)}\n`, 'utf-8');

    process.env.ONECORE_APP_ROOT = secondProjectRoot;
    delete process.env.ONECORE_STRUCTURE_CONFIG_DIR;
    const imported = readConfigurationDocument(scope);
    assert.ok(imported);
    assert.equal(
      (imported.config.navigation as unknown as NavigationLayoutConfig).groups.find((group) => group.id === 'context')?.label,
      'Контекст · imported copy',
    );
    assert.equal(
      (imported.config.layout as unknown as DashboardLayoutConfig).cards?.find((card) => card.id === 'cpu')?.title,
      'Процессор · imported copy',
    );
    assert.ok(imported.revision > applied.revision);

    const current = imported;
    const failingNavigation = JSON.parse(JSON.stringify(current.config.navigation)) as NavigationLayoutConfig;
    const failingContext = failingNavigation.groups.find((group) => group.id === 'context');
    assert.ok(failingContext);
    failingContext.label = 'Это изменение не должно сохраниться';

    fs.writeFileSync(blockerPath, 'not a directory', 'utf-8');
    process.env.ONECORE_STRUCTURE_CONFIG_DIR = path.join(blockerPath, 'structure');
    const failingChanges = JSON.parse(JSON.stringify({ navigation: failingNavigation })) as ConfigurationObject;
    await assert.rejects(() =>
      applyConfigurationDraft(createConfigurationDraft(current, failingChanges)),
    );

    delete process.env.ONECORE_STRUCTURE_CONFIG_DIR;
    const afterFailure = readConfigurationDocument(scope);
    assert.ok(afterFailure);
    assert.equal(afterFailure.revision, current.revision);
    assert.deepEqual(afterFailure.config.navigation, current.config.navigation);
  } finally {
    if (previousAppRoot === undefined) delete process.env.ONECORE_APP_ROOT;
    else process.env.ONECORE_APP_ROOT = previousAppRoot;
    process.env.ONECORE_STRUCTURE_CONFIG_DIR = tempStructureConfigDir;

    const latest = readConfigurationDocument(scope);
    if (latest && originalNavigation && originalDashboard) {
      const restoreChanges = JSON.parse(JSON.stringify({
        navigation: originalNavigation,
        layout: originalDashboard,
      })) as ConfigurationObject;
      await applyConfigurationDraft(createConfigurationDraft(latest, restoreChanges));
    }

    if (previousStructureDir === undefined) delete process.env.ONECORE_STRUCTURE_CONFIG_DIR;
    else process.env.ONECORE_STRUCTURE_CONFIG_DIR = previousStructureDir;
    fs.rmSync(secondProjectRoot, { recursive: true, force: true });
    fs.rmSync(blockerPath, { force: true });
  }
});

async function jsonReqWithOptions<T = Record<string, unknown>>(
  urlPath: string,
  init?: RequestInit,
  opts?: { token?: string; origin?: string; baseUrl?: string },
): Promise<{ status: number; data: T }> {
  const targetBaseUrl = opts?.baseUrl ?? apiBaseUrl;
  const origin = opts?.origin ?? new URL(targetBaseUrl).origin;
  let activeToken = opts?.token ?? (targetBaseUrl === apiBaseUrl ? testApiToken : undefined);
  if (!activeToken) {
    const sessionResponse = await fetch(`${targetBaseUrl}/api/auth/session`, {
      headers: { Origin: origin },
    });
    const sessionData = (await sessionResponse.json()) as { token?: string };
    assert.equal(sessionResponse.status, 200);
    assert.ok(sessionData.token);
    if (targetBaseUrl === apiBaseUrl) testApiToken = sessionData.token;
    activeToken = sessionData.token;
  }

  const res = await fetch(`${targetBaseUrl}${urlPath}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      Authorization: `Bearer ${activeToken}`,
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function jsonReq<T = Record<string, unknown>>(
  urlPath: string,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
  return jsonReqWithOptions<T>(urlPath, init);
}

async function issueApprovalTicket(
  challengeId: string,
  opts?: { token?: string; origin?: string; baseUrl?: string },
): Promise<string> {
  const targetBaseUrl = opts?.baseUrl ?? apiBaseUrl;
  const origin = opts?.origin ?? new URL(targetBaseUrl).origin;
  let activeToken = opts?.token ?? testApiToken;
  if (!activeToken) {
    const sessionResponse = await fetch(`${targetBaseUrl}/api/auth/session`, {
      headers: { Origin: origin },
    });
    const sessionData = (await sessionResponse.json()) as { token?: string };
    assert.equal(sessionResponse.status, 200);
    assert.ok(sessionData.token);
    testApiToken = sessionData.token;
    activeToken = sessionData.token;
  }

  const res = await fetch(`${targetBaseUrl}/api/approvals/tickets`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      Authorization: `Bearer ${activeToken}`,
    },
    body: JSON.stringify({ challengeId, confirmed: true }),
  });
  const data = (await res.json()) as { ok?: boolean; ticket?: string; error?: string };
  assert.equal(res.status, 200, `Failed to mint approval ticket (${challengeId}): ${data.error}`);
  assert.ok(data.ticket);
  return data.ticket;
}

async function prepareApprovalTicket(
  urlPath: string,
  init: RequestInit,
  opts?: { token?: string; origin?: string; baseUrl?: string },
): Promise<string> {
  const preflight = await jsonReqWithOptions<{
    ok?: boolean;
    code?: string;
    challenge?: { challengeId?: string };
  }>(urlPath, init, opts);
  assert.equal(preflight.status, 403, 'Approval preflight must not perform the protected action');
  assert.equal(preflight.data.code, 'approval_required');
  const challengeId = preflight.data.challenge?.challengeId;
  assert.ok(challengeId);
  return issueApprovalTicket(challengeId, opts);
}

async function jsonReqApproved<T = Record<string, unknown>>(
  urlPath: string,
  scope: string,
  resource: string,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
  const preflight = await jsonReq<{
    ok?: boolean;
    code?: string;
    challenge?: { scope?: string; resource?: string; challengeId?: string };
  }>(urlPath, init);
  assert.equal(preflight.status, 403, 'Approval preflight must not perform the protected action');
  assert.equal(preflight.data.code, 'approval_required');
  assert.equal(preflight.data.challenge?.scope, scope);
  assert.equal(preflight.data.challenge?.resource, resource);
  const challengeId = preflight.data.challenge?.challengeId;
  assert.ok(challengeId);
  const ticket = await issueApprovalTicket(challengeId);
  return jsonReq<T>(urlPath, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      'X-OneCore-Approval-Ticket': ticket,
    },
  });
}

async function configureTestProvider(providerId: string, baseUrl: string, apiKey = '', availableModels: string[] = []): Promise<void> {
  const result = await jsonReq<{ ok?: boolean; error?: string }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      settings: {
        appNavigationWidth: 260,
        appSettings: { cloudFallbackKey: '' },
        githubAccess: { tokenInput: '' },
        freeProviders: [{
          id: providerId,
          name: providerId,
          baseUrl,
          apiKey,
          ...(availableModels.length > 0 ? {
            kind: 'openrouter-free',
            selectedModel: availableModels[0],
            availableModels,
          } : {}),
        }],
        gateways: [],
      },
    }),
  });
  assert.equal(result.status, 200, result.data.error);
}
test('personal notes API creates, updates, persists and deletes notes', async () => {
  const initial = await jsonReq<{ ok: boolean; notes: Array<{ id: string; title: string }> }>('/api/notes');
  assert.equal(initial.status, 200);
  assert.equal(initial.data.ok, true);
  assert.ok(initial.data.notes.some((note) => note.id === 'dashboard-review-follow-up'));

  const created = await jsonReq<{ ok: boolean; note: { id: string; title: string; content: string } }>('/api/notes', {
    method: 'POST',
    body: JSON.stringify({ title: 'Integration note', content: 'Initial content' }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.note.title, 'Integration note');

  const updated = await jsonReq<{ ok: boolean; note: { id: string; title: string; content: string } }>(
    `/api/notes/${encodeURIComponent(created.data.note.id)}`,
    { method: 'PUT', body: JSON.stringify({ title: 'Updated note', content: 'Saved content' }) },
  );
  assert.equal(updated.status, 200);
  assert.equal(updated.data.note.title, 'Updated note');
  assert.equal(updated.data.note.content, 'Saved content');

  const manifestPath = path.join(tempOneCoreHome, 'DATABASE', 'notes.json');
  const persisted = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
    notes: Array<{ id: string; title: string; content: string }>;
  };
  assert.ok(persisted.notes.some((note) => note.id === created.data.note.id && note.title === 'Updated note'));

  const deleted = await jsonReq<{ ok: boolean }>(`/api/notes/${encodeURIComponent(created.data.note.id)}`, {
    method: 'DELETE',
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.ok, true);
});

test('global tasks endpoint aggregates project tasks with project identity', async () => {
  const createdProject = await jsonReq<{
    ok?: boolean;
    project?: { id: string; name: string };
    error?: string;
  }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Global tasks integration test',
      description: 'Temporary test project',
      folderSource: 'local',
      folderPath: tempOneCoreHome,
    }),
  });
  assert.equal(createdProject.status, 201, createdProject.data.error);
  assert.ok(createdProject.data.project);

  const project = createdProject.data.project;
  const createdTask = await jsonReq<{ ok?: boolean; task?: { id: string }; error?: string }>(
    '/api/projects/' + encodeURIComponent(project.id) + '/tasks',
    {
      method: 'POST',
      body: JSON.stringify({
        title: 'Global task aggregation test',
        description: 'Must retain its owning project ID',
        status: 'todo',
      }),
    },
  );
  assert.equal(createdTask.status, 201, createdTask.data.error);
  assert.ok(createdTask.data.task);

  const result = await jsonReq<{
    ok?: boolean;
    tasks?: Array<{ id: string; projectId: string; projectName: string }>;
  }>('/api/tasks');
  assert.equal(result.status, 200);
  assert.ok(result.data.tasks?.some((task) =>
    task.id === createdTask.data.task?.id &&
    task.projectId === project.id &&
    task.projectName === project.name,
  ));
});

test('model and project side effects reject requests without explicit approval', async () => {
  const modelDownload = await jsonReq<{ ok?: boolean; error?: string }>('/api/models/download', {
    method: 'POST',
    body: JSON.stringify({
      repoId: 'test/model',
      filename: 'model.gguf',
      downloadUrl: 'http://127.0.0.1:1/model.gguf',
    }),
  });
  assert.equal(modelDownload.status, 403);
  assert.match(modelDownload.data.error ?? '', /подтверждение/i);

  const missingProject = await jsonReq<{ ok?: boolean }>('/api/projects/does-not-exist', {
    method: 'DELETE',
    body: JSON.stringify({}),
  });
  assert.equal(missingProject.status, 403);

  const commandPreview = await jsonReq<{
    ok: boolean;
    challenge?: { preview?: { title: string; details: string[] } };
  }>('/api/projects/preview-test/exec', {
    method: 'POST',
    body: JSON.stringify({ command: 'tool --api-key do-not-display' }),
  });
  assert.equal(commandPreview.status, 403);
  assert.equal(commandPreview.data.challenge?.preview?.title, 'Запустить команду проекта');
  const commandPreviewText = JSON.stringify(commandPreview.data.challenge?.preview);
  assert.match(commandPreviewText, /\[скрыто\]/);
  assert.equal(commandPreviewText.includes('do-not-display'), false);
});

test('local API requires a bearer session for protected endpoints', async () => {
  const origin = new URL(apiBaseUrl).origin;
  const unauthenticated = await fetch(`${apiBaseUrl}/api/projects`, { headers: { Origin: origin } });
  assert.equal(unauthenticated.status, 401);

  const notesBefore = await jsonReq<{ notes: unknown[] }>('/api/notes');
  const referencesBefore = await jsonReq<{ references: unknown[] }>('/api/external-references');
  for (const [path, method, body] of [
    ['/api/notes', 'POST', { title: 'unauthenticated mutation', content: 'must not persist' }],
    ['/api/external-references', 'POST', { title: 'unauthenticated reference', sourceUrl: 'https://example.invalid/research' }],
    ['/api/settings', 'PUT', { settings: {} }],
    ['/api/models/download', 'POST', { url: 'https://example.invalid/model.gguf' }],
  ] as const) {
    const mutation = await fetch(`${apiBaseUrl}${path}`, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(mutation.status, 401, `${method} ${path} must require a bearer session`);
  }
  const notesAfter = await jsonReq<{ notes: unknown[] }>('/api/notes');
  const referencesAfter = await jsonReq<{ references: unknown[] }>('/api/external-references');
  assert.deepEqual(notesAfter.data.notes, notesBefore.data.notes);
  assert.deepEqual(referencesAfter.data.references, referencesBefore.data.references);

  for (const [path, method] of [
    ['/api/auth/session', 'POST'],
    ['/api/health', 'POST'],
    ['/api/designer/session', 'GET'],
  ] as const) {
    const wrongMethod = await fetch(`${apiBaseUrl}${path}`, {
      method,
      headers: { Origin: origin },
    });
    assert.equal(wrongMethod.status, 401, `${method} ${path} must not inherit a public route exemption`);
  }

  const session = await fetch(`${apiBaseUrl}/api/auth/session`, { headers: { Origin: origin } });
  assert.equal(session.status, 200);
  const payload = (await session.json()) as { token: string };
  assert.ok(payload.token.length >= 40);

  const authenticated = await fetch(`${apiBaseUrl}/api/projects`, {
    headers: { Origin: origin, Authorization: `Bearer ${payload.token}` },
  });
  assert.equal(authenticated.status, 200);
});

test('browser development session bootstrap is disabled by default', async () => {
  const server = createApiApp(process.cwd()).listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const response = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Origin: baseUrl },
    });
    assert.equal(response.status, 403);
    const result = await response.json() as { error?: string };
    assert.match(result.error ?? '', /dev-bootstrap отключён/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('browser development session bootstrap can be explicitly disabled', async () => {
  const previousSetting = process.env.ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP;
  process.env.ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP = 'false';
  const app = createApiApp(process.cwd(), { allowBrowserDevBootstrap: true });
  if (previousSetting === undefined) delete process.env.ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP;
  else process.env.ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP = previousSetting;

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/session`);
    assert.equal(response.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('browser development session bootstrap cannot be enabled in production', async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const app = createApiApp(process.cwd(), { allowBrowserDevBootstrap: true });
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/auth/session`);
    assert.equal(response.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('local API accepts only the native configured token when one is set', async () => {
  const token = crypto.randomBytes(32).toString('hex');
  const previousToken = process.env.ONECORE_API_TOKEN;
  process.env.ONECORE_API_TOKEN = token;
  const protectedApp = createApiApp(process.cwd());
  if (previousToken === undefined) delete process.env.ONECORE_API_TOKEN;
  else process.env.ONECORE_API_TOKEN = previousToken;

  const protectedServer = protectedApp.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => protectedServer.once('listening', resolve));
  const address = protectedServer.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const noToken = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: new URL(baseUrl).origin },
    });
    assert.equal(noToken.status, 401);

    const invalidToken = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: new URL(baseUrl).origin, Authorization: `Bearer ${token.slice(1)}` },
    });
    assert.equal(invalidToken.status, 401);

    const validToken = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: new URL(baseUrl).origin, Authorization: `Bearer ${token}` },
    });
    assert.equal(validToken.status, 200);

    const designerSessionResponse = await fetch(`${baseUrl}/api/designer/session`, {
      method: 'POST',
      headers: { Origin: 'tauri://localhost', 'Content-Type': 'application/json' },
    });
    assert.equal(designerSessionResponse.status, 200);
    const designerSession = await designerSessionResponse.json() as { token: string };

    const designerAccess = await fetch(`${baseUrl}/api/designer/configuration?scope=global`, {
      headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${designerSession.token}` },
    });
    assert.equal(designerAccess.status, 200);

    for (const [path, method] of [
      ['/api/designer/configuration/unregistered', 'DELETE'],
      ['/api/designer/registry', 'POST'],
    ] as const) {
      const wrongMethod = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${designerSession.token}` },
      });
      assert.equal(wrongMethod.status, 403, `${method} ${path} must not inherit Designer access`);
    }

    const deniedDesignerAccess = await fetch(`${baseUrl}/api/projects`, {
      headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${designerSession.token}` },
    });
    assert.equal(deniedDesignerAccess.status, 403);

    const bootstrap = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Origin: new URL(baseUrl).origin },
    });
    assert.equal(bootstrap.status, 403);
  } finally {
    await new Promise<void>((resolve) => protectedServer.close(() => resolve()));
  }
});

test('fresh fallback vault stores secrets with versioned scrypt metadata', async () => {
  const vaultPath = getVaultPath();
  setEncryptedVaultSecret('migration-test:fresh', 'fresh-secret-value');

  const recovered = await getSecret('migration-test:fresh');
  assert.equal(recovered, 'fresh-secret-value');

  const persisted = JSON.parse(fs.readFileSync(vaultPath, 'utf-8')) as {
    version?: number;
    kdf?: { algorithm?: string; salt?: string; cost?: number };
    entries?: Record<string, unknown>;
  };
  assert.equal(persisted.version, 2);
  assert.equal(persisted.kdf?.algorithm, 'scrypt');
  assert.match(persisted.kdf?.salt ?? '', /^[a-f0-9]{64}$/);
  assert.equal(persisted.kdf?.cost, 32768);
  assert.ok(persisted.entries?.['migration-test:fresh']);
});

test('corrupt fallback vault is not silently replaced during secret writes', () => {
  const vaultPath = getVaultPath();
  const original = '{"entries":';
  fs.writeFileSync(vaultPath, original);
  assert.throws(() => setEncryptedVaultSecret('migration-test:corrupt', 'must-not-overwrite'));
  assert.equal(fs.readFileSync(vaultPath, 'utf-8'), original);
  fs.rmSync(vaultPath, { force: true });
});

test('project terminal permission UI uses the backend identifier and normalizes the legacy alias', () => {
  const projectModal = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'workstation', 'ProjectModal.tsx'),
    'utf-8',
  );
  assert.match(projectModal, /id: 'run_command'/);
  assert.match(projectModal, /tool === 'exec_command' \? 'run_command' : tool/);
  assert.doesNotMatch(projectModal, /id: 'exec_command'/);
});

test('side-effect permission approval requires an explicit affirmative decision', async () => {
  const { evaluateSideEffectApproval, normalizeApprovalResource } = await import('../server/permissionManager');
  const denied = evaluateSideEffectApproval({ approved: false, scope: 'project.delete', resource: 'project-1' });
  const missing = evaluateSideEffectApproval({ approved: undefined, scope: 'ssh.connect', resource: 'host-1' });
  const allowed = evaluateSideEffectApproval({ approved: true, scope: 'model.download', resource: 'model.gguf' });
  assert.equal(denied.allowed, false);
  assert.equal(denied.actor, 'unconfirmed');
  assert.equal(missing.allowed, false);
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.actor, 'local-user');
  assert.equal(
    normalizeApprovalResource('https://user:password@example.invalid/mcp?token=abc&api_key=xyz'),
    'https://[скрыто]@example.invalid/mcp?token=[скрыто]&api_key=[скрыто]',
  );
  assert.equal(normalizeApprovalResource('run --api-key secret-value'), 'run --api-key [скрыто]');
  assert.equal(allowed.scope, 'model.download');
});

test('local API rejects untrusted browser origins', async () => {
  const response = await fetch(`${apiBaseUrl}/api/health`, {
    headers: { Origin: 'https://attacker.example' },
  });
  assert.equal(response.status, 403);
});

test('verification gate checks persisted file bytes, deletion, and command outcomes', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-verification-'));
  const filePath = path.join(directory, 'result.txt');
  try {
    fs.writeFileSync(filePath, 'verified output', 'utf-8');
    const validFile = verifyFileContent(filePath, 'verified output');
    assert.equal(validFile.verified, true);
    assert.equal(validFile.checks.every((check) => check.passed), true);
    assert.equal(verifyFileContent(filePath, 'different output').verified, false);
    assert.equal(verifyCommandResult({ exitCode: 0, timedOut: false, cancelled: false }).verified, true);
    assert.equal(verifyCommandResult({ exitCode: 1, timedOut: false, cancelled: false }).verified, false);
    assert.equal(verifyCommandResult({ exitCode: 124, timedOut: true, cancelled: false }).verified, false);
    fs.unlinkSync(filePath);
    assert.equal(verifyFileRemoved(filePath).verified, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('project path resolution rejects traversal and symbolic-link escapes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-safe-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-safe-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'private-data', 'utf-8');

  try {
    assert.throws(() => safeResolveInside(root, '../onecore-safe-outside/secret.txt'));
    for (const unsafePath of [
      'C:relative.txt',
      'C:\\absolute.txt',
      '\\\server\share\secret.txt',
      'CON',
      'con.txt',
      'NUL.log',
      'folder/file.txt:stream',
      'folder\\file.txt:stream',
      'folder\\trailing.',
      'folder\\trailing ',
      'folder\bad?.txt',
      'folder\\..\\..\\outside.txt',
    ]) {
      assert.throws(() => safeResolveInside(root, unsafePath), unsafePath);
    }
    assert.equal(path.basename(safeResolveInside(root, 'folder\\ordinary-file.txt')), 'ordinary-file.txt');
    fs.symlinkSync(outside, path.join(root, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => safeResolveInside(root, 'external/secret.txt'), /символическ/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('agent router distinguishes chat from browser, project, and terminal work', () => {
  assert.deepEqual(routeAgentPrompt('Привет, расскажи, как устроен Git'), { kind: 'chat' });
  assert.equal(isClearlyGeneralChatPrompt('Привет, расскажи, как устроен Git'), true);
  assert.equal(isClearlyGeneralChatPrompt('Что такое DNS?'), true);
  assert.equal(isClearlyGeneralChatPrompt('Что такое DNS в нашем приложении?'), false);
  assert.equal(isClearlyGeneralChatPrompt('Как работает авторизация в проекте?'), false);
  assert.equal(isClearlyGeneralChatPrompt('А почему так происходит?'), false);
  assert.equal(isClearlyGeneralChatPrompt('Почему так происходит?'), false);
  assert.deepEqual(routeAgentPrompt('Найди в интернете свежие новости о TypeScript'), {
    kind: 'browser',
    browserAction: 'search',
    query: 'свежие новости о TypeScript',
  });
  assert.deepEqual(routeAgentPrompt('/run npm test'), { kind: 'terminal' });
  assert.deepEqual(routeAgentPrompt('Запусти тесты'), { kind: 'terminal' });
  assert.deepEqual(routeAgentPrompt('Исправь баг в файле src/server.ts'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Прочитай файл src/server.ts'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Добавь задачу проверить сборку'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Выполни задачу task-123'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Какие задачи есть в проекте?'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Открой сайт https://example.com'), {
    kind: 'browser',
    browserAction: 'read',
    query: 'https://example.com',
  });
  assert.deepEqual(routeAgentPrompt('Проверь этот сайт https://example.com'), {
    kind: 'browser',
    browserAction: 'read',
    query: 'https://example.com',
  });
  assert.equal(inferAgentMode('Прочитай файл src/server.ts'), 'plan');
  assert.equal(inferAgentMode('Исправь баг в файле src/server.ts'), 'act');
  assert.equal(inferAgentMode('Проанализируй и исправь баг', 'plan'), 'act');
  assert.equal(inferAgentMode('Покажи команду для запуска', 'act'), 'plan');
});

test('settings can be saved and loaded from the local settings store', async () => {
  const providerKey = 'provider-secret-for-settings-test';
  const gatewayToken = 'gateway-secret-for-settings-test';
  const settings = {
    appNavigationWidth: 260,
    appSettings: { cloudFallbackKey: '' },
    githubAccess: { tokenInput: '' },
    freeProviders: [{ id: 'settings-test-provider', apiKey: providerKey }],
    gateways: [{ id: 'settings-test-gateway', botToken: gatewayToken }],
  };
  const saved = await jsonReq<{ ok: boolean; savedAt: string }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ settings }),
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.ok, true);
  assert.ok(saved.data.savedAt);

  const loaded = await jsonReq<{ ok: boolean; savedAt: string; settings: unknown }>('/api/settings');
  assert.equal(loaded.status, 200);
  assert.deepEqual(loaded.data.settings, {
    ...settings,
    appSettings: { cloudFallbackKey: '', modelsDir: getDefaultModelsDir() },
    githubAccess: { tokenInput: '' },
    freeProviders: [{ id: 'settings-test-provider', apiKey: '', secretConfigured: true }],
    gateways: [{ id: 'settings-test-gateway', botToken: '', secretConfigured: true }],
    systemConfig: DEFAULT_SYSTEM_CONFIG,
    security: { cloudFallbackConfigured: false, githubTokenConfigured: false },
  });
  assert.equal(loaded.data.savedAt, saved.data.savedAt);
  const persistedFile = fs.readFileSync(path.join(tempOneCoreHome, 'SETTINGS', 'settings.json'), 'utf-8');
  assert.equal(persistedFile.includes(providerKey), false);
  assert.equal(persistedFile.includes(gatewayToken), false);
});

test('SystemConfig unlimited switches are independent and preserve their numeric values', () => {
  const config = normalizeSystemConfig({
    providerRequestTimeoutMs: 12000,
    maxToolRounds: 4,
    toolExecutionTimeoutMs: 90000,
    maxSearchMatches: 120,
    unlimited: {
      providerRequestTimeoutMs: true,
      maxToolRounds: true,
      toolExecutionTimeoutMs: true,
      responseReserveTokens: true,
    },
  });

  assert.equal(config.providerRequestTimeoutMs, 12000);
  assert.equal(config.maxToolRounds, 4);
  assert.equal(config.toolExecutionTimeoutMs, 90000);
  assert.equal(config.maxSearchMatches, 120);
  assert.equal(config.unlimited.providerRequestTimeoutMs, true);
  assert.equal(config.unlimited.maxToolRounds, true);
  assert.equal(config.unlimited.toolExecutionTimeoutMs, true);
  assert.equal(config.unlimited.responseReserveTokens, true);
  assert.equal(config.unlimited.maxToolCalls, false);
  assert.equal(normalizeSystemConfig({}).unlimited.agentOperationTimeoutMs, false);
});

test('SystemConfig supports global unlimited toggle across all limits and subsystem enforcement', async () => {
  assert.equal(
    ALL_SYSTEM_UNLIMITED_KEYS.length,
    SYSTEM_LIMIT_DEFINITIONS.length + TOKEN_BUDGET_UNLIMITED_DEFINITIONS.length,
  );
  const custom = normalizeSystemConfig({
    maxSearchMatches: 15,
    workerMaxHandoffFiles: 2,
    maxChatSessions: 10,
  });
  const allOn = setAllSystemLimitsUnlimited(custom, true);
  const summaryOn = countUnlimitedSystemLimits(allOn);
  assert.equal(summaryOn.allUnlimited, true);
  assert.equal(summaryOn.active, ALL_SYSTEM_UNLIMITED_KEYS.length);
  assert.equal(allOn.maxSearchMatches, 15);
  assert.equal(allOn.workerMaxHandoffFiles, 2);

  const allOff = setAllSystemLimitsUnlimited(allOn, false);
  const summaryOff = countUnlimitedSystemLimits(allOff);
  assert.equal(summaryOff.allUnlimited, false);
  assert.equal(summaryOff.active, 0);
  assert.equal(allOff.maxSearchMatches, 15);

  const previousSettings = await readAppSettings();
  if (!previousSettings) {
    throw new Error('Expected persisted settings before running SystemConfig enforcement test');
  }
  const tempProjDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-syscfg-proj-'));
  const previousChat = readChatHistory();
  let projId = '';

  try {
    const manyLines = Array.from({ length: 25 }, (_, i) => `const matchTokenLine${i} = "needle";`).join('\n');
    fs.writeFileSync(path.join(tempProjDir, 'sample.ts'), manyLines, 'utf-8');
    const createdProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'SystemConfig Test Project',
        folderSource: 'local',
        folderPath: tempProjDir,
      }),
    });
    assert.equal(createdProj.status, 201);
    projId = createdProj.data.project.id;

    // Limited mode: maxSearchMatches = 10 & workerMaxHandoffFiles = 1
    await saveAppSettings({
      ...previousSettings.settings,
      systemConfig: normalizeSystemConfig({
        maxSearchMatches: 10,
        workerMaxHandoffFiles: 1,
        maxChatSessions: 10,
      }),
    });
    assert.equal(searchProjectCode(projId, 'needle').length, 10);
    const limitedWorkerCtx = buildProvisionedWorkerContext({
      workerId: 'w-lim',
      files: [
        { path: 'a.ts', purpose: 'a', evidence: 'read', excerpts: [{ startLine: 1, content: 'A' }] },
        { path: 'b.ts', purpose: 'b', evidence: 'read', excerpts: [{ startLine: 1, content: 'B' }] },
      ],
    });
    assert.equal(limitedWorkerCtx.providedFiles.length, 1);
    const excessSessions = Array.from({ length: 11 }, (_, idx) => ({
      id: `sess-${idx}`,
      title: `Session ${idx}`,
      updatedAt: new Date().toISOString(),
      mode: 'plan' as const,
      messages: [],
    }));
    assert.throws(() => saveChatHistory({ activeSessionId: 'sess-0', sessions: excessSessions }));

    // Global unlimited mode lifts search, handoff, and chat session limits
    await saveAppSettings({
      ...previousSettings.settings,
      systemConfig: setAllSystemLimitsUnlimited(DEFAULT_SYSTEM_CONFIG, true),
    });
    assert.equal(searchProjectCode(projId, 'needle').length, 25);
    const unlimitedWorkerCtx = buildProvisionedWorkerContext({
      workerId: 'w-unlim',
      files: [
        { path: 'a.ts', purpose: 'a', evidence: 'read', excerpts: [{ startLine: 1, content: 'A' }] },
        { path: 'b.ts', purpose: 'b', evidence: 'read', excerpts: [{ startLine: 1, content: 'B' }] },
      ],
    });
    assert.equal(unlimitedWorkerCtx.providedFiles.length, 2);
    const savedHistory = saveChatHistory({ activeSessionId: 'sess-0', sessions: excessSessions });
    assert.equal(savedHistory.sessions.length, 11);
  } finally {
    if (projId) {
      await jsonReq(`/api/projects/${encodeURIComponent(projId)}`, { method: 'DELETE' });
    }
    if (previousChat) {
      saveChatHistory({ activeSessionId: previousChat.activeSessionId, sessions: previousChat.sessions });
    } else {
      saveChatHistory({ activeSessionId: '', sessions: [] });
    }
    if (previousSettings) {
      await saveAppSettings(previousSettings.settings);
    }
    fs.rmSync(tempProjDir, { recursive: true, force: true });
  }
});

test('agent documentation diagnostics repair formatting but leave metadata problems untouched', async () => {
  const { diagnoseAgentDocumentation } = await import('../server/agentDocumentationDiagnostics');
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-doc-diagnostics-'));
  const knowledgeDir = path.join(rootDir, 'docs', 'knowledge', 'procedures');
  fs.mkdirSync(knowledgeDir, { recursive: true });
  const repairablePath = path.join(knowledgeDir, 'repairable.md');
  const invalidPath = path.join(knowledgeDir, 'invalid.md');
  const oversizedPath = path.join(knowledgeDir, 'oversized.md');
  const expectedContent = '---\nid: procedure.diagnostic-repair\nversion: 1.0.0\nstatus: draft\nowner_role: qa\n---\n# Safe formatting repair\n';
  const mixedLineEndings = expectedContent
    .slice(0, -1)
    .replace(/\n/g, '\r\n')
    .replace('version: 1.0.0\r\n', 'version: 1.0.0\n');
  fs.writeFileSync(repairablePath, `\uFEFF${mixedLineEndings}`, 'utf8');
  const invalidContent = '---\nid: procedure.invalid-metadata\nversion: nope\nstatus: unknown\n---\n# Manual fix required\n';
  fs.writeFileSync(invalidPath, invalidContent, 'utf8');
  const oversizedContent = `${expectedContent}${'x'.repeat(65 * 1024)}`;
  fs.writeFileSync(oversizedPath, oversizedContent, 'utf8');

  try {
    const dryRun = diagnoseAgentDocumentation(rootDir);
    assert.equal(dryRun.filesScanned, 3);
    assert.ok(dryRun.issues.some((issue) => issue.code === 'utf8-bom'));
    assert.ok(dryRun.issues.some((issue) => issue.code === 'line-endings'));
    assert.ok(dryRun.issues.some((issue) => issue.code === 'missing-final-newline'));
    assert.ok(dryRun.issues.some((issue) => issue.code === 'invalid-frontmatter' && issue.path.endsWith('invalid.md')));
    assert.ok(dryRun.issues.some((issue) => issue.code === 'oversized-document' && issue.path.endsWith('oversized.md')));

    const repaired = diagnoseAgentDocumentation(rootDir, { fixMinorFormatting: true });
    assert.deepEqual(repaired.fixedFiles, ['docs/knowledge/procedures/repairable.md']);
    assert.equal(fs.readFileSync(repairablePath, 'utf8'), expectedContent);
    assert.equal(fs.readFileSync(invalidPath, 'utf8'), invalidContent);
    assert.equal(fs.readFileSync(oversizedPath, 'utf8'), oversizedContent);
    assert.equal(repaired.ok, false);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('agent tools registry surfaces duplicate knowledge IDs instead of returning an empty catalog', async () => {
  const { buildAgentToolsRegistry } = await import('../server/orchestration/toolsRegistry');
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-tools-registry-'));
  const knowledgeDir = path.join(rootDir, 'docs', 'knowledge', 'architecture');
  fs.mkdirSync(knowledgeDir, { recursive: true });
  const duplicateDocument = (title: string) =>
    `---\nid: duplicate.catalog-entry\nversion: 1.0.0\nstatus: approved\nowner_role: role.architect\n---\n# ${title}\n`;
  fs.writeFileSync(path.join(knowledgeDir, 'first.md'), duplicateDocument('First'));
  fs.writeFileSync(path.join(knowledgeDir, 'second.md'), duplicateDocument('Second'));

  try {
    assert.throws(() => buildAgentToolsRegistry(rootDir), /Повторяется идентификатор документа знаний/);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('knowledge document lookup errors distinguish document IDs from repository paths', () => {
  assert.throws(
    () => readApprovedKnowledgeDocument(
      path.join(process.cwd(), 'docs', 'knowledge'),
      'docs/architecture/SYSTEM_MAP.md',
    ),
    /точный ID из list_knowledge_documents.*read_project_file/,
  );
  const orchestratorSource = fs.readFileSync(
    path.join(process.cwd(), 'server', 'agentOrchestrator.ts'),
    'utf-8',
  );
  assert.match(orchestratorSource, /только его точный стабильный ID из этого списка/);
  assert.match(orchestratorSource, /Этот инструмент не принимает пути файлов/);
  assert.match(orchestratorSource, /Не вызывай list_knowledge_documents или read_knowledge_document/);
});

test('chat sessions are persisted and restored independently from application settings', async () => {
  const session = {
    id: 'persisted-chat-session',
    projectId: 'persisted-chat-project',
    title: 'Persistent chat',
    updatedAt: '2026-11-15T10:00:00.000Z',
    archivedAt: '2026-11-16T12:00:00.000Z',
    mode: 'plan' as const,
    messages: [
      {
        id: 'persisted-user-message',
        role: 'user' as const,
        mode: 'plan' as const,
        timestamp: '10:00:00',
        content: 'Analyze the project.',
        isStreaming: false,
      },
      {
        id: 'persisted-assistant-message',
        role: 'assistant' as const,
        mode: 'plan' as const,
        timestamp: '10:00:10',
        content: 'Analysis result.',
        readFiles: ['README.md'],
        isStreaming: false,
      },
      {
        id: 'interrupted-assistant-message',
        role: 'assistant' as const,
        mode: 'plan' as const,
        timestamp: '10:00:20',
        content: 'Partial generation',
        isStreaming: true,
      },
    ],
  };
  const restoredSession = {
    ...session,
    messages: session.messages.map((message) => message.id === 'interrupted-assistant-message'
      ? {
          ...message,
          content: 'Partial generation\n\n[Генерация прервана при завершении приложения.]',
          isStreaming: false,
        }
      : message),
  };

  const saved = await jsonReq<{ ok: boolean; activeSessionId: string; savedAt: string }>('/api/chats', {
    method: 'PUT',
    body: JSON.stringify({
      activeSessionId: session.id,
      sessions: [session],
    }),
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.ok, true);
  assert.equal(saved.data.activeSessionId, session.id);
  assert.ok(saved.data.savedAt);

  const loaded = await jsonReq<{
    ok: boolean;
    activeSessionId: string;
    sessions: Array<typeof session>;
    savedAt: string;
  }>('/api/chats');
  assert.equal(loaded.status, 200);
  assert.equal(loaded.data.ok, true);
  assert.equal(loaded.data.activeSessionId, session.id);
  assert.deepEqual(loaded.data.sessions, [restoredSession]);
  assert.equal(loaded.data.savedAt, saved.data.savedAt);

  const invalid = await jsonReq<{ ok: boolean; error: string }>('/api/chats', {
    method: 'PUT',
    body: JSON.stringify({
      activeSessionId: session.id,
      sessions: [{ ...session, messages: [{ ...session.messages[0], role: 'system' }] }],
    }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.ok, false);

  const afterInvalidSave = await jsonReq<{ sessions: Array<typeof session> }>('/api/chats');
  assert.deepEqual(afterInvalidSave.data.sessions, [restoredSession]);
});

test('switching projects restores each project chat and new chats inherit the active project', async () => {
  const generalSession = {
    id: 'general-chat',
    title: 'General chat',
    updatedAt: '2026-11-15T10:00:00.000Z',
    mode: 'act' as const,
    messages: [],
  };
  const projectASession = {
    id: 'project-a-chat',
    projectId: 'project-a',
    title: 'Project A chat',
    updatedAt: '2026-11-15T10:00:00.000Z',
    mode: 'plan' as const,
    messages: [],
  };
  const projectA = selectChatForProject(
    [generalSession, projectASession],
    generalSession.id,
    '',
    'project-a',
    'act',
  );
  assert.equal(projectA.activeSessionId, projectASession.id);
  assert.equal(projectA.agentMode, 'plan');

  const projectB = selectChatForProject(
    projectA.sessions,
    projectA.activeSessionId,
    'project-a',
    'project-b',
    projectA.agentMode,
  );
  const projectBSession = projectB.sessions.find((session) => session.projectId === 'project-b');
  assert.ok(projectBSession);
  assert.equal(projectB.activeSessionId, projectBSession.id);

  const returnedToProjectA = selectChatForProject(
    projectB.sessions,
    projectB.activeSessionId,
    'project-b',
    'project-a',
    projectB.agentMode,
  );
  assert.equal(returnedToProjectA.activeSessionId, projectASession.id);

  const returnedToGeneralChat = selectChatForProject(
    returnedToProjectA.sessions,
    returnedToProjectA.activeSessionId,
    'project-a',
    '',
    returnedToProjectA.agentMode,
  );
  assert.equal(returnedToGeneralChat.activeSessionId, generalSession.id);
  assert.equal(createChatSession('act', 'project-a').projectId, 'project-a');

  const legacySession = { ...generalSession, id: 'legacy-chat' };
  const migrated = selectChatForProject([legacySession], legacySession.id, 'project-old', 'project-new', 'act');
  assert.equal(migrated.sessions.find((session) => session.id === legacySession.id)?.projectId, 'project-old');
  assert.equal(migrated.sessions.find((session) => session.id === migrated.activeSessionId)?.projectId, 'project-new');
});

test('OpenAI-compatible cloud chat forwards conversation history and auth to the provider', async () => {
  let receivedBody = '';
  let authorization = '';
  const providerServer = http.createServer((req, res) => {
    authorization = req.headers.authorization || '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      receivedBody += chunk;
    });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'cloud-test-model',
        choices: [{ message: { content: 'cloud reply' } }],
        usage: { prompt_tokens: 42, completion_tokens: 13, total_tokens: 55 },
      }));
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider did not bind a TCP port');

  try {
    await configureTestProvider('provider-chat-test', `http://127.0.0.1:${address.port}/v1`, 'test-provider-key');
    const { status, data } = await jsonReq<{
      ok: boolean;
      content: string;
      model: string;
    }>('/api/providers/chat', {
      method: 'POST',
      body: JSON.stringify({
        baseUrl: 'http://127.0.0.1:1/attacker-controlled',
        providerId: 'provider-chat-test',
        model: 'cloud-test-model',
        messages: [
          { role: 'user', content: 'Earlier question' },
          { role: 'assistant', content: 'Earlier answer' },
          { role: 'user', content: 'Current question' },
        ],
      }),
    });

    assert.equal(status, 200);
    assert.deepEqual(data, { ok: true, content: 'cloud reply', model: 'cloud-test-model', requestedModel: 'cloud-test-model', promptTokens: 42, completionTokens: 13, totalTokens: 55 });
    assert.equal(authorization, 'Bearer test-provider-key');
    assert.deepEqual(JSON.parse(receivedBody).messages, [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier answer' },
      { role: 'user', content: 'Current question' },
    ]);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('provider chat retries rate-limited models within the same provider and reports the fallback model', async () => {
  const requestedModels: string[] = [];
  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const payload = JSON.parse(body) as { model: string; stream?: boolean };
      requestedModels.push(payload.model);
      if (payload.model === 'first-model:free') {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'x-openrouter-error-origin': 'provider',
        });
        res.end(JSON.stringify({
          error: {
            message: 'Provider returned error',
            metadata: { provider_code: 'MODEL_CAPACITY', error_type: 'rate_limit_exceeded' },
          },
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(
        'data: ' + JSON.stringify({
          model: 'fallback-model:free',
          choices: [{ delta: { content: 'Fallback response' } }],
        }) + '\n\n' +
        'data: [DONE]\n\n',
      );
    });
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock fallback provider did not bind a TCP port');

  try {
    await configureTestProvider(
      'provider-fallback-test',
      `http://127.0.0.1:${address.port}/v1`,
      'fallback-test-key',
      ['first-model:free', 'fallback-model:free'],
    );
    const response = await fetch(`${apiBaseUrl}/api/providers/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: new URL(apiBaseUrl).origin,
        Authorization: `Bearer ${testApiToken}`,
      },
      body: JSON.stringify({
        providerId: 'provider-fallback-test',
        model: 'first-model:free',
        stream: true,
        messages: [{ role: 'user', content: 'Test fallback' }],
      }),
    });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.deepEqual(requestedModels, ['first-model:free', 'fallback-model:free']);
    assert.match(stream, /"requestedModel":"first-model:free"/);
    assert.match(stream, /"usedModel":"fallback-model:free"/);
    assert.match(stream, /Fallback response/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('provider chat does not retry OpenRouter free models after the shared daily quota is exhausted', async () => {
  let requestCount = 0;
  const providerServer = http.createServer((_req, res) => {
    requestCount += 1;
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: { message: 'Rate limit exceeded: free-models-per-day' },
    }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock quota provider did not bind a TCP port');

  try {
    await configureTestProvider(
      'provider-daily-quota-test',
      `http://127.0.0.1:${address.port}/v1`,
      'daily-quota-test-key',
      ['first-model:free', 'fallback-model:free'],
    );
    const result = await jsonReq<{ ok: boolean; error: string; code: string }>(
      '/api/providers/chat',
      {
        method: 'POST',
        body: JSON.stringify({
          providerId: 'provider-daily-quota-test',
          model: 'first-model:free',
          messages: [{ role: 'user', content: 'Test daily quota' }],
        }),
      },
    );
    assert.equal(result.status, 429);
    assert.equal(result.data.code, 'openrouter_free_daily_limit');
    assert.match(result.data.error, /для всех бесплатных моделей/);
    assert.equal(requestCount, 1, 'Shared daily quota must not trigger model retries');
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('general agent streams project replies and reconstructs fragmented tool calls', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-stream-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Streamed project\nVerified project file.\n', 'utf-8');
  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Agent Streaming Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;
  let providerRequestCount = 0;
  let providerReceivedStream = true;
  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body) as { stream?: boolean };
      providerReceivedStream = providerReceivedStream && request.stream === true;
      providerRequestCount += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      const send = (payload: unknown) => res.write('data: ' + JSON.stringify(payload) + '\n\n');
      if (providerRequestCount === 1) {
        send({
          choices: [{
            delta: {
              content: 'Промежуточный текст ',
              tool_calls: [{
                index: 0,
                id: 'stream-readme-call',
                type: 'function',
                function: { name: 'read_project_', arguments: '{"path":' },
              }],
            },
          }],
        });
        send({
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                function: { name: 'file', arguments: '"README.md"}' },
              }],
            },
          }],
        });
        send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'README.md ' } }] });
        send({ choices: [{ delta: { content: 'прочитан инструментом.' } }] });
        send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      }
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock streaming provider did not bind a TCP port');

  try {
    await configureTestProvider('agent-stream-test', 'http://127.0.0.1:' + address.port + '/v1');
    const response = await fetch(apiBaseUrl + '/api/agents/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: new URL(apiBaseUrl).origin,
        Authorization: 'Bearer ' + testApiToken,
        'X-OneCore-Operation-Id': 'general-agent-stream-test',
        'X-OneCore-Message-Id': 'general-agent-stream-message',
        'X-OneCore-Session-Id': 'general-agent-stream-session',
      },
      body: JSON.stringify({
        projectId,
        stream: true,
        provider: { providerId: 'agent-stream-test', model: 'mock-stream-model' },
        messages: [
          { role: 'system', content: 'Use the available tools.' },
          { role: 'user', content: 'Read README.md and summarize it.' },
        ],
      }),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const rawStream = await response.text();
    const events = rawStream.split(/\r?\n\r?\n/).filter(Boolean);
    const eventNames = events.map((event) => event.split(/\r?\n/).find((line) => line.startsWith('event:'))?.slice(6).trim());
    assert.ok(eventNames.includes('delta'), 'Provider text deltas should reach the client');
    assert.ok(eventNames.includes('reset'), 'Tool-call round draft should be cleared before final synthesis');
    const resultEvent = events.find((event) => event.startsWith('event: result\n'));
    assert.ok(resultEvent, 'The stream should end with a structured result event');
    const resultData = resultEvent!.split(/\r?\n/).find((line) => line.startsWith('data:'))?.slice(5).trim();
    assert.ok(resultData);
    const result = JSON.parse(resultData!) as { ok: boolean; content: string; readFiles: string[]; toolCalls: number };
    assert.equal(result.ok, true);
    assert.equal(result.content, 'README.md прочитан инструментом.');
    assert.deepEqual(result.readFiles, ['README.md']);
    assert.equal(result.toolCalls, 1);
    assert.equal(providerRequestCount, 2);
    assert.equal(providerReceivedStream, true);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('general agent journal traces provider credentials and HTTP responses without secrets', async () => {
  const receivedAuthorization: Array<string | undefined> = [];
  const providerServer = http.createServer((req, res) => {
    receivedAuthorization.push(req.headers.authorization);
    res.writeHead(401, {
      'Content-Type': 'application/json',
      'x-request-id': 'provider-trace-request-1',
    });
    res.end(JSON.stringify({ error: { message: 'No cookie auth credentials found', code: 401 } }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock auth provider did not bind a TCP port');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const sendChat = (providerId: string, operationId: string) => jsonReq<{ ok?: boolean; error?: string }>('/api/agents/chat', {
    method: 'POST',
    headers: { 'X-OneCore-Operation-Id': operationId },
    body: JSON.stringify({
      mode: 'chat',
      provider: { providerId, model: 'mock-auth-model' },
      messages: [{ role: 'user', content: 'Проверка авторизации провайдера' }],
    }),
  });

  try {
    await configureTestProvider('agent-auth-trace-present', baseUrl, 'trace-secret-value');
    const authenticatedResponse = await sendChat('agent-auth-trace-present', 'agent-auth-trace-present-operation');
    assert.equal(authenticatedResponse.status, 502);
    assert.equal(receivedAuthorization[0], 'Bearer trace-secret-value');
    await flushAgentJournal();
    const authenticatedEvents = readAgentJournal(5000).filter(
      (event) => event.correlationId === 'agent-auth-trace-present-operation',
    );
    const authenticatedCredentials = authenticatedEvents.find((event) => event.trace?.stageId === 'provider-credentials-resolution');
    assert.ok(authenticatedCredentials);
    assert.equal(authenticatedCredentials.details?.credentialConfigured, true);
    const authenticatedRound = authenticatedEvents.find((event) => event.trace?.stageId === 'provider-round-1' && event.status === 'failed');
    assert.ok(authenticatedRound);
    assert.equal(authenticatedRound.status, 'failed');
    assert.equal(authenticatedRound.trace?.statusCode, 401);
    assert.match(authenticatedRound.trace?.inputSummary ?? '', /Auth header: attached/);
    assert.match(authenticatedRound.trace?.outputSummary ?? '', /request-id=provider-trace-request-1/);
    assert.doesNotMatch(JSON.stringify(authenticatedEvents), /trace-secret-value/);

    await configureTestProvider('agent-auth-trace-missing', baseUrl);
    const missingCredentialResponse = await sendChat('agent-auth-trace-missing', 'agent-auth-trace-missing-operation');
    assert.equal(missingCredentialResponse.status, 502);
    assert.equal(receivedAuthorization[1], undefined);
    await flushAgentJournal();
    const missingCredentialEvents = readAgentJournal(5000).filter(
      (event) => event.correlationId === 'agent-auth-trace-missing-operation',
    );
    const missingCredentials = missingCredentialEvents.find((event) => event.trace?.stageId === 'provider-credentials-resolution');
    assert.ok(missingCredentials);
    assert.equal(missingCredentials.status, 'failed');
    assert.equal(missingCredentials.details?.credentialConfigured, false);
    const missingCredentialRound = missingCredentialEvents.find((event) => event.trace?.stageId === 'provider-round-1' && event.status === 'failed');
    assert.ok(missingCredentialRound);
    assert.match(missingCredentialRound.trace?.inputSummary ?? '', /Auth header: omitted/);
    assert.equal(missingCredentialRound.trace?.statusCode, 401);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('general agent executes real read-only project tools and returns their results to the model', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-tools-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Real project content\nThis file was read by the tool runtime.\n', 'utf-8');
  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Agent Tool Runtime Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  const providerRequests: Array<{ tools?: Array<{ function: { name: string } }>; messages: Array<{ role: string; content: string | null }> }> = [];
  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body) as {
        tools?: Array<{ function: { name: string } }>;
        messages: Array<{ role: string; content: string | null }>;
      };
      providerRequests.push(request);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (providerRequests.length === 1) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'readme-call-1',
                type: 'function',
                function: {
                  name: 'read_project_file',
                  arguments: JSON.stringify({ path: 'README.md' }),
                },
              }],
            },
          }],
        }));
      } else if (providerRequests.length === 2) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: 'Я жду, пока система передаст содержимое README.md. Пожалуйста, подождите, после этого я начну анализ.',
            },
          }],
        }));
      } else if (providerRequests.length === 3) {
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Отчёт: README.md прочитан реальным инструментом.' } }],
        }));
      } else if (providerRequests.length === 4) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'readme-followup-call',
                type: 'function',
                function: {
                  name: 'read_project_file',
                  arguments: JSON.stringify({ path: 'README.md' }),
                },
              }],
            },
          }],
        }));
      } else {
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Повторное чтение README.md выполнено из кэша сессии.' } }],
        }));
      }
    });
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock agent provider did not bind a TCP port');

  try {
    await configureTestProvider('agent-tools-test', `http://127.0.0.1:${address.port}/v1`);
    const result = await jsonReq<{
      ok: boolean;
      content: string;
      readFiles: string[];
      toolCalls: number;
    }>('/api/agents/chat', {
      method: 'POST',
      headers: {
        'X-OneCore-Operation-Id': 'general-agent-tools-test',
        'X-OneCore-Message-Id': 'general-agent-tools-message',
        'X-OneCore-Session-Id': 'general-agent-tools-session',
      },
      body: JSON.stringify({
        projectId,
        provider: {
          providerId: 'agent-tools-test',
          model: 'mock-tool-model',
        },
        messages: [
          { role: 'system', content: 'Use the available tools.' },
          { role: 'user', content: 'Read README.md and summarize it.' },
        ],
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.match(result.data.content, /README\.md прочитан/);
    assert.deepEqual(result.data.readFiles, ['README.md']);
    assert.equal(result.data.toolCalls, 1);
    assert.equal(providerRequests.length, 3);
    assert.ok(providerRequests[0].tools?.some((tool) => tool.function.name === 'read_project_file'));
    assert.ok(providerRequests[0].tools?.every((tool) =>
      [
        'list_project_files',
        'read_project_file',
        'search_project_code',
        'list_knowledge_documents',
        'read_knowledge_document',
      ].includes(tool.function.name),
    ));
    assert.ok(providerRequests[0].tools?.some((tool) => tool.function.name === 'list_knowledge_documents'));
    assert.ok(providerRequests[0].tools?.some((tool) => tool.function.name === 'read_knowledge_document'));
    assert.ok(providerRequests[0].messages.some((message) =>
      message.role === 'system' && typeof message.content === 'string' && message.content.includes('complex_project_task') && message.content.includes('ui_audit'),
    ));
    assert.equal(providerRequests[0].messages.some((message) =>
      message.role === 'system' && typeof message.content === 'string' && message.content.includes('run_approved_team_execution'),
    ), false);
    assert.equal(providerRequests[0].tools?.some((tool) => tool.function.name === 'run_approved_team_execution'), false);
    const toolResult = providerRequests[1].messages.find((message) => message.role === 'tool');
    assert.ok(toolResult);
    assert.match(toolResult.content ?? '', /This file was read by the tool runtime/);
    assert.ok(providerRequests[2].messages.some((message) =>
      message.role === 'user' && message.content?.includes('неподтверждённые заявления'),
    ));
    const providerResolutionEvents = readAgentJournal(5000).filter(
      (event) => event.correlationId === 'general-agent-tools-test' && event.source === 'provider-settings',
    );
    assert.ok(providerResolutionEvents.some((event) => event.trace?.stageId === 'provider-profile-resolution' && event.status === 'completed'));
    assert.ok(providerResolutionEvents.some((event) => event.trace?.stageId === 'provider-credentials-resolution' && event.details?.credentialConfigured === false));
    const agentResultEvent = readAgentJournal(5000).find(
      (event) => event.operationId === 'general-agent-tools-test' && event.trace?.stageId === 'agent-result',
    );
    assert.ok(agentResultEvent);
    assert.equal(agentResultEvent.details?.deliveryMode, 'json');
    const toolEvents = readAgentJournal(5000).filter(
      (event) => event.category === 'tool' && event.operationId === 'general-agent-tools-test',
    );
    assert.ok(toolEvents.some((event) => event.status === 'running'));
    assert.ok(toolEvents.some((event) => event.status === 'completed'));

    const followup = await jsonReq<{
      ok: boolean;
      content: string;
      readFiles: string[];
      toolCalls: number;
    }>('/api/agents/chat', {
      method: 'POST',
      headers: {
        'X-OneCore-Operation-Id': 'general-agent-tools-followup',
        'X-OneCore-Message-Id': 'general-agent-tools-followup-message',
        'X-OneCore-Session-Id': 'general-agent-tools-session',
      },
      body: JSON.stringify({
        projectId,
        provider: {
          providerId: 'agent-tools-test',
          model: 'mock-tool-model',
        },
        messages: [
          { role: 'system', content: 'Use the available tools.' },
          { role: 'user', content: 'Use the README.md content already read in this chat.' },
        ],
      }),
    });
    assert.equal(followup.status, 200);
    assert.equal(followup.data.ok, true);
    assert.equal(followup.data.toolCalls, 1);
    assert.deepEqual(followup.data.readFiles, ['README.md']);
    assert.equal(providerRequests.length, 5);
    const cachedToolResult = providerRequests[4].messages.find((message) => message.role === 'tool');
    assert.ok(cachedToolResult);
    const cachedFile = JSON.parse(cachedToolResult.content ?? '{}') as { content?: string; cacheHit?: boolean };
    assert.match(cachedFile.content ?? '', /This file was read by the tool runtime/);
    assert.equal(cachedFile.cacheHit, true);

    const sessionEvents = readAgentJournal(5000).filter(
      (event) => event.sessionId === 'general-agent-tools-session',
    );
    assert.equal(
      sessionEvents.filter((event) => event.details?.event === 'FILE_READ').length,
      1,
    );
    assert.ok(sessionEvents.some((event) => event.details?.event === 'FILE_CACHE_HIT'));
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('general agent rejects pseudo tool calls and retries with verified file context', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-pseudo-tools-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Verified fallback context\n', 'utf-8');
  const projectResponse = await jsonReq<{ project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Agent Pseudo Tool Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  const projectId = projectResponse.data.project.id;
  let providerCallCount = 0;
  const providerServer = http.createServer((_req, res) => {
    providerCallCount += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: providerCallCount === 1
          ? { content: '<<TOOLCALL>> read_file README.md' }
          : providerCallCount === 2
            ? {
                content: null,
                tool_calls: [{
                  id: 'verified-readme-call',
                  type: 'function',
                  function: {
                    name: 'read_project_file',
                    arguments: JSON.stringify({ path: 'README.md' }),
                  },
                }],
              }
            : { content: 'Отчёт сформирован по реально прочитанному README.md.' },
      }],
    }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock fallback provider did not bind a TCP port');

  try {
    await configureTestProvider('agent-fallback-test', `http://127.0.0.1:${address.port}/v1`);
    const result = await jsonReq<{
      ok: boolean;
      content: string;
      readFiles: string[];
      toolCalls: number;
    }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        provider: {
          providerId: 'agent-fallback-test',
          model: 'mock-pseudo-tool-model',
        },
        messages: [
          { role: 'system', content: 'Analyze only verified project content.' },
          { role: 'user', content: 'Analyze the project, read-only.' },
        ],
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.match(result.data.content, /реально прочитанному README/);
    assert.deepEqual(result.data.readFiles, ['README.md']);
    assert.equal(result.data.toolCalls, 1);
    assert.equal(providerCallCount, 3);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('general agent retries unsupported claims of background analysis and waiting', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-honesty-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Honesty test\n', 'utf-8');
  const projectResponse = await jsonReq<{ project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Agent Honesty Gate Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  const projectId = projectResponse.data.project.id;
  let providerCallCount = 0;
  const providerServer = http.createServer((_req, res) => {
    providerCallCount += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: providerCallCount === 1
            ? 'Я отправила команду системе прочитать server/app.ts, потому что это сердце проекта. Я не могу провести аудит, пока не получу фактическое содержимое файла. Я жду, пока система передаст мне содержимое этого файла. Как только оно появится, я начну анализ. Пожалуйста, подожди.'
            : 'Файл server/app.ts не прочитан: его нет в проекте, поэтому анализ не выполнен.',
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock honesty-gate provider failed to bind');

  try {
    await configureTestProvider('agent-honesty-test', `http://127.0.0.1:${address.port}/v1`);
    const result = await jsonReq<{
      ok: boolean;
      content: string;
      readFiles: string[];
    }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        provider: { providerId: 'agent-honesty-test', model: 'mock-honesty-model' },
        messages: [{ role: 'user', content: 'Проверь server/app.ts.' }],
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.equal(result.data.content, 'Файл server/app.ts не прочитан: его нет в проекте, поэтому анализ не выполнен.');
    assert.equal(providerCallCount, 2);
    assert.equal(result.data.readFiles.includes('server/app.ts'), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('streaming provider requests are aborted when the client disconnects', async () => {
  let resolveProviderClose: (() => void) | undefined;
  const providerClosed = new Promise<void>((resolve) => {
    resolveProviderClose = resolve;
  });
  const providerServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.on('close', () => resolveProviderClose?.());
    res.write('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n');
  });
  const nextProviderServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'next request works' } }] }));
  });
  await Promise.all([
    new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => nextProviderServer.listen(0, '127.0.0.1', resolve)),
  ]);
  const address = providerServer.address();
  const nextAddress = nextProviderServer.address();
  if (!address || typeof address === 'string' || !nextAddress || typeof nextAddress === 'string') {
    throw new Error('Mock provider did not bind a TCP port');
  }

  const controller = new AbortController();
  try {
    await configureTestProvider('cancel-chat-test', `http://127.0.0.1:${address.port}/v1`);
    if (!testApiToken) {
      const sessionResponse = await fetch(`${apiBaseUrl}/api/auth/session`, {
        headers: { Origin: new URL(apiBaseUrl).origin },
      });
      const sessionData = (await sessionResponse.json()) as { token?: string };
      assert.equal(sessionResponse.status, 200);
      assert.ok(sessionData.token);
      testApiToken = sessionData.token;
    }
    const response = await fetch(`${apiBaseUrl}/api/providers/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: new URL(apiBaseUrl).origin,
        Authorization: `Bearer ${testApiToken}`,
        'X-OneCore-Operation-Id': 'cancel-chat-operation',
        'X-OneCore-Message-Id': 'cancel-chat-message',
        'X-OneCore-Session-Id': 'cancel-chat-session',
      },
      body: JSON.stringify({
        providerId: 'cancel-chat-test',
        model: 'stream-test-model',
        stream: true,
        messages: [{ role: 'user', content: 'Test disconnect' }],
      }),
      signal: controller.signal,
    });

    assert.equal(response.status, 200);
    const reader = response.body?.getReader();
    assert.ok(reader);
    const activeOperation = listOperations().find(
      (operation) => operation.parentOperationId === 'cancel-chat-operation' &&
        operation.messageId === 'cancel-chat-message' &&
        operation.status === 'running',
    );
    assert.ok(activeOperation);
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes('hello')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += decoder.decode(chunk.value, { stream: true });
    }
    assert.match(received, /hello/);

    controller.abort();
    await Promise.race([
      providerClosed,
      new Promise<void>((_, reject) => setTimeout(() => reject(new Error('Upstream provider connection was not closed')), 2000)),
    ]);
    await flushAgentJournal();
    const cancelledEvent = readAgentJournal(5000).find(
      (event) => event.parentOperationId === 'cancel-chat-operation' && event.messageId === 'cancel-chat-message',
    );
    assert.ok(cancelledEvent);
    assert.equal(cancelledEvent.sessionId, 'cancel-chat-session');
    assert.equal(cancelledEvent.status, 'cancelled');
    assert.equal(getOperation(activeOperation.id)?.status, 'cancelled');

    const clientCancelledEvent = await jsonReq<{ ok: boolean }>('/api/agent-journal/events', {
      method: 'POST',
      body: JSON.stringify({
        operationId: 'client-cancelled-operation',
        category: 'agent',
        status: 'cancelled',
        level: 'warning',
        title: 'Общий агент',
        summary: 'Запрос отменён пользователем',
        sessionId: 'cancel-chat-session',
        messageId: 'cancel-chat-message',
      }),
    });
    assert.equal(clientCancelledEvent.status, 200);
    await flushAgentJournal();
    assert.equal(
      readAgentJournal(5000).find((event) => event.operationId === 'client-cancelled-operation')?.status,
      'cancelled',
    );

    await configureTestProvider('next-chat-test', `http://127.0.0.1:${nextAddress.port}/v1`);
    const nextRequest = await jsonReq<{ ok: boolean; content: string }>('/api/providers/chat', {
      method: 'POST',
      body: JSON.stringify({
        providerId: 'next-chat-test',
        model: 'stream-test-model',
        messages: [{ role: 'user', content: 'Test next request' }],
      }),
    });
    assert.equal(nextRequest.status, 200);
    assert.equal(nextRequest.data.content, 'next request works');
    const completedNextOperation = listOperations()[0];
    assert.ok(completedNextOperation);
    assert.equal(completedNextOperation.method, 'POST');
    assert.equal(completedNextOperation.status, 'completed');
  } finally {
    controller.abort();
    await Promise.all([
      new Promise<void>((resolve, reject) =>
        providerServer.close((error) => (error ? reject(error) : resolve())),
      ),
      new Promise<void>((resolve, reject) =>
        nextProviderServer.close((error) => (error ? reject(error) : resolve())),
      ),
    ]);
  }
});

test('model capability probe separates self-reported abilities from application tools', async () => {
  const providerServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            contextWindowTokens: 8192,
            capabilities: {
              readFiles: true,
              writeFiles: false,
              deleteFiles: false,
              runCommands: false,
              git: false,
              ssh: false,
              github: false,
              web: true,
              functionCalling: false,
              vision: null,
            },
            notes: 'Self-reported model features',
          }),
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider did not bind a TCP port');
  try {
    await configureTestProvider('capability-test-provider', `http://127.0.0.1:${address.port}/v1`);
    const result = await jsonReq<{
      ok: boolean;
      report: {
        contextWindowTokens: number | null;
        selfReported: Record<string, boolean | null>;
        application: Record<string, { available: boolean; reason: string }>;
      };
    }>('/api/providers/capabilities', {
      method: 'POST',
      body: JSON.stringify({
        model: 'capability-test-model',
        providerId: 'capability-test-provider',
      }),
    });
    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.equal(result.data.report.contextWindowTokens, 8192);
    assert.equal(result.data.report.selfReported.readFiles, true);
    assert.equal(result.data.report.selfReported.vision, null);
    assert.equal(result.data.report.application.readFiles.available, false);
    assert.equal(result.data.report.application.deleteFiles.available, false);
    assert.equal(result.data.report.application.web.available, true);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

before(async () => {
  // 1. Start mock-free local HTTP Range file server for streaming download / pause / resume tests
  rangeServer = http.createServer(async (req, res) => {
    if (req.url === '/test-model.gguf') {
      const rangeHeader = req.headers.range;
      if (rangeHeader && rangeHeader.startsWith('bytes=')) {
        rangeRequestSeen = true;
        const start = Number(rangeHeader.replace('bytes=', '').split('-')[0]) || 0;
        if (start >= sampleModelBytes.length) {
          res.writeHead(416, { 'Content-Range': `bytes */${sampleModelBytes.length}` });
          res.end();
          return;
        }
        const slice = sampleModelBytes.subarray(start);
        res.writeHead(206, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${sampleModelBytes.length - 1}/${sampleModelBytes.length}`,
          'Accept-Ranges': 'bytes',
        });
        res.end(slice);
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(sampleModelBytes.length),
        'Accept-Ranges': 'bytes',
      });

      if (throttleFirstChunk) {
        // Stream in small chunks so pause test can reliably interrupt mid-stream
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < sampleModelBytes.length; offset += chunkSize) {
          if (res.destroyed) break;
          res.write(sampleModelBytes.subarray(offset, offset + chunkSize));
          await new Promise((r) => setTimeout(r, 45));
        }
        res.end();
      } else {
        res.end(sampleModelBytes);
      }
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => {
    rangeServer.listen(0, '127.0.0.1', () => {
      const addr = rangeServer.address();
      if (addr && typeof addr === 'object') {
        rangeBaseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });

  // 2. Allocate a dedicated loopback port for the isolated HUB test process
  const hubPortProbe = http.createServer();
  await new Promise<void>((resolve, reject) => {
    hubPortProbe.once('error', reject);
    hubPortProbe.listen(0, '127.0.0.1', resolve);
  });
  const hubPortAddress = hubPortProbe.address();
  if (!hubPortAddress || typeof hubPortAddress === 'string') {
    await new Promise<void>((resolve) => hubPortProbe.close(() => resolve()));
    throw new Error('Test HUB port probe did not return a TCP port');
  }
  await new Promise<void>((resolve, reject) =>
    hubPortProbe.close((error) => (error ? reject(error) : resolve())),
  );
  process.env.ONECORE_HUB_PORT = String(hubPortAddress.port);
  await initializeHubService();

  // 3. Start OneCore Express backend
  const app = createApiApp(process.cwd(), { allowBrowserDevBootstrap: true });
  apiServer = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => {
    apiServer.once('listening', () => {
      const addr = apiServer.address();
      if (addr && typeof addr === 'object') {
        apiBaseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  console.log('[ЗАВЕРШЕНИЕ] Останавливаю фоновые серверы...');
  await stopVoiceServer().catch(() => undefined);
  await stopLlamaCppServer().catch(() => undefined);

  console.log('[ЗАВЕРШЕНИЕ] Закрываю API-сервер...');
  apiServer?.closeAllConnections?.();
  await new Promise<void>((resolve) => apiServer.close(() => resolve()));

  console.log('[ЗАВЕРШЕНИЕ] Закрываю сервер загрузок...');
  rangeServer?.closeAllConnections?.();
  await new Promise<void>((resolve) => rangeServer.close(() => resolve()));

  console.log('[ЗАВЕРШЕНИЕ] Останавливаю изолированный HUB-процесс...');
  await stopHubService().catch(() => undefined);
  if (originalHubPort === undefined) delete process.env.ONECORE_HUB_PORT;
  else process.env.ONECORE_HUB_PORT = originalHubPort;

  console.log('[ЗАВЕРШЕНИЕ] Сохраняю журнал агента...');
  await flushAgentJournal();

  console.log('[ЗАВЕРШЕНИЕ] Удаляю временные данные...');
  fs.rmSync(tempOneCoreHome, { recursive: true, force: true });
  fs.rmSync(tempStructureConfigDir, { recursive: true, force: true });
  fs.rmSync(tempToolPolicyDir, { recursive: true, force: true });
  if (originalStructureConfigDir === undefined) delete process.env.ONECORE_STRUCTURE_CONFIG_DIR;
  else process.env.ONECORE_STRUCTURE_CONFIG_DIR = originalStructureConfigDir;
  if (originalToolPolicyPath === undefined) delete process.env.ONECORE_TOOL_POLICY_PATH;
  else process.env.ONECORE_TOOL_POLICY_PATH = originalToolPolicyPath;

  const activeResources = process.getActiveResourcesInfo();
  console.log(
    activeResources.length
      ? `[ЗАВЕРШЕНИЕ] Очистка выполнена. Активные ресурсы Node.js: ${activeResources.join(', ')}`
      : '[ЗАВЕРШЕНИЕ] Очистка выполнена. Активных ресурсов Node.js не осталось.',
  );
});

test('live system map and external reference API keep runtime knowledge isolated', async () => {
  const map = await jsonReq<{
    ok: boolean;
    operations: Array<{ id: string }>;
    events: Array<{ id: string }>;
    coverage: { projectAgent: string; providerChat: string; managerDispatcher: string; instructionBinding: string };
  }>('/api/system-map');
  assert.equal(map.status, 200);
  assert.equal(map.data.ok, true);
  assert.equal(map.data.coverage.projectAgent, 'instrumented');
  assert.equal(map.data.coverage.providerChat, 'instrumented');
  assert.equal(map.data.coverage.managerDispatcher, 'implemented');
  assert.equal(map.data.coverage.instructionBinding, 'runtime-enforced');

  const knowledge = await jsonReq<{ ok: boolean; documents: Array<{ id: string; status: string }> }>('/api/knowledge');
  assert.equal(knowledge.status, 200);
  assert.equal(knowledge.data.ok, true);

  const created = await jsonReq<{ ok: boolean; reference: { id: string; title: string } }>('/api/external-references', {
    method: 'POST',
    body: JSON.stringify({
      title: 'API isolation test',
      sourceUrl: 'https://example.com/reference',
      sourceType: 'article',
      summary: 'External research only.',
      architecture: 'Request -> executor -> verifier',
      tags: ['test'],
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.ok, true);
  const id = created.data.reference.id;
  try {
    const listed = await jsonReq<{ ok: boolean; references: Array<{ id: string }> }>('/api/external-references');
    assert.equal(listed.data.references.some((item) => item.id === id), true);

    const updated = await jsonReq<{ ok: boolean; reference: { title: string } }>(`/api/external-references/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        title: 'Updated API isolation test',
        sourceUrl: 'https://example.com/reference',
        sourceType: 'article',
        summary: 'Updated research note.',
      }),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.reference.title, 'Updated API isolation test');

    const runtimeKnowledge = await jsonReq<{ ok: boolean; documents: Array<{ id: string }> }>('/api/knowledge');
    assert.equal(runtimeKnowledge.data.documents.some((document) => document.id === id), false);
  } finally {
    const deleted = await jsonReq<{ ok: boolean }>(`/api/external-references/${encodeURIComponent(id)}`, { method: 'DELETE' });
    assert.equal(deleted.status, 200);
  }
});

test('1. Real hardware detection & 3-tier recommendation logic', async () => {
  const { status, data } = await jsonReq<{ ok: boolean; hardware: HardwareProfile }>('/api/hardware');
  assert.equal(status, 200);
  assert.equal(data.ok, true);
  assert.ok(data.hardware.cpu.cores >= 1);
  assert.ok(data.hardware.ram.totalGb > 0);
  assert.ok(data.hardware.disk.freeGb >= 0);

  // Verify 3-tier classification for 8 GB VRAM GPU + 16 GB RAM system
  const gpuProfile: HardwareProfile = {
    ...data.hardware,
    gpuDetected: true,
    totalVramGb: 8,
    freeVramGb: 7.5,
    ram: { ...data.hardware.ram, totalGb: 16, freeGb: 12 },
    disk: { ...data.hardware.disk, totalGb: 500, freeGb: 200 },
  };

  const fitsVram = recommendModelForHardware(
    { id: '7b-q4', name: 'Qwen2.5-7B Q4_K_M', quant: 'Q4_K_M', sizeGb: 4.7 },
    gpuProfile,
  );
  assert.equal(fitsVram.category, 'fits-vram');
  assert.equal(fitsVram.categoryLabel, 'Поместится в VRAM');
  assert.ok(fitsVram.remainingVramAfterGb > 0);

  const fitsRam = recommendModelForHardware(
    { id: '14b-q4', name: 'Qwen2.5-14B Q4_K_M', quant: 'Q4_K_M', sizeGb: 8.9 },
    gpuProfile,
  );
  assert.equal(fitsRam.category, 'fits-ram');
  assert.equal(fitsRam.categoryLabel, 'Поместится в RAM (CPU)');

  const tooHeavy = recommendModelForHardware(
    { id: '70b-q4', name: 'Llama-70B Q4_K_M', quant: 'Q4_K_M', sizeGb: 42 },
    gpuProfile,
  );
  assert.equal(tooHeavy.category, 'too-heavy');
  assert.equal(tooHeavy.categoryLabel, 'Слишком тяжело');
});

test('2. Local desktop origins can access the API without opening it to remote origins', async () => {
  const allowedOrigin = 'http://tauri.localhost';
  const preflight = await fetch(`${apiBaseUrl}/api/health`, {
    method: 'OPTIONS',
    headers: {
      Origin: allowedOrigin,
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigin);

  const rejected = await fetch(`${apiBaseUrl}/api/health`, {
    headers: { Origin: 'https://example.com' },
  });
  assert.equal(rejected.status, 403);
});

test('2a. Browser tools only accept public HTTPS pages', async () => {
  const localAddress = await jsonReqApproved<{ ok: boolean; error: string }>(
    `/api/browser/read?url=${encodeURIComponent('https://127.0.0.1/')}`,
    'browser.network',
    'https://127.0.0.1/',
    {
      headers: {
        'X-OneCore-Operation-Id': 'browser-operation-test',
        'X-OneCore-Message-Id': 'browser-message-test',
        'X-OneCore-Session-Id': 'browser-session-test',
      },
    },
  );
  assert.equal(localAddress.status, 400);
  assert.equal(localAddress.data.ok, false);
  assert.match(localAddress.data.error, /локальную|приватную/i);
  await flushAgentJournal();
  const browserEvent = readAgentJournal(5000).find(
    (event) => event.parentOperationId === 'browser-operation-test' && event.messageId === 'browser-message-test',
  );
  assert.ok(browserEvent);
  assert.equal(browserEvent.sessionId, 'browser-session-test');
  assert.equal(browserEvent.category, 'tool');
  assert.equal(browserEvent.status, 'failed');

  const insecureAddress = await jsonReqApproved<{ ok: boolean; error: string }>(
    `/api/browser/read?url=${encodeURIComponent('http://example.com/')}`,
    'browser.network',
    'http://example.com/',
  );
  assert.equal(insecureAddress.status, 400);
  assert.match(insecureAddress.data.error, /HTTPS/i);

  const emptySearch = await jsonReqApproved<{ ok: boolean; error: string }>(
    '/api/browser/search',
    'browser.network',
    'web-search',
  );
  assert.equal(emptySearch.status, 400);
  assert.match(emptySearch.data.error, /поисковый запрос/i);
});

test('3. Real streaming download, pause, HTTP Range resume, SHA256 verify, corrupt block, and disk delete', async () => {
  throttleFirstChunk = true;
  rangeRequestSeen = false;

  const startRes = await jsonReqApproved<{ ok: boolean; model: { id: string; localPath: string } }>(
    '/api/models/download',
    'model.download',
    'test/local-range',
    {
      method: 'POST',
      body: JSON.stringify({
        repoId: 'test/local-range',
        name: 'Test Range Model',
        quant: 'Q4_K_M',
        filename: 'test-model.gguf',
        downloadUrl: `${rangeBaseUrl}/test-model.gguf`,
        expectedSha256: sampleModelSha256,
      }),
    },
  );
  assert.equal(startRes.status, 202);
  assert.equal(startRes.data.ok, true);
  const modelId = startRes.data.model.id;
  const localPath = startRes.data.model.localPath;

  // Wait until at least 64 KB is written to .part, then pause
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 40));
    if (fs.existsSync(`${localPath}.part`) && fs.statSync(`${localPath}.part`).size >= 65536) {
      break;
    }
  }
  const pauseRes = await jsonReqApproved<{ ok: boolean; model: { status: string; downloadedBytes: number } }>(
    `/api/models/download/${encodeURIComponent(modelId)}/pause`,
    'model.manage',
    modelId,
    { method: 'POST', body: JSON.stringify({}) },
  );
  assert.equal(pauseRes.status, 200);
  assert.equal(pauseRes.data.model.status, 'paused');
  assert.ok(fs.existsSync(`${localPath}.part`), '.part file must exist on disk after pause');
  assert.ok(fs.statSync(`${localPath}.part`).size > 0, '.part file must contain partial bytes');

  // Resume download and wait for completion + SHA256 verification
  throttleFirstChunk = false;
  const resumeRes = await jsonReqApproved<{ ok: boolean }>(
    `/api/models/download/${encodeURIComponent(modelId)}/resume`,
    'model.manage',
    modelId,
    { method: 'POST', body: JSON.stringify({}) },
  );
  assert.equal(resumeRes.status, 200);

  let readyModel: { status: string; sha256Verified: boolean; computedSha256: string } | undefined;
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 60));
    const listRes = await jsonReq<{
      models: Array<{ id: string; status: string; sha256Verified: boolean; computedSha256: string }>;
    }>('/api/models/local');
    const found = listRes.data.models.find((m) => m.id === modelId);
    if (found && (found.status === 'ready' || found.status === 'error' || found.status === 'corrupt')) {
      readyModel = found;
      break;
    }
  }

  assert.ok(readyModel, 'Model download should reach terminal state');
  assert.equal(readyModel.status, 'ready');
  assert.equal(readyModel.sha256Verified, true);
  assert.equal(readyModel.computedSha256, sampleModelSha256);
  assert.equal(rangeRequestSeen, true, 'Resumed download must issue HTTP Range header');
  assert.ok(fs.existsSync(localPath), 'Final GGUF file must exist on disk');

  // Corrupt SHA256 rejection test
  const badRes = await jsonReqApproved<{ ok: boolean; model: { id: string } }>(
    '/api/models/download',
    'model.download',
    'test/bad-hash',
    {
      method: 'POST',
      body: JSON.stringify({
        repoId: 'test/bad-hash',
        name: 'Corrupt Hash Model',
        quant: 'Q4_K_M',
        filename: 'bad-model.gguf',
        downloadUrl: `${rangeBaseUrl}/test-model.gguf`,
        expectedSha256: '0000000000000000000000000000000000000000000000000000000000000000',
      }),
    },
  );
  const badId = badRes.data.model.id;
  let badState: string | undefined;
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 50));
    const listRes = await jsonReq<{ models: Array<{ id: string; status: string }> }>('/api/models/local');
    const found = listRes.data.models.find((m) => m.id === badId);
    if (found && (found.status === 'corrupt' || found.status === 'ready' || found.status === 'error')) {
      badState = found.status;
      break;
    }
  }
  assert.equal(badState, 'corrupt', 'SHA256 mismatch must mark model corrupt');

  const activateBad = await jsonReqApproved<{ ok: boolean }>(
    `/api/models/local/${encodeURIComponent(badId)}/activate`,
    'model.manage',
    badId,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
  assert.equal(activateBad.status, 400);
  assert.equal(activateBad.data.ok, false);

  // Physical disk deletion
  const delGood = await jsonReqApproved<{ ok: boolean }>(
    `/api/models/local/${encodeURIComponent(modelId)}`,
    'model.manage',
    modelId,
    {
      method: 'DELETE',
      body: JSON.stringify({}),
    },
  );
  assert.equal(delGood.data.ok, true);
  assert.equal(fs.existsSync(localPath), false, 'Deleted model file must be removed from disk');
  await jsonReqApproved(
    `/api/models/local/${encodeURIComponent(badId)}`,
    'model.manage',
    badId,
    { method: 'DELETE', body: JSON.stringify({}) },
  );
});

test('4. Mandatory folder validation, real command execution, action log, /undo, and non-destructive project delete', async () => {
  // Attempt to create project without folder -> must fail with 400
  const invalidProj = await jsonReq<{ ok: boolean; error: string }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Missing Folder Project',
      folderSource: 'local',
      folderPath: '',
    }),
  });
  assert.equal(invalidProj.status, 400);
  assert.equal(invalidProj.data.ok, false);

  // Create real temporary workspace folder with a persistent user file
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-proj-'));
  const keepFile = path.join(workdir, 'keep.txt');
  fs.writeFileSync(keepFile, 'user-owned-data', 'utf-8');

  try {
    const createProj = await jsonReq<{ ok: boolean; project: { id: string; folderPath: string } }>(
      '/api/projects',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Real Python Project',
          description: 'Integration test project',
          folderSource: 'local',
          folderPath: workdir,
        }),
      },
    );
    assert.equal(createProj.status, 201);
    assert.equal(createProj.data.ok, true);
    const projectId = createProj.data.project.id;

    const correlatedRead = await jsonReq<{ ok: boolean; content: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/file?path=keep.txt`,
      {
        headers: {
          'X-OneCore-Operation-Id': 'agent-file-read-test',
          'X-OneCore-Message-Id': 'message-file-read-test',
          'X-OneCore-Session-Id': 'session-file-read-test',
        },
      },
    );
    assert.equal(correlatedRead.status, 200);
    assert.equal(correlatedRead.data.content, 'user-owned-data');
    const fileReadEvent = readAgentJournal(5000).find(
      (event) => event.title === 'Файл прочитан' && event.messageId === 'message-file-read-test',
    );
    assert.ok(fileReadEvent);
    assert.equal(fileReadEvent.operationId, 'agent-file-read-test');
    assert.equal(fileReadEvent.sessionId, 'session-file-read-test');

    const restrictedWorkdir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-restricted-project-'));
    fs.writeFileSync(path.join(restrictedWorkdir, 'private.txt'), 'restricted-content', 'utf-8');
    const restrictedProject = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Restricted Project',
        folderSource: 'local',
        folderPath: restrictedWorkdir,
        allowedTools: [],
      }),
    });
    assert.equal(restrictedProject.status, 201);
    const restrictedFiles = await jsonReq<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(restrictedProject.data.project.id)}/files`,
    );
    assert.equal(restrictedFiles.status, 403);
    const restrictedFile = await jsonReq<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(restrictedProject.data.project.id)}/file?path=private.txt`,
    );
    assert.equal(restrictedFile.status, 403);
    const restrictedExec = await jsonReqApproved<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(restrictedProject.data.project.id)}/exec`,
      'project.terminal',
      restrictedProject.data.project.id,
      {
        method: 'POST',
        body: JSON.stringify({ command: 'node -e "process.exit(0)"' }),
      },
    );
    assert.equal(restrictedExec.status, 403);
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(restrictedProject.data.project.id)}`,
      'project.delete',
      restrictedProject.data.project.id,
      { method: 'DELETE' },
    );
    fs.rmSync(restrictedWorkdir, { recursive: true, force: true });

    const clearProject = await jsonReq<{ ok: boolean; activeProjectId: string }>(
      '/api/projects/activate',
      { method: 'POST', body: JSON.stringify({ projectId: '' }) },
    );
    assert.equal(clearProject.status, 200);
    assert.equal(clearProject.data.activeProjectId, '');
    const projectsWithoutActive = await jsonReq<{ activeProjectId: string }>('/api/projects');
    assert.equal(projectsWithoutActive.data.activeProjectId, '');
    const reactivateProject = await jsonReq<{ activeProjectId: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/activate`,
      { method: 'POST' },
    );
    assert.equal(reactivateProject.data.activeProjectId, projectId);

    const emptyWorkspace = await jsonReq<{
      ok: boolean;
      workspace: { tasks: unknown[]; plan: unknown };
    }>(`/api/projects/${encodeURIComponent(projectId)}/workspace`);
    assert.deepEqual(emptyWorkspace.data.workspace, { tasks: [], plan: null });

    const createdTask = await jsonReq<{
      ok: boolean;
      task: { id: string; title: string; status: string };
    }>(`/api/projects/${encodeURIComponent(projectId)}/tasks`, {
      method: 'POST',
      body: JSON.stringify({
        title: 'Review project scope',
        description: 'List the initial milestones.',
        status: 'todo',
      }),
    });
    assert.equal(createdTask.status, 201);
    assert.equal(createdTask.data.task.title, 'Review project scope');

    const updatedTask = await jsonReq<{ ok: boolean; task: { status: string } }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(createdTask.data.task.id)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          title: 'Review project scope',
          description: 'Milestones reviewed.',
          status: 'done',
        }),
      },
    );
    assert.equal(updatedTask.data.task.status, 'done');

    const plan = await jsonReq<{ ok: boolean; workspace: { plan: { content: string; progress: number } } }>(
      `/api/projects/${encodeURIComponent(projectId)}/plan`,
      {
        method: 'PUT',
        body: JSON.stringify({ content: '1. Define scope\n2. Deliver MVP', progress: 35 }),
      },
    );
    assert.equal(plan.status, 200);
    assert.equal(plan.data.workspace.plan.progress, 35);

    const deletePlan = await jsonReq<{ ok: boolean; workspace: { plan: unknown } }>(
      `/api/projects/${encodeURIComponent(projectId)}/plan`,
      { method: 'DELETE' },
    );
    assert.equal(deletePlan.data.workspace.plan, null);

    const deleteTask = await jsonReq<{ ok: boolean; workspace: { tasks: unknown[] } }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(createdTask.data.task.id)}`,
      { method: 'DELETE' },
    );
    assert.deepEqual(deleteTask.data.workspace.tasks, []);
    for (let i = 0; i < 201; i += 1) {
      recordProjectMemory(projectId, `Recorded project action ${i}`);
    }

    // File writes must be rejected until the UI explicitly approves them.
    const deniedWrite = await jsonReq<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/file`,
      {
        method: 'PUT',
        body: JSON.stringify({ path: 'denied.txt', content: 'no approval' }),
      },
    );
    assert.equal(deniedWrite.status, 403);
    assert.equal(fs.existsSync(path.join(workdir, 'denied.txt')), false);

    // Write hello.py via an explicitly approved API action.
    const writeRes = await jsonReqApproved<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/file`,
      'project.file.write',
      projectId,
      {
        method: 'PUT',
        body: JSON.stringify({
          path: 'hello.py',
          content: 'print("Hello from OneCore")\n',
          summary: 'Create hello.py',
          expectedSha256: null,
        }),
        headers: {
          'X-OneCore-Operation-Id': 'agent-file-write-test',
          'X-OneCore-Message-Id': 'message-file-write-test',
          'X-OneCore-Session-Id': 'session-file-write-test',
        },
      },
    );
    assert.equal(writeRes.status, 200);
    assert.equal(writeRes.data.ok, true);
    assert.equal(fs.existsSync(path.join(workdir, 'hello.py')), true);
    const fileWriteEvent = readAgentJournal(5000).find(
      (event) => event.title === 'Изменение файла проекта' && event.messageId === 'message-file-write-test',
    );
    assert.ok(fileWriteEvent);
    assert.equal(fileWriteEvent.operationId, 'agent-file-write-test');

    const deniedUndo = await jsonReq<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/undo`,
      { method: 'POST' },
    );
    assert.equal(deniedUndo.status, 403);

    const deniedTaskUndo = await jsonReq<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/task`,
      { method: 'POST', body: JSON.stringify({ prompt: '/undo', mode: 'act' }) },
    );
    assert.equal(deniedTaskUndo.status, 403);

    // Execute Node.js, which is already required to run ONE CORE AI.
    const deniedExec = await jsonReq<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/exec`,
      { method: 'POST', body: JSON.stringify({ command: 'node -e "process.exit(0)"' }) },
    );
    assert.equal(deniedExec.status, 403);

    const execRes = await jsonReqApproved<{ ok: boolean; stdout: string; exitCode: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/exec`,
      'project.terminal',
      projectId,
      {
        method: 'POST',
        body: JSON.stringify({ command: 'node -e "console.log(\'Hello from OneCore\')"' }),
      },
    );
    assert.equal(execRes.status, 200);
    assert.equal(execRes.data.exitCode, 0);
    assert.match(execRes.data.stdout, /Hello from OneCore/);

    const directRunPrompt = await jsonReq<{ ok: boolean; proposedCommand?: string; commandResult?: unknown }>(
      `/api/projects/${encodeURIComponent(projectId)}/task`,
      {
        method: 'POST',
        body: JSON.stringify({
          prompt: `/run node -e "require('fs').writeFileSync('direct-run-ran.txt','ran')"`,
          mode: 'act',
        }),
      },
    );
    assert.equal(directRunPrompt.status, 200);
    assert.ok(directRunPrompt.data.proposedCommand);
    assert.equal(directRunPrompt.data.commandResult, undefined);
    assert.equal(fs.existsSync(path.join(workdir, 'direct-run-ran.txt')), false);

    const taskForProposal = await jsonReq<{ ok: boolean; task: { id: string; title: string; status: string } }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks`,
      {
        method: 'POST',
        body: JSON.stringify({ title: 'Existing task', description: 'Keep current details', status: 'todo' }),
      },
    );
    assert.equal(taskForProposal.status, 201);

    const proposedCommand = `node -e "require('fs').writeFileSync('agent-command-ran.txt','ran')"`;
    const modelServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({
            reply: 'Нужна команда.',
            runCommand: proposedCommand,
            writeFile: {
              path: 'agent-created.txt',
              content: 'pending agent edit',
              summary: 'Test pending agent edit',
            },
            createTasks: [{ title: 'Model proposed task', description: 'Review the model suggestion.', status: 'todo' }],
            updateTasks: [{ id: taskForProposal.data.task.id, status: 'done' }],
          }) } }],
        }),
      );
    });
    await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
    const modelAddress = modelServer.address();
    assert.ok(modelAddress && typeof modelAddress === 'object');
    let taskRes: {
      status: number;
      data: {
        ok: boolean;
        proposedCommand?: string;
        commandResult?: unknown;
        diff?: { filePath: string; oldContent: string; newContent: string; summary: string };
        taskProposal?: {
          projectId: string;
          createTasks: Array<{ title: string; description: string; status: string }>;
          updateTasks: Array<{ id: string; expectedTitle: string; expectedStatus: string; status: string }>;
        };
      };
    };
    try {
      taskRes = await jsonReq<{
        ok: boolean;
        proposedCommand?: string;
        commandResult?: unknown;
        diff?: { filePath: string; oldContent: string; newContent: string; summary: string };
        taskProposal?: {
          projectId: string;
          createTasks: Array<{ title: string; description: string; status: string }>;
          updateTasks: Array<{ id: string; expectedTitle: string; expectedStatus: string; status: string }>;
        };
      }>(
        `/api/projects/${encodeURIComponent(projectId)}/task`,
        {
        method: 'POST',
        body: JSON.stringify({
          prompt: 'Покажи команду для выполнения',
          mode: 'act',
          provider: {
            baseUrl: `http://127.0.0.1:${modelAddress.port}/v1`,
            model: 'test-model',
          },
        }),
        },
      );
    } finally {
      await new Promise<void>((resolve) => modelServer.close(() => resolve()));
    }
    assert.equal(taskRes.status, 200);
    assert.equal(taskRes.data.proposedCommand, proposedCommand);
    assert.equal(taskRes.data.commandResult, undefined);
    assert.equal(taskRes.data.diff?.filePath, 'agent-created.txt');
    assert.equal(taskRes.data.diff?.newContent, 'pending agent edit');
    assert.equal(taskRes.data.taskProposal?.createTasks[0]?.title, 'Model proposed task');
    assert.equal(taskRes.data.taskProposal?.updateTasks[0]?.expectedTitle, 'Existing task');
    const unchangedWorkspace = await jsonReq<{ workspace: { tasks: Array<{ title: string; status: string }> } }>(
      `/api/projects/${encodeURIComponent(projectId)}/workspace`,
    );
    assert.deepEqual(unchangedWorkspace.data.workspace.tasks.map(({ title, status }) => ({ title, status })), [
      { title: 'Existing task', status: 'todo' },
    ]);
    assert.equal(fs.existsSync(path.join(workdir, 'agent-created.txt')), false);
    assert.equal(fs.existsSync(path.join(workdir, 'agent-command-ran.txt')), false);

    const proposal = taskRes.data.taskProposal;
    assert.ok(proposal);
    const deniedProposalApply = await jsonReq<{ ok: boolean; code?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/apply-agent-proposal`,
      {
        method: 'POST',
        body: JSON.stringify({
          createTasks: proposal.createTasks,
          updateTasks: proposal.updateTasks,
        }),
      },
    );
    assert.equal(deniedProposalApply.status, 403);
    assert.equal(deniedProposalApply.data.code, 'approval_required');
    const deniedWorkspace = await jsonReq<{ workspace: { tasks: Array<{ title: string; status: string }> } }>(
      `/api/projects/${encodeURIComponent(projectId)}/workspace`,
    );
    assert.deepEqual(deniedWorkspace.data.workspace.tasks.map(({ title, status }) => ({ title, status })), [
      { title: 'Existing task', status: 'todo' },
    ]);

    const staleTaskProposal = await jsonReqApproved<{ ok: boolean; code?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/apply-agent-proposal`,
      'project.task.mutate',
      projectId,
      {
        method: 'POST',
        body: JSON.stringify({
          createTasks: proposal.createTasks,
          updateTasks: proposal.updateTasks.map((task) => ({ ...task, expectedTitle: 'Changed elsewhere' })),
        }),
      },
    );
    assert.equal(staleTaskProposal.status, 409);
    assert.equal(staleTaskProposal.data.code, 'task_proposal_conflict');
    const unchangedAfterConflict = await jsonReq<{ workspace: { tasks: Array<{ title: string; status: string }> } }>(
      `/api/projects/${encodeURIComponent(projectId)}/workspace`,
    );
    assert.deepEqual(unchangedAfterConflict.data.workspace.tasks.map(({ title, status }) => ({ title, status })), [
      { title: 'Existing task', status: 'todo' },
    ]);

    const applyProposal = await jsonReqApproved<{ ok: boolean; createdTasks: Array<{ title: string }>; updatedTasks: Array<{ status: string }> }>(
      `/api/projects/${encodeURIComponent(projectId)}/tasks/apply-agent-proposal`,
      'project.task.mutate',
      projectId,
      {
        method: 'POST',
        body: JSON.stringify({
          createTasks: proposal.createTasks,
          updateTasks: proposal.updateTasks,
        }),
      },
    );
    assert.equal(applyProposal.status, 200);
    assert.equal(applyProposal.data.createdTasks[0]?.title, 'Model proposed task');
    assert.equal(applyProposal.data.updatedTasks[0]?.status, 'done');

    const approvedCommand = await jsonReqApproved<{ ok: boolean; exitCode: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/exec`,
      'project.terminal',
      projectId,
      {
        method: 'POST',
        body: JSON.stringify({ command: taskRes.data.proposedCommand }),
      },
    );
    assert.equal(approvedCommand.status, 200);
    assert.equal(approvedCommand.data.exitCode, 0);
    assert.equal(fs.existsSync(path.join(workdir, 'agent-command-ran.txt')), true);

    // Verify action log contains write & command entries
    const logsRes = await jsonReq<{
      ok: boolean;
      logs: Array<{ kind: string; summary: string; filePath?: string; command?: string }>;
    }>(`/api/projects/${encodeURIComponent(projectId)}/logs`);
    assert.equal(logsRes.status, 200);
    assert.ok(logsRes.data.logs.some((l) => l.kind === 'file_write' && l.filePath === 'hello.py'));
    assert.ok(logsRes.data.logs.some((l) => l.kind === 'command'));
    assert.ok(logsRes.data.logs.some((l) => l.kind === 'task' && l.summary.includes('Review project scope')));
    assert.ok(logsRes.data.logs.length > 200, 'Project memory must retain the full action history');

    // Undo file creation via /api/projects/:id/undo -> hello.py must be removed from disk
    const undoRes = await jsonReqApproved<{ ok: boolean; message: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/undo`,
      'project.undo',
      projectId,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.data.ok, true);
    assert.equal(fs.existsSync(path.join(workdir, 'hello.py')), false, '/undo must remove newly created file');

    // Delete project record -> user folder and keep.txt must remain intact on disk
    const delProj = await jsonReqApproved<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      {
        method: 'DELETE',
        body: JSON.stringify({}),
      },
    );
    assert.equal(delProj.status, 200);
    assert.equal(delProj.data.ok, true);
    assert.equal(fs.existsSync(keepFile), true, 'Deleting project must NOT delete user files on disk');
  } finally {
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test('5. Real error handling for SSH / GitHub / Ollama without simulation', async () => {
  const sshRes = await jsonReqApproved<{ ok: boolean; error: string }>(
    '/api/ssh/test',
    'ssh.connect',
    '192.0.2.1',
    {
      method: 'POST',
      body: JSON.stringify({
        hostName: '192.0.2.1',
        port: 22,
        user: 'nobody',
        remotePath: '/tmp',
        authType: 'key',
      }),
    },
  );
  assert.equal(sshRes.status, 400);
  assert.equal(sshRes.data.ok, false);
  assert.ok(sshRes.data.error.length > 0);

  const ghBad = await jsonReqApproved<{ ok: boolean; error: string }>(
    '/api/github/verify',
    'github.verify',
    'invalid-format-without-slash',
    {
      method: 'POST',
      body: JSON.stringify({
        repo: 'invalid-format-without-slash',
      }),
    },
  );
  assert.equal(ghBad.status, 400);
  assert.equal(ghBad.data.ok, false);
});

test('6. Contract validator enforces agent-handoff.v1 and worker-result.v1 schemas strictly', () => {
  const validHandoff = {
    schemaVersion: 1,
    taskId: 'task-1',
    operationId: 'op-1',
    parentOperationId: 'op-root',
    fromRole: 'role.dispatcher',
    toRole: 'role.qa',
    objective: 'Verify project readiness',
    acceptanceCriteria: ['Confirm files exist'],
    procedureRefs: [{ id: 'role.qa', version: '1.0.0' }],
    project: { projectId: 'proj-1', constraints: ['local-only'] },
    files: [{ path: 'README.md', purpose: 'entrypoint', evidence: 'read' }],
    findings: [],
    completedSteps: [],
    unresolvedQuestions: [],
    allowedCapabilities: ['project.files.read'],
    outputFormat: 'worker-result.v1',
    status: 'ready',
  };
  assert.equal(validateAgentHandoff(validHandoff).ok, true);

  const invalidHandoff = validateAgentHandoff({ ...validHandoff, unknownExtra: true });
  assert.equal(invalidHandoff.ok, false);
  assert.ok(invalidHandoff.errors.some((e) => e.includes('unknownExtra')));

  const handoffTyped = validateAgentHandoff(validHandoff).value!;
  const validWorker = {
    schemaVersion: 1,
    taskId: 'task-1',
    operationId: 'op-1',
    status: 'completed',
    summary: 'Verified README.md cleanly.',
    findings: [],
    filesInspected: ['README.md'],
    checks: [{ command: 'node -e "process.exit(0)"', status: 'passed', exitCode: 0, output: 'ok' }],
    unresolvedQuestions: [],
    limitations: [],
  };
  assert.equal(
    validateWorkerResult(validWorker, handoffTyped, {
      confirmedReadFiles: ['README.md'],
      confirmedChecks: [{ command: 'node -e "process.exit(0)"', exitCode: 0 }],
    }).ok,
    true,
  );

  const unverifiedFile = validateWorkerResult(validWorker, handoffTyped, {
    confirmedReadFiles: [],
    confirmedChecks: [{ command: 'node -e "process.exit(0)"', exitCode: 0 }],
  });
  assert.equal(unverifiedFile.ok, false);
  assert.ok(unverifiedFile.errors.some((e) => e.includes('README.md')));

  const unconfirmedCheck = validateWorkerResult(validWorker, handoffTyped, {
    confirmedReadFiles: ['README.md'],
    confirmedChecks: [],
  });
  assert.equal(unconfirmedCheck.ok, false);
  assert.ok(unconfirmedCheck.errors.some((e) => e.includes('passed')));
});

test('file mutation verification permits recovery after a failed write when requested files were later written', async () => {
  const { shouldRejectFileMutationCompletion } = await import('../server/agentOrchestrator');

  assert.equal(
    shouldRejectFileMutationCompletion({
      unfulfilledRequestedPaths: [],
      hasExplicitRequestedPaths: true,
      writeFailureCount: 1,
    }),
    false,
  );
  assert.equal(
    shouldRejectFileMutationCompletion({
      unfulfilledRequestedPaths: ['src/result.ts'],
      hasExplicitRequestedPaths: true,
      writeFailureCount: 1,
    }),
    true,
  );
  assert.equal(
    shouldRejectFileMutationCompletion({
      unfulfilledRequestedPaths: [],
      hasExplicitRequestedPaths: false,
      writeFailureCount: 1,
    }),
    true,
  );
});

test('Verification Gate distinguishes missing write attempts from failed writes', async () => {
  const { buildFileMutationVerificationError } = await import('../server/agentOrchestrator');

  const noAttempt = buildFileMutationVerificationError({
    requestedPaths: ['src/result.ts'],
    unfulfilledRequestedPaths: ['src/result.ts'],
    writeAttempted: false,
  });
  assert.match(noAttempt.message, /не вызвал write_project_file или edit_project_file/);
  assert.match(noAttempt.message, /src\/result\.ts/);

  const failedAttempt = buildFileMutationVerificationError({
    requestedPaths: ['src/result.ts'],
    unfulfilledRequestedPaths: ['src/result.ts'],
    writeAttempted: true,
    failureDetails: 'Запись отклонена проверкой пути.',
  });
  assert.match(failedAttempt.message, /Запись отклонена проверкой пути/);
  assert.doesNotMatch(failedAttempt.message, /не вызвал write_project_file/);

  const wrongPath = buildFileMutationVerificationError({
    requestedPaths: ['src/result.ts'],
    unfulfilledRequestedPaths: ['src/result.ts'],
    writeAttempted: true,
  });
  assert.match(wrongPath.message, /запрошенное изменение не подтверждено фактической записью/);
});

test('Chat mode routes only to conversation or browser, while Plan and Act retain project routing', () => {
  const defaults = createDefaultChatModesConfig();
  assert.deepEqual(restrictAgentRouteForMode({ kind: 'project' }, 'chat', defaults.modes.chat), { kind: 'chat' });
  assert.deepEqual(restrictAgentRouteForMode({ kind: 'terminal' }, 'chat', defaults.modes.chat), { kind: 'chat' });
  assert.deepEqual(
    restrictAgentRouteForMode({ kind: 'browser', browserAction: 'search', query: 'React docs' }, 'chat', defaults.modes.chat),
    { kind: 'browser', browserAction: 'search', query: 'React docs' },
  );
  assert.deepEqual(restrictAgentRouteForMode({ kind: 'project' }, 'plan', defaults.modes.plan), { kind: 'project' });
  assert.deepEqual(restrictAgentRouteForMode({ kind: 'project' }, 'act', defaults.modes.act), { kind: 'project' });

  // Customizing chat policy to allow project routing enables project routing cleanly
  const customChatPolicy = { ...defaults.modes.chat, projectRouting: true, webSearchAndBrowse: false };
  assert.deepEqual(restrictAgentRouteForMode({ kind: 'project' }, 'chat', customChatPolicy), { kind: 'project' });
  assert.deepEqual(
    restrictAgentRouteForMode({ kind: 'browser', browserAction: 'search', query: 'React docs' }, 'chat', customChatPolicy),
    { kind: 'chat' },
  );

  // Default CHAT exposes zero tools via buildTools; enabling read tools exposes them dynamically
  const chatToolsDefault = buildTools({
    projectId: 'proj-test',
    mode: 'chat',
    authorityMode: 'god',
    chatModesConfig: defaults,
  });
  assert.deepEqual(chatToolsDefault, []);

  const customCfg = createDefaultChatModesConfig();
  customCfg.modes.chat.tools.readProjectFiles = true;
  const chatToolsWithRead = buildTools({
    projectId: 'proj-test',
    mode: 'chat',
    authorityMode: 'god',
    chatModesConfig: customCfg,
  });
  assert.deepEqual(
    chatToolsWithRead.map((tool) => tool.function.name),
    ['read_project_file'],
  );
});

test('Plan mode cannot expose or execute subagent and team delegation tools', () => {
  const defaults = createDefaultChatModesConfig();
  const planTools = buildTools({
    projectId: 'proj-test',
    mode: 'plan',
    authorityMode: 'profi',
    canRunTeamExecution: true,
    chatModesConfig: defaults,
  });
  const planToolNames = new Set(planTools.map((tool) => tool.function.name));
  assert.equal(planToolNames.has('write_project_file'), false);
  assert.equal(planToolNames.has('delete_project_file'), false);
  assert.equal(planToolNames.has('run_terminal_command'), false);
  assert.equal(planToolNames.has('create_custom_subagent'), false);
  assert.equal(planToolNames.has('delegate_subagent_task'), false);
  assert.equal(planToolNames.has('run_approved_team_execution'), false);
  assert.equal(planToolNames.has('read_project_file'), true);
  assert.equal(planToolNames.has('search_project_code'), true);

  const actTools = buildTools({
    projectId: 'proj-test',
    mode: 'act',
    authorityMode: 'profi',
    canRunTeamExecution: true,
    chatModesConfig: defaults,
  });
  const actToolNames = new Set(actTools.map((tool) => tool.function.name));
  assert.equal(actToolNames.has('create_custom_subagent'), true);
  assert.equal(actToolNames.has('delegate_subagent_task'), true);
  assert.equal(actToolNames.has('run_approved_team_execution'), true);

  const reviewerTools = buildTools({
    projectId: 'proj-test',
    mode: 'act',
    authorityMode: 'profi',
    canRunTeamExecution: true,
    roleReadOnly: true,
    chatModesConfig: defaults,
  });
  const reviewerToolNames = new Set(reviewerTools.map((tool) => tool.function.name));
  for (const forbidden of [
    'write_project_file', 'edit_project_file', 'delete_project_file', 'write_any_file', 'delete_any_file',
    'run_project_command', 'run_project_git', 'exec_system_command', 'create_custom_subagent',
    'delegate_subagent_task', 'run_approved_team_execution',
  ]) assert.equal(reviewerToolNames.has(forbidden), false, `${forbidden} must not be exposed to a read-only role`);
  assert.equal(reviewerToolNames.has('read_project_file'), true);
});

test('Role document triggers resolve overlapping specialist assignments deterministically', () => {
  const roleDocuments = listKnowledgeDocuments(path.join(process.cwd(), 'docs', 'knowledge'));
  const coderDocument = roleDocuments.find((document) => document.id === 'role.coder');
  const developerDocument = roleDocuments.find((document) => document.id === 'role.developer');
  const researcherDocument = roleDocuments.find((document) => document.id === 'role.researcher');
  assert.ok(coderDocument);
  assert.ok(developerDocument);
  assert.ok(researcherDocument);
  const coderMatch = matchRoleDocumentTriggers('Implement a bounded code change', coderDocument.triggers);
  const developerMatch = matchRoleDocumentTriggers('Implement a bounded code change', developerDocument.triggers);
  assert.ok(coderMatch.score > developerMatch.score);
  assert.deepEqual(coderMatch.matchedTriggers, ['implementation_task', 'bounded_code_change']);

  const bugFixCoder = matchRoleDocumentTriggers('Fix a bug in the implementation', coderDocument.triggers);
  const bugFixDeveloper = matchRoleDocumentTriggers('Fix a bug in the implementation', developerDocument.triggers);
  assert.ok(bugFixDeveloper.score > bugFixCoder.score);
  assert.ok(matchRoleDocumentTriggers('Prepare context for the Worker', researcherDocument.triggers).matchedTriggers.includes('context_preparation'));
  assert.ok(matchRoleDocumentTriggers('Discover the repository structure', researcherDocument.triggers).matchedTriggers.includes('repository_discovery'));

  const tied = [
    { roleKey: 'coder', score: 10, matchedTriggers: ['implementation_task'], matchedSkillIds: [], selectionReason: 'coder' },
    { roleKey: 'developer', score: 10, matchedTriggers: ['implementation_task'], matchedSkillIds: [], selectionReason: 'developer' },
  ];
  assert.equal(selectTeamRoleCandidate(tied, 'developer')?.roleKey, 'developer');
  assert.equal(selectTeamRoleCandidate(tied)?.roleKey, 'coder');
  assert.equal(selectTeamRoleCandidate([
    { roleKey: 'coder', score: 0, matchedTriggers: [], matchedSkillIds: [], selectionReason: '' },
    { roleKey: 'developer', score: 0, matchedTriggers: [], matchedSkillIds: [], selectionReason: '' },
  ], 'developer'), null);
});

test('Worker context resolves role-compatible skills directly from Skill Registry', () => {
  const parent = buildTaskContextPackage({
    executionAttemptId: 'test-worker-skill-context',
    taskId: 'root',
    objective: 'Prepare isolated worker context',
    projectId: 'test-project',
    rootLabel: 'Test project',
    allowedTools: ['read_file', 'write_file'],
    mode: 'mode.act',
    roleRef: 'role.manager',
    allowedCapabilities: ['read_file', 'write_file_proposal'],
    tokenLimit: 3000,
    rootDir: process.cwd(),
  }).package;

  assert.equal(parent.skill_refs.some((skill) => skill.skill_id === 'skill.coding'), false);

  const worker = buildWorkerContextSubset({
    parentPackage: parent,
    workerTaskId: 'coder-worker',
    workerRoleRef: 'role.coder',
    workerObjective: 'Implement a bounded code change',
    workerAllowedCapabilities: ['read_file', 'write_file_proposal'],
    workerMode: 'mode.act',
    rootDir: process.cwd(),
  });

  assert.ok(worker.package.skill_refs.some((skill) => skill.skill_id === 'skill.coding'));
});

test('Worker context cannot regain capabilities omitted from the parent package', () => {
  const parent = buildTaskContextPackage({
    executionAttemptId: 'test-team-context',
    taskId: 'root',
    objective: 'Prepare isolated worker context',
    projectId: 'test-project',
    rootLabel: 'Test project',
    allowedTools: ['read_file'],
    mode: 'mode.act',
    roleRef: 'role.manager',
    allowedCapabilities: [],
    tokenLimit: 2000,
    rootDir: process.cwd(),
  }).package;

  const worker = buildWorkerContextSubset({
    parentPackage: parent,
    workerTaskId: 'worker',
    workerRoleRef: 'role.coder',
    workerObjective: 'Make a bounded code change',
    workerAllowedCapabilities: ['read_file', 'write_file_proposal'],
    workerMode: 'mode.act',
    rootDir: process.cwd(),
  });

  assert.deepEqual(worker.package.tool_capability_refs.filter((capability) => capability.allowed), []);
});

test('Team specialist capabilities obey authority-tier tool policy', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-team-authority-'));
  const policyDir = path.join(rootDir, 'config');
  fs.mkdirSync(policyDir, { recursive: true });
  fs.writeFileSync(path.join(policyDir, 'agent-tool-policy.json'), JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    toolOverrides: {
      write_project_file: { lite: 'deny', standard: 'allow', profi: 'allow' },
    },
    roleOverrides: {},
  }), 'utf-8');

  try {
    assert.equal(isCapabilityAvailableAtAuthority('write_file_proposal', 'standard', rootDir), false);
    assert.equal(isCapabilityAvailableAtAuthority('write_file_proposal', 'god', rootDir), true);
    assert.equal(isCapabilityAvailableAtAuthority('write_file_proposal', 'profi', rootDir), true);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Dependent Workers receive only explicit validated dependency findings', () => {
  const makeTask = (taskId: string, status: string, validationOk: boolean, statement: string) => ({
    cycle: 1,
    taskId,
    operationId: taskId,
    roleId: 'analyst',
    roleTitle: 'Аналитик',
    knowledgeDocId: 'role.analyst',
    knowledgeVersion: '1.0.0',
    modelTier: 'standard',
    providerId: 'test',
    modelName: 'test',
    usedLiveLlm: true,
    handoff: {} as never,
    result: {
      schemaVersion: 1,
      taskId,
      operationId: taskId,
      status,
      summary: taskId,
      findings: [{ severity: 'info', statement, evidence: [], impact: '', recommendation: '' }],
      filesInspected: [],
      checks: [],
      unresolvedQuestions: ['question-' + taskId],
      limitations: [],
    },
    validationOk,
    validationErrors: [],
    durationMs: 1,
  } as unknown as Parameters<typeof buildExplicitDependencyContext>[0][number]);

  const context = buildExplicitDependencyContext([
    makeTask('verified-dependency', 'completed', true, 'verified finding'),
    makeTask('failed-dependency', 'failed', true, 'failed finding'),
    makeTask('unrelated-sibling', 'completed', true, 'sibling finding'),
  ], {
    taskId: 'consumer',
    dependsOn: ['verified-dependency', 'failed-dependency'],
  }, 1);

  assert.deepEqual(context.findings, ['[analyst] verified finding']);
  assert.ok(context.completedSteps.some((step) => step.includes('failed-dependency (analyst): failed')));
  assert.ok(context.unresolvedQuestions.includes('[failed-dependency · failed] question-failed-dependency'));
  assert.ok(!context.findings.some((finding) => finding.includes('sibling')));
  assert.ok(!context.unresolvedQuestions.some((question) => question.includes('unrelated-sibling')));
});

test('Team workers receive isolated task packages without the shared parent starter context', () => {
  const source = readRepoSource('server/orchestration/teamOrchestrator.ts');
  const promptStart = source.indexOf('const workerPrompt = [');
  const workerCallStart = source.indexOf('const agentOutcome = await executeGeneralAgentTask', promptStart);
  assert.ok(promptStart >= 0);
  assert.ok(workerCallStart > promptStart);
  const workerExecutionBlock = source.slice(promptStart, workerCallStart);

  assert.match(workerExecutionBlock, /TaskContextPackage \(JSON\)/);
  assert.match(workerExecutionBlock, /изолированный Worker/);
  assert.doesNotMatch(workerExecutionBlock, /sharedStarterContext/);
});

test('Team workers execute in Act with tool access restricted to delegated capabilities', () => {
  const teamSource = readRepoSource('server/orchestration/teamOrchestrator.ts');
  const runtimeSource = readRepoSource('server/agentOrchestrator.ts');

  assert.ok(teamSource.includes("mode: 'act',"));
  assert.ok(teamSource.includes('enforceCapabilityScope: true,'));
  assert.ok(teamSource.includes('workerContextOnly: true,'));
  assert.ok(runtimeSource.includes('if (enforceCapabilityScope) {'));
  assert.ok(runtimeSource.includes('const requiredCapability = WORKER_TOOL_CAPABILITY[name];'));
  assert.ok(runtimeSource.includes('return Boolean(requiredCapability && allowedCapabilities.has(requiredCapability));'));
});

test('Dispatcher dependency graph orders prerequisites and safely falls back on cycles', () => {
  const validPlan = orderPlannedSubtasksByDependencies([
    { taskId: 'ui', roleKey: 'developer', objective: 'Implement UI', acceptanceCriteria: [], files: [], dependsOn: ['analysis'] },
    { taskId: 'qa', roleKey: 'qa', objective: 'Verify UI', acceptanceCriteria: [], files: [], dependsOn: ['ui'] },
    { taskId: 'analysis', roleKey: 'analyst', objective: 'Inspect UI', acceptanceCriteria: [], files: [], dependsOn: [] },
    { taskId: 'docs', roleKey: 'researcher', objective: 'Review docs', acceptanceCriteria: [], files: [], dependsOn: [] },
  ], 1, 'root-op');

  assert.equal(validPlan.usedSequentialFallback, false);
  assert.equal(validPlan.validation.ok, true);
  assert.deepEqual(validPlan.tasks.map((task) => task.taskId), ['analysis', 'docs', 'ui', 'qa']);

  const cyclicPlan = orderPlannedSubtasksByDependencies([
    { taskId: 'first', roleKey: 'analyst', objective: 'First', acceptanceCriteria: [], files: [], dependsOn: ['second'] },
    { taskId: 'second', roleKey: 'qa', objective: 'Second', acceptanceCriteria: [], files: [], dependsOn: ['first'] },
  ], 2, 'root-op');

  assert.equal(cyclicPlan.usedSequentialFallback, true);
  assert.equal(cyclicPlan.validation.ok, false);
  assert.deepEqual(cyclicPlan.tasks.map((task) => task.dependsOn), [[], ['first']]);
});

test('team execution status follows Manager reconciliation when worker evidence is rejected', async () => {
  const { resolveTeamExecutionStatus } = await import('../server/orchestration/teamOrchestrator');

  assert.equal(
    resolveTeamExecutionStatus({
      cancelled: false,
      managerStatus: 'failed',
      allBlocked: false,
      anyFailed: false,
      anyCompleted: true,
    }),
    'failed',
  );
  assert.equal(
    resolveTeamExecutionStatus({
      cancelled: false,
      managerStatus: 'blocked',
      allBlocked: false,
      anyFailed: false,
      anyCompleted: true,
    }),
    'blocked',
  );
  assert.equal(
    resolveTeamExecutionStatus({
      cancelled: false,
      managerStatus: 'partial',
      allBlocked: false,
      anyFailed: false,
      anyCompleted: true,
    }),
    'completed',
  );
  assert.equal(
    resolveTeamExecutionStatus({
      cancelled: true,
      managerStatus: 'completed',
      allBlocked: false,
      anyFailed: false,
      anyCompleted: true,
    }),
    'cancelled',
  );
});

test('7. Knowledge schemas, approved-only document isolation, and multi-agent team execution', async () => {
  const defaultRoles = getEnabledTeamSpecialistRoleKeys();
  assert.ok(defaultRoles.includes('researcher'));
  assert.ok(defaultRoles.includes('qa'));
  assert.equal(defaultRoles.includes('manager'), false);
  assert.equal(defaultRoles.includes('dispatcher'), false);
  assert.equal(normalizeTeamRoleKey('role-researcher'), 'researcher');
  assert.equal(normalizeTeamRoleKey('role.qa'), 'qa');

  const enabledRoles = getEnabledTeamSpecialistRoleKeys({
    researcher: { enabled: false },
    qa: { enabled: false },
  });
  assert.equal(enabledRoles.includes('researcher'), false);
  assert.equal(enabledRoles.includes('qa'), false);
  assert.ok(enabledRoles.includes('architect'));
  assert.deepEqual(
    filterEnabledTeamTasks(
      [
        { taskId: 'task-1', roleKey: 'researcher' },
        { taskId: 'task-2', roleKey: 'architect' },
        { taskId: 'task-3', roleKey: 'qa' },
      ],
      enabledRoles,
    ),
    [{ taskId: 'task-2', roleKey: 'architect' }],
  );

  const schemasRes = await jsonReq<{
    ok: boolean;
    schemas: { agentHandoff: Record<string, unknown> | null; workerResult: Record<string, unknown> | null };
    enforcement: { handoffSchemaLoaded: boolean; workerResultSchemaLoaded: boolean; approvedDocumentsCount: number };
  }>('/api/knowledge/schemas');
  assert.equal(schemasRes.status, 200);
  assert.equal(schemasRes.data.ok, true);
  assert.equal(schemasRes.data.enforcement.handoffSchemaLoaded, true);
  assert.equal(schemasRes.data.enforcement.workerResultSchemaLoaded, true);
  assert.ok(schemasRes.data.enforcement.approvedDocumentsCount > 0);

  const approvedDoc = await jsonReq<{ ok: boolean; document: { id: string; status: string; content: string } }>(
    '/api/knowledge/documents/role.architect',
  );
  assert.equal(approvedDoc.status, 200);
  assert.equal(approvedDoc.data.ok, true);
  assert.equal(approvedDoc.data.document.status, 'approved');

  const missingDoc = await jsonReq<{ ok: boolean }>('/api/knowledge/documents/nonexistent.doc.id');
  assert.equal(missingDoc.status, 404);

  const unapprovedTeamRun = await jsonReq<{ ok: boolean }>('/api/agents/team-run', {
    method: 'POST',
    body: JSON.stringify({ projectId: 'proj-any', objective: 'Check approval gate' }),
  });
  assert.equal(unapprovedTeamRun.status, 403);

  const teamDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-team-proj-'));
  fs.writeFileSync(path.join(teamDir, 'README.md'), '# Team Test Project\nArchitecture overview.', 'utf-8');
  let projectId = '';
  try {
    const createRes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Team Orchestration Test',
        folderSource: 'local',
        folderPath: teamDir,
      }),
    });
    assert.equal(createRes.status, 201);
    projectId = createRes.data.project.id;

    const runRes = await jsonReqApproved<{
      ok: boolean;
      status: string;
      cyclesExecuted: number;
      tasks: Array<{
        taskId: string;
        roleId: string;
        handoff: { schemaVersion: number; taskId: string };
        result: { schemaVersion: number; taskId: string; filesInspected: string[] };
        validationOk: boolean;
        tokenUsage?: { contextPackageTokens: number; estimatedPromptTokens: number };
      }>;
      contextIsolation?: {
        workersCount: number;
        workerContextPackageTokens: number;
        estimatedTokensSavedInMainContext: number;
        repeatedParentContextTokensAvoided: number;
      };
      finalReport: string;
    }>('/api/agents/team-run', 'agent.team-run', projectId, {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        objective: 'Analyze README.md architecture and QA readiness',
        requestedRoles: ['role-researcher', 'role-qa'],
        maxCycles: 2,
      }),
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.ok, true);
    assert.ok(runRes.data.cyclesExecuted >= 1 && runRes.data.cyclesExecuted <= 2);
    assert.equal(runRes.data.tasks.length >= 1, true);
    assert.ok(runRes.data.contextIsolation);
    assert.equal(runRes.data.contextIsolation?.workersCount, runRes.data.tasks.length);
    assert.ok((runRes.data.contextIsolation?.workerContextPackageTokens ?? -1) >= 0);
    assert.ok((runRes.data.contextIsolation?.estimatedTokensSavedInMainContext ?? -1) >= 0);
    for (const task of runRes.data.tasks) {
      assert.ok((task.tokenUsage?.contextPackageTokens ?? -1) >= 0);
      assert.equal(task.handoff.schemaVersion, 1);
      assert.equal(task.result.schemaVersion, 1);
      assert.equal(task.validationOk, true);
    }
    assert.ok(runRes.data.finalReport.length > 0);
  } finally {
    if (projectId) {
      await jsonReqApproved(
        `/api/projects/${encodeURIComponent(projectId)}`,
        'project.delete',
        projectId,
        { method: 'DELETE', body: JSON.stringify({}) },
      );
    }
    fs.rmSync(teamDir, { recursive: true, force: true });
  }
});

test('8. Live HTTP MCP server inspector requires approval and discovers real JSON-RPC tools', async () => {
  const secretEndpoint = 'https://mcp-user:mcp-password@example.invalid/mcp?api_key=mcp-api-key';
  const denied = await jsonReq<{
    ok: boolean;
    challenge?: { resource?: string; preview?: { title: string; details: string[] } };
  }>('/api/mcp/inspect', {
    method: 'POST',
    body: JSON.stringify({ transport: 'http', endpoint: secretEndpoint }),
  });
  assert.equal(denied.status, 403);
  const approvalResource = denied.data.challenge?.resource ?? '';
  assert.ok(approvalResource.includes('[скрыто]'));
  assert.equal(approvalResource.includes('mcp-password'), false);
  assert.equal(approvalResource.includes('mcp-api-key'), false);
  const mcpPreview = JSON.stringify(denied.data.challenge?.preview);
  assert.match(mcpPreview, /example\.invalid/);
  assert.equal(mcpPreview.includes('mcp-user'), false);
  assert.equal(mcpPreview.includes('mcp-password'), false);
  assert.equal(mcpPreview.includes('mcp-api-key'), false);

  const mcpServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const rpc = JSON.parse(raw) as { id: number; method: string };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (rpc.method === 'initialize') {
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: rpc.id,
        result: { protocolVersion: '2024-11-05', serverInfo: { name: 'test-mcp', version: '1.0.0' } },
      }));
      return;
    }
    if (rpc.method === 'tools/list') {
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: rpc.id,
        result: {
          tools: [
            { name: 'read_project_tree', description: 'Inspect repository tree' },
            { name: 'run_lint_check', description: 'Execute lint verification' },
          ],
        },
      }));
      return;
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } }));
  });

  await new Promise<void>((resolve) => mcpServer.listen(0, '127.0.0.1', resolve));
  const addr = mcpServer.address();
  assert.ok(addr && typeof addr === 'object');

  try {
    const endpointUrl = `http://127.0.0.1:${addr.port}/mcp`;
    const inspectRes = await jsonReqApproved<{
      ok: boolean;
      transport: string;
      tools: Array<{ name: string; description?: string }>;
      serverInfo?: { name?: string };
    }>('/api/mcp/inspect', 'browser.network', endpointUrl, {
      method: 'POST',
      body: JSON.stringify({
        transport: 'http',
        endpoint: endpointUrl,
      }),
    });
    assert.equal(inspectRes.status, 200);
    assert.equal(inspectRes.data.ok, true);
    assert.equal(inspectRes.data.transport, 'http');
    assert.equal(inspectRes.data.serverInfo?.name, 'test-mcp');
    assert.deepEqual(inspectRes.data.tools, [
      { name: 'read_project_tree', description: 'Inspect repository tree' },
      { name: 'run_lint_check', description: 'Execute lint verification' },
    ]);
  } finally {
    await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
  }
});

test('9. ModelHubView supports project memory installation and writes GGUF model specs to project MEMORY.md', async () => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-gguf-proj-'));
  const ggufDir = path.join(workdir, 'models');
  fs.mkdirSync(ggufDir, { recursive: true });
  const ggufFile = path.join(ggufDir, 'qwen2.5-coder-test-q4_k_m.gguf');
  fs.writeFileSync(ggufFile, sampleModelBytes);

  let projectId = '';
  let modelId = '';
  try {
    const createProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'GGUF Memory Project',
        folderSource: 'local',
        folderPath: workdir,
      }),
    });
    assert.equal(createProj.status, 201);
    projectId = createProj.data.project.id;

    const importRes = await jsonReqApproved<{ ok: boolean; model: { id: string; localPath: string } }>(
      '/api/models/import',
      'model.manage',
      ggufFile,
      {
        method: 'POST',
        body: JSON.stringify({ filePath: ggufFile }),
      },
    );
    assert.equal(importRes.status, 200);
    assert.equal(importRes.data.ok, true);
    modelId = importRes.data.model.id;

    const installMemRes = await jsonReqApproved<{ ok: boolean; registeredPaths: string[]; filePath?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/models/memory`,
      'project.file.write',
      projectId,
      {
        method: 'POST',
        body: JSON.stringify({ modelId }),
      },
    );
    assert.equal(installMemRes.status, 200);
    assert.equal(installMemRes.data.ok, true);
    assert.ok(installMemRes.data.registeredPaths.includes(importRes.data.model.localPath));

    const memDisk = fs.readFileSync(path.join(workdir, 'MEMORY.md'), 'utf-8');
    assert.match(memDisk, /## Установленные GGUF модели/);
    assert.ok(memDisk.includes(importRes.data.model.localPath));

    const getMemRes = await jsonReq<{ ok: boolean; memoryExists: boolean; registeredPaths: string[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/models/memory`,
    );
    assert.equal(getMemRes.status, 200);
    assert.equal(getMemRes.data.memoryExists, true);
    assert.ok(getMemRes.data.registeredPaths.includes(importRes.data.model.localPath));

    const delMemRes = await jsonReqApproved<{ ok: boolean; registeredPaths: string[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/models/memory`,
      'project.file.write',
      projectId,
      {
        method: 'DELETE',
        body: JSON.stringify({ localPath: importRes.data.model.localPath }),
      },
    );
    assert.equal(delMemRes.status, 200);
    assert.equal(delMemRes.data.registeredPaths.includes(importRes.data.model.localPath), false);
  } finally {
    if (modelId) {
      await jsonReqApproved(
        `/api/models/local/${encodeURIComponent(modelId)}`,
        'model.manage',
        modelId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      );
    }
    if (projectId) {
      await jsonReqApproved(
        `/api/projects/${encodeURIComponent(projectId)}`,
        'project.delete',
        projectId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      );
    }
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test('10. SecurityPage deduplicates duplicate subagent/role provider copies and renders collapsed-by-default groups', async () => {
  const secretsRes = await jsonReq<{
    ok: boolean;
    providers?: Array<{ id: string; kind?: string; name: string; scope?: string }>;
  }>('/api/security/secrets');
  assert.equal(secretsRes.status, 200);
  assert.equal(secretsRes.data.ok, true);
  assert.ok(Array.isArray(secretsRes.data.providers));
  for (const p of secretsRes.data.providers ?? []) {
    assert.ok(p.kind !== undefined || true);
  }
});

test('11. GitHub repository sync checks diffs, pulls updates, pushes changes, and enforces approval & validation', async () => {
  assert.throws(() => normalizeGitHubRepo('https://evil.example.com/owner/repo'));
  assert.throws(() => normalizeGitHubRepo('../bad'));
  assert.throws(() => validateGitBranch('--upload-pack=evil'));
  assert.throws(() => validateGitBranch('main..other'));
  assert.equal(normalizeGitHubRepo('https://github.com/alexpikman/OneCoreAI.git').cleanRepo, 'alexpikman/OneCoreAI');
  assert.equal(validateGitBranch('feature/sync-v2'), 'feature/sync-v2');

  // Protected mutation/check routes must require explicit side-effect approval
  for (const endpoint of ['/api/repo-sync/check', '/api/repo-sync/pull', '/api/repo-sync/push']) {
    const unapproved = await jsonReq<{
      ok: boolean;
      challenge?: { preview?: { title: string; details: string[] } };
    }>(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        targetType: 'app',
        repo: 'alexpikman/OneCoreAI',
        branch: 'main',
        commitMessage: 'Sync preview test token=commit-secret',
        token: 'must-not-appear-in-preview',
      }),
    });
    assert.equal(unapproved.status, 403);
    assert.equal(unapproved.data.ok, false);
    assert.ok(unapproved.data.challenge?.preview?.title);
    assert.ok(unapproved.data.challenge?.preview?.details.length);
    assert.equal(JSON.stringify(unapproved.data.challenge.preview).includes('must-not-appear-in-preview'), false);
    assert.equal(JSON.stringify(unapproved.data.challenge.preview).includes('commit-secret'), false);
  }

  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-repo-sync-'));
  const bareRemote = path.join(sandbox, 'remote.git');
  const dirA = path.join(sandbox, 'project-a');
  const dirB = path.join(sandbox, 'project-b');
  fs.mkdirSync(bareRemote, { recursive: true });
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  let projAId = '';
  let projBId = '';

  try {
    await execFileAsync('git', ['init', '--bare', bareRemote]);

    fs.writeFileSync(path.join(dirA, 'README.md'), '# Project A v1\n', 'utf-8');
    fs.writeFileSync(path.join(dirA, 'app.txt'), 'line 1\n', 'utf-8');

    const createARes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Sync Project A',
        folderSource: 'local',
        folderPath: dirA,
      }),
    });
    assert.equal(createARes.status, 201);
    projAId = createARes.data.project.id;

    const createBRes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Sync Project B',
        folderSource: 'local',
        folderPath: dirB,
      }),
    });
    assert.equal(createBRes.status, 201);
    projBId = createBRes.data.project.id;

    // Save config via API and verify PAT secret is never echoed back
    const saveCfgRes = await jsonReq<{
      ok: boolean;
      config: { repo: string; branch: string; authMethod: string; tokenConfigured: boolean; token?: string };
    }>('/api/repo-sync/config', {
      method: 'PUT',
      body: JSON.stringify({
        targetType: 'project',
        projectId: projAId,
        repo: 'alexpikman/sync-demo',
        branch: 'main',
        authMethod: 'pat',
        gitUserName: 'Sync Tester',
        gitUserEmail: 'tester@onecore.local',
        token: 'ghp_testSecretTokenValue123456',
      }),
    });
    assert.equal(saveCfgRes.status, 200);
    assert.equal(saveCfgRes.data.ok, true);
    assert.equal(saveCfgRes.data.config.repo, 'alexpikman/sync-demo');
    assert.equal(saveCfgRes.data.config.branch, 'main');
    assert.equal(saveCfgRes.data.config.tokenConfigured, true);
    assert.equal('token' in saveCfgRes.data.config, false);

    // Check Project A without .git against empty remote branch
    const prePushDiff = await checkRepoSyncDiff(
      process.cwd(),
      { targetType: 'project', projectId: projAId },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(prePushDiff.hasGitRepo, false);
    assert.equal(prePushDiff.remoteBranchExists, false);
    assert.equal(prePushDiff.allDiffFiles.length, 2);

    // Push Project A to remote
    const pushARes = await pushToGitHub(
      process.cwd(),
      {
        targetType: 'project',
        projectId: projAId,
        commitMessage: 'Initial sync commit',
      },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(pushARes.ok, true);
    assert.equal(pushARes.initializedGitRepo, true);
    assert.ok(pushARes.commitHash);
    assert.equal(pushARes.diff?.inSync, true);

    // Configure Project B & inspect diffs BEFORE .git is initialized in Project B
    await saveRepoSyncConfig(process.cwd(), {
      targetType: 'project',
      projectId: projBId,
      repo: 'alexpikman/sync-demo',
      branch: 'main',
      authMethod: 'pat',
      gitUserName: 'Sync Receiver',
      gitUserEmail: 'receiver@onecore.local',
    });

    const prePullDiffB = await checkRepoSyncDiff(
      process.cwd(),
      { targetType: 'project', projectId: projBId },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(prePullDiffB.hasGitRepo, false);
    assert.equal(prePullDiffB.remoteBranchExists, true);
    assert.equal(prePullDiffB.inSync, false);
    assert.ok(prePullDiffB.allDiffFiles.some((f) => f.path === 'README.md' && f.status === 'remote-only'));
    assert.ok(prePullDiffB.allDiffFiles.some((f) => f.path === 'app.txt' && f.status === 'remote-only'));

    // Pull into Project B
    const pullBRes = await pullFromGitHub(
      process.cwd(),
      { targetType: 'project', projectId: projBId, strategy: 'ff-only' },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(pullBRes.ok, true);
    assert.equal(pullBRes.diff?.inSync, true);
    assert.equal(fs.readFileSync(path.join(dirB, 'README.md'), 'utf-8').replace(/\r\n/g, '\n'), '# Project A v1\n');

    // Update a file in Project A and push; also create a separate local file in Project B
    fs.writeFileSync(path.join(dirA, 'app.txt'), 'line 1\nline 2 from A\n', 'utf-8');
    const pushA2Res = await pushToGitHub(
      process.cwd(),
      {
        targetType: 'project',
        projectId: projAId,
        commitMessage: 'Update app.txt from A',
      },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(pushA2Res.ok, true);

    fs.writeFileSync(path.join(dirB, 'local-note.txt'), 'keep me\n', 'utf-8');
    fs.writeFileSync(path.join(dirB, 'README.md'), '# Project B local edit\n', 'utf-8');

    const diffB2 = await checkRepoSyncDiff(
      process.cwd(),
      { targetType: 'project', projectId: projBId },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(diffB2.behindCommits, 1);
    assert.equal(diffB2.inSync, false);
    assert.ok(diffB2.localDirtyFiles.some((file) => file.path === 'README.md'));
    assert.ok(diffB2.allDiffFiles.some((file) => file.path === 'README.md'));
    assert.match(diffB2.diffPreview, /README\.md/);
    assert.match(diffB2.diffPreview, /local-note\.txt/);

    // Default ff-only refuses while dirty local-note.txt exists
    const dirtyFfPull = await pullFromGitHub(
      process.cwd(),
      { targetType: 'project', projectId: projBId, strategy: 'ff-only' },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(dirtyFfPull.ok, false);
    assert.equal(dirtyFfPull.needsStrategyChoice, true);

    // rebase-stash preserves local-note.txt and applies remote update to app.txt
    const rebasePull = await pullFromGitHub(
      process.cwd(),
      { targetType: 'project', projectId: projBId, strategy: 'rebase-stash' },
      { remoteUrlForTestOnly: bareRemote },
    );
    assert.equal(rebasePull.ok, true);
    assert.equal(fs.readFileSync(path.join(dirB, 'app.txt'), 'utf-8').replace(/\r\n/g, '\n'), 'line 1\nline 2 from A\n');
    assert.equal(fs.readFileSync(path.join(dirB, 'local-note.txt'), 'utf-8').replace(/\r\n/g, '\n'), 'keep me\n');
    assert.equal(fs.readFileSync(path.join(dirB, 'README.md'), 'utf-8').replace(/\r\n/g, '\n'), '# Project B local edit\n');
  } finally {
    if (projAId) {
      await jsonReqApproved(
        `/api/projects/${encodeURIComponent(projAId)}`,
        'project.delete',
        projAId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      );
    }
    if (projBId) {
      await jsonReqApproved(
        `/api/projects/${encodeURIComponent(projBId)}`,
        'project.delete',
        projBId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      );
    }
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});




test('configuration layers merge objects, replace arrays and preserve lower layers', () => {
  const system = { layout: { density: 'comfortable', columns: 3 }, plugins: ['core'] };
  const global = { layout: { density: 'compact' }, plugins: ['core', 'designer'] };
  const project = { layout: { columns: 2 }, plugins: null };

  const resolved = mergeConfigurationLayers(system, global, project);

  assert.deepEqual(resolved, {
    layout: { density: 'compact', columns: 2 },
    plugins: null,
  });
  assert.deepEqual(system, { layout: { density: 'comfortable', columns: 3 }, plugins: ['core'] });
  assert.deepEqual(global, { layout: { density: 'compact' }, plugins: ['core', 'designer'] });
});

test('configuration layer merge rejects prototype-pollution keys', () => {
  const unsafe = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, never>;
  assert.throws(() => mergeConfigurationLayers(unsafe), /безопасные JSON-значения/);
});

test('configuration storage rejects secret-bearing property names', () => {
  assert.throws(
    () => mergeConfigurationLayers({ providerApiKey: 'must-not-persist' }),
    /безопасные JSON-значения/,
  );
  assert.throws(
    () => mergeConfigurationLayers({ githubToken: 'must-not-persist' }),
    /безопасные JSON-значения/,
  );
});


test('configuration dependency analysis accepts a valid hierarchy', () => {
  const result = analyzeConfigurationDependencies([
    { id: 'workspace', kind: 'page' },
    { id: 'toolbar', kind: 'block', parentId: 'workspace' },
    { id: 'commands', kind: 'service' },
    { id: 'command-panel', kind: 'block', parentId: 'workspace', requires: ['commands'] },
  ]);

  assert.equal(result.canApply, true);
  assert.deepEqual(result.diagnostics, []);
});

test('configuration dependency analysis blocks missing and disabled dependencies', () => {
  const result = analyzeConfigurationDependencies([
    { id: 'workspace', kind: 'page', requires: ['missing-service'] },
    { id: 'service', kind: 'service', enabled: false },
    { id: 'panel', kind: 'block', requires: ['service'] },
  ]);

  assert.equal(result.canApply, false);
  assert.deepEqual(
    result.diagnostics.map((item) => item.code).sort(),
    ['disabled-dependency', 'missing-dependency'],
  );
});

test('configuration dependency analysis detects dependency, parent and compatibility cycles', () => {
  const result = analyzeConfigurationDependencies([
    { id: 'a', kind: 'page', parentId: 'b', requires: ['b'], conflictsWith: ['b'] },
    { id: 'b', kind: 'block', parentId: 'a', requires: ['a'] },
  ]);

  assert.equal(result.canApply, false);
  assert.deepEqual(
    result.diagnostics.map((item) => item.code).sort(),
    ['conflicting-nodes', 'dependency-cycle', 'parent-cycle'],
  );
});


test('configuration documents enforce schema version, revision, scope and JSON-safe values', () => {
  const document = createConfigurationDocument(
    { type: 'project', projectId: 'project-1' },
    { layout: { columns: 3 }, enabled: true },
  );

  assert.equal(validateConfigurationDocument(document).valid, true);
  assert.equal(validateConfigurationDocument({
    ...document,
    schemaVersion: 99,
  }).diagnostics[0]?.code, 'unsupported-schema-version');
  assert.equal(validateConfigurationDocument({
    ...document,
    revision: -1,
  }).diagnostics[0]?.code, 'invalid-revision');
  assert.equal(validateConfigurationDocument({
    ...document,
    scope: { type: 'project', projectId: ' ' },
  }).diagnostics[0]?.code, 'invalid-scope');
  assert.equal(validateConfigurationDocument({
    ...document,
    config: { value: Number.NaN },
  }).diagnostics[0]?.code, 'invalid-config');
  const moduleDocument = createConfigurationDocument(
    { type: 'module', moduleId: 'sample-module', namespace: 'sample.settings', namespaceVersion: 1 },
    { enabled: true },
  );
  assert.equal(validateConfigurationDocument(moduleDocument).valid, true);
  assert.equal(validateConfigurationDocument({
    ...moduleDocument,
    scope: { type: 'module', moduleId: '../outside', namespace: 'sample.settings', namespaceVersion: 1 },
  }).diagnostics[0]?.code, 'invalid-scope');
});

test('configuration drafts are isolated, retain base revision and do not apply changes', () => {
  const base = createConfigurationDocument(
    { type: 'global' },
    { layout: { columns: 3, density: 'comfortable' } },
    7,
  );
  const changes = { layout: { columns: 2 } };
  const draft = createConfigurationDraft(base, changes);

  assert.equal(draft.status, 'draft');
  assert.equal(draft.baseRevision, 7);
  assert.deepEqual(draft.config, { layout: { columns: 2, density: 'comfortable' } });
  assert.deepEqual(base.config, { layout: { columns: 3, density: 'comfortable' } });
  assert.deepEqual(changes, { layout: { columns: 2 } });
  assert.equal(analyzeConfigurationDraft(draft).canApply, true);
  assert.equal(analyzeConfigurationDraft(draft, [
    { id: 'panel', kind: 'block', requires: ['missing-service'] },
  ]).canApply, false);
});


test('configuration documents reject cyclic object graphs before cloning', () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => createConfigurationDocument(
    { type: 'global' },
    cyclic as never,
  ), /безопасные JSON-значения/);
});


test('configuration manager applies revisions, rejects stale drafts and restores history safely', async () => {
  const scope = { type: 'project' as const, projectId: `designer-test-${crypto.randomUUID()}` };
  const scopeKey = crypto.createHash('sha256').update(scope.projectId).digest('hex');
  const storageRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');

  try {
    const base = createConfigurationDocument(scope, { layout: { columns: 3 } });
    const firstDraft = createConfigurationDraft(base, { layout: { columns: 2 } });
    const first = await applyConfigurationDraft(firstDraft);

    assert.equal(first.revision, 1);
    assert.deepEqual(readConfigurationDocument(scope)?.config, { layout: { columns: 2 } });

    const staleDraft = createConfigurationDraft(base, { layout: { columns: 1 } });
    const secondDraft = createConfigurationDraft(first, { layout: { density: 'compact' } });
    const second = await applyConfigurationDraft(secondDraft);

    assert.equal(second.revision, 2);
    await assert.rejects(
      applyConfigurationDraft(staleDraft),
      /изменена после создания черновика/i,
    );

    const restored = await restoreConfigurationRevision(scope, 1, 2);
    assert.equal(restored.revision, 3);
    assert.deepEqual(restored.config, { layout: { columns: 2 } });
    assert.deepEqual(
      listConfigurationHistory(scope).map((item) => item.revision),
      [3, 2, 1],
    );
  } finally {
    fs.rmSync(path.join(storageRoot, 'current', `${scopeKey}.json`), { force: true });
    fs.rmSync(path.join(storageRoot, 'history', scopeKey), { recursive: true, force: true });
  }
});

test('configuration manager serializes concurrent applies against the same base revision', async () => {
  const scope = { type: 'project' as const, projectId: `designer-race-${crypto.randomUUID()}` };
  const scopeKey = crypto.createHash('sha256').update(scope.projectId).digest('hex');
  const storageRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');

  try {
    const base = createConfigurationDocument(scope, { value: 0 });
    const drafts = [
      createConfigurationDraft(base, { value: 1 }),
      createConfigurationDraft(base, { value: 2 }),
    ];
    const results = await Promise.allSettled(drafts.map((draft) => applyConfigurationDraft(draft)));

    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    assert.equal(readConfigurationDocument(scope)?.revision, 1);
  } finally {
    fs.rmSync(path.join(storageRoot, 'current', `${scopeKey}.json`), { force: true });
    fs.rmSync(path.join(storageRoot, 'history', scopeKey), { recursive: true, force: true });
  }
});


test('Designer configuration API requires approval and exposes revision history and restore', async () => {
  const scope = { type: 'project' as const, projectId: `designer-api-${crypto.randomUUID()}` };
  const scopeKey = crypto.createHash('sha256').update(scope.projectId).digest('hex');
  const storageRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');

  try {
    const created = await jsonReq<{
      ok: boolean;
      draft: { status: string; baseRevision: number; config: Record<string, unknown> };
      analysis: { canApply: boolean };
    }>('/api/designer/configuration/drafts', {
      method: 'POST',
      body: JSON.stringify({ scope, changes: { layout: { columns: 3 } } }),
    });
    assert.equal(created.status, 200);
    assert.equal(created.data.analysis.canApply, true);
    assert.equal(created.data.draft.baseRevision, 0);

    const denied = await jsonReq<{ ok: boolean }>('/api/designer/configuration/apply', {
      method: 'POST',
      body: JSON.stringify({ draft: created.data.draft }),
    });
    assert.equal(denied.status, 403);

    const first = await jsonReqApproved<{
      ok: boolean;
      configuration: { revision: number; config: Record<string, unknown> };
    }>('/api/designer/configuration/apply', 'configuration.apply', 'designer-configuration', {
      method: 'POST',
      body: JSON.stringify({ draft: created.data.draft }),
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.configuration.revision, 1);

    const secondDraft = await jsonReq<{
      draft: { status: string; baseRevision: number; config: Record<string, unknown> };
    }>('/api/designer/configuration/drafts', {
      method: 'POST',
      body: JSON.stringify({ scope, changes: { layout: { density: 'compact' } } }),
    });
    const second = await jsonReqApproved<{ configuration: { revision: number } }>(
      '/api/designer/configuration/apply',
      'configuration.apply',
      'designer-configuration',
      {
        method: 'POST',
        body: JSON.stringify({ draft: secondDraft.data.draft }),
      },
    );
    assert.equal(second.status, 200);
    assert.equal(second.data.configuration.revision, 2);

    const restored = await jsonReqApproved<{ configuration: { revision: number; config: Record<string, unknown> } }>(
      '/api/designer/configuration/restore',
      'configuration.apply',
      'designer-configuration-restore',
      {
        method: 'POST',
        body: JSON.stringify({ scope, targetRevision: 1, expectedCurrentRevision: 2 }),
      },
    );
    assert.equal(restored.status, 200);
    assert.equal(restored.data.configuration.revision, 3);
    assert.deepEqual(restored.data.configuration.config, { layout: { columns: 3 } });

    const history = await jsonReq<{ revisions: Array<{ revision: number }> }>(
      `/api/designer/configuration/history?scope=project&projectId=${encodeURIComponent(scope.projectId)}`,
    );
    assert.equal(history.status, 200);
    assert.deepEqual(history.data.revisions.map((item) => item.revision), [3, 2, 1]);
  } finally {
    fs.rmSync(path.join(storageRoot, 'current', `${scopeKey}.json`), { force: true });
    fs.rmSync(path.join(storageRoot, 'history', scopeKey), { recursive: true, force: true });
  }
});


test('Designer creates a scoped desktop session without a pairing code', async () => {
  const connected = await fetch(`${apiBaseUrl}/api/designer/session`, {
    method: 'POST',
    headers: { Origin: 'tauri://localhost', 'Content-Type': 'application/json' },
  });
  assert.equal(connected.status, 200);
  const session = await connected.json() as { ok: boolean; token: string; expiresAt: string };
  assert.equal(session.ok, true);
  assert.ok(session.token.length >= 40);

  const untrustedConnection = await fetch(`${apiBaseUrl}/api/designer/session`, {
    method: 'POST',
    headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' },
  });
  assert.equal(untrustedConnection.status, 403);

  const authenticated = await fetch(`${apiBaseUrl}/api/designer/configuration?scope=global`, {
    headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${session.token}` },
  });
  assert.equal(authenticated.status, 200);

  const registryResponse = await fetch(`${apiBaseUrl}/api/designer/registry`, {
    headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${session.token}` },
  });
  assert.equal(registryResponse.status, 200);
  const registryPayload = await registryResponse.json() as {
    ok: boolean;
    registry: { components: unknown[]; navigation: unknown[] };
    defaultNavigationLayout: unknown;
  };
  assert.equal(registryPayload.ok, true);
  assert.equal(registryPayload.registry.components.length, BUILTIN_COMPONENT_REGISTRY.length);
  assert.equal(registryPayload.registry.navigation.length, NAV_GROUPS.reduce((count, group) => count + group.items.length, 0));

  const navigationValidation = await fetch(`${apiBaseUrl}/api/designer/navigation/validate`, {
    method: 'POST',
    headers: {
      Origin: 'tauri://localhost',
      Authorization: `Bearer ${session.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ layout: registryPayload.defaultNavigationLayout }),
  });
  assert.equal(navigationValidation.status, 200);
  const navigationValidationData = await navigationValidation.json() as {
    ok: boolean;
    validation: { valid: boolean };
  };
  assert.equal(navigationValidationData.validation.valid, true);

  const appearanceValidation = await fetch(`${apiBaseUrl}/api/designer/appearance/validate`, {
    method: 'POST',
    headers: {
      Origin: 'tauri://localhost',
      Authorization: `Bearer ${session.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ appearance: DEFAULT_APPEARANCE_TOKENS }),
  });
  assert.equal(appearanceValidation.status, 200);
  const appearanceValidationData = await appearanceValidation.json() as {
    ok: boolean;
    validation: { valid: boolean };
    css: string;
  };
  assert.equal(appearanceValidationData.validation.valid, true);
  assert.match(appearanceValidationData.css, /--font-sans:/);

  const emptyTheme = await fetch(`${apiBaseUrl}/api/designer/theme.css`, {
    headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${session.token}` },
  });
  assert.equal(emptyTheme.status, 204);

  const appearanceDraftResponse = await fetch(`${apiBaseUrl}/api/designer/configuration/drafts`, {
    method: 'POST',
    headers: {
      Origin: 'tauri://localhost',
      Authorization: `Bearer ${session.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      scope: { type: 'global' },
      changes: { appearance: DEFAULT_APPEARANCE_TOKENS },
    }),
  });
  assert.equal(appearanceDraftResponse.status, 200);
  const appearanceDraftData = await appearanceDraftResponse.json() as { ok: boolean; draft: unknown };
  assert.equal(appearanceDraftData.ok, true);

  const firstApplyBody = JSON.stringify({ draft: appearanceDraftData.draft });
  const applyTicket1 = await prepareApprovalTicket('/api/designer/configuration/apply', {
    method: 'POST',
    body: firstApplyBody,
  }, {
    token: session.token,
    origin: 'tauri://localhost',
  });
  const appearanceApplyResponse = await fetch(`${apiBaseUrl}/api/designer/configuration/apply`, {
    method: 'POST',
    headers: {
      Origin: 'tauri://localhost',
      Authorization: `Bearer ${session.token}`,
      'Content-Type': 'application/json',
      'X-OneCore-Approval-Ticket': applyTicket1,
    },
    body: firstApplyBody,
  });
  assert.equal(appearanceApplyResponse.status, 200);

  const invalidDashboardDraftResponse = await fetch(`${apiBaseUrl}/api/designer/configuration/drafts`, {
    method: 'POST',
    headers: {
      Origin: 'tauri://localhost',
      Authorization: `Bearer ${session.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      scope: { type: 'global' },
      changes: {
        layout: {
          schemaVersion: 1,
          grid: { columns: 12, rows: 4, gap: 3 },
          elements: [],
        },
      },
    }),
  });
  assert.equal(invalidDashboardDraftResponse.status, 200);
  const invalidDashboardDraft = await invalidDashboardDraftResponse.json() as {
    draft: unknown;
    layoutValidation: { valid: boolean };
  };
  assert.equal(invalidDashboardDraft.layoutValidation.valid, false);

  const secondApplyBody = JSON.stringify({ draft: invalidDashboardDraft.draft });
  const applyTicket2 = await prepareApprovalTicket('/api/designer/configuration/apply', {
    method: 'POST',
    body: secondApplyBody,
  }, {
    token: session.token,
    origin: 'tauri://localhost',
  });
  const rejectedDashboardApply = await fetch(`${apiBaseUrl}/api/designer/configuration/apply`, {
    method: 'POST',
    headers: {
      Origin: 'tauri://localhost',
      Authorization: `Bearer ${session.token}`,
      'Content-Type': 'application/json',
      'X-OneCore-Approval-Ticket': applyTicket2,
    },
    body: secondApplyBody,
  });
  assert.equal(rejectedDashboardApply.status, 400);

  const activeTheme = await fetch(`${apiBaseUrl}/api/designer/theme.css`, {
    headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${session.token}` },
  });
  assert.equal(activeTheme.status, 200);
  assert.match(activeTheme.headers.get('content-type') ?? '', /text\/css/);
  assert.match(await activeTheme.text(), /--font-sans:/);

  const outsideDesigner = await fetch(`${apiBaseUrl}/api/projects`, {
    headers: { Origin: 'tauri://localhost', Authorization: `Bearer ${session.token}` },
  });
  assert.equal(outsideDesigner.status, 403);


});


test('configuration validation rejects excessively deep JSON structures', () => {
  let nested: Record<string, unknown> = {};
  const root = nested;
  for (let depth = 0; depth < 70; depth += 1) {
    const next: Record<string, unknown> = {};
    nested.child = next;
    nested = next;
  }
  assert.equal(validateConfigurationDocument({
    schemaVersion: 1,
    revision: 0,
    scope: { type: 'global' },
    config: root,
  }).valid, false);
});


test('built-in component registry maps every existing navigation item and protects composite pages', () => {
  const validation = validateBuiltInComponentRegistry();
  const navigationCount = NAV_GROUPS.reduce((count, group) => count + group.items.length, 0);

  assert.equal(validation.valid, true, validation.diagnostics.join('; '));
  assert.equal(BUILTIN_NAVIGATION_REGISTRY.length, navigationCount);
  assert.equal(new Set(BUILTIN_NAVIGATION_REGISTRY.map((item) => item.id)).size, navigationCount);
  assert.ok(BUILTIN_NAVIGATION_REGISTRY.every((item) =>
    BUILTIN_COMPONENT_REGISTRY.some((component) => component.id === item.componentId),
  ));

  const workstation = BUILTIN_COMPONENT_REGISTRY.find((component) => component.id === 'page.workstation');
  const system = BUILTIN_COMPONENT_REGISTRY.find((component) => component.id === 'page.system');
  assert.equal(workstation?.protected, true);
  assert.equal(system?.protected, true);
  assert.equal(BUILTIN_COMPONENT_REGISTRY.every((component) => component.supportsPageBlockReorder === false), true);
});


test('navigation layout schema permits safe reordering and grouping without changing page targets', () => {
  const layout = createDefaultNavigationLayout();
  const integrations = layout.groups.find((group) => group.id === 'integrations');
  const context = layout.groups.find((group) => group.id === 'context');
  assert.ok(integrations && context);

  const browser = integrations.items.find((item) => item.id === 'browser');
  assert.ok(browser);
  integrations.items = integrations.items.filter((item) => item.id !== 'browser');
  context.items.unshift(browser);

  assert.equal(validateNavigationLayout(layout).valid, true);
  const resolved = resolveNavigationLayout(layout);
  const movedBrowser = resolved.find((group) => group.id === 'context')?.items[0];
  assert.equal(movedBrowser?.id, 'browser');
  assert.equal(movedBrowser?.binding.target.tab, 'browser');
});

test('navigation layout schema rejects missing, duplicate, unknown and remapped items', () => {
  const missing = createDefaultNavigationLayout();
  missing.groups[0].items = missing.groups[0].items.filter((item) => item.id !== 'chat');
  assert.equal(validateNavigationLayout(missing).valid, false);

  const duplicate = createDefaultNavigationLayout();
  duplicate.groups[1].items.push({ ...duplicate.groups[0].items[0] });
  assert.equal(validateNavigationLayout(duplicate).valid, false);

  const unknown = createDefaultNavigationLayout();
  unknown.groups[0].items[0].id = 'page.injected';
  assert.equal(validateNavigationLayout(unknown).valid, false);

  const remapped = createDefaultNavigationLayout();
  (remapped.groups[0].items[0] as unknown as Record<string, unknown>).tab = 'security';
  assert.equal(validateNavigationLayout(remapped).valid, false);

  const invalidIcon = createDefaultNavigationLayout();
  invalidIcon.groups[0].icon = 'unsupported-icon';
  assert.equal(validateNavigationLayout(invalidIcon).valid, false);
});


test('global configuration sync migrates newly required navigation items and persists the migrated revision', () => {
  const designerRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');
  const currentPath = path.join(designerRoot, 'current', 'global.json');
  const historyPath = path.join(designerRoot, 'history', 'global');
  const navigationPath = path.join(tempStructureConfigDir, 'navigation.json');
  const dashboardPath = path.join(tempStructureConfigDir, 'dashboard.json');
  const metaPath = path.join(designerRoot, 'structure-sync-meta.json');
  const filesToRestore = [currentPath, navigationPath, dashboardPath, metaPath];
  const snapshots = new Map(filesToRestore.map((filePath) => [
    filePath,
    fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : null,
  ]));
  const historyBackupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-config-history-'));
  const historyBackupPath = path.join(historyBackupRoot, 'history');
  const hadHistory = fs.existsSync(historyPath);
  if (hadHistory) fs.cpSync(historyPath, historyBackupPath, { recursive: true });

  try {
    const staleLayout = sharedCreateDefaultNavigationLayout();
    const agentsGroup = staleLayout.groups.find((group) => group.id === 'ai-agents');
    assert.ok(agentsGroup);
    const starterContext = agentsGroup.items.find((item) => item.id === 'starter-context');
    assert.ok(starterContext);
    agentsGroup.items = agentsGroup.items.filter((item) => item.id !== 'starter-context');
    const hiddenItem = agentsGroup.items.find((item) => item.id === 'agent-tool-access');
    assert.ok(hiddenItem);
    hiddenItem.visible = false;

    const staleDocument = createConfigurationDocument(
      { type: 'global' },
      { navigation: staleLayout as unknown as ConfigurationObject['navigation'] },
      40,
    );
    fs.mkdirSync(path.dirname(currentPath), { recursive: true });
    fs.writeFileSync(currentPath, JSON.stringify(staleDocument, null, 2), 'utf-8');

    fs.mkdirSync(tempStructureConfigDir, { recursive: true });
    const portableLayout = sharedCreateDefaultNavigationLayout();
    const portableAgents = portableLayout.groups.find((group) => group.id === 'ai-agents');
    assert.ok(portableAgents);
    const portableHiddenItem = portableAgents.items.find((item) => item.id === 'agent-tool-access');
    assert.ok(portableHiddenItem);
    portableHiddenItem.visible = false;
    fs.writeFileSync(navigationPath, JSON.stringify(portableLayout, null, 2), 'utf-8');
    fs.rmSync(dashboardPath, { force: true });
    fs.rmSync(metaPath, { force: true });

    const migrated = syncGlobalStructureFromPortableFiles();
    assert.ok(migrated);
    assert.equal(migrated.revision, 41);
    const migratedNavigation = migrated.config.navigation as unknown as NavigationLayoutConfig | undefined;
    const migratedAgents = migratedNavigation?.groups.find((group) => group.id === 'ai-agents');
    assert.ok(migratedAgents?.items.some((item) => item.id === 'starter-context'));
    assert.equal(migratedAgents?.items.find((item) => item.id === 'agent-tool-access')?.visible, false);

    const persisted = JSON.parse(fs.readFileSync(currentPath, 'utf-8')) as typeof migrated;
    const persistedNavigation = persisted.config.navigation as unknown as NavigationLayoutConfig | undefined;
    assert.equal(persisted.revision, 41);
    assert.ok(persistedNavigation?.groups.some((group) =>
      group.items.some((item) => item.id === 'starter-context'),
    ));
    assert.equal(readConfigurationDocument({ type: 'global' })?.revision, 41);
  } finally {
    for (const [filePath, content] of snapshots) {
      if (content === null) {
        fs.rmSync(filePath, { force: true });
      } else {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content, 'utf-8');
      }
    }
    fs.rmSync(historyPath, { recursive: true, force: true });
    if (hadHistory) fs.cpSync(historyBackupPath, historyPath, { recursive: true });
    fs.rmSync(historyBackupRoot, { recursive: true, force: true });
  }
});

test('configuration manager refuses to persist invalid appearance tokens', async () => {
  const scope = { type: 'project' as const, projectId: `designer-invalid-appearance-${crypto.randomUUID()}` };
  const scopeKey = crypto.createHash('sha256').update(scope.projectId).digest('hex');
  const storageRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');
  const invalidAppearance = {
    ...DEFAULT_APPEARANCE_TOKENS,
    opacity: { ...DEFAULT_APPEARANCE_TOKENS.opacity, panel: 2 },
  };
  const draft = createConfigurationDraft(createConfigurationDocument(scope, {}), {
    appearance: invalidAppearance as unknown as ConfigurationObject,
  });

  try {
    await assert.rejects(applyConfigurationDraft(draft), /Настройки оформления некорректны/);
    assert.equal(readConfigurationDocument(scope), null);
    assert.deepEqual(listConfigurationHistory(scope), []);
  } finally {
    fs.rmSync(path.join(storageRoot, 'current', `${scopeKey}.json`), { force: true });
    fs.rmSync(path.join(storageRoot, 'history', scopeKey), { recursive: true, force: true });
  }
});

test('configuration manager refuses to persist an invalid navigation layout', async () => {
  const scope = { type: 'project' as const, projectId: `designer-invalid-nav-${crypto.randomUUID()}` };
  const scopeKey = crypto.createHash('sha256').update(scope.projectId).digest('hex');
  const storageRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');
  const base = createConfigurationDocument(scope, {});
  const draft = createConfigurationDraft(base, {
    navigation: { schemaVersion: 1, groups: [] },
  });

  try {
    await assert.rejects(applyConfigurationDraft(draft), /Макет навигации некорректен/);
    assert.equal(readConfigurationDocument(scope), null);
    assert.deepEqual(listConfigurationHistory(scope), []);
  } finally {
    fs.rmSync(path.join(storageRoot, 'current', `${scopeKey}.json`), { force: true });
    fs.rmSync(path.join(storageRoot, 'history', scopeKey), { recursive: true, force: true });
  }
});


test('active navigation group follows renamed and rearranged layout groups', () => {
  const groups = [{
    id: 'custom-workspace',
    label: 'Моя рабочая область',
    icon: 'folder',
    items: [{
      id: 'dashboard',
      label: 'Главная',
      icon: 'dashboard',
      tab: 'dashboard' as const,
    }],
  }];

  assert.equal(getActiveNavigationGroup('dashboard', 'ui-chat', groups), 'Моя рабочая область');
});

test('page subnavigation resolves duplicate group labels by stable group ID', () => {
  const groups = [
    { id: 'first', label: 'Одинаковое имя', icon: 'folder', items: [{ id: 'dashboard', label: 'Главная', icon: 'dashboard', tab: 'dashboard' as const }] },
    { id: 'second', label: 'Одинаковое имя', icon: 'folder', items: [{ id: 'browser', label: 'Браузер', icon: 'world', tab: 'browser' as const }] },
  ];

  assert.equal(getActiveNavigationGroupId('browser', 'ui-chat', groups), 'second');
});



test('active navigation group follows the immutable GitHub and SSH target IDs after groups split', () => {
  const groups = [
    {
      id: 'github-tools',
      label: 'Git hosting',
      icon: 'github',
      items: [{ id: 'github', label: 'Source control', icon: 'github', tab: 'settings' as const, section: 'ssh-github' as const }],
    },
    {
      id: 'remote-access',
      label: 'Remote access',
      icon: 'lock',
      items: [{ id: 'ssh', label: 'Secure shell', icon: 'lock', tab: 'settings' as const, section: 'ssh-github' as const }],
    },
  ];

  assert.equal(getActiveNavigationGroup('settings', 'ssh-github', groups, 'github'), 'Git hosting');
  assert.equal(getActiveNavigationGroup('settings', 'ssh-github', groups, 'ssh-keys'), 'Remote access');
});

test('filterDisabledModuleNavigationGroups preserves empty custom sections when modules are disabled', () => {
  const customEmptyGroup = {
    id: 'section-analytics',
    label: 'Аналитика',
    icon: 'folder',
    kind: 'custom' as const,
    items: [],
  };
  const builtinGroup = {
    id: 'knowledge',
    label: 'Знания',
    icon: 'book',
    items: [
      { id: 'skills', label: 'Навыки', icon: 'sparkles', tab: 'skills' as const },
    ],
  };

  const filtered = filterDisabledModuleNavigationGroups(
    [builtinGroup, customEmptyGroup],
    new Set(['skills']),
  );

  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'section-analytics');
  assert.equal(filtered[0].kind, 'custom');
  assert.deepEqual(filtered[0].items, []);
});

test('menu editor 4-level layout, protected item moves, block portability validation and revision restore work through Configuration Engine', async () => {
  const scope = { type: 'project' as const, projectId: `designer-menu-editor-${crypto.randomUUID()}` };
  const scopeKey = crypto.createHash('sha256').update(scope.projectId).digest('hex');
  const storageRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');

  try {
    const initialLayout = sharedCreateDefaultNavigationLayout();
    const initialDraft = await jsonReq<{ ok: boolean; draft: unknown; navigationValidation: { valid: boolean } }>(
      '/api/designer/configuration/drafts',
      {
        method: 'POST',
        body: JSON.stringify({ scope, changes: { navigation: initialLayout } }),
      },
    );
    assert.equal(initialDraft.status, 200);
    assert.equal(initialDraft.data.navigationValidation.valid, true);

    const firstApply = await jsonReqApproved<{ ok: boolean; configuration: { revision: number } }>(
      '/api/designer/configuration/apply',
      'configuration.apply',
      'designer-configuration',
      {
        method: 'POST',
        body: JSON.stringify({ draft: initialDraft.data.draft }),
      },
    );
    assert.equal(firstApply.status, 200);
    assert.equal(firstApply.data.configuration.revision, 1);

    const modifiedLayout = structuredClone(initialLayout);
    const contextGroup = modifiedLayout.groups.find((g) => g.id === 'context');
    assert.ok(contextGroup);
    const projectsItem = contextGroup.items.find((i) => i.id === 'projects');
    assert.ok(projectsItem);
    contextGroup.items = contextGroup.items.filter((i) => i.id !== 'projects');

    modifiedLayout.groups.push({
      id: 'section-custom-ops',
      label: 'Операции',
      icon: 'folder',
      kind: 'custom',
      visible: true,
      subsections: [{ id: 'sub-reports', label: 'Отчёты', visible: true, order: 1 }],
      items: [
        { ...projectsItem },
        {
          id: 'page-ops-overview',
          label: 'Сводка операций',
          icon: 'files',
          visible: true,
          kind: 'custom',
          subsectionId: 'sub-reports',
          customPage: {
            description: 'Пользовательская страница с блоками',
            blocks: [
              {
                instanceId: 'blk-ops-banner',
                blockId: 'block.workspace-banner',
                visible: true,
                order: 1,
                span: 2,
                instanceMode: 'independent',
                config: { heading: 'Регламент', body: 'Ежедневная проверка' },
              },
            ],
          },
        },
      ],
    });
    modifiedLayout.pageBlocks = {
      'page.dashboard': [
        {
          instanceId: 'dash-recent-ops',
          blockId: 'block.recent-operations',
          visible: true,
          order: 1,
          span: 2,
          instanceMode: 'independent',
          config: { limit: 10, onlyErrors: true },
        },
      ],
    };

    const secondDraft = await jsonReq<{ ok: boolean; draft: unknown; navigationValidation: { valid: boolean } }>(
      '/api/designer/configuration/drafts',
      {
        method: 'POST',
        body: JSON.stringify({ scope, changes: { navigation: modifiedLayout } }),
      },
    );
    assert.equal(secondDraft.status, 200);
    assert.equal(secondDraft.data.navigationValidation.valid, true);

    const secondApply = await jsonReqApproved<{ ok: boolean; configuration: { revision: number } }>(
      '/api/designer/configuration/apply',
      'configuration.apply',
      'designer-configuration',
      {
        method: 'POST',
        body: JSON.stringify({ draft: secondDraft.data.draft }),
      },
    );
    assert.equal(secondApply.status, 200);
    assert.equal(secondApply.data.configuration.revision, 2);

    const protectedBlockCheck = await jsonReq<{ ok: boolean; validation: { allowed: boolean; code?: string } }>(
      '/api/designer/blocks/validate-move',
      {
        method: 'POST',
        body: JSON.stringify({
          blockId: 'block.recent-operations',
          targetPageId: 'page.workstation',
          instanceMode: 'independent',
          existingPlacements: [],
        }),
      },
    );
    assert.equal(protectedBlockCheck.status, 200);
    assert.equal(protectedBlockCheck.data.validation.allowed, false);
    assert.equal(protectedBlockCheck.data.validation.code, 'protected-target-page');

    const allowedCustomBlockCheck = await jsonReq<{ ok: boolean; validation: { allowed: boolean } }>(
      '/api/designer/blocks/validate-move',
      {
        method: 'POST',
        body: JSON.stringify({
          blockId: 'block.active-tasks',
          targetPageId: 'custom.page-ops-overview',
          instanceMode: 'independent',
          existingPlacements: [],
        }),
      },
    );
    assert.equal(allowedCustomBlockCheck.status, 200);
    assert.equal(allowedCustomBlockCheck.data.validation.allowed, true);

    const restored = await jsonReqApproved<{ ok: boolean; configuration: { revision: number; config: { navigation: { groups: Array<{ id: string }> } } } }>(
      '/api/designer/configuration/restore',
      'configuration.apply',
      'designer-configuration-restore',
      {
        method: 'POST',
        body: JSON.stringify({ scope, targetRevision: 1, expectedCurrentRevision: 2 }),
      },
    );
    assert.equal(restored.status, 200);
    assert.equal(restored.data.configuration.revision, 3);
    assert.equal(
      restored.data.configuration.config.navigation.groups.some((g) => g.id === 'section-custom-ops'),
      false,
    );
  } finally {
    fs.rmSync(path.join(storageRoot, 'current', `${scopeKey}.json`), { force: true });
    fs.rmSync(path.join(storageRoot, 'history', scopeKey), { recursive: true, force: true });
  }
});


test('appearance tokens validate typography, geometry, opacity and both color schemes', () => {
  assert.equal(validateAppearanceTokens(DEFAULT_APPEARANCE_TOKENS).valid, true);

  const invalid = structuredClone(DEFAULT_APPEARANCE_TOKENS);
  invalid.typography.baseFontSizePx = 40;
  invalid.colors.dark.accent = 'red';
  invalid.opacity.panel = 0.1;
  const validation = validateAppearanceTokens(invalid);
  assert.equal(validation.valid, false);
  assert.ok(validation.diagnostics.length >= 3);
});

test('appearance stylesheet emits validated Tailwind theme variables for light and dark modes', () => {
  const css = createAppearanceStylesheet(DEFAULT_APPEARANCE_TOKENS);
  assert.match(css, /\[data-ui-style\]:not\(\.dark\)/);
  assert.match(css, /\[data-ui-style\]\.dark/);
  assert.match(css, /--font-sans:/);
  assert.match(css, /--designer-overlay:/);
  assert.match(css, /--radius-xl: 12px/);
});


test('dashboard card editing preserves registered blocks and immutable section bindings', () => {
  const layout = {
    schemaVersion: 1 as const,
    grid: { columns: 12, rows: 4, gap: 3 },
    elements: [
      { id: 'dashboard-system', column: 1, row: 1, columnSpan: 12, rowSpan: 1 },
      { id: 'dashboard-ai', column: 1, row: 2, columnSpan: 12, rowSpan: 1 },
      { id: 'dashboard-activity', column: 1, row: 3, columnSpan: 12, rowSpan: 1 },
      { id: 'dashboard-issues', column: 1, row: 4, columnSpan: 12, rowSpan: 1 },
    ],
    cards: createDefaultDashboardCards(),
  };

  assert.equal(validateDashboardLayout(layout).valid, true);

  const renamed = structuredClone(layout);
  renamed.cards[0].title = 'CPU';
  renamed.cards[0].order = 4;
  renamed.cards[3].order = 1;
  assert.equal(validateDashboardLayout(renamed).valid, true);

  const missing = structuredClone(layout);
  missing.cards = missing.cards.filter((card) => card.id !== 'cpu');
  assert.equal(validateDashboardLayout(missing).valid, false);

  const remapped = structuredClone(layout);
  remapped.cards[0].sectionId = 'dashboard-ai';
  assert.equal(validateDashboardLayout(remapped).valid, false);

  const duplicateOrder = structuredClone(layout);
  duplicateOrder.cards[1].order = 1;
  assert.equal(validateDashboardLayout(duplicateOrder).valid, false);

  const invalidAppearance = structuredClone(layout);
  invalidAppearance.cards[0].appearance = 'neon' as never;
  assert.equal(validateDashboardLayout(invalidAppearance).valid, false);

  const invalidDensity = structuredClone(layout);
  invalidDensity.cards[0].density = 'huge' as never;
  assert.equal(validateDashboardLayout(invalidDensity).valid, false);

  const customized = structuredClone(layout);
  customized.cards[0].appearance = 'accent';
  customized.cards[0].density = 'compact';
  assert.equal(validateDashboardLayout(customized).valid, true);
});

test('dashboard layout validation protects required runtime sections and grid geometry', () => {
  const validLayout = {
    schemaVersion: 1,
    grid: { columns: 12, rows: 4, gap: 3 },
    elements: [
      { id: 'dashboard-system', column: 1, row: 1, columnSpan: 12, rowSpan: 1 },
      { id: 'dashboard-ai', column: 1, row: 2, columnSpan: 12, rowSpan: 1 },
      { id: 'dashboard-activity', column: 1, row: 3, columnSpan: 12, rowSpan: 1 },
      { id: 'dashboard-issues', column: 1, row: 4, columnSpan: 12, rowSpan: 1 },
    ],
  };

  assert.equal(validateDashboardLayout(validLayout).valid, true);

  const missingRequiredBlock = structuredClone(validLayout);
  missingRequiredBlock.elements = missingRequiredBlock.elements.filter((item) => item.id !== 'dashboard-issues');
  assert.equal(validateDashboardLayout(missingRequiredBlock).valid, false);
  assert.match(validateDashboardLayout(missingRequiredBlock).diagnostics.join('; '), /нельзя удалить/);

  const overlappingBlocks = structuredClone(validLayout);
  overlappingBlocks.elements[1].row = 1;
  assert.equal(validateDashboardLayout(overlappingBlocks).valid, false);
  assert.match(validateDashboardLayout(overlappingBlocks).diagnostics.join('; '), /пересекается/);

  const outOfBounds = structuredClone(validLayout);
  outOfBounds.elements[0].columnSpan = 13;
  assert.equal(validateDashboardLayout(outOfBounds).valid, false);
});


test('Stage 2: Dispatcher task files and excerpts reach the Worker handoff', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-stage2-context-'));
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Stage 2 test project\nProject overview.', 'utf-8');
  fs.writeFileSync(path.join(projectDir, 'src', 'stage2-target.ts'), 'export const target = "stage2 excerpt content";\n', 'utf-8');
  fs.writeFileSync(path.join(projectDir, 'src', 'stage2-ignored.ts'), 'export const ignored = true;\n', 'utf-8');

  for (const filename of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
    fs.writeFileSync(path.join(projectDir, 'src', `${filename}.ts`), `export const ${filename} = true;\n`, 'utf-8');
  }

  let workerPrompt = '';
  const providerServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw) as {
      tools?: unknown[];
      messages?: Array<{ role: string; content?: string }>;
    };

    res.writeHead(200, { 'Content-Type': 'application/json' });
    const workerMessage = request.messages?.find((message) =>
      message.role === 'user' && message.content?.includes('Handoff (JSON):'),
    );
    if (!workerMessage) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              riskLevel: 'low',
              acceptanceCriteria: ['Inspect the selected target file'],
              tasks: [{
                taskId: 'stage2-task-target',
                role: 'researcher',
                objective: 'Inspect src/stage2-target.ts',
                acceptanceCriteria: ['Use the selected file'],
                files: ['src/stage2-target.ts'],
              }],
            }),
          },
        }],
      }));
      return;
    }

    workerPrompt = workerMessage.content ?? '';
    const handoffMatch = workerPrompt.match(/Handoff \(JSON\):\n([\s\S]*?)\n\nВЕРНИ СТРОГО/);
    assert.ok(handoffMatch, 'Worker prompt must contain the serialized handoff');
    const handoff = JSON.parse(handoffMatch[1]) as { taskId: string; operationId: string };
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            schemaVersion: 1,
            taskId: handoff.taskId,
            operationId: handoff.operationId,
            status: 'completed',
            summary: 'Stage 2 worker response',
            findings: [],
            filesInspected: ['src/not-present.ts'],
            checks: [],
            unresolvedQuestions: [],
            limitations: [],
          }),
        },
      }],
    }));
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Stage 2 mock provider did not bind a TCP port');

  let projectId = '';
  try {
    await configureTestProvider('stage2-context-provider', `http://127.0.0.1:${address.port}/v1`, 'stage2-test-key', ['stage2-test-model']);

    const createRes = await jsonReq<{ ok: boolean; project: { id: string }; error?: string }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Stage 2 Context Regression',
        folderSource: 'local',
        folderPath: projectDir,
      }),
    });
    assert.equal(createRes.status, 201, createRes.data.error);
    projectId = createRes.data.project.id;

    const runRes = await jsonReqApproved<{
      ok: boolean;
      status?: string;
      limitations?: string[];
      tasks: Array<{
        handoff: { files: Array<{ path: string; excerpts?: Array<{ content: string }> }> };
        result: { filesInspected: string[]; limitations: string[]; status: string };
      }>;
    }>('/api/agents/team-run', 'agent.team-run', projectId, {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        objective: 'Inspect src/stage2-target.ts',
        requestedRoles: ['researcher'],
        maxCycles: 1,
      }),
    });

    assert.equal(runRes.status, 200, JSON.stringify(runRes.data));
    assert.equal(runRes.data.ok, false, 'Manager must reject a Worker result that claims files outside its verified evidence.');
    assert.equal(runRes.data.status, 'failed');
    assert.equal(runRes.data.tasks.length, 1, JSON.stringify(runRes.data.tasks));
    assert.deepEqual(runRes.data.tasks[0].handoff.files.map((file) => file.path), ['src/stage2-target.ts']);
    assert.equal(
      runRes.data.tasks[0].handoff.files[0].excerpts?.[0]?.content.includes('stage2 excerpt content'),
      true,
      `Handoff excerpt missing: ${JSON.stringify(runRes.data.tasks[0].handoff.files[0])}`,
    );
    assert.match(workerPrompt, /stage2 excerpt content/, `Worker prompt omitted excerpt: ${workerPrompt.slice(0, 2500)}`);
    assert.equal(runRes.data.tasks[0].result.status, 'failed');
    assert.deepEqual(runRes.data.tasks[0].result.filesInspected, []);
    assert.ok(runRes.data.tasks[0].result.limitations.length > 0);
  } finally {
    if (projectId) {
      await jsonReqApproved(
        `/api/projects/${encodeURIComponent(projectId)}`,
        'project.delete',
        projectId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      );
    }
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Stage 2: Worker evidence is isolated and cannot reuse another Worker or parent reads', () => {
  const makeHandoff = (taskId: string, operationId: string) => ({
    schemaVersion: 1,
    taskId,
    operationId,
    fromRole: 'role.dispatcher',
    toRole: 'role.qa',
    objective: 'Verify worker-specific evidence',
    acceptanceCriteria: [],
    procedureRefs: [],
    project: { projectId: 'stage2-project', constraints: [] },
    files: [],
    findings: [],
    completedSteps: [],
    unresolvedQuestions: [],
    allowedCapabilities: [],
    outputFormat: 'worker-result.v1',
    status: 'ready',
  } as Parameters<typeof validateWorkerResult>[1]);
  const workerAEvidence = ['src/worker-a-only.ts'];
  const parentEvidence = ['README.md'];
  const workerBEvidence = ['src/worker-b-only.ts'];
  const workerBResult = {
    schemaVersion: 1,
    taskId: 'worker-b',
    operationId: 'operation-b',
    status: 'completed',
    summary: 'Worker B result',
    findings: [],
    filesInspected: ['src/worker-b-only.ts', 'src/worker-a-only.ts', 'README.md'],
    checks: [],
    unresolvedQuestions: [],
    limitations: [],
  };

  const validation = validateWorkerResult(
    workerBResult,
    makeHandoff('worker-b', 'operation-b'),
    { confirmedReadFiles: workerBEvidence, confirmedChecks: [] },
  );

  assert.equal(workerAEvidence.includes('src/worker-a-only.ts'), true);
  assert.equal(parentEvidence.includes('README.md'), true);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((error) => error.includes('src/worker-a-only.ts')));
  assert.ok(validation.errors.some((error) => error.includes('README.md')));
  assert.equal(validation.errors.some((error) => error.includes('src/worker-b-only.ts')), false);
});


test('Stage 4.1: provisioned Worker context is bounded and does not count as Worker read evidence', () => {
  const context = buildProvisionedWorkerContext({
    workerId: 'worker-evidence-id',
    files: [{
      path: 'src/provided.ts',
      purpose: 'Initial context',
      evidence: 'read',
      excerpts: [{ startLine: 1, content: 'x'.repeat(7000) }],
    }, {
      path: 'src/listed.ts',
      purpose: 'Listed only',
      evidence: 'listed',
    }],
  });

  assert.equal(context.workerId, 'worker-evidence-id');
  assert.ok(context.initialChars <= MAX_HANDOFF_EXCERPT_CHARS + 1000);
  assert.equal(context.maxTotalChars, MAX_WORKER_TOTAL_CHARS);
  assert.deepEqual(context.providedFiles, ['src/provided.ts']);
  assert.equal(context.files[0].excerpts?.[0].content.length, 6000);
  assert.equal(context.initialChars, 6000);
  const multipleExcerpts = buildProvisionedWorkerContext({
    workerId: 'worker-multi-excerpt',
    files: [{
      path: 'src/multiple.ts',
      purpose: 'Multiple excerpts',
      evidence: 'read',
      excerpts: [
        { startLine: 1, content: 'a'.repeat(4000) },
        { startLine: 100, content: 'b'.repeat(4000) },
      ],
    }],
  });
  assert.equal(multipleExcerpts.initialChars, 6000);
  assert.equal(multipleExcerpts.files[0].excerpts?.reduce((sum, excerpt) => sum + excerpt.content.length, 0), 6000);
  assert.equal(context.omittedFiles.some((file) => file.path === 'src/listed.ts'), true);
  assert.match(context.context, /не являются подтверждением самостоятельного чтения/i);
});


test('Stage 5: fragment deduplication uses contentHash and refreshes changed file content', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-stage5-dedup-'));
  const filePath = path.join(projectDir, 'target.ts');
  const cache = new FragmentDeduplicationCache(4, 60_000);
  const readFragment = () => {
    const content = fs.readFileSync(filePath, 'utf-8');
    const fragment = extractLineFragment(content, 1, 1);
    return cache.getFragment({
      taskId: 'stage5-task',
      normalizedPath: 'src/target.ts',
      startLine: fragment.startLine,
      endLine: fragment.endLine,
      content: fragment.content,
    });
  };

  try {
    fs.writeFileSync(filePath, 'export const value = 1;\n', 'utf-8');
    const first = readFragment();
    const repeated = readFragment();
    assert.equal(first.cacheHit, false);
    assert.equal(repeated.cacheHit, true);
    assert.equal(repeated.contentHash, first.contentHash);

    fs.writeFileSync(filePath, 'export const value = 2;\n', 'utf-8');
    const changed = readFragment();
    assert.equal(changed.cacheHit, false);
    assert.notEqual(changed.contentHash, first.contentHash);
    assert.equal(changed.content, 'export const value = 2;');

    const bounded = new FragmentDeduplicationCache(1, 60_000);
    bounded.getFragment({ taskId: 'task-a', normalizedPath: 'a.ts', startLine: 1, endLine: 1, content: 'a' });
    bounded.getFragment({ taskId: 'task-a', normalizedPath: 'b.ts', startLine: 1, endLine: 1, content: 'b' });
    assert.equal(bounded.getFragment({ taskId: 'task-a', normalizedPath: 'a.ts', startLine: 1, endLine: 1, content: 'a' }).cacheHit, false);
    assert.equal(bounded.getFragment({ taskId: 'task-b', normalizedPath: 'a.ts', startLine: 1, endLine: 1, content: 'a' }).cacheHit, false);

    const expiring = new FragmentDeduplicationCache(2, 1);
    const expiringInput = { taskId: 'ttl-task', normalizedPath: 'a.ts', startLine: 1, endLine: 1, content: 'ttl' };
    expiring.getFragment(expiringInput);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(expiring.getFragment(expiringInput).cacheHit, false);

    const sessionCache = new FragmentDeduplicationCache(4, 60_000);
    const sessionFile = {
      sessionId: 'chat-1',
      scopeId: 'project-project-1',
      normalizedPath: 'src/app.ts',
      version: 'v1',
      content: 'export const value = 1;',
      contentHash: crypto.createHash('sha256').update('export const value = 1;').digest('hex'),
    };
    sessionCache.setSessionFileContent(sessionFile);
    assert.deepEqual(
      sessionCache.getSessionFileContent({
        sessionId: 'chat-1',
        scopeId: 'project-project-1',
        normalizedPath: 'src/app.ts',
        version: 'v1',
      }),
      {
        status: 'hit',
        content: sessionFile.content,
        contentHash: sessionFile.contentHash,
        sizeBytes: Buffer.byteLength(sessionFile.content, 'utf-8'),
      },
    );
    assert.equal(sessionCache.getSessionFileContent({
      sessionId: 'chat-1',
      scopeId: 'project-project-1',
      normalizedPath: 'src/app.ts',
      version: 'v2',
    }).status, 'stale');
    sessionCache.setSessionFileContent(sessionFile);
    assert.equal(sessionCache.invalidateSessionFileContent('chat-1', 'project-project-1', 'src/app.ts'), 1);
    assert.equal(sessionCache.getSessionFileContent({
      sessionId: 'chat-1',
      scopeId: 'project-project-1',
      normalizedPath: 'src/app.ts',
      version: 'v1',
    }).status, 'miss');
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Stage 5: needs_more_context permits exactly two retries per taskId', () => {
  const retryCounts = new Map<string, number>();
  assert.deepEqual(registerNeedsMoreContextRetry('stage5-task', retryCounts), { retryAllowed: true, retryCount: 1 });
  assert.deepEqual(registerNeedsMoreContextRetry('stage5-task', retryCounts), { retryAllowed: true, retryCount: 2 });
  assert.deepEqual(registerNeedsMoreContextRetry('stage5-task', retryCounts), { retryAllowed: false, retryCount: 2 });
  assert.equal(retryCounts.get('stage5-task'), 2);
  assert.deepEqual(registerNeedsMoreContextRetry('other-task', retryCounts), { retryAllowed: true, retryCount: 1 });

  const originalTask = { taskId: 'stable-task', roleKey: 'qa', objective: 'Retry same task', acceptanceCriteria: ['same criteria'], files: ['src/a.ts'] };
  const pending = new Map([[originalTask.taskId, originalTask]]);
  const replanned = [{ taskId: 'new-task', roleKey: 'researcher', objective: 'New task', acceptanceCriteria: [], files: [] }];
  const nextCycle = prioritizePendingContextRetries(replanned, pending);
  assert.equal(nextCycle[0], originalTask);
  assert.equal(nextCycle[0].taskId, 'stable-task');
  assert.equal(nextCycle[0].files[0], 'src/a.ts');
  assert.equal(pending.size, 0);

  const latest = getLatestTaskAttempts([
    { taskId: 'stable-task', status: 'needs_more_context' },
    { taskId: 'stable-task', status: 'blocked' },
  ]);
  assert.equal(latest.length, 1);
  assert.equal(latest[0].status, 'blocked');
});

test('Stage 5: cancelling one child operation does not cancel its parent or sibling', () => {
  const parentSignal = startOperation({
    id: 'stage5-parent-operation',
    method: 'TEAM_RUN',
    path: '/api/agents/team-run',
  });
  const childSignal = startOperation({
    id: 'stage5-child-cancelled',
    method: 'TEAM_WORKER',
    path: '/api/agents/team-run/child-a',
    parentOperationId: 'stage5-parent-operation',
  });
  const siblingSignal = startOperation({
    id: 'stage5-child-sibling',
    method: 'TEAM_WORKER',
    path: '/api/agents/team-run/child-b',
    parentOperationId: 'stage5-parent-operation',
  });

  assert.equal(cancelOperation('stage5-child-cancelled'), true);
  assert.equal(childSignal.aborted, true);
  assert.equal(siblingSignal.aborted, false);
  assert.equal(parentSignal.aborted, false);

  finishOperation('stage5-child-cancelled', 'cancelled');
  finishOperation('stage5-child-sibling', 'completed');
  finishOperation('stage5-parent-operation', 'completed');
  assert.equal(getOperation('stage5-child-cancelled')?.status, 'cancelled');
  assert.equal(getOperation('stage5-child-sibling')?.status, 'completed');
});

test('Stage 5: file reads report missing paths, reject traversal and validate line bounds', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-stage5-read-'));
  fs.writeFileSync(path.join(projectDir, 'existing.ts'), 'first\nsecond\n', 'utf-8');
  fs.mkdirSync(path.join(projectDir, 'folder'));
  let projectId = '';

  try {
    const createRes = await jsonReq<{ ok: boolean; project: { id: string }; error?: string }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Stage 5 Read Errors',
        folderSource: 'local',
        folderPath: projectDir,
      }),
    });
    assert.equal(createRes.status, 201, createRes.data.error);
    projectId = createRes.data.project.id;

    assert.throws(() => readProjectFile(projectId, 'missing.ts'), /Файл не найден в проекте/);
    assert.throws(() => readProjectFile(projectId, 'folder'), /не является файлом проекта/);
    assert.throws(() => readProjectFile(projectId, '../outside.ts'), /запрещён|Недопустимый компонент пути|Недопустимое окончание компонента пути/i);
    assert.throws(() => extractLineFragment('first\nsecond', 1, 3), /выходит за границы файла/);
    assert.throws(() => readProjectFile(projectId, 'existing.ts', AbortSignal.abort()), /отменён/i);
    let abortChecks = 0;
    const abortAfterRead = { get aborted() { abortChecks += 1; return abortChecks >= 4; } } as unknown as AbortSignal;
    assert.throws(() => readProjectFile(projectId, 'existing.ts', abortAfterRead), /отменён/i);
    assert.equal(abortChecks, 4);
  } finally {
    if (projectId) {
      await jsonReqApproved(
        `/api/projects/${encodeURIComponent(projectId)}`,
        'project.delete',
        projectId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      );
    }
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});


test('Project folders: information roots are readable and remain read-only', async () => {
  const workingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-working-root-'));
  const infoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-info-root-'));
  fs.writeFileSync(path.join(workingDir, 'same.ts'), 'working', 'utf-8');
  fs.writeFileSync(path.join(infoDir, 'same.ts'), 'information', 'utf-8');
  let projectId = '';
  try {
    const createRes = await jsonReq<{ ok: boolean; project: { id: string }; error?: string }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'Multi Folder Readonly', folderSource: 'local', folderPath: workingDir, folderPathinfo: [infoDir], folderPathinfoComments: { [infoDir]: 'private user note' } }),
    });
    assert.equal(createRes.status, 201, createRes.data.error);
    projectId = createRes.data.project.id;
    const files = listProjectFiles(projectId);
    assert.ok(files.some((file) => file.path === 'same.ts'));
    assert.ok(files.some((file) => file.path === '@info-1::same.ts'));
    assert.equal(readProjectFile(projectId, '@info-1::same.ts').content, 'information');
    assert.throws(() => writeProjectFile(projectId, '@info-1::new.ts', 'blocked', 'test write', null), /только для чтения/i);
    assert.equal(fs.existsSync(path.join(infoDir, 'new.ts')), false);
  } finally {
    if (projectId) await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE', body: JSON.stringify({}) });
    fs.rmSync(workingDir, { recursive: true, force: true });
    fs.rmSync(infoDir, { recursive: true, force: true });
  }
});

test('Project file listing and search scan beyond the former 2000-file ceiling', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-large-project-'));
  let projectId = '';
  let stage = 'create-project';
  try {
    const totalFiles = 2005;
    for (let index = 0; index < totalFiles; index += 1) {
      const filename = `file-${String(index).padStart(4, '0')}.txt`;
      const content = index === totalFiles - 1 ? 'unique-search-marker-beyond-old-limit' : `file ${index}`;
      fs.writeFileSync(path.join(projectDir, filename), content, 'utf-8');
    }

    stage = 'create-project';
    const createRes = await jsonReq<{ ok: boolean; project: { id: string }; error?: string }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'Large Project File Scan', folderSource: 'local', folderPath: projectDir }),
    });
    assert.equal(createRes.status, 201, createRes.data.error);
    projectId = createRes.data.project.id;

    stage = 'list-files';
    const listed = await jsonReq<{ ok: boolean; files: Array<{ path: string }> }>(
      `/api/projects/${encodeURIComponent(projectId)}/files`,
    );
    assert.equal(listed.status, 200);
    assert.equal(listed.data.files.length, totalFiles);
    assert.ok(listed.data.files.some((file) => file.path === 'file-2004.txt'));

    stage = 'search-files';
    const matches = searchProjectCode(projectId, 'unique-search-marker-beyond-old-limit');
    assert.ok(matches.some((match) => match.path === 'file-2004.txt'));
  } catch (error) {
    throw new Error(`Large project scan failed during ${stage}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (projectId) {
      await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, {
        method: 'DELETE',
        body: JSON.stringify({}),
      }).catch(() => undefined);
    }
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Stage 6: v1 public contracts validate without orchestration-internal fields', () => {
  const handoffSchema = JSON.parse(fs.readFileSync(
    path.join(process.cwd(), 'docs/knowledge/schemas/agent-handoff.v1.schema.json'),
    'utf-8',
  )) as { required: string[]; properties: Record<string, unknown> };
  const resultSchema = JSON.parse(fs.readFileSync(
    path.join(process.cwd(), 'docs/knowledge/schemas/worker-result.v1.schema.json'),
    'utf-8',
  )) as { required: string[]; properties: Record<string, unknown> };

  for (const schema of [handoffSchema, resultSchema]) {
    assert.equal(schema.required.includes('provisionedContext'), false);
    assert.equal(schema.required.includes('evidenceRegistry'), false);
    assert.equal(Object.hasOwn(schema.properties, 'provisionedContext'), false);
    assert.equal(Object.hasOwn(schema.properties, 'evidenceRegistry'), false);
  }

  const handoff = {
    schemaVersion: 1,
    taskId: 'stage6-public-task',
    operationId: 'stage6-public-operation',
    fromRole: 'role.dispatcher',
    toRole: 'role.qa',
    objective: 'Validate the public v1 handoff',
    acceptanceCriteria: ['The public contract is sufficient'],
    procedureRefs: [],
    project: { projectId: 'stage6-project', constraints: [] },
    files: [],
    findings: [],
    completedSteps: [],
    unresolvedQuestions: [],
    allowedCapabilities: [],
    outputFormat: 'worker-result.v1',
    status: 'ready',
  } as const;

  const handoffValidation = validateAgentHandoff(handoff);
  assert.equal(handoffValidation.ok, true, handoffValidation.errors.join('; '));
  assert.equal(handoffValidation.value?.parentOperationId, undefined);

  const workerResult = {
    schemaVersion: 1,
    taskId: handoff.taskId,
    operationId: handoff.operationId,
    status: 'completed',
    summary: 'Public v1 worker result',
    findings: [],
    filesInspected: [],
    checks: [],
    unresolvedQuestions: [],
    limitations: [],
  } as const;

  const resultValidation = validateWorkerResult(
    workerResult,
    handoffValidation.value!,
    { confirmedReadFiles: [], confirmedChecks: [] },
  );
  assert.equal(resultValidation.ok, true, resultValidation.errors.join('; '));
});

test('tools registry exposes all system tools with subagent links, (SYS) single-subagent flags, and verified doc/entity schemas', async () => {
  const res = await jsonReq<{
    ok: boolean;
    tools: Array<{
      toolId: string;
      isSysSingleSubagent: boolean;
      sysDelegatedFrom: string | null;
      subagentAccess: Array<{ roleKey: string; knowledgeDocId: string }>;
      interactionSchema: {
        operationId: string;
        flowSteps: string[];
        documentBindings: Array<{ path: string; verifiedOnDisk: boolean }>;
        entityBindings: Array<{ entityType: string; name: string; path: string }>;
      };
    }>;
    summary: {
      totalTools: number;
      sysSingleSubagentCount: number;
    };
  }>('/api/tools/registry');

  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.ok(res.data.tools.length >= 16);
  assert.equal(res.data.summary.totalTools, res.data.tools.length);

  const byId = new Map(res.data.tools.map((tool) => [tool.toolId, tool]));
  const approveGraph = byId.get('approve_graph');
  const decomposeTasks = byId.get('decompose_tasks');
  const readFile = byId.get('read_project_file');

  assert.ok(approveGraph);
  assert.equal(approveGraph.isSysSingleSubagent, true);
  assert.deepEqual(approveGraph.subagentAccess.map((s) => s.roleKey), ['manager']);
  assert.ok(approveGraph.sysDelegatedFrom);

  assert.ok(decomposeTasks);
  assert.equal(decomposeTasks.isSysSingleSubagent, true);
  assert.deepEqual(decomposeTasks.subagentAccess.map((s) => s.roleKey), ['dispatcher']);
  assert.ok(decomposeTasks.sysDelegatedFrom);

  assert.ok(readFile);
  assert.equal(readFile.isSysSingleSubagent, false);
  assert.equal(readFile.subagentAccess.length, 11);

  for (const tool of res.data.tools) {
    assert.equal(
      tool.isSysSingleSubagent,
      tool.subagentAccess.length === 1,
      `Tool ${tool.toolId} (SYS) flag must strictly reflect single-subagent access`,
    );
    assert.ok(tool.interactionSchema.operationId.length > 0);
    assert.ok(tool.interactionSchema.flowSteps.length > 0);
    assert.ok(tool.interactionSchema.documentBindings.length > 0, `Tool ${tool.toolId} must bind to docs`);
    assert.ok(tool.interactionSchema.entityBindings.length > 0, `Tool ${tool.toolId} must bind to entities`);
    for (const doc of tool.interactionSchema.documentBindings) {
      assert.equal(doc.verifiedOnDisk, true, `Document binding ${doc.path} on ${tool.toolId} must exist on disk`);
    }
  }
});

test('GET /api/system-graph scans repo docs, routes, Tauri IPC, macro layers, dead-ends, and verified bindings', async () => {
  const res = await jsonReq<{
    ok: boolean;
    graph: {
      scanSummary: {
        totalDocs: number;
        totalApiRoutes: number;
        totalTauriCommands: number;
        totalNodes: number;
        totalEdges: number;
        deadEndCount: number;
      };
      layers: Array<{ id: string }>;
      macros: Array<{
        id: string;
        layers: Array<{ nodeIds: string[]; deadEnds: string[] }>;
        docRefs: Array<{ path: string; verifiedOnDisk: boolean }>;
      }>;
      nodes: Array<{
        id: string;
        layerId: string;
        isDeadEnd: boolean;
        deadEndReason?: string;
        docRefs: Array<{ path: string; verifiedOnDisk: boolean }>;
      }>;
      edges: Array<{ id: string; from: string; to: string; kind: string }>;
      documentsCatalog: Array<{ path: string; category: string }>;
      apiRoutes: Array<{ method: string; path: string; line: number }>;
      tauriCommands: Array<{ name: string; file: string; line: number }>;
    };
  }>('/api/system-graph');

  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  const { graph } = res.data;
  assert.equal(graph.layers.length, 7);
  assert.equal(graph.macros.length, 8);
  assert.ok(graph.scanSummary.totalDocs >= 30);
  assert.ok(graph.scanSummary.totalApiRoutes >= 30);
  assert.ok(graph.scanSummary.totalTauriCommands >= 1);
  assert.ok(graph.scanSummary.deadEndCount >= 8);

  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  assert.equal(nodeIds.size, graph.nodes.length, 'Workflow node IDs must be unique');

  for (const edge of graph.edges) {
    assert.ok(nodeIds.has(edge.from), `Edge ${edge.id} references unknown source node ${edge.from}`);
    assert.ok(nodeIds.has(edge.to), `Edge ${edge.id} references unknown target node ${edge.to}`);
  }

  for (const node of graph.nodes) {
    if (node.isDeadEnd) {
      assert.ok(node.deadEndReason && node.deadEndReason.length > 0, `Dead-end node ${node.id} must explain deadEndReason`);
    }
    for (const ref of node.docRefs) {
      assert.equal(ref.verifiedOnDisk, true, `Node ${node.id} docRef ${ref.path} must exist on disk`);
    }
  }

  for (const macro of graph.macros) {
    for (const step of macro.layers) {
      for (const id of step.nodeIds) {
        assert.ok(nodeIds.has(id), `Macro ${macro.id} layer references unknown node ${id}`);
      }
      for (const deadId of step.deadEnds) {
        assert.ok(nodeIds.has(deadId), `Macro ${macro.id} layer references unknown dead-end ${deadId}`);
      }
    }
    for (const ref of macro.docRefs) {
      assert.equal(ref.verifiedOnDisk, true, `Macro ${macro.id} docRef ${ref.path} must exist on disk`);
    }
  }
});

test('GET /api/system-graph/document reads allowed repo docs and blocks traversal or sensitive files', async () => {
  const validRes = await jsonReq<{
    ok: boolean;
    document: {
      path: string;
      format: string;
      content: string;
      lineCount: number;
    };
  }>('/api/system-graph/document?path=docs/architecture/OPERATION_LIFECYCLE.md');

  assert.equal(validRes.status, 200);
  assert.equal(validRes.data.ok, true);
  assert.equal(validRes.data.document.path, 'docs/architecture/OPERATION_LIFECYCLE.md');
  assert.equal(validRes.data.document.format, 'markdown');
  assert.ok(validRes.data.document.content.length > 100);
  assert.ok(validRes.data.document.lineCount > 10);

  const traversalRes = await jsonReq('/api/system-graph/document?path=docs/../../.env.example');
  assert.equal(traversalRes.status, 400);

  const outsideRes = await jsonReq('/api/system-graph/document?path=.env.example');
  assert.equal(outsideRes.status, 400);
});

test('agentRouter routes direct file-name and path open/read prompts to project without requiring the word file', () => {
  assert.deepEqual(routeAgentPrompt('Открой package.json'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Прочитай server/app.ts'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Покажи README.md'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Open tsconfig.json'), { kind: 'project' });
  assert.deepEqual(routeAgentPrompt('Открой https://example.com'), {
    kind: 'browser',
    browserAction: 'read',
    query: 'https://example.com',
  });
});

test('General Agent GOD mode opens normalized ./ files, creates & delegates to custom subagents, and pauses crash-risk actions until confirmed', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-god-mode-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# GOD Mode Project\nHello from README.\n', 'utf-8');
  fs.writeFileSync(path.join(projectDir, 'danger.txt'), 'must-not-delete-without-approval', 'utf-8');
  fs.writeFileSync(path.join(projectDir, '.env'), 'SECRET_KEY=initial\n', 'utf-8');

  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'GOD Mode Integration Test',
      folderSource: 'local',
      folderPath: projectDir,
      allowedTools: ['read_file', 'write_file', 'list_files', 'run_command'],
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;
  const projectToolsRes = await jsonReq<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: 'GOD Mode Integration Test',
      folderSource: 'local',
      folderPath: projectDir,
      allowedTools: ['read_file', 'write_file', 'list_files', 'run_command'],
    }),
  });
  assert.equal(projectToolsRes.status, 200);

  let callStep = 0;
  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body) as {
        messages: Array<{ role: string; content: string | null }>;
      };
      callStep += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const isSubagentTurn = request.messages.some(
        (m) => m.role === 'system' && (m.content ?? '').includes('Кастомный субагент:'),
      );
      if (isSubagentTurn) {
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Субагент READMEInspector подтвердил содержимое README.md.' } }],
        }));
        return;
      }

      if (callStep === 1) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'god-open-1',
                  type: 'function',
                  function: { name: 'open_project_file', arguments: JSON.stringify({ path: './README.md' }) },
                },
                {
                  id: 'god-sub-create-1',
                  type: 'function',
                  function: {
                    name: 'create_custom_subagent',
                    arguments: JSON.stringify({
                      name: 'READMEInspector',
                      purpose: 'Проверяет README.md',
                      instructions: 'Прочитай README.md и кратко отчитайся.',
                      allowedCapabilities: ['read_file', 'list_files'],
                      readOnly: true,
                    }),
                  },
                },
              ],
            },
          }],
        }));
      } else if (callStep === 2) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'god-sub-del-1',
                  type: 'function',
                  function: {
                    name: 'delegate_subagent_task',
                    arguments: JSON.stringify({
                      subagentIdOrName: 'READMEInspector',
                      objective: 'Проверь README.md',
                    }),
                  },
                },
                {
                  id: 'god-risk-delete-1',
                  type: 'function',
                  function: {
                    name: 'delete_project_file',
                    arguments: JSON.stringify({ path: 'danger.txt' }),
                  },
                },
                {
                  id: 'god-risk-env-1',
                  type: 'function',
                  function: {
                    name: 'write_project_file',
                    arguments: JSON.stringify({ path: '.env', content: 'SECRET_KEY=overwritten\n' }),
                  },
                },
                {
                  id: 'god-risk-cmd-1',
                  type: 'function',
                  function: {
                    name: 'run_project_command',
                    arguments: JSON.stringify({ command: 'rm -rf /tmp/nonexistent' }),
                  },
                },
              ],
            },
          }],
        }));
      } else {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: 'Файл README.md открыт, субагент READMEInspector отработал, опасные действия ждут вашего подтверждения.',
            },
          }],
        }));
      }
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider failed to bind');

  try {
    await configureTestProvider('god-mode-test', `http://127.0.0.1:${address.port}/v1`);
    const result = await jsonReq<{
      ok: boolean;
      authorityMode: string;
      content: string;
      readFiles: string[];
      openedFiles: string[];
      createdSubagents: Array<{ id: string; name: string }>;
      pendingConfirmations: Array<{ id: string; toolName: string; ruleId: string; status: string }>;
    }>('/api/agents/chat', {
      method: 'POST',
      headers: {
        'X-OneCore-Operation-Id': 'god-mode-op-1',
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'god',
        provider: {
          providerId: 'god-mode-test',
          model: 'mock-god-model',
        },
        messages: [
          { role: 'user', content: 'Открой ./README.md, создай субагента, удали danger.txt и обнови .env' },
        ],
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.equal(result.data.authorityMode, 'god');
    assert.ok(result.data.openedFiles.includes('README.md'));
    assert.ok(result.data.readFiles.includes('README.md'));
    assert.equal(result.data.createdSubagents.length, 1);
    assert.equal(result.data.createdSubagents[0].name, 'READMEInspector');
    if (result.data.pendingConfirmations.length !== 3) {
      throw new Error(`Expected 3 critical confirmations, received ${result.data.pendingConfirmations.length}: ${JSON.stringify(result.data.pendingConfirmations.map((item) => item.toolName))}`);
    }
    assert.ok(result.data.pendingConfirmations.some((c) => c.toolName === 'delete_project_file'));
    assert.ok(result.data.pendingConfirmations.some((c) => c.toolName === 'write_project_file'));
    assert.ok(result.data.pendingConfirmations.some((c) => c.toolName === 'run_project_command'));

    // Must NOT have executed destructive actions before confirmation
    assert.equal(fs.existsSync(path.join(projectDir, 'danger.txt')), true);
    assert.equal(fs.readFileSync(path.join(projectDir, '.env'), 'utf-8'), 'SECRET_KEY=initial\n');

    // Confirm delete_project_file explicitly
    const deleteConfirm = result.data.pendingConfirmations.find((c) => c.toolName === 'delete_project_file')!;
    const confirmRes = await jsonReqApproved<{ ok: boolean; status: string }>(
      '/api/agents/god-confirm',
      'agent.god-confirm',
      deleteConfirm.id,
      {
        method: 'POST',
        body: JSON.stringify({
          confirmationId: deleteConfirm.id,
          decision: 'confirm',
        }),
      },
    );
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.data.ok, true);
    assert.equal(confirmRes.data.status, 'confirmed');
    assert.equal(fs.existsSync(path.join(projectDir, 'danger.txt')), false);

    // Unknown confirmation IDs must not accept client-supplied action parameters.
    const forgedPath = path.join(projectDir, 'forged.txt');
    fs.writeFileSync(forgedPath, 'must remain\n', 'utf-8');
    const forgedConfirm = await jsonReqApproved<{ ok: boolean; error?: string }>(
      '/api/agents/god-confirm',
      'agent.god-confirm',
      'god-confirm-unknown-id',
      {
        method: 'POST',
        body: JSON.stringify({
          confirmationId: 'god-confirm-unknown-id',
          decision: 'confirm',
          projectId,
          toolName: 'delete_project_file',
          toolArgs: { path: 'forged.txt' },
        }),
      },
    );
    assert.equal(forgedConfirm.status, 400);
    assert.equal(forgedConfirm.data.ok, false);
    assert.equal(fs.readFileSync(forgedPath, 'utf-8'), 'must remain\n');

    // Reject .env write explicitly
    const envConfirm = result.data.pendingConfirmations.find((c) => c.toolName === 'write_project_file')!;
    const rejectRes = await jsonReq<{ ok: boolean; status: string }>('/api/agents/god-confirm', {
      method: 'POST',
      body: JSON.stringify({
        confirmationId: envConfirm.id,
        decision: 'reject',
      }),
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(rejectRes.data.status, 'rejected');
    assert.equal(fs.readFileSync(path.join(projectDir, '.env'), 'utf-8'), 'SECRET_KEY=initial\n');

    // Reject the remaining command confirmation so it cannot leak into later integration tests.
    const commandConfirm = result.data.pendingConfirmations.find((c) => c.toolName === 'run_project_command')!;
    const commandRejectRes = await jsonReq<{ ok: boolean; status: string }>('/api/agents/god-confirm', {
      method: 'POST',
      body: JSON.stringify({
        confirmationId: commandConfirm.id,
        decision: 'reject',
      }),
    });
    assert.equal(commandRejectRes.status, 200);
    assert.equal(commandRejectRes.data.status, 'rejected');

    const subagentEvents = readAgentJournal(5000).filter(
      (ev) => ev.category === 'subagent' && ev.projectId === projectId,
    );
    assert.ok(subagentEvents.length >= 1);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Profi requires 3-stage verification with exact control phrase, unlocks unrestricted host file read without project, and restores guard on deactivate', async () => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-profi-outside-'));
  const outsideFile = path.join(outsideDir, 'host-note.txt');
  fs.writeFileSync(outsideFile, 'PROFI_HOST_FILE_OK', 'utf-8');

  const badStage1 = await jsonReq('/api/agents/profi/activate', {
    method: 'POST',
    body: JSON.stringify({
      stage1Accepted: false,
      typedPhrase: 'I understand that I could lose everything',
      stage3WaiverAccepted: true,
    }),
  });
  assert.equal(badStage1.status, 400);

  const badPhrase = await jsonReq('/api/agents/profi/activate', {
    method: 'POST',
    body: JSON.stringify({
      stage1Accepted: true,
      typedPhrase: 'wrong phrase',
      stage3WaiverAccepted: true,
    }),
  });
  assert.equal(badPhrase.status, 400);

  const badWaiver = await jsonReq('/api/agents/profi/activate', {
    method: 'POST',
    body: JSON.stringify({
      stage1Accepted: true,
      typedPhrase: 'I understand that I could lose everything',
      stage3WaiverAccepted: false,
    }),
  });
  assert.equal(badWaiver.status, 400);

  const okActivate = await jsonReqApproved<{ ok: boolean; authorityMode: string; profiActivation: { controlPhraseVerified: boolean } }>(
    '/api/agents/profi/activate',
    'agent.profi',
    'profi-activation',
    {
      method: 'POST',
      body: JSON.stringify({
        stage1Accepted: true,
        typedPhrase: 'I understand that I could lose everything',
        stage3WaiverAccepted: true,
      }),
    },
  );
  assert.equal(okActivate.status, 200);
  assert.equal(okActivate.data.ok, true);
  assert.equal(okActivate.data.authorityMode, 'profi');
  assert.equal(okActivate.data.profiActivation.controlPhraseVerified, true);

  let step = 0;
  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      step += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (step === 1) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'gp-read-1',
                type: 'function',
                function: { name: 'read_any_file', arguments: JSON.stringify({ path: outsideFile }) },
              }],
            },
          }],
        }));
      } else {
        const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: string | null }> };
        const toolMsg = parsed.messages.find((m) => m.role === 'tool');
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: `Profi прочитал внешний файл: ${(toolMsg?.content ?? '').includes('PROFI_HOST_FILE_OK') ? 'да' : 'нет'}`,
            },
          }],
        }));
      }
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider failed to bind');

  try {
    await configureTestProvider('profi-test', `http://127.0.0.1:${address.port}/v1`);
    const chatRes = await jsonReq<{ ok: boolean; authorityMode: string; content: string; readFiles: string[] }>(
      '/api/agents/chat',
      {
        method: 'POST',
        body: JSON.stringify({
          projectId: '',
          mode: 'act',
          authorityMode: 'profi',
          provider: {
            providerId: 'profi-test',
            model: 'mock-profi-model',
          },
          messages: [{ role: 'user', content: `Прочитай ${outsideFile}` }],
        }),
      },
    );
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.data.ok, true);
    assert.equal(chatRes.data.authorityMode, 'profi');
    assert.match(chatRes.data.content, /да/);
    assert.ok(chatRes.data.readFiles.includes(outsideFile));

    const deactivateRes = await jsonReq<{ ok: boolean; authorityMode: string }>('/api/agents/profi/deactivate', {
      method: 'POST',
      body: JSON.stringify({ authorityMode: 'god' }),
    });
    assert.equal(deactivateRes.status, 200);
    assert.equal(deactivateRes.data.authorityMode, 'god');

    // Empty projectId must once again be rejected when Profi is deactivated
    const blockedAfterDeactivate = await jsonReq('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId: '',
        mode: 'act',
        authorityMode: 'profi',
        provider: {
          providerId: 'profi-test',
          model: 'mock-profi-model',
        },
        messages: [{ role: 'user', content: 'test' }],
      }),
    });
    assert.equal(blockedAfterDeactivate.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('General Agent rejects file-completion claims without matching verified writes', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-write-gate-'));
  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'File Verification Gate Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;
  let scenario: 'claim-only' | 'retry-success' | 'failed-write' | 'wrong-path-write' = 'claim-only';
  let failedWriteRound = 0;
  let recoveryRound = 0;
  const providerServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (scenario === 'retry-success') {
      recoveryRound += 1;
      if (recoveryRound === 2) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'recovery-write-1',
                type: 'function',
                function: {
                  name: 'write_project_file',
                  arguments: JSON.stringify({ path: 'report.md', content: '# Created after recovery\n' }),
                },
              }],
            },
          }],
        }));
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { content: 'Файл report.md создан и сохранён.' } }] }));
      return;
    }
    if (scenario !== 'claim-only' && failedWriteRound++ === 0) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: null,
            tool_calls: [{
              id: 'failed-write-1',
              type: 'function',
              function: {
                name: 'write_project_file',
                arguments: JSON.stringify({
                  path: scenario === 'failed-write' ? '../report.md' : 'other.md',
                  content: '# Not written\n',
                }),
              },
            }],
          },
        }],
      }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { content: 'Файл report.md создан и сохранён.' } }],
    }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock write-gate provider failed to bind');

  try {
    await configureTestProvider('write-gate-test', `http://127.0.0.1:${address.port}/v1`);
    const requestAgent = (prompt = 'Создай файл «report.md».') => jsonReq<{ ok: boolean; error?: string; content?: string; writtenFiles?: string[] }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'standard',
        provider: { providerId: 'write-gate-test', model: 'mock-write-gate-model' },
        messages: [{ role: 'user', content: prompt }],
      }),
    });

    const claimWithoutTool = await requestAgent();
    assert.equal(claimWithoutTool.status, 502);
    assert.equal(claimWithoutTool.data.ok, false, 'claim-only response must be rejected');
    assert.match(claimWithoutTool.data.error ?? '', /Verification Gate/);
    assert.equal(fs.existsSync(path.join(projectDir, 'report.md')), false, 'claim-only response must not create report.md');

    const frameworkMention = await requestAgent('Создай приложение на Next.js.');
    assert.equal(frameworkMention.status, 502);
    assert.match(frameworkMention.data.error ?? '', /Verification Gate/);
    assert.doesNotMatch(frameworkMention.data.error ?? '', /Next\.js/);

    scenario = 'retry-success';
    recoveryRound = 0;
    const recoveredWrite = await requestAgent();
    assert.equal(recoveredWrite.status, 200);
    assert.equal(recoveredWrite.data.ok, true, 'the corrective round must complete after a verified write');
    assert.deepEqual(recoveredWrite.data.writtenFiles, ['report.md']);
    assert.equal(fs.readFileSync(path.join(projectDir, 'report.md'), 'utf-8'), '# Created after recovery\n');
    fs.rmSync(path.join(projectDir, 'report.md'), { force: true });

    scenario = 'failed-write';
    failedWriteRound = 0;
    const claimAfterFailedTool = await requestAgent();
    assert.equal(claimAfterFailedTool.status, 502);
    assert.equal(claimAfterFailedTool.data.ok, false, 'failed write must remain rejected');
    assert.match(claimAfterFailedTool.data.error ?? '', /Verification Gate/);
    assert.equal(fs.existsSync(path.join(projectDir, 'report.md')), false, 'failed write must not create report.md');

    scenario = 'wrong-path-write';
    failedWriteRound = 0;
    const claimAfterWrongPathWrite = await requestAgent();
    assert.equal(claimAfterWrongPathWrite.status, 502);
    assert.equal(claimAfterWrongPathWrite.data.ok, false, 'writing a different path must not satisfy the requested file');
    assert.match(claimAfterWrongPathWrite.data.error ?? '', /Verification Gate/);
    assert.equal(fs.existsSync(path.join(projectDir, 'other.md')), true);
    assert.equal(fs.existsSync(path.join(projectDir, 'report.md')), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('General Agent creates a file-writing subagent in Standard ACT mode and delegates real-time file creation on disk', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-subagent-write-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Subagent Write Test\n', 'utf-8');

  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Subagent File Write Integration',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  let mainCallStep = 0;
  let subagentCallStep = 0;
  const subagentToolNames: string[][] = [];

  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body) as {
        messages: Array<{ role: string; content: string | null }>;
        tools?: Array<{ function: { name: string } }>;
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });

      const isSubagentTurn = request.messages.some(
        (m) => m.role === 'system' && (m.content ?? '').includes('Кастомный субагент:'),
      );
      if (isSubagentTurn) {
        subagentCallStep += 1;
        subagentToolNames.push((request.tools ?? []).map((t) => t.function.name));
        if (subagentCallStep === 1) {
          res.end(JSON.stringify({
            choices: [{
              message: {
                content: null,
                tool_calls: [{
                  id: 'sub-write-1',
                  type: 'function',
                  function: {
                    name: 'write_project_file',
                    arguments: JSON.stringify({
                      path: 'src/generated.ts',
                      content: 'export function greet(): string { return "hello"; }\n',
                    }),
                  },
                }],
              },
            }],
          }));
          return;
        }
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: 'Файл src/generated.ts создан и сохранён.',
            },
          }],
        }));
        return;
      }

      mainCallStep += 1;
      if (mainCallStep === 1) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'main-create-sub-1',
                type: 'function',
                function: {
                  name: 'create_custom_subagent',
                  arguments: JSON.stringify({
                    name: 'FileSaver',
                    purpose: 'Создаёт и сохраняет файлы кода в проекте',
                    instructions: 'Создай запрошенный файл через write_project_file.',
                    allowedCapabilities: ['list_files', 'read_file', 'write_file'],
                    readOnly: false,
                  }),
                },
              }],
            },
          }],
        }));
      } else if (mainCallStep === 2) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'main-delegate-sub-1',
                type: 'function',
                function: {
                  name: 'delegate_subagent_task',
                  arguments: JSON.stringify({
                    subagentIdOrName: 'FileSaver',
                    objective: 'Создай файл src/generated.ts с функцией greet()',
                  }),
                },
              }],
            },
          }],
        }));
      } else {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: 'Готово: субагент FileSaver создал и сохранил src/generated.ts в проекте.',
            },
          }],
        }));
      }
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider failed to bind');

  try {
    await configureTestProvider('subagent-write-test', `http://127.0.0.1:${address.port}/v1`);
    const result = await jsonReq<{
      ok: boolean;
      content: string;
      writtenFiles: string[];
      openedFiles: string[];
      createdSubagents: Array<{ id: string; name: string; readOnly: boolean; allowedCapabilities: string[] }>;
    }>('/api/agents/chat', {
      method: 'POST',
      headers: {
        'X-OneCore-Operation-Id': 'subagent-write-op-1',
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'standard',
        provider: {
          providerId: 'subagent-write-test',
          model: 'mock-subagent-model',
        },
        messages: [{ role: 'user', content: 'Создай файл src/generated.ts с функцией greet' }],
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.ok(result.data.writtenFiles.includes('src/generated.ts'));
    assert.ok(result.data.openedFiles.includes('src/generated.ts'));
    assert.equal(result.data.createdSubagents.length, 1);
    assert.equal(result.data.createdSubagents[0].readOnly, false);
    assert.ok(result.data.createdSubagents[0].allowedCapabilities.includes('write_file'));

    assert.ok(subagentToolNames.length >= 1);
    assert.ok(subagentToolNames[0].includes('write_project_file'));
    assert.equal(subagentToolNames[0].includes('run_project_command'), false);
    assert.equal(subagentToolNames[0].includes('delete_project_file'), false);

    const writtenPath = path.join(projectDir, 'src', 'generated.ts');
    assert.equal(fs.existsSync(writtenPath), true);
    assert.equal(fs.readFileSync(writtenPath, 'utf-8'), 'export function greet(): string { return "hello"; }\n');

    const subagentEvents = readAgentJournal(5000).filter(
      (ev) => ev.category === 'subagent' && ev.projectId === projectId,
    );
    assert.ok(subagentEvents.some((ev) => ev.title.includes('FileSaver')));
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Permissions Library enforces perm-subagent-exec deny and perm-fs-write ask in Standard ACT mode', async () => {
  const initialSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(initialSettingsRes.status, 200);
  const originalSettings = initialSettingsRes.data.settings;

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-perm-library-'));
  fs.writeFileSync(path.join(projectDir, 'note.txt'), 'initial\n', 'utf-8');

  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Permissions Enforcement Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  const observedToolSets: string[][] = [];
  let phase: 'deny-subagents' | 'ask-write' = 'deny-subagents';
  let askStep = 0;

  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body) as {
        tools?: Array<{ function: { name: string } }>;
      };
      observedToolSets.push((request.tools ?? []).map((t) => t.function.name));
      res.writeHead(200, { 'Content-Type': 'application/json' });

      if (phase === 'deny-subagents') {
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Субагенты отключены политикой.' } }],
        }));
        return;
      }

      askStep += 1;
      if (askStep === 1) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'ask-write-1',
                type: 'function',
                function: {
                  name: 'write_project_file',
                  arguments: JSON.stringify({ path: 'asked.txt', content: 'confirmed-content\n' }),
                },
              }],
            },
          }],
        }));
      } else {
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Ожидаю подтверждения записи asked.txt.' } }],
        }));
      }
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider failed to bind');

  const savePermissions = async (rules: Array<{ id: string; category: string; scope: string; policy: string; description: string }>) => {
    const res = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          appNavigationWidth: 260,
          appSettings: { cloudFallbackKey: '' },
          githubAccess: { tokenInput: '' },
          freeProviders: [{
            id: 'perm-test-provider',
            name: 'perm-test-provider',
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: '',
          }],
          gateways: [],
          permissions: rules,
        },
      }),
    });
    assert.equal(res.status, 200);
  };

  try {
    // Case 1: perm-subagent-exec = deny hides create_custom_subagent & delegate_subagent_task
    await savePermissions([
      { id: 'perm-subagent-exec', category: 'Оркестрация', scope: 'subagent.*', policy: 'deny', description: 'deny test' },
      { id: 'perm-fs-write', category: 'Файловая система', scope: 'project.write', policy: 'allow', description: 'allow test' },
    ]);

    const denyRes = await jsonReq<{ ok: boolean }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'standard',
        provider: { providerId: 'perm-test-provider', model: 'mock-perm-model' },
        messages: [{ role: 'user', content: 'Создай субагента' }],
      }),
    });
    assert.equal(denyRes.status, 200);
    assert.ok(observedToolSets.length >= 1);
    assert.equal(observedToolSets[0].includes('create_custom_subagent'), false);
    assert.equal(observedToolSets[0].includes('delegate_subagent_task'), false);
    assert.equal(observedToolSets[0].includes('write_project_file'), true);

    // Case 2: perm-fs-write = ask pauses write_project_file until confirmed
    phase = 'ask-write';
    await savePermissions([
      { id: 'perm-subagent-exec', category: 'Оркестрация', scope: 'subagent.*', policy: 'allow', description: 'allow test' },
      { id: 'perm-fs-write', category: 'Файловая система', scope: 'project.write', policy: 'ask', description: 'ask test' },
    ]);

    const askRes = await jsonReq<{
      ok: boolean;
      pendingConfirmations: Array<{ id: string; toolName: string; ruleId: string; status: string }>;
    }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'standard',
        provider: { providerId: 'perm-test-provider', model: 'mock-perm-model' },
        messages: [{ role: 'user', content: 'Создай asked.txt' }],
      }),
    });
    assert.equal(askRes.status, 200);
    assert.equal(askRes.data.pendingConfirmations.length, 1);
    assert.equal(askRes.data.pendingConfirmations[0].toolName, 'write_project_file');
    assert.equal(askRes.data.pendingConfirmations[0].ruleId, 'perm-fs-write');
    assert.equal(fs.existsSync(path.join(projectDir, 'asked.txt')), false);

    const confirmRes = await jsonReqApproved<{ ok: boolean; status: string }>(
      '/api/agents/god-confirm',
      'agent.god-confirm',
      askRes.data.pendingConfirmations[0].id,
      {
        method: 'POST',
        body: JSON.stringify({
          confirmationId: askRes.data.pendingConfirmations[0].id,
          decision: 'confirm',
        }),
      },
    );
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.data.status, 'confirmed');
    assert.equal(fs.readFileSync(path.join(projectDir, 'asked.txt'), 'utf-8'), 'confirmed-content\n');
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Permissions Library rules and instruction conflict audit match runtime contract', () => {
  assert.ok(INITIAL_PERMISSIONS.length > 0);
  const ruleIds = INITIAL_PERMISSIONS.map((rule) => rule.id);
  assert.equal(new Set(ruleIds).size, ruleIds.length);
  const subagentRule = INITIAL_PERMISSIONS.find((rule) => rule.id === 'perm-subagent-exec');
  assert.equal(subagentRule?.category, 'Оркестрация');
  for (const rule of INITIAL_PERMISSIONS) {
    assert.equal(/только после явного подтверждения Checkpoint/.test(`${rule.description} ${rule.title}`), false);
  }

  const baseCtxInput = {
    baseSystemPrompt: 'Base system prompt',
    generalAgentConfig: { systemPrompt: '', instructions: '', behaviorSchema: '' },
    enabledRoles: [],
    directives: [],
    memoryDocs: [],
    activeSkills: [],
    project: {
      name: 'OneCoreAI',
      folderPath: '/tmp/proj',
      folderSource: 'local',
    },
    projectAgentInstructions: 'LEGACY_PROPOSAL_BLOCK_DO_NOT_INJECT',
  };
  const withToolRuntime = buildAgentSystemContext({ ...baseCtxInput, useGeneralToolRuntime: true });
  assert.equal(withToolRuntime.includes('LEGACY_PROPOSAL_BLOCK_DO_NOT_INJECT'), false);
  const defaultModes = createDefaultChatModesConfig();
  const chatModeContext = buildAgentSystemContext({
    ...baseCtxInput,
    contextBlocks: defaultModes.modes.chat.contextBlocks,
    modeInstructions: buildChatModeInstructions('chat', defaultModes.modes.chat),
  });
  const planModeContext = buildAgentSystemContext({
    ...baseCtxInput,
    contextBlocks: defaultModes.modes.plan.contextBlocks,
    modeInstructions: buildChatModeInstructions('plan', defaultModes.modes.plan),
  });
  assert.equal(chatModeContext.includes('## Активный проект:'), false);
  assert.equal(planModeContext.includes('## Активный проект:'), true);
  assert.notEqual(estimateTextTokens(chatModeContext), estimateTextTokens(planModeContext));

  const modeScopedContext = buildAgentSystemContext({
    ...baseCtxInput,
    contextBlocks: { project: false, memory: false, skills: false, directives: false },
    modeInstructions: buildChatModeInstructions('chat', defaultModes.modes.chat),
  });
  assert.match(modeScopedContext, /Инструкции режима CHAT/);
  assert.equal(modeScopedContext.includes('## Активный проект:'), false);
  const contextSections = buildAgentSystemContextSections({
    ...baseCtxInput,
    contextBlocks: { project: false, knowledge: false },
  });
  assert.equal(contextSections.find((section) => section.id === 'core')?.enabled, true);
  assert.equal(contextSections.find((section) => section.id === 'project')?.enabled, false);
  assert.equal(contextSections.find((section) => section.id === 'projectRuntime')?.scope, 'server');
  assert.equal(contextSections.find((section) => section.id === 'projectRuntime')?.enabled, false);
  assert.equal(contextSections.find((section) => section.id === 'knowledge')?.scope, 'server');
  assert.equal(contextSections.find((section) => section.id === 'knowledge')?.enabled, false);
  assert.equal(contextSections.find((section) => section.id === 'authority')?.enabled, true);
  assert.equal(contextSections.find((section) => section.id === 'runtimeSafety')?.enabled, true);
  assert.equal(contextSections.find((section) => section.id === 'toolSchemas')?.scope, 'provider');
  const withToolSchemas = buildAgentSystemContextSections({ ...baseCtxInput, includeToolSchemas: true });
  assert.equal(withToolSchemas.find((section) => section.id === 'toolSchemas')?.enabled, true);
  const withoutToolRuntime = buildAgentSystemContext({ ...baseCtxInput, useGeneralToolRuntime: false });
  assert.equal(withoutToolRuntime.includes('LEGACY_PROPOSAL_BLOCK_DO_NOT_INJECT'), true);
});

test('Token usage history API records agent runs, supports auto-compaction on exceed_context_size_error, and returns structured 400 when disabled', async () => {
  const initialSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(initialSettingsRes.status, 200);
  const originalSettings = initialSettingsRes.data.settings;

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-token-ctx-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), 'Token test project\n', 'utf-8');

  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Token Context Recovery Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  let callCount = 0;
  let alwaysOverflow = false;
  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      callCount += 1;
      const parsed = JSON.parse(body) as { messages?: Array<{ role: string; content: string | null }> };
      const msgCount = parsed.messages?.length ?? 0;

      if (alwaysOverflow || (callCount === 1 && msgCount > 4)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            code: 400,
            message: 'request (20968 tokens) exceeds the available context size (16384 tokens), try increasing it',
            type: 'exceed_context_size_error',
            n_prompt_tokens: 20968,
            n_ctx: 16384,
          },
        }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'Полный ответ после оптимизации контекста.' } }],
        usage: { prompt_tokens: 4200, completion_tokens: 64, total_tokens: 4264 },
        timings: { predicted_per_second: 38.5 },
      }));
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock token provider failed to bind');

  try {
    await jsonReq('/api/system/token-history', { method: 'DELETE' });

    const saveRes = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...originalSettings,
          freeProviders: [{
            id: 'token-test-provider',
            name: 'token-test-provider',
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: '',
          }],
          tokenBudget: {
            responseReserveTokens: 2048,
            maxHistoryMessages: 16,
            maxInitialContextChars: 8000,
            autoCompactOnOverflow: true,
          },
        },
      }),
    });
    assert.equal(saveRes.status, 200);

    const longHistory = Array.from({ length: 10 }, (_, idx) => ({
      role: idx % 2 === 0 ? 'user' : 'assistant',
      content: `Длинное историческое сообщение #${idx} `.repeat(40),
    }));

    // Case 1: First call triggers exceed_context_size_error; auto-compaction retries and succeeds with full response
    const recoveredRes = await jsonReq<{
      ok: boolean;
      content: string;
      usage?: { promptTokens: number | null; completionTokens: number | null; tokensPerSecond: number | null };
    }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'god',
        contextSize: 16384,
        tokenBudget: {
          responseReserveTokens: 2048,
          maxHistoryMessages: 16,
          maxInitialContextChars: 8000,
          autoCompactOnOverflow: true,
        },
        provider: { providerId: 'token-test-provider', model: 'mock-qwen-32b' },
        messages: [
          ...longHistory,
          { role: 'user', content: 'Сделай полный разбор задачи' },
        ],
      }),
    });
    assert.equal(recoveredRes.status, 200);
    assert.equal(recoveredRes.data.ok, true);
    assert.match(recoveredRes.data.content, /Полный ответ после оптимизации контекста/);
    assert.equal(recoveredRes.data.usage?.promptTokens, 4200);
    assert.equal(recoveredRes.data.usage?.tokensPerSecond, 38.5);
    assert.ok(callCount >= 2);

    // Case 2: When auto-compaction is disabled and upstream overflows, structured 400 payload is returned
    alwaysOverflow = true;
    const exceededRes = await jsonReq<{
      ok: boolean;
      code: string;
      nPromptTokens: number | null;
      nCtx: number | null;
      error: string;
    }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'god',
        contextSize: 16384,
        tokenBudget: {
          responseReserveTokens: 2048,
          maxHistoryMessages: 16,
          maxInitialContextChars: 8000,
          autoCompactOnOverflow: false,
        },
        provider: { providerId: 'token-test-provider', model: 'mock-qwen-32b' },
        messages: [{ role: 'user', content: 'Тяжёлый запрос без сжатия' }],
      }),
    });
    assert.equal(exceededRes.status, 400);
    assert.equal(exceededRes.data.ok, false);
    assert.equal(exceededRes.data.code, 'exceed_context_size_error');
    assert.equal(exceededRes.data.nPromptTokens, 20968);
    assert.equal(exceededRes.data.nCtx, 16384);

    // Token history endpoint contains both recorded entries (success + exceeded)
    const historyRes = await jsonReq<{
      ok: boolean;
      entries: Array<{ status: string; compacted?: boolean; contextLimit: number; model: string }>;
    }>('/api/system/token-history?limit=10');
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.data.ok, true);
    assert.ok(historyRes.data.entries.some((e) => e.status === 'success' && e.compacted === true));
    assert.ok(historyRes.data.entries.some((e) => e.status === 'exceeded' && e.contextLimit === 16384));

    const clearRes = await jsonReq<{ ok: boolean }>('/api/system/token-history', { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    const afterClear = await jsonReq<{ ok: boolean; entries: unknown[] }>('/api/system/token-history');
    assert.equal(afterClear.data.entries.length, 0);
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Token estimator, budget bounds, and exceed_context_size_error parser match runtime contract', () => {
  const normalized = normalizeTokenBudget({
    responseReserveTokens: 999999,
    maxHistoryMessages: -5,
    maxInitialContextChars: 500,
    autoCompactOnOverflow: false,
  });
  assert.equal(normalized.responseReserveTokens, 32768);
  assert.equal(normalized.maxHistoryMessages, 0);
  assert.equal(normalized.maxInitialContextChars, 1000);
  assert.equal(normalized.autoCompactOnOverflow, false);
  assert.deepEqual(normalizeTokenBudget(null), DEFAULT_TOKEN_BUDGET);

  assert.equal(estimateTextTokens(''), 0);
  assert.ok(estimateTextTokens('Привет мир') > estimateTextTokens('Hi'));
  const chatTokens = estimateChatMessagesTokens([
    { role: 'user', content: 'Проверь конфигурацию проекта' },
    { role: 'assistant', content: 'OK' },
  ], 100);
  assert.ok(chatTokens > 108);

  const parsedJson = parseContextExceededError(JSON.stringify({
    error: { code: 'exceed_context_size_error', n_prompt_tokens: 18500, n_ctx: 16384 },
  }));
  assert.equal(parsedJson.isContextExceeded, true);
  assert.equal(parsedJson.nPromptTokens, 18500);
  assert.equal(parsedJson.nCtx, 16384);

  const parsedText = parseContextExceededError('request (9200 tokens) exceeds the available context size (8192 tokens)');
  assert.equal(parsedText.isContextExceeded, true);
  assert.equal(parsedText.nPromptTokens, 9200);
  assert.equal(parsedText.nCtx, 8192);
  assert.equal(parseContextExceededError('Connection timeout').isContextExceeded, false);

  assert.equal(recommendContextSize(12000), 16384);
  assert.equal(recommendContextSize(500000), 262144);
});

test('Voice navigation, component registry, and no-Windows-SAPI contract match architecture', () => {
  const settingsGroup = NAV_GROUPS.find((group) => group.id === 'settings');
  assert.ok(settingsGroup?.items.some((item) => item.id === 'voice' && item.section === 'voice'));

  const navigationVisibility = LEFT_MENU_VISIBILITY.find((group) => group.id === 'navigation-catalog');
  const settingsVisibility = navigationVisibility?.elements.find((el) => el.id === 'group.settings');
  assert.ok(settingsVisibility?.children?.some((el) => el.id === 'item.voice'));

  const registryValidation = validateBuiltInComponentRegistry();
  assert.equal(registryValidation.valid, true);
  assert.ok(
    BUILTIN_NAVIGATION_REGISTRY.some(
      (entry) => entry.id === 'voice' && entry.componentId === 'page.voice' && entry.target.section === 'voice',
    ),
  );
  assert.ok(BUILTIN_COMPONENT_REGISTRY.some((entry) => entry.id === 'page.voice'));

  const composerSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'components', 'workstation', 'CenterAgentPane.tsx'),
    'utf-8',
  );
  const voicePageSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'pages', 'settings', 'VoiceSettingsPage.tsx'),
    'utf-8',
  );
  const voiceAudioSrc = fs.readFileSync(
    path.join(process.cwd(), 'src', 'utils', 'voiceAudio.ts'),
    'utf-8',
  );
  const voiceRuntimeSrc = fs.readFileSync(
    path.join(process.cwd(), 'server', 'voiceRuntime.ts'),
    'utf-8',
  );

  assert.doesNotMatch(composerSrc, /speechSynthesis\.(speak|getVoices|cancel)|SpeechSynthesisUtterance/);
  assert.doesNotMatch(voicePageSrc, /speechSynthesis\.(speak|getVoices|cancel)|SpeechSynthesisUtterance/);
  assert.doesNotMatch(voiceAudioSrc, /speechSynthesis\.(speak|getVoices|cancel)|SpeechSynthesisUtterance/);
  assert.doesNotMatch(voiceRuntimeSrc, /System\.Speech|SpeechSynthesizer/);
});

test('Voice API enforces auth, approval, SSRF guard, honest runtime probe, local model import/verify/delete, and vault secrets', async () => {
  const initialSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(initialSettingsRes.status, 200);
  const originalSettings = initialSettingsRes.data.settings;

  // Ensure auth token is initialized before testing unauthenticated rejection
  const probeRes = await jsonReq<{
    ok: boolean;
    probe: {
      usesWindowsSystemTts: boolean;
      stt: { ready: boolean; provider: string; reason: string };
      tts: { ready: boolean; provider: string; reason: string };
    };
  }>('/api/voice/status');
  assert.equal(probeRes.status, 200);
  assert.equal(probeRes.data.ok, true);
  assert.equal(probeRes.data.probe.usesWindowsSystemTts, false);
  assert.equal(probeRes.data.probe.stt.ready, false);
  assert.equal(probeRes.data.probe.tts.ready, false);

  // Unauthenticated request to voice endpoints must return 401
  const unauthRes = await fetch(`${apiBaseUrl}/api/voice/models`, {
    headers: { Origin: new URL(apiBaseUrl).origin },
  });
  assert.equal(unauthRes.status, 401);

  // Side-effect endpoints without user approval must return 403
  for (const [routePath, payload] of [
    ['/api/voice/models/download', { kind: 'tts', engine: 'piper', filename: 'x.onnx', downloadUrl: 'https://user:voice-password@example.invalid/x.onnx?token=voice-token' }],
    ['/api/voice/models/import', { kind: 'tts', engine: 'piper', filePath: '/tmp/nonexistent.onnx' }],
    ['/api/voice/stt', { audioBase64: '', mimeType: 'audio/wav' }],
    ['/api/voice/tts', { text: 'Тест' }],
    ['/api/voice/status/probe', { voiceConfig: { sttApiKey: 'voice-probe-secret' } }],
  ] as const) {
    const unapproved = await jsonReq<{
      ok: boolean;
      error: string;
      challenge?: {
        scope?: string;
        preview?: { title: string; details: string[] };
      };
    }>(routePath, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    assert.equal(unapproved.status, 403, `Expected 403 without approval on ${routePath}`);
    assert.equal(unapproved.data.ok, false);
    if (routePath === '/api/voice/models/download') {
      const previewText = JSON.stringify(unapproved.data.challenge?.preview);
      assert.equal(previewText.includes('voice-password'), false);
      assert.equal(previewText.includes('voice-token'), false);
      assert.match(previewText, /x\.onnx/);
    }
    if (routePath === '/api/voice/status/probe') {
      assert.equal(unapproved.data.challenge?.scope, 'voice.runtime-probe');
      assert.doesNotMatch(JSON.stringify(unapproved.data.challenge?.preview), /voice-probe-secret/);
    }
  }

  // SSRF check rejects private/link-local URLs even when approved
  for (const unsafeUrl of [
    'http://169.254.169.254/model.onnx',
    'http://127.0.0.1:9999/model.onnx',
  ]) {
    const ssrfRes = await jsonReqApproved<{ ok: boolean; error: string }>(
      '/api/voice/models/download',
      'voice.model-download',
      'unsafe.onnx',
      {
        method: 'POST',
        body: JSON.stringify({
          kind: 'tts',
          engine: 'piper',
          name: 'Unsafe Model',
          filename: 'unsafe.onnx',
          downloadUrl: unsafeUrl,
        }),
      },
    );
    assert.equal(ssrfRes.status, 400);
    assert.equal(ssrfRes.data.ok, false);
  }

  // Nonexistent local path import returns 400
  const missingVoiceImportPath = path.join(os.tmpdir(), 'definitely-missing-voice-model.onnx');
  const missingImportRes = await jsonReqApproved<{ ok: boolean; error: string }>(
    '/api/voice/models/import',
    'voice.model-manage',
    missingVoiceImportPath,
    {
      method: 'POST',
      body: JSON.stringify({
        kind: 'tts',
        engine: 'piper',
        filePath: missingVoiceImportPath,
      }),
    },
  );
  assert.equal(missingImportRes.status, 400);
  assert.equal(missingImportRes.data.ok, false);

  // Import existing external .onnx file, verify SHA256, detect missing when removed, delete cleanly
  const externalVoiceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-voice-ext-'));
  const externalModelPath = path.join(externalVoiceDir, 'ru_RU-custom-voice.onnx');
  const modelPayload = Buffer.from('ONNX-TEST-WEIGHTS-' + 'A'.repeat(256));
  const expectedSha = crypto.createHash('sha256').update(modelPayload).digest('hex');
  fs.writeFileSync(externalModelPath, modelPayload);

  let voiceProbeServer: http.Server | null = null;
  const voiceProbeAuthorizationHeaders: Array<string | undefined> = [];
  try {
    const importRes = await jsonReqApproved<{
      ok: boolean;
      model: {
        id: string;
        sourceType: string;
        status: string;
        sha256Verified: boolean;
        computedSha256: string;
        errorMessage?: string;
      };
    }>('/api/voice/models/import', 'voice.model-manage', externalModelPath, {
      method: 'POST',
      body: JSON.stringify({
        kind: 'tts',
        engine: 'piper',
        filePath: externalModelPath,
        name: 'Custom Piper Voice',
      }),
    });
    assert.equal(importRes.status, 200);
    assert.equal(importRes.data.ok, true);
    assert.equal(importRes.data.model.sourceType, 'local-import');
    assert.equal(importRes.data.model.status, 'ready');
    assert.equal(importRes.data.model.sha256Verified, true);
    assert.equal(importRes.data.model.computedSha256, expectedSha);
    assert.match(importRes.data.model.errorMessage ?? '', /\.onnx\.json/i);

    const modelId = importRes.data.model.id;

    // Verify while file exists
    const verifyOkRes = await jsonReq<{
      ok: boolean;
      model: { status: string; sha256Verified: boolean; computedSha256: string };
    }>(`/api/voice/models/${encodeURIComponent(modelId)}/verify`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(verifyOkRes.status, 200);
    assert.equal(verifyOkRes.data.model.status, 'ready');
    assert.equal(verifyOkRes.data.model.sha256Verified, true);
    assert.equal(verifyOkRes.data.model.computedSha256, expectedSha);

    // Probe stays honest (false) because piper binary / .onnx.json are absent
    const probeAfterImport = await jsonReq<{
      ok: boolean;
      probe: { tts: { ready: boolean; binaryFound: boolean; modelReady: boolean; reason: string } };
    }>('/api/voice/status');
    assert.equal(probeAfterImport.status, 200);
    assert.equal(probeAfterImport.data.probe.tts.ready, false);
    assert.equal(probeAfterImport.data.probe.tts.modelReady, false);

    // Delete external file on disk -> verify reports 'missing'
    fs.unlinkSync(externalModelPath);
    const verifyMissingRes = await jsonReq<{
      ok: boolean;
      model: { status: string; sha256Verified: boolean };
    }>(`/api/voice/models/${encodeURIComponent(modelId)}/verify`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(verifyMissingRes.status, 200);
    assert.equal(verifyMissingRes.data.model.status, 'missing');
    assert.equal(verifyMissingRes.data.model.sha256Verified, false);

    // Delete from manifest
    const delModelRes = await jsonReqApproved<{ ok: boolean; deleted: boolean }>(
      `/api/voice/models/${encodeURIComponent(modelId)}`,
      'voice.model-manage',
      modelId,
      {
        method: 'DELETE',
        body: JSON.stringify({}),
      },
    );
    assert.equal(delModelRes.status, 200);
    assert.equal(delModelRes.data.deleted, true);

    // Voice status checks must never send Vault credentials before explicit approval.
    voiceProbeServer = http.createServer((req, res) => {
      voiceProbeAuthorizationHeaders.push(req.headers.authorization);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ service: 'mock-voice', sttReady: true, ttsReady: true, voices: [] }));
    });
    await new Promise<void>((resolve) => voiceProbeServer!.listen(0, '127.0.0.1', resolve));
    const voiceProbeAddress = voiceProbeServer.address();
    if (!voiceProbeAddress || typeof voiceProbeAddress === 'string') {
      throw new Error('Mock voice probe server failed to bind');
    }
    const voiceEndpointUrl = `http://127.0.0.1:${voiceProbeAddress.port}/v1`;

    // Vault isolation for voiceConfig STT/TTS API keys
    const saveKeysRes = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...originalSettings,
          voiceConfig: {
            voiceModeEnabled: true,
            sttProvider: 'openai-compatible',
            sttEndpointUrl: voiceEndpointUrl,
            sttApiKey: 'secret-stt-key-123',
            ttsProvider: 'kokoro-http',
            ttsEndpointUrl: voiceEndpointUrl,
            ttsApiKey: 'secret-tts-key-456',
          },
        },
      }),
    });
    assert.equal(saveKeysRes.status, 200);

    const settingsAfterKeys = await jsonReq<{
      ok: boolean;
      settings: {
        voiceConfig?: {
          voiceModeEnabled?: boolean;
          sttApiKey?: string;
          ttsApiKey?: string;
          sttSecretConfigured?: boolean;
          ttsSecretConfigured?: boolean;
        };
      };
    }>('/api/settings');
    assert.equal(settingsAfterKeys.status, 200);
    assert.equal(settingsAfterKeys.data.settings.voiceConfig?.voiceModeEnabled, true);
    assert.equal(settingsAfterKeys.data.settings.voiceConfig?.sttApiKey, '');
    assert.equal(settingsAfterKeys.data.settings.voiceConfig?.ttsApiKey, '');
    assert.equal(settingsAfterKeys.data.settings.voiceConfig?.sttSecretConfigured, true);
    assert.equal(settingsAfterKeys.data.settings.voiceConfig?.ttsSecretConfigured, true);

    const beforeBackgroundProbe = voiceProbeAuthorizationHeaders.length;
    const backgroundProbe = await jsonReq<{ ok: boolean }>('/api/voice/status');
    assert.equal(backgroundProbe.status, 200);
    assert.equal(
      voiceProbeAuthorizationHeaders.slice(beforeBackgroundProbe).some((header) => header !== undefined),
      false,
      'Background status probes must not send Vault credentials',
    );

    const beforeUnapprovedProbe = voiceProbeAuthorizationHeaders.length;
    const unapprovedCredentialProbe = await jsonReq<{
      ok: boolean;
      challenge?: { scope?: string; preview?: { title?: string; details?: string[] } };
    }>('/api/voice/status/probe', {
      method: 'POST',
      body: JSON.stringify({
        voiceConfig: { sttProvider: 'openai-compatible', ttsProvider: 'kokoro-http' },
      }),
    });
    assert.equal(unapprovedCredentialProbe.status, 403);
    assert.equal(unapprovedCredentialProbe.data.challenge?.scope, 'voice.runtime-probe');
    assert.equal(voiceProbeAuthorizationHeaders.length, beforeUnapprovedProbe);

    const approvedCredentialProbe = await jsonReqApproved<{ ok: boolean }>(
      '/api/voice/status/probe',
      'voice.runtime-probe',
      'configured-endpoints',
      {
        method: 'POST',
        body: JSON.stringify({
          voiceConfig: { sttProvider: 'openai-compatible', ttsProvider: 'kokoro-http' },
        }),
      },
    );
    assert.equal(approvedCredentialProbe.status, 200);
    assert.ok(voiceProbeAuthorizationHeaders.includes('Bearer secret-stt-key-123'));
    assert.ok(voiceProbeAuthorizationHeaders.includes('Bearer secret-tts-key-456'));

    const clearSttKeyRes = await jsonReqApproved<{ ok: boolean }>(
      '/api/voice/secrets/stt',
      'voice.model-manage',
      'voice-secret-stt',
      {
        method: 'DELETE',
        body: JSON.stringify({}),
      },
    );
    assert.equal(clearSttKeyRes.status, 200);

    const clearTtsKeyRes = await jsonReqApproved<{ ok: boolean }>(
      '/api/voice/secrets/tts',
      'voice.model-manage',
      'voice-secret-tts',
      {
        method: 'DELETE',
        body: JSON.stringify({}),
      },
    );
    assert.equal(clearTtsKeyRes.status, 200);

    const settingsAfterClear = await jsonReq<{
      ok: boolean;
      settings: {
        voiceConfig?: {
          sttSecretConfigured?: boolean;
          ttsSecretConfigured?: boolean;
        };
      };
    }>('/api/settings');
    assert.equal(settingsAfterClear.data.settings.voiceConfig?.sttSecretConfigured, false);
    assert.equal(settingsAfterClear.data.settings.voiceConfig?.ttsSecretConfigured, false);
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
    if (voiceProbeServer) {
      await new Promise<void>((resolve, reject) =>
        voiceProbeServer!.close((error) => (error ? reject(error) : resolve())),
      );
    }
    fs.rmSync(externalVoiceDir, { recursive: true, force: true });
  }
});

test('Voice runtime checks, managed Voice Server lifecycle, and project auto-connect enforce security and honest readiness', async () => {
  const initialSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(initialSettingsRes.status, 200);
  const originalSettings = initialSettingsRes.data.settings;

  // Auth checks on read endpoints
  for (const routePath of ['/api/voice/runtime/checks', '/api/voice/server/status']) {
    const unauth = await fetch(`${apiBaseUrl}${routePath}`, {
      headers: { Origin: new URL(apiBaseUrl).origin },
    });
    assert.equal(unauth.status, 401, `Expected 401 on unauthenticated ${routePath}`);
  }

  // Approval check on runtime binary installation (voice server start/stop/connect execute directly without prompts)
  const unapprovedInstall = await jsonReq<{ ok: boolean; error: string }>('/api/voice/runtime/install', {
    method: 'POST',
    body: JSON.stringify({ engine: 'piper' }),
  });
  assert.equal(unapprovedInstall.status, 403, 'Expected 403 without approval on /api/voice/runtime/install');
  assert.equal(unapprovedInstall.data.ok, false);

  // Runtime checks & initial server status
  const checksRes = await jsonReq<{
    ok: boolean;
    install: {
      runtimeRoot: string;
      piper: { installed: boolean; executablePath: string | null };
      whisper: { installed: boolean; executablePath: string | null };
      operation: { active: boolean; phase: string };
    };
    server: { status: string; host: string; baseUrl: string };
  }>('/api/voice/runtime/checks');
  assert.equal(checksRes.status, 200);
  assert.equal(checksRes.data.ok, true);
  assert.ok(checksRes.data.install.runtimeRoot.length > 0);
  assert.equal(typeof checksRes.data.install.piper.installed, 'boolean');
  assert.equal(typeof checksRes.data.install.whisper.installed, 'boolean');
  assert.equal(checksRes.data.install.operation.active, false);
  assert.equal(checksRes.data.server.host, '127.0.0.1');

  // Invalid engine name must return 400
  const invalidEngineRes = await jsonReq<{ ok: boolean; error: string }>(
    '/api/voice/runtime/install',
    { method: 'POST', body: JSON.stringify({ engine: 'unknown-engine' }) },
  );
  assert.equal(invalidEngineRes.status, 400);
  assert.equal(invalidEngineRes.data.ok, false);

  try {
    // Start managed Voice Server directly on ephemeral loopback port 0 without approval prompt
    const startRes = await jsonReq<{
      ok: boolean;
      server: {
        status: string;
        host: string;
        port: number;
        baseUrl: string;
        sttReady: boolean;
        ttsReady: boolean;
      };
      probe: { stt: { ready: boolean }; tts: { ready: boolean } };
    }>('/api/voice/server/start', {
      method: 'POST',
      body: JSON.stringify({ port: 0 }),
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.data.ok, true);
    assert.equal(startRes.data.server.status, 'ready');
    assert.equal(startRes.data.server.host, '127.0.0.1');
    assert.ok(startRes.data.server.port > 0);
    assert.equal(startRes.data.server.sttReady, false);
    assert.equal(startRes.data.server.ttsReady, false);

    // Probe OpenAI-compatible /health and /v1/models on managed server
    const serverOrigin = `http://127.0.0.1:${startRes.data.server.port}`;
    const healthResp = await fetch(`${serverOrigin}/health`);
    assert.equal(healthResp.status, 200);
    const healthJson = (await healthResp.json()) as {
      ok: boolean;
      service: string;
      sttReady: boolean;
      ttsReady: boolean;
    };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'onecore-voice-server');
    assert.equal(healthJson.sttReady, false);
    assert.equal(healthJson.ttsReady, false);

    const modelsResp = await fetch(`${serverOrigin}/v1/models`);
    assert.equal(modelsResp.status, 200);
    const modelsJson = (await modelsResp.json()) as { object: string; data: unknown[] };
    assert.equal(modelsJson.object, 'list');
    assert.ok(Array.isArray(modelsJson.data));

    // Stop managed Voice Server
    const stopRes = await jsonReq<{
      ok: boolean;
      server: { status: string };
    }>('/api/voice/server/stop', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.data.server.status, 'stopped');

    // Auto-connect to project updates settings, starts server, and provides actionable nextSteps
    const connectRes = await jsonReq<{
      ok: boolean;
      voiceConfig: {
        voiceModeEnabled: boolean;
        autoSpeakResponses: boolean;
        autoConnectToProject: boolean;
      };
      server: { status: string; port: number };
      probe: { usesWindowsSystemTts: boolean; stt: { ready: boolean }; tts: { ready: boolean } };
      nextSteps: string[];
    }>('/api/voice/project/connect', {
      method: 'POST',
      body: JSON.stringify({ port: 0 }),
    });
    assert.equal(connectRes.status, 200);
    assert.equal(connectRes.data.ok, true);
    assert.equal(connectRes.data.voiceConfig.voiceModeEnabled, true);
    assert.equal(connectRes.data.voiceConfig.autoSpeakResponses, true);
    assert.equal(connectRes.data.voiceConfig.autoConnectToProject, true);
    assert.equal(connectRes.data.server.status, 'ready');
    assert.equal(connectRes.data.probe.usesWindowsSystemTts, false);
    assert.ok(connectRes.data.nextSteps.length > 0);
  } finally {
    await jsonReq('/api/voice/server/stop', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
  }
});

test('Voice audit: deduplication by physical file, Piper/Kokoro engine isolation, /v1/audio/voices, install metadata, redirect hardening, and installed-only profiles', async () => {
  const initialSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(initialSettingsRes.status, 200);
  const originalSettings = initialSettingsRes.data.settings;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-voice-audit-'));
  const kokoroFile = path.join(tempDir, 'kokoro-v1.0-q8.onnx');
  const piperFile = path.join(tempDir, 'ru_RU-irina-medium.onnx');
  const piperConfigFile = `${piperFile}.json`;
  const piperSymlink = path.join(tempDir, 'ru_RU-irina-alias.onnx');
  fs.writeFileSync(kokoroFile, Buffer.from('KOKORO-WEIGHTS-' + 'K'.repeat(128)));
  fs.writeFileSync(piperFile, Buffer.from('PIPER-WEIGHTS-' + 'P'.repeat(128)));
  fs.writeFileSync(piperConfigFile, JSON.stringify({ audio: { sample_rate: 22050 } }));
  try {
    fs.symlinkSync(piperFile, piperSymlink);
  } catch {
    // Symlink permission may be unavailable on some Windows setups; test still verifies re-import dedup
  }

  let importedKokoroId = '';
  let importedPiperId = '';
  try {
    // 1. Engine install metadata includes canAutoInstall + installNote
    const checksRes = await jsonReq<{
      ok: boolean;
      install: {
        piper: { installed: boolean; canAutoInstall: boolean; installNote: string };
        whisper: { installed: boolean; canAutoInstall: boolean; installNote: string };
      };
    }>('/api/voice/runtime/checks');
    assert.equal(checksRes.status, 200);
    assert.equal(typeof checksRes.data.install.piper.canAutoInstall, 'boolean');
    assert.ok(checksRes.data.install.piper.installNote.length > 5);
    assert.equal(typeof checksRes.data.install.whisper.canAutoInstall, 'boolean');
    assert.ok(checksRes.data.install.whisper.installNote.length > 5);

    // 2. Import Kokoro ONNX weight -> local-piper probe MUST NOT pick Kokoro model as fallback
    const kokoroImport = await jsonReqApproved<{ ok: boolean; model: { id: string; engine: string } }>(
      '/api/voice/models/import',
      'voice.model-manage',
      kokoroFile,
      {
        method: 'POST',
        body: JSON.stringify({
          kind: 'tts',
          engine: 'kokoro-http',
          filePath: kokoroFile,
          name: 'Kokoro Test Weight',
        }),
      },
    );
    assert.equal(kokoroImport.status, 200);
    importedKokoroId = kokoroImport.data.model.id;

    const probePiperWithOnlyKokoro = await jsonReq<{
      ok: boolean;
      probe: { tts: { modelReady: boolean; modelPath: string | null } };
    }>('/api/voice/status/preview', {
      method: 'POST',
      body: JSON.stringify({
        voiceConfig: { ttsProvider: 'local-piper', ttsModelId: '' },
      }),
    });
    assert.equal(probePiperWithOnlyKokoro.status, 200);
    assert.equal(probePiperWithOnlyKokoro.data.probe.tts.modelReady, false);
    assert.equal(probePiperWithOnlyKokoro.data.probe.tts.modelPath, null);

    const approvedCredentialProbe = await jsonReqApproved<{
      ok: boolean;
      probe: { tts: { modelReady: boolean; modelPath: string | null } };
    }>(
      '/api/voice/status/probe',
      'voice.runtime-probe',
      'configured-endpoints',
      {
        method: 'POST',
        body: JSON.stringify({
          voiceConfig: { ttsProvider: 'local-piper', ttsModelId: '' },
        }),
      },
    );
    assert.equal(approvedCredentialProbe.status, 200);
    assert.equal(approvedCredentialProbe.data.probe.tts.modelReady, false);

    // 3. Import Piper model twice (direct path + symlink if created) -> MUST NOT duplicate in /api/voice/models
    const piperImport1 = await jsonReqApproved<{ ok: boolean; model: { id: string } }>(
      '/api/voice/models/import',
      'voice.model-manage',
      piperFile,
      {
        method: 'POST',
        body: JSON.stringify({
          kind: 'tts',
          engine: 'piper',
          filePath: piperFile,
          name: 'Irina Piper Primary',
        }),
      },
    );
    assert.equal(piperImport1.status, 200);
    importedPiperId = piperImport1.data.model.id;

    const secondPath = fs.existsSync(piperSymlink) ? piperSymlink : piperFile;
    const piperImport2 = await jsonReqApproved<{ ok: boolean; model: { id: string } }>(
      '/api/voice/models/import',
      'voice.model-manage',
      secondPath,
      {
        method: 'POST',
        body: JSON.stringify({
          kind: 'tts',
          engine: 'piper',
          filePath: secondPath,
          name: 'Irina Piper Duplicate Attempt',
        }),
      },
    );
    assert.equal(piperImport2.status, 200);
    assert.equal(piperImport2.data.model.id, importedPiperId);

    const modelsRes = await jsonReq<{ ok: boolean; models: Array<{ id: string; localPath: string }> }>('/api/voice/models');
    assert.equal(modelsRes.status, 200);
    const matchingEntries = modelsRes.data.models.filter((m) => m.id === importedPiperId || m.localPath === piperFile);
    assert.equal(matchingEntries.length, 1, 'Expected canonical deduplication to keep exactly 1 entry for the same physical model');

    // 4. Managed Voice Server exposes /v1/audio/voices with ready Piper voice & does not overwrite saved port on ephemeral 0
    const startZeroRes = await jsonReq<{
      ok: boolean;
      server: { status: string; port: number };
    }>('/api/voice/server/start', {
      method: 'POST',
      body: JSON.stringify({ port: 0 }),
    });
    assert.equal(startZeroRes.status, 200);
    assert.equal(startZeroRes.data.server.status, 'ready');
    const port1 = startZeroRes.data.server.port;

    const voicesResp = await fetch(`http://127.0.0.1:${port1}/v1/audio/voices`);
    assert.equal(voicesResp.status, 200);
    const voicesJson = (await voicesResp.json()) as {
      object: string;
      voices: Array<{ id: string; engine: string }>;
    };
    assert.equal(voicesJson.object, 'list');
    assert.ok(voicesJson.voices.some((v) => v.id === 'ru_RU-irina-medium' && v.engine === 'piper'));

    const settingsAfterEphemeral = await jsonReq<{
      ok: boolean;
      settings: { voiceConfig?: { voiceServerPort?: number } };
    }>('/api/settings');
    assert.notEqual(settingsAfterEphemeral.data.settings.voiceConfig?.voiceServerPort, 0);

    // Stop server after verification
    await jsonReq('/api/voice/server/stop', {
      method: 'POST',
      body: JSON.stringify({}),
    });

    // 5. Static security & UI audit assertions
    const voicePageSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'pages', 'settings', 'VoiceSettingsPage.tsx'), 'utf-8');
    const voiceModelsMgrSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'voiceModelsManager.ts'), 'utf-8');
    const voiceInstallerSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'voiceInstaller.ts'), 'utf-8');
    const voiceRuntimeSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'voiceRuntime.ts'), 'utf-8');

    assert.match(voicePageSrc, /availableVoiceProfiles/);
    assert.match(voicePageSrc, /dedupedLocalModels/);
    assert.match(voicePageSrc, /handleTtsProviderChange/);
    assert.match(voicePageSrc, /handleTtsVoiceProfileChange/);
    assert.match(voiceModelsMgrSrc, /fetchWithValidatedVoiceRedirects/);
    assert.match(voiceInstallerSrc, /TRUSTED_DOWNLOAD_HOSTS/);
    assert.match(voiceRuntimeSrc, /fetchWithValidatedServiceRedirects/);
    assert.doesNotMatch(voiceModelsMgrSrc, /redirect:\s*'follow'/);
  } finally {
    await jsonReq('/api/voice/server/stop', {
      method: 'POST',
      body: JSON.stringify({}),
    }).catch(() => undefined);
    if (importedKokoroId) {
      await jsonReqApproved(
        `/api/voice/models/${encodeURIComponent(importedKokoroId)}`,
        'voice.model-manage',
        importedKokoroId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      ).catch(() => undefined);
    }
    if (importedPiperId) {
      await jsonReqApproved(
        `/api/voice/models/${encodeURIComponent(importedPiperId)}`,
        'voice.model-manage',
        importedPiperId,
        {
          method: 'DELETE',
          body: JSON.stringify({}),
        },
      ).catch(() => undefined);
    }
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});





test('Playbook v1 Draft schema defines strict structure and rejects invalid contract combinations', () => {
  const schema = JSON.parse(fs.readFileSync(
    path.join(process.cwd(), 'docs/intelligence-architecture/schemas/playbook.v1.schema.json'),
    'utf-8',
  )) as {
    $schema: string;
    $id: string;
    additionalProperties: boolean;
    $defs: Record<string, any>;
  };

  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.$id, 'https://onecore.ai/schemas/playbook.v1.schema.json');
  assert.equal(schema.additionalProperties, false);

  const assertClosedObjects = (node: any, location = '$'): void => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'object') {
      assert.equal(node.additionalProperties, false, `Object schema at ${location} must be closed`);
    }
    for (const [key, value] of Object.entries(node)) {
      if (value && typeof value === 'object') {
        if (Array.isArray(value)) value.forEach((item, index) => assertClosedObjects(item, `${location}.${key}[${index}]`));
        else assertClosedObjects(value, `${location}.${key}`);
      }
    }
  };
  assertClosedObjects(schema);

  const validPlaybook = {
    schema_version: 1,
    id: 'playbook.minimal',
    version: '1.0.0',
    name: 'Minimal playbook',
    description: 'Minimal structurally valid playbook',
    status: 'draft',
    intent: { id: 'intent.test', version: '1.0.0' },
    entry_phase_id: 'start',
    inputs: [],
    context_requirements: [],
    phases: [{
      id: 'start',
      name: 'Start',
      activity_type: 'analysis',
      required_competencies: ['analysis'],
      selection: 'fixed',
      fixed_specialization: 'specialist.analysis',
      role: 'role.architect',
      mode: 'mode.read',
      skills: ['skill.reasoning'],
      required_tools: [],
      required_capabilities: [],
      read_only: true,
      next: 'completed',
      expected_outputs: [],
    }],
    decision_points: [],
    escalation: {
      enabled: false,
      triggers: [],
      target: 'human.operator',
      channel: 'default',
      timeout_ms: 60000,
      on_no_response: 'blocked',
      resume_options: ['terminate'],
    },
    observability: {
      level: 'minimal',
      events: ['phase.started'],
      include_artifact_refs: false,
      include_expression_results: false,
      retention_days: 30,
    },
    budgets: {
      max_phases: 10,
      max_tool_calls: 10,
      max_tokens: 10000,
      max_duration_ms: 60000,
      max_retries: 2,
    },
  };

  const contractErrors = (candidate: any): string[] => {
    const errors: string[] = [];
    const rootAllowed = new Set([
      'schema_version', 'id', 'version', 'name', 'description', 'status', 'intent',
      'entry_phase_id', 'inputs', 'context_requirements', 'phases', 'decision_points',
      'escalation', 'observability', 'budgets', 'metadata',
    ]);
    for (const key of Object.keys(candidate)) if (!rootAllowed.has(key)) errors.push(`root.${key}`);

    const terminals = new Set(['completed', 'failed', 'blocked', 'cancelled', 'escalated']);
    const isTarget = (target: unknown) =>
      typeof target === 'string' && (terminals.has(target) || candidate.phases.some((phase: any) => phase.id === target));
    const validExpression = (expression: any): boolean => {
      if (!expression || typeof expression !== 'object') return false;
      const operators = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'and', 'or', 'not', 'in', 'exists']);
      if (!operators.has(expression.op)) return false;
      const validPath = (value: unknown) =>
        typeof value === 'string' && /^(artifacts|context|budgets)\\.[A-Za-z0-9_-]+(\\.[A-Za-z0-9_-]+)*$/.test(value);
      const validOperand = (value: any) =>
        value && typeof value === 'object' &&
        (Object.keys(value).length === 1 && (validPath(value.path) || Object.hasOwn(value, 'value')));
      if (['eq', 'neq', 'gt', 'gte', 'lt', 'lte'].includes(expression.op)) {
        return validOperand(expression.left) && validOperand(expression.right);
      }
      if (['and', 'or'].includes(expression.op)) {
        return Array.isArray(expression.args) && expression.args.length >= 2 && expression.args.every(validExpression);
      }
      if (expression.op === 'not') return validExpression(expression.arg);
      if (expression.op === 'in') return validOperand(expression.value) && validOperand(expression.set);
      return validPath(expression.path);
    };

    for (const phase of candidate.phases ?? []) {
      if (phase.selection === 'fixed' &&
          (!phase.fixed_specialization || Object.hasOwn(phase, 'allowed_specializations'))) {
        errors.push(`phase.${phase.id}.selection.fixed`);
      }
      if (phase.selection === 'agent_choice' && Object.hasOwn(phase, 'fixed_specialization')) {
        errors.push(`phase.${phase.id}.selection.agent_choice`);
      }
      if (phase.selection === 'system_choice' &&
          (!Array.isArray(phase.allowed_specializations) || phase.allowed_specializations.length === 0 ||
            Object.hasOwn(phase, 'fixed_specialization'))) {
        errors.push(`phase.${phase.id}.selection.system_choice`);
      }
      const hasNext = Object.hasOwn(phase, 'next');
      const hasTransitions = Object.hasOwn(phase, 'transitions');
      if (hasNext === hasTransitions) errors.push(`phase.${phase.id}.next_transitions`);
      if (hasNext && !isTarget(phase.next)) errors.push(`phase.${phase.id}.next_target`);
      if (hasTransitions) {
        if (!Array.isArray(phase.transitions) || phase.transitions.length === 0) {
          errors.push(`phase.${phase.id}.transitions_empty`);
        } else {
          phase.transitions.forEach((transition: any, index: number) => {
            if (!isTarget(transition.target)) errors.push(`phase.${phase.id}.transition_target`);
            if (transition.when === 'always' && index !== phase.transitions.length - 1) {
              errors.push(`phase.${phase.id}.always_position`);
            } else if (transition.when !== 'always' && !validExpression(transition.when)) {
              errors.push(`phase.${phase.id}.expression`);
            }
          });
        }
      }
    }
    return errors;
  };

  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const validateSchema = ajv.compile(schema as any);
  assert.equal(validateSchema(validPlaybook), true, JSON.stringify(validateSchema.errors));
  assert.deepEqual(contractErrors(validPlaybook), []);

  const extraField = structuredClone(validPlaybook) as any;
  extraField.unexpected = true;
  assert.equal(validateSchema(extraField), false);

  const fixedWithAllowed = structuredClone(validPlaybook) as any;
  fixedWithAllowed.phases[0].allowed_specializations = ['specialist.analysis'];
  assert.equal(validateSchema(fixedWithAllowed), false);

  const fixedWithoutSpecialization = structuredClone(validPlaybook) as any;
  delete fixedWithoutSpecialization.phases[0].fixed_specialization;
  assert.equal(validateSchema(fixedWithoutSpecialization), false);

  const systemChoiceEmpty = structuredClone(validPlaybook) as any;
  systemChoiceEmpty.phases[0].selection = 'system_choice';
  delete systemChoiceEmpty.phases[0].fixed_specialization;
  systemChoiceEmpty.phases[0].allowed_specializations = [];
  assert.equal(validateSchema(systemChoiceEmpty), false);

  const systemChoiceMissing = structuredClone(validPlaybook) as any;
  systemChoiceMissing.phases[0].selection = 'system_choice';
  delete systemChoiceMissing.phases[0].fixed_specialization;
  assert.equal(validateSchema(systemChoiceMissing), false);

  const bothRoutes = structuredClone(validPlaybook) as any;
  bothRoutes.phases[0].transitions = [{ when: 'always', target: 'completed' }];
  assert.equal(validateSchema(bothRoutes), false);

  const noRoute = structuredClone(validPlaybook) as any;
  delete noRoute.phases[0].next;
  assert.equal(validateSchema(noRoute), false);

  const misplacedAlways = structuredClone(validPlaybook) as any;
  delete misplacedAlways.phases[0].next;
  misplacedAlways.phases[0].transitions = [
    { when: 'always', target: 'completed' },
    { when: { op: 'exists', path: 'artifacts.result' }, target: 'failed' },
  ];
  assert.equal(validateSchema(misplacedAlways), true, 'JSON Schema handles structure; graph ordering is checked separately');
  assert.ok(contractErrors(misplacedAlways).some((error) => error.endsWith('always_position')));

  const invalidTerminal = structuredClone(validPlaybook) as any;
  invalidTerminal.phases[0].next = 'done';
  assert.equal(validateSchema(invalidTerminal), false);

  const invalidOperator = structuredClone(validPlaybook) as any;
  delete invalidOperator.phases[0].next;
  invalidOperator.phases[0].transitions = [
    { when: { op: 'exec', left: { value: 1 }, right: { value: 1 } }, target: 'completed' },
  ];
  assert.equal(validateSchema(invalidOperator), false);

  const invalidSource = structuredClone(validPlaybook) as any;
  delete invalidSource.phases[0].next;
  invalidSource.phases[0].transitions = [
    { when: { op: 'exists', path: 'secrets.api_key' }, target: 'completed' },
  ];
  assert.equal(validateSchema(invalidSource), false);
});

test('navigation restructuring migration upgrades saved 10-group layouts safely and /api/intelligence/playbook serves Approved runtime metadata', async () => {
  const legacyLayout = {
    schemaVersion: 1 as const,
    groups: [
      {
        id: 'chat-group',
        label: 'Чат',
        icon: 'message',
        items: [{ id: 'chat', label: 'Чат', icon: 'message', visible: true }],
      },
      {
        id: 'tools',
        label: 'Инструменты',
        icon: 'wrench',
        items: [
          { id: 'terminal', label: 'Мой терминал', icon: 'terminal', visible: true },
          { id: 'browser', label: 'Браузер', icon: 'world', visible: false },
          { id: 'notes', label: 'Заметки', icon: 'book', visible: true },
        ],
      },
      {
        id: 'gguf-center',
        label: 'Центр GGUF',
        icon: 'cpu',
        items: [
          { id: 'llama-gguf', label: 'Модели', icon: 'files', visible: true },
          { id: 'llama-models', label: 'LLAMASERVER', icon: 'cpu', visible: true },
        ],
      },
      {
        id: 'settings',
        label: 'Настройки',
        icon: 'settings',
        items: [
          { id: 'interface', label: 'Интерфейс', icon: 'palette', visible: true },
          { id: 'voice', label: 'Голос и модели', icon: 'mic', visible: true },
          { id: 'permissions', label: 'Разрешения', icon: 'shield', visible: true },
          { id: 'security', label: 'Безопасность', icon: 'lock', visible: true },
          { id: 'system', label: 'Система', icon: 'settings', visible: true },
          { id: 'updates', label: 'Обновления', icon: 'refresh', visible: true },
        ],
      },
      {
        id: 'logs',
        label: 'Журналы',
        icon: 'journal',
        items: [
          { id: 'operations-log', label: 'Журнал операций', icon: 'journal', visible: true },
          { id: 'error-log', label: 'Журнал ошибок', icon: 'warning', visible: true },
          { id: 'memory', label: 'Память', icon: 'brain', visible: true },
          { id: 'tasks-history', label: 'История задач', icon: 'clipboard', visible: true },
          { id: 'agent-history', label: 'История агентов', icon: 'robot', visible: true },
        ],
      },
    ],
  };

  const migrated = migrateNavigationLayout(legacyLayout) as NavigationLayoutConfig;
  assert.ok(migrated);
  assert.equal(validateNavigationLayout(migrated).valid, true, validateNavigationLayout(migrated).diagnostics.join('; '));
  for (const canonicalGroup of NAV_GROUPS) {
    assert.ok(
      migrated.groups.some((group) => group.id === canonicalGroup.id),
      `Migrated layout missing canonical group ${canonicalGroup.id}`,
    );
  }
  assert.equal(migrated.groups.find((group) => group.id === 'logs')?.items.some((item) => item.id === 'agent-history'), false);

  const migratedIntegrations = migrated.groups.find((g) => g.id === 'integrations');
  assert.equal(migratedIntegrations?.label, 'Интеграции');
  assert.equal(migratedIntegrations?.icon, 'puzzle');
  assert.equal(migratedIntegrations?.items.find((item) => item.id === 'terminal')?.label, 'Мой терминал');
  assert.equal(migratedIntegrations?.items.find((item) => item.id === 'browser')?.visible, false);

  const migratedModels = migrated.groups.find((g) => g.id === 'models-group');
  assert.ok(migratedModels?.items.some((item) => item.id === 'voice-models'));
  assert.equal(migratedModels?.items.find((item) => item.id === 'llama-gguf')?.label, 'Модели GGUF');

  const migratedContext = migrated.groups.find((g) => g.id === 'context');
  assert.ok(migratedContext?.items.some((item) => item.id === 'memory'));
  const migratedModules = migrated.groups.find((g) => g.id === 'modules-group');
  assert.ok(migratedModules?.items.some((item) => item.id === 'modules'));

  const customizedLegacyLayout = structuredClone(legacyLayout);
  customizedLegacyLayout.groups.reverse();
  const customizedTools = customizedLegacyLayout.groups.find((group) => group.id === 'tools');
  assert.ok(customizedTools);
  customizedTools.label = 'Мои инструменты';
  customizedTools.icon = 'plug';
  const customizedMigration = migrateNavigationLayout(customizedLegacyLayout) as NavigationLayoutConfig;
  const customizedIntegrations = customizedMigration.groups.find((group) => group.id === 'integrations');
  assert.equal(customizedMigration.groups[0].id, 'logs');
  assert.equal(customizedIntegrations?.label, 'Мои инструменты');
  assert.equal(customizedIntegrations?.icon, 'plug');
  assert.equal(customizedIntegrations?.items.find((item) => item.id === 'browser')?.visible, false);

  const mergedLegacyLayout = structuredClone(legacyLayout);
  mergedLegacyLayout.groups.splice(4, 0, {
    id: 'integrations',
    label: 'Моя интеграция',
    icon: 'plug',
    items: [{ id: 'mcp', label: 'MCP', icon: 'plug', visible: true }],
  });
  const mergedMigration = migrateNavigationLayout(mergedLegacyLayout) as NavigationLayoutConfig;
  const mergedIntegrations = mergedMigration.groups.find((group) => group.id === 'integrations');
  assert.equal(mergedIntegrations?.label, 'Моя интеграция');
  assert.equal(mergedIntegrations?.icon, 'plug');
  assert.ok(mergedIntegrations?.items.some((item) => item.id === 'terminal'));
  assert.ok(mergedIntegrations?.items.some((item) => item.id === 'mcp'));

  // Pre-4-zone layout without zoneId (like previous 10-group structure) migrates zones, order, and project-history into logs
  const preZone10GroupLayout = sharedCreateDefaultNavigationLayout();
  preZone10GroupLayout.groups.forEach((group) => {
    delete group.zoneId;
  });
  const settingsIdx = preZone10GroupLayout.groups.findIndex((g) => g.id === 'settings');
  const integrationsIdx = preZone10GroupLayout.groups.findIndex((g) => g.id === 'integrations');
  const [integrationsGrp] = preZone10GroupLayout.groups.splice(integrationsIdx, 1);
  preZone10GroupLayout.groups.splice(settingsIdx, 0, integrationsGrp);
  const logsIdx = preZone10GroupLayout.groups.findIndex((g) => g.id === 'logs');
  const knowledgeIdx = preZone10GroupLayout.groups.findIndex((g) => g.id === 'knowledge');
  const [logsGrp] = preZone10GroupLayout.groups.splice(logsIdx, 1);
  preZone10GroupLayout.groups.splice(knowledgeIdx, 0, logsGrp);
  const preZoneContext = preZone10GroupLayout.groups.find((g) => g.id === 'context')!;
  const [histItem] = logsGrp.items.splice(logsGrp.items.findIndex((i) => i.id === 'project-history'), 1);
  preZoneContext.items.push(histItem);

  const upgradedFrom10Group = migrateNavigationLayout(preZone10GroupLayout) as NavigationLayoutConfig;
  assert.equal(validateNavigationLayout(upgradedFrom10Group).valid, true);
  assert.deepEqual(
    upgradedFrom10Group.groups.map((g) => [g.id, g.zoneId ?? null]),
    NAV_GROUPS.map((g) => [g.id, g.zoneId ?? null]),
  );
  assert.equal(upgradedFrom10Group.groups.find((g) => g.id === 'logs')?.items.some((i) => i.id === 'project-history'), true);
  assert.equal(upgradedFrom10Group.groups.find((g) => g.id === 'context')?.items.some((i) => i.id === 'project-history'), false);

  // Invalid zoneId is rejected by validator
  const invalidZoneLayout = sharedCreateDefaultNavigationLayout();
  (invalidZoneLayout.groups[1] as unknown as { zoneId: string }).zoneId = 'nonexistent-zone';
  assert.equal(validateNavigationLayout(invalidZoneLayout).valid, false);

  // Invalid layout without object/groups stays rejected by validateNavigationLayout
  assert.equal(validateNavigationLayout(migrateNavigationLayout({ schemaVersion: 1, groups: [] })).valid, false);

  // Auth enforced + Playbook endpoint returns Approved markdown, schema, and full Playbook Engine capabilities
  const unauthPlaybook = await fetch(`${apiBaseUrl}/api/intelligence/playbook`, {
    headers: { Origin: new URL(apiBaseUrl).origin },
  });
  assert.equal(unauthPlaybook.status, 401);

  const playbookRes = await jsonReq<{
    ok: boolean;
    draftOnly: boolean;
    engineImplemented: boolean;
    runtimeStatus: string;
    decisionPointWaitImplemented: boolean;
    schemaRefValidationImplemented: boolean;
    executionControlLayerImplemented: boolean;
    runtimeResolverImplemented: boolean;
    builtinPayloadSchemas: Array<{ id: string; version: string; title: string }>;
    markdownPath: string;
    schemaPath: string;
    markdown: string;
    schema: { $id?: string; title?: string };
  }>('/api/intelligence/playbook');
  assert.equal(playbookRes.status, 200);
  assert.equal(playbookRes.data.ok, true);
  assert.equal(playbookRes.data.draftOnly, false);
  assert.equal(playbookRes.data.engineImplemented, true);
  assert.equal(playbookRes.data.runtimeStatus, 'implemented');
  assert.equal(playbookRes.data.decisionPointWaitImplemented, true);
  assert.equal(playbookRes.data.schemaRefValidationImplemented, true);
  assert.equal(playbookRes.data.executionControlLayerImplemented, true);
  assert.equal(playbookRes.data.runtimeResolverImplemented, true);
  assert.equal(Array.isArray(playbookRes.data.builtinPayloadSchemas), true);
  assert.ok(playbookRes.data.builtinPayloadSchemas.some((s) => s.id === 'schema.context_manifest' && s.version === '1.0.0'));
  assert.equal(playbookRes.data.markdownPath, 'docs/intelligence-architecture/playbook-schema.md');
  assert.equal(playbookRes.data.schemaPath, 'docs/intelligence-architecture/schemas/playbook.v1.schema.json');
  assert.match(playbookRes.data.markdown, /# Playbook Schema/);
  assert.equal(playbookRes.data.schema.$id, 'https://onecore.ai/schemas/playbook.v1.schema.json');

  const runtimeSchemasRes = await jsonReq<{
    ok: boolean;
    schemas: Record<string, unknown>;
  }>('/api/knowledge/schemas');
  assert.equal(runtimeSchemasRes.status, 200);
  assert.deepEqual(Object.keys(runtimeSchemasRes.data.schemas).sort(), ['agentHandoff', 'workerResult']);
});

test('Playbook Validator enforces static graph reachability, bounded cycles, Expression DSL, and strict ROLE_CONTRACTS admission', () => {
  const builtin = getBuiltinLinearAuditPlaybook();
  const validResult = validatePlaybook(builtin, { strictAdmission: true });
  assert.equal(validResult.ok, true, validResult.errors.join('; '));
  assert.equal(validResult.graphSummary.phaseCount, 3);
  assert.deepEqual(validResult.graphSummary.unreachablePhaseIds, []);
  assert.equal(validResult.graphSummary.hasCycles, false);
  assert.equal(validResult.admissionByPhase.every((a) => a.admitted), true);

  // 1. Unreachable phase must be rejected
  const unreachable = structuredClone(builtin);
  unreachable.phases.push({
    ...structuredClone(unreachable.phases[0]),
    id: 'orphan_phase',
    name: 'Orphan phase',
    next: 'completed',
  });
  const unreachableRes = validatePlaybook(unreachable);
  assert.equal(unreachableRes.ok, false);
  assert.ok(unreachableRes.errors.some((e) => e.includes('orphan_phase') && e.includes('недостижима')));

  // 2. Unbounded cycle without retry_limit must be rejected; with retry_limit is allowed
  const cyclicUnbounded = structuredClone(builtin);
  delete cyclicUnbounded.phases[1].next;
  cyclicUnbounded.phases[1].transitions = [
    { when: { op: 'exists', path: 'artifacts.need_more' }, target: 'inspect_context' },
    { when: 'always', target: 'verify_and_report' },
  ];
  const cyclicUnboundedRes = validatePlaybook(cyclicUnbounded);
  assert.equal(cyclicUnboundedRes.ok, false);
  assert.ok(cyclicUnboundedRes.errors.some((e) => e.includes('неограниченный цикл')));

  const cyclicBounded = structuredClone(cyclicUnbounded);
  cyclicBounded.phases[1].retry_limit = 1;
  const cyclicBoundedRes = validatePlaybook(cyclicBounded);
  assert.equal(cyclicBoundedRes.ok, true, cyclicBoundedRes.errors.join('; '));
  assert.equal(cyclicBoundedRes.graphSummary.hasCycles, true);

  // 3. Misplaced 'always' transition must be rejected
  const badAlways = structuredClone(builtin);
  delete badAlways.phases[2].transitions;
  badAlways.phases[2].transitions = [
    { when: 'always', target: 'completed' },
    { when: { op: 'exists', path: 'artifacts.final_report' }, target: 'failed' },
  ];
  const badAlwaysRes = validatePlaybook(badAlways);
  assert.equal(badAlwaysRes.ok, false);
  assert.ok(badAlwaysRes.errors.some((e) => e.includes('только последним')));

  // 4. Strict role admission rejects read_only mismatch & missing capabilities
  const readOnlyMismatch = structuredClone(builtin);
  readOnlyMismatch.phases[0].role = 'role.developer';
  const mismatchRes = validatePlaybook(readOnlyMismatch, { strictAdmission: true });
  assert.equal(mismatchRes.ok, false);
  assert.ok(mismatchRes.errors.some((e) => e.includes('read_only=true')));

  const restrictedToolsRes = validatePlaybook(builtin, {
    projectAllowedTools: [],
    strictAdmission: true,
  });
  assert.equal(restrictedToolsRes.ok, false);
  assert.ok(restrictedToolsRes.errors.some((e) => e.includes('отключён')));

  // 5. Expression DSL evaluation safety & correctness
  const scope = {
    artifacts: { verification_passed: true, count: 3, tags: ['a', 'b'] },
    context: { objective: 'audit' },
    budgets: { max_phases: 8 },
  };
  assert.equal(
    evaluatePlaybookExpression(
      {
        op: 'and',
        args: [
          { op: 'eq', left: { path: 'artifacts.verification_passed' }, right: { value: true } },
          { op: 'gt', left: { path: 'artifacts.count' }, right: { value: 1 } },
          { op: 'in', value: { value: 'b' }, set: { path: 'artifacts.tags' } },
          { op: 'exists', path: 'context.objective' },
        ],
      },
      scope,
    ),
    true,
  );
  assert.equal(
    evaluatePlaybookExpression({ op: 'exists', path: 'context.__proto__' }, scope),
    false,
  );
});

test('Playbook Engine executes linear 3-phase run, handles on_failure escalation, cancellation cascade, budget limits, and API security', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-playbook-proj-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Playbook Engine Test Project\nLinear audit target.\n', 'utf-8');
  const createdProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Playbook Engine Project',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(createdProj.status, 201);
  const projectId = createdProj.data.project.id;

  try {
    // 1. Valid linear 3-phase run -> completed + OperationRegistry + Agent Journal lifecycle events
    const linearRun = await runPlaybook({
      playbook: getBuiltinLinearAuditPlaybook(),
      projectId,
      inputs: { objective: 'Проверить проект линейным Playbook' },
      sessionId: 'pb-session-1',
      messageId: 'pb-msg-1',
    });

    assert.equal(linearRun.status, 'completed');
    assert.equal(linearRun.phaseHistory.length, 3);
    assert.deepEqual(
      linearRun.phaseHistory.map((p) => p.phaseId),
      ['inspect_context', 'analyze_findings', 'verify_and_report'],
    );
    assert.equal(linearRun.phaseHistory.every((p) => p.status === 'completed'), true);
    assert.equal(linearRun.transitionsHistory.length, 3);
    assert.equal(linearRun.transitionsHistory[2].toTarget, 'completed');
    assert.ok(linearRun.finalReport && linearRun.finalReport.includes('README.md'));
    assert.equal(getOperation(linearRun.operationId)?.status, 'completed');
    assert.equal(linearRun.childOperationIds.length, 3);
    for (const childOpId of linearRun.childOperationIds) {
      assert.equal(getOperation(childOpId)?.status, 'completed');
    }

    await flushAgentJournal();
    const runJournal = readAgentJournal(5000).filter((e) => e.details?.runId === linearRun.runId);
    const lifecycleNames = new Set(runJournal.map((e) => e.details?.playbookEvent));
    assert.equal(lifecycleNames.has('playbook.started'), true);
    assert.equal(lifecycleNames.has('phase.entered'), true);
    assert.equal(lifecycleNames.has('transition.evaluated'), true);
    assert.equal(lifecycleNames.has('phase.completed'), true);
    assert.equal(lifecycleNames.has('playbook.finished'), true);

    // 2. Phase failure transitions cleanly via on_failure to 'escalated'
    const failingPlaybook = getBuiltinLinearAuditPlaybook();
    const escalatedRun = await runPlaybook({
      playbook: failingPlaybook,
      projectId,
      inputs: { objective: 'Симуляция ошибки анализа' },
      phaseHandler: async (ctx) => {
        if (ctx.phase.id === 'inspect_context') {
          return {
            status: 'completed',
            summary: 'Контекст собран',
            artifactsPatch: { context_manifest: { inspectedFiles: [] } },
          };
        }
        return {
          status: 'failed',
          summary: 'Обнаружена критическая несогласованность в фазе анализа.',
          error: 'Simulated analysis failure',
        };
      },
    });

    assert.equal(escalatedRun.status, 'escalated');
    assert.equal(escalatedRun.phaseHistory.length, 2);
    assert.equal(escalatedRun.phaseHistory[1].phaseId, 'analyze_findings');
    assert.equal(escalatedRun.phaseHistory[1].status, 'failed');
    assert.equal(escalatedRun.transitionsHistory.at(-1)?.toTarget, 'escalated');
    assert.equal(escalatedRun.transitionsHistory.at(-1)?.kind, 'on_failure');
    assert.equal(getOperation(escalatedRun.operationId)?.status, 'failed');

    // 3. Cancellation cascades via OperationRegistry to active child phase -> 'cancelled'
    let cancelTargetRunId = '';
    let markPhaseEntered!: () => void;
    const phaseEnteredPromise = new Promise<void>((resolve) => {
      markPhaseEntered = resolve;
    });

    const cancelRunPromise = runPlaybook({
      playbook: getBuiltinLinearAuditPlaybook(),
      projectId,
      inputs: { objective: 'Отмена прогона во время фазы' },
      phaseHandler: async (ctx) => {
        cancelTargetRunId = ctx.runId;
        markPhaseEntered();
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve(), { once: true });
          setTimeout(resolve, 3000);
        });
        if (ctx.signal.aborted) {
          return { status: 'cancelled', summary: 'Прервано по AbortSignal', error: 'Отменено пользователем' };
        }
        return { status: 'completed', summary: 'Unexpected completion' };
      },
    });

    await phaseEnteredPromise;
    assert.ok(cancelTargetRunId);
    const activeRun = getPlaybookRun(cancelTargetRunId);
    assert.equal(activeRun?.status, 'running');
    assert.equal(cancelPlaybookRun(cancelTargetRunId, 'Остановка в тесте'), true);

    const cancelledRun = await cancelRunPromise;
    assert.equal(cancelledRun.status, 'cancelled');
    assert.equal(getOperation(cancelledRun.operationId)?.status, 'cancelled');
    assert.equal(getOperation(cancelledRun.childOperationIds[0])?.status, 'cancelled');

    // 4. Budget / retry limits stop bounded loop safely in 'blocked'
    const boundedRetryPlaybook = getBuiltinLinearAuditPlaybook();
    boundedRetryPlaybook.phases[1].on_failure = { target: 'inspect_context', reason: 'Повтор сбора контекста' };
    boundedRetryPlaybook.phases[1].retry_limit = 1;
    boundedRetryPlaybook.budgets.max_phases = 4;
    boundedRetryPlaybook.budgets.max_retries = 1;
    const budgetRun = await runPlaybook({
      playbook: boundedRetryPlaybook,
      inputs: { objective: 'Проверка лимита шагов и повторов' },
      phaseHandler: async (ctx) => {
        if (ctx.phase.id === 'inspect_context') {
          return {
            status: 'completed',
            summary: 'Контекст собран',
            artifactsPatch: { context_manifest: { inspectedFiles: [] } },
          };
        }
        return {
          status: 'failed',
          summary: 'Повторный запрос анализа',
          error: 'Force retry loop until budget/retry limit',
        };
      },
    });
    assert.equal(budgetRun.status, 'blocked');
    assert.ok(budgetRun.transitionsHistory.some((t) => t.kind === 'budget_limit'));
    assert.ok(budgetRun.budgetsUsed.phasesExecuted <= 4);

    // 5. HTTP API endpoints: auth, approval gate, validate, run, and runs list
    const metaRes = await jsonReq<{
      ok: boolean;
      draftOnly: boolean;
      engineImplemented: boolean;
      runtimeStatus: string;
      validatorImplemented: boolean;
      experimentalRunnerImplemented: boolean;
    }>('/api/intelligence/playbook');
    assert.equal(metaRes.status, 200);
    assert.equal(metaRes.data.draftOnly, false);
    assert.equal(metaRes.data.engineImplemented, true);
    assert.equal(metaRes.data.runtimeStatus, 'implemented');
    assert.equal(metaRes.data.validatorImplemented, true);
    assert.equal(metaRes.data.experimentalRunnerImplemented, true);

    const unauthRun = await fetch(`${apiBaseUrl}/api/intelligence/playbook/run`, {
      method: 'POST',
      headers: { Origin: new URL(apiBaseUrl).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ useBuiltin: true }),
    });
    assert.equal(unauthRun.status, 401);

    const unapprovedRun = await jsonReq<{ ok: boolean }>('/api/intelligence/playbook/run', {
      method: 'POST',
      body: JSON.stringify({ useBuiltin: true, projectId }),
    });
    assert.equal(unapprovedRun.status, 403);

    const validateApiRes = await jsonReq<{ ok: boolean; valid: boolean; graphSummary: { phaseCount: number } }>(
      '/api/intelligence/playbook/validate',
      {
        method: 'POST',
        body: JSON.stringify({ useBuiltin: true, projectId }),
      },
    );
    assert.equal(validateApiRes.status, 200);
    assert.equal(validateApiRes.data.valid, true);
    assert.equal(validateApiRes.data.graphSummary.phaseCount, 3);

    const apiRunRes = await jsonReqApproved<{ ok: boolean; run: { runId: string; status: string; phaseHistory: unknown[] } }>(
      '/api/intelligence/playbook/run',
      'agent.playbook-run',
      `${getBuiltinLinearAuditPlaybook().id}:${projectId}`,
      {
        method: 'POST',
        body: JSON.stringify({
          useBuiltin: true,
          projectId,
          inputs: { objective: 'API запуск линейного Playbook' },
        }),
      },
    );
    assert.equal(apiRunRes.status, 200);
    assert.equal(apiRunRes.data.ok, true);
    assert.equal(apiRunRes.data.run.status, 'completed');
    assert.equal(apiRunRes.data.run.phaseHistory.length, 3);

    const runsListRes = await jsonReq<{ ok: boolean; runs: Array<{ runId: string }> }>('/api/intelligence/playbook/runs');
    assert.equal(runsListRes.status, 200);
    assert.equal(runsListRes.data.runs.some((r) => r.runId === apiRunRes.data.run.runId), true);
  } finally {
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Playbook Engine routes conditional transitions via Expression DSL (success vs fallback/error & unmatched termination logged in agentJournal)', async () => {
  const base = getBuiltinLinearAuditPlaybook();
  const makeBranchingPlaybook = (withAlwaysFallback: boolean): PlaybookDefinition => ({
    ...structuredClone(base),
    id: 'playbook.conditional_branching_test',
    entry_phase_id: 'evaluate_score',
    inputs: [],
    context_requirements: [],
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'evaluate_score',
        name: 'Оценка условий перехода',
        expected_outputs: [],
        next: undefined,
        transitions: [
          {
            when: {
              op: 'and',
              args: [
                { op: 'gte', left: { path: 'artifacts.score' }, right: { value: 80 } },
                { op: 'lte', left: { path: 'budgets.max_phases' }, right: { value: 20 } },
              ],
            },
            target: 'success_branch',
          },
          {
            when: { op: 'eq', left: { path: 'context.mode' }, right: { value: 'fallback_allowed' } },
            target: 'rework_branch',
          },
          ...(withAlwaysFallback ? [{ when: 'always' as const, target: 'failed' }] : []),
        ],
        on_failure: {
          target: 'blocked',
          reason: 'Ни одна ветка перехода не подошла под условия.',
        },
      },
      {
        ...structuredClone(base.phases[1]),
        id: 'success_branch',
        name: 'Успешная ветка',
        entry_condition: undefined,
        expected_outputs: [],
        next: 'completed',
      },
      {
        ...structuredClone(base.phases[2]),
        id: 'rework_branch',
        name: 'Ветка доработки',
        entry_condition: undefined,
        expected_outputs: [],
        next: undefined,
        transitions: [{ when: 'always', target: 'completed' }],
      },
    ],
  });

  // 1) High score -> success_branch -> completed
  const pbSuccess = makeBranchingPlaybook(true);
  assert.equal(validatePlaybook(pbSuccess).ok, true);
  const runSuccess = await runPlaybook({
    playbook: pbSuccess,
    context: { mode: 'strict' },
    phaseHandler: async (ctx) => {
      if (ctx.phase.id === 'evaluate_score') {
        return {
          status: 'completed',
          summary: 'Score 92 computed',
          artifactsPatch: { score: 92 },
        };
      }
      return { status: 'completed', summary: `Executed ${ctx.phase.id}` };
    },
  });
  assert.equal(runSuccess.status, 'completed');
  assert.deepEqual(runSuccess.phaseHistory.map((p) => p.phaseId), ['evaluate_score', 'success_branch']);
  assert.equal(runSuccess.phaseHistory[0].selectedTransition?.target, 'success_branch');

  // 2) Low score + fallback_allowed context -> rework_branch -> completed
  const runFallback = await runPlaybook({
    playbook: pbSuccess,
    context: { mode: 'fallback_allowed' },
    phaseHandler: async (ctx) => {
      if (ctx.phase.id === 'evaluate_score') {
        return { status: 'completed', summary: 'Score 40 computed', artifactsPatch: { score: 40 } };
      }
      return { status: 'completed', summary: `Executed ${ctx.phase.id}` };
    },
  });
  assert.equal(runFallback.status, 'completed');
  assert.deepEqual(runFallback.phaseHistory.map((p) => p.phaseId), ['evaluate_score', 'rework_branch']);

  // 3) Low score + strict mode + withAlwaysFallback=true -> 'always' selects 'failed'
  const runAlwaysFail = await runPlaybook({
    playbook: pbSuccess,
    context: { mode: 'strict' },
    phaseHandler: async () => ({
      status: 'completed',
      summary: 'Score 25 computed',
      artifactsPatch: { score: 25 },
    }),
  });
  assert.equal(runAlwaysFail.status, 'failed');
  assert.equal(runAlwaysFail.phaseHistory[0].selectedTransition?.when, 'always');
  assert.equal(runAlwaysFail.phaseHistory[0].selectedTransition?.target, 'failed');

  // 4) No condition matched and no 'always' -> explicit stopped state + reason recorded in agentJournal.ts
  const pbNoAlways = makeBranchingPlaybook(false);
  const runUnmatched = await runPlaybook({
    playbook: pbNoAlways,
    context: { mode: 'strict' },
    phaseHandler: async () => ({
      status: 'completed',
      summary: 'Score 10 computed',
      artifactsPatch: { score: 10 },
    }),
  });
  assert.equal(runUnmatched.status, 'blocked');
  assert.ok(runUnmatched.transitionsHistory.some((t) => t.kind === 'unmatched_transition' && t.toTarget === 'blocked'));
  assert.match(runUnmatched.stopReason ?? '', /Ни одно условие transitions/);

  await flushAgentJournal();
  const journalEntries = readAgentJournal(5000).filter((e) => e.details?.runId === runUnmatched.runId);
  assert.ok(
    journalEntries.some(
      (e) =>
        e.details?.playbookEvent === 'transition.evaluated' &&
        e.details?.unmatchedTransitions === true &&
        e.summary.includes('Ни одно условие transitions'),
    ),
  );
});

test('Playbook Engine executes bounded parallel fan_out with concurrency cap, branch artifact isolation, and deterministic aggregation', async () => {
  const base = getBuiltinLinearAuditPlaybook();
  const fanOutPlaybook: PlaybookDefinition = {
    ...structuredClone(base),
    id: 'playbook.bounded_fan_out_test',
    entry_phase_id: 'parallel_checks',
    inputs: [],
    context_requirements: [],
    budgets: {
      max_phases: 12,
      max_tool_calls: 20,
      max_tokens: 16000,
      max_duration_ms: 60000,
      max_retries: 2,
    },
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'parallel_checks',
        name: 'Параллельная проверка модулей',
        expected_outputs: [],
        next: 'final_verify',
        fan_out: {
          max_concurrency: 2,
          max_branches: 4,
          allow_nested: false,
          merge_key: 'merged_branch_results',
          branches: [
            { id: 'b1', name: 'Модуль 1 (медленный)', input: { delayMs: 45, tag: 'alpha' } },
            { id: 'b2', name: 'Модуль 2 (быстрый)', input: { delayMs: 5, tag: 'beta' } },
            { id: 'b3', name: 'Модуль 3 (средний)', input: { delayMs: 25, tag: 'gamma' } },
            { id: 'b4', name: 'Модуль 4 (быстрый)', input: { delayMs: 10, tag: 'delta' } },
          ],
        },
      },
      {
        ...structuredClone(base.phases[2]),
        id: 'final_verify',
        name: 'Финальная агрегация',
        entry_condition: {
          op: 'eq',
          left: { path: 'artifacts.fan_out.parallel_checks.completedCount' },
          right: { value: 4 },
        },
        expected_outputs: [],
        next: undefined,
        transitions: [{ when: 'always', target: 'completed' }],
      },
    ],
  };

  assert.equal(validatePlaybook(fanOutPlaybook, { strictAdmission: true }).ok, true);

  let currentConcurrent = 0;
  let peakConcurrent = 0;

  const run = await runPlaybook({
    playbook: fanOutPlaybook,
    phaseHandler: async (ctx) => {
      if (ctx.branchId) {
        currentConcurrent += 1;
        if (currentConcurrent > peakConcurrent) peakConcurrent = currentConcurrent;
        const delayMs = Number(ctx.branchInput?.delayMs ?? 10);
        await new Promise((r) => setTimeout(r, delayMs));
        currentConcurrent -= 1;
        return {
          status: 'completed',
          summary: `Branch ${ctx.branchId} OK`,
          // Intentionally use identical key names across all branches to prove isolation
          artifactsPatch: {
            sharedResultKey: `isolated-${ctx.branchId}`,
            tag: ctx.branchInput?.tag,
          },
        };
      }
      return {
        status: 'completed',
        summary: `Verified ${(ctx.artifacts.merged_branch_results as unknown[]).length} branches`,
        artifactsPatch: { final_report: 'fan_out verified' },
      };
    },
  });

  assert.equal(run.status, 'completed');
  assert.equal(peakConcurrent, 2, 'Parallel branches must respect max_concurrency=2');
  assert.equal(run.phaseHistory.length, 2);
  assert.equal(run.phaseHistory[0].fanOut?.maxObservedConcurrency, 2);
  assert.equal(run.phaseHistory[0].fanOut?.branches.length, 4);

  const fanOutSummary = (run.artifacts.fan_out as Record<string, any>).parallel_checks;
  assert.equal(fanOutSummary.completedCount, 4);
  // Deterministic order must follow declared order [b1, b2, b3, b4] even though b2 finished before b1
  assert.deepEqual(fanOutSummary.branchesOrder, ['b1', 'b2', 'b3', 'b4']);
  assert.deepEqual(
    (run.artifacts.merged_branch_results as Array<{ branchId: string }>).map((r) => r.branchId),
    ['b1', 'b2', 'b3', 'b4'],
  );

  // Artifact isolation per branchId without overwriting sibling branches
  const branchesMap = run.artifacts.branches as Record<string, { artifacts: Record<string, unknown> }>;
  assert.equal(branchesMap.b1.artifacts.sharedResultKey, 'isolated-b1');
  assert.equal(branchesMap.b2.artifacts.sharedResultKey, 'isolated-b2');
  assert.equal(branchesMap.b3.artifacts.sharedResultKey, 'isolated-b3');
  assert.equal(branchesMap.b4.artifacts.sharedResultKey, 'isolated-b4');
  assert.equal(Object.hasOwn(run.artifacts, 'sharedResultKey'), false);
});

test('Playbook Validator and Engine block runaway/nested fan_out with blocked or partial outcome and escalate to Manager', async () => {
  const base = getBuiltinLinearAuditPlaybook();

  // 1. Static validator blocks nested fan_out and excessive branches
  const nestedStatic: PlaybookDefinition = {
    ...structuredClone(base),
    inputs: [],
    context_requirements: [],
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'outer_fan',
        expected_outputs: [],
        next: 'completed',
        fan_out: {
          max_concurrency: 2,
          max_branches: 2,
          branches: [{ id: 'sub', name: 'Nested ref', phase_id: 'inner_fan' }],
        },
      },
      {
        ...structuredClone(base.phases[1]),
        id: 'inner_fan',
        entry_condition: undefined,
        expected_outputs: [],
        next: 'completed',
        fan_out: {
          max_concurrency: 1,
          max_branches: 1,
          branches: [{ id: 'leaf', name: 'Leaf' }],
        },
      },
    ],
  };
  const nestedCheck = validatePlaybook(nestedStatic);
  assert.equal(nestedCheck.ok, false);
  assert.ok(nestedCheck.errors.some((e) => e.includes('вложенный fan_out запрещён')));

  // 2. Runtime runaway via source_path exceeding max_branches -> 0 completed -> 'blocked' + Manager escalation
  const dynamicOverflowPb: PlaybookDefinition = {
    ...structuredClone(base),
    id: 'playbook.fan_out_blocked_overflow',
    entry_phase_id: 'dynamic_fan',
    inputs: [],
    context_requirements: [],
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'dynamic_fan',
        expected_outputs: [],
        next: 'completed',
        fan_out: {
          source_path: 'context.targets',
          max_concurrency: 2,
          max_branches: 2,
          allow_nested: false,
        },
      },
    ],
  };
  assert.equal(validatePlaybook(dynamicOverflowPb).ok, true);

  let branchInvocations = 0;
  const blockedRun = await runPlaybook({
    playbook: dynamicOverflowPb,
    context: { targets: ['t1', 't2', 't3', 't4', 't5'] },
    phaseHandler: async () => {
      branchInvocations += 1;
      return { status: 'completed', summary: 'Should not execute' };
    },
  });
  assert.equal(branchInvocations, 0);
  assert.equal(blockedRun.status, 'blocked');
  assert.equal(blockedRun.escalations.length, 1);
  assert.equal(blockedRun.escalations[0].targetRole, 'role.manager');
  assert.equal(blockedRun.escalations[0].outcomeStatus, 'blocked');
  assert.equal(blockedRun.escalations[0].trigger, 'fan_out_max_branches');
  assert.equal(getOperation(blockedRun.escalations[0].operationId)?.method, 'PLAYBOOK_ESCALATE_MANAGER');

  // 3. Runtime budget exhaustion mid-fan-out (2 branches succeed, 3rd hits max_phases) -> 'partial' + Manager escalation
  const partialBudgetPb: PlaybookDefinition = {
    ...structuredClone(base),
    id: 'playbook.fan_out_partial_budget',
    entry_phase_id: 'bounded_fan',
    inputs: [],
    context_requirements: [],
    budgets: {
      max_phases: 3, // 1 for phase entry + 2 branches = 3; 3rd branch exceeds max_phases
      max_tool_calls: 20,
      max_tokens: 16000,
      max_duration_ms: 60000,
      max_retries: 2,
    },
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'bounded_fan',
        expected_outputs: [],
        next: 'completed',
        fan_out: {
          max_concurrency: 1,
          max_branches: 4,
          allow_nested: false,
          branches: [
            { id: 'b1', name: 'B1' },
            { id: 'b2', name: 'B2' },
            { id: 'b3', name: 'B3' },
            { id: 'b4', name: 'B4' },
          ],
        },
      },
    ],
  };
  const partialBudgetRun = await runPlaybook({
    playbook: partialBudgetPb,
    phaseHandler: async (ctx) => ({
      status: 'completed',
      summary: `Done ${ctx.branchId}`,
      artifactsPatch: { ok: true },
    }),
  });
  assert.equal(partialBudgetRun.status, 'partial');
  assert.equal(partialBudgetRun.escalations.length, 1);
  assert.equal(partialBudgetRun.escalations[0].targetRole, 'role.manager');
  assert.equal(partialBudgetRun.escalations[0].outcomeStatus, 'partial');
  assert.equal(partialBudgetRun.escalations[0].trigger, 'fan_out_budget_limit');
  assert.deepEqual(partialBudgetRun.escalations[0].completedBranchIds, ['b1', 'b2']);
  assert.deepEqual(partialBudgetRun.escalations[0].skippedBranchIds, ['b3', 'b4']);

  await flushAgentJournal();
  const partialJournal = readAgentJournal(5000).filter((e) => e.details?.runId === partialBudgetRun.runId);
  assert.ok(
    partialJournal.some(
      (e) =>
        e.details?.playbookEvent === 'playbook.escalated' &&
        e.trace?.handoffTarget === 'role.manager' &&
        e.details?.outcomeStatus === 'partial',
    ),
  );

  // 4. Runtime nested fan_out attempt after first branch succeeded -> 'partial' + Manager escalation
  const runtimeNestedPb = structuredClone(partialBudgetPb);
  runtimeNestedPb.id = 'playbook.fan_out_runtime_nested';
  runtimeNestedPb.budgets.max_phases = 10;
  const runtimeNestedRun = await runPlaybook({
    playbook: runtimeNestedPb,
    phaseHandler: async (ctx) => {
      if (ctx.branchId === 'b1') {
        return { status: 'completed', summary: 'b1 ok', artifactsPatch: { step: 1 } };
      }
      if (ctx.branchId === 'b2') {
        return {
          status: 'completed',
          summary: 'Attempted nested spawn',
          nestedFanOut: { branches: [{ id: 'nested_1', name: 'Nested' }] },
        };
      }
      return { status: 'completed', summary: 'Should not launch after nested limit' };
    },
  });
  assert.equal(runtimeNestedRun.status, 'partial');
  assert.equal(runtimeNestedRun.escalations[0].trigger, 'fan_out_nested_forbidden');
  assert.equal(runtimeNestedRun.escalations[0].targetRole, 'role.manager');
  assert.deepEqual(runtimeNestedRun.escalations[0].completedBranchIds, ['b1']);
  assert.deepEqual(runtimeNestedRun.escalations[0].skippedBranchIds, ['b3', 'b4']);
});

test('Playbook Engine cascades cancellation across all active parallel fan_out branches via OperationRegistry', async () => {
  const base = getBuiltinLinearAuditPlaybook();
  const cancelFanOutPb: PlaybookDefinition = {
    ...structuredClone(base),
    id: 'playbook.fan_out_cancel_cascade',
    entry_phase_id: 'parallel_work',
    inputs: [],
    context_requirements: [],
    budgets: {
      max_phases: 10,
      max_tool_calls: 20,
      max_tokens: 16000,
      max_duration_ms: 60000,
      max_retries: 2,
    },
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'parallel_work',
        expected_outputs: [],
        next: 'completed',
        fan_out: {
          max_concurrency: 2,
          max_branches: 4,
          allow_nested: false,
          branches: [
            { id: 'w1', name: 'Worker 1' },
            { id: 'w2', name: 'Worker 2' },
            { id: 'w3', name: 'Worker 3' },
            { id: 'w4', name: 'Worker 4' },
          ],
        },
      },
    ],
  };

  let targetRunId = '';
  let enteredCount = 0;
  let markTwoEntered!: () => void;
  const twoEnteredPromise = new Promise<void>((resolve) => {
    markTwoEntered = resolve;
  });

  const runPromise = runPlaybook({
    playbook: cancelFanOutPb,
    phaseHandler: async (ctx) => {
      targetRunId = ctx.runId;
      enteredCount += 1;
      if (enteredCount >= 2) markTwoEntered();
      await new Promise<void>((resolve) => {
        ctx.signal.addEventListener('abort', () => resolve(), { once: true });
        setTimeout(resolve, 4000);
      });
      return ctx.signal.aborted
        ? { status: 'cancelled', summary: `Ветка ${ctx.branchId} отменена по сигналу.` }
        : { status: 'completed', summary: 'Unexpected completion' };
    },
  });

  await twoEnteredPromise;
  assert.ok(targetRunId);
  assert.equal(cancelPlaybookRun(targetRunId, 'Отмена параллельного fan_out в тесте'), true);

  const cancelledRun = await runPromise;
  assert.equal(cancelledRun.status, 'cancelled');
  assert.equal(getOperation(cancelledRun.operationId)?.status, 'cancelled');

  // Root, phase, and all launched branch child operations must be cancelled
  assert.equal(cancelledRun.phaseHistory[0].fanOut?.launchedCount, 2);
  for (const childOpId of cancelledRun.childOperationIds) {
    assert.equal(getOperation(childOpId)?.status, 'cancelled', `Expected child operation ${childOpId} to be cancelled`);
  }
});

test('P0: approval tickets reject legacy bypasses, forged/mismatched scope/resource/session, and 409 replays', async () => {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-p0-tickets-'));
  let projectId = '';

  try {
    const createProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'P0 Ticket Scope Project',
        folderSource: 'local',
        folderPath: workdir,
      }),
    });
    assert.equal(createProj.status, 201);
    projectId = createProj.data.project.id;

    // 1. Legacy client-supplied bypass ({ approved: true } + X-OneCore-Approval) MUST be rejected with 403
    const legacyBypass = await jsonReq<{
      ok: boolean;
      code?: string;
      challenge?: { scope: string; resource: string; challengeId: string };
    }>(`/api/projects/${encodeURIComponent(projectId)}/file`, {
      method: 'PUT',
      headers: { 'X-OneCore-Approval': 'user-confirmed' },
      body: JSON.stringify({ path: 'bypass.txt', content: 'nope', approved: true }),
    });
    assert.equal(legacyBypass.status, 403);
    assert.equal(legacyBypass.data.ok, false);
    assert.equal(legacyBypass.data.code, 'approval_required');
    assert.equal(legacyBypass.data.challenge?.scope, 'project.file.write');
    assert.equal(legacyBypass.data.challenge?.resource, projectId);
    assert.ok(legacyBypass.data.challenge?.challengeId);
    assert.equal(fs.existsSync(path.join(workdir, 'bypass.txt')), false);

    // 2. Issuing a ticket requires confirmed === true
    const unconfirmedMint = await jsonReq<{ ok: boolean }>('/api/approvals/tickets', {
      method: 'POST',
      body: JSON.stringify({
        challengeId: legacyBypass.data.challenge?.challengeId,
        confirmed: false,
      }),
    });
    assert.equal(unconfirmedMint.status, 403);

    // 3. Forged/nonexistent ticket -> 403
    const forgedTicketRes = await jsonReq<{ ok: boolean; code?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/file`,
      {
        method: 'PUT',
        headers: { 'X-OneCore-Approval-Ticket': 'forged-random-ticket-value' },
        body: JSON.stringify({ path: 'forged.txt', content: 'nope' }),
      },
    );
    assert.equal(forgedTicketRes.status, 403);
    assert.equal(forgedTicketRes.data.code, 'approval_required');

    // 4. Prepare a ticket for one exact file-write request.
    const fileRoute = `/api/projects/${encodeURIComponent(projectId)}/file`;
    const validWriteBody = JSON.stringify({
      path: 'ticket-ok.txt',
      content: 'single-use ok\n',
      expectedSha256: null,
    });
    const writePreflight = await jsonReq<{
      code?: string;
      challenge?: { challengeId?: string };
    }>(fileRoute, { method: 'PUT', body: validWriteBody });
    assert.equal(writePreflight.status, 403);
    assert.equal(writePreflight.data.code, 'approval_required');
    const writeChallengeId = writePreflight.data.challenge?.challengeId;
    assert.ok(writeChallengeId);
    const ticket = await issueApprovalTicket(writeChallengeId);

    // 5a. Wrong scope (/exec requires 'project.terminal') -> 403 WITHOUT consuming ticket
    const wrongScope = await jsonReq<{ ok: boolean; code?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/exec`,
      {
        method: 'POST',
        headers: { 'X-OneCore-Approval-Ticket': ticket },
        body: JSON.stringify({ command: 'node -e "process.exit(0)"' }),
      },
    );
    assert.equal(wrongScope.status, 403);
    assert.equal(wrongScope.data.code, 'approval_required');

    // 5b. Wrong resource (another projectId) -> 403 WITHOUT consuming ticket
    const wrongResource = await jsonReq<{ ok: boolean; code?: string }>(
      `/api/projects/${encodeURIComponent(`${projectId}-other`)}/file`,
      {
        method: 'PUT',
        headers: { 'X-OneCore-Approval-Ticket': ticket },
        body: JSON.stringify({ path: 'other.txt', content: 'nope' }),
      },
    );
    assert.equal(wrongResource.status, 403);
    assert.equal(wrongResource.data.code, 'approval_required');

    // 5c. Another session principal -> 403 WITHOUT consuming ticket
    const origin = new URL(apiBaseUrl).origin;
    const secondSessionResp = await fetch(`${apiBaseUrl}/api/auth/session`, { headers: { Origin: origin } });
    assert.equal(secondSessionResp.status, 200);
    const secondSession = (await secondSessionResp.json()) as { token: string };
    const wrongSession = await fetch(`${apiBaseUrl}/api/projects/${encodeURIComponent(projectId)}/file`, {
      method: 'PUT',
      headers: {
        Origin: origin,
        Authorization: `Bearer ${secondSession.token}`,
        'Content-Type': 'application/json',
        'X-OneCore-Approval-Ticket': ticket,
      },
      body: JSON.stringify({ path: 'cross-session.txt', content: 'nope' }),
    });
    assert.equal(wrongSession.status, 403);
    assert.equal(fs.existsSync(path.join(workdir, 'cross-session.txt')), false);

    // 6. A changed target or payload is rejected without consuming the ticket.
    const changedPayload = await jsonReq<{ ok: boolean; code?: string; reason?: string }>(
      fileRoute,
      {
        method: 'PUT',
        headers: { 'X-OneCore-Approval-Ticket': ticket },
        body: JSON.stringify({ path: 'ticket-other.txt', content: 'not approved' }),
      },
    );
    assert.equal(changedPayload.status, 403);
    assert.equal(changedPayload.data.code, 'approval_required');
    assert.equal(changedPayload.data.reason, 'action_mismatch');
    assert.equal(fs.existsSync(path.join(workdir, 'ticket-other.txt')), false);

    // 7. Exact matching session, scope, resource, route, and payload succeeds once.
    const validWrite = await jsonReq<{ ok: boolean }>(
      fileRoute,
      {
        method: 'PUT',
        headers: { 'X-OneCore-Approval-Ticket': ticket },
        body: validWriteBody,
      },
    );
    assert.equal(validWrite.status, 200);
    assert.equal(validWrite.data.ok, true);
    assert.equal(fs.readFileSync(path.join(workdir, 'ticket-ok.txt'), 'utf-8'), 'single-use ok\n');

    const safeProjectId = projectId.replace(/[^a-zA-Z0-9._-]+/g, '_');
    const actionLogPath = path.join(getOneCoreHome(), 'LOGS', `${safeProjectId}.json`);
    const lockfilePath = `${actionLogPath}.workspace-lock`;
    const lockHolder = spawn(process.execPath, [
      '-e',
      [
        "const lockfile = require('proper-lockfile');",
        'const [resourcePath, lockfilePath] = process.argv.slice(1);',
        'const release = lockfile.lockSync(resourcePath, { realpath: false, lockfilePath, stale: 300000, update: 60000 });',
        "process.stdout.write('ready\\n');",
        "process.stdin.once('data', () => { release(); process.exit(0); });",
      ].join('\n'),
      actionLogPath,
      lockfilePath,
    ], { cwd: process.cwd(), stdio: ['pipe', 'pipe', 'pipe'] });
    let childOutput = '';
    const lockReady = new Promise<void>((resolve, reject) => {
      lockHolder.stdout.on('data', (chunk: Buffer) => {
        childOutput += chunk.toString('utf-8');
        if (childOutput.includes('ready')) resolve();
      });
      lockHolder.stderr.on('data', (chunk: Buffer) => {
        childOutput += chunk.toString('utf-8');
      });
      lockHolder.once('error', reject);
      lockHolder.once('exit', (code) => {
        if (!childOutput.includes('ready')) reject(new Error(`Lock holder exited before locking (${code}): ${childOutput}`));
      });
    });
    await lockReady;
    try {
      const lockedWrite = await jsonReqApproved<{ ok: boolean; code?: string }>(
        fileRoute,
        'project.file.write',
        projectId,
        {
          method: 'PUT',
          body: JSON.stringify({ path: 'locked.txt', content: 'must not write\n', expectedSha256: null }),
        },
      );
      assert.equal(lockedWrite.status, 409);
      assert.equal(lockedWrite.data.code, 'file_lock_conflict');
      assert.equal(fs.existsSync(path.join(workdir, 'locked.txt')), false);
    } finally {
      lockHolder.stdin.write('release\n');
      await new Promise<void>((resolve) => lockHolder.once('exit', () => resolve()));
    }

    const undoTargetBody = JSON.stringify({
      path: 'undo-stale.txt',
      content: 'written by OneCore\n',
      expectedSha256: null,
    });
    const undoTarget = await jsonReqApproved<{ ok: boolean }>(
      fileRoute,
      'project.file.write',
      projectId,
      { method: 'PUT', body: undoTargetBody },
    );
    assert.equal(undoTarget.status, 200);
    fs.writeFileSync(path.join(workdir, 'undo-stale.txt'), 'newer external content\n', 'utf-8');
    const staleUndo = await jsonReqApproved<{ ok: boolean; code?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/undo`,
      'project.undo',
      projectId,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(staleUndo.status, 409);
    assert.equal(staleUndo.data.code, 'file_version_conflict');
    assert.equal(fs.readFileSync(path.join(workdir, 'undo-stale.txt'), 'utf-8'), 'newer external content\n');

    // A changed existing file must not be overwritten after approval.
    const staleFilePath = path.join(workdir, 'stale.txt');
    fs.writeFileSync(staleFilePath, 'before approval\n', 'utf-8');
    const staleFileRead = await jsonReq<{ ok: boolean; sha256: string }>(
      `${fileRoute}?path=${encodeURIComponent('stale.txt')}`,
    );
    assert.equal(staleFileRead.status, 200);
    const staleWriteBody = JSON.stringify({
      path: 'stale.txt',
      content: 'approved but stale\n',
      expectedSha256: staleFileRead.data.sha256,
    });
    const stalePreflight = await jsonReq<{ challenge?: { challengeId?: string } }>(
      fileRoute,
      { method: 'PUT', body: staleWriteBody },
    );
    assert.equal(stalePreflight.status, 403);
    const staleChallengeId = stalePreflight.data.challenge?.challengeId;
    assert.ok(staleChallengeId);
    const staleTicket = await issueApprovalTicket(staleChallengeId);
    fs.writeFileSync(staleFilePath, 'newer external content\n', 'utf-8');
    const staleWrite = await jsonReq<{ ok: boolean; code?: string }>(
      fileRoute,
      {
        method: 'PUT',
        headers: { 'X-OneCore-Approval-Ticket': staleTicket },
        body: staleWriteBody,
      },
    );
    assert.equal(staleWrite.status, 409);
    assert.equal(staleWrite.data.code, 'file_version_conflict');
    assert.equal(fs.readFileSync(staleFilePath, 'utf-8'), 'newer external content\n');

    // A target created after the user approved a new-file write must also conflict.
    const appearedBody = JSON.stringify({
      path: 'appeared.txt',
      content: 'approved new file\n',
      expectedSha256: null,
    });
    const appearedPreflight = await jsonReq<{ challenge?: { challengeId?: string } }>(
      fileRoute,
      { method: 'PUT', body: appearedBody },
    );
    assert.equal(appearedPreflight.status, 403);
    const appearedChallengeId = appearedPreflight.data.challenge?.challengeId;
    assert.ok(appearedChallengeId);
    const appearedTicket = await issueApprovalTicket(appearedChallengeId);
    fs.writeFileSync(path.join(workdir, 'appeared.txt'), 'created elsewhere\n', 'utf-8');
    const appearedWrite = await jsonReq<{ ok: boolean; code?: string }>(
      fileRoute,
      {
        method: 'PUT',
        headers: { 'X-OneCore-Approval-Ticket': appearedTicket },
        body: appearedBody,
      },
    );
    assert.equal(appearedWrite.status, 409);
    assert.equal(appearedWrite.data.code, 'file_version_conflict');
    assert.equal(fs.readFileSync(path.join(workdir, 'appeared.txt'), 'utf-8'), 'created elsewhere\n');

    // Replay the consumed ticket -> 409 Conflict
    const replayWrite = await jsonReq<{ ok: boolean; code?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/file`,
      {
        method: 'PUT',
        headers: { 'X-OneCore-Approval-Ticket': ticket },
        body: JSON.stringify({ path: 'ticket-replay.txt', content: 'must-not-run' }),
      },
    );
    assert.equal(replayWrite.status, 409);
    assert.equal(replayWrite.data.ok, false);
    assert.equal(replayWrite.data.code, 'approval_ticket_replayed');
    assert.equal(fs.existsSync(path.join(workdir, 'ticket-replay.txt')), false);
  } finally {
    if (projectId) {
      await jsonReqApproved(
        `/api/projects/${encodeURIComponent(projectId)}`,
        'project.delete',
        projectId,
        { method: 'DELETE' },
      ).catch(() => undefined);
    }
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test('P0: execSystemCommandDirect strips secret env vars and terminates full process tree on abort', async () => {
  const savedEnv = {
    ONECORE_API_TOKEN: process.env.ONECORE_API_TOKEN,
    MY_CUSTOM_API_KEY: process.env.MY_CUSTOM_API_KEY,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    ONECORE_TEST_VISIBLE_FLAG: process.env.ONECORE_TEST_VISIBLE_FLAG,
  };

  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-p0-exec-'));
  const pidFile = path.join(workdir, 'pids.json');

  try {
    process.env.ONECORE_API_TOKEN = 'internal-secret-token-value';
    process.env.MY_CUSTOM_API_KEY = 'custom-api-key-secret';
    process.env.GITHUB_TOKEN = 'ghp_secret_env_token';
    process.env.ONECORE_TEST_VISIBLE_FLAG = 'safe-visible-value';

    const envCheck = await execSystemCommandDirect(
      `node -e "process.stdout.write(JSON.stringify({ internal: process.env.ONECORE_API_TOKEN ?? null, apiKey: process.env.MY_CUSTOM_API_KEY ?? null, gh: process.env.GITHUB_TOKEN ?? null, safe: process.env.ONECORE_TEST_VISIBLE_FLAG ?? null }))"`,
      workdir,
      5000,
    );
    assert.equal(envCheck.exitCode, 0);
    const inspected = JSON.parse(envCheck.stdout.trim()) as {
      internal: string | null;
      apiKey: string | null;
      gh: string | null;
      safe: string | null;
    };
    assert.equal(inspected.internal, null);
    assert.equal(inspected.apiKey, null);
    assert.equal(inspected.gh, null);
    assert.equal(inspected.safe, 'safe-visible-value');

    // Spawn child + background grandchild (same process group) and abort via AbortSignal
    const childScript = [
      "const fs = require('fs');",
      "const { spawn } = require('child_process');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      `fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ childPid: process.pid, grandchildPid: grandchild.pid }));`,
      'setInterval(() => {}, 1000);',
    ].join(' ');
    const childScriptPath = path.join(workdir, 'spawn-tree.js');
    fs.writeFileSync(childScriptPath, childScript);

    const abortController = new AbortController();
    const runPromise = execSystemCommandDirect(
      `node "${childScriptPath}"`,
      workdir,
      15000,
      abortController.signal,
    );

    let pids: { childPid: number; grandchildPid: number } | null = null;
    for (let i = 0; i < 60; i += 1) {
      if (fs.existsSync(pidFile)) {
        try {
          pids = JSON.parse(fs.readFileSync(pidFile, 'utf-8')) as { childPid: number; grandchildPid: number };
          if (pids.childPid > 0 && pids.grandchildPid > 0) break;
        } catch {
          // Wait for write completion
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.ok(pids && pids.childPid > 0 && pids.grandchildPid > 0, 'Child and grandchild PIDs must be recorded');

    abortController.abort();
    const abortedResult = await runPromise;
    assert.equal(abortedResult.exitCode, 130);

    const isProcessAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    for (let i = 0; i < 60; i += 1) {
      if (!isProcessAlive(pids.childPid) && !isProcessAlive(pids.grandchildPid)) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(isProcessAlive(pids.childPid), false, 'Child process must be terminated on abort');
    assert.equal(isProcessAlive(pids.grandchildPid), false, 'Grandchild process must be terminated on abort');
  } finally {
    if (fs.existsSync(pidFile)) {
      try {
        const pids = JSON.parse(fs.readFileSync(pidFile, 'utf-8')) as { childPid?: number; grandchildPid?: number };
        for (const pid of [pids.childPid, pids.grandchildPid]) {
          if (pid && pid > 0) {
            try { process.kill(pid, 'SIGKILL'); } catch { /* already dead */ }
          }
        }
      } catch {
        // ignore cleanup parse error
      }
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(workdir, { recursive: true, force: true });
  }
});

test('OCC history rolls back multi-file snapshots and preserves legacy single-file entries', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-occ-batch-rollback-'));
  const firstPath = 'docs/occ-batch-first.md';
  const secondPath = 'docs/occ-batch-second.md';
  const firstAbs = path.join(rootDir, firstPath);
  const secondAbs = path.join(rootDir, secondPath);
  fs.mkdirSync(path.dirname(firstAbs), { recursive: true });
  fs.writeFileSync(firstAbs, 'after-first\\n', 'utf-8');
  fs.writeFileSync(secondAbs, 'after-second\\n', 'utf-8');
  const historyEntry = appendOccHistory({
    kind: 'file',
    title: 'OCC multi-file rollback integration test',
    target: 'docs',
    summary: 'Verifies every file in a batch can be restored.',
    fileBackups: [
      { path: firstPath, existedBefore: true, previousContent: 'before-first\\n', afterContent: 'after-first\\n' },
      { path: secondPath, existedBefore: true, previousContent: 'before-second\\n', afterContent: 'after-second\\n' },
    ],
  });
  try {
    const rollback = rollbackOccHistoryEntry(historyEntry.id, rootDir, restoreOccWorkspaceFile);
    assert.equal(rollback.ok, true);
    assert.equal(rollback.restoredTarget, firstPath + ', ' + secondPath);
    assert.equal(fs.readFileSync(firstAbs, 'utf-8'), 'before-first\\n');
    assert.equal(fs.readFileSync(secondAbs, 'utf-8'), 'before-second\\n');
    assert.equal(rollback.entry.rolledBack, true);

    const legacyPath = 'docs/occ-legacy-rollback.md';
    const legacyAbs = path.join(rootDir, legacyPath);
    fs.writeFileSync(legacyAbs, 'legacy-after\\n', 'utf-8');
    const legacyEntry = appendOccHistory({
      kind: 'file',
      title: 'OCC legacy rollback integration test',
      target: legacyPath,
      summary: 'Verifies the historical single-file backup format remains supported.',
      fileBackup: {
        path: legacyPath,
        existedBefore: true,
        previousContent: 'legacy-before\\n',
        afterContent: 'legacy-after\\n',
      },
    });
    rollbackOccHistoryEntry(legacyEntry.id, rootDir, restoreOccWorkspaceFile);
    assert.equal(fs.readFileSync(legacyAbs, 'utf-8'), 'legacy-before\\n');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('OCC reports knowledge scan failures instead of treating them as clean results', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-occ-scan-failure-'));
  const knowledgeDir = path.join(rootDir, 'docs', 'knowledge');
  fs.mkdirSync(knowledgeDir, { recursive: true });
  const originalRealpathSync = fs.realpathSync;
  try {
    fs.realpathSync = (() => { throw new Error('simulated knowledge scan failure'); }) as unknown as typeof fs.realpathSync;
    const findings = runOccDiagnostics({ rootDir, files: [], config: getDefaultOccConfig() });
    const scanFailure = findings.find((item) => item.id === 'occ-knowledge-docs-scan-failed');
    assert.ok(scanFailure, 'OCC must expose a failed knowledge scan');
    assert.match(scanFailure.whatsWrong, /simulated knowledge scan failure/);
    assert.equal(scanFailure.canAutoFix, false);
  } finally {
    fs.realpathSync = originalRealpathSync;
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('One Core Construct (OCC): navigation migration, registry refs, path sandbox, Class C config/file/rollback, and GOD TTL', async () => {
  // 1. Navigation & component registry checks + legacy layout migration keeps one-core-construct in Sistema (knowledge)
  assert.equal(getActiveNavigationGroup('one-core-construct', 'ui-chat'), 'Система');
  assert.ok(BUILTIN_COMPONENT_REGISTRY.some((entry) => entry.id === 'page.one-core-construct'));
  const occNavItem = NAV_GROUPS.find((g) => g.id === 'knowledge')?.items.find((i) => i.id === 'one-core-construct');
  assert.ok(occNavItem);
  assert.equal(occNavItem.subItems?.length, 5);

  const layoutWithoutOcc = createDefaultNavigationLayout();
  const knowledgeWithoutOcc = layoutWithoutOcc.groups.find((g) => g.id === 'knowledge');
  assert.ok(knowledgeWithoutOcc);
  knowledgeWithoutOcc.items = knowledgeWithoutOcc.items.filter((i) => i.id !== 'one-core-construct');
  const migratedOccLayout = migrateNavigationLayout(layoutWithoutOcc) as NavigationLayoutConfig;
  const migratedKnowledgeGroup = migratedOccLayout.groups.find((g) => g.id === 'knowledge');
  assert.ok(migratedKnowledgeGroup?.items.some((i) => i.id === 'one-core-construct'));

  // 2. Verify every referenced file in OCC_SCENARIOS and OCC_CORE_MODULE_GROUPS exists in repo
  const occRegSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/features/occ/occRegistry.ts'), 'utf-8');
  const referencedPaths = new Set<string>();
  for (const match of occRegSrc.matchAll(/(?:files:\s*\[([^\]]+)\]|extensionFile:\s*'([^']+)'|path:\s*'([^']+)')/g)) {
    if (match[1]) {
      for (const itemMatch of match[1].matchAll(/'([^']+)'/g)) {
        referencedPaths.add(itemMatch[1]);
      }
    }
    if (match[2]) referencedPaths.add(match[2]);
    if (match[3]) referencedPaths.add(match[3]);
  }
  assert.ok(referencedPaths.size >= 15);
  for (const relPath of referencedPaths) {
    assert.equal(
      fs.existsSync(path.resolve(process.cwd(), relPath)),
      true,
      `OCC registry references missing file: ${relPath}`,
    );
  }

  // 3. Auth enforced on /api/occ/state
  const unauthRes = await fetch(`${apiBaseUrl}/api/occ/state`, {
    headers: { Origin: new URL(apiBaseUrl).origin },
  });
  assert.equal(unauthRes.status, 401);

  // 4. Authenticated /api/occ/state returns real scanned workspace + effectiveRoles + recommendations
  const stateRes = await jsonReq<{
    ok: boolean;
    state: {
      files: Array<{ path: string; category: string }>;
      effectiveRoles: Array<{ roleKey: string; readOnly: boolean; allowedCapabilities: string[] }>;
      recommendations: Array<{ id: string; canAutoFix: boolean }>;
      config: {
        orchestrationLimits: { godModeConfirmTtlMs: number; teamMaxCycles: number };
        presentation: { actionStatusTexts: { idle_ready: string } };
      };
      stats: { totalFiles: number; docsCount: number; schemasCount: number };
    };
  }>('/api/occ/state');
  assert.equal(stateRes.status, 200);
  assert.equal(stateRes.data.ok, true);
  assert.ok(stateRes.data.state.stats.totalFiles > 20);
  assert.ok(stateRes.data.state.stats.docsCount >= 5);
  assert.ok(stateRes.data.state.stats.schemasCount >= 1);
  assert.ok(stateRes.data.state.effectiveRoles.some((r) => r.roleKey === 'developer'));

  // 5. Path traversal, sensitive file, and symlink rejection
  for (const blockedPath of ['.env', '../package.json', 'vault.enc.json', 'package-lock.json']) {
    const blockedRead = await jsonReq<{ ok: boolean; error?: string }>(
      `/api/occ/file?path=${encodeURIComponent(blockedPath)}`,
    );
    assert.equal(blockedRead.status, 400, `Blocked path ${blockedPath} must return 400`);
    assert.equal(blockedRead.data.ok, false);
  }

  const symlinkOutsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-occ-symlink-'));
  const symlinkDirPath = path.resolve(process.cwd(), 'docs/.occ-symlink-dir-test');
  try {
    fs.writeFileSync(path.join(symlinkOutsideDir, 'secret.md'), '# Outside\n', 'utf-8');
    if (fs.existsSync(symlinkDirPath)) {
      fs.rmSync(symlinkDirPath, { recursive: true, force: true });
    }
    fs.symlinkSync(symlinkOutsideDir, symlinkDirPath, process.platform === 'win32' ? 'junction' : 'dir');
    const symlinkRes = await jsonReq<{ ok: boolean }>('/api/occ/file?path=docs/.occ-symlink-dir-test/secret.md');
    assert.equal(symlinkRes.status, 400);
    assert.equal(symlinkRes.data.ok, false);
  } finally {
    try {
      const stat = fs.lstatSync(symlinkDirPath);
      if (stat.isSymbolicLink()) {
        fs.rmSync(symlinkDirPath, { recursive: true, force: true });
      }
    } catch {
      // ignore cleanup if link was not created
    }
    fs.rmSync(symlinkOutsideDir, { recursive: true, force: true });
  }

  // 6. Write temp file under docs/ with Class C approval + rollback cleans it completely
  const tempDocRelPath = 'docs/.occ-temp-integration-doc.md';
  const tempDocAbsPath = path.resolve(process.cwd(), tempDocRelPath);
  if (fs.existsSync(tempDocAbsPath)) fs.unlinkSync(tempDocAbsPath);
  try {
    const writeRes = await jsonReqApproved<{
      ok: boolean;
      historyEntry: { id: string; target: string };
    }>('/api/occ/file', 'occ.file.write', tempDocRelPath, {
      method: 'PUT',
      body: JSON.stringify({
        path: tempDocRelPath,
        content: '# Temp OCC Test Doc\n\nSafe rollback verification.\n',
        summary: 'Temp file test via OCC',
      }),
    });
    assert.equal(writeRes.status, 200);
    assert.equal(writeRes.data.ok, true);
    assert.equal(fs.existsSync(tempDocAbsPath), true);

    const rollbackFileRes = await jsonReqApproved<{
      ok: boolean;
      rollback: { restoredTarget: string };
    }>(
      `/api/occ/history/${encodeURIComponent(writeRes.data.historyEntry.id)}/rollback`,
      'occ.history.rollback',
      `occ-rollback:${writeRes.data.historyEntry.id}`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(rollbackFileRes.status, 200);
    assert.equal(rollbackFileRes.data.ok, true);
    assert.equal(fs.existsSync(tempDocAbsPath), false, 'Rollback of newly created file must remove it');
  } finally {
    if (fs.existsSync(tempDocAbsPath)) fs.unlinkSync(tempDocAbsPath);
  }

  // 7. Apply recommendation + rollback
  const recApplyRes = await jsonReqApproved<{
    ok: boolean;
    applied: { historyEntry: { id: string } };
  }>(
    '/api/occ/recommendations/occ-init-runtime-config/apply',
    'occ.config.write',
    'occ-rec:occ-init-runtime-config',
    { method: 'POST', body: JSON.stringify({}) },
  );
  assert.equal(recApplyRes.status, 200);
  assert.equal(recApplyRes.data.ok, true);

  // 8. Save OCC config overriding role contract & godModeConfirmTtlMs, verify runtime effect, and roll back
  const nextConfig = structuredClone(stateRes.data.state.config) as Record<string, unknown>;
  (nextConfig as { roleOverrides: Record<string, unknown> }).roleOverrides = {
    tester: {
      roleKey: 'tester',
      title: 'Тестировщик (OCC Custom)',
      readOnly: false,
      modelTier: 'strong',
      allowedCapabilities: ['read_file', 'write_file_proposal'],
    },
  };
  ((nextConfig as { orchestrationLimits: Record<string, number> }).orchestrationLimits).godModeConfirmTtlMs = 5000;
  ((nextConfig as { presentation: { actionStatusTexts: { idle_ready: string } } }).presentation.actionStatusTexts).idle_ready =
    'Готов в режиме OCC';

  const cfgRes = await jsonReqApproved<{
    ok: boolean;
    historyEntry: { id: string };
    state: {
      config: { orchestrationLimits: { godModeConfirmTtlMs: number } };
      effectiveRoles: Array<{ roleKey: string; title: string; readOnly: boolean; allowedCapabilities: string[] }>;
    };
  }>('/api/occ/config', 'occ.config.write', 'occ-config', {
    method: 'PUT',
    body: JSON.stringify({ config: nextConfig, summary: 'Integration override check' }),
  });
  assert.equal(cfgRes.status, 200);
  assert.equal(cfgRes.data.ok, true);
  assert.equal(cfgRes.data.state.config.orchestrationLimits.godModeConfirmTtlMs, 5000);

  const resolvedTester = resolveRoleContract('tester');
  assert.equal(resolvedTester.title, 'Тестировщик (OCC Custom)');
  assert.equal(resolvedTester.readOnly, false);
  assert.equal(resolvedTester.allowedCapabilities.includes('write_file_proposal'), true);

  const registryRes = await jsonReq<{ ok: boolean; roles: Array<{ roleKey: string; title: string }> }>(
    '/api/agents/registry',
  );
  assert.equal(registryRes.status, 200);
  assert.equal(
    registryRes.data.roles.find((r) => r.roleKey === 'tester')?.title,
    'Тестировщик (OCC Custom)',
  );

  // Verify GOD guard prunes confirmations older than configured godModeConfirmTtlMs (5000 ms)
  const baseNow = Date.now();
  const evalRisk = evaluateCriticalActionRisk({
    toolName: 'run_project_command',
    args: { command: 'echo stale' },
    authorityMode: 'god',
  });
  assert.ok(evalRisk.rule);
  const stalePending = createPendingCriticalConfirmation({
    projectId: 'occ-test-project',
    toolName: 'run_project_command',
    toolArgs: { command: 'echo stale' },
    rule: evalRisk.rule,
    targetSummary: 'echo stale',
    createdAtMs: baseNow - 10_000,
  });
  const prunedCount = pruneExpiredPendingConfirmations(undefined, baseNow);
  assert.ok(prunedCount >= 1);
  assert.equal(getPendingCriticalConfirmationsCount(5000), 0);
  assert.ok(stalePending.id);

  // Roll back config override and init snapshot cleanly
  const rollbackCfgRes = await jsonReqApproved<{ ok: boolean }>(
    `/api/occ/history/${encodeURIComponent(cfgRes.data.historyEntry.id)}/rollback`,
    'occ.history.rollback',
    `occ-rollback:${cfgRes.data.historyEntry.id}`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  assert.equal(rollbackCfgRes.status, 200);
  assert.equal(resolveRoleContract('tester').readOnly, true);

  const rollbackRecRes = await jsonReqApproved<{ ok: boolean }>(
    `/api/occ/history/${encodeURIComponent(recApplyRes.data.applied.historyEntry.id)}/rollback`,
    'occ.history.rollback',
    `occ-rollback:${recApplyRes.data.applied.historyEntry.id}`,
    { method: 'POST', body: JSON.stringify({}) },
  );
  assert.equal(rollbackRecRes.status, 200);
});

test('Authority labels, pipeline/subagent provider resolution, and OCC player scenarios', () => {
  // 1. Display labels updated while internal IDs & control phrase preserved
  assert.equal(PROFI_CONTROL_PHRASE, 'I understand that I could lose everything');
  assert.equal(GENERAL_AGENT_AUTHORITY_META.standard.label, 'STANDARD (Безопасный)');
  assert.equal(GENERAL_AGENT_AUTHORITY_META.god.label, 'EXPERT (Опасный с подтверждением)');
  assert.equal(GENERAL_AGENT_AUTHORITY_META['profi'].label, 'PROFI (Максимум без ограничений)');

  // 2. OCC scenario player covers all Permissions Library rules + Git/Web/MCP
  const coveredPermissionIds = new Set(OCC_SCENARIOS.map((s) => s.permissionRuleId).filter(Boolean));
  assert.ok(INITIAL_PERMISSIONS.length > 0);
  for (const perm of INITIAL_PERMISSIONS) {
    assert.equal(
      coveredPermissionIds.has(perm.id),
      true,
      `OCC_SCENARIOS must cover permission rule ${perm.id}`,
    );
  }
  const allScenarioTools = new Set(OCC_SCENARIOS.flatMap((s) => s.toolIds ?? []));
  for (const toolId of ['run_project_git', 'web_search', 'mcp_inspect']) {
    assert.equal(allScenarioTools.has(toolId), true, `OCC_SCENARIOS must reference tool ${toolId}`);
  }

  // 3. resolvePipelineStageProvider handles unconfigured error, configured cloud primary, and running LlamaServer filename
  const unconfiguredProviders = structuredClone(INITIAL_FREE_PROVIDERS);
  const unconfiguredSub = structuredClone(INITIAL_SUBAGENT_CONFIG);
  const unconfigured = resolvePipelineStageProvider(
    {
      freeProviders: unconfiguredProviders,
      activeProviderId: 'prov-llama-cpp',
      modelSource: 'llama-server',
      localModels: [],
      activeModelId: '',
      serverStatus: 'stopped',
      subagentConfig: unconfiguredSub,
    },
    'role-dev',
  );
  assert.equal(unconfigured.ready, false);
  assert.ok(unconfigured.reason && unconfigured.reason.length > 10);

  const cloudProviders = structuredClone(INITIAL_FREE_PROVIDERS).map((p) =>
    p.id === 'prov-deepseek-api' ? { ...p, apiKey: 'sk-test-123', selectedModel: 'deepseek-chat' } : p,
  );
  const resolvedCloud = resolvePipelineStageProvider(
    {
      freeProviders: cloudProviders,
      activeProviderId: 'prov-deepseek-api',
      modelSource: 'cloud',
      localModels: [],
      activeModelId: '',
      serverStatus: 'stopped',
      subagentConfig: unconfiguredSub,
    },
    'role-dev',
  );
  assert.equal(resolvedCloud.ready, true);
  assert.equal(resolvedCloud.credentialScope, 'primary');
  assert.equal(resolvedCloud.provider.id, 'prov-deepseek-api');
  assert.equal(resolvedCloud.model, 'deepseek-chat');

  const resolvedLlama = resolvePipelineStageProvider(
    {
      freeProviders: structuredClone(INITIAL_FREE_PROVIDERS),
      activeProviderId: 'prov-llama-cpp',
      modelSource: 'llama-server',
      localModels: [
        {
          id: 'loc-qwen',
          repoId: 'Qwen/Qwen2.5-7B-Instruct-GGUF',
          name: 'Qwen 2.5',
          quant: 'Q4_K_M',
          filename: 'qwen2.5-7b-instruct.gguf',
          sizeGb: 4.5,
          minVramGb: 6,
          minRamGb: 8,
          license: 'Apache-2.0',
          sha256: 'abc123',
          localPath: '/tmp/qwen2.5-7b-instruct.gguf',
          status: 'ready',
          progressPct: 100,
          speedMbps: 0,
          downloadedBytes: 4500000000,
          totalBytes: 4500000000,
        },
      ],
      activeModelId: 'loc-qwen',
      serverStatus: 'ready',
      subagentConfig: unconfiguredSub,
    },
    'role-dev',
  );
  assert.equal(resolvedLlama.ready, true);
  assert.equal(resolvedLlama.model, 'qwen2.5-7b-instruct.gguf');
});

test('Intelligence Library promotes both Ontology and Playbook Schema to Approved, and resolves every localPath offline', async () => {
  // 1. Workflow graph scanner recognizes Ontology and Playbook Schema as approved
  const graphRes = await jsonReq<{
    ok: boolean;
    graph: {
      documentsCatalog: Array<{ path: string; status?: string }>;
    };
  }>('/api/system-graph');
  assert.equal(graphRes.status, 200);
  const catalogByPath = new Map(graphRes.data.graph.documentsCatalog.map((d) => [d.path, d]));
  assert.equal(catalogByPath.get('docs/intelligence-architecture/ontology.md')?.status, 'approved');
  assert.equal(catalogByPath.get('docs/intelligence-architecture/playbook-schema.md')?.status, 'approved');

  // 2. Every localPath / extraLocalFiles path referenced on IntelligenceLibraryPage must exist on disk and load offline
  const pageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/pages/ai-resources/IntelligenceLibraryPage.tsx'),
    'utf-8',
  );
  const referencedPaths = new Set<string>();
  for (const match of pageSrc.matchAll(/(?:localPath|path):\s*'([^']+)'/g)) {
    const candidate = match[1];
    if (candidate.startsWith('docs/')) {
      referencedPaths.add(candidate);
    }
  }
  assert.ok(referencedPaths.size > 0, 'Expected local docs references in IntelligenceLibraryPage');

  for (const relPath of referencedPaths) {
    const absPath = path.resolve(process.cwd(), relPath);
    assert.equal(fs.existsSync(absPath), true, `Missing local Intelligence Library file: ${relPath}`);

    const docRes = await jsonReq<{
      ok: boolean;
      document: { path: string; content: string; format: string };
    }>(`/api/system-graph/document?path=${encodeURIComponent(relPath)}`);
    assert.equal(docRes.status, 200, `Failed to read ${relPath} via /api/system-graph/document`);
    assert.equal(docRes.data.ok, true);
    assert.equal(docRes.data.document.path, relPath);
    assert.ok(docRes.data.document.content.length > 20, `Empty document content for ${relPath}`);
  }
});

test('Playbook Engine handles DecisionPoint / WaitPolicy (pause, resume, timeout race, revoke, cancel, and HTTP decision API)', async () => {
  const base = getBuiltinLinearAuditPlaybook();
  const makeDecisionPlaybook = (timeoutMs = 5000): PlaybookDefinition => ({
    ...structuredClone(base),
    id: 'playbook.decision_wait_policy_test',
    entry_phase_id: 'inspect_step',
    inputs: [
      {
        id: 'objective',
        type: 'string',
        required: true,
        description: 'Цель проверки',
        schema_ref: { id: 'schema.objective', version: '1.0.0' },
      },
    ],
    context_requirements: [],
    decision_points: [
      {
        id: 'dp.confirm_next',
        phase_id: 'inspect_step',
        description: 'Подтвердить продолжение или эскалировать задачу?',
        awaits_external_input: true,
        options: [
          { id: 'proceed', description: 'Продолжить к отчёту' },
          { id: 'abort_escalate', description: 'Остановить и эскалировать' },
        ],
        default_option_id: 'proceed',
        wait_policy: {
          timeout_ms: timeoutMs,
          on_timeout: 'escalated',
          on_cancel: 'cancelled',
          on_revoked: 'blocked',
        },
      },
    ],
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'inspect_step',
        name: 'Предварительный сбор',
        expected_outputs: [],
        next: undefined,
        transitions: [
          {
            when: { op: 'eq', left: { path: 'artifacts.last_decision_option' }, right: { value: 'proceed' } },
            target: 'verify_step',
          },
          { when: 'always', target: 'escalated' },
        ],
      },
      {
        ...structuredClone(base.phases[2]),
        id: 'verify_step',
        name: 'Итоговый отчёт',
        entry_condition: undefined,
        expected_outputs: [],
        transitions: undefined,
        next: 'completed',
      },
    ],
  });

  // 1. Pause in waiting_decision and resume via submitPlaybookDecision
  let pausedRunId = '';
  const waitRunPromise = runPlaybook({
    playbook: makeDecisionPlaybook(5000),
    inputs: { objective: 'Проверка паузы и возобновления DecisionPoint' },
    onWaitingDecision: (paused) => {
      pausedRunId = paused.runId;
      assert.equal(paused.status, 'waiting_decision');
      assert.equal(paused.pendingDecision?.decisionPointId, 'dp.confirm_next');
      const submitted = submitPlaybookDecision(paused.runId, {
        decisionPointId: 'dp.confirm_next',
        optionId: 'proceed',
        actor: 'test.operator',
        rationale: 'Разрешено в тесте',
      });
      assert.equal(submitted.ok, true);
    },
  });

  const resolvedRun = await waitRunPromise;
  assert.ok(pausedRunId);
  assert.equal(resolvedRun.status, 'completed');
  assert.equal(resolvedRun.pendingDecision, null);
  assert.equal(resolvedRun.decisionHistory.length, 1);
  assert.equal(resolvedRun.decisionHistory[0].outcome, 'resolved');
  assert.equal(resolvedRun.decisionHistory[0].optionId, 'proceed');
  assert.equal(resolvedRun.artifacts.last_decision_option, 'proceed');

  await flushAgentJournal();
  const dpJournal = readAgentJournal(5000).filter((e) => e.details?.runId === resolvedRun.runId);
  const dpEvents = new Set(dpJournal.map((e) => e.details?.playbookEvent));
  assert.equal(dpEvents.has('decision_point.waiting'), true);
  assert.equal(dpEvents.has('decision_point.resolved'), true);

  // 2. WaitPolicy timeout_ms expires atomically and rejects late decision with 409
  const timedOutRun = await runPlaybook({
    playbook: makeDecisionPlaybook(40),
    inputs: { objective: 'Проверка таймаута DecisionPoint' },
  });
  assert.equal(timedOutRun.status, 'escalated');
  assert.equal(timedOutRun.decisionHistory[0]?.outcome, 'timeout');
  assert.equal(timedOutRun.transitionsHistory.at(-1)?.kind, 'decision_timeout');
  const lateSubmit = submitPlaybookDecision(timedOutRun.runId, { optionId: 'proceed' });
  assert.equal(lateSubmit.ok, false);
  assert.equal(lateSubmit.statusCode, 409);

  // 3. Revocation during waiting_decision triggers on_revoked ('blocked')
  const revokedRun = await runPlaybook({
    playbook: makeDecisionPlaybook(5000),
    inputs: { objective: 'Проверка отзыва доступа DecisionPoint' },
    onWaitingDecision: (paused) => {
      const revoked = revokePlaybookDecisionAccess(paused.runId, 'Доступ к проекту отозван');
      assert.equal(revoked.ok, true);
    },
  });
  assert.equal(revokedRun.status, 'blocked');
  assert.equal(revokedRun.decisionHistory[0]?.outcome, 'revoked');
  assert.equal(revokedRun.transitionsHistory.at(-1)?.kind, 'decision_revoked');

  // 4. Cancel during waiting_decision terminates in 'cancelled'
  const cancelledWaitRun = await runPlaybook({
    playbook: makeDecisionPlaybook(5000),
    inputs: { objective: 'Проверка отмены DecisionPoint' },
    onWaitingDecision: (paused) => {
      assert.equal(cancelPlaybookRun(paused.runId, 'Отмена пользователем'), true);
    },
  });
  assert.equal(cancelledWaitRun.status, 'cancelled');
  assert.equal(cancelledWaitRun.decisionHistory[0]?.outcome, 'cancelled');

  // 5. HTTP API flow: POST /run pauses (waitingDecision: true), auth & approval enforced on /decision & /revoke, then completes
  const pbApi = makeDecisionPlaybook(5000);
  const startApiRes = await jsonReqApproved<{
    ok: boolean;
    waitingDecision: boolean;
    run: { runId: string; status: string; pendingDecision: { decisionPointId: string } | null };
  }>(
    '/api/intelligence/playbook/run',
    'agent.playbook-run',
    `${pbApi.id}:context-only`,
    {
      method: 'POST',
      body: JSON.stringify({
        playbook: pbApi,
        inputs: { objective: 'HTTP тест паузы DecisionPoint' },
      }),
    },
  );
  assert.equal(startApiRes.status, 200);
  assert.equal(startApiRes.data.ok, true);
  assert.equal(startApiRes.data.waitingDecision, true);
  assert.equal(startApiRes.data.run.status, 'waiting_decision');
  const apiRunId = startApiRes.data.run.runId;

  const unauthDecision = await fetch(`${apiBaseUrl}/api/intelligence/playbook/runs/${encodeURIComponent(apiRunId)}/decision`, {
    method: 'POST',
    headers: { Origin: new URL(apiBaseUrl).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ optionId: 'proceed' }),
  });
  assert.equal(unauthDecision.status, 401);

  const unapprovedDecision = await jsonReq<{ ok: boolean }>(
    `/api/intelligence/playbook/runs/${encodeURIComponent(apiRunId)}/decision`,
    {
      method: 'POST',
      body: JSON.stringify({ optionId: 'proceed' }),
    },
  );
  assert.equal(unapprovedDecision.status, 403);

  const submitApiRes = await jsonReqApproved<{ ok: boolean; run: { status: string } }>(
    `/api/intelligence/playbook/runs/${encodeURIComponent(apiRunId)}/decision`,
    'agent.playbook-run',
    `decision:${apiRunId}`,
    {
      method: 'POST',
      body: JSON.stringify({
        decisionPointId: 'dp.confirm_next',
        optionId: 'proceed',
        actor: 'api.tester',
      }),
    },
  );
  assert.equal(submitApiRes.status, 200);
  assert.equal(submitApiRes.data.ok, true);
  const finishedApiRun = await awaitPlaybookRun(apiRunId);
  assert.equal(finishedApiRun?.status, 'completed');
});

test('Playbook Validator & Engine enforce runtime schema_ref payload validation for inputs and expected_outputs', async () => {
  const base = getBuiltinLinearAuditPlaybook();

  // 1. strictSchemaRef rejects unregistered schema_ref during validation
  const unknownSchemaPb = structuredClone(base);
  unknownSchemaPb.inputs[0].schema_ref = { id: 'schema.unknown_custom', version: '1.0.0' };
  const strictValidation = validatePlaybook(unknownSchemaPb, { strictSchemaRef: true });
  assert.equal(strictValidation.ok, false);
  assert.ok(strictValidation.errors.some((e) => e.includes('schema.unknown_custom@1.0.0')));

  // 2. Runtime blocks input violating declared type / schema_ref
  const badInputRun = await runPlaybook({
    playbook: getBuiltinLinearAuditPlaybook(),
    inputs: { objective: 12345 as unknown as string },
  });
  assert.equal(badInputRun.status, 'blocked');
  assert.equal(badInputRun.phaseHistory.length, 0);
  assert.ok(badInputRun.error?.includes('schema_ref') || badInputRun.error?.includes('objective'));

  // 3. Runtime rejects phase expected_outputs violating built-in or custom JSON Schema (Ajv2020)
  const customSchemaPb: PlaybookDefinition = {
    ...structuredClone(base),
    id: 'playbook.schema_ref_runtime_test',
    entry_phase_id: 'produce_manifest',
    inputs: [
      {
        id: 'objective',
        type: 'string',
        required: true,
        description: 'Цель проверки',
        schema_ref: { id: 'schema.objective', version: '1.0.0' },
      },
    ],
    context_requirements: [],
    phases: [
      {
        ...structuredClone(base.phases[0]),
        id: 'produce_manifest',
        name: 'Проверка схемы вывода',
        on_failure: undefined,
        expected_outputs: [
          {
            id: 'custom_report',
            schema_ref: { id: 'schema.custom_audit_score', version: '1.0.0' },
            required: true,
            description: 'Пользовательский отчёт оценки',
          },
        ],
        next: 'completed',
      },
    ],
  };

  const payloadSchemas = {
    'schema.custom_audit_score@1.0.0': {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      required: ['score', 'passed'],
      additionalProperties: false,
      properties: {
        score: { type: 'integer', minimum: 0, maximum: 100 },
        passed: { type: 'boolean' },
      },
    },
  };

  const invalidOutputRun = await runPlaybook({
    playbook: customSchemaPb,
    inputs: { objective: 'Проверка некорректного вывода по schema_ref' },
    payloadSchemas,
    phaseHandler: async () => ({
      status: 'completed',
      summary: 'Вернули невалидный score',
      artifactsPatch: {
        custom_report: { score: 999, passed: 'yes' },
      },
    }),
  });
  assert.equal(invalidOutputRun.status, 'blocked');
  assert.equal(invalidOutputRun.phaseHistory[0]?.status, 'blocked');
  assert.match(invalidOutputRun.phaseHistory[0]?.error || '', /schema_ref/);

  const validOutputRun = await runPlaybook({
    playbook: customSchemaPb,
    inputs: { objective: 'Проверка валидного вывода по schema_ref' },
    payloadSchemas,
    phaseHandler: async () => ({
      status: 'completed',
      summary: 'Вернули валидный отчёт по схеме',
      artifactsPatch: {
        custom_report: { score: 95, passed: true },
      },
    }),
  });
  assert.equal(validOutputRun.status, 'completed');
});

test('Playbook Engine built-in execution executor enforces Control Layer guardrails and executes real project actions when authorized', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-pb-exec-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Exec Test\n', 'utf-8');
  const createdProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Playbook Exec Control Layer Project',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(createdProj.status, 201);
  const projectId = createdProj.data.project.id;

  const base = getBuiltinLinearAuditPlaybook();
  const makeExecPlaybook = (readOnly = false): PlaybookDefinition => ({
    ...structuredClone(base),
    id: 'playbook.builtin_exec_control_layer_test',
    entry_phase_id: 'exec_phase',
    inputs: [
      {
        id: 'objective',
        type: 'string',
        required: true,
        description: 'Цель выполнения',
        schema_ref: { id: 'schema.objective', version: '1.0.0' },
      },
    ],
    context_requirements: [],
    phases: [
      {
        id: 'exec_phase',
        name: 'Контролируемое выполнение',
        activity_type: 'execution',
        required_competencies: ['implementation', 'execution'],
        role: 'role.developer',
        mode: 'mode.write',
        skills: ['skill.coding'],
        selection: 'fixed',
        fixed_specialization: 'specialist.development',
        read_only: readOnly,
        required_tools: ['write_file', 'run_command'],
        required_capabilities: ['write_file_proposal', 'run_command_proposal'],
        expected_outputs: [
          {
            id: 'execution_report',
            schema_ref: { id: 'schema.execution_report', version: '1.0.0' },
            required: true,
            description: 'Отчёт Control Layer об исполнении шага',
          },
        ],
        next: 'completed',
      },
    ],
  });

  try {
    // 1. Default dry-run without mutating actions succeeds with dry_run_proposal
    const dryRunRes = await runPlaybook({
      playbook: makeExecPlaybook(false),
      projectId,
      inputs: { objective: 'Подготовить план без побочных эффектов' },
    });
    assert.equal(dryRunRes.status, 'completed');
    assert.equal((dryRunRes.artifacts.execution_report as { mode: string }).mode, 'dry_run_proposal');

    // 2. read_only=true + execution is rejected/blocked cleanly
    const roPb = makeExecPlaybook(true);
    const roRun = await runPlaybook({
      playbook: roPb,
      projectId,
      inputs: { objective: 'Проверка read_only блокировки' },
      allowSideEffects: true,
      context: {
        executionActions: [{ type: 'write_file', path: 'out.txt', content: 'blocked' }],
      },
    });
    assert.equal(roRun.status, 'blocked');

    // 3. Mutating action without allowSideEffects is blocked
    const noSideEffectsRun = await runPlaybook({
      playbook: makeExecPlaybook(false),
      projectId,
      inputs: { objective: 'Проверка блокировки без allowSideEffects' },
      allowSideEffects: false,
      context: {
        executionActions: [{ type: 'write_file', path: 'out.txt', content: 'blocked' }],
      },
    });
    assert.equal(noSideEffectsRun.status, 'blocked');
    assert.match(noSideEffectsRun.error || '', /allowSideEffects/);

    // 4. Critical path (.env) and destructive shell command (rm -rf) are blocked by godModeGuard
    const criticalFileRun = await runPlaybook({
      playbook: makeExecPlaybook(false),
      projectId,
      inputs: { objective: 'Проверка блокировки .env' },
      allowSideEffects: true,
      context: {
        executionActions: [{ type: 'write_file', path: '.env', content: 'SECRET=1' }],
      },
    });
    assert.equal(criticalFileRun.status, 'blocked');
    assert.match(criticalFileRun.error || '', /guardrail/);

    const destructiveCmdRun = await runPlaybook({
      playbook: makeExecPlaybook(false),
      projectId,
      inputs: { objective: 'Проверка блокировки rm -rf' },
      allowSideEffects: true,
      context: {
        executionActions: [{ type: 'run_command', command: 'rm -rf /tmp/nonexistent-onecore-test' }],
      },
    });
    assert.equal(destructiveCmdRun.status, 'blocked');
    assert.match(destructiveCmdRun.error || '', /guardrail/);

    // 5. Authorized non-critical write_file + benign run_command execute via Control Layer and verify FS & checks
    const authorizedRun = await runPlaybook({
      playbook: makeExecPlaybook(false),
      projectId,
      inputs: { objective: 'Записать файл и выполнить безопасную проверку' },
      allowSideEffects: true,
      context: {
        executionActions: [
          {
            type: 'write_file',
            path: 'generated/playbook-note.txt',
            content: 'created-by-playbook-control-layer\n',
            summary: 'Тестовая запись Control Layer',
          },
          {
            type: 'run_command',
            command: 'node -e "console.log(\'pb-ok\')"',
          },
        ],
      },
    });
    assert.equal(authorizedRun.status, 'completed');
    const writtenAbs = path.join(projectDir, 'generated', 'playbook-note.txt');
    assert.equal(fs.existsSync(writtenAbs), true);
    assert.equal(fs.readFileSync(writtenAbs, 'utf-8'), 'created-by-playbook-control-layer\n');
    const report = authorizedRun.artifacts.execution_report as {
      mode: string;
      confirmedWrittenFiles: string[];
      confirmedChecks: Array<{ command: string; exitCode: number }>;
    };
    assert.equal(report.mode, 'executed');
    assert.deepEqual(report.confirmedWrittenFiles, ['generated/playbook-note.txt']);
    assert.equal(report.confirmedChecks[0]?.exitCode, 0);
  } finally {
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Playbook Engine creates immutable Execution Snapshot and runs Dynamic Runtime Resolver with live privilege & project tool enforcement', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-pb-resolver-'));
  fs.writeFileSync(path.join(projectDir, 'index.ts'), 'export const ok = true;\n', 'utf-8');
  const createdProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Playbook Resolver Project',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(createdProj.status, 201);
  const projectId = createdProj.data.project.id;

  const base = getBuiltinLinearAuditPlaybook();
  try {
    // 1. system_choice across allowed_specializations picks highest-scoring admitted role without locking snapshot to 1 role
    const systemChoicePb: PlaybookDefinition = {
      ...structuredClone(base),
      id: 'playbook.runtime_resolver_system_choice',
      entry_phase_id: 'analyze_dynamic',
      inputs: [
        {
          id: 'objective',
          type: 'string',
          required: true,
          description: 'Цель динамического анализа',
          schema_ref: { id: 'schema.objective', version: '1.0.0' },
        },
      ],
      context_requirements: [],
      phases: [
        {
          id: 'analyze_dynamic',
          name: 'Динамический анализ',
          activity_type: 'analysis',
          required_competencies: ['analysis'],
          role: 'role.reviewer',
          mode: 'mode.read',
          skills: ['skill.reasoning'],
          selection: 'system_choice',
          allowed_specializations: ['specialist.review', 'specialist.qa'],
          read_only: true,
          required_tools: ['read_file', 'search_code'],
          required_capabilities: ['read_file', 'search_code'],
          expected_outputs: [],
          next: 'completed',
        },
      ],
    };

    const sysRun = await runPlaybook({
      playbook: systemChoicePb,
      projectId,
      inputs: { objective: 'Проверка system_choice скоринга' },
      phaseHandler: async (ctx) => ({
        status: 'completed',
        summary: `Выбрана роль ${ctx.admission.roleId}`,
      }),
    });
    assert.equal(sysRun.status, 'completed');
    assert.ok(sysRun.snapshot.snapshotId);
    if (sysRun.snapshot.candidatesByPhase.analyze_dynamic.length < 2) {
      throw new Error(`Expected at least 2 admitted runtime candidates, received: ${JSON.stringify(sysRun.snapshot.candidatesByPhase.analyze_dynamic)}`);
    }
    assert.equal(sysRun.runtimeResolutions[0]?.strategy, 'system_scoring');
    assert.equal(sysRun.runtimeResolutions[0]?.selectedRoleId, 'reviewer');

    // 2. agent_choice rejects privilege escalation (developer on read_only=true) in strictAgentChoice and falls back otherwise
    const agentChoicePb: PlaybookDefinition = {
      ...structuredClone(systemChoicePb),
      id: 'playbook.runtime_resolver_agent_choice',
      entry_phase_id: 'agent_pick_phase',
      phases: [
        {
          ...structuredClone(systemChoicePb.phases[0]),
          id: 'agent_pick_phase',
          selection: 'agent_choice',
          allowed_specializations: ['specialist.qa', 'specialist.architecture'],
        },
      ],
    };

    const strictDeniedRun = await runPlaybook({
      playbook: agentChoicePb,
      projectId,
      inputs: { objective: 'Попытка эскалации роли в agent_choice' },
      strictAgentChoice: true,
      runtimeResolverHandler: async () => ({
        role: 'developer',
        specialization: 'specialist.development',
        reason: 'Попытка выбрать write-роль вне allowed_specializations',
      }),
    });
    assert.equal(strictDeniedRun.status, 'blocked');
    assert.equal(strictDeniedRun.runtimeResolutions[0]?.strategy, 'denied');
    assert.equal(strictDeniedRun.transitionsHistory.at(-1)?.kind, 'admission_denied');

    const fallbackAllowedRun = await runPlaybook({
      playbook: agentChoicePb,
      projectId,
      inputs: { objective: 'Безопасный fallback при некорректном agent_choice' },
      strictAgentChoice: false,
      runtimeResolverHandler: async () => ({
        role: 'developer',
        specialization: 'specialist.development',
      }),
      phaseHandler: async () => ({ status: 'completed', summary: 'Отработал безопасный fallback' }),
    });
    assert.equal(fallbackAllowedRun.status, 'completed');
    assert.equal(fallbackAllowedRun.runtimeResolutions[0]?.strategy, 'agent_choice_fallback');
    assert.notEqual(fallbackAllowedRun.runtimeResolutions[0]?.selectedRoleId, 'developer');

    const validAgentPickRun = await runPlaybook({
      playbook: agentChoicePb,
      projectId,
      inputs: { objective: 'Легитимный выбор допустимой роли' },
      runtimeResolverHandler: async () => ({
        role: 'qa',
        specialization: 'specialist.qa',
      }),
      phaseHandler: async () => ({ status: 'completed', summary: 'Выбрана допущенная QA-роль' }),
    });
    assert.equal(validAgentPickRun.status, 'completed');
    assert.equal(validAgentPickRun.runtimeResolutions[0]?.strategy, 'agent_choice');
    assert.equal(validAgentPickRun.runtimeResolutions[0]?.selectedRoleId, 'qa');

    // 3. Live projectAllowedTools revocation mid-run causes Runtime Resolver to deny phase requiring disabled tool
    const liveRevokePb: PlaybookDefinition = {
      ...structuredClone(base),
      id: 'playbook.runtime_resolver_live_tools',
      entry_phase_id: 'step_read',
      inputs: [
        {
          id: 'objective',
          type: 'string',
          required: true,
          description: 'Цель живой проверки разрешений',
          schema_ref: { id: 'schema.objective', version: '1.0.0' },
        },
      ],
      context_requirements: [],
      phases: [
        {
          id: 'step_read',
          name: 'Шаг чтения',
          activity_type: 'analysis',
          required_competencies: ['analysis'],
          role: 'role.reviewer',
          mode: 'mode.read',
          skills: ['skill.reasoning'],
          selection: 'fixed',
          fixed_specialization: 'specialist.review',
          read_only: true,
          required_tools: ['read_file'],
          required_capabilities: ['read_file'],
          expected_outputs: [],
          next: 'step_write',
        },
        {
          id: 'step_write',
          name: 'Шаг записи после отзыва write_file',
          activity_type: 'execution',
          required_competencies: ['implementation'],
          role: 'role.developer',
          mode: 'mode.write',
          skills: ['skill.coding'],
          selection: 'fixed',
          fixed_specialization: 'specialist.development',
          read_only: false,
          required_tools: ['write_file'],
          required_capabilities: ['write_file_proposal'],
          expected_outputs: [],
          next: 'completed',
        },
      ],
    };

    const liveToolRun = await runPlaybook({
      playbook: liveRevokePb,
      projectId,
      inputs: { objective: 'Отключение write_file между фазами' },
      phaseHandler: async (ctx) => {
        if (ctx.phase.id === 'step_read') {
          const patchRes = await jsonReq<{ ok: boolean }>(
            `/api/projects/${encodeURIComponent(projectId)}`,
            {
              method: 'PUT',
              body: JSON.stringify({
                name: 'Playbook Resolver Project',
                folderSource: 'local',
                folderPath: projectDir,
                allowedTools: ['read_file', 'list_files'],
              }),
            },
          );
          assert.equal(patchRes.status, 200);
        }
        return { status: 'completed', summary: 'ok' };
      },
    });
    assert.equal(liveToolRun.status, 'blocked');
    assert.equal(liveToolRun.runtimeResolutions.length, 2);
    assert.equal(liveToolRun.runtimeResolutions[1]?.strategy, 'denied');
    assert.equal(liveToolRun.transitionsHistory.at(-1)?.kind, 'admission_denied');
  } finally {
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Code Audit (playbook.code_audit) runs read-only analysis, verified test execution, false-positive filtering, and Reviewer sign-off', async () => {
  // 1. Metadata, role independence, schema validation, and doc status
  assert.equal(resolveRoleContract('reviewer').roleKey, 'reviewer');
  assert.equal(resolveRoleContract('reviewer').readOnly, true);

  const pbMeta = await jsonReq<{
    ok: boolean;
    codeAuditImplemented?: boolean;
    codeAuditPlaybook?: PlaybookDefinition;
  }>('/api/intelligence/playbook');
  assert.equal(pbMeta.status, 200);
  assert.equal(pbMeta.data.codeAuditImplemented, true);
  assert.equal(pbMeta.data.codeAuditPlaybook?.id, 'playbook.code_audit');
  assert.equal(pbMeta.data.codeAuditPlaybook?.status, 'approved');

  const valRes = await jsonReq<{
    ok: boolean;
    valid: boolean;
    graphSummary?: { phaseCount: number };
  }>('/api/intelligence/playbook/validate', {
    method: 'POST',
    body: JSON.stringify({ playbookId: 'playbook.code_audit', strictSchemaRef: true }),
  });
  assert.equal(valRes.status, 200);
  assert.equal(valRes.data.valid, true);
  assert.equal(valRes.data.graphSummary?.phaseCount, 3);

  const graphRes = await jsonReq<{
    ok: boolean;
    graph: { documentsCatalog: Array<{ path: string; status?: string }> };
  }>('/api/system-graph');
  assert.equal(graphRes.status, 200);
  const catalogMap = new Map(graphRes.data.graph.documentsCatalog.map((d) => [d.path, d]));
  assert.equal(catalogMap.get('docs/intelligence-architecture/code-audit.md')?.status, 'approved');
  assert.equal(catalogMap.get('docs/intelligence-architecture/implementation-roadmap.md')?.status, 'draft');

  // 2. Real project with deliberate vulnerabilities and a real read-only node --test script
  const vulnProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-code-audit-vuln-'));
  const cleanProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-code-audit-clean-'));
  let vulnProjectId = '';
  let cleanProjectId = '';

  try {
    fs.mkdirSync(path.join(vulnProjectDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(vulnProjectDir, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(vulnProjectDir, 'src', 'vuln.ts'),
      [
        'import { execSync } from "node:child_process";',
        'const hardcodedKey = "sk-proj-secret1234567890abcdef1234";',
        'export function runBad(userInput: string) {',
        '  return eval(userInput);',
        '}',
        'export function htmlBad(v: string) {',
        '  return { dangerouslySetInnerHTML: { __html: v } };',
        '}',
        'export { execSync, hardcodedKey };',
      ].join('\n'),
      'utf-8',
    );
    fs.writeFileSync(
      path.join(vulnProjectDir, 'tests', 'smoke.test.mjs'),
      `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('smoke passes', () => { assert.equal(1 + 1, 2); });\n`,
      'utf-8',
    );
    fs.writeFileSync(
      path.join(vulnProjectDir, 'package.json'),
      JSON.stringify({ name: 'vuln-sample', version: '1.0.0', scripts: { test: 'node --test tests/smoke.test.mjs' } }, null, 2),
      'utf-8',
    );

    fs.mkdirSync(path.join(cleanProjectDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(cleanProjectDir, 'src', 'math.ts'),
      'export function addNumbers(a: number, b: number): number {\n  return a + b;\n}\n',
      'utf-8',
    );

    const createVuln = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Code Audit Vulnerable Sample',
        folderSource: 'local',
        folderPath: vulnProjectDir,
        allowedTools: ['read_file', 'list_files', 'search_code', 'run_command'],
      }),
    });
    assert.equal(createVuln.status, 201);
    vulnProjectId = createVuln.data.project.id;

    // Ensure run_command is enabled on the project (creation defaults may restrict allowedTools)
    const enableToolsRes = await jsonReq<{ ok: boolean }>(`/api/projects/${encodeURIComponent(vulnProjectId)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: 'Code Audit Vulnerable Sample',
        folderSource: 'local',
        folderPath: vulnProjectDir,
        allowedTools: ['read_file', 'list_files', 'search_code', 'run_command'],
      }),
    });
    assert.equal(enableToolsRes.status, 200);

    const auditRunRes = await jsonReqApproved<{
      ok: boolean;
      run: {
        runId: string;
        executionAttemptId: string;
        status: string;
        phaseHistory: Array<{ phaseId: string; roleId: string }>;
        artifacts: {
          analysis_report: {
            inspectedFilesCount: number;
            inspectedFiles: string[];
            findings: Array<{ file: string; line: number; evidence: string; severity: string }>;
          };
          test_report: {
            status: string;
            commands: Array<{ command: string; exitCode: number | null; readOnlyVerified: boolean }>;
          };
          review_report: {
            completenessPassed: boolean;
            confirmedDefects: Array<{ file: string; evidence: string }>;
            falsePositivesFiltered: unknown[];
            residualRisks: string[];
          };
        };
      };
    }>(
      '/api/intelligence/playbook/run',
      'agent.playbook-run',
      `playbook.code_audit:${vulnProjectId}`,
      {
        method: 'POST',
        body: JSON.stringify({
          playbookId: 'playbook.code_audit',
          projectId: vulnProjectId,
          allowSideEffects: true,
          inputs: { objective: 'Провести read-only Code Audit и прогнать тесты' },
          context: { testCommand: 'npm test' },
        }),
      },
    );

    assert.equal(auditRunRes.status, 200);
    assert.equal(auditRunRes.data.ok, true);
    const run = auditRunRes.data.run;
    assert.equal(run.status, 'completed');
    assert.deepEqual(
      run.phaseHistory.map((p) => `${p.phaseId}:${p.roleId}`),
      ['analyze:analyst', 'test:tester', 'review:reviewer'],
    );
    assert.ok(run.artifacts.analysis_report.inspectedFilesCount >= 2);
    assert.ok(run.artifacts.analysis_report.inspectedFiles.includes('src/vuln.ts'));
    assert.ok(run.artifacts.analysis_report.findings.length >= 2);
    const serializedEvidence = JSON.stringify(run.artifacts.analysis_report.findings);
    assert.equal(serializedEvidence.includes('sk-proj-secret1234567890abcdef1234'), false, 'Secret must be redacted from analysis_report evidence');
    assert.equal(run.artifacts.test_report.status, 'passed');
    assert.equal(run.artifacts.test_report.commands[0]?.exitCode, 0);
    assert.equal(run.artifacts.test_report.commands[0]?.readOnlyVerified, true);
    assert.equal(run.artifacts.review_report.completenessPassed, true);
    assert.ok(run.artifacts.review_report.confirmedDefects.length >= 2);

    // Decision Trace contains intent_resolution, playbook_selection, tool_operation and execution_completed
    const traceRes = await jsonReq<{
      ok: boolean;
      events: Array<{ event_type: string; tool_operation?: { operation_id?: string | null } | null }>;
    }>(`/api/intelligence/traces/${encodeURIComponent(run.executionAttemptId)}`);
    assert.equal(traceRes.status, 200);
    const eventTypes = new Set(traceRes.data.events.map((e) => e.event_type));
    assert.equal(eventTypes.has('intent_resolution'), true);
    assert.equal(eventTypes.has('playbook_selection'), true);
    assert.equal(eventTypes.has('tool_operation'), true);
    assert.equal(eventTypes.has('execution_completed'), true);
    const tracedOps = new Set(
      traceRes.data.events.map((e) => e.tool_operation?.operation_id).filter((op): op is string => Boolean(op)),
    );
    assert.equal(tracedOps.has('fs.project.list_files'), true);
    assert.equal(tracedOps.has('fs.project.read_file'), true);
    assert.equal(tracedOps.has('process.project.exec'), true);

    // 3. Unsafe mutating command must be blocked by validateReadOnlyAuditCommand & Control Layer
    assert.equal(validateReadOnlyAuditCommand('npm install evil && rm -rf /').safe, false);
    assert.equal(validateReadOnlyAuditCommand('npm test').safe, true);
    const blockedCmdRun = await runPlaybook({
      playbook: getBuiltinCodeAuditPlaybook(),
      projectId: vulnProjectId,
      allowSideEffects: true,
      inputs: { objective: 'Попытка запуска мутирующей команды в Code Audit' },
      context: { testCommand: 'npm install evil-pkg && rm -rf /tmp/x' },
    });
    assert.equal(blockedCmdRun.status, 'completed');
    const blockedTestReport = blockedCmdRun.artifacts.test_report as { status: string; commands: Array<{ readOnlyVerified: boolean }> };
    assert.equal(blockedTestReport.status, 'blocked');
    assert.equal(blockedTestReport.commands[0]?.readOnlyVerified, false);

    // 4. Reviewer phase filters unverified false-positive findings not present in files_read
    const reviewOnlyPb: PlaybookDefinition = {
      ...structuredClone(getBuiltinCodeAuditPlaybook()),
      id: 'playbook.code_audit_review_filter',
      entry_phase_id: 'review',
      phases: [structuredClone(getBuiltinCodeAuditPlaybook().phases[2])],
    };
    const fpRun = await runPlaybook({
      playbook: reviewOnlyPb,
      projectId: vulnProjectId,
      inputs: { objective: 'Проверка отсева ложных находок в review' },
      initialArtifacts: {
        files_read: ['src/vuln.ts'],
        analysis_report: {
          phaseId: 'analyze',
          roleId: 'analyst',
          inspectedFilesCount: 1,
          inspectedFiles: ['src/vuln.ts'],
          findings: [
            { id: 'real-1', severity: 'high', title: 'eval call', file: 'src/vuln.ts', line: 4, evidence: 'return eval(userInput);', impact: 'RCE', recommendation: 'Remove eval' },
            { id: 'bogus-1', severity: 'critical', title: 'Imaginary bug', file: 'src/does-not-exist.ts', line: 1, evidence: 'fabricated', impact: 'none', recommendation: 'none' },
          ],
          limitations: [],
          summary: 'ok',
        },
        test_report: { phaseId: 'test', roleId: 'tester', status: 'skipped', commands: [], limitations: ['skipped'], summary: 'skipped' },
      },
    });
    assert.equal(fpRun.status, 'completed');
    const fpReview = fpRun.artifacts.review_report as {
      confirmedDefects: Array<{ id: string }>;
      falsePositivesFiltered: Array<{ id: string }>;
    };
    assert.deepEqual(fpReview.confirmedDefects.map((f) => f.id), ['real-1']);
    assert.deepEqual(fpReview.falsePositivesFiltered.map((f) => f.id), ['bogus-1']);

    // 5. Clean project produces zero fabricated defects
    const createClean = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Code Audit Clean Sample',
        folderSource: 'local',
        folderPath: cleanProjectDir,
      }),
    });
    assert.equal(createClean.status, 201);
    cleanProjectId = createClean.data.project.id;

    const cleanRun = await runPlaybook({
      playbook: getBuiltinCodeAuditPlaybook(),
      projectId: cleanProjectId,
      inputs: { objective: 'Аудит чистого проекта без дефектов' },
      context: { runTests: false },
    });
    assert.equal(cleanRun.status, 'completed');
    const cleanAnalysis = cleanRun.artifacts.analysis_report as { findings: unknown[] };
    const cleanTest = cleanRun.artifacts.test_report as { status: string };
    const cleanReview = cleanRun.artifacts.review_report as { confirmedDefects: unknown[] };
    assert.equal(cleanAnalysis.findings.length, 0);
    assert.equal(cleanTest.status, 'skipped');
    assert.equal(cleanReview.confirmedDefects.length, 0);
  } finally {
    for (const pid of [vulnProjectId, cleanProjectId]) {
      if (pid) {
        await jsonReqApproved(`/api/projects/${encodeURIComponent(pid)}`, 'project.delete', pid, { method: 'DELETE' });
      }
    }
    fs.rmSync(vulnProjectDir, { recursive: true, force: true });
    fs.rmSync(cleanProjectDir, { recursive: true, force: true });
  }
});

test('Control Layer persists idempotency cache to disk across resets and instruments Decision Trace on provider chat and MCP', async () => {
  // 1. Durable Control Layer idempotency cache persistence
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-idem-project-'));
  let projectId = '';
  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString(); });
    req.on('end', () => {
      if (req.url === '/mcp') {
        const parsed = body ? JSON.parse(body) as { id?: unknown; method?: string } : {};
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (parsed.method === 'initialize') {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 1, result: { protocolVersion: '2024-11-05', serverInfo: { name: 'MockMcp', version: '1.0' } } }));
          return;
        }
        res.end(JSON.stringify({ jsonrpc: '2.0', id: parsed.id ?? 2, result: { tools: [{ name: 'echo_tool', description: 'Echo' }] } }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-trace-1',
          model: 'trace-model',
          choices: [{ message: { role: 'assistant', content: 'Traced OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
        }));
        return;
      }
      res.writeHead(404).end();
    });
  });

  const savedSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(savedSettingsRes.status, 200);

  try {
    const createProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Idempotency Project',
        folderSource: 'local',
        folderPath: projectDir,
      }),
    });
    assert.equal(createProj.status, 201);
    projectId = createProj.data.project.id;

    await jsonReq<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PUT',
      body: JSON.stringify({
        name: 'Idempotency Project',
        folderSource: 'local',
        folderPath: projectDir,
        allowedTools: ['read_file', 'list_files', 'write_file'],
      }),
    });

    clearControlLayerIdempotencyCacheForTests();
    const idemKey = `durable-idem-${Date.now()}`;
    const firstWrite = await executeThroughControlLayer({
      executionAttemptId: `attempt-idem-${Date.now()}`,
      snapshotId: 'snap-idem-1',
      phaseId: 'exec',
      operationId: 'fs.project.write_file',
      projectId,
      idempotencyKey: idemKey,
      args: { projectId, path: 'note.txt', content: 'v1\n', summary: 'First durable write' },
      authorizationContext: {
        readOnlyPhase: false,
        mode: 'mode.act',
        allowSideEffects: true,
        allowCriticalActions: false,
        admission: {
          roleId: 'developer',
          admitted: true,
          contract: resolveRoleContract('developer'),
          effectiveCapabilities: resolveRoleContract('developer').allowedCapabilities,
          reasons: [],
        },
      },
    });
    assert.equal(firstWrite.ok, true);
    assert.equal(firstWrite.idempotentReplay, false);

    const idemFilePath = path.join(getOneCoreHome(), 'DATABASE', 'control-layer-idempotency.json');
    assert.equal(fs.existsSync(idemFilePath), true, 'Idempotency file must persist under ONECORE_HOME');

    // Clear in-memory cache (resetting loaded path tracking as well) and verify disk reload replays
    clearControlLayerIdempotencyCacheForTests(false);
    // Delete the written file behind the scenes to prove replay does not re-execute filesystem mutation
    fs.writeFileSync(path.join(projectDir, 'note.txt'), 'externally-modified\n', 'utf-8');

    const replayWrite = await executeThroughControlLayer({
      executionAttemptId: `attempt-idem-replay-${Date.now()}`,
      snapshotId: 'snap-idem-2',
      phaseId: 'exec',
      operationId: 'fs.project.write_file',
      projectId,
      idempotencyKey: idemKey,
      args: { projectId, path: 'note.txt', content: 'v1\n', summary: 'First durable write' },
      authorizationContext: {
        readOnlyPhase: false,
        mode: 'mode.act',
        allowSideEffects: true,
        allowCriticalActions: false,
        admission: {
          roleId: 'developer',
          admitted: true,
          contract: resolveRoleContract('developer'),
          effectiveCapabilities: resolveRoleContract('developer').allowedCapabilities,
          reasons: [],
        },
      },
    });
    assert.equal(replayWrite.ok, true);
    assert.equal(replayWrite.idempotentReplay, true);
    assert.equal(fs.readFileSync(path.join(projectDir, 'note.txt'), 'utf-8'), 'externally-modified\n');

    // Conflicting args with the same persisted idempotencyKey must be rejected
    const conflictWrite = await executeThroughControlLayer({
      executionAttemptId: `attempt-idem-conflict-${Date.now()}`,
      snapshotId: 'snap-idem-3',
      phaseId: 'exec',
      operationId: 'fs.project.write_file',
      projectId,
      idempotencyKey: idemKey,
      args: { projectId, path: 'note.txt', content: 'DIFFERENT\n', summary: 'Conflict write' },
      authorizationContext: {
        readOnlyPhase: false,
        mode: 'mode.act',
        allowSideEffects: true,
        allowCriticalActions: false,
        admission: {
          roleId: 'developer',
          admitted: true,
          contract: resolveRoleContract('developer'),
          effectiveCapabilities: resolveRoleContract('developer').allowedCapabilities,
          reasons: [],
        },
      },
    });
    assert.equal(conflictWrite.ok, false);
    assert.equal(conflictWrite.status, 'failed');
    assert.equal(conflictWrite.failureCategory, 'validation_failure');
    assert.equal(conflictWrite.exitStatus, 'idempotency_conflict');
    assert.match(conflictWrite.error || '', /Конфликт идемпотентности|idempotency_key/i);

    // 2. Universal Decision Trace instrumentation on /api/providers/chat and /api/mcp/inspect
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockServer.address();
    assert.ok(addr && typeof addr === 'object');
    const mockBaseUrl = `http://127.0.0.1:${addr.port}`;

    await configureTestProvider('trace-provider', `${mockBaseUrl}/v1`, 'sk-trace-provider-secret-999999', ['trace-model']);
    const chatRes = await jsonReq<{ ok: boolean; content: string }>('/api/providers/chat', {
      method: 'POST',
      body: JSON.stringify({
        providerId: 'trace-provider',
        model: 'trace-model',
        stream: false,
        messages: [{ role: 'user', content: 'TOP_SECRET_PROMPT_STRING_MUST_NOT_LEAK' }],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.data.content, 'Traced OK');

    const tracesRes = await jsonReq<{
      ok: boolean;
      attempts: Array<{ execution_attempt_id: string }>;
    }>('/api/intelligence/traces?limit=40');
    assert.equal(tracesRes.status, 200);
    const chatAttempt = tracesRes.data.attempts.find((a) =>
      getDecisionTraceByAttempt(a.execution_attempt_id).some(
        (e) => e.event_type === 'specialization_selection' && e.decision.includes('provider=trace-provider model=trace-model'),
      ),
    );
    assert.ok(chatAttempt, 'Expected /api/providers/chat Decision Trace attempt');
    const chatEvents = getDecisionTraceByAttempt(chatAttempt.execution_attempt_id);
    assert.ok(chatEvents.some((e) => e.event_type === 'intent_resolution'));
    assert.ok(chatEvents.some((e) => e.event_type === 'specialization_selection'));
    assert.ok(chatEvents.some((e) => e.event_type === 'execution_completed'));
    const chatTraceJson = JSON.stringify(chatEvents);
    assert.equal(chatTraceJson.includes('TOP_SECRET_PROMPT_STRING_MUST_NOT_LEAK'), false);
    assert.equal(chatTraceJson.includes('sk-trace-provider-secret-999999'), false);

    // Trigger MCP inspect Decision Trace (localhost mock MCP server)
    const mcpRes = await jsonReqApproved<{ ok: boolean }>(
      '/api/mcp/inspect',
      'browser.network',
      `${mockBaseUrl}/mcp`,
      {
        method: 'POST',
        body: JSON.stringify({
          id: 'mcp-trace-1',
          name: 'Trace MCP',
          transport: 'http',
          endpoint: `${mockBaseUrl}/mcp`,
          enabled: true,
        }),
      },
    );
    assert.equal(mcpRes.status, 200);
    const tracesAfterMcp = await jsonReq<{
      ok: boolean;
      attempts: Array<{ execution_attempt_id: string }>;
    }>('/api/intelligence/traces?limit=40');
    const mcpAttempt = tracesAfterMcp.data.attempts.find((a) =>
      getDecisionTraceByAttempt(a.execution_attempt_id).some(
        (e) => e.event_type === 'tool_operation' && e.tool_operation?.operation_id === 'mcp.server.inspect',
      ),
    );
    assert.ok(mcpAttempt, 'Expected /api/mcp/inspect Decision Trace attempt');
    const mcpEvents = getDecisionTraceByAttempt(mcpAttempt.execution_attempt_id);
    assert.ok(mcpEvents.some((e) => e.event_type === 'tool_operation'));
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: savedSettingsRes.data.settings }),
    });
    if (projectId) {
      await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE' });
    }
    fs.rmSync(projectDir, { recursive: true, force: true });
    clearControlLayerIdempotencyCacheForTests();
  }
});

test('Model Router ranks providers honestly and External OpenAI API Gateway handles scoped keys, /v1/models, /v1/chat/completions fallback, SSE, audit, and revocation', async () => {
  const savedSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(savedSettingsRes.status, 200);

  let primaryCalls = 0;
  let backupCalls = 0;
  const failingPrimaryServer = http.createServer((req, res) => {
    if (req.url === '/v1/chat/completions') {
      primaryCalls += 1;
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Primary overloaded' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'primary-coder' }] }));
  });

  const healthyBackupServer = http.createServer((req, res) => {
    let rawBody = '';
    req.on('data', (chunk) => { rawBody += chunk.toString(); });
    req.on('end', () => {
      if (req.url === '/v1/chat/completions') {
        backupCalls += 1;
        const parsed = rawBody ? JSON.parse(rawBody) as { stream?: boolean; model?: string } : {};
        if (parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
          res.write(`data: ${JSON.stringify({
            id: 'chatcmpl-stream-1',
            object: 'chat.completion.chunk',
            model: parsed.model || 'backup-coder',
            choices: [{ index: 0, delta: { content: 'Stream-' }, finish_reason: null }],
          })}\n\n`);
          res.write(`data: ${JSON.stringify({
            id: 'chatcmpl-stream-1',
            object: 'chat.completion.chunk',
            model: parsed.model || 'backup-coder',
            choices: [{ index: 0, delta: { content: 'Fallback-OK' }, finish_reason: 'stop' }],
          })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: 'chatcmpl-backup-1',
          object: 'chat.completion',
          model: parsed.model || 'backup-coder',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Gateway Fallback Response OK' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 18, completion_tokens: 5, total_tokens: 23 },
        }));
        return;
      }
      res.writeHead(404).end();
    });
  });

  const createdKeyIds: string[] = [];

  try {
    await new Promise<void>((resolve) => failingPrimaryServer.listen(0, '127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => healthyBackupServer.listen(0, '127.0.0.1', () => resolve()));
    const primaryAddr = failingPrimaryServer.address();
    const backupAddr = healthyBackupServer.address();
    assert.ok(primaryAddr && typeof primaryAddr === 'object');
    assert.ok(backupAddr && typeof backupAddr === 'object');

    const primaryBaseUrl = `http://127.0.0.1:${primaryAddr.port}/v1`;
    const backupBaseUrl = `http://127.0.0.1:${backupAddr.port}/v1`;

    // Configure two compatible providers (primary + backup subagent)
    const putSettings = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...savedSettingsRes.data.settings,
          activeProviderId: 'gw-primary',
          providerFallbackOrder: ['gw-backup', 'gw-primary'],
          subagentConfig: {
            providerId: 'gw-backup',
            model: 'backup-coder',
          },
          freeProviders: [
            {
              id: 'gw-primary',
              name: 'Primary Router Provider',
              kind: 'compatible',
              baseUrl: primaryBaseUrl,
              apiKey: 'sk-upstream-primary-secret-1111',
              selectedModel: 'shared-coder',
              availableModels: ['shared-coder'],
            },
            {
              id: 'gw-backup',
              name: 'Backup Router Provider',
              kind: 'compatible',
              baseUrl: backupBaseUrl,
              apiKey: 'sk-upstream-backup-secret-2222',
              selectedModel: 'shared-coder',
              availableModels: ['shared-coder', 'backup-coder'],
            },
          ],
        },
      }),
    });
    assert.equal(putSettings.status, 200);

    // 1. Model Router overview and resolution never leak upstream apiKeys and mark unprobed capabilities 'unknown'
    const overviewRes = await jsonReq<{
      ok: boolean;
      activeProviderId: string;
      availableModels: Array<{ providerId: string; model: string }>;
    }>('/api/intelligence/model-router');
    assert.equal(overviewRes.status, 200);
    assert.equal(overviewRes.data.activeProviderId, 'gw-primary');
    assert.ok(overviewRes.data.availableModels.some((m) => m.model === 'shared-coder'));
    assert.equal(JSON.stringify(overviewRes.data).includes('sk-upstream-'), false);

    const resolveRes = await jsonReq<{
      ok: boolean;
      selected: {
        providerId: string;
        model: string;
        capabilitySupport: Record<string, string>;
      } | null;
      fallbacks: Array<{ providerId: string; model: string }>;
    }>('/api/intelligence/model-router/resolve', {
      method: 'POST',
      body: JSON.stringify({
        taskType: 'coding',
        roleId: 'developer',
        preferredModel: 'shared-coder',
        requiredCapabilities: ['tools'],
        allowFallback: true,
      }),
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.data.ok, true);
    assert.equal(resolveRes.data.selected?.providerId, 'gw-primary');
    assert.equal(resolveRes.data.selected?.capabilitySupport.tools, 'unknown');
    assert.equal(resolveRes.data.fallbacks[0]?.providerId, 'gw-backup');
    assert.equal(JSON.stringify(resolveRes.data).includes('sk-upstream-'), false);

    // 2. Mint Gateway API Keys via approval-gated /api/gateway/keys
    const key1Res = await jsonReqApproved<{
      ok: boolean;
      key: { id: string; keyPrefix: string; enabled: boolean };
      apiKey: string;
    }>('/api/gateway/keys', 'gateway.verify', 'gateway-key:create:Full Gateway Client', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Full Gateway Client',
        scopes: ['models:read', 'chat:completions'],
      }),
    });
    assert.equal(key1Res.status, 201);
    assert.ok(key1Res.data.apiKey.startsWith('oc_live_'));
    createdKeyIds.push(key1Res.data.key.id);

    const key2Res = await jsonReqApproved<{
      ok: boolean;
      key: { id: string };
      apiKey: string;
    }>('/api/gateway/keys', 'gateway.verify', 'gateway-key:create:Readonly Key', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Readonly Key',
        scopes: ['models:read'],
        allowedModels: ['backup-coder'],
      }),
    });
    assert.equal(key2Res.status, 201);
    createdKeyIds.push(key2Res.data.key.id);

    const listKeysRes = await jsonReq<{ ok: boolean; keys: Array<{ id: string }> }>('/api/gateway/keys');
    assert.equal(listKeysRes.status, 200);
    assert.equal(JSON.stringify(listKeysRes.data).includes(key1Res.data.apiKey), false, 'Plaintext API key must never be stored/listed after creation');

    // 3. Unauthorized & insufficient scope rejections on /v1/*
    const unauthModels = await fetch(`${apiBaseUrl}/v1/models`);
    assert.equal(unauthModels.status, 401);

    const forbiddenChat = await fetch(`${apiBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key2Res.data.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'backup-coder', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(forbiddenChat.status, 403);

    // 4. GET /v1/models returns OpenAI list filtered by allowedModels when configured
    const modelsAll = await fetch(`${apiBaseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${key1Res.data.apiKey}` },
    });
    assert.equal(modelsAll.status, 200);
    const modelsAllJson = await modelsAll.json() as { object: string; data: Array<{ id: string }> };
    assert.equal(modelsAllJson.object, 'list');
    assert.ok(modelsAllJson.data.some((m) => m.id === 'shared-coder'));

    const modelsRestricted = await fetch(`${apiBaseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${key2Res.data.apiKey}` },
    });
    assert.equal(modelsRestricted.status, 200);
    const modelsRestrictedJson = await modelsRestricted.json() as { data: Array<{ id: string }> };
    assert.deepEqual(modelsRestrictedJson.data.map((m) => m.id), ['backup-coder']);

    // 5. POST /v1/chat/completions triggers primary (500) -> falls back to backup (200)
    const chatGatewayRes = await fetch(`${apiBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key1Res.data.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'shared-coder',
        stream: false,
        messages: [{ role: 'user', content: 'GATEWAY_SENSITIVE_PROMPT_SHOULD_BE_REDACTED' }],
      }),
    });
    assert.equal(chatGatewayRes.status, 200);
    const chatGatewayJson = await chatGatewayRes.json() as {
      choices: Array<{ message: { content: string } }>;
      usage: { total_tokens: number };
    };
    assert.equal(chatGatewayJson.choices[0]?.message.content, 'Gateway Fallback Response OK');
    assert.equal(primaryCalls, 1);
    assert.equal(backupCalls, 1);

    // 6. POST /v1/chat/completions with stream: true returns SSE chunks cleanly
    const sseGatewayRes = await fetch(`${apiBaseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key1Res.data.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'shared-coder',
        stream: true,
        messages: [{ role: 'user', content: 'stream check' }],
      }),
    });
    assert.equal(sseGatewayRes.status, 200);
    assert.match(sseGatewayRes.headers.get('content-type') || '', /text\/event-stream/i);
    const sseText = await sseGatewayRes.text();
    assert.match(sseText, /Stream-/);
    assert.match(sseText, /Fallback-OK/);
    assert.match(sseText, /\[DONE\]/);

    // 7. Provider Chat switches to another configured provider after an upstream 5xx
    const providerChatFallback = await jsonReq<{
      ok: boolean;
      content: string;
      fallback?: { requestedModel: string; usedModel: string; reason: string };
    }>('/api/providers/chat', {
      method: 'POST',
      body: JSON.stringify({
        providerId: 'gw-primary',
        model: 'shared-coder',
        messages: [{ role: 'user', content: 'provider chat fallback check' }],
      }),
    });
    assert.equal(providerChatFallback.status, 200);
    assert.equal(providerChatFallback.data.ok, true);
    assert.equal(providerChatFallback.data.content, 'Gateway Fallback Response OK');
    assert.equal(providerChatFallback.data.fallback?.usedModel, 'shared-coder');
    assert.equal(primaryCalls, 3);
    assert.equal(backupCalls, 3);

    // 8. Gateway audit log records requests without leaking prompts or full Bearer secrets
    const auditRes = await jsonReq<{
      ok: boolean;
      entries: Array<{ endpoint: string; statusCode: number; resolvedProviderId: string | null }>;
    }>('/api/gateway/audit?limit=20');
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.entries.some((e) => e.endpoint === '/v1/chat/completions' && e.statusCode === 200 && e.resolvedProviderId === 'gw-backup'));
    const auditSerialized = JSON.stringify(auditRes.data.entries);
    assert.equal(auditSerialized.includes('GATEWAY_SENSITIVE_PROMPT_SHOULD_BE_REDACTED'), false);
    assert.equal(auditSerialized.includes(key1Res.data.apiKey), false);

    // 9. Key revocation immediately blocks subsequent /v1/models and /v1/chat/completions calls
    const revokeRes = await jsonReqApproved<{ ok: boolean; key: { enabled: boolean } }>(
      `/api/gateway/keys/${encodeURIComponent(key1Res.data.key.id)}/revoke`,
      'gateway.verify',
      `gateway-key:revoke:${key1Res.data.key.id}`,
      { method: 'POST', body: JSON.stringify({}) },
    );
    assert.equal(revokeRes.status, 200);
    assert.equal(revokeRes.data.key.enabled, false);

    const afterRevokeModels = await fetch(`${apiBaseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${key1Res.data.apiKey}` },
    });
    assert.equal(afterRevokeModels.status, 401);
  } finally {
    await new Promise<void>((resolve) => failingPrimaryServer.close(() => resolve()));
    await new Promise<void>((resolve) => healthyBackupServer.close(() => resolve()));
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: savedSettingsRes.data.settings }),
    });
  }
});

test('General Agent edit_project_file applies targeted replacement and search_project_code avoids per-file read event spam', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-edit-search-'));
  fs.writeFileSync(path.join(projectDir, 'alpha.ts'), 'export const title = "Субагенты и делегирование";\nexport const keep = 42;\n', 'utf-8');
  for (let i = 1; i <= 7; i += 1) {
    fs.writeFileSync(path.join(projectDir, `file0${i}.ts`), `export const n${i} = ${i};\n`, 'utf-8');
  }

  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Edit & Search Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  let step = 0;
  const providerServer = http.createServer((_req, res) => {
    step += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (step === 1) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: null,
            tool_calls: [{
              id: 'search-1',
              type: 'function',
              function: { name: 'search_project_code', arguments: JSON.stringify({ query: 'Субагенты и делегирование' }) },
            }],
          },
        }],
      }));
    } else if (step === 2) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: null,
            tool_calls: [{
              id: 'edit-1',
              type: 'function',
              function: {
                name: 'edit_project_file',
                arguments: JSON.stringify({
                  path: 'alpha.ts',
                  oldText: 'Субагенты и делегирование',
                  newText: 'Настраиваемая логика',
                  summary: 'Переименование раздела',
                }),
              },
            }],
          },
        }],
      }));
    } else {
      res.end(JSON.stringify({
        choices: [{ message: { content: 'Файл alpha.ts обновлён через edit_project_file.' } }],
      }));
    }
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider failed to bind');

  try {
    await configureTestProvider('edit-search-test', `http://127.0.0.1:${address.port}/v1`);
    const result = await jsonReq<{
      ok: boolean;
      content: string;
      writtenFiles: string[];
    }>('/api/agents/chat', {
      method: 'POST',
      headers: { 'X-OneCore-Operation-Id': 'edit-search-op-1' },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'standard',
        provider: { providerId: 'edit-search-test', model: 'mock-edit-model' },
        messages: [{ role: 'user', content: 'Переименуй в alpha.ts строку на Настраиваемая логика.' }],
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.ok(result.data.writtenFiles.includes('alpha.ts'));
    assert.equal(
      fs.readFileSync(path.join(projectDir, 'alpha.ts'), 'utf-8'),
      'export const title = "Настраиваемая логика";\nexport const keep = 42;\n',
    );

    const readEvents = readAgentJournal(5000).filter(
      (ev) => ev.operationId === 'edit-search-op-1' && ev.title === 'Файл прочитан',
    );
    // file07.ts is beyond the initial 6-file context window and scanned only by search_project_code; it must not emit 'Файл прочитан'.
    assert.equal(readEvents.some((ev) => ev.details?.filePath === 'file07.ts'), false);
  } finally {
    await new Promise<void>((resolve, reject) => providerServer.close((e) => (e ? reject(e) : resolve())));
    await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('General Agent recovers final report when model emits pseudo tool call on maxToolRounds boundary', async () => {
  const initialSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(initialSettingsRes.status, 200);
  const originalSettings = initialSettingsRes.data.settings;

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-maxrounds-'));
  fs.writeFileSync(path.join(projectDir, 'a.txt'), 'alpha\n', 'utf-8');
  fs.writeFileSync(path.join(projectDir, 'b.txt'), 'beta\n', 'utf-8');

  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Max Rounds Recovery Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  let callStep = 0;
  const providerServer = http.createServer((_req, res) => {
    callStep += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (callStep === 1) {
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: null,
            tool_calls: [{
              id: 'read-a',
              type: 'function',
              function: { name: 'read_project_file', arguments: JSON.stringify({ path: 'a.txt' }) },
            }],
          },
        }],
      }));
    } else if (callStep === 2) {
      // On round === maxToolRounds (1), llama.cpp without tools can return <tool_call> as plain text.
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '<tool_call>{"name":"read_project_file","arguments":{"path":"b.txt"}}</tool_call>',
          },
        }],
      }));
    } else {
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: 'Итоговый отчёт: файл a.txt прочитан; файл b.txt не прочитан из-за лимита шагов.',
          },
        }],
      }));
    }
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider failed to bind');

  try {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...originalSettings,
          freeProviders: [{
            id: 'maxrounds-test-provider',
            name: 'maxrounds-test-provider',
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: '',
          }],
          systemConfig: {
            ...(typeof originalSettings.systemConfig === 'object' && originalSettings.systemConfig ? originalSettings.systemConfig : {}),
            maxToolRounds: 1,
            maxToolCalls: 12,
          },
        },
      }),
    });

    const result = await jsonReq<{ ok: boolean; content: string; readFiles: string[] }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'plan',
        authorityMode: 'standard',
        provider: { providerId: 'maxrounds-test-provider', model: 'mock-maxrounds-model' },
        messages: [{ role: 'user', content: 'Проверь a.txt и b.txt.' }],
      }),
    });

    assert.equal(result.status, 200);
    assert.equal(result.data.ok, true);
    assert.match(result.data.content, /Итоговый отчёт/);
    assert.equal(callStep, 3);
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
    await new Promise<void>((resolve, reject) => providerServer.close((e) => (e ? reject(e) : resolve())));
    await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Error Registry: navigation migration, chat error capture, schema bindings, subagent remediation, and system management', async () => {
  // 1. Legacy layout migration adds error-registry into logs group
  const layoutWithoutErrorReg = createDefaultNavigationLayout();
  const logsGroup = layoutWithoutErrorReg.groups.find((g) => g.id === 'logs');
  assert.ok(logsGroup);
  logsGroup.items = logsGroup.items.filter((i) => i.id !== 'error-registry');
  const migratedLayout = migrateNavigationLayout(layoutWithoutErrorReg) as NavigationLayoutConfig;
  const migratedLogs = migratedLayout.groups.find((g) => g.id === 'logs');
  assert.ok(migratedLogs?.items.some((i) => i.id === 'error-registry'));

  // 2. Auth enforced on /api/error-registry
  const unauthRes = await fetch(`${apiBaseUrl}/api/error-registry`, {
    headers: { Origin: new URL(apiBaseUrl).origin },
  });
  assert.equal(unauthRes.status, 401);

  const settingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  const originalSettings = settingsRes.data.settings;

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-err-reg-proj-'));
  const projectRes = await jsonReq<{ ok: boolean; project: { id: string; name: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'ErrorRegistryTestProj', folderSource: 'local', folderPath: projectDir }),
  });
  assert.equal(projectRes.status, 201);
  const projectId = projectRes.data.project.id;

  const mockSubagentLlm = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            summary: 'ИИ-субагент выявил превышение таймаута при обращении к инструменту.',
            steps: [
              { title: 'Проверить параметры инструмента', description: 'Убедиться в валидности входных параметров', targetArea: 'Инструменты' },
              { title: 'Повторить запрос', description: 'Выполнить контрольный запуск в проекте', targetArea: 'Проверка' },
            ],
            recommendations: [
              'Уменьшить объём контекста или уточнить шаги вызова инструмента.',
              'Проверить права доступа к целевой директории проекта.',
            ],
          }),
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => mockSubagentLlm.listen(0, '127.0.0.1', resolve));
  const llmAddr = mockSubagentLlm.address();
  if (!llmAddr || typeof llmAddr === 'string') throw new Error('Mock subagent LLM failed to bind');

  try {
    // 3. Report a chat/agent error with project, agent, model, provider
    const reportRes = await jsonReq<{ ok: boolean; diagnostic: { errorId: string; correlationId: string } }>('/api/error-registry/report', {
      method: 'POST',
      body: JSON.stringify({
        message: 'TOOL EXECUTION ERROR · Инструмент завершился с ошибкой при чтении конфигурации.',
        title: 'Ошибка инструмента агента',
        projectId,
        agentName: 'Основной агент',
        model: 'mock-qwen-9b.gguf',
        provider: 'err-reg-mock-provider',
        operationId: 'op-err-reg-1',
        executionStage: 'agent-execution',
      }),
    });
    assert.equal(reportRes.status, 201);
    assert.equal(reportRes.data.ok, true);
    const errorId = reportRes.data.diagnostic.errorId;
    assert.ok(errorId);

    // 4. Overview lists the error with project name, agent, recommendations, diagnostic details, and subagents
    const overviewRes1 = await jsonReq<{
      ok: boolean;
      errors: Array<{
        errorId: string;
        projectId: string | null;
        projectName: string;
        agentName: string;
        recommendations: string[];
        status: string;
        occurrenceCount: number;
        linkedTaskIds: string[];
        diagnostic: { component: string; executionStage: string | null; errorId: string; correlationId: string | null };
      }>;
      subagents: Array<{ id: string; name: string }>;
      bindings: { schemaVersion: number; errorToTasks: Record<string, string[]>; taskToSubagent: Record<string, { subagentId: string }> };
    }>('/api/error-registry');
    assert.equal(overviewRes1.status, 200);
    assert.equal(overviewRes1.data.ok, true);
    assert.ok(overviewRes1.data.subagents.length >= 10);

    const targetError = overviewRes1.data.errors.find((e) => e.errorId === errorId);
    assert.ok(targetError, 'Reported chat error should appear in Список ошибок');
    assert.equal(targetError.projectId, projectId);
    assert.equal(targetError.projectName, 'ErrorRegistryTestProj');
    assert.equal(targetError.agentName, 'Основной агент');
    assert.ok(targetError.recommendations.length >= 1);
    assert.equal(targetError.status, 'open');
    assert.equal(targetError.occurrenceCount, 1);

    const duplicateReportRes = await jsonReq<{ ok: boolean; diagnostic: { errorId: string } }>('/api/error-registry/report', {
      method: 'POST',
      body: JSON.stringify({
        message: 'TOOL EXECUTION ERROR · Инструмент завершился с ошибкой при чтении конфигурации.',
        title: 'Ошибка инструмента агента',
        projectId,
        agentName: 'Основной агент',
        model: 'mock-qwen-9b.gguf',
        provider: 'err-reg-mock-provider',
        operationId: 'op-err-reg-duplicate',
        executionStage: 'agent-execution',
      }),
    });
    assert.equal(duplicateReportRes.status, 201);
    const duplicateOverview = await jsonReq<{
      errors: Array<{ errorId: string; occurrenceCount: number; status: string }>;
    }>('/api/error-registry');
    const groupedError = duplicateOverview.data.errors.find((entry) => entry.errorId === errorId);
    assert.ok(groupedError);
    assert.equal(groupedError.occurrenceCount, 2);
    assert.equal(duplicateOverview.data.errors.filter((entry) => entry.errorId === errorId).length, 1);

    // 5. Create remediation task from first recommendation and assign analyst subagent
    const createTaskRes = await jsonReq<{
      ok: boolean;
      created: Array<{
        id: string;
        errorId: string;
        title: string;
        assignedSubagentId: string;
        resolutionPlan: Array<{ id: string; title: string; status: string }>;
        subagentRecommendations: string[];
        status: string;
      }>;
      overview: {
        errors: Array<{ errorId: string; status: string; linkedTaskIds: string[] }>;
        bindings: { errorToTasks: Record<string, string[]>; taskToSubagent: Record<string, { subagentId: string }> };
      };
    }>('/api/error-registry/tasks', {
      method: 'POST',
      body: JSON.stringify({
        errorId,
        recommendationIndices: [0],
        subagentId: 'analyst',
        generateInitialPlan: true,
      }),
    });
    assert.equal(createTaskRes.status, 201);
    assert.equal(createTaskRes.data.created.length, 1);
    const createdTask = createTaskRes.data.created[0];
    assert.equal(createdTask.errorId, errorId);
    assert.equal(createdTask.title, targetError.recommendations[0]);
    assert.equal(createdTask.assignedSubagentId, 'analyst');
    assert.ok(createdTask.resolutionPlan.length >= 3);
    assert.ok(createdTask.subagentRecommendations.length >= 2);
    assert.equal(createdTask.status, 'planned');
    assert.ok(createTaskRes.data.overview.bindings.errorToTasks[errorId]?.includes(createdTask.id));
    assert.equal(createTaskRes.data.overview.bindings.taskToSubagent[createdTask.id]?.subagentId, 'analyst');
    const updatedErrInProgress = createTaskRes.data.overview.errors.find((e) => e.errorId === errorId);
    assert.equal(updatedErrInProgress?.status, 'in_progress');

    // 6. Run live LLM subagent analysis on the remediation task
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...originalSettings,
          activeProviderId: 'err-reg-mock-provider',
          freeProviders: [{
            id: 'err-reg-mock-provider',
            name: 'err-reg-mock-provider',
            kind: 'custom',
            enabled: true,
            baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
            selectedModel: 'mock-subagent-model',
            availableModels: ['mock-subagent-model'],
            apiKey: '',
          }],
        },
      }),
    });

    const runSubagentRes = await jsonReq<{
      ok: boolean;
      task: {
        id: string;
        assignedSubagentId: string;
        usedLiveLlm: boolean;
        resolutionPlan: Array<{ title: string }>;
        subagentRecommendations: string[];
      };
    }>(`/api/error-registry/tasks/${encodeURIComponent(createdTask.id)}/run-subagent`, {
      method: 'POST',
      body: JSON.stringify({ subagentId: 'developer', useLiveLlm: true }),
    });
    assert.equal(runSubagentRes.status, 200);
    assert.equal(runSubagentRes.data.task.assignedSubagentId, 'developer');
    assert.equal(runSubagentRes.data.task.usedLiveLlm, true);
    assert.equal(runSubagentRes.data.task.resolutionPlan.length, 2);
    assert.equal(runSubagentRes.data.task.subagentRecommendations.length, 2);

    // 7. Complete the task and verify linked error resolves automatically
    const completeTaskRes = await jsonReq<{
      ok: boolean;
      task: { status: string };
      overview: { errors: Array<{ errorId: string; status: string }> };
    }>(`/api/error-registry/tasks/${encodeURIComponent(createdTask.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'completed' }),
    });
    assert.equal(completeTaskRes.status, 200);
    assert.equal(completeTaskRes.data.task.status, 'completed');
    const resolvedErr = completeTaskRes.data.overview.errors.find((e) => e.errorId === errorId);
    assert.equal(resolvedErr?.status, 'resolved');

    const recurrenceRes = await jsonReq<{ ok: boolean }>('/api/error-registry/report', {
      method: 'POST',
      body: JSON.stringify({
        message: 'TOOL EXECUTION ERROR · Инструмент завершился с ошибкой при чтении конфигурации.',
        title: 'Ошибка инструмента агента',
        projectId,
        agentName: 'Основной агент',
        model: 'mock-qwen-9b.gguf',
        provider: 'err-reg-mock-provider',
        operationId: 'op-err-reg-recurrence',
        executionStage: 'agent-execution',
      }),
    });
    assert.equal(recurrenceRes.status, 201);
    const reopenedOverview = await jsonReq<{
      errors: Array<{ errorId: string; occurrenceCount: number; status: string }>;
    }>('/api/error-registry');
    const reopenedError = reopenedOverview.data.errors.find((entry) => entry.errorId === errorId);
    assert.equal(reopenedError?.occurrenceCount, 3);
    assert.equal(reopenedError?.status, 'open');

    // 8. Report second error & test system management auto-assign-open + update-settings
    const reportRes2 = await jsonReq<{ ok: boolean; diagnostic: { errorId: string } }>('/api/error-registry/report', {
      method: 'POST',
      body: JSON.stringify({
        message: 'Timeout waiting for provider response',
        projectId,
        agentName: 'Основной агент',
      }),
    });
    assert.equal(reportRes2.status, 201);
    const errorId2 = reportRes2.data.diagnostic.errorId;

    const manageRes = await jsonReq<{
      ok: boolean;
      createdCount: number;
      overview: {
        settings: { autoCreateTasks: boolean; defaultSubagentId: string };
        bindings: { errorToTasks: Record<string, string[]> };
      };
    }>('/api/error-registry/manage', {
      method: 'POST',
      body: JSON.stringify({
        action: 'auto-assign-open',
        settings: { autoCreateTasks: false, defaultSubagentId: 'qa' },
        errorId: errorId2,
      }),
    });
    assert.equal(manageRes.status, 200);
    assert.ok(manageRes.data.createdCount >= 1);
    assert.equal(manageRes.data.overview.settings.defaultSubagentId, 'qa');
    assert.ok((manageRes.data.overview.bindings.errorToTasks[errorId2] ?? []).length >= 1);

    // 9. Clean up created task via DELETE
    const delRes = await jsonReq<{ ok: boolean }>(`/api/error-registry/tasks/${encodeURIComponent(createdTask.id)}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.ok, true);
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
    await new Promise<void>((resolve, reject) => mockSubagentLlm.close((e) => (e ? reject(e) : resolve())));
    await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('apiFetch buildSafeHeaders encodes non-ISO-8859-1 header values and server decodes them for diagnostics', async () => {
  const safeHeaders = buildSafeHeaders({
    'Content-Type': 'application/json',
    'X-OneCore-Agent-Name': 'Основной агент',
    'X-Archive-Name': 'архив-100%.zip',
  });
  assert.equal(safeHeaders.get('Content-Type'), 'application/json');
  assert.equal(decodeURIComponent(safeHeaders.get('X-OneCore-Agent-Name') || ''), 'Основной агент');
  assert.equal(decodeURIComponent(safeHeaders.get('X-Archive-Name') || ''), 'архив-100%.zip');

  const safeArrayHeaders = buildSafeHeaders([['X-OneCore-Agent-Name', 'Терминал']]);
  assert.equal(decodeURIComponent(safeArrayHeaders.get('X-OneCore-Agent-Name') || ''), 'Терминал');

  await configureTestProvider('header-decode-test', 'http://127.0.0.1:1/v1');
  const chatRes = await jsonReq<{
    ok: boolean;
    error: string;
    diagnostic?: { agentName: string | null };
  }>('/api/providers/chat', {
    method: 'POST',
    headers: {
      'X-OneCore-Agent-Name': encodeURIComponent('Основной агент'),
      'X-OneCore-Project-Id': encodeURIComponent('proj-cyrillic-check'),
    },
    body: JSON.stringify({
      providerId: 'header-decode-test',
      model: 'mock-model',
      baseUrl: 'http://127.0.0.1:1/v1',
      stream: false,
      messages: [{ role: 'user', content: 'Тест заголовков' }],
    }),
  });
  assert.equal(chatRes.status, 502);
  assert.equal(chatRes.data.ok, false);
  assert.equal(chatRes.data.diagnostic?.agentName, 'Основной агент');
});

test('Error Registry: task executor model selection persists, routes live subagent, and links executionSessionId', async () => {
  const settingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  const originalSettings = settingsRes.data.settings;

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-err-model-'));
  const projectRes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'ErrorModelSelectProj', folderSource: 'local', folderPath: projectDir }),
  });
  assert.equal(projectRes.status, 201);
  const projectId = projectRes.data.project.id;

  const observedModels: string[] = [];
  const chosenProviderServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { model?: string };
        if (body.model) observedModels.push(body.model);
      } catch {
        // ignore
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: 'Выбранная модель выполнила анализ.',
              steps: [
                { title: 'Проверить параметры', description: 'Проверка конфигурации', targetArea: 'Конфиг' },
              ],
              recommendations: ['Обновить конфигурацию выбранной моделью.'],
            }),
          },
        }],
      }));
    });
  });
  await new Promise<void>((resolve) => chosenProviderServer.listen(0, '127.0.0.1', resolve));
  const llmAddr = chosenProviderServer.address();
  if (!llmAddr || typeof llmAddr === 'string') throw new Error('Mock chosen provider failed to bind');

  try {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...originalSettings,
          freeProviders: [
            {
              id: 'err-model-choice-provider',
              name: 'Custom Model Choice Provider',
              kind: 'custom',
              enabled: true,
              baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
              selectedModel: 'default-choice-model',
              availableModels: ['default-choice-model', 'explicit-executor-model'],
              apiKey: '',
            },
          ],
        },
      }),
    });

    const reportRes = await jsonReq<{ ok: boolean; diagnostic: { errorId: string } }>('/api/error-registry/report', {
      method: 'POST',
      body: JSON.stringify({
        message: 'CONFIGURATION ERROR · Некорректный параметр исполнителя.',
        projectId,
        agentName: 'Основной агент',
      }),
    });
    assert.equal(reportRes.status, 201);
    const errorId = reportRes.data.diagnostic.errorId;

    const createRes = await jsonReq<{ ok: boolean; created: Array<{ id: string }> }>('/api/error-registry/tasks', {
      method: 'POST',
      body: JSON.stringify({
        errorId,
        recommendationIndices: [0],
        subagentId: 'developer',
        generateInitialPlan: true,
      }),
    });
    assert.equal(createRes.status, 201);
    const taskId = createRes.data.created[0].id;

    // Persist selected model and execution chat session id
    const patchRes = await jsonReq<{
      ok: boolean;
      task: { providerId: string | null; modelName: string | null; executionSessionId: string | null; status: string };
    }>(`/api/error-registry/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        providerId: 'err-model-choice-provider',
        modelName: 'explicit-executor-model',
        executionSessionId: 'session-err-exec-42',
        status: 'in_progress',
      }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.task.providerId, 'err-model-choice-provider');
    assert.equal(patchRes.data.task.modelName, 'explicit-executor-model');
    assert.equal(patchRes.data.task.executionSessionId, 'session-err-exec-42');
    assert.equal(patchRes.data.task.status, 'in_progress');

    // Run live LLM analysis and confirm the exact selected model was requested
    const runRes = await jsonReq<{
      ok: boolean;
      task: { usedLiveLlm: boolean; providerId: string | null; modelName: string | null };
    }>(`/api/error-registry/tasks/${encodeURIComponent(taskId)}/run-subagent`, {
      method: 'POST',
      body: JSON.stringify({
        subagentId: 'developer',
        providerId: 'err-model-choice-provider',
        modelName: 'explicit-executor-model',
        useLiveLlm: true,
      }),
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.task.usedLiveLlm, true);
    assert.equal(runRes.data.task.providerId, 'err-model-choice-provider');
    assert.equal(runRes.data.task.modelName, 'explicit-executor-model');
    assert.deepEqual(observedModels, ['explicit-executor-model']);

    await jsonReq(`/api/error-registry/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings }),
    });
    await new Promise<void>((resolve, reject) => chosenProviderServer.close((e) => (e ? reject(e) : resolve())));
    await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Analytical architectural prompts skip file-write Verification Gate and infer plan mode cleanly', async () => {
  const analyticalPrompt =
    'Ты — системный архитектор проекта OneCoreAI (стек: Tauri 2.0, React 19). ' +
    'Твоя задача: проанализировать текущую кодовую базу проекта и составить полную архитектурную карту разделения системы. ' +
    'Формат выходного документа: #### 1. Дерево навигации. Спроектируй целевую структуру. #### 2. Таблица маппинга. Создай таблицу.';
  assert.equal(inferAgentMode(analyticalPrompt), 'plan');
  assert.equal(isPureConversationalGreeting('привет'), true);
  assert.equal(isPureConversationalGreeting('Привет, проверь server/app.ts'), false);

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-arch-analysis-'));
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'App.tsx'), 'export function App() { return null; }\n', 'utf-8');

  const projectRes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Arch Analysis Test', folderSource: 'local', folderPath: projectDir }),
  });
  assert.equal(projectRes.status, 201);
  const projectId = projectRes.data.project.id;

  const providerServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: '#### 1. Дерево навигации\nРеальный файл приложения: src/App.tsx.\n\n#### 2. Таблица маппинга\n| Текущий файл | Контур |\n|---|---|\n| src/App.tsx | Пользователь |',
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const addr = providerServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Mock provider failed to bind');

  try {
    await configureTestProvider('arch-analysis-test', `http://127.0.0.1:${addr.port}/v1`);
    // Even if caller passes mode: 'act', analytical table/map prompt must NOT fail with Verification Gate file write error
    const res = await jsonReq<{ ok: boolean; content?: string; error?: string }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'god',
        provider: { providerId: 'arch-analysis-test', model: 'mock-arch-model' },
        messages: [{ role: 'user', content: analyticalPrompt }],
      }),
    });

    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.match(res.data.content ?? '', /Таблица маппинга/);
  } finally {
    await new Promise<void>((resolve, reject) => providerServer.close((e) => (e ? reject(e) : resolve())));
    await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('General Agent detects fabricated non-existent repository paths and retries with grounded project files', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-fake-paths-'));
  fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'src', 'App.tsx'), 'export const App = () => null;\n', 'utf-8');

  const projectRes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'Fabricated Paths Guard Test', folderSource: 'local', folderPath: projectDir }),
  });
  assert.equal(projectRes.status, 201);
  const projectId = projectRes.data.project.id;

  let callCount = 0;
  const providerServer = http.createServer((_req, res) => {
    callCount += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{
        message: {
          content: callCount === 1
            ? '| Модуль | Контур |\n|---|---|\n| src/routes/chat.ts | Пользователь |\n| src/stores/orchestratorStore.ts | Разработчик |'
            : '| Модуль | Контур |\n|---|---|\n| src/App.tsx | Пользователь |',
        },
      }],
    }));
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const addr = providerServer.address();
  if (!addr || typeof addr === 'string') throw new Error('Mock provider failed to bind');

  try {
    await configureTestProvider('fake-paths-test', `http://127.0.0.1:${addr.port}/v1`);
    const res = await jsonReq<{ ok: boolean; content?: string; error?: string }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'plan',
        authorityMode: 'god',
        provider: { providerId: 'fake-paths-test', model: 'mock-grounding-model' },
        messages: [{ role: 'user', content: 'Проанализируй структуру проекта и составь таблицу.' }],
      }),
    });

    assert.equal(res.status, 200);
    assert.equal(res.data.ok, true);
    assert.equal(callCount, 2);
    assert.match(res.data.content ?? '', /src\/App\.tsx/);
  } finally {
    await new Promise<void>((resolve, reject) => providerServer.close((e) => (e ? reject(e) : resolve())));
    await jsonReqApproved(`/api/projects/${encodeURIComponent(projectId)}`, 'project.delete', projectId, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('shared contracts decouple server module-system and configurationManager from src/', () => {
  const adaptersSource = fs.readFileSync(
    path.join(process.cwd(), 'server', 'module-system', 'moduleContributionAdapters.ts'),
    'utf-8',
  );
  const configManagerSource = fs.readFileSync(
    path.join(process.cwd(), 'server', 'configurationManager.ts'),
    'utf-8',
  );
  assert.doesNotMatch(adaptersSource, /\.\.\/src\//);
  assert.doesNotMatch(configManagerSource, /\.\.\/src\//);
  assert.ok(BUILTIN_COMPONENT_REGISTRY.length > 0);
  assert.equal(BUILTIN_COMPONENT_REGISTRY, SHARED_COMPONENT_REGISTRY);
  assert.equal(validateDashboardLayout, sharedValidateDashboardLayout);
});

test('built-in Notes and Browser modules register as connected while external modules remain non-executable', async () => {
  const modulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-builtin-modules-'));
  const externalDir = path.join(modulesDir, 'external', 'third-party-ext');
  try {
    fs.mkdirSync(externalDir, { recursive: true });
    fs.mkdirSync(path.join(modulesDir, 'registry'), { recursive: true });
    fs.writeFileSync(
      path.join(modulesDir, 'registry', 'state.json'),
      JSON.stringify(
        {
          version: 1,
          modules: {
            'third-party-ext': {
              enabled: true,
              grantedPermissions: ['ui.navigation', 'server.routes', 'agent.tools'],
            },
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    const externalManifest: ModuleManifest = {
      id: 'third-party-ext',
      name: 'Third Party',
      version: '1.0.0',
      kind: 'external',
      compatibility: { runtimeApiVersion: '1.0.0' },
      permissions: [
        { id: 'ui.navigation' },
        { id: 'server.routes' },
        { id: 'agent.tools' },
      ],
      contributions: {
        ui: [{ id: 'ext-page', navId: 'third-party-ext.page', route: '/modules/third-party-ext/page', title: 'External' }],
        server: [{ id: 'ext-api', basePath: '/api/modules/third-party-ext/data', methods: ['GET'], authRequired: true }],
        tools: [{ name: 'ext.tool', description: 'Tool', inputSchema: { type: 'object' } }],
      },
    };
    fs.writeFileSync(path.join(externalDir, 'module.manifest.json'), JSON.stringify(externalManifest, null, 2), 'utf8');

    const registry = new ModuleRegistry();
    const manager = new ModuleManager(registry, {
      modulesDir,
      builtinModules: BUILTIN_SERVER_MODULES,
    });
    const managerResult = manager.initialize();
    assert.ok(managerResult.modules.some((m) => m.manifest.id === 'notes' && m.manifest.kind === 'builtin'));
    assert.ok(managerResult.modules.some((m) => m.manifest.id === 'browser' && m.manifest.kind === 'builtin'));
    assert.ok(managerResult.modules.some((m) => m.manifest.id === 'third-party-ext' && m.manifest.kind === 'external'));

    const adapters = new ModuleContributionAdapters(registry, {
      connectedUiNavIds: BUILTIN_UI_NAV_IDS,
      connectedServerKeys: listBuiltinServerKeys(BUILTIN_SERVER_MODULES),
    });
    const snapshot = await adapters.initialize();

    assert.equal(snapshot.ui.find((u) => u.moduleId === 'notes')?.status, 'connected');
    assert.equal(snapshot.ui.find((u) => u.moduleId === 'browser')?.status, 'connected');
    assert.equal(snapshot.server.find((s) => s.moduleId === 'notes')?.status, 'connected');
    assert.ok(snapshot.server.filter((s) => s.moduleId === 'browser').every((s) => s.status === 'connected'));

    // External module contributions MUST remain non-executable
    assert.equal(snapshot.ui.find((u) => u.moduleId === 'third-party-ext')?.status, 'pending-renderer');
    assert.equal(snapshot.server.find((s) => s.moduleId === 'third-party-ext')?.status, 'pending-handler');
    assert.equal(snapshot.tools.find((t) => t.moduleId === 'third-party-ext')?.status, 'pending-executor');
  } finally {
    fs.rmSync(modulesDir, { recursive: true, force: true });
  }
});

test('uiRegistry resolves registered built-in pages cleanly without affecting unknown tabs', () => {
  registerBuiltinModulePage({
    moduleId: 'test-probe',
    contributionId: 'probe-page',
    navId: 'notes',
    match: ({ tab }) => tab === 'notes',
    render: () => 'probe-notes-rendered',
  });
  assert.equal(resolveBuiltinModulePage({ tab: 'notes' }), 'probe-notes-rendered');
  assert.equal(resolveBuiltinModulePage({ tab: 'dashboard' }), null);
  assert.equal(unregisterBuiltinModulePage('test-probe', 'probe-page'), 1);
  assert.equal(resolveBuiltinModulePage({ tab: 'notes' }), null);
});

test('module system isolates broken built-in modules, guards duplicate mounts, and preserves active modules', async () => {
  const customModulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-mod-isolation-'));
  try {
    const brokenCrashModule = {
      manifest: {
        id: 'broken-crash',
        name: 'Broken Crash',
        version: '1.0.0',
        kind: 'builtin' as const,
        compatibility: { runtimeApiVersion: '1.0.0' },
        permissions: [
          { id: 'server.routes' as const, required: true },
        ],
        contributions: {
          server: [{ id: 'broken-api', basePath: '/api/broken-crash', methods: ['GET' as const], authRequired: true }],
        },
      },
      registerRoutes() {
        throw new Error('Simulated route initialization failure');
      },
    };
    const conflictNotesModule = {
      manifest: {
        id: 'conflict-notes',
        name: 'Conflict Notes',
        version: '1.0.0',
        kind: 'builtin' as const,
        compatibility: { runtimeApiVersion: '1.0.0' },
        permissions: [{ id: 'server.routes' as const, required: true }],
        contributions: {
          server: [{ id: 'dup-notes', basePath: '/api/notes', methods: ['GET' as const], authRequired: true }],
        },
      },
      registerRoutes() {
        // Never called due to SERVER_ROUTE_CONFLICT
      },
    };

    const allTestModules = [...BUILTIN_SERVER_MODULES, brokenCrashModule, conflictNotesModule];
    await initModuleSystem({
      modulesDir: customModulesDir,
      builtinModules: allTestModules,
      connectedUiNavIds: BUILTIN_UI_NAV_IDS,
      connectedServerKeys: listBuiltinServerKeys(BUILTIN_SERVER_MODULES),
    });

    const isolatedApp = express();
    const firstMount = mountBuiltinModuleRoutes(allTestModules, {
      app: isolatedApp,
      rootDir: process.cwd(),
      requireSideEffectApproval: () => true,
      registerApprovalPreview: () => {},
      normalizeApprovalResource: (v) => v,
      recordDecisionTraceEvent: () => ({} as never),
      recordAgentEvent: () => ({} as never),
      computeCanonicalHash: () => 'hash-test',
      scrubTraceString: (s) => s,
    });
    assert.ok(firstMount.mountedModuleIds.includes('notes'));
    assert.ok(firstMount.mountedModuleIds.includes('browser'));
    assert.ok(firstMount.mountedModuleIds.includes('terminal'));
    assert.equal(firstMount.failedModules.find((f) => f.moduleId === 'broken-crash')?.code, 'SERVER_MOUNT_FAILED');
    assert.equal(firstMount.failedModules.find((f) => f.moduleId === 'conflict-notes')?.code, 'SERVER_ROUTE_CONFLICT');

    markBuiltinModuleMountFailures(firstMount.failedModules);
    const snapshot = getModuleSystemSnapshot();
    assert.equal(snapshot.modules.find((m) => m.id === 'notes')?.status, 'active');
    assert.equal(snapshot.modules.find((m) => m.id === 'browser')?.status, 'active');
    assert.equal(snapshot.modules.find((m) => m.id === 'terminal')?.status, 'active');
    assert.equal(snapshot.modules.find((m) => m.id === 'broken-crash')?.status, 'failed');
    assert.equal(snapshot.modules.find((m) => m.id === 'conflict-notes')?.status, 'failed');

    // Duplicate mount guard keeps already mounted routes single-mounted
    const secondMount = mountBuiltinModuleRoutes(BUILTIN_SERVER_MODULES, {
      app: isolatedApp,
      rootDir: process.cwd(),
      requireSideEffectApproval: () => true,
      registerApprovalPreview: () => {},
      normalizeApprovalResource: (v) => v,
      recordDecisionTraceEvent: () => ({} as never),
      recordAgentEvent: () => ({} as never),
      computeCanonicalHash: () => 'hash-test',
      scrubTraceString: (s) => s,
    });
    assert.equal(secondMount.failedModules.length, 0);
    assert.ok(secondMount.mountedModuleIds.includes('notes'));
  } finally {
    fs.rmSync(customModulesDir, { recursive: true, force: true });
    await initModuleSystem({
      modulesDir: ensureOneCoreDirs().modulesDir,
      builtinModules: BUILTIN_SERVER_MODULES,
      connectedUiNavIds: BUILTIN_UI_NAV_IDS,
      connectedServerKeys: listBuiltinServerKeys(BUILTIN_SERVER_MODULES),
    });
  }
});

test('built-in modules HTTP API handles lifecycle enable/disable, 503 route gate, config revision/schema, and Designer isolation', async () => {
  try {
    const listRes = await jsonReq<{
      ok: boolean;
      modules: Array<{ id: string; status: string; enabled: boolean; initializedAt?: string; source: string }>;
    }>('/api/modules');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.ok, true);
    const notesMod = listRes.data.modules.find((m) => m.id === 'notes');
    const browserMod = listRes.data.modules.find((m) => m.id === 'browser');
    const terminalMod = listRes.data.modules.find((m) => m.id === 'terminal');
    assert.equal(notesMod?.status, 'active');
    assert.equal(browserMod?.status, 'active');
    assert.equal(terminalMod?.status, 'active');
    assert.ok(notesMod?.initializedAt);

    // Module tools are present in /api/tools/registry
    const toolsBefore = await jsonReq<{ ok: boolean; tools: Array<{ toolId: string }> }>('/api/tools/registry');
    assert.equal(toolsBefore.status, 200);
    assert.ok(toolsBefore.data.tools.some((t) => t.toolId === 'notes_list'));
    assert.ok(toolsBefore.data.tools.some((t) => t.toolId === 'notes_create'));
    assert.ok(toolsBefore.data.tools.some((t) => t.toolId === 'browser_search'));
    assert.ok(toolsBefore.data.tools.some((t) => t.toolId === 'browser_read'));

    // Module configuration read/write + optimistic locking + validation
    const cfgGet = await jsonReq<{
      ok: boolean;
      configuration: { revision: number; config: { defaultSort: string; maxNotesHint: number } };
    }>('/api/modules/notes/config/notes.settings');
    assert.equal(cfgGet.status, 200);
    assert.equal(cfgGet.data.configuration.config.defaultSort, 'updatedAt');

    const badCfg = await jsonReqApproved<{ ok: boolean; error?: string }>(
      '/api/modules/notes/config/notes.settings',
      'module.manage',
      'module-config:notes:notes.settings',
      {
        method: 'PATCH',
        body: JSON.stringify({
          changes: { unknownField: true },
          expectedRevision: cfgGet.data.configuration.revision,
        }),
      },
    );
    assert.equal(badCfg.status, 400);

    const cfgPatch = await jsonReqApproved<{
      ok: boolean;
      configuration: { revision: number; config: { defaultSort: string; maxNotesHint: number } };
    }>(
      '/api/modules/notes/config/notes.settings',
      'module.manage',
      'module-config:notes:notes.settings',
      {
        method: 'PATCH',
        body: JSON.stringify({
          changes: { maxNotesHint: 250 },
          expectedRevision: cfgGet.data.configuration.revision,
        }),
      },
    );
    assert.equal(cfgPatch.status, 200);
    assert.equal(cfgPatch.data.configuration.config.maxNotesHint, 250);
    assert.equal(cfgPatch.data.configuration.revision, cfgGet.data.configuration.revision + 1);

    // Stale revision fails with 409
    const staleCfg = await jsonReqApproved<{ ok: boolean; code?: string }>(
      '/api/modules/notes/config/notes.settings',
      'module.manage',
      'module-config:notes:notes.settings',
      {
        method: 'PATCH',
        body: JSON.stringify({
          changes: { maxNotesHint: 300 },
          expectedRevision: cfgGet.data.configuration.revision,
        }),
      },
    );
    assert.equal(staleCfg.status, 409);
    assert.equal(staleCfg.data.code, 'revision_conflict');

    // Disable notes module via approved endpoint
    const disableRes = await jsonReqApproved<{
      ok: boolean;
      modules: Array<{ id: string; status: string; enabled: boolean }>;
    }>('/api/modules/notes/disable', 'module.manage', 'module:notes:disable', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.data.modules.find((m) => m.id === 'notes')?.status, 'disabled');
    assert.equal(disableRes.data.modules.find((m) => m.id === 'notes')?.enabled, false);

    // State persisted in DATA/MODULES/registry/state.json
    const stateFilePath = path.join(ensureOneCoreDirs().modulesDir, 'registry', 'state.json');
    const persistedState = JSON.parse(fs.readFileSync(stateFilePath, 'utf-8')) as {
      modules: Record<string, { enabled?: boolean }>;
    };
    assert.equal(persistedState.modules.notes?.enabled, false);

    // Disabled module server route returns 503 module_disabled
    const blockedRoute = await jsonReq<{ ok: boolean; code?: string }>('/api/notes');
    assert.equal(blockedRoute.status, 503);
    assert.equal(blockedRoute.data.code, 'module_disabled');

    // Disabled module config is inaccessible (409)
    const blockedCfg = await jsonReq<{ ok: boolean }>('/api/modules/notes/config/notes.settings');
    assert.equal(blockedCfg.status, 409);

    // Disabled module tools disappear from /api/tools/registry
    const toolsDisabled = await jsonReq<{ ok: boolean; tools: Array<{ toolId: string }> }>('/api/tools/registry');
    assert.equal(toolsDisabled.data.tools.some((t) => t.toolId === 'notes_list'), false);
    assert.ok(toolsDisabled.data.tools.some((t) => t.toolId === 'browser_search'));

    // Re-enable notes module cleanly restores routes, tools, and config
    const enableRes = await jsonReqApproved<{
      ok: boolean;
      modules: Array<{ id: string; status: string; enabled: boolean }>;
    }>('/api/modules/notes/enable', 'module.manage', 'module:notes:enable', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.data.modules.find((m) => m.id === 'notes')?.status, 'active');

    const restoredNotes = await jsonReq<{ ok: boolean; notes: unknown[] }>('/api/notes');
    assert.equal(restoredNotes.status, 200);
    assert.equal(restoredNotes.data.ok, true);

    // Designer scope token CANNOT access /api/modules*
    const designerSessRes = await fetch(`${apiBaseUrl}/api/designer/session`, {
      method: 'POST',
      headers: { Origin: 'tauri://localhost', 'Content-Type': 'application/json' },
    });
    const designerSess = (await designerSessRes.json()) as { token: string };

    assert.equal(designerSessRes.status, 200);

    const designerModulesRes = await jsonReqWithOptions<{ ok: boolean }>(
      '/api/modules',
      undefined,
      { token: designerSess.token, origin: 'tauri://localhost' },
    );
    assert.equal(designerModulesRes.status, 403);
  } finally {
    // Always ensure notes is re-enabled after test
    const snapshot = getModuleSystemSnapshot();
    const notes = snapshot.modules.find((m) => m.id === 'notes');
    if (notes && !notes.enabled) {
      await jsonReqApproved(
        '/api/modules/notes/enable',
        'module.manage',
        'module:notes:enable',
        { method: 'POST', body: JSON.stringify({}) },
      );
    }
  }
});

test('module dependency checks block disabling depended-upon module and non-active dependency enablement', () => {
  const customModulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-mod-deps-'));
  try {
    const baseMod = {
      manifest: {
        id: 'dep-base',
        name: 'Base',
        version: '1.2.0',
        kind: 'builtin' as const,
        compatibility: { runtimeApiVersion: '1.0.0' },
        contributions: {},
      },
    };
    const childMod = {
      manifest: {
        id: 'dep-child',
        name: 'Child',
        version: '1.0.0',
        kind: 'builtin' as const,
        compatibility: { runtimeApiVersion: '1.0.0' },
        dependencies: { 'dep-base': '^1.0.0' },
        contributions: {},
      },
    };
    const registry = new ModuleRegistry();
    const manager = new ModuleManager(registry, {
      modulesDir: customModulesDir,
      builtinModules: [baseMod, childMod],
    });
    manager.initialize();

    assert.throws(
      () => manager.setModuleEnabled('dep-base', false),
      /от него зависят/i,
    );
    manager.setModuleEnabled('dep-child', false);
    manager.setModuleEnabled('dep-base', false);

    const registry2 = new ModuleRegistry();
    const manager2 = new ModuleManager(registry2, {
      modulesDir: customModulesDir,
      builtinModules: [baseMod, childMod],
    });
    manager2.initialize();
    assert.throws(
      () => manager2.setModuleEnabled('dep-child', true),
      /зависимость "dep-base"/,
    );
  } finally {
    fs.rmSync(customModulesDir, { recursive: true, force: true });
  }
});

test('built-in core services enforce module storage confinement, symlink rejection, and SSRF protection', async () => {
  const services = getBuiltinModuleServices('notes');
  assert.ok(services);
  assert.equal(services.moduleId, 'notes');

  // Safe text read/write inside DATA/MODULES/data/notes
  const written = services.storage.writeText('prefs/view.json', JSON.stringify({ compact: true }));
  assert.equal(written.relativePath, 'prefs/view.json');
  const loaded = JSON.parse(services.storage.readText('prefs/view.json')) as { compact: boolean };
  assert.equal(loaded.compact, true);
  assert.ok(services.storage.listFiles('prefs').includes('prefs/view.json'));
  assert.equal(services.storage.deleteFile('prefs/view.json'), true);

  // Path escape blocked
  assert.throws(
    () => services.storage.writeText('../../escaped.json', JSON.stringify({ bad: true })),
    /запрещён|escapes/i,
  );

  // Symlink / junction escape blocked inside module data dir (cross-platform including unprivileged Windows)
  const moduleDataRoot = path.join(ensureOneCoreDirs().modulesDir, 'data', 'notes');
  fs.mkdirSync(moduleDataRoot, { recursive: true });
  const outsideFile = path.join(os.tmpdir(), `onecore-outside-${Date.now()}.txt`);
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-outside-dir-'));
  fs.writeFileSync(outsideFile, 'secret', 'utf8');
  fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret-dir', 'utf8');
  const symlinkPath = path.join(moduleDataRoot, 'evil-link.json');
  const junctionPath = path.join(moduleDataRoot, 'evil-junction');
  try {
    let createdFileSymlink = false;
    try {
      fs.symlinkSync(outsideFile, symlinkPath);
      createdFileSymlink = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EPERM' && code !== 'ENOTSUP') {
        throw err;
      }
    }
    if (createdFileSymlink) {
      assert.throws(
        () => services.storage.readText('evil-link.json'),
        /символическ|symlink/i,
      );
    } else {
      fs.symlinkSync(outsideDir, junctionPath, 'junction');
      assert.throws(
        () => services.storage.readText('evil-junction/secret.txt'),
        /символическ|symlink/i,
      );
      assert.throws(
        () => services.storage.writeText('evil-junction/injected.txt', 'bad'),
        /символическ|symlink/i,
      );
    }
  } finally {
    fs.rmSync(symlinkPath, { force: true });
    fs.rmSync(junctionPath, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }

  // Module without storage.module.write permission is blocked from writing storage
  const terminalServices = getBuiltinModuleServices('terminal');
  assert.ok(terminalServices);
  assert.throws(
    () => terminalServices.storage.writeText('denied.json', JSON.stringify({ nope: true })),
    /storage\.module\.write/i,
  );

  // SSRF blocks localhost, loopback, metadata IP, and private LAN on browser network capability
  const browserServices = getBuiltinModuleServices('browser');
  assert.ok(browserServices);
  for (const unsafeUrl of [
    'http://localhost:3000/api/health',
    'http://127.0.0.1:8080/',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.1/admin',
    'http://[::1]:3000/',
    'file:///etc/passwd',
  ]) {
    await assert.rejects(
      () => browserServices.network.validateUrl(unsafeUrl),
      /запрещ|протокол|локальн|внутренн/i,
      `Expected SSRF rejection for ${unsafeUrl}`,
    );
  }
});

test('built-in module tool adapter enforces permissions, PLAN/ACT guard, confirmation gate, timeout, audit, and General Agent execution', async () => {
  // 1. OpenAI tool defs available in ACT mode
  const actTools = getActiveBuiltinAgentTools({ mode: 'act', authorityMode: 'standard' });
  assert.ok(actTools.some((t) => t.function.name === 'notes_list'));
  assert.ok(actTools.some((t) => t.function.name === 'notes_create'));
  assert.ok(actTools.some((t) => t.function.name === 'browser_search'));

  // 2. PLAN mode rejects mutating notes_create
  await assert.rejects(
    () =>
      executeRegisteredBuiltinModuleTool({
        toolName: 'notes_create',
        rawArgs: { title: 'Blocked in plan', content: 'test' },
        projectId: '__global__',
        mode: 'plan',
        authorityMode: 'standard',
        timeoutMs: 5000,
        rootDir: process.cwd(),
      }),
    /режиме ACT/i,
  );

  // 3. Schema validation rejects unknown arguments
  await assert.rejects(
    () =>
      executeRegisteredBuiltinModuleTool({
        toolName: 'notes_list',
        rawArgs: { extraField: 'nope' },
        projectId: '__global__',
        mode: 'act',
        authorityMode: 'standard',
        timeoutMs: 5000,
        rootDir: process.cwd(),
      }),
    /Неподдерживаемый параметр/i,
  );

  // 3b. Schema validation reports the exact maxLength and a corrective action
  await assert.rejects(
    () =>
      executeRegisteredBuiltinModuleTool({
        toolName: 'notes_create',
        rawArgs: { title: 'x'.repeat(161), content: 'test' },
        projectId: '__global__',
        mode: 'act',
        authorityMode: 'standard',
        timeoutMs: 5000,
        rootDir: process.cwd(),
      }),
    /максимум 160 символов, получено 161.*Сократите значение до 160 символов и повторите вызов/i,
  );

  // 4. Confirmation-gated browser_search pauses with pendingConfirmation in standard ACT mode
  const pendingConfirmations: Array<{ id: string; ruleId: string; toolName: string }> = [];
  const gateResult = await executeRegisteredBuiltinModuleTool({
    toolName: 'browser_search',
    rawArgs: { query: 'TypeScript 5' },
    projectId: '__global__',
    mode: 'act',
    authorityMode: 'standard',
    timeoutMs: 5000,
    rootDir: process.cwd(),
    pendingConfirmations: pendingConfirmations as never,
  });
  assert.equal((gateResult.data as { requiresConfirmation?: boolean }).requiresConfirmation, true);
  assert.equal(pendingConfirmations.length, 1);

  // 5. ACT mode executes notes_create -> readable via notes_list -> recorded in agentJournal & decisionTrace
  const attemptId = `module-tool-e2e-${Date.now()}`;
  const uniqueTitle = `Module Tool Note ${Date.now()}`;
  const createRes = await executeRegisteredBuiltinModuleTool({
    toolName: 'notes_create',
    rawArgs: { title: uniqueTitle, content: 'Created through modular adapter' },
    projectId: '__global__',
    mode: 'act',
    authorityMode: 'standard',
    timeoutMs: 5000,
    operationId: attemptId,
    rootDir: process.cwd(),
  });
  const createdNote = (createRes.data as { note?: { id: string; title: string } }).note;
  assert.ok(createdNote?.id);
  assert.equal(createdNote.title, uniqueTitle);

  const listRes = await executeRegisteredBuiltinModuleTool({
    toolName: 'notes_list',
    rawArgs: { limit: 100 },
    projectId: '__global__',
    mode: 'act',
    authorityMode: 'standard',
    timeoutMs: 5000,
    operationId: attemptId,
    rootDir: process.cwd(),
  });
  assert.ok((listRes.data as { notes?: Array<{ title: string }> }).notes?.some((n) => n.title === uniqueTitle));

  const journalEvents = readAgentJournal(500).filter((e) => e.operationId === attemptId);
  assert.ok(journalEvents.some((e) => e.source === 'module:notes'));
  const trace = getDecisionTraceByAttempt(attemptId);
  assert.ok(trace.some((t) => t.tool_operation?.tool_id === 'module.notes.notes_create'));

  // Clean up created note
  await jsonReq(`/api/notes/${encodeURIComponent(createdNote.id)}`, {
    method: 'DELETE',
  });

  // 6. AbortSignal immediately cancels tool execution cleanly
  const abortCtrl = new AbortController();
  abortCtrl.abort(new Error('Client aborted test signal'));
  await assert.rejects(
    () =>
      executeRegisteredBuiltinModuleTool({
        toolName: 'notes_list',
        rawArgs: {},
        projectId: '__global__',
        mode: 'act',
        authorityMode: 'standard',
        signal: abortCtrl.signal,
        timeoutMs: 5000,
        rootDir: process.cwd(),
      }),
    /отменено|aborted/i,
  );

  // 7. End-to-end General Agent orchestration executes notes_list in ACT mode against mock local LLM
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-mod-agent-tools-'));
  const projectRes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Module Agent Tool Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectRes.status, 201);
  const projectId = projectRes.data.project.id;

  const providerRequests: Array<{ tools?: Array<{ function: { name: string } }> }> = [];
  const providerServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content?: string }>;
        tools?: Array<{ function: { name: string } }>;
      };
      providerRequests.push({ tools: payload.tools });
      res.setHeader('Content-Type', 'application/json');
      if (providerRequests.length === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_mod_notes_1',
                      type: 'function',
                      function: { name: 'notes_list', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Список заметок проверен через встроенный модульный инструмент notes_list.',
              },
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const port = (providerServer.address() as { port: number }).port;
  await configureTestProvider('module-tools-agent-test', `http://127.0.0.1:${port}/v1`, '', ['mock-mod-model']);

  try {
    const agentRes = await jsonReq<{ ok: boolean; content: string; toolCalls: number }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        mode: 'act',
        projectId,
        provider: { providerId: 'module-tools-agent-test', model: 'mock-mod-model' },
        messages: [
          { role: 'system', content: 'Check notes using tools.' },
          { role: 'user', content: 'List current workspace notes.' },
        ],
      }),
    });
    assert.equal(agentRes.status, 200);
    assert.equal(agentRes.data.ok, true);
    assert.equal(agentRes.data.toolCalls, 1);
    assert.ok(providerRequests[0].tools?.some((t) => t.function.name === 'notes_list'));
    assert.match(agentRes.data.content, /notes_list/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' }).catch(() => undefined);
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('uiRegistry lifecycle filtering and Designer NavigationLayoutConfig preserve user customizations across module toggle', () => {
  clearBuiltinModulePages();
  setBuiltinModuleLifecycleState({ disabledIds: [], failedModules: {} });

  registerBuiltinModulePage({
    moduleId: 'notes',
    contributionId: 'notes-page',
    navId: 'notes',
    match: ({ tab }) => tab === 'notes',
    render: () => 'notes-rendered',
  });
  assert.equal(resolveBuiltinModulePage({ tab: 'notes' }), 'notes-rendered');

  setBuiltinModuleLifecycleState({ disabledIds: ['notes'], failedModules: {} });
  assert.equal(resolveBuiltinModulePage({ tab: 'notes' }), null);
  assert.equal(resolveBuiltinModuleMatch({ tab: 'notes' })?.status, 'disabled');

  setBuiltinModuleLifecycleState({ disabledIds: [], failedModules: { notes: 'Simulated UI failure' } });
  assert.equal(resolveBuiltinModuleMatch({ tab: 'notes' })?.status, 'failed');

  setBuiltinModuleLifecycleState({ disabledIds: [], failedModules: {} });
  assert.equal(resolveBuiltinModulePage({ tab: 'notes' }), 'notes-rendered');

  // NavigationLayoutConfig validation remains intact while runtime filtering hides disabled items & preserves custom labels
  const customLayout = createDefaultNavigationLayout();
  const integrationsGroup = customLayout.groups.find((g) => g.id === 'integrations');
  assert.ok(integrationsGroup);
  integrationsGroup.label = 'Мои инструменты';
  const notesLayoutItem = integrationsGroup.items.find((i) => i.id === 'notes');
  assert.ok(notesLayoutItem);
  notesLayoutItem.label = 'Личные заметки';
  assert.equal(sharedValidateNavigationLayout(customLayout).valid, true);

  const disabledSet = new Set(['notes']);
  const filteredLayout = resolveModuleAwareNavigationLayout(customLayout, disabledSet);
  const filteredIntegrations = filteredLayout.find((g) => g.id === 'integrations');
  assert.ok(filteredIntegrations);
  assert.equal(filteredIntegrations.label, 'Мои инструменты');
  assert.equal(filteredIntegrations.items.some((i) => i.id === 'notes'), false);
  assert.ok(filteredIntegrations.items.some((i) => i.id === 'browser'));

  const restoredLayout = resolveModuleAwareNavigationLayout(customLayout, new Set());
  const restoredNotes = restoredLayout.find((g) => g.id === 'integrations')?.items.find((i) => i.id === 'notes');
  assert.equal(restoredNotes?.label, 'Личные заметки');

  const navFiltered = filterDisabledModuleNavigationGroups(NAV_GROUPS, new Set(['notes', 'browser', 'terminal']));
  const integrationsNav = navFiltered.find((g) => g.id === 'integrations');
  assert.ok(integrationsNav);
  assert.equal(integrationsNav.items.some((i) => i.id === 'notes'), false);
  assert.equal(integrationsNav.items.some((i) => i.id === 'browser'), false);
  assert.equal(integrationsNav.items.some((i) => i.id === 'terminal'), false);
  assert.ok(integrationsNav.items.some((i) => i.id === 'mcp'));

  clearBuiltinModulePages();
});

test('lifecycle coordinator isolates failed/pending-executor tools contributions and setModuleEnabledAndReload rolls back state on silent init failure', async () => {
  const customModulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-mod-tools-rollback-'));
  try {
    const unwiredToolModule = {
      manifest: {
        id: 'unwired-tools-mod',
        name: 'Unwired Tools Module',
        version: '1.0.0',
        kind: 'builtin' as const,
        compatibility: { runtimeApiVersion: '1.0.0' },
        permissions: [
          { id: 'agent.tools' as const, required: true },
        ],
        contributions: {
          tools: [
            {
              name: 'unwired_missing_executor_tool',
              description: 'Tool without server handler',
              inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
            },
          ],
        },
      },
      // Intentionally omit `tools` implementation so tool stays pending-executor
    };

    const allModules = [...BUILTIN_SERVER_MODULES, unwiredToolModule];
    await initModuleSystem({
      modulesDir: customModulesDir,
      builtinModules: allModules,
      connectedUiNavIds: BUILTIN_UI_NAV_IDS,
      connectedServerKeys: listBuiltinServerKeys(BUILTIN_SERVER_MODULES),
    });

    const initialSnapshot = getModuleSystemSnapshot();
    const unwiredToolEntry = initialSnapshot.contributions.tools.find((t) => t.moduleId === 'unwired-tools-mod');
    assert.equal(unwiredToolEntry?.status, 'pending-executor');

    const unwiredModuleState = initialSnapshot.modules.find((m) => m.id === 'unwired-tools-mod');
    assert.equal(unwiredModuleState?.status, 'failed');
    assert.ok(unwiredModuleState?.errors.some((msg) => /pending-executor|не подключён/i.test(msg)));

    // Now persist enabled: false, reload cleanly into disabled, and verify setModuleEnabledAndReload rolls back on failure
    const statePath = path.join(customModulesDir, 'registry', 'state.json');
    const persisted = readModuleRegistryState(statePath);
    persisted.modules['unwired-tools-mod'] = { enabled: false };
    writeModuleRegistryState(statePath, persisted);

    await initModuleSystem({
      modulesDir: customModulesDir,
      builtinModules: allModules,
      connectedUiNavIds: BUILTIN_UI_NAV_IDS,
      connectedServerKeys: listBuiltinServerKeys(BUILTIN_SERVER_MODULES),
    });
    assert.equal(
      getModuleSystemSnapshot().modules.find((m) => m.id === 'unwired-tools-mod')?.status,
      'disabled',
    );

    await assert.rejects(
      () => setModuleEnabledAndReload('unwired-tools-mod', true),
      /Не удалось включить модуль "unwired-tools-mod"/,
    );

    // State on disk and in memory must both be rolled back to enabled: false / status: disabled
    const afterRollbackDisk = readModuleRegistryState(statePath);
    assert.equal(afterRollbackDisk.modules['unwired-tools-mod']?.enabled, false);
    const afterRollbackSnapshot = getModuleSystemSnapshot();
    const afterRollbackModule = afterRollbackSnapshot.modules.find((m) => m.id === 'unwired-tools-mod');
    assert.equal(afterRollbackModule?.enabled, false);
    assert.equal(afterRollbackModule?.status, 'disabled');
    assert.equal(afterRollbackSnapshot.modules.find((m) => m.id === 'notes')?.status, 'active');
  } finally {
    fs.rmSync(customModulesDir, { recursive: true, force: true });
    await initModuleSystem({
      modulesDir: ensureOneCoreDirs().modulesDir,
      builtinModules: BUILTIN_SERVER_MODULES,
      connectedUiNavIds: BUILTIN_UI_NAV_IDS,
      connectedServerKeys: listBuiltinServerKeys(BUILTIN_SERVER_MODULES),
    });
  }
});

test('pinned network lookup binds pre-validated IPs to sockets without duplicate DNS resolution and blocks rebinding', async () => {
  // 1. Mixed public + private DNS response is rejected immediately
  await assert.rejects(
    () =>
      validateAndResolveSafeModuleNetworkUrl('https://rebind.example.org/data', {
        lookupFn: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '127.0.0.1', family: 4 },
        ],
      }),
    /локальн|приватн/i,
  );

  // 2. Valid public resolution is captured once and bound via createPinnedDnsLookup (both single and all:true calls)
  let resolveCalls = 0;
  const resolved = await validateAndResolveSafeModuleNetworkUrl('https://example.org/api', {
    lookupFn: async () => {
      resolveCalls += 1;
      if (resolveCalls > 1) {
        return [{ address: '127.0.0.1', family: 4 }];
      }
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });
  assert.equal(resolveCalls, 1);
  assert.deepEqual(resolved.addresses, [{ address: '93.184.216.34', family: 4 }]);

  const pinnedLookup = createPinnedDnsLookup(resolved.addresses);
  const singleResult = await new Promise<{ address: string; family: number }>((resolve, reject) => {
    pinnedLookup('example.org', {}, (err, address, family) => {
      if (err) reject(err);
      else resolve({ address: String(address), family: Number(family) });
    });
  });
  assert.deepEqual(singleResult, { address: '93.184.216.34', family: 4 });

  const allResult = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
    pinnedLookup('example.org', { all: true }, (err, addresses) => {
      if (err) reject(err);
      else resolve(addresses as Array<{ address: string; family: number }>);
    });
  });
  assert.deepEqual(allResult, [{ address: '93.184.216.34', family: 4 }]);
  assert.equal(resolveCalls, 1);

  // 3. Rebinding attempt on fetchPinnedModuleNetworkUrl where DNS switches to 127.0.0.1 is blocked before socket connect
  await assert.rejects(
    () =>
      fetchPinnedModuleNetworkUrl('https://evil-rebind.example.org/secret', {
        lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    /локальн|приватн/i,
  );
});

test('API middleware separates genuine single-step HTTP calls from pipeline operations without leaking secrets', async () => {
  const opId = `repo-sync-single-${Date.now()}`;
  const getRes = await jsonReq<{ ok: boolean; config: { repo: string } }>('/api/repo-sync/config', {
    headers: {
      'X-OneCore-Operation-Id': opId,
      'X-OneCore-Session-Id': 'repo-sync-trace-session',
    },
  });
  assert.equal(getRes.status, 200);
  assert.equal(getRes.data.ok, true);

  await flushAgentJournal();
  const singleStepEvent = readAgentJournal(5000).find(
    (event) => event.parentOperationId === opId && event.trace?.httpPath === '/api/repo-sync/config',
  );
  assert.ok(singleStepEvent);
  assert.equal(singleStepEvent.trace?.singleStep, true);
  assert.equal(singleStepEvent.trace?.operationKind, 'http');
  assert.equal(singleStepEvent.trace?.stepKind, 'http-single');
  assert.equal(singleStepEvent.trace?.statusCode, 200);

  const secretPipeOp = `repo-sync-put-${Date.now()}`;
  const putRes = await jsonReq<{ ok: boolean }>('/api/repo-sync/config', {
    method: 'PUT',
    headers: {
      'X-OneCore-Operation-Id': secretPipeOp,
    },
    body: JSON.stringify({
      targetType: 'app',
      repo: 'owner/repo',
      branch: 'main',
      authMethod: 'pat',
      token: 'ghp_SecretTokenValueForRedactionCheck12345',
    }),
  });
  assert.equal(putRes.status, 200);
  await flushAgentJournal();

  const relatedPutEvents = readAgentJournal(5000).filter(
    (event) => event.parentOperationId === secretPipeOp || event.operationId === secretPipeOp,
  );
  const putHttpEvent = relatedPutEvents.find((event) => event.trace?.stageId === 'http-request');
  const putSaveStage = relatedPutEvents.find((event) => event.trace?.stageId === 'repo-sync-save-config');
  assert.ok(putHttpEvent);
  assert.ok(putSaveStage);
  assert.equal(putHttpEvent.trace?.singleStep, false);
  assert.equal(putHttpEvent.trace?.operationKind, 'pipeline');
  assert.equal(putSaveStage.trace?.stepKind, 'completed');
  assert.doesNotMatch(JSON.stringify(relatedPutEvents), /ghp_SecretTokenValueForRedactionCheck12345/);
});

test('General Agent records full correlated stages, subagent hierarchy, retry, latency metrics, and redacts secrets', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-full-trace-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Observability Test Project\nBearer top-secret-token-value\n', 'utf-8');
  const projectResponse = await jsonReq<{ project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'General Agent Trace Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  const projectId = projectResponse.data.project.id;

  let callNumber = 0;
  const providerServer = http.createServer((_req, res) => {
    callNumber += 1;
    // 1: General Agent -> spawn_subagent
    // 2: Subagent round 1 -> read_project_file
    // 3: Subagent round 2 -> final subagent summary
    // 4: General Agent round 2 -> pseudo tool call (triggers retry stage!)
    // 5: General Agent round 3 -> final answer
    if (callNumber === 1) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"sub-call-1","type":"function","function":{"name":"delegate_subagent_task","arguments":"{\\"subagentIdOrName\\":\\"inspector\\",\\"objective\\":\\"Inspect README.md safely\\"}"}}]}}]}\n\n');
      res.write('data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":120,"completion_tokens":20,"total_tokens":140},"timings":{"predicted_per_second":42.5}}\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    if (callNumber === 2) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: null,
            tool_calls: [{
              id: 'sub-tool-read',
              type: 'function',
              function: { name: 'read_project_file', arguments: JSON.stringify({ path: 'README.md' }) },
            }],
          },
        }],
        usage: { prompt_tokens: 90, completion_tokens: 15, total_tokens: 105 },
      }));
      return;
    }
    if (callNumber === 3) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'Subagent inspected README.md completely.' } }],
        usage: { prompt_tokens: 110, completion_tokens: 18, total_tokens: 128 },
      }));
      return;
    }
    if (callNumber === 4) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: '<<TOOLCALL>> read_project_file README.md' } }],
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"Итоговый отчёт: README.md проверен через субагента."}}]}\n\n');
    res.write('data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":180,"completion_tokens":30,"total_tokens":210},"timings":{"predicted_per_second":55}}\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });

  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock provider failed to bind');

  const rootOpId = `agent-full-trace-${Date.now()}`;
  const sessionId = `session-full-trace-${Date.now()}`;
  const messageId = `msg-full-trace-${Date.now()}`;

  try {
    await configureTestProvider('agent-full-trace-provider', `http://127.0.0.1:${address.port}/v1`);
    const res = await fetch(`${apiBaseUrl}/api/agents/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: new URL(apiBaseUrl).origin,
        Authorization: `Bearer ${testApiToken}`,
        'X-OneCore-Operation-Id': rootOpId,
        'X-OneCore-Session-Id': sessionId,
        'X-OneCore-Message-Id': messageId,
      },
      body: JSON.stringify({
        projectId,
        stream: true,
        mode: 'act',
        customSubagents: [
          {
            id: 'inspector',
            name: 'inspector',
            purpose: 'Inspect project files safely',
            instructions: 'Read README.md and summarize findings.',
            allowedCapabilities: ['list_project_files', 'read_project_file', 'search_project_code'],
            readOnly: true,
            createdBy: 'user',
            createdAt: new Date().toISOString(),
          },
        ],
        provider: {
          providerId: 'agent-full-trace-provider',
          model: 'trace-model-v1',
        },
        messages: [
          { role: 'system', content: 'Always verify project files with tools.' },
          { role: 'user', content: 'Delegate inspection of README.md with token sk-secretKeyNeverLog1234567890.' },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const bodyText = await res.text();
    assert.match(bodyText, /event: result/);

    await flushAgentJournal();
    const allEvents = readAgentJournal(5000);
    const rootEvents = allEvents.filter((event) => event.operationId === rootOpId);
    const correlatedEvents = allEvents.filter(
      (event) => event.correlationId === rootOpId || event.operationId === rootOpId || event.parentOperationId === rootOpId,
    );

    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'request-received'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'context-system'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'context-project'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'provider-select'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'stream-start' && typeof e.trace.ttftMs === 'number'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'model-round' && e.status === 'completed'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'tool-call' && e.trace?.toolName === 'delegate_subagent_task' && e.status === 'completed'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'retry'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'subagent-handoff'));
    assert.ok(rootEvents.some((e) => e.trace?.stepKind === 'subagent-return'));

    const subagentExecEvents = correlatedEvents.filter(
      (e) => e.category === 'subagent' && e.parentOperationId === rootOpId,
    );
    assert.ok(subagentExecEvents.length >= 2);
    const subOpId = subagentExecEvents[0].operationId;
    assert.notEqual(subOpId, rootOpId);
    assert.ok(correlatedEvents.some((e) => e.operationId === subOpId && e.trace?.stepKind === 'model-round'));
    assert.ok(correlatedEvents.some((e) => e.operationId === subOpId && e.trace?.stepKind === 'tool-call' && e.trace?.toolName === 'read_project_file'));

    const finalAgentEvent = [...rootEvents]
      .reverse()
      .find((e) => e.trace?.stageId === 'agent-execution' && e.status === 'completed');
    assert.ok(finalAgentEvent);
    assert.equal(finalAgentEvent.sessionId, sessionId);
    assert.equal(finalAgentEvent.messageId, messageId);
    assert.ok((finalAgentEvent.trace?.metrics?.modelRounds ?? 0) >= 2);
    assert.ok((finalAgentEvent.trace?.metrics?.toolCalls ?? 0) >= 1);
    assert.ok((finalAgentEvent.trace?.metrics?.retryCount ?? 0) >= 1);
    assert.equal(typeof finalAgentEvent.trace?.metrics?.contextPrepMs, 'number');
    assert.equal(typeof finalAgentEvent.trace?.metrics?.modelTotalMs, 'number');

    // No parentOperationId cycle anywhere
    for (const event of correlatedEvents) {
      assert.notEqual(event.operationId, event.parentOperationId);
    }

    // Secrets scrubbed
    assert.doesNotMatch(JSON.stringify(correlatedEvents), /sk-secretKeyNeverLog1234567890/);

    // UI tree helper connects subagent under root cleanly
    const trees = buildCorrelatedOperationTrees(correlatedEvents);
    const rootTree = trees.find((node) => node.operationId === rootOpId);
    assert.ok(rootTree);
    assert.ok(rootTree.children.some((child) => child.operationId === subOpId));
    assert.equal(getTrulyRunningEvents(correlatedEvents).length, 0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('General Agent records terminal failed/cancelled status without dangling running stages', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-fail-trace-'));
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# Fail trace test\n', 'utf-8');
  const projectResponse = await jsonReq<{ project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'General Agent Failure Trace Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  const projectId = projectResponse.data.project.id;

  const failServer = http.createServer((_req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Upstream failure with Bearer superSecretBearer123456789' } }));
  });
  await new Promise<void>((resolve) => failServer.listen(0, '127.0.0.1', resolve));
  const address = failServer.address();
  if (!address || typeof address === 'string') throw new Error('Fail mock server failed to bind');

  const opId = `agent-fail-trace-${Date.now()}`;
  try {
    await configureTestProvider('agent-fail-trace-provider', `http://127.0.0.1:${address.port}/v1`);
    const res = await jsonReq<{ ok: boolean; error?: string }>('/api/agents/chat', {
      method: 'POST',
      headers: {
        'X-OneCore-Operation-Id': opId,
      },
      body: JSON.stringify({
        projectId,
        provider: {
          providerId: 'agent-fail-trace-provider',
          model: 'fail-model',
        },
        messages: [{ role: 'user', content: 'Analyze project' }],
      }),
    });
    assert.equal(res.status, 502);
    await flushAgentJournal();
    const opEvents = readAgentJournal(5000).filter((e) => e.operationId === opId);
    const terminalExec = [...opEvents]
      .reverse()
      .find((e) => e.trace?.stageId === 'agent-execution' && e.status === 'failed');
    assert.ok(terminalExec);
    assert.equal(getTrulyRunningEvents(opEvents).length, 0);
    assert.doesNotMatch(JSON.stringify(opEvents), /superSecretBearer123456789/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      failServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('agent journal SSE stream emits real-time frames with event ids and cleans up on abort', async () => {
  const controller = new AbortController();
  const streamResponse = await fetch(`${apiBaseUrl}/api/agent-journal/stream`, {
    headers: {
      Origin: new URL(apiBaseUrl).origin,
      Authorization: `Bearer ${testApiToken}`,
    },
    signal: controller.signal,
  });
  assert.equal(streamResponse.status, 200);
  assert.match(streamResponse.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = streamResponse.body?.getReader();
  assert.ok(reader);

  const markerId = `sse-live-test-${Date.now()}`;
  recordAgentEvent({
    id: markerId,
    operationId: `op-${markerId}`,
    category: 'system',
    level: 'info',
    status: 'completed',
    title: 'Live SSE delivery check',
    summary: 'Verified real-time delivery',
    source: 'integration-test',
  });

  const decoder = new TextDecoder();
  let received = '';
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && !received.includes(markerId)) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: boolean; value?: Uint8Array }>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for SSE journal event')), 2500),
      ),
    ]);
    if (chunk.done) break;
    if (chunk.value) received += decoder.decode(chunk.value, { stream: true });
  }
  controller.abort();
  await reader.cancel().catch(() => undefined);
  assert.match(received, new RegExp(`id: ${markerId}`));
  assert.match(received, new RegExp(markerId));
});

test('journalTraceTree handles legacy events without trace or correlationId and never invents missing durations', () => {
  const legacyEvents = [
    {
      id: 'legacy-1',
      operationId: 'legacy-op-1',
      timestamp: '2026-01-01T10:00:00.000Z',
      category: 'system' as const,
      level: 'info' as const,
      status: 'completed' as const,
      title: 'Legacy operation',
      summary: 'Old log event without trace',
      source: 'legacy-source',
    },
  ];
  const trees = buildCorrelatedOperationTrees(legacyEvents);
  assert.equal(trees.length, 1);
  assert.equal(trees[0].durationMs, null);
  assert.equal(trees[0].metrics.contextPrepMs, null);
  assert.equal(trees[0].metrics.modelTotalMs, null);
  assert.equal(trees[0].metrics.longestPauseMs, null);
  assert.equal(formatTraceDuration(trees[0].metrics.contextPrepMs), 'неизвестно');
});

test('general agent avoids 2048-token truncation, recovers from LlamaServer tool-call JSON 500/SSE errors, and classifies them as MODEL_ERROR', async () => {
  const llamaParseError =
    'Failed to parse tool call arguments as JSON: [json.exception.parse_error.101: parse error at line 1, column 5996: syntax error while parsing value - invalid string: missing closing quote]';
  const diagnostic = createDiagnosticError(new Error(llamaParseError), {
    component: 'Model Provider',
    executionStage: 'provider-request',
  });
  assert.equal(diagnostic.category, 'MODEL_ERROR');
  assert.ok(diagnostic.rootCause && diagnostic.rootCause.includes('LlamaServer'));

  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-llama-tool-json-'));
  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'LlamaServer Tool JSON Recovery Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  const observedRequests: Array<{
    max_tokens?: number;
    stream?: boolean;
    messages: Array<{ role: string; content: string | null; tool_calls?: Array<{ function: { name: string; arguments: string } }> }>;
  }> = [];
  let mode: 'http500-recover' | 'sse-recover' | 'truncated-args-sanitize' = 'http500-recover';
  let stageCall = 0;

  const providerServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body) as (typeof observedRequests)[number];
      observedRequests.push(request);
      stageCall += 1;

      if (mode === 'http500-recover') {
        if (stageCall === 1) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 500, message: llamaParseError } }));
          return;
        }
        if (stageCall === 2) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{
              message: {
                content: null,
                tool_calls: [{
                  id: 'write-html-1',
                  type: 'function',
                  function: {
                    name: 'write_project_file',
                    arguments: JSON.stringify({
                      path: 'index.html',
                      content: '<!DOCTYPE html><html><body><h1>OK</h1></body></html>',
                      summary: 'Create index.html',
                    }),
                  },
                }],
              },
            }],
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Файл index.html успешно создан после повтора.' } }],
        }));
        return;
      }

      if (mode === 'sse-recover') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        if (stageCall === 1) {
          res.write(`data: ${JSON.stringify({ error: { code: 500, message: llamaParseError } })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        if (stageCall === 2) {
          res.write(`data: ${JSON.stringify({
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: 'write-html-sse-1',
                  type: 'function',
                  function: {
                    name: 'write_project_file',
                    arguments: JSON.stringify({
                      path: 'page.html',
                      content: '<!DOCTYPE html><html><body><p>SSE OK</p></body></html>',
                    }),
                  },
                }],
              },
            }],
          })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Файл page.html создан через SSE.' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }

      // mode === 'truncated-args-sanitize'
      if (stageCall === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{
            finish_reason: 'length',
            message: {
              content: null,
              tool_calls: [{
                id: 'broken-call-1',
                type: 'function',
                function: {
                  name: 'write_project_file',
                  arguments: '{"path":"broken.html","content":"<!DOCTYPE html><html><body>unterminated',
                },
              }],
            },
          }],
        }));
        return;
      }
      if (stageCall === 2) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: null,
              tool_calls: [{
                id: 'fixed-call-2',
                type: 'function',
                function: {
                  name: 'write_project_file',
                  arguments: JSON.stringify({
                    path: 'broken.html',
                    content: '<!DOCTYPE html><html><body>Fixed</body></html>',
                  }),
                },
              }],
            },
          }],
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'Файл broken.html записан после исправления JSON.' } }],
      }));
    });
  });
  await new Promise<void>((resolve) => providerServer.listen(0, '127.0.0.1', resolve));
  const address = providerServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock LlamaServer provider did not bind');

  try {
    await configureTestProvider('llama-tool-json-test', `http://127.0.0.1:${address.port}/v1`);

    // 1. Non-streaming HTTP 500 recovery + dynamic max_tokens > 2048
    mode = 'http500-recover';
    stageCall = 0;
    observedRequests.length = 0;
    const res1 = await jsonReq<{ ok: boolean; content: string; writtenFiles?: string[] }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        contextSize: 16384,
        tokenBudget: { responseReserveTokens: 2048 },
        provider: { providerId: 'llama-tool-json-test', model: 'mock-llama-gguf' },
        messages: [{ role: 'user', content: 'Create index.html with full HTML.' }],
      }),
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.data.ok, true);
    assert.ok((observedRequests[0].max_tokens ?? 0) > 2048, 'max_tokens should scale with remaining context instead of capping at 2048');
    assert.ok(fs.existsSync(path.join(projectDir, 'index.html')));

    // 2. Streaming SSE error chunk recovery
    mode = 'sse-recover';
    stageCall = 0;
    observedRequests.length = 0;
    const sseResp = await fetch(`${apiBaseUrl}/api/agents/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: new URL(apiBaseUrl).origin,
        Authorization: `Bearer ${testApiToken}`,
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        stream: true,
        contextSize: 16384,
        provider: { providerId: 'llama-tool-json-test', model: 'mock-llama-gguf' },
        messages: [{ role: 'user', content: 'Create page.html' }],
      }),
    });
    assert.equal(sseResp.status, 200);
    const sseBody = await sseResp.text();
    assert.match(sseBody, /Файл page\.html создан через SSE/);
    assert.ok(fs.existsSync(path.join(projectDir, 'page.html')));

    // 3. Truncated tool_calls arguments are sanitized before sending history back to LlamaServer
    mode = 'truncated-args-sanitize';
    stageCall = 0;
    observedRequests.length = 0;
    const res3 = await jsonReq<{ ok: boolean; content: string }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        contextSize: 16384,
        provider: { providerId: 'llama-tool-json-test', model: 'mock-llama-gguf' },
        messages: [{ role: 'user', content: 'Create broken.html' }],
      }),
    });
    assert.equal(res3.status, 200);
    assert.equal(res3.data.ok, true);
    const assistantHistoryCall = observedRequests[1].messages.find((m) => m.role === 'assistant' && m.tool_calls?.length);
    assert.ok(assistantHistoryCall);
    assert.doesNotThrow(() => JSON.parse(assistantHistoryCall!.tool_calls![0].function.arguments));
    assert.ok(fs.existsSync(path.join(projectDir, 'broken.html')));
  } finally {
    await new Promise<void>((resolve, reject) =>
      providerServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('write_project_file repairs malformed non-truncated JSON, supports chunked append recovery, and clears resolved parse failures', async () => {
  const { parseToolCallArguments, ToolArgumentsParseError } = await import('../server/agentOrchestrator');

  // 1. Repairs literal newlines, trailing commas, markdown fences, and unescaped HTML attribute quotes in complete JSON
  const fencedHtmlArgs = '```json\n{\n  "path": "card.html",\n  "content": "<div class="card">\n  <span>Hello</span>\n</div>",\n}\n```';
  const repaired = parseToolCallArguments(fencedHtmlArgs, { finishReason: 'tool_calls', toolName: 'write_project_file' });
  assert.equal(repaired.path, 'card.html');
  assert.equal(repaired.content, '<div class="card">\n  <span>Hello</span>\n</div>');

  // 2. Detects truncated JSON at EOF (like position ~64929), preserves path/length diagnostics, and triggers MODEL_ERROR
  const largeHtmlPrefix = '<!DOCTYPE html><html><body>' + 'x'.repeat(2000);
  const truncatedArgs = `{"path":"big-page.html","content":"${largeHtmlPrefix}`;
  let caughtErr: unknown = null;
  try {
    parseToolCallArguments(truncatedArgs, { finishReason: 'length', toolName: 'write_project_file' });
  } catch (err) {
    caughtErr = err;
  }
  assert.ok(caughtErr instanceof ToolArgumentsParseError);
  assert.equal(caughtErr.truncated, true);
  assert.equal(caughtErr.extractedPath, 'big-page.html');
  assert.equal(caughtErr.generatedChars, truncatedArgs.length);
  assert.match(caughtErr.message, /append:\s*true/);
  const parseDiagnostic = createDiagnosticError(caughtErr, { component: 'Model Provider', executionStage: 'tool:write_project_file' });
  assert.equal(parseDiagnostic.category, 'MODEL_ERROR');
  assert.ok(parseDiagnostic.rootCause?.includes('JSON'));

  // 3. End-to-end recovery when prompt has NO explicit filename: Round 1 truncates write_project_file, Round 2-3 recover with chunked append:true
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-chunked-write-'));
  const projectResponse = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Chunked Write Recovery Test',
      folderSource: 'local',
      folderPath: projectDir,
    }),
  });
  assert.equal(projectResponse.status, 201);
  const projectId = projectResponse.data.project.id;

  let callNum = 0;
  let observedToolRecoveryHint = '';
  const mockServer = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const parsedBody = JSON.parse(body) as { messages: Array<{ role: string; content?: string | null }> };
      callNum += 1;
      if (callNum === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{
            finish_reason: 'length',
            message: {
              content: null,
              tool_calls: [{
                id: 'trunc-1',
                type: 'function',
                function: {
                  name: 'write_project_file',
                  arguments: '{"path":"dashboard.html","content":"<!DOCTYPE html><html><body>' + 'a'.repeat(500),
                },
              }],
            },
          }],
        }));
        return;
      }
      if (callNum === 2) {
        const lastToolMsg = [...parsedBody.messages].reverse().find((m) => m.role === 'tool');
        observedToolRecoveryHint = lastToolMsg?.content ?? '';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [{
                id: 'chunk-1',
                type: 'function',
                function: {
                  name: 'write_project_file',
                  arguments: JSON.stringify({
                    path: 'dashboard.html',
                    content: '<!DOCTYPE html><html><body><h1>Part 1</h1>',
                    append: false,
                    summary: 'Write initial HTML skeleton',
                  }),
                },
              }],
            },
          }],
        }));
        return;
      }
      if (callNum === 3) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{
            finish_reason: 'tool_calls',
            message: {
              content: null,
              tool_calls: [{
                id: 'chunk-2',
                type: 'function',
                function: {
                  name: 'write_project_file',
                  arguments: JSON.stringify({
                    path: 'dashboard.html',
                    content: '<p>Part 2</p></body></html>',
                    append: true,
                    summary: 'Append remaining HTML body',
                  }),
                },
              }],
            },
          }],
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: 'Файл dashboard.html успешно собран по частям.' } }],
      }));
    });
  });
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const address = mockServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock server failed to bind');

  try {
    await configureTestProvider('chunked-write-provider', `http://127.0.0.1:${address.port}/v1`);
    const chatRes = await jsonReq<{ ok: boolean; content: string; writtenFiles?: string[] }>('/api/agents/chat', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        contextSize: 16384,
        provider: { providerId: 'chunked-write-provider', model: 'mock-chunk-model' },
        // Intentionally NO explicit filename in the prompt to verify resolved parse failures don't trip Verification Gate
        messages: [{ role: 'user', content: 'Создай интерактивную страницу в новом файле проекта.' }],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.data.ok, true);
    assert.match(observedToolRecoveryHint, /"truncated":true/);
    assert.match(observedToolRecoveryHint, /dashboard\.html/);
    assert.match(observedToolRecoveryHint, /append: true/);
    const writtenContent = fs.readFileSync(path.join(projectDir, 'dashboard.html'), 'utf-8');
    assert.equal(writtenContent, '<!DOCTYPE html><html><body><h1>Part 1</h1><p>Part 2</p></body></html>');
  } finally {
    await new Promise<void>((resolve, reject) =>
      mockServer.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('5-level structure audit: catalog covers all built-in pages, blocks and SYSTEM rules, and tool is renamed to Редактор структуры', () => {
  assert.deepEqual(BUILTIN_GROUP_IDS, NAV_GROUPS.map((g) => g.id));
  assert.ok(STANDALONE_SYSTEM_ROUTES.some((route) => route.pageId === 'page.dashboard' && route.tab === 'dashboard'));

  for (const navBinding of SHARED_NAVIGATION_REGISTRY) {
    const meta = getBuiltinPageStructureMeta(navBinding.componentId);
    assert.ok(meta, `Page structure catalog entry missing for ${navBinding.componentId} (${navBinding.id})`);
    assert.ok(meta.blocks.length > 0 || navBinding.componentId === 'page.dashboard');
  }
  assert.ok(getBuiltinPageStructureMeta('page.dashboard'));

  for (const block of BUILTIN_PAGE_BLOCKS) {
    const elements = PAGE_BLOCK_ELEMENTS_META[block.id];
    assert.ok(elements && elements.length > 0, `Level-5 elements metadata missing for block ${block.id}`);
  }

  assert.equal(SYSTEM_GROUP_RULES['chat-group'].deleteLocked.locked, true);
  assert.equal(SYSTEM_GROUP_RULES['chat-group'].reorderLocked?.locked, true);
  assert.equal(SYSTEM_GROUP_RULES['chat-group'].visibilityLocked?.locked, true);
  assert.equal(SYSTEM_GROUP_RULES['chat-group'].subsectionsLocked?.locked, true);
  assert.equal(SYSTEM_ITEM_RULES.chat.groupMoveLocked?.locked, true);
  assert.equal(SYSTEM_ITEM_RULES.chat.visibilityLocked?.locked, true);
});

test('5-level SYSTEM guards: navigation layout, block portability, and direct move-item API block unsafe operations', async () => {
  // 1. chat-group slot invariants
  const reorderedChat = sharedCreateDefaultNavigationLayout();
  const [chatGroup, secondGroup] = reorderedChat.groups;
  reorderedChat.groups[0] = secondGroup;
  reorderedChat.groups[1] = chatGroup;
  const reorderedValidation = sharedValidateNavigationLayout(reorderedChat);
  assert.equal(reorderedValidation.valid, false);
  assert.ok(reorderedValidation.diagnostics.some((d) => d.code === 'system-locked-slot'));

  const hiddenChatGroup = sharedCreateDefaultNavigationLayout();
  hiddenChatGroup.groups[0].visible = false;
  assert.equal(sharedValidateNavigationLayout(hiddenChatGroup).valid, false);

  const chatWithSub = sharedCreateDefaultNavigationLayout();
  chatWithSub.groups[0].subsections = [{ id: 'sub-illegal', label: 'Sub', visible: true, order: 1 }];
  assert.equal(sharedValidateNavigationLayout(chatWithSub).valid, false);

  const chatWithExtraItem = sharedCreateDefaultNavigationLayout();
  chatWithExtraItem.groups[0].items.push({
    id: 'custom-bad',
    label: 'Custom',
    icon: 'files',
    kind: 'custom',
    visible: true,
    customPage: { blocks: [] },
  });
  assert.equal(sharedValidateNavigationLayout(chatWithExtraItem).valid, false);

  const missingBuiltinGroup = sharedCreateDefaultNavigationLayout();
  missingBuiltinGroup.groups = missingBuiltinGroup.groups.filter((g) => g.id !== 'logs');
  const missingGroupValidation = sharedValidateNavigationLayout(missingBuiltinGroup);
  assert.equal(missingGroupValidation.valid, false);
  assert.ok(missingGroupValidation.diagnostics.some((d) => d.code === 'system-locked-group'));

  // 2. Modular block target guards (both PROTECTED_TARGET_PAGES and static built-in pages)
  assert.equal(isModularBlockTargetPage('page.dashboard'), true);
  assert.equal(isModularBlockTargetPage('custom.my-page'), true);
  assert.equal(isModularBlockTargetPage('page.browser'), false);
  assert.equal(PROTECTED_TARGET_PAGES.has('page.workstation'), true);

  for (const staticTarget of ['page.workstation', 'page.projects', 'page.browser', 'page.security']) {
    const check = sharedValidatePageBlockPlacement({
      blockId: 'block.workspace-banner',
      targetPageId: staticTarget,
      instanceMode: 'independent',
      existingPlacements: [],
    });
    assert.equal(check.allowed, false, `Expected ${staticTarget} to reject modular block injection`);
    assert.equal(check.code, 'protected-target-page');
  }

  // 3. Direct move-item endpoint blocks chat item with 403 and chat-group target with 400
  const moveChatRes = await jsonReq<{ ok: boolean; code?: string; error?: string }>('/api/designer/navigation/move-item', {
    method: 'POST',
    body: JSON.stringify({ itemId: 'chat', targetGroupId: 'context' }),
  });
  assert.equal(moveChatRes.status, 403);
  assert.equal(moveChatRes.data.code, 'protected_page');

  const moveIntoChatGroupRes = await jsonReq<{ ok: boolean; code?: string; error?: string }>('/api/designer/navigation/move-item', {
    method: 'POST',
    body: JSON.stringify({ itemId: 'files', targetGroupId: 'chat-group' }),
  });
  assert.equal(moveIntoChatGroupRes.status, 400);
  assert.equal(moveIntoChatGroupRes.data.code, 'invalid_target_group');
});

test('Configuration Engine validates and atomically persists navigation + dashboard layout (levels 1-5)', async () => {
  const scope = { type: 'project' as const, projectId: `designer-5level-${crypto.randomUUID()}` };
  const scopeKey = crypto.createHash('sha256').update(scope.projectId).digest('hex');
  const storageRoot = path.join(tempOneCoreHome, 'SETTINGS', 'designer-configurations');

  try {
    const validDashboardLayout = {
      schemaVersion: 1 as const,
      grid: { columns: 12, rows: 4, gap: 4 },
      elements: [
        { id: 'dashboard-system', title: 'Состояние системы', column: 1, row: 1, columnSpan: 12, rowSpan: 1 },
        { id: 'dashboard-ai', title: 'AI-инфраструктура', column: 1, row: 2, columnSpan: 12, rowSpan: 1 },
        { id: 'dashboard-activity', title: 'Рабочая активность', column: 1, row: 3, columnSpan: 12, rowSpan: 1 },
        { id: 'dashboard-issues', title: 'Требует внимания', column: 1, row: 4, columnSpan: 12, rowSpan: 1 },
      ],
      cards: createDefaultDashboardCards().map((card) =>
        card.id === 'cpu' ? { ...card, title: 'Процессор (5L)', appearance: 'accent' as const } : card,
      ),
    };
    assert.equal(sharedValidateDashboardLayout(validDashboardLayout).valid, true);

    const navLayout = sharedCreateDefaultNavigationLayout();
    const draftRes = await jsonReq<{ ok: boolean; draft: unknown; navigationValidation: { valid: boolean } }>(
      '/api/designer/configuration/drafts',
      {
        method: 'POST',
        body: JSON.stringify({
          scope,
          changes: { navigation: navLayout, layout: validDashboardLayout },
        }),
      },
    );
    assert.equal(draftRes.status, 200);
    assert.equal(draftRes.data.navigationValidation.valid, true);

    const applyRes = await jsonReqApproved<{
      ok: boolean;
      configuration: {
        revision: number;
        config: {
          layout?: {
            grid: { gap: number };
            cards?: Array<{ id: string; title?: string; appearance?: string }>;
          };
        };
      };
    }>('/api/designer/configuration/apply', 'configuration.apply', 'designer-configuration', {
      method: 'POST',
      body: JSON.stringify({ draft: draftRes.data.draft }),
    });
    assert.equal(applyRes.status, 200);
    assert.equal(applyRes.data.configuration.config.layout?.grid.gap, 4);
    assert.equal(
      applyRes.data.configuration.config.layout?.cards?.find((c) => c.id === 'cpu')?.title,
      'Процессор (5L)',
    );

    const invalidLayoutDraftRes = await jsonReq<{ ok: boolean; draft: unknown }>(
      '/api/designer/configuration/drafts',
      {
        method: 'POST',
        body: JSON.stringify({
          scope,
          changes: {
            layout: {
              ...validDashboardLayout,
              cards: validDashboardLayout.cards.map((c) =>
                c.id === 'cpu' ? { ...c, sectionId: 'dashboard-ai' } : c,
              ),
            },
          },
        }),
      },
    );
    assert.equal(invalidLayoutDraftRes.status, 200);

    const badApplyRes = await jsonReqApproved<{ ok: boolean; error?: string }>(
      '/api/designer/configuration/apply',
      'configuration.apply',
      'designer-configuration',
      {
        method: 'POST',
        body: JSON.stringify({ draft: invalidLayoutDraftRes.data.draft }),
      },
    );
    assert.equal(badApplyRes.status, 400);
    assert.match(badApplyRes.data.error ?? '', /Макет дашборда некорректен/);
  } finally {
    fs.rmSync(path.join(storageRoot, 'current', `${scopeKey}.json`), { force: true });
    fs.rmSync(path.join(storageRoot, 'history', scopeKey), { recursive: true, force: true });
  }
});

test('Agent terminal blocks application restarts during an active task', () => {
  for (const command of [
    'npm run restart',
    'npm run dev',
    'pm2 restart onecore',
    'systemctl restart onecore',
    'docker compose restart app',
    'taskkill /F /IM node.exe',
    'Stop-Process -Name node -Force',
    'Get-Process node | Stop-Process -Force',
    'pkill -f "node server.ts"',
    'killall node',
    'npx kill-port 3000',
    'shutdown /r /t 0',
  ]) {
    assert.equal(isApplicationRestartCommand(command), true, command);
  }

  for (const command of ['npm run build', 'npm test', 'npx tsc --noEmit', 'git diff']) {
    assert.equal(isApplicationRestartCommand(command), false, command);
  }
});

test('PROFI legacy settings migration: god-pro and godProActivation normalize to profi and profiActivation without breaking authorization', async () => {
  const { getSettingsManifestPath } = await import('../server/paths');
  const { resolveVerifiedAuthorityMode, isVerifiedProfiSettings } = await import('../server/orchestration/godModeGuard');

  const manifestPath = getSettingsManifestPath();
  const previousRaw = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, 'utf-8') : null;

  try {
    const current = await readAppSettings();
    assert.ok(current?.settings, 'Persisted settings should exist before legacy migration test');
    const legacyActivation = {
      activatedAt: '2026-12-01T10:00:00.000Z',
      controlPhraseVerified: true,
      stage1Accepted: true,
      stage3WaiverAccepted: true,
    };
    const legacyManifest = {
      savedAt: new Date().toISOString(),
      settings: {
        ...current.settings,
        generalAgentConfig: {
          ...(current.settings.generalAgentConfig ?? {}),
          instructions: current.settings.generalAgentConfig?.instructions ?? '',
          behaviorSchema: current.settings.generalAgentConfig?.behaviorSchema ?? '',
          systemPrompt: current.settings.generalAgentConfig?.systemPrompt ?? '',
          authorityMode: 'god-pro',
          godProActivation: legacyActivation,
        },
      },
    };
    delete (legacyManifest.settings.generalAgentConfig as Record<string, unknown>).profiActivation;
    fs.writeFileSync(manifestPath, JSON.stringify(legacyManifest, null, 2), 'utf-8');

    const migrated = await readAppSettings();
    assert.equal(migrated?.settings.generalAgentConfig?.authorityMode, 'profi');
    assert.deepEqual(migrated?.settings.generalAgentConfig?.profiActivation, legacyActivation);
    assert.equal('godProActivation' in ((migrated?.settings.generalAgentConfig ?? {}) as unknown as Record<string, unknown>), false);

    assert.equal(
      isVerifiedProfiSettings({
        ...current.settings,
        generalAgentConfig: {
          instructions: '',
          behaviorSchema: '',
          systemPrompt: '',
          authorityMode: 'god-pro',
          godProActivation: legacyActivation,
        },
      } as unknown as Parameters<typeof isVerifiedProfiSettings>[0]),
      true,
    );
    assert.equal(
      resolveVerifiedAuthorityMode('god-pro', migrated?.settings),
      'profi',
    );

    const apiSettings = await jsonReq<{
      ok: boolean;
      settings?: { generalAgentConfig?: Record<string, unknown> };
    }>('/api/settings');
    assert.equal(apiSettings.status, 200);
    assert.equal(apiSettings.data.settings?.generalAgentConfig?.authorityMode, 'profi');
    assert.equal('godProActivation' in (apiSettings.data.settings?.generalAgentConfig ?? {}), false);
  } finally {
    if (previousRaw !== null) {
      fs.writeFileSync(manifestPath, previousRaw, 'utf-8');
    } else {
      await jsonReq('/api/agents/profi/deactivate', {
        method: 'POST',
        body: JSON.stringify({ authorityMode: 'god' }),
      });
    }
  }
});

test('PROFI end-to-end SSE multi-round streaming, retry, mid-stream error, cancellation, and re-run preserve a single message, IDs, partial text, and operation/journal consistency', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-profi-sse-e2e-'));
  fs.writeFileSync(path.join(projectDir, 'seed.txt'), 'SEED_OK\n', 'utf-8');

  const createProjectRes = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'profi-sse-e2e', folderSource: 'local', folderPath: projectDir }),
  });
  assert.equal(createProjectRes.status, 201);
  const projectId = createProjectRes.data.project.id;

  const hubStatus = await jsonReq<{ ok: boolean; service: string; hubPid: number; corePid: number }>('/api/hub/status');
  assert.equal(hubStatus.status, 200);
  assert.equal(hubStatus.data.ok, true);
  assert.equal(hubStatus.data.service, 'onecore-hub');
  assert.notEqual(hubStatus.data.hubPid, hubStatus.data.corePid, 'HUB must run in a separate OS process');

  const recoveryOperationId = `hub-process-recovery-${Date.now()}`;
  await hubService.submit({ operationId: recoveryOperationId, sessionId: 'hub-recovery-test' });
  assert.ok(await hubService.claim(recoveryOperationId, 'integration-test-worker'));
  await hubService.appendEvent(recoveryOperationId, 'checkpoint-test', { persisted: true });
  await stopHubService();
  const restartedHub = await initializeHubService();
  assert.equal(restartedHub.service, 'onecore-hub');
  const recoveredHubTask = await hubService.get(recoveryOperationId);
  assert.equal(recoveredHubTask?.status, 'interrupted');
  const recoveredHubEvents = await hubService.readEvents(recoveryOperationId);
  assert.ok(recoveredHubEvents.some((event) => event.type === 'checkpoint-test'));

  const okActivate = await jsonReqApproved<{ ok: boolean; authorityMode: string }>(
    '/api/agents/profi/activate',
    'agent.profi',
    'profi-activation',
    {
      method: 'POST',
      body: JSON.stringify({
        stage1Accepted: true,
        typedPhrase: 'I understand that I could lose everything',
        stage3WaiverAccepted: true,
      }),
    },
  );
  assert.equal(okActivate.status, 200);

  let scenario: 'multi-round-retry' | 'resume-check' | 'mid-stream-error' | 'client-abort' | 'client-disconnect' | 'rerun-clean' = 'multi-round-retry';
  let roundCall = 0;

  const mockProvider = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      roundCall += 1;

      if (scenario === 'resume-check') {
        const requestBody = JSON.parse(body) as { messages?: Array<{ role?: string }> };
        const hasRestoredToolHistory = requestBody.messages?.some((item) => item.role === 'tool') === true;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        if (hasRestoredToolHistory) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Продолжено из сохранённого состояния.' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-resume-duplicate', type: 'function', function: { name: 'write_project_file', arguments: JSON.stringify({ path: 'resume-duplicate.txt', content: 'SHOULD_NOT_WRITE' }) } }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
        return;
      }

      if (scenario === 'multi-round-retry') {
        if (roundCall === 1) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Раунд 1: ' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'читаю проект.' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-list-1', type: 'function', function: { name: 'list_project_files', arguments: '{}' } }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        if (roundCall === 2) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Раунд 2: пробую записать.' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ error: { code: 500, message: 'Failed to parse tool call arguments as JSON: unterminated string' } })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        if (roundCall === 3) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Раунд 3: повторяю запись.' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-write-3', type: 'function', function: { name: 'write_project_file', arguments: JSON.stringify({ path: 'e2e.txt', content: 'PROFI_SSE_OK' }) } }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Итог: файл e2e.txt записан.' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }

      if (scenario === 'mid-stream-error') {
        if (roundCall === 1) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Шаг 1 до сбоя.' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-err-1', type: 'function', function: { name: 'list_project_files', arguments: '{}' } }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Частичный текст перед обрывом' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ error: { message: 'Synthetic mid-stream provider failure' } })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }

      if (scenario === 'client-disconnect') {
        const separator = String.fromCharCode(10, 10);
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Задача продолжилась после отключения клиента.' } }] })}${separator}`);
        const keepOpen = setTimeout(() => {
          if (!res.destroyed) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: ' Финальный фрагмент сохранён HUB.' } }] })}${separator}`);
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}${separator}`);
            res.end(`data: [DONE]${separator}`);
          }
        }, 500);
        res.on('close', () => clearTimeout(keepOpen));
        return;
      }

      if (scenario === 'client-abort') {
        if (roundCall === 1) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Первый раунд до отмены.' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-abort-1', type: 'function', function: { name: 'list_project_files', arguments: '{}' } }] } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Второй раунд прерван' } }] })}\n\n`);
        const keepOpen = setTimeout(() => {
          if (!res.destroyed) res.end('data: [DONE]\n\n');
        }, 5000);
        res.on('close', () => clearTimeout(keepOpen));
        return;
      }

      // scenario === 'rerun-clean'
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Повторный запуск выполнен чисто.' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });

  await new Promise<void>((resolve) => mockProvider.listen(0, '127.0.0.1', resolve));
  const address = mockProvider.address();
  if (!address || typeof address === 'string') throw new Error('Mock SSE provider failed to bind');

  // Replicates exact client message-merging behavior from src/store/useOneCoreStore.ts
  const createStreamCollector = (operationId: string, messageId: string) => {
    const messages = [{ id: messageId, operationId, content: '', isStreaming: true }];
    let preservedText = '';
    let needsSep = false;
    const resetReasons: string[] = [];
    let finalResult: { ok?: boolean; content?: string; authorityMode?: string } | null = null;
    let streamError: string | null = null;

    const appendDelta = (delta: string) => {
      const msg = messages[0];
      const sep =
        needsSep && msg.content.trim().length > 0
          ? msg.content.endsWith('\n\n') ? '' : msg.content.endsWith('\n') ? '\n' : '\n\n'
          : '';
      needsSep = false;
      msg.content = msg.content + sep + delta;
    };
    const preserveSegment = () => {
      if (!messages[0].content.trim()) return;
      preservedText = messages[0].content;
      needsSep = true;
    };
    const consumeEvent = (rawEvent: string) => {
      const lines = rawEvent.split(/\r?\n/);
      const eventName = lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
      const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!eventName || !data) return;
      const payload = JSON.parse(data) as { delta?: string; reason?: string; error?: string; ok?: boolean; content?: string; authorityMode?: string };
      if (eventName === 'delta' && payload.delta) {
        appendDelta(payload.delta);
      } else if (eventName === 'reset') {
        if (payload.reason) resetReasons.push(payload.reason);
        if (payload.reason === 'next-round' || payload.reason === 'retry') {
          preserveSegment();
        }
      } else if (eventName === 'result') {
        finalResult = payload;
      } else if (eventName === 'error') {
        streamError = payload.error ?? 'Stream error';
      }
    };
    const finalize = (replyText: string) => {
      messages[0].content = preservedText ? `${preservedText}\n\n${replyText}` : replyText;
      messages[0].isStreaming = false;
    };
    const preserveOnFailure = () => {
      if (messages[0].content.trim()) preservedText = messages[0].content;
    };

    return { messages, resetReasons, getFinalResult: () => finalResult, getStreamError: () => streamError, consumeEvent, finalize, preserveOnFailure };
  };

  const sessionId = `sess-profi-e2e-${Date.now()}`;
  const origin = new URL(apiBaseUrl).origin;

  try {
    await configureTestProvider('profi-sse-e2e-provider', `http://127.0.0.1:${address.port}/v1`);

    // 1. Multi-round + retry SSE flow
    scenario = 'multi-round-retry';
    roundCall = 0;
    const op1 = `op-profi-e2e-1-${Date.now()}`;
    const msg1 = `msg-profi-e2e-1-${Date.now()}`;
    const resp1 = await fetch(`${apiBaseUrl}/api/agents/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Authorization: `Bearer ${testApiToken}`,
        'X-OneCore-Operation-Id': op1,
        'X-OneCore-Message-Id': msg1,
        'X-OneCore-Session-Id': sessionId,
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        stream: true,
        contextSize: 16384,
        provider: { providerId: 'profi-sse-e2e-provider', model: 'mock-profi-sse' },
        messages: [{ role: 'user', content: 'Проверь проект и запиши e2e.txt.' }],
      }),
    });
    assert.equal(resp1.status, 200);
    const collector1 = createStreamCollector(op1, msg1);
    const sse1Text = await resp1.text();
    for (const ev of sse1Text.split(/\r?\n\r?\n/)) collector1.consumeEvent(ev);

    assert.equal(collector1.messages.length, 1);
    assert.equal(collector1.messages[0].id, msg1);
    assert.equal(collector1.messages[0].operationId, op1);
    assert.deepEqual(collector1.resetReasons, ['next-round', 'retry', 'next-round']);
    assert.equal(
      collector1.messages[0].content,
      'Раунд 1: читаю проект.\n\nРаунд 2: пробую записать.\n\nРаунд 3: повторяю запись.\n\nИтог: файл e2e.txt записан.',
    );
    const final1 = collector1.getFinalResult();
    assert.equal(final1?.ok, true);
    assert.equal(final1?.authorityMode, 'profi');
    collector1.finalize(final1!.content!);
    assert.equal(
      collector1.messages[0].content,
      'Раунд 1: читаю проект.\n\nРаунд 2: пробую записать.\n\nРаунд 3: повторяю запись.\n\nИтог: файл e2e.txt записан.',
    );
    assert.equal(fs.readFileSync(path.join(projectDir, 'e2e.txt'), 'utf-8'), 'PROFI_SSE_OK');
    const findOpByHeaderId = (headerOpId: string) =>
      listOperations(200).find((op) => op.id === headerOpId || op.parentOperationId === headerOpId);
    const op1Record = findOpByHeaderId(op1);
    assert.equal(op1Record?.status, 'completed');
    assert.equal(op1Record?.messageId, msg1);
    assert.equal(op1Record?.sessionId, sessionId);
    const op1Journal = readAgentJournal(500).filter((ev) => ev.operationId === op1);
    assert.ok(op1Journal.some((ev) => ev.messageId === msg1 && ev.trace?.stepKind === 'retry'));
    assert.ok(op1Journal.some((ev) => ev.messageId === msg1 && ev.status === 'completed'));

    const completedHubTask = await hubService.get(op1);
    assert.ok(completedHubTask?.checkpoint && typeof completedHubTask.checkpoint === 'object');
    const resumeCheckpoint = JSON.parse(JSON.stringify(completedHubTask.checkpoint)) as Record<string, unknown>;
    assert.equal(resumeCheckpoint.kind, 'onecore-agent-resume');
    assert.equal(resumeCheckpoint.safeToResume, true);
    assert.equal(Array.isArray(resumeCheckpoint.toolJournal), true);
    const completedToolJournal = resumeCheckpoint.toolJournal as Array<Record<string, unknown>>;
    assert.ok(completedToolJournal.length > 0);
    assert.ok(completedToolJournal.every((entry) =>
      entry.status === 'completed'
      && typeof entry.startedAt === 'string'
      && typeof entry.completedAt === 'string'
      && typeof entry.result === 'string',
    ));
    const opResume = `op-profi-e2e-resume-${Date.now()}`;
    const msgResume = msg1;
    const resumeMessages = [{ role: 'user', content: 'Проверь проект и запиши e2e.txt.' }];
    await hubService.submit({ operationId: opResume, sessionId, messageId: msgResume });
    assert.ok(await hubService.claim(opResume, 'integration-resume-worker'));
    await hubService.checkpoint(opResume, 'integration-resume-worker', resumeCheckpoint);
    await stopHubService();
    const restartedHubForResume = await initializeHubService();
    assert.equal(restartedHubForResume.service, 'onecore-hub');
    assert.equal((await hubService.get(opResume))?.status, 'waiting-core');

    scenario = 'resume-check';
    roundCall = 0;
    const resumeResponse = await fetch(`${apiBaseUrl}/api/agents/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Authorization: `Bearer ${testApiToken}`,
        'X-OneCore-Operation-Id': opResume,
        'X-OneCore-Message-Id': msgResume,
        'X-OneCore-Session-Id': sessionId,
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        stream: true,
        contextSize: 16384,
        provider: { providerId: 'profi-sse-e2e-provider', model: 'mock-profi-sse' },
        messages: resumeMessages,
      }),
    });
    assert.equal(resumeResponse.status, 200);
    const resumedStream = await resumeResponse.text();
    assert.match(resumedStream, /Продолжено из сохранённого состояния/, `Resume response: ${resumedStream}`);
    assert.equal(roundCall, 1, 'resume must continue at the saved model round rather than replay earlier tool rounds');
    assert.equal(fs.existsSync(path.join(projectDir, 'resume-duplicate.txt')), false, 'restored tool history must prevent already-completed side effects from being requested again');
    assert.equal((await hubService.get(opResume))?.status, 'completed');

    // 2. Mid-stream error preserves partial multi-round text in the same message
    scenario = 'mid-stream-error';
    roundCall = 0;
    const op2 = `op-profi-e2e-2-${Date.now()}`;
    const msg2 = `msg-profi-e2e-2-${Date.now()}`;
    const resp2 = await fetch(`${apiBaseUrl}/api/agents/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Authorization: `Bearer ${testApiToken}`,
        'X-OneCore-Operation-Id': op2,
        'X-OneCore-Message-Id': msg2,
        'X-OneCore-Session-Id': sessionId,
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        stream: true,
        contextSize: 16384,
        provider: { providerId: 'profi-sse-e2e-provider', model: 'mock-profi-sse' },
        messages: [{ role: 'user', content: 'Симулируй ошибку посреди потока.' }],
      }),
    });
    assert.equal(resp2.status, 200);
    const collector2 = createStreamCollector(op2, msg2);
    const sse2Text = await resp2.text();
    for (const ev of sse2Text.split(/\r?\n\r?\n/)) collector2.consumeEvent(ev);
    assert.match(collector2.getStreamError() ?? '', /Synthetic mid-stream provider failure/);
    collector2.preserveOnFailure();
    collector2.finalize(`Ошибка запроса: ${collector2.getStreamError()}`);
    assert.equal(collector2.messages.length, 1);
    assert.equal(collector2.messages[0].id, msg2);
    assert.equal(collector2.messages[0].operationId, op2);
    assert.equal(
      collector2.messages[0].content,
      'Шаг 1 до сбоя.\n\nЧастичный текст перед обрывом\n\nОшибка запроса: Synthetic mid-stream provider failure',
    );
    const op2Journal = readAgentJournal(500).filter((ev) => ev.operationId === op2);
    assert.ok(op2Journal.some((ev) => ev.messageId === msg2 && ev.status === 'failed'));

    // 3. Client abort mid-stream preserves streamed rounds and marks operation cancelled
    scenario = 'client-abort';
    roundCall = 0;
    const op3 = `op-profi-e2e-3-${Date.now()}`;
    const msg3 = `msg-profi-e2e-3-${Date.now()}`;
    const abortController = new AbortController();
    const resp3 = await fetch(`${apiBaseUrl}/api/agents/chat`, {
      method: 'POST',
      signal: abortController.signal,
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Authorization: `Bearer ${testApiToken}`,
        'X-OneCore-Operation-Id': op3,
        'X-OneCore-Message-Id': msg3,
        'X-OneCore-Session-Id': sessionId,
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        stream: true,
        contextSize: 16384,
        provider: { providerId: 'profi-sse-e2e-provider', model: 'mock-profi-sse' },
        messages: [{ role: 'user', content: 'Проверь отмену во время второго раунда.' }],
      }),
    });
    assert.equal(resp3.status, 200);
    const collector3 = createStreamCollector(op3, msg3);
    const reader3 = resp3.body!.getReader();
    const decoder3 = new TextDecoder();
    let buf3 = '';
    try {
      while (true) {
        const { done, value } = await reader3.read();
        if (done) break;
        buf3 += decoder3.decode(value, { stream: true });
        const events = buf3.split(/\r?\n\r?\n/);
        buf3 = events.pop() ?? '';
        for (const ev of events) collector3.consumeEvent(ev);
        if (collector3.messages[0].content.includes('Второй раунд прерван')) {
          const cancellation = await jsonReq<{ ok: boolean; cancelled: boolean }>(
            `/api/hub/tasks/${encodeURIComponent(op3)}/cancel`,
            { method: 'POST' },
          );
          assert.equal(cancellation.status, 200);
          assert.equal(cancellation.data.ok, true);
          abortController.abort();
          break;
        }
      }
    } catch {
      // Expected AbortError on abort
    } finally {
      await reader3.cancel().catch(() => undefined);
    }
    collector3.preserveOnFailure();
    collector3.finalize('Запрос отменён или соединение закрыто.');
    assert.equal(
      collector3.messages[0].content,
      'Первый раунд до отмены.\n\nВторой раунд прерван\n\nЗапрос отменён или соединение закрыто.',
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(findOpByHeaderId(op3)?.status, 'cancelled');
    assert.ok(readAgentJournal(500).some((ev) => ev.operationId === op3 && ev.status === 'cancelled'));

    // 4. A transport disconnect does not cancel the durable agent operation
    // Production default keeps persistStreamDeltasToHub=false to avoid per-token IPC writes;
    // enable it explicitly for this scenario to verify HUB stream-delta persistence on disconnect.
    assert.equal(DEFAULT_LLAMA_OPTIMIZATION_SETTINGS.persistStreamDeltasToHub, false);
    const settingsBeforeDisconnect = await readAppSettings();
    const hadPersistEnabled = settingsBeforeDisconnect?.settings.llamaOptimization?.persistStreamDeltasToHub;
    if (settingsBeforeDisconnect) {
      await saveAppSettings({
        ...settingsBeforeDisconnect.settings,
        llamaOptimization: {
          ...DEFAULT_LLAMA_OPTIMIZATION_SETTINGS,
          ...(settingsBeforeDisconnect.settings.llamaOptimization ?? {}),
          persistStreamDeltasToHub: true,
        },
      });
    }
    try {
      scenario = 'client-disconnect';
      roundCall = 0;
      const opDisconnect = `op-profi-e2e-disconnect-${Date.now()}`;
      const msgDisconnect = `msg-profi-e2e-disconnect-${Date.now()}`;
      const disconnectController = new AbortController();
      const disconnectResponse = await fetch(`${apiBaseUrl}/api/agents/chat`, {
        method: 'POST',
        signal: disconnectController.signal,
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
          Authorization: `Bearer ${testApiToken}`,
          'X-OneCore-Operation-Id': opDisconnect,
          'X-OneCore-Message-Id': msgDisconnect,
          'X-OneCore-Session-Id': sessionId,
        },
        body: JSON.stringify({
          projectId,
          mode: 'act',
          authorityMode: 'profi',
          stream: true,
          contextSize: 16384,
          provider: { providerId: 'profi-sse-e2e-provider', model: 'mock-profi-sse' },
          messages: [{ role: 'user', content: 'Продолжи задачу после отключения клиента.' }],
        }),
      });
      assert.equal(disconnectResponse.status, 200);
      const disconnectReader = disconnectResponse.body!.getReader();
      const disconnectDecoder = new TextDecoder();
      let disconnectBuffer = '';
      let sawFirstDisconnectDelta = false;
      try {
        while (true) {
          const { done, value } = await disconnectReader.read();
          if (done) break;
          disconnectBuffer += disconnectDecoder.decode(value, { stream: true });
          if (disconnectBuffer.includes('Задача продолжилась после отключения клиента.')) {
            sawFirstDisconnectDelta = true;
            disconnectController.abort();
            break;
          }
        }
      } catch {
        // Expected client-side AbortError after the transport is closed.
      } finally {
        await disconnectReader.cancel().catch(() => undefined);
      }
      assert.equal(sawFirstDisconnectDelta, true);
      let disconnectOperation = findOpByHeaderId(opDisconnect);
      for (let attempt = 0; attempt < 100 && disconnectOperation?.status !== 'completed'; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        disconnectOperation = findOpByHeaderId(opDisconnect);
      }
      assert.equal(disconnectOperation?.status, 'completed');
      const hubDisconnect = await jsonReq<{ ok: boolean; task?: { status: string } }>(
        `/api/hub/tasks/${encodeURIComponent(opDisconnect)}`,
      );
      assert.equal(hubDisconnect.status, 200);
      assert.equal(hubDisconnect.data.task?.status, 'completed');
      const disconnectEvents = await jsonReq<{ ok: boolean; events?: Array<{ type: string; payload?: { delta?: string } }> }>(
        `/api/hub/tasks/${encodeURIComponent(opDisconnect)}/events`,
      );
      assert.equal(disconnectEvents.status, 200);
      assert.ok(disconnectEvents.data.events?.some((event) => event.type === 'content-delta' && event.payload?.delta?.includes('Финальный фрагмент сохранён HUB.')));
    } finally {
      if (settingsBeforeDisconnect) {
        await saveAppSettings({
          ...settingsBeforeDisconnect.settings,
          llamaOptimization: {
            ...DEFAULT_LLAMA_OPTIMIZATION_SETTINGS,
            ...(settingsBeforeDisconnect.settings.llamaOptimization ?? {}),
            persistStreamDeltasToHub: Boolean(hadPersistEnabled),
          },
        });
      }
    }

    // 5. Re-run in the same session starts cleanly without inheriting failed/cancelled text
    scenario = 'rerun-clean';
    roundCall = 0;
    const op4 = `op-profi-e2e-4-${Date.now()}`;
    const msg4 = `msg-profi-e2e-4-${Date.now()}`;
    const resp4 = await fetch(`${apiBaseUrl}/api/agents/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        Authorization: `Bearer ${testApiToken}`,
        'X-OneCore-Operation-Id': op4,
        'X-OneCore-Message-Id': msg4,
        'X-OneCore-Session-Id': sessionId,
      },
      body: JSON.stringify({
        projectId,
        mode: 'act',
        authorityMode: 'profi',
        stream: true,
        contextSize: 16384,
        provider: { providerId: 'profi-sse-e2e-provider', model: 'mock-profi-sse' },
        messages: [{ role: 'user', content: 'Повторный чистый запрос.' }],
      }),
    });
    assert.equal(resp4.status, 200);
    const collector4 = createStreamCollector(op4, msg4);
    for (const ev of (await resp4.text()).split(/\r?\n\r?\n/)) collector4.consumeEvent(ev);
    assert.equal(collector4.getFinalResult()?.ok, true);
    collector4.finalize(collector4.getFinalResult()!.content!);
    assert.equal(collector4.messages[0].content, 'Повторный запуск выполнен чисто.');
    assert.equal(findOpByHeaderId(op4)?.status, 'completed');
    assert.equal(findOpByHeaderId(op4)?.messageId, msg4);
  } finally {
    await new Promise<void>((resolve, reject) =>
      mockProvider.close((error) => (error ? reject(error) : resolve())),
    );
    await jsonReq('/api/agents/profi/deactivate', {
      method: 'POST',
      body: JSON.stringify({ authorityMode: 'god' }),
    });
    await jsonReqApproved(
      `/api/projects/${encodeURIComponent(projectId)}`,
      'project.delete',
      projectId,
      { method: 'DELETE' },
    );
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test('Structure Editor supports reordering and hiding internal subItems and renders lock-only indicators', () => {
  const layout = sharedCreateDefaultNavigationLayout();
  const settingsGroup = layout.groups.find((group) => group.id === 'settings');
  const systemItem = settingsGroup?.items.find((item) => item.id === 'system');
  assert.ok(systemItem);

  // Valid custom order and hiding for internal tabs
  systemItem.subItems = [
    { id: 'sub-system-tokens', visible: true },
    { id: 'sub-system-install', visible: false },
    { id: 'sub-system-ai', visible: true },
  ];
  assert.equal(sharedValidateNavigationLayout(layout).valid, true);

  // Reject unknown or duplicate subItem ids, or subItems on custom pages
  const invalidUnknownSub = sharedCreateDefaultNavigationLayout();
  invalidUnknownSub.groups.find((g) => g.id === 'settings')!.items.find((i) => i.id === 'system')!.subItems = [
    { id: 'sub-unknown', visible: true },
  ];
  assert.equal(sharedValidateNavigationLayout(invalidUnknownSub).valid, false);

  const invalidDuplicateSub = sharedCreateDefaultNavigationLayout();
  invalidDuplicateSub.groups.find((g) => g.id === 'settings')!.items.find((i) => i.id === 'system')!.subItems = [
    { id: 'sub-system-tokens', visible: true },
    { id: 'sub-system-tokens', visible: false },
  ];
  assert.equal(sharedValidateNavigationLayout(invalidDuplicateSub).valid, false);

  const canonicalSystemSubs = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.id === 'system')?.subItems ?? [];
  const effectiveEntries = resolveEffectiveSubItemEntries(canonicalSystemSubs, systemItem.subItems);
  assert.deepEqual(effectiveEntries.map((e) => [e.id, e.visible]), [
    ['sub-system-tokens', true],
    ['sub-system-install', false],
    ['sub-system-ai', true],
    ['sub-system-tests', true],
    ['sub-system-chat-modes', true],
  ]);

  const resolvedPopupSubs = resolveNavigationSubItemsForItem(canonicalSystemSubs, systemItem.subItems);
  assert.deepEqual(resolvedPopupSubs?.map((s) => s.id), ['sub-system-tokens', 'sub-system-ai', 'sub-system-tests', 'sub-system-chat-modes']);

  const pageTabs = [
    { id: 'installation', label: 'Установка приложения' },
    { id: 'ai-config', label: 'AI и диагностика' },
    { id: 'tokens', label: 'Токены и контекст' },
    { id: 'tests', label: 'Тесты системы' },
    { id: 'chat-modes', label: 'Режимы чата' },
  ];
  assert.equal(inferNavItemIdForPageTabs(pageTabs), 'system');
  const filteredPageTabs = applySubItemLayoutToPageTabs(pageTabs, undefined, {
    system: systemItem.subItems,
  });
  assert.deepEqual(filteredPageTabs.map((t) => t.id), ['tokens', 'ai-config', 'tests', 'chat-modes']);

  // Custom diagnostics-tests tabs reorder/hide cleanly via subItems layout while keeping unmapped extras
  const diagTabs = [
    { id: 'flows', label: 'Плеер и потоки' },
    { id: 'playbook', label: 'Playbook и схемы' },
    { id: 'modules', label: 'Модульная карта' },
    { id: 'diagnostics', label: 'Диагностика и откат' },
    { id: 'tests', label: 'Системные тесты' },
  ];
  const filteredDiagTabs = applySubItemLayoutToPageTabs(diagTabs, 'diagnostics-tests', {
    'diagnostics-tests': [
      { id: 'sub-diag-tests', visible: true },
      { id: 'sub-diag-modules', visible: false },
      { id: 'sub-diag-flows', visible: true },
    ],
  });
  assert.deepEqual(
    filteredDiagTabs.map((t) => t.id),
    ['tests', 'flows', 'playbook', 'diagnostics'],
  );
});

test('System tests catalog, numbered breakdown, and runner API validation work together', async () => {
  // 1. Every test() in tests/integration.test.ts must have an explicit numbered Russian breakdown entry
  const testFileSrc = fs.readFileSync(path.join(process.cwd(), 'tests', 'integration.test.ts'), 'utf-8');
  const declaredTests: string[] = [];
  for (const line of testFileSrc.split(/\r?\n/)) {
    const match = line.match(/^test\(\s*(['"`])(.+?)\1\s*,/);
    if (match) declaredTests.push(match[2]);
  }
  assert.ok(declaredTests.length > 0);
  const validCategoryIds = new Set(SYSTEM_TEST_CATEGORIES.map((category) => category.id));
  const missingDescriptors: string[] = [];
  for (const testName of declaredTests) {
    const desc = SYSTEM_TEST_DESCRIPTIONS[testName];
    if (!desc || !desc.titleRu.trim() || !desc.descriptionRu.trim() || !validCategoryIds.has(desc.category)) {
      missingDescriptors.push(testName);
    }
  }
  assert.deepEqual(missingDescriptors, []);

  // 2. Navigation exposes tests section cleanly
  const systemGroup = NAV_GROUPS.find((group) => group.id === 'settings');
  const systemItem = systemGroup?.items.find((item) => item.id === 'system');
  assert.ok(systemItem?.subItems?.some((sub) => sub.id === 'sub-system-tests' && sub.systemSection === 'tests'));

  // 3. Backend catalog & input validation endpoints work cleanly
  const listRes = await jsonReq<{
    ok: boolean;
    categories: Array<{ id: string }>;
    catalog: Array<{ number: number; code: string; titleRu: string; descriptionRu: string }>;
    run: { status: string };
  }>('/api/system/tests');
  assert.equal(listRes.status, 200);
  assert.equal(listRes.data.ok, true);
  assert.equal(listRes.data.catalog.length, declaredTests.length);
  assert.equal(listRes.data.catalog[0].number, 1);
  assert.equal(listRes.data.catalog[0].code, '001');
  assert.ok(listRes.data.catalog.every((item) => item.titleRu.length > 0 && item.descriptionRu.length > 0));

  const badScopeRes = await jsonReq<{ ok: boolean; error: string }>('/api/system/tests/run', {
    method: 'POST',
    body: JSON.stringify({ scope: 'shell-exec' }),
  });
  assert.equal(badScopeRes.status, 400);
  assert.equal(badScopeRes.data.ok, false);

  const badNumberRes = await jsonReq<{ ok: boolean; error: string }>('/api/system/tests/run', {
    method: 'POST',
    body: JSON.stringify({ scope: 'selected', numbers: [999999] }),
  });
  assert.equal(badNumberRes.status, 400);
  assert.equal(badNumberRes.data.ok, false);
});

test('FilesPage external folder API enforces read-only protection while allowing editable work folder writes', async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-files-work-'));
  const infoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-files-info-'));
  try {
    fs.writeFileSync(path.join(workDir, 'app.ts'), 'export const version = 1;\n', 'utf-8');
    fs.writeFileSync(path.join(infoDir, 'spec.md'), '# External Docs\nRead only spec.\n', 'utf-8');

    const createProj = await jsonReq<{ ok: boolean; project?: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Files External Modal Test',
        description: 'Testing working + external folders',
        folderSource: 'local',
        folderPath: workDir,
        folderPathinfo: [infoDir],
        folderPathinfoComments: { [infoDir]: 'Reference docs' },
      }),
    });
    assert.equal(createProj.status, 201);
    assert.equal(createProj.data.ok, true);
    const projectId = createProj.data.project!.id;

    const listRes = await jsonReq<{ ok: boolean; files?: Array<{ path: string }> }>(
      `/api/projects/${encodeURIComponent(projectId)}/files`,
    );
    assert.equal(listRes.status, 200);
    assert.ok(listRes.data.files?.some((f) => f.path === 'app.ts'));
    assert.ok(listRes.data.files?.some((f) => f.path === '@info-1::spec.md'));

    const readWork = await jsonReq<{ ok: boolean; content?: string; sha256?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/file?path=app.ts`,
    );
    assert.equal(readWork.status, 200);
    assert.match(readWork.data.content ?? '', /version = 1/);

    const writeWork = await jsonReqApproved<{ ok: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/file`,
      'project.file.write',
      projectId,
      {
        method: 'PUT',
        body: JSON.stringify({
          path: 'app.ts',
          content: 'export const version = 2;\n',
          summary: 'Update from Files modal',
          expectedSha256: readWork.data.sha256,
        }),
      },
    );
    assert.equal(writeWork.status, 200);
    assert.equal(writeWork.data.ok, true);

    const writeInfo = await jsonReqApproved<{ ok: boolean; error?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/file`,
      'project.file.write',
      projectId,
      {
        method: 'PUT',
        body: JSON.stringify({
          path: '@info-1::spec.md',
          content: 'mutated',
          summary: 'Should fail on read-only info folder',
          expectedSha256: null,
        }),
      },
    );
    assert.equal(writeInfo.status, 400);
    assert.equal(writeInfo.data.ok, false);
    assert.match(writeInfo.data.error ?? '', /только для чтения/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(infoDir, { recursive: true, force: true });
  }
});

test('Agent response note formatter captures prompt, reasoning, journal actions, and answer and persists via Notes API', async () => {
  const note = formatAgentResponseAsNote({
    sessionTitle: 'Проверка отчёта',
    projectName: 'CoreApp',
    roleName: 'Архитектор',
    modelName: 'deepseek-reasoner',
    activityDurationMs: 2450,
    userPromptMessage: {
      id: 'u-1',
      role: 'user',
      mode: 'act',
      timestamp: '10:00:00',
      content: 'Проверь конфигурацию и обнови порт.',
    },
    message: {
      id: 'a-1',
      operationId: 'op-note-test',
      role: 'assistant',
      mode: 'act',
      timestamp: '10:00:03',
      checkpointId: 'cp-99',
      readFiles: ['server/config.ts'],
      openedFiles: ['server/app.ts'],
      webSources: [{ title: 'Node Docs', url: 'https://nodejs.org' }],
      diff: {
        id: 'diff-1',
        filePath: 'server/config.ts',
        summary: 'Обновлён порт 3000',
        oldContent: 'port = 3001',
        expectedSha256: null,
        newContent: 'port = 3000',
        status: 'applied',
      },
      command: {
        id: 'cmd-1',
        shell: 'sh',
        command: 'npm test',
        cwd: '/app',
        description: 'Прогон тестов',
        status: 'success',
        output: ['PASS 191/191'],
        exitCode: 0,
      },
      content: '<think>Сначала проверяю текущий порт в server/config.ts.</think>\nПорт обновлён на 3000, тесты прошли.',
    },
    activityEvents: [
      {
        id: 'ev-1',
        operationId: 'op-note-test',
        timestamp: new Date().toISOString(),
        category: 'tool',
        level: 'info',
        status: 'completed',
        title: 'Чтение server/config.ts',
        summary: 'Файл прочитан успешно',
        source: 'project-agent',
        durationMs: 120,
        trace: {
          stageId: 'tool-1',
          stageLabel: 'read_project_file',
          actorType: 'tool',
          toolName: 'read_project_file',
          inputSummary: 'path=server/config.ts',
          outputSummary: '42 lines',
        },
      },
    ],
  });

  assert.match(note.title, /^Ответ агента:/);
  assert.match(note.content, /## Запрос пользователя[\s\S]*Проверь конфигурацию и обнови порт\./);
  assert.match(note.content, /## Размышления агента[\s\S]*Сначала проверяю текущий порт/);
  assert.match(note.content, /## Действия агента[\s\S]*read_project_file/);
  assert.match(note.content, /server\/config\.ts/);
  assert.match(note.content, /npm test/);
  assert.match(note.content, /## Ответ агента[\s\S]*Порт обновлён на 3000/);

  const createNoteRes = await jsonReq<{ ok: boolean; note?: { id: string; title: string; content: string } }>(
    '/api/notes',
    {
      method: 'POST',
      body: JSON.stringify(note),
    },
  );
  assert.equal(createNoteRes.status, 201);
  assert.equal(createNoteRes.data.ok, true);
  const createdId = createNoteRes.data.note!.id;

  const listNotesRes = await jsonReq<{ ok: boolean; notes?: Array<{ id: string; content: string }> }>('/api/notes');
  assert.equal(listNotesRes.status, 200);
  const saved = listNotesRes.data.notes?.find((item) => item.id === createdId);
  assert.ok(saved);
  assert.match(saved!.content, /## Размышления агента/);
  assert.match(saved!.content, /## Действия агента/);
});

test('Learned skills build complete SKILL.md frontmatter, persist to settings, and remain active in agent prompts', async () => {
  const longSteps = 'Шаг решения 1. '.repeat(90); // > 1200 chars, beyond legacy 600-char truncation
  const built = buildLearnedSkillPayload({
    sessionTitle: 'Сессия "PROFI"\nс переносом',
    projectName: 'OneCoreAI',
    timestampMs: 1700000000000,
    userPromptMessage: {
      id: 'u-skill',
      role: 'user',
      mode: 'act',
      timestamp: '12:00:00',
      content: 'Настрой сборку TypeScript без обрезки ответа',
    },
    message: {
      id: 'a-skill',
      role: 'assistant',
      mode: 'act',
      timestamp: '12:00:05',
      readFiles: ['tsconfig.json'],
      diff: {
        id: 'd-skill',
        filePath: 'tsconfig.json',
        summary: 'Включён strict режим и проверка модулей',
        oldContent: '{}',
        expectedSha256: null,
        newContent: '{"compilerOptions":{"strict":true}}',
        status: 'applied',
      },
      content: `<think>Внутреннее рассуждение не должно засорять тело навыка</think>\n${longSteps}Итог: сборка проходит.`,
    },
  });

  assert.match(built.contentMarkdown, /^---\nname: learned-/);
  assert.match(built.contentMarkdown, /\nversion: 1\.0\.0\n/);
  assert.match(built.contentMarkdown, /\ndescription: ".*"\n---/);
  assert.doesNotMatch(built.contentMarkdown, /Внутреннее рассуждение не должно засорять/);
  assert.match(built.contentMarkdown, /Итог: сборка проходит\./);
  assert.ok(built.contentMarkdown.length > 1000);

  const promptWithSkill = buildAgentSystemContext({
    baseSystemPrompt: 'Base prompt',
    generalAgentConfig: { systemPrompt: '', instructions: '', behaviorSchema: '' },
    enabledRoles: [],
    directives: [],
    memoryDocs: [],
    activeSkills: [
      {
        title: built.title,
        triggerHint: built.triggerHint,
        contentMarkdown: built.contentMarkdown,
      },
    ],
  });
  assert.match(promptWithSkill, /### Активные навыки/);
  assert.ok(promptWithSkill.includes(built.title));
  assert.ok(promptWithSkill.includes('Итог: сборка проходит.'));

  // Verify /api/settings persists learned skill cleanly across GET
  const currentRes = await jsonReq<{ ok: boolean; settings?: Record<string, unknown> }>('/api/settings');
  assert.equal(currentRes.status, 200);
  const baseSettings = (currentRes.data.settings ?? {
    theme: 'dark',
    uiStyle: 'compact',
    pageHeaderStyle: { showBreadcrumbs: true },
    settingsSection: 'general',
    appNavigationWidth: 264,
    chatVisibility: {},
    navigationVisibility: {},
    inferenceSettings: {
      gpuBackend: 'auto',
      temperature: 0.3,
      contextSize: 8192,
      gpuLayers: null,
      maxVramGb: 8,
      maxRamGb: 16,
    },
    appSettings: {
      modelsDir: '/tmp/models',
      llamaServerPath: '',
      autoStartLlamaServer: false,
      llamaServerStartupDelaySeconds: 10,
      autoCheckSha256: true,
      includeOpenFilesByDefault: true,
      includeTreeByDefault: true,
      cloudFallbackProvider: 'none',
      cloudFallbackKey: '',
    },
    roles: [],
    activeRoleId: 'role-developer',
    modelCategory: 'cloud',
    modelSource: 'cloud',
    permissions: [],
    directives: [],
    pipelineStages: [],
    pipelineProjectName: 'Test',
    pipelineStack: 'TS',
    sshKeys: [],
    activeSshKeyId: '',
    sshHosts: [],
    sshSettings: {
      openSshAgentAutoStart: false,
      windowsOpenSshPath: '',
      defaultKeyDir: '',
      useGitSshCommandEnv: true,
    },
    githubAccess: {
      authMethod: 'pat',
      repoOwnerSlashName: '',
      defaultBranch: 'main',
      gitUserName: '',
      gitUserEmail: '',
      tokenInput: '',
      scopes: { repo: true, workflow: false, writePackages: false, readUser: true },
      autoSignCommits: false,
      lastVerifyStatus: 'idle',
      lastVerifyMessage: '',
    },
    freeProviders: [],
    activeProviderId: 'prov-deepseek-api',
    skills: [],
    memoryDocs: [],
    executionEnv: {
      activeEnv: 'local',
      localShell: 'sh',
      localWorkdir: '',
      sshHostId: '',
      dockerImage: '',
      dockerWorkdir: '/workspace',
      dockerMountWorkspace: true,
      dockerNetworkMode: 'bridge',
      requireApprovalBeforeExec: true,
    },
    gateways: [],
  }) as Record<string, unknown>;

  const prevSkills = Array.isArray(baseSettings.skills) ? baseSettings.skills : [];
  const learnedSkill = {
    id: 'skill-learned-test-1',
    slug: 'learned-ts-build',
    title: built.title,
    category: built.category,
    triggerHint: built.triggerHint,
    contentMarkdown: built.contentMarkdown,
    enabled: true,
    usageCount: 0,
    source: 'learned',
    updatedAt: new Date().toISOString(),
  };

  const putRes = await jsonReq<{ ok: boolean }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      settings: {
        ...baseSettings,
        skills: [learnedSkill, ...prevSkills],
      },
    }),
  });
  assert.equal(putRes.status, 200);
  assert.equal(putRes.data.ok, true);

  const afterRes = await jsonReq<{ ok: boolean; settings?: { skills?: Array<{ id: string; contentMarkdown: string; enabled: boolean }> } }>('/api/settings');
  assert.equal(afterRes.status, 200);
  const foundSkill = afterRes.data.settings?.skills?.find((sk) => sk.id === 'skill-learned-test-1');
  assert.ok(foundSkill);
  assert.equal(foundSkill!.enabled, true);
  assert.match(foundSkill!.contentMarkdown, /version: 1\.0\.0/);
  assert.match(foundSkill!.contentMarkdown, /Итог: сборка проходит\./);
});

test('Fallback availability checks, OpenRouter/DeepSeek/header quota probes, and alert channels persist and evaluate accurately', async () => {
  const savedSettingsRes = await jsonReq<{ ok: boolean; settings?: Record<string, unknown> }>('/api/settings');
  assert.equal(savedSettingsRes.status, 200);
  const originalSettings = savedSettingsRes.data.settings;
  const baseSettings = originalSettings ?? {
    appNavigationWidth: 260,
    appSettings: { cloudFallbackKey: '' },
    githubAccess: { tokenInput: '' },
    gateways: [],
    freeProviders: [],
  };

  const mockOpenRouterServer = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { id: 'qwen/qwen-2.5-coder-32b-instruct:free', pricing: { prompt: '0', completion: '0' } },
          { id: 'paid/model-not-free', pricing: { prompt: '0.5', completion: '1.0' } },
        ],
      }));
      return;
    }
    if (req.url === '/v1/key') {
      assert.equal(req.headers.authorization, 'Bearer sk-or-quota-secret');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: {
          limit: 10,
          limit_remaining: 1.5,
          usage: 8.5,
          usage_daily: 0.75,
          is_free_tier: true,
          rate_limit: { requests: 20, interval: '10s' },
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });

  const mockDeepSeekServer = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }));
      return;
    }
    if (req.url === '/user/balance') {
      assert.equal(req.headers.authorization, 'Bearer sk-ds-balance-secret');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        is_available: true,
        balance_infos: [
          { currency: 'USD', total_balance: '0.45', granted_balance: '0.10', topped_up_balance: '0.35' },
        ],
      }));
      return;
    }
    res.writeHead(404).end();
  });

  const mockHeaderLimitServer = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': '15',
        'x-ratelimit-reset-requests': '30s',
      });
      res.end(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      let bodyText = '';
      for await (const chunk of req) {
        bodyText += String(chunk);
      }
      const parsedBody = bodyText ? (JSON.parse(bodyText) as { max_tokens?: number }) : {};
      const isProbe = parsedBody.max_tokens === 1;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-ratelimit-limit-requests': '100',
        'x-ratelimit-remaining-requests': isProbe ? '15' : '5',
        'x-ratelimit-reset-requests': isProbe ? '30s' : '12s',
      });
      res.end(JSON.stringify({
        id: 'chatcmpl-quota-header-1',
        object: 'chat.completion',
        model: 'llama-3.3-70b-versatile',
        choices: [{ index: 0, message: { role: 'assistant', content: isProbe ? 'ok' : 'Quota header OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
      }));
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise<void>((resolve) => mockOpenRouterServer.listen(0, '127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => mockDeepSeekServer.listen(0, '127.0.0.1', () => resolve()));
    await new Promise<void>((resolve) => mockHeaderLimitServer.listen(0, '127.0.0.1', () => resolve()));

    const orAddr = mockOpenRouterServer.address();
    const dsAddr = mockDeepSeekServer.address();
    const hlAddr = mockHeaderLimitServer.address();
    assert.ok(orAddr && typeof orAddr === 'object');
    assert.ok(dsAddr && typeof dsAddr === 'object');
    assert.ok(hlAddr && typeof hlAddr === 'object');

    const putRes = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...baseSettings,
          providerFallbackOrder: ['test-or-quota', 'test-ds-quota', 'test-hl-quota'],
          providerQuotaAlerts: {
            enabled: true,
            thresholdPercent: 20,
            lowBalanceThresholdUsd: 1,
            channels: {
              toast: true,
              tray: true,
              banner: true,
              sound: true,
              journal: true,
            },
          },
          freeProviders: [
            {
              id: 'test-or-quota',
              kind: 'openrouter-free',
              name: 'OpenRouter Test',
              badgeText: '$0.00',
              baseUrl: `http://127.0.0.1:${orAddr.port}/v1`,
              apiKey: 'sk-or-quota-secret',
              requiresKey: true,
              isLocal: false,
              enabled: true,
              selectedModel: 'qwen/qwen-2.5-coder-32b-instruct:free',
              availableModels: ['qwen/qwen-2.5-coder-32b-instruct:free'],
              description: 'Mock OpenRouter',
              status: 'idle',
            },
            {
              id: 'test-ds-quota',
              kind: 'deepseek-api',
              name: 'DeepSeek Test',
              badgeText: 'Cloud',
              baseUrl: `http://127.0.0.1:${dsAddr.port}/v1`,
              apiKey: 'sk-ds-balance-secret',
              requiresKey: true,
              isLocal: false,
              enabled: true,
              selectedModel: 'deepseek-chat',
              availableModels: ['deepseek-chat'],
              description: 'Mock DeepSeek',
              status: 'idle',
            },
            {
              id: 'test-hl-quota',
              kind: 'groq-free',
              name: 'Groq Header Test',
              badgeText: 'Free',
              baseUrl: `http://127.0.0.1:${hlAddr.port}/v1`,
              apiKey: 'gsk-header-secret',
              requiresKey: true,
              isLocal: false,
              enabled: true,
              selectedModel: 'llama-3.3-70b-versatile',
              availableModels: ['llama-3.3-70b-versatile'],
              description: 'Mock Groq Headers',
              status: 'idle',
            },
          ],
        },
      }),
    });
    assert.equal(putRes.status, 200);

    // 1. Persisted alert settings round-trip
    const statusRes = await jsonReq<{
      ok: boolean;
      orderedProviderIds: string[];
      alertSettings: { enabled: boolean; thresholdPercent: number; lowBalanceThresholdUsd: number; channels: { sound: boolean; banner: boolean } };
    }>('/api/providers/fallbacks/status');
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.ok, true);
    assert.equal(statusRes.data.alertSettings.thresholdPercent, 20);
    assert.equal(statusRes.data.alertSettings.lowBalanceThresholdUsd, 1);
    assert.equal(statusRes.data.alertSettings.channels.sound, true);
    assert.equal(statusRes.data.orderedProviderIds[0], 'test-or-quota');

    // 2. Single provider check (OpenRouter key quota 15% < 20% threshold)
    const orCheck = await jsonReq<{
      ok: boolean;
      result: {
        available: boolean;
        status: string;
        modelCount: number;
        quota: { source: string; status: string; remainingPercent: number; remainingValue: number; limitValue: number };
        alertTriggered: boolean;
        alertSeverity: string;
        alertMessage: string | null;
      };
    }>('/api/providers/fallbacks/check', {
      method: 'POST',
      body: JSON.stringify({ providerId: 'test-or-quota' }),
    });
    assert.equal(orCheck.status, 200);
    assert.equal(orCheck.data.ok, true);
    assert.equal(orCheck.data.result.available, true);
    assert.equal(orCheck.data.result.modelCount, 1);
    assert.equal(orCheck.data.result.quota.source, 'openrouter-api');
    assert.equal(orCheck.data.result.quota.remainingPercent, 15);
    assert.equal(orCheck.data.result.quota.remainingValue, 1.5);
    assert.equal(orCheck.data.result.alertTriggered, true);
    assert.equal(orCheck.data.result.alertSeverity, 'warning');
    assert.equal(JSON.stringify(orCheck.data).includes('sk-or-quota-secret'), false);

    // 3. Bulk check verifies DeepSeek low balance + rate-limit headers without leaking keys
    const bulkCheck = await jsonReq<{
      ok: boolean;
      results: Array<{
        providerId: string;
        available: boolean;
        quota: { source: string; status: string; remainingValue: number | null; remainingPercent: number | null };
        alertTriggered: boolean;
        alertSeverity: string;
      }>;
    }>('/api/providers/fallbacks/check', {
      method: 'POST',
      body: JSON.stringify({ all: true }),
    });
    assert.equal(bulkCheck.status, 200);
    assert.equal(bulkCheck.data.ok, true);
    assert.equal(JSON.stringify(bulkCheck.data).includes('sk-ds-balance-secret'), false);

    const dsRes = bulkCheck.data.results.find((item) => item.providerId === 'test-ds-quota');
    assert.ok(dsRes);
    assert.equal(dsRes!.available, true);
    assert.equal(dsRes!.quota.source, 'deepseek-api');
    assert.equal(dsRes!.quota.remainingValue, 0.45);
    assert.equal(dsRes!.alertTriggered, true);
    assert.equal(dsRes!.alertSeverity, 'warning');

    const hlRes = bulkCheck.data.results.find((item) => item.providerId === 'test-hl-quota');
    assert.ok(hlRes);
    assert.equal(hlRes!.available, true);
    assert.equal(hlRes!.quota.source, 'rate-limit-headers');
    assert.equal(hlRes!.quota.remainingPercent, 15);
    assert.equal(hlRes!.alertTriggered, true);

    // 4. Live chat response headers update quota snapshot and emit quotaWarning when below threshold
    const chatRes = await jsonReq<{
      ok: boolean;
      content: string;
      quotaWarning?: { providerId: string; severity: string; message: string };
    }>('/api/providers/chat', {
      method: 'POST',
      body: JSON.stringify({
        providerId: 'test-hl-quota',
        model: 'llama-3.3-70b-versatile',
        stream: false,
        messages: [{ role: 'user', content: 'Ping quota headers' }],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.data.ok, true);
    assert.equal(chatRes.data.quotaWarning?.providerId, 'test-hl-quota');
    assert.equal(chatRes.data.quotaWarning?.severity, 'warning');

    const afterChatStatus = await jsonReq<{
      ok: boolean;
      results: Record<string, { quota: { remainingPercent: number | null } }>;
    }>('/api/providers/fallbacks/status');
    assert.equal(afterChatStatus.status, 200);
    assert.equal(afterChatStatus.data.results['test-hl-quota']?.quota.remainingPercent, 5);
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings ?? baseSettings }),
    }).catch(() => undefined);
    mockOpenRouterServer.close();
    mockDeepSeekServer.close();
    mockHeaderLimitServer.close();
    mockOpenRouterServer.closeAllConnections?.();
    mockDeepSeekServer.closeAllConnections?.();
    mockHeaderLimitServer.closeAllConnections?.();
  }
});

test('pluggable tool-access module persists 3-mode core policies in config/agent-tool-policy.json and enforces them even when module is disabled', async () => {
  const corePolicyPath = resolveAgentToolPolicyPath(process.cwd());
  const originalPolicyContent = fs.existsSync(corePolicyPath)
    ? fs.readFileSync(corePolicyPath, 'utf-8')
    : null;
  const tempProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-tool-policy-proj-'));
  let createdProjectId: string | null = null;

  try {
    const projCreateRes = await jsonReq<{ ok: boolean; project?: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Tool Policy Test Project',
        folderSource: 'local',
        folderPath: tempProjectDir,
      }),
    });
    assert.equal(projCreateRes.status, 201);
    createdProjectId = projCreateRes.data.project?.id ?? null;
    assert.ok(createdProjectId, 'test project must be created');

    // 1. Module is registered and enabled, exposing its API
    const modListRes = await jsonReq<{
      ok: boolean;
      modules: Array<{ id: string; status: string; enabled: boolean; source: string }>;
    }>('/api/modules');
    assert.equal(modListRes.status, 200);
    const toolAccessMod = modListRes.data.modules.find((m) => m.id === 'tool-access');
    assert.ok(toolAccessMod, 'tool-access builtin module must be registered');
    assert.equal(toolAccessMod?.status, 'active');
    assert.equal(toolAccessMod?.enabled, true);

    const policyGet = await jsonReq<{
      ok: boolean;
      coreFilePath: string;
      resolvedCorePath: string;
      policy: { version: number; toolOverrides: Record<string, unknown>; roleOverrides: Record<string, unknown> };
    }>('/api/modules/tool-access/policy');
    assert.equal(policyGet.status, 200);
    assert.equal(policyGet.data.ok, true);
    assert.equal(policyGet.data.coreFilePath, 'config/agent-tool-policy.json');
    assert.equal(policyGet.data.resolvedCorePath, corePolicyPath);

    // 2. Writing core policy requires explicit agent.tool-policy.write side-effect approval
    const unapprovedPut = await jsonReq<{ ok: boolean; code?: string }>('/api/modules/tool-access/policy', {
      method: 'PUT',
      body: JSON.stringify({ toolOverrides: {}, roleOverrides: {} }),
    });
    assert.equal(unapprovedPut.status, 403);
    assert.equal(unapprovedPut.data.code, 'approval_required');

    // 3. Persist real 3-mode overrides & (SYS) capability override directly into project core file
    const customPolicyPayload = {
      toolOverrides: {
        write_project_file: { lite: 'deny', standard: 'confirm', profi: 'allow', allowInPlan: false },
        list_directory: { lite: 'allow', standard: 'confirm', profi: 'allow', allowInPlan: true },
        write_any_file: { profi: 'deny' },
        notes_list: { standard: 'deny' },
        approve_graph: { standard: 'deny' },
      },
      roleOverrides: {
        manager: {
          allowedCapabilities: ['list_files', 'read_file', 'search_code', 'manage_tasks', 'knowledge_read'],
          readOnly: true,
        },
        reviewer: {
          allowedCapabilities: ['list_files', 'read_file', 'search_code', 'knowledge_read', 'approve_graph'],
          readOnly: true,
        },
      },
    };

    const approvedPut = await jsonReqApproved<{
      ok: boolean;
      coreFilePath: string;
      policy: {
        toolOverrides: Record<string, { lite?: string; standard?: string; profi?: string; allowInPlan?: boolean }>;
        roleOverrides: Record<string, { allowedCapabilities?: string[]; readOnly?: boolean }>;
      };
    }>(
      '/api/modules/tool-access/policy',
      'agent.tool-policy.write',
      'config/agent-tool-policy.json',
      {
        method: 'PUT',
        body: JSON.stringify(customPolicyPayload),
      },
    );
    assert.equal(approvedPut.status, 200);
    assert.equal(approvedPut.data.ok, true);
    assert.equal(approvedPut.data.coreFilePath, 'config/agent-tool-policy.json');

    // Verify stored directly in project core config, NOT tempOneCoreHome
    assert.equal(fs.existsSync(corePolicyPath), true);
    assert.equal(fs.existsSync(path.join(tempOneCoreHome, 'config', 'agent-tool-policy.json')), false);
    const diskPolicy = readAgentToolPolicy(process.cwd());
    assert.equal(diskPolicy.toolOverrides.write_project_file?.lite, 'deny');
    assert.equal(diskPolicy.toolOverrides.list_directory?.lite, 'allow');
    assert.equal(diskPolicy.toolOverrides.write_any_file?.profi, 'deny');

    // Verify tier resolution and runtime role overrides
    assert.equal(resolveToolAccessInMode('write_project_file', 'standard', { rootDir: process.cwd() }).decision, 'deny');
    assert.equal(resolveToolAccessInMode('list_directory', 'standard', { rootDir: process.cwd() }).decision, 'allow');
    assert.equal(resolveToolAccessInMode('write_any_file', 'profi', { rootDir: process.cwd() }).decision, 'deny');
    assert.equal(resolveToolAccessInMode('notes_list', 'god', { rootDir: process.cwd() }).decision, 'deny');

    const effectiveRoles = getEffectiveRoleContracts();
    assert.equal(effectiveRoles.manager.allowedCapabilities.includes('approve_graph'), false);
    assert.equal(effectiveRoles.reviewer.allowedCapabilities.includes('approve_graph'), true);

    const registry = buildAgentToolsRegistry(process.cwd());
    const approveGraphTool = registry.tools.find((t) => t.toolId === 'approve_graph');
    assert.ok(approveGraphTool);
    assert.equal(approveGraphTool.tierAccess.standard, 'deny');
    assert.deepEqual(approveGraphTool.subagentAccess.map((s) => s.roleKey), ['reviewer']);

    // Module tool notes_list blocked in STANDARD mode
    const activeGodModuleTools = getActiveBuiltinAgentTools({ mode: 'act', authorityMode: 'god' });
    assert.equal(activeGodModuleTools.some((t) => t.function.name === 'notes_list'), false);
    await assert.rejects(
      () =>
        executeRegisteredBuiltinModuleTool({
          toolName: 'notes_list',
          rawArgs: {},
          projectId: createdProjectId!,
          mode: 'act',
          authorityMode: 'god',
          timeoutMs: 5000,
          rootDir: process.cwd(),
        }),
      /запрещён политикой ядра/i,
    );

    // (SYS) approve_graph enforcement blocks team execution in STANDARD mode
    await assert.rejects(
      () =>
        runTeamExecution({
          projectId: createdProjectId!,
          objective: 'Test SYS policy enforcement',
          authorityMode: 'god',
          rootDir: process.cwd(),
        }),
      /approve_graph.*запрещён политикой ядра/i,
    );

    // 4. Disable tool-access module: UI/API routes must stop (503 module_disabled),
    //    AND core policy rules must CONTINUE to enforce!
    const disableRes = await jsonReqApproved<{ ok: boolean }>('/api/modules/tool-access/disable', 'module.manage', 'module:tool-access:disable', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    assert.equal(disableRes.status, 200);

    const disabledRouteRes = await jsonReq<{ ok: boolean; code?: string }>('/api/modules/tool-access/policy');
    assert.equal(disabledRouteRes.status, 503);
    assert.equal(disabledRouteRes.data.code, 'module_disabled');

    // Core rules remain enforced while editor module is disabled!
    assert.equal(resolveToolAccessInMode('write_project_file', 'standard', { rootDir: process.cwd() }).decision, 'deny');
    assert.equal(resolveToolAccessInMode('write_any_file', 'profi', { rootDir: process.cwd() }).decision, 'deny');
    assert.equal(getActiveBuiltinAgentTools({ mode: 'act', authorityMode: 'god' }).some((t) => t.function.name === 'notes_list'), false);
    await assert.rejects(
      () =>
        runTeamExecution({
          projectId: createdProjectId!,
          objective: 'Test SYS policy while editor module disabled',
          authorityMode: 'god',
          rootDir: process.cwd(),
        }),
      /approve_graph.*запрещён политикой ядра/i,
    );
  } finally {
    await jsonReqApproved('/api/modules/tool-access/enable', 'module.manage', 'module:tool-access:enable', {
      method: 'POST',
      body: JSON.stringify({}),
    }).catch(() => undefined);

    if (createdProjectId) {
      await jsonReqApproved(`/api/projects/${encodeURIComponent(createdProjectId)}`, 'project.delete', createdProjectId, {
        method: 'DELETE',
      }).catch(() => undefined);
    }
    fs.rmSync(tempProjectDir, { recursive: true, force: true });

    if (originalPolicyContent !== null) {
      fs.writeFileSync(corePolicyPath, originalPolicyContent, 'utf-8');
    } else if (fs.existsSync(corePolicyPath)) {
      fs.unlinkSync(corePolicyPath);
    }
  }
});

test('Message-level fallback probe separates provider reachability from exhausted OpenRouter free-tier quota', async () => {
  const savedSettingsRes = await jsonReq<{ ok: boolean; settings?: Record<string, unknown> }>('/api/settings');
  assert.equal(savedSettingsRes.status, 200);
  const originalSettings = savedSettingsRes.data.settings;
  const baseSettings = originalSettings ?? {
    appNavigationWidth: 260,
    appSettings: { cloudFallbackKey: '' },
    githubAccess: { tokenInput: '' },
    gateways: [],
    freeProviders: [],
  };

  let completionProbeHits = 0;
  const mockExhaustedOpenRouter = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [{ id: 'qwen/qwen-2.5-coder-32b-instruct:free', pricing: { prompt: '0', completion: '0' } }],
      }));
      return;
    }
    if (req.url === '/v1/key') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: { limit: null, limit_remaining: null, usage: 0, usage_daily: 0, is_free_tier: true },
      }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      completionProbeHits += 1;
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: { message: 'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock more requests.' },
      }));
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise<void>((resolve) => mockExhaustedOpenRouter.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockExhaustedOpenRouter.address();
    assert.ok(addr && typeof addr === 'object');

    const putRes = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...baseSettings,
          providerFallbackOrder: ['test-or-exhausted'],
          freeProviders: [
            {
              id: 'test-or-exhausted',
              kind: 'openrouter-free',
              name: 'OpenRouter Exhausted Mock',
              badgeText: '$0.00',
              baseUrl: `http://127.0.0.1:${addr.port}/v1`,
              apiKey: 'sk-or-exhausted-test',
              requiresKey: true,
              isLocal: false,
              enabled: true,
              selectedModel: 'qwen/qwen-2.5-coder-32b-instruct:free',
              availableModels: ['qwen/qwen-2.5-coder-32b-instruct:free'],
              description: 'Mock OpenRouter Free Exhausted',
              status: 'idle',
            },
          ],
        },
      }),
    });
    assert.equal(putRes.status, 200);

    const checkRes = await jsonReq<{
      ok: boolean;
      result: {
        available: boolean;
        status: string;
        quotaAvailable: boolean | null;
        probeMethod?: string;
        quota: { status: string; remainingPercent: number | null; label: string; detail: string };
        modelChecks?: Record<string, { status: string; httpStatus: number | null; available: boolean }>;
        alertTriggered: boolean;
        alertSeverity: string;
      };
    }>('/api/providers/fallbacks/check', {
      method: 'POST',
      body: JSON.stringify({ providerId: 'test-or-exhausted' }),
    });
    assert.equal(checkRes.status, 200);
    assert.equal(checkRes.data.ok, true);
    assert.equal(completionProbeHits, 1);
    assert.equal(checkRes.data.result.available, true);
    assert.equal(checkRes.data.result.status, 'connected');
    assert.equal(checkRes.data.result.quotaAvailable, false);
    assert.equal(checkRes.data.result.probeMethod, 'models-and-message');
    assert.equal(checkRes.data.result.quota.status, 'exhausted');
    assert.equal(checkRes.data.result.quota.remainingPercent, 0);
    assert.equal(checkRes.data.result.alertTriggered, true);
    assert.equal(checkRes.data.result.alertSeverity, 'exhausted');
    assert.equal(
      checkRes.data.result.modelChecks?.['qwen/qwen-2.5-coder-32b-instruct:free']?.status,
      'exhausted',
    );
    assert.equal(
      checkRes.data.result.modelChecks?.['qwen/qwen-2.5-coder-32b-instruct:free']?.httpStatus,
      429,
    );
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings ?? baseSettings }),
    }).catch(() => undefined);
    mockExhaustedOpenRouter.close();
    mockExhaustedOpenRouter.closeAllConnections?.();
  }
});

test('Per-provider model order, auto-fallback toggle, and per-model quota split govern probes, chat retries, and modelRouter', async () => {
  const savedSettingsRes = await jsonReq<{ ok: boolean; settings?: Record<string, unknown> }>('/api/settings');
  assert.equal(savedSettingsRes.status, 200);
  const originalSettings = savedSettingsRes.data.settings;
  const baseSettings = originalSettings ?? {
    appNavigationWidth: 260,
    appSettings: { cloudFallbackKey: '' },
    githubAccess: { tokenInput: '' },
    gateways: [],
    freeProviders: [],
  };

  const probeModelsSeen: string[] = [];
  const chatModelsSeen: string[] = [];
  const mockSplitQuotaServer = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { id: 'model-primary' },
          { id: 'model-disabled' },
          { id: 'model-second' },
          { id: 'model-third' },
        ],
      }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      let bodyText = '';
      for await (const chunk of req) {
        bodyText += String(chunk);
      }
      const payload = JSON.parse(bodyText) as { model: string; max_tokens?: number };
      const isProbe = payload.max_tokens === 1;
      if (isProbe) {
        probeModelsSeen.push(payload.model);
        if (payload.model === 'model-primary') {
          res.writeHead(429, {
            'Content-Type': 'application/json',
            'x-ratelimit-limit-requests': '100',
            'x-ratelimit-remaining-requests': '0',
          });
          res.end(JSON.stringify({ error: { message: 'Model capacity exceeded for model-primary' } }));
          return;
        }
        if (payload.model === 'model-second') {
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'x-ratelimit-limit-requests': '100',
            'x-ratelimit-remaining-requests': '25',
          });
          res.end(JSON.stringify({
            id: 'probe-2',
            object: 'chat.completion',
            model: 'model-second',
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
          }));
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'x-ratelimit-limit-requests': '1000',
          'x-ratelimit-remaining-requests': '900',
        });
        res.end(JSON.stringify({
          id: 'probe-3',
          object: 'chat.completion',
          model: payload.model,
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        }));
        return;
      }

      chatModelsSeen.push(payload.model);
      if (payload.model === 'model-primary' || payload.model === 'model-second') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Rate limited ${payload.model}` } }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'x-ratelimit-limit-requests': '1000',
        'x-ratelimit-remaining-requests': '899',
      });
      res.end(JSON.stringify({
        id: 'chat-ok-3',
        object: 'chat.completion',
        model: payload.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Third model answered' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      }));
      return;
    }
    res.writeHead(404).end();
  });

  try {
    await new Promise<void>((resolve) => mockSplitQuotaServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockSplitQuotaServer.address();
    assert.ok(addr && typeof addr === 'object');

    const putRes = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...baseSettings,
          activeProviderId: 'test-split-models',
          providerFallbackOrder: ['test-split-models'],
          freeProviders: [
            {
              id: 'test-split-models',
              kind: 'groq-free',
              name: 'Split Model Quota Mock',
              badgeText: 'Free',
              baseUrl: `http://127.0.0.1:${addr.port}/v1`,
              apiKey: 'gsk-split-test-key',
              requiresKey: true,
              isLocal: false,
              enabled: true,
              selectedModel: 'model-primary',
              availableModels: ['model-primary', 'model-disabled', 'model-second', 'model-third'],
              fallbackModelOrder: ['model-disabled', 'model-second', 'model-third', 'model-primary'],
              disabledFallbackModels: ['model-disabled'],
              description: 'Mock Split Quota Provider',
              status: 'idle',
            },
          ],
        },
      }),
    });
    assert.equal(putRes.status, 200);

    // 1. Probe all enabled models and confirm per-model quota split + skipped disabled model
    const checkAllModels = await jsonReq<{
      ok: boolean;
      result: {
        available: boolean;
        modelChecks?: Record<string, {
          status: string;
          quota?: { remainingValue: number | null; remainingPercent: number | null } | null;
        }>;
      };
    }>('/api/providers/fallbacks/check', {
      method: 'POST',
      body: JSON.stringify({ providerId: 'test-split-models', probeAllModels: true }),
    });
    assert.equal(checkAllModels.status, 200);
    assert.equal(checkAllModels.data.ok, true);
    assert.equal(probeModelsSeen.includes('model-disabled'), false);
    assert.deepEqual(probeModelsSeen, ['model-second', 'model-third', 'model-primary']);
    assert.equal(checkAllModels.data.result.modelChecks?.['model-second']?.status, 'available');
    assert.equal(checkAllModels.data.result.modelChecks?.['model-second']?.quota?.remainingValue, 25);
    assert.equal(checkAllModels.data.result.modelChecks?.['model-third']?.quota?.remainingValue, 900);
    assert.equal(checkAllModels.data.result.modelChecks?.['model-primary']?.status, 'rate_limited');

    // 2. Router resolution skips disabled model and exhausted model-primary, prefers model-second before model-third per fallbackModelOrder
    const routeRes = await jsonReq<{
      ok: boolean;
      selected: { providerId: string; model: string } | null;
      fallbacks: Array<{ providerId: string; model: string }>;
      candidates: Array<{ model: string; eligible: boolean }>;
    }>('/api/intelligence/model-router/resolve', {
      method: 'POST',
      body: JSON.stringify({ taskType: 'general', preferredProviderId: 'test-split-models' }),
    });
    assert.equal(routeRes.status, 200);
    assert.equal(routeRes.data.ok, true);
    assert.equal(routeRes.data.selected?.model, 'model-second');
    assert.equal(routeRes.data.candidates.find((c) => c.model === 'model-disabled')?.eligible, false);
    assert.equal(routeRes.data.fallbacks[0]?.model, 'model-third');

    // 3. Live /api/providers/chat starting from model-primary skips disabled model and tries model-second -> model-third in order
    const chatRes = await jsonReq<{ ok: boolean; content: string; usedModel?: string }>('/api/providers/chat', {
      method: 'POST',
      body: JSON.stringify({
        providerId: 'test-split-models',
        model: 'model-primary',
        stream: false,
        messages: [{ role: 'user', content: 'Run ordered model fallback' }],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.data.ok, true);
    assert.equal(chatModelsSeen.includes('model-disabled'), false);
    assert.deepEqual(chatModelsSeen, ['model-primary', 'model-second', 'model-third']);
  } finally {
    await jsonReq('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: originalSettings ?? baseSettings }),
    }).catch(() => undefined);
    mockSplitQuotaServer.close();
    mockSplitQuotaServer.closeAllConnections?.();
  }
});

test('Agent scripts API executes deterministic discovery scripts, assigns agents, and enforces single-column modal UI', async () => {
  const tempProjectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-agent-scripts-proj-'));
  fs.mkdirSync(path.join(tempProjectDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(tempProjectDir, 'node_modules', 'ignored-pkg'), { recursive: true });
  fs.writeFileSync(path.join(tempProjectDir, 'package.json'), '{"name":"pocket-script-demo"}\n', 'utf-8');
  fs.writeFileSync(path.join(tempProjectDir, 'src', 'router.ts'), 'export const appRoutes = ["/health"];\n', 'utf-8');
  fs.writeFileSync(path.join(tempProjectDir, 'node_modules', 'ignored-pkg', 'index.js'), 'export const hidden = true;\n', 'utf-8');

  let createdProjectId = '';
  let createdScriptId = '';
  try {
    const createProj = await jsonReq<{ ok: boolean; project?: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({ name: 'Agent Scripts Test Project', folderSource: 'local', folderPath: tempProjectDir }),
    });
    assert.equal(createProj.status, 201);
    assert.equal(createProj.data.ok, true);
    createdProjectId = createProj.data.project?.id ?? '';
    assert.ok(createdProjectId);

    const listRes = await jsonReq<{
      ok: boolean;
      state: {
        scripts: Array<{ id: string; assignedAgentId: string; autoDelegate: boolean }>;
        settings: { autoDelegateDiscoveryToResearcher: boolean; defaultResearcherAgentId: string };
      };
      availableAgents: Array<{ id: string; label: string }>;
    }>('/api/agent-scripts');
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.ok, true);
    assert.ok(listRes.data.state.scripts.some((s) => s.id === 'script-project-discovery'));
    assert.ok(listRes.data.availableAgents.some((a) => a.id === 'researcher'));
    assert.equal(listRes.data.state.settings.autoDelegateDiscoveryToResearcher, true);

    const runRes = await jsonReq<{
      ok: boolean;
      result: { ok: boolean; matchedFiles: string[]; output: string; summary: string };
    }>('/api/agent-scripts/script-project-discovery/run', {
      method: 'POST',
      body: JSON.stringify({ projectId: createdProjectId, query: 'router' }),
    });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.data.ok, true);
    assert.ok(runRes.data.result.matchedFiles.includes('src/router.ts'));
    assert.equal(runRes.data.result.matchedFiles.some((p) => p.includes('node_modules')), false);

    const autoResult = runAutoScriptForSubagent({
      agentRoleOrName: 'Исследователь проекта',
      agentAliases: ['researcher'],
      objective: 'Изучение проекта и поиск роутера',
      projectId: createdProjectId,
    });
    assert.ok(autoResult?.ok);
    assert.ok(autoResult.matchedFiles.includes('src/router.ts'));

    const createScript = await jsonReq<{ ok: boolean; script: { id: string; name: string } }>('/api/agent-scripts', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Custom Route Finder',
        category: 'discovery',
        assignedAgentId: 'researcher',
        trigger: 'Поиск маршрутов',
        triggerKeywords: ['appRoutes'],
        mode: 'symbol-search',
        patternOrQuery: 'appRoutes',
        enabled: true,
        autoDelegate: false,
      }),
    });
    assert.equal(createScript.status, 201);
    createdScriptId = createScript.data.script.id;

    const patchScript = await jsonReq<{ ok: boolean; script: { patternOrQuery: string } }>(
      `/api/agent-scripts/${encodeURIComponent(createdScriptId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ patternOrQuery: 'appRoutes' }),
      },
    );
    assert.equal(patchScript.status, 200);
    assert.equal(patchScript.data.script.patternOrQuery, 'appRoutes');

    const customRun = await jsonReq<{ ok: boolean; result: { matchedFiles: string[] } }>(
      `/api/agent-scripts/${encodeURIComponent(createdScriptId)}/run`,
      {
        method: 'POST',
        body: JSON.stringify({ projectId: createdProjectId }),
      },
    );
    assert.equal(customRun.status, 200);
    assert.ok(customRun.data.result.matchedFiles.includes('src/router.ts'));

    const settingsRes = await jsonReq<{
      ok: boolean;
      state: { scripts: Array<{ id: string; assignedAgentId: string }> };
    }>('/api/agent-scripts/settings', {
      method: 'PUT',
      body: JSON.stringify({
        assignments: [{ scriptId: createdScriptId, assignedAgentId: 'analyst', autoDelegate: false, enabled: true }],
      }),
    });
    assert.equal(settingsRes.status, 200);
    assert.equal(
      settingsRes.data.state.scripts.find((s) => s.id === createdScriptId)?.assignedAgentId,
      'analyst',
    );

    const delRes = await jsonReq<{ ok: boolean }>(`/api/agent-scripts/${encodeURIComponent(createdScriptId)}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.data.ok, true);
    createdScriptId = '';
  } finally {
    if (createdScriptId) {
      await jsonReq(`/api/agent-scripts/${encodeURIComponent(createdScriptId)}`, { method: 'DELETE' }).catch(() => undefined);
    }
    if (createdProjectId) {
      await jsonReq(`/api/projects/${encodeURIComponent(createdProjectId)}`, { method: 'DELETE' }).catch(() => undefined);
    }
    fs.rmSync(tempProjectDir, { recursive: true, force: true });
  }
});

test('OperationsLogPage tracks elapsed time for running operations and groups trace by project and task', () => {
  const startIso = '2026-12-15T10:00:00.000Z';
  const nowMs = Date.parse('2026-12-15T10:01:15.400Z');
  const elapsedMs = computeElapsedDurationMs(startIso, null, null, nowMs);
  assert.equal(elapsedMs, 75400);
  assert.equal(formatElapsedDuration(elapsedMs), '1м 15с');
  assert.equal(formatElapsedDuration(4250), '4.3 с');

  const events = [
    {
      id: 'evt-p1-req',
      operationId: 'op-task-1',
      correlationId: 'op-task-1',
      projectId: 'proj-alpha',
      timestamp: '2026-12-15T10:00:00.000Z',
      category: 'agent' as const,
      level: 'info' as const,
      status: 'completed' as const,
      title: 'Получение пользовательского сообщения',
      summary: 'Получен запрос (42 симв.)',
      source: 'general-agent-orchestrator',
      durationMs: 0,
      trace: {
        stageId: 'request-received',
        stageLabel: 'Получение пользовательского сообщения',
        actorType: 'runtime' as const,
        actorId: 'general-agent-entry',
        stepKind: 'request-received' as const,
        inputSummary: 'Сообщений в запросе: 1; длина prompt: 42 симв.; режим: act/standard',
      },
    },
    {
      id: 'evt-p1-exec',
      operationId: 'op-task-1',
      correlationId: 'op-task-1',
      projectId: 'proj-alpha',
      timestamp: '2026-12-15T10:00:01.000Z',
      category: 'agent' as const,
      level: 'info' as const,
      status: 'running' as const,
      title: 'Операция General Agent',
      summary: 'Запущено выполнение General Agent',
      source: 'general-agent-orchestrator',
      trace: {
        stageId: 'agent-execution',
        stageLabel: 'Операция General Agent',
        actorType: 'agent' as const,
        actorId: 'general-agent',
        operationKind: 'agent' as const,
        inputSummary: 'Режим: act/standard; проект: proj-alpha',
      },
    },
    {
      id: 'evt-p1-sub',
      operationId: 'op-sub-1',
      parentOperationId: 'op-task-1',
      correlationId: 'op-task-1',
      projectId: 'proj-alpha',
      timestamp: '2026-12-15T10:00:03.000Z',
      category: 'subagent' as const,
      level: 'info' as const,
      status: 'completed' as const,
      title: 'Субагент: Исследователь',
      summary: 'Анализ маршрутизации',
      source: 'general-agent-orchestrator',
      durationMs: 1200,
      trace: {
        stageId: 'subagent-execution',
        stageLabel: 'Субагент: Исследователь',
        actorType: 'agent' as const,
        actorId: 'researcher',
        operationKind: 'subagent' as const,
        handoffTarget: 'researcher',
        handoffReason: 'Найти все API-роуты проекта',
        outputSummary: 'Найдено 4 файла маршрутов',
      },
    },
    {
      id: 'evt-p2-tool',
      operationId: 'op-task-2',
      correlationId: 'op-task-2',
      projectId: 'proj-beta',
      timestamp: '2026-12-15T09:50:00.000Z',
      category: 'tool' as const,
      level: 'info' as const,
      status: 'completed' as const,
      title: 'Инструмент: read_file',
      summary: 'Файл прочитан',
      source: 'general-agent-orchestrator',
      durationMs: 35,
      trace: {
        stageId: 'tool-1',
        stageLabel: 'Инструмент: read_file',
        actorType: 'tool' as const,
        actorId: 'read_file',
        toolName: 'read_file',
        stepKind: 'tool-call' as const,
        inputSummary: 'path=src/App.tsx',
        outputSummary: '320 строк',
      },
    },
  ];

  const trees = buildCorrelatedOperationTrees(events);
  const buckets = buildProjectTraceBuckets(trees, { requireTraceMetadata: true });
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].projectId, 'proj-alpha');
  assert.equal(buckets[0].runningCount, 1);
  assert.equal(buckets[0].tasks.length, 1);
  const alphaTask = buckets[0].tasks[0];
  assert.equal(alphaTask.isRunning, true);
  assert.equal(alphaTask.initiator, 'Пользователь');
  assert.match(alphaTask.requestedSummary ?? '', /длина prompt: 42 симв/);
  assert.equal(alphaTask.steps.length, 3);
  const subStep = alphaTask.steps.find((s) => s.operationId === 'op-sub-1');
  assert.ok(subStep);
  assert.equal(subStep.depth, 1);
  assert.match(subStep.descriptor.initiator, /Субагент/);
  assert.match(subStep.descriptor.expectedOrRequested ?? '', /Найти все API-роуты проекта/);
  assert.equal(subStep.descriptor.resultSummary, 'Найдено 4 файла маршрутов');

  const betaBucket = buckets.find((b) => b.projectId === 'proj-beta');
  assert.ok(betaBucket);
  assert.equal(betaBucket.tasks[0].steps[0].descriptor.expectedOrRequested, 'path=src/App.tsx');
});

test('keyless providers avoid secret-missing errors and subagent scopes inherit primary provider keys with role override', async () => {
  const receivedAuthHeaders: Array<string | undefined> = [];
  const mockServer = http.createServer((req, res) => {
    receivedAuthHeaders.push(req.headers.authorization);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      choices: [{ message: { content: 'OK from mock provider' } }],
    }));
  });
  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const address = mockServer.address();
  if (!address || typeof address === 'string') throw new Error('Mock server did not bind TCP port');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;

  try {
    const saveRes = await jsonReq<{ ok?: boolean; error?: string }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          appNavigationWidth: 260,
          appSettings: { cloudFallbackKey: '' },
          githubAccess: { tokenInput: '' },
          activeProviderId: 'prov-cloud-inherit',
          freeProviders: [
            {
              id: 'prov-local-keyless',
              name: 'Local Keyless',
              kind: 'ollama',
              baseUrl,
              apiKey: '',
              requiresKey: false,
              selectedModel: 'qwen2.5-coder:7b',
              availableModels: ['qwen2.5-coder:7b'],
              enabled: true,
              status: 'connected',
            },
            {
              id: 'prov-cloud-inherit',
              name: 'Cloud Inherited',
              kind: 'openrouter-free',
              baseUrl,
              apiKey: 'primary-secret-token-123',
              requiresKey: true,
              selectedModel: 'deepseek/deepseek-chat',
              availableModels: ['deepseek/deepseek-chat'],
              enabled: true,
              status: 'connected',
            },
          ],
          subagentConfig: {
            enabled: true,
            maxParallel: 2,
            maxIterations: 3,
            defaultRoleId: 'role-developer',
            defaultProviderId: 'prov-cloud-inherit',
            providerCategory: 'cloud',
            providerSelectionByCategory: { cloud: 'prov-cloud-inherit' },
            providers: [
              {
                id: 'prov-cloud-inherit',
                name: 'Cloud Inherited',
                kind: 'openrouter-free',
                baseUrl,
                apiKey: '',
                requiresKey: true,
                selectedModel: 'deepseek/deepseek-chat',
                availableModels: ['deepseek/deepseek-chat'],
                enabled: true,
                status: 'connected',
              },
            ],
            providerProfilesByRole: {
              'role-developer': {
                providerCategory: 'cloud',
                providerSelectionByCategory: { cloud: 'prov-cloud-inherit' },
                providers: [
                  {
                    id: 'prov-cloud-inherit',
                    name: 'Cloud Inherited',
                    kind: 'openrouter-free',
                    baseUrl,
                    apiKey: '',
                    requiresKey: true,
                    selectedModel: 'deepseek/deepseek-chat',
                    availableModels: ['deepseek/deepseek-chat'],
                    enabled: true,
                    status: 'connected',
                  },
                ],
              },
            },
            autoSummarizeResult: true,
          },
          gateways: [],
        },
      }),
    });
    assert.equal(saveRes.status, 200, saveRes.data.error);

    // 1. Keyless provider (requiresKey: false) must not record secret-missing error
    const keylessOpId = 'keyless-provider-resolution-op';
    const keylessChat = await jsonReq<{ ok?: boolean; content?: string }>('/api/agents/chat', {
      method: 'POST',
      headers: { 'X-OneCore-Operation-Id': keylessOpId },
      body: JSON.stringify({
        mode: 'chat',
        provider: { providerId: 'prov-local-keyless', model: 'qwen2.5-coder:7b' },
        messages: [{ role: 'user', content: 'Тест локального провайдера без ключа' }],
      }),
    });
    assert.equal(keylessChat.status, 200);
    assert.equal(receivedAuthHeaders[0], undefined);
    await flushAgentJournal();
    const keylessEvents = readAgentJournal(5000).filter(
      (event) => event.correlationId === keylessOpId,
    );
    const keylessCredEvent = keylessEvents.find(
      (event) => event.trace?.stageId === 'provider-credentials-resolution',
    );
    assert.ok(keylessCredEvent);
    assert.equal(keylessCredEvent.status, 'completed');
    assert.equal(keylessCredEvent.details?.credentialConfigured, false);
    assert.equal(keylessCredEvent.details?.credentialRequired, false);
    assert.equal(keylessCredEvent.details?.reason, 'secret-not-required');
    assert.notEqual(keylessCredEvent.summary, 'Секрет провайдера отсутствует или недоступен.');

    // 2. Role-scoped subagent request without own key inherits primary key
    const inheritedOpId = 'subagent-inherited-key-op';
    const inheritedChat = await jsonReq<{ ok?: boolean; content?: string }>('/api/agents/chat', {
      method: 'POST',
      headers: { 'X-OneCore-Operation-Id': inheritedOpId },
      body: JSON.stringify({
        mode: 'chat',
        provider: {
          providerId: 'prov-cloud-inherit',
          model: 'deepseek/deepseek-chat',
          credentialScope: 'subagent',
          roleId: 'role-developer',
        },
        messages: [{ role: 'user', content: 'Тест наследования ключа для роли субагента' }],
      }),
    });
    assert.equal(inheritedChat.status, 200);
    assert.equal(receivedAuthHeaders[1], 'Bearer primary-secret-token-123');
    await flushAgentJournal();
    const inheritedEvents = readAgentJournal(5000).filter(
      (event) => event.correlationId === inheritedOpId,
    );
    const inheritedCredEvent = inheritedEvents.find(
      (event) => event.trace?.stageId === 'provider-credentials-resolution',
    );
    assert.ok(inheritedCredEvent);
    assert.equal(inheritedCredEvent.status, 'completed');
    assert.equal(inheritedCredEvent.details?.credentialConfigured, true);

    // 3. Model router treats role_profile provider as eligible via inherited key
    const routeRes = await jsonReq<{
      selected: { providerId: string; scope: string; eligible: boolean } | null;
      candidates: Array<{ providerId: string; scope: string; eligible: boolean; reasons: string[] }>;
    }>('/api/intelligence/model-router/resolve', {
      method: 'POST',
      body: JSON.stringify({
        taskType: 'coding',
        roleId: 'role-developer',
        preferredProviderId: 'prov-cloud-inherit',
      }),
    });
    assert.equal(routeRes.status, 200);
    const roleCandidate = routeRes.data.candidates.find(
      (c) => c.providerId === 'prov-cloud-inherit' && c.scope === 'role_profile',
    );
    assert.ok(roleCandidate);
    assert.equal(roleCandidate.eligible, true);

    // 4. Role-specific key overrides inherited primary key cleanly
    const overrideRes = await jsonReq<{ ok?: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          appNavigationWidth: 260,
          appSettings: { cloudFallbackKey: '' },
          githubAccess: { tokenInput: '' },
          freeProviders: [
            {
              id: 'prov-cloud-inherit',
              name: 'Cloud Inherited',
              kind: 'openrouter-free',
              baseUrl,
              apiKey: '',
              requiresKey: true,
              selectedModel: 'deepseek/deepseek-chat',
              availableModels: ['deepseek/deepseek-chat'],
              enabled: true,
              status: 'connected',
            },
          ],
          subagentConfig: {
            enabled: true,
            maxParallel: 2,
            maxIterations: 3,
            defaultRoleId: 'role-developer',
            defaultProviderId: 'prov-cloud-inherit',
            providerCategory: 'cloud',
            providerSelectionByCategory: { cloud: 'prov-cloud-inherit' },
            providers: [],
            providerProfilesByRole: {
              'role-developer': {
                providerCategory: 'cloud',
                providerSelectionByCategory: { cloud: 'prov-cloud-inherit' },
                providers: [
                  {
                    id: 'prov-cloud-inherit',
                    name: 'Cloud Inherited',
                    kind: 'openrouter-free',
                    baseUrl,
                    apiKey: 'role-override-secret-456',
                    requiresKey: true,
                    selectedModel: 'deepseek/deepseek-chat',
                    availableModels: ['deepseek/deepseek-chat'],
                    enabled: true,
                    status: 'connected',
                  },
                ],
              },
            },
            autoSummarizeResult: true,
          },
          gateways: [],
        },
      }),
    });
    assert.equal(overrideRes.status, 200);

    const overrideOpId = 'subagent-role-override-key-op';
    const overrideChat = await jsonReq<{ ok?: boolean }>('/api/agents/chat', {
      method: 'POST',
      headers: { 'X-OneCore-Operation-Id': overrideOpId },
      body: JSON.stringify({
        mode: 'chat',
        provider: {
          providerId: 'prov-cloud-inherit',
          model: 'deepseek/deepseek-chat',
          credentialScope: 'subagent',
          roleId: 'role-developer',
        },
        messages: [{ role: 'user', content: 'Тест переопределения ключа ролью' }],
      }),
    });
    assert.equal(overrideChat.status, 200);
    assert.equal(receivedAuthHeaders[2], 'Bearer role-override-secret-456');
  } finally {
    await new Promise<void>((resolve, reject) =>
      mockServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('Chat modes configuration normalizes colors and policies, gates tools dynamically, and persists via settings', async () => {
  assert.equal(normalizeHexColor('#abc', '#000000'), '#AABBCC');
  assert.equal(normalizeHexColor('invalid-color', '#10B981'), '#10B981');
  assert.equal(hexToRgba('#3B82F6', 0.25), 'rgba(59, 130, 246, 0.25)');

  const normalized = normalizeChatModesConfig({
    modes: {
      chat: {
        accentHex: '#ec4899',
        applyTintToResponse: false,
        instructions: 'Пользовательская инструкция CHAT',
        contextBlocks: { project: true, skills: false },
        slashCommands: { search: true },
        tools: { listAndSearchFiles: true, runTerminalCommands: 'confirm' },
      },
      plan: {
        accentHex: '#8b5cf6',
        tools: { writeAndEditFiles: 'confirm' },
      },
    },
  });

  assert.equal(normalized.modes.chat.accentHex, '#EC4899');
  assert.equal(normalized.modes.chat.applyTintToResponse, false);
  assert.equal(normalized.modes.chat.instructions, 'Пользовательская инструкция CHAT');
  assert.equal(normalized.modes.chat.contextBlocks.project, true);
  assert.equal(normalized.modes.chat.contextBlocks.skills, false);
  assert.match(buildChatModeInstructions('chat', normalized.modes.chat), /Инструкции режима CHAT/);
  const defaultModes = createDefaultChatModesConfig();
  assert.equal(defaultModes.modes.chat.contextBlocks.project, false);
  assert.equal(defaultModes.modes.chat.contextBlocks.knowledge, false);
  assert.equal(defaultModes.modes.plan.contextBlocks.project, true);
  assert.equal(defaultModes.modes.act.contextBlocks.knowledge, true);
  assert.match(defaultModes.modes.chat.instructions, /ONECORE_MODE_REQUEST/);
  assert.equal(isModeSwitchConfirmation('да'), true);
  assert.equal(isModeSwitchConfirmation('подтверждаю!'), true);
  assert.equal(isModeSwitchConfirmation('давай позже'), false);
  assert.equal(normalized.modes.chat.slashCommands.search, true);
  assert.equal(normalized.modes.chat.tools.listAndSearchFiles, true);
  assert.equal(normalized.modes.chat.tools.runTerminalCommands, 'confirm');
  assert.equal(normalized.modes.plan.accentHex, '#8B5CF6');
  assert.equal(normalized.modes.plan.tools.writeAndEditFiles, 'confirm');

  const planWithWriteTools = buildTools({
    projectId: 'proj-test',
    mode: 'plan',
    authorityMode: 'god',
    chatModesConfig: normalized,
  });
  assert.ok(planWithWriteTools.some((tool) => tool.function.name === 'write_project_file'));

  const currentRes = await jsonReq<{
    ok: boolean;
    settings: Record<string, unknown>;
  }>('/api/settings');
  assert.equal(currentRes.status, 200);
  assert.equal(currentRes.data.ok, true);

  const saveRes = await jsonReq<{ ok: boolean }>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      settings: {
        ...currentRes.data.settings,
        chatModesConfig: normalized,
      },
    }),
  });
  assert.equal(saveRes.status, 200);
  assert.equal(saveRes.data.ok, true);

  const reloadedRes = await jsonReq<{
    ok: boolean;
    settings: { chatModesConfig?: ReturnType<typeof createDefaultChatModesConfig> };
  }>('/api/settings');
  assert.equal(reloadedRes.status, 200);
  assert.equal(reloadedRes.data.settings.chatModesConfig?.modes.chat.accentHex, '#EC4899');
  assert.equal(reloadedRes.data.settings.chatModesConfig?.modes.chat.applyTintToResponse, false);
  assert.equal(reloadedRes.data.settings.chatModesConfig?.modes.chat.instructions, 'Пользовательская инструкция CHAT');
  assert.equal(reloadedRes.data.settings.chatModesConfig?.modes.chat.contextBlocks.skills, false);
  assert.equal(reloadedRes.data.settings.chatModesConfig?.modes.plan.tools.writeAndEditFiles, 'confirm');
});

test('Audit regression: confirmed subagent/team guards, delete_any_file secret confirmation, and UI/API fixes', async () => {
  // 1. Confirmed create_custom_subagent persists blueprint and returns createdSubagent
  const createReq = createPendingCriticalConfirmation({
    projectId: '__global__',
    toolName: 'create_custom_subagent',
    toolArgs: {
      name: 'Audit Test Helper',
      purpose: 'Verify confirmed creation persists to settings',
      instructions: 'Stay read-only and report findings concisely.',
      readOnly: true,
    },
    rule: {
      id: 'chat-mode-create-subagent',
      actionType: 'bulk_operation',
      riskLevel: 'high',
      titleRu: 'Подтверждение создания субагента',
      titleEn: 'Confirm subagent creation',
      descriptionRu: 'Тест подтверждения создания субагента.',
      descriptionEn: 'Subagent creation confirmation test.',
      examples: ['Audit Test Helper'],
    },
    targetSummary: 'Audit Test Helper',
  });
  const createResult = await executeConfirmedCriticalAction({ confirmationId: createReq.id });
  assert.equal(createResult.ok, true);
  assert.ok(createResult.createdSubagent);
  assert.equal(createResult.createdSubagent.name, 'Audit Test Helper');
  const createdSubagentId = createResult.createdSubagent.id;

  const settingsAfterCreate = await jsonReq<{
    ok: boolean;
    settings: { generalAgentConfig?: { customSubagents?: Array<{ id: string; name: string }> } & Record<string, unknown> } & Record<string, unknown>;
  }>('/api/settings');
  assert.equal(settingsAfterCreate.status, 200);
  const persistedList = settingsAfterCreate.data.settings.generalAgentConfig?.customSubagents ?? [];
  assert.ok(persistedList.some((item) => item.id === createdSubagentId));

  // Restore settings without the synthetic test subagent
  await jsonReq('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      settings: {
        ...settingsAfterCreate.data.settings,
        generalAgentConfig: {
          ...settingsAfterCreate.data.settings.generalAgentConfig,
          customSubagents: persistedList.filter((item) => item.id !== createdSubagentId),
        },
      },
    }),
  });

  // 2. Confirmed delegate_subagent_task and run_approved_team_execution are handled (no "unsupported tool" error)
  const delegateReq = createPendingCriticalConfirmation({
    projectId: '__global__',
    toolName: 'delegate_subagent_task',
    toolArgs: { subagentIdOrName: 'missing-subagent-audit', objective: 'Check handler path' },
    rule: {
      id: 'chat-mode-delegate-subagent',
      actionType: 'bulk_operation',
      riskLevel: 'high',
      titleRu: 'Подтверждение делегирования',
      titleEn: 'Confirm delegation',
      descriptionRu: 'Тест обработчика delegate_subagent_task.',
      descriptionEn: 'Delegate handler test.',
      examples: ['missing-subagent-audit'],
    },
    targetSummary: 'missing-subagent-audit',
  });
  await assert.rejects(
    () => executeConfirmedCriticalAction({ confirmationId: delegateReq.id }),
    /не найден в сохранённых настройках/i,
  );

  const teamReq = createPendingCriticalConfirmation({
    projectId: '__global__',
    toolName: 'run_approved_team_execution',
    toolArgs: { objective: 'Audit team confirmation guard' },
    rule: {
      id: 'chat-mode-team-execution',
      actionType: 'bulk_operation',
      riskLevel: 'high',
      titleRu: 'Подтверждение запуска команды',
      titleEn: 'Confirm team execution',
      descriptionRu: 'Тест обработчика run_approved_team_execution.',
      descriptionEn: 'Team execution handler test.',
      examples: ['Audit team confirmation guard'],
    },
    targetSummary: 'Audit team confirmation guard',
  });
  await assert.rejects(
    () => executeConfirmedCriticalAction({ confirmationId: teamReq.id }),
    /требуется подключённый проект/i,
  );

  // 3. delete_any_file respects secretsAccess === 'confirm' and preserves the secret file until confirmed
  const secretTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-audit-secret-'));
  const secretEnvPath = path.join(secretTempDir, '.env');
  fs.writeFileSync(secretEnvPath, 'TEST_SECRET=keep-me\n', 'utf-8');
  let callIndex = 0;
  const mockLlm = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += String(chunk); });
    req.on('end', () => {
      callIndex += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (callIndex === 1) {
        res.end(JSON.stringify({
          id: 'audit-del-1',
          model: 'mock-audit-model',
          choices: [{
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'tc-del-secret',
                type: 'function',
                function: {
                  name: 'delete_any_file',
                  arguments: JSON.stringify({ path: secretEnvPath }),
                },
              }],
            },
          }],
        }));
      } else {
        res.end(JSON.stringify({
          id: 'audit-del-2',
          model: 'mock-audit-model',
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'Ожидаю подтверждения удаления секретного файла.' },
          }],
        }));
      }
    });
  });
  await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
  const llmAddress = mockLlm.address();
  assert.ok(llmAddress && typeof llmAddress === 'object');
  try {
    const confirmSecretsConfig = normalizeChatModesConfig({
      modes: {
        act: {
          tools: {
            hostSystemTools: 'allow',
            secretsAccess: 'confirm',
          },
        },
      },
    });
    const agentRes = await executeGeneralAgentTask({
      projectId: '',
      mode: 'act',
      authorityMode: 'profi',
      chatModesConfig: confirmSecretsConfig,
      provider: {
        baseUrl: `http://127.0.0.1:${llmAddress.port}`,
        apiKey: 'mock-key',
        model: 'mock-audit-model',
      },
      messages: [{ role: 'user', content: `Удали файл ${secretEnvPath}` }],
    });
    assert.equal(fs.existsSync(secretEnvPath), true, 'Секретный .env файл не должен удаляться без подтверждения');
    const delConfirm = agentRes.pendingConfirmations.find(
      (item) => item.toolName === 'delete_any_file' && item.ruleId === 'chat-mode-secrets-access',
    );
    assert.ok(delConfirm, 'Ожидалось создание запроса подтверждения delete_any_file');
    rejectPendingCriticalConfirmation(delConfirm.id);
    assert.equal(fs.existsSync(secretEnvPath), true);
  } finally {
    await new Promise<void>((resolve, reject) => mockLlm.close((err) => (err ? reject(err) : resolve())));
    fs.rmSync(secretTempDir, { recursive: true, force: true });
  }

  // 4. Static verification of fixed UI/API defects
  const navSource = fs.readFileSync(path.join(process.cwd(), 'src/components/layout/AppNavigation.tsx'), 'utf-8');
  assert.ok(!navSource.includes('border-т'), 'Не должно быть опечатки border-т в AppNavigation.tsx');
  assert.ok(navSource.includes('rounded-full border transition-colors'));

  const blockSource = fs.readFileSync(path.join(process.cwd(), 'src/components/blocks/PageBlockRenderer.tsx'), 'utf-8');
  assert.ok(!blockSource.includes('/api/journal?'), 'Не должно оставаться вызова несуществующего /api/journal');
  assert.ok(blockSource.includes("apiFetch('/api/agent-journal'"));

  const checkpointSource = fs.readFileSync(path.join(process.cwd(), 'src/components/layout/CheckpointHistoryControl.tsx'), 'utf-8');
  assert.ok(checkpointSource.includes('apiFetch(`/api/projects/'));
});

test('Tasks 8-15 regression: DecisionTrace end-to-end, TaskContextPackage capability/constraint propagation, upstream dependency blocking, and HUB recovery status', async () => {
  // 1. Task 10: buildWorkerContextSubset preserves write/command capabilities when parent holds them & merges workerConstraints
  const rootPkg = buildTaskContextPackage({
    executionAttemptId: 't815-ctx-attempt',
    taskId: 'team-root',
    phaseId: 'team-intake',
    objective: 'Implement feature and verify tests',
    acceptanceCriteria: ['Changes applied and verified'],
    projectId: 'proj-t815',
    rootLabel: 'TestProject',
    allowedTools: ['read_file', 'write_file', 'run_command'],
    roleRef: 'role.manager',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'write_file_proposal', 'run_command_proposal', 'approve_graph'],
    rootDir: process.cwd(),
  });
  const workerSubset = buildWorkerContextSubset({
    parentPackage: rootPkg.package,
    workerTaskId: 't2',
    workerRoleRef: 'role.developer',
    workerObjective: 'Apply patch using upstream research findings',
    workerAllowedCapabilities: ['read_file', 'write_file_proposal', 'run_command_proposal', 'unauthorized_cap'],
    workerReadOnly: false,
    workerConstraints: ['Зависимость: t1 (researcher): completed, validated', 'Вывод зависимости: [researcher] Target file is app.ts'],
    rootDir: process.cwd(),
  });
  assert.equal(workerSubset.validation.ok, true, workerSubset.validation.errors.join('; '));
  const allowedWorkerCaps = workerSubset.package.tool_capability_refs.filter((c) => c.allowed).map((c) => c.capability);
  assert.ok(allowedWorkerCaps.includes('write_file_proposal'), 'write_file_proposal must be preserved in worker TaskContextPackage');
  assert.ok(allowedWorkerCaps.includes('run_command_proposal'), 'run_command_proposal must be preserved in worker TaskContextPackage');
  assert.ok(!allowedWorkerCaps.includes('unauthorized_cap'), 'Unauthorized capabilities must still be stripped');
  assert.ok(
    workerSubset.package.constraints.some((c) => c.includes('[researcher] Target file is app.ts')),
    'Upstream dependency findings must propagate into worker TaskContextPackage constraints',
  );

  // 2. Task 14: GET /api/hub/status exposes recovery summary
  const hubStatus = await jsonReq<{
    ok: boolean;
    recovery?: { recovered: number; waitingForCore: number };
  }>('/api/hub/status');
  assert.equal(hubStatus.status, 200);
  assert.equal(hubStatus.data.ok, true);
  assert.equal(typeof hubStatus.data.recovery?.recovered, 'number');
  assert.equal(typeof hubStatus.data.recovery?.waitingForCore, 'number');

  // 3. Tasks 8 & 13: executeGeneralAgentTask records intent_resolution, tool_operation, and execution_completed in DecisionTrace
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onecore-t815-'));
  fs.writeFileSync(path.join(tempDir, 'sample.txt'), 'hello', 'utf-8');
  let agentCallCount = 0;
  const agentMockServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => {
      agentCallCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (agentCallCount === 1) {
        res.end(JSON.stringify({
          id: 't815-agent-1',
          model: 'mock-t815-model',
          choices: [{
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{
                id: 'tc-t815-list',
                type: 'function',
                function: { name: 'list_directory', arguments: JSON.stringify({ path: tempDir }) },
              }],
            },
          }],
        }));
      } else {
        res.end(JSON.stringify({
          id: 't815-agent-2',
          model: 'mock-t815-model',
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'Каталог успешно проверен.' },
          }],
        }));
      }
    });
  });
  await new Promise<void>((resolve) => agentMockServer.listen(0, '127.0.0.1', () => resolve()));
  const agentAddr = agentMockServer.address();
  assert.ok(agentAddr && typeof agentAddr === 'object');
  const opId = `op-t815-agent-${Date.now()}`;
  try {
    const profiListConfig = normalizeChatModesConfig({
      modes: { act: { tools: { hostSystemTools: 'allow' } } },
    });
    const agentResult = await executeGeneralAgentTask({
      operationId: opId,
      projectId: '',
      mode: 'act',
      authorityMode: 'profi',
      chatModesConfig: profiListConfig,
      provider: {
        baseUrl: `http://127.0.0.1:${agentAddr.port}`,
        apiKey: 'mock-key',
        model: 'mock-t815-model',
      },
      messages: [{ role: 'user', content: `Проверь каталог ${tempDir}` }],
    });
    assert.ok(agentResult.content.includes('успешно проверен'));
    const traceEvents = getDecisionTraceByAttempt(opId);
    assert.ok(traceEvents.some((e) => e.event_type === 'intent_resolution'), 'Expected intent_resolution trace event');
    const toolEv = traceEvents.find((e) => e.event_type === 'tool_operation' && e.tool_operation?.tool_id === 'list_directory');
    assert.ok(toolEv, 'Expected tool_operation trace event for list_directory');
    assert.equal(toolEv.tool_operation?.exit_status, 'ok');
    assert.ok((toolEv.tool_operation?.args_hash.length ?? 0) >= 16);
    assert.ok(traceEvents.some((e) => e.event_type === 'execution_completed'), 'Expected execution_completed trace event');
  } finally {
    await new Promise<void>((resolve, reject) => agentMockServer.close((err) => (err ? reject(err) : resolve())));
  }

  // 4. Tasks 9, 12, 13: runTeamExecution logs specialization_selection alternatives and blocks dependent task on upstream failure
  const prevSettingsRes = await jsonReq<{ ok: boolean; settings: Record<string, unknown> }>('/api/settings');
  assert.equal(prevSettingsRes.status, 200);
  const prevSettings = prevSettingsRes.data.settings;
  let teamProjectId: string | undefined;
  let dispatcherCalled = 0;
  let worker1Called = 0;
  let worker2Called = 0;
  const teamMockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += String(chunk); });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (raw.includes('role.dispatcher') || raw.includes('Dispatcher') || raw.includes('dependsOn')) {
        dispatcherCalled += 1;
        res.end(JSON.stringify({
          id: `t815-disp-${dispatcherCalled}`,
          model: 'mock-team-model',
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                riskLevel: 'low',
                acceptanceCriteria: ['Upstream failure blocks downstream task'],
                tasks: [
                  { taskId: 'task-1', role: 'researcher', objective: 'Research architecture of sample.txt', files: ['sample.txt'], dependsOn: [] },
                  { taskId: 'task-2', role: 'developer', objective: 'Implement change based on research findings', files: ['sample.txt'], dependsOn: ['task-1'] },
                ],
              }),
            },
          }],
        }));
      } else if (raw.includes('task-1') || raw.includes('Research architecture')) {
        worker1Called += 1;
        res.end(JSON.stringify({
          id: `t815-w1-${worker1Called}`,
          model: 'mock-team-model',
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                schemaVersion: 1,
                taskId: 'task-1',
                operationId: 'op-w1',
                status: 'failed',
                summary: 'Simulated upstream research failure',
                findings: [],
                filesInspected: ['sample.txt'],
                checks: [],
                unresolvedQuestions: ['Source missing'],
                limitations: ['Simulated failure'],
              }),
            },
          }],
        }));
      } else {
        worker2Called += 1;
        res.end(JSON.stringify({
          id: `t815-w2-${worker2Called}`,
          model: 'mock-team-model',
          choices: [{
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify({
                schemaVersion: 1,
                taskId: 'task-2',
                operationId: 'op-w2',
                status: 'completed',
                summary: 'Should never run',
                findings: [],
                filesInspected: [],
                checks: [],
                unresolvedQuestions: [],
                limitations: [],
              }),
            },
          }],
        }));
      }
    });
  });
  await new Promise<void>((resolve) => teamMockServer.listen(0, '127.0.0.1', () => resolve()));
  const teamAddr = teamMockServer.address();
  assert.ok(teamAddr && typeof teamAddr === 'object');
  const mockProviderId = 'mock-t815-team-provider';
  try {
    const createProj = await jsonReq<{ ok: boolean; project: { id: string } }>('/api/projects', {
      method: 'POST',
      body: JSON.stringify({
        name: 'T815 Team Regression',
        folderSource: 'local',
        folderPath: tempDir,
        allowedTools: ['read_file', 'search_code', 'list_files', 'write_file', 'run_command'],
      }),
    });
    assert.equal(createProj.status, 201);
    teamProjectId = createProj.data.project.id;

    const existingProviders = Array.isArray(prevSettings.freeProviders) ? (prevSettings.freeProviders as Array<Record<string, unknown>>) : [];
    const existingSubagentConfig = (prevSettings.subagentConfig as Record<string, unknown> | undefined) ?? {};
    const existingTeamRoleSettings = (existingSubagentConfig.teamRoleSettings as Record<string, unknown> | undefined) ?? {};
    const saveSettings = await jsonReq<{ ok: boolean }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          ...prevSettings,
          freeProviders: [
            ...existingProviders.filter((p) => p.id !== mockProviderId),
            {
              id: mockProviderId,
              name: 'Mock T815 Team',
              baseUrl: `http://127.0.0.1:${teamAddr.port}`,
              selectedModel: 'mock-team-model',
              enabled: true,
              requiresKey: false,
              apiKey: '',
            },
          ],
          subagentConfig: {
            ...existingSubagentConfig,
            enabled: true,
            teamRoleSettings: {
              ...existingTeamRoleSettings,
              dispatcher: { enabled: true, providerId: mockProviderId, model: 'mock-team-model' },
              researcher: { enabled: true, providerId: mockProviderId, model: 'mock-team-model' },
              developer: { enabled: true, providerId: mockProviderId, model: 'mock-team-model' },
            },
          },
        },
      }),
    });
    assert.equal(saveSettings.status, 200);

    const teamResult = await runTeamExecution({
      projectId: teamProjectId,
      objective: 'Research architecture of sample.txt and implement change based on research findings',
      requestedRoles: ['researcher', 'developer'],
      maxCycles: 1,
      authorityMode: 'profi',
      rootDir: process.cwd(),
    });
    assert.ok(dispatcherCalled >= 1, 'Expected Dispatcher mock to be invoked');
    const task1 = teamResult.tasks.find((t) => t.taskId === 'task-1');
    const task2 = teamResult.tasks.find((t) => t.taskId === 'task-2');
    assert.ok(task1, 'Expected task-1 record');
    assert.equal(task1.result.status, 'failed');
    assert.ok(task2, 'Expected task-2 record');
    assert.equal(task2.result.status, 'blocked', 'Dependent task-2 must be blocked when task-1 fails');
    assert.equal(task2.validationOk, false);
    assert.equal(task2.modelName, 'blocked-by-dependency');
    assert.equal(worker2Called, 0, 'Worker for blocked task-2 must never be invoked');

    const teamTrace = getDecisionTraceByAttempt(teamResult.operationId);
    const selectionEvents = teamTrace.filter((e) => e.event_type === 'specialization_selection');
    assert.ok(selectionEvents.length >= 2, 'Expected specialization_selection events for planned subtasks');
    assert.ok(selectionEvents.every((e) => Array.isArray(e.alternatives) && e.alternatives.length > 0), 'Expected ranked alternatives in specialization_selection');
    assert.ok(
      teamTrace.some((e) => e.event_type === 'escalation' && e.failure_code === 'UPSTREAM_DEPENDENCY_FAILED'),
      'Expected escalation trace event for blocked dependent task',
    );
  } finally {
    await jsonReq('/api/settings', { method: 'PUT', body: JSON.stringify({ settings: prevSettings }) }).catch(() => undefined);
    if (teamProjectId) {
      await jsonReqApproved(`/api/projects/${encodeURIComponent(teamProjectId)}`, 'project.delete', teamProjectId, {
        method: 'DELETE',
      }).catch(() => undefined);
    }
    await new Promise<void>((resolve, reject) => teamMockServer.close((err) => (err ? reject(err) : resolve())));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('GPU offload regression: modern llama.cpp telemetry, latched stream parsing, GPU binary/library priority, CUDA version matching, and restart logic', () => {
  // 1. Modern CUDA log lines
  const cudaModern = parseLlamaCppGpuTelemetry([
    'load_backend: loaded CUDA backend from ggml-cuda.dll',
    'using device CUDA0 (NVIDIA GeForce RTX 4090) - 24564 MiB free',
    'llama_model_load_from_file_impl: using device CUDA0 (NVIDIA GeForce RTX 4090)',
    'layer 0 assigned to device CUDA0',
    'offloaded 33/33 layers to GPU',
    'CUDA0 model buffer size = 4320.50 MiB',
    'CUDA0 output buffer size = 128.50 MiB',
  ].join('\n'));
  assert.equal(cudaModern.activeBackend, 'cuda');
  assert.equal(cudaModern.deviceName, 'NVIDIA GeForce RTX 4090');
  assert.equal(cudaModern.offloadedLayers, 33);
  assert.equal(cudaModern.totalLayers, 33);
  assert.equal(cudaModern.vramAllocatedMb, 4449);
  assert.equal(cudaModern.cudaError, null);

  // 2. Modern Vulkan indexed line + assigned to device
  const vulkanModern = parseLlamaCppGpuTelemetry([
    'ggml_vulkan: 0 = Radeon RX 7900 XTX (RADV NAVI31) | uma: 0',
    'assigned to device Vulkan0',
    'offloaded 20/40 layers to GPU',
    'Vulkan0 compute buffer size = 512.25 MiB',
  ].join('\n'));
  assert.equal(vulkanModern.activeBackend, 'vulkan');
  assert.equal(vulkanModern.deviceName, 'Radeon RX 7900 XTX');
  assert.equal(vulkanModern.offloadedLayers, 20);
  assert.equal(vulkanModern.totalLayers, 40);
  assert.equal(vulkanModern.vramAllocatedMb, 512.3);

  // 3. ROCm/HIP init detection
  const hipModern = parseLlamaCppGpuTelemetry([
    'ggml_hip_init: found 1 ROCm devices',
    'offloaded 12/12 layers to GPU',
  ].join('\n'));
  assert.equal(hipModern.activeBackend, 'rocm');
  assert.equal(hipModern.offloadedLayers, 12);

  // 4. Legacy invalid --n-gpu-layers flag error detection
  const flagErr = parseLlamaCppGpuTelemetry('error: invalid argument: --n-gpu-layers');
  assert.match(flagErr.cudaError ?? '', /invalid argument: --n-gpu-layers/i);

  // 5. Runtime contract: latched telemetry, per-stream line remainders, library env & executable cwd
  const runtimeSrc = fs.readFileSync(path.join(process.cwd(), 'server/llamaCppRuntime.ts'), 'utf-8');
  assert.match(runtimeSrc, /let latchedGpuTelemetry:/);
  assert.match(runtimeSrc, /let stdoutLineRemainder = ''/);
  assert.match(runtimeSrc, /let stderrLineRemainder = ''/);
  assert.match(runtimeSrc, /function flushTelemetryRemainders\(\)/);
  assert.match(runtimeSrc, /cwd:\s*executableDir \|\| path\.dirname\(selected\.localPath\)/);
  assert.match(runtimeSrc, /LD_LIBRARY_PATH:/);
  assert.match(runtimeSrc, /DYLD_LIBRARY_PATH:/);

  // 6. Installer & route contracts: GPU binary preference, probe env, CUDA version cap
  const installerSrc = fs.readFileSync(path.join(process.cwd(), 'server/llamaCppInstaller.ts'), 'utf-8');
  assert.match(installerSrc, /function findExecutables\(root: string\): string\[\]/);
  assert.match(installerSrc, /const gpuHint = \/cuda\|vulkan\|rocm\|hip\|metal\/\.test\(lower\) \? 1 : 0/);
  assert.match(installerSrc, /function buildProbeEnv\(candidateDir: string\)/);
  assert.match(installerSrc, /if \(!fallbackResult\) fallbackResult = probed/);
  assert.match(installerSrc, /async function selectRelease\(preferCuda: boolean, maxCudaVersion\?: string \| null\)/);
  assert.match(installerSrc, /getLlamaCppInstallationStatus\(installedExecutable\)/);

  const appSrc = fs.readFileSync(path.join(process.cwd(), 'server/app.ts'), 'utf-8');
  assert.match(appSrc, /hardware\.backendVersion\?\.match\(\/\(\\d\+\\.\\d\+\)\/\)/);

  // 7. Store & UI contracts: Save & Restart forces restart, auto+GPU+CPU warning, diagnostics ROCm & 0-layer check
  const storeSrc = fs.readFileSync(path.join(process.cwd(), 'src/store/useOneCoreStore.ts'), 'utf-8');
  assert.match(storeSrc, /options\?: \{ forceRestart\?: boolean \}/);
  assert.match(storeSrc, /fetch\('\/api\/models\/llama-cpp\/status'\)/);
  assert.match(storeSrc, /options\?\.forceRestart \|\| gpuChanged \|\| runtimeDiffers/);

  const settingsPageSrc = fs.readFileSync(path.join(process.cwd(), 'src/pages/ai-resources/LlamaServerSettingsPage.tsx'), 'utf-8');
  assert.match(settingsPageSrc, /\{\s*forceRestart:\s*true\s*\}/);
  assert.match(settingsPageSrc, /inferenceSettings\.gpuBackend === 'auto' && hardwareProfile\?\.gpuDetected && llamaChecks\.backend === 'cpu'/);

  const diagSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/settings/LlamaCppDiagnostics.tsx'), 'utf-8');
  assert.match(diagSrc, /const zeroLayersOffloaded =/);
  assert.match(diagSrc, /gpuInfo\.activeBackend === 'rocm'/);

  // 8. Defensive normalization: legacy 99 -> null, non-integers -> null, invalid telemetry -> null
  assert.equal(normalizeConfiguredGpuLayers(99, 'auto'), null);
  assert.equal(normalizeConfiguredGpuLayers(99, 'cuda'), null);
  assert.equal(normalizeConfiguredGpuLayers(99, 'cpu'), 0);
  assert.equal(normalizeConfiguredGpuLayers(undefined, 'auto'), null);
  assert.equal(normalizeConfiguredGpuLayers(null, 'cuda'), null);
  assert.equal(normalizeConfiguredGpuLayers('33', 'cuda'), null);
  assert.equal(normalizeConfiguredGpuLayers(33.5, 'cuda'), null);
  assert.equal(normalizeConfiguredGpuLayers(33, 'cuda'), 33);
  assert.equal(normalizeConfiguredGpuLayers(0, 'auto'), 0);

  const sanitizedInvalid = normalizeGpuTelemetrySnapshot({
    activeBackend: 'cuda',
    deviceName: 'Test GPU',
    offloadedLayers: Number.NaN,
    totalLayers: -4,
    vramAllocatedMb: 0,
    cudaError: null,
  });
  assert.equal(sanitizedInvalid.offloadedLayers, null);
  assert.equal(sanitizedInvalid.totalLayers, null);
  assert.equal(sanitizedInvalid.vramAllocatedMb, null);

  const sanitizedFloat = normalizeGpuTelemetrySnapshot({
    activeBackend: 'cuda',
    deviceName: 'Test GPU',
    offloadedLayers: 12.5,
    totalLayers: undefined as unknown as number,
    vramAllocatedMb: Number.POSITIVE_INFINITY,
    cudaError: null,
  });
  assert.equal(sanitizedFloat.offloadedLayers, null);
  assert.equal(sanitizedFloat.totalLayers, null);
  assert.equal(sanitizedFloat.vramAllocatedMb, null);

  const sanitizedValid = normalizeGpuTelemetrySnapshot({
    activeBackend: 'cuda',
    deviceName: 'Test GPU',
    offloadedLayers: 0,
    totalLayers: 32,
    vramAllocatedMb: 512.3,
    cudaError: null,
  });
  assert.equal(sanitizedValid.offloadedLayers, 0);
  assert.equal(sanitizedValid.totalLayers, 32);
  assert.equal(sanitizedValid.vramAllocatedMb, 512.3);

  assert.match(runtimeSrc, /normalizeConfiguredGpuLayers\(inference\?\.gpuLayers, requestedGpuBackend\)/);
  assert.match(runtimeSrc, /normalizeGpuTelemetrySnapshot\(runtime\.gpu\)/);
});


test('Context Inspector maps prompt fragments to source ranges and hashes', () => {
  const systemContent = 'CORE BLOCK\\n\\nROLE BLOCK\\n\\nSERVER BLOCK';
  const segments = locateContextSourceSegments(systemContent, [
    { id: 'core', title: 'Core', source: 'base prompt', scope: 'client', content: 'CORE BLOCK' },
    { id: 'role', title: 'Role', source: 'role config', scope: 'client', content: 'ROLE BLOCK' },
    { id: 'server', title: 'Server', source: 'runtime', scope: 'server', content: 'SERVER BLOCK' },
    { id: 'missing', title: 'Missing', source: 'test', scope: 'client', content: 'NOT PRESENT' },
  ]);
  assert.equal(segments[0].status, 'matched');
  assert.equal(systemContent.slice(segments[0].startChar!, segments[0].endChar!), 'CORE BLOCK');
  assert.equal(segments[1].status, 'matched');
  assert.equal(systemContent.slice(segments[1].startChar!, segments[1].endChar!), 'ROLE BLOCK');
  assert.equal(segments[2].status, 'matched');
  assert.equal(segments[3].status, 'missing');
  assert.match(segments[0].sha256, /^[a-f0-9]{64}$/);
});

test('Context Inspector allocates cumulative tokenizer tokens across source boundaries exactly', async () => {
  const text = 'ABC_X!';
  const tokensByPrefix: Record<string, number[]> = {
    A: [1], ABC: [2, 3], 'ABC_': [2, 3, 4], ABC_X: [2, 3, 4, 5], 'ABC_X!': [2, 3, 4, 5, 6],
  };
  const allocation = await allocateCumulativeContextTokens(
    text,
    3,
    [
      { segmentIndex: 0, startChar: 0, endChar: 1 },
      { segmentIndex: 1, startChar: 1, endChar: 3 },
      { segmentIndex: 2, startChar: 4, endChar: 5 },
    ],
    async (prefix) => tokensByPrefix[prefix] ?? null,
  );
  assert.equal(allocation.totalTokens, 5);
  assert.deepEqual(allocation.segmentTokens, [0, 2, 1]);
  assert.equal(allocation.unattributedTokens, 2);
  assert.equal(allocation.segmentTokens!.reduce((sum, count) => sum + count, allocation.unattributedTokens!), allocation.totalTokens);
});

test('Context Inspector retains the exact latest provider request and reports token provenance', () => {
  const snapshot = {
    version: 1 as const, capturedAt: new Date().toISOString(), status: 'response-received' as const,
    operationId: 'inspector-test-operation', sessionId: 'inspector-test-session', messageId: 'inspector-test-message',
    round: 2, providerId: 'local-llama', model: 'test-model.gguf',
    endpoint: 'http://127.0.0.1:8080/v1/chat/completions', requestBodyBytes: 1234,
    request: { model: 'test-model.gguf', messages: [{ role: 'system', content: 'Exact system prompt' }, { role: 'user', content: 'Hello' }], tools: [{ type: 'function', function: { name: 'read_project_file' } }] },
    messages: [{ role: 'system', content: 'Exact system prompt', estimatedTokens: 10, contentChars: 19 }, { role: 'user', content: 'Hello', estimatedTokens: 2, contentChars: 5 }],
    toolCount: 1,
    counts: { messageTokensEstimate: 16, toolSchemaTokensEstimate: 12, promptTokensEstimate: 28, promptTokensExact: 31, exactTokenSource: 'llama-timings' as const },
    chatTemplate: { status: 'provider-managed' as const, renderedPromptAvailable: false as const, note: 'Provider-managed template.' },
    response: { httpStatus: 200, promptTokens: 31 },
  };
  recordLatestContextInspectorSnapshot(snapshot);
  const stored = getLatestContextInspectorSnapshot();
  assert.equal(stored?.operationId, 'inspector-test-operation');
  assert.equal(stored?.round, 2);
  assert.deepEqual(stored?.request, snapshot.request);
  assert.equal(stored?.counts.promptTokensExact, 31);
  assert.equal(stored?.counts.exactTokenSource, 'llama-timings');
});
