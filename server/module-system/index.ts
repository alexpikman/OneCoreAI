import { ModuleManager, type ModuleManagerOptions, type ModuleManagerResult } from './moduleManager';
import { ModuleRegistry } from './moduleRegistry';
import {
  ModuleContributionAdapters,
  type ModuleContributionAdaptersOptions,
  type ModuleContributionAdapterSnapshot,
} from './moduleContributionAdapters';

export interface InitModuleSystemOptions extends ModuleManagerOptions, ModuleContributionAdaptersOptions {}

export interface ModuleSystemInstance {
  registry: ModuleRegistry;
  manager: ModuleManager;
  result: ModuleManagerResult;
  contributions: ModuleContributionAdapters;
  contributionSnapshot: ModuleContributionAdapterSnapshot;
}

let current: ModuleSystemInstance | undefined;

export async function initModuleSystem(options: InitModuleSystemOptions): Promise<ModuleSystemInstance> {
  const registry = new ModuleRegistry();
  const manager = new ModuleManager(registry, options);
  const result = manager.initialize();
  const contributions = new ModuleContributionAdapters(registry, options);
  const contributionSnapshot = await contributions.initialize();
  current = { registry, manager, result, contributions, contributionSnapshot };
  return current;
}

export function getModuleRegistry(): ModuleRegistry | undefined { return current?.registry; }
export function getModuleManager(): ModuleManager | undefined { return current?.manager; }
export function getModuleContributionAdapters(): ModuleContributionAdapters | undefined { return current?.contributions; }

export function getModuleSystemSnapshot() {
  if (!current) {
    return {
      modules: [],
      contributions: { ui: [], server: [], tools: [], config: [], diagnostics: [] },
      diagnostics: [],
    };
  }
  return {
    modules: current.result.modules.map((record) => ({
      manifest: record.manifest,
      status: record.status,
      grantedPermissions: record.grantedPermissions ?? [],
    })),
    contributions: current.contributions.getSnapshot(),
    diagnostics: [...current.result.diagnostics, ...current.contributionSnapshot.diagnostics],
  };
}

export function shutdownModuleSystem(): void {
  current?.manager.shutdown();
  current = undefined;
}

export * from './manifestValidator';
export * from './moduleRegistry';
export * from './moduleManager';
export * from './moduleContributionAdapters';
export * from './moduleRouteAdapter';
