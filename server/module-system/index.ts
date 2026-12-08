import path from 'path';
import type {
  BuiltinCoreServices,
  ModuleCompatibility,
  ModuleManifest,
  ModulePermission,
  ModuleStatus,
} from '../../modules/sdk';
import type {
  CriticalActionConfirmationRequest,
  GeneralAgentAuthorityMode,
} from '../../src/types/onecore';
import { MODULE_REGISTRY_WRITE_TOKEN } from './moduleRegistryInternal';
import {
  ModuleManager,
  readModuleRegistryState,
  writeModuleRegistryState,
  type DiscoveredModuleInventoryEntry,
  type ModuleManagerOptions,
  type ModuleManagerResult,
  type ModuleUninstallOptions,
  type ModuleUninstallResult,
} from './moduleManager';
import { ModuleRegistry } from './moduleRegistry';
import {
  ModuleContributionAdapters,
  type ModuleContributionAdaptersOptions,
  type ModuleContributionAdapterSnapshot,
} from './moduleContributionAdapters';
import { createBuiltinCoreServices } from './moduleCapabilities';
import { listBuiltinServerKeys, type BuiltinServerModule } from './moduleRouteAdapter';
import { BuiltinModuleToolAdapter } from './moduleToolAdapter';

export interface InitModuleSystemOptions extends ModuleManagerOptions, ModuleContributionAdaptersOptions {}

export interface ModuleRuntimeSnapshotItem {
  id: string;
  manifest: ModuleManifest;
  source: 'builtin' | 'external';
  status: ModuleStatus;
  enabled: boolean;
  compatibility: ModuleCompatibility & { compatible: boolean; notes: string[] };
  dependencies: Array<{ id: string; range: string; satisfied: boolean }>;
  requestedPermissions: ModulePermission[];
  grantedPermissions: ModulePermission[];
  initializedAt?: string;
  errors: string[];
  warnings: string[];
}

export interface ModuleSystemInstance {
  options: InitModuleSystemOptions;
  registry: ModuleRegistry;
  manager: ModuleManager;
  result: ModuleManagerResult;
  contributions: ModuleContributionAdapters;
  contributionSnapshot: ModuleContributionAdapterSnapshot;
  toolAdapter: BuiltinModuleToolAdapter;
  servicesByModule: Map<string, BuiltinCoreServices>;
  initializedAtByModule: Map<string, string>;
  runtimeErrorsByModule: Map<string, string[]>;
  runtimeWarningsByModule: Map<string, string[]>;
}

let current: ModuleSystemInstance | undefined;
let pendingInitPromise: Promise<ModuleSystemInstance> | undefined;

function buildInstanceServices(instance: ModuleSystemInstance): void {
  instance.servicesByModule.clear();
  for (const record of instance.registry.listModules()) {
    if (record.manifest.kind !== 'builtin') continue;
    const modId = record.manifest.id;
    instance.servicesByModule.set(
      modId,
      createBuiltinCoreServices({
        moduleId: modId,
        modulesDir: instance.options.modulesDir,
        registry: instance.registry,
        getContributionAdapters: () => instance.contributions,
        onDiagnostic: (id, level, code, message) => {
          if (level === 'error') {
            const list = instance.runtimeErrorsByModule.get(id) ?? [];
            list.push(`[${code}] ${message}`);
            instance.runtimeErrorsByModule.set(id, list.slice(-20));
          } else if (level === 'warn') {
            const list = instance.runtimeWarningsByModule.get(id) ?? [];
            list.push(`[${code}] ${message}`);
            instance.runtimeWarningsByModule.set(id, list.slice(-20));
          }
        },
      }),
    );
  }
}

