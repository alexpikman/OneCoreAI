import type { FreeProviderProfile } from '../types/onecore';

export interface DocumentedModelQuotaSpec {
  isFree: boolean;
  rpm?: string;
  rpd?: string;
  tpm?: string;
  tpd?: string;
  monthly?: string;
  concurrency?: string;
  summary: string;
  note?: string;
  docsUrl?: string;
}

function getHostnameSafe(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function isModelFreeOnProvider(
  provider: Pick<FreeProviderProfile, 'kind' | 'isLocal' | 'baseUrl'>,
  modelName: string,
): boolean {
  const normalized = modelName.trim().toLowerCase();
  if (!normalized) return false;
  if (provider.isLocal) return true;

  const host = getHostnameSafe(provider.baseUrl);

  if (provider.kind === 'openrouter-free' || host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
    return normalized === 'openrouter/free' || normalized.endsWith(':free');
  }

  if (provider.kind === 'groq-free' || host === 'api.groq.com') {
    return true;
  }

  if (provider.kind === 'gemini-free' || host === 'generativelanguage.googleapis.com') {
    if (/(^|[-/])(pro|carbon|neon|imagen|veo)([-]|$)/i.test(normalized)) {
      return false;
    }
    return /(flash|hydrogen|gemma|learnlm)/i.test(normalized);
  }

  if (provider.kind === 'sambanova-free' || host === 'api.sambanova.ai') {
    return true;
  }

  if (provider.kind === 'nvidia-nim' || host === 'integrate.api.nvidia.com') {
    return true;
  }

  if (provider.kind === 'cohere-free' || host === 'api.cohere.ai' || host === 'api.cohere.com') {
    return true;
  }

  if (provider.kind === 'zhipu-free' || host === 'open.bigmodel.cn' || host === 'api.z.ai') {
    return /flash/i.test(normalized);
  }

  if (provider.kind === 'mistral-free' || host === 'api.mistral.ai') {
    return !/(large|medium|ocr|embed|moderation)/i.test(normalized) || normalized.includes('small') || normalized.includes('codestral') || normalized.includes('nemo');
  }

  if (provider.kind === 'cerebras-free' || host === 'api.cerebras.ai') {
    return true;
  }

  if (provider.kind === 'cloudflare-ai' || host === 'api.cloudflare.com') {
    return true;
  }

  return false;
}

export function isProviderFreeTier(
  provider: Pick<FreeProviderProfile, 'kind' | 'isLocal' | 'baseUrl'>,
): boolean {
  if (provider.isLocal) return true;
  const host = getHostnameSafe(provider.baseUrl);
  return (
    provider.kind === 'openrouter-free' ||
    provider.kind === 'groq-free' ||
    provider.kind === 'gemini-free' ||
    provider.kind === 'sambanova-free' ||
    provider.kind === 'nvidia-nim' ||
    provider.kind === 'cohere-free' ||
    provider.kind === 'zhipu-free' ||
    provider.kind === 'mistral-free' ||
    provider.kind === 'cerebras-free' ||
    provider.kind === 'cloudflare-ai' ||
    host === 'openrouter.ai' ||
    host === 'api.groq.com' ||
    host === 'generativelanguage.googleapis.com' ||
    host === 'api.sambanova.ai' ||
    host === 'integrate.api.nvidia.com' ||
    host === 'api.cohere.ai' ||
    host === 'open.bigmodel.cn'
  );
}

const GROQ_MODEL_QUOTAS: Record<string, DocumentedModelQuotaSpec> = {
  'openai/gpt-oss-120b': {
    isFree: true,
    rpm: '30 RPM',
    rpd: '1 000 RPD',
    tpm: '8 000 TPM',
    tpd: '200 000 TPD',
    summary: '30 RPM · 1 000 RPD · 8 000 TPM · 200 000 TPD',
    note: 'Лимит организации Groq Free для модели',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
  },
  'openai/gpt-oss-20b': {
    isFree: true,
    rpm: '30 RPM',
    rpd: '1 000 RPD',
    tpm: '8 000 TPM',
    tpd: '200 000 TPD',
    summary: '30 RPM · 1 000 RPD · 8 000 TPM · 200 000 TPD',
    note: 'Лимит организации Groq Free для модели',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
  },
  'qwen/qwen3.8-27b': {
    isFree: true,
    rpm: '30 RPM',
    rpd: '1 000 RPD',
    tpm: '8 000 TPM',
    tpd: '200 000 TPD',
    summary: '30 RPM · 1 000 RPD · 8 000 TPM · 200 000 TPD',
    note: 'Лимит организации Groq Free для модели',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
  },
  'openai/gpt-oss-safeguard-20b': {
    isFree: true,
    rpm: '3 RPM',
    rpd: '1 000 RPD',
    tpm: '2 000 TPM',
    tpd: '200 000 TPD',
    summary: '3 RPM · 1 000 RPD · 2 000 TPM · 200 000 TPD',
    note: 'Safety-классификатор Groq Free',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
  },
  'llama-3.3-70b-versatile': {
    isFree: true,
    rpm: 'Зависит от плана',
    summary: 'Квота зависит от уровня аккаунта Groq (живые лимиты в заголовках)',
    note: 'Часть ключей переведена на корпоративный доступ',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
  },
  'llama-3.1-8b-instant': {
    isFree: true,
    rpm: 'Зависит от плана',
    summary: 'Квота зависит от уровня аккаунта Groq (живые лимиты в заголовках)',
    note: 'Часть ключей переведена на корпоративный доступ',
    docsUrl: 'https://console.groq.com/docs/rate-limits',
  },
};

const SAMBANOVA_MODEL_QUOTAS: Record<string, DocumentedModelQuotaSpec> = {
  'gpt-oss-120b': {
    isFree: true,
    rpm: '20 RPM',
    rpd: '20 RPD',
    tpd: '200 000 TPD',
    summary: '20 RPM · 20 RPD · 200 000 TPD (Free Tier без карты)',
    note: 'Контекст 128K; оценка и разработка',
    docsUrl: 'https://docs.sambanova.ai/',
  },
  'gemma-4-31b-it': {
    isFree: true,
    rpm: '20 RPM',
    rpd: '20 RPD',
    tpd: '200 000 TPD',
    summary: '20 RPM · 20 RPD · 200 000 TPD (Free Tier без карты)',
    note: 'Контекст 128K; текст и изображения',
    docsUrl: 'https://docs.sambanova.ai/',
  },
};

const CEREBRAS_MODEL_QUOTAS: Record<string, DocumentedModelQuotaSpec> = {
  'gpt-oss-120b': {
    isFree: true,
    rpm: '15–30 RPM',
    tpm: '30K–60K TPM',
    tpd: 'до 1 000 000 TPD',
    summary: '15–30 RPM · 30K–60K TPM · до 1 000 000 TPD (Free Trial)',
    note: 'Промо-кредиты $5 после верификации карты в Cloud Console',
    docsUrl: 'https://inference-docs.cerebras.ai/',
  },
  'qwen-3.8-27b': {
    isFree: true,
    rpm: '15–30 RPM',
    tpm: '30K–60K TPM',
    tpd: 'до 1 000 000 TPD',
    summary: '15–30 RPM · 30K–60K TPM · до 1 000 000 TPD (Free Trial)',
    note: 'Промо-кредиты $5 после верификации карты в Cloud Console',
    docsUrl: 'https://inference-docs.cerebras.ai/',
  },
  'inkling-2-small': {
    isFree: true,
    rpm: '15 RPM',
    tpm: '30 000 TPM',
    tpd: '1 000 000 TPD',
    summary: '15 RPM · 30 000 TPM · 1 000 000 TPD (Free Trial)',
    docsUrl: 'https://inference-docs.cerebras.ai/',
  },
};

export function getDocumentedModelQuotaSpec(
  provider: Pick<FreeProviderProfile, 'kind' | 'isLocal' | 'baseUrl'>,
  modelName: string,
): DocumentedModelQuotaSpec | null {
  const normalized = modelName.trim().toLowerCase();
  if (!normalized) return null;

  if (provider.isLocal) {
    return {
      isFree: true,
      summary: 'Без облачных квот (ограничено только ресурсами вашего ПК)',
    };
  }

  const host = getHostnameSafe(provider.baseUrl);

  if (provider.kind === 'openrouter-free' || host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
    if (normalized === 'openrouter/free' || normalized.endsWith(':free')) {
      return {
        isFree: true,
        rpm: '20 RPM',
        rpd: '50 RPD (<$10) / 1 000 RPD (≥$10)',
        summary: '20 RPM · 50 RPD (или 1 000 RPD при покупке ≥$10) · сброс 00:00 UTC',
        note: 'Общий пул аккаунта на все :free модели OpenRouter',
        docsUrl: 'https://openrouter.ai/docs/api/reference/limits',
      };
    }
    return null;
  }

  if (provider.kind === 'groq-free' || host === 'api.groq.com') {
    if (GROQ_MODEL_QUOTAS[normalized]) {
      return GROQ_MODEL_QUOTAS[normalized];
    }
    if (normalized.includes('whisper')) {
      return {
        isFree: true,
        rpm: '20 RPM',
        rpd: '2 000 RPD',
        summary: '20 RPM · 2 000 RPD · 7 200 сек/ч · 28 800 сек/день',
        docsUrl: 'https://console.groq.com/docs/rate-limits',
      };
    }
    return {
      isFree: true,
      summary: 'Квота Groq Free задаётся на модель (проверьте тестом заголовки x-ratelimit-*)',
      docsUrl: 'https://console.groq.com/settings/limits',
    };
  }

  if (provider.kind === 'gemini-free' || host === 'generativelanguage.googleapis.com') {
    if (/(^|[-/])(pro|carbon|neon|imagen|veo)([-]|$)/i.test(normalized)) {
      return {
        isFree: false,
        summary: 'Платная модель или жёсткий лимит; бесплатный тариф AI Studio — только для Flash / Hydrogen',
        docsUrl: 'https://ai.google.dev/gemini-api/docs/rate-limits',
      };
    }
    return {
      isFree: true,
      summary: 'Free Tier на проект в Google AI Studio (ориентир Flash ~10–15 RPM · 250K+ TPM; сброс 00:00 PT)',
      note: 'Точные значения квоты для вашего проекта видны в aistudio.google.com',
      docsUrl: 'https://ai.google.dev/gemini-api/docs/rate-limits',
    };
  }

  if (provider.kind === 'sambanova-free' || host === 'api.sambanova.ai') {
    if (SAMBANOVA_MODEL_QUOTAS[normalized]) {
      return SAMBANOVA_MODEL_QUOTAS[normalized];
    }
    return {
      isFree: true,
      rpm: '20 RPM',
      rpd: '20 RPD',
      tpd: '200 000 TPD',
      summary: '20 RPM · 20 RPD · 200 000 TPD (Free Tier без привязки карты)',
      docsUrl: 'https://docs.sambanova.ai/',
    };
  }

  if (provider.kind === 'nvidia-nim' || host === 'integrate.api.nvidia.com') {
    return {
      isFree: true,
      rpm: '~40 RPM',
      summary: '~40 RPM динамический лимит NVIDIA Developer (без карты, некоммерческое тестирование)',
      docsUrl: 'https://build.nvidia.com/',
    };
  }

  if (provider.kind === 'cohere-free' || host === 'api.cohere.ai' || host === 'api.cohere.com') {
    return {
      isFree: true,
      rpm: '20 RPM',
      monthly: '1 000 вызовов/мес.',
      summary: '20 RPM · 1 000 вызовов/мес. (общий лимит Trial-ключа, без карты)',
      docsUrl: 'https://docs.cohere.com/docs/rate-limits',
    };
  }

  if (provider.kind === 'zhipu-free' || host === 'open.bigmodel.cn' || host === 'api.z.ai') {
    if (/flash/i.test(normalized)) {
      return {
        isFree: true,
        rpd: 'до 1 000 RPD',
        concurrency: '1–3 паралл.',
        summary: '$0/токен · до 1 000 RPD · 1–3 одновременных запроса',
        docsUrl: 'https://open.bigmodel.cn/',
      };
    }
    return {
      isFree: false,
      summary: 'Модель не из бесплатной Flash-линейки (тарифицируется по балансу BigModel)',
    };
  }

  if (provider.kind === 'mistral-free' || host === 'api.mistral.ai') {
    return {
      isFree: true,
      rpm: '~1 RPS (~30 RPM)',
      summary: 'Тариф Experiment: ~1 RPS (~30 RPM); в части аккаунтов требуется биллинг',
      docsUrl: 'https://docs.mistral.ai/',
    };
  }

  if (provider.kind === 'cerebras-free' || host === 'api.cerebras.ai') {
    if (CEREBRAS_MODEL_QUOTAS[normalized]) {
      return CEREBRAS_MODEL_QUOTAS[normalized];
    }
    return {
      isFree: true,
      rpm: '15–30 RPM',
      tpm: '30K–60K TPM',
      tpd: 'до 1 000 000 TPD',
      summary: '15–30 RPM · 30K–60K TPM · до 1 000 000 TPD (Free Trial)',
      docsUrl: 'https://inference-docs.cerebras.ai/',
    };
  }

  if (provider.kind === 'cloudflare-ai' || host === 'api.cloudflare.com') {
    return {
      isFree: true,
      rpd: '10 000 Neurons/день',
      summary: '10 000 Neurons/день бесплатно (сброс 00:00 UTC, без автосписаний на Free-плане)',
      docsUrl: 'https://developers.cloudflare.com/workers-ai/platform/limits/',
    };
  }

  return null;
}
