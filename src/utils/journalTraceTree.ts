import type { AgentJournalEvent, AgentJournalStatus } from '../types/onecore';

export interface ConsolidatedTraceStage {
  key: string;
  operationId: string;
  stageId: string;
  stageLabel: string;
  status: AgentJournalStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  event: AgentJournalEvent;
  startEvent: AgentJournalEvent | null;
}

export interface OperationLatencySummary {
  totalDurationMs: number | null;
  contextPrepMs: number | null;
  modelTotalMs: number | null;
  toolsTotalMs: number | null;
  subagentTotalMs: number | null;
  longestPauseMs: number | null;
  modelRounds: number;
  toolCalls: number;
  retryCount: number;
  failedStage: string | null;
}

export interface OperationTreeNode {
  operationId: string;
  projectId?: string;
  parentOperationId?: string;
  correlationId?: string;
  sessionId?: string;
  messageId?: string;
  title: string;
  status: AgentJournalStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  stages: ConsolidatedTraceStage[];
  children: OperationTreeNode[];
  metrics: OperationLatencySummary;
  events: AgentJournalEvent[];
}

export interface TraceStepDescriptor {
  initiator: string;
  requestName: string;
  expectedOrRequested: string | null;
  resultSummary: string | null;
}

export interface TraceTimelineEntry {
  key: string;
  operationId: string;
  depth: number;
  stage: ConsolidatedTraceStage;
  descriptor: TraceStepDescriptor;
}

export interface ProjectTraceTaskGroup {
  taskId: string;
  projectId: string | null;
  rootNode: OperationTreeNode;
  title: string;
  initiator: string;
  requestedSummary: string | null;
  status: AgentJournalStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  isRunning: boolean;
  steps: TraceTimelineEntry[];
}

export interface ProjectTraceBucket {
  projectKey: string;
  projectId: string | null;
  tasks: ProjectTraceTaskGroup[];
  runningCount: number;
  failedCount: number;
  latestTimestamp: string;
}

export function isTerminalJournalStatus(status: AgentJournalStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'interrupted';
}

export function formatTraceDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'неизвестно';
  return ms < 1000 ? `${Math.round(ms)} мс` : `${(ms / 1000).toFixed(2)} с`;
}

export function computeElapsedDurationMs(
  startedAt: string,
  finishedAt?: string | null,
  explicitDurationMs?: number | null,
  nowMs?: number,
): number | null {
  if (typeof explicitDurationMs === 'number' && Number.isFinite(explicitDurationMs) && explicitDurationMs >= 0) {
    return explicitDurationMs;
  }
  const startMs = parseMs(startedAt);
  if (startMs === null) return null;
  if (finishedAt) {
    const endMs = parseMs(finishedAt);
    if (endMs !== null && endMs >= startMs) return endMs - startMs;
  }
  if (typeof nowMs === 'number' && Number.isFinite(nowMs)) {
    return Math.max(0, nowMs - startMs);
  }
  return null;
}

export function formatElapsedDuration(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} мс`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)} с`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const remSeconds = Math.floor(totalSeconds % 60);
  if (totalMinutes < 60) {
    return `${totalMinutes}м ${String(remSeconds).padStart(2, '0')}с`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return `${hours}ч ${String(remMinutes).padStart(2, '0')}м ${String(remSeconds).padStart(2, '0')}с`;
}

