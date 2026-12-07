import type {
  AgentToolContributionEntry,
  ConfigContributionEntry,
  ModuleManifest,
  ModuleStatus,
  RegisteredModuleRecord,
  ServerContributionEntry,
  UiContributionEntry,
} from '../../modules/sdk';
import { MODULE_REGISTRY_WRITE_TOKEN } from './moduleRegistryInternal';

export type RegisterModuleResult =
  | { ok: true }
  | { ok: false; code: 'DUPLICATE_MODULE_ID' | 'INVALID_STATE'; message: string };

export class ModuleRegistry {
  private readonly modules = new Map<string, RegisteredModuleRecord>();

  registerModule(token: symbol, record: RegisteredModuleRecord): RegisterModuleResult {
    if (token !== MODULE_REGISTRY_WRITE_TOKEN) {
      return { ok: false, code: 'INVALID_STATE', message: 'Direct registration outside ModuleManager is forbidden.' };
    }
    const id = record.manifest.id;
    if (this.modules.has(id)) {
      return { ok: false, code: 'DUPLICATE_MODULE_ID', message: `Module "${id}" is already registered.` };
    }
    if (record.status !== 'registered') {
      return {
        ok: false,
        code: 'INVALID_STATE',
        message: `Stage 1 requires status "registered", got "${record.status}".`,
      };
    }
    this.modules.set(id, { ...record });
    return { ok: true };
  }

  updateModuleStatus(
    token: symbol,
    id: string,
    status: ModuleStatus,
    details?: { error?: string; initializedAt?: string },
  ): boolean {
    if (token !== MODULE_REGISTRY_WRITE_TOKEN) return false;
    const existing = this.modules.get(id);
    if (!existing) return false;
    this.modules.set(id, {
      ...existing,
      status,
      ...(details?.initializedAt !== undefined ? { initializedAt: details.initializedAt } : {}),
      ...(details?.error !== undefined ? { error: details.error } : { error: undefined }),
    });
    return true;
  }

  unregisterModule(token: symbol, id: string): boolean {
    return token === MODULE_REGISTRY_WRITE_TOKEN ? this.modules.delete(id) : false;
  }

  clear(token: symbol): void {
    if (token === MODULE_REGISTRY_WRITE_TOKEN) {
      this.modules.clear();
    }
  }

  getModule(id: string): RegisteredModuleRecord | undefined {
    return this.modules.get(id);
  }

  listModules(): RegisteredModuleRecord[] {
    return Array.from(this.modules.values());
  }

  isModuleActive(id: string): boolean {
    const record = this.modules.get(id);
    return Boolean(record && (record.status === 'active' || record.status === 'registered'));
  }

  getUiContributions(): UiContributionEntry[] {
    return this.collect((m) => m.contributions.ui);
  }

  getServerContributions(): ServerContributionEntry[] {
    return this.collect((m) => m.contributions.server);
  }

  getAgentToolContributions(): AgentToolContributionEntry[] {
    return this.collect((m) => m.contributions.tools);
  }

  getConfigContributions(): ConfigContributionEntry[] {
    return this.collect((m) => m.contributions.config);
  }

  private collect<T>(selector: (m: ModuleManifest) => T[] | undefined): Array<{ moduleId: string; kind: 'builtin' | 'external'; spec: T }> {
    const result: Array<{ moduleId: string; kind: 'builtin' | 'external'; spec: T }> = [];
    for (const record of this.modules.values()) {
      if (record.status !== 'registered' && record.status !== 'active') continue;
      for (const spec of selector(record.manifest) ?? []) {
        result.push({ moduleId: record.manifest.id, kind: record.manifest.kind, spec });
      }
    }
    return result;
  }
}
