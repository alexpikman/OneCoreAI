import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { modelsProvidersModuleManifest } from './manifest';

export { modelsProvidersModuleManifest } from './manifest';

export const modelsProvidersBuiltinModule: BuiltinServerModule = {
  manifest: modelsProvidersModuleManifest,
};
