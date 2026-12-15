import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  FileText,
  Loader2,
  Pencil,
  Play,
  Save,
  Settings,
  Terminal,
} from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { useNavigationFacade, useProjectsFacade } from '../../store/facades';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { ScriptSectionId } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { requestDeleteWarning } from '../../utils/deleteWarning';
import { AI_RESOURCE_STYLES, getPageUiTokens } from '../../utils/uiStyle';
import {
  AGENT_SCRIPT_CATEGORY_LABELS,
  AGENT_SCRIPT_MODE_LABELS,
  type AgentScriptCategory,
  type AgentScriptDefinition,
  type AgentScriptExecutionMode,
  type AgentScriptRunResult,
  type AgentScriptsSettings,
  type AgentScriptsStoreState,
  type AgentScriptTargetOption,
} from '../../../shared/contracts/agentScripts';

interface ScriptFormState {
  name: string;
  category: AgentScriptCategory;
  description: string;
  assignedAgentId: string;
  trigger: string;
  triggerKeywordsText: string;
  mode: AgentScriptExecutionMode;
  patternOrQuery: string;
  excludeGlobsText: string;
  maxItems: number;
  readOnly: boolean;
  enabled: boolean;
  autoDelegate: boolean;
}

const DEFAULT_SETTINGS: AgentScriptsSettings = {
  autoDelegateDiscoveryToResearcher: true,
  defaultResearcherAgentId: 'researcher',
  autoInjectIntoSubagent: true,
  readOnlyStrict: true,
  maxOutputChars: 8000,
};

function createEmptyFormState(defaultAgentId = 'researcher'): ScriptFormState {
  return {
    name: '',
    category: 'discovery',
    description: '',
    assignedAgentId: defaultAgentId,
    trigger: 'Изучение проекта',
    triggerKeywordsText: 'изучение проекта, структура, файлы',
    mode: 'project-inventory',
    patternOrQuery: '',
    excludeGlobsText: 'node_modules, .git, dist, build, dev-dist, .next, coverage',
    maxItems: 100,
    readOnly: true,
    enabled: true,
    autoDelegate: true,
  };
}

function formFromScript(script: AgentScriptDefinition): ScriptFormState {
  return {
    name: script.name,
    category: script.category,
    description: script.description,
    assignedAgentId: script.assignedAgentId,
    trigger: script.trigger,
    triggerKeywordsText: script.triggerKeywords.join(', '),
    mode: script.mode,
    patternOrQuery: script.patternOrQuery,
    excludeGlobsText: script.excludeGlobs.join(', '),
    maxItems: script.maxItems,
    readOnly: script.readOnly,
    enabled: script.enabled,
    autoDelegate: script.autoDelegate,
  };
}

function formatRunDate(value: string | null): string {
  if (!value) return 'Ещё не запускался';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleString('ru-RU');
}

