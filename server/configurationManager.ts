import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ensureOneCoreDirs, getDesignerConfigurationsDir, getStructureConfigDir } from './paths';
import { createDefaultNavigationLayout, migrateNavigationLayout, validateNavigationLayout } from '../shared/contracts/navigationLayout';
import { validateAppearanceTokens } from '../shared/contracts/appearanceTokens';
import { createDefaultDashboardLayout, validateDashboardLayout } from '../shared/contracts/dashboardLayout';
import {
  analyzeConfigurationDraft,
  createConfigurationDocument,
  validateConfigurationDocument,
  createConfigurationDraft,
  type ConfigurationDocument,
  type ConfigurationDraft,
  type ConfigurationNode,
  type ConfigurationObject,
  type ConfigurationScope,
} from './configurationEngine';

export class ConfigurationRevisionConflictError extends Error {
  constructor(message = 'Конфигурация была изменена после создания черновика') {
    super(message);
    this.name = 'ConfigurationRevisionConflictError';
  }
}

function scopeKey(scope: ConfigurationScope): string {
  if (scope.type === 'global') return 'global';
  if (scope.type === 'project') {
    if (typeof scope.projectId !== 'string' || !scope.projectId.trim()) {
      throw new Error('Для проектной конфигурации требуется projectId');
    }
    return createHash('sha256').update(scope.projectId).digest('hex');
  }
  if (
    scope.type === 'module' &&
    typeof scope.moduleId === 'string' &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(scope.moduleId) &&
    typeof scope.namespace === 'string' &&
    /^[a-z][a-z0-9._-]{1,95}$/.test(scope.namespace) &&
    Number.isSafeInteger(scope.namespaceVersion) &&
    (scope.namespaceVersion as number) >= 1
  ) {
    return createHash('sha256').update(`module:${scope.moduleId}:${scope.namespace}`).digest('hex');
  }
  throw new Error('Для модульной конфигурации требуются корректные moduleId, namespace и namespaceVersion');
}

function storagePaths(scope: ConfigurationScope): { current: string; history: string } {
  const root = scope.type === 'module'
    ? path.join(ensureOneCoreDirs().modulesDir, 'configuration')
    : getDesignerConfigurationsDir();
  const key = scopeKey(scope);
  return {
    current: path.join(root, 'current', `${key}.json`),
    history: path.join(root, 'history', key),
  };
}

function ensurePrivateDirectory(directory: string): void {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
}

function writeAtomicJson(filePath: string, value: unknown): void {
  ensurePrivateDirectory(path.dirname(filePath));
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
      flag: 'wx',
    });
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true });
  }
}

function readDocument(filePath: string, expectedScope: ConfigurationScope): ConfigurationDocument | null {
  if (!fs.existsSync(filePath)) return null;
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  const validation = validateConfigurationDocument(parsed);
  if (!validation.valid) {
    throw new Error(`Сохранённая конфигурация повреждена: ${validation.diagnostics.map((item) => item.message).join('; ')}`);
  }

  const document = parsed as ConfigurationDocument;
  if (
    document.scope.type !== expectedScope.type ||
    document.scope.projectId !== expectedScope.projectId ||
    document.scope.moduleId !== expectedScope.moduleId ||
    document.scope.namespace !== expectedScope.namespace
  ) {
    throw new Error('Область сохранённой конфигурации не совпадает с запрошенной');
  }
  if (
    expectedScope.type === 'module' &&
    document.scope.namespaceVersion !== expectedScope.namespaceVersion
  ) {
    throw new Error('Версия схемы пространства конфигурации модуля изменилась; требуется миграция данных');
  }
  if (expectedScope.type !== 'module') {
    if (document.config.navigation !== undefined) {
      document.config.navigation = migrateNavigationLayout(
        document.config.navigation,
      ) as ConfigurationDocument['config']['navigation'];
    }
    assertDesignerConfigurationValid(document.config, expectedScope);
  }
  return document;
}

function isDashboardLayoutPayload(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return 'schemaVersion' in value || 'grid' in value || 'elements' in value || 'cards' in value;
}

function assertDesignerConfigurationValid(
  config: ConfigurationDocument['config'],
  scope: ConfigurationScope,
): void {
  if (config.navigation !== undefined) {
    const validation = validateNavigationLayout(config.navigation);
    if (!validation.valid) {
      throw new Error(`Макет навигации некорректен: ${validation.diagnostics.map((item) => item.message).join('; ')}`);
    }
  }
  if (config.appearance !== undefined) {
    const validation = validateAppearanceTokens(config.appearance);
    if (!validation.valid) {
      throw new Error(`Настройки оформления некорректны: ${validation.diagnostics.join('; ')}`);
    }
  }
  if (config.layout !== undefined && (scope.type === 'global' || isDashboardLayoutPayload(config.layout))) {
    const validation = validateDashboardLayout(config.layout);
    if (!validation.valid) {
      throw new Error(`Макет дашборда некорректен: ${validation.diagnostics.join('; ')}`);
    }
  }
}

