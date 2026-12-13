import fs from 'node:fs';
import path from 'node:path';
import type {
  FreeProviderProfile,
  ProviderFallbackCheckResult,
  ProviderModelFallbackCheck,
  ProviderQuotaAlertSettings,
  ProviderQuotaSnapshot,
} from '../src/types/onecore';
import {
  computeQuotaAvailable,
  getEnabledFallbackModels,
  getOrderedProviderModels,
  mergeDiscoveredProviderModels,
} from '../src/data/providerModelFallback';
import { evaluateQuotaAlertState } from '../src/data/providerQuotaAlerts';
import { recordAgentEvent } from './agentJournal';
import { getLlamaCppStatus } from './llamaCppRuntime';
import { listLocalModels } from './modelsManager';
import { getOneCoreHome } from './paths';
import {
  readAppSettings,
  readInternalAppSettings,
  readProviderQuotaAlertSettings,
} from './settingsManager';

interface ResolvedProviderEntry {
  profile: FreeProviderProfile;
  scope: 'primary' | 'subagent' | 'role_profile';
  roleId?: string;
}

interface MessageProbeOutcome {
  model: string;
  check: ProviderModelFallbackCheck;
  isSharedQuotaExhaustion: boolean;
  unsupportedEndpoint: boolean;
}

interface QuotaCacheStore {
  home: string;
  entries: Record<string, ProviderFallbackCheckResult>;
  lastJournalAlert: Record<string, { severity: 'warning' | 'exhausted'; at: number }>;
}

const ALERT_JOURNAL_COOLDOWN_MS = 10 * 60 * 1000;
const PROBE_TIMEOUT_MS = 8_000;
const QUOTA_PROBE_TIMEOUT_MS = 6_000;
const CHECK_ALL_CONCURRENCY = 4;

let cacheStore: QuotaCacheStore | null = null;

function getCacheFilePath(): string {
  return path.join(getOneCoreHome(), 'provider-quota-cache.json');
}

function getCacheStore(): QuotaCacheStore {
  const currentHome = getOneCoreHome();
  if (cacheStore && cacheStore.home === currentHome) {
    return cacheStore;
  }

  let loadedEntries: Record<string, ProviderFallbackCheckResult> = {};
  try {
    const filePath = getCacheFilePath();
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
        entries?: Record<string, ProviderFallbackCheckResult>;
      };
      if (parsed && typeof parsed.entries === 'object' && parsed.entries) {
        loadedEntries = parsed.entries;
      }
    }
  } catch {
    loadedEntries = {};
  }

  cacheStore = {
    home: currentHome,
    entries: loadedEntries,
    lastJournalAlert: {},
  };
  return cacheStore;
}

function persistCacheStore(store: QuotaCacheStore): void {
  try {
    const filePath = getCacheFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(
      tempPath,
      JSON.stringify({ updatedAt: new Date().toISOString(), entries: store.entries }, null, 2),
      { mode: 0o600 },
    );
    fs.renameSync(tempPath, filePath);
  } catch {
    // Non-fatal disk cache write failure
  }
}

function parseFiniteNonNegativeNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function getHostnameSafe(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isOpenRouterProfile(profile: Pick<FreeProviderProfile, 'kind' | 'baseUrl'>): boolean {
  if (profile.kind === 'openrouter-free') return true;
  const host = getHostnameSafe(profile.baseUrl);
  return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
}

function isDeepSeekProfile(profile: Pick<FreeProviderProfile, 'kind' | 'baseUrl'>): boolean {
  if (profile.kind === 'deepseek-api') return true;
  const host = getHostnameSafe(profile.baseUrl);
  return host === 'api.deepseek.com' || host.endsWith('.deepseek.com');
}

function buildUnsupportedQuotaSnapshot(label: string, detail: string, status: ProviderQuotaSnapshot['status'] = 'unknown'): ProviderQuotaSnapshot {
  return {
    supported: false,
    source: 'unsupported',
    status,
    label,
    detail,
    remainingPercent: null,
    remainingValue: null,
    limitValue: null,
    unit: 'none',
    updatedAt: new Date().toISOString(),
  };
}

function buildLocalUnlimitedQuotaSnapshot(): ProviderQuotaSnapshot {
  return {
    supported: true,
    source: 'unlimited-local',
    status: 'unlimited',
    label: 'Без лимитов (локально)',
    detail: 'Локальный инференс работает на вашем оборудовании без облачных квот.',
    remainingPercent: null,
    remainingValue: null,
    limitValue: null,
    unit: 'none',
    updatedAt: new Date().toISOString(),
  };
}

export function extractQuotaFromHeaders(
  headers: Headers,
  httpStatus = 200,
  errorText = '',
): ProviderQuotaSnapshot | null {
  const reqLimit =
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit-requests')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit-requests-day')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit-requests-minute')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit')) ??
    parseFiniteNonNegativeNumber(headers.get('ratelimit-limit'));
  const reqRemaining =
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-requests')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-requests-day')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-requests-minute')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining')) ??
    parseFiniteNonNegativeNumber(headers.get('ratelimit-remaining'));
  const reqReset =
    headers.get('x-ratelimit-reset-requests') ??
    headers.get('x-ratelimit-reset-requests-day') ??
    headers.get('x-ratelimit-reset') ??
    headers.get('ratelimit-reset') ??
    headers.get('retry-after');

  const tokLimit =
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit-tokens')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit-tokens-minute')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit-tokens-day'));
  const tokRemaining =
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-tokens')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-tokens-minute')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-tokens-day'));
  const tokReset =
    headers.get('x-ratelimit-reset-tokens') ??
    headers.get('x-ratelimit-reset-tokens-minute') ??
    headers.get('x-ratelimit-reset-tokens-day');

  const isDailyFreeExhausted = /free-models-per-(day|min)|openrouter_free_tier_(daily|per_minute)|quota exceeded|insufficient_quota|insufficient[_\s-]*credits|exceeded your current quota|payment required|resource_exhausted|neurons.*limit|trial calls/i.test(errorText);
  const isQuotaHttpStatus = httpStatus === 429 || httpStatus === 402;
  const hasHeaderMetrics =
    reqLimit !== null || reqRemaining !== null || tokLimit !== null || tokRemaining !== null;

  if (!hasHeaderMetrics && !isQuotaHttpStatus && !isDailyFreeExhausted) {
    return null;
  }

  const reqPct =
    reqLimit !== null && reqLimit > 0 && reqRemaining !== null
      ? Math.max(0, Math.min(100, Number(((reqRemaining / reqLimit) * 100).toFixed(1))))
      : null;
  const tokPct =
    tokLimit !== null && tokLimit > 0 && tokRemaining !== null
      ? Math.max(0, Math.min(100, Number(((tokRemaining / tokLimit) * 100).toFixed(1))))
      : null;

  let remainingPercent: number | null = null;
  if (reqPct !== null && tokPct !== null) {
    remainingPercent = Math.min(reqPct, tokPct);
  } else if (reqPct !== null) {
    remainingPercent = reqPct;
  } else if (tokPct !== null) {
    remainingPercent = tokPct;
  }

  if (isQuotaHttpStatus || isDailyFreeExhausted) {
    remainingPercent = 0;
  }

  let unit: ProviderQuotaSnapshot['unit'] = 'requests';
  let remainingValue: number | null = reqRemaining;
  let limitValue: number | null = reqLimit;

  if (tokPct !== null && (reqPct === null || tokPct < reqPct)) {
    unit = 'tokens';
    remainingValue = tokRemaining;
    limitValue = tokLimit;
  } else if (reqRemaining === null && reqLimit === null && tokRemaining !== null) {
    unit = 'tokens';
    remainingValue = tokRemaining;
    limitValue = tokLimit;
  }

  const parts: string[] = [];
  if (reqRemaining !== null && reqLimit !== null) {
    parts.push(`Запросы: ${reqRemaining} / ${reqLimit}`);
  } else if (reqRemaining !== null) {
    parts.push(`Осталось запросов: ${reqRemaining}`);
  }
  if (tokRemaining !== null && tokLimit !== null) {
    parts.push(`Токены: ${tokRemaining} / ${tokLimit}`);
  } else if (tokRemaining !== null) {
    parts.push(`Осталось токенов: ${tokRemaining}`);
  }
  if (reqReset) {
    parts.push(`Сброс: ${reqReset}`);
  } else if (tokReset) {
    parts.push(`Сброс токенов: ${tokReset}`);
  }

  const label =
    httpStatus === 402
      ? 'Кредиты / квота исчерпаны (HTTP 402)'
      : isQuotaHttpStatus || isDailyFreeExhausted
        ? `Лимит запросов исчерпан (HTTP ${httpStatus || 429})`
        : remainingPercent !== null && remainingValue !== null && limitValue !== null
          ? `${Math.round(remainingPercent)}% (${remainingValue} / ${limitValue} ${unit === 'tokens' ? 'ток.' : 'запр.'})`
          : parts[0] || 'Получены заголовки лимитов';

  const detail =
    parts.length > 0
      ? parts.join(' · ')
      : isDailyFreeExhausted
        ? 'Провайдер сообщил об исчерпании квоты.'
        : `Провайдер вернул HTTP ${httpStatus || 429} (лимит / квота исчерпаны).`;

  return {
    supported: true,
    source: 'rate-limit-headers',
    status: remainingPercent === 0 ? 'exhausted' : 'ok',
    label,
    detail,
    remainingPercent,
    remainingValue,
    limitValue,
    unit,
    rateLimit: {
      requestsLimit: reqLimit,
      requestsRemaining: reqRemaining,
      requestsReset: reqReset,
      tokensLimit: tokLimit,
      tokensRemaining: tokRemaining,
      tokensReset: tokReset,
    },
    updatedAt: new Date().toISOString(),
  };
}