export const AgentScriptsPage: React.FC = () => {
  const uiStyle = useOneCoreStore((state) => state.uiStyle);
  const tokens = getPageUiTokens(uiStyle);
  const { scriptSection, setScriptSection } = useNavigationFacade();
  const { activeProjectId, projects } = useProjectsFacade();

  const [scripts, setScripts] = useState<AgentScriptDefinition[]>([]);
  const [settings, setSettings] = useState<AgentScriptsSettings>(DEFAULT_SETTINGS);
  const [availableAgents, setAvailableAgents] = useState<AgentScriptTargetOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [agentFilter, setAgentFilter] = useState<string>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingScript, setEditingScript] = useState<AgentScriptDefinition | null>(null);
  const [formState, setFormState] = useState<ScriptFormState>(() => createEmptyFormState());
  const [savingForm, setSavingForm] = useState(false);

  const [runningScriptIds, setRunningScriptIds] = useState<string[]>([]);
  const [lastRunResult, setLastRunResult] = useState<AgentScriptRunResult | null>(null);

  const [settingsDraft, setSettingsDraft] = useState<AgentScriptsSettings>(DEFAULT_SETTINGS);
  const [assignmentDraft, setAssignmentDraft] = useState<
    Record<string, { assignedAgentId: string; autoDelegate: boolean; enabled: boolean }>
  >({});
  const [savingSettings, setSavingSettings] = useState(false);

  const hydrateState = useCallback((state: AgentScriptsStoreState, agents: AgentScriptTargetOption[]) => {
    setScripts(state.scripts);
    setSettings(state.settings);
    setSettingsDraft(state.settings);
    setAvailableAgents(agents);
    const nextAssignments: Record<string, { assignedAgentId: string; autoDelegate: boolean; enabled: boolean }> = {};
    for (const s of state.scripts) {
      nextAssignments[s.id] = {
        assignedAgentId: s.assignedAgentId,
        autoDelegate: s.autoDelegate,
        enabled: s.enabled,
      };
    }
    setAssignmentDraft(nextAssignments);
  }, []);

  const loadScriptsState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch('/api/agent-scripts', {
        headers: { Accept: 'application/json' },
      });
      const data = (await response.json()) as {
        ok?: boolean;
        state?: AgentScriptsStoreState;
        availableAgents?: AgentScriptTargetOption[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.state) {
        throw new Error(data.error || `Не удалось загрузить скрипты (HTTP ${response.status})`);
      }
      hydrateState(data.state, data.availableAgents ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить систему скриптов агентов');
    } finally {
      setLoading(false);
    }
  }, [hydrateState]);

  useEffect(() => {
    void loadScriptsState();
  }, [loadScriptsState]);

  const agentLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const opt of availableAgents) {
      map.set(opt.id, opt.label);
    }
    return map;
  }, [availableAgents]);

  const filteredScripts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scripts.filter((script) => {
      if (categoryFilter !== 'all' && script.category !== categoryFilter) return false;
      if (agentFilter !== 'all' && script.assignedAgentId !== agentFilter) return false;
      if (!q) return true;
      const agentLabel = agentLabelMap.get(script.assignedAgentId) ?? script.assignedAgentId;
      return [
        script.name,
        script.description,
        script.trigger,
        script.triggerKeywords.join(' '),
        script.mode,
        agentLabel,
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [scripts, searchQuery, categoryFilter, agentFilter, agentLabelMap]);

  const openCreateModal = () => {
    setEditingScript(null);
    setFormState(createEmptyFormState(settings.defaultResearcherAgentId || 'researcher'));
    setLastRunResult(null);
    setModalOpen(true);
  };

  const openEditModal = (script: AgentScriptDefinition) => {
    setEditingScript(script);
    setFormState(formFromScript(script));
    setLastRunResult(null);
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setEditingScript(null);
  };

  const handleSaveScript = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!formState.name.trim()) return;
    setSavingForm(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        name: formState.name.trim(),
        category: formState.category,
        description: formState.description.trim(),
        assignedAgentId: formState.assignedAgentId,
        trigger: formState.trigger.trim() || 'Ручной запуск',
        triggerKeywords: formState.triggerKeywordsText
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
        mode: formState.mode,
        patternOrQuery: formState.patternOrQuery,
        excludeGlobs: formState.excludeGlobsText
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
        maxItems: Number(formState.maxItems) || 100,
        readOnly: settings.readOnlyStrict ? true : formState.readOnly,
        enabled: formState.enabled,
        autoDelegate: formState.autoDelegate,
      };
      const url = editingScript
        ? `/api/agent-scripts/${encodeURIComponent(editingScript.id)}`
        : '/api/agent-scripts';
      const response = await apiFetch(url, {
        method: editingScript ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        state?: AgentScriptsStoreState;
        availableAgents?: AgentScriptTargetOption[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.state) {
        throw new Error(data.error || 'Не удалось сохранить скрипт');
      }
      hydrateState(data.state, data.availableAgents ?? availableAgents);
      setNotice(editingScript ? `Скрипт «${payload.name}» обновлён.` : `Скрипт «${payload.name}» создан.`);
      closeModal();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить скрипт');
    } finally {
      setSavingForm(false);
    }
  };

  const handleRunScript = async (script: AgentScriptDefinition, showModalAfter = false) => {
    if (runningScriptIds.includes(script.id)) return;
    setRunningScriptIds((prev) => [...prev, script.id]);
    setError(null);
    setNotice(null);
    try {
      const targetProjectId = activeProjectId || projects[0]?.id || undefined;
      const response = await apiFetch(`/api/agent-scripts/${encodeURIComponent(script.id)}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: targetProjectId,
          query: script.patternOrQuery || undefined,
        }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        result?: AgentScriptRunResult;
        state?: AgentScriptsStoreState;
        error?: string;
      };
      if (data.state) {
        hydrateState(data.state, availableAgents);
      }
      if (data.result) {
        setLastRunResult(data.result);
        if (showModalAfter) {
          setEditingScript(script);
          setFormState(formFromScript(script));
          setModalOpen(true);
        }
        if (data.result.ok) {
          setNotice(`Скрипт «${script.name}» выполнен за ${data.result.durationMs} мс: ${data.result.summary}`);
        } else {
          setError(data.result.summary || data.error || 'Скрипт завершился с ошибкой');
        }
      } else if (!response.ok || !data.ok) {
        throw new Error(data.error || 'Не удалось выполнить скрипт');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка выполнения скрипта');
    } finally {
      setRunningScriptIds((prev) => prev.filter((id) => id !== script.id));
    }
  };

  const handleDeleteScript = async (script: AgentScriptDefinition) => {
    const confirmed = await requestDeleteWarning({
      variant: 'simple',
      title: 'Удалить скрипт агента?',
      description: 'Пользовательский скрипт будет удалён без возможности восстановления.',
      itemName: script.name,
    });
    if (!confirmed) return;
    setError(null);
    setNotice(null);
    try {
      const response = await apiFetch(`/api/agent-scripts/${encodeURIComponent(script.id)}`, {
        method: 'DELETE',
      });
      const data = (await response.json()) as {
        ok?: boolean;
        state?: AgentScriptsStoreState;
        availableAgents?: AgentScriptTargetOption[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.state) {
        throw new Error(data.error || 'Не удалось удалить скрипт');
      }
      hydrateState(data.state, data.availableAgents ?? availableAgents);
      setNotice(`Скрипт «${script.name}» удалён.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось удалить скрипт');
    }
  };

  const handleSaveSettings = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      const assignments = Object.entries(assignmentDraft).map(([scriptId, item]) => ({
        scriptId,
        assignedAgentId: item.assignedAgentId,
        autoDelegate: item.autoDelegate,
        enabled: item.enabled,
      }));
      const response = await apiFetch('/api/agent-scripts/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: settingsDraft,
          assignments,
        }),
      });
      const data = (await response.json()) as {
        ok?: boolean;
        state?: AgentScriptsStoreState;
        availableAgents?: AgentScriptTargetOption[];
        error?: string;
      };
      if (!response.ok || !data.ok || !data.state) {
        throw new Error(data.error || 'Не удалось сохранить настройки скриптов');
      }
      hydrateState(data.state, data.availableAgents ?? availableAgents);
      setNotice('Настройки и назначения скриптов для агентов сохранены.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить настройки скриптов');
    } finally {
      setSavingSettings(false);
    }
  };

  const autoDelegatedCount = useMemo(
    () => scripts.filter((s) => s.enabled && s.autoDelegate).length,
    [scripts],
  );

  const tabItems = useMemo(
    () => [
      { id: 'list', label: 'Список скриптов', icon: <FileText className="h-4 w-4" /> },
      { id: 'settings', label: 'Настройки скриптов', icon: <Settings className="h-4 w-4" /> },
    ],
    [],
  );

  return (
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Terminal className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Скрипты агентов</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <SecondaryTabBar
          ariaLabel="Разделы скриптов агентов"
          navItemId="agent-scripts"
          items={tabItems}
          selectedId={scriptSection}
          onSelect={(id) => setScriptSection(id as ScriptSectionId)}
          footer={
            <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span>
                Скриптов: <strong className="text-zinc-900 dark:text-zinc-100">{scripts.length}</strong> · Автоделегация:{' '}
                <strong className="text-zinc-900 dark:text-zinc-100">{autoDelegatedCount}</strong> · Исследователь:{' '}
                <strong className="text-zinc-900 dark:text-zinc-100">
                  {agentLabelMap.get(settings.defaultResearcherAgentId) ?? settings.defaultResearcherAgentId}
                </strong>
              </span>
              <span>
                Активный проект:{' '}
                <strong className="text-zinc-900 dark:text-zinc-100">
                  {projects.find((p) => p.id === activeProjectId)?.name ?? projects[0]?.name ?? 'не выбран'}
                </strong>
              </span>
            </div>
          }
        />

        {notice && (
          <div
            role="status"
            className="mb-3 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
        )}

        {error && scriptSection === 'settings' && (
          <div
            role="alert"
            className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200"
          >
            {error}
          </div>
        )}

        {scriptSection === 'list' ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="min-h-0 flex-1 overflow-y-auto pb-5 space-y-3">
              <UniversalListToolbar
                searchValue={searchQuery}
                onSearchChange={setSearchQuery}
                searchPlaceholder="Поиск скриптов по названию, триггеру или агенту…"
                searchAriaLabel="Поиск скриптов агентов"
                filters={[
                  {
                    id: 'agent-scripts-category-filter',
                    ariaLabel: 'Категория скрипта',
                    value: categoryFilter,
                    onChange: setCategoryFilter,
                    options: [
                      { value: 'all', label: 'Все категории' },
                      ...Object.entries(AGENT_SCRIPT_CATEGORY_LABELS).map(([value, label]) => ({
                        value,
                        label,
                      })),
                    ],
                  },
                  {
                    id: 'agent-scripts-agent-filter',
                    ariaLabel: 'Назначенный агент',
                    value: agentFilter,
                    onChange: setAgentFilter,
                    options: [
                      { value: 'all', label: 'Все агенты' },
                      ...availableAgents.map((agent) => ({
                        value: agent.id,
                        label: agent.label,
                      })),
                    ],
                  },
                ]}
                addAction={{
                  label: 'ДОБАВИТЬ',
                  onClick: openCreateModal,
                  ariaLabel: 'Добавить новый скрипт агента',
                }}
              />

              <div className="flex items-center justify-between text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                <span>
                  {filteredScripts.length} из {scripts.length} скриптов
                </span>
                {loading && scripts.length > 0 && <span>Обновление…</span>}
              </div>

              <UniversalListStateView
                loading={loading}
                loadingText="Загрузка скриптов агентов…"
                error={error}
                onRetry={() => void loadScriptsState()}
                totalCount={scripts.length}
                filteredCount={filteredScripts.length}
                hasSearch={Boolean(searchQuery.trim())}
                hasActiveFilters={categoryFilter !== 'all' || agentFilter !== 'all'}
                emptyIcon={<Terminal className="h-8 w-8 text-zinc-400" />}
                emptyTitle="Скриптов пока нет"
                emptyDescription="Добавьте скрипт автоматизации, чтобы делегировать рутинный анализ субагенту-исследователю."
                emptyAction={
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className={cn('h-8 px-3 text-xs font-medium whitespace-nowrap', tokens.inputRadius, tokens.accentButton)}
                  >
                    + ДОБАВИТЬ
                  </button>
                }
                onResetSearch={() => setSearchQuery('')}
                onResetFilters={() => {
                  setCategoryFilter('all');
                  setAgentFilter('all');
                }}
              >
                <div className="space-y-2.5">
                  {filteredScripts.map((script) => {
                    const isRunning = runningScriptIds.includes(script.id);
                    const agentLabel = agentLabelMap.get(script.assignedAgentId) ?? script.assignedAgentId;
                    return (
                      <UniversalListCard
                        key={script.id}
                        icon={
                          <span
                            className={cn(
                              'mt-1 block h-2.5 w-2.5 rounded-full',
                              !script.enabled
                                ? 'bg-zinc-400'
                                : script.lastRunStatus === 'error'
                                  ? 'bg-rose-500'
                                  : 'bg-emerald-500',
                            )}
                          />
                        }
                        title={script.name}
                        badges={
                          <>
                            <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                              {AGENT_SCRIPT_CATEGORY_LABELS[script.category]}
                            </span>
                            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-950/40 dark:text-blue-300">
                              {agentLabel}
                            </span>
                            {script.autoDelegate && script.enabled && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                                Автоделегация
                              </span>
                            )}
                            {!script.enabled && (
                              <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                                Отключён
                              </span>
                            )}
                          </>
                        }
                        subtitle={script.description || undefined}
                        meta={
                          <>
                            <span>Триггер: {script.trigger}</span>
                            <span>Режим: {AGENT_SCRIPT_MODE_LABELS[script.mode]}</span>
                            <span>Запусков: {script.executionCount}</span>
                            {script.avgDurationMs > 0 && <span>Ср. время: {script.avgDurationMs} мс</span>}
                            <span>Последний запуск: {formatRunDate(script.lastRunAt)}</span>
                          </>
                        }
                        onOpen={() => openEditModal(script)}
                        openAriaLabel={`Редактировать скрипт «${script.name}»`}
                        actions={
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRunScript(script, true)}
                              disabled={isRunning || !script.enabled}
                              title="Выполнить скрипт на активном проекте"
                              className="inline-flex h-7 items-center gap-1 rounded-md border border-blue-200 px-2 text-[11px] font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blue-900 dark:text-blue-300 dark:hover:bg-blue-950/40"
                            >
                              {isRunning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                              <span>{isRunning ? 'Запуск…' : 'Тест'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(script)}
                              title="Редактировать скрипт"
                              aria-label={`Редактировать скрипт «${script.name}»`}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-blue-600 dark:hover:bg-zinc-800"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        }
                        onDelete={!script.builtin ? () => void handleDeleteScript(script) : undefined}
                        deleteAriaLabel={`Удалить скрипт «${script.name}»`}
                        deleteTitle="Удалить скрипт"
                      />
                    );
                  })}
                </div>
              </UniversalListStateView>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSaveSettings(e)} className="min-h-0 flex-1 overflow-y-auto pb-6 space-y-4">
            <section className={cn(AI_RESOURCE_STYLES.panel, 'p-4 space-y-4')}>
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <Bot className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  Политика автоделегирования исследователю
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  Когда основной агент доходит до этапа изучения проекта или поиска контекста, задача автоматически
                  направляется выбранному субагенту-исследователю. Назначенный ему скрипт мгновенно собирает данные без
                  расхода лишних шагов модели, а исследователь фильтрует срез и возвращает компактный отчёт.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className="space-y-1.5">
                  <span className={AI_RESOURCE_STYLES.label}>Исследователь по умолчанию</span>
                  <select
                    value={settingsDraft.defaultResearcherAgentId}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({ ...prev, defaultResearcherAgentId: e.target.value }))
                    }
                    className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
                  >
                    {availableAgents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1.5">
                  <span className={AI_RESOURCE_STYLES.label}>Лимит символов вывода скрипта</span>
                  <input
                    type="number"
                    min={1000}
                    max={32000}
                    step={500}
                    value={settingsDraft.maxOutputChars}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({
                        ...prev,
                        maxOutputChars: Number(e.target.value) || 8000,
                      }))
                    }
                    className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
                  />
                </label>
              </div>

              <div className="space-y-2.5 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <label className="flex items-center gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.autoDelegateDiscoveryToResearcher}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({
                        ...prev,
                        autoDelegateDiscoveryToResearcher: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
                  />
                  <span>Автоматически делегировать задачи изучения проекта субагенту-исследователю</span>
                </label>

                <label className="flex items-center gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.autoInjectIntoSubagent}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({
                        ...prev,
                        autoInjectIntoSubagent: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
                  />
                  <span>Автоматически запускать назначенный скрипт и передавать результат исследователю на фильтрацию</span>
                </label>

                <label className="flex items-center gap-2.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.readOnlyStrict}
                    onChange={(e) =>
                      setSettingsDraft((prev) => ({
                        ...prev,
                        readOnlyStrict: e.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
                  />
                  <span>Строгий режим read-only: запрещать скриптам изменение файлов проекта</span>
                </label>
              </div>
            </section>

            <section className={cn(AI_RESOURCE_STYLES.panel, 'p-4 space-y-3')}>
              <div>
                <h2 className={AI_RESOURCE_STYLES.title}>Назначение скриптов конкретным агентам</h2>
                <p className={cn(AI_RESOURCE_STYLES.description, 'mt-0.5')}>
                  Выберите, какой агент получает каждый скрипт и запускается ли он автоматически при делегировании.
                </p>
              </div>

              <div className="space-y-2.5">
                {scripts.map((script) => {
                  const row = assignmentDraft[script.id] ?? {
                    assignedAgentId: script.assignedAgentId,
                    autoDelegate: script.autoDelegate,
                    enabled: script.enabled,
                  };
                  return (
                    <div
                      key={script.id}
                      className="flex flex-col gap-3 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {script.name}
                          </span>
                          <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                            {script.trigger}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                          Режим: {AGENT_SCRIPT_MODE_LABELS[script.mode]}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 shrink-0">
                        <select
                          aria-label={`Агент для скрипта ${script.name}`}
                          value={row.assignedAgentId}
                          onChange={(e) =>
                            setAssignmentDraft((prev) => ({
                              ...prev,
                              [script.id]: { ...row, assignedAgentId: e.target.value },
                            }))
                          }
                          className="h-8 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200"
                        >
                          {availableAgents.map((agent) => (
                            <option key={agent.id} value={agent.id}>
                              {agent.label}
                            </option>
                          ))}
                        </select>

                        <label className="flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={row.autoDelegate}
                            onChange={(e) =>
                              setAssignmentDraft((prev) => ({
                                ...prev,
                                [script.id]: { ...row, autoDelegate: e.target.checked },
                              }))
                            }
                            className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
                          />
                          <span>Авто</span>
                        </label>

                        <label className="flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={row.enabled}
                            onChange={(e) =>
                              setAssignmentDraft((prev) => ({
                                ...prev,
                                [script.id]: { ...row, enabled: e.target.checked },
                              }))
                            }
                            className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
                          />
                          <span>Активен</span>
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingSettings}
                className={cn(
                  'inline-flex h-9 items-center gap-2 px-4 text-xs font-semibold whitespace-nowrap transition disabled:opacity-50',
                  tokens.inputRadius,
                  tokens.accentButton,
                )}
              >
                {savingSettings ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                <span>{savingSettings ? 'Сохранение…' : 'Сохранить настройки'}</span>
              </button>
            </div>
          </form>
        )}
      </PageContent>

      <UniversalModal
        open={modalOpen}
        onClose={closeModal}
        title={editingScript ? `Скрипт: ${editingScript.name}` : 'Новый скрипт агента'}
        subtitle={
          editingScript
            ? `ID: ${editingScript.id}${editingScript.builtin ? ' · системный шаблон' : ''}`
            : 'Параметры детерминированного скрипта для субагента'
        }
        maxWidthClass="max-w-2xl"
        footer={
          <>
            {editingScript && (
              <button
                type="button"
                onClick={() => void handleRunScript(editingScript)}
                disabled={runningScriptIds.includes(editingScript.id) || !formState.enabled}
                className={AI_RESOURCE_STYLES.secondaryButton}
              >
                {runningScriptIds.includes(editingScript.id) ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>Запустить тест</span>
              </button>
            )}
            <button type="button" onClick={closeModal} className={AI_RESOURCE_STYLES.secondaryButton}>
              Отмена
            </button>
            <button
              type="submit"
              form="agent-script-modal-form"
              disabled={savingForm || !formState.name.trim()}
              className={cn(
                'inline-flex h-9 items-center gap-1.5 px-4 text-xs font-semibold whitespace-nowrap transition disabled:opacity-50',
                tokens.inputRadius,
                tokens.accentButton,
              )}
            >
              {savingForm ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              <span>{editingScript ? 'Сохранить' : 'Создать'}</span>
            </button>
          </>
        }
      >
        <form id="agent-script-modal-form" onSubmit={(e) => void handleSaveScript(e)} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Название скрипта</span>
              <input
                type="text"
                required
                value={formState.name}
                onChange={(e) => setFormState((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="Например: Быстрая карта роутов"
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              />
            </label>

            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Категория</span>
              <select
                value={formState.category}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, category: e.target.value as AgentScriptCategory }))
                }
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              >
                {Object.entries(AGENT_SCRIPT_CATEGORY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Назначенный агент</span>
              <select
                value={formState.assignedAgentId}
                onChange={(e) => setFormState((prev) => ({ ...prev, assignedAgentId: e.target.value }))}
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              >
                {availableAgents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Режим выполнения</span>
              <select
                value={formState.mode}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, mode: e.target.value as AgentScriptExecutionMode }))
                }
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              >
                {Object.entries(AGENT_SCRIPT_MODE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Триггер задачи</span>
              <input
                type="text"
                value={formState.trigger}
                onChange={(e) => setFormState((prev) => ({ ...prev, trigger: e.target.value }))}
                placeholder="Изучение проекта"
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              />
            </label>

            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Лимит элементов выдачи</span>
              <input
                type="number"
                min={5}
                max={500}
                value={formState.maxItems}
                onChange={(e) =>
                  setFormState((prev) => ({ ...prev, maxItems: Number(e.target.value) || 100 }))
                }
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className={AI_RESOURCE_STYLES.label}>Описание назначения</span>
            <textarea
              rows={2}
              value={formState.description}
              onChange={(e) => setFormState((prev) => ({ ...prev, description: e.target.value }))}
              placeholder="Краткое описание того, какую рутинную задачу автоматизирует скрипт"
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </label>

          <label className="block space-y-1">
            <span className={AI_RESOURCE_STYLES.label}>Ключевые слова триггера (через запятую)</span>
            <input
              type="text"
              value={formState.triggerKeywordsText}
              onChange={(e) => setFormState((prev) => ({ ...prev, triggerKeywordsText: e.target.value }))}
              placeholder="изучение проекта, структура, discovery, файлы"
              className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Шаблон / поисковый запрос</span>
              <input
                type="text"
                value={formState.patternOrQuery}
                onChange={(e) => setFormState((prev) => ({ ...prev, patternOrQuery: e.target.value }))}
                placeholder="Например: export  или /api/"
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              />
            </label>

            <label className="space-y-1">
              <span className={AI_RESOURCE_STYLES.label}>Исключения путей (через запятую)</span>
              <input
                type="text"
                value={formState.excludeGlobsText}
                onChange={(e) => setFormState((prev) => ({ ...prev, excludeGlobsText: e.target.value }))}
                placeholder="node_modules, .git, dist"
                className={cn(AI_RESOURCE_STYLES.input, 'w-full')}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-5 pt-1">
            <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={formState.enabled}
                onChange={(e) => setFormState((prev) => ({ ...prev, enabled: e.target.checked }))}
                className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
              />
              <span>Скрипт включён</span>
            </label>

            <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={formState.autoDelegate}
                onChange={(e) => setFormState((prev) => ({ ...prev, autoDelegate: e.target.checked }))}
                className="h-4 w-4 rounded border-zinc-300 text-blue-600 focus:ring-blue-500 dark:border-zinc-700"
              />
              <span>Автоматически запускать для назначенного агента</span>
            </label>
          </div>

          {lastRunResult && (
            <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50 p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                  Результат теста ({lastRunResult.durationMs} мс)
                </span>
                <span className="text-zinc-500 dark:text-zinc-400">
                  Файлов в выборке: {lastRunResult.matchedFiles.length}
                </span>
              </div>
              <p className="text-xs text-zinc-600 dark:text-zinc-300">{lastRunResult.summary}</p>
              <pre className="max-h-56 overflow-auto rounded-lg border border-zinc-200 bg-white p-2.5 font-mono text-[11px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
                {lastRunResult.output}
              </pre>
            </div>
          )}
        </form>
      </UniversalModal>
    </AIResourcePageLayout>
  );
};
