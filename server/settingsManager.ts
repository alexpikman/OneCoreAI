import fs from 'fs';
import os from 'os';
import path from 'path';
import { getDefaultModelsDir, getDefaultVoiceModelsDir, getSettingsManifestPath } from './paths';
import { deleteSecret, getSecret, setSecret } from './vault';
import type {
  GeneralAgentAuthorityMode,
  PersistedAppSettings,
  ProfiActivationAudit,
  VoiceSettingsConfig,
} from '../src/types/onecore';
import { normalizeSystemConfig, type SystemConfig } from '../src/data/systemConfig';
import { createDefaultChatModesConfig, normalizeChatModesConfig, type ChatModesConfig } from '../shared/contracts/chatModes';
import {
  DEFAULT_LLAMA_OPTIMIZATION_SETTINGS,
  normalizeLlamaOptimizationSettings,
  type LlamaOptimizationSettings,
} from '../shared/contracts/llamaOptimization';
import { INITIAL_SKILLS } from '../src/data/oneCoreSeed';
import { normalizeTokenBudget } from '../src/utils/tokenEstimator';
import { DEFAULT_VOICE_CONFIG, normalizeVoiceConfig } from '../src/data/voiceModelsCatalog';
import {
  DEFAULT_PROVIDER_QUOTA_ALERTS,
  normalizeProviderQuotaAlerts,
} from '../src/data/providerQuotaAlerts';

interface SettingsManifest {
  settings: PersistedAppSettings;
  savedAt: string;
}

const CLOUD_FALLBACK_KEY = 'settings:cloud-fallback-key';
const GITHUB_TOKEN = 'settings:github-access-token';
const VOICE_STT_KEY = 'settings:voice:stt-api-key';
const VOICE_TTS_KEY = 'settings:voice:tts-api-key';

function normalizeStoredVoiceConfig(raw: NonNullable<PersistedAppSettings['voiceConfig']>) {
  const configuredDir = raw.voiceModelsDir?.trim() || '';
  const legacyVoiceDirs = new Set([
    '~/.onecoreai/voice-models',
    '~/.onecore-ai/voice-models',
    path.join(os.homedir(), 'OneCore_AI', 'VOICE', 'models'),
    ...(process.env.ONECORE_LEGACY_HOME?.trim()
      ? [path.join(process.env.ONECORE_LEGACY_HOME.trim(), 'VOICE', 'models')]
      : []),
  ]);
  return normalizeVoiceConfig({
    ...raw,
    voiceModelsDir: !configuredDir || legacyVoiceDirs.has(configuredDir)
      ? getDefaultVoiceModelsDir()
      : configuredDir,
  });
}

function normalizeGeneralAgentConfig(
  raw: PersistedAppSettings['generalAgentConfig'] | undefined,
): PersistedAppSettings['generalAgentConfig'] | undefined {
  if (!raw || typeof raw !== 'object') return raw;
  const legacy = raw as unknown as Record<string, unknown>;
  const rawMode = typeof legacy.authorityMode === 'string' ? legacy.authorityMode : undefined;
  const authorityMode: GeneralAgentAuthorityMode | undefined =
    rawMode === 'god-pro' || rawMode === 'profi'
      ? 'profi'
      : rawMode === 'god'
        ? 'god'
        : rawMode === 'standard'
          ? 'standard'
          : undefined;
  const legacyActivation =
    (legacy.godProActivation as ProfiActivationAudit | null | undefined) ?? undefined;
  const profiActivation =
    raw.profiActivation !== undefined ? raw.profiActivation : legacyActivation;
  const rest = { ...legacy };
  delete rest.godProActivation;
  return {
    ...(rest as unknown as NonNullable<PersistedAppSettings['generalAgentConfig']>),
    ...(authorityMode !== undefined ? { authorityMode } : {}),
    ...(profiActivation !== undefined ? { profiActivation } : {}),
  };
}

function readSettingsManifest(): SettingsManifest | null {
  const filePath = getSettingsManifestPath();
  if (!fs.existsSync(filePath)) return null;

  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as SettingsManifest;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !parsed.settings ||
    typeof parsed.settings !== 'object' ||
    !Array.isArray(parsed.settings.freeProviders) ||
    !Array.isArray(parsed.settings.gateways)
  ) {
    throw new Error('Файл настроек имеет неверный формат');
  }

  const configuredModelsDir = parsed.settings.appSettings?.modelsDir?.trim() || '';
  const legacyModelDirs = new Set([
    '~/.onecore-ai/models',
    '~/.onecoreai/models',
    '%APPDATA%\\OneCoreAI\\models\\',
    '%APPDATA%\\OneCoreAI\\models',
    path.join(os.homedir(), 'OneCore_AI', 'MODELS'),
    ...(process.env.ONECORE_LEGACY_HOME?.trim()
      ? [path.join(process.env.ONECORE_LEGACY_HOME.trim(), 'MODELS')]
      : []),
  ]);
  if (!configuredModelsDir || legacyModelDirs.has(configuredModelsDir)) {
    parsed.settings.appSettings = {
      ...parsed.settings.appSettings,
      modelsDir: getDefaultModelsDir(),
    };
  }
  if (parsed.settings.generalAgentConfig) {
    parsed.settings.generalAgentConfig = normalizeGeneralAgentConfig(parsed.settings.generalAgentConfig);
  }
  return parsed;
}