async function probeOpenRouterQuota(
  baseUrl: string,
  apiKey: string,
  headerSnapshot: ProviderQuotaSnapshot | null,
): Promise<ProviderQuotaSnapshot> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const keyEndpoint = `${cleanBase}/key`;
  const creditsEndpoint = `${cleanBase}/credits`;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'ONECOREAI/1.0',
  };

  try {
    const keyRes = await fetch(keyEndpoint, {
      headers,
      signal: AbortSignal.timeout(QUOTA_PROBE_TIMEOUT_MS),
    });
    if (!keyRes.ok) {
      return headerSnapshot ?? {
        supported: true,
        source: 'openrouter-api',
        status: 'unavailable',
        label: `Квота недоступна (HTTP ${keyRes.status})`,
        detail: `Endpoint /key вернул HTTP ${keyRes.status}. Проверьте права API-ключа.`,
        remainingPercent: null,
        remainingValue: null,
        limitValue: null,
        unit: 'none',
        updatedAt: new Date().toISOString(),
      };
    }

    const keyPayload = (await keyRes.json()) as {
      data?: {
        limit?: number | null;
        limit_remaining?: number | null;
        usage?: number | null;
        usage_daily?: number | null;
        is_free_tier?: boolean;
        rate_limit?: { requests?: number; interval?: string };
      };
    };
    const keyData = keyPayload.data ?? {};
    const limit = typeof keyData.limit === 'number' && Number.isFinite(keyData.limit) ? keyData.limit : null;
    const usage = typeof keyData.usage === 'number' && Number.isFinite(keyData.usage) ? keyData.usage : 0;
    const usageDaily = typeof keyData.usage_daily === 'number' && Number.isFinite(keyData.usage_daily) ? keyData.usage_daily : null;
    const limitRemaining =
      typeof keyData.limit_remaining === 'number' && Number.isFinite(keyData.limit_remaining)
        ? keyData.limit_remaining
        : limit !== null
          ? Math.max(0, limit - usage)
          : null;

    if (limit !== null && limit > 0 && limitRemaining !== null) {
      const remainingPercent = Math.max(0, Math.min(100, Number(((limitRemaining / limit) * 100).toFixed(1))));
      const details: string[] = [
        `Использовано всего: $${usage.toFixed(2)}`,
      ];
      if (usageDaily !== null) details.push(`За день: $${usageDaily.toFixed(2)}`);
      if (keyData.rate_limit?.requests && keyData.rate_limit?.interval) {
        details.push(`Лимит: ${keyData.rate_limit.requests} запр. / ${keyData.rate_limit.interval}`);
      }
      return {
        supported: true,
        source: 'openrouter-api',
        status: remainingPercent <= 0 ? 'exhausted' : 'ok',
        label: `Лимит ключа: $${limitRemaining.toFixed(2)} из $${limit.toFixed(2)} (${Math.round(remainingPercent)}%)`,
        detail: details.join(' · '),
        remainingPercent,
        remainingValue: Number(limitRemaining.toFixed(4)),
        limitValue: Number(limit.toFixed(4)),
        unit: 'usd',
        currency: 'USD',
        isFreeTier: Boolean(keyData.is_free_tier),
        rateLimit: headerSnapshot?.rateLimit,
        updatedAt: new Date().toISOString(),
      };
    }

    // Check account-wide credits when per-key limit is unset
    try {
      const creditsRes = await fetch(creditsEndpoint, {
        headers,
        signal: AbortSignal.timeout(5_000),
      });
      if (creditsRes.ok) {
        const creditsPayload = (await creditsRes.json()) as {
          data?: { total_credits?: number; total_usage?: number };
        };
        const totalCredits = creditsPayload.data?.total_credits;
        const totalUsage = creditsPayload.data?.total_usage ?? 0;
        if (typeof totalCredits === 'number' && Number.isFinite(totalCredits) && totalCredits > 0) {
          const remainingCredits = Math.max(0, totalCredits - totalUsage);
          const remainingPercent = Math.max(
            0,
            Math.min(100, Number(((remainingCredits / totalCredits) * 100).toFixed(1))),
          );
          const details = [`Использовано кредитов: $${totalUsage.toFixed(2)}`];
          if (usageDaily !== null) details.push(`За день по ключу: $${usageDaily.toFixed(2)}`);
          if (keyData.rate_limit?.requests && keyData.rate_limit?.interval) {
            details.push(`Rate limit: ${keyData.rate_limit.requests} / ${keyData.rate_limit.interval}`);
          }
          return {
            supported: true,
            source: 'openrouter-api',
            status: remainingPercent <= 0 ? 'exhausted' : 'ok',
            label: `Кредиты OpenRouter: $${remainingCredits.toFixed(2)} из $${totalCredits.toFixed(2)} (${Math.round(remainingPercent)}%)`,
            detail: details.join(' · '),
            remainingPercent,
            remainingValue: Number(remainingCredits.toFixed(4)),
            limitValue: Number(totalCredits.toFixed(4)),
            unit: 'credits',
            currency: 'USD',
            isFreeTier: Boolean(keyData.is_free_tier),
            rateLimit: headerSnapshot?.rateLimit,
            updatedAt: new Date().toISOString(),
          };
        }
      }
    } catch {
      // Scoped keys may not have permission to read /credits; ignore gracefully
    }

    if (headerSnapshot) {
      return {
        ...headerSnapshot,
        source: 'openrouter-api',
        isFreeTier: Boolean(keyData.is_free_tier),
      };
    }

    const freeDetails: string[] = [];
    if (keyData.rate_limit?.requests && keyData.rate_limit?.interval) {
      freeDetails.push(`Rate limit: ${keyData.rate_limit.requests} запр. / ${keyData.rate_limit.interval}`);
    }
    if (usageDaily !== null) {
      freeDetails.push(`Использовано за день: $${usageDaily.toFixed(4)}`);
    }
    return {
      supported: true,
      source: 'openrouter-api',
      status: 'ok',
      label: keyData.is_free_tier ? 'Бесплатный тариф OpenRouter (:free)' : 'Без явного лимита на ключе',
      detail: freeDetails.join(' · ') || 'Ключ активен; дневная квота отслеживается по заголовкам и ответам.',
      remainingPercent: null,
      remainingValue: null,
      limitValue: null,
      unit: 'requests',
      isFreeTier: Boolean(keyData.is_free_tier),
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    return headerSnapshot ?? {
      supported: true,
      source: 'openrouter-api',
      status: 'unavailable',
      label: 'Не удалось запросить квоту',
      detail: err instanceof Error ? err.message : 'Сетевая ошибка при обращении к OpenRouter /key.',
      remainingPercent: null,
      remainingValue: null,
      limitValue: null,
      unit: 'none',
      updatedAt: new Date().toISOString(),
    };
  }
}

