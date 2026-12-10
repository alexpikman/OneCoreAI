import fs from 'fs';
import os from 'os';
import path from 'path';

export type StorageDirectoryKey =
  | 'settingsDir'
  | 'savesDir'
  | 'modelsDir'
  | 'voiceDir'
  | 'voiceModelsDir'
  | 'projectsDir'
  | 'reposDir'
  | 'workspacesDir'
  | 'logsDir'
  | 'databaseDir'
  | 'operationsDir'
  | 'runtimesDir'
  | 'voiceRuntimeDir'
  | 'llamaCppRuntimeDir'
  | 'installersDir'
  | 'binDir'
  | 'cacheDir'
  | 'tempDir'
  | 'chatsDir'
  | 'modulesDir';

interface StorageConfig {
  version: 1;
  projectRoot?: string;
  dataRoot?: string;
  overrides: Partial<Record<StorageDirectoryKey, string>>;
}

const STORAGE_DIRECTORY_KEYS: StorageDirectoryKey[] = [
  'settingsDir',
  'savesDir',
  'modelsDir',
  'voiceDir',
  'voiceModelsDir',
  'projectsDir',
  'reposDir',
  'workspacesDir',
  'logsDir',
  'databaseDir',
  'operationsDir',
  'runtimesDir',
  'voiceRuntimeDir',
  'llamaCppRuntimeDir',
  'installersDir',
  'binDir',
  'cacheDir',
  'tempDir',
  'chatsDir',
  'modulesDir',
];

let runtimeStorageConfig: StorageConfig | null = null;

function getApplicationRoot(): string {
  return path.resolve(process.env.ONECORE_APP_ROOT?.trim() || process.cwd());
}

function getDefaultDataRoot(): string {
  const configured = process.env.ONECORE_DATA_DIR?.trim() || process.env.ONECORE_HOME?.trim();
  let root: string;
  if (configured) {
    root = expandUserPath(configured);
  } else {
    const applicationRoot = getApplicationRoot();
    const parent = path.dirname(applicationRoot);
    const projectName = path.basename(applicationRoot);
    if (parent === os.homedir() && projectName.toLowerCase() === 'onecoreai') {
      root = path.join(os.homedir(), 'OneCore_AI', 'DATA');
    } else if (projectName.toLowerCase() === 'onecoreai') {
      root = path.join(parent, 'DATA');
    } else {
      root = path.join(parent, `${projectName}-DATA`);
    }
  }

  try {
    fs.mkdirSync(root, { recursive: true });
    const probe = path.join(root, `.onecoreai-write-probe-${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return root;
  } catch {
    const fallback = path.join(os.tmpdir(), 'onecoreai-data');
    try {
      fs.mkdirSync(fallback, { recursive: true });
      return fallback;
    } catch {
      return root;
    }
  }
}

export function getStorageConfigPath(): string {
  const configured = process.env.ONECORE_STORAGE_CONFIG?.trim();
  return configured
    ? expandUserPath(configured)
    : path.join(getApplicationRoot(), '.onecoreai-storage.json');
}

function readStorageConfig(): StorageConfig {
  const configPath = getStorageConfigPath();
  if (!fs.existsSync(configPath)) {
    return { version: 1, overrides: {} };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  } catch (error) {
    throw new Error(`Не удалось прочитать конфигурацию путей OneCoreAI (${configPath}): ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!parsed || typeof parsed !== 'object' || (parsed as StorageConfig).version !== 1) {
    throw new Error(`Конфигурация путей OneCoreAI имеет неверный формат: ${configPath}`);
  }

  const raw = parsed as Partial<StorageConfig>;
  if (typeof raw.projectRoot === 'string' && raw.projectRoot.trim()) {
    const savedRoot = path.resolve(raw.projectRoot);
    const currentRoot = getApplicationRoot();
    const rootsMatch = process.platform === 'win32'
      ? savedRoot.toLowerCase() === currentRoot.toLowerCase()
      : savedRoot === currentRoot;
    if (!rootsMatch) return { version: 1, overrides: {} };
  }

  const overrides: Partial<Record<StorageDirectoryKey, string>> = {};
  if (raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)) {
    for (const key of STORAGE_DIRECTORY_KEYS) {
      const value = raw.overrides[key];
      if (typeof value === 'string' && value.trim()) overrides[key] = expandUserPath(value);
    }
  }

  return {
    version: 1,
    ...(typeof raw.dataRoot === 'string' && raw.dataRoot.trim()
      ? { dataRoot: expandUserPath(raw.dataRoot) }
      : {}),
    overrides,
  };
}

