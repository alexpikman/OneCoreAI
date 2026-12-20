import type {
  AgentTeamFocusId,
  AgentTeamSectionId,
  AiProviderCategory,
  AppTab,
  DiagnosticsSectionId,
  DirectoriesSectionId,
  ErrorRegistrySectionId,
  GatewayPlatform,
  GeneralAgentTabId,
  GgufHubTabId,
  InstructionsSectionId,
  IntelligenceSectionId,
  LlamaModelsSectionId,
  ModulesSectionId,
  OccSubPageId,
  ProjectsSectionId,
  ScriptSectionId,
  SettingsSectionId,
  SkillsSectionId,
  SshGithubSectionId,
  SubAgentsTabId,
  SystemSectionId,
  ToolsHooksSectionId,
} from '../../shared/contracts/navigationTypes';
import type {
  ChatModeId,
  ChatModePolicy,
  ChatModeSlashCommandsPolicy,
  ChatModesConfig,
  ChatModeToolsPolicy,
  ChatModeTriPolicy,
} from '../../shared/contracts/chatModes';

export type {
  AgentTeamFocusId,
  AgentTeamSectionId,
  AiProviderCategory,
  AppTab,
  ChatModeId,
  ChatModePolicy,
  ChatModeSlashCommandsPolicy,
  ChatModesConfig,
  ChatModeToolsPolicy,
  ChatModeTriPolicy,
  DiagnosticsSectionId,
  DirectoriesSectionId,
  ErrorRegistrySectionId,
  GatewayPlatform,
  GeneralAgentTabId,
  GgufHubTabId,
  InstructionsSectionId,
  IntelligenceSectionId,
  LlamaModelsSectionId,
  ModulesSectionId,
  OccSubPageId,
  ProjectsSectionId,
  ScriptSectionId,
  SettingsSectionId,
  SkillsSectionId,
  SshGithubSectionId,
  SubAgentsTabId,
  SystemSectionId,
  ToolsHooksSectionId,
};

export interface DebugStepRecord {
  id: string;
  timestamp: string;
  stepNumber: number;
  title: string;
  sender: string;
  receiver: string;
  guidanceOrRule: string;
  payload: Record<string, unknown>;
  result?: Record<string, unknown>;
  status: 'pending' | 'active' | 'completed' | 'paused' | 'failed';
}

export type AgentJournalCategory =
  | 'agent'
  | 'model'
  | 'tool'
  | 'project'
  | 'terminal'
  | 'git'
  | 'subagent'
  | 'api'
  | 'system';

export type AgentJournalStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'info';

export type DiagnosticCategory =
  | 'TIMEOUT' | 'MODEL_ERROR' | 'PROVIDER_ERROR' | 'API_ERROR' | 'NETWORK_ERROR'
  | 'TOKEN_LIMIT' | 'CONTEXT_OVERFLOW' | 'RATE_LIMIT' | 'MEMORY_ERROR' | 'AGENT_ERROR'
  | 'SUBAGENT_ERROR' | 'DISPATCHER_ERROR' | 'PERMISSION_ERROR' | 'CONFIGURATION_ERROR'
  | 'FILE_ERROR' | 'TOOL_EXECUTION_ERROR' | 'UNKNOWN_ERROR';

export interface DiagnosticNestedException {
  name: string;
  message: string;
  stackTrace: string | null;
  nestedExceptions: DiagnosticNestedException[];
}

export interface DiagnosticError {
  errorId: string;
  timestamp: string;
  category: DiagnosticCategory;
  errorCode: string | null;
  severity: 'info' | 'warning' | 'error' | 'critical';
  userMessage: string;
  technicalMessage: string;
  rootCause: string | null;
  component: string | null;
  agentId: string | null;
  agentName: string | null;
  subagentId: string | null;
  model: string | null;
  provider: string | null;
  operationId: string | null;
  parentOperationId: string | null;
  executionStage: string | null;
  durationMs: number | null;
  configuredLimits: Record<string, string | number | null>;
  actualValues: Record<string, string | number | null>;
  expectedValues: Record<string, string | number | null>;
  stackTrace: string | null;
  originalException: { name: string; message: string; stackTrace: string | null } | null;
  nestedExceptions: DiagnosticNestedException[];
  retryCount: number | null;
  recoverySuggestions: string[];
  correlationId: string | null;
}

export interface AgentTraceMetrics {
  contextPrepMs?: number | null;
  modelTotalMs?: number | null;
  toolsTotalMs?: number | null;
  subagentTotalMs?: number | null;
  modelRounds?: number;
  toolCalls?: number;
  retryCount?: number;
  failedStage?: string | null;
  longestGapMs?: number | null;
}

export interface AgentTraceMetadata {
  stageId: string;
  stageLabel: string;
  actorType: 'runtime' | 'agent' | 'model' | 'tool' | 'verification';
  actorId?: string;
  providerId?: string;
  modelId?: string;
  instructionId?: string;
  instructionVersion?: string;
  inputSummary?: string;
  outputSummary?: string;
  handoffTarget?: string;
  handoffReason?: string;
  toolName?: string;
  operationKind?: 'http' | 'pipeline' | 'agent' | 'subagent' | 'tool' | 'model';
  stepKind?:
    | 'request-received'
    | 'context-system'
    | 'context-project'
    | 'provider-select'
    | 'model-round'
    | 'stream-start'
    | 'tool-call'
    | 'subagent-handoff'
    | 'subagent-return'
    | 'retry'
    | 'error'
    | 'completed'
    | 'http-single'
    | 'http-pipeline';
  singleStep?: boolean;
  round?: number;
  ttftMs?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  tokensPerSecond?: number | null;
  retryCount?: number;
  effectiveConfig?: {
    executionPath?: string;
    temperature?: number | null;
    contextLimit?: number | null;
    maxTokens?: number | null;
    stream?: boolean;
    requestTimeoutMs?: number | null;
    streamIdleTimeoutMs?: number | null;
    fallbackEnabled?: boolean;
    fallbackAttempts?: number;
  };
  httpMethod?: string;
  httpPath?: string;
  statusCode?: number;
  metrics?: AgentTraceMetrics;
}

