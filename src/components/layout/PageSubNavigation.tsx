import React from 'react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { getActiveNavigationGroupId, isNavigationItemActive, type NavigationGroup } from '../../data/appNavigation';
import { useDesignerNavigationGroups } from './DesignerNavigationContext';
import { isNavigationVisibilityEnabled } from '../../data/navigationVisibility';
import { NavTablerIcon } from './NavTablerIcon';
import { NavigationRibbon } from './NavigationRibbon';
import { PAGE_CONTAINER_CLASS } from './pageLayout';

/**
 * Returns the subsection items that are actually rendered in the page header.
 * Shared with PageHeader so its compact title row matches the visible ribbon.
 */
export const getVisibleSubNavigationItems = (
  group: NavigationGroup,
  navigationVisibility: Record<string, boolean>,
): NavigationGroup['items'] =>
  group.items.filter((item) => {
    if (item.tab === 'workstation') return false;
    if (!isNavigationVisibilityEnabled(navigationVisibility, `item.${item.id}`)) return false;
    const showIcon = isNavigationVisibilityEnabled(navigationVisibility, `item.${item.id}.icon`);
    const showLabel = isNavigationVisibilityEnabled(navigationVisibility, `item.${item.id}.label`);
    return showIcon || showLabel;
  });

export const PageSubNavigation: React.FC = () => {
  const navigationGroups = useDesignerNavigationGroups();
  const {
    activeTab,
    settingsSection,
    setActiveTab,
    setSettingsSection,
    sshGithubSection,
    setSshGithubSection,
    navigationVisibility,
    aiSettingsCategory,
    setAiSettingsCategory,
    toolsHooksSection,
    setToolsHooksSection,
    setSystemSection,
    setModulesSection,
    ggufHubTab,
    setGgufHubTab,
    setLlamaModelsSection,
    setProjectsSection,
    setAgentTeamSection,
    setInstructionsSection,
    setIntelligenceSection,
    setGatewayPlatform,
    setGeneralAgentTab,
    setSubAgentsTab,
    setAgentTeamFocus,
    setActiveNavSubItemId,
    activeCustomPageId,
    setActiveCustomPageId,
    setOccSubPage,
    setDiagnosticsSection,
    setScriptSection,
    setErrorRegistrySection,
    setErrorRegistryTaskFilterErrorId,
  } = useOneCoreStore();

  if (activeTab === 'workstation') return null;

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
  const group = navigationGroups.find((item) => item.id === activeGroupId);
  if (!group || !isNavigationVisibilityEnabled(navigationVisibility, `group.${group.id}`)) {
    return null;
  }

  const visibleItems = getVisibleSubNavigationItems(group, navigationVisibility);
  if (visibleItems.length === 0) return null;
  const selectedItem = visibleItems.find((item) =>
    isNavigationItemActive(item, activeTab, settingsSection, sshGithubSection, aiSettingsCategory, toolsHooksSection, ggufHubTab, activeCustomPageId),
  );

  return (
    <div className={`${PAGE_CONTAINER_CLASS} flex h-8 shrink-0 items-center  border-zinc-200 dark:border-zinc-800`}>
      <NavigationRibbon
        track
        ariaLabel={`Подразделы: ${group.label}`}
        items={visibleItems.map((item) => {
          const showIcon = isNavigationVisibilityEnabled(navigationVisibility, `item.${item.id}.icon`);
          const showLabel = isNavigationVisibilityEnabled(navigationVisibility, `item.${item.id}.label`);
          return {
            id: item.id,
            label: showLabel ? item.label : '',
            ariaLabel: item.label,
            icon: showIcon ? <NavTablerIcon name={item.icon} className="h-3.5 w-3.5" /> : undefined,
          };
        })}
        selectedId={selectedItem?.id ?? null}
        onSelect={(id) => {
          const item = visibleItems.find((candidate) => candidate.id === id);
          if (!item) return;
          if (item.kind === 'custom') {
            setActiveCustomPageId(item.id);
            setActiveNavSubItemId(null);
            setActiveTab('custom-page');
            return;
          }
          setActiveCustomPageId(null);
          if (item.section) setSettingsSection(item.section);
          if (item.providerCategory) setAiSettingsCategory(item.providerCategory);
          if (item.ggufTab) setGgufHubTab(item.ggufTab);
          if (item.llamaModelsSection) setLlamaModelsSection(item.llamaModelsSection);
          if (item.projectsSection) setProjectsSection(item.projectsSection);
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
          if (item.id === 'agent-scripts') {
            setScriptSection('list');
          }
          if (item.id === 'error-registry') {
            setErrorRegistrySection('errors');
            setErrorRegistryTaskFilterErrorId(null);
          }
          if (item.id === 'intelligence-library') {
            setIntelligenceSection('all');
          }
          if (item.tab === 'system') setSystemSection('installation');
          if (item.modulesSection) setModulesSection(item.modulesSection);
          if (item.tab === 'tools-hooks') setToolsHooksSection(item.toolsHooksSection ?? 'hooks');
          if (item.id === 'github' || item.id === 'remote-connection') setSshGithubSection('github');
          if (item.id === 'ssh') setSshGithubSection('ssh-keys');
          const firstSub = item.id === 'intelligence-library' ? undefined : item.subItems?.[0];
          if (firstSub) {
            if (firstSub.section) setSettingsSection(firstSub.section);
            if (firstSub.initialSection) setAgentTeamSection(firstSub.initialSection);
            if (firstSub.generalAgentTab) setGeneralAgentTab(firstSub.generalAgentTab);
            if (firstSub.subAgentsTab) setSubAgentsTab(firstSub.subAgentsTab);
            if (firstSub.agentFocus) setAgentTeamFocus(firstSub.agentFocus);
            if (firstSub.providerCategory) setAiSettingsCategory(firstSub.providerCategory);
            if (firstSub.sshGithubSection) setSshGithubSection(firstSub.sshGithubSection);
            if (firstSub.ggufTab) setGgufHubTab(firstSub.ggufTab);
            if (firstSub.llamaModelsSection) setLlamaModelsSection(firstSub.llamaModelsSection);
            if (firstSub.projectsSection) setProjectsSection(firstSub.projectsSection);
            if (firstSub.instructionsSection) setInstructionsSection(firstSub.instructionsSection);
            if (firstSub.gatewayPlatform) setGatewayPlatform(firstSub.gatewayPlatform);
            if (firstSub.toolsHooksSection) setToolsHooksSection(firstSub.toolsHooksSection);
            if (firstSub.systemSection) setSystemSection(firstSub.systemSection);
            if (firstSub.modulesSection) setModulesSection(firstSub.modulesSection);
            if (firstSub.occSubPage) setOccSubPage(firstSub.occSubPage);
            if (firstSub.diagnosticsSection) setDiagnosticsSection(firstSub.diagnosticsSection);
            if (firstSub.scriptSection) setScriptSection(firstSub.scriptSection);
            if (firstSub.errorRegistrySection) {
              setErrorRegistrySection(firstSub.errorRegistrySection);
              if (firstSub.errorRegistrySection === 'tasks') setErrorRegistryTaskFilterErrorId(null);
            }
          }
          setActiveNavSubItemId(firstSub?.id ?? null);
          setActiveTab(firstSub?.tab ?? item.tab);
        }}
      />
    </div>
  );
};
