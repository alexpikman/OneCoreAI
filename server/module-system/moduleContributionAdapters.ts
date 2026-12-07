import type {
  ConfigContributionSpec,
  ModuleContributionAdapterEntry,
  ModuleContributionAdapterStatus,
  ModuleContributionDiagnostic,
  ModulePermission,
  RegisteredModuleRecord,
} from '../../modules/sdk';
import type { ConfigurationDocument, ConfigurationObject, ConfigurationScope } from '../configurationEngine';
import { applyModuleConfiguration, ensureModuleConfiguration, readModuleConfiguration } from '../configurationManager';
import { BUILTIN_NAVIGATION_REGISTRY } from '../../shared/contracts/componentRegistry';
import { ModuleRegistry } from './moduleRegistry';

type UiSpec = NonNullable<RegisteredModuleRecord['manifest']['contributions']['ui']>[number];
type ServerSpec = NonNullable<RegisteredModuleRecord['manifest']['contributions']['server']>[number];
type ToolSpec = NonNullable<RegisteredModuleRecord['manifest']['contributions']['tools']>[number];

export interface ModuleContributionAdapterSnapshot {
  ui: ModuleContributionAdapterEntry<UiSpec>[];
  server: ModuleContributionAdapterEntry<ServerSpec>[];
  tools: ModuleContributionAdapterEntry<ToolSpec>[];
  config: ModuleContributionAdapterEntry<ConfigContributionSpec>[];
  diagnostics: ModuleContributionDiagnostic[];
}

export interface ModuleContributionAdaptersOptions {
  connectedUiNavIds?: Iterable<string>;
  connectedServerKeys?: Iterable<string>;
  connectedToolNames?: Iterable<string>;
  failedModuleIds?: Iterable<string>;
}

function moduleConfigScope(moduleId: string, namespace: string, namespaceVersion: number): ConfigurationScope {
  return { type: 'module', moduleId, namespace, namespaceVersion };
}

function validateConfigChangesAgainstSpec(spec: ConfigContributionSpec, changes: ConfigurationObject): void {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    throw new Error('Изменения конфигурации модуля должны быть JSON-объектом.');
  }
  const defaults = spec.defaults;
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults)) return;
  for (const [key, value] of Object.entries(changes)) {
    if (!(key in defaults)) {
      throw new Error(`Поле конфигурации "${key}" не объявлено в схеме пространства "${spec.namespace}".`);
    }
    const defaultVal = defaults[key];
    if (defaultVal !== null && defaultVal !== undefined && value !== null && value !== undefined) {
      const expectedType = Array.isArray(defaultVal) ? 'array' : typeof defaultVal;
      const actualType = Array.isArray(value) ? 'array' : typeof value;
      if (expectedType !== actualType) {
        throw new Error(
          `Поле конфигурации "${key}" ожидает тип ${expectedType}, получено ${actualType}.`,
        );
      }
    }
  }
}

export class ModuleContributionAdapters {
  private snapshot: ModuleContributionAdapterSnapshot = {
    ui: [],
    server: [],
    tools: [],
    config: [],
    diagnostics: [],
  };

  constructor(
    private readonly registry: ModuleRegistry,
    private readonly options: ModuleContributionAdaptersOptions = {},
  ) {}

