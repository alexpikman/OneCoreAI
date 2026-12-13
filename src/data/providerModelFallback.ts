import type { FreeProviderProfile, ProviderQuotaSnapshot } from '../types/onecore';

type ProviderModelsShape = Pick<
  FreeProviderProfile,
  'selectedModel' | 'availableModels' | 'fallbackModelOrder' | 'disabledFallbackModels'
>;

function normalizeModelList(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function getOrderedProviderModels(
  profile: Pick<ProviderModelsShape, 'selectedModel' | 'availableModels' | 'fallbackModelOrder'>,
): string[] {
  const configuredOrder = normalizeModelList(profile.fallbackModelOrder);
  const available = normalizeModelList(profile.availableModels);
  const selected = typeof profile.selectedModel === 'string' ? profile.selectedModel.trim() : '';

  const result: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (model: string) => {
    if (!model || seen.has(model)) return;
    seen.add(model);
    result.push(model);
  };

  if (configuredOrder.length > 0) {
    for (const model of configuredOrder) pushUnique(model);
    if (selected) pushUnique(selected);
    for (const model of available) pushUnique(model);
  } else {
    if (selected) pushUnique(selected);
    for (const model of available) pushUnique(model);
  }

  return result;
}

export function isModelEnabledForFallback(
  profile: Pick<ProviderModelsShape, 'disabledFallbackModels'>,
  modelName: string,
): boolean {
  const target = modelName.trim();
  if (!target) return false;
  if (!Array.isArray(profile.disabledFallbackModels)) return true;
  return !profile.disabledFallbackModels.includes(target);
}

export function getEnabledFallbackModels(profile: ProviderModelsShape): string[] {
  return getOrderedProviderModels(profile).filter((model) => isModelEnabledForFallback(profile, model));
}

export function mergeDiscoveredProviderModels(
  profile: Pick<ProviderModelsShape, 'selectedModel' | 'availableModels' | 'fallbackModelOrder'>,
  discoveredModels: string[],
): {
  availableModels: string[];
  fallbackModelOrder: string[];
  selectedModel: string;
} {
  const normalizedDiscovered = normalizeModelList(discoveredModels);
  if (normalizedDiscovered.length === 0) {
    const existing = getOrderedProviderModels(profile);
    return {
      availableModels: normalizeModelList(profile.availableModels),
      fallbackModelOrder: existing,
      selectedModel: profile.selectedModel?.trim() || existing[0] || '',
    };
  }

  const discoveredSet = new Set(normalizedDiscovered);
  const existingOrder = getOrderedProviderModels(profile);
  const selected = typeof profile.selectedModel === 'string' ? profile.selectedModel.trim() : '';

  const mergedOrder: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (model: string) => {
    if (!model || seen.has(model)) return;
    seen.add(model);
    mergedOrder.push(model);
  };

  for (const model of existingOrder) {
    if (discoveredSet.has(model) || model === selected) {
      pushUnique(model);
    }
  }
  for (const model of normalizedDiscovered) {
    pushUnique(model);
  }

  const nextSelected = selected && (discoveredSet.has(selected) || existingOrder.includes(selected))
    ? selected
    : (mergedOrder[0] ?? normalizedDiscovered[0] ?? '');

  return {
    availableModels: mergedOrder,
    fallbackModelOrder: mergedOrder,
    selectedModel: nextSelected,
  };
}

export function computeQuotaAvailable(quota: Pick<ProviderQuotaSnapshot, 'status'> | null | undefined): boolean | null {
  if (!quota) return null;
  if (quota.status === 'exhausted' || quota.status === 'unavailable') return false;
  if (quota.status === 'ok' || quota.status === 'warning' || quota.status === 'unlimited') return true;
  return null;
}