function writeSettingsManifest(manifest: SettingsManifest): void {
  const filePath = getSettingsManifestPath();
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  fs.renameSync(tempPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // chmod may be a no-op on Windows
  }
}

async function saveSecret(reference: string, value: string): Promise<void> {
  // Empty values mean unchanged; deletion is an explicit security action.
  if (value.trim()) await setSecret(reference, value);
}

export async function readInternalAppSettings(): Promise<SettingsManifest | null> {
  const manifest = readSettingsManifest();
  if (!manifest) return null;

  const settings = manifest.settings;
  const [cloudFallbackKey, githubToken, voiceSttKey, voiceTtsKey, providers, subagentProviders, roleSubagentProviders, gateways] = await Promise.all([
    getSecret(CLOUD_FALLBACK_KEY),
    getSecret(GITHUB_TOKEN),
    getSecret(VOICE_STT_KEY),
    getSecret(VOICE_TTS_KEY),
    Promise.all(
      settings.freeProviders.map(async (provider) => ({
        id: provider.id,
        apiKey: await getSecret(`settings:provider:${provider.id}`),
      })),
    ),
    Promise.all(
      (settings.subagentConfig?.providers ?? []).map(async (provider) => ({
        id: provider.id,
        apiKey: await getSecret(`settings:subagent-provider:${provider.id}`),
      })),
    ),
    Promise.all(
      Object.entries(settings.subagentConfig?.providerProfilesByRole ?? {}).flatMap(([roleId, profile]) =>
        profile.providers.map(async (provider) => ({
          roleId,
          id: provider.id,
          apiKey: await getSecret(`settings:subagent-provider:${roleId}:${provider.id}`),
        })),
      ),
    ),
    Promise.all(
      settings.gateways.map(async (gateway) => ({
        id: gateway.id,
        botToken: await getSecret(`settings:gateway:${gateway.id}`),
      })),
    ),
  ]);
  const providerKeys = new Map(providers.map(({ id, apiKey }) => [id, apiKey]));
  const subagentProviderKeys = new Map(subagentProviders.map(({ id, apiKey }) => [id, apiKey]));
  const roleSubagentProviderKeys = new Map<string, string | null>(
    roleSubagentProviders.map(({ roleId, id, apiKey }) => [`${roleId}:${id}`, apiKey]),
  );
  const gatewayTokens = new Map(gateways.map(({ id, botToken }) => [id, botToken]));

  return {
    ...manifest,
    settings: {
      ...settings,
      appSettings: { ...settings.appSettings, cloudFallbackKey: cloudFallbackKey ?? '' },
      githubAccess: { ...settings.githubAccess, tokenInput: githubToken ?? '' },
      ...(settings.voiceConfig ? {
        voiceConfig: normalizeStoredVoiceConfig({
          ...settings.voiceConfig,
          sttApiKey: voiceSttKey ?? '',
          ttsApiKey: voiceTtsKey ?? '',
          sttSecretConfigured: Boolean(voiceSttKey),
          ttsSecretConfigured: Boolean(voiceTtsKey),
        }),
      } : {}),
      freeProviders: settings.freeProviders.map((provider) => ({
        ...provider,
        apiKey: providerKeys.get(provider.id) ?? '',
      })),
      subagentConfig: settings.subagentConfig
        ? {
            ...settings.subagentConfig,
            providers: (settings.subagentConfig.providers ?? []).map((provider) => ({
              ...provider,
              apiKey: subagentProviderKeys.get(provider.id) ?? '',
            })),
            providerProfilesByRole: Object.fromEntries(
              Object.entries(settings.subagentConfig.providerProfilesByRole ?? {}).map(([roleId, profile]) => [
                roleId,
                {
                  ...profile,
                  providers: profile.providers.map((provider) => ({
                    ...provider,
                    apiKey: roleSubagentProviderKeys.get(`${roleId}:${provider.id}`) ?? '',
                  })),
                },
              ]),
            ),
          }
        : settings.subagentConfig,
      gateways: settings.gateways.map((gateway) => ({
        ...gateway,
        botToken: gatewayTokens.get(gateway.id) ?? '',
      })),
    },
  };
}