export function getTrulyRunningEvents(events: AgentJournalEvent[]): AgentJournalEvent[] {
  const closedIds = new Set<string>();
  const closedStageKeys = new Set<string>();
  const closedOperations = new Set<string>();

  for (const event of events) {
    if (!isTerminalJournalStatus(event.status)) continue;
    closedIds.add(event.id);
    if (event.trace?.stageId) {
      closedStageKeys.add(`${event.operationId}::${event.trace.stageId}`);
      if (event.trace.stageId === 'agent-execution' || event.trace.stageId === 'http-request') {
        closedOperations.add(event.operationId);
      }
    }
  }

  return events.filter((event) => {
    if (event.status !== 'running') return false;
    if (closedIds.has(event.id)) return false;
    if (event.trace?.stageId && closedStageKeys.has(`${event.operationId}::${event.trace.stageId}`)) {
      return false;
    }
    if (closedOperations.has(event.operationId)) {
      return false;
    }
    return true;
  });
}

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function consolidateOperationStages(opEvents: AgentJournalEvent[]): ConsolidatedTraceStage[] {
  const sorted = [...opEvents].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const stageMap = new Map<string, ConsolidatedTraceStage>();
  const order: string[] = [];

  for (const event of sorted) {
    const stageId = event.trace?.stageId ?? event.id;
    const key = event.trace?.stageId ? `${event.operationId}::${event.trace.stageId}` : event.id;
    const existing = stageMap.get(key);

    if (!existing) {
      order.push(key);
      const isTerminal = isTerminalJournalStatus(event.status);
      const durationMs =
        typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)
          ? event.durationMs
          : null;
      stageMap.set(key, {
        key,
        operationId: event.operationId,
        stageId,
        stageLabel: event.trace?.stageLabel ?? event.title,
        status: event.status,
        startedAt: event.timestamp,
        finishedAt: isTerminal ? event.timestamp : null,
        durationMs,
        event,
        startEvent: event.status === 'running' ? event : null,
      });
    } else {
      const startMs = parseMs(existing.startedAt);
      const endMs = parseMs(event.timestamp);
      const computedDuration =
        typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)
          ? event.durationMs
          : startMs !== null && endMs !== null && endMs >= startMs
            ? endMs - startMs
            : existing.durationMs;

      existing.event = event;
      existing.status = event.status;
      existing.stageLabel = event.trace?.stageLabel ?? existing.stageLabel;
      if (isTerminalJournalStatus(event.status)) {
        existing.finishedAt = event.timestamp;
      }
      if (computedDuration !== null) {
        existing.durationMs = computedDuration;
      }
    }
  }

  return order.map((key) => stageMap.get(key)!);
}

function computeLongestPauseMs(stages: ConsolidatedTraceStage[]): number | null {
  const intervals: Array<{ startMs: number; endMs: number }> = [];
  for (const stage of stages) {
    if (stage.stageId === 'agent-execution' || stage.stageId === 'http-request' || stage.stageId === 'subagent-execution') {
      continue;
    }
    const startMs = parseMs(stage.startedAt);
    if (startMs === null) continue;
    let endMs = parseMs(stage.finishedAt);
    if (endMs === null && typeof stage.durationMs === 'number' && Number.isFinite(stage.durationMs)) {
      endMs = startMs + stage.durationMs;
    }
    if (endMs !== null && endMs >= startMs) {
      intervals.push({ startMs, endMs });
    }
  }

  if (intervals.length < 2) return null;
  intervals.sort((a, b) => a.startMs - b.startMs);

  let maxGap = 0;
  let highWaterEnd = intervals[0].endMs;
  for (let i = 1; i < intervals.length; i++) {
    const gap = intervals[i].startMs - highWaterEnd;
    if (gap > maxGap) maxGap = gap;
    if (intervals[i].endMs > highWaterEnd) highWaterEnd = intervals[i].endMs;
  }
  return maxGap;
}

