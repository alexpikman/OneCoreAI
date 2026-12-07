import { useShallow } from 'zustand/react/shallow';
import { useOneCoreStore } from '../useOneCoreStore';

export function useProjectsFacade() {
  return useOneCoreStore(
    useShallow((s) => ({
      projects: s.projects,
      activeProjectId: s.activeProjectId,
      projectsLoading: s.projectsLoading,
      projectLogs: s.projectLogs,
      projectWorkspace: s.projectWorkspace,
      projectsWorkspaceLoading: s.projectsWorkspaceLoading,
      projectWorkspaceError: s.projectWorkspaceError,
      files: s.files,
      selectedFilePath: s.selectedFilePath,
      projectFileLoading: s.projectFileLoading,
      projectFileError: s.projectFileError,
      includeProjectTree: s.includeProjectTree,
      includeTerminalOutput: s.includeTerminalOutput,
      terminalHistory: s.terminalHistory,
      executionEnv: s.executionEnv,
      refreshProjects: s.refreshProjects,
      refreshProjectFiles: s.refreshProjectFiles,
      refreshProjectLogs: s.refreshProjectLogs,
      refreshProjectWorkspace: s.refreshProjectWorkspace,
      saveProjectTask: s.saveProjectTask,
      deleteProjectTask: s.deleteProjectTask,
      saveProjectPlan: s.saveProjectPlan,
      saveProject: s.saveProject,
      selectProject: s.selectProject,
      connectProject: s.connectProject,
      deleteProject: s.deleteProject,
      createOrWriteProjectFile: s.createOrWriteProjectFile,
      execDirectCommand: s.execDirectCommand,
      runProjectGitAction: s.runProjectGitAction,
      undoLastProjectAction: s.undoLastProjectAction,
      selectFile: s.selectFile,
      toggleFileContext: s.toggleFileContext,
      setIncludeProjectTree: s.setIncludeProjectTree,
      setIncludeTerminalOutput: s.setIncludeTerminalOutput,
      updateProjectAllowedTools: s.updateProjectAllowedTools,
    })),
  );
}
