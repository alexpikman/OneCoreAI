import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FC } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Clock,
  Copy,
  FolderCog,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Shield,
  Square,
  Wrench,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type {
  AgentJournalCategory,
  AgentJournalEvent,
  AgentJournalStatus,
  OperationsLogViewId,
  PermissionPolicy,
} from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { connectAgentJournalStream } from '../../utils/agentJournalStream';
import {
  buildCorrelatedOperationTrees,
  buildProjectTraceBuckets,
  computeElapsedDurationMs,
  findOperationTreeForEvent,
  formatElapsedDuration,
  formatTraceDuration,
  getTrulyRunningEvents,
  type OperationTreeNode,
  type ProjectTraceBucket,
} from '../../utils/journalTraceTree';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

interface OperationRecord {
  id: string;
  kind: string;
  label: string;
  status: string;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  interruptionReason?: string;
}

interface LlamaRequestRecord {
  id: string;
  startedAt: string;
  finishedAt: string;
  providerId: string;
  usedModel: string;
  status: 'success' | 'error' | 'cancelled';
  durationMs: number;
  error?: string;
}

interface PerformanceAnalytics {
  generatedAt: string;
  coverage: {
    modelRequests: number;
    agentTasks: number;
    projectTaskExecutions: number;
    objectiveVerifications: number;
    gatewayRequests: number;
    journalLimit: number;
  };
  projectTaskExecutions: {
    attempts: number;
    completed: number;
    failed: number;
    cancelled: number;
    awaitingApproval: number;
    averageDurationMs: number | null;
    durationSamples: number;
  };
  models: Array<{
    providerId: string;
    modelId: string;
    executionPath: string;
    requests: number;
    completed: number;
    failed: number;
    cancelled: number;
    successRate: number | null;
    averageLatencyMs: number | null;
    latencySamples: number;
    averageTtftMs: number | null;
    ttftSamples: number;
    averageTokensPerSecond: number | null;
    throughputSamples: number;
    promptTokens: number | null;
    promptTokenSamples: number;
    completionTokens: number | null;
    completionTokenSamples: number;
    qualityScore: number | null;
    qualityChecks: number;
  }>;
  tasks: Array<{
    agentId: string;
    tasks: number;
    completed: number;
    failed: number;
    cancelled: number;
    successRate: number | null;
    averageDurationMs: number | null;
    durationSamples: number;
  }>;
  gateway: {
    requests: number;
    completed: number;
    failed: number;
    models: Array<{
      providerId: string;
      modelId: string;
      taskType: string;
      requests: number;
      completed: number;
      failed: number;
      successRate: number;
      averageLatencyMs: number | null;
      latencySamples: number;
      promptTokens: number | null;
      promptTokenSamples: number;
      completionTokens: number | null;
      completionTokenSamples: number;
    }>;
  };
  hardware: {
    cpu: { model: string; cores: number };
    ram: { totalGb: number; freeGb: number };
    gpus: Array<{ vendor: string; name: string; vramTotalGb: number; vramFreeGb: number }>;
    totalVramGb: number;
    freeVramGb: number;
    recommendedBackend: string;
  } | null;
  localModels: Array<{
    id: string;
    name: string;
    quant: string;
    sizeGb: number;
    status: string;
    sha256Verified: boolean;
    totalBytes: number;
  }>;
  retention: {
    agentJournal: { maxRecords: number | null; persisted: boolean };
    operations: { maxRecords: number; persisted: boolean };
    tokenHistory: { maxRecords: number; persisted: boolean };
    llamaRequests: { maxRecords: number; persisted: boolean };
    decisionTrace: { maxRecords: number; persisted: boolean };
    gatewayAudit: { maxRecords: number; persisted: boolean };
    playbookRuns: { maxRecords: number; persisted: boolean };
    modelMetrics: { maxRecords: number | null; persisted: boolean; resetOnRestart: boolean };
  };
}

interface UnifiedErrorRecord {
  id: string;
  source: 'journal' | 'operations' | 'llama';
  timestamp: string;
  severity: 'error' | 'warn' | 'cancelled';
  title: string;
  message: string;
  details: string;
}

const CATEGORY_LABELS: Record<AgentJournalCategory, string> = {
  agent: 'Агент',
  model: 'Модели',
  tool: 'Инструменты',
  project: 'Проекты и файлы',
  terminal: 'Терминал',
  git: 'Git',
  subagent: 'Субагенты',
  api: 'API и сервер',
  system: 'Система',
};

const STATUS_LABELS: Record<AgentJournalStatus, string> = {
  running: 'В процессе',
  completed: 'Завершено',
  failed: 'Ошибка',
  cancelled: 'Отменено',
  interrupted: 'Прервано',
  info: 'Событие',
};

const CATEGORIES: AgentJournalCategory[] = [
  'agent',
  'model',
  'tool',
  'project',
  'terminal',
  'git',
  'subagent',
  'api',
  'system',
];

const PROJECT_TOOL_IDS = [
  'read_file',
  'search_code',
  'list_files',
  'write_file',
  'run_command',
  'git',
  'web_search',
  'web_read',
] as const;

