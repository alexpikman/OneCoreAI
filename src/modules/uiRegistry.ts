import type { ReactNode } from 'react';
import type { BuiltinUiPageContext, BuiltinUiPageRegistration } from '../../modules/sdk';

export type BuiltinReactPageRegistration = BuiltinUiPageRegistration<ReactNode>;

export interface BuiltinModulePageMatch {
  entry: BuiltinReactPageRegistration;
  status: 'active' | 'disabled' | 'failed';
  error?: string;
}

const registeredPages = new Map<string, BuiltinReactPageRegistration>();
let disabledModuleIds = new Set<string>();
let failedModuleErrors = new Map<string, string>();

function registrationKey(entry: Pick<BuiltinReactPageRegistration, 'moduleId' | 'contributionId'>): string {
  return `${entry.moduleId}.${entry.contributionId}`;
}

export function registerBuiltinModulePage(entry: BuiltinReactPageRegistration): void {
  registeredPages.set(registrationKey(entry), entry);
}

export function registerBuiltinModulePages(entries: readonly BuiltinReactPageRegistration[]): void {
  for (const entry of entries) {
    registerBuiltinModulePage(entry);
  }
}

export function unregisterBuiltinModulePage(moduleId: string, contributionId?: string): number {
  let removed = 0;
  for (const [key, entry] of registeredPages.entries()) {
    if (entry.moduleId === moduleId && (!contributionId || entry.contributionId === contributionId)) {
      registeredPages.delete(key);
      removed += 1;
    }
  }
  return removed;
}

export function clearBuiltinModulePages(): void {
  registeredPages.clear();
}

export function setBuiltinModuleLifecycleState(options: {
  disabledIds?: Iterable<string>;
  failedModules?: ReadonlyMap<string, string> | Record<string, string>;
}): void {
  disabledModuleIds = new Set(options.disabledIds ?? []);
  if (options.failedModules instanceof Map) {
    failedModuleErrors = new Map(options.failedModules);
  } else if (options.failedModules) {
    failedModuleErrors = new Map(Object.entries(options.failedModules));
  } else {
    failedModuleErrors = new Map();
  }
}

export function getBuiltinModuleLifecycleStatus(moduleId: string): {
  status: 'active' | 'disabled' | 'failed';
  error?: string;
} {
  if (disabledModuleIds.has(moduleId)) {
    return { status: 'disabled' };
  }
  const error = failedModuleErrors.get(moduleId);
  if (error !== undefined) {
    return { status: 'failed', error };
  }
  return { status: 'active' };
}

export function resolveBuiltinModuleMatch(context: BuiltinUiPageContext): BuiltinModulePageMatch | null {
  for (const entry of registeredPages.values()) {
    if (entry.match(context)) {
      const lifecycle = getBuiltinModuleLifecycleStatus(entry.moduleId);
      return {
        entry,
        status: lifecycle.status,
        error: lifecycle.error,
      };
    }
  }
  return null;
}

export function resolveBuiltinModulePage(context: BuiltinUiPageContext): ReactNode | null {
  const matched = resolveBuiltinModuleMatch(context);
  if (!matched) return null;
  if (matched.status !== 'active') return null;
  return matched.entry.render(context);
}

export function listRegisteredBuiltinModulePages(): Array<{
  moduleId: string;
  contributionId: string;
  navId: string;
}> {
  return Array.from(registeredPages.values()).map(({ moduleId, contributionId, navId }) => ({
    moduleId,
    contributionId,
    navId,
  }));
}

export function listRegisteredBuiltinNavIds(): string[] {
  return Array.from(new Set(Array.from(registeredPages.values()).map((entry) => entry.navId)));
}
