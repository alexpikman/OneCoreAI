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

export function isTerminalJournalStatus(status: AgentJournalStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'interrupted';
}

export function formatTraceDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'неизвестно';
  return ms < 1000 ? `${Math.round(ms)} мс` : `${(ms / 1000).toFixed(2)} с`;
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
