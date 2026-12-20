import { useEffect, useState } from 'react';
import { AppNavigation } from './components/layout/AppNavigation';
import { DesignerNavigationProvider } from './components/layout/DesignerNavigationContext';
import { DeleteWarningHost } from './components/layout/DeleteWarningHost';
import { NotificationHost } from './components/layout/NotificationHost';
import { SideEffectApprovalHost } from './components/layout/SideEffectApprovalHost';
import { PageContextHeaderProvider, PageContextSidebar } from './components/layout/PageContextSidebar';
import { StartupScreen } from './components/layout/StartupScreen';
import { ModelHubView } from './components/models/ModelHubView';
import { OfflineIndicator } from './components/pwa/OfflineIndicator';
import { ProfiWarningModal } from './components/agent/ProfiWarningModal';
import { ContextBudgetModal } from './components/workstation/ContextBudgetModal';
import { ModelSwitcherModal } from './components/workstation/ModelSwitcherModal';
import { AgentTeamPage } from './pages/ai-resources/AgentTeamPage';
import { AgentToolAccessPage } from './pages/ai-resources/AgentToolAccessPage';
import { DirectoriesPage } from './pages/ai-resources/DirectoriesPage';
import { FallbacksPage } from './pages/ai-resources/FallbacksPage';
import { InstructionsCatalogPage } from './pages/ai-resources/InstructionsCatalogPage';
import { IntelligenceLibraryPage } from './pages/ai-resources/IntelligenceLibraryPage';
import { LlamaServerModelsPage } from './pages/ai-resources/LlamaServerModelsPage';
import { LlamaServerSettingsPage } from './pages/ai-resources/LlamaServerSettingsPage';
import { OneCoreConstructPage } from './pages/ai-resources/OneCoreConstructPage';
import { ProvidersPage } from './pages/ai-resources/ProvidersPage';
import { SkillsDirectoryPage } from './pages/ai-resources/SkillsDirectoryPage';
import { SubAgentsPage } from './pages/ai-resources/SubAgentsPage';
import { StarterContextPage } from './pages/ai-resources/StarterContextPage';
import { FilesPage } from './pages/context/FilesPage';
import { ProcessesPage } from './pages/context/ProcessesPage';
import { ProjectHistoryPage } from './pages/context/ProjectHistoryPage';
import { ProjectsPage } from './pages/context/ProjectsPage';
import { TasksPage } from './pages/context/TasksPage';
import { ExecutionEnvPage } from './pages/integrations/ExecutionEnvPage';
import { GatewayPage } from './pages/integrations/GatewayPage';
import { McpPage } from './pages/integrations/McpPage';
import { SshGithubPage } from './pages/integrations/SshGithubPage';
import { ToolsHooksPage } from './pages/integrations/ToolsHooksPage';
import { AgentHistoryPage } from './pages/logs/AgentHistoryPage';
import { ErrorRegistryPage } from './pages/logs/ErrorRegistryPage';
import { MemoryPage } from './pages/logs/MemoryPage';
import { OperationsLogPage } from './pages/logs/OperationsLogPage';
import { TasksHistoryPage } from './pages/logs/TasksHistoryPage';
import { InterfaceSettingsPage } from './pages/settings/InterfaceSettingsPage';
import { SecurityPage } from './pages/settings/SecurityPage';
import { StorageSettingsPage } from './pages/settings/StorageSettingsPage';
import { DiagnosticsTestsPage } from './pages/system/DiagnosticsTestsPage';
import { AgentScriptsPage } from './pages/system/AgentScriptsPage';
import { ModulesPage } from './pages/system/ModulesPage';
import { SystemPage } from './pages/settings/SystemPage';
import { UpdatesSettingsPage } from './pages/settings/UpdatesSettingsPage';
import { VoiceSettingsPage } from './pages/settings/VoiceSettingsPage';
import { BrowserPage } from './pages/workspace/BrowserPage';
import { CustomModularPage } from './pages/workspace/CustomModularPage';
import { DashboardPage } from './pages/workspace/DashboardPage';
import { NotesPage } from './pages/workspace/NotesPage';
import { TerminalPage } from './pages/workspace/TerminalPage';
import { WorkstationPage } from './pages/workspace/WorkstationPage';
import { DebugFlowPage } from './pages/context/DebugFlowPage';
import { useOneCoreStore } from './store/useOneCoreStore';
import {
  useChatFacade,
  useNavigationFacade,
  useProvidersFacade,
  useSystemFacade,
} from './store/facades';
import { ensureBuiltinUiModulesRegistered } from './modules/builtinRegistry';
import { BuiltinModulePageOutlet } from './modules/BuiltinModulePageOutlet';
import { refreshModuleSystemStatus, useModuleSystemStatus } from './modules/moduleStatusClient';
import { resolveBuiltinModuleMatch } from './modules/uiRegistry';
import { cn } from './utils/cn';
import { getUiTokens } from './utils/uiStyle';