async function probeDeepSeekQuota(baseUrl: string, apiKey: string): Promise<ProviderQuotaSnapshot> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const balanceRoot = cleanBase.replace(/\/v1$/i, '');
  const balanceEndpoint = `${balanceRoot}/user/balance`;
  try {
    const res = await fetch(balanceEndpoint, {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': 'ONECOREAI/1.0',
      },
      signal: AbortSignal.timeout(QUOTA_PROBE_TIMEOUT_MS),
    });
    if (!res.ok) {
      return {
        supported: true,
        source: 'deepseek-api',
        status: 'unavailable',
        label: `Баланс недоступен (HTTP ${res.status})`,
        detail: `DeepSeek /user/balance вернул HTTP ${res.status}.`,
        remainingPercent: null,
        remainingValue: null,
        limitValue: null,
        unit: 'none',
        updatedAt: new Date().toISOString(),
      };
    }

    const payload = (await res.json()) as {
      is_available?: boolean;
      balance_infos?: Array<{
        currency?: string;
        total_balance?: string;
        granted_balance?: string;
        topped_up_balance?: string;
      }>;
    };
    const infos = Array.isArray(payload.balance_infos) ? payload.balance_infos : [];
    const primaryInfo = infos.find((item) => item.currency?.toUpperCase() === 'USD') ?? infos[0];
    if (!primaryInfo) {
      return {
        supported: true,
        source: 'deepseek-api',
        status: payload.is_available === false ? 'exhausted' : 'ok',
        label: payload.is_available === false ? 'Баланс исчерпан' : 'Баланс доступен',
        detail: 'DeepSeek не вернул детализацию валютного счёта.',
        remainingPercent: null,
        remainingValue: payload.is_available === false ? 0 : null,
        limitValue: null,
        unit: 'usd',
        updatedAt: new Date().toISOString(),
      };
    }

    const currency = (primaryInfo.currency || 'USD').toUpperCase();
    const totalBalance = Number.parseFloat(primaryInfo.total_balance ?? '0');
    const safeBalance = Number.isFinite(totalBalance) ? totalBalance : 0;
    const details = [
      `Грант: ${primaryInfo.granted_balance ?? '0'} ${currency}`,
      `Пополнено: ${primaryInfo.topped_up_balance ?? '0'} ${currency}`,
      payload.is_available === false ? 'Статус API: недоступен' : 'Статус API: доступен',
    ];
    return {
      supported: true,
      source: 'deepseek-api',
      status: payload.is_available === false || safeBalance <= 0 ? 'exhausted' : 'ok',
      label: `Баланс: ${safeBalance.toFixed(2)} ${currency}`,
      detail: details.join(' · '),
      remainingPercent: null,
      remainingValue: safeBalance,
      limitValue: null,
      unit: currency === 'CNY' ? 'cny' : 'usd',
      currency,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      supported: true,
      source: 'deepseek-api',
      status: 'unavailable',
      label: 'Не удалось запросить баланс',
      detail: err instanceof Error ? err.message : 'Сетевая ошибка при обращении к DeepSeek /user/balance.',
      remainingPercent: null,
      remainingValue: null,
      limitValue: null,
      unit: 'none',
      updatedAt: new Date().toISOString(),
    };
  }
}

function maybeRecordQuotaJournalAlert(
  providerId: string,
  providerName: string,
  severity: 'warning' | 'exhausted',
  alertMessage: string,
  alertSettings: ProviderQuotaAlertSettings,
): void {
  if (!alertSettings.enabled || !alertSettings.channels.journal) return;
  const store = getCacheStore();
  const prev = store.lastJournalAlert[providerId];
  const now = Date.now();
  const escalated = prev?.severity === 'warning' && severity === 'exhausted';
  if (prev && !escalated && now - prev.at < ALERT_JOURNAL_COOLDOWN_MS) {
    return;
  }
  store.lastJournalAlert[providerId] = { severity, at: now };
  recordAgentEvent({
    category: 'model',
    level: severity === 'exhausted' ? 'error' : 'warning',
    status: 'info',
    title:
      severity === 'exhausted'
        ? `Квота провайдера исчерпана: ${providerName}`
        : `Квота провайдера заканчивается: ${providerName}`,
    summary: alertMessage,
    source: 'provider-quota',
    details: {
      providerId,
      severity,
      thresholdPercent: alertSettings.thresholdPercent,
    },
  });
}

function collectOrderedProvidersFromManifest(manifest: Awaited<ReturnType<typeof readAppSettings>>): ResolvedProviderEntry[] {
  const byId = new Map<string, ResolvedProviderEntry>();
  for (const profile of manifest?.settings.freeProviders ?? []) {
    if (!byId.has(profile.id)) byId.set(profile.id, { profile, scope: 'primary' });
  }
  for (const profile of manifest?.settings.subagentConfig?.providers ?? []) {
    if (!byId.has(profile.id)) byId.set(profile.id, { profile, scope: 'subagent' });
  }
  for (const [roleId, roleProfile] of Object.entries(manifest?.settings.subagentConfig?.providerProfilesByRole ?? {})) {
    for (const profile of roleProfile.providers ?? []) {
      if (!byId.has(profile.id)) byId.set(profile.id, { profile, scope: 'role_profile', roleId });
    }
  }

  const configuredOrder = Array.isArray(manifest?.settings.providerFallbackOrder)
    ? manifest.settings.providerFallbackOrder.filter((id): id is string => typeof id === 'string')
    : [];
  const ordered: ResolvedProviderEntry[] = [];
  const seen = new Set<string>();
  for (const id of configuredOrder) {
    const entry = byId.get(id);
    if (entry && !seen.has(id)) {
      seen.add(id);
      ordered.push(entry);
    }
  }
  for (const [id, entry] of byId.entries()) {
    if (!seen.has(id)) {
      seen.add(id);
      ordered.push(entry);
    }
  }
  return ordered;
}