async function runCoordinatedInitialize(options: InitModuleSystemOptions): Promise<ModuleSystemInstance> {
  const registry = new ModuleRegistry();
  const manager = new ModuleManager(registry, options);
  const result = manager.initialize();

  const builtinServerModules = (options.builtinModules ?? []).filter(
    (entry): entry is BuiltinServerModule =>
      Boolean(entry && typeof entry === 'object' && 'manifest' in entry),
  );
  const toolAdapter = new BuiltinModuleToolAdapter();
  toolAdapter.registerBuiltinModules(builtinServerModules);

  const connectedToolNames = new Set<string>([
    ...(options.connectedToolNames ?? []),
    ...toolAdapter.listConnectedToolNames(registry),
  ]);
  const connectedServerKeys = new Set<string>(
    options.connectedServerKeys ?? listBuiltinServerKeys(builtinServerModules),
  );

  const contributions = new ModuleContributionAdapters(registry, {
    ...options,
    connectedServerKeys,
    connectedToolNames,
  });
  const contributionSnapshot = await contributions.initialize();

  const initializedAtByModule = new Map<string, string>();
  const runtimeErrorsByModule = new Map<string, string[]>();
  const runtimeWarningsByModule = new Map<string, string[]>();

  // Promote validated registered built-in modules to active or isolate & rollback failed ones.
  for (const record of registry.listModules()) {
    const id = record.manifest.id;
    const failedConfig = contributionSnapshot.config.some((c) => c.moduleId === id && c.status === 'failed');
    const failedServer = contributionSnapshot.server.some((s) => s.moduleId === id && s.status === 'failed');
    const failedUi = contributionSnapshot.ui.some((u) => u.moduleId === id && u.status === 'failed');
    const failedTools = contributionSnapshot.tools.some(
      (t) =>
        t.moduleId === id &&
        (t.status === 'failed' ||
          (record.manifest.kind === 'builtin' && (t.status === 'pending-executor' || t.status === 'blocked'))),
    );

    if (failedConfig || failedServer || failedUi || failedTools) {
      const errorReasons = contributionSnapshot.diagnostics
        .filter((d) => d.moduleId === id)
        .map((d) => d.message);
      const errMsg = errorReasons.join(' ') || 'Ошибка инициализации contributions модуля.';
      registry.updateModuleStatus(MODULE_REGISTRY_WRITE_TOKEN, id, 'failed', { error: errMsg });
      manager.updateInventoryStatus(id, 'failed', { error: errMsg });
      runtimeErrorsByModule.set(id, errorReasons.length ? errorReasons : [errMsg]);
      continue;
    }

    const nowIso = new Date().toISOString();
    initializedAtByModule.set(id, nowIso);
    registry.updateModuleStatus(MODULE_REGISTRY_WRITE_TOKEN, id, 'active', { initializedAt: nowIso });
    manager.updateInventoryStatus(id, 'active');
  }

  const instance: ModuleSystemInstance = {
    options: {
      ...options,
      modulesDir: path.resolve(options.modulesDir),
    },
    registry,
    manager,
    result: {
      ...result,
      modules: registry.listModules(),
      inventory: manager.getInventory(),
    },
    contributions,
    contributionSnapshot,
    toolAdapter,
    servicesByModule: new Map(),
    initializedAtByModule,
    runtimeErrorsByModule,
    runtimeWarningsByModule,
  };
  buildInstanceServices(instance);
  current = instance;
  return instance;
}

export async function initModuleSystem(options: InitModuleSystemOptions): Promise<ModuleSystemInstance> {
  const promise = runCoordinatedInitialize(options);
  pendingInitPromise = promise;
  try {
    return await promise;
  } finally {
    if (pendingInitPromise === promise) {
      pendingInitPromise = undefined;
    }
  }
}

export async function ensureModuleSystemReady(options?: InitModuleSystemOptions): Promise<ModuleSystemInstance | undefined> {
  if (pendingInitPromise) {
    return pendingInitPromise;
  }
  if (current) {
    if (!options || path.resolve(options.modulesDir) === current.options.modulesDir) {
      return current;
    }
  }
  if (!options) return current;
  return initModuleSystem(options);
}

export function markBuiltinModuleMountFailures(
  failures: ReadonlyArray<{ moduleId: string; code: string; message: string }>,
): void {
  if (!current || failures.length === 0) return;
  for (const failure of failures) {
    current.registry.updateModuleStatus(MODULE_REGISTRY_WRITE_TOKEN, failure.moduleId, 'failed', {
      error: failure.message,
    });
    current.manager.updateInventoryStatus(failure.moduleId, 'failed', { error: failure.message });
    const list = current.runtimeErrorsByModule.get(failure.moduleId) ?? [];
    list.push(`[${failure.code}] ${failure.message}`);
    current.runtimeErrorsByModule.set(failure.moduleId, list);
  }
}