ensureBuiltinUiModulesRegistered();

export default function App() {
  const {
    activeTab,
    settingsSection,
    setActiveTab,
    setSettingsSection,
    theme,
    uiStyle,
    hydrated,
  } = useNavigationFacade();
  const { checkpoints, rollbackToCheckpoint, chatHistoryLoaded } = useChatFacade();
  const { refreshHardwareProfile } = useProvidersFacade();
  const { hydrateFromServer, checkForUpdates } = useSystemFacade();
  useModuleSystemStatus();

  const tokens = getUiTokens(uiStyle);
  const [projectPlanModalOpen, setProjectPlanModalOpen] = useState(false);
  const [projectEntityFilterId, setProjectEntityFilterId] = useState('');
  const [projectListCount, setProjectListCount] = useState(0);

  useEffect(() => {
    void hydrateFromServer();
  }, [hydrateFromServer]);

  useEffect(() => {
    if (hydrated) {
      void checkForUpdates();
      void refreshHardwareProfile();
      void refreshModuleSystemStatus();
    }
  }, [hydrated, checkForUpdates, refreshHardwareProfile]);

  useEffect(() => {
    if (!chatHistoryLoaded) return;

    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const flushPendingSave = () => {
      if (!saveTimer) return;
      clearTimeout(saveTimer);
      saveTimer = null;
      void useOneCoreStore.getState().saveChatHistory();
    };
    const unsubscribe = useOneCoreStore.subscribe((state, previousState) => {
      if (
        !state.chatHistoryLoaded ||
        (state.sessions === previousState.sessions && state.activeSessionId === previousState.activeSessionId)
      ) {
        return;
      }
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        void state.saveChatHistory();
      }, 500);
    });

    window.addEventListener('pagehide', flushPendingSave);
    return () => {
      unsubscribe();
      window.removeEventListener('pagehide', flushPendingSave);
      flushPendingSave();
    };
  }, [chatHistoryLoaded]);

  useEffect(() => {
    const handler = () => {
      setActiveTab('workstation');
    };
    window.addEventListener('onecore:open-project-modal', handler);
    return () => window.removeEventListener('onecore:open-project-modal', handler);
  }, [setActiveTab]);

  useEffect(() => {
    if (activeTab !== 'tasks' && activeTab !== 'processes' && activeTab !== 'project-history') {
      setProjectEntityFilterId('');
    }
  }, [activeTab]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-ui-style', uiStyle);
  }, [uiStyle]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSettingsSection('llama-gguf');
        setActiveTab('models');
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'z') {
        if (checkpoints.length > 0) {
          e.preventDefault();
          rollbackToCheckpoint(checkpoints[0].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [checkpoints, rollbackToCheckpoint, setActiveTab, setSettingsSection]);

  if (!hydrated) return <StartupScreen />;

  const renderModelsTab = () => {
    switch (settingsSection) {
      case 'model-search':
        return <ModelHubView />;
      case 'llama-gguf':
        return <ModelHubView title="Модели GGUF" />;
      case 'llama-models':
        return <LlamaServerModelsPage />;
      case 'voice-providers':
        return <VoiceSettingsPage view="providers" />;
      case 'voice-models':
        return <VoiceSettingsPage view="models" />;
      case 'llama-launch':
      case 'llama-paged-attention':
      case 'llama-optimization':
      case 'llama-openai-api':
      case 'llama-benchmark':
      case 'engine-paths':
        return <LlamaServerSettingsPage />;
      case 'roles-pipeline':
        return <AgentTeamPage />;
      case 'subagents-delegation':
        return <SubAgentsPage />;
      case 'skills-memory':
        return <SkillsDirectoryPage />;
      case 'fallbacks':
        return <FallbacksPage />;
      case 'providers':
      case 'model-manager':
      default:
        return <ProvidersPage />;
    }
  };

  const renderSettingsTab = () => {
    switch (settingsSection) {
      case 'updates':
        return <UpdatesSettingsPage />;
      case 'storage':
        return <StorageSettingsPage />;
      case 'ssh-github':
        return <SshGithubPage />;
      case 'gateway':
        return <GatewayPage />;
      case 'execution-env':
        return <ExecutionEnvPage />;
      case 'engine-paths':
      case 'llama-launch':
      case 'llama-optimization':
        return <LlamaServerSettingsPage />;
      case 'voice':
        return <VoiceSettingsPage view="settings" />;
      case 'ui-chat':
      default:
        return <InterfaceSettingsPage />;
    }
  };

  const renderActivePage = () => {
    const modularHostProps = {
      planModalOpen: projectPlanModalOpen,
      onClosePlanModal: () => setProjectPlanModalOpen(false),
      projectFilterId: projectEntityFilterId,
      onProjectFilterChange: setProjectEntityFilterId,
      onProjectCountChange: setProjectListCount,
    };
    const modularMatch = resolveBuiltinModuleMatch({
      tab: activeTab,
      section: settingsSection,
      hostProps: modularHostProps,
    });
    if (modularMatch) {
      return (
        <BuiltinModulePageOutlet
          context={{
            tab: activeTab,
            section: settingsSection,
            hostProps: modularHostProps,
          }}
          onOpenModules={() => {
            setActiveTab('modules');
          }}
        />
      );
    }

    switch (activeTab) {
      case 'dashboard':
        return <DashboardPage />;
      case 'workstation':
        return <WorkstationPage />;
      case 'debug-flow':
        return <DebugFlowPage />;
      case 'terminal':
        return <TerminalPage />;
      case 'browser':
        return <BrowserPage />;
      case 'notes':
        return <NotesPage />;
      case 'projects':
        return (
          <ProjectsPage
            planModalOpen={projectPlanModalOpen}
            onClosePlanModal={() => setProjectPlanModalOpen(false)}
          />
        );
      case 'tasks':
        return (
          <TasksPage
            projectFilterId={projectEntityFilterId}
            onProjectFilterChange={setProjectEntityFilterId}
            onProjectCountChange={setProjectListCount}
          />
        );
      case 'processes':
        return (
          <ProcessesPage
            projectFilterId={projectEntityFilterId}
            onProjectFilterChange={setProjectEntityFilterId}
            onProjectCountChange={setProjectListCount}
          />
        );
      case 'files':
        return <FilesPage />;
      case 'project-history':
        return (
          <ProjectHistoryPage
            projectFilterId={projectEntityFilterId}
            onProjectFilterChange={setProjectEntityFilterId}
            onProjectCountChange={setProjectListCount}
          />
        );
      case 'models':
        return renderModelsTab();
      case 'one-core-construct':
        return <OneCoreConstructPage />;
      case 'diagnostics-tests':
        return <DiagnosticsTestsPage />;
      case 'agent-scripts':
        return <AgentScriptsPage />;
      case 'agent-tool-access':
        return <AgentToolAccessPage />;
      case 'starter-context':
        return <StarterContextPage />;
      case 'directories':
        return <DirectoriesPage />;
      case 'skills':
        return <SkillsDirectoryPage />;
      case 'instructions':
        return settingsSection === 'intelligence-library' ? <IntelligenceLibraryPage /> : <InstructionsCatalogPage defaultTab="knowledge" />;
      case 'mcp':
        return <McpPage />;
      case 'tools-hooks':
        return <ToolsHooksPage />;
      case 'settings':
        return renderSettingsTab();
      case 'permissions':
        return <OperationsLogPage initialView="permissions" />;
      case 'security':
        return <SecurityPage />;
      case 'modules':
        return <ModulesPage />;
      case 'system':
        return <SystemPage />;
      case 'operations-log':
        return <OperationsLogPage />;
      case 'error-log':
        return <OperationsLogPage initialView="errors" />;
      case 'memory':
        return <MemoryPage />;
      case 'tasks-history':
        return <TasksHistoryPage />;
      case 'error-registry':
        return <ErrorRegistryPage />;
      case 'agent-journal':
        return <AgentHistoryPage />;
      case 'custom-page':
        return <CustomModularPage />;
      default:
        return <DashboardPage />;
    }
  };

  return (
    <DesignerNavigationProvider>
      <PageContextHeaderProvider>
        <div
          data-ui-style={uiStyle}
          className={cn('h-screen w-screen flex flex-col overflow-hidden', tokens.shellBg, theme === 'dark' && 'dark')}
        >
          <div className="flex flex-1 min-h-0 gap-3 overflow-hidden px-3 pt-3 pb-3 lg:px-4 lg:pt-4 lg:pb-4">
            <AppNavigation />
            <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
              {renderActivePage()}
            </main>
            <PageContextSidebar
              projectListCount={projectListCount}
              onOpenPlanModal={() => setProjectPlanModalOpen(true)}
              onSelectProjectTab={(tab, projectId) => {
                setProjectEntityFilterId(projectId);
                setActiveTab(tab);
              }}
            />
          </div>
          <OfflineIndicator />
          <ModelSwitcherModal />
          <ContextBudgetModal />
          <ProfiWarningModal />
          <DeleteWarningHost />
          <SideEffectApprovalHost />
          <NotificationHost />
        </div>
      </PageContextHeaderProvider>
    </DesignerNavigationProvider>
  );
}