const POLICY_META: Record<PermissionPolicy, { label: string; badgeClass: string }> = {
  allow: {
    label: 'Авто',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  ask: {
    label: 'Запрос',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  deny: {
    label: 'Запрет',
    badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  },
};

const VIEW_TABS: Array<{ id: OperationsLogViewId; label: string }> = [
  { id: 'all', label: 'Все события' },
  { id: 'errors', label: 'Ошибки' },
  { id: 'warnings', label: 'Предупреждения' },
  { id: 'execution', label: 'Выполнение' },
  { id: 'trace', label: 'Трассировка' },
  { id: 'permissions', label: 'Разрешения' },
  { id: 'analytics', label: 'Аналитика' },
];

function formatTimestamp(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
}

function formatDuration(value?: number | null): string | null {
  if (typeof value !== 'number') return null;
  return value < 1000 ? `${value} мс` : `${(value / 1000).toFixed(2)} с`;
}

export const OperationsLogPage: FC<{ initialView?: OperationsLogViewId }> = ({ initialView }) => {
  const {
    uiStyle,
    permissions,
    projects,
    activeProjectId,
    setActiveTab,
    setSettingsSection,
    setGeneralAgentTab,
    setAgentTeamSection,
    setAgentTeamFocus,
    setProjectsSection,
    setActiveNavSubItemId,
    occPresentation,
  } = useOneCoreStore();
  const tokens = getPageUiTokens(uiStyle);

  const [view, setView] = useState<OperationsLogViewId>(initialView ?? 'all');
  const [events, setEvents] = useState<AgentJournalEvent[]>([]);
  const [operations, setOperations] = useState<OperationRecord[]>([]);
  const [llamaRequests, setLlamaRequests] = useState<LlamaRequestRecord[]>([]);
  const [analytics, setAnalytics] = useState<PerformanceAnalytics | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const [sourceFilter, setSourceFilter] = useState<'all' | 'journal' | 'operations' | 'llama'>('all');
  const [originFilter, setOriginFilter] = useState<'all' | 'server' | 'client'>('all');
  const [category, setCategory] = useState<AgentJournalCategory | 'all'>('all');
  const [status, setStatus] = useState<AgentJournalStatus | 'all'>('all');
  const [query, setQuery] = useState('');
  const [expandedIds, setExpandedIds] = useState<string[]>([]);
  const [collapsedProjectKeys, setCollapsedProjectKeys] = useState<string[]>([]);
  const [traceTaskExpandOverrides, setTraceTaskExpandOverrides] = useState<Record<string, boolean>>({});
  const [expandedTraceStepKeys, setExpandedTraceStepKeys] = useState<string[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyErrorId, setCopyErrorId] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshingSources, setRefreshingSources] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState(activeProjectId || projects[0]?.id || '');
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialView) {
      setView(initialView);
    }
  }, [initialView]);

  const loadAnalytics = useCallback(async () => {
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    try {
      const response = await apiFetch('/api/system/analytics');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { ok?: boolean } & PerformanceAnalytics;
      if (!data.ok) throw new Error('Сервер не вернул данные аналитики.');
      setAnalytics(data);
    } catch (cause) {
      setAnalyticsError(cause instanceof Error ? cause.message : 'Не удалось загрузить аналитику.');
    } finally {
      setAnalyticsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'analytics') void loadAnalytics();
  }, [view, loadAnalytics]);

  const loadAuxiliarySources = useCallback(async () => {
    setRefreshingSources(true);
    setSourcesError(null);
    try {
      const [journalRes, opsRes, reqRes] = await Promise.all([
        apiFetch('/api/agent-journal'),
        apiFetch('/api/operations'),
        apiFetch('/api/models/llama-cpp/requests?limit=200'),
      ]);

      if (journalRes.ok) {
        const jData = (await journalRes.json()) as { ok?: boolean; events?: AgentJournalEvent[] };
        if (jData.ok && Array.isArray(jData.events)) {
          setEvents((current) => {
            const merged = new Map<string, AgentJournalEvent>();
            jData.events!.forEach((event) => merged.set(event.id, event));
            current.forEach((event) => merged.set(event.id, event));
            return [...merged.values()].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
          });
        }
      }

      if (opsRes.ok) {
        const oData = (await opsRes.json()) as { ok?: boolean; operations?: OperationRecord[] };
        if (oData.ok && Array.isArray(oData.operations)) {
          setOperations(oData.operations);
        }
      }

      if (reqRes.ok) {
        const rData = (await reqRes.json()) as { ok?: boolean; history?: LlamaRequestRecord[] };
        if (rData.ok && Array.isArray(rData.history)) {
          setLlamaRequests(rData.history);
        }
      }
    } catch (cause) {
      setSourcesError(cause instanceof Error ? cause.message : 'Не удалось обновить источники журнала.');
    } finally {
      setRefreshingSources(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const mergeEvent = (event: AgentJournalEvent) => {
      setEvents((current) => {
        const next = current.filter((item) => item.id !== event.id);
        next.unshift(event);
        return next.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      });
    };

    void Promise.all([
      apiFetch('/api/agent-journal'),
      apiFetch('/api/operations'),
      apiFetch('/api/models/llama-cpp/requests?limit=200'),
    ])
      .then(async ([journalRes, opsRes, reqRes]) => {
        if (!active) return;

        if (journalRes.ok) {
          const data = (await journalRes.json()) as { ok?: boolean; events?: AgentJournalEvent[] };
          if (active && data.ok && Array.isArray(data.events)) {
            setEvents((current) => {
              const merged = new Map<string, AgentJournalEvent>();
              data.events!.forEach((event) => merged.set(event.id, event));
              current.forEach((event) => merged.set(event.id, event));
              return [...merged.values()].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
            });
          }
        } else {
          throw new Error(`HTTP ${journalRes.status}`);
        }

        if (opsRes.ok) {
          const oData = (await opsRes.json()) as { ok?: boolean; operations?: OperationRecord[] };
          if (active && oData.ok && Array.isArray(oData.operations)) {
            setOperations(oData.operations);
          }
        }

        if (reqRes.ok) {
          const rData = (await reqRes.json()) as { ok?: boolean; history?: LlamaRequestRecord[] };
          if (active && rData.ok && Array.isArray(rData.history)) {
            setLlamaRequests(rData.history);
          }
        }
      })
      .catch((cause) => {
        if (active) {
          setConnected(false);
          setSourcesError(cause instanceof Error ? cause.message : 'Не удалось загрузить журнал.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const disconnectStream = connectAgentJournalStream({
      onEvent: (event) => {
        if (active) mergeEvent(event);
      },
      onConnectionChange: (isConnected) => {
        if (active) setConnected(isConnected);
      },
      onReconnectSync: () => loadAuxiliarySources(),
    });

    return () => {
      active = false;
      disconnectStream();
    };
  }, [loadAuxiliarySources]);

  useEffect(() => {
    if (!paused && listRef.current && view !== 'errors' && view !== 'permissions') {
      listRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [events, paused, view]);

  const visibleEvents = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return events.filter((event) => {
      if (
        view === 'warnings' &&
        event.level !== 'warning' &&
        event.level !== 'error' &&
        event.status !== 'failed' &&
        event.status !== 'cancelled'
      ) {
        return false;
      }
      if (
        view === 'execution' &&
        !['agent', 'subagent', 'model', 'tool', 'terminal'].includes(event.category)
      ) {
        return false;
      }
      if (view === 'trace' && !event.trace) {
        return false;
      }
      if (category !== 'all' && event.category !== category) return false;
      if (status !== 'all' && event.status !== status) return false;
      if (originFilter !== 'all') {
        const resolvedOrigin: 'server' | 'client' =
          event.origin === 'client' ||
          (event.origin !== 'server' &&
            (event.id.startsWith('client-') ||
              event.source === 'agent-client' ||
              event.source === 'subagent-runner'))
            ? 'client'
            : 'server';
        if (resolvedOrigin !== originFilter) return false;
      }
      if (!normalizedQuery) return true;
      return [
        event.title,
        event.summary,
        event.source,
        event.projectId || '',
        JSON.stringify(event.details || {}),
        JSON.stringify(event.trace || {}),
      ]
        .join(' ')
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [events, view, category, status, originFilter, query]);

  const unifiedErrorRecords = useMemo(() => {
    const next: UnifiedErrorRecord[] = [];

    for (const ev of events) {
      if (ev.status === 'failed' || ev.status === 'cancelled' || ev.level === 'error' || ev.level === 'warning') {
        next.push({
          id: `journal:${ev.id}`,
          source: 'journal',
          timestamp: ev.timestamp,
          severity: ev.status === 'cancelled' ? 'cancelled' : ev.level === 'warning' ? 'warn' : 'error',
          title: ev.title,
          message: ev.summary,
          details: `${ev.source} · ${ev.category} · op=${ev.operationId}`,
        });
      }
    }

    for (const op of operations) {
      if (op.status === 'failed' || op.status === 'cancelled' || op.status === 'interrupted' || op.error) {
        next.push({
          id: `op:${op.id}`,
          source: 'operations',
          timestamp: op.finishedAt || op.startedAt,
          severity: op.status === 'cancelled' ? 'cancelled' : 'error',
          title: `${op.kind}: ${op.label}`,
          message: op.error || op.interruptionReason || `Операция завершилась со статусом ${op.status}`,
          details: `op=${op.id}`,
        });
      }
    }

    for (const req of llamaRequests) {
      if (req.status === 'error' || req.status === 'cancelled' || req.error) {
        next.push({
          id: `llama:${req.id}`,
          source: 'llama',
          timestamp: req.finishedAt || req.startedAt,
          severity: req.status === 'cancelled' ? 'cancelled' : 'error',
          title: `LLM запрос · ${req.providerId} / ${req.usedModel}`,
          message: req.error || `Запрос завершился со статусом ${req.status}`,
          details: `duration=${req.durationMs} мс`,
        });
      }
    }

    next.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    return next;
  }, [events, operations, llamaRequests]);

  const visibleErrorRecords = useMemo(() => {
    const q = query.trim().toLowerCase();
    return unifiedErrorRecords.filter((rec) => {
      if (sourceFilter !== 'all' && rec.source !== sourceFilter) return false;
      if (!q) return true;
      return `${rec.title} ${rec.message} ${rec.details}`.toLowerCase().includes(q);
    });
  }, [unifiedErrorRecords, sourceFilter, query]);

  const permissionAuditEvents = useMemo(
    () =>
      events
        .filter(
          (event) =>
            event.category === 'tool' ||
            event.category === 'terminal' ||
            /approval|permission|подтверж|запрещ|блокир/i.test(`${event.title} ${event.summary}`),
        )
        .slice(0, 30),
    [events],
  );

  const selectedProject =
    projects.find((p) => p.id === (selectedProjectId || activeProjectId)) ?? projects[0] ?? null;
  const projectTools = selectedProject?.allowedTools ?? [];
  const allowCount = permissions.filter((rule) => rule.policy === 'allow').length;
  const askCount = permissions.filter((rule) => rule.policy === 'ask').length;
  const denyCount = permissions.filter((rule) => rule.policy === 'deny').length;

  const operationTrees = useMemo(() => buildCorrelatedOperationTrees(events), [events]);
  const trulyRunningEventIds = useMemo(
    () => new Set(getTrulyRunningEvents(events).map((event) => event.id)),
    [events],
  );
  const runningCount = trulyRunningEventIds.size;
  const failedCount = events.filter((event) => event.status === 'failed').length;
  const hasRunningOperations =
    runningCount > 0 || operationTrees.some((tree) => tree.status === 'running');

  useEffect(() => {
    if (!hasRunningOperations) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [hasRunningOperations]);

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of projects) {
      map.set(project.id, project.name);
    }
    return map;
  }, [projects]);

  const projectTraceBuckets = useMemo<ProjectTraceBucket[]>(() => {
    if (view !== 'trace') return [];
    const matchingIds = new Set(visibleEvents.map((event) => event.id));
    return buildProjectTraceBuckets(operationTrees, {
      matchingEventIds: matchingIds,
      requireTraceMetadata: true,
    });
  }, [view, operationTrees, visibleEvents]);

  const formatNodeDurationLabel = (node: OperationTreeNode): string => {
    if (node.status === 'running') {
      const elapsed = formatElapsedDuration(
        computeElapsedDurationMs(node.startedAt, null, node.durationMs, nowMs),
      );
      return elapsed ? `прошло ${elapsed}` : 'выполняется';
    }
    return formatTraceDuration(node.durationMs);
  };

  const renderCorrelatedTree = (node: OperationTreeNode, depth = 0): React.ReactNode => (
    <div key={node.operationId} className={depth > 0 ? 'mt-2 ml-4 border-l border-zinc-200 pl-3 dark:border-zinc-700' : 'mt-2'}>
      <div className="text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
        {node.title} · <span className="font-mono text-[10px] text-zinc-500">{node.operationId}</span> ·{' '}
        <span className={cn('text-[10px] tabular-nums', node.status === 'running' ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-zinc-500')}>
          {formatNodeDurationLabel(node)}
        </span>
      </div>
      <div className="mt-1 space-y-1">
        {node.stages.map((stage) => {
          const stageRunning = stage.status === 'running' && trulyRunningEventIds.has(stage.event.id);
          const stageDurationText = stageRunning
            ? `прошло ${formatElapsedDuration(computeElapsedDurationMs(stage.startedAt, null, stage.durationMs, nowMs)) ?? '0.0 с'}`
            : formatTraceDuration(stage.durationMs);
          return (
            <div
              key={stage.key}
              className="flex flex-wrap items-center justify-between gap-2 rounded bg-zinc-50 px-2 py-1 text-[10px] dark:bg-zinc-900/60"
            >
              <span className="text-zinc-700 dark:text-zinc-300">
                {stage.stageLabel} ({STATUS_LABELS[stage.status]})
                {stage.event.trace?.toolName ? ` · ${stage.event.trace.toolName}` : ''}
                {stage.event.trace?.modelId ? ` · ${stage.event.trace.modelId}` : ''}
              </span>
              <span className={cn('font-mono tabular-nums', stageRunning ? 'text-blue-600 dark:text-blue-400 font-medium' : 'text-zinc-500')}>
                {stageDurationText}
              </span>
            </div>
          );
        })}
      </div>
      {node.children.map((child) => renderCorrelatedTree(child, depth + 1))}
    </div>
  );

  const toggleExpanded = (id: string) => {
    setExpandedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const toggleProjectCollapsed = (projectKey: string) => {
    setCollapsedProjectKeys((current) =>
      current.includes(projectKey) ? current.filter((item) => item !== projectKey) : [...current, projectKey],
    );
  };

  const toggleTraceTaskExpanded = (taskId: string, currentlyExpanded: boolean) => {
    setTraceTaskExpandOverrides((current) => ({
      ...current,
      [taskId]: !currentlyExpanded,
    }));
  };

  const toggleTraceStepExpanded = (stepKey: string) => {
    setExpandedTraceStepKeys((current) =>
      current.includes(stepKey) ? current.filter((item) => item !== stepKey) : [...current, stepKey],
    );
  };

  const copyEvent = async (event: AgentJournalEvent) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(event, null, 2));
      setCopiedId(event.id);
      setCopyErrorId(null);
    } catch {
      setCopiedId(null);
      setCopyErrorId(event.id);
    }
  };

  const copyTechnicalJournal = async () => {
    try {
      const response = await apiFetch('/api/agent-journal?full=1');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as { ok?: boolean; events?: AgentJournalEvent[] };
      if (!data.ok || !Array.isArray(data.events)) {
        throw new Error('Сервер не вернул технический журнал.');
      }
      await navigator.clipboard.writeText(
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            eventCount: data.events.length,
            events: data.events,
          },
          null,
          2,
        ),
      );
      setCopiedId('technical-journal');
      setCopyErrorId(null);
    } catch {
      setCopiedId(null);
      setCopyErrorId('technical-journal');
    }
  };

  const openGeneralAgentPermissions = () => {
    setActiveTab('models');
    setSettingsSection('roles-pipeline');
    setGeneralAgentTab('permissions');
    setAgentTeamSection('permissions');
    setAgentTeamFocus('permissions');
    setActiveNavSubItemId('sub-permissions');
  };

  const openGeneralAgentTools = () => {
    setActiveTab('models');
    setSettingsSection('roles-pipeline');
    setGeneralAgentTab('tools');
    setAgentTeamSection('tools');
    setAgentTeamFocus('tools');
    setActiveNavSubItemId('sub-agent-tools');
  };

  const openProjectAllowedTools = () => {
    setActiveTab('projects');
    setProjectsSection('allowed-tools');
    setActiveNavSubItemId('sub-projects-tools');
  };

  return (
    <PageLayout>
      <PageHeader showSave={false}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
            <Activity className="h-5 w-5 text-blue-500" />
            <h1 className="text-xl font-semibold">Журнал операций</h1>
          </div>
          <button
            type="button"
            onClick={() => void copyTechnicalJournal()}
            aria-label="Скопировать технический журнал"
            title={
              copyErrorId === 'technical-journal'
                ? 'Не удалось скопировать технический журнал'
                : copiedId === 'technical-journal'
                  ? 'Технический журнал скопирован'
                  : 'Скопировать полный технический журнал'
            }
            className={cn(
              'h-9 px-3 inline-flex items-center gap-1.5 border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800',
              tokens.inputRadius,
            )}
          >
            {copiedId === 'technical-journal' ? (
              <Check className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            Копировать техжурнал
          </button>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Представления журнала операций"
            items={VIEW_TABS}
            selectedId={view}
            onSelect={(id) => setView(id as OperationsLogViewId)}
            rightSlot={
              <div className="flex items-center gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className={cn('h-1.5 w-1.5 rounded-full', connected ? 'bg-emerald-500' : 'bg-zinc-400')} />
                  {connected ? 'Поток подключён' : 'Нет соединения'}
                </span>
                <span className="font-mono tabular-nums whitespace-nowrap">{events.length}</span>
              </div>
            }
          />

          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto pb-4 space-y-4">
            {view === 'errors' && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Поиск по тексту ошибки или операции…"
                      className={cn(
                        'w-full h-9 pl-8 pr-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                        tokens.inputRadius,
                      )}
                    />
                  </div>
                  <select
                    value={sourceFilter}
                    onChange={(e) => setSourceFilter(e.target.value as typeof sourceFilter)}
                    aria-label="Источник ошибок"
                    className={cn(
                      'h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все источники ({unifiedErrorRecords.length})</option>
                    <option value="journal">Журнал агента</option>
                    <option value="operations">Реестр операций</option>
                    <option value="llama">Запросы моделей</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void loadAuxiliarySources()}
                    disabled={refreshingSources}
                    className={cn(
                      'h-9 px-3 inline-flex items-center gap-1.5 border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                      tokens.inputRadius,
                    )}
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', refreshingSources && 'animate-spin')} />
                    Обновить
                  </button>
                </div>

                {sourcesError && (
                  <p role="alert" className="text-xs text-rose-500">
                    {sourcesError}
                  </p>
                )}

                {loading ? (
                  <div className="py-12 text-center text-xs text-zinc-500">Загрузка ошибок…</div>
                ) : visibleErrorRecords.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-zinc-300 py-12 text-center text-xs text-zinc-500 dark:border-zinc-700">
                    <AlertTriangle className="mx-auto mb-2 h-5 w-5 text-zinc-400" />
                    Ошибок и отказов не зарегистрировано.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {visibleErrorRecords.map((rec) => (
                      <article
                        key={rec.id}
                        className={cn(
                          'p-4 border space-y-1.5',
                          tokens.cardRadius,
                          rec.severity === 'error'
                            ? 'border-rose-300 bg-rose-50/40 dark:border-rose-900/70 dark:bg-rose-950/20'
                            : rec.severity === 'warn'
                              ? 'border-amber-300 bg-amber-50/40 dark:border-amber-900/70 dark:bg-amber-950/20'
                              : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950',
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-zinc-900 dark:text-zinc-100">{rec.title}</span>
                          <span className="font-mono text-[10px] text-zinc-500">
                            {rec.source} · {formatTimestamp(rec.timestamp)}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-700 dark:text-zinc-300 break-words">{rec.message}</p>
                        <div className="font-mono text-[10px] text-zinc-400 break-all">{rec.details}</div>
                      </article>
                    ))}
                  </div>
                )}
              </>
            )}

            {view === 'permissions' && (
              <>
                <section className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                        Источники настройки политик и аудит разрешений
                      </h2>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        Редактирование политик выполняется в профильных разделах без дублирования форм: здесь доступен
                        сводный контур активных правил и журнал проверок выполнения.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadAuxiliarySources()}
                      disabled={refreshingSources}
                      className={cn(
                        'h-8 px-3 inline-flex items-center gap-1.5 border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                        tokens.inputRadius,
                      )}
                    >
                      <RefreshCw className={cn('h-3.5 w-3.5', refreshingSources && 'animate-spin')} />
                      Обновить аудит
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <button
                      type="button"
                      onClick={openGeneralAgentPermissions}
                      className="text-left rounded-xl border border-zinc-200/90 bg-zinc-50/80 p-4 transition-colors hover:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-blue-500/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          <Shield className="h-3.5 w-3.5 text-blue-500" />
                          General Agent → Разрешения
                        </span>
                        <ArrowUpRight className="h-3.5 w-3.5 text-zinc-400" />
                      </div>
                      <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                        Редактирование глобальных правил (Авто / Запрос / Запрет) для Agent Core.
                      </p>
                      <div className="mt-2 font-mono text-[10px] text-zinc-500">
                        {allowCount} авто · {askCount} запрос · {denyCount} запрет
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={openProjectAllowedTools}
                      className="text-left rounded-xl border border-zinc-200/90 bg-zinc-50/80 p-4 transition-colors hover:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-blue-500/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          <FolderCog className="h-3.5 w-3.5 text-blue-500" />
                          Проекты → Разрешённые инструменты
                        </span>
                        <ArrowUpRight className="h-3.5 w-3.5 text-zinc-400" />
                      </div>
                      <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                        Настройка Runtime Guard (<code className="font-mono">allowedTools</code>) для конкретного проекта.
                      </p>
                      <div className="mt-2 font-mono text-[10px] text-zinc-500">
                        {selectedProject ? `${selectedProject.name}: ${projectTools.length} активн.` : 'Проект не выбран'}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={openGeneralAgentTools}
                      className="text-left rounded-xl border border-zinc-200/90 bg-zinc-50/80 p-4 transition-colors hover:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-blue-500/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          <Wrench className="h-3.5 w-3.5 text-blue-500" />
                          General Agent → Инструменты агента
                        </span>
                        <ArrowUpRight className="h-3.5 w-3.5 text-zinc-400" />
                      </div>
                      <p className="mt-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                        Реестр инструментов, доступ субагентов, метки <code className="font-mono">(SYS)</code> и схемы взаимодействия.
                      </p>
                      <div className="mt-2 font-mono text-[10px] text-zinc-500">
                        ROLE_CONTRACTS + привязки документов
                      </div>
                    </button>
                  </div>
                </section>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <section
                    className={cn(
                      'lg:col-span-6 p-5 border space-y-4',
                      tokens.cardRadius,
                      tokens.cardBg,
                      tokens.cardBorder,
                    )}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          Сводка действующего контура безопасности
                        </h2>
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                          Режим только для чтения. Изменения выполняются в профильных разделах выше.
                        </p>
                      </div>
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{permissions.length} правил</span>
                    </div>

                    <div className="space-y-2">
                      {permissions.map((rule) => {
                        const policy = POLICY_META[rule.policy];
                        return (
                          <div
                            key={rule.id}
                            className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/40"
                          >
                            <div className="min-w-0">
                              <div className="font-mono text-[10px] text-zinc-500">{rule.category}</div>
                              <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                                {rule.title}
                              </div>
                            </div>
                            <span
                              className={cn(
                                'shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-medium whitespace-nowrap',
                                policy.badgeClass,
                              )}
                            >
                              {policy.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="border-t border-zinc-200/80 pt-3 space-y-2.5 dark:border-zinc-800">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                          Активный белый список проекта
                        </h3>
                        {projects.length > 0 && (
                          <select
                            value={selectedProject?.id ?? ''}
                            onChange={(e) => setSelectedProjectId(e.target.value)}
                            aria-label="Выбор проекта для просмотра разрешённых инструментов"
                            className={cn(
                              'h-8 px-2 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs',
                              tokens.inputRadius,
                            )}
                          >
                            {projects.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {!selectedProject ? (
                        <p className="text-xs text-zinc-500">Нет активных проектов.</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {PROJECT_TOOL_IDS.map((toolId) => {
                            const active = projectTools.includes(toolId);
                            return (
                              <span
                                key={toolId}
                                className={cn(
                                  'rounded-md border px-2 py-1 font-mono text-[11px] whitespace-nowrap',
                                  active
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                    : 'border-zinc-200 text-zinc-400 dark:border-zinc-800 dark:text-zinc-600',
                                )}
                              >
                                {toolId}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </section>

                  <section
                    className={cn(
                      'lg:col-span-6 p-5 border space-y-3',
                      tokens.cardRadius,
                      tokens.cardBg,
                      tokens.cardBorder,
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                          События проверок, подтверждений и терминала
                        </h2>
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                          Последние события из журнала операций (<code className="font-mono">/api/agent-journal</code>),
                          связанные с инструментами и политиками доступа.
                        </p>
                      </div>
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                        {permissionAuditEvents.length}
                      </span>
                    </div>

                    {permissionAuditEvents.length === 0 ? (
                      <p className="text-xs text-zinc-500">Записей проверок пока нет.</p>
                    ) : (
                      <div className="space-y-2 max-h-[30rem] overflow-y-auto pr-1">
                        {permissionAuditEvents.map((ev) => (
                          <div
                            key={ev.id}
                            className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-2.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/60"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">{ev.title}</span>
                              <span className="font-mono text-[10px] text-zinc-400 shrink-0">{ev.status}</span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-zinc-600 dark:text-zinc-400 break-words">
                              {ev.summary}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              </>
            )}

            {view === 'analytics' && (
              <div className="min-w-0 space-y-3 pb-4">
                {analytics && (
                  <section className={cn('w-full border p-3.5', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200 shrink-0">Оборудование</h3>
                      {analytics.hardware ? (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-600 dark:text-zinc-300">
                          <span>
                            <span className="text-zinc-400">CPU:</span> {analytics.hardware.cpu.model} · {analytics.hardware.cpu.cores} ядер
                          </span>
                          <span>
                            <span className="text-zinc-400">RAM:</span> {analytics.hardware.ram.totalGb} ГБ всего · {analytics.hardware.ram.freeGb} ГБ свободно
                          </span>
                          <span>
                            <span className="text-zinc-400">VRAM:</span> {analytics.hardware.totalVramGb} ГБ всего · {analytics.hardware.freeVramGb} ГБ свободно · backend: {analytics.hardware.recommendedBackend}
                          </span>
                          {analytics.hardware.gpus.map((gpu, index) => (
                            <span key={`${gpu.name}:${index}`}>
                              <span className="text-zinc-400">GPU:</span> {gpu.name} · {gpu.vendor} · VRAM {gpu.vramTotalGb} ГБ
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-zinc-500">Данные оборудования недоступны.</span>
                      )}
                    </div>
                  </section>
                )}

                <section className={cn('w-full border p-3.5 space-y-2.5', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Сравнительная аналитика</h2>
                      <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                        Производительность, надёжность и объективные результаты проверок по фактически записанным событиям.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadAnalytics()}
                      disabled={analyticsLoading}
                      className={cn('h-7 px-2.5 shrink-0 inline-flex items-center gap-1.5 border border-zinc-200 dark:border-zinc-800 text-[11px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50', tokens.inputRadius)}
                    >
                      <RefreshCw className={cn('w-3 h-3', analyticsLoading && 'animate-spin')} />
                      Обновить
                    </button>
                  </div>

                  {analyticsError && (
                    <div className="text-xs text-rose-600 dark:text-rose-400">{analyticsError}</div>
                  )}
                  {analyticsLoading && !analytics && (
                    <div className="py-6 text-center text-xs text-zinc-500">Загрузка аналитики...</div>
                  )}
                  {analytics && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                      {[
                        ['Запросы моделей', analytics.coverage.modelRequests],
                        ['Задачи агентов', analytics.coverage.agentTasks],
                        ['Задачи проектов', analytics.coverage.projectTaskExecutions],
                        ['Объективные проверки', analytics.coverage.objectiveVerifications],
                        ['Gateway (посл. 500)', analytics.gateway.requests],
                      ].map(([label, value]) => (
                        <div
                          key={String(label)}
                          className={cn('min-w-0 border px-2.5 py-2', tokens.cardRadius, tokens.cardBorder)}
                        >
                          <div className="text-[10px] leading-tight text-zinc-500 dark:text-zinc-400 truncate" title={String(label)}>
                            {label}
                          </div>
                          <div className="mt-0.5 text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                            {value}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {analytics && (
                  <>
                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Установленные локальные модели</h3>
                      {analytics.localModels.length > 0 ? (
                        <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800">
                          <table className="w-full text-left text-[11px]">
                            <thead className="bg-zinc-50 dark:bg-zinc-900/70 text-zinc-500">
                              <tr><th className="p-2">Модель</th><th className="p-2">Квантование</th><th className="p-2">Размер</th><th className="p-2">SHA-256</th></tr>
                            </thead>
                            <tbody>
                              {analytics.localModels.map((model) => (
                                <tr key={model.id} className="border-t border-zinc-100 dark:border-zinc-800">
                                  <td className="p-2"><div className="font-medium text-zinc-800 dark:text-zinc-200">{model.name}</div><div className="text-[10px] text-zinc-500">{model.status}</div></td>
                                  <td className="p-2">{model.quant || 'Нет данных'}</td>
                                  <td className="p-2 tabular-nums whitespace-nowrap">{model.sizeGb} ГБ</td>
                                  <td className="p-2 whitespace-nowrap">{model.sha256Verified ? 'Проверен' : 'Не подтверждён'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : <div className="text-xs text-zinc-500">Локальные модели не зарегистрированы.</div>}
                      <div className="text-[10px] text-zinc-500">Размер берётся из файла. Квантование может определяться по имени модели и не считается подтверждённым GGUF metadata. Архитектура и число параметров не выводятся без проверенных метаданных.</div>
                    </section>

                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Производительность моделей</h3>
                      <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-zinc-50 dark:bg-zinc-900/70 text-zinc-500">
                            <tr><th className="p-2">Модель</th><th className="p-2">Запросы</th><th className="p-2">Среднее время</th><th className="p-2">TTFT</th><th className="p-2">Токенов/с</th><th className="p-2">Prompt tokens</th><th className="p-2">Completion tokens</th></tr>
                          </thead>
                          <tbody>
                            {[...analytics.models].filter((item) => item.averageLatencyMs !== null).sort((a, b) => (a.averageLatencyMs ?? Infinity) - (b.averageLatencyMs ?? Infinity)).map((item) => (
                              <tr key={`${item.providerId}:${item.modelId}`} className="border-t border-zinc-100 dark:border-zinc-800">
                                <td className="p-2"><div className="font-medium text-zinc-800 dark:text-zinc-200">{item.modelId}</div><div className="text-[10px] text-zinc-500">{item.providerId}</div></td>
                                <td className="p-2 tabular-nums">{item.requests}</td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{formatDuration(item.averageLatencyMs) ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.latencySamples})</span></td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{formatDuration(item.averageTtftMs) ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.ttftSamples})</span></td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.averageTokensPerSecond ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.throughputSamples})</span></td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.promptTokens ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.promptTokenSamples})</span></td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.completionTokens ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.completionTokenSamples})</span></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {analytics.models.every((item) => item.averageLatencyMs === null) && <div className="p-3 text-xs text-zinc-500">Нет измерений производительности.</div>}
                      </div>
                    </section>

                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Надёжность моделей</h3>
                      <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-zinc-50 dark:bg-zinc-900/70 text-zinc-500">
                            <tr><th className="p-2">Модель</th><th className="p-2">Успешно</th><th className="p-2">Ошибки</th><th className="p-2">Отмены</th><th className="p-2">Успех</th></tr>
                          </thead>
                          <tbody>
                            {[...analytics.models].sort((a, b) => (b.successRate ?? -1) - (a.successRate ?? -1)).map((item) => (
                              <tr key={`${item.providerId}:${item.modelId}`} className="border-t border-zinc-100 dark:border-zinc-800">
                                <td className="p-2"><div className="font-medium text-zinc-800 dark:text-zinc-200">{item.modelId}</div><div className="text-[10px] text-zinc-500">{item.providerId}</div></td>
                                <td className="p-2 tabular-nums">{item.completed}</td><td className="p-2 tabular-nums">{item.failed}</td><td className="p-2 tabular-nums">{item.cancelled}</td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.successRate === null ? 'Нет данных' : `${item.successRate}%`}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {analytics.models.length === 0 && <div className="p-3 text-xs text-zinc-500">Нет измерений надёжности.</div>}
                      </div>
                    </section>

                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Качество по проверкам</h3>
                      <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-zinc-50 dark:bg-zinc-900/70 text-zinc-500">
                            <tr><th className="p-2">Модель</th><th className="p-2">Оценка</th><th className="p-2">Проверок</th></tr>
                          </thead>
                          <tbody>
                            {[...analytics.models].sort((a, b) => (b.qualityScore ?? -1) - (a.qualityScore ?? -1)).map((item) => (
                              <tr key={`${item.providerId}:${item.modelId}`} className="border-t border-zinc-100 dark:border-zinc-800">
                                <td className="p-2"><div className="font-medium text-zinc-800 dark:text-zinc-200">{item.modelId}</div><div className="text-[10px] text-zinc-500">{item.providerId}</div></td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.qualityScore === null ? 'Нет данных' : `${item.qualityScore}/100`}</td>
                                <td className="p-2 tabular-nums">{item.qualityChecks}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="p-2 text-[10px] text-zinc-500">Оценка рассчитывается только по записанным результатам объективной валидации. Если проверок нет, оценка не формируется.</div>
                      </div>
                    </section>

                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Производительность задач агентов</h3>
                      <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-zinc-50 dark:bg-zinc-900/70 text-zinc-500">
                            <tr><th className="p-2">Агент / роль</th><th className="p-2">Задач</th><th className="p-2">Завершено</th><th className="p-2">Ошибки</th><th className="p-2">Успех</th><th className="p-2">Среднее время</th></tr>
                          </thead>
                          <tbody>
                            {[...analytics.tasks].sort((a, b) => (a.averageDurationMs ?? Infinity) - (b.averageDurationMs ?? Infinity)).map((item) => (
                              <tr key={item.agentId} className="border-t border-zinc-100 dark:border-zinc-800">
                                <td className="p-2 font-medium text-zinc-800 dark:text-zinc-200">{item.agentId}</td><td className="p-2 tabular-nums">{item.tasks}</td><td className="p-2 tabular-nums">{item.completed}</td><td className="p-2 tabular-nums">{item.failed}</td><td className="p-2 tabular-nums whitespace-nowrap">{item.successRate === null ? 'Нет данных' : `${item.successRate}%`}</td><td className="p-2 tabular-nums whitespace-nowrap">{formatDuration(item.averageDurationMs) ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.durationSamples})</span></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {analytics.tasks.length === 0 && <div className="p-3 text-xs text-zinc-500">Нет завершённых задач агентов.</div>}
                      </div>
                    </section>

                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Выполнение задач проектов</h3>
                      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                        {[
                          ['Попытки', analytics.projectTaskExecutions.attempts],
                          ['Завершено', analytics.projectTaskExecutions.completed],
                          ['Ошибки', analytics.projectTaskExecutions.failed],
                          ['Отменено', analytics.projectTaskExecutions.cancelled],
                          ['Ожидают подтверждения', analytics.projectTaskExecutions.awaitingApproval],
                          ['Успешность', analytics.projectTaskExecutions.completed + analytics.projectTaskExecutions.failed + analytics.projectTaskExecutions.cancelled > 0
                            ? `${Math.round(analytics.projectTaskExecutions.completed / (analytics.projectTaskExecutions.completed + analytics.projectTaskExecutions.failed + analytics.projectTaskExecutions.cancelled) * 100)}%`
                            : 'Нет данных'],
                          ['Среднее время', formatDuration(analytics.projectTaskExecutions.averageDurationMs) ?? 'Нет данных'],
                        ].map(([label, value]) => (
                          <div
                            key={String(label)}
                            className={cn('min-w-0 border px-2.5 py-2', tokens.cardRadius, tokens.cardBorder)}
                          >
                            <div className="text-[10px] leading-tight text-zinc-500 dark:text-zinc-400 truncate" title={String(label)}>{label}</div>
                            <div className="mt-0.5 text-sm font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{value}</div>
                          </div>
                        ))}
                      </div>
                      <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                        Длительность рассчитана по {analytics.projectTaskExecutions.durationSamples} завершённым попыткам.
                      </div>
                    </section>

                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">OpenAI-compatible Gateway</h3>
                      <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-zinc-50 dark:bg-zinc-900/70 text-zinc-500">
                            <tr><th className="p-2">Провайдер / модель</th><th className="p-2">Запросы</th><th className="p-2">Среднее время</th><th className="p-2">Успех</th><th className="p-2">Prompt tokens</th><th className="p-2">Completion tokens</th></tr>
                          </thead>
                          <tbody>
                            {[...analytics.gateway.models].sort((a, b) => (a.averageLatencyMs ?? Infinity) - (b.averageLatencyMs ?? Infinity)).map((item) => (
                              <tr key={`${item.providerId}:${item.modelId}`} className="border-t border-zinc-100 dark:border-zinc-800">
                                <td className="p-2"><div className="font-medium text-zinc-800 dark:text-zinc-200">{item.modelId}</div><div className="text-[10px] text-zinc-500">{item.providerId}</div><div className="text-[10px] text-zinc-500">{item.taskType}</div></td>
                                <td className="p-2 tabular-nums">{item.requests}</td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{formatDuration(item.averageLatencyMs) ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.latencySamples})</span></td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.successRate}%</td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.promptTokens ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.promptTokenSamples})</span></td>
                                <td className="p-2 tabular-nums whitespace-nowrap">{item.completionTokens ?? 'Нет данных'} <span className="text-[10px] text-zinc-500">({item.completionTokenSamples})</span></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {analytics.gateway.models.length === 0 && <div className="p-3 text-xs text-zinc-500">В Gateway audit пока нет запросов с определённой фактической моделью.</div>}
                      </div>
                    </section>

                    <section className={cn('w-full border p-3.5 space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                      <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Хранение истории</h3>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                        <div>Журнал: {analytics.retention.agentJournal.maxRecords === null ? 'без лимита' : analytics.retention.agentJournal.maxRecords} · файл</div>
                        <div>Операции: {analytics.retention.operations.maxRecords} · файл</div>
                        <div>Токены: {analytics.retention.tokenHistory.maxRecords} · файл</div>
                        <div>llama.cpp: {analytics.retention.llamaRequests.maxRecords} · файл</div>
                        <div>Decision Trace: {analytics.retention.decisionTrace.maxRecords} · файл</div>
                        <div>Gateway audit: {analytics.retention.gatewayAudit.maxRecords} · файл</div>
                        <div>Playbook runs: {analytics.retention.playbookRuns.maxRecords} · память</div>
                        <div>Общие счётчики: сбрасываются при перезапуске</div>
                      </div>
                      <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                        Снимок: {formatTimestamp(analytics.generatedAt)} · Аналитика использует журнал до {analytics.coverage.journalLimit} событий и последние 500 Gateway-записей.
                      </div>
                    </section>
                  </>
                )}
              </div>
            )}

            {(view === 'all' || view === 'warnings' || view === 'execution' || view === 'trace') && (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[180px] flex-1">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-400" />
                    <input
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="Поиск по журналу..."
                      className={cn(
                        'w-full h-8 pl-8 pr-2 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs text-zinc-800 dark:text-zinc-200',
                        tokens.inputRadius,
                      )}
                    />
                  </div>
                  <select
                    value={category}
                    onChange={(event) => setCategory(event.target.value as AgentJournalCategory | 'all')}
                    aria-label="Категория событий"
                    className={cn(
                      'h-8 px-2 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs text-zinc-700 dark:text-zinc-300',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все категории</option>
                    {CATEGORIES.map((item) => (
                      <option key={item} value={item}>
                        {CATEGORY_LABELS[item]}
                      </option>
                    ))}
                  </select>
                  <select
                    value={status}
                    onChange={(event) => setStatus(event.target.value as AgentJournalStatus | 'all')}
                    aria-label="Статус события"
                    className={cn(
                      'h-8 px-2 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs text-zinc-700 dark:text-zinc-300',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все статусы</option>
                    <option value="running">В процессе</option>
                    <option value="completed">Завершено</option>
                    <option value="failed">Ошибка</option>
                    <option value="cancelled">Отменено</option>
                    <option value="info">Событие</option>
                  </select>
                  <select
                    value={originFilter}
                    onChange={(event) => setOriginFilter(event.target.value as 'all' | 'server' | 'client')}
                    aria-label="Достоверность события"
                    className={cn(
                      'h-8 px-2 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs text-zinc-700 dark:text-zinc-300',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="all">Все источники</option>
                    <option value="server">Подтверждено сервером</option>
                    <option value="client">Клиентские события</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setPaused((value) => !value)}
                    aria-pressed={paused}
                    className={cn(
                      'h-8 px-2.5 inline-flex items-center gap-1.5 border text-xs transition-colors whitespace-nowrap',
                      tokens.inputRadius,
                      paused
                        ? tokens.activeHighlight
                        : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                    )}
                  >
                    {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    {paused ? 'Продолжить прокрутку' : 'Пауза прокрутки'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 text-[11px] text-zinc-500 dark:text-zinc-400">
                  <div className="flex items-center gap-4">
                    <span className="inline-flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-blue-500" /> {runningCount} в процессе
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 text-red-500" /> {failedCount} ошибок
                    </span>
                  </div>
                  <span>
                    {view === 'trace'
                      ? `Проектов: ${projectTraceBuckets.length} · Задач: ${projectTraceBuckets.reduce((sum, bucket) => sum + bucket.tasks.length, 0)} · Событий: ${visibleEvents.length}`
                      : `Показано: ${visibleEvents.length}`}
                  </span>
                </div>

                <details className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  <summary className="cursor-pointer select-none hover:text-zinc-800 dark:hover:text-zinc-200">
                    Правила регистрации событий
                  </summary>
                  <ul className="mt-2 ml-4 list-disc space-y-1">
                    <li>
                      Фиксируются только фактически начатые и завершённые операции; предложенные действия не считаются
                      выполненными.
                    </li>
                    <li>Начало и результат операции связываются единым ID, ошибки и отказы сохраняются.</li>
                    <li>Записываются статусы, категории, длительность и безопасные технические метаданные.</li>
                    <li>Секреты, ключи, пароли, приватное содержимое и внутренние рассуждения модели не записываются.</li>
                  </ul>
                </details>

                {loading ? (
                  <div className="py-12 text-center text-xs text-zinc-500">Загрузка журнала...</div>
                ) : visibleEvents.length === 0 || (view === 'trace' && projectTraceBuckets.length === 0) ? (
                  <div className="py-12 flex flex-col items-center gap-2 text-center text-zinc-500">
                    <CircleDot className="w-5 h-5 opacity-50" />
                    <span className="text-xs">
                      {view === 'trace'
                        ? 'Событий трассировки пока нет'
                        : events.length === 0
                          ? 'Событий пока нет'
                          : 'По заданным фильтрам ничего не найдено'}
                    </span>
                  </div>
                ) : view === 'trace' ? (
                  <div className="space-y-3 pb-4">
                    {projectTraceBuckets.map((bucket, bucketIndex) => {
                      const projectCollapsed = collapsedProjectKeys.includes(bucket.projectKey);
                      const projectLabel = bucket.projectId
                        ? (projectNameById.get(bucket.projectId) ?? bucket.projectId)
                        : 'Без привязки к проекту';
                      return (
                        <section
                          key={bucket.projectKey}
                          className={cn(
                            'border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950',
                            tokens.cardRadius,
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => toggleProjectCollapsed(bucket.projectKey)}
                            aria-expanded={!projectCollapsed}
                            className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-zinc-50/70 dark:hover:bg-zinc-900/50 transition-colors"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {projectCollapsed ? (
                                <ChevronRight className="w-4 h-4 shrink-0 text-zinc-400" />
                              ) : (
                                <ChevronDown className="w-4 h-4 shrink-0 text-zinc-400" />
                              )}
                              <FolderCog className="w-4 h-4 shrink-0 text-blue-500" />
                              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                                {projectLabel}
                              </span>
                              {bucket.projectId && projectLabel !== bucket.projectId && (
                                <span className="font-mono text-[10px] text-zinc-400 truncate">
                                  {bucket.projectId}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-3 shrink-0 text-[11px] text-zinc-500 dark:text-zinc-400">
                              <span>Задач: {bucket.tasks.length}</span>
                              {bucket.runningCount > 0 && (
                                <span className="text-blue-600 dark:text-blue-400 font-medium">
                                  {bucket.runningCount} в процессе
                                </span>
                              )}
                              {bucket.failedCount > 0 && (
                                <span className="text-red-500 font-medium">
                                  {bucket.failedCount} ошибок
                                </span>
                              )}
                            </div>
                          </button>

                          {!projectCollapsed && (
                            <div className="border-t border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200 dark:divide-zinc-800">
                              {bucket.tasks.map((task, taskIndex) => {
                                const defaultExpanded = task.isRunning || (bucketIndex === 0 && taskIndex === 0);
                                const taskExpanded =
                                  traceTaskExpandOverrides[task.taskId] !== undefined
                                    ? traceTaskExpandOverrides[task.taskId]
                                    : defaultExpanded;
                                const taskFailed = task.status === 'failed';
                                const taskCancelled = task.status === 'cancelled';
                                const taskElapsedMs = computeElapsedDurationMs(
                                  task.startedAt,
                                  task.finishedAt,
                                  task.durationMs,
                                  task.isRunning ? nowMs : undefined,
                                );
                                const taskElapsedLabel = formatElapsedDuration(taskElapsedMs);
                                const rootEvent = task.rootNode.events[0];

                                return (
                                  <div key={task.taskId} className="bg-white dark:bg-zinc-950">
                                    <div className="flex items-start gap-3 px-3.5 py-3">
                                      <div className="shrink-0 flex flex-col items-center gap-1 pt-0.5">
                                        <span
                                          className={cn(
                                            taskFailed
                                              ? 'text-red-500'
                                              : task.isRunning
                                                ? 'text-blue-500'
                                                : taskCancelled
                                                  ? 'text-zinc-500'
                                                  : 'text-emerald-500',
                                          )}
                                        >
                                          {taskFailed ? (
                                            <AlertCircle className="w-4 h-4" />
                                          ) : task.isRunning ? (
                                            <Radio className="w-4 h-4 animate-pulse" />
                                          ) : taskCancelled ? (
                                            <Square className="w-4 h-4" />
                                          ) : (
                                            <CheckCircle2 className="w-4 h-4" />
                                          )}
                                        </span>
                                        {rootEvent && (
                                          <button
                                            type="button"
                                            onClick={() => void copyEvent(rootEvent)}
                                            aria-label={copiedId === rootEvent.id ? 'Задача скопирована' : 'Скопировать задачу'}
                                            title={copiedId === rootEvent.id ? 'Скопировано' : 'Скопировать корневое событие задачи'}
                                            className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                                          >
                                            {copiedId === rootEvent.id ? (
                                              <Check className="w-3.5 h-3.5 text-emerald-500" />
                                            ) : (
                                              <Copy className="w-3.5 h-3.5" />
                                            )}
                                          </button>
                                        )}
                                      </div>

                                      <button
                                        type="button"
                                        onClick={() => toggleTraceTaskExpanded(task.taskId, taskExpanded)}
                                        aria-expanded={taskExpanded}
                                        className="min-w-0 flex-1 flex items-start gap-3 text-left"
                                      >
                                        <div className="min-w-0 flex-1 space-y-1">
                                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                            <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                                              {task.title}
                                            </span>
                                            <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                                              Инициатор: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{task.initiator}</strong>
                                            </span>
                                            <span
                                              className={cn(
                                                'text-[10px] font-medium tabular-nums',
                                                taskFailed
                                                  ? 'text-red-500'
                                                  : task.isRunning
                                                    ? 'text-blue-600 dark:text-blue-400'
                                                    : 'text-zinc-500',
                                              )}
                                            >
                                              {STATUS_LABELS[task.status]}
                                              {taskElapsedLabel
                                                ? task.isRunning
                                                  ? ` · прошло ${taskElapsedLabel}`
                                                  : ` · ${taskElapsedLabel}`
                                                : ''}
                                            </span>
                                            <span className="font-mono text-[10px] text-zinc-400">
                                              {task.steps.length} шагов
                                            </span>
                                          </div>
                                          {task.requestedSummary && (
                                            <div className="text-xs text-zinc-600 dark:text-zinc-300 break-words">
                                              {task.requestedSummary}
                                            </div>
                                          )}
                                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400">
                                            <span>{formatTimestamp(task.startedAt)}</span>
                                            <code className="font-mono">{task.taskId}</code>
                                          </div>
                                        </div>
                                        {taskExpanded ? (
                                          <ChevronDown className="w-4 h-4 mt-0.5 shrink-0 text-zinc-400" />
                                        ) : (
                                          <ChevronRight className="w-4 h-4 mt-0.5 shrink-0 text-zinc-400" />
                                        )}
                                      </button>
                                    </div>

                                    {taskExpanded && (
                                      <div className="px-3.5 pb-3.5 pl-10 space-y-2.5">
                                        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                                          <span>
                                            Всего:{' '}
                                            <strong className="tabular-nums">
                                              {task.isRunning && taskElapsedLabel
                                                ? `прошло ${taskElapsedLabel}`
                                                : formatTraceDuration(task.rootNode.metrics.totalDurationMs)}
                                            </strong>
                                          </span>
                                          <span>Контекст: <strong>{formatTraceDuration(task.rootNode.metrics.contextPrepMs)}</strong></span>
                                          <span>Модель: <strong>{formatTraceDuration(task.rootNode.metrics.modelTotalMs)}</strong></span>
                                          <span>Инструменты: <strong>{formatTraceDuration(task.rootNode.metrics.toolsTotalMs)}</strong></span>
                                          <span>Субагенты: <strong>{formatTraceDuration(task.rootNode.metrics.subagentTotalMs)}</strong></span>
                                          <span>Макс. пауза: <strong>{formatTraceDuration(task.rootNode.metrics.longestPauseMs)}</strong></span>
                                          <span>Раундов: <strong>{task.rootNode.metrics.modelRounds}</strong></span>
                                          <span>Вызовов: <strong>{task.rootNode.metrics.toolCalls}</strong></span>
                                          {task.rootNode.metrics.failedStage && (
                                            <span className="text-rose-500">
                                              Сбой: <strong>{task.rootNode.metrics.failedStage}</strong>
                                            </span>
                                          )}
                                        </div>

                                        <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-md">
                                          <table className="w-full text-left text-[11px]">
                                            <thead className="bg-zinc-50 dark:bg-zinc-900/70 text-zinc-500">
                                              <tr>
                                                <th className="py-1.5 px-2.5 font-medium whitespace-nowrap">Инициатор</th>
                                                <th className="py-1.5 px-2.5 font-medium">Наименование запроса</th>
                                                <th className="py-1.5 px-2.5 font-medium">Что запрашивается / ожидается</th>
                                                <th className="py-1.5 px-2.5 font-medium whitespace-nowrap text-right">Время</th>
                                              </tr>
                                            </thead>
                                            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                                              {task.steps.map((step) => {
                                                const stepEvent = step.stage.event;
                                                const stepRunning =
                                                  step.stage.status === 'running' && trulyRunningEventIds.has(stepEvent.id);
                                                const stepFailed = step.stage.status === 'failed';
                                                const stepDurationMs = computeElapsedDurationMs(
                                                  step.stage.startedAt,
                                                  step.stage.finishedAt,
                                                  step.stage.durationMs,
                                                  stepRunning ? nowMs : undefined,
                                                );
                                                const stepElapsedLabel = formatElapsedDuration(stepDurationMs);
                                                const stepRowKey = `${task.taskId}:${step.key}`;
                                                const stepDetailsOpen = expandedTraceStepKeys.includes(stepRowKey);

                                                return (
                                                  <Fragment key={stepRowKey}>
                                                    <tr
                                                      onClick={() => toggleTraceStepExpanded(stepRowKey)}
                                                      className="cursor-pointer hover:bg-zinc-50/80 dark:hover:bg-zinc-900/50 align-top transition-colors"
                                                    >
                                                      <td className="py-2 px-2.5 whitespace-nowrap text-zinc-700 dark:text-zinc-300 font-medium">
                                                        {step.descriptor.initiator}
                                                      </td>
                                                      <td className="py-2 px-2.5 text-zinc-900 dark:text-zinc-100">
                                                        <div
                                                          className={cn(
                                                            'flex items-start gap-1.5',
                                                            step.depth > 0 && 'pl-3 border-l border-zinc-300 dark:border-zinc-700',
                                                          )}
                                                        >
                                                          {stepDetailsOpen ? (
                                                            <ChevronDown className="w-3.5 h-3.5 mt-0.5 shrink-0 text-zinc-400" />
                                                          ) : (
                                                            <ChevronRight className="w-3.5 h-3.5 mt-0.5 shrink-0 text-zinc-400" />
                                                          )}
                                                          <div className="min-w-0">
                                                            <div className="font-medium break-words">
                                                              {step.descriptor.requestName}
                                                            </div>
                                                            <div
                                                              className={cn(
                                                                'text-[10px]',
                                                                stepFailed
                                                                  ? 'text-red-500'
                                                                  : stepRunning
                                                                    ? 'text-blue-500'
                                                                    : 'text-zinc-400',
                                                              )}
                                                            >
                                                              {STATUS_LABELS[step.stage.status]}
                                                            </div>
                                                          </div>
                                                        </div>
                                                      </td>
                                                      <td className="py-2 px-2.5 text-zinc-600 dark:text-zinc-300 break-words">
                                                        <div>
                                                          {step.descriptor.expectedOrRequested || '—'}
                                                        </div>
                                                        {step.descriptor.resultSummary && (
                                                          <div className="mt-0.5 text-[10px] text-zinc-400 break-words">
                                                            Результат: {step.descriptor.resultSummary}
                                                          </div>
                                                        )}
                                                      </td>
                                                      <td className="py-2 px-2.5 whitespace-nowrap text-right font-mono text-[10px] tabular-nums">
                                                        {stepRunning ? (
                                                          <span className="text-blue-600 dark:text-blue-400 font-medium">
                                                            прошло {stepElapsedLabel ?? '0.0 с'}
                                                          </span>
                                                        ) : (
                                                          <span className="text-zinc-500">
                                                            {stepElapsedLabel ?? '—'}
                                                          </span>
                                                        )}
                                                      </td>
                                                    </tr>
                                                    {stepDetailsOpen && (
                                                      <tr className="bg-zinc-50/70 dark:bg-zinc-900/40">
                                                        <td colSpan={4} className="px-3 py-2">
                                                          <div className="grid grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[10px]">
                                                            <span className="text-zinc-400">ID операции</span>
                                                            <code className="text-zinc-600 dark:text-zinc-300 break-all">{stepEvent.operationId}</code>
                                                            {stepEvent.parentOperationId && (
                                                              <>
                                                                <span className="text-zinc-400">Родительская операция</span>
                                                                <code className="text-zinc-600 dark:text-zinc-300 break-all">{stepEvent.parentOperationId}</code>
                                                              </>
                                                            )}
                                                            <span className="text-zinc-400">Этап (Trace)</span>
                                                            <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                                              {step.stage.stageId} · {step.stage.stageLabel}
                                                              {stepEvent.trace ? ` (${stepEvent.trace.actorType}${stepEvent.trace.actorId ? `:${stepEvent.trace.actorId}` : ''})` : ''}
                                                            </code>
                                                            {stepEvent.trace?.providerId && (
                                                              <>
                                                                <span className="text-zinc-400">Провайдер / Модель</span>
                                                                <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                                                  {stepEvent.trace.providerId}{stepEvent.trace.modelId ? ` / ${stepEvent.trace.modelId}` : ''}
                                                                </code>
                                                              </>
                                                            )}
                                                            {stepEvent.trace?.instructionId && (
                                                              <>
                                                                <span className="text-zinc-400">Инструкция</span>
                                                                <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                                                  {stepEvent.trace.instructionId}{stepEvent.trace.instructionVersion ? `@${stepEvent.trace.instructionVersion}` : ''}
                                                                </code>
                                                              </>
                                                            )}
                                                            {stepEvent.diagnostic && (
                                                              <>
                                                                <span className="text-zinc-400">Диагностика</span>
                                                                <span className="text-red-500 break-all">
                                                                  {stepEvent.diagnostic.errorId} · {stepEvent.diagnostic.rootCause || stepEvent.diagnostic.technicalMessage}
                                                                </span>
                                                              </>
                                                            )}
                                                            {Object.entries(stepEvent.details || {}).map(([key, value]) => (
                                                              <Fragment key={key}>
                                                                <span className="text-zinc-400">{key}</span>
                                                                <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                                                  {String(value ?? '—')}
                                                                </code>
                                                              </Fragment>
                                                            ))}
                                                          </div>
                                                        </td>
                                                      </tr>
                                                    )}
                                                  </Fragment>
                                                );
                                              })}
                                            </tbody>
                                          </table>
                                        </div>
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-2 pb-4">
                    {visibleEvents.map((event) => {
                      const expanded = expandedIds.includes(event.id);
                      const duration = formatDuration(event.durationMs);
                      const failed = event.status === 'failed';
                      const running = event.status === 'running';
                      const isTrulyRunning = trulyRunningEventIds.has(event.id);
                      const liveElapsedLabel = isTrulyRunning
                        ? formatElapsedDuration(
                            computeElapsedDurationMs(event.timestamp, null, event.durationMs, nowMs),
                          )
                        : null;
                      const cancelled = event.status === 'cancelled';
                      return (
                        <article
                          key={event.id}
                          className={cn(
                            'border bg-white dark:bg-zinc-950',
                            tokens.cardRadius,
                            failed ? 'border-red-300 dark:border-red-900/70' : 'border-zinc-200 dark:border-zinc-800',
                          )}
                        >
                          <div className="flex items-start gap-3 p-3">
                            <div className="shrink-0 flex flex-col items-center gap-1">
                              <span
                                className={cn(
                                  'mt-0.5',
                                  failed
                                    ? 'text-red-500'
                                    : running
                                      ? 'text-blue-500'
                                      : cancelled
                                        ? 'text-zinc-500'
                                        : 'text-emerald-500',
                                )}
                              >
                                {failed ? (
                                  <AlertCircle className="w-4 h-4" />
                                ) : running ? (
                                  <Radio className="w-4 h-4 animate-pulse" />
                                ) : cancelled ? (
                                  <Square className="w-4 h-4" />
                                ) : (
                                  <CheckCircle2 className="w-4 h-4" />
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={() => void copyEvent(event)}
                                aria-label={copiedId === event.id ? 'Операция скопирована' : 'Скопировать операцию'}
                                title={
                                  copyErrorId === event.id
                                    ? 'Не удалось скопировать'
                                    : copiedId === event.id
                                      ? 'Скопировано'
                                      : 'Скопировать операцию'
                                }
                                className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                              >
                                {copiedId === event.id ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => toggleExpanded(event.id)}
                              aria-expanded={expanded}
                              className="min-w-0 flex-1 flex items-start gap-3 text-left"
                            >
                              <span className="min-w-0 flex-1">
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                                    {occPresentation.journalTemplate.defaultPrefix
                                      ? `${occPresentation.journalTemplate.defaultPrefix} ${event.title}`
                                      : event.title}
                                  </span>
                                  {occPresentation.journalTemplate.showRoleBadge && (
                                    <span className="text-[10px] text-zinc-400">{CATEGORY_LABELS[event.category]}</span>
                                  )}
                                  <span
                                    className={cn(
                                      'text-[10px] font-medium tabular-nums',
                                      failed
                                        ? 'text-red-500'
                                        : running
                                          ? 'text-blue-500'
                                          : 'text-zinc-500',
                                    )}
                                  >
                                    {STATUS_LABELS[event.status]}
                                    {isTrulyRunning && liveElapsedLabel ? ` · прошло ${liveElapsedLabel}` : ''}
                                  </span>
                                  {event.trace && (
                                    <span className="font-mono text-[10px] text-blue-600 dark:text-blue-400">
                                      [{event.trace.stageLabel}]
                                    </span>
                                  )}
                                </span>
                                <span className="mt-1 block text-xs text-zinc-600 dark:text-zinc-300 break-words">
                                  {event.summary}
                                </span>
                                <span className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-zinc-400">
                                  <span>{formatTimestamp(event.timestamp)}</span>
                                  <span
                                    className={cn(
                                      'rounded px-1 py-0.25 font-mono text-[9px] font-semibold',
                                      event.origin === 'client' ||
                                        (event.origin !== 'server' &&
                                          (event.id.startsWith('client-') ||
                                            event.source === 'agent-client' ||
                                            event.source === 'subagent-runner'))
                                        ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                        : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
                                    )}
                                  >
                                    {event.origin === 'client' ||
                                    (event.origin !== 'server' &&
                                      (event.id.startsWith('client-') ||
                                        event.source === 'agent-client' ||
                                        event.source === 'subagent-runner'))
                                      ? 'CLIENT'
                                      : 'SERVER'}
                                  </span>
                                  <span>{event.source}</span>
                                  {event.projectId && <span>Проект: {projectNameById.get(event.projectId) ?? event.projectId}</span>}
                                  {duration ? (
                                    <span>{duration}</span>
                                  ) : isTrulyRunning && liveElapsedLabel ? (
                                    <span className="inline-flex items-center gap-1 font-mono font-medium text-blue-600 dark:text-blue-400 tabular-nums">
                                      <Clock className="w-3 h-3" />
                                      прошло {liveElapsedLabel}
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                              {expanded ? (
                                <ChevronDown className="w-3.5 h-3.5 mt-0.5 text-zinc-400" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 mt-0.5 text-zinc-400" />
                              )}
                            </button>
                          </div>
                          {expanded && (
                            <div className="px-3 pb-3 pt-2 ml-7 border-t border-zinc-100 dark:border-zinc-900 space-y-2">
                              <div className="grid grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11px]">
                                <span className="text-zinc-400">ID операции</span>
                                <code className="text-zinc-600 dark:text-zinc-300 break-all">{event.operationId}</code>
                                {event.parentOperationId && (
                                  <>
                                    <span className="text-zinc-400">Родительская операция</span>
                                    <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                      {event.parentOperationId}
                                    </code>
                                  </>
                                )}
                                {event.messageId && (
                                  <>
                                    <span className="text-zinc-400">Сообщение чата</span>
                                    <code className="text-zinc-600 dark:text-zinc-300 break-all">{event.messageId}</code>
                                  </>
                                )}
                                <span className="text-zinc-400">Уровень</span>
                                <span className="text-zinc-600 dark:text-zinc-300">{event.level}</span>
                                {event.trace && (
                                  <>
                                    <span className="text-zinc-400">Этап (Trace)</span>
                                    <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                      {event.trace.stageId} · {event.trace.stageLabel} ({event.trace.actorType}
                                      {event.trace.actorId ? `:${event.trace.actorId}` : ''})
                                    </code>
                                    {event.trace.providerId && (
                                      <>
                                        <span className="text-zinc-400">Провайдер / Модель</span>
                                        <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                          {event.trace.providerId}
                                          {event.trace.modelId ? ` / ${event.trace.modelId}` : ''}
                                        </code>
                                      </>
                                    )}
                                    {event.trace.toolName && (
                                      <>
                                        <span className="text-zinc-400">Инструмент</span>
                                        <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                          {event.trace.toolName}
                                        </code>
                                      </>
                                    )}
                                    {event.trace.handoffTarget && (
                                      <>
                                        <span className="text-zinc-400">Handoff</span>
                                        <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                          {event.trace.handoffTarget}
                                          {event.trace.handoffReason ? ` — ${event.trace.handoffReason}` : ''}
                                        </code>
                                      </>
                                    )}
                                    {event.trace.instructionId && (
                                      <>
                                        <span className="text-zinc-400">Инструкция</span>
                                        <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                          {event.trace.instructionId}
                                          {event.trace.instructionVersion ? `@${event.trace.instructionVersion}` : ''}
                                        </code>
                                      </>
                                    )}
                                  </>
                                )}
                                {event.correlationId && (
                                  <>
                                    <span className="text-zinc-400">Correlation ID</span>
                                    <code className="text-zinc-600 dark:text-zinc-300 break-all">{event.correlationId}</code>
                                  </>
                                )}
                                {event.diagnostic && (
                                  <>
                                    <span className="text-zinc-400">Диагностика</span>
                                    <code className="text-zinc-600 dark:text-zinc-300 break-all">{event.diagnostic.errorId} · {event.diagnostic.category}</code>
                                    <span className="text-zinc-400">Первопричина</span>
                                    <span className="text-zinc-600 dark:text-zinc-300 break-all">{event.diagnostic.rootCause || 'Не установлена'}</span>
                                  </>
                                )}
                                {Object.entries(event.details || {}).map(([key, value]) => (
                                  <Fragment key={key}>
                                    <span className="text-zinc-400">{key}</span>
                                    <code className="text-zinc-600 dark:text-zinc-300 break-all">
                                      {String(value ?? '—')}
                                    </code>
                                  </Fragment>
                                ))}
                              </div>
                              {(() => {
                                const correlatedTree = findOperationTreeForEvent(operationTrees, event);
                                if (!correlatedTree) return null;
                                return (
                                  <details className="rounded-md border border-zinc-200 p-2 text-[11px] dark:border-zinc-800">
                                    <summary className="cursor-pointer font-medium text-zinc-600 dark:text-zinc-300">
                                      Связанная трассировка и задержки ({correlatedTree.stages.length} эт.
                                      {correlatedTree.children.length > 0 ? `, ${correlatedTree.children.length} влож.` : ''})
                                    </summary>
                                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                                      <span>Всего: <strong>{formatTraceDuration(correlatedTree.metrics.totalDurationMs)}</strong></span>
                                      <span>Контекст: <strong>{formatTraceDuration(correlatedTree.metrics.contextPrepMs)}</strong></span>
                                      <span>Модель: <strong>{formatTraceDuration(correlatedTree.metrics.modelTotalMs)}</strong></span>
                                      <span>Инструменты: <strong>{formatTraceDuration(correlatedTree.metrics.toolsTotalMs)}</strong></span>
                                      <span>Субагенты: <strong>{formatTraceDuration(correlatedTree.metrics.subagentTotalMs)}</strong></span>
                                      <span>Макс. пауза: <strong>{formatTraceDuration(correlatedTree.metrics.longestPauseMs)}</strong></span>
                                      <span>Раундов: <strong>{correlatedTree.metrics.modelRounds}</strong></span>
                                      <span>Вызовов: <strong>{correlatedTree.metrics.toolCalls}</strong></span>
                                      {correlatedTree.metrics.failedStage && (
                                        <span className="text-rose-500">
                                          Сбой: <strong>{correlatedTree.metrics.failedStage}</strong>
                                        </span>
                                      )}
                                    </div>
                                    {renderCorrelatedTree(correlatedTree, 0)}
                                  </details>
                                );
                              })()}
                              {event.diagnostic && (
                                <details className="rounded-md border border-zinc-200 p-2 text-[11px] dark:border-zinc-800">
                                  <summary className="cursor-pointer font-medium text-zinc-600 dark:text-zinc-300">Техническая диагностика и цепочка исключений</summary>
                                  <div className="mt-2 space-y-2">
                                    <div className="text-zinc-600 dark:text-zinc-300">{event.diagnostic.technicalMessage}</div>
                                    {Object.keys(event.diagnostic.configuredLimits).length > 0 && <div><span className="text-zinc-400">Установленные лимиты: </span>{Object.entries(event.diagnostic.configuredLimits).map(([key, value]) => `${key}=${value ?? 'unknown'}`).join('; ')}</div>}
                                    {Object.keys(event.diagnostic.actualValues).length > 0 && <div><span className="text-zinc-400">Фактические значения: </span>{Object.entries(event.diagnostic.actualValues).map(([key, value]) => `${key}=${value ?? 'unknown'}`).join('; ')}</div>}
                                    {event.diagnostic.stackTrace && <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-zinc-100 p-2 font-mono text-[10px] text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400">{event.diagnostic.stackTrace}</pre>}
                                    {event.diagnostic.nestedExceptions.map((nested, index) => (
                                      <div key={index} className="border-l-2 border-zinc-300 pl-2 dark:border-zinc-700">
                                        <div className="font-medium">{nested.name}: {nested.message}</div>
                                        {nested.stackTrace && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all text-[10px]">{nested.stackTrace}</pre>}
                                      </div>
                                    ))}
                                  </div>
                                </details>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </PageContent>
    </PageLayout>
  );
};
