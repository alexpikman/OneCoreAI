import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { contextModuleManifest } from './manifest';

export { contextModuleManifest } from './manifest';

export const contextBuiltinModule: BuiltinServerModule = {
  manifest: contextModuleManifest,
};
