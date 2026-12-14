import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  FileCode2,
  GitBranch,
  Key,
  Layers3,
  Network,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../shared/UniversalList';

interface PlaybookPendingDecision {
  decisionPointId: string;
  phaseId: string;
  description: string;
  options: Array<{ id: string; description: string }>;
  defaultOptionId?: string;
  enteredAt: string;
  timeoutMs: number;
  expiresAt: string;
  onTimeout: string;
  onCancel: string;
  onRevoked: string;
}

interface PlaybookRunSummary {
  runId: string;
  playbookId: string;
  playbookVersion: string;
  operationId: string;
  projectId?: string;
  status: 'running' | 'waiting_decision' | 'completed' | 'failed' | 'blocked' | 'cancelled' | 'escalated' | 'partial';
  stopReason: string | null;
  error: string | null;
  finalReport: string | null;
  startedAt: string;
  finishedAt: string | null;
  pendingDecision?: PlaybookPendingDecision | null;
  decisionHistory?: Array<{
    decisionPointId: string;
    phaseId: string;
    optionId: string;
    outcome: 'resolved' | 'timeout' | 'cancelled' | 'revoked';
    resolvedBy?: string;
    durationMs: number;
  }>;
  runtimeResolutions?: Array<{
    phaseId: string;
    selectionMode: string;
    strategy: string;
    admitted: boolean;
    selectedRoleId: string | null;
    selectedSpecialization: string | null;
    reason: string;
  }>;
  escalations?: Array<{
    id: string;
    phaseId: string;
    targetRole: string;
    trigger: string;
    reason: string;
    outcomeStatus: 'blocked' | 'partial';
  }>;
  budgetsUsed: {
    phasesExecuted: number;
    toolCalls: number;
    tokensUsed: number;
    durationMs: number;
    retriesUsed: number;
  };
  artifacts?: Record<string, unknown>;
  phaseHistory: Array<{
    phaseId: string;
    phaseName: string;
    activityType: string;
    roleId: string;
    status: string;
    durationMs: number;
    summary: string;
  }>;
  transitionsHistory: Array<{
    step: number;
    fromPhaseId: string;
    toTarget: string;
    kind: string;
    reason?: string;
  }>;
}

interface PlaybookDefinitionSummary {
  id: string;
  version: string;
  name: string;
  description: string;
  entry_phase_id: string;
  phases: Array<{ id: string; name: string; activity_type: string; role: string }>;
}

interface PlaybookResponse {
  ok: boolean;
  draftOnly: boolean;
  engineImplemented: boolean;
  runtimeStatus?: 'implemented' | 'experimental-partial' | 'not-implemented';
  validatorImplemented?: boolean;
  experimentalRunnerImplemented?: boolean;
  conditionalTransitionsImplemented?: boolean;
  fanOutImplemented?: boolean;
  decisionPointWaitImplemented?: boolean;
  schemaRefValidationImplemented?: boolean;
  executionControlLayerImplemented?: boolean;
  runtimeResolverImplemented?: boolean;
  codeAuditImplemented?: boolean;
  builtinPayloadSchemas?: Array<{ id: string; version: string; title: string }>;
  markdownPath: string;
  schemaPath: string;
  markdown: string;
  schema: Record<string, unknown>;
  builtinPlaybook?: PlaybookDefinitionSummary;
  codeAuditPlaybook?: PlaybookDefinitionSummary;
  builtinPlaybooks?: PlaybookDefinitionSummary[];
  recentRunsCount?: number;
}

interface CapabilityContractSummary {
  tool_id: string;
  version: string;
  status: string;
  operations: Array<{
    operation_id: string;
    effects: Array<{ type: string; scope: string; conditional?: boolean }>;
    confirmation_policy: { mode: string; risk_threshold: string; bind_args_hash: boolean };
    compensation: { supported: boolean; guarantee: string; compensating_operation?: string };
  }>;
}

interface DecisionTraceAttemptSummary {
  execution_attempt_id: string;
  snapshot_id: string | null;
  event_count: number;
  status: string;
  last_timestamp: string;
  failure_codes: string[];
  tool_operations_count: number;
}

interface DecisionTraceEventItem {
  event_id: string;
  seq: number;
  timestamp: string;
  event_type: string;
  phase_id: string | null;
  decision: string;
  status: string;
  failure_code?: string | null;
  actor: { type: string; id: string };
}

interface SkillRegistryEntrySummary {
  skill_id: string;
  name: string;
  version: string;
  status: string;
  trust_level: string;
  content_hash: string;
  compatible_roles: string[];
  declared_tools: string[];
  inspection_report?: { safe: boolean; risk_flags: string[] };
}

interface ContextPackageBuildPreview {
  package: {
    context_package_id: string;
    context_hash: string;
    incomplete: boolean;
    secret_redacted_count: number;
    token_budget: {
      total_limit: number;
      used: number;
      remaining: number;
      by_layer: Record<string, number>;
    };
    skill_refs: Array<{ skill_id: string; inclusion_mode: string }>;
    conflicts: Array<{ higher_layer: string; lower_layer: string; description: string }>;
    exclusions: Array<{ item: string; layer: string; reason: string }>;
  };
  workerSubset?: {
    package: {
      context_package_id: string;
      role_ref: string;
      skill_refs: Array<{ skill_id: string }>;
      tool_capability_refs: Array<{ operation_id: string; allowed: boolean }>;
      exclusions: Array<{ item: string; reason: string }>;
    };
  };
}

interface DelegationValidationPreview {
  ok: boolean;
  graphValidation?: {
    ok: boolean;
    topologicalOrder: string[];
    depthById: Record<string, number>;
    errors: string[];
  };
  permissionScope?: {
    readOnly: boolean;
    allowedCapabilities: string[];
    effectiveOperations: string[];
  };
}

type LabSubTab = 'runner' | 'diagram' | 'execution' | 'delegation' | 'context' | 'schema';

interface PlaybookRuntimeLabProps {
  onOpenFileInExplorer?: (filePath: string) => void;
}

const CONTRACT_ITEMS = [
  {
    id: 'root',
    group: 'Контракт Playbook v1',
    title: 'intent & entry_phase_id + inputs[] + budgets & observability',
    description: 'Корневой контракт Playbook v1 (additionalProperties: false): IntentRef (semver), единственная точка входа, context_requirements, бюджеты фаз и политика эскалации без расширения прав.',
    tags: ['schema_version: 1', 'status: draft | review | approved | deprecated'],
  },
  {
    id: 'phase',
    group: 'Phase & Admission',
    title: 'activity_type · selection · Admission (hasAll) · read_only',
    description: 'Проверка required_competencies, skills, required_tools и required_capabilities до scoring по ROLE_CONTRACTS.allowedCapabilities и ROLE_CONTRACTS.readOnly.',
    tags: ['analysis', 'execution', 'verification'],
  },
  {
    id: 'decision',
    group: 'DecisionPoint & WaitPolicy',
    title: 'awaits_external_input · wait_policy · timeout_ms ≥ 1',
    description: 'Бесконечное ожидание запрещено: on_timeout (blocked | failed | escalated), on_cancel=cancelled (AbortSignal), on_revoked (blocked | escalated).',
    tags: ['pause/resume', 'OperationRegistry'],
  },
  {
    id: 'transitions',
    group: 'Переходы, fan_out и TerminalState',
    title: 'next XOR transitions[] · Expression DSL · bounded fan_out',
    description: 'Ограниченный fan_out (depth=1, изоляция артефактов, эскалация на Manager) и канонические терминальные состояния completed | failed | blocked | cancelled | escalated (done запрещено).',
    tags: ['eq neq gt gte lt lte', 'and or not in exists'],
  },
];

