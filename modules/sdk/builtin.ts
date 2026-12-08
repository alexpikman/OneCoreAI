import type { AppTab, SettingsSectionId } from '../../shared/contracts/navigationTypes';
import type { ModuleManifest, ModulePermission } from './manifest';

export interface BuiltinApprovalPreview {
  title: string;
  details: string[];
}

export interface BuiltinModuleStorageService {
  readText: (relativePath: string) => string;
  writeText: (relativePath: string, content: string) => { relativePath: string; bytes: number };
  deleteFile: (relativePath: string) => boolean;
  listFiles: (relativeDir?: string) => string[];
}

export interface BuiltinModuleNetworkResponse {
  url: string;
  status: number;
  contentType: string;
  body: string;
}

export interface BuiltinModuleNetworkService {
  validateUrl: (input: string, options?: { allowHttp?: boolean }) => Promise<URL>;
  fetchText: (
    input: string,
    options?: {
      allowHttp?: boolean;
      timeoutMs?: number;
      maxBytes?: number;
      accept?: string;
      userAgent?: string;
      signal?: AbortSignal;
    },
  ) => Promise<BuiltinModuleNetworkResponse>;
}

export interface BuiltinModuleConfigService {
  read: (namespace: string) => { revision: number; config: Record<string, unknown> } | null;
  write: (
    namespace: string,
    changes: Record<string, unknown>,
    expectedRevision: number,
  ) => Promise<{ revision: number; config: Record<string, unknown> }>;
}

export interface BuiltinModuleDiagnosticsService {
  info: (code: string, message: string, details?: Record<string, unknown>) => void;
  warn: (code: string, message: string, details?: Record<string, unknown>) => void;
  error: (code: string, message: string, details?: Record<string, unknown>) => void;
}

export interface BuiltinCoreServices {
  moduleId: string;
  hasPermission: (permission: ModulePermission) => boolean;
  storage: BuiltinModuleStorageService;
  network: BuiltinModuleNetworkService;
  config: BuiltinModuleConfigService;
  diagnostics: BuiltinModuleDiagnosticsService;
}

export interface BuiltinToolExecutionContext {
  moduleId: string;
  projectId: string;
  mode: 'plan' | 'act';
  authorityMode: 'standard' | 'god' | 'god-pro';
  signal?: AbortSignal;
  timeoutMs: number;
  operationId?: string;
  services: BuiltinCoreServices;
}

export interface BuiltinModuleToolDefinition {
  name: string;
  readOnly?: boolean;
  requiresConfirmation?: boolean;
  approvalRuleId?: string;
  approvalRuleTitleRu?: string;
  approvalRuleTitleEn?: string;
  approvalDescriptionRu?: string;
  approvalDescriptionEn?: string;
  execute: (
    args: Record<string, unknown>,
    context: BuiltinToolExecutionContext,
  ) => Promise<Record<string, unknown> | string> | Record<string, unknown> | string;
}

export interface BuiltinServerModuleDefinition<TContext = unknown> {
  manifest: ModuleManifest;
  registerRoutes?: (context: TContext) => void;
  tools?: BuiltinModuleToolDefinition[];
}

export interface BuiltinUiPageContext {
  tab: AppTab;
  section?: SettingsSectionId;
  hostProps?: Record<string, unknown>;
}

export interface BuiltinUiPageRegistration<TElement = unknown> {
  moduleId: string;
  contributionId: string;
  navId: string;
  match: (context: BuiltinUiPageContext) => boolean;
  render: (context: BuiltinUiPageContext) => TElement;
}
