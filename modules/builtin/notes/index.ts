import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { notesModuleManifest } from './manifest';
import { notesModuleTools, registerNotesRoutes } from './server';

export { notesModuleManifest } from './manifest';
export { notesModuleTools, registerNotesRoutes } from './server';

export const notesBuiltinModule: BuiltinServerModule = {
  manifest: notesModuleManifest,
  registerRoutes: registerNotesRoutes,
  tools: notesModuleTools,
};
