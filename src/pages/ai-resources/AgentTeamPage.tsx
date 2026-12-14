import React, { useEffect } from 'react';
import { BookOpen, Bot, GitBranch, Shield, Sliders, UserCheck, Wrench } from 'lucide-react';
import { AIResourcePageLayout as PageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { GeneralAgentTabId } from '../../types/onecore';
import { AgentRolesPage } from './AgentRolesPage';
import { AgentToolsRegistryPage } from './AgentToolsRegistryPage';
import { DirectivesPage } from './DirectivesPage';
import { GeneralAgentInstructionsPage } from './GeneralAgentInstructionsPage';
import { PermissionsLibrarySection } from './PermissionsLibrarySection';

export const AgentTeamPage: React.FC<{ initialTab?: GeneralAgentTabId; embedded?: boolean }> = ({
  initialTab,
  embedded = false,
}) => {
  const {
    generalAgentTab,
    setGeneralAgentTab,
    setAgentTeamSection,
    setAgentTeamFocus,
    setSettingsSection,
    setSubAgentsTab,
    setOccSubPage,
    setActiveNavSubItemId,
    setActiveTab,
    roles,
    enabledRoleIds,
    directives,
    permissions,
    generalAgentConfig,
    openProfiModal,
    deactivateProfiMode,
    settingsError,
  } = useOneCoreStore();
  const authorityMode = generalAgentConfig.authorityMode ?? 'god';

  useEffect(() => {
    if (initialTab && initialTab !== generalAgentTab) {
      setGeneralAgentTab(initialTab);
    }
  }, [initialTab, generalAgentTab, setGeneralAgentTab]);

  const handleSelectTab = (id: string) => {
    const nextTab = id as GeneralAgentTabId;
    setGeneralAgentTab(nextTab);
    setAgentTeamSection(nextTab);
    setAgentTeamFocus(
      nextTab === 'permissions'
        ? 'permissions'
        : nextTab === 'directives'
          ? 'directives'
          : nextTab === 'instructions'
            ? 'general'
            : nextTab === 'tools'
              ? 'tools'
              : 'roles',
    );
    if (!embedded) {
      setActiveNavSubItemId(
        nextTab === 'permissions'
          ? 'sub-permissions'
          : nextTab === 'directives'
            ? 'sub-directives'
            : nextTab === 'instructions'
              ? 'sub-instructions'
              : nextTab === 'tools'
                ? 'sub-agent-tools'
                : 'sub-roles',
      );
    }
  };

  const innerContent = (
    <div className={embedded ? 'space-y-5' : 'flex h-full min-h-0 flex-col overflow-hidden'}>
      <SecondaryTabBar
        ariaLabel="Страницы General Agent"
        selectedId={generalAgentTab}
        onSelect={handleSelectTab}
        items={[
          { id: 'permissions', label: 'Разрешения', icon: <Shield className="h-3.5 w-3.5" /> },
          { id: 'directives', label: 'Системные указания', icon: <Sliders className="h-3.5 w-3.5" /> },
          { id: 'instructions', label: 'Инструкции', icon: <BookOpen className="h-3.5 w-3.5" /> },
          { id: 'roles', label: 'Роли', icon: <UserCheck className="h-3.5 w-3.5" /> },
          { id: 'tools', label: 'Инструменты агента', icon: <Wrench className="h-3.5 w-3.5" /> },
        ]}
        footer={
          <div className="mt-2 pb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500 dark:text-zinc-400">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>
                Правил разрешений:{' '}
                <strong className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                  {permissions.length}
                </strong>
              </span>
              <span>
                Системных указаний:{' '}
                <strong className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                  {directives.filter((d) => d.enabled).length} / {directives.length}
                </strong>
              </span>
              <span>
                Активных ролей:{' '}
                <strong className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                  {enabledRoleIds.length} / {roles.length}
                </strong>
              </span>
              <span>
                Режим прав:{' '}
                <strong
                  className={
                    authorityMode === 'profi'
                      ? 'font-semibold text-rose-600 dark:text-rose-400'
                      : authorityMode === 'god'
                        ? 'font-semibold text-amber-600 dark:text-amber-400'
                        : 'font-medium text-zinc-700 dark:text-zinc-200'
                  }
                >
                  {authorityMode === 'profi' ? 'PROFI' : authorityMode === 'god' ? 'EXPERT' : 'LITE'}
                </strong>
                {authorityMode === 'profi' ? (
                  <button
                    type="button"
                    onClick={() => void deactivateProfiMode('god')}
                    className="ml-1.5 text-[10px] font-medium text-rose-600 hover:underline dark:text-rose-400"
                  >
                    Отключить PROFI
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={openProfiModal}
                    className="ml-1.5 text-[10px] font-medium text-amber-600 hover:underline dark:text-amber-400"
                  >
                    PROFI
                  </button>
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSubAgentsTab('delegation');
                setAgentTeamSection('delegation');
                setAgentTeamFocus('pipeline');
                if (embedded) {
                  setOccSubPage('sub-agents');
                  setActiveNavSubItemId('sub-occ-subagents');
                } else {
                  setActiveNavSubItemId('sub-pipeline');
                  setSettingsSection('subagents-delegation');
                  setActiveTab('models');
                }
              }}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
            >
              <GitBranch className="h-3 w-3" />
              <span>SUB Agents</span>
            </button>
          </div>
        }
      />

      <div className={embedded ? 'space-y-5' : 'min-h-0 flex-1 overflow-y-auto pb-5 space-y-5'}>
        {settingsError && (
          <p
            role="alert"
            className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300"
          >
            {settingsError}
          </p>
        )}

        {generalAgentTab === 'permissions' && <PermissionsLibrarySection />}
        {generalAgentTab === 'directives' && <DirectivesPage />}
        {generalAgentTab === 'instructions' && <GeneralAgentInstructionsPage />}
        {generalAgentTab === 'roles' && <AgentRolesPage />}
        {generalAgentTab === 'tools' && <AgentToolsRegistryPage />}
      </div>
    </div>
  );

  if (embedded) {
    return innerContent;
  }

  return (
    <PageLayout>
      <PageHeader>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Bot className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">General Agent</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        {innerContent}
      </PageContent>
    </PageLayout>
  );
};