function persistModuleEnabledFallback(modulesDir: string, moduleId: string, enabled: boolean): void {
  const statePath = path.join(path.resolve(modulesDir), 'registry', 'state.json');
  const state = readModuleRegistryState(statePath);
  const existing = state.modules[moduleId] ?? {};
  state.modules[moduleId] = {
    ...existing,
    enabled,
  };
  writeModuleRegistryState(statePath, state);
}

export async function setModuleEnabledAndReload(
  moduleId: string,
  enabled: boolean,
  cleanup?: ModuleUninstallOptions,
): Promise<{ ok: true; snapshot: ReturnType<typeof getModuleSystemSnapshot> }> {
  if (!current) {
    throw new Error('Модульная система ещё не инициализирована.');
  }
  const savedOptions = current.options;
  const previousEntry = current.manager.getInventory().find((item) => item.manifest.id === moduleId);
  const previousEnabled = previousEntry ? previousEntry.enabled : !enabled;

  current.manager.setModuleEnabled(moduleId, enabled, cleanup);

  const rollbackToPrevious = async () => {
    try {
      persistModuleEnabledFallback(savedOptions.modulesDir, moduleId, previousEnabled);
      await initModuleSystem(savedOptions);
    } catch {
      // Keep original error
    }
  };

  let nextInstance: ModuleSystemInstance;
  try {
    nextInstance = await initModuleSystem(savedOptions);
  } catch (error) {
    await rollbackToPrevious();
    throw error;
  }

  const targetInv = nextInstance.manager.getInventory().find((item) => item.manifest.id === moduleId);
  const targetReg = nextInstance.registry.getModule(moduleId);
  const targetStatus = targetReg?.status ?? targetInv?.status;

  if (enabled && (!targetInv || targetStatus !== 'active')) {
    const diagnosticMessages = [
      ...(targetInv?.errors ?? []),
      ...(nextInstance.runtimeErrorsByModule.get(moduleId) ?? []),
      ...(targetReg?.error ? [targetReg.error] : []),
      ...nextInstance.result.diagnostics.filter((d) => d.moduleId === moduleId).map((d) => d.message),
      ...nextInstance.contributionSnapshot.diagnostics.filter((d) => d.moduleId === moduleId).map((d) => d.message),
      ...(targetInv?.warnings ?? []),
    ].filter(Boolean);
    const reason =
      Array.from(new Set(diagnosticMessages)).join(' ') ||
      `Модуль "${moduleId}" не перешёл в активное состояние (статус: ${targetStatus ?? 'неизвестно'}).`;
    await rollbackToPrevious();
    throw new Error(`Не удалось включить модуль "${moduleId}": ${reason}`);
  }

  if (!enabled && targetInv && targetStatus !== 'disabled') {
    await rollbackToPrevious();
    throw new Error(`Не удалось отключить модуль "${moduleId}": статус остался ${targetStatus}.`);
  }

  return { ok: true, snapshot: getModuleSystemSnapshot() };
}

export async function uninstallModuleAndReload(
  moduleId: string,
  options: ModuleUninstallOptions = {},
): Promise<{
  ok: true;
  uninstallResult: ModuleUninstallResult;
  snapshot: ReturnType<typeof getModuleSystemSnapshot>;
}> {
  if (!current) {
    throw new Error('Модульная система ещё не инициализирована.');
  }
  const savedOptions = current.options;
  const uninstallResult = current.manager.uninstallModule(moduleId, options);
  await initModuleSystem(savedOptions);
  return {
    ok: true,
    uninstallResult,
    snapshot: getModuleSystemSnapshot(),
  };
}

export function isBuiltinModuleActive(moduleId: string): boolean {
  if (!current) return true;
  const rec = current.registry.getModule(moduleId);
  if (rec && rec.status === 'disabled') return false;
  const inv = current.manager.getInventory().find((item) => item.manifest.id === moduleId);
  if (inv && inv.enabled === false) return false;
  return true;
}

export function getBuiltinModuleServices(moduleId: string): BuiltinCoreServices | undefined {
  return current?.servicesByModule.get(moduleId);
}

export function getActiveBuiltinAgentTools(options: {
  mode: 'plan' | 'act';
  authorityMode: GeneralAgentAuthorityMode;
}) {
  if (!current) return [];
  return current.toolAdapter.toOpenAiFunctionTools(current.registry, options);
}

