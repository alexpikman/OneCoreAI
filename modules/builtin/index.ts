import type { BuiltinServerModule } from '../../server/module-system/moduleRouteAdapter';
import { agentsBuiltinModule } from './agents';
import { browserBuiltinModule } from './browser';
import { contextBuiltinModule } from './context';
import { knowledgeBuiltinModule } from './knowledge';
import { logsBuiltinModule } from './logs';
import { modelsProvidersBuiltinModule } from './models-providers';
import { notesBuiltinModule } from './notes';
import { terminalBuiltinModule } from './terminal';

export const BUILTIN_SERVER_MODULES: readonly BuiltinServerModule[] = [
  notesBuiltinModule,
  browserBuiltinModule,
  terminalBuiltinModule,
  contextBuiltinModule,
  knowledgeBuiltinModule,
  agentsBuiltinModule,
  logsBuiltinModule,
  modelsProvidersBuiltinModule,
];

export const BUILTIN_UI_NAV_IDS: readonly string[] = BUILTIN_SERVER_MODULES.flatMap((mod) =>
  (mod.manifest.contributions.ui ?? [])
    .map((item) => item.navId ?? `${mod.manifest.id}.${item.id}`),
);

export { agentsBuiltinModule, agentsModuleManifest } from './agents';
export { browserBuiltinModule, browserModuleManifest } from './browser';
export { contextBuiltinModule, contextModuleManifest } from './context';
export { knowledgeBuiltinModule, knowledgeModuleManifest } from './knowledge';
export { logsBuiltinModule, logsModuleManifest } from './logs';
export { modelsProvidersBuiltinModule, modelsProvidersModuleManifest } from './models-providers';
export { notesBuiltinModule, notesModuleManifest } from './notes';
export { terminalBuiltinModule, terminalModuleManifest } from './terminal';