function buildInitialResult(
  entry: ResolvedProviderEntry,
  cached: ProviderFallbackCheckResult | undefined,
  alertSettings: ProviderQuotaAlertSettings,
): ProviderFallbackCheckResult {
  const { profile, scope } = entry;
  if (cached) {
    const evaluated = evaluateQuotaAlertState(profile.name, cached.quota, alertSettings);
    const nextQuota: ProviderQuotaSnapshot = {
      ...cached.quota,
      status: evaluated.status,
    };
    return {
      ...cached,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      quotaAvailable: computeQuotaAvailable(nextQuota),
      quota: nextQuota,
      alertTriggered: evaluated.alertTriggered,
      alertSeverity: evaluated.alertSeverity,
      alertMessage: evaluated.alertMessage,
    };
  }

  const isDisabled = profile.enabled === false;
  const quota = profile.isLocal
    ? buildLocalUnlimitedQuotaSnapshot()
    : buildUnsupportedQuotaSnapshot(
        profile.requiresKey && !profile.secretConfigured ? 'Нет API-ключа' : 'Не проверялась',
        profile.requiresKey && !profile.secretConfigured
          ? 'Добавьте API-ключ провайдера и нажмите «Проверить доступность».'
          : 'Нажмите «Проверить доступность» для опроса квоты и тестового сообщения.',
        profile.requiresKey && !profile.secretConfigured ? 'unavailable' : 'unknown',
      );

  return {
    providerId: profile.id,
    providerName: profile.name,
    kind: profile.kind,
    scope,
    available: !isDisabled && profile.status === 'connected',
    status: isDisabled
      ? 'disabled'
      : profile.status === 'connected'
        ? 'connected'
        : profile.status === 'error'
          ? 'error'
          : 'idle',
    quotaAvailable: computeQuotaAvailable(quota),
    probeMethod: 'none',
    latencyMs: null,
    modelCount: profile.availableModels.length || null,
    message: profile.lastCheckMessage || (isDisabled ? 'Провайдер выключен' : 'Проверка ещё не запускалась'),
    checkedAt: '',
    quota,
    alertTriggered: false,
    alertSeverity: 'none',
    alertMessage: null,
  };
}

export function getCachedFallbackCheckResults(): Record<string, ProviderFallbackCheckResult> {
  return { ...getCacheStore().entries };
}

export async function getFallbackStatusOverview(): Promise<{
  results: Record<string, ProviderFallbackCheckResult>;
  orderedProviderIds: string[];
  alertSettings: ProviderQuotaAlertSettings;
}> {
  const manifest = await readAppSettings();
  const alertSettings = readProviderQuotaAlertSettings();
  const ordered = collectOrderedProvidersFromManifest(manifest);
  const store = getCacheStore();

  const results: Record<string, ProviderFallbackCheckResult> = {};
  for (const entry of ordered) {
    results[entry.profile.id] = buildInitialResult(entry, store.entries[entry.profile.id], alertSettings);
  }

  return {
    results,
    orderedProviderIds: ordered.map((item) => item.profile.id),
    alertSettings,
  };
}

export async function captureProviderResponseQuota(input: {
  providerId: string;
  providerName?: string;
  model?: string;
  headers: Headers;
  status: number;
  errorText?: string;
}): Promise<ProviderFallbackCheckResult | null> {
  if (!input.providerId) return null;
  const extracted = extractQuotaFromHeaders(input.headers, input.status, input.errorText);
  const nowIso = new Date().toISOString();
  const store = getCacheStore();
  const existing = store.entries[input.providerId];
  const alertSettings = readProviderQuotaAlertSettings();
  const providerName = input.providerName || existing?.providerName || input.providerId;
  const modelId = typeof input.model === 'string' ? input.model.trim() : '';

  const isExhaustedResponse =
    input.status === 402 ||
    input.status === 429 ||
    /free-models-per-(day|min)|openrouter_free_tier_(daily|per_minute)|insufficient_quota|insufficient[_\s-]*credits|quota exceeded|payment required/i.test(input.errorText ?? '');

  if (!extracted && !modelId) return null;
  if (!extracted && !isExhaustedResponse && input.status < 400 && !existing) return null;

  const nextQuotaRaw: ProviderQuotaSnapshot | null = extracted
    ? extracted
    : isExhaustedResponse
      ? {
          supported: true,
          source: 'chat-probe',
          status: 'exhausted',
          label: input.status === 402 ? 'Кредиты / квота исчерпаны (HTTP 402)' : `Лимит запросов исчерпан (HTTP ${input.status || 429})`,
          detail: (input.errorText ?? '').trim().slice(0, 220) || 'Провайдер отклонил запрос из-за квоты.',
          remainingPercent: 0,
          remainingValue: 0,
          limitValue: null,
          unit: 'requests',
          updatedAt: nowIso,
        }
      : existing?.quota ?? null;

  const updatedModelChecks: Record<string, ProviderModelFallbackCheck> | undefined = modelId
    ? {
        ...(existing?.modelChecks ?? {}),
        [modelId]: {
          model: modelId,
          available: input.status >= 200 && input.status < 300,
          status:
            input.status >= 200 && input.status < 300
              ? 'available'
              : isExhaustedResponse
                ? /free-models-per-min|per_minute/i.test(input.errorText ?? '') || (input.status === 429 && !/free-models-per-day|insufficient_quota|insufficient[_\s-]*credits/i.test(input.errorText ?? ''))
                  ? 'rate_limited'
                  : 'exhausted'
                : 'error',
          latencyMs: null,
          httpStatus: input.status,
          message:
            input.status >= 200 && input.status < 300
              ? 'Последний запрос выполнен успешно'
              : (input.errorText ?? '').trim().slice(0, 180) || `HTTP ${input.status}`,
          checkedAt: nowIso,
          quota: extracted ?? nextQuotaRaw,
        },
      }
    : existing?.modelChecks;

  if (!nextQuotaRaw) {
    if (existing && updatedModelChecks) {
      store.entries[input.providerId] = {
        ...existing,
        modelChecks: updatedModelChecks,
      };
      persistCacheStore(store);
      return store.entries[input.providerId];
    }
    return null;
  }

  const evaluated = evaluateQuotaAlertState(providerName, nextQuotaRaw, alertSettings);
  const nextQuota: ProviderQuotaSnapshot = {
    ...nextQuotaRaw,
    status: evaluated.status,
  };

  const nextResult: ProviderFallbackCheckResult = existing
    ? {
        ...existing,
        quotaAvailable: computeQuotaAvailable(nextQuota),
        ...(updatedModelChecks ? { modelChecks: updatedModelChecks } : {}),
        quota: nextQuota,
        alertTriggered: evaluated.alertTriggered,
        alertSeverity: evaluated.alertSeverity,
        alertMessage: evaluated.alertMessage,
      }
    : {
        providerId: input.providerId,
        providerName,
        kind: 'custom',
        scope: 'primary',
        available: input.status >= 200 && input.status < 300,
        status: input.status >= 200 && input.status < 300 ? 'connected' : 'error',
        quotaAvailable: computeQuotaAvailable(nextQuota),
        probeMethod: 'models-and-message',
        latencyMs: null,
        modelCount: null,
        ...(updatedModelChecks ? { modelChecks: updatedModelChecks } : {}),
        message: isExhaustedResponse ? `HTTP ${input.status || 429}: квота / лимит исчерпаны` : 'Обновлено по заголовкам ответа',
        checkedAt: nowIso,
        quota: nextQuota,
        alertTriggered: evaluated.alertTriggered,
        alertSeverity: evaluated.alertSeverity,
        alertMessage: evaluated.alertMessage,
      };

  store.entries[input.providerId] = nextResult;
  persistCacheStore(store);

  if (evaluated.alertTriggered && evaluated.alertSeverity !== 'none' && evaluated.alertMessage) {
    maybeRecordQuotaJournalAlert(
      input.providerId,
      providerName,
      evaluated.alertSeverity,
      evaluated.alertMessage,
      alertSettings,
    );
  }

  return nextResult;
}

