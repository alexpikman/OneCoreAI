import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  MessageSquarePlus,
  ListTodo,
} from 'lucide-react';
import {
  useAgentsFacade,
  useChatFacade,
  useNavigationFacade,
  useProjectsFacade,
  useProvidersFacade,
  useSystemFacade,
} from '../../store/facades';
import {
  getActiveNavigationGroupId,
  getBuiltinGroupZoneId,
  isNavigationItemActive,
  type NavigationItem,
  type NavigationSubItem,
} from '../../data/appNavigation';
import { cn } from '../../utils/cn';
import { useDesignerNavigationGroups } from './DesignerNavigationContext';
import { getUiTokens } from '../../utils/uiStyle';
import { ModelMascot } from '../agent/ModelMascot';
import { isNavigationVisibilityEnabled } from '../../data/navigationVisibility';
import { NavTablerIcon } from './NavTablerIcon';
import { NavigationGroupPopup } from './NavigationGroupPopup';
import { WorkspaceControlsModal, type WorkspaceModalSection } from './WorkspaceControlsModal';
import { LlamaStartupControl } from './LlamaStartupControl';
import { CheckpointHistoryControl } from './CheckpointHistoryControl';
import type { AgentMode, GeneralAgentAuthorityMode } from '../../types/onecore';
import { hexToRgba } from '../../../shared/contracts/chatModes';

const AGENT_WORK_MODES: Array<{
  id: AgentMode;
  label: string;
  title: string;
}> = [
  {
    id: 'chat',
    label: 'CHAT',
    title: 'CHAT — текстовый диалог и веб-поиск (/web, /browse) без проектных инструментов',
  },
  {
    id: 'plan',
    label: 'PLAN',
    title: 'PLAN — анализ, исследование и планирование без изменения файлов',
  },
  {
    id: 'act',
    label: 'ACT',
    title: 'ACT — полное выполнение задач с разрешёнными инструментами и субагентами',
  },
];

const USER_AUTHORITY_MODES: Array<{
  id: GeneralAgentAuthorityMode;
  label: string;
  title: string;
}> = [
  {
    id: 'standard',
    label: 'LITE',
    title: 'LITE (Безопасный) — базовые ограничения и подтверждения',
  },
  {
    id: 'god',
    label: 'STANDARD',
    title: 'STANDARD (EXPERT) — расширенные права со стоп-контролем подтверждений',
  },
  {
    id: 'profi',
    label: 'PROFI',
    title: 'PROFI — максимум без ограничений (3-этапная верификация)',
  },
];