export async function readAppSettings(): Promise<SettingsManifest | null> {
  const manifest = await readInternalAppSettings();
  if (!manifest) return null;
  const settings = manifest.settings;
  const hasCloudFallback = Boolean(settings.appSettings.cloudFallbackKey);
  const hasGithubToken = Boolean(settings.githubAccess.tokenInput);
  return {
    ...manifest,
    settings: {
      ...settings,
      appSettings: { ...settings.appSettings, cloudFallbackKey: '' },
      githubAccess: { ...settings.githubAccess, tokenInput: '' },
      ...(settings.voiceConfig ? {
        voiceConfig: normalizeStoredVoiceConfig({
          ...settings.voiceConfig,
          sttApiKey: '',
          ttsApiKey: '',
          sttSecretConfigured: Boolean(settings.voiceConfig.sttSecretConfigured || settings.voiceConfig.sttApiKey),
          ttsSecretConfigured: Boolean(settings.voiceConfig.ttsSecretConfigured || settings.voiceConfig.ttsApiKey),
        }),
      } : {}),
      freeProviders: settings.freeProviders.map((p) => ({
        ...p,
        apiKey: '',
        secretConfigured: Boolean(p.apiKey),
      })),
      subagentConfig: settings.subagentConfig ? {
        ...settings.subagentConfig,
        providers: (settings.subagentConfig.providers ?? []).map((p) => ({
          ...p,
          apiKey: '',
          secretConfigured: Boolean(p.apiKey),
        })),
        providerProfilesByRole: Object.fromEntries(
          Object.entries(settings.subagentConfig.providerProfilesByRole ?? {}).map(([roleId, profile]) => [
            roleId,
            {
              ...profile,
              providers: profile.providers.map((p) => ({
                ...p,
                apiKey: '',
                secretConfigured: Boolean(p.apiKey),
              })),
            },
          ]),
        ),
      } : settings.subagentConfig,
      gateways: settings.gateways.map((g) => ({
        ...g,
        botToken: '',
        secretConfigured: Boolean(g.botToken),
      })),
      security: { cloudFallbackConfigured: hasCloudFallback, githubTokenConfigured: hasGithubToken },
    } as SettingsManifest['settings'],
  };
}

export function readVoiceSettingsSnapshot(): VoiceSettingsConfig {
  try {
    const manifest = readSettingsManifest();
    return manifest?.settings.voiceConfig
      ? normalizeStoredVoiceConfig(manifest.settings.voiceConfig)
      : normalizeStoredVoiceConfig(DEFAULT_VOICE_CONFIG);
  } catch {
    return normalizeStoredVoiceConfig(DEFAULT_VOICE_CONFIG);
  }
}

export function readCurrentSystemConfig(): SystemConfig {
  try {
    const manifest = readSettingsManifest();
    return normalizeSystemConfig(manifest?.settings.systemConfig);
  } catch {
    return normalizeSystemConfig(undefined);
  }
}

export function readCurrentChatModesConfig(): ChatModesConfig {
  try {
    const manifest = readSettingsManifest();
    return normalizeChatModesConfig(manifest?.settings.chatModesConfig);
  } catch {
    return createDefaultChatModesConfig();
  }
}

export function readCurrentLlamaOptimizationConfig(): LlamaOptimizationSettings {
  try {
    const manifest = readSettingsManifest();
    return normalizeLlamaOptimizationSettings(manifest?.settings.llamaOptimization);
  } catch {
    return { ...DEFAULT_LLAMA_OPTIMIZATION_SETTINGS };
  }
}

export function readProviderQuotaAlertSettings() {
  try {
    const manifest = readSettingsManifest();
    return normalizeProviderQuotaAlerts(manifest?.settings.providerQuotaAlerts);
  } catch {
    return { ...DEFAULT_PROVIDER_QUOTA_ALERTS, channels: { ...DEFAULT_PROVIDER_QUOTA_ALERTS.channels } };
  }
}

