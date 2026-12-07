import express from 'express';
import type { BuiltinApprovalPreview, BuiltinCoreServices, BuiltinServerModuleDefinition } from '../../modules/sdk';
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
  services?: BuiltinCoreServices;
  isModuleActive?: (moduleId: string) => boolean;
  getModuleServices?: (moduleId: string) => BuiltinCoreServices | undefined;
}

export type BuiltinServerModule = BuiltinServerModuleDefinition<ServerModuleRouteContext>;

export interface MountBuiltinModuleDiagnostic {
  moduleId: string;
  code: 'SERVER_ROUTE_CONFLICT' | 'SERVER_MOUNT_FAILED';
  message: string;
}

export interface MountBuiltinModuleRoutesResult {
  mountedModuleIds: string[];
  mountedServerKeys: string[];
  failedModules: MountBuiltinModuleDiagnostic[];
}

interface MountedAppState {
  mountedModuleIds: Set<string>;
  claimedRoutes: Set<string>;
}

const mountedAppStates = new WeakMap<express.Express, MountedAppState>();

function getAppMountState(app: express.Express): MountedAppState {
  let state = mountedAppStates.get(app);
  if (!state) {
    state = {
      mountedModuleIds: new Set<string>(),
      claimedRoutes: new Set<string>(),
    };
    mountedAppStates.set(app, state);
  }
  return state;
}

function matchesModuleServerPath(reqPath: string, basePaths: readonly string[]): boolean {
  return basePaths.some((basePath) => reqPath === basePath || reqPath.startsWith(`${basePath}/`));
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
  const failedModules: MountBuiltinModuleDiagnostic[] = [];
  const seenModuleIds = new Set<string>();
  const appState = getAppMountState(context.app);
  const checkActive = context.isModuleActive ?? (() => true);

  for (const mod of modules) {
    const checked = validateModuleManifest(mod.manifest);
    if (!checked.valid) {
      failedModules.push({
        moduleId: mod.manifest.id,
        code: 'SERVER_MOUNT_FAILED',
        message: `Invalid built-in module "${mod.manifest.id}": ${checked.errors.join(' ')}`,
      });
      continue;
    }
    if (checked.manifest.kind !== 'builtin') {
      failedModules.push({
        moduleId: checked.manifest.id,
        code: 'SERVER_MOUNT_FAILED',
        message: `Refusing to mount non-builtin module "${checked.manifest.id}" via built-in route adapter.`,
      });
      continue;
    }
    if (seenModuleIds.has(checked.manifest.id)) {
      failedModules.push({
        moduleId: checked.manifest.id,
        code: 'SERVER_MOUNT_FAILED',
        message: `Duplicate built-in module "${checked.manifest.id}" passed to route adapter.`,
      });
      continue;
    }
    seenModuleIds.add(checked.manifest.id);

    const serverSpecs = checked.manifest.contributions.server ?? [];
    if (serverSpecs.length === 0 || !mod.registerRoutes) {
      mountedModuleIds.push(checked.manifest.id);
      continue;
    }

    if (appState.mountedModuleIds.has(checked.manifest.id)) {
      mountedModuleIds.push(checked.manifest.id);
      for (const spec of serverSpecs) {
        mountedServerKeys.push(`${checked.manifest.id}.${spec.id}`);
      }
      continue;
    }

    const candidateRouteKeys: string[] = [];
    let conflictKey: string | null = null;
    for (const spec of serverSpecs) {
      for (const method of spec.methods) {
        const key = `${method}:${spec.basePath}`;
        if (appState.claimedRoutes.has(key)) {
          conflictKey = key;
          break;
        }
        candidateRouteKeys.push(key);
      }
      if (conflictKey) break;
    }

    if (conflictKey) {
      failedModules.push({
        moduleId: checked.manifest.id,
        code: 'SERVER_ROUTE_CONFLICT',
        message: `Маршрут ${conflictKey} уже зарегистрирован другим встроенным модулем.`,
      });
      continue;
    }

    const moduleRouter = express.Router();
    const localPreviews: Array<(req: express.Request) => BuiltinApprovalPreview | undefined> = [];
    const basePaths = serverSpecs.map((spec) => spec.basePath);

    // Expose an express.Application-compatible facade that binds routes into this module's isolated Router.
    const scopedApp = new Proxy(context.app, {
      get(target, prop, receiver) {
        if (
          prop === 'get' ||
          prop === 'post' ||
          prop === 'put' ||
          prop === 'patch' ||
          prop === 'delete' ||
          prop === 'use' ||
          prop === 'all'
        ) {
          const routerMethod = Reflect.get(moduleRouter, prop, moduleRouter);
          if (typeof routerMethod === 'function') {
            return (...args: unknown[]) => (routerMethod as (...fnArgs: unknown[]) => unknown).apply(moduleRouter, args);
          }
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const scopedContext: ServerModuleRouteContext = {
      ...context,
      app: scopedApp,
      services: context.getModuleServices?.(checked.manifest.id) ?? context.services,
      registerApprovalPreview: (handler) => {
        localPreviews.push(handler);
        context.registerApprovalPreview((req) => {
          if (!checkActive(checked.manifest.id)) return undefined;
          return handler(req);
        });
      },
    };

    try {
      mod.registerRoutes(scopedContext);
      moduleRouter.use(
        (
          err: unknown,
          _req: express.Request,
          res: express.Response,
          _next: express.NextFunction,
        ) => {
          const message = err instanceof Error ? err.message : 'Внутренняя ошибка модуля';
          try {
            context.recordAgentEvent({
              category: 'system',
              level: 'error',
              status: 'failed',
              title: `Ошибка маршрута модуля ${checked.manifest.id}`,
              summary: message,
              source: `module:${checked.manifest.id}`,
              details: { moduleId: checked.manifest.id },
            });
          } catch {
            // Non-fatal
          }
          if (!res.headersSent) {
            res.status(500).json({ ok: false, error: message });
          }
        },
      );

      context.app.use((req, res, next) => {
        if (!matchesModuleServerPath(req.path, basePaths)) {
          next();
          return;
        }
        if (!checkActive(checked.manifest.id)) {
          res.status(503).json({
            ok: false,
            code: 'module_disabled',
            moduleId: checked.manifest.id,
            error: `Модуль «${checked.manifest.name}» отключён в настройках системы.`,
          });
          return;
        }
        moduleRouter(req, res, next);
      });

      appState.mountedModuleIds.add(checked.manifest.id);
      for (const key of candidateRouteKeys) {
        appState.claimedRoutes.add(key);
      }
      mountedModuleIds.push(checked.manifest.id);
      for (const spec of serverSpecs) {
        mountedServerKeys.push(`${checked.manifest.id}.${spec.id}`);
      }
    } catch (error) {
      localPreviews.length = 0;
      failedModules.push({
        moduleId: checked.manifest.id,
        code: 'SERVER_MOUNT_FAILED',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { mountedModuleIds, mountedServerKeys, failedModules };
}
