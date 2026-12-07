import { useShallow } from 'zustand/react/shallow';
import { useOneCoreStore } from '../useOneCoreStore';

export function useIntegrationsFacade() {
  return useOneCoreStore(
    useShallow((s) => ({
      uiStyle: s.uiStyle,
      sshKeys: s.sshKeys,
      activeSshKeyId: s.activeSshKeyId,
      sshHosts: s.sshHosts,
      sshSettings: s.sshSettings,
      githubAccess: s.githubAccess,
      executionEnv: s.executionEnv,
      gateways: s.gateways,
      mcpServers: s.mcpServers,
      hooks: s.hooks,
      setActiveSshKey: s.setActiveSshKey,
      addSshKey: s.addSshKey,
      toggleSshKeyInAgent: s.toggleSshKeyInAgent,
      deleteSshKey: s.deleteSshKey,
      addSshHost: s.addSshHost,
      updateSshHost: s.updateSshHost,
      deleteSshHost: s.deleteSshHost,
      testSshHostConnection: s.testSshHostConnection,
      updateSshSettings: s.updateSshSettings,
      updateGitHubAccess: s.updateGitHubAccess,
      verifyGitHubAccess: s.verifyGitHubAccess,
      setActiveExecutionEnv: s.setActiveExecutionEnv,
      updateExecutionEnv: s.updateExecutionEnv,
      updateGateway: s.updateGateway,
      verifyTelegramGateway: s.verifyTelegramGateway,
      addMcpServer: s.addMcpServer,
      updateMcpServer: s.updateMcpServer,
      deleteMcpServer: s.deleteMcpServer,
      inspectMcpServer: s.inspectMcpServer,
      addHook: s.addHook,
      updateHook: s.updateHook,
      deleteHook: s.deleteHook,
    })),
  );
}
