import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BookmarkPlus,
  Bot,
  CheckCircle2,
  Check,
  Clock3,
  Copy,
  Eye,
  FileText,
  FolderOpen,
  History,
  Headphones,
  Loader2,
  Mic,
  Paperclip,
  PanelRight,
  Radio,
  RotateCcw,
  Settings,
  ShieldAlert,
  Sliders,
  Square,
  Save,
  ShieldCheck,
  StickyNote,
  UserCheck,
  Volume2,
  X,
} from 'lucide-react';
import { ONECORE_SLASH_COMMANDS } from '../../data/oneCoreSeed';
import { GENERAL_AGENT_SYSTEM_PROMPT } from '../../data/rolesAndRules';
import { PROJECT_AGENT_INSTRUCTIONS } from '../../data/projectAgentInstructions';
import { buildAgentSystemContext } from '../../utils/agentSystemContext';
import { buildChatModeInstructions, hasAnyModeToolsEnabled, isModeSwitchConfirmation } from '../../../shared/contracts/chatModes';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { apiFetch } from '../../utils/apiFetch';
import { formatAgentResponseAsNote } from '../../utils/agentNoteFormatter';
import { connectAgentJournalStream } from '../../utils/agentJournalStream';
import { SystemTrayControl } from '../layout/SystemTrayControl';
import { useNavigationFacade } from '../../store/facades';
import { isNavigationVisibilityEnabled } from '../../data/navigationVisibility';
import { cn } from '../../utils/cn';
import { grantScopedSideEffectClickApproval } from '../../utils/sideEffectApproval';
import { estimateChatMessagesTokens, estimateTextTokens, recommendContextSize } from '../../utils/tokenEstimator';
import { getUiTokens } from '../../utils/uiStyle';
import { GitDiffViewer } from '../agent/GitDiffViewer';
import { ProjectTaskProposalCard } from '../agent/ProjectTaskProposalCard';
import { MarkdownLite } from '../agent/MarkdownLite';
import { TerminalBlock } from '../agent/TerminalBlock';
import { ModelMascot } from '../agent/ModelMascot';
import type { AgentJournalEvent, ChatAttachment } from '../../types/onecore';
import { hexToRgba } from '../../../shared/contracts/chatModes';

const QUICK_PROMPTS = [
  '/search function',
  '/git status',
  '/run ls -la',
  '/web документация TypeScript',
  '/undo',
];

interface AgentJournalActivityOperation {
  id: string;
  category: AgentJournalEvent['category'];
  title: string;
  toolName: string;
  status: AgentJournalEvent['status'];
  timestamp: string;
  events: AgentJournalEvent[];
}

interface AgentJournalActivityGroup {
  id: string;
  title: string;
  summary: string;
  status: AgentJournalEvent['status'];
  timestamp: string;
  operationCount: number;
  events: AgentJournalEvent[];
}