export const AppNavigation: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    uiStyle,
    appNavigationWidth,
    chatVisibility,
    navigationVisibility,
    settingsSection,
    setSettingsSection,
    sshGithubSection,
    setSshGithubSection,
    agentTeamSection,
    setAgentTeamSection,
    generalAgentTab,
    setGeneralAgentTab,
    subAgentsTab,
    setSubAgentsTab,
    activeNavSubItemId,
    setActiveNavSubItemId,
    activeCustomPageId,
    setActiveCustomPageId,
    agentTeamFocus,
    setAgentTeamFocus,
    ggufHubTab,
    setGgufHubTab,
    llamaModelsSection,
    setLlamaModelsSection,
    projectsSection,
    setProjectsSection,
    skillsSection,
    setSkillsSection,
    instructionsSection,
    setInstructionsSection,
    intelligenceSection,
    setIntelligenceSection,
    directoriesSection,
    setDirectoriesSection,
    gatewayPlatform,
    setGatewayPlatform,
    toolsHooksSection,
    setToolsHooksSection,
    systemSection,
    setSystemSection,
    modulesSection,
    setModulesSection,
    occSubPage,
    setOccSubPage,
    diagnosticsSection,
    setDiagnosticsSection,
    scriptSection,
    setScriptSection,
    errorRegistrySection,
    setErrorRegistrySection,
    setErrorRegistryTaskFilterErrorId,
  } = useNavigationFacade();
  const { setAiSettingsCategory, aiSettingsCategory, serverStatus } = useProvidersFacade();
  const {
    roles,
    activeRoleId,
    enabledRoleIds,
    generalAgentConfig,
    setGeneralAgentAuthorityMode,
    openProfiModal,
  } = useAgentsFacade();
  const { agentMode, setAgentMode, chatModesConfig, debugMode, toggleDebugMode, agentActivity, createNewSession } = useChatFacade();
  const { projects, activeProjectId, files, projectWorkspace, projectLogs } = useProjectsFacade();
  const { occPresentation } = useSystemFacade();

  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [activeNavGroup, setActiveNavGroup] = useState('chat-group');
  const [popupGroupId, setPopupGroupId] = useState<string | null>(null);
  const [popupAnchor, setPopupAnchor] = useState<{ top: number; left: number; width: number } | null>(null);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [workspaceModalSection, setWorkspaceModalSection] = useState<WorkspaceModalSection>('project');

  const navigationGroups = useDesignerNavigationGroups();
  const tokens = getUiTokens(uiStyle);
  const showNav = (key: string) => isNavigationVisibilityEnabled(navigationVisibility, key);
  const activeRole = roles.find((role) => role.id === activeRoleId) ?? roles[0];
  const activeProject = projects.find((project) => project.id === activeProjectId) ?? null;
  const authorityMode: GeneralAgentAuthorityMode = generalAgentConfig.authorityMode ?? 'god';
  const authorityIndex = authorityMode === 'standard' ? 0 : authorityMode === 'profi' ? 2 : 1;
  const handleSelectAuthorityMode = (nextMode: GeneralAgentAuthorityMode) => {
    if (nextMode === authorityMode) return;
    if (nextMode === 'profi') {
      openProfiModal();
      return;
    }
    void setGeneralAgentAuthorityMode(nextMode);
  };
  const chatNavigationGroup = navigationGroups.find(
    (group) =>
      group.items.length === 1 &&
      group.items[0].tab === 'workstation' &&
      !group.items[0].subItems?.length,
  );
  const primaryNavigationGroups = navigationGroups.filter((group) => group !== chatNavigationGroup);

  const activeRoleLabel =
    enabledRoleIds.length === 0
      ? 'Основной агент'
      : enabledRoleIds.length === 1
        ? roles.find((role) => role.id === enabledRoleIds[0])?.name ?? 'Основной агент'
        : `Ролей: ${enabledRoleIds.length}`;

  const activityLabel = {
    idle: {
      ready: occPresentation.actionStatusTexts.idle_ready,
      generating: occPresentation.actionStatusTexts.idle_generating,
      loading: occPresentation.actionStatusTexts.idle_loading,
      stopped: occPresentation.actionStatusTexts.idle_stopped,
      error: occPresentation.actionStatusTexts.idle_error,
    }[serverStatus],
    thinking: occPresentation.actionStatusTexts.thinking,
    reading: occPresentation.actionStatusTexts.reading,
    editing: occPresentation.actionStatusTexts.editing,
    writing: occPresentation.actionStatusTexts.writing,
    terminal: occPresentation.actionStatusTexts.terminal,
  }[agentActivity];

  const activeModeAccentHex = chatModesConfig.modes[agentMode].accentHex;
  const statusIndicator = {
    ready: { label: 'Агент готов', className: 'agent-status-pulse', color: activeModeAccentHex },
    generating: { label: 'Агент выполняет задачу', className: 'agent-status-pulse', color: activeModeAccentHex },
    loading: { label: 'Агент загружает модель', className: 'agent-status-pulse', color: activeModeAccentHex },
    stopped: { label: 'Агент остановлен', className: 'bg-rose-500', color: undefined },
    error: { label: 'Ошибка агента', className: 'bg-rose-500', color: undefined },
  }[serverStatus];

  useEffect(() => {
    setMobileExpanded(false);
    setPopupGroupId(null);
  }, [activeTab]);

  useEffect(() => {
    setActiveNavGroup(
      getActiveNavigationGroupId(
        activeTab,
        settingsSection,
        navigationGroups,
        sshGithubSection,
        aiSettingsCategory,
        toolsHooksSection,
        ggufHubTab,
        activeCustomPageId,
      ) ?? 'chat-group',
    );
  }, [activeTab, settingsSection, navigationGroups, sshGithubSection, aiSettingsCategory, toolsHooksSection, ggufHubTab, activeCustomPageId]);

  const handleSelectNavItem = (item: NavigationItem) => {
    if (item.kind === 'custom') {
      setActiveCustomPageId(item.id);
      setActiveNavSubItemId(null);
      setActiveTab('custom-page');
      if (typeof window !== 'undefined' && window.innerWidth < 1024) setMobileExpanded(false);
      return;
    }
    setActiveCustomPageId(null);
    if (item.section) setSettingsSection(item.section);
    if (item.providerCategory) setAiSettingsCategory(item.providerCategory);
    if (item.ggufTab) setGgufHubTab(item.ggufTab);
    if (item.llamaModelsSection) setLlamaModelsSection(item.llamaModelsSection);
    if (item.projectsSection) setProjectsSection(item.projectsSection);
    if (item.tab === 'tools-hooks') setToolsHooksSection(item.toolsHooksSection ?? 'hooks');
    if (item.id === 'github') setSshGithubSection('github');
    if (item.id === 'ssh') setSshGithubSection('ssh-keys');
    if (item.id === 'remote-connection') setSshGithubSection('github');
    if (item.id === 'agent-roles') {
      setGeneralAgentTab('permissions');
      setAgentTeamSection('permissions');
      setAgentTeamFocus('permissions');
    }
    if (item.id === 'subagents-delegation') {
      setSubAgentsTab('delegation');
      setAgentTeamSection('delegation');
      setAgentTeamFocus('pipeline');
    }
    if (item.id === 'one-core-construct') {
      setOccSubPage('constructor');
    }
    if (item.id === 'diagnostics-tests') {
      setDiagnosticsSection('flows');
    }
    if (item.id === 'error-registry') {
      setErrorRegistrySection('errors');
      setErrorRegistryTaskFilterErrorId(null);
    }
    if (item.id === 'llama-gguf') {
      setGgufHubTab('search');
    }
    if (item.id === 'intelligence-library') {
      setIntelligenceSection('all');
    }
    if (item.tab === 'system') {
      setSystemSection('installation');
    }
    if (item.modulesSection) {
      setModulesSection(item.modulesSection);
    }
    const firstSub = item.id === 'intelligence-library' ? undefined : item.subItems?.[0];
    if (firstSub) {
      handleSelectSubItem(firstSub);
      return;
    }
    setActiveNavSubItemId(null);
    setActiveTab(item.tab);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) setMobileExpanded(false);
  };

  const handleSelectSubItem = (sub: NavigationSubItem) => {
    if (sub.section) setSettingsSection(sub.section);
    if (sub.initialSection) setAgentTeamSection(sub.initialSection);
    if (sub.generalAgentTab) setGeneralAgentTab(sub.generalAgentTab);
    if (sub.subAgentsTab) setSubAgentsTab(sub.subAgentsTab);
    if (sub.agentFocus) setAgentTeamFocus(sub.agentFocus);
    if (sub.providerCategory) setAiSettingsCategory(sub.providerCategory);
    if (sub.sshGithubSection) setSshGithubSection(sub.sshGithubSection);
    else if (sub.id === 'github') setSshGithubSection('github');
    else if (sub.id === 'ssh-hosts') setSshGithubSection('ssh-hosts');
    else if (sub.id === 'ssh-config') setSshGithubSection('configuration');
    else if (sub.id === 'ssh') setSshGithubSection('ssh-keys');
    if (sub.ggufTab) setGgufHubTab(sub.ggufTab);
    if (sub.llamaModelsSection) setLlamaModelsSection(sub.llamaModelsSection);
    if (sub.projectsSection) setProjectsSection(sub.projectsSection);
    if (sub.skillsSection) setSkillsSection(sub.skillsSection);
    if (sub.instructionsSection) setInstructionsSection(sub.instructionsSection);
    if (sub.intelligenceSection) setIntelligenceSection(sub.intelligenceSection);
    if (sub.directoriesSection) setDirectoriesSection(sub.directoriesSection);
    if (sub.gatewayPlatform) setGatewayPlatform(sub.gatewayPlatform);
    if (sub.toolsHooksSection) setToolsHooksSection(sub.toolsHooksSection);
    if (sub.systemSection) setSystemSection(sub.systemSection);
    if (sub.modulesSection) setModulesSection(sub.modulesSection);
    if (sub.occSubPage) setOccSubPage(sub.occSubPage);
    if (sub.diagnosticsSection) setDiagnosticsSection(sub.diagnosticsSection);
    if (sub.scriptSection) setScriptSection(sub.scriptSection);
    if (sub.errorRegistrySection) {
      setErrorRegistrySection(sub.errorRegistrySection);
      if (sub.errorRegistrySection === 'tasks') setErrorRegistryTaskFilterErrorId(null);
    }
    setActiveNavSubItemId(sub.id);
    setActiveTab(sub.tab);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) setMobileExpanded(false);
  };

  const popupGroup = navigationGroups.find((group) => group.id === popupGroupId) ?? null;
  const popupItems = popupGroup
    ? popupGroup.items
        .filter((item) => showNav(`item.${item.id}`) && (showNav(`item.${item.id}.icon`) || showNav(`item.${item.id}.label`)))
        .map((item) => ({
          item,
          active: isNavigationItemActive(item, activeTab, settingsSection, sshGithubSection, aiSettingsCategory, toolsHooksSection, ggufHubTab, activeCustomPageId),
          showIcon: showNav(`item.${item.id}.icon`),
          showLabel: showNav(`item.${item.id}.label`),
        }))
    : [];

  const openWorkspaceModal = (section: WorkspaceModalSection) => {
    setWorkspaceModalSection(section);
    setWorkspaceModalOpen(true);
  };

  return (
    <>
      <aside
        className={cn(
          'app-navigation shrink-0 border rounded-2xl px-2 lg:px-3 py-3 flex flex-col overflow-hidden shadow-[0_4px_20px_-2px_rgba(30,41,59,0.06)]',
          uiStyle === 'mica-windows' && 'mica-panel',
          mobileExpanded && 'app-navigation-expanded',
          tokens.sidebarBg,
          tokens.cardBorder,
        )}
        style={{ '--app-navigation-width': `${appNavigationWidth}px` } as React.CSSProperties}
      >
        {/* Top Brand + Mascot + Status + AI Settings */}
        <div className="shrink-0 pb-3">
          {showNav('brand.logo') && (showNav('brand.logo.icon') || showNav('brand.logo.label')) && (
            <div className="flex h-9 items-center justify-center lg:justify-start pt-1 pb-3 gap-2 border-b border-zinc-200 dark:border-zinc-800 px-2 lg:px-3 overflow-hidden">
              <img
                src="/public/assets/aistudio/OneCoreAI_300px_5d88fd24.png"
                alt="ONE CORE AI"
                style={{ width: '250px', height: '30px' }}
                className={cn('object-contain shrink-0', mobileExpanded ? 'inline' : 'hidden lg:inline')}
              />
              <span className={cn('truncate text-sm font-bold tracking-wide text-zinc-900 dark:text-zinc-100', mobileExpanded ? 'hidden' : 'inline lg:hidden')}>
                <Bot className="h-5 w-5 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
              </span>
            </div>
          )}
          <div className={cn('mt-3 mb-2 flex min-w-0 items-center justify-between gap-2 px-2 pt-0 lg:px-3', mobileExpanded ? 'flex' : 'hidden lg:flex')}>
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {activeRole && showNav('brand.mascot') && showNav('brand.mascot.icon') && (
                <div className="-ml-2">
                <ModelMascot
                  compact
                  avatarOnly
                  status={serverStatus}
                  activity={agentActivity}
                  persona={activeRole.persona}
                  roleName={activeRoleLabel}
                  onClick={() => {
                    setPopupGroupId(null);
                    setActiveTab('workstation');
                  }}
                /></div>
              )}
              <div className="min-w-0 flex-1 flex-col gap-1.0 lg:flex">
                {showNav('brand.role') && (
                  <div className="flex min-w-0 items-center gap-1.5">
                    {showNav('brand.role.icon') && (
                      <span
                        className={cn('h-2 w-2 shrink-0 rounded-full', statusIndicator.className)}
                        style={statusIndicator.color ? { backgroundColor: statusIndicator.color } : undefined}
                        title={statusIndicator.label}
                        aria-label={statusIndicator.label}
                      />
                    )}
                    {showNav('brand.role.label') && (
                      <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {activeRoleLabel}
                      </span>
                    )}
                  </div>
                )}
                {showNav('brand.activity') && showNav('brand.activity.label') && (
                  <span className="truncate text-[10px] leading-4 text-zinc-500 dark:text-zinc-400">
                    {activityLabel}
                  </span>
                )}
              </div>
            </div>


            <LlamaStartupControl
              visible={showNav('nav.ai-settings') && showNav('nav.ai-settings.icon')}
            />

          </div>
        </div>


        {/* Compact Triple Mode Switch: CHAT / PLAN / ACT */}
        {showNav('nav.mode-switch') && (
          <div className={cn('-mt-4 shrink-0 px-2 pt-0 pb-4', !mobileExpanded && 'hidden lg:block')}>
            <div
              role="radiogroup"
              aria-label="Режим работы чата"
              style={{
                borderColor: hexToRgba(activeModeAccentHex, 0.4),
                backgroundColor: hexToRgba(activeModeAccentHex, 0.1),
              }}
              className="relative grid h-4 w-full grid-cols-3 items-center rounded-full border transition-colors"
            >
              <span
                aria-hidden="true"
                style={{ backgroundColor: activeModeAccentHex }}
                className={cn(
                  'pointer-events-none absolute h-3 w-[calc(33.333%-4px)] rounded-full shadow-sm transition-transform duration-200',
                  agentMode === 'chat'
                    ? 'translate-x-[2px]'
                    : agentMode === 'plan'
                      ? 'translate-x-[calc(100%+6px)]'
                      : 'translate-x-[calc(200%+10px)]',
                )}
              />
              {AGENT_WORK_MODES.map((item) => {
                const activeMode = agentMode === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={activeMode}
                    title={item.title}
                    onClick={() => setAgentMode(item.id)}
                    className={cn(
                      'relative z-10 h-full w-full rounded-full px-1 text-[8px] font-bold tracking-wide text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70',
                      activeMode
                        ? 'text-white'
                        : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200',
                    )}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}


        {chatNavigationGroup && (() => {
          const group = chatNavigationGroup;
          const directChatItem = group.items[0];
          const visibleGroupItems = group.items.filter(
            (item) =>
              showNav(`item.${item.id}`) &&
              (showNav(`item.${item.id}.icon`) || showNav(`item.${item.id}.label`)),
          );
          const showGroupIcon =
            showNav(`group.${group.id}.icon`) && showNav(`item.${directChatItem.id}.icon`);
          const showGroupLabel =
            showNav(`group.${group.id}.label`) && showNav(`item.${directChatItem.id}.label`);
          if (
            !showNav(`group.${group.id}`) ||
            visibleGroupItems.length === 0 ||
            (!showGroupIcon && !showGroupLabel)
          ) {
            return null;
          }
          const active = activeNavGroup === group.id;
          const popupOpen = popupGroupId === group.id;

          return (
                      <div className="-mt-2 shrink-0 pb-0">
                        <div className={cn("border-t border-gray-200 flex items-center justify-center gap-6.5 rounded-x0 border-zinc-200/80 bg-white/70 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/60 lg:justify-start", !mobileExpanded && "p-0 py-2.5 lg:p-2.5")}>
                          <button
                            type="button"
                            data-nav-group-trigger="true"
                            onClick={() => {
                              handleSelectNavItem(directChatItem);
                              setPopupGroupId(null);
                            }}
                            title={group.label}
                            aria-label={group.label}
                            className={cn(
                              "inline-flex h-9 w-full items-center justify-center rounded-lg border border-zinc-200 lg:w-30 text-zinc-600 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500/70 dark:border-zinc-800 dark:text-zinc-300",
                              active || popupOpen
                                ? "bg-zinc-200/80 shadow-inner dark:bg-zinc-800"
                                : "hover:bg-zinc-100 dark:hover:bg-zinc-800/70",
                            )}
                          >
                            <span className={cn('inline-flex h-[20px] w-full min-w-0 items-center justify-center gap-2 text-center font-bold text-[14px] lg:w-[56px] lg:justify-start', mobileExpanded && 'justify-start')}>
                              {showGroupIcon && (
                                <NavTablerIcon
                                  name={group.icon}
                                  className={cn('h-4.5 w-4.5 shrink-0', active || popupOpen ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-400')}
                                />
                              )}
                              {showGroupLabel && (
                                <span className={cn('truncate', mobileExpanded ? 'inline' : 'hidden lg:inline')}>
                                  {group.label}
                                </span>
                              )}
                            </span>
                          </button>
                <div className={cn('flex shrink-0 items-center gap-2', !mobileExpanded && 'hidden lg:flex')}>
                  <CheckpointHistoryControl
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800/70"
                  />



                <button
                  type="button"
                  onClick={() => {
                    setPopupGroupId(null);
                    createNewSession();
                    setActiveTab('workstation');
                  }}
                  title="Новый чат"
                  aria-label="Создать новый чат"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition-colors hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800/70"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                </button>
                </div>
              </div>
            </div>
          );
        })()}



        {/* Primary Sections (<=10 groups, <=5 subsections each in NavigationGroupPopup) + Compact Workspace Launcher */}
        <div className="min-h-0 flex-1 overflow-y-auto flex flex-col gap-2.5 pt-1 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <nav aria-label="Основные разделы" className="shrink-0 flex flex-col gap-1.5">
            <section className="shrink-0 rounded-2xl border border-zinc-200/70 bg-zinc-50/90 p-1.5 shadow-inner dark:border-zinc-800 dark:bg-zinc-900/70">
              <div className="flex flex-col gap-0.5">
                {(() => {
                  const visiblePrimaryGroups = primaryNavigationGroups.filter((group) => {
                    const visibleGroupItems = group.items.filter(
                      (item) =>
                        showNav(`item.${item.id}`) &&
                        (showNav(`item.${item.id}.icon`) || showNav(`item.${item.id}.label`)),
                    );
                    return (
                      showNav(`group.${group.id}`) &&
                      (visibleGroupItems.length > 0 || group.kind === 'custom') &&
                      (showNav(`group.${group.id}.icon`) || showNav(`group.${group.id}.label`))
                    );
                  });

                  return visiblePrimaryGroups.map((group, groupIndex) => {
                    const active = activeNavGroup === group.id;
                    const popupOpen = popupGroupId === group.id;
                    const currZoneId = group.zoneId ?? getBuiltinGroupZoneId(group.id) ?? 'workspace';
                    const prevGroup = groupIndex > 0 ? visiblePrimaryGroups[groupIndex - 1] : null;
                    const prevZoneId = prevGroup
                      ? (prevGroup.zoneId ?? getBuiltinGroupZoneId(prevGroup.id) ?? 'workspace')
                      : null;
                    const showZoneDivider = Boolean(prevZoneId && prevZoneId !== currZoneId);

                    return (
                      <React.Fragment key={group.id}>
                        {showZoneDivider && (
                          <div
                            data-nav-zone-divider={`${prevZoneId}->${currZoneId}`}
                            className="my-1 mx-[10px] h-px bg-zinc-200 dark:bg-zinc-800"
                            aria-hidden="true"
                          />
                        )}
                        <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-nav-group-trigger="true"
                        onClick={(event) => {
                          const rect = event.currentTarget.getBoundingClientRect();
                          setPopupAnchor({ top: rect.top, left: rect.left, width: rect.width });
                          setActiveNavGroup(group.id);
                          setPopupGroupId((current) => (current === group.id ? null : group.id));
                        }}
                        title={group.label}
                        aria-label={group.label}
                        aria-haspopup="menu"
                        aria-expanded={popupOpen}
                        className={cn(
                          'h-8.5 px-2.5 lg:px-3 inline-flex items-center gap-2 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-zinc-950',
                          'w-full',
                          mobileExpanded ? 'justify-between' : 'justify-center lg:justify-between',
                          active || popupOpen
                            ? 'bg-white text-blue-600 shadow-sm ring-2 ring-zinc-200/80 dark:bg-zinc-800 dark:text-blue-400 dark:ring-zinc-700'
                            : 'text-zinc-600 hover:bg-white/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100',
                        )}
                      >
                        <span className={cn('inline-flex min-w-0 items-center gap-2', mobileExpanded ? 'justify-start' : 'justify-center lg:justify-start')}>
                          {showNav(`group.${group.id}.icon`) && (
                            <NavTablerIcon
                              name={group.icon}
                              className={cn('h-4 w-4 shrink-0', active || popupOpen ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-400')}
                            />
                          )}
                          {showNav(`group.${group.id}.label`) && (
                            <span className={cn('truncate', mobileExpanded ? 'inline' : 'hidden lg:inline')}>
                              {group.label}
                            </span>
                          )}
                        </span>
                        <ChevronRight
                          className={cn(
                            'h-3.5 w-3.5 shrink-0 transition-transform',
                            mobileExpanded ? 'block' : 'hidden lg:block',
                            popupOpen ? 'text-blue-500 translate-x-0.5' : 'text-zinc-400',
                          )}
                        />
                      </button>
                      </div>
                      </React.Fragment>
                    );
                  });
                })()}
              </div>
            </section>

            {showNav('nav.mobile-toggle') && showNav('nav.mobile-toggle.icon') && (
              <button
                type="button"
                onClick={() => {
                  setPopupGroupId(null);
                  setMobileExpanded((v) => !v);
                }}
                aria-expanded={mobileExpanded}
                aria-label={mobileExpanded ? 'Свернуть панель' : 'Развернуть панель'}
                title={mobileExpanded ? 'Свернуть панель' : 'Развернуть панель'}
                className="mt-0.5 h-8 w-full inline-flex items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:hover:bg-zinc-800/70 dark:hover:text-zinc-100 lg:hidden"
              >
                {mobileExpanded ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
            )}
          </nav>

          {/* Compact Workspace Popup Launchers (immediately after menu) */}
          {chatVisibility.showLeftSidebar && showNav('nav.context-pane') && (
            <div className={cn('shrink-0 border-t border-zinc-200 pt-2.5 space-y-1.5 dark:border-zinc-800', !mobileExpanded && 'hidden lg:block')}>
              <button
                type="button"
                onClick={() => openWorkspaceModal('project')}
                className="w-full min-h-9 px-2.5 inline-flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white/80 text-left text-xs transition-colors hover:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900/60"
              >
                <span className="min-w-0 flex-1">
                  {showNav('workspace.project-title') && (
                    <span className="block text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                      Проект
                    </span>
                  )}
                  <span className="block truncate font-medium text-zinc-900 dark:text-zinc-100">
                    {activeProject ? activeProject.name : 'Выбрать проект…'}
                  </span>
                </span>
                <FolderOpen className="h-4 w-4 shrink-0 text-zinc-400" />
              </button>

              {activeProject && (showNav('workspace.project-files') || showNav('workspace.tasks') || showNav('workspace.action-log')) && (
                <div className="flex items-center gap-1">
                  {showNav('workspace.project-files') && (
                    <button
                      type="button"
                      onClick={() => openWorkspaceModal('project')}
                      title="Файлы и действия проекта"
                      className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border border-zinc-200 text-[11px] font-medium text-zinc-600 hover:border-blue-500 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-300 dark:hover:text-zinc-100"
                    >
                      {showNav('workspace.project-files.icon') && <FolderOpen className="h-3 w-3 shrink-0" />}
                      <span className="tabular-nums">{files.length}</span>
                    </button>
                  )}
                  {showNav('workspace.tasks') && (
                    <button
                      type="button"
                      onClick={() => openWorkspaceModal('tasks')}
                      title="Задачи проекта"
                      className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border border-zinc-200 text-[11px] font-medium text-zinc-600 hover:border-blue-500 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-300 dark:hover:text-zinc-100"
                    >
                      <ListTodo className="h-3 w-3 shrink-0" />
                      <span className="tabular-nums">{projectWorkspace.tasks.length}</span>
                    </button>
                  )}
                  {showNav('workspace.action-log') && (
                    <button
                      type="button"
                      onClick={() => openWorkspaceModal('logs')}
                      title="Журнал действий"
                      className="inline-flex h-8 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg border border-zinc-200 text-[11px] font-medium text-zinc-600 hover:border-blue-500 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-300 dark:hover:text-zinc-100"
                    >
                      <Activity className="h-3 w-3 shrink-0" />
                      <span className="tabular-nums">{projectLogs.length}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Authority & PLAN/ACT + DEBUG/PROD Switches (pinned at bottom) */}
        <div className={cn('mt-auto shrink-0', !mobileExpanded && 'hidden lg:block')}>
          {/* 3-Mode User Authority Switch: LITE / STANDARD / PROFI */}
          <div className="px-2 pt-2 pb-2">
            <div
              role="radiogroup"
              aria-label="Режим пользователя"
              className={cn(
                'relative grid h-8 w-full grid-cols-3 items-center rounded-full border transition-colors',
                authorityMode === 'profi'
                  ? 'border-rose-500/40 bg-rose-500/10'
                  : authorityMode === 'god'
                    ? 'border-amber-500/40 bg-amber-500/10'
                    : 'border-slate-400/45 bg-slate-500/10 dark:border-zinc-700 dark:bg-zinc-800/70',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute h-5 w-[calc(33.333%-4px)] rounded-full shadow-sm transition-transform duration-200',
                  authorityIndex === 0
                    ? 'translate-x-[2px] bg-slate-600 dark:bg-zinc-600'
                    : authorityIndex === 1
                      ? 'translate-x-[calc(100%+6px)] bg-amber-500'
                      : 'translate-x-[calc(200%+10px)] bg-rose-600',
                )}
              />
              {USER_AUTHORITY_MODES.map((mode) => {
                const active = authorityMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    title={mode.title}
                    onClick={() => handleSelectAuthorityMode(mode.id)}
                    className={cn(
                      'relative z-10 h-full w-full rounded-full px-1 text-[8px] font-bold tracking-wide text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70',
                      active
                        ? 'text-white'
                        : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200',
                    )}
                  >
                    {mode.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t border-zinc-200 pt-2.5 px-2 pb-2 dark:border-zinc-800">
            {/* DEBUG / PROD Switch */}
            <button
              type="button"
              onClick={() => {
                toggleDebugMode();
                if (!debugMode) {
                  setActiveTab('debug-flow');
                } else if (activeTab === 'debug-flow') {
                  setActiveTab('workstation');
                }
              }}
              aria-label={`Режим отладки ${debugMode ? 'DEBUG' : 'PROD'}. Переключить`}
              aria-pressed={debugMode}
              title="Переключить режим DEBUG / PROD"
              className={cn(
                'relative inline-flex h-8 min-w-0 w-full items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500/70',
                debugMode ? 'border-purple-500/40 bg-purple-500/10' : 'border-emerald-500/40 bg-emerald-500/10',
              )}
            >
              <span
                className={cn(
                  'absolute h-5 w-[calc(50%-3px)] rounded-full shadow-sm transition-transform',
                  debugMode ? 'translate-x-[calc(100%+2px)] bg-purple-600' : 'translate-x-0.5 bg-emerald-600',
                )}
              />
              <span className={cn('relative z-10 w-1/2 text-[8px] font-bold text-center', !debugMode ? 'text-white' : 'text-zinc-500')}>
                PROD
              </span>
              <span className={cn('relative z-10 w-1/2 text-[8px] font-bold text-center', debugMode ? 'text-white' : 'text-zinc-500')}>
                DEBUG
              </span>
            </button>
          </div>
        </div>
      </aside>

      <NavigationGroupPopup
        group={popupGroup}
        items={popupItems}
        anchorRect={popupAnchor}
        onSelectItem={handleSelectNavItem}
        onSelectSubItem={handleSelectSubItem}
        onClose={() => setPopupGroupId(null)}
        agentTeamSection={agentTeamSection}
        generalAgentTab={generalAgentTab}
        subAgentsTab={subAgentsTab}
        settingsSection={settingsSection}
        aiSettingsCategory={aiSettingsCategory}
        activeNavSubItemId={activeNavSubItemId}
        agentTeamFocus={agentTeamFocus}
        sshGithubSection={sshGithubSection}
        ggufHubTab={ggufHubTab}
        llamaModelsSection={llamaModelsSection}
        projectsSection={projectsSection}
        skillsSection={skillsSection}
        instructionsSection={instructionsSection}
        intelligenceSection={intelligenceSection}
        directoriesSection={directoriesSection}
        gatewayPlatform={gatewayPlatform}
        systemSection={systemSection}
        modulesSection={modulesSection}
        occSubPage={occSubPage}
        diagnosticsSection={diagnosticsSection}
        scriptSection={scriptSection}
        errorRegistrySection={errorRegistrySection}
      />

      <WorkspaceControlsModal
        open={workspaceModalOpen}
        initialSection={workspaceModalSection}
        onClose={() => setWorkspaceModalOpen(false)}
      />
    </>
  );
};