export interface AgentJournalEvent {
  id: string;
  operationId: string;
  timestamp: string;
  category: AgentJournalCategory;
  level: 'info' | 'warning' | 'error';
  status: AgentJournalStatus;
  title: string;
  summary: string;
  source: string;
  origin?: 'server' | 'client';
  projectId?: string;
  parentOperationId?: string;
  sessionId?: string;
  messageId?: string;
  durationMs?: number;
  details?: Record<string, string | number | boolean | null>;
  trace?: AgentTraceMetadata;
  diagnostic?: DiagnosticError;
  correlationId?: string;
}
export type UiStylePreset = 'cline-vscode' | 'mica-windows' | 'cyber-terminal' | 'lavender' | 'sage' | 'warm-sand';
export interface PageHeaderStyle {
  color: string;
  size: 'sm' | 'md' | 'lg';
  textTransform: 'uppercase' | 'capitalize' | 'none';
}
export type OperationsLogViewId = 'all' | 'errors' | 'warnings' | 'execution' | 'trace' | 'permissions' | 'analytics';

export type AgentMode = 'chat' | 'plan' | 'act';
export type GpuBackend = 'auto' | 'cuda' | 'vulkan' | 'cpu';
export type LlamaCppBinaryBackend = 'cuda' | 'vulkan' | 'rocm' | 'metal' | 'cpu' | 'unknown';
export interface LlamaCppGpuInfo {
  activeBackend: LlamaCppBinaryBackend;
  deviceName: string | null;
  offloadedLayers: number | null;
  totalLayers: number | null;
  vramAllocatedMb: number | null;
  cudaError: string | null;
}
export interface LiveGpuMetrics {
  vendor: 'nvidia' | 'amd' | 'apple' | 'intel' | 'unknown';
  name: string;
  utilizationPct: number | null;
  temperatureC: number | null;
  vramTotalGb: number;
  vramUsedGb: number;
  vramFreeGb: number;
  vramUsedPct: number;
}
export interface LiveResourceMetrics {
  timestamp: string;
  cpu: {
    model: string;
    cores: number;
    usagePct: number | null;
    loadAvg1m: number;
  };
  ram: {
    totalGb: number;
    usedGb: number;
    freeGb: number;
    usedPct: number;
  };
  gpus: LiveGpuMetrics[];
}
export type ServerStatus = 'ready' | 'generating' | 'loading' | 'stopped' | 'error';
export type AgentActivity = 'idle' | 'thinking' | 'reading' | 'editing' | 'writing' | 'terminal';
export type UpdateCheckStatus = 'idle' | 'checking' | 'current' | 'available' | 'error';
export type ModelCapabilityKey = 'readFiles' | 'writeFiles' | 'deleteFiles' | 'runCommands' | 'git' | 'ssh' | 'github' | 'web' | 'functionCalling' | 'vision';
export interface ModelCapabilityReport {
  providerId: string;
  projectId: string;
  modelId: string;
  checkedAt: string;
  contextWindowTokens: number | null;
  selfReported: Partial<Record<ModelCapabilityKey, boolean | null>>;
  application: Record<ModelCapabilityKey, { available: boolean; reason: string }>;
  notes: string;
}
export interface ModelTokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  estimatedPromptTokens: number;
  tokensPerSecond?: number | null;
  source: 'provider' | 'estimate';
  recordedAt: string;
}

export interface TokenBudgetSettings {
  responseReserveTokens: number;
  maxHistoryMessages: number;
  maxInitialContextChars: number;
  autoCompactOnOverflow: boolean;
}

export interface TokenUsageHistoryEntry {
  id: string;
  timestamp: string;
  operationId?: string;
  parentOperationId?: string;
  correlationId?: string;
  sessionId?: string;
  messageId?: string;
  unit?: 'model-request' | 'agent-task';
  source: 'general-agent' | 'provider-chat' | 'project-agent' | 'subagent';
  providerId: string;
  model: string;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  estimatedPromptTokens?: number;
  contextLimit: number;
  usagePct: number | null;
  tokensPerSecond: number | null;
  durationMs: number;
  status: 'success' | 'exceeded' | 'error' | 'cancelled';
  compacted?: boolean;
  error?: string;
}

export interface ContextBudgetAdvisoryState {
  open: boolean;
  reason: 'preflight-95' | 'server-exceeded' | 'manual';
  pendingPrompt: string;
  pendingAttachments: ChatAttachment[];
  systemTokens: number;
  filesTokens: number;
  historyTokens: number;
  draftTokens: number;
  toolSchemaTokens: number;
  serverReportedPromptTokens: number | null;
  serverReportedCtx: number | null;
  recommendations: string[];
}

export interface AppUpdateRelease {
  version: string;
  releaseUrl: string;
  downloadUrl: string;
  notes: string;
  publishedAt: string;
  isNewer: boolean;
}

export type RolePersonaKind = 'architect' | 'developer' | 'reviewer' | 'qa' | 'custom';
export type PermissionPolicy = 'allow' | 'ask' | 'deny';

export interface HardwareGpuInfo {
  vendor: 'nvidia' | 'amd' | 'apple' | 'intel' | 'unknown';
  name: string;
  vramTotalGb: number;
  vramFreeGb: number;
  driverOrRuntime: string;
}

export interface HardwareProfile {
  detectedAt: string;
  os: {
    platform: string;
    release: string;
    arch: string;
    hostname: string;
  };
  cpu: {
    model: string;
    cores: number;
  };
  ram: {
    totalBytes: number;
    freeBytes: number;
    totalGb: number;
    freeGb: number;
  };
  disk: {
    path: string;
    totalBytes: number;
    freeBytes: number;
    totalGb: number;
    freeGb: number;
  };
  gpuDetected: boolean;
  gpus: HardwareGpuInfo[];
  totalVramGb: number;
  freeVramGb: number;
  recommendedBackend: 'cuda' | 'rocm' | 'metal' | 'cpu';
  backendVersion: string;
  notes: string[];
}

export type ModelFitCategory = 'fits-vram' | 'fits-ram' | 'too-heavy';

export interface ModelRecommendation {
  id: string;
  category: ModelFitCategory;
  categoryLabel: 'Поместится в VRAM' | 'Поместится в RAM (CPU)' | 'Слишком тяжело';
  requiredVramGb: number;
  requiredRamGb: number;
  remainingVramAfterGb: number;
  remainingRamAfterGb: number;
  diskFits: boolean;
  reason: string;
  warning?: string;
  allowManualOverride: boolean;
}

export type ProjectFolderSource = 'local' | 'ssh' | 'github';

