import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Database,
  Lock,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Users,
} from 'lucide-react';
import {
  AGENT_TOOL_POLICY_BASELINE,
  canonicalizePolicyToolId,
  createDefaultAgentToolPolicy,
  normalizeAgentToolPolicy,
  POLICY_TIER_LABELS,
  POLICY_TIERS,
  TOOL_ACCESS_DECISION_LABELS,
  type AgentRolePolicyOverride,
  type AgentToolPolicyDocument,
  type AgentToolPolicyOverride,
  type AgentToolPolicyTier,
  type ToolAccessDecision,
} from '../../../shared/contracts/agentToolPolicy';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { grantScopedSideEffectClickApproval } from '../../utils/sideEffectApproval';

export interface PolicyToolTierSnapshot {
  lite: ToolAccessDecision;
  standard: ToolAccessDecision;
  profi: ToolAccessDecision;
  allowInPlan: boolean;
  overriddenTiers: AgentToolPolicyTier[];
  allowInPlanOverridden: boolean;
  hasAnyOverride: boolean;
}

export interface PolicyEffectiveRole {
  roleKey: string;
  title: string;
  knowledgeDocId: string;
  readOnly: boolean;
  modelTier: 'lightweight' | 'standard' | 'strong';
  allowedCapabilities: string[];
}

export interface PolicyRegistryToolEntry {
  toolId: string;
  capabilityKey: string | null;
  title: string;
  subtitle: string;
  category: 'filesystem' | 'mutation' | 'execution' | 'knowledge-orchestration' | 'web-external';
  isSysSingleSubagent: boolean;
  subagentAccess: Array<{
    roleKey: string;
    title: string;
    capability: string;
    accessMode: 'read-only' | 'proposal-only' | 'orchestration';
    readOnly: boolean;
  }>;
  tierAccess: PolicyToolTierSnapshot;
  hostSubTools?: Array<{
    toolId: string;
    label: string;
    tierAccess: PolicyToolTierSnapshot;
  }>;
}

export interface ToolAccessPolicyApiResponse {
  ok: boolean;
  coreFilePath?: string;
  policy?: AgentToolPolicyDocument;
  registry?: {
    tools: PolicyRegistryToolEntry[];
    effectiveRoles: PolicyEffectiveRole[];
    policyUpdatedAt: string;
  };
  error?: string;
}

const CAPABILITY_LABELS: Record<string, string> = {
  list_files: 'list_files',
  read_file: 'read_file',
  search_code: 'search_code',
  write_file_proposal: 'write_file_proposal',
  delete_file: 'delete_file',
  exec_project_command: 'exec_project_command',
  run_project_git: 'run_project_git',
  run_lifecycle_hooks: 'run_lifecycle_hooks',
  manage_tasks: 'manage_tasks',
  project_memory: 'project_memory',
  web_search: 'web_search',
  web_read: 'web_read',
  mcp_inspect: 'mcp_inspect',
  remote_ssh_and_github: 'remote_ssh_and_github',
  approve_graph: 'approve_graph (SYS)',
  decompose_tasks: 'decompose_tasks (SYS)',
  create_custom_subagent: 'create_custom_subagent',
  delegate_subagent_task: 'delegate_subagent_task',
  knowledge_read: 'knowledge_read',
};

const ALL_CAPABILITIES = Object.keys(CAPABILITY_LABELS);

const DECISION_OPTIONS: readonly ToolAccessDecision[] = ['allow', 'confirm', 'deny'] as const;

const SHORT_DECISION_LABELS: Record<ToolAccessDecision, string> = {
  allow: 'Авто',
  confirm: 'Подтв.',
  deny: 'Запрет',
};

export function getBaselineForTool(toolId: string): {
  lite: ToolAccessDecision;
  standard: ToolAccessDecision;
  profi: ToolAccessDecision;
  allowInPlan: boolean;
} {
  const canonical = canonicalizePolicyToolId(toolId);
  const base = AGENT_TOOL_POLICY_BASELINE[canonical];
  if (base) {
    return {
      lite: base.lite,
      standard: base.standard,
      profi: base.profi,
      allowInPlan: base.allowInPlan,
    };
  }
  return {
    lite: 'allow',
    standard: 'allow',
    profi: 'allow',
    allowInPlan: false,
  };
}