const scopeLocks = new Map<string, Promise<void>>();

async function withScopeLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = scopeLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  scopeLocks.set(key, current);
  await previous;
  try {
    return await operation();
  } finally {
    release();
    if (scopeLocks.get(key) === current) scopeLocks.delete(key);
  }
}

function saveRevision(document: ConfigurationDocument, paths: ReturnType<typeof storagePaths>): void {
  const historyPath = path.join(paths.history, `${document.revision}.json`);
  if (fs.existsSync(historyPath)) {
    const existing = readDocument(historyPath, document.scope);
    if (!existing || JSON.stringify(existing) !== JSON.stringify(document)) {
      throw new ConfigurationRevisionConflictError('Такая ревизия конфигурации уже существует');
    }
  } else {
    writeAtomicJson(historyPath, document);
  }

  writeAtomicJson(paths.current, document);
}

interface StructureSyncMeta {
  navigationHash?: string;
  dashboardHash?: string;
}

function hashText(value: string): string {
  return createHash('sha256').update(value, 'utf-8').digest('hex');
}

function readStructureSyncMeta(): StructureSyncMeta {
  const metaPath = path.join(getDesignerConfigurationsDir(), 'structure-sync-meta.json');
  if (!fs.existsSync(metaPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as StructureSyncMeta;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeStructureSyncMeta(meta: StructureSyncMeta): void {
  const metaPath = path.join(getDesignerConfigurationsDir(), 'structure-sync-meta.json');
  writeAtomicJson(metaPath, meta);
}

function writePortableJsonFile(filePath: string, value: unknown): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tempPath, serialized, { encoding: 'utf-8', mode: 0o644, flag: 'wx' });
    fs.renameSync(tempPath, filePath);
  } finally {
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
  }
  return hashText(serialized);
}

function exportPortableStructureFiles(config: ConfigurationObject): void {
  const structureDir = getStructureConfigDir();
  const currentMeta = readStructureSyncMeta();
  const nextMeta: StructureSyncMeta = { ...currentMeta };
  if (config.navigation !== undefined) {
    nextMeta.navigationHash = writePortableJsonFile(
      path.join(structureDir, 'navigation.json'),
      config.navigation,
    );
  }
  if (config.layout !== undefined) {
    nextMeta.dashboardHash = writePortableJsonFile(
      path.join(structureDir, 'dashboard.json'),
      config.layout,
    );
  }
  writeStructureSyncMeta(nextMeta);
}

interface PortableFileSnapshot {
  content: string;
  mode: number;
}

function capturePortableFile(filePath: string): PortableFileSnapshot | null {
  if (!fs.existsSync(filePath)) return null;
  return {
    content: fs.readFileSync(filePath, 'utf-8'),
    mode: fs.statSync(filePath).mode & 0o777,
  };
}