function findInternalProviderEntry(
  manifest: Awaited<ReturnType<typeof readInternalAppSettings>>,
  providerId: string,
  preferredScope?: 'primary' | 'subagent' | 'role_profile',
  preferredRoleId?: string,
): ResolvedProviderEntry | null {
  if (!manifest) return null;
  const primary = manifest.settings.freeProviders.find((item) => item.id === providerId);
  const subagent = manifest.settings.subagentConfig?.providers?.find((item) => item.id === providerId);
  const roleMatches: ResolvedProviderEntry[] = [];
  for (const [roleId, profile] of Object.entries(manifest.settings.subagentConfig?.providerProfilesByRole ?? {})) {
    const match = profile.providers.find((item) => item.id === providerId);
    if (match) roleMatches.push({ profile: match, scope: 'role_profile', roleId });
  }

  if (preferredScope === 'primary' && primary) return { profile: primary, scope: 'primary' };
  if (preferredScope === 'subagent' && subagent) return { profile: subagent, scope: 'subagent' };
  if (preferredScope === 'role_profile') {
    const exactRole = preferredRoleId
      ? roleMatches.find((item) => item.roleId === preferredRoleId)
      : roleMatches[0];
    if (exactRole) return exactRole;
  }

  if (primary) return { profile: primary, scope: 'primary' };
  if (subagent) return { profile: subagent, scope: 'subagent' };
  return roleMatches[0] ?? null;
}