function computeNodeMetrics(
  stages: ConsolidatedTraceStage[],
  children: OperationTreeNode[],
  totalDurationMs: number | null,
): OperationLatencySummary {
  const agentExecStage = [...stages]
    .reverse()
    .find((stage) => stage.stageId === 'agent-execution' && stage.event.trace?.metrics);
  const explicitMetrics = agentExecStage?.event.trace?.metrics;

  let contextPrepSum = 0;
  let hasContextPrep = false;
  let modelSum = 0;
  let hasModel = false;
  let toolsSum = 0;
  let hasTools = false;
  let subagentSum = 0;
  let hasSubagent = false;

  let modelRounds = 0;
  let toolCalls = 0;
  let retryCount = 0;
  let failedStage: string | null = null;

  for (const stage of stages) {
    const stepKind = stage.event.trace?.stepKind;
    const category = stage.event.category;

    if (stepKind === 'context-system' || stepKind === 'context-project') {
      if (typeof stage.durationMs === 'number') {
        contextPrepSum += stage.durationMs;
        hasContextPrep = true;
      }
    } else if (stepKind === 'model-round' || (category === 'model' && stage.stageId !== 'agent-execution')) {
      modelRounds += 1;
      if (typeof stage.durationMs === 'number') {
        modelSum += stage.durationMs;
        hasModel = true;
      }
    } else if (stepKind === 'tool-call' || category === 'tool') {
      toolCalls += 1;
      if (typeof stage.durationMs === 'number') {
        toolsSum += stage.durationMs;
        hasTools = true;
      }
    } else if (stepKind === 'subagent-return' || (category === 'subagent' && stage.stageId === 'subagent-execution')) {
      if (typeof stage.durationMs === 'number') {
        subagentSum += stage.durationMs;
        hasSubagent = true;
      }
    } else if (stepKind === 'retry') {
      retryCount += 1;
    }

    if (stage.status === 'failed' && !failedStage && stage.stageId !== 'agent-execution' && stage.stageId !== 'http-request') {
      failedStage = stage.stageLabel;
    }
  }

  for (const child of children) {
    if (typeof child.durationMs === 'number' && !hasSubagent && child.stages.some((s) => s.event.category === 'subagent')) {
      subagentSum += child.durationMs;
      hasSubagent = true;
    }
    if (!failedStage && child.metrics.failedStage) {
      failedStage = child.metrics.failedStage;
    }
  }

  const longestPauseMs = explicitMetrics?.longestGapMs ?? computeLongestPauseMs(stages);

  return {
    totalDurationMs,
    contextPrepMs: explicitMetrics?.contextPrepMs ?? (hasContextPrep ? contextPrepSum : null),
    modelTotalMs: explicitMetrics?.modelTotalMs ?? (hasModel ? modelSum : null),
    toolsTotalMs: explicitMetrics?.toolsTotalMs ?? (hasTools ? toolsSum : null),
    subagentTotalMs: explicitMetrics?.subagentTotalMs ?? (hasSubagent ? subagentSum : null),
    longestPauseMs: typeof longestPauseMs === 'number' ? longestPauseMs : null,
    modelRounds: explicitMetrics?.modelRounds ?? modelRounds,
    toolCalls: explicitMetrics?.toolCalls ?? toolCalls,
    retryCount: explicitMetrics?.retryCount ?? retryCount,
    failedStage: explicitMetrics?.failedStage ?? failedStage,
  };
}