export function readCurrentSettingsSnapshot(): SettingsManifest | null {
  try {
    const manifest = readSettingsManifest();
    if (!manifest) return null;
    const settings = manifest.settings;
    return {
      ...manifest,
      settings: {
        ...settings,
        appSettings: { ...settings.appSettings, cloudFallbackKey: '' },
        githubAccess: { ...settings.githubAccess, tokenInput: '' },
        ...(settings.voiceConfig
          ? {
              voiceConfig: normalizeStoredVoiceConfig({
                ...settings.voiceConfig,
                sttApiKey: '',
                ttsApiKey: '',
              }),
            }
          : {}),
        freeProviders: settings.freeProviders.map((provider) => ({
          ...provider,
          apiKey: '',
        })),
        subagentConfig: settings.subagentConfig
          ? {
              ...settings.subagentConfig,
              providers: (settings.subagentConfig.providers ?? []).map((provider) => ({
                ...provider,
                apiKey: '',
              })),
              providerProfilesByRole: Object.fromEntries(
                Object.entries(settings.subagentConfig.providerProfilesByRole ?? {}).map(([roleId, profile]) => [
                  roleId,
                  {
                    ...profile,
                    providers: profile.providers.map((provider) => ({
                      ...provider,
                      apiKey: '',
                    })),
                  },
                ]),
              ),
            }
          : settings.subagentConfig,
        gateways: settings.gateways.map((gateway) => ({
          ...gateway,
          botToken: '',
        })),
      },
    };
  } catch {
    return null;
  }
}

export function readCurrentHooksConfig(): NonNullable<PersistedAppSettings['hooks']> {
  try {
    const manifest = readSettingsManifest();
    return Array.isArray(manifest?.settings.hooks) ? manifest.settings.hooks : [];
  } catch {
    return [];
  }
}

export function readCurrentCustomSubagents(): NonNullable<
  NonNullable<PersistedAppSettings['generalAgentConfig']>['customSubagents']