export function resolveDraftDecision(
  draft: AgentToolPolicyDocument,
  toolId: string,
  tier: AgentToolPolicyTier,
): { decision: ToolAccessDecision; overridden: boolean } {
  const canonical = canonicalizePolicyToolId(toolId);
  const baseline = getBaselineForTool(canonical);
  const override = draft.toolOverrides[canonical];
  if (override && override[tier]) {
    return {
      decision: override[tier]!,
      overridden: override[tier] !== baseline[tier],
    };
  }
  const parentGroupId = AGENT_TOOL_POLICY_BASELINE[canonical]?.parentGroupId;
  if (parentGroupId && draft.toolOverrides[parentGroupId]?.[tier]) {
    const inherited = draft.toolOverrides[parentGroupId]![tier]!;
    return {
      decision: inherited,
      overridden: inherited !== baseline[tier],
    };
  }
  return {
    decision: baseline[tier],
    overridden: false,
  };
}

export function resolveDraftAllowInPlan(
  draft: AgentToolPolicyDocument,
  toolId: string,
): { allowInPlan: boolean; overridden: boolean } {
  const canonical = canonicalizePolicyToolId(toolId);
  const baseline = getBaselineForTool(canonical);
  const override = draft.toolOverrides[canonical];
  if (override && typeof override.allowInPlan === 'boolean') {
    return {
      allowInPlan: override.allowInPlan,
      overridden: override.allowInPlan !== baseline.allowInPlan,
    };
  }
  return {
    allowInPlan: baseline.allowInPlan,
    overridden: false,
  };
}

function stablePolicySerialize(doc: AgentToolPolicyDocument): string {
  const normalized = normalizeAgentToolPolicy(doc);
  return JSON.stringify({
    toolOverrides: Object.keys(normalized.toolOverrides)
      .sort()
      .reduce<Record<string, AgentToolPolicyOverride>>((acc, key) => {
        acc[key] = normalized.toolOverrides[key];
        return acc;
      }, {}),
    roleOverrides: Object.keys(normalized.roleOverrides)
      .sort()
      .reduce<Record<string, AgentRolePolicyOverride>>((acc, key) => {
        const entry = normalized.roleOverrides[key];
        acc[key] = {
          ...(entry.allowedCapabilities ? { allowedCapabilities: [...entry.allowedCapabilities].sort() } : {}),
          ...(typeof entry.readOnly === 'boolean' ? { readOnly: entry.readOnly } : {}),
        };
        return acc;
      }, {}),
  });
}

export interface CoreToolPolicyEditorController {
  loading: boolean;
  saving: boolean;
  error: string | null;
  notice: string | null;
  coreFilePath: string;
  savedPolicy: AgentToolPolicyDocument;
  draftPolicy: AgentToolPolicyDocument;
  tools: PolicyRegistryToolEntry[];
  effectiveRoles: PolicyEffectiveRole[];
  dirty: boolean;
  toolOverrideCount: number;
  roleOverrideCount: number;
  reload: () => Promise<void>;
  setToolTierDecision: (toolId: string, tier: AgentToolPolicyTier, decision: ToolAccessDecision) => void;
  setToolAllowInPlan: (toolId: string, allowInPlan: boolean) => void;
  clearToolOverride: (toolId: string) => void;
  toggleRoleCapability: (roleKey: string, capability: string) => void;
  setRoleReadOnly: (roleKey: string, readOnly: boolean) => void;
  clearRoleOverride: (roleKey: string) => void;
  discardDraft: () => void;
  saveToCore: () => Promise<boolean>;
  resetCorePolicy: () => Promise<boolean>;
}

