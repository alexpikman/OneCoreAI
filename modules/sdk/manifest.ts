export type ModuleKind = 'builtin' | 'external';
export type ModuleCapabilityType = 'ui' | 'server' | 'tools' | 'config' | 'blocks' | 'agent';
export type ModulePermission = 'storage.module.read' | 'storage.module.write' | 'network.http' | 'ui.navigation' | 'server.routes' | 'agent.tools' | 'configuration.read' | 'configuration.write';
export interface ModuleCompatibility { runtimeApiVersion: string; minAppVersion?: string; }
export interface ModulePermissionRequest { id: ModulePermission; reason?: string; required?: boolean; }
export interface UiContributionSpec {
  id: string;
  route?: string;
  navId?: string;
  title: string;
  order?: number;
  sectionId?: string;
  subsectionId?: string;
}
export interface ServerContributionSpec { id: string; basePath: string; methods: Array<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'>; authRequired?: boolean; }
export interface AgentToolContributionSpec { name: string; description: string; permissionKey?: ModulePermission; inputSchema: Record<string, unknown>; }
export interface ConfigContributionSpec { namespace: string; schemaVersion: number; defaults?: Record<string, unknown>; }
export interface BlockContributionSpec {
  id: string;
  title: string;
  category: 'system' | 'ai' | 'context' | 'observability' | 'workspace' | 'custom';
  portability: 'portable' | 'page-bound' | 'reusable';
  allowedPageIds?: string[];
  description?: string;
}
export interface AgentModuleContributionSpec {
  id: string;
  summary: string;
  roles?: string[];
  skills?: string[];
  instructions?: string[];
}
export interface ModuleContributions {
  ui?: UiContributionSpec[];
  server?: ServerContributionSpec[];
  tools?: AgentToolContributionSpec[];
  config?: ConfigContributionSpec[];
  blocks?: BlockContributionSpec[];
  agent?: AgentModuleContributionSpec[];
}
export interface ModuleManifest {
  id: string; name: string; version: string; kind: ModuleKind; description?: string;
  compatibility: ModuleCompatibility; dependencies?: Record<string, string>;
  permissions?: ModulePermissionRequest[]; contributions: ModuleContributions;
  entry?: { client?: string; server?: string };
}
