import path from 'node:path';
import type { FreeProviderProfile, ProviderFallbackCheckResult } from '../../src/types/onecore';
import {
  getOrderedProviderModels,
  isModelEnabledForFallback,
} from '../../src/data/providerModelFallback';
import { detectHardware, type HardwareProfile } from '../hardware';
import { getLlamaCppStatus, type LlamaCppRuntimeSnapshot } from '../llamaCppRuntime';
import { getModelMetrics, type ModelMetricsSnapshot } from '../modelMetrics';
import { listLocalModels, type ManagedModelRecord } from '../modelsManager';
import { getCachedFallbackCheckResults } from '../providerQuota';
import { readInternalAppSettings } from '../settingsManager';
import { resolveRoleContract, type ModelTier } from './roleContracts';

export type ModelRouterTaskType = 'analysis' | 'coding' | 'verification' | 'chat' | 'general';

export interface ModelRouteRequest {
  taskType?: ModelRouterTaskType;
  credentialScope?: 'primary' | 'subagent' | 'role_profile';
  roleId?: string;
  preferredProviderId?: string;
  preferredModel?: string;
  requiredContextTokens?: number;
  requiredCapabilities?: string[];
  allowFallback?: boolean;
}

export interface ModelRouteCandidatePublic {
  providerId: string;
  providerName: string;
  providerKind: FreeProviderProfile['kind'];
  scope: 'primary' | 'subagent' | 'role_profile';
  model: string;
  baseUrl: string;
  isLocal: boolean;
  secretConfigured: boolean;
  requiresKey: boolean;
  eligible: boolean;
  score: number;
  maxContextTokens: number | null;
  vramFit: 'fits-vram' | 'fits-ram' | 'too-heavy' | 'remote-or-unknown';
  capabilitySupport: Record<string, 'supported' | 'unsupported' | 'unknown'>;
  reasons: string[];
  warnings: string[];
}

export interface ModelRouteCandidateInternal extends ModelRouteCandidatePublic {
  apiKey: string;
  modelOrderIndex?: number;
  fallbackEnabled?: boolean;
  quotaExhausted?: boolean;
}

export interface ModelRouteResolutionPublic {
  ok: boolean;
  taskType: ModelRouterTaskType;
  roleId: string | null;
  selected: ModelRouteCandidatePublic | null;
  fallbacks: ModelRouteCandidatePublic[];
  candidates: ModelRouteCandidatePublic[];
  hardwareSummary: {
    recommendedBackend: HardwareProfile['recommendedBackend'];
    totalRamGb: number;
    freeRamGb: number;
    totalVramGb: number;
    freeVramGb: number;
    gpuDetected: boolean;
  };
  configuredContextSize: number;
  policyNotes: string[];
}

export interface ModelRouterOverview {
  hardwareSummary: ModelRouteResolutionPublic['hardwareSummary'];
  configuredContextSize: number;
  activeProviderId: string;
  llamaStatus: {
    status: LlamaCppRuntimeSnapshot['status'];
    modelId: string | null;
    baseUrl: string;
  };
  metrics: ModelMetricsSnapshot;
  availableModels: Array<{
    providerId: string;
    providerName: string;
    providerKind: FreeProviderProfile['kind'];
    model: string;
    isLocal: boolean;
    ready: boolean;
  }>;
  defaultRoute: ModelRouteResolutionPublic;
}

function matchLocalGgufRecord(
  provider: FreeProviderProfile,
  modelName: string,
  localModels: ManagedModelRecord[],
  modelsDir: string,
): ManagedModelRecord | undefined {
  if (provider.kind !== 'llama-cpp') return undefined;
  const target = modelName.trim();
  if (!target) return undefined;
  return localModels.find((m) => {
    const rel = path.relative(modelsDir, m.localPath).split(path.sep).join('/');
    return (
      m.id === target ||
      m.filename === target ||
      m.name === target ||
      rel === target
    );
  });
}

