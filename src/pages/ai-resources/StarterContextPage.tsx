import React, { useEffect, useMemo, useState } from 'react';
import { buildChatModeInstructions, CHAT_MODE_IDS, CHAT_MODE_META, hasAnyModeToolsEnabled, type ChatModeContextBlocks, type ChatModeId } from '../../../shared/contracts/chatModes';
import {
  Bot,
  FileText,
  Layers3,
  Save,
  ShieldCheck,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';
import { GENERAL_AGENT_SYSTEM_PROMPT } from '../../data/rolesAndRules';
import { PROJECT_AGENT_INSTRUCTIONS } from '../../data/projectAgentInstructions';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { buildAgentSystemContextSections } from '../../utils/agentSystemContext';
import { cn } from '../../utils/cn';
import { estimateTextTokens } from '../../utils/tokenEstimator';

type EditorState =
  | { kind: 'general'; field: 'systemPrompt' | 'instructions' | 'behaviorSchema'; title: string }
  | { kind: 'memory'; key: string; title: string };

type StarterGroupFilter = 'all' | 'role' | 'instructions' | 'memory' | 'directives' | 'skills';
type StarterStatusFilter = 'all' | 'active' | 'inactive';

interface StarterListEntry {
  id: string;
  group: Exclude<StarterGroupFilter, 'all'>;
  groupLabel: string;
  title: string;
  description: string;
  active: boolean;
  metaText: string;
  badgeText?: string;
  onAction: () => void;
  actionKind: 'radio' | 'checkbox' | 'edit';
}

export const StarterContextPage: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const generalAgentConfig = useOneCoreStore((state) => state.generalAgentConfig);
  const chatModesConfig = useOneCoreStore((state) => state.chatModesConfig);
  const updateChatModePolicy = useOneCoreStore((state) => state.updateChatModePolicy);
  const updateGeneralAgentConfig = useOneCoreStore((state) => state.updateGeneralAgentConfig);
  const roles = useOneCoreStore((state) => state.roles);
  const enabledRoleIds = useOneCoreStore((state) => state.enabledRoleIds);
  const toggleAgentRole = useOneCoreStore((state) => state.toggleAgentRole);
  const directives = useOneCoreStore((state) => state.directives);
  const toggleDirective = useOneCoreStore((state) => state.toggleDirective);
  const memoryDocs = useOneCoreStore((state) => state.memoryDocs);
  const updateMemoryDoc = useOneCoreStore((state) => state.updateMemoryDoc);
  const skills = useOneCoreStore((state) => state.skills);
  const toggleSkill = useOneCoreStore((state) => state.toggleSkill);
  const projects = useOneCoreStore((state) => state.projects);
  const activeProjectId = useOneCoreStore((state) => state.activeProjectId);
  const files = useOneCoreStore((state) => state.files);
  const projectWorkspace = useOneCoreStore((state) => state.projectWorkspace);
  const sessions = useOneCoreStore((state) => state.sessions);
  const activeSessionId = useOneCoreStore((state) => state.activeSessionId);
  const inferenceSettings = useOneCoreStore((state) => state.inferenceSettings);
  const tokenBudget = useOneCoreStore((state) => state.tokenBudget);
  const freeProviders = useOneCoreStore((state) => state.freeProviders);
  const activeProviderId = useOneCoreStore((state) => state.activeProviderId);
  const llamaOptimization = useOneCoreStore((state) => state.llamaOptimization);
  const saveSettings = useOneCoreStore((state) => state.saveSettings);

  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorDraft, setEditorDraft] = useState('');
  const [isSavingEditor, setIsSavingEditor] = useState(false);
  const [selectedMode, setSelectedMode] = useState<ChatModeId>('chat');
  const [modeInstructionsDraft, setModeInstructionsDraft] = useState(chatModesConfig.modes.chat.instructions);
  const [runtimeSnapshot, setRuntimeSnapshot] = useState<{
    capturedAt: string;
    status: string;
    operationId: string | null;
    sessionId: string | null;
    messageId: string | null;
    round: number;
    providerId: string | null;
    model: string;
    endpoint: string;
    requestBodyBytes: number;
    request: Record<string, unknown>;
    messages: Array<{ role: string; content: string | null; estimatedTokens: number; contentChars: number; tool_calls?: unknown[]; tool_call_id?: string }>;
    toolCount: number;
    counts: { messageTokensEstimate: number; toolSchemaTokensEstimate: number; promptTokensEstimate: number; systemContentTokensExact?: number | null; systemContentTokensUnattributed?: number | null; systemContentTokenSource?: string | null; promptTokensExact: number | null; exactTokenSource: string | null };
    sourceSegments?: Array<{ id: string; title: string; source: string; scope: string; status: string; startChar: number | null; endChar: number | null; contentChars: number; sha256: string; exactTokens: number | null; tokenSource: string | null }>;
    chatTemplate: { note: string };
  } | null>(null);
  const [runtimeSnapshotLoading, setRuntimeSnapshotLoading] = useState(false);
  const [runtimeSnapshotError, setRuntimeSnapshotError] = useState<string | null>(null);

  const loadRuntimeSnapshot = async () => {
    setRuntimeSnapshotLoading(true);
    setRuntimeSnapshotError(null);
    try {
      const sessionQuery = activeSessionId ? `?sessionId=${encodeURIComponent(activeSessionId)}` : '';
      const response = await fetch(`/api/agents/context-inspector/latest${sessionQuery}`, { cache: 'no-store' });
      const payload = await response.json() as { ok?: boolean; snapshot?: typeof runtimeSnapshot; error?: string };
      if (!response.ok || !payload.ok) throw new Error(payload.error || `HTTP ${response.status}`);
      setRuntimeSnapshot(payload.snapshot ?? null);
    } catch (error) {
      setRuntimeSnapshotError(error instanceof Error ? error.message : 'Не удалось получить runtime-снимок.');
    } finally {
      setRuntimeSnapshotLoading(false);
    }
  };

  useEffect(() => {
    void loadRuntimeSnapshot();
  }, [activeSessionId]);

  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<StarterGroupFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StarterStatusFilter>('all');

  const activeProject = projects.find((project) => project.id === activeProjectId);
  const activeDirectives = directives.filter((directive) => directive.enabled).length;
  const activeSkills = skills.filter((skill) => skill.enabled).length;
  const activeRole = roles.find((role) => enabledRoleIds.includes(role.id));
  const selectedModePolicy = chatModesConfig.modes[selectedMode];
  const selectedModeInstructions = selectedModePolicy.instructions;
  const activeProvider = freeProviders.find((provider) => provider.id === activeProviderId) ?? freeProviders[0];
  const isLocalLlamaRequest = activeProvider?.kind === 'llama-cpp';

  useEffect(() => {
    setModeInstructionsDraft(selectedModeInstructions);
  }, [selectedMode, selectedModeInstructions]);

  const contextBlockOptions: Array<{ key: keyof ChatModeContextBlocks; title: string; description: string }> = [
    { key: 'generalInstructions', title: 'Инструкции основного агента', description: 'Дополнительные инструкции и схема поведения General Agent.' },
    { key: 'roles', title: 'Активные роли', description: 'Промпты включённых инженерных ролей.' },
    { key: 'directives', title: 'Системные указания', description: 'Включённые правила и директивы.' },
    { key: 'project', title: 'Начальный контекст проекта', description: 'Папки, задачи и список файлов, автоматически добавляемые перед первым ответом.' },
    { key: 'knowledge', title: 'Каталог базы знаний', description: 'Метаданные утверждённых документов и процедур; для локальной модели также учитывается настройка оптимизации Knowledge.' },
    { key: 'memory', title: 'Память', description: 'Содержимое MEMORY.md и других документов памяти.' },
    { key: 'skills', title: 'Навыки', description: 'Инструкции активных SKILL.md.' },
  ];

  const saveModeInstructions = async () => {
    updateChatModePolicy(selectedMode, { instructions: modeInstructionsDraft });
    const result = await saveSettings();
    setSaveStatus(result.ok ? `Инструкции режима ${selectedMode.toUpperCase()} сохранены.` : result.error || 'Не удалось сохранить инструкции режима.');
  };

  const toggleContextBlock = (key: keyof ChatModeContextBlocks) => {
    updateChatModePolicy(selectedMode, {
      contextBlocks: { [key]: !selectedModePolicy.contextBlocks[key] },
    });
    setSaveStatus(null);
  };

  const contextSections = useMemo(
    () =>
      buildAgentSystemContextSections({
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
        useGeneralToolRuntime: Boolean(activeProject) && hasAnyModeToolsEnabled(selectedModePolicy),
        includeToolSchemas: Boolean(activeProject) && hasAnyModeToolsEnabled(selectedModePolicy),
        includeProjectRuntime: Boolean(activeProject) && hasAnyModeToolsEnabled(selectedModePolicy) &&
          (selectedModePolicy.tools.listAndSearchFiles || selectedModePolicy.tools.readProjectFiles ||
            selectedModePolicy.tools.openProjectFiles || selectedModePolicy.tools.runAgentScripts),
        compactLocal: isLocalLlamaRequest && llamaOptimization.compactPromptForLocal,
        includeSkills: !isLocalLlamaRequest || llamaOptimization.includeSkillsInLocalPrompt,
        modeInstructions: buildChatModeInstructions(selectedMode, selectedModePolicy),
        contextBlocks: {
          ...selectedModePolicy.contextBlocks,
          knowledge: selectedModePolicy.contextBlocks.knowledge &&
            (!isLocalLlamaRequest || llamaOptimization.includeKnowledgeCatalogInLocalPrompt),
        },
      }),
    [
      generalAgentConfig,
      roles,
      enabledRoleIds,
      directives,
      activeProject,
      projectWorkspace,
      files,
      memoryDocs,
      skills,
      chatModesConfig,
      selectedMode,
      activeProvider,
      isLocalLlamaRequest,
      llamaOptimization,
    ],
  );
  const systemContext = contextSections
    .filter((section) => section.enabled && section.content.trim())
    .map((section) => section.content)
    .join('\n\n');
  const systemContextTokens = estimateTextTokens(systemContext);

  const activeSession = sessions.find((session) => session.id === activeSessionId);
  const lastTokenUsage = [...(activeSession?.messages ?? [])]
    .reverse()
    .find((message) => message.tokenUsage)?.tokenUsage;
  const hasProviderPromptUsage =
    lastTokenUsage?.source === 'provider' && lastTokenUsage.promptTokens !== null;
  const observedPromptTokens = hasProviderPromptUsage
    ? (lastTokenUsage?.promptTokens ?? null)
    : (lastTokenUsage?.estimatedPromptTokens ?? null);
  const observedContextPercent =
    observedPromptTokens === null
      ? null
      : Math.round((observedPromptTokens / Math.max(1, inferenceSettings.contextSize)) * 100);
  const remainingAfterReserve =
    observedPromptTokens === null
      ? null
      : Math.max(
          0,
          inferenceSettings.contextSize - observedPromptTokens - tokenBudget.responseReserveTokens,
        );

  const openGeneralEditor = (
    field: 'systemPrompt' | 'instructions' | 'behaviorSchema',
    title: string,
  ) => {
    setEditor({ kind: 'general', field, title });
    setEditorDraft(generalAgentConfig[field]);
  };

  const openMemoryEditor = (doc: (typeof memoryDocs)[number]) => {
    setEditor({ kind: 'memory', key: doc.key, title: doc.title });
    setEditorDraft(doc.content);
  };

  const handleSaveEditor = async () => {
    if (!editor) return;
    setIsSavingEditor(true);
    if (editor.kind === 'general') {
      if (editor.field === 'systemPrompt') {
        updateGeneralAgentConfig({ systemPrompt: editorDraft });
      } else if (editor.field === 'instructions') {
        updateGeneralAgentConfig({ instructions: editorDraft });
      } else {
        updateGeneralAgentConfig({ behaviorSchema: editorDraft });
      }
    } else {
      updateMemoryDoc(editor.key as (typeof memoryDocs)[number]['key'], editorDraft);
    }
    const result = await saveSettings();
    setIsSavingEditor(false);
    setSaveStatus(
      result.ok ? 'Изменения сохранены.' : result.error || 'Не удалось сохранить изменения.',
    );
    if (result.ok) setEditor(null);
  };

  const handleToggleDirective = (directiveId: string) => {
    toggleDirective(directiveId);
    setSaveStatus(null);
    void saveSettings();
  };

  const handleToggleSkill = (skillId: string) => {
    toggleSkill(skillId);
    setSaveStatus(null);
    void saveSettings();
  };

  const allEntries = useMemo<StarterListEntry[]>(() => {
    const items: StarterListEntry[] = [
      {
        id: 'role-default-general',
        group: 'role',
        groupLabel: 'Роль запуска',
        title: 'Основной агент',
        description: 'Без узкой роли · свободный режим запуска General Agent',
        active: enabledRoleIds.length === 0,
        metaText: enabledRoleIds.length === 0 ? 'Активна' : 'Не выбрана',
        badgeText: 'По умолчанию',
        actionKind: 'radio',
        onAction: () => {
          if (enabledRoleIds.length > 0) toggleAgentRole(enabledRoleIds[0]);
        },
      },
      ...roles.map((role) => ({
        id: `role-${role.id}`,
        group: 'role' as const,
        groupLabel: 'Роль запуска',
        title: role.name,
        description: role.tagline,
        active: enabledRoleIds.includes(role.id),
        metaText: `${role.defaultMode.toUpperCase()} · temp ${role.recommendedTemp.toFixed(2)}`,
        badgeText: enabledRoleIds.includes(role.id) ? 'Выбрана' : undefined,
        actionKind: 'radio' as const,
        onAction: () => toggleAgentRole(role.id),
      })),
      ...(
        [
          {
            field: 'systemPrompt',
            title: 'Системный промпт',
            description: 'Базовая установка агента.',
          },
          {
            field: 'instructions',
            title: 'Инструкции',
            description: 'Правила выполнения задач.',
          },
          {
            field: 'behaviorSchema',
            title: 'Схема поведения',
            description: 'Структура и ограничения поведения.',
          },
        ] as const
      ).map((item) => ({
        id: `instr-${item.field}`,
        group: 'instructions' as const,
        groupLabel: 'Базовая инструкция',
        title: item.title,
        description: item.description,
        active: true,
        metaText: `${estimateTextTokens(generalAgentConfig[item.field]).toLocaleString('ru-RU')} токенов`,
        badgeText: 'Редактор',
        actionKind: 'edit' as const,
        onAction: () => openGeneralEditor(item.field, item.title),
      })),
      ...memoryDocs.map((doc) => ({
        id: `mem-${doc.key}`,
        group: 'memory' as const,
        groupLabel: 'Глобальная память',
        title: `${doc.filename} · ${doc.title}`,
        description: doc.content.slice(0, 140) || 'Документ глобальной памяти',
        active: Boolean(doc.content.trim()),
        metaText: `${estimateTextTokens(doc.content.slice(0, 800)).toLocaleString('ru-RU')} токенов`,
        badgeText: 'Редактор',
        actionKind: 'edit' as const,
        onAction: () => openMemoryEditor(doc),
      })),      ...directives.map((directive) => ({
        id: `dir-${directive.id}`,
        group: 'directives' as const,
        groupLabel: 'Системное указание',
        title: directive.title,
        description: directive.instruction,
        active: directive.enabled,
        metaText: directive.category,
        badgeText: directive.enabled ? 'Включено' : 'Отключено',
        actionKind: 'checkbox' as const,
        onAction: () => handleToggleDirective(directive.id),
      })),
      ...skills.map((skill) => ({
        id: `skill-${skill.id}`,
        group: 'skills' as const,
        groupLabel: 'Навык',
        title: skill.title,
        description: skill.triggerHint,
        active: skill.enabled,
        metaText: `${estimateTextTokens(skill.contentMarkdown).toLocaleString('ru-RU')} токенов`,
        badgeText: skill.enabled ? 'Активен' : 'Выкл.',
        actionKind: 'checkbox' as const,
        onAction: () => handleToggleSkill(skill.id),
      })),
    ];
    return items;
  }, [roles, enabledRoleIds, generalAgentConfig, memoryDocs, directives, skills]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allEntries.filter((entry) => {
      if (groupFilter !== 'all' && entry.group !== groupFilter) return false;
      if (statusFilter === 'active' && !entry.active) return false;
      if (statusFilter === 'inactive' && entry.active) return false;
      if (!q) return true;
      return `${entry.title} ${entry.description} ${entry.groupLabel} ${entry.metaText}`
        .toLowerCase()
        .includes(q);
    });
  }, [allEntries, groupFilter, statusFilter, searchQuery]);

  const editorTokens = estimateTextTokens(editorDraft);

  const renderGroupIcon = (group: StarterListEntry['group']) => {
    switch (group) {
      case 'role':
        return <UserCheck className="h-4 w-4 text-blue-500" />;
      case 'instructions':
        return <Bot className="h-4 w-4 text-violet-500" />;
      case 'memory':
        return <FileText className="h-4 w-4 text-emerald-500" />;
      case 'directives':
        return <ShieldCheck className="h-4 w-4 text-amber-500" />;
      case 'skills':
        return <Sparkles className="h-4 w-4 text-cyan-500" />;
    }
  };

  const body = (
    <div className="space-y-4 pb-6">
      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Поведение и контекст режимов</h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">У каждого режима собственные инструкции и независимый набор подключаемых блоков.</p>
          </div>
          <span className="font-mono text-[11px] text-zinc-500">{estimateTextTokens(modeInstructionsDraft).toLocaleString('ru-RU')} токенов инструкций</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Режим системного контекста">
          {CHAT_MODE_IDS.map((mode) => (
            <button
              key={mode}
              type="button"
              role="tab"
              aria-selected={selectedMode === mode}
              onClick={() => setSelectedMode(mode)}
              className={cn(
                'rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
                selectedMode === mode
                  ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'
                  : 'border-zinc-200 text-zinc-600 hover:border-blue-300 dark:border-zinc-700 dark:text-zinc-300',
              )}
            >
              {CHAT_MODE_META[mode].code}
            </button>
          ))}
        </div>
        <div className="mt-3">
          <label htmlFor="mode-system-instructions" className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">
            Инструкции режима {selectedMode.toUpperCase()}
          </label>
          <textarea
            id="mode-system-instructions"
            value={modeInstructionsDraft}
            onChange={(event) => setModeInstructionsDraft(event.target.value)}
            rows={7}
            maxLength={20000}
            className="w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
          />
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              onClick={() => void saveModeInstructions()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500"
            >
              <Save className="h-3.5 w-3.5" />
              Сохранить инструкции
            </button>
          </div>
        </div>
        <div className="mt-4 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Карта формирования контекста</h3>
          <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">Показывает источник, место сборки и размер клиентских блоков. Серверные блоки измеряются в runtime.</p>
          <div className="mt-2 divide-y divide-zinc-100 dark:divide-zinc-800">
            {contextSections.map((section) => (
              <div key={section.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-zinc-800 dark:text-zinc-200">{section.title}</div>
                  <div className="truncate text-[10px] text-zinc-500 dark:text-zinc-400">{section.source} · {section.scope === 'server' ? 'сервер' : section.scope === 'provider' ? 'provider API' : 'клиент'}</div>
                </div>
                <div className="shrink-0 text-right font-mono text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  {!section.enabled ? 'OFF' : section.content.trim() ? `~${estimateTextTokens(section.content).toLocaleString('ru-RU')} ток.` : 'runtime'}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="mt-4 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Фактический запрос к модели</h3>
              <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">Снимок снимается на сервере непосредственно перед отправкой JSON в endpoint модели.</p>
              <p className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">Показывается запрос выбранной сессии. Последние снимки хранятся только в оперативной памяти backend (до 20 сессий) и очищаются при перезапуске.</p>
            </div>
            <button type="button" onClick={() => void loadRuntimeSnapshot()} disabled={runtimeSnapshotLoading} className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-[11px] font-medium text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200">
              {runtimeSnapshotLoading ? 'Загрузка…' : 'Обновить снимок'}
            </button>
          </div>
          {runtimeSnapshotError && <p role="alert" className="mt-2 text-[11px] text-red-600">{runtimeSnapshotError}</p>}
          {!runtimeSnapshot && !runtimeSnapshotLoading && !runtimeSnapshotError && (
            <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">Пока нет сохранённого запроса General Agent. Отправьте сообщение и обновите снимок.</p>
          )}
          {runtimeSnapshot && (
            <div className="mt-3 space-y-2">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900"><div className="text-[10px] text-zinc-500">Модель</div><div className="break-all text-xs font-medium">{runtimeSnapshot.model}</div></div>
                <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900"><div className="text-[10px] text-zinc-500">Раунд / статус</div><div className="text-xs font-medium">{runtimeSnapshot.round} · {runtimeSnapshot.status}</div></div>
                <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900"><div className="text-[10px] text-zinc-500">Prompt tokens</div><div className="text-xs font-medium tabular-nums">{runtimeSnapshot.counts.promptTokensExact !== null ? `${runtimeSnapshot.counts.promptTokensExact.toLocaleString('ru-RU')} · точно по ответу runtime` : `~${runtimeSnapshot.counts.promptTokensEstimate.toLocaleString('ru-RU')} · оценка`}</div></div>
                <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900"><div className="text-[10px] text-zinc-500">Сообщения / инструменты</div><div className="text-xs font-medium tabular-nums">{runtimeSnapshot.messages.length} / {runtimeSnapshot.toolCount}</div></div>
              </div>
              <div className="text-[10px] text-zinc-500">Provider: {runtimeSnapshot.providerId ?? 'unknown'} · {runtimeSnapshot.endpoint} · {runtimeSnapshot.requestBodyBytes.toLocaleString('ru-RU')} байт · {new Date(runtimeSnapshot.capturedAt).toLocaleString('ru-RU')}</div>
              <div className="grid gap-2 sm:grid-cols-3">
                <div className="rounded-lg border border-zinc-200 p-2 dark:border-zinc-800"><div className="text-[10px] text-zinc-500">Текст сообщений</div><div className="text-xs font-medium">~{runtimeSnapshot.counts.messageTokensEstimate.toLocaleString('ru-RU')} ток.</div></div>
                <div className="rounded-lg border border-zinc-200 p-2 dark:border-zinc-800"><div className="text-[10px] text-zinc-500">Схемы инструментов</div><div className="text-xs font-medium">~{runtimeSnapshot.counts.toolSchemaTokensEstimate.toLocaleString('ru-RU')} ток.</div></div>
                <div className="rounded-lg border border-zinc-200 p-2 dark:border-zinc-800"><div className="text-[10px] text-zinc-500">Итого по оценщику</div><div className="text-xs font-medium">~{runtimeSnapshot.counts.promptTokensEstimate.toLocaleString('ru-RU')} ток.</div></div>
              </div>
              {runtimeSnapshot.counts.systemContentTokensExact !== undefined && (
                <div className="rounded-lg border border-zinc-200 p-2 text-[11px] dark:border-zinc-800">
                  <div className="font-medium">Точная токенизация system prompt</div>
                  <div className="mt-1 text-zinc-500 dark:text-zinc-400">
                    {runtimeSnapshot.counts.systemContentTokensExact !== null
                      ? `${runtimeSnapshot.counts.systemContentTokensExact.toLocaleString('ru-RU')} токенов · tokenizer llama.cpp`
                      : 'Недоступна для выбранного провайдера или endpoint /tokenize.'}
                  </div>
                </div>
              )}
              {runtimeSnapshot.sourceSegments && runtimeSnapshot.sourceSegments.length > 0 && (
                <details className="rounded-lg border border-zinc-200 px-2.5 py-2 dark:border-zinc-800">
                  <summary className="cursor-pointer text-[11px] font-medium">Происхождение фрагментов контекста ({runtimeSnapshot.sourceSegments.length})</summary>
                  <p className="mt-1 text-[10px] text-zinc-500">Токены распределяются последовательной токенизацией префиксов фактического system prompt. Если добавление следующей секции меняет пограничные BPE-токены, они относятся к этой секции. Разделители, промежутки и хвост без источника учитываются отдельно.</p>
                  <div className="mt-2 space-y-1">
                    {runtimeSnapshot.sourceSegments.map((segment, index) => (
                      <div key={`${segment.id}-${index}`} className="rounded-md bg-zinc-50 p-2 dark:bg-zinc-900">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-medium">{segment.title}</span>
                          <span className="text-[10px] tabular-nums text-zinc-500">
                            {segment.exactTokens !== null ? `${segment.exactTokens.toLocaleString('ru-RU')} ток. · доля общего` : segment.status === 'matched' ? 'токены не рассчитаны' : segment.status}
                          </span>
                        </div>
                        <div className="mt-0.5 break-all text-[10px] text-zinc-500">{segment.id} · {segment.source} · {segment.scope}</div>
                        <div className="mt-0.5 text-[10px] text-zinc-500">
                          {segment.startChar !== null ? `символы ${segment.startChar}–${segment.endChar}` : 'без диапазона в system message'} · {segment.contentChars.toLocaleString('ru-RU')} симв.
                        </div>
                        <div className="mt-0.5 break-all font-mono text-[9px] text-zinc-400">SHA-256: {segment.sha256}</div>
                      </div>
                    ))}
                  </div>
                </details>
              )}
              {runtimeSnapshot.counts.systemContentTokensUnattributed !== undefined && runtimeSnapshot.counts.systemContentTokensUnattributed !== null && (
                <div className="rounded-lg border border-dashed border-zinc-300 p-2 text-[10px] text-zinc-500 dark:border-zinc-700">
                  Неразмеченный текст, разделители и хвост: {runtimeSnapshot.counts.systemContentTokensUnattributed.toLocaleString('ru-RU')} ток.
                </div>
              )}
              <div className="space-y-1">
                {runtimeSnapshot.messages.map((message, index) => (
                  <details key={`${index}-${message.role}`} className="rounded-lg border border-zinc-200 px-2.5 py-2 dark:border-zinc-800">
                    <summary className="cursor-pointer text-[11px] font-medium">{index + 1}. {message.role} · ~{message.estimatedTokens.toLocaleString('ru-RU')} ток. · {message.contentChars.toLocaleString('ru-RU')} симв.{message.tool_calls?.length ? ` · ${message.tool_calls.length} tool calls` : ''}</summary>
                    {message.content !== null && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-50 p-2 text-[10px] dark:bg-zinc-950">{message.content}</pre>}
                    {message.tool_calls && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-50 p-2 text-[10px] dark:bg-zinc-950">{JSON.stringify(message.tool_calls, null, 2)}</pre>}
                  </details>
                ))}
              </div>
              <details className="rounded-lg border border-zinc-200 px-2.5 py-2 dark:border-zinc-800">
                <summary className="cursor-pointer text-[11px] font-medium">Полный фактический JSON payload</summary>
                <pre className="mt-2 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-50 p-2 text-[10px] dark:bg-zinc-950">{JSON.stringify(runtimeSnapshot.request, null, 2)}</pre>
              </details>
              <p className="text-[10px] text-zinc-500">Chat template: {runtimeSnapshot.chatTemplate.note}</p>
            </div>
          )}
        </div>

        <div className="mt-4 border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Блоки, подключаемые в {selectedMode.toUpperCase()}</h3>
          <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">Отключение блока влияет на сборку начального контекста; часть блоков подключается на сервере. Базовая личность и серверные ограничения безопасности остаются обязательными.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {contextBlockOptions.map((option) => (
              <label key={option.key} className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 p-2.5 dark:border-zinc-800">
                <input
                  type="checkbox"
                  checked={selectedModePolicy.contextBlocks[option.key]}
                  onChange={() => toggleContextBlock(option.key)}
                  className="mt-0.5 h-4 w-4 accent-blue-600"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">{option.title}</span>
                  <span className="mt-0.5 block text-[11px] text-zinc-500 dark:text-zinc-400">{option.description}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            Роль:{' '}
            <strong className="font-medium text-zinc-800 dark:text-zinc-200">
              {activeRole?.name ?? 'Основной агент'}
            </strong>
          </span>
          <span>
            Указаний:{' '}
            <strong className="font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
              {activeDirectives} / {directives.length}
            </strong>
          </span>
          <span>
            Навыков:{' '}
            <strong className="font-medium tabular-nums text-zinc-800 dark:text-zinc-200">
              {activeSkills} / {skills.length}
            </strong>
          </span>
          <span>
            Проект:{' '}
            <strong className="font-medium text-zinc-800 dark:text-zinc-200">
              {activeProject
                ? `${activeProject.name} (${files.filter((f) => f.inContext).length} файлов)`
                : 'не выбран'}
            </strong>
          </span>
        </div>
        <span className="font-mono text-xs tabular-nums text-zinc-700 dark:text-zinc-200">
          ~{systemContextTokens.toLocaleString('ru-RU')} токенов (оценка · {systemContext.length.toLocaleString('ru-RU')} симв.)
        </span>
      </div>

      {saveStatus && (
        <p role="status" className="text-xs text-zinc-500 dark:text-zinc-400">
          {saveStatus}
        </p>
      )}

      <UniversalListToolbar
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Поиск по ролям, инструкциям, памяти, директивам и навыкам…"
        searchAriaLabel="Поиск по элементам стартового контекста"
        filters={[
          {
            id: 'starter-context-group-filter',
            ariaLabel: 'Категория стартового контекста',
            value: groupFilter,
            onChange: (value) => setGroupFilter(value as StarterGroupFilter),
            options: [
              { value: 'all', label: `Все слои (${allEntries.length})` },
              { value: 'role', label: `Роль запуска (${roles.length + 1})` },
              { value: 'instructions', label: 'Инструкции ядра (3)' },
              { value: 'memory', label: `Глобальная память (${memoryDocs.length})` },
              { value: 'directives', label: `Указания (${directives.length})` },
              { value: 'skills', label: `Навыки (${skills.length})` },
            ],
          },
          {
            id: 'starter-context-status-filter',
            ariaLabel: 'Состояние элемента',
            value: statusFilter,
            onChange: (value) => setStatusFilter(value as StarterStatusFilter),
            options: [
              { value: 'all', label: 'Любое состояние' },
              { value: 'active', label: 'Активные' },
              { value: 'inactive', label: 'Неактивные' },
            ],
          },
        ]}
      />

      <UniversalListStateView
        totalCount={allEntries.length}
        filteredCount={filteredEntries.length}
        hasSearch={Boolean(searchQuery.trim())}
        hasActiveFilters={groupFilter !== 'all' || statusFilter !== 'all'}
        emptyIcon={<Layers3 className="h-8 w-8 text-zinc-400" />}
        emptyTitle="Слои стартового контекста отсутствуют"
        onResetSearch={() => setSearchQuery('')}
        onResetFilters={() => {
          setGroupFilter('all');
          setStatusFilter('all');
        }}
      >
        <div className="space-y-2">
          {filteredEntries.map((entry) => (
            <UniversalListCard
              key={entry.id}
              icon={renderGroupIcon(entry.group)}
              selected={entry.active && entry.actionKind !== 'edit'}
              title={entry.title}
              badges={
                <>
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {entry.groupLabel}
                  </span>
                  {entry.badgeText && (
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[10px]',
                        entry.active
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400',
                      )}
                    >
                      {entry.badgeText}
                    </span>
                  )}
                </>
              }
              subtitle={entry.description}
              meta={<span>{entry.metaText}</span>}
              onOpen={entry.onAction}
              openAriaLabel={`${entry.actionKind === 'edit' ? 'Редактировать' : 'Выбрать'}: ${entry.title}`}
              actions={
                entry.actionKind === 'edit' ? (
                  <button
                    type="button"
                    onClick={entry.onAction}
                    className="h-7 rounded-md border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-blue-600 hover:bg-blue-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-blue-400 dark:hover:bg-zinc-800 whitespace-nowrap"
                  >
                    Открыть редактор
                  </button>
                ) : (
                  <input
                    type={entry.actionKind}
                    name={entry.actionKind === 'radio' ? 'starter-context-role' : undefined}
                    checked={entry.active}
                    onChange={entry.onAction}
                    aria-label={entry.title}
                    className="h-4 w-4 cursor-pointer accent-blue-600"
                  />
                )
              }
            />
          ))}
        </div>
      </UniversalListStateView>

      {/* Live Assembled System Context & Token Budget */}
      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              <Layers3 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
              Предпросмотр клиентской части system context
            </h2>
            <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
              Клиентская часть системного контекста с выбранным режимом. Runtime отдельно добавляет динамические ограничения и доступные инструменты.
            </p>
          </div>
          <div className="shrink-0 text-right font-mono text-xs tabular-nums text-zinc-600 dark:text-zinc-300">
            <div>Окно: {inferenceSettings.contextSize.toLocaleString('ru-RU')} ток.</div>
            <div className="text-[10px] text-zinc-500">
              {observedPromptTokens === null
                ? 'Последний запрос: нет данных'
                : `Последний запрос: ${observedPromptTokens.toLocaleString('ru-RU')} (${observedContextPercent}%) · остаток ${remainingAfterReserve?.toLocaleString('ru-RU')}`}
            </div>
          </div>
        </div>

        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-blue-600 dark:text-blue-400">
            Показать полный собранный контекст ({systemContextTokens.toLocaleString('ru-RU')} токенов)
          </summary>
          <pre className="mt-3 max-h-[520px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-[11px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
            {systemContext || 'Стартовый контекст пуст.'}
          </pre>
        </details>
      </section>

      {editor && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSavingEditor) setEditor(null);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="starter-context-editor-title"
            className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-700 dark:bg-[#111114]"
          >
            <div className="flex items-center justify-between gap-3">
              <h2
                id="starter-context-editor-title"
                className="text-sm font-semibold text-zinc-900 dark:text-zinc-100"
              >
                {editor.title}
              </h2>
              <button
                type="button"
                onClick={() => setEditor(null)}
                disabled={isSavingEditor}
                aria-label="Закрыть редактор"
                className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              autoFocus
              value={editorDraft}
              onChange={(event) => setEditorDraft(event.target.value)}
              className="mt-4 min-h-[280px] flex-1 resize-y rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                {editorTokens.toLocaleString('ru-RU')} токенов · оценка
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditor(null)}
                  disabled={isSavingEditor}
                  className="h-8 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveEditor()}
                  disabled={isSavingEditor}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-60"
                >
                  <Save className="h-3.5 w-3.5" />
                  {isSavingEditor ? 'Сохранение…' : 'Сохранить'}
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );

  if (embedded) {
    return body;
  }

  return (
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Layers3 className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Стартовый контекст</h1>
        </div>
      </PageHeader>
      <PageContent>{body}</PageContent>
    </AIResourcePageLayout>
  );
};
