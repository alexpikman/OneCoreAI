import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { logsModuleManifest } from './manifest';

export { logsModuleManifest } from './manifest';

export const logsBuiltinModule: BuiltinServerModule = {
  manifest: logsModuleManifest,
};
