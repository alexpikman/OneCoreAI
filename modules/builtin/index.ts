import type { BuiltinServerModule } from '../../server/module-system/moduleRouteAdapter';
import { browserBuiltinModule } from './browser';
import { notesBuiltinModule } from './notes';
import { terminalBuiltinModule } from './terminal';

export const BUILTIN_SERVER_MODULES: readonly BuiltinServerModule[] = [
  notesBuiltinModule,
  browserBuiltinModule,
  terminalBuiltinModule,
];

export const BUILTIN_UI_NAV_IDS: readonly string[] = BUILTIN_SERVER_MODULES.flatMap((mod) =>
  (mod.manifest.contributions.ui ?? [])
    .map((item) => item.navId ?? `${mod.manifest.id}.${item.id}`),
);

export { browserBuiltinModule, browserModuleManifest } from './browser';
export { notesBuiltinModule, notesModuleManifest } from './notes';
export { terminalBuiltinModule, terminalModuleManifest } from './terminal';
