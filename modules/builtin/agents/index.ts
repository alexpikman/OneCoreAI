import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { agentsModuleManifest } from './manifest';

export { agentsModuleManifest } from './manifest';

export const agentsBuiltinModule: BuiltinServerModule = {
  manifest: agentsModuleManifest,
};