> {
  try {
    const manifest = readSettingsManifest();
    const list = manifest?.settings.generalAgentConfig?.customSubagents;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function getVoiceRuntimeSecrets(): Promise<{ sttApiKey: string | null; ttsApiKey: string | null }> {
  const [sttApiKey, ttsApiKey] = await Promise.all([
    getSecret(VOICE_STT_KEY),
    getSecret(VOICE_TTS_KEY),
  ]);
  return { sttApiKey, ttsApiKey };
}

export async function clearVoiceRuntimeSecret(kind: 'stt' | 'tts'): Promise<void> {
  await deleteSecret(kind === 'stt' ? VOICE_STT_KEY : VOICE_TTS_KEY);
}

export interface ProviderConnectionResolutionEvent {
  stage: 'provider-profile' | 'provider-credentials';
  status: 'completed' | 'failed';
  scope: 'primary' | 'subagent';
  providerFound?: boolean;
  baseUrlConfigured?: boolean;
  credentialConfigured?: boolean;
  credentialRequired?: boolean;
  reason?:
    | 'invalid-provider-id'
    | 'settings-manifest-unavailable'
    | 'provider-profile-not-found'
    | 'provider-base-url-missing'
    | 'secret-missing'
    | 'secret-not-required'
    | 'secret-read-failed';
}

export async function getProviderConnection(
  providerId: string,
  scope: 'primary' | 'subagent' = 'primary',
  roleId?: string,
  onResolution?: (event: ProviderConnectionResolutionEvent) => void,
): Promise<{ baseUrl: string; apiKey: string | null } | null> {
  const reportResolution = (event: ProviderConnectionResolutionEvent) => {
    try { onResolution?.(event); } catch { /* Diagnostics must never change provider behavior. */ }
  };
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId)) {
    reportResolution({ stage: 'provider-profile', status: 'failed', scope, providerFound: false, baseUrlConfigured: false, reason: 'invalid-provider-id' });
    return null;
  }
  const manifest = readSettingsManifest();
  if (!manifest) {
    reportResolution({ stage: 'provider-profile', status: 'failed', scope, providerFound: false, baseUrlConfigured: false, reason: 'settings-manifest-unavailable' });
    return null;
  }
  let provider: { id: string; baseUrl: string; requiresKey?: boolean } | undefined;
  const secretRefs: string[] = [];
  const primaryProvider = manifest.settings.freeProviders.find((item) => item.id === providerId);
  if (scope === 'primary') {
    provider = primaryProvider;
    if (primaryProvider) secretRefs.push(`settings:provider:${providerId}`);
  } else {
    const roleKey = roleId && /^[a-zA-Z0-9._:-]{1,128}$/.test(roleId) ? roleId : '';
    const roleProvider = roleKey
      ? manifest.settings.subagentConfig?.providerProfilesByRole?.[roleKey]?.providers.find((item) => item.id === providerId)
      : undefined;
    const subProvider = manifest.settings.subagentConfig?.providers?.find((item) => item.id === providerId);
    provider = roleProvider ?? subProvider ?? primaryProvider;
    if (roleProvider && roleKey) secretRefs.push(`settings:subagent-provider:${roleKey}:${providerId}`);
    if (subProvider) secretRefs.push(`settings:subagent-provider:${providerId}`);
    if (primaryProvider) secretRefs.push(`settings:provider:${providerId}`);
  }
  if (!provider) {
    reportResolution({ stage: 'provider-profile', status: 'failed', scope, providerFound: false, baseUrlConfigured: false, reason: 'provider-profile-not-found' });
    return null;
  }
  if (typeof provider.baseUrl !== 'string' || !provider.baseUrl.trim()) {
    reportResolution({ stage: 'provider-profile', status: 'failed', scope, providerFound: true, baseUrlConfigured: false, reason: 'provider-base-url-missing' });
    return null;
  }
  reportResolution({ stage: 'provider-profile', status: 'completed', scope, providerFound: true, baseUrlConfigured: true });
  let apiKey: string | null = null;
  try {
    for (const secretRef of secretRefs) {
      const candidate = await getSecret(secretRef);
      if (candidate?.trim()) {
        apiKey = candidate;
        break;
      }
    }
  } catch (error) {
    reportResolution({ stage: 'provider-credentials', status: 'failed', scope, credentialConfigured: false, reason: 'secret-read-failed' });
    throw error;
  }
  const credentialConfigured = Boolean(apiKey?.trim());
  const credentialRequired = provider.requiresKey !== false;
  reportResolution({
    stage: 'provider-credentials',
    status: credentialConfigured || !credentialRequired ? 'completed' : 'failed',
    scope,
    credentialConfigured,
    credentialRequired,
    ...(!credentialConfigured
      ? { reason: credentialRequired ? ('secret-missing' as const) : ('secret-not-required' as const) }
      : {}),
  });
  return { baseUrl: provider.baseUrl.trim().replace(/\/+$/, ''), apiKey };
}
export async function getProviderSecret(providerId: string, scope: 'primary' | 'subagent' = 'primary', roleId?: string): Promise<string | null> {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId)) return null;
  const manifest = readSettingsManifest();
  if (!manifest) return null;
  const hasPrimary = manifest.settings.freeProviders.some((provider) => provider.id === providerId);
  if (scope === 'primary') {
    if (!hasPrimary) return null;
    return getSecret(`settings:provider:${providerId}`);
  }
  const secretRefs: string[] = [];
  const roleKey = roleId && /^[a-zA-Z0-9._:-]{1,128}$/.test(roleId) ? roleId : '';
  if (roleKey && manifest.settings.subagentConfig?.providerProfilesByRole?.[roleKey]?.providers.some((provider) => provider.id === providerId)) {
    secretRefs.push(`settings:subagent-provider:${roleKey}:${providerId}`);
  }
  if (manifest.settings.subagentConfig?.providers?.some((provider) => provider.id === providerId)) {
    secretRefs.push(`settings:subagent-provider:${providerId}`);
  }
  if (hasPrimary) {
    secretRefs.push(`settings:provider:${providerId}`);
  }
  for (const secretRef of secretRefs) {
    const candidate = await getSecret(secretRef);
    if (candidate?.trim()) return candidate;
  }
  return null;
}
export async function getIntegrationSecret(kind: 'github' | 'cloud-fallback' | 'gateway', id = 'default'): Promise<string | null> {
  if (kind === 'github') return getSecret(GITHUB_TOKEN);
  if (kind === 'cloud-fallback') return getSecret(CLOUD_FALLBACK_KEY);
  const manifest = readSettingsManifest();
  if (!manifest?.settings.gateways.some((gateway) => gateway.id === id)) return null;
  return getSecret(`settings:gateway:${id}`);
}

export async function setIntegrationSecret(kind: 'github' | 'cloud-fallback' | 'gateway', id: string, value: string): Promise<void> {
  if (!value.trim() || value.length > 8192) throw new Error('Некорректное значение секрета');
  if (kind === 'github') { await setSecret(GITHUB_TOKEN, value.trim()); return; }
  if (kind === 'cloud-fallback') { await setSecret(CLOUD_FALLBACK_KEY, value.trim()); return; }
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(id)) throw new Error('Некорректный идентификатор шлюза');
  const manifest = readSettingsManifest();
  if (!manifest?.settings.gateways.some((gateway) => gateway.id === id)) throw new Error('Шлюз не найден');
  await setSecret(`settings:gateway:${id}`, value.trim());
}

export async function clearIntegrationSecret(kind: 'github' | 'cloud-fallback' | 'gateway', id: string): Promise<void> {
  if (kind === 'github') { await deleteSecret(GITHUB_TOKEN); return; }
  if (kind === 'cloud-fallback') { await deleteSecret(CLOUD_FALLBACK_KEY); return; }
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(id)) throw new Error('Некорректный идентификатор шлюза');
  const manifest = readSettingsManifest();
  if (!manifest?.settings.gateways.some((gateway) => gateway.id === id)) throw new Error('Шлюз не найден');
  await deleteSecret(`settings:gateway:${id}`);
}

