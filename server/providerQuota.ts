import fs from 'node:fs';
import path from 'node:path';
import type {
  FreeProviderProfile,
  ProviderFallbackCheckResult,
  ProviderQuotaAlertSettings,
  ProviderQuotaSnapshot,
} from '../src/types/onecore';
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
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit')) ??
    parseFiniteNonNegativeNumber(headers.get('ratelimit-limit'));
  const reqRemaining =
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-requests')) ??
    parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining')) ??
    parseFiniteNonNegativeNumber(headers.get('ratelimit-remaining'));
  const reqReset =
    headers.get('x-ratelimit-reset-requests') ??
    headers.get('x-ratelimit-reset') ??
    headers.get('ratelimit-reset') ??
    headers.get('retry-after');

  const tokLimit = parseFiniteNonNegativeNumber(headers.get('x-ratelimit-limit-tokens'));
  const tokRemaining = parseFiniteNonNegativeNumber(headers.get('x-ratelimit-remaining-tokens'));
  const tokReset = headers.get('x-ratelimit-reset-tokens');

  const isDailyFreeExhausted = /free-models-per-day|openrouter_free_tier_daily|quota exceeded|insufficient_quota/i.test(errorText);
  const hasHeaderMetrics =
    reqLimit !== null || reqRemaining !== null || tokLimit !== null || tokRemaining !== null;

  if (!hasHeaderMetrics && httpStatus !== 429 && !isDailyFreeExhausted) {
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

  if (httpStatus === 429 || isDailyFreeExhausted) {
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
    httpStatus === 429 || isDailyFreeExhausted
      ? 'Лимит запросов исчерпан (HTTP 429)'
      : remainingPercent !== null && remainingValue !== null && limitValue !== null
        ? `${Math.round(remainingPercent)}% (${remainingValue} / ${limitValue} ${unit === 'tokens' ? 'ток.' : 'запр.'})`
        : parts[0] || 'Получены заголовки лимитов';

  const detail =
    parts.length > 0
      ? parts.join(' · ')
      : isDailyFreeExhausted
        ? 'Провайдер сообщил об исчерпании квоты.'
        : 'Провайдер вернул HTTP 429 (превышен лимит запросов).';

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
    return {
      ...cached,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      quota: {
        ...cached.quota,
        status: evaluated.status,
      },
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
          : 'Нажмите «Проверить доступность» для опроса квоты и соединения.',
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
  headers: Headers;
  status: number;
  errorText?: string;
}): Promise<ProviderFallbackCheckResult | null> {
  if (!input.providerId) return null;
  const extracted = extractQuotaFromHeaders(input.headers, input.status, input.errorText);
  if (!extracted) return null;

  const store = getCacheStore();
  const existing = store.entries[input.providerId];
  const alertSettings = readProviderQuotaAlertSettings();
  const providerName = input.providerName || existing?.providerName || input.providerId;
  const evaluated = evaluateQuotaAlertState(providerName, extracted, alertSettings);

  const nextQuota: ProviderQuotaSnapshot = {
    ...extracted,
    status: evaluated.status,
  };

  const nextResult: ProviderFallbackCheckResult = existing
    ? {
        ...existing,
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
        latencyMs: null,
        modelCount: null,
        message: input.status === 429 ? 'HTTP 429: превышен лимит запросов' : 'Обновлено по заголовкам ответа',
        checkedAt: new Date().toISOString(),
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

async function checkSingleResolvedEntry(
  entry: ResolvedProviderEntry,
  alertSettings: ProviderQuotaAlertSettings,
): Promise<ProviderFallbackCheckResult> {
  const { profile, scope } = entry;
  const checkedAt = new Date().toISOString();
  const baseUrl = typeof profile.baseUrl === 'string' ? profile.baseUrl.trim().replace(/\/+$/, '') : '';
  const apiKey = typeof profile.apiKey === 'string' ? profile.apiKey.trim() : '';
  const store = getCacheStore();

  const finalize = (result: ProviderFallbackCheckResult): ProviderFallbackCheckResult => {
    const evaluated = evaluateQuotaAlertState(profile.name, result.quota, alertSettings);
    const enriched: ProviderFallbackCheckResult = {
      ...result,
      quota: {
        ...result.quota,
        status: evaluated.status,
      },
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

  if (profile.enabled === false) {
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'disabled',
      latencyMs: null,
      modelCount: profile.availableModels.length || null,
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
      latencyMs,
      modelCount: localModels.length,
      models: modelNames.slice(0, 60),
      message,
      checkedAt,
      quota: buildLocalUnlimitedQuotaSnapshot(),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  if (!baseUrl) {
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'error',
      latencyMs: null,
      modelCount: null,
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

  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('protocol');
    }
  } catch {
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'error',
      latencyMs: null,
      modelCount: null,
      message: 'Некорректный формат baseUrl',
      checkedAt,
      quota: buildUnsupportedQuotaSnapshot('Некорректный URL', 'Base URL должен начинаться с http:// или https://.', 'unavailable'),
      alertTriggered: false,
      alertSeverity: 'none',
      alertMessage: null,
    });
  }

  if (profile.requiresKey && profile.kind !== 'custom' && !apiKey) {
    return finalize({
      providerId: profile.id,
      providerName: profile.name,
      kind: profile.kind,
      scope,
      available: false,
      status: 'unconfigured',
      latencyMs: null,
      modelCount: profile.availableModels.length || null,
      message: 'Требуется API-ключ провайдера (не настроен)',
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

  try {
    const modelsRes = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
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
        ? 'Этот провайдер не отдаёт отдельный баланс; лимиты x-ratelimit обновятся при запросах в чат.'
        : 'Сервер недоступен; данные квоты не получены.',
      available ? 'unknown' : 'unavailable',
    );
  }

  return finalize({
    providerId: profile.id,
    providerName: profile.name,
    kind: profile.kind,
    scope,
    available,
    status,
    latencyMs,
    modelCount,
    ...(models ? { models } : {}),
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
  options?: { scope?: 'primary' | 'subagent' | 'role_profile'; roleId?: string },
): Promise<ProviderFallbackCheckResult | null> {
  if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(providerId)) return null;
  const manifest = await readInternalAppSettings();
  if (!manifest) return null;
  const entry = findInternalProviderEntry(manifest, providerId, options?.scope, options?.roleId);
  if (!entry) return null;
  const alertSettings = readProviderQuotaAlertSettings();
  return checkSingleResolvedEntry(entry, alertSettings);
}

export async function checkAllFallbackProviders(requestedIds?: string[]): Promise<ProviderFallbackCheckResult[]> {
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
      const checked = await checkSingleResolvedEntry(item, alertSettings);
      results[idx] = checked;
    }
  });

  await Promise.all(workers);
  return results.filter(Boolean);
}
