import { useEffect, useState } from 'react';
import { BUILTIN_MODULE_NAV_BINDINGS } from '../../shared/contracts/appNavigation';
import type { ModuleCompatibility, ModuleManifest, ModulePermission, ModuleStatus } from '../../modules/sdk';
import { apiFetch } from '../utils/apiFetch';
import { setBuiltinModuleLifecycleState } from './uiRegistry';

export interface ClientModuleRuntimeItem {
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

export interface ClientModuleContributionEntry {
  moduleId: string;
  kind: 'builtin' | 'external';
  contributionId: string;
  runtimeKey: string;
  status: string;
}

export interface ClientModuleSystemSnapshot {
  loaded: boolean;
  loading: boolean;
  error: string | null;
  modules: ClientModuleRuntimeItem[];
  contributions: {
    ui: ClientModuleContributionEntry[];
    server: ClientModuleContributionEntry[];
    tools: ClientModuleContributionEntry[];
    config: ClientModuleContributionEntry[];
    diagnostics: Array<{
      moduleId?: string;
      contributionType?: string;
      contributionId?: string;
      code: string;
      message: string;
    }>;
  };
  diagnostics: Array<{
    moduleId?: string;
    code: string;
    message: string;
    status?: string;
  }>;
  disabledBuiltinModuleIds: ReadonlySet<string>;
  disabledNavIds: ReadonlySet<string>;
}

const emptySnapshot: ClientModuleSystemSnapshot = {
  loaded: false,
  loading: false,
  error: null,
  modules: [],
  contributions: { ui: [], server: [], tools: [], config: [], diagnostics: [] },
  diagnostics: [],
  disabledBuiltinModuleIds: new Set<string>(),
  disabledNavIds: new Set<string>(),
};

let currentSnapshot: ClientModuleSystemSnapshot = emptySnapshot;
const listeners = new Set<() => void>();

function emitSnapshot(next: ClientModuleSystemSnapshot): void {
  currentSnapshot = next;

  const failedModules = new Map<string, string>();
  for (const mod of next.modules) {
    if (mod.manifest.kind === 'builtin' && mod.status === 'failed') {
      failedModules.set(mod.id, mod.errors.join(' ') || 'Ошибка инициализации модуля.');
    }
  }
  setBuiltinModuleLifecycleState({
    disabledIds: next.disabledBuiltinModuleIds,
    failedModules,
  });

  for (const listener of listeners) {
    listener();
  }
}

function buildSnapshotFromPayload(payload: {
  modules?: ClientModuleRuntimeItem[];
  contributions?: ClientModuleSystemSnapshot['contributions'];
  diagnostics?: ClientModuleSystemSnapshot['diagnostics'];
}): ClientModuleSystemSnapshot {
  const modules = Array.isArray(payload.modules) ? payload.modules : [];
  const disabledBuiltinModuleIds = new Set<string>();
  const disabledNavIds = new Set<string>();
  const navBindingByModuleId = new Map<string, string[]>();
  for (const binding of BUILTIN_MODULE_NAV_BINDINGS) {
    const existing = navBindingByModuleId.get(binding.moduleId) ?? [];
    existing.push(binding.navId);
    navBindingByModuleId.set(binding.moduleId, existing);
  }

  for (const mod of modules) {
    if (mod.manifest.kind !== 'builtin') continue;
    const isStopped = mod.status === 'disabled' || mod.status === 'failed' || !mod.enabled;
    if (!isStopped) continue;
    if (mod.status === 'disabled' || !mod.enabled) {
      disabledBuiltinModuleIds.add(mod.id);
    }
    for (const uiSpec of mod.manifest.contributions.ui ?? []) {
      disabledNavIds.add(uiSpec.navId ?? `${mod.id}.${uiSpec.id}`);
    }
    for (const boundNavId of navBindingByModuleId.get(mod.id) ?? []) {
      disabledNavIds.add(boundNavId);
    }
  }

  return {
    loaded: true,
    loading: false,
    error: null,
    modules,
    contributions: payload.contributions ?? { ui: [], server: [], tools: [], config: [], diagnostics: [] },
    diagnostics: Array.isArray(payload.diagnostics) ? payload.diagnostics : [],
    disabledBuiltinModuleIds,
    disabledNavIds,
  };
}

export async function refreshModuleSystemStatus(): Promise<ClientModuleSystemSnapshot> {
  emitSnapshot({ ...currentSnapshot, loading: true, error: null });
  try {
    const res = await apiFetch('/api/modules');
    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      modules?: ClientModuleRuntimeItem[];
      contributions?: ClientModuleSystemSnapshot['contributions'];
      diagnostics?: ClientModuleSystemSnapshot['diagnostics'];
    };
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const next = buildSnapshotFromPayload(data);
    emitSnapshot(next);
    return next;
  } catch (err) {
    const next: ClientModuleSystemSnapshot = {
      ...currentSnapshot,
      loading: false,
      error: err instanceof Error ? err.message : 'Не удалось загрузить статус модулей',
    };
    emitSnapshot(next);
    return next;
  }
}

export async function toggleBuiltinModuleEnabled(
  moduleId: string,
  enabled: boolean,
): Promise<ClientModuleSystemSnapshot> {
  const action = enabled ? 'enable' : 'disable';
  const res = await apiFetch(`/api/modules/${encodeURIComponent(moduleId)}/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    modules?: ClientModuleRuntimeItem[];
    contributions?: ClientModuleSystemSnapshot['contributions'];
    diagnostics?: ClientModuleSystemSnapshot['diagnostics'];
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const next = buildSnapshotFromPayload(data);
  emitSnapshot(next);
  return next;
}

export async function uninstallModuleEntry(
  moduleId: string,
  options: { removeConfig?: boolean; removeData?: boolean } = {},
): Promise<{
  snapshot: ClientModuleSystemSnapshot;
  uninstallResult: {
    moduleId: string;
    source: 'builtin' | 'external';
    codeRemoved: boolean;
    disabledBuiltin: boolean;
    configRemoved: boolean;
    dataRemoved: boolean;
  };
}> {
  const res = await apiFetch(`/api/modules/${encodeURIComponent(moduleId)}/uninstall`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      removeConfig: options.removeConfig === true,
      removeData: options.removeData === true,
    }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    uninstallResult?: {
      moduleId: string;
      source: 'builtin' | 'external';
      codeRemoved: boolean;
      disabledBuiltin: boolean;
      configRemoved: boolean;
      dataRemoved: boolean;
    };
    modules?: ClientModuleRuntimeItem[];
    contributions?: ClientModuleSystemSnapshot['contributions'];
    diagnostics?: ClientModuleSystemSnapshot['diagnostics'];
  };
  if (!res.ok || !data.ok || !data.uninstallResult) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  const next = buildSnapshotFromPayload(data);
  emitSnapshot(next);
  return { snapshot: next, uninstallResult: data.uninstallResult };
}

export function getModuleSystemClientSnapshot(): ClientModuleSystemSnapshot {
  return currentSnapshot;
}

export function useModuleSystemStatus(): ClientModuleSystemSnapshot {
  const [snapshot, setSnapshot] = useState<ClientModuleSystemSnapshot>(currentSnapshot);
  useEffect(() => {
    const update = () => setSnapshot(currentSnapshot);
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);
  return snapshot;
}