export async function setProviderSecret(providerId: string, value: string): Promise<void> {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId) || !value.trim() || value.length > 8192) {
    throw new Error('Некорректный API-ключ провайдера');
  }
  const manifest = readSettingsManifest();
  if (!manifest?.settings.freeProviders.some((provider) => provider.id === providerId)) {
    throw new Error('Провайдер не найден в настройках');
  }
  await setSecret(`settings:provider:${providerId}`, value.trim());
}

export async function setSubagentProviderSecret(providerId: string, value: string, roleId?: string): Promise<void> {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId) || !value.trim() || value.length > 8192) throw new Error('Некорректный API-ключ субагента');
  const manifest = readSettingsManifest();
  if (!manifest) throw new Error('Настройки не найдены');
  const roleKey = roleId && /^[a-zA-Z0-9._:-]{1,128}$/.test(roleId) ? roleId : '';
  if (roleKey) {
    if (!manifest.settings.subagentConfig?.providerProfilesByRole?.[roleKey]?.providers.some((p) => p.id === providerId)) throw new Error('Профиль субагента не найден');
    await setSecret(`settings:subagent-provider:${roleKey}:${providerId}`, value.trim()); return;
  }
  if (!manifest.settings.subagentConfig?.providers?.some((p) => p.id === providerId)) throw new Error('Провайдер субагента не найден');
  await setSecret(`settings:subagent-provider:${providerId}`, value.trim());
}

export async function clearSubagentProviderSecret(providerId: string, roleId?: string): Promise<void> {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId)) throw new Error('Некорректный идентификатор провайдера');
  const manifest = readSettingsManifest();
  if (!manifest) throw new Error('Настройки не найдены');
  const roleKey = roleId && /^[a-zA-Z0-9._:-]{1,128}$/.test(roleId) ? roleId : '';
  if (roleKey) {
    if (!manifest.settings.subagentConfig?.providerProfilesByRole?.[roleKey]?.providers.some((p) => p.id === providerId)) throw new Error('Профиль субагента не найден');
    await deleteSecret(`settings:subagent-provider:${roleKey}:${providerId}`); return;
  }
  if (!manifest.settings.subagentConfig?.providers?.some((p) => p.id === providerId)) throw new Error('Провайдер субагента не найден');
  await deleteSecret(`settings:subagent-provider:${providerId}`);
}

export async function clearProviderSecret(providerId: string): Promise<void> {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId)) throw new Error('Некорректный идентификатор провайдера');
  const manifest = readSettingsManifest();
  if (!manifest?.settings.freeProviders.some((provider) => provider.id === providerId)) throw new Error('Провайдер не найден в настройках');
  await deleteSecret(`settings:provider:${providerId}`);
}

