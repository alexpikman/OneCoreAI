import type express from 'express';
import type { BuiltinApprovalPreview, BuiltinServerModuleDefinition } from '../../modules/sdk';
import type { recordAgentEvent } from '../agentJournal';
import type {
  computeCanonicalHash,
  recordDecisionTraceEvent,
  scrubTraceString,
} from '../orchestration/decisionTrace';
import type { normalizeApprovalResource, SideEffectPermissionScope } from '../permissionManager';
import { validateModuleManifest } from './manifestValidator';

export interface ServerModuleRouteContext {
  app: express.Express;
  rootDir: string;
  requireSideEffectApproval: (
    req: express.Request,
    res: express.Response,
    scope: SideEffectPermissionScope,
    resource: string,
  ) => boolean;
  registerApprovalPreview: (
    handler: (req: express.Request) => BuiltinApprovalPreview | undefined,
  ) => void;
  normalizeApprovalResource: typeof normalizeApprovalResource;
  recordDecisionTraceEvent: typeof recordDecisionTraceEvent;
  recordAgentEvent: typeof recordAgentEvent;
  computeCanonicalHash: typeof computeCanonicalHash;
  scrubTraceString: typeof scrubTraceString;
}

export type BuiltinServerModule = BuiltinServerModuleDefinition<ServerModuleRouteContext>;

export interface MountBuiltinModuleRoutesResult {
  mountedModuleIds: string[];
  mountedServerKeys: string[];
}

export function listBuiltinServerKeys(modules: readonly BuiltinServerModule[]): string[] {
  const keys: string[] = [];
  for (const mod of modules) {
    if (mod.manifest.kind !== 'builtin') continue;
    for (const spec of mod.manifest.contributions.server ?? []) {
      keys.push(`${mod.manifest.id}.${spec.id}`);
    }
  }
  return keys;
}

export function mountBuiltinModuleRoutes(
  modules: readonly BuiltinServerModule[],
  context: ServerModuleRouteContext,
): MountBuiltinModuleRoutesResult {
  const mountedModuleIds: string[] = [];
  const mountedServerKeys: string[] = [];
  const seenModuleIds = new Set<string>();

  for (const mod of modules) {
    const checked = validateModuleManifest(mod.manifest);
    if (!checked.valid) {
      throw new Error(`Invalid built-in module "${mod.manifest.id}": ${checked.errors.join(' ')}`);
    }
    if (checked.manifest.kind !== 'builtin') {
      throw new Error(`Refusing to mount non-builtin module "${checked.manifest.id}" via built-in route adapter.`);
    }
    if (seenModuleIds.has(checked.manifest.id)) {
      throw new Error(`Duplicate built-in module "${checked.manifest.id}" passed to route adapter.`);
    }
    seenModuleIds.add(checked.manifest.id);

    mod.registerRoutes?.(context);
    mountedModuleIds.push(checked.manifest.id);

    for (const spec of checked.manifest.contributions.server ?? []) {
      mountedServerKeys.push(`${checked.manifest.id}.${spec.id}`);
    }
  }

  return { mountedModuleIds, mountedServerKeys };
}