function buildSessionContinuationSummary(messages: Array<{ id: string; role: 'user' | 'assistant'; content: string; isStreaming?: boolean }>): string {
  const usable = messages.filter((message) =>
    !message.isStreaming &&
    message.content.trim() &&
    !/<<<?TOOLCALL|<tool_call>/i.test(message.content),
  );
  if (usable.length === 0) return '';

  const clip = (value: string, maxLength: number) => {
    const normalized = value.replace(/\s+/g, ' ').trim();
    return normalized.length > maxLength ? `${normalized.slice(0, maxLength).trimEnd()}…` : normalized;
  };
  const firstUserMessage = usable.find((message) => message.role === 'user');
  const decisionMessages = usable
    .filter((message) =>
      message.role === 'user' &&
      /(?:важно|требован|ограничен|решил|соглас|разрешаю|запрещ|не менять|не трогать|только main|только в|должен|необходимо|обязательно|предпочитаю)/i.test(message.content),
    )
    .slice(-8);
  const recentMessages = usable.slice(-10);
  const sections: string[] = [];

  if (firstUserMessage) {
    sections.push(`### Исходная цель\n${clip(firstUserMessage.content, 1400)}`);
  }
  if (decisionMessages.length > 0) {
    sections.push(
      `### Важные требования и решения\n${decisionMessages
        .map((message) => `- Пользователь: ${clip(message.content, 650)}`)
        .join('\n')}`,
    );
  }
  sections.push(
    `### Последние сообщения\n${recentMessages
      .map((message) => `- ${message.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${clip(message.content, 850)}`)
      .join('\n')}`,
  );
  sections.push('Сохраняй эти цели, решения и ограничения. Если деталей недостаточно, уточни их; исходная сессия сохранена и остаётся доступной.');
  return sections.join('\n\n').slice(0, 12000);
}

function formatActivityCount(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  const word = mod10 === 1 && mod100 !== 11 ? one : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
  return String(count) + ' ' + word;
}

function formatActivityDuration(durationMs: number): string {
  const totalSeconds = Math.floor(Math.max(0, durationMs) / 1000);
  if (totalSeconds < 60) return `${totalSeconds} с`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds ? `${minutes} мин ${seconds} с` : `${minutes} мин`;
}

export function groupAgentJournalEvents(events: AgentJournalEvent[]): AgentJournalActivityGroup[] {
  const operationMap = new Map<string, AgentJournalActivityOperation>();
  for (const event of events) {
    const stageKey = event.trace?.stageId ? event.category + ':' + event.trace.stageId : event.id;
    const existing = operationMap.get(stageKey);
    if (existing) {
      existing.events.push(event);
      if (event.timestamp >= existing.timestamp) {
        existing.status = event.status;
        existing.title = event.title || existing.title;
        existing.timestamp = event.timestamp;
      }
    } else {
      operationMap.set(stageKey, {
        id: stageKey,
        category: event.category,
        title: event.title,
        toolName: event.trace?.toolName || (typeof event.details?.tool === 'string' ? event.details.tool : event.title),
        status: event.status,
        timestamp: event.timestamp,
        events: [event],
      });
    }
  }

  const operations = [...operationMap.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const hasModelRequests = operations.some((operation) => operation.category === 'model');
  const projectReadTools = new Set(['read_project_file', 'list_project_files', 'search_project_code']);
  const knowledgeReadTools = new Set(['read_knowledge_document', 'list_knowledge_documents']);
  const hasProjectReads = operations.some((operation) => operation.category === 'tool' && projectReadTools.has(operation.toolName));
  const hasKnowledgeReads = operations.some((operation) => operation.category === 'tool' && knowledgeReadTools.has(operation.toolName));
  const groups = new Map<string, AgentJournalActivityOperation[]>();

  for (const operation of operations) {
    const toolName = operation.toolName;
    let groupId: string;
    if (hasModelRequests && hasProjectReads && (
      operation.category === 'model' ||
      (operation.category === 'tool' && projectReadTools.has(toolName))
    )) {
      groupId = 'project-analysis';
    } else if (hasModelRequests && hasKnowledgeReads && (
      operation.category === 'model' ||
      (operation.category === 'tool' && knowledgeReadTools.has(toolName))
    )) {
      groupId = 'knowledge-analysis';
    } else if (operation.category === 'model') {
      groupId = 'model-requests';
    } else if (operation.category === 'tool' && ['write_project_file', 'edit_project_file', 'delete_project_file'].includes(toolName)) {
      groupId = 'project-changes';
    } else if (operation.category === 'tool' && ['run_project_command', 'run_command'].includes(toolName)) {
      groupId = 'project-commands';
    } else if (operation.category === 'tool') {
      groupId = 'tool:' + toolName;
    } else {
      groupId = operation.category + ':' + operation.title;
    }
    const group = groups.get(groupId) ?? [];
    group.push(operation);
    groups.set(groupId, group);
  }

  const toolLabels: Record<string, string> = {
    read_project_file: 'Чтение файлов проекта',
    list_project_files: 'Изучение структуры проекта',
    search_project_code: 'Поиск по коду проекта',
    read_knowledge_document: 'Чтение регламентов и знаний',
    list_knowledge_documents: 'Поиск документов знаний',
    write_project_file: 'Запись файлов проекта',
    edit_project_file: 'Изменение файлов проекта',
    delete_project_file: 'Удаление файлов проекта',
    run_project_command: 'Выполнение команд проекта',
    run_command: 'Выполнение команд',
  };

  return [...groups.entries()].map(([id, items]) => {
    const rawEvents = items.flatMap((item) => item.events).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const failed = items.some((item) => item.status === 'failed' || item.status === 'interrupted');
    const cancelled = !failed && items.some((item) => item.status === 'cancelled');
    const running = !failed && !cancelled && items.some((item) => item.status === 'running');
    const status: AgentJournalEvent['status'] = failed ? 'failed' : cancelled ? 'cancelled' : running ? 'running' : 'completed';
    const modelCount = items.filter((item) => item.category === 'model').length;
    const toolCounts = new Map<string, number>();
    for (const item of items) {
      if (item.category === 'tool') toolCounts.set(item.toolName, (toolCounts.get(item.toolName) ?? 0) + 1);
    }
    let title = items[0]?.title || 'Действие агента';
    let summary = '';
    if (id === 'project-analysis') {
      title = 'Изучение проекта';
      const parts: string[] = [];
      if (modelCount) parts.push(formatActivityCount(modelCount, 'запрос модели', 'запроса модели', 'запросов модели'));
      const readCount = toolCounts.get('read_project_file') ?? 0;
      if (readCount) parts.push(formatActivityCount(readCount, 'обращение к чтению файлов', 'обращения к чтению файлов', 'обращений к чтению файлов'));
      const listCount = toolCounts.get('list_project_files') ?? 0;
      if (listCount) parts.push(formatActivityCount(listCount, 'просмотр структуры', 'просмотра структуры', 'просмотров структуры'));
      const searchCount = toolCounts.get('search_project_code') ?? 0;
      if (searchCount) parts.push(formatActivityCount(searchCount, 'поиск', 'поиска', 'поисков'));
      summary = parts.join(' · ');
    } else if (id === 'knowledge-analysis') {
      title = 'Изучение базы знаний';
      const knowledgeCount = (toolCounts.get('read_knowledge_document') ?? 0) + (toolCounts.get('list_knowledge_documents') ?? 0);
      const parts: string[] = [];
      if (modelCount) parts.push(formatActivityCount(modelCount, 'запрос модели', 'запроса модели', 'запросов модели'));
      if (knowledgeCount) parts.push(formatActivityCount(knowledgeCount, 'обращение к базе знаний', 'обращения к базе знаний', 'обращений к базе знаний'));
      summary = parts.join(' · ');
    } else if (id === 'model-requests') {
      title = 'Обращения к модели';
      summary = formatActivityCount(modelCount, 'запрос', 'запроса', 'запросов');
    } else if (id === 'project-changes') {
      title = 'Изменение файлов проекта';
      summary = formatActivityCount(items.length, 'операция', 'операции', 'операций');
    } else if (id === 'project-commands') {
      title = 'Выполнение команд';
      summary = formatActivityCount(items.length, 'команда', 'команды', 'команд');
    } else if (id.startsWith('tool:')) {
      const toolName = id.slice(5);
      title = toolLabels[toolName] || toolName || title;
      summary = formatActivityCount(items.length, 'вызов', 'вызова', 'вызовов');
    } else {
      summary = items.length > 1 ? formatActivityCount(items.length, 'операция', 'операции', 'операций') : items[0]?.events.at(-1)?.summary || '';
    }
    return {
      id,
      title,
      summary,
      status,
      timestamp: rawEvents[0]?.timestamp ?? items[0]?.timestamp ?? '',
      operationCount: items.length,
      events: rawEvents,
    };
  }).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

interface CenterAgentPaneProps {
  onToggleInspector?: () => void;
  mobileInspectorOpen?: boolean;
}

export const CenterAgentPane: React.FC<CenterAgentPaneProps> = ({ onToggleInspector, mobileInspectorOpen = false }) => {
  const { navigationVisibility } = useNavigationFacade();
  const showMonitor = isNavigationVisibilityEnabled(navigationVisibility, 'right.quick-actions.tray');
  const {
    projects,
    activeProjectId,
    selectFile,
    createOrWriteProjectFile,
    sessions,
    activeSessionId,
    centerPaneMode,
    setCenterPaneMode,
    agentMode,
    chatModesConfig,
    generalAgentConfig,
    projectWorkspace,
    llamaOptimization,
    confirmCriticalAction,
    rejectCriticalAction,
    files,
    selectedFilePath,
    projectFileLoading,
    projectFileError,
    checkpoints,
    sendPrompt,
    continueInNewSession,
    cancelActiveChat,
    canCancelActiveChat,
    applyDiff,
    rejectDiff,
    applyProjectTaskProposal,
    rejectProjectTaskProposal,
    runCommand,
    skipCommand,
    diagnoseCommandError,
    rollbackToCheckpoint,
    localModels,
    activeModelId,
    serverStatus,
    inferenceSettings,
    includeProjectTree,
    includeTerminalOutput,
    chatVisibility,
    uiStyle,
    freeProviders,
    activeProviderId,
    roles,
    activeRoleId,
    enabledRoleIds,
    agentActivity,
    modelSource,
    tokensPerSec,
    tokenBudget,
    memoryDocs,
    skills,
    directives,
    openContextBudgetModal,
    applyContextSizeAndRestartIfNeeded,
    setActiveTab,
    setSettingsSection,
    setSystemSection,
    learnSkillFromMessage,
    saveMessageToNote,
    voiceConfig,
    voiceState,
    voiceError,
    voiceInputLevel,
    voiceRuntimeProbe,
    voiceServerBusy,
    refreshVoiceRuntimeProbe,
    connectVoiceToProject,
    toggleVoiceMode,
    startVoiceRecording,
    stopVoiceRecordingAndTranscribe,
    cancelVoiceRecording,
    speakText,
    stopSpeaking,
    clearVoiceError,
    occPresentation,
  } = useOneCoreStore();

  const authorityMode = generalAgentConfig.authorityMode ?? 'god';
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  const tokens = getUiTokens(uiStyle);
  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [editingFile, setEditingFile] = useState(false);
  const [fileDraft, setFileDraft] = useState('');
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [savingNoteMessageId, setSavingNoteMessageId] = useState<string | null>(null);
  const [noteSaveErrors, setNoteSaveErrors] = useState<Record<string, string>>({});
  const [savingSkillMessageId, setSavingSkillMessageId] = useState<string | null>(null);
  const [skillSaveErrors, setSkillSaveErrors] = useState<Record<string, string>>({});
  const [fileSaveMsg, setFileSaveMsg] = useState<string | null>(null);
  const [journalEvents, setJournalEvents] = useState<AgentJournalEvent[]>([]);

  const copyMessage = (messageId: string, content: string) => {
    void navigator.clipboard?.writeText(content);
    setCopiedMessageId(messageId);
    window.setTimeout(() => {
      setCopiedMessageId((current) => current === messageId ? null : current);
    }, 1600);
  };
  const repeatMessage = (content: string) => {
    if (serverStatus === 'generating') return;
    userScrolledUpRef.current = false;
    void sendPrompt(content, { sessionId: activeSessionId });
  };

  const streamEndRef = useRef<HTMLDivElement>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatNavigatorRef = useRef<HTMLElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const userScrolledUpRef = useRef(false);
  const isProgrammaticScrollRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const prevSessionIdRef = useRef(activeSessionId);
  const prevLastUserMsgIdRef = useRef<string | undefined>(undefined);
  const [activeChatMessageIndex, setActiveChatMessageIndex] = useState(0);
  const [expandedActivityIds, setExpandedActivityIds] = useState<Record<string, boolean>>({});

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;
  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const chatMessages = activeSession?.messages ?? [];
  const selectedFile = files.find((f) => f.path === selectedFilePath);
  const activeModel = localModels.find((m) => m.id === activeModelId);
  const activeProvider =
    freeProviders.find((p) => p.id === activeProviderId) ?? freeProviders[0];
  const activeRole = enabledRoleIds.length > 0 ? roles.find((role) => role.id === activeRoleId) : undefined;
  const activeModelName =
    modelSource === 'llama-server' && activeModel ? activeModel.filename : activeProvider.selectedModel;
  const latestCheckpoint = checkpoints[0];
  const liveContextMetrics = useMemo(() => {
    const modePolicy = chatModesConfig.modes[agentMode];
    const isLocalLlamaRequest = activeProvider.kind === 'llama-cpp';
    const modeHasTools = hasAnyModeToolsEnabled(modePolicy);
    const useGeneralToolRuntime = modeHasTools && (Boolean(activeProject) || authorityMode === 'profi');
    const includeProjectRuntime = useGeneralToolRuntime && modePolicy.contextBlocks.project && (
      modePolicy.tools.listAndSearchFiles ||
      modePolicy.tools.readProjectFiles ||
      modePolicy.tools.openProjectFiles ||
      modePolicy.tools.runAgentScripts
    );
    const systemText = buildAgentSystemContext({
      baseSystemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
      generalAgentConfig,
      enabledRoles: roles.filter((role) => enabledRoleIds.includes(role.id)),
      directives,
      project: activeProject,
      projectAgentInstructions: PROJECT_AGENT_INSTRUCTIONS,
      projectWorkspace,
      projectFiles: files,
      memoryDocs,
      activeSkills: skills.filter((skill) => skill.enabled),
      useDirectGeneralChat: false,
      useGeneralToolRuntime,
      includeToolSchemas: useGeneralToolRuntime && modeHasTools,
      includeProjectRuntime,
      compactLocal: isLocalLlamaRequest && llamaOptimization.compactPromptForLocal,
      includeSkills: !isLocalLlamaRequest || llamaOptimization.includeSkillsInLocalPrompt,
      modeInstructions: buildChatModeInstructions(agentMode, modePolicy),
      contextBlocks: modePolicy.contextBlocks,
    });
    const systemTokens = estimateTextTokens(systemText);

    const projectContextEnabled = Boolean(activeProject && modePolicy.contextBlocks.project);
    const inContextFilesTokens = projectContextEnabled
      ? files.filter((file) => file.inContext).reduce((sum, file) => sum + file.tokensEstimate, 0)
      : 0;
    const autoProjectTokens = projectContextEnabled
      ? Math.ceil(tokenBudget.maxInitialContextChars / 3.2)
      : 0;
    const filesTokens = projectContextEnabled
      ? Math.max(inContextFilesTokens, autoProjectTokens) +
        (includeProjectTree ? 180 : 0) +
        (includeTerminalOutput ? 120 : 0)
      : 0;

    const historyMsgs = chatMessages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .slice(-tokenBudget.maxHistoryMessages)
      .map((message) => ({ role: message.role, content: message.content }));
    const historyTokens = estimateChatMessagesTokens(historyMsgs);
    const draftAttachmentsText = attachments.map((attachment) => attachment.content).join('\n');
    const draftTokens = estimateTextTokens(`${input}\n${draftAttachmentsText}`);
    const toolSchemaTokens = useGeneralToolRuntime ? 1800 : 0;
    const totalTokens = systemTokens + filesTokens + historyTokens + draftTokens + toolSchemaTokens;
    const maxTokens = Math.max(1, inferenceSettings.contextSize);
    const pct = Math.round((totalTokens / maxTokens) * 100);
    const isCritical95 = pct >= 95 || totalTokens + tokenBudget.responseReserveTokens > maxTokens;
    const isRed90 = !isCritical95 && pct >= 90;
    const isOrange75 = !isCritical95 && !isRed90 && pct >= 75;
    return { totalTokens, maxTokens, pct, isCritical95, isRed90, isOrange75 };
  }, [
    agentMode,
    chatModesConfig.modes,
    activeProvider.kind,
    activeProject,
    generalAgentConfig,
    projectWorkspace,
    roles,
    enabledRoleIds,
    directives,
    files,
    memoryDocs,
    skills,
    llamaOptimization,
    tokenBudget.maxInitialContextChars,
    tokenBudget.maxHistoryMessages,
    tokenBudget.responseReserveTokens,
    includeProjectTree,
    includeTerminalOutput,
    chatMessages,
    attachments,
    input,
    authorityMode,
    inferenceSettings.contextSize,
  ]);
  const continuationSummary = useMemo(() => buildSessionContinuationSummary(chatMessages), [chatMessages]);
  const includedTokens = liveContextMetrics.totalTokens;
  const ctxPct = liveContextMetrics.pct;

  const showSlashPopup = input.startsWith('/') && !input.includes(' ');
  const matchingSlash = ONECORE_SLASH_COMMANDS.filter((c) =>
    c.command.startsWith(input.toLowerCase()),
  );

  const updateActiveChatMessage = () => {
    const scrollElement = chatScrollRef.current;
    if (!scrollElement) return;
    const top = scrollElement.getBoundingClientRect().top + 24;
    const visibleMessage = Array.from(
      scrollElement.querySelectorAll<HTMLElement>('[data-chat-message-index]'),
    ).find((element) => element.getBoundingClientRect().bottom > top);
    if (visibleMessage) {
      setActiveChatMessageIndex(Number(visibleMessage.dataset.chatMessageIndex));
    }
  };

  const navigateToChatMessage = (index: number) => {
    const scrollElement = chatScrollRef.current;
    const messageElement = scrollElement?.querySelector<HTMLElement>(
      `[data-chat-message-index="${index}"]`,
    );
    if (!scrollElement || !messageElement) return;
    const top =
      messageElement.getBoundingClientRect().top -
      scrollElement.getBoundingClientRect().top +
      scrollElement.scrollTop;
    scrollElement.scrollTo({ top, behavior: 'smooth' });
    setActiveChatMessageIndex(index);
  };

  useEffect(() => {
    let active = true;
    const mergeEvent = (event: AgentJournalEvent) => {
      setJournalEvents((current) => {
        const merged = new Map(current.map((item) => [item.id, item]));
        merged.set(event.id, event);
        return [...merged.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      });
    };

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
            const merged = new Map(data.events!.map((event) => [event.id, event]));
            current.forEach((event) => merged.set(event.id, event));
            return [...merged.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
          });
        })
        .catch(() => undefined);

    void syncJournal();

    const disconnectStream = connectAgentJournalStream({
      onEvent: (event) => {
        if (active) mergeEvent(event);
      },
      onReconnectSync: () => syncJournal(),
    });

    return () => {
      active = false;
      controller.abort();
      disconnectStream();
    };
  }, []);

  useEffect(() => {
    setEditingFile(false);
    setFileSaveMsg(null);
    if (selectedFile) {
      setFileDraft(selectedFile.content);
    }
  }, [selectedFilePath, selectedFile?.content]);

  const initialVoiceProbeRequestedRef = useRef(false);
  useEffect(() => {
    if (!voiceRuntimeProbe && !initialVoiceProbeRequestedRef.current) {
      initialVoiceProbeRequestedRef.current = true;
      void refreshVoiceRuntimeProbe();
    }
  }, [voiceRuntimeProbe, refreshVoiceRuntimeProbe]);

  useEffect(() => {
    if (voiceState !== 'speaking') {
      setSpeakingMessageId(null);
    }
  }, [voiceState]);

  const isChatNearBottom = (el: HTMLElement, threshold = 48) =>
    el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;

  const scrollChatToBottom = (behavior: ScrollBehavior = 'auto') => {
    const el = chatScrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (behavior === 'auto') {
      el.scrollTop = targetTop;
      lastScrollTopRef.current = el.scrollTop;
      requestAnimationFrame(() => {
        isProgrammaticScrollRef.current = false;
        lastScrollTopRef.current = el.scrollTop;
      });
    } else {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
      window.setTimeout(() => {
        isProgrammaticScrollRef.current = false;
        lastScrollTopRef.current = el.scrollTop;
      }, 260);
    }
  };

  const scrollToMessageIndicator = (messageId: string) => {
    const container = chatScrollRef.current;
    if (!container) return;
    const target =
      container.querySelector<HTMLElement>(`[data-active-activity-indicator="${messageId}"]`) ??
      container.querySelector<HTMLElement>(`[data-chat-message-id="${messageId}"]`);
    if (!target) {
      scrollChatToBottom('smooth');
      return;
    }
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const bottomPadding = 24;
    const deltaDown = targetRect.bottom + bottomPadding - containerRect.bottom;
    const deltaUp = targetRect.top - 16 - containerRect.top;
    if (deltaDown > 0 || deltaUp < 0) {
      const nextTop =
        deltaDown > 0
          ? container.scrollTop + deltaDown
          : container.scrollTop + deltaUp;
      isProgrammaticScrollRef.current = true;
      container.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
      window.setTimeout(() => {
        isProgrammaticScrollRef.current = false;
        lastScrollTopRef.current = container.scrollTop;
      }, 260);
    }
  };

  const handleChatWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.deltaY < 0) {
      userScrolledUpRef.current = true;
      isProgrammaticScrollRef.current = false;
    }
  };

  const handleChatScroll = () => {
    updateActiveChatMessage();
    const el = chatScrollRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    if (!isProgrammaticScrollRef.current) {
      if (isChatNearBottom(el)) {
        userScrolledUpRef.current = false;
      } else if (currentTop < lastScrollTopRef.current - 2) {
        userScrolledUpRef.current = true;
      }
    }
    lastScrollTopRef.current = currentTop;
  };

  const toggleMessageActivity = (messageId: string, isActive: boolean) => {
    const nextOpen = !expandedActivityIds[messageId];
    setExpandedActivityIds((prev) => ({ ...prev, [messageId]: nextOpen }));
    if (nextOpen && isActive) {
      if (chatMessages.at(-1)?.id === messageId) {
        userScrolledUpRef.current = false;
      }
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          scrollToMessageIndicator(messageId);
        });
      });
    }
  };

  const lastMessage = chatMessages.at(-1);
  const lastUserMessageId = [...chatMessages].reverse().find((m) => m.role === 'user')?.id;
  const lastMessageActivityCount = lastMessage && lastMessage.role === 'assistant'
    ? journalEvents.filter((event) =>
        event.messageId === lastMessage.id ||
        (Boolean(lastMessage.operationId) &&
          (event.operationId === lastMessage.operationId || event.parentOperationId === lastMessage.operationId)),
      ).length
    : 0;

  useEffect(() => {
    const sessionChanged = prevSessionIdRef.current !== activeSessionId;
    const userSubmittedNewMsg =
      Boolean(lastUserMessageId) && prevLastUserMsgIdRef.current !== lastUserMessageId;
    prevSessionIdRef.current = activeSessionId;
    prevLastUserMsgIdRef.current = lastUserMessageId;

    if (sessionChanged || userSubmittedNewMsg) {
      userScrolledUpRef.current = false;
    }
    if (userScrolledUpRef.current) return;

    const rafId = requestAnimationFrame(() => {
      if (!userScrolledUpRef.current) {
        scrollChatToBottom('auto');
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [
    activeSessionId,
    chatMessages.length,
    lastUserMessageId,
    lastMessage?.id,
    lastMessage?.content,
    lastMessage?.isStreaming,
    lastMessage?.diagnostic?.errorId,
    lastMessage?.diff?.id,
    lastMessage?.command?.id,
    lastMessage?.criticalConfirmations?.length,
    agentActivity,
    lastMessageActivityCount,
  ]);

  useEffect(() => {
    setActiveChatMessageIndex(Math.max(0, chatMessages.length - 1));
  }, [activeSessionId, chatMessages.length]);

  useEffect(() => {
    chatNavigatorRef.current
      ?.querySelector('[aria-current="location"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [activeChatMessageIndex]);

  const handleFilesSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(event.target.files ?? []).slice(0, 5);
    event.target.value = '';
    if (fileList.length === 0) return;

    const loaded = await Promise.all(
      fileList.map(async (file): Promise<ChatAttachment> => {
        const isLikelyBinary =
          file.size > 256 * 1024 ||
          /^(image|audio|video|application\/(zip|pdf|octet-stream))/i.test(file.type);
        if (isLikelyBinary) {
          return {
            id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            size: file.size,
            mimeType: file.type || 'application/octet-stream',
            content: '',
            isBinary: true,
          };
        }
        const text = await file.text();
        const hasNullByte = text.includes('\u0000');
        return {
          id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          size: file.size,
          mimeType: file.type || 'text/plain',
          content: hasNullByte ? '' : text.slice(0, 24000),
          isBinary: hasNullByte,
        };
      }),
    );

    setAttachments((prev) => [...prev, ...loaded].slice(0, 5));
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if ((!input.trim() && attachments.length === 0) || serverStatus === 'generating') return;
    userScrolledUpRef.current = false;
    void sendPrompt(input, { attachments });
    setInput('');
    setAttachments([]);
  };

  const handleMicClick = async () => {
    if (voiceState === 'transcribing') return;
    if (voiceState === 'speaking') {
      stopSpeaking();
      return;
    }
    if (voiceState === 'recording') {
      const result = await stopVoiceRecordingAndTranscribe();
      if (result.ok && result.text) {
        if (voiceConfig.autoSendTranscript && serverStatus !== 'generating') {
          void sendPrompt(result.text, { attachments });
          setAttachments([]);
        } else {
          setInput((prev) => (prev.trim() ? `${prev.trimEnd()} ${result.text}` : result.text!));
        }
      }
      return;
    }
    if (voiceState === 'error') {
      clearVoiceError();
    }
    await startVoiceRecording();
  };

  const openVoiceSettings = () => {
    setSettingsSection('voice');
    setActiveTab('settings');
  };

  const handleSaveEditedFile = async () => {
    if (!selectedFile) return;
    const res = await createOrWriteProjectFile(
      selectedFile.path,
      fileDraft,
      `Ручное редактирование ${selectedFile.path}`,
      selectedFile.sha256 ?? null,
    );
    if (res.ok) {
      setEditingFile(false);
      setFileSaveMsg('Сохранено на диск');
    } else {
      setFileSaveMsg(res.error || 'Ошибка записи');
    }
  };

  return (
    <section className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
      {centerPaneMode === 'chat' && onToggleInspector && (
        <div className="flex h-9 shrink-0 items-center justify-end border-b border-zinc-200 px-3 dark:border-zinc-800 lg:hidden">
          <button
            type="button"
            onClick={onToggleInspector}
            aria-expanded={mobileInspectorOpen}
            aria-controls="chat-right-inspector"
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <PanelRight className="h-3.5 w-3.5" />
            Панели
          </button>
        </div>
      )}
      {/* Task Banner */}
      {chatVisibility.showTaskBanner && centerPaneMode === 'chat' && (
        <div className={cn('h-12 px-4 py-2 border rounded-t-xl text-xs flex flex-wrap items-center justify-between gap-2', tokens.taskBannerBg)}>
          <div className="flex items-center gap-1 min-w-0">
            <span className="font-mono text-[12px] text-zinc-500 dark:text-zinc-400 shrink-0">
              {uiStyle === 'cyber-terminal' ? '> PROJECT:' : 'Проект:'}
            </span>
            {activeProject ? (
              <div className="min-w-0 inline-flex items-center gap-1.5">
                <span className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                  {activeProject.name}
                </span>
                {showMonitor && <SystemTrayControl />}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('onecore:open-project-modal'))}
                className="text-amber-600 dark:text-amber-400 hover:underline font-medium inline-flex items-center gap-1"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Не подключена папка — выбрать проект</span>
              </button>
            )}
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums text-right">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('onecore:open-model-switcher'))}
              className="hover:text-blue-500 transition-colors truncate max-w-[220px]"
              title="Переключить модель"
            >
              {activeModelName || 'Модель не выбрана'}
            </button>
            <span>·</span>
            <button
              type="button"
              onClick={() => {
                openContextBudgetModal({
                  reason: 'manual',
                  pendingPrompt: input,
                  pendingAttachments: attachments,
                });
              }}
              title="Нажмите, чтобы настроить контекст, ползунки или открыть историю токенов"
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums transition-colors',
                liveContextMetrics.isCritical95 || liveContextMetrics.isRed90
                  ? 'border-rose-500/60 bg-rose-500/10 text-rose-700 dark:text-rose-300 font-semibold'
                  : liveContextMetrics.isOrange75
                    ? 'border-orange-500/60 bg-orange-500/10 text-orange-700 dark:text-orange-300 font-semibold'
                    : 'border-transparent hover:border-zinc-300 dark:hover:border-zinc-700 text-zinc-600 dark:text-zinc-300',
              )}
            >
              {(liveContextMetrics.isCritical95 || liveContextMetrics.isRed90) && (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              {liveContextMetrics.isOrange75 && (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{tokensPerSec} tok/s</span>
              <span>·</span>
              <span>
                {includedTokens} / {inferenceSettings.contextSize} ({ctxPct}%)
              </span>
            </button>
          </div>
        </div>
      )}

      {chatVisibility.showTaskBanner && centerPaneMode === 'chat' && (liveContextMetrics.isOrange75 || liveContextMetrics.isRed90 || liveContextMetrics.isCritical95) && (
        <div
          role="alert"
          className="border-b border-rose-200 bg-rose-50/90 px-4 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <span className="font-medium">
              {liveContextMetrics.isCritical95
                ? `Критическая загрузка контекста ${ctxPct}% (${includedTokens} / ${inferenceSettings.contextSize}): возможна ошибка exceed_context_size_error или неполный ответ.`
                : liveContextMetrics.isRed90
                  ? `Предупреждение: контекст заполнен на ${ctxPct}% (${includedTokens} / ${inferenceSettings.contextSize}). Место для ответа ограничено.`
                  : `Контекст заполнен на ${ctxPct}% (${includedTokens} / ${inferenceSettings.contextSize}). Подготовьте продолжение в новом чате, чтобы не потерять ход работы.`}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {continuationSummary && (
              <button
                type="button"
                disabled={serverStatus === 'generating'}
                onClick={() => continueInNewSession(continuationSummary)}
                title="Создать новый чат с кратким контекстом текущего разговора; исходный чат останется без изменений"
                className="inline-flex h-7 items-center gap-1 rounded-md bg-rose-600 px-2.5 text-[11px] font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                <span>Продолжить в новом чате</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                openContextBudgetModal({
                  reason: liveContextMetrics.isCritical95 ? 'preflight-95' : 'manual',
                  pendingPrompt: input,
                  pendingAttachments: attachments,
                })
              }
              className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 text-[11px] font-medium text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:bg-zinc-900 dark:text-rose-200 dark:hover:bg-rose-950/60"
            >
              <Sliders className="h-3 w-3" />
              <span>Сократить контекст</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const neededLimit = recommendContextSize(
                  includedTokens + tokenBudget.responseReserveTokens,
                );
                const nextLimit = Math.min(
                  262144,
                  Math.max(neededLimit, inferenceSettings.contextSize + 8192),
                );
                void applyContextSizeAndRestartIfNeeded(nextLimit);
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-rose-600 px-2.5 text-[11px] font-semibold text-white hover:bg-rose-500"
            >
              <span>Увеличить окно заранее</span>
            </button>
            <button
              type="button"
              onClick={() => {
                openContextBudgetModal({ reason: 'manual', pendingPrompt: input, pendingAttachments: attachments });
                window.dispatchEvent(new CustomEvent('onecore:open-token-history'));
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-300/70 px-2 text-[11px] font-medium text-rose-700 hover:bg-rose-100/70 dark:border-rose-800/70 dark:text-rose-300"
            >
              <History className="h-3 w-3" />
              <span>История токенов</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSystemSection('tokens');
                setActiveTab('system');
              }}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-rose-300/70 px-2 text-[11px] font-medium text-rose-700 hover:bg-rose-100/70 dark:border-rose-800/70 dark:text-rose-300"
            >
              <Settings className="h-3 w-3" />
              <span>Настройки</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content Area: Chat OR Real File Preview/Editor */}
      {centerPaneMode === 'file' ? (selectedFile ? (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="px-4 py-2 border-b border-zinc-200 dark:border-zinc-800/80 bg-zinc-50/50 dark:bg-zinc-900/40 flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
              <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate">
                {selectedFile.path}
              </span>
              <span className="text-zinc-400">·</span>
              <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                ~{selectedFile.tokensEstimate} tok
              </span>
              {fileSaveMsg && (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  · {fileSaveMsg}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {editingFile ? (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingFile(false);
                      setFileDraft(selectedFile.content);
                    }}
                    className="px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300"
                  >
                    Отмена
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveEditedFile()}
                    className="px-2.5 py-1 rounded bg-blue-600 text-white font-medium inline-flex items-center gap-1"
                  >
                    <Save className="w-3 h-3" />
                    <span>Сохранить на диск</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setFileDraft(selectedFile.content);
                    setEditingFile(true);
                  }}
                  className="px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-blue-500"
                >
                  Редактировать
                </button>
              )}
              <button
                type="button"
                onClick={() => setCenterPaneMode('chat')}
                className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
              >
                Вернуться в чат
              </button>
            </div>
          </div>

          {editingFile ? (
            <textarea
              value={fileDraft}
              onChange={(e) => setFileDraft(e.target.value)}
              className="flex-1 w-full p-4 font-mono text-xs leading-6 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 resize-none focus:outline-none"
            />
          ) : (
            <div className="flex-1 overflow-auto p-4 font-mono text-xs leading-6">
              {selectedFile.content.split('\n').map((line, idx) => (
                <div key={idx} className="flex">
                  <span className="w-10 pr-3 text-right select-none text-zinc-400 dark:text-zinc-600 tabular-nums shrink-0">
                    {idx + 1}
                  </span>
                  <pre className="whitespace-pre text-zinc-800 dark:text-zinc-200">{line}</pre>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center p-6 text-sm text-zinc-500">
          {projectFileLoading ? 'Открываю файл…' : projectFileError || 'Файл не выбран'}
        </div>
      )) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {chatMessages.length > 0 && (
            <nav
              ref={chatNavigatorRef}
              aria-label="Навигация по сообщениям чата"
              className="w-7 shrink-0 border-r border-slate-200/80 bg-transparent dark:border-zinc-800/70 flex flex-col items-center gap-1 overflow-y-auto py-4"
            >
              {chatMessages.map((message, index) => (
                <button
                  key={message.id}
                  type="button"
                  onClick={() => navigateToChatMessage(index)}
                  aria-label={`Перейти к сообщению ${index + 1}`}
                  aria-current={activeChatMessageIndex === index ? 'location' : undefined}
                  title={`Сообщение ${index + 1} · ${message.role === 'user' ? 'Вы' : 'Агент'}`}
                  className="w-6 h-3 shrink-0 inline-flex items-center justify-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70"
                >
                  <span
                    className={cn(
                      'h-1 rounded-full transition-all',
                      activeChatMessageIndex === index
                        ? 'w-5 bg-zinc-900 dark:bg-zinc-100'
                        : message.role === 'user'
                          ? 'w-2.5 bg-zinc-400 dark:bg-zinc-600'
                          : 'w-4 bg-zinc-300 dark:bg-zinc-700',
                    )}
                  />
                </button>
              ))}
            </nav>
          )}
          <div
            ref={chatScrollRef}
            onScroll={handleChatScroll}
            onWheel={handleChatWheel}
            className="flex-1 min-w-0 min-h-0 overflow-y-auto bg-transparent px-3 py-4 space-y-5 sm:px-6 sm:py-6 lg:px-8"
          >
          {(!activeSession || activeSession.messages.length === 0) && (
            <div className={cn('max-w-2xl mx-auto my-8 p-6 border', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="flex items-center gap-2 text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-2">
                <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>ONE CORE AI · Реальная работа с файлами, Git и терминалом</span>
              </div>
              <h2 className="font-display text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                {activeProject
                  ? `Проект «${activeProject.name}»`
                  : 'Общий чат — проект не обязателен'}
              </h2>
              <p className="text-sm text-zinc-600 dark:text-zinc-400 mt-1.5 leading-relaxed">
                {activeProject
                  ? 'Все команды и правки выполняются непосредственно в подключённой папке проекта с журналированием и поддержкой /undo.'
                  : 'Можно просто общаться с выбранной моделью. Если запрос потребует браузера, терминала или работы с файлами, агент автоматически переключится на нужный инструмент.'}
              </p>

              {!activeProject ? (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => window.dispatchEvent(new CustomEvent('onecore:open-project-modal'))}
                    className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>Подключить проект для задач с файлами</span>
                  </button>
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap gap-2">
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void sendPrompt(q)}
                      disabled={serverStatus === 'generating'}
                      className={cn('text-left px-3 py-2 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-blue-500/50 text-xs font-mono text-zinc-700 dark:text-zinc-300 transition-colors', tokens.cardRadius)}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeSession?.messages.map((msg, index) => {
            const messageRole = roles.find((role) => role.id === msg.roleId) ?? activeRole;
            const messageRoleName = msg.roleName ?? messageRole?.name ?? 'Основной агент';
            const legacyModelName = msg.providerLabel?.includes(' · ')
              ? msg.providerLabel.slice(msg.providerLabel.indexOf(' · ') + 3)
              : undefined;
            const messageModelName =
              msg.modelName ?? legacyModelName ?? activeModelName ?? 'Агент проекта';
            const messageActivityEvents = msg.role === 'assistant'
              ? journalEvents.filter((event) =>
                  event.messageId === msg.id ||
                  (Boolean(msg.operationId) &&
                    (event.operationId === msg.operationId || event.parentOperationId === msg.operationId)),
                )
              : [];
            const messageActivityGroups = groupAgentJournalEvents(messageActivityEvents);
            const activeOperationEvent = [...messageActivityEvents].reverse().find((event) =>
              event.status === 'running' &&
              ['tool', 'terminal', 'git', 'project', 'subagent'].includes(event.category),
            );
            const activityLabel = activeOperationEvent
              ? activeOperationEvent.summary || activeOperationEvent.title
              : msg.content.trim()
                ? occPresentation.chatInfoMessages.generating
                : agentActivity === 'reading'
                  ? occPresentation.chatInfoMessages.reading
                  : agentActivity === 'editing'
                    ? occPresentation.chatInfoMessages.editing
                    : agentActivity === 'writing'
                      ? occPresentation.chatInfoMessages.writing
                      : agentActivity === 'terminal'
                        ? occPresentation.chatInfoMessages.terminal
                        : occPresentation.chatInfoMessages.thinking;
            const isMessageActive = Boolean(msg.isStreaming);
            const responseTimingEvents = messageActivityEvents.some((event) =>
              event.category === 'agent' || event.category === 'model',
            )
              ? messageActivityEvents.filter((event) => event.category === 'agent' || event.category === 'model')
              : messageActivityEvents;
            const activityStartedAt = responseTimingEvents.reduce((earliest, event) => {
              const timestamp = Date.parse(event.timestamp);
              return Number.isFinite(timestamp) ? Math.min(earliest, timestamp) : earliest;
            }, Number.POSITIVE_INFINITY);
            const activityFinishedAt = responseTimingEvents.reduce((latest, event) => {
              const timestamp = Date.parse(event.timestamp);
              if (!Number.isFinite(timestamp)) return latest;
              const eventFinishedAt = timestamp + (event.durationMs ?? 0);
              return Math.max(latest, eventFinishedAt);
            }, 0);
            const activityDurationMs = typeof msg.durationMs === 'number'
              ? Math.max(0, msg.durationMs)
              : typeof msg.startedAt === 'number'
                ? Math.max(0, (msg.isStreaming ? Date.now() : msg.startedAt) - msg.startedAt)
                : Number.isFinite(activityStartedAt)
                  ? Math.max(0, (isMessageActive ? Date.now() : activityFinishedAt) - activityStartedAt)
                  : 0;
            const messageModePolicy = chatModesConfig.modes[msg.mode ?? agentMode];
            const modeSwitchRequest = msg.role === 'assistant' && msg.mode === 'chat' && !msg.isStreaming
              ? msg.content.match(/(?:^|\r?\n)\[\[ONECORE_MODE_REQUEST:(PLAN|ACT)\]\]\s*$/i)
              : null;
            const requestedMode = modeSwitchRequest?.[1].toLowerCase() as 'plan' | 'act' | undefined;
            const sourceUserMessage = modeSwitchRequest
              ? chatMessages.slice(0, index).reverse().find((message) => message.role === 'user' && !isModeSwitchConfirmation(message.content))
              : undefined;
            const displayMessageContent = modeSwitchRequest
              ? msg.content.replace(/(?:^|\r?\n)\[\[ONECORE_MODE_REQUEST:(?:PLAN|ACT)\]\]\s*$/i, '').trim()
              : msg.content;
            const assistantModeStyle = msg.role === 'assistant'
              ? {
                  borderLeftColor: messageModePolicy.accentHex,
                  ...(messageModePolicy.applyTintToResponse
                    ? {
                        borderColor: hexToRgba(messageModePolicy.accentHex, 0.28),
                        borderLeftColor: messageModePolicy.accentHex,
                        backgroundColor: hexToRgba(messageModePolicy.accentHex, 0.07),
                      }
                    : {}),
                }
              : undefined;
            return (
              <div
                key={msg.id}
                data-chat-message-index={index}
                data-chat-message-id={msg.id}
                aria-label={msg.role === 'user' ? 'Сообщение пользователя' : 'Ответ агента'}
                style={assistantModeStyle}
                className={cn(
                  'max-w-4xl mx-auto border border-l-[3px] p-4 shadow-[0_2px_10px_-5px_rgba(45,65,95,0.18)] transition-[background-color,border-color,box-shadow] duration-200',
                  tokens.cardRadius,
                  msg.role === 'user' ? tokens.userBubbleBg : tokens.assistantBubbleBg,
                  msg.role === 'user'
                    ? 'ml-auto mr-0 max-w-3xl border-blue-200/80 border-l-blue-500 shadow-[0_3px_14px_-8px_rgba(37,99,235,0.28)] dark:border-blue-900/60'
                    : 'mx-auto',
                  isMessageActive && 'ring-1 ring-blue-300/50 dark:ring-blue-500/20',
                )}
              >
                <div className="flex items-center justify-between gap-2 mb-2 text-xs text-zinc-500 dark:text-zinc-400">
                  <div className="flex flex-wrap items-center gap-2">
                    {msg.role === 'user' ? (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-blue-700 dark:text-blue-300">
                        <UserCheck className="w-3.5 h-3.5" />
                        Вы
                      </span>
                    ) : chatVisibility.showMessageHeaders ? (
                      <div className="inline-flex min-w-0 flex-wrap items-center gap-2">
                        <ModelMascot
                          compact
                          avatarOnly
                          status={isMessageActive ? serverStatus : 'ready'}
                          activity={isMessageActive ? agentActivity : 'idle'}
                          persona={messageRole?.persona ?? 'custom'}
                          roleName={messageRoleName}
                        />
                        <span className="font-semibold text-violet-700 dark:text-violet-300">
                          ONE CORE AI · {messageRoleName}
                        </span>
                        <span className="text-zinc-500">—</span>
                        <span className="font-mono text-zinc-600 dark:text-zinc-300">
                          {messageModelName}
                        </span>
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-violet-700 dark:text-violet-300">
                        <Bot className="w-3.5 h-3.5" />
                        ONE CORE AI
                      </span>
                    )}
                    {chatVisibility.showMessageHeaders &&
                      msg.role === 'assistant' &&
                      chatVisibility.showCheckpointBadges &&
                      msg.checkpointId && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-emerald-600 dark:text-emerald-400">
                            {msg.checkpointId}
                          </span>
                        </>
                      )}
                    <div className="flex items-center gap-2 shrink-0">
                      {chatVisibility.showTimestamps && (
                        <span className="font-mono tabular-nums text-[11px]">{msg.timestamp}</span>
                      )}
                      {msg.role === 'user' && !msg.isStreaming && msg.content && (
                        <>
                          <button
                            type="button"
                            onClick={() => copyMessage(msg.id, msg.content)}
                            aria-label={copiedMessageId === msg.id ? 'Сообщение скопировано' : 'Копировать сообщение'}
                            title={copiedMessageId === msg.id ? 'Скопировано' : 'Копировать сообщение'}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 transition-colors"
                          >
                            {copiedMessageId === msg.id
                              ? <Check className="h-3.5 w-3.5 text-emerald-500" />
                              : <Copy className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => repeatMessage(msg.content)}
                            disabled={serverStatus === 'generating' || Boolean(msg.attachments?.length)}
                            aria-label="Повторить сообщение"
                            title={msg.attachments?.length ? 'Для повтора прикрепите файлы заново' : 'Повторить сообщение'}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-blue-300"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                </div>
                </div>

                {messageActivityEvents.length > 0 && (
                  <details
                    open={Boolean(expandedActivityIds[msg.id])}
                    className="mb-3 overflow-hidden rounded-lg border border-blue-100 bg-blue-50/55 dark:border-blue-900/40 dark:bg-blue-950/15"
                  >
                    <summary
                      onClick={(event) => {
                        event.preventDefault();
                        toggleMessageActivity(msg.id, isMessageActive);
                      }}
                      className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[11px] text-zinc-700 dark:text-zinc-300"
                    >
                      <Activity className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                      <span className="font-semibold">Действия агента</span>
                      <span className="text-zinc-500">{messageActivityGroups.length}</span>
                      <span title="Время выполнения ответа" className="ml-auto inline-flex items-center gap-1 font-mono tabular-nums text-[10px] text-zinc-500">
                        <Clock3 className="h-3 w-3" />
                        {formatActivityDuration(activityDurationMs)}
                      </span>
                      {isMessageActive &&
                        !messageActivityGroups.some((group) => group.status === 'failed' || group.status === 'cancelled') &&
                        messageActivityGroups.some((group) => group.status === 'running') && (
                        <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400">
                          <Radio className="h-3 w-3 animate-pulse" />
                          Выполняется
                        </span>
                      )}
                      {messageActivityEvents.some((event) => event.status === 'failed') && (
                        <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400">
                          <AlertCircle className="h-3 w-3" />
                          Есть ошибка
                        </span>
                      )}
                      {messageActivityEvents.some((event) => event.status === 'cancelled') && (
                        <span className="inline-flex items-center gap-1 text-zinc-500">
                          <Square className="h-3 w-3" />
                          Отменено
                        </span>
                      )}
                    </summary>
                    <div className="space-y-2 border-t border-blue-100/80 px-3 py-2 dark:border-blue-900/30">
                      {messageActivityGroups.map((group) => (
                        <details
                          key={group.id}
                          className={cn(
                            'min-w-0 overflow-hidden rounded-md border px-2.5 py-2',
                            group.status === 'running'
                              ? 'border-blue-300 bg-blue-50/80 dark:border-blue-700/60 dark:bg-blue-950/35'
                              : 'border-blue-100/70 dark:border-blue-900/30',
                          )}
                        >
                          <summary className="flex cursor-pointer list-none items-center gap-2 text-[11px]">
                            <span className="shrink-0">
                              {group.status === 'running'
                                ? <Radio className="h-3.5 w-3.5 animate-pulse text-blue-500" />
                                : group.status === 'failed'
                                  ? <AlertCircle className="h-3.5 w-3.5 text-red-500" />
                                  : group.status === 'cancelled'
                                    ? <Square className="h-3.5 w-3.5 text-zinc-500" />
                                    : <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
                            </span>
                            <span className={cn('min-w-0 flex-1 font-medium', group.status === 'running' ? 'text-blue-800 dark:text-blue-200' : 'text-zinc-800 dark:text-zinc-200')}>
                              {group.title}
                              {group.summary && <span className="ml-2 font-normal text-zinc-500">{group.summary}</span>}
                            </span>
                            <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                              {new Date(group.timestamp).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                            </span>
                          </summary>
                          <div className="mt-2 space-y-1.5 border-t border-blue-100/70 pt-2 dark:border-blue-900/30">
                            {group.events.map((event) => (
                              <div key={event.id} className="flex min-w-0 items-start gap-2 text-[10px]">
                                <span className="mt-0.5 shrink-0">
                                  {event.status === 'running'
                                    ? <Radio className="h-3 w-3 animate-pulse text-blue-500" />
                                    : event.status === 'failed' || event.status === 'interrupted'
                                      ? <AlertCircle className="h-3 w-3 text-red-500" />
                                      : event.status === 'cancelled'
                                        ? <Square className="h-3 w-3 text-zinc-500" />
                                        : <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />}
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="font-medium text-zinc-700 dark:text-zinc-300">{event.title}</span>
                                  <span className="ml-2 text-zinc-500">{event.summary}</span>
                                </span>
                                <span className="shrink-0 font-mono text-[10px] text-zinc-400">
                                  {new Date(event.timestamp).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                                </span>
                              </div>
                            ))}
                          </div>
                        </details>
                      ))}
                    </div>
                  </details>
                )}

                {chatVisibility.showReadFilesChips && msg.readFiles && msg.readFiles.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-zinc-500 dark:text-zinc-400">
                    <Eye className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                    <span className="font-mono text-[11px]">read_file:</span>
                    {msg.readFiles.map((rf, i) => (
                      <React.Fragment key={rf}>
                        <button
                          type="button"
                          onClick={() => void selectFile(rf, true)}
                          className="font-mono text-blue-600 hover:underline dark:text-blue-400"
                          title={`Открыть ${rf} в редакторе`}
                        >
                          {rf}
                        </button>
                        {i < msg.readFiles!.length - 1 && <span>·</span>}
                      </React.Fragment>
                    ))}
                  </div>
                )}

                {msg.openedFiles && msg.openedFiles.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-emerald-700 dark:text-emerald-300">
                    <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                    <span className="font-mono text-[11px]">opened:</span>
                    {msg.openedFiles.map((ofPath, i) => (
                      <React.Fragment key={ofPath}>
                        <button
                          type="button"
                          onClick={() => void selectFile(ofPath, true)}
                          className="font-mono font-medium hover:underline"
                        >
                          {ofPath}
                        </button>
                        {i < msg.openedFiles!.length - 1 && <span>·</span>}
                      </React.Fragment>
                    ))}
                  </div>
                )}

                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap gap-1.5">
                    {msg.attachments.map((att, idx) => (
                      <span
                        key={`${att.name}-${idx}`}
                        className="inline-flex items-center gap-1 rounded-md border border-blue-200/80 bg-blue-50/70 px-2 py-0.5 font-mono text-[11px] text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/30 dark:text-blue-300"
                      >
                        <Paperclip className="h-3 w-3 shrink-0" />
                        <span>{att.name}</span>
                        <span className="text-[10px] opacity-70">
                          ({Math.max(1, Math.round(att.size / 1024))} KB)
                        </span>
                      </span>
                    ))}
                  </div>
                )}

                <MarkdownLite content={displayMessageContent} />

                {requestedMode && sourceUserMessage && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-900/50 dark:bg-blue-950/20">
                    <div className="min-w-0 text-xs text-zinc-700 dark:text-zinc-300">
                      <div className="font-semibold">Предложен переход в режим {requestedMode.toUpperCase()}</div>
                      <p className="mt-0.5 text-zinc-500 dark:text-zinc-400">Исходная задача будет продолжена с новым набором инструкций и разрешений.</p>
                      {sourceUserMessage.attachments?.length ? (
                        <p className="mt-1 text-amber-700 dark:text-amber-300">В исходном сообщении есть вложения. Переключите режим вручную и прикрепите их повторно.</p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      disabled={serverStatus === 'generating' || Boolean(sourceUserMessage.attachments?.length)}
                      onClick={() => {
                        void sendPrompt('Подтверждаю', { sessionId: activeSessionId });
                      }}
                      className="inline-flex h-8 shrink-0 items-center rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Переключить и продолжить
                    </button>
                  </div>
                )}

                {msg.diagnostic && (
                  <div className="mt-3 rounded-lg border border-rose-200/80 bg-rose-50/60 p-3 text-xs dark:border-rose-900/60 dark:bg-rose-950/20">
                    <div className="font-semibold text-rose-800 dark:text-rose-300">
                      {msg.diagnostic.category.replace(/_/g, ' ')} · {msg.diagnostic.userMessage}
                    </div>
                    {msg.diagnostic.rootCause && <p className="mt-1.5 text-zinc-700 dark:text-zinc-300">{msg.diagnostic.rootCause}</p>}
                    {msg.diagnostic.recoverySuggestions.length > 0 && (
                      <ul className="mt-2 list-disc space-y-1 pl-4 text-zinc-700 dark:text-zinc-300">
                        {msg.diagnostic.recoverySuggestions.map((suggestion) => <li key={suggestion}>{suggestion}</li>)}
                      </ul>
                    )}
                    <details className="mt-2 border-t border-rose-200/70 pt-2 dark:border-rose-900/50">
                      <summary className="cursor-pointer font-medium text-zinc-700 dark:text-zinc-300">Подробности диагностики</summary>
                      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                        <dt className="text-zinc-500">Компонент / этап</dt>
                        <dd className="break-all text-zinc-700 dark:text-zinc-300">{msg.diagnostic.component || 'unknown'} / {msg.diagnostic.executionStage || 'unknown'}</dd>
                        <dt className="text-zinc-500">Модель / провайдер</dt>
                        <dd className="break-all text-zinc-700 dark:text-zinc-300">{msg.diagnostic.model || 'unknown'} / {msg.diagnostic.provider || 'unknown'}</dd>
                        <dt className="text-zinc-500">Лимиты</dt>
                        <dd className="break-all text-zinc-700 dark:text-zinc-300">{Object.keys(msg.diagnostic.configuredLimits).length ? Object.entries(msg.diagnostic.configuredLimits).map(([key, value]) => `${key}: ${value ?? 'unknown'}`).join('; ') : 'Не определены'}</dd>
                        <dt className="text-zinc-500">Фактические значения</dt>
                        <dd className="break-all text-zinc-700 dark:text-zinc-300">{Object.keys(msg.diagnostic.actualValues).length ? Object.entries(msg.diagnostic.actualValues).map(([key, value]) => `${key}: ${value ?? 'unknown'}`).join('; ') : 'Не определены'}</dd>
                        <dt className="text-zinc-500">Ожидалось</dt>
                        <dd className="break-all text-zinc-700 dark:text-zinc-300">{Object.keys(msg.diagnostic.expectedValues).length ? Object.entries(msg.diagnostic.expectedValues).map(([key, value]) => `${key}: ${value ?? 'unknown'}`).join('; ') : 'Не определено'}</dd>
                        <dt className="text-zinc-500">ID ошибки</dt>
                        <dd className="break-all font-mono text-zinc-700 dark:text-zinc-300">{msg.diagnostic.errorId}</dd>
                        <dt className="text-zinc-500">Correlation ID</dt>
                        <dd className="break-all font-mono text-zinc-700 dark:text-zinc-300">{msg.diagnostic.correlationId || 'unknown'}</dd>
                      </dl>
                    </details>
                  </div>
                )}

                {msg.webSources && msg.webSources.length > 0 && (
                  <div className="mt-3 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70">
                    <div className="mb-1.5 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                      Источники
                    </div>
                    <div className="flex flex-col gap-1">
                      {msg.webSources.map((source) => (
                        <a
                          key={source.url}
                          href={source.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-blue-600 dark:text-blue-400 hover:underline break-all"
                        >
                          {source.title || source.url}
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {msg.subagentRun && chatVisibility.showSubagentsPanel && (
                  <div className={cn('mt-3 p-3 border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/60 space-y-1.5', tokens.cardRadius)}>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-zinc-900 dark:text-zinc-100 inline-flex items-center gap-1.5">
                        <Bot className="w-3.5 h-3.5 text-blue-500" />
                        <span>{msg.subagentRun.title}</span>
                      </span>
                      <span
                        className={cn(
                          'font-mono tabular-nums text-[11px]',
                          msg.subagentRun.status === 'failed'
                            ? 'text-rose-500'
                            : 'text-emerald-600 dark:text-emerald-400',
                        )}
                      >
                        {msg.subagentRun.status === 'completed'
                          ? 'Завершён 100%'
                          : msg.subagentRun.status === 'failed'
                            ? 'Ошибка'
                            : `Выполняется ${msg.subagentRun.progressPct}%`}
                      </span>
                    </div>
                    <div className="h-1 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                      <div
                        className={cn(
                          'h-full transition-all duration-300',
                          msg.subagentRun.status === 'completed'
                            ? 'bg-emerald-500'
                            : msg.subagentRun.status === 'failed'
                              ? 'bg-rose-500'
                              : 'bg-blue-600',
                        )}
                        style={{ width: `${msg.subagentRun.progressPct}%` }}
                      />
                    </div>
                    <p className="text-[11.5px] text-zinc-600 dark:text-zinc-400 leading-relaxed">
                      {msg.subagentRun.resultSummary}
                    </p>
                  </div>
                )}

                {msg.isStreaming && (
                  <div
                    data-active-activity-indicator={msg.id}
                    className="mt-3 inline-flex items-center gap-2 px-1 py-0.5 text-xs text-blue-700 dark:text-blue-300"
                    role="status"
                    aria-live="polite"
                  >
                    <img
                      src="/assets/12-dots-scale-rotate.svg"
                      alt=""
                      aria-hidden="true"
                      className="h-4 w-4"
                    />
                    {activityLabel}
                  </div>
                )}

                {chatVisibility.showDiffBlocks && msg.diff && (
                  <GitDiffViewer
                    diff={msg.diff}
                    onApply={() => void applyDiff(msg.id)}
                    onReject={() => rejectDiff(msg.id)}
                    onRollback={(cpId) => void rollbackToCheckpoint(cpId)}
                  />
                )}

                {msg.taskProposal && (
                  <ProjectTaskProposalCard
                    proposal={msg.taskProposal}
                    onApply={() => void applyProjectTaskProposal(msg.id)}
                    onReject={() => rejectProjectTaskProposal(msg.id)}
                  />
                )}

                {chatVisibility.showTerminalBlocks && msg.command && (
                  <TerminalBlock
                    command={msg.command}
                    onRun={() => void runCommand(msg.id)}
                    onSkip={() => skipCommand(msg.id)}
                    onDiagnose={() => diagnoseCommandError(msg.id)}
                  />
                )}

                {msg.criticalConfirmations && msg.criticalConfirmations.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {msg.criticalConfirmations.map((reqItem) => (
                      <div
                        key={reqItem.id}
                        className="rounded-xl border-2 border-amber-500/70 bg-amber-50/80 p-3 text-xs dark:border-amber-500/50 dark:bg-amber-950/25"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-200">
                            <ShieldAlert className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                            <span>GOD · {reqItem.titleRu}</span>
                          </span>
                          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-rose-700 dark:text-rose-300">
                            {reqItem.riskLevel}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-700 dark:text-zinc-300">
                          {reqItem.descriptionRu}
                        </p>
                        <div className="mt-1.5 rounded border border-amber-300/70 bg-white/80 px-2.5 py-1.5 font-mono text-[11px] text-zinc-900 dark:border-amber-800/60 dark:bg-zinc-950 dark:text-zinc-100">
                          {reqItem.toolName}: {reqItem.targetSummary}
                        </div>
                        {reqItem.status === 'pending' ? (
                          <div className="mt-2.5 flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => void rejectCriticalAction(msg.id, reqItem.id)}
                              className="h-8 rounded-lg border border-zinc-300 bg-white px-3 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              Отклонить
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                grantScopedSideEffectClickApproval('agent.god-confirm', reqItem.id);
                                void confirmCriticalAction(msg.id, reqItem.id);
                              }}
                              className="h-8 rounded-lg bg-rose-600 px-3 text-[11px] font-semibold text-white hover:bg-rose-500"
                            >
                              Подтвердить и выполнить
                            </button>
                          </div>
                        ) : (
                          <div className="mt-2 text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                            Статус: {reqItem.status === 'confirmed' ? 'Подтверждено и выполнено' : 'Отклонено пользователем'}
                            {reqItem.resultOutput ? ` — ${reqItem.resultOutput}` : ''}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {msg.role === 'assistant' && !msg.isStreaming && msg.content && (
                  <div className="mt-3 space-y-1.5 border-t border-zinc-200/70 pt-2 dark:border-zinc-800/70">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            if (voiceState === 'speaking' && speakingMessageId === msg.id) {
                              stopSpeaking();
                              setSpeakingMessageId(null);
                            } else {
                              setSpeakingMessageId(msg.id);
                              void speakText(msg.content);
                            }
                          }}
                          aria-label={voiceState === 'speaking' && speakingMessageId === msg.id ? 'Остановить озвучку' : 'Озвучить ответ'}
                          title={voiceState === 'speaking' && speakingMessageId === msg.id ? 'Остановить озвучку' : 'Озвучить нейросетевым голосом'}
                          className={cn(
                            'inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors',
                            voiceState === 'speaking' && speakingMessageId === msg.id
                              ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300'
                              : 'text-zinc-400 hover:bg-zinc-100 hover:text-violet-600 dark:hover:bg-zinc-800 dark:hover:text-violet-300',
                          )}
                        >
                          {voiceState === 'speaking' && speakingMessageId === msg.id ? (
                            <Square className="h-3 w-3" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => copyMessage(msg.id, msg.content)}
                          aria-label={copiedMessageId === msg.id ? 'Сообщение скопировано' : 'Копировать сообщение'}
                          title={copiedMessageId === msg.id ? 'Скопировано' : 'Копировать сообщение'}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                        >
                          {copiedMessageId === msg.id
                            ? <Check className="h-3.5 w-3.5 text-emerald-500" />
                            : <Copy className="h-3.5 w-3.5" />}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={savingNoteMessageId === msg.id || Boolean(msg.savedNoteId)}
                            onClick={() => {
                              void (async () => {
                                setSavingNoteMessageId(msg.id);
                                setNoteSaveErrors((prev) => {
                                  const next = { ...prev };
                                  delete next[msg.id];
                                  return next;
                                });
                                let precedingUserMsg;
                                for (let u = index - 1; u >= 0; u -= 1) {
                                  if (chatMessages[u]?.role === 'user') {
                                    precedingUserMsg = chatMessages[u];
                                    break;
                                  }
                                }
                                const notePayload = formatAgentResponseAsNote({
                                  message: msg,
                                  userPromptMessage: precedingUserMsg,
                                  sessionTitle: activeSession?.title,
                                  projectName: activeProject?.name,
                                  roleName: messageRoleName,
                                  modelName: messageModelName,
                                  activityEvents: messageActivityEvents,
                                  activityDurationMs,
                                });
                                const res = await saveMessageToNote({
                                  sessionId: activeSession?.id,
                                  messageId: msg.id,
                                  title: notePayload.title,
                                  content: notePayload.content,
                                });
                                setSavingNoteMessageId((cur) => (cur === msg.id ? null : cur));
                                if (!res.ok) {
                                  setNoteSaveErrors((prev) => ({
                                    ...prev,
                                    [msg.id]: res.error || 'Не удалось сохранить в заметки',
                                  }));
                                }
                              })();
                            }}
                            aria-label={msg.savedNoteId ? 'Ответ сохранён в заметки' : 'Сохранить полный ответ в заметки'}
                            title="Сохранить ответ, размышления и все действия агента в заметки"
                            className={cn(
                              'text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors',
                              msg.savedNoteId
                                ? 'text-emerald-600 dark:text-emerald-400 cursor-default'
                                : 'text-zinc-500 hover:text-blue-600 dark:text-zinc-400 dark:hover:text-blue-400',
                            )}
                          >
                            {savingNoteMessageId === msg.id ? (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <span>Сохранение в заметки…</span>
                              </>
                            ) : msg.savedNoteId ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>В заметках</span>
                              </>
                            ) : (
                              <>
                                <StickyNote className="w-3 h-3" />
                                <span>В заметки</span>
                              </>
                            )}
                          </button>
                          {msg.savedNoteId && (
                            <button
                              type="button"
                              onClick={() => setActiveTab('notes')}
                              className="text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
                            >
                              Открыть
                            </button>
                          )}
                        </div>

                        {!msg.subagentRun && (
                          <button
                            type="button"
                            disabled={msg.skillLearned || savingSkillMessageId === msg.id}
                            onClick={() => {
                              void (async () => {
                                setSavingSkillMessageId(msg.id);
                                setSkillSaveErrors((prev) => {
                                  const next = { ...prev };
                                  delete next[msg.id];
                                  return next;
                                });
                                const res = await learnSkillFromMessage(msg.id);
                                setSavingSkillMessageId((cur) => (cur === msg.id ? null : cur));
                                if (!res.ok) {
                                  setSkillSaveErrors((prev) => ({
                                    ...prev,
                                    [msg.id]: res.error || 'Не удалось сохранить навык',
                                  }));
                                }
                              })();
                            }}
                            title="Сохранить ответ как переиспользуемый навык SKILL.md"
                            className={cn(
                              'text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors',
                              msg.skillLearned
                                ? 'text-emerald-600 dark:text-emerald-400 cursor-default'
                                : 'text-zinc-500 hover:text-blue-600 dark:text-zinc-400 dark:hover:text-blue-400',
                            )}
                          >
                            {savingSkillMessageId === msg.id ? (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin" />
                                <span>Сохранение навыка…</span>
                              </>
                            ) : msg.skillLearned ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>Сохранено в SKILL.md</span>
                              </>
                            ) : (
                              <>
                                <BookmarkPlus className="w-3 h-3" />
                                <span>Сохранить как навык</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                    {(noteSaveErrors[msg.id] || skillSaveErrors[msg.id]) && (
                      <div className="text-[11px] text-rose-600 dark:text-rose-400">
                        {noteSaveErrors[msg.id] || skillSaveErrors[msg.id]}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <div ref={streamEndRef} className="h-3 shrink-0" aria-hidden="true" />
          </div>
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="shrink-0 border-t border-zinc-200 bg-transparent p-3.5 relative dark:border-zinc-800"
      >
        <div className="max-w-4xl mx-auto relative">
          {showSlashPopup && matchingSlash.length > 0 && (
            <div className={cn('absolute bottom-full left-0 right-0 mb-2 border shadow-xl p-2 z-30 space-y-1', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="px-2 py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                Команды проекта и OneCore (нажмите для подстановки)
              </div>
              {matchingSlash.map((item) => (
                <button
                  key={item.command}
                  type="button"
                  onClick={() => setInput(`${item.command} `)}
                  className={cn('w-full text-left px-2.5 py-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center justify-between gap-3 text-xs transition-colors', tokens.inputRadius)}
                >
                  <span className="font-mono font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                    {item.syntax}
                  </span>
                  <span className="text-zinc-600 dark:text-zinc-400 truncate">
                    {item.description}
                  </span>
                </button>
              ))}
            </div>
          )}

          {chatVisibility.showComposerStatusRow && latestCheckpoint && (
            <div className="flex justify-end mb-2">
              <span className="text-[11px] text-zinc-500 font-mono whitespace-nowrap tabular-nums">
                {includedTokens} tok · {latestCheckpoint.id}
              </span>
            </div>
          )}

          {chatVisibility.showQuickPrompts && (
            <div className="flex flex-wrap items-center gap-1.5 mb-2 overflow-x-auto">
              {QUICK_PROMPTS.map((q, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => void sendPrompt(q)}
                  className={cn('px-2.5 py-1 border border-zinc-200/80 dark:border-zinc-800/80 bg-white/70 dark:bg-zinc-900/70 hover:border-blue-500/50 text-[11px] font-mono text-zinc-600 dark:text-zinc-400 whitespace-nowrap transition-colors', tokens.inputRadius)}
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          {(voiceState !== 'idle' || voiceError || voiceConfig.voiceModeEnabled) && (
            <div
              role={voiceState === 'error' || voiceError ? 'alert' : 'status'}
              className={cn(
                'mb-2 flex flex-wrap items-center justify-between gap-2 border px-2.5 py-1.5 text-[11px]',
                tokens.inputRadius,
                voiceState === 'error' || voiceError
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  : voiceState === 'recording'
                    ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                    : voiceState === 'transcribing'
                      ? 'border-blue-500/35 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                      : voiceState === 'speaking'
                        ? 'border-violet-500/35 bg-violet-500/10 text-violet-700 dark:text-violet-300'
                        : 'border-zinc-200/80 bg-zinc-50/80 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300',
              )}
            >
              <div className="flex items-center gap-2 min-w-0">
                {voiceState === 'recording' && (
                  <>
                    <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
                    <span className="font-medium truncate">
                      Идёт запись с микрофона… Нажмите на кнопку микрофона для завершения
                    </span>
                  </>
                )}
                {voiceState === 'transcribing' && (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                    <span className="font-medium truncate">Распознаём речь (STT)…</span>
                  </>
                )}
                {voiceState === 'speaking' && (
                  <>
                    <span className="inline-flex items-center gap-0.5 text-violet-600 dark:text-violet-300 shrink-0" aria-hidden="true">
                      <span className="voice-wave-bar [animation-delay:0ms]" />
                      <span className="voice-wave-bar [animation-delay:140ms]" />
                      <span className="voice-wave-bar [animation-delay:280ms]" />
                    </span>
                    <span className="font-medium truncate">Озвучка ответа нейросетевым голосом…</span>
                  </>
                )}
                {(voiceState === 'error' || voiceError) && (
                  <>
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{voiceError || 'Ошибка голосового контура.'}</span>
                  </>
                )}
                {voiceState === 'idle' && !voiceError && voiceConfig.voiceModeEnabled && (
                  <>
                    <Headphones className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                    <span className="truncate">
                      Голосовой режим включён · Голос: <span className="font-mono">{voiceConfig.ttsVoiceId || 'не выбран'}</span>
                      {activeProject && voiceConfig.connectedProjectId !== activeProject.id
                        ? ` · (не привязан к проекту «${activeProject.name}»)`
                        : ''}
                      {voiceRuntimeProbe && (!voiceRuntimeProbe.stt.ready || !voiceRuntimeProbe.tts.ready)
                        ? ` · ${!voiceRuntimeProbe.tts.ready ? voiceRuntimeProbe.tts.reason : voiceRuntimeProbe.stt.reason}`
                        : ''}
                    </span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {voiceState === 'recording' && (
                  <button
                    type="button"
                    onClick={cancelVoiceRecording}
                    className="underline hover:opacity-80"
                  >
                    Отменить
                  </button>
                )}
                {voiceState === 'speaking' && (
                  <button
                    type="button"
                    onClick={stopSpeaking}
                    className="underline hover:opacity-80"
                  >
                    Стоп
                  </button>
                )}
                {voiceError && (
                  <button
                    type="button"
                    onClick={clearVoiceError}
                    className="underline hover:opacity-80"
                  >
                    Сбросить
                  </button>
                )}
                {(voiceError ||
                  (activeProject && voiceConfig.connectedProjectId !== activeProject.id) ||
                  (voiceRuntimeProbe && (!voiceRuntimeProbe.stt.ready || !voiceRuntimeProbe.tts.ready))) && (
                  <button
                    type="button"
                    disabled={voiceServerBusy}
                    onClick={() => void connectVoiceToProject({ startServer: true, enableVoiceMode: true })}
                    className="font-medium text-emerald-700 dark:text-emerald-400 hover:underline disabled:opacity-50"
                  >
                    {voiceServerBusy ? 'Подключение…' : 'Автоподключение'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={openVoiceSettings}
                  className="font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  Настроить голос
                </button>
              </div>
            </div>
          )}

          <div className={cn('border border-zinc-200 bg-white p-2 transition-colors focus-within:border-blue-500 dark:border-zinc-700/80 dark:bg-zinc-950', tokens.cardRadius)}>
            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-1.5 px-1">
                {attachments.map((att) => (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] font-mono text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <Paperclip className="h-3 w-3 text-blue-500 shrink-0" />
                    <span className="max-w-[180px] truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((item) => item.id !== att.id))}
                      aria-label={`Удалить вложение ${att.name}`}
                      className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200/70 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-end gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={(e) => void handleFilesSelected(e)}
                aria-label="Выбрать файлы для прикрепления"
                className="hidden"
              />
              <button
                type="button"
                disabled={serverStatus === 'generating'}
                onClick={() => fileInputRef.current?.click()}
                title="Прикрепить файлы"
                aria-label="Прикрепить файлы"
                className="mb-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-blue-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 disabled:opacity-45 dark:hover:bg-zinc-800/80 dark:hover:text-blue-400"
              >
                <Paperclip className="h-4 w-4" />
              </button>
              <button
                type="button"
                disabled={voiceState === 'transcribing' || serverStatus === 'generating'}
                onClick={() => void handleMicClick()}
                aria-label={
                  voiceState === 'recording'
                    ? 'Остановить запись и распознать речь'
                    : voiceState === 'transcribing'
                      ? 'Распознавание речи...'
                      : voiceState === 'speaking'
                        ? 'Остановить озвучивание'
                        : voiceState === 'error'
                          ? 'Ошибка голосового ввода — повторить'
                          : 'Голосовой ввод (микрофон)'
                }
                title={
                  voiceState === 'recording'
                    ? 'Идёт запись — нажмите, чтобы распознать'
                    : voiceState === 'transcribing'
                      ? 'Распознавание речи...'
                      : voiceState === 'speaking'
                        ? 'Остановить озвучку'
                        : voiceError || 'Нажмите для голосового ввода'
                }
                data-voice-state={voiceState}
                className={cn(
                  'relative mb-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 disabled:opacity-50',
                  voiceState === 'recording'
                    ? 'voice-mic-recording bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/50'
                    : voiceState === 'transcribing'
                      ? 'voice-mic-transcribing bg-blue-500/15 text-blue-600 dark:text-blue-400 border border-blue-500/40'
                      : voiceState === 'speaking'
                        ? 'voice-mic-speaking bg-violet-500/15 text-violet-600 dark:text-violet-300 border border-violet-500/40'
                        : voiceState === 'error'
                          ? 'voice-mic-error bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/50'
                          : 'text-zinc-500 hover:bg-zinc-100 hover:text-blue-600 dark:hover:bg-zinc-800/80 dark:hover:text-blue-400',
                )}
              >
                {voiceState === 'recording' && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-lg border border-rose-400/70 transition-transform duration-75"
                    style={{
                      transform: `scale(${1 + Math.min(0.45, voiceInputLevel * 0.45)})`,
                      opacity: 0.45 + Math.min(0.55, voiceInputLevel * 0.55),
                    }}
                  />
                )}
                {voiceState === 'transcribing' ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : voiceState === 'speaking' ? (
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    <span className="voice-wave-bar [animation-delay:0ms]" />
                    <span className="voice-wave-bar [animation-delay:140ms]" />
                    <span className="voice-wave-bar [animation-delay:280ms]" />
                  </span>
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() => void toggleVoiceMode()}
                aria-pressed={voiceConfig.voiceModeEnabled}
                aria-label={voiceConfig.voiceModeEnabled ? 'Выключить голосовой режим' : 'Включить голосовой режим'}
                title={
                  voiceConfig.voiceModeEnabled
                    ? 'Голосовой режим включён (автоозвучка ответов)'
                    : 'Включить голосовой режим в чате'
                }
                className={cn(
                  'mb-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70',
                  voiceConfig.voiceModeEnabled
                    ? 'border-blue-500/50 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                    : 'border-transparent text-zinc-500 hover:bg-zinc-100 hover:text-blue-600 dark:hover:bg-zinc-800/80 dark:hover:text-blue-400',
                )}
              >
                <Headphones className="h-4 w-4" />
              </button>
              <textarea
                rows={2}
                disabled={serverStatus === 'generating'}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                placeholder={
                  (() => {
                    const activePolicy = chatModesConfig.modes[agentMode];
                    if (agentMode === 'chat') {
                      return activePolicy.webSearchAndBrowse
                        ? 'Режим CHAT: текстовый диалог и веб-поиск (/web, /browse)...'
                        : 'Режим CHAT: текстовый диалог...';
                    }
                    if (agentMode === 'plan') {
                      return activeProject
                        ? 'Режим PLAN: анализ и исследование проекта согласно правилам режима...'
                        : 'Режим PLAN: обсуждение архитектуры и планирование...';
                    }
                    return activeProject
                      ? 'Режим ACT: спросите что угодно или поручите задачу проекту...'
                      : 'Напишите сообщение или задачу — проект нужен только для работы с файлами...';
                  })()
                }
                className="flex-1 resize-none bg-transparent text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none px-1.5 py-1"
              />
              {canCancelActiveChat ? (
                <button
                  type="button"
                  onClick={cancelActiveChat}
                  className={cn('h-9 px-3.5 text-xs font-medium inline-flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300 dark:hover:bg-rose-950/50', tokens.inputRadius)}
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Остановить</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={(!input.trim() && attachments.length === 0) || serverStatus === 'generating'}
                  aria-label="Отправить сообщение"
                  title="Отправить"
                  className={cn('h-9 px-3.5 disabled:opacity-45 disabled:pointer-events-none text-xs font-medium inline-flex items-center gap-1.5 transition-colors shrink-0 whitespace-nowrap', tokens.inputRadius, tokens.accentButton)}
                >
                  <span>Отправить</span>
                  <svg
                    viewBox="0 0 24 24"
                    className="h-4 w-4 shrink-0"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M21.94 3.46a1.1 1.1 0 0 0-1.13-.18L2.64 10.61a1.08 1.08 0 0 0 .06 2.02l4.72 1.56 1.85 5.44a1.05 1.05 0 0 0 1.8.36l2.63-2.96 4.46 3.31a1.1 1.1 0 0 0 1.72-.66l2.36-15.13a1.1 1.1 0 0 0-.3-1.09ZM9.85 13.73l8.67-6.95-6.77 7.82-.32 3.37-1.58-4.24Z" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>
      </form>
    </section>
  );
};
