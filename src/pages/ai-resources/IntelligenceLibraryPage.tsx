import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  FileCode2,
  FileText,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Layers3,
  Network,
  Play,
  RefreshCw,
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
  builtinPayloadSchemas?: Array<{ id: string; version: string; title: string }>;
  markdownPath: string;
  schemaPath: string;
  markdown: string;
  schema: Record<string, unknown>;
  builtinPlaybook?: {
    id: string;
    version: string;
    name: string;
    description: string;
    entry_phase_id: string;
    phases: Array<{ id: string; name: string; activity_type: string; role: string }>;
  };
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
        description: 'Preflight, Runtime Resolver, Execution Snapshot, Playbook Engine и Control Layer.',
        localPath: 'docs/intelligence-architecture/execution-model.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}execution-model.md`,
        icon: Workflow,
        status: 'Draft',
      },
      {
        title: 'Capability Contract',
        description: 'Операции Tool, эффекты, Authorization, Guardrails, Confirmation и enforcement.',
        localPath: 'docs/intelligence-architecture/capability-contract.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}capability-contract.md`,
        icon: ShieldCheck,
        status: 'Draft',
      },
      {
        title: 'Decision Trace',
        description: 'Аудит решений, проверок политик, операций и фактических результатов.',
        localPath: 'docs/intelligence-architecture/decision-trace.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}decision-trace.md`,
        icon: ClipboardCheck,
        status: 'Draft',
      },
    ],
  },
  {
    id: 'delegation',
    group: 'Субагенты и делегирование',
    items: [
      {
        title: 'Delegation Model',
        description: 'Manager, Dispatcher и workers; handoff, изоляция контекста и приёмка результатов.',
        localPath: 'docs/intelligence-architecture/delegation-model.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}delegation-model.md`,
        icon: Network,
        status: 'Draft',
      },
    ],
  },
  {
    id: 'context',
    group: 'Контекст и каталог навыков',
    items: [
      {
        title: 'Skill Registry',
        description: 'Происхождение, версии, доверие, проверка и безопасное подключение внешних SKILL.md.',
        localPath: 'docs/intelligence-architecture/skill-registry.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}skill-registry.md`,
        icon: BookOpen,
        status: 'Draft',
      },
      {
        title: 'Task Context Package',
        description: 'Сборка минимального контекста задачи из Skills, инструкций, ограничений и evidence.',
        localPath: 'docs/intelligence-architecture/task-context-package.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}task-context-package.md`,
        icon: Layers3,
        status: 'Draft',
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
        description: 'Первый вертикальный сценарий: анализ, тестирование и ревью в режиме read-only.',
        localPath: 'docs/intelligence-architecture/code-audit.md',
        githubUrl: `${GITHUB_DOC_BASE_URL}code-audit.md`,
        icon: BookOpen,
        status: 'Draft',
      },
      {
        title: 'Implementation Roadmap',
        description: 'Аудит текущего кода, read-only прототип, Registry и контролируемое исполнение.',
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
          useBuiltin: true,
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
  }, [activeProjectId]);

  const handleRunBuiltin = useCallback(async () => {
    setRunnerActionBusy(true);
    setPlaybookError(null);
    try {
      const response = await apiFetch('/api/intelligence/playbook/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          useBuiltin: true,
          ...(activeProjectId ? { projectId: activeProjectId } : {}),
          inputs: {
            objective: activeProjectId
              ? 'Линейный аудит подключённого проекта (экспериментальный прогон Playbook Engine)'
              : 'Контекстный линейный прогон без привязки к проекту',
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
      setPlaybookError(cause instanceof Error ? cause.message : 'Ошибка запуска Playbook.');
    } finally {
      setRunnerActionBusy(false);
    }
  }, [activeProjectId]);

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

  useEffect(() => {
    if (intelligenceSection === 'playbook' && !playbookData && !playbookLoading) {
      void loadPlaybook();
    }
  }, [intelligenceSection, playbookData, playbookLoading, loadPlaybook]);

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

          <div className="min-h-0 flex-1 overflow-y-auto py-5 space-y-5">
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

                {playbookSubView === 'runner' && (
                  <div className="space-y-4">
                    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                              {playbookData?.builtinPlaybook?.name || 'Линейный аудит проекта (v1)'}
                            </h2>
                            <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                              approved v1 · Resolver + Control Layer + DecisionPoint
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                            {playbookData?.builtinPlaybook?.description ||
                              'Минимальный 3-фазный сценарий: сбор контекста -> аналитическая оценка -> верификация и отчёт.'}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-2 text-[11px] font-mono text-zinc-500">
                            <span>id: {playbookData?.builtinPlaybook?.id || 'playbook.project_audit_linear'}</span>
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
                            Запустить линейный прогон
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

                      {playbookData?.builtinPlaybook?.phases && (
                        <div className="grid gap-2 pt-1 md:grid-cols-3">
                          {playbookData.builtinPlaybook.phases.map((phase, idx) => (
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
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}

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

                <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  Утверждённый фундамент (<code className="font-mono">Ontology: Approved</code> и{' '}
                  <code className="font-mono">Playbook Schema: Approved</code>) вместе с контрактами из{' '}
                  <code className="font-mono">docs/knowledge/</code> образуют рабочую базу General Agent и Playbook Engine.
                  Последующие механизмы исполнения (<code className="font-mono">Draft</code>) проходят поэтапный аудит и проверку
                  до перевода в <code className="font-mono">Approved</code>.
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