async function probeChatCompletionMessage(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  isOpenRouterFree: boolean;
}): Promise<MessageProbeOutcome> {
  const checkedAt = new Date().toISOString();
  const startedAt = Date.now();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'HTTP-Referer': 'https://github.com/alexpikman/OneCoreAI',
    'X-Title': 'ONE CORE AI',
    'User-Agent': 'ONECOREAI/1.0',
  };
  if (input.apiKey) headers.Authorization = `Bearer ${input.apiKey}`;

  try {
    const res = await fetch(`${input.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 1,
        temperature: 0,
        stream: false,
      }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const bodyText = await res.text().catch(() => '');

    if (res.status === 404) {
      return {
        model: input.model,
        isSharedQuotaExhaustion: false,
        unsupportedEndpoint: true,
        check: {
          model: input.model,
          available: false,
          status: 'unsupported',
          latencyMs,
          httpStatus: 404,
          message: 'Endpoint /chat/completions вернул HTTP 404',
          checkedAt,
          quota: extractQuotaFromHeaders(res.headers, res.status, bodyText),
        },
      };
    }

    let parsed: {
      error?: string | {
        code?: number | string;
        message?: string;
        metadata?: { provider_code?: string; limit_source?: string; error_type?: string };
      };
      message?: string;
    } = {};
    try {
      if (bodyText.trim().startsWith('{')) {
        parsed = JSON.parse(bodyText) as typeof parsed;
      }
    } catch {
      // Non-JSON response body
    }

    const embeddedCodeRaw = typeof parsed.error === 'object' ? parsed.error?.code : undefined;
    const embeddedCode = typeof embeddedCodeRaw === 'number'
      ? embeddedCodeRaw
      : typeof embeddedCodeRaw === 'string' && /^\d{3}$/.test(embeddedCodeRaw)
        ? Number(embeddedCodeRaw)
        : NaN;
    const effectiveStatus = res.ok && parsed.error && Number.isFinite(embeddedCode) && embeddedCode >= 400
      ? embeddedCode
      : res.status;

    const rawErrorMessage = typeof parsed.error === 'string'
      ? parsed.error
      : parsed.error?.message ?? parsed.message ?? (!res.ok ? bodyText : '');
    const cleanErrorMessage = rawErrorMessage.replace(/\s+/g, ' ').trim().slice(0, 220);
    const metadata = typeof parsed.error === 'object' ? parsed.error?.metadata : undefined;
    const limitSource = metadata?.limit_source ?? '';
    const providerCode = metadata?.provider_code ?? '';
    const isProviderSpecific =
      res.headers.get('x-openrouter-error-origin') === 'provider' ||
      limitSource === 'upstream_provider_shared_pool' ||
      Boolean(providerCode);

    const combinedText = `${cleanErrorMessage} ${limitSource} ${metadata?.error_type ?? ''}`.trim();
    const isSharedDailyOrCredits =
      effectiveStatus === 402 ||
      /free-models-per-day|openrouter_free_tier_daily|insufficient_quota|insufficient[_\s-]*credits|credits?.*exhaust|exceeded your current quota|billing|payment required|no credits|credit limit|neurons.*exceeded|trial.*limit.*month/i.test(combinedText);
    const isRateLimit =
      !isSharedDailyOrCredits &&
      (effectiveStatus === 429 ||
        /free-models-per-min|openrouter_free_tier_per_minute|rate.?limit|too many requests|capacity|resource_exhausted|requests per (min|day)|tokens per (min|day)/i.test(combinedText));

    const headerQuota = extractQuotaFromHeaders(res.headers, effectiveStatus, combinedText || cleanErrorMessage);

    if (!res.ok || parsed.error) {
      const status: ProviderModelFallbackCheck['status'] = isSharedDailyOrCredits
        ? 'exhausted'
        : isRateLimit
          ? 'rate_limited'
          : 'error';
      const fallbackQuota: ProviderQuotaSnapshot | null = headerQuota ?? (
        isSharedDailyOrCredits || isRateLimit
          ? {
              supported: true,
              source: 'chat-probe',
              status: 'exhausted',
              label:
                effectiveStatus === 402
                  ? 'Кредиты / квота исчерпаны (HTTP 402)'
                  : isSharedDailyOrCredits
                    ? 'Дневная квота исчерпана'
                    : `Лимит запросов модели (HTTP ${effectiveStatus || 429})`,
              detail: cleanErrorMessage || `Тестовое сообщение вернуло HTTP ${effectiveStatus}.`,
              remainingPercent: 0,
              remainingValue: 0,
              limitValue: null,
              unit: 'requests',
              updatedAt: checkedAt,
            }
          : null
      );

      return {
        model: input.model,
        isSharedQuotaExhaustion:
          (isSharedDailyOrCredits && !isProviderSpecific) ||
          (input.isOpenRouterFree && !isProviderSpecific && /free-models-per-(day|min)/i.test(combinedText)),
        unsupportedEndpoint: false,
        check: {
          model: input.model,
          available: false,
          status,
          latencyMs,
          httpStatus: effectiveStatus || res.status,
          message: cleanErrorMessage || `HTTP ${effectiveStatus || res.status}`,
          checkedAt,
          quota: fallbackQuota,
        },
      };
    }

    const successQuota: ProviderQuotaSnapshot = headerQuota ?? {
      supported: true,
      source: 'chat-probe',
      status: 'ok',
      label: 'Тест сообщения пройден (HTTP 200)',
      detail: `Ответ модели получен за ${latencyMs} мс; числовые заголовки лимита не переданы.`,
      remainingPercent: null,
      remainingValue: null,
      limitValue: null,
      unit: 'none',
      updatedAt: checkedAt,
    };

    const quotaExhaustedByHeader = successQuota.status === 'exhausted';
    return {
      model: input.model,
      isSharedQuotaExhaustion: false,
      unsupportedEndpoint: false,
      check: {
        model: input.model,
        available: !quotaExhaustedByHeader,
        status: quotaExhaustedByHeader ? 'exhausted' : 'available',
        latencyMs,
        httpStatus: res.status,
        message: `Тест сообщения: OK (${latencyMs} мс)`,
        checkedAt,
        quota: successQuota,
      },
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    return {
      model: input.model,
      isSharedQuotaExhaustion: false,
      unsupportedEndpoint: false,
      check: {
        model: input.model,
        available: false,
        status: 'error',
        latencyMs,
        httpStatus: null,
        message: err instanceof Error ? err.message : 'Ошибка отправки тестового сообщения',
        checkedAt,
        quota: null,
      },
    };
  }
}

function mergeProviderQuotaWithMessageProbes(
  apiQuota: ProviderQuotaSnapshot,
  outcomes: MessageProbeOutcome[],
): ProviderQuotaSnapshot {
  const realOutcomes = outcomes.filter((item) => !item.unsupportedEndpoint);
  if (realOutcomes.length === 0) {
    return apiQuota;
  }

  const okOutcome = realOutcomes.find((item) => item.check.available);
  const exhaustedOutcomes = realOutcomes.filter(
    (item) => item.check.status === 'exhausted' || item.check.status === 'rate_limited',
  );

  if (!okOutcome && exhaustedOutcomes.length > 0) {
    const primaryFailure = exhaustedOutcomes[0];
    const failureQuota = primaryFailure.check.quota;
    const probeDetail = `Тест сообщения (${primaryFailure.model}): HTTP ${primaryFailure.check.httpStatus ?? 429} · ${primaryFailure.check.message}`;

    if (apiQuota.supported && (apiQuota.source === 'openrouter-api' || apiQuota.source === 'deepseek-api')) {
      const mergedDetails = [
        probeDetail,
        apiQuota.detail && apiQuota.detail !== probeDetail ? apiQuota.detail : '',
      ].filter(Boolean).join(' · ');
      return {
        ...apiQuota,
        supported: true,
        status: 'exhausted',
        remainingPercent: 0,
        label:
          primaryFailure.check.httpStatus === 402
            ? 'Квота / кредиты исчерпаны (HTTP 402)'
            : `Квота исчерпана (${primaryFailure.check.quota?.label || `HTTP ${primaryFailure.check.httpStatus ?? 429}`})`,
        detail: mergedDetails,
        rateLimit: failureQuota?.rateLimit ?? apiQuota.rateLimit,
        updatedAt: primaryFailure.check.checkedAt,
      };
    }

    return failureQuota ?? {
      supported: true,
      source: 'chat-probe',
      status: 'exhausted',
      label: 'Квота исчерпана (по тесту сообщения)',
      detail: probeDetail,
      remainingPercent: 0,
      remainingValue: 0,
      limitValue: null,
      unit: 'requests',
      updatedAt: primaryFailure.check.checkedAt,
    };
  }

  if (okOutcome) {
    const okQuota = okOutcome.check.quota;
    if (apiQuota.source === 'openrouter-api' || apiQuota.source === 'deepseek-api') {
      const rateLimitDetail =
        okQuota?.source === 'rate-limit-headers' && okQuota.detail ? okQuota.detail : '';
      const probeDetail = `Тест сообщения (${okOutcome.model}): OK (${okOutcome.check.latencyMs ?? 0} мс)`;
      const combinedDetails = [
        probeDetail,
        rateLimitDetail,
        apiQuota.detail,
      ].filter(Boolean).join(' · ');
      return {
        ...apiQuota,
        detail: combinedDetails,
        ...(okQuota?.rateLimit ? { rateLimit: okQuota.rateLimit } : {}),
        updatedAt: okOutcome.check.checkedAt,
      };
    }

    if (okQuota && okQuota.source === 'rate-limit-headers') {
      return okQuota;
    }

    if (!apiQuota.supported || apiQuota.source === 'unsupported') {
      return okQuota ?? apiQuota;
    }

    if (okQuota) {
      return {
        ...apiQuota,
        detail: [
          `Тест сообщения (${okOutcome.model}): OK (${okOutcome.check.latencyMs ?? 0} мс)`,
          apiQuota.detail,
        ].filter(Boolean).join(' · '),
        updatedAt: okOutcome.check.checkedAt,
      };
    }
  }

  return apiQuota;
}

async function checkSingleResolvedEntry(
  entry: ResolvedProviderEntry,
  alertSettings: ProviderQuotaAlertSettings,
  options?: { model?: string; probeAllModels?: boolean },
): Promise<ProviderFallbackCheckResult> {
  const { profile, scope } = entry;
  const checkedAt = new Date().toISOString();
  const baseUrl = typeof profile.baseUrl === 'string' ? profile.baseUrl.trim().replace(/\/+$/, '') : '';
  const apiKey = typeof profile.apiKey === 'string' ? profile.apiKey.trim() : '';
  const store = getCacheStore();

  const finalize = (result: ProviderFallbackCheckResult): ProviderFallbackCheckResult => {
    const evaluated = evaluateQuotaAlertState(profile.name, result.quota, alertSettings);
    const nextQuota: ProviderQuotaSnapshot = {
      ...result.quota,
      status: evaluated.status,
    };
    const enriched: ProviderFallbackCheckResult = {
      ...result,
      quotaAvailable: computeQuotaAvailable(nextQuota),
      quota: nextQuota,
      alertTriggered: evaluated.alertTriggered,
      alertSeverity: evaluated.alertSeverity,
      alertMessage: evaluated.alertMessage,
    };
    store.entries[profile.id] = enriched;
    persistCacheStore(store);
    if (evaluated.alertTriggered && evaluated.alertSeverity !== 'none' && evaluated.alertMessage) {
      maybeRecordQuotaJournalAlert(
        profile.id,
        profile.name,
        evaluated.alertSeverity,
        evaluated.alertMessage,
        alertSettings,
      );
    }
    return enriched;
  };

  const requestedModel = options?.model?.trim() || '';
  const storedModelChecks = store.entries[profile.id]?.modelChecks;
  const withRequestedModelError = (
    errorMessage: string,
    status: ProviderModelFallbackCheck['status'] = 'error',
    httpStatus: number | null = null,
  ): Record<string, ProviderModelFallbackCheck> | undefined => {
    if (!requestedModel) return storedModelChecks;
    return {
      ...(storedModelChecks ?? {}),
      [requestedModel]: {
        model: requestedModel,
        available: false,
        status,
        latencyMs: null,
        httpStatus,
        message: errorMessage,
        checkedAt,
        quota: null,
      },
    };
  };

  if (profile.enabled === false) {
    const modelChecks = withRequestedModelError('Провайдер выключен в настройках');
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'disabled',
      probeMethod: 'none',
      latencyMs: null,
      modelCount: profile.availableModels.length || null,
      ...(modelChecks ? { modelChecks } : {}),
      message: 'Провайдер выключен в настройках',
      checkedAt,
      quota: profile.isLocal
        ? buildLocalUnlimitedQuotaSnapshot()
        : store.entries[profile.id]?.quota ??
          buildUnsupportedQuotaSnapshot('Провайдер выключен', 'Включите провайдер для проверки квоты.', 'unavailable'),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  if (profile.kind === 'llama-cpp') {
    const llamaStatus = getLlamaCppStatus();
    const localModels = listLocalModels().models.filter((item) => item.status === 'ready');
    const startedAt = Date.now();
    let pingOk = false;
    if (baseUrl) {
      try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          const pingRes = await fetch(`${baseUrl}/models`, {
            headers: { Accept: 'application/json' },
            signal: AbortSignal.timeout(2_500),
          });
          pingOk = pingRes.ok;
        }
      } catch {
        pingOk = false;
      }
    }
    const available = pingOk || llamaStatus.status === 'ready';
    const latencyMs = pingOk ? Math.max(1, Date.now() - startedAt) : null;
    const modelNames = localModels.map((item) => item.name);
    let modelChecks: Record<string, ProviderModelFallbackCheck> | undefined = storedModelChecks;
    if (requestedModel) {
      if (baseUrl && available) {
        const outcome = await probeChatCompletionMessage({
          baseUrl,
          apiKey,
          model: requestedModel,
          isOpenRouterFree: false,
        });
        modelChecks = { ...(modelChecks ?? {}), [requestedModel]: outcome.check };
      } else {
        modelChecks = withRequestedModelError(
          `llama-server не запущен (статус: ${llamaStatus.status})`,
        );
      }
    }
    const message = available
      ? `llama-server готов (локальных GGUF: ${localModels.length})`
      : `llama-server в статусе «${llamaStatus.status}» (локальных GGUF: ${localModels.length})`;
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available,
      status: available ? 'connected' : 'error',
      probeMethod: requestedModel && available ? 'models-and-message' : 'local-runtime',
      latencyMs,
      modelCount: localModels.length,
      models: modelNames.slice(0, 60),
      ...(modelChecks ? { modelChecks } : {}),
      message,
      checkedAt,
      quota: buildLocalUnlimitedQuotaSnapshot(),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  if (!baseUrl) {
    const modelChecks = withRequestedModelError('Не указан baseUrl провайдера');
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'error',
      probeMethod: 'none',
      latencyMs: null,
      modelCount: null,
      ...(modelChecks ? { modelChecks } : {}),
      message: 'Не указан baseUrl провайдера',
      checkedAt,
      quota: profile.isLocal
        ? buildLocalUnlimitedQuotaSnapshot()
        : buildUnsupportedQuotaSnapshot('Не задан URL', 'Укажите корректный HTTP/HTTPS Base URL.', 'unavailable'),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  if (/(?:YOUR_ACCOUNT_ID|<ACCOUNT_ID>)/i.test(baseUrl)) {
    const msg = 'Укажите ваш Account ID в Base URL провайдера';
    const modelChecks = withRequestedModelError(msg);
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'unconfigured',
      probeMethod: 'none',
      latencyMs: null,
      modelCount: profile.availableModels.length || null,
      ...(modelChecks ? { modelChecks } : {}),
      message: msg,
      checkedAt,
      quota: buildUnsupportedQuotaSnapshot('Не задан Account ID', 'Замените YOUR_ACCOUNT_ID в Base URL и добавьте API Token.', 'unavailable'),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('protocol');
    }
  } catch {
    const modelChecks = withRequestedModelError('Некорректный формат baseUrl');
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'error',
      probeMethod: 'none',
      latencyMs: null,
      modelCount: null,
      ...(modelChecks ? { modelChecks } : {}),
      message: 'Некорректный формат baseUrl',
      checkedAt,
      quota: buildUnsupportedQuotaSnapshot('Некорректный URL', 'Base URL должен начинаться с http:// или https://.', 'unavailable'),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  if (profile.requiresKey && profile.kind !== 'custom' && !apiKey) {
    const msg = 'Требуется API-ключ провайдера (не настроен)';
    const modelChecks = withRequestedModelError(msg);
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'unconfigured',
      probeMethod: 'none',
      latencyMs: null,
      modelCount: profile.availableModels.length || null,
      ...(modelChecks ? { modelChecks } : {}),
      message: msg,
      checkedAt,
      quota: buildUnsupportedQuotaSnapshot('Нет API-ключа', 'Укажите API-ключ провайдера для проверки доступности и квоты.', 'unavailable'),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': 'ONECOREAI/1.0',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const startedAt = Date.now();
  let available = false;
  let status: ProviderFallbackCheckResult['status'] = 'error';
  let latencyMs: number | null = null;
  let modelCount: number | null = null;
  let models: string[] | undefined;
  let message = '';
  let headerQuota: ProviderQuotaSnapshot | null = null;
  let modelsHttpStatus: number | null = null;

  try {
    const modelsRes = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    modelsHttpStatus = modelsRes.status;
    latencyMs = Math.max(1, Date.now() - startedAt);
    headerQuota = extractQuotaFromHeaders(
      modelsRes.headers,
      modelsRes.status,
      modelsRes.ok ? '' : `HTTP ${modelsRes.status}`,
    );

    if (modelsRes.ok) {
      available = true;
      status = 'connected';
      const payload = (await modelsRes.json()) as {
        data?: Array<{ id?: string; pricing?: { prompt?: string; completion?: string } }>;
      };
      let list = (payload.data ?? []).filter((item) => typeof item.id === 'string' && item.id.trim().length > 0);
      if (profile.kind === 'openrouter-free') {
        list = list.filter(
          (item) => item.id?.endsWith(':free') || (item.pricing?.prompt === '0' && item.pricing?.completion === '0'),
        );
      }
      models = list.map((item) => item.id as string).slice(0, 60);
      modelCount = models.length;
      message = `Доступен (${latencyMs} мс, моделей: ${modelCount})`;
    } else {
      status = 'error';
      message = `Провайдер вернул HTTP ${modelsRes.status} на /models`;
    }
  } catch (err) {
    latencyMs = Math.max(1, Date.now() - startedAt);
    status = 'error';
    const rawMsg = err instanceof Error ? err.message : 'Сервер провайдера недоступен';
    message =
      rawMsg.includes('fetch failed') || rawMsg.includes('ECONNREFUSED')
        ? `Сервер ${baseUrl} недоступен или не запущен`
        : rawMsg;
  }

  let quota: ProviderQuotaSnapshot;
  if (profile.isLocal) {
    quota = buildLocalUnlimitedQuotaSnapshot();
  } else if (isOpenRouterProfile(profile) && apiKey) {
    quota = await probeOpenRouterQuota(baseUrl, apiKey, headerQuota);
  } else if (isDeepSeekProfile(profile) && apiKey) {
    quota = await probeDeepSeekQuota(baseUrl, apiKey);
  } else if (headerQuota) {
    quota = headerQuota;
  } else if (store.entries[profile.id]?.quota.source === 'rate-limit-headers') {
    quota = store.entries[profile.id].quota;
  } else {
    quota = buildUnsupportedQuotaSnapshot(
      'API квоты не поддерживается',
      available
        ? 'Этот провайдер не отдаёт отдельный баланс; лимиты проверяются тестовым сообщением и в чате.'
        : 'Сервер недоступен; данные квоты не получены.',
      available ? 'unknown' : 'unavailable',
    );
  }

  let probeMethod: ProviderFallbackCheckResult['probeMethod'] = available ? 'models-only' : 'none';
  const mergedModels = models && models.length > 0
    ? mergeDiscoveredProviderModels(profile, models).availableModels
    : getOrderedProviderModels(profile);
  const enabledModels = getEnabledFallbackModels({
    ...profile,
    availableModels: mergedModels,
  });

  const existingModelChecks: Record<string, ProviderModelFallbackCheck> = {
    ...(store.entries[profile.id]?.modelChecks ?? {}),
  };
  const probeOutcomes: MessageProbeOutcome[] = [];

  const shouldProbeMessages =
    (!profile.isLocal && (available || modelsHttpStatus === 404 || Boolean(requestedModel) || Boolean(options?.probeAllModels))) ||
    (profile.isLocal && Boolean(requestedModel));

  if (shouldProbeMessages) {
    const fallbackTargets = enabledModels.length > 0
      ? enabledModels
      : [profile.selectedModel?.trim() || mergedModels[0] || ''].filter(Boolean);
    const probeTargets = requestedModel
      ? [requestedModel]
      : options?.probeAllModels
        ? fallbackTargets.slice(0, 12)
        : fallbackTargets.slice(0, 3);

    for (let i = 0; i < probeTargets.length; i += 1) {
      const targetModel = probeTargets[i];
      if (!targetModel) continue;
      const outcome = await probeChatCompletionMessage({
        baseUrl,
        apiKey,
        model: targetModel,
        isOpenRouterFree: isOpenRouterProfile(profile),
      });
      probeOutcomes.push(outcome);
      existingModelChecks[targetModel] = outcome.check;
      probeMethod = 'models-and-message';

      if (outcome.unsupportedEndpoint) {
        break;
      }

      if (!available && outcome.check.available && modelsHttpStatus === 404) {
        available = true;
        status = 'connected';
        message = `Доступен через /chat/completions (${outcome.check.latencyMs ?? latencyMs ?? 0} мс)`;
      }

      if (!options?.probeAllModels && !requestedModel) {
        if (outcome.check.available || outcome.isSharedQuotaExhaustion) {
          break;
        }
      } else if (options?.probeAllModels && outcome.isSharedQuotaExhaustion) {
        break;
      }
    }

    if (!profile.isLocal && probeOutcomes.some((item) => !item.unsupportedEndpoint)) {
      const shouldUpdateProviderQuota =
        !requestedModel ||
        requestedModel === fallbackTargets[0] ||
        requestedModel === profile.selectedModel?.trim() ||
        probeOutcomes.some((item) => item.isSharedQuotaExhaustion) ||
        !quota.supported;
      if (shouldUpdateProviderQuota) {
        quota = mergeProviderQuotaWithMessageProbes(quota, probeOutcomes);
      }
      const firstRealOutcome = probeOutcomes.find((item) => !item.unsupportedEndpoint);
      const anyOkOutcome = probeOutcomes.find((item) => !item.unsupportedEndpoint && item.check.available);
      if (available && firstRealOutcome) {
        if (anyOkOutcome) {
          message = `${message} · тест сообщения (${anyOkOutcome.model}): OK`;
        } else if (firstRealOutcome.check.status === 'exhausted' || firstRealOutcome.check.status === 'rate_limited') {
          message = `${message} · тест сообщения (${firstRealOutcome.model}): лимит/квота исчерпаны (HTTP ${firstRealOutcome.check.httpStatus ?? 429})`;
        }
      }
    }
  }

  return finalize({
    providerId: profile.id,
    providerName: profile.name,
    kind: profile.kind,
    scope,
    available,
    status,
    probeMethod,
    latencyMs,
    modelCount,
    ...(models ? { models } : {}),
    ...(Object.keys(existingModelChecks).length > 0 ? { modelChecks: existingModelChecks } : {}),
    message,
    checkedAt,
    quota,
    alertTriggered: false,
    alertSeverity: 'none',
    alertMessage: null,
  });
}

export async function checkSingleFallbackProvider(
  providerId: string,
  options?: {
    scope?: 'primary' | 'subagent' | 'role_profile';
    roleId?: string;
    model?: string;
    probeAllModels?: boolean;
  },
): Promise<ProviderFallbackCheckResult | null> {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId)) return null;
  const manifest = await readInternalAppSettings();
  if (!manifest) return null;
  const entry = findInternalProviderEntry(manifest, providerId, options?.scope, options?.roleId);
  if (!entry) return null;
  const alertSettings = readProviderQuotaAlertSettings();
  return checkSingleResolvedEntry(entry, alertSettings, {
    model: options?.model,
    probeAllModels: options?.probeAllModels,
  });
}

export async function checkAllFallbackProviders(
  requestedIds?: string[],
  options?: { probeAllModels?: boolean },
): Promise<ProviderFallbackCheckResult[]> {
  const manifest = await readInternalAppSettings();
  if (!manifest) return [];

  const byId = new Map<string, ResolvedProviderEntry>();
  for (const profile of manifest.settings.freeProviders ?? []) {
    if (!byId.has(profile.id)) byId.set(profile.id, { profile, scope: 'primary' });
  }
  for (const profile of manifest.settings.subagentConfig?.providers ?? []) {
    if (!byId.has(profile.id)) byId.set(profile.id, { profile, scope: 'subagent' });
  }
  for (const [roleId, roleProfile] of Object.entries(manifest.settings.subagentConfig?.providerProfilesByRole ?? {})) {
    for (const profile of roleProfile.providers ?? []) {
      if (!byId.has(profile.id)) byId.set(profile.id, { profile, scope: 'role_profile', roleId });
    }
  }

  const orderSource =
    Array.isArray(requestedIds) && requestedIds.length > 0
      ? requestedIds
      : Array.isArray(manifest.settings.providerFallbackOrder)
        ? manifest.settings.providerFallbackOrder
        : [];

  const queue: ResolvedProviderEntry[] = [];
  const seen = new Set<string>();
  for (const id of orderSource) {
    const entry = byId.get(id);
    if (entry && !seen.has(id)) {
      seen.add(id);
      queue.push(entry);
    }
  }
  if (!Array.isArray(requestedIds) || requestedIds.length === 0) {
    for (const [id, entry] of byId.entries()) {
      if (!seen.has(id)) {
        seen.add(id);
        queue.push(entry);
      }
    }
  }

  const alertSettings = readProviderQuotaAlertSettings();
  const results: ProviderFallbackCheckResult[] = [];
  let cursor = 0;

  const workers = Array.from({ length: Math.min(CHECK_ALL_CONCURRENCY, Math.max(1, queue.length)) }, async () => {
    while (cursor < queue.length) {
      const idx = cursor++;
      const item = queue[idx];
      if (!item) break;
      const checked = await checkSingleResolvedEntry(item, alertSettings, {
        probeAllModels: options?.probeAllModels,
      });
      results[idx] = checked;
    }
  });

  await Promise.all(workers);
  return results.filter(Boolean);
}