export function buildCorrelatedOperationTrees(events: AgentJournalEvent[]): OperationTreeNode[] {
  const byOp = new Map<string, AgentJournalEvent[]>();
  for (const event of events) {
    const list = byOp.get(event.operationId);
    if (list) list.push(event);
    else byOp.set(event.operationId, [event]);
  }

  const rawNodes = new Map<string, Omit<OperationTreeNode, 'children' | 'metrics'>>();

  for (const [operationId, opEvents] of byOp.entries()) {
    const stages = consolidateOperationStages(opEvents);
    const sorted = [...opEvents].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];

    const execStage =
      stages.find((s) => s.stageId === 'agent-execution') ??
      stages.find((s) => s.stageId === 'subagent-execution') ??
      stages.find((s) => s.stageId === 'http-request');

    const projectId = sorted.find((e) => typeof e.projectId === 'string' && e.projectId.trim().length > 0)?.projectId;
    const parentOperationId = sorted.find(
      (e) => e.parentOperationId && e.parentOperationId !== operationId,
    )?.parentOperationId;
    const correlationId = sorted.find((e) => e.correlationId)?.correlationId;
    const sessionId = sorted.find((e) => e.sessionId)?.sessionId;
    const messageId = sorted.find((e) => e.messageId)?.messageId;

    const status: AgentJournalStatus = execStage
      ? execStage.status
      : sorted.some((e) => e.status === 'failed')
        ? 'failed'
        : sorted.some((e) => e.status === 'cancelled')
          ? 'cancelled'
          : sorted.some((e) => e.status === 'interrupted')
            ? 'interrupted'
            : getTrulyRunningEvents(opEvents).length > 0
              ? 'running'
              : last.status;

    const hasSeparateStartAndEnd =
      stages.length > 1 ||
      Boolean(execStage?.startEvent && execStage?.finishedAt) ||
      (first.id !== last.id && isTerminalJournalStatus(last.status));
    const startMs = parseMs(execStage?.startedAt ?? first.timestamp);
    const endMs = parseMs(execStage?.finishedAt ?? (isTerminalJournalStatus(last.status) ? last.timestamp : null));
    const durationMs =
      execStage?.durationMs ??
      (stages.length === 1 && typeof stages[0].durationMs === 'number'
        ? stages[0].durationMs
        : hasSeparateStartAndEnd && startMs !== null && endMs !== null && endMs >= startMs
          ? endMs - startMs
          : null);

    rawNodes.set(operationId, {
      operationId,
      ...(projectId ? { projectId } : {}),
      parentOperationId,
      correlationId,
      sessionId,
      messageId,
      title: execStage?.stageLabel ?? first.trace?.stageLabel ?? first.title,
      status,
      startedAt: first.timestamp,
      finishedAt: isTerminalJournalStatus(status) ? last.timestamp : null,
      durationMs,
      stages,
      events: sorted,
    });
  }

  // Link child operations to parent if parent exists and no cycle is created
  const childMap = new Map<string, string[]>();
  const attachedAsChild = new Set<string>();

  const wouldCreateCycle = (childId: string, candidateParentId: string): boolean => {
    let cursor: string | undefined = candidateParentId;
    const visited = new Set<string>([childId]);
    while (cursor) {
      if (visited.has(cursor)) return true;
      visited.add(cursor);
      cursor = rawNodes.get(cursor)?.parentOperationId;
    }
    return false;
  };

  for (const node of rawNodes.values()) {
    const parentId = node.parentOperationId;
    if (parentId && parentId !== node.operationId && rawNodes.has(parentId) && !wouldCreateCycle(node.operationId, parentId)) {
      const list = childMap.get(parentId) ?? [];
      list.push(node.operationId);
      childMap.set(parentId, list);
      attachedAsChild.add(node.operationId);
    }
  }

  const buildNode = (operationId: string, visited: Set<string>): OperationTreeNode => {
    const raw = rawNodes.get(operationId)!;
    const nextVisited = new Set(visited);
    nextVisited.add(operationId);

    const childIds = (childMap.get(operationId) ?? []).filter((cid) => !nextVisited.has(cid));
    const children = childIds
      .map((cid) => buildNode(cid, nextVisited))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));

    const metrics = computeNodeMetrics(raw.stages, children, raw.durationMs);
    return {
      ...raw,
      children,
      metrics,
    };
  };

  const roots: OperationTreeNode[] = [];
  for (const operationId of rawNodes.keys()) {
    if (!attachedAsChild.has(operationId)) {
      roots.push(buildNode(operationId, new Set()));
    }
  }

  roots.sort((a, b) => (b.finishedAt ?? b.startedAt).localeCompare(a.finishedAt ?? a.startedAt));
  return roots;
}

export function findOperationTreeForEvent(
  trees: OperationTreeNode[],
  event: AgentJournalEvent,
): OperationTreeNode | null {
  const matchesNode = (node: OperationTreeNode): boolean => {
    if (node.operationId === event.operationId) return true;
    if (event.correlationId && node.correlationId === event.correlationId) return true;
    return node.children.some(matchesNode);
  };

  return trees.find(matchesNode) ?? null;
}

