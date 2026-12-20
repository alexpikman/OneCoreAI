export type AppTab =
  | 'dashboard'
  | 'workstation'
  | 'models'
  | 'projects'
  | 'settings'
  | 'agent-journal'
  | 'directories'
  | 'skills'
  | 'memory'
  | 'instructions'
  | 'terminal'
  | 'browser'
  | 'notes'
  | 'system'
  | 'mcp'
  | 'tasks'
  | 'processes'
  | 'files'
  | 'project-history'
  | 'operations-log'
  | 'error-log'
  | 'tasks-history'
  | 'error-registry'
  | 'tools-hooks'
  | 'permissions'
  | 'security'
  | 'debug-flow'
  | 'one-core-construct'
  | 'diagnostics-tests'
  | 'agent-tool-access'
  | 'starter-context'
  | 'modules'
  | 'agent-scripts'
  | 'custom-page';

export type AiProviderCategory = 'local' | 'cloud' | 'compatible' | 'llama-server';
export type SshGithubSectionId = 'ssh-keys' | 'ssh-hosts' | 'github' | 'configuration';
export type SettingsSectionId =
  | 'ui-chat'
  | 'providers'
  | 'model-manager'
  | 'model-search'
  | 'roles-pipeline'
  | 'subagents-delegation'
  | 'knowledge'
  | 'intelligence-library'
  | 'skills-memory'
  | 'execution-env'
  | 'gateway'
  | 'engine-paths'
  | 'llama-models'
  | 'llama-gguf'
  | 'llama-launch'
  | 'llama-paged-attention'
  | 'llama-optimization'
  | 'llama-openai-api'
  | 'llama-benchmark'
  | 'ssh-github'
  | 'github-download'
  | 'updates'
  | 'storage'
  | 'voice'
  | 'voice-providers'
  | 'voice-models'
  | 'fallbacks';

export type SystemSectionId = 'installation' | 'ai-config' | 'tokens' | 'tests' | 'chat-modes';
export type ModulesSectionId = 'builtin' | 'external' | 'connected';
export type ErrorRegistrySectionId = 'errors' | 'tasks';
export type GeneralAgentTabId = 'permissions' | 'directives' | 'instructions' | 'roles' | 'tools';
export type SubAgentsTabId = 'delegation' | 'team-execution' | 'registry' | 'settings';
export type AgentTeamSectionId =
  | 'roles'
  | 'permissions'
  | 'directives'
  | 'instructions'
  | 'tools'
  | 'pipeline'
  | 'delegation'
  | 'team-execution';
export type AgentTeamFocusId =
  | 'general'
  | 'roles'
  | 'create-role'
  | 'permissions'
  | 'directives'
  | 'tools'
  | 'pipeline'
  | 'orchestration'
  | 'control';
export type GgufHubTabId = 'search' | 'library' | 'import';
export type LlamaModelsSectionId = 'installed' | 'launch';
export type SkillsSectionId = 'catalog';
export type InstructionsSectionId = 'catalog' | 'schemas';
export type IntelligenceSectionId =
  | 'all'
  | 'fundament'
  | 'playbook'
  | 'execution'
  | 'delegation'
  | 'context'
  | 'runtime'
  | 'implementation'
  | 'sources';
export type DirectoriesSectionId = 'data';
export type ProjectsSectionId = 'list' | 'allowed-tools';
export type ToolsHooksSectionId = 'all' | 'tools' | 'hooks';
export type OccSubPageId =
  | 'player'
  | 'constructor'
  | 'explorer'
  | 'diagnostics'
  | 'modules'
  | 'general-agent'
  | 'sub-agents'
  | 'tool-access'
  | 'starter-context';
export type DiagnosticsSectionId = 'flows' | 'playbook' | 'modules' | 'diagnostics' | 'tests';
export type ScriptSectionId = 'list' | 'settings';
export type GatewayPlatform = 'telegram' | 'discord' | 'slack';
