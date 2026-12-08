import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import type {
  BuiltinServerModuleDefinition,
  ModuleManifest,
  ModulePermission,
  ModuleStatus,
  RegisteredModuleRecord,
} from '../../modules/sdk';
import { MODULE_REGISTRY_WRITE_TOKEN } from './moduleRegistryInternal';
import { ModuleRegistry } from './moduleRegistry';
import {
  isModulePermissionAllowed,
  MODULE_APP_VERSION,
  MODULE_RUNTIME_API_VERSION,
  validateModuleManifest,
} from './manifestValidator';

export interface PersistedModuleStateEntry {
  enabled?: boolean;
  grantedPermissions?: string[];
}

export interface PersistedRegistryState {
  version: 1;
  modules: Record<string, PersistedModuleStateEntry>;
}

export type BuiltinModuleRegistrationInput =
  | ModuleManifest
  | BuiltinServerModuleDefinition<never>
  | { manifest: ModuleManifest };

export interface ModuleManagerOptions {
  modulesDir: string;
  runtimeApiVersion?: string;
  appVersion?: string;
  builtinModules?: readonly BuiltinModuleRegistrationInput[];
}

export interface ModuleManagerDiagnostic {
  moduleId?: string;
  status: 'discovered' | 'validated' | 'disabled' | 'failed';
  code: string;
  message: string;
}

export interface DiscoveredModuleInventoryEntry {
  manifest: ModuleManifest;
  source: 'builtin' | 'external';
  status: ModuleStatus;
  enabled: boolean;
  compatible: boolean;
  compatibilityNotes: string[];
  dependencies: Array<{ id: string; range: string; satisfied: boolean }>;
  requestedPermissions: ModulePermission[];
  grantedPermissions: ModulePermission[];
  errors: string[];
  warnings: string[];
}

export interface ModuleManagerResult {
  modules: RegisteredModuleRecord[];
  diagnostics: ModuleManagerDiagnostic[];
  inventory: DiscoveredModuleInventoryEntry[];
}

export interface ModuleUninstallOptions {
  removeConfig?: boolean;
  removeData?: boolean;
}

export interface ModuleUninstallResult {
  moduleId: string;
  source: 'builtin' | 'external';
  codeRemoved: boolean;
  disabledBuiltin: boolean;
  configRemoved: boolean;
  dataRemoved: boolean;
  removedConfigKeys: string[];
}

interface Candidate {
  manifest: ModuleManifest;
  rootDir: string;
  source: 'builtin' | 'external';
}

function object(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function validId(v: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v);
}

function inside(root: string, candidate: string): boolean {
  const r = path.relative(path.resolve(root), path.resolve(candidate));
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
}

function version(v: string): [number, number, number] | null {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(v);
  return m ? [+m[1], +m[2], +m[3]] : null;
}

function satisfies(actualText: string, range: string): boolean {
  const actual = version(actualText);
  const m = /^(\^|~)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.exec(range);
  if (!actual || !m) return false;
  const required: [number, number, number] = [+m[2], +m[3], +m[4]];
  const cmp =
    actual[0] !== required[0]
      ? Math.sign(actual[0] - required[0])
      : actual[1] !== required[1]
        ? Math.sign(actual[1] - required[1])
        : Math.sign(actual[2] - required[2]);
  if (!m[1]) return cmp === 0;
  if (cmp < 0) return false;
  if (m[1] === '~') return actual[0] === required[0] && actual[1] === required[1];
  if (required[0] > 0) return actual[0] === required[0];
  if (required[1] > 0) return actual[0] === 0 && actual[1] === required[1];
  return actual[0] === 0 && actual[1] === 0 && actual[2] === required[2];
}