  async initialize(overrideOptions?: Partial<ModuleContributionAdaptersOptions>): Promise<ModuleContributionAdapterSnapshot> {
    const mergedOptions: ModuleContributionAdaptersOptions = {
      ...this.options,
      ...overrideOptions,
    };
    const ui: ModuleContributionAdapterSnapshot['ui'] = [];
    const server: ModuleContributionAdapterSnapshot['server'] = [];
    const tools: ModuleContributionAdapterSnapshot['tools'] = [];
    const config: ModuleContributionAdapterSnapshot['config'] = [];
    const diagnostics: ModuleContributionDiagnostic[] = [];
    const builtinNavigationIds = new Set(BUILTIN_NAVIGATION_REGISTRY.map((item) => item.id));
    const claimedNavigationIds = new Set<string>();
    const claimedToolNames = new Set<string>();
    const uiRoutes = new Set<string>();
    const serverRoutes = new Set<string>();
    const connectedUiNavIds = new Set(mergedOptions.connectedUiNavIds ?? []);
    const connectedServerKeys = new Set(mergedOptions.connectedServerKeys ?? []);
    const connectedToolNames = new Set(mergedOptions.connectedToolNames ?? []);
    const failedModuleIds = new Set(mergedOptions.failedModuleIds ?? []);

    const addDiagnostic = (
      record: RegisteredModuleRecord,
      contributionType: ModuleContributionDiagnostic['contributionType'],
      contributionId: string,
      code: string,
      message: string,
    ) => diagnostics.push({ moduleId: record.manifest.id, contributionType, contributionId, code, message });

    for (const record of this.registry.listModules()) {
      const moduleId = record.manifest.id;
      const isBuiltin = record.manifest.kind === 'builtin';
      const moduleFailed = record.status === 'failed' || failedModuleIds.has(moduleId);
      const grants = new Set<ModulePermission>(record.grantedPermissions ?? []);

      for (const spec of record.manifest.contributions.ui ?? []) {
        const contributionId = spec.id;
        const runtimeKey = `${moduleId}.${spec.id}`;
        if (moduleFailed) {
          ui.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          continue;
        }
        if (!grants.has('ui.navigation')) {
          ui.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'blocked' });
          addDiagnostic(record, 'ui', contributionId, 'PERMISSION_NOT_GRANTED', 'Требуется разрешение ui.navigation.');
          continue;
        }
        const navId = spec.navId ?? runtimeKey;
        const collidesWithCoreNav = builtinNavigationIds.has(navId) && !(isBuiltin && navId === moduleId);
        if (claimedNavigationIds.has(navId) || collidesWithCoreNav) {
          ui.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          addDiagnostic(record, 'ui', contributionId, 'NAVIGATION_ID_CONFLICT', `Идентификатор навигации "${navId}" уже занят.`);
          continue;
        }
        if (spec.route && uiRoutes.has(spec.route)) {
          ui.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          addDiagnostic(record, 'ui', contributionId, 'UI_ROUTE_CONFLICT', `UI-маршрут "${spec.route}" уже занят.`);
          continue;
        }
        claimedNavigationIds.add(navId);
        if (spec.route) uiRoutes.add(spec.route);
        const uiStatus: ModuleContributionAdapterStatus =
          isBuiltin && connectedUiNavIds.has(navId) ? 'connected' : 'pending-renderer';
        ui.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: uiStatus });
      }

      for (const spec of record.manifest.contributions.server ?? []) {
        const contributionId = spec.id;
        const runtimeKey = `${moduleId}.${spec.id}`;
        if (moduleFailed) {
          server.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          continue;
        }
        if (!grants.has('server.routes')) {
          server.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'blocked' });
          addDiagnostic(record, 'server', contributionId, 'PERMISSION_NOT_GRANTED', 'Требуется разрешение server.routes.');
          continue;
        }
        const conflicts = spec.methods.filter((method) => serverRoutes.has(`${method}:${spec.basePath}`));
        if (conflicts.length > 0) {
          server.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          addDiagnostic(
            record,
            'server',
            contributionId,
            'SERVER_ROUTE_CONFLICT',
            `Маршрут ${spec.basePath} конфликтует по методам: ${conflicts.join(', ')}.`,
          );
          continue;
        }
        for (const method of spec.methods) serverRoutes.add(`${method}:${spec.basePath}`);
        const serverStatus: ModuleContributionAdapterStatus =
          isBuiltin && (connectedServerKeys.has(runtimeKey) || connectedServerKeys.has(spec.basePath))
            ? 'connected'
            : 'pending-handler';
        server.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: serverStatus });
      }

      for (const spec of record.manifest.contributions.tools ?? []) {
        const contributionId = spec.name;
        const runtimeKey = `${moduleId}.${spec.name}`;
        if (moduleFailed) {
          tools.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          continue;
        }
        const hasToolPermissions = grants.has('agent.tools') && (!spec.permissionKey || grants.has(spec.permissionKey));
        if (!hasToolPermissions) {
          const missingPermission = !grants.has('agent.tools') ? 'agent.tools' : spec.permissionKey;
          tools.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'blocked' });
          addDiagnostic(record, 'tools', contributionId, 'PERMISSION_NOT_GRANTED', `Требуется разрешение ${missingPermission}.`);
          continue;
        }
        if (claimedToolNames.has(spec.name)) {
          tools.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          addDiagnostic(record, 'tools', contributionId, 'TOOL_NAME_CONFLICT', `Инструмент "${spec.name}" уже зарегистрирован другим модулем.`);
          continue;
        }
        claimedToolNames.add(spec.name);
        const status: ModuleContributionAdapterStatus =
          isBuiltin && connectedToolNames.has(spec.name) ? 'connected' : 'pending-executor';
        tools.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status });
        if (isBuiltin && status === 'pending-executor') {
          addDiagnostic(
            record,
            'tools',
            contributionId,
            'TOOL_EXECUTOR_NOT_CONNECTED',
            `Инструмент "${spec.name}" встроенного модуля "${moduleId}" не подключён к исполнителю (pending-executor).`,
          );
        }
      }

      for (const spec of record.manifest.contributions.config ?? []) {
        const contributionId = spec.namespace;
        const runtimeKey = `${moduleId}:${spec.namespace}`;
        if (moduleFailed) {
          config.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          continue;
        }
        if (!grants.has('configuration.read')) {
          config.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'blocked' });
          addDiagnostic(
            record,
            'config',
            contributionId,
            'PERMISSION_NOT_GRANTED',
            'Для доступа к пространству конфигурации требуется configuration.read.',
          );
          continue;
        }
        try {
          await ensureModuleConfiguration(
            moduleConfigScope(moduleId, spec.namespace, spec.schemaVersion),
            (spec.defaults ?? {}) as ConfigurationObject,
          );
          config.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'connected' });
        } catch (error) {
          config.push({ moduleId, kind: record.manifest.kind, spec, contributionId, runtimeKey, status: 'failed' });
          addDiagnostic(
            record,
            'config',
            contributionId,
            'CONFIGURATION_INITIALIZATION_FAILED',
            error instanceof Error ? error.message : String(error),
          );
        }
      }
    }

    this.snapshot = { ui, server, tools, config, diagnostics };
    return this.getSnapshot();
  }

  getSnapshot(): ModuleContributionAdapterSnapshot {
    return {
      ui: [...this.snapshot.ui],
      server: [...this.snapshot.server],
      tools: [...this.snapshot.tools],
      config: [...this.snapshot.config],
      diagnostics: [...this.snapshot.diagnostics],
    };
  }

  readConfiguration(moduleId: string, namespace: string): ConfigurationDocument | null {
    const record = this.registry.getModule(moduleId);
    if (!record || (record.status !== 'active' && record.status !== 'registered')) {
      throw new Error(`Модуль "${moduleId}" не активен или отключён`);
    }
    if (!(record.grantedPermissions ?? []).includes('configuration.read')) {
      throw new Error('Модулю не выдано разрешение configuration.read');
    }
    const spec = this.assertConfigNamespace(record, namespace);
    this.assertConfigConnected(moduleId, namespace);
    return readModuleConfiguration(moduleConfigScope(moduleId, namespace, spec.schemaVersion));
  }

  async writeConfiguration(
    moduleId: string,
    namespace: string,
    changes: ConfigurationObject,
    expectedRevision: number,
  ): Promise<ConfigurationDocument> {
    const record = this.registry.getModule(moduleId);
    if (!record || (record.status !== 'active' && record.status !== 'registered')) {
      throw new Error(`Модуль "${moduleId}" не активен или отключён`);
    }
    if (!(record.grantedPermissions ?? []).includes('configuration.write')) {
      throw new Error('Модулю не выдано разрешение configuration.write');
    }
    if (!(record.grantedPermissions ?? []).includes('configuration.read')) {
      throw new Error('Для изменения конфигурации требуется разрешение configuration.read');
    }
    const spec = this.assertConfigNamespace(record, namespace);
    this.assertConfigConnected(moduleId, namespace);
    validateConfigChangesAgainstSpec(spec, changes);
    return applyModuleConfiguration(moduleConfigScope(moduleId, namespace, spec.schemaVersion), changes, expectedRevision);
  }

  private assertConfigNamespace(record: RegisteredModuleRecord, namespace: string): ConfigContributionSpec {
    const spec = record.manifest.contributions.config?.find((item) => item.namespace === namespace);
    if (!spec) {
      throw new Error(`Пространство конфигурации "${namespace}" не объявлено модулем "${record.manifest.id}"`);
    }
    return spec;
  }

  private assertConfigConnected(moduleId: string, namespace: string): void {
    const entry = this.snapshot.config.find((item) => item.moduleId === moduleId && item.spec.namespace === namespace);
    if (entry?.status !== 'connected') throw new Error('Пространство конфигурации модуля не подключено');
  }
}