export function getConnectedBuiltinModuleToolsInfo(): Array<{
  moduleId: string;
  toolName: string;
  description: string;
  permissionKey?: ModulePermission;
  readOnly: boolean;
  requiresConfirmation: boolean;
  inputSchema: Record<string, unknown>;
}> {
  if (!current) return [];
  return current.toolAdapter
    .getActiveTools(current.registry, { mode: 'act', authorityMode: 'god-pro' })
    .map((entry) => ({
      moduleId: entry.moduleId,
      toolName: entry.spec.name,
      description: entry.spec.description,
      permissionKey: entry.spec.permissionKey,
      readOnly: entry.definition.readOnly === true,
      requiresConfirmation: entry.definition.requiresConfirmation === true,
      inputSchema: entry.spec.inputSchema,
    }));
}

export function hasRegisteredBuiltinModuleTool(toolName: string): boolean {
  return current ? current.toolAdapter.hasTool(toolName) : false;
}

export function isReadOnlyBuiltinModuleTool(toolName: string): boolean {
  return current ? current.toolAdapter.isReadOnlyTool(toolName) : false;
}

export async function executeRegisteredBuiltinModuleTool(options: {
  toolName: string;
  rawArgs: Record<string, unknown>;
  projectId: string;
  mode: 'plan' | 'act';
  authorityMode: GeneralAgentAuthorityMode;
  signal?: AbortSignal;
  timeoutMs: number;
  operationId?: string;
  rootDir: string;
  pendingConfirmations?: CriticalActionConfirmationRequest[];
  bypassConfirmation?: boolean;
}) {
  if (!current) {
    throw new Error('Модульная система не инициализирована.');
  }
  return current.toolAdapter.executeTool({
    registry: current.registry,
    getServices: (moduleId) => current?.servicesByModule.get(moduleId),
    ...options,
  });
}

export function getModuleRegistry(): ModuleRegistry | undefined {
  return current?.registry;
}

export function getModuleManager(): ModuleManager | undefined {
  return current?.manager;
}

export function getModuleContributionAdapters(): ModuleContributionAdapters | undefined {
  return current?.contributions;
}

export function getModuleSystemSnapshot() {
  if (!current) {
    return {
      modules: [] as ModuleRuntimeSnapshotItem[],
      contributions: { ui: [], server: [], tools: [], config: [], diagnostics: [] },
      diagnostics: [],
    };
  }
  const instance = current;
  const inventoryById = new Map<string, DiscoveredModuleInventoryEntry>(
    instance.manager.getInventory().map((item) => [item.manifest.id, item]),
  );

  const modules: ModuleRuntimeSnapshotItem[] = instance.manager.getInventory().map((item) => {
    const id = item.manifest.id;
    const regRecord = instance.registry.getModule(id);
    const inv = inventoryById.get(id) ?? item;
    const runtimeErrors = instance.runtimeErrorsByModule.get(id) ?? [];
    const runtimeWarnings = instance.runtimeWarningsByModule.get(id) ?? [];
    const status = regRecord?.status ?? inv.status;

    return {
      id,
      manifest: item.manifest,
      source: item.source,
      status,
      enabled: item.enabled,
      compatibility: {
        ...item.manifest.compatibility,
        compatible: item.compatible,
        notes: item.compatibilityNotes,
      },
      dependencies: item.dependencies,
      requestedPermissions: item.requestedPermissions,
      grantedPermissions: regRecord?.grantedPermissions ?? item.grantedPermissions,
      initializedAt: instance.initializedAtByModule.get(id),
      errors: Array.from(new Set([...item.errors, ...runtimeErrors, ...(regRecord?.error ? [regRecord.error] : [])])),
      warnings: Array.from(new Set([...item.warnings, ...runtimeWarnings])),
    };
  });

  return {
    modules,
    contributions: instance.contributions.getSnapshot(),
    diagnostics: [...instance.result.diagnostics, ...instance.contributionSnapshot.diagnostics],
  };
}

export function shutdownModuleSystem(): void {
  current?.manager.shutdown();
  current = undefined;
  pendingInitPromise = undefined;
}

export * from './manifestValidator';
export * from './moduleRegistry';
export * from './moduleManager';
export * from './moduleContributionAdapters';
export * from './moduleRouteAdapter';
export * from './moduleCapabilities';
export * from './moduleToolAdapter';