export function readModuleRegistryState(file: string): PersistedRegistryState {
  if (!fs.existsSync(file)) {
    const initial: PersistedRegistryState = { version: 1, modules: {} };
    writeModuleRegistryState(file, initial);
    return initial;
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('Module registry state must be a regular file.');
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!object(parsed) || parsed.version !== 1 || !object(parsed.modules)) {
    throw new Error('Module registry state file has an invalid format.');
  }
  const modules: Record<string, PersistedModuleStateEntry> = {};
  for (const [id, value] of Object.entries(parsed.modules)) {
    if (!validId(id) || !object(value)) continue;
    modules[id] = {
      ...(typeof value.enabled === 'boolean' ? { enabled: value.enabled } : {}),
      grantedPermissions: Array.isArray(value.grantedPermissions)
        ? value.grantedPermissions.filter((p): p is string => typeof p === 'string' && isModulePermissionAllowed(p))
        : [],
    };
  }
  return { version: 1, modules };
}

export function writeModuleRegistryState(file: string, state: PersistedRegistryState): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const dirStat = fs.lstatSync(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    throw new Error('Module registry directory must be a real directory.');
  }
  if (fs.existsSync(file)) {
    const existingStat = fs.lstatSync(file);
    if (!existingStat.isFile() || existingStat.isSymbolicLink()) {
      throw new Error('Module registry state must be a regular file.');
    }
  }
  const tempPath = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // chmod may be a no-op on Windows
  }
}

function unwrapBuiltinManifest(entry: BuiltinModuleRegistrationInput): unknown {
  return object(entry) && 'manifest' in entry ? entry.manifest : entry;
}

export class ModuleManager {
  private readonly diagnostics: ModuleManagerDiagnostic[] = [];
  private inventory: DiscoveredModuleInventoryEntry[] = [];

  constructor(
    private readonly registry: ModuleRegistry,
    private readonly options: ModuleManagerOptions,
  ) {}