export async function saveAppSettings(incomingSettings: PersistedAppSettings): Promise<SettingsManifest> {
  const existing = await readInternalAppSettings();
  const settings: PersistedAppSettings = {
    ...incomingSettings,
    generalAgentConfig: incomingSettings.generalAgentConfig ?? existing?.settings.generalAgentConfig,
  };
  if (
    !settings ||
    typeof settings !== 'object' ||
    !settings.appSettings ||
    typeof settings.appSettings.cloudFallbackKey !== 'string' ||
    !settings.githubAccess ||
    typeof settings.githubAccess.tokenInput !== 'string' ||
    !Number.isInteger(settings.appNavigationWidth) ||
    settings.appNavigationWidth < 220 ||
    settings.appNavigationWidth > 380 ||
    !Array.isArray(settings.freeProviders) ||
    !Array.isArray(settings.gateways) ||
    settings.freeProviders.some(
      (provider) => typeof provider.id !== 'string' || typeof provider.apiKey !== 'string',
    ) ||
    (settings.subagentConfig?.providers ?? []).some(
      (provider) => typeof provider.id !== 'string' || typeof provider.apiKey !== 'string',
    ) ||
    Object.values(settings.subagentConfig?.providerProfilesByRole ?? {}).some(
      (profile) =>
        !Array.isArray(profile.providers) ||
        profile.providers.some((provider) => typeof provider.id !== 'string' || typeof provider.apiKey !== 'string'),
    ) ||
    settings.gateways.some(
      (gateway) => typeof gateway.id !== 'string' || typeof gateway.botToken !== 'string',
    )
  ) {
    throw new Error('Проверьте параметры настроек');
  }

  await saveSecret(CLOUD_FALLBACK_KEY, settings.appSettings.cloudFallbackKey);
  await saveSecret(GITHUB_TOKEN, settings.githubAccess.tokenInput);
  if (settings.voiceConfig) {
    await saveSecret(VOICE_STT_KEY, settings.voiceConfig.sttApiKey ?? '');
    await saveSecret(VOICE_TTS_KEY, settings.voiceConfig.ttsApiKey ?? '');
  }
  for (const provider of settings.freeProviders) {
    await saveSecret(`settings:provider:${provider.id}`, provider.apiKey);
  }
  for (const provider of settings.subagentConfig?.providers ?? []) {
    await saveSecret(`settings:subagent-provider:${provider.id}`, provider.apiKey);
  }
  for (const [roleId, profile] of Object.entries(settings.subagentConfig?.providerProfilesByRole ?? {})) {
    for (const provider of profile.providers) {
      await saveSecret(`settings:subagent-provider:${roleId}:${provider.id}`, provider.apiKey);
    }
  }
  for (const gateway of settings.gateways) {
    await saveSecret(`settings:gateway:${gateway.id}`, gateway.botToken);
  }

  const [voiceSttSaved, voiceTtsSaved] = settings.voiceConfig
    ? await Promise.all([getSecret(VOICE_STT_KEY), getSecret(VOICE_TTS_KEY)])
    : [null, null];

  const savedAt = new Date().toISOString();
  const safeSettings: PersistedAppSettings = {
    ...settings,
    ...(settings.generalAgentConfig
      ? { generalAgentConfig: normalizeGeneralAgentConfig(settings.generalAgentConfig) }
      : {}),
    systemConfig: normalizeSystemConfig(settings.systemConfig),
    ...(settings.llamaOptimization ? { llamaOptimization: normalizeLlamaOptimizationSettings(settings.llamaOptimization) } : {}),
    ...(settings.providerQuotaAlerts ? { providerQuotaAlerts: normalizeProviderQuotaAlerts(settings.providerQuotaAlerts) } : {}),
    ...(settings.tokenBudget ? { tokenBudget: normalizeTokenBudget(settings.tokenBudget) } : {}),
    ...(settings.voiceConfig ? {
      voiceConfig: normalizeStoredVoiceConfig({
        ...settings.voiceConfig,
        sttApiKey: '',
        ttsApiKey: '',
        sttSecretConfigured: Boolean(voiceSttSaved),
        ttsSecretConfigured: Boolean(voiceTtsSaved),
      }),
    } : {}),
    appSettings: { ...settings.appSettings, cloudFallbackKey: '' },
    githubAccess: { ...settings.githubAccess, tokenInput: '' },
    freeProviders: settings.freeProviders.map((provider) => ({ ...provider, apiKey: '' })),
    subagentConfig: settings.subagentConfig
      ? {
          ...settings.subagentConfig,
          providers: (settings.subagentConfig.providers ?? []).map((provider) => ({
            ...provider,
            apiKey: '',
          })),
          providerProfilesByRole: Object.fromEntries(
            Object.entries(settings.subagentConfig.providerProfilesByRole ?? {}).map(([roleId, profile]) => [
              roleId,
              {
                ...profile,
                providers: profile.providers.map((provider) => ({ ...provider, apiKey: '' })),
              },
            ]),
          ),
        }
      : settings.subagentConfig,
    gateways: settings.gateways.map((gateway) => ({ ...gateway, botToken: '' })),
  };
  const manifest = { settings: safeSettings, savedAt };
  writeSettingsManifest(manifest);
  return { ...manifest, settings: safeSettings };
}

