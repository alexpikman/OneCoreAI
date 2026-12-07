import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { terminalModuleManifest } from './manifest';

export { terminalModuleManifest } from './manifest';

export const terminalBuiltinModule: BuiltinServerModule = {
  manifest: terminalModuleManifest,
};