function sanitizeCandidatePublic(candidate: ModelRouteCandidateInternal): ModelRouteCandidatePublic {
  const { apiKey: _stripped, modelOrderIndex: _idx, fallbackEnabled: _fe, quotaExhausted: _qe, ...rest } = candidate;
  return rest;
}

function evaluateProviderCandidates(input: {
  providers: Array<{ profile: FreeProviderProfile; scope: 'primary' | 'subagent' | 'role_profile' }>;
  activeProviderId: string;
  taskType: ModelRouterTaskType;
  roleModelTier?: ModelTier;
  preferredProviderId?: string;
  preferredModel?: string;
  requiredContextTokens?: number;
  requiredCapabilities: string[];
  configuredContextSize: number;
  hardware: HardwareProfile;
  llamaStatus: LlamaCppRuntimeSnapshot;
  localModels: ManagedModelRecord[];
  modelsDir: string;
  cachedChecks?: Record<string, ProviderFallbackCheckResult>;
}): ModelRouteCandidateInternal[] {
  const seenKey = new Set<string>();
  const evaluated: ModelRouteCandidateInternal[] = [];

  for (const { profile, scope } of input.providers) {
    const baseUrl = typeof profile.baseUrl === 'string' ? profile.baseUrl.trim().replace(/\/+$/, '') : '';
    const orderedProviderModels = getOrderedProviderModels(profile);
    const modelOrderLookup = new Map(orderedProviderModels.map((name, idx) => [name, idx]));
    const candidateModels: string[] = [];
    if (
      input.preferredModel &&
      (!input.preferredProviderId || input.preferredProviderId === profile.id)
    ) {
      candidateModels.push(input.preferredModel.trim());
    }
    for (const m of orderedProviderModels) {
      candidateModels.push(m);
    }

    const uniqueModels = [...new Set(candidateModels)].slice(0, 12);
    if (uniqueModels.length === 0) {
      uniqueModels.push('');
    }

    const cachedProviderCheck = input.cachedChecks?.[profile.id];
    const providerQuotaExhausted =
      cachedProviderCheck?.quota?.status === 'exhausted' ||
      cachedProviderCheck?.quotaAvailable === false;

    for (const modelName of uniqueModels) {
      const dedupeKey = `${profile.id}::${modelName}`;
      if (seenKey.has(dedupeKey)) continue;
      seenKey.add(dedupeKey);

      const reasons: string[] = [];
      const warnings: string[] = [];
      let eligible = true;
      let score = 50;

      const fallbackEnabled = modelName ? isModelEnabledForFallback(profile, modelName) : true;
      const isExplicitlyRequested =
        Boolean(input.preferredModel && modelName === input.preferredModel.trim()) &&
        (!input.preferredProviderId || input.preferredProviderId === profile.id);
      const cachedModelCheck = modelName ? cachedProviderCheck?.modelChecks?.[modelName] : undefined;
      const modelQuotaExhausted =
        cachedModelCheck?.status === 'exhausted' ||
        cachedModelCheck?.status === 'rate_limited' ||
        cachedModelCheck?.quota?.status === 'exhausted';
      const quotaExhausted = modelQuotaExhausted || (
        cachedModelCheck ? false : providerQuotaExhausted
      );

      if (profile.enabled === false) {
        eligible = false;
        reasons.push('Провайдер отключён в настройках.');
      }

      if (!fallbackEnabled && !isExplicitlyRequested) {
        eligible = false;
        reasons.push('Модель отключена для автоматической замены в настройках Fallbacks.');
      }

      if (quotaExhausted) {
        warnings.push('По последней проверке квота модели или провайдера исчерпана.');
        score -= modelQuotaExhausted ? 45 : 35;
      }

      if (!baseUrl) {
        eligible = false;
        reasons.push('Не задан baseUrl провайдера.');
      } else {
        try {
          const parsed = new URL(baseUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            eligible = false;
            reasons.push(`Неподдерживаемый протокол URL: ${parsed.protocol}`);
          }
        } catch {
          eligible = false;
          reasons.push('Некорректный формат baseUrl.');
        }
      }

      const apiKey = typeof profile.apiKey === 'string' ? profile.apiKey.trim() : '';
      const secretConfigured = Boolean(apiKey || profile.secretConfigured);
      if (profile.requiresKey && !apiKey) {
        eligible = false;
        reasons.push('Требуется API-ключ провайдера (не настроен).');
      }

      if (!modelName) {
        eligible = false;
        reasons.push('Не выбрана модель и пуст список availableModels.');
      }

      const maxContextTokens =
        profile.kind === 'llama-cpp' ? input.configuredContextSize : null;
      if (
        typeof input.requiredContextTokens === 'number' &&
        input.requiredContextTokens > 0 &&
        maxContextTokens !== null &&
        input.requiredContextTokens > maxContextTokens
      ) {
        eligible = false;
        reasons.push(
          `Требуемый контекст (${input.requiredContextTokens}) превышает настроенный contextSize (${maxContextTokens}).`,
        );
      }

      let vramFit: ModelRouteCandidatePublic['vramFit'] = 'remote-or-unknown';
      if (profile.kind === 'llama-cpp' && modelName) {
        const matched = matchLocalGgufRecord(profile, modelName, input.localModels, input.modelsDir);
        if (matched) {
          if (matched.status !== 'ready') {
            eligible = false;
            reasons.push(`Локальная модель "${matched.name}" не в статусе ready (${matched.status}).`);
          }
          if (input.hardware.totalVramGb >= matched.minVramGb && matched.minVramGb > 0) {
            vramFit = 'fits-vram';
            score += 18;
            reasons.push(`Модель помещается в VRAM (${matched.minVramGb} <= ${input.hardware.totalVramGb} ГБ).`);
          } else if (input.hardware.ram.totalGb >= matched.minRamGb) {
            vramFit = 'fits-ram';
            score += 6;
            warnings.push(`Модель перейдёт в RAM/CPU (${matched.minRamGb} ГБ RAM из ${input.hardware.ram.totalGb} ГБ).`);
          } else {
            vramFit = 'too-heavy';
            eligible = false;
            reasons.push(
              `Недостаточно памяти для "${matched.name}": требуется ${matched.minVramGb} ГБ VRAM / ${matched.minRamGb} ГБ RAM.`,
            );
          }
        } else if (input.llamaStatus.status !== 'ready') {
          warnings.push(`Локальный llama-server сейчас в статусе ${input.llamaStatus.status}.`);
        }
        if (input.llamaStatus.status === 'ready') {
          score += 15;
          reasons.push('Локальный llama-server запущен и готов.');
        }
      }

      if (scope === 'role_profile') {
        score += 20;
        reasons.push('Профиль явно привязан к роли субагента.');
      } else if (profile.id === input.activeProviderId) {
        score += 12;
        reasons.push('Активный основной провайдер.');
      }

      if (input.preferredProviderId && input.preferredProviderId === profile.id) {
        score += 25;
        reasons.push('Совпадает с предпочтительным провайдером запроса.');
      }
      if (input.preferredModel && modelName === input.preferredModel.trim()) {
        score += 25;
        reasons.push('Совпадает с запрошенной моделью.');
      }

      // Task-type / role tier heuristics without fabricating capability assertions
      if (input.taskType === 'analysis' || input.taskType === 'verification' || input.roleModelTier === 'strong') {
        if (!profile.isLocal) {
          score += 6;
        }
        if (/coder|reason|r1|70b|72b|32b|sonnet|gpt-4|gpt-5|qwen.*32b/i.test(modelName)) {
          score += 8;
        }
      } else if (input.taskType === 'coding') {
        if (/coder|codellama|deepseek|qwen.*coder|sonnet/i.test(modelName)) {
          score += 10;
        }
      } else if (input.taskType === 'chat' && profile.isLocal) {
        score += 8;
      }

      if (modelName && modelName === profile.selectedModel) {
        score += 5;
      }

      const capabilitySupport: Record<string, 'supported' | 'unsupported' | 'unknown'> = {};
      for (const cap of input.requiredCapabilities) {
        if (cap === 'tool_calling' || cap === 'functionCalling') {
          capabilitySupport[cap] = profile.kind === 'openai-api' || profile.kind === 'deepseek-api'
            ? 'supported'
            : 'unknown';
        } else if (cap === 'local_execution') {
          capabilitySupport[cap] = profile.isLocal ? 'supported' : 'unsupported';
          if (!profile.isLocal) {
            eligible = false;
            reasons.push('Требуется локальное выполнение (local_execution), но провайдер внешний.');
          }
        } else {
          capabilitySupport[cap] = 'unknown';
        }
      }

      evaluated.push({
        providerId: profile.id,
        providerName: profile.name,
        providerKind: profile.kind,
        scope,
        model: modelName || '(not selected)',
        baseUrl,
        isLocal: profile.isLocal,
        secretConfigured,
        requiresKey: profile.requiresKey,
        eligible,
        score: eligible ? score : Math.min(score, 10),
        maxContextTokens,
        vramFit,
        capabilitySupport,
        reasons,
        warnings,
        apiKey,
        modelOrderIndex: modelName ? (modelOrderLookup.get(modelName) ?? 9999) : 9999,
        fallbackEnabled,
        quotaExhausted,
      });
    }
  }

  evaluated.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.score - a.score || a.providerId.localeCompare(b.providerId) || a.model.localeCompare(b.model);
  });

  return evaluated;
}

