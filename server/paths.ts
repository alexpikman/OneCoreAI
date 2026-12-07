import fs from 'fs';
import os from 'os';
import path from 'path';

export function getOneCoreHome(): string {
  const configuredHome = process.env.ONECORE_HOME?.trim();
  return path.resolve(configuredHome || path.join(os.homedir(), 'OneCore_AI'));
}

export function getDefaultModelsDir(): string {
  return path.join(getOneCoreHome(), 'MODELS');
}

export function getDefaultVoiceModelsDir(): string {
  return path.join(getOneCoreHome(), 'VOICE', 'models');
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

export function ensureOneCoreDirs(): {
  home: string;
  settingsDir: string;
  savesDir: string;
  modelsDir: string;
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
} {
  const home = getOneCoreHome();
  const directories = {
    home,
    settingsDir: path.join(home, 'SETTINGS'),
    savesDir: path.join(home, 'SAVES'),
    modelsDir: path.join(home, 'MODELS'),
    voiceModelsDir: path.join(home, 'VOICE', 'models'),
    projectsDir: path.join(home, 'PROJECTS'),
    reposDir: path.join(home, 'PROJECTS', 'repos'),
    workspacesDir: path.join(home, 'PROJECTS', 'workspaces'),
    logsDir: path.join(home, 'LOGS'),
    operationsDir: path.join(home, 'DATABASE', 'operations'),
    databaseDir: path.join(home, 'DATABASE'),
    runtimesDir: path.join(home, 'RUNTIMES'),
    voiceRuntimeDir: path.join(home, 'RUNTIMES', 'voice'),
    llamaCppRuntimeDir: path.join(home, 'RUNTIMES', 'llama.cpp'),
    installersDir: path.join(home, 'INSTALLERS'),
    binDir: path.join(home, 'BIN'),
    cacheDir: path.join(home, 'CACHE'),
    tempDir: path.join(home, 'TEMP'),
    chatsDir: path.join(home, 'CHATS'),
  };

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