function getRuntimeStorageConfig(): StorageConfig {
  if (!runtimeStorageConfig) runtimeStorageConfig = readStorageConfig();
  return runtimeStorageConfig;
}

function resolveStorageDirectories(config: StorageConfig): {
  home: string;
  settingsDir: string;
  savesDir: string;
  modelsDir: string;
  voiceDir: string;
  voiceModelsDir: string;
  projectsDir: string;
  reposDir: string;
  workspacesDir: string;
  logsDir: string;
  operationsDir: string;
  databaseDir: string;
  runtimesDir: string;
  voiceRuntimeDir: string;
  llamaCppRuntimeDir: string;
  installersDir: string;
  binDir: string;
  cacheDir: string;
  tempDir: string;
  chatsDir: string;
  modulesDir: string;
} {
  const home = expandUserPath(config.dataRoot || getDefaultDataRoot());
  const overrides = config.overrides;
  const resolve = (key: StorageDirectoryKey, parent: string, segment: string): string =>
    overrides[key] ? expandUserPath(overrides[key]!) : path.join(parent, segment);

  const settingsDir = resolve('settingsDir', home, 'SETTINGS');
  const savesDir = resolve('savesDir', home, 'SAVES');
  const modelsDir = resolve('modelsDir', home, 'MODELS');
  const voiceDir = resolve('voiceDir', home, 'VOICE');
  const voiceModelsDir = resolve('voiceModelsDir', voiceDir, 'models');
  const projectsDir = resolve('projectsDir', home, 'PROJECTS');
  const reposDir = resolve('reposDir', projectsDir, 'repos');
  const workspacesDir = resolve('workspacesDir', projectsDir, 'workspaces');
  const logsDir = resolve('logsDir', home, 'LOGS');
  const databaseDir = resolve('databaseDir', home, 'DATABASE');
  const operationsDir = resolve('operationsDir', databaseDir, 'operations');
  const runtimesDir = resolve('runtimesDir', home, 'RUNTIMES');
  const voiceRuntimeDir = resolve('voiceRuntimeDir', runtimesDir, 'voice');
  const llamaCppRuntimeDir = resolve('llamaCppRuntimeDir', runtimesDir, 'llama.cpp');
  const installersDir = resolve('installersDir', home, 'INSTALLERS');
  const binDir = resolve('binDir', home, 'BIN');
  const cacheDir = resolve('cacheDir', home, 'CACHE');
  const tempDir = resolve('tempDir', home, 'TEMP');
  const chatsDir = resolve('chatsDir', home, 'CHATS');
  const modulesDir = resolve('modulesDir', home, 'MODULES');

  return {
    home,
    settingsDir,
    savesDir,
    modelsDir,
    voiceDir,
    voiceModelsDir,
    projectsDir,
    reposDir,
    workspacesDir,
    logsDir,
    operationsDir,
    databaseDir,
    runtimesDir,
    voiceRuntimeDir,
    llamaCppRuntimeDir,
    installersDir,
    binDir,
    cacheDir,
    tempDir,
    chatsDir,
    modulesDir,
  };
}

export function getStorageConfiguration(): {
  dataRoot: string;
  paths: Record<StorageDirectoryKey, string>;
  overrides: Partial<Record<StorageDirectoryKey, string>>;
} {
  const config = readStorageConfig();
  const directories = resolveStorageDirectories(config);
  const paths = Object.fromEntries(
    STORAGE_DIRECTORY_KEYS.map((key) => [key, directories[key]]),
  ) as Record<StorageDirectoryKey, string>;
  return { dataRoot: directories.home, paths, overrides: { ...config.overrides } };
}