function resolveTraceInitiator(
  event: AgentJournalEvent,
  startEvent: AgentJournalEvent | null,
  parentNode?: OperationTreeNode,
): string {
  const trace = event.trace ?? startEvent?.trace;
  if (!trace) {
    return event.source || 'Система';
  }
  const actorId = trace.actorId || startEvent?.trace?.actorId;
  const subagentId =
    typeof event.details?.subagentId === 'string' && event.details.subagentId.trim()
      ? event.details.subagentId.trim()
      : undefined;
  const parentIsSubagent =
    trace.operationKind === 'subagent' ||
    Boolean(subagentId) ||
    Boolean(parentNode?.stages.some((s) => s.event.trace?.operationKind === 'subagent' || s.stageId === 'subagent-execution'));

  if (trace.stepKind === 'request-received' || event.source === 'user' || actorId === 'user') {
    return 'Пользователь';
  }
  if (trace.actorType === 'agent') {
    if (trace.stageId === 'agent-execution' || actorId === 'general-agent') {
      return 'Основной агент (General Agent)';
    }
    if (actorId === 'role.dispatcher') {
      return 'Диспетчер команды';
    }
    if (actorId?.startsWith('role.')) {
      return `Роль команды (${actorId.replace(/^role\./, '')})`;
    }
    if (parentIsSubagent || event.category === 'subagent') {
      return `Субагент${actorId ? ` (${actorId})` : subagentId ? ` (${subagentId})` : ''}`;
    }
    return actorId ? `Агент (${actorId})` : 'Агент';
  }
  if (trace.actorType === 'model') {
    const modelSuffix = trace.modelId ? ` (${trace.modelId})` : '';
    if (parentIsSubagent) return `Субагент → Модель${modelSuffix}`;
    if (event.source === 'provider-chat') return `Чат → Модель${modelSuffix}`;
    return `Основной агент → Модель${modelSuffix}`;
  }
  if (trace.actorType === 'tool') {
    const toolTarget = trace.toolName ? ` (${trace.toolName})` : '';
    if (parentIsSubagent) return `Субагент → Инструмент${toolTarget}`;
    return `Основной агент → Инструмент${toolTarget}`;
  }
  if (trace.actorType === 'verification') {
    return `Верификатор${actorId ? ` (${actorId})` : ''}`;
  }
  if (trace.actorType === 'runtime') {
    return actorId && actorId !== 'agent-orchestrator' ? `Ядро (${actorId})` : 'Ядро системы';
  }
  return event.source || 'Система';
}

function collectDetailRequestHints(event: AgentJournalEvent, existingText: string): string[] {
  const details = event.details;
  if (!details) return [];
  const lowerExisting = existingText.toLowerCase();
  const fieldLabels: Array<[string, string]> = [
    ['objective', 'цель'],
    ['command', 'команда'],
    ['path', 'файл'],
    ['query', 'поиск'],
    ['url', 'URL'],
    ['scriptId', 'скрипт'],
  ];
  const hints: string[] = [];
  for (const [key, label] of fieldLabels) {
    const rawVal = details[key];
    if (rawVal === null || rawVal === undefined) continue;
    const strVal = String(rawVal).trim();
    if (!strVal) continue;
    if (lowerExisting.includes(strVal.toLowerCase())) continue;
    hints.push(`${label}: ${strVal}`);
  }
  return hints;
}

