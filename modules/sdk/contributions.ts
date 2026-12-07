import type {
  AgentToolContributionSpec, ConfigContributionSpec, ModuleManifest, ModulePermission,
  ServerContributionSpec, UiContributionSpec,
} from './manifest';

export type ModuleStatus = 'discovered' | 'validated' | 'registered' | 'active' | 'disabled' | 'failed';
export interface RegisteredModuleRecord {
  manifest: ModuleManifest;
  rootDir: string;
  status: ModuleStatus;
  grantedPermissions?: ModulePermission[];
  initializedAt?: string;
  error?: string;
}
export interface ContributionEntry<TSpec> {
  moduleId: string;
  kind: 'builtin' | 'external';
  spec: TSpec;
}
export type UiContributionEntry = ContributionEntry<UiContributionSpec>;
export type ServerContributionEntry = ContributionEntry<ServerContributionSpec>;
export type AgentToolContributionEntry = ContributionEntry<AgentToolContributionSpec>;
export type ConfigContributionEntry = ContributionEntry<ConfigContributionSpec>;
export type ModuleContributionAdapterStatus =
  | 'blocked' | 'pending-renderer' | 'pending-handler' | 'pending-executor' | 'connected' | 'failed';
export interface ModuleContributionAdapterEntry<TSpec> extends ContributionEntry<TSpec> {
  contributionId: string;
  runtimeKey: string;
  status: ModuleContributionAdapterStatus;
}
export interface ModuleContributionDiagnostic {
  moduleId: string;
  contributionType: 'ui' | 'server' | 'tools' | 'config';
  contributionId: string;
  code: string;
  message: string;
}
