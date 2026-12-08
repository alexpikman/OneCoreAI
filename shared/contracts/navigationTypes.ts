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
  | 'llama-openai-api'
  | 'llama-benchmark'
  | 'ssh-github'
  | 'github-download'
  | 'updates'
  | 'storage'
  | 'voice'
  | 'voice-providers'
  | 'voice-models';

export type SystemSectionId = 'installation' | 'ai-config' | 'tokens' | 'modules';
export type ErrorRegistrySectionId = 'errors' | 'tasks';
export type GeneralAgentTabId = 'permissions' | 'directives' | 'instructions' | 'roles' | 'tools';
export type SubAgentsTabId = 'delegation' | 'team-execution' | 'registry';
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
export type SkillsSectionId = 'catalog' | 'check' | 'connect' | 'view';
export type InstructionsSectionId = 'catalog' | 'view' | 'edit' | 'schemas' | 'references';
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
export type DirectoriesSectionId = 'data' | 'terms' | 'constants' | 'search';
export type ProjectsSectionId = 'list' | 'allowed-tools';
export type ToolsHooksSectionId = 'all' | 'tools' | 'hooks';
export type OccSubPageId = 'player' | 'constructor' | 'explorer' | 'diagnostics' | 'modules';
export type GatewayPlatform = 'telegram' | 'discord' | 'slack';
