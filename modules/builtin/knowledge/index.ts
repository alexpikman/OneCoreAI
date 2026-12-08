import type { BuiltinServerModule } from '../../../server/module-system/moduleRouteAdapter';
import { knowledgeModuleManifest } from './manifest';

export { knowledgeModuleManifest } from './manifest';

export const knowledgeBuiltinModule: BuiltinServerModule = {
  manifest: knowledgeModuleManifest,
};