export function extractTraceStepDescriptor(
  stageOrEvent: ConsolidatedTraceStage | AgentJournalEvent,
  parentNode?: OperationTreeNode,
): TraceStepDescriptor {
  const isStage = 'startEvent' in stageOrEvent;
  const stage = isStage ? stageOrEvent : null;
  const event = isStage ? stageOrEvent.event : stageOrEvent;
  const startEvent = stage?.startEvent ?? null;
  const startTrace = startEvent?.trace;
  const trace = event.trace ?? startTrace;

  const initiator = resolveTraceInitiator(event, startEvent, parentNode);
  const baseName = stage?.stageLabel ?? trace?.stageLabel ?? event.title;
  let requestName = baseName;
  if (trace?.toolName && !baseName.toLowerCase().includes(trace.toolName.toLowerCase())) {
    requestName = `${baseName} · ${trace.toolName}`;
  } else if (trace?.actorType === 'model' && trace.modelId && !baseName.includes(trace.modelId)) {
    requestName = `${baseName} · ${trace.providerId ? `${trace.providerId} / ` : ''}${trace.modelId}`;
  }

  const requestParts: string[] = [];
  const handoffTarget = trace?.handoffTarget ?? startTrace?.handoffTarget;
  const handoffReason = trace?.handoffReason ?? startTrace?.handoffReason;
  if (handoffTarget || handoffReason) {
    const targetText = handoffTarget ? `Передача ${handoffTarget}` : 'Передача задачи';
    requestParts.push(handoffReason ? `${targetText}: ${handoffReason}` : targetText);
  }

  const inputSummary = (startTrace?.inputSummary || trace?.inputSummary || '').trim();
  if (inputSummary) {
    requestParts.push(inputSummary);
  }

  const combinedSoFar = requestParts.join('; ');
  const detailHints = collectDetailRequestHints(event, combinedSoFar);
  if (detailHints.length > 0) {
    requestParts.push(detailHints.join('; '));
  }

  if (requestParts.length === 0) {
    const startSummary = (startEvent?.summary || '').trim();
    const eventSummary = (event.summary || '').trim();
    if (startSummary && startSummary !== baseName) {
      requestParts.push(startSummary);
    } else if (trace?.stepKind === 'model-round') {
      const cfg = trace.effectiveConfig;
      const cfgParts: string[] = [];
      if (trace.round) cfgParts.push(`раунд ${trace.round}`);
      if (cfg?.contextLimit) cfgParts.push(`окно ${cfg.contextLimit} ток.`);
      if (typeof cfg?.stream === 'boolean') cfgParts.push(cfg.stream ? 'поток SSE' : 'единый ответ');
      if (cfgParts.length > 0) {
        requestParts.push(`Запрос генерации / tool_calls (${cfgParts.join(', ')})`);
      } else if (eventSummary) {
        requestParts.push(eventSummary);
      }
    } else if (eventSummary && eventSummary !== baseName) {
      requestParts.push(eventSummary);
    }
  }

  const expectedOrRequested = requestParts.length > 0 ? requestParts.join(' · ') : null;

  const rawOutput = (trace?.outputSummary || '').trim();
  const rawSummary = (event.summary || '').trim();
  let resultSummary: string | null = null;
  if (rawOutput && rawOutput !== expectedOrRequested) {
    resultSummary = rawOutput;
  } else if (
    isTerminalJournalStatus(event.status) &&
    rawSummary &&
    rawSummary !== expectedOrRequested &&
    rawSummary !== requestName
  ) {
    resultSummary = rawSummary;
  }

  return {
    initiator,
    requestName,
    expectedOrRequested,
    resultSummary,
  };
}

function collectNodeEventsRecursive(node: OperationTreeNode): AgentJournalEvent[] {
  const result = [...node.events];
  for (const child of node.children) {
    result.push(...collectNodeEventsRecursive(child));
  }
  return result;
}

function resolveEffectiveProjectId(node: OperationTreeNode): string | null {
  if (node.projectId && node.projectId.trim()) return node.projectId.trim();
  for (const event of node.events) {
    if (event.projectId && event.projectId.trim()) return event.projectId.trim();
  }
  for (const child of node.children) {
    const nested = resolveEffectiveProjectId(child);
    if (nested) return nested;
  }
  return null;
}

function flattenTreeStepsChronologically(node: OperationTreeNode, depth = 0): TraceTimelineEntry[] {
  type TimelineItem =
    | { kind: 'stage'; sortKey: string; stage: ConsolidatedTraceStage }
    | { kind: 'child'; sortKey: string; child: OperationTreeNode };

  const items: TimelineItem[] = [
    ...node.stages.map((stage) => ({
      kind: 'stage' as const,
      sortKey: stage.startedAt,
      stage,
    })),
    ...node.children.map((child) => ({
      kind: 'child' as const,
      sortKey: child.startedAt,
      child,
    })),
  ];

  items.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  const out: TraceTimelineEntry[] = [];
  for (const item of items) {
    if (item.kind === 'stage') {
      out.push({
        key: item.stage.key,
        operationId: node.operationId,
        depth,
        stage: item.stage,
        descriptor: extractTraceStepDescriptor(item.stage, node),
      });
    } else {
      out.push(...flattenTreeStepsChronologically(item.child, depth + 1));
    }
  }
  return out;
}