async function resolveModelRouteCore(request: ModelRouteRequest = {}): Promise<{
  taskType: ModelRouterTaskType;
  roleId: string | null;
  selected: ModelRouteCandidateInternal | null;
  fallbacks: ModelRouteCandidateInternal[];
  candidates: ModelRouteCandidateInternal[];
  hardwareSummary: ModelRouteResolutionPublic['hardwareSummary'];
  configuredContextSize: number;
  activeProviderId: string;
  llamaStatus: LlamaCppRuntimeSnapshot;
  policyNotes: string[];
}> {
  const taskType: ModelRouterTaskType = request.taskType ?? 'general';
  const roleId = request.roleId?.trim() || null;
  const requiredCapabilities = Array.isArray(request.requiredCapabilities)
    ? request.requiredCapabilities.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
    : [];

  const [manifest, hardware] = await Promise.all([
    readInternalAppSettings(),
    detectHardware(),
  ]);
  const llamaStatus = getLlamaCppStatus();
  const localModelsData = listLocalModels();
  const configuredContextSize = manifest?.settings.inferenceSettings?.contextSize ?? 16384;
  const activeProviderId = manifest?.settings.activeProviderId ?? '';

  const primaryKeyById = new Map(
    (manifest?.settings.freeProviders ?? []).map((p) => [p.id, p.apiKey]),
  );
  const subagentKeyById = new Map(
    (manifest?.settings.subagentConfig?.providers ?? []).map((p) => [p.id, p.apiKey]),
  );

  const providers: Array<{ profile: FreeProviderProfile; scope: 'primary' | 'subagent' | 'role_profile' }> = [];
  if ((!request.credentialScope || request.credentialScope === 'role_profile') && roleId && manifest?.settings.subagentConfig?.providerProfilesByRole?.[roleId]) {
    for (const p of manifest.settings.subagentConfig.providerProfilesByRole[roleId].providers ?? []) {
      const effectiveKey = p.apiKey?.trim()
        ? p.apiKey
        : (subagentKeyById.get(p.id)?.trim() ? subagentKeyById.get(p.id) : primaryKeyById.get(p.id)) ?? '';
      providers.push({
        profile: effectiveKey === p.apiKey ? p : { ...p, apiKey: effectiveKey },
        scope: 'role_profile',
      });
    }
  }
  if (!request.credentialScope || request.credentialScope === 'primary') {
    for (const p of manifest?.settings.freeProviders ?? []) {
      providers.push({ profile: p, scope: 'primary' });
    }
  }
  if (!request.credentialScope || request.credentialScope === 'subagent') {
    for (const p of manifest?.settings.subagentConfig?.providers ?? []) {
      const effectiveKey = p.apiKey?.trim() ? p.apiKey : primaryKeyById.get(p.id) ?? '';
      providers.push({
        profile: effectiveKey === p.apiKey ? p : { ...p, apiKey: effectiveKey },
        scope: 'subagent',
      });
    }
  }

  const roleContract = roleId ? resolveRoleContract(roleId) : undefined;
  const cachedChecks = getCachedFallbackCheckResults();
  const candidates = evaluateProviderCandidates({
    providers,
    activeProviderId,
    taskType,
    roleModelTier: roleContract?.modelTier,
    preferredProviderId: request.preferredProviderId,
    preferredModel: request.preferredModel,
    requiredContextTokens: request.requiredContextTokens,
    requiredCapabilities,
    configuredContextSize,
    hardware,
    llamaStatus,
    localModels: localModelsData.models,
    modelsDir: localModelsData.modelsDir,
    cachedChecks,
  });

  const fallbackOrder = Array.isArray(manifest?.settings.providerFallbackOrder)
    ? manifest.settings.providerFallbackOrder.filter((id): id is string => typeof id === 'string')
    : [...new Set([
        ...(manifest?.settings.freeProviders ?? []).map((provider) => provider.id),
        ...(manifest?.settings.subagentConfig?.providers ?? []).map((provider) => provider.id),
        ...Object.values(manifest?.settings.subagentConfig?.providerProfilesByRole ?? {}).flatMap((profile) =>
          (profile.providers ?? []).map((provider) => provider.id),
        ),
      ])];
  const fallbackPriority = new Map(fallbackOrder.map((id, index) => [id, index]));
  const primaryProviderId = request.preferredProviderId || activeProviderId;
  const requestedModelTrimmed = request.preferredModel?.trim() || '';
  const eligibleCandidates = candidates.filter((c) => c.eligible).sort((a, b) => {
    const aPreferred = primaryProviderId === a.providerId ? 0 : 1;
    const bPreferred = primaryProviderId === b.providerId ? 0 : 1;
    if (aPreferred !== bPreferred) return aPreferred - bPreferred;
    if (requestedModelTrimmed && a.providerId === b.providerId) {
      const aExact = a.model === requestedModelTrimmed ? 0 : 1;
      const bExact = b.model === requestedModelTrimmed ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
    }
    const aExhausted = a.quotaExhausted ? 1 : 0;
    const bExhausted = b.quotaExhausted ? 1 : 0;
    if (aExhausted !== bExhausted) return aExhausted - bExhausted;
    const aOrder = fallbackPriority.get(a.providerId) ?? Number.MAX_SAFE_INTEGER;
    const bOrder = fallbackPriority.get(b.providerId) ?? Number.MAX_SAFE_INTEGER;
    if (aOrder !== bOrder) return aOrder - bOrder;
    if (a.providerId === b.providerId) {
      const aModelIdx = a.modelOrderIndex ?? 9999;
      const bModelIdx = b.modelOrderIndex ?? 9999;
      if (aModelIdx !== bModelIdx) return aModelIdx - bModelIdx;
    }
    return b.score - a.score || a.providerId.localeCompare(b.providerId) || a.model.localeCompare(b.model);
  });
  const selected = eligibleCandidates[0] ?? null;
  const allowFallback = request.allowFallback !== false;
  const sameProviderFallbacks = selected
    ? eligibleCandidates.filter(
        (candidate) =>
          candidate.providerId === selected.providerId &&
          candidate.model !== selected.model &&
          candidate.fallbackEnabled !== false,
      )
    : [];
  const fallbackProviderIds = new Set<string>();
  const crossProviderFallbacks = selected
    ? eligibleCandidates.filter((candidate) => {
        if (
          candidate.providerId === selected.providerId ||
          fallbackProviderIds.has(candidate.providerId) ||
          candidate.fallbackEnabled === false
        ) {
          return false;
        }
        fallbackProviderIds.add(candidate.providerId);
        return true;
      })
    : [];
  const fallbacks = allowFallback
    ? [
        ...sameProviderFallbacks.slice(0, crossProviderFallbacks.length > 0 ? 1 : 4),
        ...crossProviderFallbacks.slice(0, 4),
        ...sameProviderFallbacks.slice(crossProviderFallbacks.length > 0 ? 1 : 4),
      ].slice(0, 4)
    : [];

  const policyNotes: string[] = [];
  if (!selected) {
    policyNotes.push('Ни один настроенный провайдер не прошёл проверку доступности, ключей, контекста и памяти.');
  } else {
    policyNotes.push(`Выбран основной маршрут ${selected.providerId}:${selected.model} (score=${selected.score}).`);
    if (fallbacks.length > 0) {
      policyNotes.push(`Подготовлено резервных маршрутов (cross-provider fallback): ${fallbacks.length}.`);
    }
  }

  return {
    taskType,
    roleId,
    selected,
    fallbacks,
    candidates,
    hardwareSummary: {
      recommendedBackend: hardware.recommendedBackend,
      totalRamGb: hardware.ram.totalGb,
      freeRamGb: hardware.ram.freeGb,
      totalVramGb: hardware.totalVramGb,
      freeVramGb: hardware.freeVramGb,
      gpuDetected: hardware.gpuDetected,
    },
    configuredContextSize,
    activeProviderId,
    llamaStatus,
    policyNotes,
  };
}