export interface ProjectRecord {
  id: string;
  name: string;
  description: string;
  folderSource: ProjectFolderSource;
  folderPath: string;
  folderPathinfo?: string[];
  folderPathinfoComments?: Record<string, string>;
  allowedTools: string[];
  defaultModelId: string;
  sshConfig?: {
    host: string;
    port: number;
    user: string;
    remotePath: string;
    authType: 'key' | 'agent' | 'password';
    keyPath?: string;
  };
  githubConfig?: {
    repo: string;
    branch: string;
    authMethod: 'public' | 'pat' | 'ssh';
  };
  verifiedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectActionLogEntry {
  id: string;
  projectId: string;
  timestamp: string;
  kind: 'file_write' | 'command' | 'git' | 'undo' | 'task';
  summary: string;
  filePath?: string;
  command?: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  undone?: boolean;
  taskId?: string;
  taskExecution?: boolean;
  executionStatus?: 'completed' | 'failed' | 'cancelled' | 'awaiting_approval';
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  contextPackageId?: string;
  contextHash?: string;
}

export type ProjectTaskStatus = 'todo' | 'in-progress' | 'done';

export interface ProjectTask {
  id: string;
  title: string;
  description: string;
  status: ProjectTaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectTaskProposal {
  projectId: string;
  createTasks: Array<Pick<ProjectTask, 'title' | 'description' | 'status'>>;
  updateTasks: Array<{
    id: string;
    expectedTitle: string;
    expectedStatus: ProjectTaskStatus;
    status: ProjectTaskStatus;
  }>;
  status: 'pending' | 'applying' | 'applied' | 'rejected' | 'conflicted';
  error?: string;
}

export interface ProjectPlan {
  content: string;
  progress: number;
  updatedAt: string;
}

export interface ProjectWorkspaceData {
  tasks: ProjectTask[];
  plan: ProjectPlan | null;
}

export interface FsDirectoryEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

export interface FsBrowseResult {
  currentPath: string;
  parentPath: string | null;
  exists: boolean;
  isDirectory: boolean;
  readable: boolean;
  writable: boolean;
  entries: FsDirectoryEntry[];
  roots: string[];
  error?: string;
}

export type NavigationVisibilitySettings = Record<string, boolean>;

export interface ChatVisibilitySettings {
  showLeftSidebar: boolean;
  showProjectTree: boolean;
  showLocalModels: boolean;
  showSessionHistory: boolean;
  showSkillsMemoryTab: boolean;
  showRightInspector: boolean;
  showTelemetry: boolean;
  showInferenceControls: boolean;
  showSubagentsPanel: boolean;
  showActiveContext: boolean;
  showToolbar: boolean;
  showExecutionEnvBar: boolean;
  showTaskBanner: boolean;
  showMessageHeaders: boolean;
  showTimestamps: boolean;
  showReadFilesChips: boolean;
  showDiffBlocks: boolean;
  showTerminalBlocks: boolean;
  showCheckpointBadges: boolean;
  showRoleSwitcher: boolean;
  showQuickPrompts: boolean;
  showComposerStatusRow: boolean;
}

export type FreeProviderKind =
  | 'llama-cpp'
  | 'ollama'
  | 'lmstudio'
  | 'deepseek-api'
  | 'qwen-api'
  | 'openai-api'
  | 'openrouter-free'
  | 'groq-free'
  | 'gemini-free'
  | 'sambanova-free'
  | 'nvidia-nim'
  | 'cohere-free'
  | 'zhipu-free'
  | 'mistral-free'
  | 'cerebras-free'
  | 'cloudflare-ai'
  | 'custom';

export interface FreeProviderProfile {
  id: string;
  kind: FreeProviderKind;
  name: string;
  badgeText: string;
  baseUrl: string;
  apiKey: string;
  secretConfigured?: boolean;
  requiresKey: boolean;
  isLocal: boolean;
  enabled?: boolean;
  selectedModel: string;
  availableModels: string[];
  fallbackModelOrder?: string[];
  disabledFallbackModels?: string[];
  description: string;
  status: 'idle' | 'checking' | 'connected' | 'error';
  lastCheckMessage?: string;
}

export type ProviderQuotaSource =
  | 'openrouter-api'
  | 'deepseek-api'
  | 'rate-limit-headers'
  | 'chat-probe'
  | 'unlimited-local'
  | 'unsupported';

export type ProviderQuotaHealthStatus =
  | 'ok'
  | 'warning'
  | 'exhausted'
  | 'unlimited'
  | 'unknown'
  | 'unavailable';

export interface ProviderQuotaSnapshot {
  supported: boolean;
  source: ProviderQuotaSource;
  status: ProviderQuotaHealthStatus;
  label: string;
  detail: string;
  remainingPercent: number | null;
  remainingValue: number | null;
  limitValue: number | null;
  unit: 'usd' | 'cny' | 'credits' | 'requests' | 'tokens' | 'none';
  currency?: string | null;
  isFreeTier?: boolean | null;
  rateLimit?: {
    requestsLimit: number | null;
    requestsRemaining: number | null;
    requestsReset: string | null;
    tokensLimit: number | null;
    tokensRemaining: number | null;
    tokensReset: string | null;
  };
  updatedAt: string;
}

export interface ProviderModelFallbackCheck {
  model: string;
  available: boolean;
  status: 'available' | 'exhausted' | 'rate_limited' | 'error' | 'unsupported' | 'untested';
  latencyMs: number | null;
  httpStatus: number | null;
  message: string;
  checkedAt: string;
  quota?: ProviderQuotaSnapshot | null;
}

export interface ProviderFallbackCheckResult {
  providerId: string;
  providerName: string;
  kind: FreeProviderKind;
  scope: 'primary' | 'subagent' | 'role_profile';
  available: boolean;
  status: 'connected' | 'error' | 'disabled' | 'unconfigured' | 'idle';
  quotaAvailable?: boolean | null;
  probeMethod?: 'models-and-message' | 'models-only' | 'local-runtime' | 'none';
  latencyMs: number | null;
  modelCount: number | null;
  models?: string[];
  modelChecks?: Record<string, ProviderModelFallbackCheck>;
  message: string;
  checkedAt: string;
  quota: ProviderQuotaSnapshot;
  alertTriggered: boolean;
  alertSeverity: 'none' | 'warning' | 'exhausted';
  alertMessage: string | null;
}

export type ProviderQuotaAlertChannel = 'toast' | 'tray' | 'banner' | 'sound' | 'journal';

export interface ProviderQuotaAlertSettings {
  enabled: boolean;
  thresholdPercent: number;
  lowBalanceThresholdUsd: number;
  channels: {
    toast: boolean;
    tray: boolean;
    banner: boolean;
    sound: boolean;
    journal: boolean;
  };
}

export interface AgentSkill {
  id: string;
  slug: string;
  title: string;
  category: 'Разработка' | 'DevOps' | 'Исследование' | 'Автоматизация';
  triggerHint: string;
  contentMarkdown: string;
  enabled: boolean;
  usageCount: number;
  source: 'builtin' | 'learned' | 'custom';
  updatedAt: string;
}

export type AgentMemoryKey = 'soul' | 'memory' | 'user';

export interface AgentMemoryDoc {
  key: AgentMemoryKey;
  filename: 'SOUL.md' | 'MEMORY.md' | 'USER.md';
  title: string;
  description: string;
  content: string;
  updatedAt: string;
}

export type SubagentStatus = 'queued' | 'running' | 'completed' | 'failed';

export interface SubagentRun {
  id: string;
  title: string;
  prompt: string;
  roleId: string;
  roleName: string;
  providerId: string;
  providerName: string;
  modelName: string;
  status: SubagentStatus;
  progressPct: number;
  resultSummary: string;
  startedAt: string;
}

export interface SubagentProviderSettings {
  providerCategory: AiProviderCategory;
  providerSelectionByCategory: Record<AiProviderCategory, string>;
  providers: FreeProviderProfile[];
}

export interface TeamRoleSettings {
  enabled?: boolean;
  providerId?: string;
  model?: string;
}

export interface SubagentRule {
  id: string;
  title: string;
  instruction: string;
  enabled: boolean;
  locked: boolean;
  bindToPlan: boolean;
}

export interface SubagentConfig {
  enabled: boolean;
  maxParallel: number;
  maxIterations: number;
  defaultRoleId: string;
  defaultProviderId: string;
  providerCategory: AiProviderCategory;
  providerSelectionByCategory: Record<AiProviderCategory, string>;
  providers: FreeProviderProfile[];
  providerProfilesByRole: Record<string, SubagentProviderSettings>;
  teamRoleSettings?: Record<string, TeamRoleSettings>;
  autoSummarizeResult: boolean;
  rules?: SubagentRule[];
}

export type ExecutionEnvKind = 'local' | 'ssh' | 'docker';

export interface ExecutionEnvConfig {
  activeEnv: ExecutionEnvKind;
  localShell: 'powershell' | 'cmd' | 'sh';
  localWorkdir: string;
  sshHostId: string;
  dockerImage: string;
  dockerWorkdir: string;
  dockerMountWorkspace: boolean;
  dockerNetworkMode: 'bridge' | 'none';
  requireApprovalBeforeExec: boolean;
}


export interface GatewayChannelConfig {
  id: GatewayPlatform;
  name: string;
  enabled: boolean;
  botToken: string;
  allowedChatIds: string;
  prefixCommand: string;
  autoReplyVoiceNotes: boolean;
  requireApprovalForWrite: boolean;
  status: 'idle' | 'checking' | 'connected' | 'error';
  statusMessage: string;
}

export type SshAlgorithm = 'ed25519' | 'rsa-4096' | 'ecdsa';
export type GitHubAuthMethod = 'ssh' | 'pat' | 'gh-cli';

export interface SshKeyProfile {
  id: string;
  name: string;
  algorithm: SshAlgorithm;
  comment: string;
  privateKeyPath: string;
  publicKey: string;
  fingerprint: string;
  hasPassphrase: boolean;
  addedToAgent: boolean;
  createdAt: string;
}

export interface SshHostEntry {
  id: string;
  alias: string;
  hostName: string;
  user: string;
  port: number;
  identityFile: string;
  forwardAgent: boolean;
  strictHostKeyChecking: 'yes' | 'accept-new' | 'no';
  status: 'untested' | 'connected' | 'error';
  lastChecked?: string;
}

export interface SshGlobalSettings {
  openSshAgentAutoStart: boolean;
  windowsOpenSshPath: string;
  defaultKeyDir: string;
  useGitSshCommandEnv: boolean;
}

export interface GitHubAccessSettings {
  authMethod: GitHubAuthMethod;
  repoOwnerSlashName: string;
  defaultBranch: string;
  gitUserName: string;
  gitUserEmail: string;
  tokenInput: string;
  scopes: {
    repo: boolean;
    workflow: boolean;
    writePackages: boolean;
    readUser: boolean;
  };
  autoSignCommits: boolean;
  lastVerifyStatus: 'idle' | 'checking' | 'ok' | 'error';
  lastVerifyMessage: string;
}

export interface ModelRole {
  id: string;
  name: string;
  persona: RolePersonaKind;
  tagline: string;
  systemPrompt: string;
  defaultMode: AgentMode;
  recommendedTemp: number;
  accentHex: string;
  isCustom?: boolean;
}

export type GeneralAgentAuthorityMode = 'standard' | 'god' | 'profi';

export interface ProfiActivationAudit {
  activatedAt: string;
  controlPhraseVerified: boolean;
  stage1Accepted: boolean;
  stage3WaiverAccepted: boolean;
}

export interface CustomSubagentBlueprint {
  id: string;
  name: string;
  purpose: string;
  instructions: string;
  allowedCapabilities: string[];
  readOnly: boolean;
  createdBy: 'general-agent' | 'user';
  createdAt: string;
  lastTaskPrompt?: string;
  lastResultSummary?: string;
  lastStatus?: 'idle' | 'running' | 'completed' | 'failed';
}

export interface CriticalActionConfirmationRequest {
  id: string;
  operationId?: string;
  actionType: 'command' | 'file_write' | 'file_delete' | 'git_mutate' | 'system_path' | 'bulk_operation';
  ruleId: string;
  riskLevel: 'critical' | 'high';
  titleRu: string;
  titleEn: string;
  descriptionRu: string;
  descriptionEn: string;
  targetSummary: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  projectId: string;
  status: 'pending' | 'confirmed' | 'rejected';
  resultOutput?: string;
}

export interface GeneralAgentConfig {
  instructions: string;
  behaviorSchema: string;
  systemPrompt: string;
  authorityMode?: GeneralAgentAuthorityMode;
  profiActivation?: ProfiActivationAudit | null;
  customSubagents?: CustomSubagentBlueprint[];
}

export interface PermissionRule {
  id: string;
  category: 'Файловая система' | 'Терминал' | 'Сеть и модели' | 'Безопасность' | 'Оркестрация';
  title: string;
  description: string;
  policy: PermissionPolicy;
}

export interface ModelDirective {
  id: string;
  category: 'Архитектура' | 'Качество кода' | 'Безопасность' | 'Стиль ответа';
  title: string;
  instruction: string;
  enabled: boolean;
  isCustom?: boolean;
}

export interface PipelineStage {
  id: string;
  stepNumber: number;
  title: string;
  shortGoal: string;
  assignedRoleId: string;
  mode: AgentMode;
  outputArtifact: string;
  status: 'idle' | 'running' | 'done' | 'error';
  resultNote?: string;
}

export interface ProjectFile {
  path: string;
  name: string;
  folder: string;
  language: string;
  sizeBytes?: number;
  content: string;
  originalContent: string;
  inContext: boolean;
  tokensEstimate: number;
  sha256?: string;
}

export interface Checkpoint {
  id: string;
  label: string;
  timestamp: string;
  actionSummary: string;
  filesSnapshot: Record<string, string | null>;
}

export interface DiffProposal {
  id: string;
  filePath: string;
  summary: string;
  oldContent: string;
  expectedSha256: string | null;
  newContent: string;
  status: 'pending' | 'applied' | 'rejected';
  checkpointId?: string;
}

export interface CommandProposal {
  id: string;
  shell: 'powershell' | 'cmd' | 'sh';
  command: string;
  cwd: string;
  description: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped';
  output: string[];
  exitCode?: number;
  canDiagnose?: boolean;
}

export interface ChatAttachment {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  content: string;
  isBinary?: boolean;
}

export interface AgentMessage {
  id: string;
  operationId?: string;
  role: 'user' | 'assistant';
  mode: AgentMode;
  roleId?: string;
  roleName?: string;
  providerLabel?: string;
  modelName?: string;
  timestamp: string;
  startedAt?: number;
  durationMs?: number;
  content: string;
  attachments?: Array<{ name: string; size: number; mimeType?: string }>;
  readFiles?: string[];
  openedFiles?: string[];
  webSources?: Array<{ title: string; url: string }>;
  diff?: DiffProposal;
  command?: CommandProposal;
  taskProposal?: ProjectTaskProposal;
  checkpointId?: string;
  subagentRun?: SubagentRun;
  criticalConfirmations?: CriticalActionConfirmationRequest[];
  skillLearned?: boolean;
  savedNoteId?: string;
  tokenUsage?: ModelTokenUsage;
  diagnostic?: DiagnosticError;
  isStreaming?: boolean;
}

export interface ChatSession {
  id: string;
  projectId?: string;
  title: string;
  updatedAt: string;
  mode: AgentMode;
  messages: AgentMessage[];
  archivedAt?: string;
}

export interface GgufFileVariant {
  filename: string;
  quant: string;
  sizeBytes: number;
  sizeGb: number;
  sha256: string | null;
  downloadUrl: string;
}

export interface ModelCatalogItem {
  id: string;
  repoId: string;
  name: string;
  author: string;
  description?: string;
  downloads: number;
  likes: number;
  license: string;
  lastModified: string;
  tags: string[];
  quantizations: string[];
  defaultQuant: string;
  sizeGb: number;
  minVramGb: number;
  minRamGb: number;
  sha256?: string;
  source: 'curated' | 'huggingface' | 'direct-url';
  url: string;
  files?: GgufFileVariant[];
}

export interface LocalModel {
  id: string;
  repoId: string;
  name: string;
  quant: string;
  filename: string;
  sourceType?: 'huggingface' | 'direct-url' | 'ollama' | 'local-import';
  downloadUrl?: string;
  sizeGb: number;
  minVramGb: number;
  minRamGb: number;
  license: string;
  sha256: string;
  expectedSha256?: string | null;
  computedSha256?: string | null;
  sha256Verified?: boolean;
  localPath: string;
  status: 'queued' | 'downloading' | 'paused' | 'verifying' | 'ready' | 'corrupt' | 'error';
  progressPct: number;
  speedBps?: number;
  speedMbps: number;
  etaSeconds?: number | null;
  downloadedBytes: number;
  totalBytes: number;
  errorMessage?: string;
}

export interface InferenceSettings {
  gpuBackend: GpuBackend;
  detectedGpuName: string;
  detectedBackend: string;
  temperature: number;
  contextSize: number;
  gpuLayers: number | null;
  maxVramGb: number;
  maxRamGb: number;
}

export interface AppSettings {
  modelsDir: string;
  llamaServerPath: string;
  autoStartLlamaServer: boolean;
  llamaServerStartupDelaySeconds: number;
  autoCheckSha256: boolean;
  includeOpenFilesByDefault: boolean;
  includeTreeByDefault: boolean;
  cloudFallbackProvider: 'none' | 'openai' | 'anthropic' | 'gemini';
  cloudFallbackKey: string;
}

export interface PersistedAppSettings {
  providerFallbackOrder?: string[];
  providerQuotaAlerts?: ProviderQuotaAlertSettings;
  systemConfig?: import('../data/systemConfig').SystemConfig;
  tokenBudget?: TokenBudgetSettings;
  chatModesConfig?: ChatModesConfig;
  llamaOptimization?: import('../../shared/contracts/llamaOptimization').LlamaOptimizationSettings;
  theme: 'dark' | 'light';
  uiStyle: UiStylePreset;
  pageHeaderStyle?: PageHeaderStyle;
  settingsSection: SettingsSectionId;
  appNavigationWidth: number;
  chatVisibility: ChatVisibilitySettings;
  navigationVisibility?: NavigationVisibilitySettings;
  inferenceSettings: Pick<
    InferenceSettings,
    'gpuBackend' | 'temperature' | 'contextSize' | 'gpuLayers' | 'maxVramGb' | 'maxRamGb'
  >;
  appSettings: AppSettings;
  roles: ModelRole[];
  generalAgentConfig?: GeneralAgentConfig;
  activeRoleId: string;
  enabledRoleIds?: string[];
  modelCategory: AiProviderCategory;
  modelSource: AiProviderCategory;
  providerSelectionByCategory: Record<AiProviderCategory, string>;
  permissions: PermissionRule[];
  directives: ModelDirective[];
  pipelineStages: PipelineStage[];
  pipelineProjectName: string;
  pipelineStack: string;
  sshKeys: SshKeyProfile[];
  activeSshKeyId: string;
  sshHosts: SshHostEntry[];
  sshSettings: SshGlobalSettings;
  githubAccess: GitHubAccessSettings;
  freeProviders: FreeProviderProfile[];
  dismissedBuiltInProviderIds?: string[];
  activeProviderId: string;
  skills: AgentSkill[];
  memoryDocs: AgentMemoryDoc[];
  subagentConfig: SubagentConfig;
  executionEnv: ExecutionEnvConfig;
  gateways: GatewayChannelConfig[];
  mcpServers?: McpServerConfig[];
  hooks?: AppHookConfig[];
  voiceConfig?: VoiceSettingsConfig;
}

export type VoiceModelKind = 'stt' | 'tts';
export type VoiceEngineAdapterId = 'whisper-cpp' | 'piper' | 'kokoro-http' | 'openai-compatible';
export type VoiceRuntimeState = 'idle' | 'recording' | 'transcribing' | 'speaking' | 'error';
export type VoiceQualityTier = 'neural-hd' | 'neural-fast' | 'multilingual';

export interface VoiceProfileOption {
  id: string;
  label: string;
  language: string;
  gender: 'female' | 'male' | 'neutral';
  tone: string;
  engine: VoiceEngineAdapterId;
  defaultSpeed?: number;
}

export interface VoiceCatalogModel {
  id: string;
  kind: VoiceModelKind;
  engine: VoiceEngineAdapterId;
  name: string;
  repoId: string;
  filename: string;
  companionConfigFilename?: string;
  companionConfigUrl?: string;
  downloadUrl: string;
  sizeMb: number;
  languages: string[];
  qualityTier: VoiceQualityTier;
  license: string;
  description: string;
  requirementsNote: string;
  defaultVoiceId?: string;
  voiceProfiles?: VoiceProfileOption[];
}

export interface LocalVoiceModel {
  id: string;
  catalogId?: string;
  kind: VoiceModelKind;
  engine: VoiceEngineAdapterId;
  name: string;
  filename: string;
  sourceType: 'huggingface' | 'direct-url' | 'local-import';
  downloadUrl?: string;
  companionConfigUrl?: string;
  localPath: string;
  configPath?: string;
  partPath?: string;
  languages: string[];
  license: string;
  expectedSha256: string | null;
  computedSha256: string | null;
  sha256Verified: boolean;
  status: 'queued' | 'downloading' | 'paused' | 'verifying' | 'ready' | 'corrupt' | 'missing' | 'error';
  progressPct: number;
  speedBps: number;
  speedMbps: number;
  etaSeconds: number | null;
  downloadedBytes: number;
  totalBytes: number;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VoiceSettingsConfig {
  voiceModeEnabled: boolean;
  autoSendTranscript: boolean;
  autoSpeakResponses: boolean;
  autoConnectToProject?: boolean;
  connectedProjectId?: string;
  voiceServerPort?: number;
  sttProvider: 'local-whisper' | 'openai-compatible';
  sttModelId: string;
  sttEndpointUrl: string;
  sttEndpointModel: string;
  sttBinaryPath: string;
  sttLanguage: 'ru' | 'en' | 'auto';
  sttApiKey: string;
  sttSecretConfigured?: boolean;
  ttsProvider: 'local-piper' | 'kokoro-http' | 'openai-compatible';
  ttsModelId: string;
  ttsEndpointUrl: string;
  ttsEndpointModel: string;
  ttsBinaryPath: string;
  ttsVoiceId: string;
  ttsSpeed: number;
  ttsFormat: 'wav' | 'mp3' | 'opus';
  ttsStylePrompt: string;
  ttsApiKey: string;
  ttsSecretConfigured?: boolean;
  voiceModelsDir: string;
}

export interface VoiceAdapterProbeStatus {
  ready: boolean;
  adapter: string;
  reason: string;
  binaryFound: boolean;
  binaryPath: string | null;
  modelReady: boolean;
  modelPath: string | null;
  endpointReachable: boolean;
  remoteVoices?: string[];
}

export interface VoiceRuntimeProbe {
  checkedAt: string;
  voiceModelsDir: string;
  usesWindowsSystemTts: false;
  stt: VoiceAdapterProbeStatus;
  tts: VoiceAdapterProbeStatus;
}

export interface VoiceServerStatusSnapshot {
  status: 'stopped' | 'starting' | 'ready' | 'error';
  host: string;
  port: number;
  baseUrl: string;
  startedAt: string | null;
  sttReady: boolean;
  ttsReady: boolean;
  sttReason: string;
  ttsReason: string;
  connectedProjectId: string | null;
  connectedProjectName: string | null;
  logs: string[];
  error: string | null;
}

export interface VoiceInstallOperationProgress {
  active: boolean;
  engine: 'piper' | 'whisper' | null;
  phase: 'idle' | 'searching' | 'downloading' | 'extracting' | 'verifying' | 'completed' | 'error';
  message: string;
  percent: number | null;
  updatedAt: string;
}

export interface VoiceEngineInstallStatus {
  runtimeRoot: string;
  piper: {
    installed: boolean;
    executablePath: string | null;
    version: string | null;
    canAutoInstall: boolean;
    installNote: string;
  };
  whisper: {
    installed: boolean;
    executablePath: string | null;
    serverExecutablePath: string | null;
    version: string | null;
    canAutoInstall: boolean;
    installNote: string;
  };
  operation: VoiceInstallOperationProgress;
}

export interface TrayNotification {
  id: string;
  title: string;
  detail: string;
  timestamp: string;
  read: boolean;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  endpoint: string;
  command?: string;
  args?: string[];
  enabled: boolean;
  lastCheckedAt?: string;
  lastStatus?: 'idle' | 'ok' | 'error';
  lastMessage?: string;
  discoveredTools?: Array<{ name: string; description?: string }>;
}

export type AppHookEvent =
  | 'pre_file_write'
  | 'post_file_write'
  | 'pre_command'
  | 'post_command'
  | 'team_run_start'
  | 'team_run_finish';

export interface AppHookConfig {
  id: string;
  name: string;
  event: AppHookEvent;
  command: string;
  enabled: boolean;
  timeoutMs?: number;
  lastRunAt?: string;
  lastExitCode?: number | null;
  lastOutput?: string;
}

export interface AgentHandoffFileEntry {
  path: string;
  purpose: string;
  evidence: 'listed' | 'searched' | 'read';
  excerpts?: Array<{ startLine?: number; endLine?: number; content: string }>;
}

export interface AgentHandoffContract {
  schemaVersion: 1;
  taskId: string;
  operationId: string;
  parentOperationId?: string;
  fromRole: string;
  toRole: string;
  objective: string;
  acceptanceCriteria: string[];
  procedureRefs: Array<{ id: string; version: string }>;
  project: {
    projectId: string;
    rootLabel?: string;
    constraints: string[];
  };
  files: AgentHandoffFileEntry[];
  findings: string[];
  completedSteps: string[];
  unresolvedQuestions: string[];
  allowedCapabilities: string[];
  outputFormat: string;
  status: 'ready' | 'completed' | 'blocked' | 'needs_more_context' | 'failed' | 'cancelled';
}

export interface WorkerResultFinding {
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  statement: string;
  evidence: string[];
  impact: string;
  recommendation: string;
}

export interface WorkerResultCheck {
  command: string;
  status: 'passed' | 'failed' | 'skipped' | 'unavailable';
  exitCode: number | null;
  output: string;
}

export interface WorkerResultContract {
  schemaVersion: 1;
  taskId: string;
  operationId: string;
  status: 'completed' | 'blocked' | 'needs_more_context' | 'failed' | 'cancelled';
  summary: string;
  findings: WorkerResultFinding[];
  filesInspected: string[];
  checks: WorkerResultCheck[];
  unresolvedQuestions: string[];
  limitations: string[];
}

export interface TeamTaskExecutionRecord {
  cycle: number;
  taskId: string;
  operationId: string;
  roleId: string;
  roleTitle: string;
  knowledgeDocId: string;
  knowledgeVersion: string;
  modelTier: 'lightweight' | 'standard' | 'strong';
  providerId: string;
  modelName: string;
  usedLiveLlm: boolean;
  handoff: AgentHandoffContract;
  result: WorkerResultContract;
  validationOk: boolean;
  validationErrors: string[];
  durationMs: number;
  tokenUsage?: {
    promptTokens: number | null;
    completionTokens: number | null;
    totalTokens: number | null;
    estimatedPromptTokens: number;
    estimatedCompletionTokens?: number;
    contextPackageTokens: number;
  };
}

export interface TeamExecutionResult {
  ok: boolean;
  operationId: string;
  projectId: string;
  objective: string;
  riskLevel: 'low' | 'medium' | 'high';
  acceptanceCriteria: string[];
  status: 'completed' | 'blocked' | 'failed' | 'cancelled';
  cyclesExecuted: number;
  maxCycles: number;
  maxTasksPerCycle: number;
  tasks: TeamTaskExecutionRecord[];
  verifiedFiles: string[];
  unresolvedQuestions: string[];
  limitations: string[];
  finalReport: string;
  contextIsolation?: {
    workersCount: number;
    workerContextPackageTokens: number;
    workerActualPromptTokens: number;
    workerEstimatedPromptTokens: number;
    workerCompletionTokens: number;
    workerEstimatedCompletionTokens: number;
    dispatcherPromptTokens: number;
    dispatcherCompletionTokens: number;
    dispatcherEstimatedPromptTokens: number;
    dispatcherEstimatedCompletionTokens: number;
    dispatcherRequests: number;
    dispatcherActualUsageRequests: number;
    teamActualPromptTokens: number;
    teamActualCompletionTokens: number;
    teamActualTotalTokens: number;
    teamActualUsageComplete: boolean;
    teamLlmRequests: number;
    teamEstimatedPromptTokens: number;
    teamEstimatedCompletionTokens: number;
    teamEstimatedTotalTokens: number;
    singleAgentContextBaselineTokens: number;
    singleAgentContextBaselineIsEstimate: boolean;
    multiAgentMainContextTokens: number;
    estimatedTokensSavedInMainContext: number;
    repeatedParentContextTokensAvoided: number;
  };
  startedAt: string;
  finishedAt: string;
}

export type OccModelTier = 'lightweight' | 'standard' | 'strong';

export interface OccRoleOverride {
  roleKey: string;
  title?: string;
  readOnly?: boolean;
  modelTier?: OccModelTier;
  allowedCapabilities?: string[];
}

export interface OccOrchestrationLimits {
  teamMaxCycles: number;
  teamMaxTasksPerCycle: number;
  teamMaxContextRetries: number;
  playbookDefaultMaxPhases: number;
  playbookDefaultMaxToolCalls: number;
  playbookDefaultMaxDurationMs: number;
  godModeConfirmTtlMs: number;
}

export interface OccPresentationConfig {
  actionStatusTexts: {
    idle_ready: string;
    idle_generating: string;
    idle_loading: string;
    idle_stopped: string;
    idle_error: string;
    thinking: string;
    reading: string;
    editing: string;
    writing: string;
    terminal: string;
  };
  chatInfoMessages: {
    generating: string;
    reading: string;
    editing: string;
    writing: string;
    terminal: string;
    thinking: string;
  };
  avatarColors: {
    developer: string;
    architect: string;
    reviewer: string;
    qa: string;
    custom: string;
    active: string;
    thinking: string;
    waiting: string;
    error: string;
    sleeping: string;
  };
  terminalTemplate: {
    showTimestamp: boolean;
    prefix: string;
    statusPendingLabel: string;
    statusRunningLabel: string;
    statusSuccessLabel: string;
    statusFailedLabel: string;
    logLinePrefix: string;
  };
  journalTemplate: {
    showRoleBadge: boolean;
    defaultPrefix: string;
  };
}

export interface OccRuntimeConfig {
  version: 1;
  updatedAt: string;
  roleOverrides: Record<string, OccRoleOverride>;
  orchestrationLimits: OccOrchestrationLimits;
  presentation: OccPresentationConfig;
}

export interface OccFileBackup {
  path: string;
  existedBefore: boolean;
  previousContent: string | null;
  afterContent: string;
}

export interface OccChangeHistoryEntry {
  id: string;
  timestamp: string;
  kind: 'config' | 'file' | 'recommendation';
  title: string;
  target: string;
  summary: string;
  beforeSnapshot?: OccRuntimeConfig;
  afterSnapshot?: OccRuntimeConfig;
  /** Legacy single-file snapshot retained for existing OCC history entries. */
  fileBackup?: OccFileBackup;
  /** Complete snapshot for an atomic multi-file OCC change. */
  fileBackups?: OccFileBackup[];
  rolledBack?: boolean;
  rolledBackAt?: string;
}

export interface OccWorkspaceFileEntry {
  path: string;
  name: string;
  folder: string;
  category: 'doc' | 'schema' | 'backend' | 'frontend' | 'tauri' | 'designer' | 'config';
  sizeBytes: number;
  lineCount: number;
  editable: boolean;
  importanceLevel: 'critical' | 'high' | 'medium';
  frontmatter?: {
    id?: string;
    version?: string;
    status?: string;
    ownerRole?: string;
    triggers?: string[];
  };
  outgoingRefs: string[];
  incomingRefs: string[];
  brokenRefs: string[];
  isOrphan: boolean;
}

export interface OccFileImpactAnalysis {
  path: string;
  riskLevel: 'critical' | 'high' | 'medium';
  isCriticalCoreFile: boolean;
  affectedModules: string[];
  affectedRoles: string[];
  contractsAtRisk: string[];
  incomingRefCount: number;
  warningSummary: string;
}

export interface OccRecommendation {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'info';
  category: 'security' | 'contracts' | 'documentation' | 'orchestration' | 'ui-runtime';
  title: string;
  whatsWrong: string;
  whyItMatters: string;
  howToFix: string;
  affectedFiles: string[];
  canAutoFix: boolean;
  autoFixKind?: 'config' | 'file';
  autoFixLabel?: string;
  autoFixPreview?: string;
}

export interface OccWorkspaceState {
  generatedAt: string;
  rootDir: string;
  config: OccRuntimeConfig;
  effectiveRoles: Array<{
    roleKey: string;
    knowledgeDocId: string;
    uiRoleId: string;
    title: string;
    readOnly: boolean;
    modelTier: OccModelTier;
    allowedCapabilities: string[];
    overridden: boolean;
  }>;
  authorityMode: GeneralAgentAuthorityMode;
  profiVerified: boolean;
  pendingConfirmationsCount: number;
  files: OccWorkspaceFileEntry[];
  stats: {
    totalFiles: number;
    docsCount: number;
    draftDocsCount: number;
    approvedDocsCount: number;
    orphanDocsCount: number;
    brokenLinksCount: number;
    schemasCount: number;
    backendFilesCount: number;
    frontendFilesCount: number;
  };
  recommendations: OccRecommendation[];
  history: OccChangeHistoryEntry[];
}

export type ErrorRecordStatus = 'open' | 'in_progress' | 'resolved' | 'dismissed';

export type ErrorRemediationTaskStatus =
  | 'pending'
  | 'planned'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ErrorSubagentKind = 'builtin' | 'custom';

export interface ErrorSubagentOption {
  id: string;
  name: string;
  kind: ErrorSubagentKind;
  roleKey?: string;
  uiRoleId?: string;
  description: string;
  readOnly: boolean;
  allowedCapabilities: string[];
}

export interface ErrorResolutionPlanStep {
  id: string;
  stepNumber: number;
  title: string;
  description: string;
  targetArea?: string;
  status: 'pending' | 'in_progress' | 'completed' | 'skipped';
}

export interface ErrorRemediationTask {
  id: string;
  errorId: string;
  journalEventId?: string | null;
  operationId?: string | null;
  correlationId?: string | null;
  recommendationIndex: number;
  recommendationText: string;
  title: string;
  timestamp: string;
  errorTimestamp: string;
  projectId: string | null;
  projectName: string;
  agentName: string;
  errorCategory: DiagnosticCategory;
  errorSummary: string;
  assignedSubagentId: string;
  assignedSubagentName: string;
  assignedSubagentKind: ErrorSubagentKind;
  resolutionPlan: ErrorResolutionPlanStep[];
  subagentRecommendations: string[];
  subagentAnalysisSummary?: string | null;
  usedLiveLlm?: boolean;
  providerId?: string | null;
  modelName?: string | null;
  executionSessionId?: string | null;
  status: ErrorRemediationTaskStatus;
  createdAt: string;
  updatedAt: string;
  executedAt?: string | null;
}

export interface ErrorTriageRecord {
  errorId: string;
  status: ErrorRecordStatus;
  notes?: string;
  updatedAt: string;
  autoManaged?: boolean;
  fingerprint?: string;
}

export interface ErrorOccurrence {
  journalEventId: string;
  timestamp: string;
  diagnosticErrorId: string;
}

export interface ErrorRegistryBindingSchema {
  schemaVersion: 1;
  errorToTasks: Record<string, string[]>;
  taskToSubagent: Record<
    string,
    {
      subagentId: string;
      subagentName: string;
      subagentKind: ErrorSubagentKind;
      assignedAt: string;
    }
  >;
}

export interface ErrorRegistryEntry {
  errorId: string;
  fingerprint: string;
  journalEventId: string;
  timestamp: string;
  firstOccurrenceAt: string;
  lastOccurrenceAt: string;
  occurrenceCount: number;
  occurrences: ErrorOccurrence[];
  projectId: string | null;
  projectName: string;
  agentId: string | null;
  agentName: string;
  title: string;
  description: string;
  recommendations: string[];
  diagnostic: DiagnosticError;
  status: ErrorRecordStatus;
  linkedTaskIds: string[];
  linkedTasksSummary: {
    total: number;
    pending: number;
    planned: number;
    inProgress: number;
    completed: number;
    failed: number;
    cancelled: number;
    dominantStatus: ErrorRemediationTaskStatus | null;
  };
}

export interface ErrorRemediationSystemSettings {
  autoCreateTasks: boolean;
  autoAssignSubagent: boolean;
  defaultSubagentId: string;
}

export interface ErrorRegistryOverviewResponse {
  ok: true;
  errors: ErrorRegistryEntry[];
  tasks: ErrorRemediationTask[];
  subagents: ErrorSubagentOption[];
  bindings: ErrorRegistryBindingSchema;
  settings: ErrorRemediationSystemSettings;
  stats: {
    totalErrors: number;
    openErrors: number;
    inProgressErrors: number;
    resolvedErrors: number;
    totalTasks: number;
    completedTasks: number;
    activeTasks: number;
  };
}