export function useCoreToolPolicyEditor(enabled: boolean, onPersisted?: () => void): CoreToolPolicyEditorController {
  const [loading, setLoading] = useState(enabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [coreFilePath, setCoreFilePath] = useState('config/agent-tool-policy.json');
  const [savedPolicy, setSavedPolicy] = useState<AgentToolPolicyDocument>(() => createDefaultAgentToolPolicy());
  const [draftPolicy, setDraftPolicy] = useState<AgentToolPolicyDocument>(() => createDefaultAgentToolPolicy());
  const [tools, setTools] = useState<PolicyRegistryToolEntry[]>([]);
  const [effectiveRoles, setEffectiveRoles] = useState<PolicyEffectiveRole[]>([]);

  const reload = useCallback(async () => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const res = await apiFetch('/api/modules/tool-access/policy', {
        headers: { Accept: 'application/json' },
      });
      const data = (await res.json()) as ToolAccessPolicyApiResponse;
      if (!res.ok || !data.ok || !data.policy) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const normalized = normalizeAgentToolPolicy(data.policy);
      setCoreFilePath(data.coreFilePath || 'config/agent-tool-policy.json');
      setSavedPolicy(normalized);
      setDraftPolicy(normalized);
      setTools(data.registry?.tools ?? []);
      setEffectiveRoles(data.registry?.effectiveRoles ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить политику ядра.');
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const setToolTierDecision = useCallback(
    (rawToolId: string, tier: AgentToolPolicyTier, decision: ToolAccessDecision) => {
      const toolId = canonicalizePolicyToolId(rawToolId);
      const baseline = getBaselineForTool(toolId);
      setNotice(null);
      setDraftPolicy((prev) => {
        const nextOverrides = { ...prev.toolOverrides };
        const current: AgentToolPolicyOverride = { ...(nextOverrides[toolId] ?? {}) };
        if (decision === baseline[tier]) {
          delete current[tier];
        } else {
          current[tier] = decision;
        }
        if (Object.keys(current).length === 0) {
          delete nextOverrides[toolId];
        } else {
          nextOverrides[toolId] = current;
        }
        return { ...prev, toolOverrides: nextOverrides };
      });
    },
    [],
  );

  const setToolAllowInPlan = useCallback((rawToolId: string, allowInPlan: boolean) => {
    const toolId = canonicalizePolicyToolId(rawToolId);
    const baseline = getBaselineForTool(toolId);
    setNotice(null);
    setDraftPolicy((prev) => {
      const nextOverrides = { ...prev.toolOverrides };
      const current: AgentToolPolicyOverride = { ...(nextOverrides[toolId] ?? {}) };
      if (allowInPlan === baseline.allowInPlan) {
        delete current.allowInPlan;
      } else {
        current.allowInPlan = allowInPlan;
      }
      if (Object.keys(current).length === 0) {
        delete nextOverrides[toolId];
      } else {
        nextOverrides[toolId] = current;
      }
      return { ...prev, toolOverrides: nextOverrides };
    });
  }, []);

  const clearToolOverride = useCallback((rawToolId: string) => {
    const toolId = canonicalizePolicyToolId(rawToolId);
    setNotice(null);
    setDraftPolicy((prev) => {
      if (!prev.toolOverrides[toolId]) return prev;
      const nextOverrides = { ...prev.toolOverrides };
      delete nextOverrides[toolId];
      return { ...prev, toolOverrides: nextOverrides };
    });
  }, []);

  const toggleRoleCapability = useCallback(
    (roleKey: string, capability: string) => {
      setNotice(null);
      const baseRole = effectiveRoles.find((r) => r.roleKey === roleKey);
      if (!baseRole) return;
      setDraftPolicy((prev) => {
        const prevRole = prev.roleOverrides[roleKey];
        const currentCaps = prevRole?.allowedCapabilities ?? baseRole.allowedCapabilities;
        const exists = currentCaps.includes(capability);
        const nextCaps = exists
          ? currentCaps.filter((c) => c !== capability)
          : [...currentCaps, capability];
        const nextRoleOverrides = { ...prev.roleOverrides };
        nextRoleOverrides[roleKey] = {
          ...prevRole,
          allowedCapabilities: nextCaps,
          ...(capability === 'write_file_proposal'
            ? { readOnly: !nextCaps.includes('write_file_proposal') }
            : {}),
        };
        return { ...prev, roleOverrides: nextRoleOverrides };
      });
    },
    [effectiveRoles],
  );

  const setRoleReadOnly = useCallback(
    (roleKey: string, readOnly: boolean) => {
      setNotice(null);
      const baseRole = effectiveRoles.find((r) => r.roleKey === roleKey);
      if (!baseRole) return;
      setDraftPolicy((prev) => {
        const prevRole = prev.roleOverrides[roleKey];
        const currentCaps = prevRole?.allowedCapabilities ?? baseRole.allowedCapabilities;
        const nextCaps = readOnly
          ? currentCaps.filter((c) => c !== 'write_file_proposal' && c !== 'delete_file')
          : currentCaps;
        const nextRoleOverrides = { ...prev.roleOverrides };
        nextRoleOverrides[roleKey] = {
          ...prevRole,
          readOnly,
          allowedCapabilities: nextCaps,
        };
        return { ...prev, roleOverrides: nextRoleOverrides };
      });
    },
    [effectiveRoles],
  );

  const clearRoleOverride = useCallback((roleKey: string) => {
    setNotice(null);
    setDraftPolicy((prev) => {
      if (!prev.roleOverrides[roleKey]) return prev;
      const nextRoleOverrides = { ...prev.roleOverrides };
      delete nextRoleOverrides[roleKey];
      return { ...prev, roleOverrides: nextRoleOverrides };
    });
  }, []);

  const discardDraft = useCallback(() => {
    setDraftPolicy(savedPolicy);
    setNotice('Несохранённые изменения черновика отменены.');
  }, [savedPolicy]);

  const saveToCore = useCallback(async (): Promise<boolean> => {
    try {
      setSaving(true);
      setError(null);
      setNotice(null);
      grantScopedSideEffectClickApproval('agent.tool-policy.write', 'config/agent-tool-policy.json');
      const res = await apiFetch('/api/modules/tool-access/policy', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(draftPolicy),
      });
      const data = (await res.json()) as ToolAccessPolicyApiResponse;
      if (!res.ok || !data.ok || !data.policy) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const normalized = normalizeAgentToolPolicy(data.policy);
      setSavedPolicy(normalized);
      setDraftPolicy(normalized);
      if (data.registry) {
        setTools(data.registry.tools);
        setEffectiveRoles(data.registry.effectiveRoles);
      }
      setNotice('Политика доступа записана в ядро проекта (config/agent-tool-policy.json).');
      onPersisted?.();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось записать политику в ядро.');
      return false;
    } finally {
      setSaving(false);
    }
  }, [draftPolicy, onPersisted]);

  const resetCorePolicy = useCallback(async (): Promise<boolean> => {
    try {
      setSaving(true);
      setError(null);
      setNotice(null);
      grantScopedSideEffectClickApproval('agent.tool-policy.write', 'config/agent-tool-policy.json');
      const res = await apiFetch('/api/modules/tool-access/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as ToolAccessPolicyApiResponse;
      if (!res.ok || !data.ok || !data.policy) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      const normalized = normalizeAgentToolPolicy(data.policy);
      setSavedPolicy(normalized);
      setDraftPolicy(normalized);
      if (data.registry) {
        setTools(data.registry.tools);
        setEffectiveRoles(data.registry.effectiveRoles);
      }
      setNotice('Переопределения сброшены к базовым контрактам ядра.');
      onPersisted?.();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сбросить политику ядра.');
      return false;
    } finally {
      setSaving(false);
    }
  }, [onPersisted]);

  const dirty = useMemo(
    () => stablePolicySerialize(savedPolicy) !== stablePolicySerialize(draftPolicy),
    [savedPolicy, draftPolicy],
  );

  return {
    loading,
    saving,
    error,
    notice,
    coreFilePath,
    savedPolicy,
    draftPolicy,
    tools,
    effectiveRoles,
    dirty,
    toolOverrideCount: Object.keys(draftPolicy.toolOverrides).length,
    roleOverrideCount: Object.keys(draftPolicy.roleOverrides).length,
    reload,
    setToolTierDecision,
    setToolAllowInPlan,
    clearToolOverride,
    toggleRoleCapability,
    setRoleReadOnly,
    clearRoleOverride,
    discardDraft,
    saveToCore,
    resetCorePolicy,
  };
}

export const DecisionSegment: React.FC<{
  value: ToolAccessDecision;
  overridden?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onChange: (next: ToolAccessDecision) => void;
}> = ({ value, overridden = false, disabled = false, compact = false, onChange }) => {
  return (
    <div
      className={cn(
        'inline-flex rounded-md border bg-zinc-50 p-0.5 dark:bg-zinc-900',
        overridden ? 'border-blue-500/60 dark:border-blue-500/50' : 'border-zinc-200 dark:border-zinc-800',
      )}
    >
      {DECISION_OPTIONS.map((option) => {
        const active = value === option;
        const activeClass =
          option === 'allow'
            ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950'
            : option === 'confirm'
              ? 'bg-amber-500 text-zinc-950 dark:bg-amber-400 dark:text-zinc-950'
              : 'bg-rose-600 text-white dark:bg-rose-500 dark:text-white';
        return (
          <button
            key={option}
            type="button"
            disabled={disabled}
            title={TOOL_ACCESS_DECISION_LABELS[option]}
            onClick={() => onChange(option)}
            className={cn(
              'rounded font-medium transition-colors disabled:opacity-50',
              compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px]',
              active
                ? activeClass
                : 'text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
            )}
          >
            {SHORT_DECISION_LABELS[option]}
          </button>
        );
      })}
    </div>
  );
};

export const CorePolicyToolbarBar: React.FC<{
  controller: CoreToolPolicyEditorController;
  compact?: boolean;
}> = ({ controller, compact = false }) => {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-[#111114]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            <Database className="h-4 w-4 text-blue-600 dark:text-blue-400" />
            <span>Политика ядра проекта:</span>
            <code className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[11px] text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200">
              {controller.coreFilePath}
            </code>
            {controller.dirty && (
              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                Есть несохранённые изменения
              </span>
            )}
          </div>
          {!compact && (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Правила записываются в репозиторий проекта (не в localStorage) и продолжают принудительно работать в runtime даже при отключении или удалении модуля редактора.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
            <span>
              Переопределений инструментов:{' '}
              <strong className="font-semibold text-zinc-800 dark:text-zinc-200">{controller.toolOverrideCount}</strong>
            </span>
            <span>·</span>
            <span>
              Переопределений ролей:{' '}
              <strong className="font-semibold text-zinc-800 dark:text-zinc-200">{controller.roleOverrideCount}</strong>
            </span>
            {controller.savedPolicy.updatedAt && controller.savedPolicy.updatedAt !== new Date(0).toISOString() && (
              <>
                <span>·</span>
                <span>Записано: {new Date(controller.savedPolicy.updatedAt).toLocaleString('ru-RU')}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {controller.dirty && (
            <button
              type="button"
              disabled={controller.saving}
              onClick={controller.discardDraft}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              Отменить черновик
            </button>
          )}
          <button
            type="button"
            disabled={controller.saving || (controller.toolOverrideCount === 0 && controller.roleOverrideCount === 0 && !controller.dirty)}
            onClick={() => void controller.resetCorePolicy()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Сбросить по умолчанию
          </button>
          <button
            type="button"
            disabled={controller.saving || !controller.dirty}
            onClick={() => void controller.saveToCore()}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40',
              controller.dirty
                ? 'bg-blue-600 text-white hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-600'
                : 'border border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400',
            )}
          >
            <Save className="h-3.5 w-3.5" />
            {controller.saving ? 'Запись в ядро…' : 'Записать в ядро проекта'}
          </button>
        </div>
      </div>

      {controller.error && (
        <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>{controller.error}</span>
        </div>
      )}
      {controller.notice && !controller.error && (
        <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          <Check className="h-3.5 w-3.5 shrink-0" />
          <span>{controller.notice}</span>
        </div>
      )}
    </div>
  );
};

export const AgentToolAccessManager: React.FC<{
  onSaved?: () => void;
}> = ({ onSaved }) => {
  const controller = useCoreToolPolicyEditor(true, onSaved);
  const [activeTab, setActiveTab] = useState<'matrix' | 'roles'>('matrix');
  const [searchQuery, setSearchQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'sys' | 'host' | 'overridden'>('all');
  const [roleSearchQuery, setRoleSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'sys' | 'readonly' | 'overridden'>('all');

  const filteredTools = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return controller.tools.filter((tool) => {
      const hasToolOverride =
        Boolean(controller.draftPolicy.toolOverrides[canonicalizePolicyToolId(tool.toolId)]) ||
        Boolean(tool.hostSubTools?.some((sub) => controller.draftPolicy.toolOverrides[canonicalizePolicyToolId(sub.toolId)]));
      if (scopeFilter === 'sys' && !tool.isSysSingleSubagent) return false;
      if (scopeFilter === 'host' && tool.toolId !== 'god_pro_system_access') return false;
      if (scopeFilter === 'overridden' && !hasToolOverride) return false;
      if (!query) return true;
      return (
        tool.toolId.toLowerCase().includes(query) ||
        tool.title.toLowerCase().includes(query) ||
        tool.subtitle.toLowerCase().includes(query) ||
        (tool.capabilityKey ?? '').toLowerCase().includes(query)
      );
    });
  }, [controller.tools, controller.draftPolicy.toolOverrides, searchQuery, scopeFilter]);

  const filteredRoles = useMemo(() => {
    const q = roleSearchQuery.trim().toLowerCase();
    return controller.effectiveRoles.filter((role) => {
      const override = controller.draftPolicy.roleOverrides[role.roleKey];
      const effectiveCaps = override?.allowedCapabilities ?? role.allowedCapabilities;
      const effectiveReadOnly =
        typeof override?.readOnly === 'boolean' ? override.readOnly : role.readOnly;
      const hasSysCap = effectiveCaps.includes('approve_graph') || effectiveCaps.includes('decompose_tasks');
      if (roleFilter === 'sys' && !hasSysCap) return false;
      if (roleFilter === 'readonly' && !effectiveReadOnly) return false;
      if (roleFilter === 'overridden' && !override) return false;
      if (!q) return true;
      return `${role.title} ${role.roleKey} ${role.knowledgeDocId} ${effectiveCaps.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [controller.effectiveRoles, controller.draftPolicy.roleOverrides, roleSearchQuery, roleFilter]);

  return (
    <div className="space-y-4">
      <CorePolicyToolbarBar controller={controller} />

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900">
          <button
            type="button"
            onClick={() => setActiveTab('matrix')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'matrix'
                ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            )}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            Матрица 3 режимов ({controller.tools.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('roles')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              activeTab === 'roles'
                ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
            )}
          >
            <Users className="h-3.5 w-3.5" />
            Роли и (SYS) матрица ({controller.effectiveRoles.length})
          </button>
        </div>

        {activeTab === 'matrix' ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Поиск инструмента…"
                className="w-56 rounded-lg border border-zinc-200 bg-white py-1.5 pl-8 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
            <select
              aria-label="Фильтр инструментов матрицы"
              value={scopeFilter}
              onChange={(e) => setScopeFilter(e.target.value as typeof scopeFilter)}
              className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800 focus:border-blue-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value="all">Все инструменты</option>
              <option value="sys">Системные (SYS)</option>
              <option value="host">Хост ОС (PROFI)</option>
              <option value="overridden">Только изменённые</option>
            </select>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={roleSearchQuery}
                onChange={(e) => setRoleSearchQuery(e.target.value)}
                placeholder="Поиск роли или capability…"
                className="w-56 rounded-lg border border-zinc-200 bg-white py-1.5 pl-8 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>
            <select
              aria-label="Фильтр ролей и SYS"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value as typeof roleFilter)}
              className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-800 focus:border-blue-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value="all">Все роли</option>
              <option value="sys">С правами (SYS)</option>
              <option value="readonly">Только чтение (readOnly)</option>
              <option value="overridden">Только изменённые</option>
            </select>
          </div>
        )}
      </div>

      {controller.loading ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-[#111114] dark:text-zinc-400">
          Загрузка матрицы прав ядра и контрактов ролей…
        </div>
      ) : activeTab === 'matrix' ? (
        <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#111114]">
          <table className="w-full min-w-[900px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50/80 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
                <th className="px-4 py-3">Инструмент и область</th>
                {POLICY_TIERS.map((tier) => (
                  <th key={tier} className="px-3 py-3" title={POLICY_TIER_LABELS[tier].hint}>
                    {POLICY_TIER_LABELS[tier].label}
                  </th>
                ))}
                <th className="px-3 py-3 text-center">В PLAN</th>
                <th className="px-3 py-3 text-right">Сброс</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/80 dark:divide-zinc-800">
              {filteredTools.map((tool) => {
                const planState = resolveDraftAllowInPlan(controller.draftPolicy, tool.toolId);
                const hasOverride =
                  Boolean(controller.draftPolicy.toolOverrides[canonicalizePolicyToolId(tool.toolId)]);

                return (
                  <React.Fragment key={tool.toolId}>
                    <tr className="hover:bg-zinc-50/70 dark:hover:bg-zinc-900/30">
                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-zinc-900 dark:text-zinc-100">{tool.title}</span>
                          <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                            {tool.toolId}
                          </code>
                          {tool.isSysSingleSubagent && (
                            <span className="rounded border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-violet-700 dark:text-violet-300">
                              (SYS)
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">{tool.subtitle}</p>
                      </td>
                      {POLICY_TIERS.map((tier) => {
                        const resolved = resolveDraftDecision(controller.draftPolicy, tool.toolId, tier);
                        return (
                          <td key={tier} className="px-3 py-3 align-top">
                            <DecisionSegment
                              value={resolved.decision}
                              overridden={resolved.overridden}
                              disabled={controller.saving}
                              compact
                              onChange={(next) => controller.setToolTierDecision(tool.toolId, tier, next)}
                            />
                          </td>
                        );
                      })}
                      <td className="px-3 py-3 text-center align-top">
                        <input
                          type="checkbox"
                          aria-label={`Разрешить ${tool.toolId} в режиме PLAN`}
                          checked={planState.allowInPlan}
                          disabled={controller.saving}
                          onChange={(e) => controller.setToolAllowInPlan(tool.toolId, e.target.checked)}
                          className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700 dark:bg-zinc-900"
                        />
                      </td>
                      <td className="px-3 py-3 text-right align-top">
                        {hasOverride ? (
                          <button
                            type="button"
                            onClick={() => controller.clearToolOverride(tool.toolId)}
                            className="inline-flex items-center gap-1 rounded border border-zinc-200 px-2 py-1 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Сброс
                          </button>
                        ) : (
                          <span className="text-[10px] text-zinc-400">базовый</span>
                        )}
                      </td>
                    </tr>

                    {tool.hostSubTools?.map((sub) => {
                      const subPlanState = resolveDraftAllowInPlan(controller.draftPolicy, sub.toolId);
                      const subOverride = Boolean(controller.draftPolicy.toolOverrides[canonicalizePolicyToolId(sub.toolId)]);
                      return (
                        <tr
                          key={sub.toolId}
                          className="bg-zinc-50/50 hover:bg-zinc-100/50 dark:bg-zinc-950/50 dark:hover:bg-zinc-900/40"
                        >
                          <td className="py-2.5 pl-8 pr-4 align-top">
                            <div className="flex flex-wrap items-center gap-2">
                              <Terminal className="h-3.5 w-3.5 text-rose-500" />
                              <span className="font-medium text-zinc-800 dark:text-zinc-200">{sub.label}</span>
                              <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                                {sub.toolId}
                              </code>
                            </div>
                          </td>
                          {POLICY_TIERS.map((tier) => {
                            const resolved = resolveDraftDecision(controller.draftPolicy, sub.toolId, tier);
                            return (
                              <td key={tier} className="px-3 py-2.5 align-top">
                                <DecisionSegment
                                  value={resolved.decision}
                                  overridden={resolved.overridden}
                                  disabled={controller.saving}
                                  compact
                                  onChange={(next) => controller.setToolTierDecision(sub.toolId, tier, next)}
                                />
                              </td>
                            );
                          })}
                          <td className="px-3 py-2.5 text-center align-top">
                            <input
                              type="checkbox"
                              aria-label={`Разрешить ${sub.toolId} в режиме PLAN`}
                              checked={subPlanState.allowInPlan}
                              disabled={controller.saving}
                              onChange={(e) => controller.setToolAllowInPlan(sub.toolId, e.target.checked)}
                              className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700 dark:bg-zinc-900"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-right align-top">
                            {subOverride ? (
                              <button
                                type="button"
                                onClick={() => controller.clearToolOverride(sub.toolId)}
                                className="inline-flex items-center gap-1 rounded border border-zinc-200 px-2 py-1 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Сброс
                              </button>
                            ) : (
                              <span className="text-[10px] text-zinc-400">от группы</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              Здесь редактируются реальные capability ролей субагентов, включая системные <code className="font-mono font-semibold">approve_graph</code> и <code className="font-mono font-semibold">decompose_tasks</code>. Оркестратор командного запуска проверяет эти права в runtime.
            </span>
          </div>

          <div className="space-y-2.5">
            {filteredRoles.map((role) => {
              const override = controller.draftPolicy.roleOverrides[role.roleKey];
              const effectiveCaps = override?.allowedCapabilities ?? role.allowedCapabilities;
              const effectiveReadOnly =
                typeof override?.readOnly === 'boolean' ? override.readOnly : role.readOnly;
              const hasOverride = Boolean(override);

              return (
                <div
                  key={role.roleKey}
                  className={cn(
                    'rounded-xl border bg-white p-4 dark:bg-[#111114]',
                    hasOverride
                      ? 'border-blue-500/50 dark:border-blue-500/40'
                      : 'border-zinc-200 dark:border-zinc-800',
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{role.title}</h3>
                        <code className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                          {role.roleKey}
                        </code>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                        {role.knowledgeDocId} · {effectiveCaps.length} capabilities
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-zinc-200 px-2 py-1 text-[11px] text-zinc-700 dark:border-zinc-700 dark:text-zinc-300">
                        <input
                          type="checkbox"
                          checked={effectiveReadOnly}
                          disabled={controller.saving}
                          onChange={(e) => controller.setRoleReadOnly(role.roleKey, e.target.checked)}
                          className="h-3.5 w-3.5 rounded border-zinc-300 text-blue-600 dark:border-zinc-700"
                        />
                        <Lock className="h-3 w-3 text-zinc-400" />
                        readOnly
                      </label>
                      {hasOverride && (
                        <button
                          type="button"
                          onClick={() => controller.clearRoleOverride(role.roleKey)}
                          className="inline-flex items-center gap-1 rounded border border-zinc-200 px-2 py-1 text-[10px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Сброс
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {ALL_CAPABILITIES.map((cap) => {
                      const active = effectiveCaps.includes(cap);
                      const isSysCap = cap === 'approve_graph' || cap === 'decompose_tasks';
                      return (
                        <button
                          key={cap}
                          type="button"
                          disabled={controller.saving}
                          onClick={() => controller.toggleRoleCapability(role.roleKey, cap)}
                          className={cn(
                            'rounded border px-2 py-1 font-mono text-[10px] transition-colors',
                            active
                              ? isSysCap
                                ? 'border-violet-500 bg-violet-600 font-semibold text-white dark:bg-violet-500'
                                : 'border-emerald-600/50 bg-emerald-500/15 font-semibold text-emerald-800 dark:border-emerald-500/50 dark:text-emerald-200'
                              : 'border-zinc-200 bg-zinc-50 text-zinc-500 hover:border-zinc-300 hover:text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400 dark:hover:text-zinc-200',
                          )}
                        >
                          {CAPABILITY_LABELS[cap]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {filteredRoles.length === 0 && (
              <div className="rounded-xl border border-dashed border-zinc-300 p-6 text-center text-xs text-zinc-500 dark:border-zinc-700">
                По выбранным условиям роли не найдены.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