export async function resolveModelRoute(request: ModelRouteRequest = {}): Promise<ModelRouteResolutionPublic> {
  const core = await resolveModelRouteCore(request);
  return {
    ok: Boolean(core.selected),
    taskType: core.taskType,
    roleId: core.roleId,
    selected: core.selected ? sanitizeCandidatePublic(core.selected) : null,
    fallbacks: core.fallbacks.map(sanitizeCandidatePublic),
    candidates: core.candidates.map(sanitizeCandidatePublic),
    hardwareSummary: core.hardwareSummary,
    configuredContextSize: core.configuredContextSize,
    policyNotes: core.policyNotes,
  };
}

export async function resolveModelRouteWithSecrets(request: ModelRouteRequest = {}): Promise<{
  ok: boolean;
  selected: ModelRouteCandidateInternal | null;
  fallbacks: ModelRouteCandidateInternal[];
  candidates: ModelRouteCandidateInternal[];
  policyNotes: string[];
}> {
  const core = await resolveModelRouteCore(request);
  return {
    ok: Boolean(core.selected),
    selected: core.selected,
    fallbacks: core.fallbacks,
    candidates: core.candidates,
    policyNotes: core.policyNotes,
  };
}

export async function getModelRouterOverview(): Promise<ModelRouterOverview> {
  const core = await resolveModelRouteCore({ taskType: 'general' });
  const metrics = getModelMetrics();
  const seenModels = new Set<string>();
  const availableModels: ModelRouterOverview['availableModels'] = [];

  for (const c of core.candidates) {
    if (!c.model || c.model === '(not selected)') continue;
    const key = `${c.providerId}:${c.model}`;
    if (seenModels.has(key)) continue;
    seenModels.add(key);
    availableModels.push({
      providerId: c.providerId,
      providerName: c.providerName,
      providerKind: c.providerKind,
      model: c.model,
      isLocal: c.isLocal,
      ready: c.eligible,
    });
  }

  return {
    hardwareSummary: core.hardwareSummary,
    configuredContextSize: core.configuredContextSize,
    activeProviderId: core.activeProviderId,
    llamaStatus: {
      status: core.llamaStatus.status,
      modelId: core.llamaStatus.modelId,
      baseUrl: core.llamaStatus.baseUrl,
    },
    metrics,
    availableModels,
    defaultRoute: {
      ok: Boolean(core.selected),
      taskType: core.taskType,
      roleId: core.roleId,
      selected: core.selected ? sanitizeCandidatePublic(core.selected) : null,
      fallbacks: core.fallbacks.map(sanitizeCandidatePublic),
      candidates: core.candidates.map(sanitizeCandidatePublic),
      hardwareSummary: core.hardwareSummary,
      configuredContextSize: core.configuredContextSize,
      policyNotes: core.policyNotes,
    },
  };
}
