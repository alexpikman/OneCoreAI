import React, {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ChevronRight, Info, Loader2 } from 'lucide-react';
import { getActiveNavigationGroupId, isNavigationItemActive } from '../../data/appNavigation';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { cn } from '../../utils/cn';
import { getUiTokens } from '../../utils/uiStyle';
import { QuantGuideModal } from '../models/QuantGuideModal';
import { ProjectsContextPanel } from '../projects/ProjectsContextPanel';
import { ProvidersContextSidebarPanel } from '../settings/ProvidersContextSidebarPanel';
import { GENERAL_AGENT_SYSTEM_PROMPT } from '../../data/rolesAndRules';
import { PROJECT_AGENT_INSTRUCTIONS } from '../../data/projectAgentInstructions';
import { buildAgentSystemContext } from '../../utils/agentSystemContext';
import { estimateTextTokens } from '../../utils/tokenEstimator';
import { useDesignerNavigationGroups } from './DesignerNavigationContext';
import { NavTablerIcon } from './NavTablerIcon';

export interface PageContextAction {
  id: string;
  label: string;
  onClick: () => void;
  icon?: ReactNode;
  disabled?: boolean;
  loading?: boolean;
  title?: string;
  variant?: 'primary' | 'secondary';
}

export interface PageContextHeaderData {
  actions: PageContextAction[];
  status?: { label: string; variant: 'success' | 'warning' };
  content?: ReactNode;
}

interface PageContextHeaderContextValue {
  header: PageContextHeaderData | null;
  registerHeader: (owner: string, header: PageContextHeaderData) => void;
  clearHeader: (owner: string) => void;
}

interface PageContextHeaderRegistrationContextValue {
  registerHeader: (owner: string, header: PageContextHeaderData) => void;
  clearHeader: (owner: string) => void;
}

const PageContextHeaderContext = createContext<PageContextHeaderContextValue>({
  header: null,
  registerHeader: () => undefined,
  clearHeader: () => undefined,
});

const PageContextHeaderRegistrationContext = createContext<PageContextHeaderRegistrationContextValue>({
  registerHeader: () => undefined,
  clearHeader: () => undefined,
});

export function PageContextHeaderProvider({ children }: { children: ReactNode }) {
  const [registeredHeader, setRegisteredHeader] = useState<{
    owner: string;
    data: PageContextHeaderData;
  } | null>(null);

  const registerHeader = useCallback((owner: string, data: PageContextHeaderData) => {
    setRegisteredHeader((current) => {
      const sameStatus =
        current?.data.status === data.status ||
        (Boolean(current?.data.status) &&
          Boolean(data.status) &&
          current?.data.status?.label === data.status?.label &&
          current?.data.status?.variant === data.status?.variant);
      if (
        current &&
        current.owner === owner &&
        current.data.actions === data.actions &&
        sameStatus &&
        current.data.content === data.content
      ) {
        return current;
      }
      return { owner, data };
    });
  }, []);

  const clearHeader = useCallback((owner: string) => {
    setRegisteredHeader((current) => current?.owner === owner ? null : current);
  }, []);

  const registrationValue = useMemo(
    () => ({
      registerHeader,
      clearHeader,
    }),
    [registerHeader, clearHeader],
  );

  const value = useMemo(
    () => ({
      header: registeredHeader?.data ?? null,
      registerHeader,
      clearHeader,
    }),
    [registeredHeader, registerHeader, clearHeader],
  );

  return (
    <PageContextHeaderRegistrationContext.Provider value={registrationValue}>
      <PageContextHeaderContext.Provider value={value}>
        {children}
      </PageContextHeaderContext.Provider>
    </PageContextHeaderRegistrationContext.Provider>
  );
}

export function usePageContextHeader() {
  return useContext(PageContextHeaderContext);
}

export function usePageContextHeaderRegistration() {
  return useContext(PageContextHeaderRegistrationContext);
}

