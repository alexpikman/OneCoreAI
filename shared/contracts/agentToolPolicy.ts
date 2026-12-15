export type AgentToolPolicyTier = 'lite' | 'standard' | 'profi';

export type ToolAccessDecision = 'allow' | 'confirm' | 'deny';

export type AgentAuthorityModeInput = 'standard' | 'god' | 'profi' | 'god-pro';

export interface AgentToolPolicyOverride {
  lite?: ToolAccessDecision;
  standard?: ToolAccessDecision;
  profi?: ToolAccessDecision;
  allowInPlan?: boolean;
}

export interface AgentRolePolicyOverride {
  allowedCapabilities?: string[];
  readOnly?: boolean;
}

export interface AgentToolPolicyDocument {
  version: 1;
  updatedAt: string;
  updatedBy?: string;
  toolOverrides: Record<string, AgentToolPolicyOverride>;
  roleOverrides: Record<string, AgentRolePolicyOverride>;
}

export interface ToolPolicyTierBaseline {
  lite: ToolAccessDecision;
  standard: ToolAccessDecision;
  profi: ToolAccessDecision;
  allowInPlan: boolean;
  isSystemHostTool?: boolean;
  isOrchestrationSys?: boolean;
  parentGroupId?: string;
  labelRu?: string;
}

export const POLICY_TIERS: readonly AgentToolPolicyTier[] = ['lite', 'standard', 'profi'] as const;

export const POLICY_TIER_LABELS: Record<AgentToolPolicyTier, { code: string; label: string; hint: string }> = {
  lite: {
    code: 'LITE',
    label: 'LITE (Standard)',
    hint: 'Базовый безопасный режим с проектными разрешениями и confirm на критичные действия.',
  },
  standard: {
    code: 'STANDARD',
    label: 'STANDARD (Expert)',
    hint: 'Расширенный проектный режим с подтверждением опасных операций и системных конфигов.',
  },
  profi: {
    code: 'PROFI',
    label: 'PROFI',
    hint: 'Полный системный режим с доступом к ОС и минимальными ограничениями по умолчанию.',
  },
};

export const TOOL_ACCESS_DECISION_LABELS: Record<ToolAccessDecision, string> = {
  allow: 'Авто',
  confirm: 'Подтверждение',
  deny: 'Запрет',
};

export const PROFI_HOST_SUBTOOL_IDS = [
  'list_directory',
  'read_any_file',
  'write_any_file',
  'delete_any_file',
  'exec_system_command',
] as const;

export const AGENT_TOOL_POLICY_BASELINE: Record<string, ToolPolicyTierBaseline> = {
  list_project_files: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  read_project_file: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  search_project_code: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  run_agent_script: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  open_project_file: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  list_knowledge_documents: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  read_knowledge_document: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  write_project_file: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  edit_project_file: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  delete_project_file: { lite: 'deny', standard: 'confirm', profi: 'allow', allowInPlan: false },
  undo_project_action: { lite: 'confirm', standard: 'confirm', profi: 'confirm', allowInPlan: false },
  exec_project_command: { lite: 'allow', standard: 'confirm', profi: 'allow', allowInPlan: false },
  run_project_git: { lite: 'confirm', standard: 'confirm', profi: 'allow', allowInPlan: false },
  run_lifecycle_hooks: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  run_approved_team_execution: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  approve_graph: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true, isOrchestrationSys: true },
  decompose_tasks: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true, isOrchestrationSys: true },
  manage_project_tasks: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  project_memory: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  web_search: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  web_read: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  mcp_inspect: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: true },
  remote_ssh_and_github: { lite: 'confirm', standard: 'confirm', profi: 'confirm', allowInPlan: false },
  create_custom_subagent: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  delegate_subagent_task: { lite: 'allow', standard: 'allow', profi: 'allow', allowInPlan: false },
  god_pro_system_access: {
    lite: 'deny',
    standard: 'deny',
    profi: 'allow',
    allowInPlan: false,
    isSystemHostTool: true,
    labelRu: 'Группа инструментов хоста PROFI',
  },
  list_directory: {
    lite: 'deny',
    standard: 'deny',
    profi: 'allow',
    allowInPlan: false,
    isSystemHostTool: true,
    parentGroupId: 'god_pro_system_access',
    labelRu: 'Просмотр любых каталогов ОС (list_directory)',
  },
  read_any_file: {
    lite: 'deny',
    standard: 'deny',
    profi: 'allow',
    allowInPlan: false,
    isSystemHostTool: true,
    parentGroupId: 'god_pro_system_access',
    labelRu: 'Чтение любых файлов ОС (read_any_file)',
  },
  write_any_file: {
    lite: 'deny',
    standard: 'deny',
    profi: 'allow',
    allowInPlan: false,
    isSystemHostTool: true,
    parentGroupId: 'god_pro_system_access',
    labelRu: 'Запись любых файлов ОС (write_any_file)',
  },
  delete_any_file: {
    lite: 'deny',
    standard: 'deny',
    profi: 'allow',
    allowInPlan: false,
    isSystemHostTool: true,
    parentGroupId: 'god_pro_system_access',
    labelRu: 'Удаление любых файлов ОС (delete_any_file)',
  },
  exec_system_command: {
    lite: 'deny',
    standard: 'deny',
    profi: 'allow',
    allowInPlan: false,
    isSystemHostTool: true,
    parentGroupId: 'god_pro_system_access',
    labelRu: 'Выполнение команд ОС (exec_system_command)',
  },
};

