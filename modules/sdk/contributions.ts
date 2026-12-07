import type {
  AgentToolContributionSpec, ConfigContributionSpec, ModuleManifest,
  ServerContributionSpec, UiContributionSpec,
} from './manifest';
export type ModuleStatus = 'discovered' | 'validated' | 'registered' | 'active' | 'disabled' | 'failed';
export interface RegisteredModuleRecord { manifest: ModuleManifest; rootDir: string; status: ModuleStatus; error?: string; }
export interface ContributionEntry<TSpec> { moduleId: string; kind: 'builtin' | 'external'; spec: TSpec; }
export type UiContributionEntry = ContributionEntry<UiContributionSpec>;
export type ServerContributionEntry = ContributionEntry<ServerContributionSpec>;
export type AgentToolContributionEntry = ContributionEntry<AgentToolContributionSpec>;
export type ConfigContributionEntry = ContributionEntry<ConfigContributionSpec>;