  initialize(): ModuleManagerResult {
    this.diagnostics.length = 0;
    this.inventory = [];
    const root = path.resolve(this.options.modulesDir);
    const external = path.join(root, 'external');
    const registryDir = path.join(root, 'registry');

    try {
      fs.mkdirSync(external, { recursive: true });
      fs.mkdirSync(registryDir, { recursive: true });
      for (const dir of [external, registryDir]) {
        const s = fs.lstatSync(dir);
        if (!s.isDirectory() || s.isSymbolicLink()) {
          throw new Error('Module storage directories must be real directories, not symbolic links.');
        }
      }

      const state = readModuleRegistryState(path.join(registryDir, 'state.json'));
      const found = new Map<string, Candidate>();

      for (const rawBuiltin of this.options.builtinModules ?? []) {
        const candidateManifest = unwrapBuiltinManifest(rawBuiltin);
        const checked = validateModuleManifest(candidateManifest, {
          runtimeApiVersion: this.options.runtimeApiVersion ?? MODULE_RUNTIME_API_VERSION,
          appVersion: this.options.appVersion ?? MODULE_APP_VERSION,
        });
        if (!checked.valid) {
          const candidateId =
            object(candidateManifest) && typeof candidateManifest.id === 'string' ? candidateManifest.id : undefined;
          this.diagnostics.push({
            ...(candidateId ? { moduleId: candidateId } : {}),
            status: 'failed',
            code: 'INVALID_MANIFEST',
            message: checked.errors.join(' '),
          });
          continue;
        }
        if (checked.manifest.kind !== 'builtin') {
          this.diagnostics.push({
            moduleId: checked.manifest.id,
            status: 'failed',
            code: 'MODULE_KIND_MISMATCH',
            message: 'Built-in module registration requires kind "builtin".',
          });
          continue;
        }
        if (found.has(checked.manifest.id)) {
          this.diagnostics.push({
            moduleId: checked.manifest.id,
            status: 'failed',
            code: 'DUPLICATE_MODULE_ID',
            message: `Duplicate built-in module "${checked.manifest.id}".`,
          });
          continue;
        }
        found.set(checked.manifest.id, {
          manifest: checked.manifest,
          rootDir: path.join('builtin', checked.manifest.id),
          source: 'builtin',
        });
        this.diagnostics.push({
          moduleId: checked.manifest.id,
          status: 'discovered',
          code: 'MODULE_DISCOVERED',
          message: 'Built-in module manifest discovered.',
        });
        this.diagnostics.push({
          moduleId: checked.manifest.id,
          status: 'validated',
          code: 'MANIFEST_VALIDATED',
          message: 'Built-in module manifest passed validation.',
        });
      }

      for (const entry of fs.readdirSync(external, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const moduleRoot = path.resolve(external, entry.name);
        if (!validId(entry.name) || entry.isSymbolicLink() || !entry.isDirectory() || !inside(external, moduleRoot)) {
          this.diagnostics.push({
            status: 'failed',
            code: 'INVALID_MODULE_DIRECTORY',
            message: `Skipped unsafe or invalid module directory "${entry.name}".`,
          });
          continue;
        }
        try {
          const rootStat = fs.lstatSync(moduleRoot);
          if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
            throw new Error('Module root must be a real directory.');
          }
          const manifestPath = path.join(moduleRoot, 'module.manifest.json');
          if (!inside(moduleRoot, manifestPath)) {
            throw new Error('Manifest path escapes module directory.');
          }
          const manifestStat = fs.lstatSync(manifestPath);
          if (!manifestStat.isFile() || manifestStat.isSymbolicLink()) {
            throw new Error('Module manifest must be a regular file.');
          }
          const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
          const checked = validateModuleManifest(parsed, {
            moduleRoot,
            runtimeApiVersion: this.options.runtimeApiVersion ?? MODULE_RUNTIME_API_VERSION,
            appVersion: this.options.appVersion ?? MODULE_APP_VERSION,
          });
          if (!checked.valid) {
            this.diagnostics.push({
              moduleId: entry.name,
              status: 'failed',
              code: 'INVALID_MANIFEST',
              message: checked.errors.join(' '),
            });
            continue;
          }
          if (checked.manifest.kind !== 'external' || checked.manifest.id !== entry.name) {
            this.diagnostics.push({
              moduleId: entry.name,
              status: 'failed',
              code: 'MODULE_ID_MISMATCH',
              message: 'External folder and manifest id must match, and kind must be external.',
            });
            continue;
          }
          if (found.has(checked.manifest.id)) {
            this.diagnostics.push({
              moduleId: entry.name,
              status: 'failed',
              code: 'DUPLICATE_MODULE_ID',
              message: `External module "${checked.manifest.id}" conflicts with an existing module.`,
            });
            continue;
          }
          found.set(checked.manifest.id, {
            manifest: checked.manifest,
            rootDir: moduleRoot,
            source: 'external',
          });
          this.diagnostics.push({
            moduleId: entry.name,
            status: 'discovered',
            code: 'MODULE_DISCOVERED',
            message: 'Module manifest discovered.',
          });
          this.diagnostics.push({
            moduleId: entry.name,
            status: 'validated',
            code: 'MANIFEST_VALIDATED',
            message: 'Module manifest passed validation.',
          });
        } catch (error) {
          this.diagnostics.push({
            moduleId: entry.name,
            status: 'failed',
            code: 'MODULE_DISCOVERY_FAILED',
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }

      for (const [id, candidate] of found) {
        const isBuiltin = candidate.manifest.kind === 'builtin';
        const depEntries = Object.entries(candidate.manifest.dependencies ?? {}).map(([depId, range]) => {
          const dep = found.get(depId);
          if (!dep || !satisfies(dep.manifest.version, range)) {
            return { id: depId, range, satisfied: false };
          }
          const depState = state.modules[depId];
          if (depState?.enabled === false) {
            return { id: depId, range, satisfied: false };
          }
          if (dep.manifest.kind === 'builtin') {
            return { id: depId, range, satisfied: true };
          }
          const grants = new Set(depState?.grantedPermissions ?? []);
          const hasAllRequired = (dep.manifest.permissions ?? []).every((p) => p.required !== true || grants.has(p.id));
          return { id: depId, range, satisfied: hasAllRequired };
        });

        const current = state.modules[id] ?? { enabled: true, grantedPermissions: [] };
        const requestedPermissions = (candidate.manifest.permissions ?? []).map((p) => p.id);
        const requested = new Set<ModulePermission>(requestedPermissions);
        const grants = isBuiltin
          ? requested
          : new Set<ModulePermission>(
              (current.grantedPermissions ?? []).filter(
                (permission): permission is ModulePermission => isModulePermissionAllowed(permission) && requested.has(permission),
              ),
            );
        const grantedPermissions = [...grants];
        const missingDep = depEntries.find((d) => !d.satisfied);
        const warnings: string[] = [];
        const errors: string[] = [];

        if (current.enabled === false) {
          this.diagnostics.push({
            moduleId: id,
            status: 'disabled',
            code: 'MODULE_DISABLED',
            message: 'Module is disabled in registry state.',
          });
          this.inventory.push({
            manifest: candidate.manifest,
            source: candidate.source,
            status: 'disabled',
            enabled: false,
            compatible: true,
            compatibilityNotes: [],
            dependencies: depEntries,
            requestedPermissions,
            grantedPermissions,
            errors,
            warnings: ['Модуль отключён в конфигурации реестра.'],
          });
          continue;
        }

        if (missingDep) {
          const msg = `Dependency "${missingDep.id}" is missing, disabled, or outside version range "${missingDep.range}".`;
          this.diagnostics.push({
            moduleId: id,
            status: 'failed',
            code: 'DEPENDENCY_NOT_SATISFIED',
            message: msg,
          });
          errors.push(msg);
          this.inventory.push({
            manifest: candidate.manifest,
            source: candidate.source,
            status: 'failed',
            enabled: true,
            compatible: true,
            compatibilityNotes: [],
            dependencies: depEntries,
            requestedPermissions,
            grantedPermissions,
            errors,
            warnings,
          });
          continue;
        }

        const required = (candidate.manifest.permissions ?? []).find((p) => p.required === true && !grants.has(p.id));
        if (required) {
          const msg = `Required permission "${required.id}" has not been granted.`;
          this.diagnostics.push({
            moduleId: id,
            status: 'disabled',
            code: 'REQUIRED_PERMISSION_NOT_GRANTED',
            message: msg,
          });
          warnings.push(msg);
          this.inventory.push({
            manifest: candidate.manifest,
            source: candidate.source,
            status: 'disabled',
            enabled: true,
            compatible: true,
            compatibilityNotes: [],
            dependencies: depEntries,
            requestedPermissions,
            grantedPermissions,
            errors,
            warnings,
          });
          continue;
        }

        const result = this.registry.registerModule(MODULE_REGISTRY_WRITE_TOKEN, {
          manifest: candidate.manifest,
          rootDir: candidate.rootDir,
          status: 'registered',
          grantedPermissions,
        });
        if (!result.ok) {
          this.diagnostics.push({
            moduleId: id,
            status: 'failed',
            code: result.code,
            message: result.message,
          });
          errors.push(result.message);
          this.inventory.push({
            manifest: candidate.manifest,
            source: candidate.source,
            status: 'failed',
            enabled: true,
            compatible: true,
            compatibilityNotes: [],
            dependencies: depEntries,
            requestedPermissions,
            grantedPermissions,
            errors,
            warnings,
          });
          continue;
        }

        this.inventory.push({
          manifest: candidate.manifest,
          source: candidate.source,
          status: 'registered',
          enabled: true,
          compatible: true,
          compatibilityNotes: [],
          dependencies: depEntries,
          requestedPermissions,
          grantedPermissions,
          errors,
          warnings,
        });
      }
    } catch (error) {
      this.diagnostics.push({
        status: 'failed',
        code: 'MODULE_SYSTEM_INITIALIZATION_FAILED',
        message: error instanceof Error ? error.message : String(error),
      });
    }

    return {
      modules: this.registry.listModules(),
      diagnostics: [...this.diagnostics],
      inventory: this.getInventory(),
    };
  }

  setModuleEnabled(moduleId: string, enabled: boolean, cleanup?: ModuleUninstallOptions): void {
    if (!validId(moduleId)) {
      throw new Error('Некорректный идентификатор модуля.');
    }
    const target = this.inventory.find((entry) => entry.manifest.id === moduleId);
    if (!target) {
      throw new Error(`Модуль "${moduleId}" не найден.`);
    }

    if (!enabled) {
      const dependents = this.inventory.filter(
        (entry) =>
          entry.manifest.id !== moduleId &&
          entry.enabled &&
          entry.status !== 'disabled' &&
          entry.dependencies.some((dep) => dep.id === moduleId),
      );
      if (dependents.length > 0) {
        throw new Error(
          `Нельзя отключить модуль "${moduleId}": от него зависят активные модули (${dependents.map((d) => d.manifest.id).join(', ')}).`,
        );
      }
    } else {
      const brokenDep = target.dependencies.find((dep) => {
        const depEntry = this.inventory.find((entry) => entry.manifest.id === dep.id);
        return !depEntry || !depEntry.enabled || depEntry.status === 'disabled';
      });
      if (brokenDep) {
        throw new Error(
          `Нельзя включить модуль "${moduleId}": зависимость "${brokenDep.id}" отсутствует или отключена.`,
        );
      }
    }

    const statePath = path.join(path.resolve(this.options.modulesDir), 'registry', 'state.json');
    const state = readModuleRegistryState(statePath);
    const existingEntry = state.modules[moduleId] ?? {};
    state.modules[moduleId] = {
      ...existingEntry,
      enabled,
      ...(existingEntry.grantedPermissions
        ? { grantedPermissions: existingEntry.grantedPermissions }
        : target.manifest.kind === 'builtin'
          ? {}
          : { grantedPermissions: [] }),
    };
    writeModuleRegistryState(statePath, state);
    target.enabled = enabled;
    if (!enabled) {
      target.status = 'disabled';
      if (cleanup?.removeConfig || cleanup?.removeData) {
        this.purgeModuleConfigurationAndData(target, cleanup);
      }
    } else if (target.status === 'disabled') {
      target.status = 'registered';
    }
  }

  uninstallModule(moduleId: string, options: ModuleUninstallOptions = {}): ModuleUninstallResult {
    if (!validId(moduleId)) {
      throw new Error('Некорректный идентификатор модуля.');
    }
    const target = this.inventory.find((entry) => entry.manifest.id === moduleId);
    if (!target) {
      throw new Error(`Модуль "${moduleId}" не найден.`);
    }

    const dependents = this.inventory.filter(
      (entry) =>
        entry.manifest.id !== moduleId &&
        entry.enabled &&
        entry.status !== 'disabled' &&
        entry.dependencies.some((dep) => dep.id === moduleId),
    );
    if (dependents.length > 0) {
      throw new Error(
        `Нельзя удалить модуль "${moduleId}": от него зависят активные модули (${dependents.map((d) => d.manifest.id).join(', ')}).`,
      );
    }

    const root = path.resolve(this.options.modulesDir);
    const statePath = path.join(root, 'registry', 'state.json');
    let codeRemoved = false;
    let disabledBuiltin = false;

    if (target.source === 'external') {
      const externalBase = path.join(root, 'external');
      const externalModuleDir = path.resolve(externalBase, moduleId);
      if (!inside(externalBase, externalModuleDir) || externalModuleDir === externalBase) {
        throw new Error('Путь внешнего модуля выходит за пределы каталога.');
      }
      if (fs.existsSync(externalModuleDir)) {
        const stat = fs.lstatSync(externalModuleDir);
        if (stat.isSymbolicLink()) {
          throw new Error('Удаление символической ссылки вместо каталога модуля запрещено.');
        }
        fs.rmSync(externalModuleDir, { recursive: true, force: true });
        codeRemoved = true;
      }
      const state = readModuleRegistryState(statePath);
      if (moduleId in state.modules) {
        delete state.modules[moduleId];
        writeModuleRegistryState(statePath, state);
      }
      this.registry.unregisterModule(MODULE_REGISTRY_WRITE_TOKEN, moduleId);
      this.inventory = this.inventory.filter((entry) => entry.manifest.id !== moduleId);
    } else {
      // Builtin code ships inside the platform core and is disabled rather than deleted from disk.
      this.setModuleEnabled(moduleId, false);
      disabledBuiltin = true;
    }

    const cleanupResult = this.purgeModuleConfigurationAndData(target, options);

    return {
      moduleId,
      source: target.source,
      codeRemoved,
      disabledBuiltin,
      configRemoved: cleanupResult.configRemoved,
      dataRemoved: cleanupResult.dataRemoved,
      removedConfigKeys: cleanupResult.removedConfigKeys,
    };
  }

  private purgeModuleConfigurationAndData(
    target: DiscoveredModuleInventoryEntry,
    options: ModuleUninstallOptions,
  ): { configRemoved: boolean; dataRemoved: boolean; removedConfigKeys: string[] } {
    const moduleId = target.manifest.id;
    const root = path.resolve(this.options.modulesDir);
    const removedConfigKeys: string[] = [];
    let configRemoved = false;
    let dataRemoved = false;

    if (options.removeConfig === true) {
      const configRoot = path.join(root, 'configuration');
      const currentDir = path.join(configRoot, 'current');
      const historyDir = path.join(configRoot, 'history');
      const keysToDelete = new Set<string>();

      for (const cfg of target.manifest.contributions.config ?? []) {
        keysToDelete.add(
          createHash('sha256').update(`module:${moduleId}:${cfg.namespace}`).digest('hex'),
        );
      }

      if (fs.existsSync(currentDir)) {
        for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
          if (!entry.isFile() || entry.isSymbolicLink() || !entry.name.endsWith('.json')) continue;
          const filePath = path.join(currentDir, entry.name);
          if (!inside(currentDir, filePath)) continue;
          try {
            const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
              scope?: { type?: string; moduleId?: string };
            };
            if (parsed?.scope?.type === 'module' && parsed.scope.moduleId === moduleId) {
              keysToDelete.add(entry.name.replace(/\.json$/, ''));
            }
          } catch {
            // Skip malformed file safely
          }
        }
      }

      for (const key of keysToDelete) {
        if (!/^[a-f0-9]{16,128}$/i.test(key)) continue;
        const currentFile = path.resolve(currentDir, `${key}.json`);
        const historySubDir = path.resolve(historyDir, key);
        if (inside(currentDir, currentFile) && fs.existsSync(currentFile)) {
          fs.rmSync(currentFile, { force: true });
          configRemoved = true;
          removedConfigKeys.push(key);
        }
        if (inside(historyDir, historySubDir) && fs.existsSync(historySubDir)) {
          fs.rmSync(historySubDir, { recursive: true, force: true });
          configRemoved = true;
        }
      }
    }

    if (options.removeData === true) {
      const dataBase = path.join(root, 'data');
      const moduleDataDir = path.resolve(dataBase, moduleId);
      if (inside(dataBase, moduleDataDir) && moduleDataDir !== dataBase && fs.existsSync(moduleDataDir)) {
        const stat = fs.lstatSync(moduleDataDir);
        if (stat.isSymbolicLink()) {
          throw new Error('Символическая ссылка в каталоге пользовательских данных модуля не может быть удалена автоматически.');
        }
        fs.rmSync(moduleDataDir, { recursive: true, force: true });
        dataRemoved = true;
      }
    }

    return { configRemoved, dataRemoved, removedConfigKeys };
  }

  updateInventoryStatus(
    moduleId: string,
    status: ModuleStatus,
    details?: { error?: string; warning?: string },
  ): void {
    const entry = this.inventory.find((item) => item.manifest.id === moduleId);
    if (!entry) return;
    entry.status = status;
    if (details?.error && !entry.errors.includes(details.error)) {
      entry.errors.push(details.error);
    }
    if (details?.warning && !entry.warnings.includes(details.warning)) {
      entry.warnings.push(details.warning);
    }
  }

  getInventory(): DiscoveredModuleInventoryEntry[] {
    return this.inventory.map((item) => ({
      ...item,
      compatibilityNotes: [...item.compatibilityNotes],
      dependencies: item.dependencies.map((d) => ({ ...d })),
      requestedPermissions: [...item.requestedPermissions],
      grantedPermissions: [...item.grantedPermissions],
      errors: [...item.errors],
      warnings: [...item.warnings],
    }));
  }

  getDiagnostics(): ModuleManagerDiagnostic[] {
    return [...this.diagnostics];
  }

  shutdown(): void {
    this.registry.clear(MODULE_REGISTRY_WRITE_TOKEN);
  }
}
