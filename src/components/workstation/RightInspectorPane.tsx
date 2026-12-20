import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Cpu,
  FileCode2,
  HardDrive,
  History,
  MemoryStick,
  Radio,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { ChatHistoryRightPanel } from './ChatHistoryRightPanel';
import type {
  AgentJournalEvent,
  LlamaCppBinaryBackend,
  LlamaCppGpuInfo,
  LiveResourceMetrics,
  ServerStatus,
} from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { connectAgentJournalStream } from '../../utils/agentJournalStream';
import { formatTraceDuration, isTerminalJournalStatus } from '../../utils/journalTraceTree';
import { cn } from '../../utils/cn';
import { getUiTokens } from '../../utils/uiStyle';

type ChatRightPanelMode = 'monitor' | 'chats';

const CHAT_RIGHT_PANEL_MODE_KEY = 'onecore:chat-right-panel-mode';

function readInitialRightPanelMode(): ChatRightPanelMode {
  try {
    const stored = window.localStorage.getItem(CHAT_RIGHT_PANEL_MODE_KEY);
    return stored === 'chats' ? 'chats' : 'monitor';
  } catch {
    return 'monitor';
  }
}

interface RightInspectorPaneProps {
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

interface LiveHardwareApiResponse {
  ok?: boolean;
  metrics?: LiveResourceMetrics;
  llama?: {
    status?: ServerStatus;
    pid?: number | null;
    modelId?: string | null;
    installedBackend?: LlamaCppBinaryBackend | null;
    gpu?: LlamaCppGpuInfo | null;
  };
}

interface ConsolidatedStep {
  key: string;
  id: string;
  operationId: string;
  parentOperationId?: string;
  timestamp: string;
  category: AgentJournalEvent['category'];
  status: AgentJournalEvent['status'];
  title: string;
  summary: string;
  source: string;
  durationMs?: number;
  actorFrom: string;
  actorTo: string;
  stepKindLabel: string;
  badgeTone: 'blue' | 'violet' | 'amber' | 'emerald' | 'rose' | 'zinc';
  isSubagentChild: boolean;
  isPocketScript: boolean;
  toolName?: string;
  inputSummary?: string;
  outputSummary?: string;
  tokensLabel?: string;
  details?: Record<string, string | number | boolean | null>;
}

interface OperationTurnGroup {
  rootOperationId: string;
  title: string;
  startedAt: string;
  latestAt: string;
  status: AgentJournalEvent['status'];
  durationMs: number | null;
  steps: ConsolidatedStep[];
  modelName?: string;
}

function formatClockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function consolidateEventsToSteps(events: AgentJournalEvent[]): ConsolidatedStep[] {
  const sorted = [...events].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const map = new Map<string, ConsolidatedStep>();
  const order: string[] = [];

  for (const event of sorted) {
    const stageId = event.trace?.stageId;
    const key = stageId ? `${event.operationId}::${stageId}` : event.id;
    const isPocketScript =
      event.source === 'agent-scripts' ||
      event.trace?.toolName === 'run_agent_script' ||
      event.details?.tool === 'run_agent_script' ||
      event.title.startsWith('Pocket Script:');
    const toolName =
      event.trace?.toolName ??
      (typeof event.details?.tool === 'string' ? event.details.tool : undefined);
    const isSubagentChild = Boolean(
      event.parentOperationId ||
        event.category === 'subagent' ||
        event.operationId.startsWith('subagent-'),
    );

    let actorFrom = 'Система';
    let actorTo = 'Агент';
    let stepKindLabel = 'Событие';
    let badgeTone: ConsolidatedStep['badgeTone'] = 'zinc';

    if (isPocketScript) {
      actorFrom = isSubagentChild ? 'Исследователь' : 'Агент';
      actorTo = 'Pocket Script';
      stepKindLabel = 'Скрипт';
      badgeTone = 'amber';
    } else if (event.trace?.stepKind === 'subagent-handoff') {
      actorFrom = 'Основной агент';
      actorTo = event.trace.handoffTarget || 'Субагент';
      stepKindLabel = 'Делегирование';
      badgeTone = 'violet';
    } else if (event.trace?.stepKind === 'subagent-return') {
      actorFrom = event.trace.actorId || 'Субагент';
      actorTo = event.trace.handoffTarget || 'Основной агент';
      stepKindLabel = 'Возврат';
      badgeTone = 'emerald';
    } else if (event.category === 'subagent') {
      actorFrom = 'Оркестратор';
      actorTo = event.trace?.handoffTarget || event.title.replace(/^Субагент:\s*/i, '');
      stepKindLabel = 'Субагент';
      badgeTone = 'violet';
    } else if (event.category === 'tool' || event.trace?.stepKind === 'tool-call') {
      actorFrom = isSubagentChild ? 'Субагент' : 'Основной агент';
      actorTo = toolName || event.title;
      stepKindLabel = 'Инструмент';
      badgeTone = 'blue';
    } else if (event.category === 'terminal') {
      actorFrom = isSubagentChild ? 'Субагент' : 'Агент';
      actorTo = 'Терминал';
      stepKindLabel = 'Терминал';
      badgeTone = 'amber';
    } else if (event.category === 'git') {
      actorFrom = 'Агент';
      actorTo = 'Git';
      stepKindLabel = 'Git';
      badgeTone = 'amber';
    } else if (event.category === 'model' || event.trace?.stepKind === 'model-round') {
      actorFrom = isSubagentChild ? 'Субагент' : 'Агент';
      actorTo = event.trace?.modelId || 'Модель';
      stepKindLabel = event.trace?.round ? `Модель · р.${event.trace.round}` : 'Модель';
      badgeTone = 'zinc';
    } else if (event.category === 'agent') {
      actorFrom = 'Оркестратор';
      actorTo = event.trace?.actorId || 'Агент';
      stepKindLabel = 'Агент';
      badgeTone = 'blue';
    }

    if (event.status === 'failed' || event.status === 'interrupted') {
      badgeTone = 'rose';
    }

    const tokensLabel =
      typeof event.trace?.totalTokens === 'number'
        ? `${event.trace.totalTokens.toLocaleString('ru-RU')} tok${
            typeof event.trace.tokensPerSecond === 'number' && event.trace.tokensPerSecond > 0
              ? ` · ${event.trace.tokensPerSecond} t/s`
              : ''
          }`
        : undefined;

    const existing = map.get(key);
    if (!existing) {
      order.push(key);
      map.set(key, {
        key,
        id: event.id,
        operationId: event.operationId,
        parentOperationId: event.parentOperationId,
        timestamp: event.timestamp,
        category: event.category,
        status: event.status,
        title: event.trace?.stageLabel ?? event.title,
        summary: event.summary,
        source: event.source,
        durationMs: event.durationMs,
        actorFrom,
        actorTo,
        stepKindLabel,
        badgeTone,
        isSubagentChild,
        isPocketScript,
        toolName,
        inputSummary: event.trace?.inputSummary,
        outputSummary: event.trace?.outputSummary,
        tokensLabel,
        details: event.details,
      });
    } else {
      const startMs = Date.parse(existing.timestamp);
      const endMs = Date.parse(event.timestamp);
      const computedDuration =
        typeof event.durationMs === 'number'
          ? event.durationMs
          : Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
            ? endMs - startMs
            : existing.durationMs;
      map.set(key, {
        ...existing,
        id: event.id,
        status: event.status,
        title: event.trace?.stageLabel ?? (event.title || existing.title),
        summary: event.summary || existing.summary,
        durationMs: computedDuration,
        badgeTone: event.status === 'failed' || event.status === 'interrupted' ? 'rose' : existing.badgeTone,
        inputSummary: event.trace?.inputSummary ?? existing.inputSummary,
        outputSummary: event.trace?.outputSummary ?? existing.outputSummary,
        tokensLabel: tokensLabel ?? existing.tokensLabel,
        details: event.details ?? existing.details,
      });
    }
  }

  return order.map((key) => map.get(key)!);
}

function groupStepsIntoTurns(
  steps: ConsolidatedStep[],
  allEvents: AgentJournalEvent[],
): OperationTurnGroup[] {
  const parentByOp = new Map<string, string>();
  for (const event of allEvents) {
    if (event.parentOperationId && event.parentOperationId !== event.operationId) {
      parentByOp.set(event.operationId, event.parentOperationId);
    }
  }

  const resolveRootOp = (opId: string): string => {
    let cur = opId;
    const seen = new Set<string>([cur]);
    while (parentByOp.has(cur)) {
      const next = parentByOp.get(cur)!;
      if (seen.has(next)) break;
      seen.add(next);
      cur = next;
    }
    return cur;
  };

  const groups = new Map<string, ConsolidatedStep[]>();
  for (const step of steps) {
    const rootId = resolveRootOp(step.operationId);
    const list = groups.get(rootId) ?? [];
    list.push(step);
    groups.set(rootId, list);
  }

  const turns: OperationTurnGroup[] = [];
  for (const [rootOperationId, groupSteps] of groups.entries()) {
    const orderedSteps = [...groupSteps].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const startedAt = orderedSteps[0]?.timestamp ?? '';
    const latestAt = orderedSteps[orderedSteps.length - 1]?.timestamp ?? startedAt;
    const hasFailed = orderedSteps.some((s) => s.status === 'failed' || s.status === 'interrupted');
    const hasCancelled = !hasFailed && orderedSteps.some((s) => s.status === 'cancelled');
    const rootClosed = orderedSteps.some(
      (s) =>
        s.operationId === rootOperationId &&
        s.category === 'agent' &&
        isTerminalJournalStatus(s.status),
    );
    const hasRunning = !hasFailed && !hasCancelled && !rootClosed && orderedSteps.some((s) => s.status === 'running');
    const status: AgentJournalEvent['status'] = hasFailed
      ? 'failed'
      : hasCancelled
        ? 'cancelled'
        : hasRunning
          ? 'running'
          : 'completed';

    const rootAgentStep = orderedSteps.find(
      (s) => s.operationId === rootOperationId && s.category === 'agent',
    );
    const modelStep = orderedSteps.find((s) => s.category === 'model');
    const startMs = Date.parse(startedAt);
    const endMs = Date.parse(latestAt);
    const durationMs =
      typeof rootAgentStep?.durationMs === 'number'
        ? rootAgentStep.durationMs
        : Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
          ? endMs - startMs
          : null;

    turns.push({
      rootOperationId,
      title: rootAgentStep?.title || orderedSteps[0]?.title || 'Запрос агенту',
      startedAt,
      latestAt,
      status,
      durationMs,
      steps: orderedSteps,
      modelName: modelStep?.actorTo,
    });
  }

  return turns.sort((a, b) => b.latestAt.localeCompare(a.latestAt));
}

export const RightInspectorPane: React.FC<RightInspectorPaneProps> = ({
  mobileOpen = false,
  onCloseMobile,
}) => {
  const {
    uiStyle,
    freeProviders,
    modelCategory,
    providerSelectionByCategory,
    activeProviderId,
    localModels,
    activeModelId,
    serverStatus,
    llamaGpuInfo,
    tokensPerSec,
    vramUsedGb,
    ramUsedGb,
    hardwareProfile,
    inferenceSettings,
    sessions,
    activeSessionId,
    agentActivity,
  } = useOneCoreStore();

  const tokens = getUiTokens(uiStyle);
  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const activeModel = localModels.find((m) => m.id === activeModelId) ?? null;
  const selectedCategoryProviderId = providerSelectionByCategory[modelCategory] || activeProviderId;
  const activeProvider =
    freeProviders.find((p) => p.id === selectedCategoryProviderId) ??
    freeProviders.find((p) => p.id === activeProviderId) ??
    null;

  const isLocalProviderUrl = Boolean(
    activeProvider?.baseUrl &&
      /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(activeProvider.baseUrl.trim()),
  );
  const isLocalModelActive =
    modelCategory === 'llama-server' ||
    activeProvider?.kind === 'llama-cpp' ||
    activeProvider?.kind === 'ollama' ||
    activeProvider?.kind === 'lmstudio' ||
    isLocalProviderUrl;

  const [panelMode, setPanelMode] = useState<ChatRightPanelMode>(readInitialRightPanelMode);
  const [liveResources, setLiveResources] = useState<LiveResourceMetrics | null>(null);
  const [liveLlama, setLiveLlama] = useState<LiveHardwareApiResponse['llama'] | null>(null);
  const [journalEvents, setJournalEvents] = useState<AgentJournalEvent[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [scope, setScope] = useState<'session' | 'all'>('session');
  const [clearedAfterIso, setClearedAfterIso] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const handleChangePanelMode = useCallback((nextMode: ChatRightPanelMode) => {
    setPanelMode(nextMode);
    try {
      window.localStorage.setItem(CHAT_RIGHT_PANEL_MODE_KEY, nextMode);
    } catch {
      // Ignore storage errors (private mode / quota).
    }
  }, []);

  const shouldPollHardware =
    panelMode === 'monitor' &&
    (isLocalModelActive ||
      serverStatus === 'ready' ||
      serverStatus === 'generating' ||
      serverStatus === 'loading');

  const fetchLiveResources = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await apiFetch('/api/hardware/live', { signal });
      if (!response.ok) return;
      const data = (await response.json()) as LiveHardwareApiResponse;
      if (data.ok && data.metrics) {
        setLiveResources(data.metrics);
      }
      if (data.ok && data.llama) {
        setLiveLlama(data.llama);
      }
    } catch {
      // Non-fatal; next poll interval will retry
    }
  }, []);

  useEffect(() => {
    if (!shouldPollHardware) return;
    const controller = new AbortController();
    void fetchLiveResources(controller.signal);
    const intervalMs = serverStatus === 'generating' || serverStatus === 'loading' ? 2000 : 4000;
    const timer = window.setInterval(() => {
      if (!document.hidden) void fetchLiveResources(controller.signal);
    }, intervalMs);
    const handleVisibilityChange = () => {
      if (!document.hidden) void fetchLiveResources(controller.signal);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [shouldPollHardware, serverStatus, fetchLiveResources]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();

    const syncJournal = () =>
      apiFetch('/api/agent-journal', { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json() as Promise<{ ok?: boolean; events?: AgentJournalEvent[] }>;
        })
        .then((data) => {
          if (!active || !data.ok || !Array.isArray(data.events)) return;
          setJournalEvents((current) => {
            const merged = new Map<string, AgentJournalEvent>();
            data.events!.forEach((event) => merged.set(event.id, event));
            current.forEach((event) => merged.set(event.id, event));
            return [...merged.values()]
              .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
              .slice(-400);
          });
        })
        .catch(() => undefined);

    void syncJournal();

    const disconnect = connectAgentJournalStream({
      onEvent: (event) => {
        if (!active) return;
        setJournalEvents((current) => {
          const merged = new Map(current.map((item) => [item.id, item]));
          merged.set(event.id, event);
          return [...merged.values()]
            .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
            .slice(-400);
        });
      },
      onConnectionChange: (connected) => {
        if (active) setSseConnected(connected);
      },
      onReconnectSync: () => syncJournal(),
    });

    return () => {
      active = false;
      controller.abort();
      disconnect();
    };
  }, []);

  const sessionOperationIds = useMemo(() => {
    const ids = new Set<string>();
    for (const message of activeSession?.messages ?? []) {
      if (message.operationId) ids.add(message.operationId);
    }
    return ids;
  }, [activeSession?.messages]);

  const scopedEvents = useMemo(() => {
    const afterClear = clearedAfterIso
      ? journalEvents.filter((event) => event.timestamp > clearedAfterIso)
      : journalEvents;

    const relevant = afterClear.filter((event) =>
      ['agent', 'model', 'tool', 'subagent', 'terminal', 'git', 'project'].includes(event.category),
    );

    if (scope === 'all' || !activeSessionId) {
      return relevant;
    }

    const matchingRootOps = new Set<string>(sessionOperationIds);
    for (const event of relevant) {
      if (event.sessionId === activeSessionId) {
        matchingRootOps.add(event.operationId);
      }
    }

    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const event of relevant) {
        if (
          event.parentOperationId &&
          matchingRootOps.has(event.parentOperationId) &&
          !matchingRootOps.has(event.operationId)
        ) {
          matchingRootOps.add(event.operationId);
          expanded = true;
        }
      }
    }

    return relevant.filter(
      (event) =>
        event.sessionId === activeSessionId ||
        matchingRootOps.has(event.operationId) ||
        (event.parentOperationId ? matchingRootOps.has(event.parentOperationId) : false),
    );
  }, [journalEvents, clearedAfterIso, scope, activeSessionId, sessionOperationIds]);

  const steps = useMemo(() => consolidateEventsToSteps(scopedEvents), [scopedEvents]);
  const turns = useMemo(() => groupStepsIntoTurns(steps, scopedEvents), [steps, scopedEvents]);

  const hasActiveRun = useMemo(
    () => serverStatus === 'generating' || agentActivity !== 'idle' || turns.some((t) => t.status === 'running'),
    [serverStatus, agentActivity, turns],
  );

  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) setNowTick(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveRun]);

  const toolUsageSummary = useMemo(() => {
    let researcherRuns = 0;
    let researcherRunning = false;
    let pocketScripts = 0;
    let pocketScriptsRunning = false;
    const tools = new Map<string, { count: number; running: boolean; failed: boolean }>();

    for (const step of steps) {
      if (step.isPocketScript) {
        pocketScripts += 1;
        if (step.status === 'running') pocketScriptsRunning = true;
      } else if (step.category === 'subagent') {
        researcherRuns += 1;
        if (step.status === 'running') researcherRunning = true;
      } else if (step.toolName) {
        const cur = tools.get(step.toolName) ?? { count: 0, running: false, failed: false };
        cur.count += 1;
        if (step.status === 'running') cur.running = true;
        if (step.status === 'failed') cur.failed = true;
        tools.set(step.toolName, cur);
      }
    }

    return {
      researcherRuns,
      researcherRunning,
      pocketScripts,
      pocketScriptsRunning,
      toolEntries: [...tools.entries()].sort((a, b) => b[1].count - a[1].count),
    };
  }, [steps]);

  const effectiveGpuInfo = liveLlama?.gpu ?? llamaGpuInfo;
  const effectiveLlamaStatus = liveLlama?.status ?? serverStatus;
  const cpuPct = liveResources?.cpu.usagePct ?? null;
  const cpuCores = liveResources?.cpu.cores ?? hardwareProfile?.cpu.cores ?? null;
  const ramTotalGb = liveResources?.ram.totalGb ?? inferenceSettings.maxRamGb ?? 0;
  const ramUsedActualGb = liveResources?.ram.usedGb ?? ramUsedGb;
  const ramPct =
    liveResources?.ram.usedPct ??
    (ramTotalGb > 0 ? Math.min(100, Math.round((ramUsedActualGb / ramTotalGb) * 100)) : 0);

  const primaryLiveGpu = liveResources?.gpus[0] ?? null;
  const fallbackProfileGpu = hardwareProfile?.gpus[0] ?? null;
  const gpuName =
    primaryLiveGpu?.name ??
    effectiveGpuInfo?.deviceName ??
    fallbackProfileGpu?.name ??
    null;
  const gpuVramTotalGb =
    primaryLiveGpu?.vramTotalGb ??
    fallbackProfileGpu?.vramTotalGb ??
    inferenceSettings.maxVramGb ??
    0;
  const gpuVramUsedGb =
    primaryLiveGpu?.vramUsedGb ??
    (typeof effectiveGpuInfo?.vramAllocatedMb === 'number' && effectiveGpuInfo.vramAllocatedMb > 0
      ? Number((effectiveGpuInfo.vramAllocatedMb / 1024).toFixed(2))
      : effectiveLlamaStatus === 'stopped'
        ? 0
        : vramUsedGb);
  const gpuVramPct =
    primaryLiveGpu?.vramUsedPct ??
    (gpuVramTotalGb > 0 ? Math.min(100, Math.round((gpuVramUsedGb / gpuVramTotalGb) * 100)) : 0);

  const modelVramGb =
    typeof effectiveGpuInfo?.vramAllocatedMb === 'number' && effectiveGpuInfo.vramAllocatedMb > 0
      ? Number((effectiveGpuInfo.vramAllocatedMb / 1024).toFixed(2))
      : null;

  const localStatusBadge =
    serverStatus === 'generating'
      ? { label: 'Генерация', tone: 'bg-blue-500/15 text-blue-600 dark:text-blue-300' }
      : effectiveLlamaStatus === 'loading'
        ? { label: 'Загрузка', tone: 'bg-amber-500/15 text-amber-600 dark:text-amber-300' }
        : effectiveLlamaStatus === 'error'
          ? { label: 'Ошибка', tone: 'bg-rose-500/15 text-rose-600 dark:text-rose-300' }
          : effectiveLlamaStatus === 'ready'
            ? { label: 'Готов', tone: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' }
            : { label: 'Остановлен', tone: 'bg-zinc-500/15 text-zinc-500 dark:text-zinc-400' };

  return (
    <aside
      id="chat-right-inspector"
      className={cn(
        'shrink-0 min-h-0 border flex flex-col overflow-hidden rounded-2xl shadow-[0_4px_20px_-2px_rgba(30,41,59,0.06)]',
        mobileOpen
          ? 'fixed right-3 top-3 bottom-3 z-50 max-h-none w-[min(22rem,calc(100vw-24px))] lg:static lg:inset-auto lg:z-auto lg:max-h-none lg:w-[304px] xl:w-[336px]'
          : 'hidden lg:flex lg:max-h-none lg:w-[304px] xl:w-[336px]',
        uiStyle === 'mica-windows' && 'mica-panel',
        tokens.sidebarBg,
        'border-slate-200/80 dark:border-zinc-800',
      )}
    >
      {/* Header with mode switcher */}
      <div className="shrink-0 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <div className="flex items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="Режим правого меню чата"
            className="grid min-w-0 flex-1 grid-cols-2 gap-1 rounded-xl bg-zinc-100/90 p-0.5 dark:bg-zinc-900"
          >
            <button
              type="button"
              role="tab"
              aria-selected={panelMode === 'monitor'}
              onClick={() => handleChangePanelMode('monitor')}
              className={cn(
                'inline-flex min-w-0 items-center justify-center gap-1 rounded-[10px] px-1.5 py-1.5 text-[10.5px] font-semibold transition-colors',
                panelMode === 'monitor'
                  ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200',
              )}
            >
              <Activity className={cn('h-3.5 w-3.5 shrink-0', panelMode === 'monitor' && 'text-blue-500')} />
              <span className="truncate">Монитор агента</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={panelMode === 'chats'}
              onClick={() => handleChangePanelMode('chats')}
              className={cn(
                'inline-flex min-w-0 items-center justify-center gap-1 rounded-[10px] px-1.5 py-1.5 text-[10.5px] font-semibold transition-colors',
                panelMode === 'chats'
                  ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200',
              )}
            >
              <History className={cn('h-3.5 w-3.5 shrink-0', panelMode === 'chats' && 'text-blue-500')} />
              <span className="truncate">Чат и история</span>
            </button>
          </div>
          {mobileOpen && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label={panelMode === 'monitor' ? 'Закрыть монитор агента' : 'Закрыть чат и историю'}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        {panelMode === 'monitor' && (
          <div className="mt-1.5 flex items-center justify-between gap-2 px-0.5">
            <span className="truncate text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
              Ресурсы и поток событий
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold',
                sseConnected
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                  : 'bg-zinc-200/70 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400',
              )}
            >
              <Radio className={cn('h-2.5 w-2.5', sseConnected && 'animate-pulse')} />
              {sseConnected ? 'LIVE' : 'OFFLINE'}
            </span>
          </div>
        )}
      </div>

      {panelMode === 'chats' ? (
        <ChatHistoryRightPanel onSelectSession={mobileOpen ? onCloseMobile : undefined} />
      ) : (
        <>
          {/* Section 1: PC Resources (for local model) */}
          <div className="shrink-0 border-b border-zinc-200 px-3.5 py-3 dark:border-zinc-800">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-800 dark:text-zinc-100">
            <Cpu className="h-3.5 w-3.5 text-blue-500" />
            <span>Ресурсы ПК</span>
          </span>
          {isLocalModelActive || effectiveLlamaStatus !== 'stopped' ? (
            <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-semibold', localStatusBadge.tone)}>
              {localStatusBadge.label}
            </span>
          ) : (
            <span className="rounded-full bg-zinc-200/70 px-2 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
              Облачная модель
            </span>
          )}
        </div>

        {isLocalModelActive || effectiveLlamaStatus !== 'stopped' ? (
          <div className="space-y-2">
            {/* Active local model summary */}
            <div className={cn('border px-2.5 py-2 text-[11px]', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                  {activeModel?.name ?? activeProvider?.selectedModel ?? 'Локальная модель'}
                </span>
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-blue-600 dark:text-blue-400">
                  {tokensPerSec > 0 ? `${tokensPerSec} tok/s` : '—'}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                <span>
                  {effectiveLlamaStatus !== 'stopped' &&
                  effectiveGpuInfo &&
                  effectiveGpuInfo.activeBackend !== 'unknown'
                    ? effectiveGpuInfo.activeBackend.toUpperCase()
                    : inferenceSettings.detectedBackend}
                </span>
                {effectiveLlamaStatus !== 'stopped' &&
                  effectiveGpuInfo?.offloadedLayers !== null &&
                  effectiveGpuInfo?.offloadedLayers !== undefined &&
                  effectiveGpuInfo?.totalLayers && (
                    <span>
                      · {effectiveGpuInfo.offloadedLayers}/{effectiveGpuInfo.totalLayers} сл.
                    </span>
                  )}
                {modelVramGb !== null && effectiveLlamaStatus !== 'stopped' && (
                  <span>· модель {modelVramGb} GB</span>
                )}
              </div>
            </div>

            {/* CPU */}
            <div>
              <div className="mb-1 flex items-center justify-between text-[10.5px]">
                <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
                  <Cpu className="h-3 w-3" />
                  <span>CPU{cpuCores ? ` (${cpuCores} яд.)` : ''}</span>
                </span>
                <span className="font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                  {cpuPct !== null
                    ? `${cpuPct}%`
                    : liveResources?.cpu.loadAvg1m !== undefined
                      ? `load ${liveResources.cpu.loadAvg1m}`
                      : '—'}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                <div
                  className={cn(
                    'h-full transition-all duration-300',
                    (cpuPct ?? 0) > 85 ? 'bg-amber-500' : 'bg-blue-500',
                  )}
                  style={{ width: `${cpuPct ?? 0}%` }}
                />
              </div>
            </div>

            {/* RAM */}
            <div>
              <div className="mb-1 flex items-center justify-between text-[10.5px]">
                <span className="inline-flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
                  <MemoryStick className="h-3 w-3" />
                  <span>RAM (ОС)</span>
                </span>
                <span className="font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                  {ramUsedActualGb} / {ramTotalGb} GB ({ramPct}%)
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                <div
                  className={cn(
                    'h-full transition-all duration-300',
                    ramPct > 88 ? 'bg-amber-500' : 'bg-emerald-500',
                  )}
                  style={{ width: `${ramPct}%` }}
                />
              </div>
            </div>

            {/* GPU / VRAM */}
            {gpuName && gpuVramTotalGb > 0 ? (
              <div>
                <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px]">
                  <span className="inline-flex min-w-0 items-center gap-1 text-zinc-500 dark:text-zinc-400">
                    <HardDrive className="h-3 w-3 shrink-0" />
                    <span className="truncate" title={gpuName}>
                      VRAM · {gpuName}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-zinc-800 dark:text-zinc-200">
                    {gpuVramUsedGb} / {gpuVramTotalGb} GB
                    {primaryLiveGpu?.utilizationPct !== null && primaryLiveGpu?.utilizationPct !== undefined
                      ? ` · ${primaryLiveGpu.utilizationPct}%`
                      : ''}
                    {primaryLiveGpu?.temperatureC !== null && primaryLiveGpu?.temperatureC !== undefined
                      ? ` · ${primaryLiveGpu.temperatureC}°C`
                      : ''}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={cn(
                      'h-full transition-all duration-300',
                      gpuVramPct > 90 ? 'bg-amber-500' : 'bg-violet-500',
                    )}
                    style={{ width: `${gpuVramPct}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="text-[10.5px] text-zinc-500 dark:text-zinc-400">
                GPU не обнаружен — локальный инференс работает на CPU / RAM.
              </div>
            )}
          </div>
        ) : (
          <div className={cn('border px-2.5 py-2 text-[11px] text-zinc-500 dark:text-zinc-400', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
            <div className="truncate font-medium text-zinc-800 dark:text-zinc-200">
              {activeProvider?.name ?? 'Провайдер'} · {activeProvider?.selectedModel ?? 'Модель не выбрана'}
            </div>
            <div className="mt-0.5 text-[10.5px]">
              Локальные ресурсы ПК не задействованы (модель выполняется в облаке).
            </div>
          </div>
        )}
      </div>

      {/* Section 2: Agent <-> System & Tools Live Communication */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 border-b border-zinc-200 px-3.5 py-2.5 dark:border-zinc-800">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-800 dark:text-zinc-100">
              <Wrench className="h-3.5 w-3.5 text-blue-500" />
              <span>Агент и система (Live)</span>
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setScope('session')}
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                  scope === 'session'
                    ? 'bg-blue-600 text-white'
                    : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
                )}
              >
                Чат
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors',
                  scope === 'all'
                    ? 'bg-blue-600 text-white'
                    : 'text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800',
                )}
              >
                Все
              </button>
              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={() => setClearedAfterIso(new Date().toISOString())}
                  title="Очистить видимую ленту"
                  aria-label="Очистить видимую ленту"
                  className="inline-flex h-6 w-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {/* Tool & Researcher & Pocket Script summary chips */}
          {(toolUsageSummary.researcherRuns > 0 ||
            toolUsageSummary.pocketScripts > 0 ||
            toolUsageSummary.toolEntries.length > 0) && (
            <div className="mt-2 flex flex-wrap gap-1">
              {toolUsageSummary.researcherRuns > 0 && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium',
                    toolUsageSummary.researcherRunning
                      ? 'border-violet-400 bg-violet-500/15 text-violet-700 dark:text-violet-300'
                      : 'border-violet-200 bg-violet-50/70 text-violet-700 dark:border-violet-900/60 dark:bg-violet-950/30 dark:text-violet-300',
                  )}
                >
                  <Bot className="h-2.5 w-2.5" />
                  <span>Исследователь ×{toolUsageSummary.researcherRuns}</span>
                </span>
              )}
              {toolUsageSummary.pocketScripts > 0 && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium',
                    toolUsageSummary.pocketScriptsRunning
                      ? 'border-amber-400 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'border-amber-200 bg-amber-50/70 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300',
                  )}
                >
                  <Sparkles className="h-2.5 w-2.5" />
                  <span>Pocket Script ×{toolUsageSummary.pocketScripts}</span>
                </span>
              )}
              {toolUsageSummary.toolEntries.slice(0, 6).map(([toolName, stat]) => (
                <span
                  key={toolName}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10px]',
                    stat.failed
                      ? 'border-rose-300 bg-rose-500/10 text-rose-700 dark:border-rose-900/60 dark:text-rose-300'
                      : stat.running
                        ? 'border-blue-400 bg-blue-500/15 text-blue-700 dark:text-blue-300'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300',
                  )}
                >
                  <span>{toolName}</span>
                  <span className="opacity-70">×{stat.count}</span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Live Scrollable Feed */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-2.5">
          {turns.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50/50 p-4 text-center dark:border-zinc-800 dark:bg-zinc-900/40">
              <Bot className="mx-auto mb-1.5 h-5 w-5 text-zinc-400" />
              <p className="text-[11.5px] font-medium text-zinc-700 dark:text-zinc-300">
                Ожидание активности агента
              </p>
              <p className="mt-1 text-[10.5px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                Отправьте сообщение агенту — здесь в реальном времени отобразятся вызовы инструментов, Pocket Script и работа субагента-исследователя.
              </p>
            </div>
          ) : (
            turns.slice(0, 20).map((turn, turnIndex) => {
              const isRunningTurn = turn.status === 'running';
              const turnStartMs = Date.parse(turn.startedAt);
              const liveDurationMs =
                isRunningTurn && Number.isFinite(turnStartMs)
                  ? Math.max(0, nowTick - turnStartMs)
                  : turn.durationMs;

              return (
                <details
                  key={turn.rootOperationId}
                  open={turnIndex === 0 || isRunningTurn}
                  className={cn(
                    'rounded-xl border overflow-hidden',
                    isRunningTurn
                      ? 'border-blue-400/70 bg-blue-50/40 dark:border-blue-600/50 dark:bg-blue-950/20'
                      : turn.status === 'failed'
                        ? 'border-rose-300/80 bg-rose-50/30 dark:border-rose-900/50 dark:bg-rose-950/10'
                        : 'border-zinc-200/80 bg-white/70 dark:border-zinc-800 dark:bg-zinc-900/40',
                  )}
                >
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-[11px] hover:bg-zinc-100/60 dark:hover:bg-zinc-800/40">
                    <span className="shrink-0">
                      {isRunningTurn ? (
                        <Radio className="h-3.5 w-3.5 animate-pulse text-blue-500" />
                      ) : turn.status === 'failed' || turn.status === 'interrupted' ? (
                        <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                      ) : turn.status === 'cancelled' ? (
                        <Square className="h-3.5 w-3.5 text-zinc-400" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                        {turn.title}
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                        <span>{turn.steps.length} шагов</span>
                        {liveDurationMs !== null && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-0.5 font-mono tabular-nums">
                              <Clock3 className="h-2.5 w-2.5" />
                              {formatTraceDuration(liveDurationMs)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  </summary>

                  <div className="space-y-1.5 border-t border-zinc-200/70 px-2.5 py-2 dark:border-zinc-800/70">
                    {turn.steps.map((step) => {
                      const toneClasses = {
                        blue: 'border-blue-200/80 bg-blue-50/50 dark:border-blue-900/50 dark:bg-blue-950/20',
                        violet: 'border-violet-200/80 bg-violet-50/50 dark:border-violet-900/50 dark:bg-violet-950/20',
                        amber: 'border-amber-200/80 bg-amber-50/50 dark:border-amber-900/50 dark:bg-amber-950/20',
                        emerald: 'border-emerald-200/80 bg-emerald-50/50 dark:border-emerald-900/50 dark:bg-emerald-950/20',
                        rose: 'border-rose-300/80 bg-rose-50/60 dark:border-rose-900/60 dark:bg-rose-950/25',
                        zinc: 'border-zinc-200/70 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-950/40',
                      }[step.badgeTone];

                      return (
                        <details
                          key={step.key}
                          className={cn(
                            'rounded-lg border px-2 py-1.5 text-[10.5px]',
                            step.isSubagentChild && 'ml-2.5',
                            toneClasses,
                          )}
                        >
                          <summary className="flex cursor-pointer list-none items-start gap-1.5">
                            <span className="mt-0.5 shrink-0">
                              {step.status === 'running' ? (
                                <Radio className="h-3 w-3 animate-pulse text-blue-500" />
                              ) : step.status === 'failed' || step.status === 'interrupted' ? (
                                <AlertCircle className="h-3 w-3 text-rose-500" />
                              ) : step.isPocketScript ? (
                                <Sparkles className="h-3 w-3 text-amber-500" />
                              ) : step.category === 'terminal' ? (
                                <Terminal className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                              ) : step.category === 'subagent' || step.badgeTone === 'violet' ? (
                                <Bot className="h-3 w-3 text-violet-600 dark:text-violet-400" />
                              ) : step.toolName ? (
                                <FileCode2 className="h-3 w-3 text-blue-600 dark:text-blue-400" />
                              ) : (
                                <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                              )}
                            </span>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="inline-flex min-w-0 items-center gap-1 font-medium text-zinc-900 dark:text-zinc-100">
                                  <span className="truncate">{step.actorFrom}</span>
                                  <ArrowRight className="h-2.5 w-2.5 shrink-0 text-zinc-400" />
                                  <span className="truncate font-mono text-[10px]">{step.actorTo}</span>
                                </span>
                                <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-zinc-400">
                                  {typeof step.durationMs === 'number'
                                    ? formatTraceDuration(step.durationMs)
                                    : formatClockTime(step.timestamp)}
                                </span>
                              </div>
                              <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-zinc-600 dark:text-zinc-300">
                                {step.inputSummary || step.summary}
                              </div>
                              {step.tokensLabel && (
                                <div className="mt-0.5 font-mono text-[9.5px] text-zinc-400">
                                  {step.tokensLabel}
                                </div>
                              )}
                            </div>
                          </summary>

                          <div className="mt-1.5 space-y-1 border-t border-zinc-200/60 pt-1.5 text-[10px] text-zinc-600 dark:border-zinc-800/70 dark:text-zinc-300">
                            <div>
                              <span className="text-zinc-400">Этап: </span>
                              <span className="font-medium">{step.title}</span>
                              <span className="text-zinc-400"> · {formatClockTime(step.timestamp)}</span>
                            </div>
                            {step.inputSummary && (
                              <div className="break-all">
                                <span className="text-zinc-400">Запрос: </span>
                                <span className="font-mono">{step.inputSummary}</span>
                              </div>
                            )}
                            {(step.outputSummary || step.summary) && (
                              <div className="break-words">
                                <span className="text-zinc-400">Ответ системы: </span>
                                <span>{step.outputSummary || step.summary}</span>
                              </div>
                            )}
                            {step.details && Object.keys(step.details).length > 0 && (
                              <div className="flex flex-wrap gap-x-2 gap-y-0.5 font-mono text-[9.5px] text-zinc-500 dark:text-zinc-400">
                                {Object.entries(step.details)
                                  .filter(([, val]) => val !== null && val !== undefined && val !== '')
                                  .slice(0, 5)
                                  .map(([k, val]) => (
                                    <span key={k}>
                                      {k}={String(val)}
                                    </span>
                                  ))}
                              </div>
                            )}
                          </div>
                        </details>
                      );
                    })}
                  </div>
                </details>
              );
            })
          )}
        </div>
      </div>
        </>
      )}
    </aside>
  );
};
