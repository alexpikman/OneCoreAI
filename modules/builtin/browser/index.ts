import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { browserModuleManifest } from './manifest';
import { browserModuleTools, registerBrowserRoutes } from './server';

export { browserModuleManifest } from './manifest';
export { browserModuleTools, registerBrowserRoutes } from './server';

export const browserBuiltinModule: BuiltinServerModule = {
  manifest: browserModuleManifest,
  registerRoutes: registerBrowserRoutes,
  tools: browserModuleTools,
};