export const PlaybookRuntimeLab: React.FC<PlaybookRuntimeLabProps> = ({ onOpenFileInExplorer }) => {
  const activeProjectId = useOneCoreStore((state) => state.activeProjectId);

  const [labTab, setLabTab] = useState<LabSubTab>('runner');
  const [playbookData, setPlaybookData] = useState<PlaybookResponse | null>(null);
  const [playbookLoading, setPlaybookLoading] = useState(false);
  const [playbookError, setPlaybookError] = useState<string | null>(null);
  const [playbookRuns, setPlaybookRuns] = useState<PlaybookRunSummary[]>([]);
  const [runnerActionBusy, setRunnerActionBusy] = useState(false);
  const [validationReport, setValidationReport] = useState<{
    valid: boolean;
    errors: string[];
    warnings: string[];
    phaseCount: number;
  } | null>(null);

  const [selectedBuiltinMode, setSelectedBuiltinMode] = useState<'code_audit' | 'linear'>('code_audit');
  const [auditTestCommand, setAuditTestCommand] = useState('');
  const [runsSearch, setRunsSearch] = useState('');
  const [runsStatusFilter, setRunsStatusFilter] = useState<string>('all');

  const [capabilities, setCapabilities] = useState<CapabilityContractSummary[]>([]);
  const [capabilityValidMap, setCapabilityValidMap] = useState<Record<string, { ok: boolean }>>({});
  const [traceAttempts, setTraceAttempts] = useState<DecisionTraceAttemptSummary[]>([]);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [traceEvents, setTraceEvents] = useState<DecisionTraceEventItem[]>([]);
  const [executionLoading, setExecutionLoading] = useState(false);
  const [capSearch, setCapSearch] = useState('');
  const [capValidityFilter, setCapValidityFilter] = useState<'all' | 'valid' | 'invalid'>('all');

  const [skillsList, setSkillsList] = useState<SkillRegistryEntrySummary[]>([]);
  const [skillFilter, setSkillFilter] = useState<'all' | 'approved' | 'quarantined' | 'disabled'>('all');
  const [skillSearch, setSkillSearch] = useState('');
  const [skillImportMarkdown, setSkillImportMarkdown] = useState(
    '---\nid: skill.local_checklist\nname: Local Checklist Audit\ndescription: Read-only verification checklist\ncompatible_roles: [role.researcher, role.qa]\ndeclared_tools: [read_file]\ntags: [audit, checklist]\ntriggers: [audit, checklist]\n---\nПроверяй все ссылки локально без сетевых запросов.',
  );
  const [contextPreview, setContextPreview] = useState<ContextPackageBuildPreview | null>(null);
  const [contextObjective, setContextObjective] = useState('Провести read-only аудит локального проекта и проверить контракты');
  const [contextBusy, setContextBusy] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);

  const [delegationPreview, setDelegationPreview] = useState<DelegationValidationPreview | null>(null);
  const [delegationBusy, setDelegationBusy] = useState(false);

  const [routerTaskType, setRouterTaskType] = useState<'analysis' | 'coding' | 'verification' | 'chat' | 'general'>('analysis');
  const [routerResolution, setRouterResolution] = useState<{
    selected: {
      providerId: string;
      providerName: string;
      providerKind: string;
      model: string;
      vramFit: string;
      maxContextTokens: number | null;
      score: number;
      warnings: string[];
      reasons: string[];
    } | null;
    fallbacks: Array<{ providerId: string; providerName: string; model: string; vramFit: string; eligible: boolean }>;
    hardwareSummary: { recommendedBackend: string; totalRamGb: number; freeRamGb: number; totalVramGb: number; gpuDetected: boolean };
    configuredContextSize: number;
    policyNotes: string[];
  } | null>(null);
  const [gatewayKeys, setGatewayKeys] = useState<Array<{
    id: string;
    name: string;
    keyPrefix: string;
    scopes: string[];
    allowedModels: string[];
    enabled: boolean;
    createdAt: string;
    revokedAt: string | null;
    lastUsedAt: string | null;
  }>>([]);
  const [gatewayAudit, setGatewayAudit] = useState<Array<{
    requestId: string;
    timestamp: string;
    endpoint: string;
    requestedModel: string | null;
    resolvedModel: string | null;
    statusCode: number;
    durationMs: number;
    error?: string;
  }>>([]);
  const [newGatewayKeyName, setNewGatewayKeyName] = useState('Local OpenAI Client');
  const [newlyCreatedKeySecret, setNewlyCreatedKeySecret] = useState<string | null>(null);
  const [gatewayBusy, setGatewayBusy] = useState(false);
  const [gatewayError, setGatewayError] = useState<string | null>(null);

  const loadPlaybook = useCallback(async () => {
    setPlaybookLoading(true);
    setPlaybookError(null);
    try {
      const [pbRes, runsRes] = await Promise.all([
        apiFetch('/api/intelligence/playbook'),
        apiFetch('/api/intelligence/playbook/runs?limit=15'),
      ]);
      const data = (await pbRes.json()) as PlaybookResponse & { error?: string };
      if (!pbRes.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${pbRes.status}`);
      }
      setPlaybookData(data);
      if (runsRes.ok) {
        const runsData = (await runsRes.json()) as { ok?: boolean; runs?: PlaybookRunSummary[] };
        if (runsData.ok && Array.isArray(runsData.runs)) {
          setPlaybookRuns(runsData.runs);
        }
      }
    } catch (cause) {
      setPlaybookError(cause instanceof Error ? cause.message : 'Не удалось загрузить спецификацию Playbook.');
    } finally {
      setPlaybookLoading(false);
    }
  }, []);

  const loadRouterAndGateway = useCallback(async (taskTypeArg?: 'analysis' | 'coding' | 'verification' | 'chat' | 'general') => {
    const taskType = taskTypeArg ?? routerTaskType;
    setGatewayError(null);
    try {
      const [routeRes, keysRes, auditRes] = await Promise.all([
        apiFetch('/api/intelligence/model-router/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskType, allowFallback: true }),
        }),
        apiFetch('/api/gateway/keys'),
        apiFetch('/api/gateway/audit?limit=10'),
      ]);
      if (routeRes.ok) {
        const routeData = (await routeRes.json()) as typeof routerResolution & { ok?: boolean };
        if (routeData && typeof routeData === 'object') {
          setRouterResolution(routeData);
        }
      }
      if (keysRes.ok) {
        const keysData = (await keysRes.json()) as { ok?: boolean; keys?: typeof gatewayKeys };
        if (keysData.ok && Array.isArray(keysData.keys)) {
          setGatewayKeys(keysData.keys);
        }
      }
      if (auditRes.ok) {
        const auditData = (await auditRes.json()) as { ok?: boolean; entries?: typeof gatewayAudit };
        if (auditData.ok && Array.isArray(auditData.entries)) {
          setGatewayAudit(auditData.entries);
        }
      }
    } catch (cause) {
      setGatewayError(cause instanceof Error ? cause.message : 'Не удалось загрузить Model Router / Gateway.');
    }
  }, [routerTaskType]);

  const loadExecutionExplorer = useCallback(async () => {
    setExecutionLoading(true);
    try {
      const [capRes, traceRes] = await Promise.all([
        apiFetch('/api/intelligence/capabilities'),
        apiFetch('/api/intelligence/traces?limit=15'),
      ]);
      if (capRes.ok) {
        const capData = (await capRes.json()) as {
          ok?: boolean;
          contracts?: CapabilityContractSummary[];
          validationByToolId?: Record<string, { ok: boolean }>;
        };
        if (capData.ok && Array.isArray(capData.contracts)) {
          setCapabilities(capData.contracts);
          setCapabilityValidMap(capData.validationByToolId ?? {});
        }
      }
      if (traceRes.ok) {
        const trData = (await traceRes.json()) as { ok?: boolean; attempts?: DecisionTraceAttemptSummary[] };
        if (trData.ok && Array.isArray(trData.attempts)) {
          setTraceAttempts(trData.attempts);
        }
      }
      await loadRouterAndGateway();
    } finally {
      setExecutionLoading(false);
    }
  }, [loadRouterAndGateway]);

  const loadTraceEvents = useCallback(async (attemptId: string) => {
    setSelectedAttemptId(attemptId);
    const res = await apiFetch(`/api/intelligence/traces/${encodeURIComponent(attemptId)}`);
    if (res.ok) {
      const data = (await res.json()) as { ok?: boolean; events?: DecisionTraceEventItem[] };
      setTraceEvents(Array.isArray(data.events) ? data.events : []);
    }
  }, []);

  const loadSkillsRegistry = useCallback(async () => {
    setContextBusy(true);
    setContextError(null);
    try {
      const res = await apiFetch('/api/intelligence/skills');
      const data = (await res.json()) as { ok?: boolean; entries?: SkillRegistryEntrySummary[]; error?: string };
      if (res.ok && data.ok && Array.isArray(data.entries)) {
        setSkillsList(data.entries);
      } else {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
    } catch (cause) {
      setContextError(cause instanceof Error ? cause.message : 'Не удалось загрузить Skill Registry.');
    } finally {
      setContextBusy(false);
    }
  }, []);

  const handleRunDelegationCheck = useCallback(async (simulateCycle: boolean) => {
    setDelegationBusy(true);
    try {
      const nodes = simulateCycle
        ? [
            { delegation_id: 'del-a', parent_delegation_id: 'root', dependency_ids: ['del-b'], depth: 1 },
            { delegation_id: 'del-b', parent_delegation_id: 'root', dependency_ids: ['del-a'], depth: 1 },
          ]
        : [
            { delegation_id: 'del-inspect', parent_delegation_id: 'root', dependency_ids: [], depth: 1 },
            { delegation_id: 'del-verify', parent_delegation_id: 'root', dependency_ids: ['del-inspect'], depth: 1 },
          ];
      const res = await apiFetch('/api/intelligence/delegation/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rootParentId: 'root',
          maxDepth: 1,
          nodes,
          scopeInput: {
            sessionAllowedTools: ['read_file', 'search_code', 'write_file', 'run_command'],
            parentReadOnly: true,
            phaseReadOnly: true,
            workerRole: 'developer',
          },
        }),
      });
      const data = (await res.json()) as DelegationValidationPreview;
      setDelegationPreview(data);
    } finally {
      setDelegationBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!playbookData && !playbookLoading) {
      void loadPlaybook();
    }
  }, [playbookData, playbookLoading, loadPlaybook]);

  useEffect(() => {
    if (labTab === 'execution' && capabilities.length === 0 && !executionLoading) {
      void loadExecutionExplorer();
    } else if (labTab === 'context' && skillsList.length === 0 && !contextBusy) {
      void loadSkillsRegistry();
    } else if (labTab === 'delegation' && !delegationPreview && !delegationBusy) {
      void handleRunDelegationCheck(false);
    }
  }, [
    labTab,
    capabilities.length,
    executionLoading,
    loadExecutionExplorer,
    skillsList.length,
    contextBusy,
    loadSkillsRegistry,
    delegationPreview,
    delegationBusy,
    handleRunDelegationCheck,
  ]);

  const handleValidateBuiltin = useCallback(async () => {
    setRunnerActionBusy(true);
    setPlaybookError(null);
    try {
      const response = await apiFetch('/api/intelligence/playbook/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(selectedBuiltinMode === 'code_audit'
            ? { playbookId: 'playbook.code_audit', strictSchemaRef: true }
            : { useBuiltin: true }),
          ...(activeProjectId ? { projectId: activeProjectId } : {}),
        }),
      });
      const data = (await response.json()) as {
        valid?: boolean;
        errors?: string[];
        warnings?: string[];
        graphSummary?: { phaseCount?: number };
        error?: string;
      };
      setValidationReport({
        valid: Boolean(data.valid),
        errors: Array.isArray(data.errors) ? data.errors : data.error ? [data.error] : [],
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
        phaseCount: data.graphSummary?.phaseCount ?? 0,
      });
    } catch (cause) {
      setPlaybookError(cause instanceof Error ? cause.message : 'Ошибка проверки Playbook.');
    } finally {
      setRunnerActionBusy(false);
    }
  }, [activeProjectId, selectedBuiltinMode]);

  const handleRunBuiltin = useCallback(async () => {
    setRunnerActionBusy(true);
    setPlaybookError(null);
    try {
      const isCodeAudit = selectedBuiltinMode === 'code_audit';
      const response = await apiFetch('/api/intelligence/playbook/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(isCodeAudit ? { playbookId: 'playbook.code_audit' } : { useBuiltin: true }),
          ...(activeProjectId ? { projectId: activeProjectId } : {}),
          inputs: {
            objective: isCodeAudit
              ? activeProjectId
                ? 'Сквозной read-only Code Audit подключённого проекта (анализ, тесты и независимое ревью)'
                : 'Read-only Code Audit без привязки к проекту (context-only)'
              : activeProjectId
                ? 'Линейный аудит подключённого проекта (Playbook Engine v1)'
                : 'Контекстный линейный прогон без привязки к проекту',
          },
          ...(isCodeAudit && auditTestCommand.trim()
            ? { context: { testCommand: auditTestCommand.trim() } }
            : {}),
        }),
      });
      const data = (await response.json()) as { ok?: boolean; run?: PlaybookRunSummary; error?: string };
      if (data.run) {
        setPlaybookRuns((prev) => [data.run!, ...prev.filter((r) => r.runId !== data.run!.runId)].slice(0, 15));
      } else if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
    } catch (cause) {
      setPlaybookError(cause instanceof Error ? cause.message : 'Ошибка запуска Playbook.');
    } finally {
      setRunnerActionBusy(false);
    }
  }, [activeProjectId, selectedBuiltinMode, auditTestCommand]);

  const handleRunInteractiveDecisionDemo = useCallback(async () => {
    if (!playbookData?.builtinPlaybook) return;
    setRunnerActionBusy(true);
    setPlaybookError(null);
    try {
      const base = playbookData.builtinPlaybook as unknown as Record<string, unknown>;
      const demoPlaybook = {
        ...base,
        id: 'playbook.decision_resolver_demo',
        name: 'Интерактивный сценарий: Resolver + DecisionPoint + Execution',
        status: 'approved',
        phases: [
          {
            id: 'inspect_context',
            name: 'Сбор контекста и выбор специалиста (system_choice)',
            activity_type: 'analysis',
            required_competencies: ['context_discovery', 'analysis'],
            selection: 'system_choice',
            allowed_specializations: ['specialist.research', 'specialist.analysis'],
            role: 'role.researcher',
            mode: 'mode.read',
            skills: ['skill.project_inspection'],
            required_tools: ['list_files', 'read_file'],
            required_capabilities: ['list_files', 'read_file'],
            read_only: true,
            next: 'controlled_execution',
            on_failure: { target: 'failed', reason: 'Ошибка этапа анализа' },
            expected_outputs: [
              {
                id: 'context_manifest',
                schema_ref: { id: 'schema.context_manifest', version: '1.0.0' },
                required: true,
                description: 'Манифест собранного контекста.',
              },
            ],
          },
          {
            id: 'controlled_execution',
            name: 'Контролируемый шаг Execution (dry-run + DecisionPoint)',
            activity_type: 'execution',
            required_competencies: ['implementation', 'execution'],
            selection: 'fixed',
            fixed_specialization: 'specialist.development',
            role: 'role.developer',
            mode: 'mode.act',
            skills: ['skill.coding'],
            required_tools: [],
            required_capabilities: [],
            read_only: false,
            transitions: [
              {
                when: {
                  op: 'eq',
                  left: { path: 'artifacts.last_decision_option' },
                  right: { value: 'approve_report' },
                },
                target: 'verify_and_report',
              },
              { when: 'always', target: 'blocked' },
            ],
            on_failure: { target: 'blocked', reason: 'Шаг execution заблокирован Control Layer' },
            expected_outputs: [
              {
                id: 'execution_report',
                schema_ref: { id: 'schema.execution_report', version: '1.0.0' },
                required: true,
                description: 'Отчёт Control Layer о плане/исполнении.',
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
            transitions: [
              {
                when: {
                  op: 'eq',
                  left: { path: 'artifacts.verification_passed' },
                  right: { value: true },
                },
                target: 'completed',
              },
              { when: 'always', target: 'failed' },
            ],
            on_failure: { target: 'failed', reason: 'Финальная проверка не пройдена' },
            expected_outputs: [
              {
                id: 'final_report',
                schema_ref: { id: 'schema.final_report', version: '1.0.0' },
                required: true,
                description: 'Финальный отчёт.',
              },
            ],
          },
        ],
        decision_points: [
          {
            id: 'dp.confirm_execution',
            phase_id: 'controlled_execution',
            description: 'Подтвердите переход к финальной верификации или заблокируйте прогон.',
            options: [
              { id: 'approve_report', description: 'Продолжить к верификации и отчёту' },
              { id: 'reject_execution', description: 'Остановить сценарий (blocked)' },
            ],
            default_option_id: 'reject_execution',
            awaits_external_input: true,
            wait_policy: {
              timeout_ms: 120000,
              on_timeout: 'blocked',
              on_cancel: 'cancelled',
              on_revoked: 'escalated',
            },
          },
        ],
      };

      const response = await apiFetch('/api/intelligence/playbook/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playbook: demoPlaybook,
          ...(activeProjectId ? { projectId: activeProjectId } : {}),
          inputs: {
            objective: 'Интерактивная проверка Runtime Resolver, Control Layer и DecisionPoint',
          },
        }),
      });
      const data = (await response.json()) as { ok?: boolean; run?: PlaybookRunSummary; error?: string };
      if (data.run) {
        setPlaybookRuns((prev) => [data.run!, ...prev.filter((r) => r.runId !== data.run!.runId)].slice(0, 15));
      } else if (!response.ok) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
    } catch (cause) {
      setPlaybookError(cause instanceof Error ? cause.message : 'Ошибка интерактивного прогона Playbook.');
    } finally {
      setRunnerActionBusy(false);
    }
  }, [activeProjectId, playbookData]);

  const handleDecisionAction = useCallback(
    async (
      runId: string,
      action: 'decision' | 'revoke' | 'cancel',
      payload?: { optionId: string; decisionPointId: string },
    ) => {
      setRunnerActionBusy(true);
      setPlaybookError(null);
      try {
        const endpoint = `/api/intelligence/playbook/runs/${encodeURIComponent(runId)}/${action}`;
        const response = await apiFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
        });
        const data = (await response.json()) as { ok?: boolean; run?: PlaybookRunSummary; error?: string };
        if (data.run) {
          setPlaybookRuns((prev) => [data.run!, ...prev.filter((r) => r.runId !== data.run!.runId)].slice(0, 15));
        }
        if (!response.ok && data.error) {
          throw new Error(data.error);
        }
      } catch (cause) {
        setPlaybookError(cause instanceof Error ? cause.message : 'Не удалось обработать действие DecisionPoint.');
      } finally {
        setRunnerActionBusy(false);
      }
    },
    [],
  );

  const handleCreateGatewayKey = useCallback(async () => {
    setGatewayBusy(true);
    setGatewayError(null);
    try {
      const res = await apiFetch('/api/gateway/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newGatewayKeyName.trim() || 'Local OpenAI Client',
          scopes: ['models:read', 'chat:completions'],
        }),
      });
      const data = (await res.json()) as { ok?: boolean; apiKey?: string; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setNewlyCreatedKeySecret(data.apiKey ?? null);
      await loadRouterAndGateway();
    } catch (cause) {
      setGatewayError(cause instanceof Error ? cause.message : 'Не удалось создать API-ключ шлюза.');
    } finally {
      setGatewayBusy(false);
    }
  }, [newGatewayKeyName, loadRouterAndGateway]);

  const handleRevokeGatewayKey = useCallback(async (keyId: string) => {
    setGatewayBusy(true);
    setGatewayError(null);
    try {
      const res = await apiFetch(`/api/gateway/keys/${encodeURIComponent(keyId)}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      await loadRouterAndGateway();
    } catch (cause) {
      setGatewayError(cause instanceof Error ? cause.message : 'Не удалось отозвать API-ключ.');
    } finally {
      setGatewayBusy(false);
    }
  }, [loadRouterAndGateway]);

  const handleImportSkill = useCallback(async () => {
    setContextBusy(true);
    setContextError(null);
    try {
      const res = await apiFetch('/api/intelligence/skills/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceUri: 'local://manual-editor',
          contentMarkdown: skillImportMarkdown,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; errors?: string[]; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.errors?.join('; ') || data.error || `HTTP ${res.status}`);
      }
      await loadSkillsRegistry();
    } catch (cause) {
      setContextError(cause instanceof Error ? cause.message : 'Ошибка импорта навыка.');
    } finally {
      setContextBusy(false);
    }
  }, [skillImportMarkdown, loadSkillsRegistry]);

  const handleSkillStatusAction = useCallback(
    async (skillId: string, action: 'approve' | 'revoke') => {
      setContextBusy(true);
      setContextError(null);
      try {
        const res = await apiFetch(`/api/intelligence/skills/${encodeURIComponent(skillId)}/${action}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reviewer: 'local.operator',
            ...(action === 'revoke' ? { reason: 'Отозвано из локальной консоли Диагностика и тесты.' } : {}),
          }),
        });
        const data = (await res.json()) as { ok?: boolean; error?: string };
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        await loadSkillsRegistry();
      } catch (cause) {
        setContextError(cause instanceof Error ? cause.message : 'Ошибка управления статусом навыка.');
      } finally {
        setContextBusy(false);
      }
    },
    [loadSkillsRegistry],
  );

  const handleBuildContextPreview = useCallback(async () => {
    setContextBusy(true);
    setContextError(null);
    try {
      const res = await apiFetch('/api/intelligence/context-package/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          objective: contextObjective,
          ...(activeProjectId ? { projectId: activeProjectId } : {}),
          readOnly: true,
          roleRef: 'role.architect',
          workerRoleRef: 'role.researcher',
          evidence: [
            { source: 'project_fs', path: 'README.md', excerpt: 'Local repository overview api_key=sk-demo-secret-123456', required: true },
            { source: 'project_fs', path: 'package.json', excerpt: '{"name":"onecoreai"}', required: false },
          ],
          focusFiles: ['README.md'],
          tokenLimit: 2048,
        }),
      });
      const data = (await res.json()) as ContextPackageBuildPreview & { ok?: boolean; error?: string };
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setContextPreview(data);
    } catch (cause) {
      setContextError(cause instanceof Error ? cause.message : 'Ошибка сборки Task Context Package.');
    } finally {
      setContextBusy(false);
    }
  }, [contextObjective, activeProjectId]);

  const activePlaybookSummary =
    selectedBuiltinMode === 'code_audit'
      ? (playbookData?.codeAuditPlaybook ?? playbookData?.builtinPlaybook)
      : playbookData?.builtinPlaybook;

  const filteredRuns = useMemo(() => {
    const q = runsSearch.trim().toLowerCase();
    return playbookRuns.filter((run) => {
      if (runsStatusFilter !== 'all' && run.status !== runsStatusFilter) return false;
      if (!q) return true;
      return `${run.runId} ${run.playbookId} ${run.status} ${run.stopReason || ''}`.toLowerCase().includes(q);
    });
  }, [playbookRuns, runsSearch, runsStatusFilter]);

  const filteredCapabilities = useMemo(() => {
    const q = capSearch.trim().toLowerCase();
    return capabilities.filter((cap) => {
      const valid = capabilityValidMap[cap.tool_id]?.ok !== false;
      if (capValidityFilter === 'valid' && !valid) return false;
      if (capValidityFilter === 'invalid' && valid) return false;
      if (!q) return true;
      return `${cap.tool_id} ${cap.operations.map((o) => o.operation_id).join(' ')}`.toLowerCase().includes(q);
    });
  }, [capabilities, capabilityValidMap, capSearch, capValidityFilter]);

  const filteredSkills = useMemo(() => {
    const q = skillSearch.trim().toLowerCase();
    return skillsList.filter((s) => {
      if (skillFilter !== 'all' && s.status !== skillFilter) return false;
      if (!q) return true;
      return `${s.skill_id} ${s.name} ${s.trust_level}`.toLowerCase().includes(q);
    });
  }, [skillsList, skillFilter, skillSearch]);

  const schemaRequired = useMemo(() => {
    const req = playbookData?.schema?.required;
    return Array.isArray(req) ? req.map(String) : [];
  }, [playbookData]);

  const schemaDefs = useMemo(() => {
    const defs = playbookData?.schema?.$defs;
    if (!defs || typeof defs !== 'object') return [];
    return Object.keys(defs as Record<string, unknown>);
  }, [playbookData]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950/60">
        <div className="inline-flex flex-wrap gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900/60">
          {(
            [
              ['runner', `Playbook Runner (${playbookRuns.length})`],
              ['diagram', 'Граф и структура Playbook v1'],
              ['execution', 'Control Layer & Model Router'],
              ['delegation', 'DAG Делегирование'],
              ['context', 'Карантин SKILL.md & Контекст'],
              ['schema', 'JSON Schema v1'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLabTab(id)}
              className={cn(
                'rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                labTab === id
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {playbookData?.schemaPath && onOpenFileInExplorer && (
            <button
              type="button"
              onClick={() => onOpenFileInExplorer(playbookData.schemaPath)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 font-mono text-[11px] text-zinc-700 hover:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
            >
              <FileCode2 className="h-3.5 w-3.5 text-blue-500" />
              playbook.v1.schema.json
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadPlaybook()}
            disabled={playbookLoading}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', playbookLoading && 'animate-spin')} />
            Обновить
          </button>
        </div>
      </div>

      {playbookError && (
        <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
          {playbookError}
        </div>
      )}

      {labTab === 'runner' && (
        <div className="space-y-4">
          <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900/60">
                <button
                  type="button"
                  onClick={() => { setSelectedBuiltinMode('code_audit'); setValidationReport(null); }}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    selectedBuiltinMode === 'code_audit'
                      ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400',
                  )}
                >
                  Code Audit (playbook.code_audit)
                </button>
                <button
                  type="button"
                  onClick={() => { setSelectedBuiltinMode('linear'); setValidationReport(null); }}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    selectedBuiltinMode === 'linear'
                      ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400',
                  )}
                >
                  Линейный аудит (project_audit_linear)
                </button>
              </div>
              {selectedBuiltinMode === 'code_audit' && (
                <input
                  type="text"
                  value={auditTestCommand}
                  onChange={(e) => setAuditTestCommand(e.target.value)}
                  placeholder="Необязательная read-only команда тестов (напр. npm test)"
                  className="h-8 w-full max-w-xs rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 font-mono text-[11px] text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                />
              )}
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {activePlaybookSummary?.name || 'Сценарий Playbook Engine (v1)'}
                </h2>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  {activePlaybookSummary?.description || '3-фазный сценарий: анализ -> проверка -> независимое ревью.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleValidateBuiltin()}
                  disabled={runnerActionBusy}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Проверить схему
                </button>
                <button
                  type="button"
                  onClick={() => void handleRunBuiltin()}
                  disabled={runnerActionBusy}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {selectedBuiltinMode === 'code_audit' ? 'Запустить Code Audit' : 'Запустить линейный прогон'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleRunInteractiveDecisionDemo()}
                  disabled={runnerActionBusy || !playbookData?.builtinPlaybook}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/10 px-3 text-xs font-medium text-amber-800 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
                >
                  <Workflow className="h-3.5 w-3.5" />
                  Демо DecisionPoint
                </button>
              </div>
            </div>

            {activePlaybookSummary?.phases && (
              <div className="space-y-2 pt-1">
                {activePlaybookSummary.phases.map((phase, idx) => (
                  <UniversalListCard
                    key={phase.id}
                    icon={<GitBranch className="h-4 w-4 text-blue-500" />}
                    title={`Фаза ${idx + 1}: ${phase.name}`}
                    badges={
                      <>
                        <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-mono text-[10px] dark:border-zinc-700 dark:bg-zinc-900">
                          {phase.activity_type}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">{phase.role}</span>
                      </>
                    }
                    meta={<span className="font-mono">id: {phase.id}</span>}
                  />
                ))}
              </div>
            )}

            {validationReport && (
              <div
                className={cn(
                  'rounded-lg border p-3 text-xs',
                  validationReport.valid
                    ? 'border-emerald-300 bg-emerald-50/60 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200'
                    : 'border-rose-300 bg-rose-50/60 text-rose-900 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-200',
                )}
              >
                <div className="font-semibold">
                  {validationReport.valid
                    ? `Валидация пройдена (фаз в графе: ${validationReport.phaseCount})`
                    : `Ошибки валидации (${validationReport.errors.length})`}
                </div>
                {validationReport.errors.length > 0 && (
                  <ul className="mt-1 list-disc pl-4 space-y-0.5 text-[11px]">
                    {validationReport.errors.map((err, i) => <li key={i}>{err}</li>)}
                  </ul>
                )}
              </div>
            )}
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Прогоны Playbook Engine ({playbookRuns.length})
            </h3>
            <UniversalListToolbar
              searchValue={runsSearch}
              onSearchChange={setRunsSearch}
              searchPlaceholder="Поиск по ID прогона, playbookId или причине остановки…"
              filters={[
                {
                  id: 'playbook-run-status',
                  ariaLabel: 'Статус прогона Playbook',
                  value: runsStatusFilter,
                  onChange: setRunsStatusFilter,
                  options: [
                    { value: 'all', label: 'Все статусы' },
                    { value: 'completed', label: 'completed' },
                    { value: 'waiting_decision', label: 'waiting_decision' },
                    { value: 'blocked', label: 'blocked' },
                    { value: 'failed', label: 'failed' },
                  ],
                },
              ]}
            />
            <UniversalListStateView
              totalCount={playbookRuns.length}
              filteredCount={filteredRuns.length}
              hasSearch={Boolean(runsSearch.trim())}
              hasActiveFilters={runsStatusFilter !== 'all'}
              onResetSearch={() => setRunsSearch('')}
              onResetFilters={() => setRunsStatusFilter('all')}
              emptyTitle="Прогонов Playbook пока нет"
              emptyDescription="Запустите Code Audit, линейный аудит или демо DecisionPoint выше."
            >
              {filteredRuns.map((run) => (
                <div
                  key={run.runId}
                  className="rounded-lg border border-zinc-200 bg-zinc-50/50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/30 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
                      {run.runId} · {run.playbookId}
                    </span>
                    <span className="font-mono text-[10px] font-semibold tabular-nums text-zinc-600 dark:text-zinc-300">
                      {run.status} · {run.budgetsUsed.phasesExecuted} шагов · {run.budgetsUsed.durationMs} мс
                    </span>
                  </div>
                  {run.status === 'waiting_decision' && run.pendingDecision && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50/80 p-3 dark:border-amber-800/70 dark:bg-amber-950/30 space-y-2">
                      <div className="font-mono text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                        DecisionPoint: {run.pendingDecision.decisionPointId}
                      </div>
                      <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90">
                        {run.pendingDecision.description}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {run.pendingDecision.options.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={runnerActionBusy}
                            onClick={() =>
                              void handleDecisionAction(run.runId, 'decision', {
                                decisionPointId: run.pendingDecision!.decisionPointId,
                                optionId: opt.id,
                              })
                            }
                            className="inline-flex h-7 items-center rounded-md border border-blue-500/40 bg-white px-2.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50 dark:bg-zinc-900 dark:text-blue-300"
                          >
                            {opt.description}
                          </button>
                        ))}
                        <button
                          type="button"
                          disabled={runnerActionBusy}
                          onClick={() => void handleDecisionAction(run.runId, 'revoke')}
                          className="inline-flex h-7 items-center rounded-md border border-amber-400/50 bg-white px-2.5 text-[11px] text-amber-800 dark:bg-zinc-900 dark:text-amber-300"
                        >
                          Отозвать доступ
                        </button>
                        <button
                          type="button"
                          disabled={runnerActionBusy}
                          onClick={() => void handleDecisionAction(run.runId, 'cancel')}
                          className="inline-flex h-7 items-center rounded-md border border-rose-400/50 bg-white px-2.5 text-[11px] text-rose-700 dark:bg-zinc-900 dark:text-rose-300"
                        >
                          Отменить
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="space-y-1">
                    {run.phaseHistory.map((ph, idx) => (
                      <div
                        key={`${run.runId}-${ph.phaseId}-${idx}`}
                        className="flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-200/70 bg-white/80 px-2.5 py-1.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/60"
                      >
                        <span className="font-mono">{ph.phaseId} ({ph.activityType} · {ph.roleId})</span>
                        <span className="text-zinc-500">{ph.summary}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </UniversalListStateView>
          </section>
        </div>
      )}

      {labTab === 'diagram' && (
        <div className="space-y-2.5">
          {CONTRACT_ITEMS.map((item) => (
            <UniversalListCard
              key={item.id}
              icon={<Workflow className="h-4 w-4 text-blue-500" />}
              title={item.title}
              badges={
                <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300">
                  {item.group}
                </span>
              }
              subtitle={item.description}
              meta={item.tags.map((tag) => <span key={tag} className="font-mono">{tag}</span>)}
            />
          ))}
        </div>
      )}

      {labTab === 'execution' && (
        <div className="space-y-4">
          <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Capability Contracts v1 ({capabilities.length}) и Decision Trace
              </h3>
              <button
                type="button"
                onClick={() => void loadExecutionExplorer()}
                disabled={executionLoading}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', executionLoading && 'animate-spin')} />
                Обновить runtime
              </button>
            </div>
            <UniversalListToolbar
              searchValue={capSearch}
              onSearchChange={setCapSearch}
              searchPlaceholder="Поиск по tool_id или операциям…"
              filters={[
                {
                  id: 'capability-valid',
                  ariaLabel: 'Статус схемы Capability Contract',
                  value: capValidityFilter,
                  onChange: (v) => setCapValidityFilter(v as typeof capValidityFilter),
                  options: [
                    { value: 'all', label: 'Все контракты' },
                    { value: 'valid', label: 'Валидные' },
                    { value: 'invalid', label: 'Ошибки схемы' },
                  ],
                },
              ]}
            />
            <UniversalListStateView
              loading={executionLoading}
              totalCount={capabilities.length}
              filteredCount={filteredCapabilities.length}
              hasSearch={Boolean(capSearch.trim())}
              hasActiveFilters={capValidityFilter !== 'all'}
              onResetSearch={() => setCapSearch('')}
              onResetFilters={() => setCapValidityFilter('all')}
              emptyTitle="Контракты инструментов не загружены"
            >
              {filteredCapabilities.map((cap) => {
                const valid = capabilityValidMap[cap.tool_id]?.ok !== false;
                return (
                  <UniversalListCard
                    key={cap.tool_id}
                    icon={<ShieldCheck className="h-4 w-4 text-emerald-500" />}
                    title={`${cap.tool_id} · v${cap.version}`}
                    badges={
                      <span
                        className={cn(
                          'rounded border px-1.5 py-0.5 font-mono text-[10px]',
                          valid
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                            : 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300',
                        )}
                      >
                        {valid ? 'valid' : 'invalid'}
                      </span>
                    }
                    subtitle={`Операции: ${cap.operations.map((o) => o.operation_id).join(', ')}`}
                    meta={
                      <span className="font-mono">
                        {cap.operations
                          .map((o) => `${o.operation_id}: ${o.confirmation_policy.mode}${o.compensation.supported ? ' (undo)' : ''}`)
                          .join(' · ')}
                      </span>
                    }
                  />
                );
              })}
            </UniversalListStateView>

            {traceAttempts.length > 0 && (
              <div className="grid gap-3 pt-2 lg:grid-cols-2">
                <div className="space-y-1.5">
                  {traceAttempts.slice(0, 8).map((att) => (
                    <button
                      key={att.execution_attempt_id}
                      type="button"
                      onClick={() => void loadTraceEvents(att.execution_attempt_id)}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors',
                        selectedAttemptId === att.execution_attempt_id
                          ? 'border-blue-500/60 bg-blue-50/60 dark:bg-blue-950/30'
                          : 'border-zinc-200 bg-zinc-50/50 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/30',
                      )}
                    >
                      <span className="truncate font-mono text-[11px]">{att.execution_attempt_id}</span>
                      <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">
                        {att.status} · seq:{att.event_count}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="rounded-lg border border-zinc-200 bg-zinc-50/40 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/20">
                  {!selectedAttemptId ? (
                    <span className="text-zinc-500">Выберите попытку слева для просмотра Decision Trace.</span>
                  ) : (
                    <div className="space-y-1.5 max-h-56 overflow-y-auto">
                      {traceEvents.map((ev) => (
                        <div key={ev.event_id} className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/70">
                          <div className="flex justify-between font-mono text-[10px] text-zinc-500">
                            <span>#{ev.seq} · {ev.event_type} · {ev.actor.id}</span>
                            <span>{ev.status}{ev.failure_code ? ` (${ev.failure_code})` : ''}</span>
                          </div>
                          <div className="mt-0.5 text-zinc-800 dark:text-zinc-200">{ev.decision}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h3 className="text-sm font-semibold">Model Router</h3>
                </div>
                <div className="flex items-center gap-1.5">
                  {(['analysis', 'coding', 'verification', 'chat'] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setRouterTaskType(t);
                        void loadRouterAndGateway(t);
                      }}
                      className={cn(
                        'rounded px-2 py-1 font-mono text-[10.5px]',
                        routerTaskType === t
                          ? 'bg-blue-600 text-white'
                          : 'border border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
                      )}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </div>
              {routerResolution && (
                <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/40 space-y-1 font-mono text-[11px]">
                  <div>
                    {routerResolution.selected
                      ? `${routerResolution.selected.providerName} (${routerResolution.selected.model})`
                      : 'Нет подходящего провайдера'}
                  </div>
                  <div className="text-zinc-500">
                    Backend: {routerResolution.hardwareSummary.recommendedBackend} · ctx {routerResolution.configuredContextSize}
                  </div>
                </div>
              )}
            </section>

            <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Key className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h3 className="text-sm font-semibold">OpenAI Gateway</h3>
                </div>
                <span className="font-mono text-[10.5px] text-zinc-500">
                  ключей: {gatewayKeys.length} · аудит: {gatewayAudit.length}
                </span>
              </div>
              {gatewayError && <p role="alert" className="text-xs text-rose-500">{gatewayError}</p>}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newGatewayKeyName}
                  onChange={(e) => setNewGatewayKeyName(e.target.value)}
                  placeholder="Название API-ключа"
                  className="h-8 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
                />
                <button
                  type="button"
                  disabled={gatewayBusy}
                  onClick={() => void handleCreateGatewayKey()}
                  className="inline-flex h-8 items-center rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  Создать ключ
                </button>
              </div>
              {newlyCreatedKeySecret && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50/70 px-3 py-2 font-mono text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                  <span className="truncate">{newlyCreatedKeySecret}</span>
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard?.writeText(newlyCreatedKeySecret)}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-400/50 px-2 py-0.5 text-[10px]"
                  >
                    <Copy className="h-3 w-3" /> Копировать
                  </button>
                </div>
              )}
              {gatewayKeys.map((k) => (
                <div key={k.id} className="flex items-center justify-between gap-2 rounded border border-zinc-200/80 px-2.5 py-1.5 text-[11px] dark:border-zinc-800">
                  <span className="font-mono">{k.name} ({k.keyPrefix})</span>
                  {k.enabled ? (
                    <button
                      type="button"
                      disabled={gatewayBusy}
                      onClick={() => void handleRevokeGatewayKey(k.id)}
                      className="rounded border border-rose-400/50 px-2 py-0.5 text-[10px] text-rose-600"
                    >
                      Отозвать
                    </button>
                  ) : (
                    <span className="font-mono text-[10px] text-zinc-400">revoked</span>
                  )}
                </div>
              ))}
            </section>
          </div>
        </div>
      )}

      {labTab === 'delegation' && (
        <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Проверка графа Delegation v2 и пересечения прав
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500">
                Проверяет ацикличность DAG-зависимостей, ограничение глубины и правило сужения прав при делегировании.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleRunDelegationCheck(false)}
                disabled={delegationBusy}
                className="inline-flex h-8 items-center rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-900"
              >
                Проверить валидный DAG
              </button>
              <button
                type="button"
                onClick={() => void handleRunDelegationCheck(true)}
                disabled={delegationBusy}
                className="inline-flex h-8 items-center rounded-lg border border-amber-400/60 bg-amber-500/10 px-3 text-xs font-medium text-amber-800 dark:text-amber-300"
              >
                Тест цикла DAG
              </button>
            </div>
          </div>

          {delegationPreview && (
            <div className="space-y-2">
              <UniversalListCard
                icon={<Network className="h-4 w-4 text-blue-500" />}
                title="DAG Validation"
                badges={
                  <span className={cn('font-mono text-[10px] font-semibold', delegationPreview.graphValidation?.ok ? 'text-emerald-600' : 'text-rose-600')}>
                    {delegationPreview.graphValidation?.ok ? 'acyclic ok' : 'rejected'}
                  </span>
                }
                subtitle={
                  delegationPreview.graphValidation?.topologicalOrder?.length
                    ? `Порядок: ${delegationPreview.graphValidation.topologicalOrder.join(' -> ')}`
                    : delegationPreview.graphValidation?.errors?.join('; ')
                }
              />
              {delegationPreview.permissionScope && (
                <UniversalListCard
                  icon={<ShieldCheck className="h-4 w-4 text-emerald-500" />}
                  title="Пересечение прав (readOnly parent + developer)"
                  badges={
                    <span className="font-mono text-[10px] text-emerald-600">
                      readOnly={String(delegationPreview.permissionScope.readOnly)}
                    </span>
                  }
                  subtitle={`Эффективные операции: ${delegationPreview.permissionScope.effectiveOperations.join(', ') || 'none'}`}
                />
              )}
            </div>
          )}
        </section>
      )}

      {labTab === 'context' && (
        <div className="space-y-4">
          <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Skill Registry — реестр и карантин SKILL.md ({skillsList.length})
            </h3>
            {contextError && <p role="alert" className="text-xs text-rose-500">{contextError}</p>}
            <UniversalListToolbar
              searchValue={skillSearch}
              onSearchChange={setSkillSearch}
              searchPlaceholder="Поиск по skill_id, названию или уровню доверия…"
              filters={[
                {
                  id: 'skill-registry-status',
                  ariaLabel: 'Статус навыка в карантине',
                  value: skillFilter,
                  onChange: (v) => setSkillFilter(v as typeof skillFilter),
                  options: [
                    { value: 'all', label: 'Все статусы' },
                    { value: 'approved', label: 'approved' },
                    { value: 'quarantined', label: 'quarantined' },
                    { value: 'disabled', label: 'disabled' },
                  ],
                },
              ]}
            />
            <UniversalListStateView
              loading={contextBusy}
              totalCount={skillsList.length}
              filteredCount={filteredSkills.length}
              hasSearch={Boolean(skillSearch.trim())}
              hasActiveFilters={skillFilter !== 'all'}
              onResetSearch={() => setSkillSearch('')}
              onResetFilters={() => setSkillFilter('all')}
              emptyTitle="Навыки в реестре не найдены"
            >
              {filteredSkills.map((skill) => (
                <UniversalListCard
                  key={skill.skill_id}
                  icon={<Layers3 className="h-4 w-4 text-violet-500" />}
                  title={skill.skill_id}
                  badges={
                    <span className="font-mono text-[10px] text-zinc-500">
                      {skill.status} · {skill.trust_level}
                    </span>
                  }
                  subtitle={skill.name}
                  actions={
                    <>
                      {skill.status === 'quarantined' && (
                        <button
                          type="button"
                          disabled={contextBusy}
                          onClick={() => void handleSkillStatusAction(skill.skill_id, 'approve')}
                          className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-300"
                        >
                          Approve
                        </button>
                      )}
                      {skill.status === 'approved' && skill.trust_level !== 'builtin' && (
                        <button
                          type="button"
                          disabled={contextBusy}
                          onClick={() => void handleSkillStatusAction(skill.skill_id, 'revoke')}
                          className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10.5px] font-medium text-rose-700 dark:text-rose-300"
                        >
                          Revoke
                        </button>
                      )}
                    </>
                  }
                />
              ))}
            </UniversalListStateView>

            <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50/40 p-3 dark:border-zinc-800 dark:bg-zinc-900/20">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">Импорт SKILL.md в карантин (untrusted)</span>
                <button
                  type="button"
                  disabled={contextBusy}
                  onClick={() => void handleImportSkill()}
                  className="inline-flex h-7 items-center rounded-md bg-blue-600 px-2.5 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  Импортировать (Quarantine)
                </button>
              </div>
              <textarea
                value={skillImportMarkdown}
                onChange={(e) => setSkillImportMarkdown(e.target.value)}
                rows={5}
                className="w-full rounded-md border border-zinc-200 bg-white p-2 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-950"
              />
            </div>
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Сборка Task Context Package (9 слоёв) и изоляция Worker</h3>
              <button
                type="button"
                disabled={contextBusy}
                onClick={() => void handleBuildContextPreview()}
                className="inline-flex h-8 items-center rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 text-xs font-medium text-blue-700 dark:text-blue-300"
              >
                Собрать пакет контекста
              </button>
            </div>
            <input
              type="text"
              value={contextObjective}
              onChange={(e) => setContextObjective(e.target.value)}
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900"
            />
            {contextPreview && (
              <div className="space-y-2">
                <UniversalListCard
                  icon={<Layers3 className="h-4 w-4 text-blue-500" />}
                  title={`Пакет ${contextPreview.package.context_package_id}`}
                  subtitle={`Токены: ${contextPreview.package.token_budget.used} / ${contextPreview.package.token_budget.total_limit} · Скрыто секретов: ${contextPreview.package.secret_redacted_count}`}
                  meta={<span className="font-mono">hash: {contextPreview.package.context_hash.slice(0, 16)}… · skills: {contextPreview.package.skill_refs.map((s) => s.skill_id).join(', ') || 'none'}</span>}
                />
                {contextPreview.workerSubset && (
                  <UniversalListCard
                    icon={<ShieldCheck className="h-4 w-4 text-emerald-500" />}
                    title={`Worker Subset (${contextPreview.workerSubset.package.role_ref})`}
                    subtitle={`Разрешённые операции: ${contextPreview.workerSubset.package.tool_capability_refs.filter((c) => c.allowed).map((c) => c.operation_id).join(', ')}`}
                    meta={<span className="font-mono">exclusions: {contextPreview.workerSubset.package.exclusions.length}</span>}
                  />
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {labTab === 'schema' && (
        <div className="space-y-3">
          {playbookData && (
            <div className="space-y-2">
              <UniversalListCard
                icon={<FileCode2 className="h-4 w-4 text-blue-500" />}
                title={`Корневые обязательные поля (${schemaRequired.length})`}
                subtitle={schemaRequired.join(', ')}
              />
              <UniversalListCard
                icon={<FileCode2 className="h-4 w-4 text-violet-500" />}
                title={`Определения $defs (${schemaDefs.length})`}
                subtitle={schemaDefs.join(', ')}
              />
            </div>
          )}
          <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
            <pre className="max-h-[560px] overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-200">
              {playbookData?.schema ? JSON.stringify(playbookData.schema, null, 2) : 'Загрузка playbook.v1.schema.json…'}
            </pre>
          </section>
        </div>
      )}
    </div>
  );
};