function restorePortableFile(filePath: string, snapshot: PortableFileSnapshot | null): void {
  if (!snapshot) {
    if (fs.existsSync(filePath)) fs.rmSync(filePath, { force: true });
    return;
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${randomUUID()}.rollback.tmp`;
  try {
    fs.writeFileSync(temporaryPath, snapshot.content, {
      encoding: 'utf-8',
      mode: snapshot.mode,
      flag: 'wx',
    });
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true });
  }
}

function persistConfigurationRevision(
  document: ConfigurationDocument,
  paths: ReturnType<typeof storagePaths>,
  previous: ConfigurationDocument | null,
): void {
  const historyPath = path.join(paths.history, `${document.revision}.json`);
  const historyExisted = fs.existsSync(historyPath);
  const structureDir = document.scope.type === 'global' ? getStructureConfigDir() : null;
  const portablePaths = structureDir
    ? [
        path.join(structureDir, 'navigation.json'),
        path.join(structureDir, 'dashboard.json'),
        path.join(getDesignerConfigurationsDir(), 'structure-sync-meta.json'),
      ]
    : [];
  const portableSnapshots = portablePaths.map((filePath) => ({
    filePath,
    snapshot: capturePortableFile(filePath),
  }));

  let portableExportStarted = false;
  try {
    saveRevision(document, paths);
    if (document.scope.type === 'global') {
      portableExportStarted = true;
      exportPortableStructureFiles(document.config);
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    try {
      if (previous) writeAtomicJson(paths.current, previous);
      else fs.rmSync(paths.current, { force: true });
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }

    if (!historyExisted) {
      try {
        fs.rmSync(historyPath, { force: true });
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }

    if (portableExportStarted) {
      for (const { filePath, snapshot } of portableSnapshots) {
        try {
          restorePortableFile(filePath, snapshot);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
    }

    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        'Не удалось сохранить переносимую конфигурацию; откат предыдущей ревизии завершился с ошибками',
      );
    }
    throw error;
  }
}

export function syncGlobalStructureFromPortableFiles(): ConfigurationDocument | null {
  const globalScope: ConfigurationScope = { type: 'global' };
  const paths = storagePaths(globalScope);
  let current = readDocument(paths.current, globalScope);
  const storedCurrent = current
    ? JSON.parse(fs.readFileSync(paths.current, 'utf-8')) as ConfigurationDocument
    : null;
  const currentWasMigrated = Boolean(
    current && storedCurrent && JSON.stringify(storedCurrent) !== JSON.stringify(current),
  );

  const structureDir = getStructureConfigDir();

  const navigationPath = path.join(structureDir, 'navigation.json');
  const dashboardPath = path.join(structureDir, 'dashboard.json');
  const meta = readStructureSyncMeta();
  const nextMeta: StructureSyncMeta = { ...meta };
  let metaDirty = false;
  let configDirty = currentWasMigrated;

  const nextConfig: ConfigurationObject = current ? { ...current.config } : {};

  if (fs.existsSync(navigationPath)) {
    const rawNavText = fs.readFileSync(navigationPath, 'utf-8');
    const rawNavHash = hashText(rawNavText);
    const changed = meta.navigationHash !== rawNavHash || nextConfig.navigation === undefined;
    if (changed) {
      let parsedNav: unknown;
      try {
        parsedNav = JSON.parse(rawNavText);
      } catch (err) {
        throw new Error(
          `Файл ${navigationPath} содержит некорректный JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const migratedNav = migrateNavigationLayout(parsedNav);
      const navValidation = validateNavigationLayout(migratedNav);
      if (!navValidation.valid) {
        throw new Error(
          `Файл ${navigationPath} не прошёл валидацию: ${navValidation.diagnostics.map((d) => d.message).join('; ')}`,
        );
      }
      const normalizedNav = migratedNav as ConfigurationObject['navigation'];
      if (JSON.stringify(nextConfig.navigation) !== JSON.stringify(normalizedNav)) {
        nextConfig.navigation = normalizedNav;
        configDirty = true;
      }
      if (JSON.stringify(parsedNav) !== JSON.stringify(normalizedNav)) {
        nextMeta.navigationHash = writePortableJsonFile(navigationPath, normalizedNav);
      } else {
        nextMeta.navigationHash = rawNavHash;
      }
      metaDirty = true;
    }
  } else {
    const fallbackNav = (nextConfig.navigation ?? createDefaultNavigationLayout()) as NonNullable<ConfigurationObject['navigation']>;
    nextMeta.navigationHash = writePortableJsonFile(navigationPath, fallbackNav);
    metaDirty = true;
    if (nextConfig.navigation === undefined) {
      nextConfig.navigation = fallbackNav;
      configDirty = true;
    }
  }

  if (fs.existsSync(dashboardPath)) {
    const rawDashText = fs.readFileSync(dashboardPath, 'utf-8');
    const rawDashHash = hashText(rawDashText);
    const changed = meta.dashboardHash !== rawDashHash || nextConfig.layout === undefined;
    if (changed) {
      let parsedDash: unknown;
      try {
        parsedDash = JSON.parse(rawDashText);
      } catch (err) {
        throw new Error(
          `Файл ${dashboardPath} содержит некорректный JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const dashValidation = validateDashboardLayout(parsedDash);
      if (!dashValidation.valid) {
        throw new Error(
          `Файл ${dashboardPath} не прошёл валидацию: ${dashValidation.diagnostics.join('; ')}`,
        );
      }
      const validDash = parsedDash as ConfigurationObject['layout'];
      if (JSON.stringify(nextConfig.layout) !== JSON.stringify(validDash)) {
        nextConfig.layout = validDash;
        configDirty = true;
      }
      nextMeta.dashboardHash = rawDashHash;
      metaDirty = true;
    }
  } else {
    const fallbackDash = (nextConfig.layout ?? createDefaultDashboardLayout()) as unknown as NonNullable<ConfigurationObject['layout']>;
    nextMeta.dashboardHash = writePortableJsonFile(dashboardPath, fallbackDash);
    metaDirty = true;
    if (nextConfig.layout === undefined) {
      nextConfig.layout = fallbackDash;
      configDirty = true;
    }
  }

  if (configDirty || !current) {
    const nextRevision = (current?.revision ?? 0) + 1;
    const saved = createConfigurationDocument(globalScope, nextConfig, nextRevision);
    saveRevision(saved, paths);
    current = saved;
  }

  if (metaDirty) {
    writeStructureSyncMeta(nextMeta);
  }

  return current;
}

export function readConfigurationDocument(scope: ConfigurationScope): ConfigurationDocument | null {
  if (scope.type === 'global') {
    return syncGlobalStructureFromPortableFiles();
  }
  return readDocument(storagePaths(scope).current, scope);
}

export function listConfigurationHistory(scope: ConfigurationScope): ConfigurationDocument[] {
  const paths = storagePaths(scope);
  if (!fs.existsSync(paths.history)) return [];

  return fs.readdirSync(paths.history)
    .filter((fileName) => /^\d+\.json$/.test(fileName))
    .map((fileName) => readDocument(path.join(paths.history, fileName), scope))
    .filter((document): document is ConfigurationDocument => document !== null)
    .sort((left, right) => right.revision - left.revision);
}

export async function applyConfigurationDraft(
  draft: ConfigurationDraft,
  nodes: readonly ConfigurationNode[] = [],
): Promise<ConfigurationDocument> {
  const analysis = analyzeConfigurationDraft(draft, nodes);
  if (!analysis.canApply) {
    throw new Error(`Применение заблокировано: ${analysis.diagnostics.map((item) => item.message).join('; ')}`);
  }
  if (draft.scope.type !== 'module') assertDesignerConfigurationValid(draft.config, draft.scope);

  const key = scopeKey(draft.scope);
  return withScopeLock(key, async () => {
    const paths = storagePaths(draft.scope);
    const current = readDocument(paths.current, draft.scope);
    const currentRevision = current?.revision ?? 0;
    if (currentRevision !== draft.baseRevision) {
      throw new ConfigurationRevisionConflictError();
    }

    const next = createConfigurationDocument(
      draft.scope,
      draft.config,
      currentRevision + 1,
    );
    persistConfigurationRevision(next, paths, current);
    return next;
  });
}

export async function ensureModuleConfiguration(
  scope: ConfigurationScope,
  defaults: ConfigurationObject,
): Promise<ConfigurationDocument> {
  if (scope.type !== 'module') throw new Error('Ожидалась область модульной конфигурации');
  const key = scopeKey(scope);
  return withScopeLock(key, async () => {
    const paths = storagePaths(scope);
    const current = readDocument(paths.current, scope);
    if (current) return current;
    const initial = createConfigurationDocument(scope, defaults, 1);
    saveRevision(initial, paths);
    return initial;
  });
}

export function readModuleConfiguration(scope: ConfigurationScope): ConfigurationDocument | null {
  if (scope.type !== 'module') throw new Error('Ожидалась область модульной конфигурации');
  return readConfigurationDocument(scope);
}

export async function applyModuleConfiguration(
  scope: ConfigurationScope,
  changes: ConfigurationObject,
  expectedRevision: number,
): Promise<ConfigurationDocument> {
  if (scope.type !== 'module') throw new Error('Ожидалась область модульной конфигурации');
  const current = readModuleConfiguration(scope);
  if (!current) throw new Error('Модульная конфигурация ещё не инициализирована');
  if (current.revision !== expectedRevision) throw new ConfigurationRevisionConflictError();
  return applyConfigurationDraft(createConfigurationDraft(current, changes));
}

export async function restoreConfigurationRevision(
  scope: ConfigurationScope,
  targetRevision: number,
  expectedCurrentRevision: number,
): Promise<ConfigurationDocument> {
  if (!Number.isSafeInteger(targetRevision) || targetRevision < 1) {
    throw new Error('Целевая ревизия должна быть положительным целым числом');
  }
  if (!Number.isSafeInteger(expectedCurrentRevision) || expectedCurrentRevision < 0) {
    throw new Error('Текущая ревизия должна быть неотрицательным целым числом');
  }

  const key = scopeKey(scope);
  return withScopeLock(key, async () => {
    const paths = storagePaths(scope);
    const current = readDocument(paths.current, scope);
    if ((current?.revision ?? 0) !== expectedCurrentRevision) {
      throw new ConfigurationRevisionConflictError();
    }

    const target = readDocument(path.join(paths.history, `${targetRevision}.json`), scope);
    if (!target) throw new Error(`Ревизия ${targetRevision} не найдена`);
    if (scope.type !== 'module') assertDesignerConfigurationValid(target.config, scope);

    const restored = createConfigurationDocument(
      scope,
      target.config,
      expectedCurrentRevision + 1,
    );
    persistConfigurationRevision(restored, paths, current);
    return restored;
  });
}
