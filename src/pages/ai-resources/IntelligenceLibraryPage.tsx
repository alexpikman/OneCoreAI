import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  FileCode2,
  FileText,
  FolderGit2,
  FolderOpen,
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
import {
  IntelligenceDocumentViewerModal,
  type IntelligenceDocStatus,
  type IntelligenceViewerCatalogItem,
} from '../../components/ai-resources/IntelligenceDocumentViewerModal';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { IntelligenceSectionId } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';

const GITHUB_DOC_BASE_URL =
  'https://github.com/alexpikman/OneCoreAI/blob/main/docs/intelligence-architecture/';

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

interface IntelligenceDocumentItem {
  title: string;
  description: string;
  localPath: string;
  githubUrl?: string;
  extraLocalFiles?: Array<{ label: string; path: string }>;
  icon: React.ComponentType<{ className?: string }>;
  status: IntelligenceDocStatus;
  opensPlaybookTab?: boolean;
}

const DOCUMENTS: Array<{
  id: Exclude<IntelligenceSectionId, 'all' | 'playbook'>;
  group: string;
  items: IntelligenceDocumentItem[];
}> = [
  {
    id: 'fundament',
    group: 'Фундамент',
    items: [
      {
        title: 'Ontology — онтология General Agent',
        description:
          'Утверждённая терминологическая база General Agent: Identity, Playbook, Role, Specialization, Competency, Capability, Tool, Approval Ticket и инварианты.',
        localPath: 'docs/intelligence-architecture/ontology.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}ontology.md`,
        icon: GitBranch,
        status: 'Approved',
      },
      {
        title: 'Playbook Schema',
        description:
          'Утверждённая спецификация Playbook v1: Ajv-валидатор, transitions, bounded fan_out, DecisionPoint/WaitPolicy pause/resume, runtime-валидация schema_ref, Execution Control Layer и динамический Runtime Resolver.',
        localPath: 'docs/intelligence-architecture/playbook-schema.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}playbook-schema.md`,
        extraLocalFiles: [
          {
            label: 'playbook.v1.schema.json',
            path: 'docs/intelligence-architecture/schemas/playbook.v1.schema.json',
          },
        ],
        icon: FileCode2,
        status: 'Approved',
        opensPlaybookTab: true,
      },
    ],
  },
  {
    id: 'execution',
    group: 'Механизмы исполнения',
    items: [
      {
        title: 'Execution Model',
        description:
          'Утверждённая модель исполнения: Intent Resolution, Preflight, immutable Execution Snapshot, Runtime Resolver, Playbook Engine и 10-шаговый Control Layer.',
        localPath: 'docs/intelligence-architecture/execution-model.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}execution-model.md`,
        icon: Workflow,
        status: 'Approved',
      },
      {
        title: 'Capability Contract',
        description:
          'Утверждённые контракты Tool: input/output schema, объявленные и наблюдаемые эффекты, Guardrails, Confirmation Ticket с привязкой к args_hash/context_hash и компенсация undo.',
        localPath: 'docs/intelligence-architecture/capability-contract.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}capability-contract.md`,
        extraLocalFiles: [
          {
            label: 'capability-contract.v1.schema.json',
            path: 'docs/intelligence-architecture/schemas/capability-contract.v1.schema.json',
          },
        ],
        icon: ShieldCheck,
        status: 'Approved',
      },
      {
        title: 'Decision Trace',
        description:
          'Утверждённый аудит решений: append-only журнал с монотонным seq, обязательной редакцией секретов и preflight_refusal (snapshot_id: null).',
        localPath: 'docs/intelligence-architecture/decision-trace.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}decision-trace.md`,
        extraLocalFiles: [
          {
            label: 'decision-trace.v1.schema.json',
            path: 'docs/intelligence-architecture/schemas/decision-trace.v1.schema.json',
          },
        ],
        icon: ClipboardCheck,
        status: 'Approved',
      },
    ],
  },
  {
    id: 'delegation',
    group: 'Субагенты и делегирование',
    items: [
      {
        title: 'Delegation Model',
        description:
          'Утверждённая модель делегирования v2: ациклический DAG-граф, сужение полномочий через пересечение, изоляция контекста и приёмка Manager (worker не самоутверждается).',
        localPath: 'docs/intelligence-architecture/delegation-model.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}delegation-model.md`,
        extraLocalFiles: [
          {
            label: 'delegation-handoff.v2.schema.json',
            path: 'docs/intelligence-architecture/schemas/delegation-handoff.v2.schema.json',
          },
          {
            label: 'delegation-result.v2.schema.json',
            path: 'docs/intelligence-architecture/schemas/delegation-result.v2.schema.json',
          },
        ],
        icon: Network,
        status: 'Approved',
      },
    ],
  },
  {
    id: 'context',
    group: 'Контекст и каталог навыков',
    items: [
      {
        title: 'Skill Registry',
        description:
          'Утверждённый реестр навыков: происхождение и provenance, статический security-аудит SKILL.md, обязательный карантин импорта (untrusted) и отзыв без поломки запущенных Snapshot.',
        localPath: 'docs/intelligence-architecture/skill-registry.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}skill-registry.md`,
        extraLocalFiles: [
          {
            label: 'skill-registry.v1.schema.json',
            path: 'docs/intelligence-architecture/schemas/skill-registry.v1.schema.json',
          },
        ],
        icon: BookOpen,
        status: 'Approved',
      },
      {
        title: 'Task Context Package',
        description:
          'Утверждённая сборка контекста: 9-слойный пакет с учётом токенов, разрешением конфликтов по 8 приоритетам, редакцией секретов, честным incomplete и изоляцией для worker.',
        localPath: 'docs/intelligence-architecture/task-context-package.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}task-context-package.md`,
        extraLocalFiles: [
          {
            label: 'task-context-package.v1.schema.json',
            path: 'docs/intelligence-architecture/schemas/task-context-package.v1.schema.json',
          },
        ],
        icon: Layers3,
        status: 'Approved',
      },
    ],
  },
  {
    id: 'runtime',
    group: 'Runtime-контракты',
    items: [
      {
        title: 'Multi-agent Runtime',
        description: 'Утверждённая архитектура текущего оркестратора, Manager/Dispatcher и workers.',
        localPath: 'docs/knowledge/architecture/multi-agent-runtime.md',
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/architecture/multi-agent-runtime.md',
        icon: Network,
        status: 'Approved',
      },
      {
        title: 'Agent Handoff v1',
        description: 'Действующий контракт передачи поручения субагенту.',
        localPath: 'docs/knowledge/protocols/task-handoff.md',
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/protocols/task-handoff.md',
        icon: FileCode2,
        status: 'Approved',
      },
      {
        title: 'Worker Result v1',
        description: 'Действующий протокол возврата результата и evidence от worker.',
        localPath: 'docs/knowledge/protocols/worker-result.md',
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/protocols/worker-result.md',
        icon: ClipboardCheck,
        status: 'Approved',
      },
      {
        title: 'agent-handoff.v1.schema.json',
        description: 'Рабочая JSON Schema входящего handoff. В этой ветке не меняется.',
        localPath: 'docs/knowledge/schemas/agent-handoff.v1.schema.json',
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/schemas/agent-handoff.v1.schema.json',
        icon: ShieldCheck,
        status: 'Approved',
      },
      {
        title: 'worker-result.v1.schema.json',
        description: 'Рабочая JSON Schema результата worker. В этой ветке не меняется.',
        localPath: 'docs/knowledge/schemas/worker-result.v1.schema.json',
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/knowledge/schemas/worker-result.v1.schema.json',
        icon: ShieldCheck,
        status: 'Approved',
      },
    ],
  },
  {
    id: 'implementation',
    group: 'Сценарии и реализация',
    items: [
      {
        title: 'Code Audit',
        description:
          'Утверждённый вертикальный сценарий (playbook.code_audit): статический анализ (role.analyst), read-only тестирование (role.tester) и независимое ревью (role.reviewer) через Control Layer.',
        localPath: 'docs/intelligence-architecture/code-audit.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}code-audit.md`,
        icon: BookOpen,
        status: 'Approved',
        opensPlaybookTab: true,
      },
      {
        title: 'Implementation Roadmap',
        description:
          'Аудит этапов 0–7: базовые контракты, Code Audit v1, Model Router и внешний OpenAI-шлюз реализованы; изоляция песочницы ОС, блокировки ОС и релизные проверки Stage 4–7 в разработке.',
        localPath: 'docs/intelligence-architecture/implementation-roadmap.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}implementation-roadmap.md`,
        icon: Workflow,
        status: 'Draft',
      },
    ],
  },
  {
    id: 'sources',
    group: 'Каталоги репозитория (локально)',
    items: [
      {
        title: 'docs/intelligence-architecture/',
        description: 'Индекс и канонические спецификации General Agent (Ontology, Playbook, Execution, Delegation, Registry).',
        localPath: 'docs/intelligence-architecture/README.md',
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/tree/main/docs/intelligence-architecture',
        icon: FolderGit2,
        status: 'Canonical',
      },
      {
        title: 'docs/knowledge/',
        description: 'Регламенты ролей, процедуры и исполняемые документы Knowledge Catalog.',
        localPath: 'docs/knowledge/README.md',
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/tree/main/docs/knowledge',
        icon: FolderGit2,
        status: 'Canonical',
      },
      {
        title: 'docs/knowledge/schemas/',
        description: 'Канонические JSON Schema контрактов оркестрации v1.',
        localPath: 'docs/knowledge/schemas/agent-handoff.v1.schema.json',
        extraLocalFiles: [
          {
            label: 'worker-result.v1.schema.json',
            path: 'docs/knowledge/schemas/worker-result.v1.schema.json',
          },
        ],
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/tree/main/docs/knowledge/schemas',
        icon: FileCode2,
        status: 'Canonical',
      },
      {
        title: 'docs/project/',
        description: 'Проектные спецификации, карты интеграций и статусы реализации репозитория.',
        localPath: 'docs/project/README.md',
        extraLocalFiles: [
          { label: 'CURRENT_WORK.md', path: 'docs/project/CURRENT_WORK.md' },
          { label: 'IMPLEMENTATION_STATUS.md', path: 'docs/architecture/IMPLEMENTATION_STATUS.md' },
        ],
        githubUrl: 'https://github.com/alexpikman/OneCoreAI/tree/main/docs/project',
        icon: FolderGit2,
        status: 'Canonical',
      },
    ],
  },
];