function createDefaultPersistedSettings(): PersistedAppSettings {
  return {
    theme: 'light',
    uiStyle: 'mica-windows',
    llamaOptimization: { ...DEFAULT_LLAMA_OPTIMIZATION_SETTINGS },
    providerQuotaAlerts: { ...DEFAULT_PROVIDER_QUOTA_ALERTS, channels: { ...DEFAULT_PROVIDER_QUOTA_ALERTS.channels } },
    settingsSection: 'ui-chat',
    appNavigationWidth: 260,
    chatVisibility: {
      showLeftSidebar: true,
      showProjectTree: true,
      showLocalModels: true,
      showSessionHistory: true,
      showSkillsMemoryTab: true,
      showRightInspector: true,
      showTelemetry: true,
      showInferenceControls: true,
      showSubagentsPanel: true,
      showActiveContext: true,
      showToolbar: true,
      showExecutionEnvBar: true,
      showTaskBanner: true,
      showMessageHeaders: true,
      showTimestamps: true,
      showReadFilesChips: true,
      showDiffBlocks: true,
      showTerminalBlocks: true,
      showCheckpointBadges: true,
      showRoleSwitcher: true,
      showQuickPrompts: true,
      showComposerStatusRow: true,
    },
    inferenceSettings: {
      gpuBackend: 'auto',
      temperature: 0.2,
      contextSize: 16384,
      gpuLayers: null,
      maxVramGb: 8,
      maxRamGb: 16,
    },
    appSettings: {
      modelsDir: getDefaultModelsDir(),
      llamaServerPath: '',
      autoStartLlamaServer: false,
      llamaServerStartupDelaySeconds: 10,
      autoCheckSha256: true,
      includeOpenFilesByDefault: true,
      includeTreeByDefault: true,
      cloudFallbackProvider: 'none',
      cloudFallbackKey: '',
    },
    roles: [],
    activeRoleId: 'role-developer',
    modelCategory: 'cloud',
    modelSource: 'cloud',
    providerSelectionByCategory: {
      local: 'prov-ollama',
      cloud: 'prov-deepseek-api',
      compatible: 'prov-custom',
      'llama-server': 'prov-llama-cpp',
    },
    permissions: [],
    directives: [],
    pipelineStages: [],
    pipelineProjectName: 'OneCore Project',
    pipelineStack: 'TypeScript · Node · React',
    sshKeys: [],
    activeSshKeyId: '',
    sshHosts: [],
    sshSettings: {
      openSshAgentAutoStart: false,
      windowsOpenSshPath: '',
      defaultKeyDir: '',
      useGitSshCommandEnv: true,
    },
    githubAccess: {
      authMethod: 'pat',
      repoOwnerSlashName: '',
      defaultBranch: 'main',
      gitUserName: '',
      gitUserEmail: '',
      tokenInput: '',
      scopes: { repo: true, workflow: false, writePackages: false, readUser: true },
      autoSignCommits: false,
      lastVerifyStatus: 'idle',
      lastVerifyMessage: '',
    },
    freeProviders: [],
    activeProviderId: 'prov-deepseek-api',
    skills: structuredClone(INITIAL_SKILLS),
    memoryDocs: [],
    subagentConfig: {
      enabled: true,
      maxParallel: 3,
      maxIterations: 4,
      defaultRoleId: 'role-developer',
      defaultProviderId: 'prov-deepseek-api',
      providerCategory: 'cloud',
      providerSelectionByCategory: {
        local: 'prov-ollama',
        cloud: 'prov-deepseek-api',
        compatible: 'prov-custom',
        'llama-server': 'prov-llama-cpp',
      },
      providers: [],
      providerProfilesByRole: {},
      autoSummarizeResult: true,
    },
    executionEnv: {
      activeEnv: 'local',
      localShell: 'sh',
      localWorkdir: '',
      sshHostId: '',
      dockerImage: '',
      dockerWorkdir: '/workspace',
      dockerMountWorkspace: true,
      dockerNetworkMode: 'bridge',
      requireApprovalBeforeExec: true,
    },
    gateways: [],
  };
}

export async function saveGeneralAgentAuthorityState(patch: {
  authorityMode?: GeneralAgentAuthorityMode | 'god-pro';
  profiActivation?: ProfiActivationAudit | null;
}): Promise<SettingsManifest> {
  const existing = await readInternalAppSettings();
  const baseSettings: PersistedAppSettings = existing?.settings ?? createDefaultPersistedSettings();

  const normalizedPrev = normalizeGeneralAgentConfig(baseSettings.generalAgentConfig) ?? {
    instructions: '',
    behaviorSchema: '',
    systemPrompt: '',
    authorityMode: 'god' as const,
    profiActivation: null,
    customSubagents: [],
  };
  const nextAuthorityMode: GeneralAgentAuthorityMode | undefined =
    patch.authorityMode === 'god-pro' ? 'profi' : patch.authorityMode;

  const updated: PersistedAppSettings = {
    ...baseSettings,
    generalAgentConfig: {
      ...normalizedPrev,
      ...(nextAuthorityMode !== undefined ? { authorityMode: nextAuthorityMode } : {}),
      ...(patch.profiActivation !== undefined ? { profiActivation: patch.profiActivation } : {}),
    },
  };

  return saveAppSettings(updated);
}

export async function saveVoiceConfigPatch(
  patch: Partial<NonNullable<PersistedAppSettings['voiceConfig']>>,
): Promise<SettingsManifest> {
  const existing = await readInternalAppSettings();
  const baseSettings: PersistedAppSettings = existing?.settings ?? createDefaultPersistedSettings();

  const prevVoice = normalizeVoiceConfig(baseSettings.voiceConfig);
  const updated: PersistedAppSettings = {
    ...baseSettings,
    voiceConfig: normalizeStoredVoiceConfig({
      ...prevVoice,
      ...patch,
    }),
  };

  return saveAppSettings(updated);
}