export function saveStorageConfiguration(input: {
  dataRoot?: unknown;
  overrides?: unknown;
}): ReturnType<typeof getStorageConfiguration> {
  const current = readStorageConfig();
  const dataRoot = typeof input.dataRoot === 'string' && input.dataRoot.trim()
    ? expandUserPath(input.dataRoot)
    : current.dataRoot || getDefaultDataRoot();
  const nextOverrides: Partial<Record<StorageDirectoryKey, string>> = { ...current.overrides };

  if (input.overrides !== undefined) {
    if (!input.overrides || typeof input.overrides !== 'object' || Array.isArray(input.overrides)) {
      throw new Error('Некорректный список пользовательских путей.');
    }
    const requested = input.overrides as Record<string, unknown>;
    for (const key of STORAGE_DIRECTORY_KEYS) {
      if (!(key in requested)) continue;
      const value = requested[key];
      if (value === null || value === '') {
        delete nextOverrides[key];
      } else if (typeof value === 'string' && value.trim()) {
        nextOverrides[key] = expandUserPath(value);
      } else {
        throw new Error(`Некорректный путь для ${key}.`);
      }
    }
  }

  const next: StorageConfig = { version: 1, projectRoot: getApplicationRoot(), dataRoot, overrides: nextOverrides };
  const directories = resolveStorageDirectories(next);
  const uniqueDirectories = [...new Set(Object.values(directories))];

  for (const directory of uniqueDirectories) {
    fs.mkdirSync(directory, { recursive: true });
    fs.accessSync(directory, fs.constants.R_OK | fs.constants.W_OK);
    const probe = path.join(directory, `.onecoreai-write-test-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
  }

  const configPath = getStorageConfigPath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tempPath = `${configPath}.${process.pid}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(next, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tempPath, configPath);

  return getStorageConfiguration();
}

export function getOneCoreHome(): string {
  return resolveStorageDirectories(getRuntimeStorageConfig()).home;
}

export function getDefaultModelsDir(): string {
  return resolveStorageDirectories(getRuntimeStorageConfig()).modelsDir;
}

export function getDefaultVoiceModelsDir(): string {
  return resolveStorageDirectories(getRuntimeStorageConfig()).voiceModelsDir;
}

export function expandUserPath(value: string): string {
  const home = os.homedir();
  const expanded = value.trim()
    .replace(/^~(?=$|[\\/])/, home)
    .replace(/%USERPROFILE%/gi, home)
    .replace(/%HOME%/gi, home)
    .replace(/%APPDATA%/gi, process.env.APPDATA || path.join(home, 'AppData', 'Roaming'))
    .replace(/%LOCALAPPDATA%/gi, process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'))
    .replaceAll('$HOME', home);
  return path.resolve(expanded);
}

export function ensureOneCoreDirs(): ReturnType<typeof resolveStorageDirectories> {
  const directories = resolveStorageDirectories(getRuntimeStorageConfig());
  for (const directory of Object.values(directories)) {
    fs.mkdirSync(directory, { recursive: true });
  }
  return directories;
}

export function getModelsManifestPath(): string {
  return path.join(ensureOneCoreDirs().databaseDir, 'models.json');
}

export function getVoiceModelsManifestPath(): string {
  return path.join(ensureOneCoreDirs().databaseDir, 'voice-models.json');
}

export function getProjectsManifestPath(): string {
  return path.join(ensureOneCoreDirs().databaseDir, 'projects.json');
}

export function getOperationRegistryPath(): string {
  return ensureOneCoreDirs().operationsDir;
}

export function getSettingsManifestPath(): string {
  return path.join(ensureOneCoreDirs().settingsDir, 'settings.json');
}

export function getVaultPath(): string {
  return path.join(ensureOneCoreDirs().settingsDir, 'vault.enc.json');
}

export function getNotesManifestPath(): string {
  return path.join(ensureOneCoreDirs().databaseDir, 'notes.json');
}

export function getErrorRegistryPath(): string {
  return path.join(ensureOneCoreDirs().databaseDir, 'error-registry.json');
}

export function getChatHistoryPath(): string {
  return path.join(ensureOneCoreDirs().chatsDir, 'chat-history.json');
}

export function getDesignerConfigurationsDir(): string {
  return path.join(ensureOneCoreDirs().settingsDir, 'designer-configurations');
}

export function getStructureConfigDir(): string | null {
  const explicit = process.env.ONECORE_STRUCTURE_CONFIG_DIR?.trim();
  if (explicit) return expandUserPath(explicit);
  if (
    process.env.ONECORE_DATA_DIR?.trim() ||
    process.env.ONECORE_HOME?.trim() ||
    process.env.ONECORE_STORAGE_CONFIG?.trim()
  ) {
    return null;
  }
  return path.join(getApplicationRoot(), 'config', 'structure');
}

export function getTokenHistoryPath(): string {
  return path.join(ensureOneCoreDirs().logsDir, 'token-usage-history.json');
}

export function getLlamaRequestHistoryPath(): string {
  return path.join(ensureOneCoreDirs().logsDir, 'llama-request-history.json');
}

export function getLlamaCppRuntimeDir(): string {
  return ensureOneCoreDirs().llamaCppRuntimeDir;
}

export function getVoiceRuntimeDir(): string {
  return ensureOneCoreDirs().voiceRuntimeDir;
}

export function getInstallersDir(): string {
  return ensureOneCoreDirs().installersDir;
}
