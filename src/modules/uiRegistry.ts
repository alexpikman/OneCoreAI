import type { ReactNode } from 'react';
import type { BuiltinUiPageContext, BuiltinUiPageRegistration } from '../../modules/sdk';

export type BuiltinReactPageRegistration = BuiltinUiPageRegistration<ReactNode>;

const registeredPages = new Map<string, BuiltinReactPageRegistration>();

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

export function resolveBuiltinModulePage(context: BuiltinUiPageContext): ReactNode | null {
  for (const entry of registeredPages.values()) {
    if (entry.match(context)) {
      return entry.render(context);
    }
  }
  return null;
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