function resolveTaskSummaryDescriptor(rootNode: OperationTreeNode, steps: TraceTimelineEntry[]): {
  initiator: string;
  requestedSummary: string | null;
} {
  const requestStage =
    steps.find((step) => step.stage.event.trace?.stepKind === 'request-received') ??
    steps[0];
  const execStage =
    steps.find(
      (step) =>
        step.stage.stageId === 'agent-execution' ||
        step.stage.stageId === 'subagent-execution' ||
        step.stage.stageId === 'http-request',
    ) ?? steps[0];

  const initiator = requestStage?.descriptor.initiator ?? (rootNode.events[0]?.source || 'Система');

  const candidateRequested =
    requestStage?.descriptor.expectedOrRequested ||
    execStage?.descriptor.expectedOrRequested ||
    rootNode.events[0]?.summary ||
    null;

  return {
    initiator,
    requestedSummary: candidateRequested,
  };
}

export function buildProjectTraceBuckets(
  trees: OperationTreeNode[],
  options?: {
    matchingEventIds?: Set<string>;
    requireTraceMetadata?: boolean;
  },
): ProjectTraceBucket[] {
  const bucketMap = new Map<string, ProjectTraceBucket>();

  for (const rootNode of trees) {
    const allEvents = collectNodeEventsRecursive(rootNode);
    if (options?.requireTraceMetadata && !allEvents.some((event) => Boolean(event.trace))) {
      continue;
    }
    if (options?.matchingEventIds) {
      const hasMatch = allEvents.some((event) => options.matchingEventIds!.has(event.id));
      if (!hasMatch) continue;
    }

    const projectId = resolveEffectiveProjectId(rootNode);
    const projectKey = projectId || '__no_project__';
    const steps = flattenTreeStepsChronologically(rootNode, 0);
    const { initiator, requestedSummary } = resolveTaskSummaryDescriptor(rootNode, steps);

    const taskGroup: ProjectTraceTaskGroup = {
      taskId: rootNode.operationId,
      projectId,
      rootNode,
      title: rootNode.title,
      initiator,
      requestedSummary,
      status: rootNode.status,
      startedAt: rootNode.startedAt,
      finishedAt: rootNode.finishedAt,
      durationMs: rootNode.durationMs,
      isRunning: rootNode.status === 'running',
      steps,
    };

    const existingBucket = bucketMap.get(projectKey);
    const taskTimestamp = taskGroup.finishedAt ?? taskGroup.startedAt;
    if (!existingBucket) {
      bucketMap.set(projectKey, {
        projectKey,
        projectId,
        tasks: [taskGroup],
        runningCount: taskGroup.isRunning ? 1 : 0,
        failedCount: taskGroup.status === 'failed' ? 1 : 0,
        latestTimestamp: taskTimestamp,
      });
    } else {
      existingBucket.tasks.push(taskGroup);
      if (taskGroup.isRunning) existingBucket.runningCount += 1;
      if (taskGroup.status === 'failed') existingBucket.failedCount += 1;
      if (taskTimestamp.localeCompare(existingBucket.latestTimestamp) > 0) {
        existingBucket.latestTimestamp = taskTimestamp;
      }
    }
  }

  const buckets = [...bucketMap.values()];
  for (const bucket of buckets) {
    bucket.tasks.sort((a, b) => (b.finishedAt ?? b.startedAt).localeCompare(a.finishedAt ?? a.startedAt));
  }
  buckets.sort((a, b) => b.latestTimestamp.localeCompare(a.latestTimestamp));
  return buckets;
}

