import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { browserModuleManifest } from './manifest';
import { registerBrowserRoutes } from './server';

export { browserModuleManifest } from './manifest';
export { registerBrowserRoutes } from './server';

export const browserBuiltinModule: BuiltinServerModule = {
  manifest: browserModuleManifest,
  registerRoutes: registerBrowserRoutes,
};