export const PageContextHeaderControls: React.FC<{ header: PageContextHeaderData | null }> = ({ header }) => {
  if (!header || !(header.status || header.content || header.actions.length > 0)) return null;

  return (
    <div className="border-b border-zinc-200 py-3 dark:border-zinc-800 space-y-2">
      {header.status && (
        <div
          role="status"
          className={header.status.variant === 'success'
            ? 'inline-flex h-8 max-w-[180px] items-center gap-2 overflow-hidden rounded-full border border-emerald-200 bg-emerald-50 px-3 text-xs font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
            : 'inline-flex h-8 max-w-[180px] items-center gap-2 overflow-hidden rounded-full border border-amber-200 bg-amber-50 px-3 text-xs font-medium text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300'}
        >
          <span className={header.status.variant === 'success' ? 'h-2 w-2 shrink-0 rounded-full bg-emerald-500' : 'h-2 w-2 shrink-0 rounded-full bg-amber-500'} />
          <span className="min-w-0 truncate">{header.status.label}</span>
        </div>
      )}
      {header.content}
      {header.actions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {header.actions.map((action) => (
            <button
              key={action.id}
              type="button"
              disabled={action.disabled || action.loading}
              onClick={action.onClick}
              title={action.title || action.label}
              className={action.variant === 'secondary'
                ? 'inline-flex h-8 min-w-0 max-w-[220px] items-center justify-center gap-1.5 overflow-hidden whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900'
                : 'inline-flex h-8 min-w-0 max-w-[220px] items-center justify-center gap-1.5 overflow-hidden whitespace-nowrap rounded-lg bg-blue-600 px-3 text-xs font-medium text-white transition hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500'}
            >
              {action.icon && <span className="shrink-0">{action.icon}</span>}
              {action.loading && !action.icon ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" /> : null}
              <span className="min-w-0 truncate">{action.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

interface PageContextSidebarProps {
  projectListCount: number;
  onOpenPlanModal: () => void;
  onSelectProjectTab: (tab: 'tasks' | 'processes' | 'project-history', projectId: string) => void;
}

const CONTEXT_TITLES: Record<string, string> = {
  'starter-context': 'Стартовый контекст',
  dashboard: 'Сводка системы',
  terminal: 'Терминал проекта',
  browser: 'Веб-поиск и чтение',
  notes: 'Личный блокнот',
  projects: 'Рабочие проекты',
  tasks: 'Задачи проектов',
  processes: 'Процессы проектов',
  files: 'Файлы и поиск',
  'project-history': 'История проектов',
  models: 'Провайдеры / Модели',
  directories: 'References',
  skills: 'Skills',
  instructions: 'Regulations',
  modules: 'Модули',
  mcp: 'Серверы MCP',
  'tools-hooks': 'Lifecycle Hooks',
  settings: 'Параметры приложения',
  permissions: 'Разрешения и политики',
  security: 'Безопасность',
  system: 'Система и среда',
  'operations-log': 'Журнал операций',
  'error-log': 'Журнал ошибок',
  memory: 'Память и профиль агента',
  'tasks-history': 'История задач',
  'error-registry': 'Реестр ошибок',
  'agent-journal': 'История диалогов',
  'one-core-construct': 'One Core Construct',
  'diagnostics-tests': 'Диагностика и тесты',
  'agent-tool-access': 'Доступ инструментов',
  'debug-flow': 'Отладчик запросов (Debug Flow)',
};

export const PageContextSidebar: React.FC<PageContextSidebarProps> = ({
  projectListCount,
  onOpenPlanModal,
  onSelectProjectTab,
}) => {
  const {
    activeTab,
    settingsSection,
    sshGithubSection,
    aiSettingsCategory,
    toolsHooksSection,
    ggufHubTab,
    activeCustomPageId,
    uiStyle,
    projects,
    activeProjectId,
    files,
    localModels,
    activeModelId,
    hardwareProfile,
    hardwareLoading,
    hardwareError,
    serverStatus,
    agentActivity,
    sessions,
    activeSessionId,
    settingsSaveStatus,
    mcpServers,
    hooks,
    skills,
    permissions,
    teamExecutionResult,
    occState,
    occSubPage,
    setOccSubPage,
    errorRegistrySection,
    setErrorRegistrySection,
    setActiveNavSubItemId,
    generalAgentConfig,
    roles,
    enabledRoleIds,
    directives,
    memoryDocs,
    inferenceSettings,
    tokenBudget,
    projectWorkspace,
    setActiveTab,
  } = useOneCoreStore();

  const [isQuantGuideOpen, setIsQuantGuideOpen] = useState(false);
  const { header: pageHeader } = usePageContextHeader();
  const navigationGroups = useDesignerNavigationGroups();

  const activeGroupId = getActiveNavigationGroupId(
    activeTab,
    settingsSection,
    navigationGroups,
    sshGithubSection,
    aiSettingsCategory,
    toolsHooksSection,
    ggufHubTab,
    activeCustomPageId,
  );
  const activeGroup = navigationGroups.find((group) => group.id === activeGroupId);
  const activeItem = activeGroup?.items.find((item) =>
    isNavigationItemActive(
      item,
      activeTab,
      settingsSection,
      sshGithubSection,
      aiSettingsCategory,
      toolsHooksSection,
      ggufHubTab,
      activeCustomPageId,
    ),
  );

  const tokens = getUiTokens(uiStyle);
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const starterSystemContext = useMemo(() => buildAgentSystemContext({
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
    useGeneralToolRuntime: Boolean(activeProject),
  }), [
    generalAgentConfig,
    roles,
    enabledRoleIds,
    directives,
    activeProject,
    projectWorkspace,
    files,
    memoryDocs,
    skills,
  ]);
  const starterSystemContextTokens = estimateTextTokens(starterSystemContext);
  const activeSession = sessions.find((session) => session.id === activeSessionId);
  const lastTokenUsage = [...(activeSession?.messages ?? [])].reverse().find((message) => message.tokenUsage)?.tokenUsage;
  const hasProviderPromptUsage = lastTokenUsage?.source === 'provider' && lastTokenUsage.promptTokens !== null;
  const observedPromptTokens = hasProviderPromptUsage
    ? lastTokenUsage?.promptTokens ?? null
    : lastTokenUsage?.estimatedPromptTokens ?? null;
  const observedContextPercent = observedPromptTokens === null
    ? null
    : Math.round((observedPromptTokens / Math.max(1, inferenceSettings.contextSize)) * 100);
  const remainingAfterReserve = observedPromptTokens === null
    ? null
    : Math.max(0, inferenceSettings.contextSize - observedPromptTokens - tokenBudget.responseReserveTokens);

  if (activeTab === 'workstation') return null;

  const fallbackTitle =
    activeTab === 'settings' && settingsSection === 'execution-env'
      ? 'Execution Environments'
      : activeTab === 'settings' && settingsSection === 'gateway'
        ? 'Messaging Gateway'
        : activeTab === 'settings' && settingsSection === 'ssh-github'
          ? 'Remote connection'
          : activeTab === 'settings' && settingsSection === 'voice'
            ? 'Голос'
            : activeTab === 'models' && settingsSection === 'voice-providers'
              ? 'Голосовой сервер'
              : activeTab === 'models' && settingsSection === 'voice-models'
                ? 'Голосовые модели'
                : activeTab === 'models' && settingsSection === 'roles-pipeline'
                  ? 'General Agent'
                  : activeTab === 'models' && settingsSection === 'subagents-delegation'
                    ? 'SUB Agents'
                    : activeTab === 'models' && (settingsSection === 'llama-gguf' || settingsSection === 'model-search')
                      ? 'Модели GGUF'
                      : activeTab === 'models' && settingsSection === 'llama-models'
                        ? 'Установленные модели'
                        : activeTab === 'models' && ['engine-paths', 'llama-launch', 'llama-paged-attention', 'llama-optimization', 'llama-openai-api', 'llama-benchmark'].includes(settingsSection)
                          ? 'LlamaServer'
                          : CONTEXT_TITLES[activeTab] ?? 'Параметры приложения';

  const headerTitle =
    activeTab === 'error-log' || activeTab === 'permissions'
      ? CONTEXT_TITLES[activeTab]
      : activeItem?.label ?? fallbackTitle;

  const headerIcon =
    activeTab === 'dashboard'
      ? 'dashboard'
      : activeTab === 'error-log'
        ? 'alert'
        : activeTab === 'permissions'
          ? 'shield'
          : activeItem?.icon || activeGroup?.icon || 'settings';

  return (
    <>
      <aside
        className={cn(
          'hidden lg:flex w-[288px] xl:w-[312px] shrink-0 min-h-0 flex-col rounded-2xl border p-4 shadow-[0_4px_20px_-2px_rgba(30,41,59,0.06)]',
          uiStyle === 'mica-windows' && 'mica-panel',
          tokens.sidebarBg,
          tokens.cardBorder,
        )}
        aria-label="Контекст текущего раздела"
      >
      <div className="shrink-0 pb-3 border-b border-zinc-200 dark:border-zinc-800">
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <NavTablerIcon name={headerIcon} className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
          <h2 className="min-w-0 truncate text-sm font-semibold">
            {headerTitle}
          </h2>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
      <PageContextHeaderControls header={pageHeader} />

      <div className="py-3 space-y-3">
        {activeGroupId === 'context' && (
          <ProjectsContextPanel
            onOpenPlan={onOpenPlanModal}
            onNavigate={onSelectProjectTab}
          />
        )}

        {activeGroupId === 'providers-group' && (
          <ProvidersContextSidebarPanel
            onOpenQuantGuide={() => setIsQuantGuideOpen(true)}
          />
        )}

        {activeTab === 'starter-context' && (
          <>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] font-medium text-zinc-900 dark:text-zinc-100">Стартовый контекст · оценка</div>
              <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{starterSystemContextTokens.toLocaleString('ru-RU')} токенов</div>
              <p className="mt-2 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
                <strong>Источник:</strong> общий сборщик system context и текущие активные настройки.
                <br />
                <strong>Назначение:</strong> оценить размер базового контекста до отправки запроса.
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] font-medium text-zinc-900 dark:text-zinc-100">Последний запрос · prompt</div>
              <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{observedPromptTokens === null ? 'Нет данных' : `${observedPromptTokens.toLocaleString('ru-RU')} токенов`}</div>
              <p className="mt-2 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
                {hasProviderPromptUsage ? 'Источник: usage, возвращённый провайдером.' : lastTokenUsage ? 'Источник: оценка prompt приложением.' : 'Источник: данные последнего завершённого запроса отсутствуют.'}
                <br />
                <strong>Назначение:</strong> показать объём prompt последнего запроса модели.
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] font-medium text-zinc-900 dark:text-zinc-100">Окно модели</div>
              <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{inferenceSettings.contextSize.toLocaleString('ru-RU')} токенов</div>
              <p className="mt-2 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
                <strong>Источник:</strong> текущая настройка inferenceSettings.contextSize.
                <br />
                <strong>Назначение:</strong> показать максимальный объём контекста, доступный выбранной конфигурации модели.
                {observedContextPercent === null ? '' : ` Последний prompt занял ${observedContextPercent}% окна.`}
              </p>
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] font-medium text-zinc-900 dark:text-zinc-100">Остаток после резерва ответа</div>
              <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{remainingAfterReserve === null ? 'Нет данных' : `${remainingAfterReserve.toLocaleString('ru-RU')} токенов`}</div>
              <p className="mt-2 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
                <strong>Источник:</strong> окно модели минус prompt последнего запроса и резерв {tokenBudget.responseReserveTokens.toLocaleString('ru-RU')} токенов.
                <br />
                <strong>Назначение:</strong> оценить пространство, остающееся после сохранения места для ответа.
              </p>
            </div>
          </>
        )}
        {activeTab === 'notes' && (
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="text-[11px] text-zinc-500">Хранение заметок</div>
            <div className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100">Локально на устройстве</div>
            <p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
              Записи сохраняются в хранилище ONE CORE AI и доступны после перезапуска.
            </p>
          </div>
        )}

        {activeTab === 'terminal' && (
          <>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Активный проект</div>
              <div className="mt-1 break-words text-xs font-medium text-zinc-900 dark:text-zinc-100">
                {activeProject ? activeProject.name : 'Не выбран'}
              </div>
              {activeProject && (
                <div className="mt-1 break-all font-mono text-[10px] text-zinc-500">
                  {activeProject.folderPath}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Файлов в индексе</div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {files.length}
              </div>
            </div>
          </>
        )}

        {activeTab === 'browser' && (
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="text-[11px] text-zinc-500">Веб-инструменты</div>
            <div className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100">Подтверждаемые запросы</div>
            <p className="mt-1 text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
              Каждый поисковый запрос и чтение страницы выполняются только после явного запуска пользователем.
            </p>
          </div>
        )}

        {activeTab === 'dashboard' && (
          <>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Активная модель</div>
              <div className="mt-1 break-words text-xs font-medium text-zinc-900 dark:text-zinc-100">
                {localModels.find((model) => model.id === activeModelId)?.name || 'Не выбрана'}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Состояние AI-сервера</div>
              <div className="mt-1 text-xs font-medium capitalize text-zinc-900 dark:text-zinc-100">{serverStatus}</div>
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Состояние агента</div>
              <div className="mt-1 text-xs font-medium capitalize text-zinc-900 dark:text-zinc-100">{agentActivity}</div>
            </div>
          </>
        )}

        {activeTab === 'models' && activeGroupId !== 'providers-group' && (
          <>
            <button
              type="button"
              onClick={() => setIsQuantGuideOpen(true)}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2.5 text-left text-xs font-medium text-zinc-800 transition-colors hover:border-blue-500 hover:text-blue-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100 dark:hover:border-blue-500 dark:hover:text-blue-400"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <Info className="h-4 w-4 shrink-0 text-blue-500" />
                <span className="truncate">Памятка по квантованию</span>
              </span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            </button>
            <div className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">Реальный профиль системы</div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="mb-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">Видеокарта</div>
              {hardwareLoading && !hardwareProfile ? (
                <div className="text-xs text-zinc-500">Определение GPU…</div>
              ) : hardwareProfile?.gpus.length ? (
                hardwareProfile.gpus.map((gpu) => (
                  <div key={gpu.name} className="space-y-1">
                    <div className="break-words text-xs font-semibold text-zinc-900 dark:text-zinc-100">{gpu.name}</div>
                    <div className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      VRAM: {gpu.vramFreeGb} / {gpu.vramTotalGb} GB
                    </div>
                    <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                      {gpu.driverOrRuntime || 'Драйвер не определён'}
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-xs text-zinc-500 dark:text-zinc-400">{hardwareError || 'GPU не обнаружен'}</div>
              )}
              {hardwareProfile && (
                <div className="mt-2 border-t border-zinc-200 pt-2 text-[10px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  Бэкенд: {hardwareProfile.recommendedBackend.toUpperCase()} · {hardwareProfile.backendVersion}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="mb-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200">Остальные характеристики</div>
              {hardwareProfile ? (
                <div className="space-y-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                  <div><span className="text-zinc-500">ОС:</span> {hardwareProfile.os.platform} {hardwareProfile.os.release} · {hardwareProfile.os.arch}</div>
                  <div><span className="text-zinc-500">CPU:</span> {hardwareProfile.cpu.model} · {hardwareProfile.cpu.cores} ядер</div>
                  <div><span className="text-zinc-500">RAM:</span> {hardwareProfile.ram.freeGb} / {hardwareProfile.ram.totalGb} GB свободно</div>
                  <div><span className="text-zinc-500">Диск:</span> {hardwareProfile.disk.freeGb} / {hardwareProfile.disk.totalGb} GB свободно</div>
                  <div className="break-all text-[10px] text-zinc-500">{hardwareProfile.disk.path}</div>
                </div>
              ) : (
                <div className="text-xs text-zinc-500 dark:text-zinc-400">
                  {hardwareLoading ? 'Определение системы…' : hardwareError || 'Данные системы недоступны'}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Локальные модели</div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{localModels.length}</div>
              <div className="mt-1 text-[11px] text-zinc-500">
                Активная: {localModels.find((model) => model.id === activeModelId)?.name || 'Не выбрана'}
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">Сервер: {serverStatus}</div>
            </div>
            {teamExecutionResult && (
              <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="text-[11px] text-zinc-500">Последний командный запуск</div>
                <div className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {teamExecutionResult.status} · циклов: {teamExecutionResult.cyclesExecuted}
                </div>
              </div>
            )}
          </>
        )}

        {activeTab === 'project-history' && (
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="text-[11px] text-zinc-500">Проектов в текущем списке</div>
            <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{projectListCount}</div>
          </div>
        )}

        {(activeTab === 'skills' || activeTab === 'instructions' || activeTab === 'directories') && (
          <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800 space-y-2">
            <div className="text-[11px] text-zinc-500">Регламенты и навыки</div>
            <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 tabular-nums">
              Активных навыков: {skills.filter((s) => s.enabled).length} / {skills.length}
            </div>
            <p className="text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
              Схемы контрактов и подтверждённые документы знаний проверяются в реальном времени при запуске оркестратора.
            </p>
          </div>
        )}

        {(activeTab === 'mcp' || activeTab === 'tools-hooks') && (
          <>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Серверы MCP</div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {mcpServers.length}
              </div>
              <div className="mt-1 text-[11px] text-zinc-500">
                Подключено: {mcpServers.filter((m) => m.lastStatus === 'ok').length}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">Жизненный цикл хуков</div>
              <div className="mt-1 text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {hooks.filter((h) => h.enabled).length} / {hooks.length}
              </div>
            </div>
          </>
        )}

        {(activeTab === 'agent-journal' || activeTab === 'operations-log' || activeTab === 'error-log' || activeTab === 'tasks-history' || activeTab === 'error-registry' || activeTab === 'debug-flow') && (
          <>
            {activeTab === 'error-registry' && (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
                <div className="text-[11px] text-zinc-500">Разделы реестра ошибок</div>
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setErrorRegistrySection('errors');
                      setActiveNavSubItemId('sub-error-list');
                    }}
                    className={cn(
                      'rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors',
                      errorRegistrySection === 'errors'
                        ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                        : 'border-zinc-200 text-zinc-600 hover:border-zinc-300 dark:border-zinc-800 dark:text-zinc-300',
                    )}
                  >
                    Список ошибок
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setErrorRegistrySection('tasks');
                      setActiveNavSubItemId('sub-error-tasks');
                    }}
                    className={cn(
                      'rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors',
                      errorRegistrySection === 'tasks'
                        ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                        : 'border-zinc-200 text-zinc-600 hover:border-zinc-300 dark:border-zinc-800 dark:text-zinc-300',
                    )}
                  >
                    Рекомендации и задачи
                  </button>
                </div>
              </div>
            )}
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
              <div className="text-[11px] text-zinc-500">Состояние агента</div>
              <div className="mt-1 text-xs font-medium capitalize text-zinc-900 dark:text-zinc-100">{agentActivity}</div>
            </div>
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
              <div className="text-[11px] text-zinc-500">Активная сессия</div>
              <div className="mt-1 text-xs font-medium break-words text-zinc-900 dark:text-zinc-100">
                {sessions.find((session) => session.id === activeSessionId)?.title || 'Не выбрана'}
              </div>
            </div>
          </>
        )}

        {(activeTab === 'settings' || activeTab === 'permissions' || activeTab === 'security' || activeTab === 'system') && activeGroupId !== 'providers-group' && (
          <>
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
              <div className="text-[11px] text-zinc-500">Сохранение настроек</div>
              <div className="mt-1 text-xs font-medium capitalize text-zinc-900 dark:text-zinc-100">{settingsSaveStatus}</div>
            </div>
            {activeTab === 'settings' && (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
                <div className="text-[11px] text-zinc-500">Активный раздел</div>
                <div className="mt-1 text-xs font-medium text-zinc-900 dark:text-zinc-100">{settingsSection}</div>
              </div>
            )}
            {activeTab === 'permissions' && (
              <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
                <div className="text-[11px] text-zinc-500">Правила политик</div>
                <div className="mt-1 text-xs font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                  {permissions.length} правил
                </div>
              </div>
            )}
          </>
        )}

        {activeTab === 'one-core-construct' && (
          <>
            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
              <div className="text-[11px] text-zinc-500">Полномочия Основного агента</div>
              {(() => {
                const mode = generalAgentConfig.authorityMode ?? occState?.authorityMode ?? 'god';
                return (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      {mode === 'profi'
                        ? 'PROFI (Максимум без ограничений)'
                        : mode === 'god'
                          ? 'EXPERT (Опасный с подтверждением)'
                          : 'LITE (Безопасный)'}
                    </span>
                  </div>
                );
              })()}
              <button
                type="button"
                onClick={() => setActiveTab('permissions')}
                className="w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-left text-[11px] font-medium text-zinc-700 hover:border-blue-500 hover:text-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:text-blue-400"
              >
                Открыть Библиотеку разрешений →
              </button>
            </div>

            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-2">
              <div className="text-[11px] text-zinc-500">Живая сводка индекса OCC</div>
              {occState ? (
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900/70">
                    <div className="text-zinc-400 text-[10px]">Файлов ядра</div>
                    <div className="font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {occState.stats.totalFiles}
                    </div>
                  </div>
                  <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900/70">
                    <div className="text-zinc-400 text-[10px]">Документов</div>
                    <div className="font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {occState.stats.approvedDocsCount} / {occState.stats.draftDocsCount} черн.
                    </div>
                  </div>
                  <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900/70">
                    <div className="text-zinc-400 text-[10px]">Рекомендации</div>
                    <div className="font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {occState.recommendations.length}
                    </div>
                  </div>
                  <div className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-900/70">
                    <div className="text-zinc-400 text-[10px]">История OCC</div>
                    <div className="font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                      {occState.history.length}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-zinc-500">Загрузка индекса ядра…</div>
              )}
            </div>

            <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5">
              <div className="text-[11px] text-zinc-500">Быстрый переход OCC</div>
              <div className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    { id: 'constructor', label: 'Конструктор' },
                    { id: 'general-agent', label: 'General Agent' },
                    { id: 'sub-agents', label: 'SUB Agents' },
                    { id: 'tool-access', label: 'Доступ' },
                    { id: 'starter-context', label: 'Контекст' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setOccSubPage(item.id)}
                    className={cn(
                      'rounded-lg border px-2 py-1.5 text-left text-[11px] font-medium transition-colors',
                      occSubPage === item.id
                        ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-400'
                        : 'border-zinc-200 text-zinc-600 hover:border-zinc-300 dark:border-zinc-800 dark:text-zinc-300 dark:hover:border-zinc-700',
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        </div>
      </div>

      <div className="shrink-0 pt-3 border-t border-zinc-200 dark:border-zinc-800">
        <button
          type="button"
          onClick={() => setActiveTab('dashboard')}
          className="w-full text-left rounded-xl border border-blue-500/30 bg-blue-500/5 p-3 transition-colors hover:bg-blue-500/10 dark:border-blue-500/30 dark:bg-blue-950/20"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-blue-600 dark:text-blue-400">
            <span>Дашборд системы</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
            <div>
              <span className="text-zinc-400 block text-[10px]">Модель</span>
              <span className="font-medium truncate block">{localModels.find((m) => m.id === activeModelId)?.name || 'Не выбрана'}</span>
            </div>
            <div>
              <span className="text-zinc-400 block text-[10px]">Сервер</span>
              <span className="font-medium capitalize block">{serverStatus}</span>
            </div>
          </div>
        </button>
      </div>
      </aside>
      <QuantGuideModal
        open={isQuantGuideOpen}
        onClose={() => setIsQuantGuideOpen(false)}
        hardwareProfile={hardwareProfile}
      />
    </>
  );
};
