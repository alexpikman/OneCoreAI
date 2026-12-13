import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { toolAccessModuleManifest } from './manifest';
import { registerToolAccessRoutes } from './server';

export { toolAccessModuleManifest } from './manifest';
export { registerToolAccessRoutes } from './server';

export const toolAccessBuiltinModule: BuiltinServerModule = {
  manifest: toolAccessModuleManifest,
  registerRoutes: registerToolAccessRoutes,
};