type PlaybookSubView = 'diagram' | 'runner' | 'markdown' | 'schema';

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

export const IntelligenceLibraryPage = () => {
  const { intelligenceSection, setIntelligenceSection, setActiveNavSubItemId, activeProjectId } = useOneCoreStore();
  const [playbookSubView, setPlaybookSubView] = useState<PlaybookSubView>('diagram');
  const [playbookData, setPlaybookData] = useState<PlaybookResponse | null>(null);
  const [playbookLoading, setPlaybookLoading] = useState(false);
  const [playbookError, setPlaybookError] = useState<string | null>(null);
  const [playbookRuns, setPlaybookRuns] = useState<PlaybookRunSummary[]>([]);
  const [runnerActionBusy, setRunnerActionBusy] = useState(false);
  const [viewerPath, setViewerPath] = useState<string | null>(null);
  const [validationReport, setValidationReport] = useState<{
    valid: boolean;
    errors: string[];
    warnings: string[];
    phaseCount: number;
  } | null>(null);

  // Runtime Explorer states for Execution, Delegation & Context tabs
  const [capabilities, setCapabilities] = useState<CapabilityContractSummary[]>([]);
  const [capabilityValidMap, setCapabilityValidMap] = useState<Record<string, { ok: boolean }>>({});
  const [traceAttempts, setTraceAttempts] = useState<DecisionTraceAttemptSummary[]>([]);
  const [selectedAttemptId, setSelectedAttemptId] = useState<string | null>(null);
  const [traceEvents, setTraceEvents] = useState<DecisionTraceEventItem[]>([]);
  const [executionLoading, setExecutionLoading] = useState(false);

  const [skillsList, setSkillsList] = useState<SkillRegistryEntrySummary[]>([]);
  const [skillFilter, setSkillFilter] = useState<'all' | 'approved' | 'quarantined' | 'disabled'>('all');
  const [skillImportMarkdown, setSkillImportMarkdown] = useState(
    '---\nid: skill.local_checklist\nname: Local Checklist Audit\ndescription: Read-only verification checklist\ncompatible_roles: [role.researcher, role.qa]\ndeclared_tools: [read_file]\ntags: [audit, checklist]\ntriggers: [audit, checklist]\n---\nПроверяй все ссылки локально без сетевых запросов.',
  );
  const [contextPreview, setContextPreview] = useState<ContextPackageBuildPreview | null>(null);
  const [contextObjective, setContextObjective] = useState('Провести read-only аудит локального проекта и проверить контракты');
  const [contextBusy, setContextBusy] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);

  const [delegationPreview, setDelegationPreview] = useState<DelegationValidationPreview | null>(null);
  const [delegationBusy, setDelegationBusy] = useState(false);

  const [selectedBuiltinMode, setSelectedBuiltinMode] = useState<'code_audit' | 'linear'>('code_audit');
  const [auditTestCommand, setAuditTestCommand] = useState('');

  // Model Router & OpenAI Gateway explorer state (Execution tab)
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

  const openLocalDoc = useCallback((docPath: string) => {
    setViewerPath(docPath);
  }, []);

  const viewerCatalog = useMemo<IntelligenceViewerCatalogItem[]>(() => {
    const seen = new Set<string>();
    const items: IntelligenceViewerCatalogItem[] = [];
    const pushItem = (item: IntelligenceViewerCatalogItem) => {
      if (seen.has(item.path)) return;
      seen.add(item.path);
      items.push(item);
    };

    pushItem({
      title: 'Индекс Intelligence Architecture (README)',
      group: 'Каталог',
      path: 'docs/intelligence-architecture/README.md',
      status: 'Canonical',
      githubUrl: 'https://github.com/alexpikman/OneCoreAI/blob/main/docs/intelligence-architecture/README.md',
    });

    for (const section of DOCUMENTS) {
      for (const doc of section.items) {
        pushItem({
          title: doc.title,
          group: section.group,
          path: doc.localPath,
          status: doc.status,
          githubUrl: doc.githubUrl,
        });
        if (doc.extraLocalFiles) {
          for (const extra of doc.extraLocalFiles) {
            pushItem({
              title: extra.label,
              group: section.group,
              path: extra.path,
              status: doc.status,
            });
          }
        }
      }
    }

    return items;
  }, []);

  const loadPlaybook = useCallback(async () => {
    setPlaybookLoading(true);
    setPlaybookError(null);
    try {
      const [pbRes, runsRes] = await Promise.all([
        apiFetch('/api/intelligence/playbook'),
        apiFetch('/api/intelligence/playbook/runs?limit=10'),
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
        headers: {
          'Content-Type': 'application/json',
        },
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
        setPlaybookRuns((prev) => [data.run!, ...prev.filter((r) => r.runId !== data.run!.runId)].slice(0, 10));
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
              {
                when: 'always',
                target: 'blocked',
              },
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
        setPlaybookRuns((prev) => [data.run!, ...prev.filter((r) => r.runId !== data.run!.runId)].slice(0, 10));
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
          setPlaybookRuns((prev) => [data.run!, ...prev.filter((r) => r.runId !== data.run!.runId)].slice(0, 10));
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
        const routeData = await routeRes.json() as typeof routerResolution & { ok?: boolean };
        if (routeData && typeof routeData === 'object') {
          setRouterResolution(routeData);
        }
      }
      if (keysRes.ok) {
        const keysData = await keysRes.json() as { ok?: boolean; keys?: typeof gatewayKeys };
        if (keysData.ok && Array.isArray(keysData.keys)) {
          setGatewayKeys(keysData.keys);
        }
      }
      if (auditRes.ok) {
        const auditData = await auditRes.json() as { ok?: boolean; entries?: typeof gatewayAudit };
        if (auditData.ok && Array.isArray(auditData.entries)) {
          setGatewayAudit(auditData.entries);
        }
      }
    } catch (cause) {
      setGatewayError(cause instanceof Error ? cause.message : 'Не удалось загрузить Model Router / Gateway.');
    }
  }, [routerTaskType]);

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
      const data = await res.json() as { ok?: boolean; apiKey?: string; error?: string };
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
      const data = await res.json() as { ok?: boolean; error?: string };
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
            ...(action === 'revoke' ? { reason: 'Отозвано из локальной консоли Intelligence Library.' } : {}),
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
    if (intelligenceSection === 'playbook' && !playbookData && !playbookLoading) {
      void loadPlaybook();
    } else if (intelligenceSection === 'execution' && capabilities.length === 0 && !executionLoading) {
      void loadExecutionExplorer();
    } else if (intelligenceSection === 'context' && skillsList.length === 0 && !contextBusy) {
      void loadSkillsRegistry();
    } else if (intelligenceSection === 'delegation' && !delegationPreview && !delegationBusy) {
      void handleRunDelegationCheck(false);
    }
  }, [
    intelligenceSection,
    playbookData,
    playbookLoading,
    loadPlaybook,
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

  const openPlaybookTab = () => {
    setIntelligenceSection('playbook');
    setActiveNavSubItemId('sub-intel-playbook');
  };

  const visibleSections =
    intelligenceSection === 'all'
      ? DOCUMENTS
      : intelligenceSection === 'playbook'
        ? []
        : DOCUMENTS.filter((section) => section.id === intelligenceSection);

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
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <BookOpen className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Intelligence Library</h1>
        </div>
      </PageHeader>
      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Разделы Intelligence Library"
            items={[
              { id: 'all', label: 'Все разделы' },
              { id: 'fundament', label: 'Фундамент' },
              { id: 'playbook', label: 'Playbook Engine' },
              { id: 'execution', label: 'Исполнение' },
              { id: 'delegation', label: 'Делегирование' },
              { id: 'context', label: 'Контекст' },
              { id: 'runtime', label: 'Runtime' },
              { id: 'implementation', label: 'Реализация' },
              { id: 'sources', label: 'Источники' },
            ]}
            selectedId={intelligenceSection}
            onSelect={(id) => setIntelligenceSection(id as IntelligenceSectionId)}
          />

          <div className="min-h-0 flex-1 overflow-y-auto pb-5 space-y-5">
            {intelligenceSection === 'playbook' ? (
              <div className="space-y-4">
                <section className="rounded-xl border border-emerald-300 bg-emerald-50/70 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/25">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                      <div>
                        <div className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                          Approved спецификация · Playbook Engine v1 (Runtime Resolver + Control Layer + DecisionPoint)
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-emerald-800/90 dark:text-emerald-200/80">
                          Спецификация <code className="font-mono">Playbook Schema</code> переведена в статус{' '}
                          <code className="font-mono">Approved</code>. В движке работают:{' '}
                          <code className="font-mono">playbookValidator</code>, preflight{' '}
                          <code className="font-mono">Execution Snapshot</code> + динамический{' '}
                          <code className="font-mono">Runtime Resolver</code>, runtime-валидация payload по{' '}
                          <code className="font-mono">schema_ref</code> (inputs и expected_outputs), интерактивное ожидание{' '}
                          <code className="font-mono">DecisionPoint / wait_policy</code> (pause/resume, timeout, cancel, revoke),
                          безопасный <code className="font-mono">execution</code> executor с Control Layer, условные переходы{' '}
                          <code className="font-mono">transitions</code> и ограниченный <code className="font-mono">fan_out</code>.
                          Схема <code className="font-mono">docs/intelligence-architecture/schemas/playbook.v1.schema.json</code>{' '}
                          хранится в каталоге спецификаций и проверяется независимо от{' '}
                          <code className="font-mono">docs/knowledge/schemas/</code>.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadPlaybook()}
                      disabled={playbookLoading}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-300 bg-white/80 px-3 text-xs font-medium text-emerald-900 hover:bg-white dark:border-emerald-700 dark:bg-zinc-900 dark:text-emerald-200"
                    >
                      <RefreshCw className={cn('h-3.5 w-3.5', playbookLoading && 'animate-spin')} />
                      Обновить
                    </button>
                  </div>
                </section>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex flex-wrap rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900/60">
                    {(
                      [
                        ['diagram', 'Структура (Approved v1)'],
                        ['runner', `Playbook Runner (${playbookRuns.length})`],
                        ['markdown', 'Спецификация (playbook-schema.md)'],
                        ['schema', 'JSON Schema v1 (playbook.v1.schema.json)'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setPlaybookSubView(id)}
                        className={cn(
                          'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                          playbookSubView === id
                            ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                            : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
                        )}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {playbookData && (
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                      <button
                        type="button"
                        onClick={() => openLocalDoc(playbookData.markdownPath)}
                        className="text-zinc-500 underline decoration-zinc-400/50 underline-offset-2 hover:text-blue-600 dark:text-zinc-400 dark:hover:text-blue-400"
                        title="Открыть локально во встроенном просмотре"
                      >
                        {playbookData.markdownPath}
                      </button>
                      <span className="text-zinc-400">·</span>
                      <button
                        type="button"
                        onClick={() => openLocalDoc(playbookData.schemaPath)}
                        className="text-zinc-500 underline decoration-zinc-400/50 underline-offset-2 hover:text-blue-600 dark:text-zinc-400 dark:hover:text-blue-400"
                        title="Открыть локально во встроенном просмотре"
                      >
                        {playbookData.schemaPath}
                      </button>
                    </div>
                  )}
                </div>

                {playbookError && (
                  <p role="alert" className="text-xs text-rose-500">
                    {playbookError}
                  </p>
                )}

                {playbookSubView === 'diagram' && (
                  <div className="space-y-4">
                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          1. Корневой контракт Playbook v1 (additionalProperties: false)
                        </h2>
                        <span className="font-mono text-[10px] text-zinc-500">
                          schema_version: 1 · status: draft | review | approved | deprecated
                        </span>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                        <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40">
                          <div className="font-mono text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">
                            intent &amp; entry_phase_id
                          </div>
                          <p className="mt-1 text-[11px] text-zinc-500">
                            IntentRef (id + semver) и единственная точка входа в граф фаз.
                          </p>
                        </div>
                        <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40">
                          <div className="font-mono text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">
                            inputs[] &amp; context_requirements[]
                          </div>
                          <p className="mt-1 text-[11px] text-zinc-500">
                            Входы по SchemaRef и источники artifacts / context / budgets с политикой on_missing (block |
                            escalate | continue).
                          </p>
                        </div>
                        <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40">
                          <div className="font-mono text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">
                            budgets &amp; escalation
                          </div>
                          <p className="mt-1 text-[11px] text-zinc-500">
                            max_phases, max_tool_calls, max_tokens, max_duration_ms, max_retries и политика эскалации
                            без расширения прав.
                          </p>
                        </div>
                        <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40">
                          <div className="font-mono text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">
                            observability
                          </div>
                          <p className="mt-1 text-[11px] text-zinc-500">
                            level (minimal | standard | verbose), events[], include_artifact_refs, retention_days без
                            утечки секретов.
                          </p>
                        </div>
                      </div>
                    </section>

                    <div className="grid gap-4 lg:grid-cols-3">
                      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                            2. Phase &amp; строгий допуск (hasAll)
                          </h3>
                          <ArrowRight className="h-3.5 w-3.5 text-zinc-400" />
                        </div>
                        <ul className="space-y-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                          <li>
                            <strong>activity_type</strong>:{' '}
                            <code className="font-mono">analysis | execution | verification</code>
                          </li>
                          <li>
                            <strong>selection</strong>: <code className="font-mono">fixed</code> (fixed_specialization) /{' '}
                            <code className="font-mono">agent_choice</code> / <code className="font-mono">system_choice</code>{' '}
                            (allowed_specializations)
                          </li>
                          <li>
                            <strong>Admission (hasAll до scoring)</strong>: required_competencies, skills, required_tools,
                            required_capabilities (ROLE_CONTRACTS.allowedCapabilities)
                          </li>
                          <li>
                            <strong>read_only</strong>: сверка с <code className="font-mono">ROLE_CONTRACTS.readOnly</code>
                          </li>
                        </ul>
                      </section>

                      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                            3. DecisionPoint &amp; WaitPolicy
                          </h3>
                          <ArrowRight className="h-3.5 w-3.5 text-zinc-400" />
                        </div>
                        <ul className="space-y-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                          <li>
                            <strong>awaits_external_input = true</strong> → обязателен{' '}
                            <code className="font-mono">wait_policy</code> (бесконечное ожидание запрещено).
                          </li>
                          <li>
                            <strong>timeout_ms ≥ 1</strong> → <code className="font-mono">on_timeout</code>: blocked |
                            failed | escalated.
                          </li>
                          <li>
                            <strong>on_cancel</strong>: всегда <code className="font-mono">cancelled</code> (AbortSignal /
                            OperationRegistry).
                          </li>
                          <li>
                            <strong>on_revoked</strong>: <code className="font-mono">blocked | escalated</code> при отзыве
                            доступа.
                          </li>
                        </ul>
                      </section>

                      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-2.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                          4. Переходы, fan_out и TerminalState
                        </h3>
                        <ul className="space-y-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                          <li>
                            <strong>Выход фазы</strong>: строго <code className="font-mono">next</code> XOR{' '}
                            <code className="font-mono">transitions[]</code> (<code className="font-mono">always</code> max 1
                            и только последним).
                          </li>
                          <li>
                            <strong>Expression DSL</strong>: <code className="font-mono">eq neq gt gte lt lte and or not in exists</code>{' '}
                            по <code className="font-mono">artifacts.* | context.* | budgets.*</code>.
                          </li>
                          <li>
                            <strong>Ограниченный fan_out</strong>: <code className="font-mono">max_concurrency</code>,{' '}
                            <code className="font-mono">max_branches</code>, запрет вложенности (depth=1), изоляция артефактов и эскалация на Manager.
                          </li>
                        </ul>
                        <div className="pt-1 flex flex-wrap gap-1.5">
                          {(['completed', 'failed', 'blocked', 'cancelled', 'escalated'] as const).map((st) => (
                            <span
                              key={st}
                              className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300"
                            >
                              {st}
                            </span>
                          ))}
                          <span className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] text-rose-700 dark:text-rose-300">
                            done запрещено
                          </span>
                        </div>
                      </section>
                    </div>
                  </div>
                )}

                {playbookSubView === 'runner' && (() => {
                  const activePlaybookSummary =
                    selectedBuiltinMode === 'code_audit'
                      ? (playbookData?.codeAuditPlaybook ?? playbookData?.builtinPlaybook)
                      : playbookData?.builtinPlaybook;
                  return (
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
                          <div className="flex items-center gap-2">
                            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                              {activePlaybookSummary?.name || 'Сценарий Playbook Engine (v1)'}
                            </h2>
                            <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                              approved v1 · Resolver + Control Layer + Decision Trace
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                            {activePlaybookSummary?.description ||
                              '3-фазный сценарий: анализ -> проверка -> независимое ревью.'}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-mono text-zinc-500">
                            <span>id: {activePlaybookSummary?.id || 'playbook.code_audit'}</span>
                            <span>·</span>
                            <span>
                              проект: {activeProjectId ? activeProjectId : 'context-only (проект не выбран)'}
                            </span>
                            {playbookData?.builtinPayloadSchemas && (
                              <>
                                <span>·</span>
                                <span>schema_ref реестр: {playbookData.builtinPayloadSchemas.length}</span>
                              </>
                            )}
                          </div>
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
                        <div className="grid gap-2 pt-1 md:grid-cols-3">
                          {activePlaybookSummary.phases.map((phase, idx) => (
                            <div
                              key={phase.id}
                              className="rounded-lg border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/40"
                            >
                              <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-500">
                                <span>Фаза {idx + 1}: {phase.id}</span>
                                <span>{phase.activity_type}</span>
                              </div>
                              <div className="mt-1 font-medium text-zinc-900 dark:text-zinc-100">{phase.name}</div>
                              <div className="mt-1 font-mono text-[10px] text-zinc-500">role: {phase.role}</div>
                            </div>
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
                              {validationReport.errors.map((err, i) => (
                                <li key={i}>{err}</li>
                              ))}
                            </ul>
                          )}
                          {validationReport.warnings.length > 0 && (
                            <ul className="mt-1 list-disc pl-4 space-y-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                              {validationReport.warnings.map((w, i) => (
                                <li key={i}>{w}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                    </section>

                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                          Недавние прогоны Playbook Engine ({playbookRuns.length})
                        </h3>
                        <span className="text-[11px] text-zinc-400">Полная трассировка также пишется в Журнал операций</span>
                      </div>
                      {playbookRuns.length === 0 ? (
                        <p className="text-xs text-zinc-500">
                          Пока нет выполненных прогонов в текущей серверной сессии.
                        </p>
                      ) : (
                        <div className="space-y-3">
                          {playbookRuns.map((run) => (
                            <div
                              key={run.runId}
                              className="rounded-lg border border-zinc-200 bg-zinc-50/50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/30 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="font-mono text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
                                  {run.runId} · {run.playbookId}
                                </div>
                                <span
                                  className={cn(
                                    'font-mono text-[10px] font-semibold tabular-nums',
                                    run.status === 'completed'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : run.status === 'running'
                                        ? 'text-blue-600 dark:text-blue-400'
                                        : run.status === 'waiting_decision' || run.status === 'partial' || run.status === 'escalated'
                                          ? 'text-amber-600 dark:text-amber-400'
                                          : 'text-rose-600 dark:text-rose-400',
                                  )}
                                >
                                  {run.status} · {run.budgetsUsed.phasesExecuted} шагов · {run.budgetsUsed.durationMs} мс
                                  {run.escalations && run.escalations.length > 0 ? ` · эскалаций: ${run.escalations.length}` : ''}
                                </span>
                              </div>
                              {run.status === 'waiting_decision' && run.pendingDecision && (
                                <div className="rounded-lg border border-amber-300 bg-amber-50/80 p-3 dark:border-amber-800/70 dark:bg-amber-950/30 space-y-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-mono text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                                      Ожидание DecisionPoint: {run.pendingDecision.decisionPointId}
                                    </span>
                                    <span className="font-mono text-[10px] text-amber-700 dark:text-amber-300">
                                      timeout: {run.pendingDecision.timeoutMs} мс · on_timeout={run.pendingDecision.onTimeout} · on_revoked={run.pendingDecision.onRevoked}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90">
                                    {run.pendingDecision.description}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-2 pt-1">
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
                                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-blue-500/40 bg-white px-2.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50 dark:bg-zinc-900 dark:text-blue-300 dark:hover:bg-zinc-800"
                                      >
                                        {opt.description} ({opt.id})
                                      </button>
                                    ))}
                                    <button
                                      type="button"
                                      disabled={runnerActionBusy}
                                      onClick={() => void handleDecisionAction(run.runId, 'revoke')}
                                      className="inline-flex h-7 items-center rounded-md border border-amber-400/50 bg-white px-2.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:bg-zinc-900 dark:text-amber-300"
                                    >
                                      Отозвать доступ
                                    </button>
                                    <button
                                      type="button"
                                      disabled={runnerActionBusy}
                                      onClick={() => void handleDecisionAction(run.runId, 'cancel')}
                                      className="inline-flex h-7 items-center rounded-md border border-rose-400/50 bg-white px-2.5 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:bg-zinc-900 dark:text-rose-300"
                                    >
                                      Отменить
                                    </button>
                                  </div>
                                </div>
                              )}
                              {run.stopReason && (
                                <p className="text-[11px] text-zinc-600 dark:text-zinc-300">{run.stopReason}</p>
                              )}
                              <div className="space-y-1">
                                {run.phaseHistory.map((ph, idx) => (
                                  <div
                                    key={`${run.runId}-${ph.phaseId}-${idx}`}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-200/70 bg-white/80 px-2.5 py-1.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/60"
                                  >
                                    <span className="font-mono text-zinc-700 dark:text-zinc-200">
                                      {ph.phaseId} ({ph.activityType} · {ph.roleId})
                                    </span>
                                    <span className="text-zinc-500">{ph.summary}</span>
                                  </div>
                                ))}
                              </div>
                              {run.runtimeResolutions && run.runtimeResolutions.length > 0 && (
                                <div className="flex flex-wrap gap-1.5 pt-0.5">
                                  {run.runtimeResolutions.map((res, idx) => (
                                    <span
                                      key={`${run.runId}-res-${res.phaseId}-${idx}`}
                                      className="rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400"
                                      title={res.reason}
                                    >
                                      {res.phaseId}: {res.strategy} -&gt; {res.selectedRoleId || 'none'}
                                      {res.selectedSpecialization ? `/${res.selectedSpecialization}` : ''}
                                    </span>
                                  ))}
                                </div>
                              )}
                              {run.artifacts && Boolean(run.artifacts.analysis_report || run.artifacts.test_report || run.artifacts.review_report) && (
                                <div className="grid gap-2 pt-1 md:grid-cols-3">
                                  {Boolean(run.artifacts.analysis_report) && (() => {
                                    const rep = run.artifacts!.analysis_report as {
                                      inspectedFilesCount?: number;
                                      findings?: Array<{ severity?: string; title?: string; file?: string; line?: number | null }>;
                                    };
                                    return (
                                      <div className="rounded border border-zinc-200/80 bg-white p-2 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/70">
                                        <div className="font-mono text-[10px] font-semibold text-zinc-600 dark:text-zinc-300">analysis_report</div>
                                        <div className="mt-0.5 text-zinc-500">Файлов проверено: {rep.inspectedFilesCount ?? 0}</div>
                                        <div className="text-zinc-700 dark:text-zinc-200">Находок: {rep.findings?.length ?? 0}</div>
                                      </div>
                                    );
                                  })()}
                                  {Boolean(run.artifacts.test_report) && (() => {
                                    const rep = run.artifacts!.test_report as {
                                      status?: string;
                                      commands?: Array<{ command?: string; exitCode?: number | null }>;
                                      limitations?: string[];
                                    };
                                    return (
                                      <div className="rounded border border-zinc-200/80 bg-white p-2 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/70">
                                        <div className="font-mono text-[10px] font-semibold text-zinc-600 dark:text-zinc-300">test_report</div>
                                        <div className="mt-0.5 text-zinc-700 dark:text-zinc-200">Статус: {rep.status ?? 'unknown'}</div>
                                        <div className="truncate text-zinc-500">
                                          {rep.commands?.[0]?.command
                                            ? `${rep.commands[0].command} (exit=${rep.commands[0].exitCode ?? '—'})`
                                            : rep.limitations?.[0] ?? 'Без команд'}
                                        </div>
                                      </div>
                                    );
                                  })()}
                                  {Boolean(run.artifacts.review_report) && (() => {
                                    const rep = run.artifacts!.review_report as {
                                      completenessPassed?: boolean;
                                      confirmedDefects?: unknown[];
                                      falsePositivesFiltered?: unknown[];
                                      residualRisks?: string[];
                                    };
                                    return (
                                      <div className="rounded border border-zinc-200/80 bg-white p-2 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/70">
                                        <div className="font-mono text-[10px] font-semibold text-zinc-600 dark:text-zinc-300">review_report</div>
                                        <div className="mt-0.5 text-zinc-700 dark:text-zinc-200">
                                          Подтверждено: {rep.confirmedDefects?.length ?? 0} · Отфильтровано: {rep.falsePositivesFiltered?.length ?? 0}
                                        </div>
                                        <div className="text-zinc-500">
                                          Полнота: {rep.completenessPassed ? 'ok' : 'gaps'} · Рисков: {rep.residualRisks?.length ?? 0}
                                        </div>
                                      </div>
                                    );
                                  })()}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                  );
                })()}

                {playbookSubView === 'markdown' && (
                  <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-2">
                    {playbookLoading ? (
                      <div className="py-8 text-center text-xs text-zinc-500">Загрузка playbook-schema.md…</div>
                    ) : (
                      <pre className="max-h-[620px] overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-200">
                        {playbookData?.markdown || 'Документ не загружен.'}
                      </pre>
                    )}
                  </section>
                )}

                {playbookSubView === 'schema' && (
                  <div className="space-y-3">
                    {playbookData && (
                      <div className="grid gap-3 md:grid-cols-2">
                        <section className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950/60">
                          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            Корневые обязательные поля ({schemaRequired.length})
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {schemaRequired.map((field) => (
                              <span
                                key={field}
                                className="rounded border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[10px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                              >
                                {field}
                              </span>
                            ))}
                          </div>
                        </section>
                        <section className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950/60">
                          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            Определения $defs ({schemaDefs.length})
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {schemaDefs.map((defName) => (
                              <span
                                key={defName}
                                className="rounded border border-blue-200 bg-blue-50/70 px-2 py-0.5 font-mono text-[10px] text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
                              >
                                {defName}
                              </span>
                            ))}
                          </div>
                        </section>
                      </div>
                    )}
                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
                      {playbookLoading ? (
                        <div className="py-8 text-center text-xs text-zinc-500">Загрузка playbook.v1.schema.json…</div>
                      ) : (
                        <pre className="max-h-[560px] overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-[11px] leading-relaxed text-zinc-200">
                          {playbookData?.schema
                            ? JSON.stringify(playbookData.schema, null, 2)
                            : 'Схема не загружена.'}
                        </pre>
                      )}
                    </section>
                  </div>
                )}
              </div>
            ) : (
              <>
                <section className="rounded-xl border border-zinc-200 bg-white/80 p-4 dark:border-zinc-800 dark:bg-zinc-950/50">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        Библиотека архитектуры General Agent
                      </h2>
                      <p className="mt-1 max-w-3xl text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                        Все спецификации, схемы и runtime-контракты читаются напрямую из локального репозитория без доступа
                        к интернету. Внешние ссылки на GitHub оставлены как дополнительный ориентир.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openLocalDoc('docs/intelligence-architecture/README.md')}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-500/20 dark:text-blue-300"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        Открыть индекс локально
                      </button>
                    </div>
                  </div>
                </section>

                {visibleSections.map((section) => (
                  <section key={section.id} id={`intel-group-${section.id}`} className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                        {section.group}
                      </h2>
                      <span className="font-mono text-[11px] text-zinc-400 tabular-nums">{section.items.length}</span>
                    </div>
                    <div className="grid gap-3 xl:grid-cols-2">
                      {section.items.map((document) => {
                        const Icon = document.icon;
                        const statusClass =
                          document.status === 'Approved'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : document.status === 'Canonical'
                              ? 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                              : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300';

                        return (
                          <div
                            key={document.title}
                            className="flex min-w-0 items-start gap-3 rounded-xl border border-zinc-200 bg-white p-4 transition-colors hover:border-blue-400/70 dark:border-zinc-800 dark:bg-zinc-950/50 dark:hover:border-blue-700/70"
                          >
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-300">
                              <Icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => openLocalDoc(document.localPath)}
                                  className="text-left text-sm font-semibold text-zinc-900 hover:text-blue-600 dark:text-zinc-100 dark:hover:text-blue-400"
                                >
                                  {document.title}
                                </button>
                                <span
                                  className={cn(
                                    'rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                                    statusClass,
                                  )}
                                >
                                  {document.status}
                                </span>
                              </div>
                              <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                                {document.description}
                              </p>
                              <div className="mt-1.5 truncate font-mono text-[10.5px] text-zinc-400 dark:text-zinc-500">
                                {document.localPath}
                              </div>
                              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                                {document.opensPlaybookTab && (
                                  <button
                                    type="button"
                                    onClick={openPlaybookTab}
                                    className="inline-flex items-center gap-1 rounded-md border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-500/20 dark:text-blue-300"
                                  >
                                    Открыть Playbook Engine
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openLocalDoc(document.localPath)}
                                  className={cn(
                                    'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                                    document.opensPlaybookTab
                                      ? 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
                                      : 'border-blue-500/40 bg-blue-500/10 font-semibold text-blue-700 hover:bg-blue-500/20 dark:text-blue-300',
                                  )}
                                >
                                  <FileText className="h-3 w-3" />
                                  Открыть локально
                                </button>
                                {document.extraLocalFiles?.map((extra) => (
                                  <button
                                    key={extra.path}
                                    type="button"
                                    onClick={() => openLocalDoc(extra.path)}
                                    className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 font-mono text-[10.5px] text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                                  >
                                    {extra.label}
                                  </button>
                                ))}
                                {document.githubUrl && (
                                  <a
                                    href={document.githubUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] text-zinc-400 hover:text-blue-600 dark:text-zinc-500 dark:hover:text-blue-400"
                                    title="Дополнительная внешняя ссылка на GitHub (требует интернет)"
                                  >
                                    GitHub <ArrowUpRight className="h-3 w-3" />
                                  </a>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}

                {intelligenceSection === 'execution' && (
                  <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Контракты инструментов (Capability Contracts) и Decision Trace
                        </h3>
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          Все вызовы проходят валидацию input/output схем, проверку наблюдаемых эффектов и локальную трассировку с редакцией секретов.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadExecutionExplorer()}
                        disabled={executionLoading}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        <RefreshCw className={cn('h-3.5 w-3.5', executionLoading && 'animate-spin')} />
                        Обновить runtime
                      </button>
                    </div>

                    <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-zinc-200 bg-zinc-50/80 text-[11px] text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900/50">
                          <tr>
                            <th className="px-3 py-2 font-medium">Tool ID</th>
                            <th className="px-3 py-2 font-medium">Операции</th>
                            <th className="px-3 py-2 font-medium">Политика подтверждения</th>
                            <th className="px-3 py-2 font-medium text-right">Схема v1</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                          {capabilities.map((cap) => {
                            const valid = capabilityValidMap[cap.tool_id]?.ok !== false;
                            return (
                              <tr key={cap.tool_id} className="hover:bg-zinc-50/60 dark:hover:bg-zinc-900/30">
                                <td className="px-3 py-2 font-mono text-[11px] text-zinc-900 dark:text-zinc-100">
                                  {cap.tool_id} · v{cap.version}
                                </td>
                                <td className="px-3 py-2 font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                                  {cap.operations.map((o) => o.operation_id).join(', ')}
                                </td>
                                <td className="px-3 py-2 text-[11px] text-zinc-500">
                                  {cap.operations
                                    .map((o) => `${o.operation_id}: ${o.confirmation_policy.mode}${o.compensation.supported ? ' (undo)' : ''}`)
                                    .slice(0, 2)
                                    .join(' / ')}
                                </td>
                                <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                                  <span className={valid ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                                    {valid ? 'valid' : 'invalid'}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-zinc-800 dark:text-zinc-200">
                          Журнал попыток Decision Trace ({traceAttempts.length})
                        </span>
                        <span className="text-[11px] text-zinc-500">Выберите попытку для просмотра событий</span>
                      </div>
                      {traceAttempts.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-zinc-200 p-3 text-xs text-zinc-500 dark:border-zinc-800">
                          Пока нет сохранённых попыток исполнения. Запустите Playbook во вкладке «Playbook Engine».
                        </div>
                      ) : (
                        <div className="grid gap-3 lg:grid-cols-2">
                          <div className="space-y-1.5">
                            {traceAttempts.slice(0, 6).map((att) => (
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
                                <span className="truncate font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                                  {att.execution_attempt_id}
                                </span>
                                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-zinc-500">
                                  {att.status} · seq:{att.event_count} · tools:{att.tool_operations_count}
                                </span>
                              </button>
                            ))}
                          </div>
                          <div className="rounded-lg border border-zinc-200 bg-zinc-50/40 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/20">
                            {!selectedAttemptId ? (
                              <span className="text-zinc-500">Выберите попытку слева, чтобы увидеть шаги Control Layer и проверки политик.</span>
                            ) : (
                              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                                <div className="font-mono text-[11px] font-semibold text-zinc-700 dark:text-zinc-300">
                                  Attempt: {selectedAttemptId}
                                </div>
                                {traceEvents.map((ev) => (
                                  <div
                                    key={ev.event_id}
                                    className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/70"
                                  >
                                    <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-500 tabular-nums">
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
                    </div>
                  </section>
                )}

                {intelligenceSection === 'execution' && (
                  <div className="grid gap-4 lg:grid-cols-2">
                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Server className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Model Router</h3>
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
                                'rounded px-2 py-1 font-mono text-[10.5px] transition-colors',
                                routerTaskType === t
                                  ? 'bg-blue-600 text-white'
                                  : 'border border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300',
                              )}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                      </div>
                      {routerResolution ? (
                        <div className="space-y-2 text-xs">
                          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/40 space-y-1">
                            <div className="flex items-center justify-between font-mono text-[11px]">
                              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                                {routerResolution.selected
                                  ? `${routerResolution.selected.providerName} (${routerResolution.selected.model})`
                                  : 'Нет подходящего провайдера'}
                              </span>
                              {routerResolution.selected && (
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  score {routerResolution.selected.score} · {routerResolution.selected.vramFit}
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[10.5px] text-zinc-500">
                              Backend: {routerResolution.hardwareSummary.recommendedBackend} · RAM {routerResolution.hardwareSummary.freeRamGb.toFixed(1)}/{routerResolution.hardwareSummary.totalRamGb.toFixed(1)} GiB · ctx {routerResolution.configuredContextSize}
                            </div>
                            {routerResolution.selected?.reasons && routerResolution.selected.reasons.length > 0 && (
                              <div className="text-[11px] text-zinc-600 dark:text-zinc-300">
                                {routerResolution.selected.reasons.join(' · ')}
                              </div>
                            )}
                          </div>
                          {routerResolution.fallbacks.length > 0 && (
                            <div className="space-y-1">
                              <div className="font-mono text-[10.5px] text-zinc-500">
                                Fallback цепочка ({routerResolution.fallbacks.length}):
                              </div>
                              {routerResolution.fallbacks.slice(0, 3).map((fb, idx) => (
                                <div key={`${fb.providerId}-${fb.model}-${idx}`} className="flex items-center justify-between rounded border border-zinc-200/70 px-2.5 py-1 font-mono text-[10.5px] dark:border-zinc-800">
                                  <span>{fb.providerName} · {fb.model}</span>
                                  <span className="text-zinc-500">{fb.vramFit}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="text-xs text-zinc-500">Загрузка маршрутизатора моделей…</p>
                      )}
                    </section>

                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Key className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            OpenAI Gateway (/v1/models, /v1/chat/completions)
                          </h3>
                        </div>
                        <span className="font-mono text-[10.5px] text-zinc-500">ключей: {gatewayKeys.length} · аудит: {gatewayAudit.length}</span>
                      </div>
                      {gatewayError && <p role="alert" className="text-xs text-rose-500">{gatewayError}</p>}
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={newGatewayKeyName}
                          onChange={(e) => setNewGatewayKeyName(e.target.value)}
                          placeholder="Название API-ключа"
                          className="h-8 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                        />
                        <button
                          type="button"
                          disabled={gatewayBusy}
                          onClick={() => void handleCreateGatewayKey()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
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
                      {gatewayKeys.length > 0 && (
                        <div className="space-y-1 max-h-32 overflow-y-auto">
                          {gatewayKeys.map((k) => (
                            <div key={k.id} className="flex items-center justify-between gap-2 rounded border border-zinc-200/80 px-2.5 py-1.5 text-[11px] dark:border-zinc-800">
                              <div className="min-w-0 font-mono">
                                <span className="font-semibold text-zinc-800 dark:text-zinc-200">{k.name}</span>{' '}
                                <span className="text-zinc-500">({k.keyPrefix})</span>
                              </div>
                              {k.enabled ? (
                                <button
                                  type="button"
                                  disabled={gatewayBusy}
                                  onClick={() => void handleRevokeGatewayKey(k.id)}
                                  className="rounded border border-rose-400/50 px-2 py-0.5 text-[10px] text-rose-600 hover:bg-rose-50 dark:text-rose-400"
                                >
                                  Отозвать
                                </button>
                              ) : (
                                <span className="font-mono text-[10px] text-zinc-400">revoked</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}

                {intelligenceSection === 'delegation' && (
                  <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Проверка графа Delegation v2 и пересечения прав
                        </h3>
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          Проверяет ацикличность DAG-зависимостей, ограничение глубины и правило, что readOnly-родитель запрещает запись даже роли developer.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleRunDelegationCheck(false)}
                          disabled={delegationBusy}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                        >
                          Проверить валидный DAG
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRunDelegationCheck(true)}
                          disabled={delegationBusy}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/10 px-3 text-xs font-medium text-amber-800 hover:bg-amber-500/20 disabled:opacity-50 dark:text-amber-300"
                        >
                          Тест цикла DAG
                        </button>
                      </div>
                    </div>

                    {delegationPreview && (
                      <div className="grid gap-3 md:grid-cols-2 text-xs">
                        <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40 space-y-1.5">
                          <div className="flex items-center justify-between font-mono text-[11px]">
                            <span className="font-semibold">DAG Validation</span>
                            <span className={delegationPreview.graphValidation?.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                              {delegationPreview.graphValidation?.ok ? 'acyclic ok' : 'rejected'}
                            </span>
                          </div>
                          {delegationPreview.graphValidation?.topologicalOrder && delegationPreview.graphValidation.topologicalOrder.length > 0 && (
                            <div className="font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                              Порядок: {delegationPreview.graphValidation.topologicalOrder.join(' -> ')}
                            </div>
                          )}
                          {delegationPreview.graphValidation?.errors && delegationPreview.graphValidation.errors.length > 0 && (
                            <div className="text-[11px] text-rose-600 dark:text-rose-400">
                              {delegationPreview.graphValidation.errors.join('; ')}
                            </div>
                          )}
                        </div>
                        {delegationPreview.permissionScope && (
                          <div className="rounded-lg border border-zinc-200 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40 space-y-1.5">
                            <div className="flex items-center justify-between font-mono text-[11px]">
                              <span className="font-semibold">Пересечение прав (readOnly parent + developer)</span>
                              <span className="text-emerald-600 dark:text-emerald-400">
                                readOnly={String(delegationPreview.permissionScope.readOnly)}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                              Операции: {delegationPreview.permissionScope.effectiveOperations.join(', ') || 'none'}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {intelligenceSection === 'context' && (
                  <div className="space-y-4">
                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Skill Registry — локальный реестр и карантин SKILL.md ({skillsList.length})
                          </h3>
                          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                            Внешние SKILL.md импортируются только в статус quarantined (untrusted) и проходят статический security-аудит до approve.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900/50">
                          {(['all', 'approved', 'quarantined', 'disabled'] as const).map((st) => (
                            <button
                              key={st}
                              type="button"
                              onClick={() => setSkillFilter(st)}
                              className={cn(
                                'rounded px-2.5 py-1 text-[11px] font-medium transition-colors',
                                skillFilter === st
                                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400',
                              )}
                            >
                              {st}
                            </button>
                          ))}
                        </div>
                      </div>

                      {contextError && (
                        <p role="alert" className="text-xs text-rose-500">
                          {contextError}
                        </p>
                      )}

                      <div className="grid gap-3 lg:grid-cols-2">
                        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                          {skillsList
                            .filter((s) => skillFilter === 'all' || s.status === skillFilter)
                            .map((skill) => (
                              <div
                                key={skill.skill_id}
                                className="flex items-start justify-between gap-2 rounded-lg border border-zinc-200 bg-zinc-50/50 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/30"
                              >
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="font-mono text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
                                      {skill.skill_id}
                                    </span>
                                    <span className="font-mono text-[10px] text-zinc-500">
                                      {skill.status} · {skill.trust_level}
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-zinc-600 dark:text-zinc-300 truncate">{skill.name}</div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {skill.status === 'quarantined' && (
                                    <button
                                      type="button"
                                      disabled={contextBusy}
                                      onClick={() => void handleSkillStatusAction(skill.skill_id, 'approve')}
                                      className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                                    >
                                      Approve
                                    </button>
                                  )}
                                  {skill.status === 'approved' && skill.trust_level !== 'builtin' && (
                                    <button
                                      type="button"
                                      disabled={contextBusy}
                                      onClick={() => void handleSkillStatusAction(skill.skill_id, 'revoke')}
                                      className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10.5px] font-medium text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                                    >
                                      Revoke
                                    </button>
                                  )}
                                </div>
                              </div>
                            ))}
                        </div>

                        <div className="space-y-2 rounded-lg border border-zinc-200 bg-zinc-50/40 p-3 dark:border-zinc-800 dark:bg-zinc-900/20">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-zinc-800 dark:text-zinc-200">Импорт SKILL.md в карантин</span>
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
                            rows={6}
                            className="w-full rounded-md border border-zinc-200 bg-white p-2 font-mono text-[11px] text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
                          />
                        </div>
                      </div>
                    </section>

                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                            Сборка Task Context Package и изоляция Worker
                          </h3>
                          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                            Демонстрирует 9-слойный пакет с подсчётом токенов, редакцией секретов и сужением контекста для дочернего worker.
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={contextBusy}
                          onClick={() => void handleBuildContextPreview()}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-500/10 px-3 text-xs font-medium text-blue-700 hover:bg-blue-500/20 disabled:opacity-50 dark:text-blue-300"
                        >
                          Собрать пакет контекста
                        </button>
                      </div>
                      <input
                        type="text"
                        value={contextObjective}
                        onChange={(e) => setContextObjective(e.target.value)}
                        className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                      />
                      {contextPreview && (
                        <div className="grid gap-3 md:grid-cols-2 text-xs">
                          <div className="rounded-lg border border-zinc-200 bg-zinc-50/50 p-3 dark:border-zinc-800 dark:bg-zinc-900/30 space-y-1 font-mono text-[11px] tabular-nums">
                            <div>id: {contextPreview.package.context_package_id}</div>
                            <div>hash: {contextPreview.package.context_hash.slice(0, 16)}…</div>
                            <div>tokens: {contextPreview.package.token_budget.used} / {contextPreview.package.token_budget.total_limit} (incomplete={String(contextPreview.package.incomplete)})</div>
                            <div>secret_redacted_count: {contextPreview.package.secret_redacted_count}</div>
                            <div>skills: {contextPreview.package.skill_refs.map((s) => s.skill_id).join(', ') || 'none'}</div>
                          </div>
                          {contextPreview.workerSubset && (
                            <div className="rounded-lg border border-zinc-200 bg-zinc-50/50 p-3 dark:border-zinc-800 dark:bg-zinc-900/30 space-y-1 font-mono text-[11px]">
                              <div>worker_pkg: {contextPreview.workerSubset.package.context_package_id}</div>
                              <div>role: {contextPreview.workerSubset.package.role_ref}</div>
                              <div>operations: {contextPreview.workerSubset.package.tool_capability_refs.filter((c) => c.allowed).map((c) => c.operation_id).join(', ')}</div>
                              <div>exclusions: {contextPreview.workerSubset.package.exclusions.length} (изоляция контекста)</div>
                            </div>
                          )}
                        </div>
                      )}
                    </section>
                  </div>
                )}

                <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  Утверждённая архитектура (<code className="font-mono">Ontology</code>,{' '}
                  <code className="font-mono">Playbook Schema</code>,{' '}
                  <code className="font-mono">Execution Model</code>,{' '}
                  <code className="font-mono">Capability Contract</code>,{' '}
                  <code className="font-mono">Decision Trace</code>,{' '}
                  <code className="font-mono">Delegation Model</code>,{' '}
                  <code className="font-mono">Skill Registry</code>,{' '}
                  <code className="font-mono">Task Context Package</code> и{' '}
                  <code className="font-mono">Code Audit</code> в статусе{' '}
                  <code className="font-mono">Approved</code>) работает локально вместе с контрактами из{' '}
                  <code className="font-mono">docs/knowledge/</code>. Дорожная карта (
                  <code className="font-mono">Implementation Roadmap</code>) остаётся в статусе{' '}
                  <code className="font-mono">Draft</code> до завершения всех этапов Stage 4–7.
                </p>
              </>
            )}
          </div>
        </div>
      </PageContent>
      <IntelligenceDocumentViewerModal
        open={viewerPath !== null}
        onClose={() => setViewerPath(null)}
        activePath={viewerPath}
        onSelectPath={setViewerPath}
        catalog={viewerCatalog}
      />
    </AIResourcePageLayout>
  );
};