export function canonicalizePolicyToolId(toolId: string): string {
  const normalized = toolId.trim();
  if (normalized === 'run_project_command') return 'exec_project_command';
  return normalized;
}

export function authorityModeToPolicyTier(mode: unknown): AgentToolPolicyTier {
  if (mode === 'profi' || mode === 'god-pro') return 'profi';
  if (mode === 'god' || mode === 'standard-expert') return 'standard';
  return 'lite';
}

export function policyTierToAuthorityMode(tier: AgentToolPolicyTier): 'standard' | 'god' | 'profi' {
  if (tier === 'profi') return 'profi';
  if (tier === 'standard') return 'god';
  return 'standard';
}

export function createDefaultAgentToolPolicy(): AgentToolPolicyDocument {
  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    toolOverrides: {},
    roleOverrides: {},
  };
}

const VALID_DECISIONS = new Set<string>(['allow', 'confirm', 'deny']);
const SAFE_ID_RE = /^[a-zA-Z0-9._:-]{1,96}$/;

export function isValidToolAccessDecision(value: unknown): value is ToolAccessDecision {
  return typeof value === 'string' && VALID_DECISIONS.has(value);
}

export function normalizeAgentToolPolicy(raw: unknown): AgentToolPolicyDocument {
  const fallback = createDefaultAgentToolPolicy();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
  const obj = raw as Record<string, unknown>;

  const toolOverrides: Record<string, AgentToolPolicyOverride> = {};
  if (obj.toolOverrides && typeof obj.toolOverrides === 'object' && !Array.isArray(obj.toolOverrides)) {
    for (const [rawKey, rawVal] of Object.entries(obj.toolOverrides as Record<string, unknown>)) {
      const toolId = canonicalizePolicyToolId(rawKey);
      if (!SAFE_ID_RE.test(toolId)) continue;
      if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
      const entry = rawVal as Record<string, unknown>;
      const clean: AgentToolPolicyOverride = {};
      if (isValidToolAccessDecision(entry.lite)) clean.lite = entry.lite;
      if (isValidToolAccessDecision(entry.standard)) clean.standard = entry.standard;
      if (isValidToolAccessDecision(entry.profi)) clean.profi = entry.profi;
      if (typeof entry.allowInPlan === 'boolean') clean.allowInPlan = entry.allowInPlan;
      if (
        clean.lite !== undefined ||
        clean.standard !== undefined ||
        clean.profi !== undefined ||
        clean.allowInPlan !== undefined
      ) {
        toolOverrides[toolId] = clean;
      }
    }
  }

  const roleOverrides: Record<string, AgentRolePolicyOverride> = {};
  if (obj.roleOverrides && typeof obj.roleOverrides === 'object' && !Array.isArray(obj.roleOverrides)) {
    for (const [rawRole, rawVal] of Object.entries(obj.roleOverrides as Record<string, unknown>)) {
      const roleKey = rawRole.trim().toLowerCase();
      if (!SAFE_ID_RE.test(roleKey)) continue;
      if (!rawVal || typeof rawVal !== 'object' || Array.isArray(rawVal)) continue;
      const entry = rawVal as Record<string, unknown>;
      const clean: AgentRolePolicyOverride = {};
      if (Array.isArray(entry.allowedCapabilities)) {
        clean.allowedCapabilities = Array.from(
          new Set(
            entry.allowedCapabilities
              .filter((c): c is string => typeof c === 'string' && SAFE_ID_RE.test(c.trim()))
              .map((c) => c.trim()),
          ),
        );
      }
      if (typeof entry.readOnly === 'boolean') {
        clean.readOnly = entry.readOnly;
      }
      if (clean.allowedCapabilities !== undefined || clean.readOnly !== undefined) {
        roleOverrides[roleKey] = clean;
      }
    }
  }

  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt : new Date().toISOString(),
    ...(typeof obj.updatedBy === 'string' && obj.updatedBy.trim() ? { updatedBy: obj.updatedBy.trim().slice(0, 80) } : {}),
    toolOverrides,
    roleOverrides,
  };
}
