export type LlamaFlashAttnMode = 'default' | 'auto' | 'on' | 'off';
export type LlamaKvCacheType = 'default' | 'f16' | 'q8_0' | 'q4_0';
export type LlamaReasoningFormat = 'default' | 'none' | 'deepseek';

export interface LlamaOptimizationSettings {
  // 1. Параметры запуска llama-server (CLI)
  parallelSlots: number | null;
  flashAttn: LlamaFlashAttnMode;
  kvCacheTypeK: LlamaKvCacheType;
  kvCacheTypeV: LlamaKvCacheType;
  batchSize: number | null;
  ubatchSize: number | null;
  threads: number | null;
  reasoningFormat: LlamaReasoningFormat;

  // 2. Генерация, таймауты и запросы
  cachePrompt: boolean;
  disableThinking: boolean;
  showReasoningProgress: boolean;
  maxOutputTokensCap: number | null;
  requestTimeoutMs: number;
  enableFallbackOnTimeout: boolean;
  sampleSlotsPerRequest: boolean;
  repeatPenalty: number;
  repeatLastN: number;
  presencePenalty: number;
  frequencyPenalty: number;
  topP: number | null;
  minP: number | null;
  antiLoopEnabled: boolean;

  // 3. Контекст, промпт и маршрутизация
  compactPromptForLocal: boolean;
  preferDirectChatForGeneralQuestions: boolean;
  skipMandatoryResearcherSubagent: boolean;
  includeSkillsInLocalPrompt: boolean;
  includeKnowledgeCatalogInLocalPrompt: boolean;

  // 4. Производительность backend и I/O
  persistStreamDeltasToHub: boolean;
  skipModelRouterWhenExplicit: boolean;
  hardwareCacheTtlSeconds: number;
  llamaChecksCacheTtlSeconds: number;
  journalPersistDebounceMs: number;

  // 5. Диагностика и предупреждения
  warnOnCpuOrPartialOffload: boolean;
}

export const DEFAULT_LLAMA_OPTIMIZATION_SETTINGS: LlamaOptimizationSettings = {
  parallelSlots: 1,
  flashAttn: 'default',
  kvCacheTypeK: 'default',
  kvCacheTypeV: 'default',
  batchSize: null,
  ubatchSize: null,
  threads: null,
  reasoningFormat: 'default',

  cachePrompt: true,
  disableThinking: false,
  showReasoningProgress: true,
  maxOutputTokensCap: 2048,
  requestTimeoutMs: 120_000,
  enableFallbackOnTimeout: false,
  sampleSlotsPerRequest: false,
  repeatPenalty: 1.12,
  repeatLastN: 256,
  presencePenalty: 0.15,
  frequencyPenalty: 0.1,
  topP: 0.9,
  minP: 0.05,
  antiLoopEnabled: true,

  compactPromptForLocal: true,
  preferDirectChatForGeneralQuestions: true,
  skipMandatoryResearcherSubagent: true,
  includeSkillsInLocalPrompt: false,
  includeKnowledgeCatalogInLocalPrompt: false,

  persistStreamDeltasToHub: false,
  skipModelRouterWhenExplicit: true,
  hardwareCacheTtlSeconds: 30,
  llamaChecksCacheTtlSeconds: 30,
  journalPersistDebounceMs: 250,

  warnOnCpuOrPartialOffload: true,
};

export const LLAMA_OPTIMIZATION_PRESETS: Record<
  'speed' | 'balanced' | 'full-agent',
  { label: string; description: string; patch: Partial<LlamaOptimizationSettings> }
> = {
  speed: {
    label: 'Макс. скорость',
    description: 'Минимум prefill и VRAM, один слот, выключен thinking, быстрый прямой чат и отключение лишнего I/O.',
    patch: {
      parallelSlots: 1,
      flashAttn: 'auto',
      kvCacheTypeK: 'q8_0',
      kvCacheTypeV: 'q8_0',
      batchSize: 1024,
      ubatchSize: 512,
      reasoningFormat: 'none',
      cachePrompt: true,
      disableThinking: true,
      showReasoningProgress: true,
      maxOutputTokensCap: 1024,
      requestTimeoutMs: 180_000,
      enableFallbackOnTimeout: false,
      sampleSlotsPerRequest: false,
      repeatPenalty: 1.12,
      repeatLastN: 256,
      presencePenalty: 0.15,
      frequencyPenalty: 0.1,
      topP: 0.9,
      minP: 0.05,
      antiLoopEnabled: true,
      compactPromptForLocal: true,
      preferDirectChatForGeneralQuestions: true,
      skipMandatoryResearcherSubagent: true,
      includeSkillsInLocalPrompt: false,
      includeKnowledgeCatalogInLocalPrompt: false,
      persistStreamDeltasToHub: false,
      skipModelRouterWhenExplicit: true,
      hardwareCacheTtlSeconds: 60,
      llamaChecksCacheTtlSeconds: 60,
      journalPersistDebounceMs: 500,
      warnOnCpuOrPartialOffload: true,
    },
  },
  balanced: {
    label: 'Баланс (рекомендуется)',
    description: 'Оптимизированы I/O, кэши, промпт и таймауты, при этом сохранены безопасные флаги запуска.',
    patch: { ...DEFAULT_LLAMA_OPTIMIZATION_SETTINGS },
  },
  'full-agent': {
    label: 'Полный агент',
    description: 'Включает навыки, каталог знаний, обязательного исследователя и запись дельт в HUB (медленнее локально).',
    patch: {
      parallelSlots: null,
      flashAttn: 'default',
      kvCacheTypeK: 'default',
      kvCacheTypeV: 'default',
      batchSize: null,
      ubatchSize: null,
      threads: null,
      reasoningFormat: 'default',
      cachePrompt: true,
      disableThinking: false,
      showReasoningProgress: true,
      maxOutputTokensCap: null,
      requestTimeoutMs: 180_000,
      enableFallbackOnTimeout: true,
      sampleSlotsPerRequest: true,
      repeatPenalty: 1.08,
      repeatLastN: 256,
      presencePenalty: 0.1,
      frequencyPenalty: 0.05,
      topP: 0.9,
      minP: 0.05,
      antiLoopEnabled: true,
      compactPromptForLocal: false,
      preferDirectChatForGeneralQuestions: false,
      skipMandatoryResearcherSubagent: false,
      includeSkillsInLocalPrompt: true,
      includeKnowledgeCatalogInLocalPrompt: true,
      persistStreamDeltasToHub: true,
      skipModelRouterWhenExplicit: false,
      hardwareCacheTtlSeconds: 0,
      llamaChecksCacheTtlSeconds: 0,
      journalPersistDebounceMs: 0,
      warnOnCpuOrPartialOffload: true,
    },
  },
};

const FLASH_ATTN_MODES = new Set<LlamaFlashAttnMode>(['default', 'auto', 'on', 'off']);
const KV_CACHE_TYPES = new Set<LlamaKvCacheType>(['default', 'f16', 'q8_0', 'q4_0']);
const REASONING_FORMATS = new Set<LlamaReasoningFormat>(['default', 'none', 'deepseek']);

function clampIntOrNull(value: unknown, min: number, max: number, fallback: number | null): number | null {
  if (value === null) return null;
  if (value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.max(min, Math.min(max, num)) * 1000) / 1000;
}

function clampFloatOrNull(value: unknown, min: number, max: number, fallback: number | null): number | null {
  if (value === null) return null;
  if (value === undefined || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.max(min, Math.min(max, num)) * 1000) / 1000;
}

export function normalizeLlamaOptimizationSettings(
  raw?: Partial<LlamaOptimizationSettings> | null,
): LlamaOptimizationSettings {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_LLAMA_OPTIMIZATION_SETTINGS;
  return {
    parallelSlots: clampIntOrNull(src.parallelSlots, 1, 16, d.parallelSlots),
    flashAttn: FLASH_ATTN_MODES.has(src.flashAttn as LlamaFlashAttnMode)
      ? (src.flashAttn as LlamaFlashAttnMode)
      : d.flashAttn,
    kvCacheTypeK: KV_CACHE_TYPES.has(src.kvCacheTypeK as LlamaKvCacheType)
      ? (src.kvCacheTypeK as LlamaKvCacheType)
      : d.kvCacheTypeK,
    kvCacheTypeV: KV_CACHE_TYPES.has(src.kvCacheTypeV as LlamaKvCacheType)
      ? (src.kvCacheTypeV as LlamaKvCacheType)
      : d.kvCacheTypeV,
    batchSize: clampIntOrNull(src.batchSize, 64, 16384, d.batchSize),
    ubatchSize: clampIntOrNull(src.ubatchSize, 32, 8192, d.ubatchSize),
    threads: clampIntOrNull(src.threads, 1, 256, d.threads),
    reasoningFormat: REASONING_FORMATS.has(src.reasoningFormat as LlamaReasoningFormat)
      ? (src.reasoningFormat as LlamaReasoningFormat)
      : d.reasoningFormat,

    cachePrompt: asBool(src.cachePrompt, d.cachePrompt),
    disableThinking: asBool(src.disableThinking, d.disableThinking),
    showReasoningProgress: asBool(src.showReasoningProgress, d.showReasoningProgress),
    maxOutputTokensCap: clampIntOrNull(src.maxOutputTokensCap, 128, 65536, d.maxOutputTokensCap),
    requestTimeoutMs: clampInt(src.requestTimeoutMs, 5000, 600_000, d.requestTimeoutMs),
    enableFallbackOnTimeout: asBool(src.enableFallbackOnTimeout, d.enableFallbackOnTimeout),
    sampleSlotsPerRequest: asBool(src.sampleSlotsPerRequest, d.sampleSlotsPerRequest),
    repeatPenalty: clampFloat(src.repeatPenalty, 1.0, 2.0, d.repeatPenalty),
    repeatLastN: clampInt(src.repeatLastN, 0, 2048, d.repeatLastN),
    presencePenalty: clampFloat(src.presencePenalty, 0.0, 2.0, d.presencePenalty),
    frequencyPenalty: clampFloat(src.frequencyPenalty, 0.0, 2.0, d.frequencyPenalty),
    topP: clampFloatOrNull(src.topP, 0.1, 1.0, d.topP),
    minP: clampFloatOrNull(src.minP, 0.0, 0.5, d.minP),
    antiLoopEnabled: asBool(src.antiLoopEnabled, d.antiLoopEnabled),

    compactPromptForLocal: asBool(src.compactPromptForLocal, d.compactPromptForLocal),
    preferDirectChatForGeneralQuestions: asBool(
      src.preferDirectChatForGeneralQuestions,
      d.preferDirectChatForGeneralQuestions,
    ),
    skipMandatoryResearcherSubagent: asBool(
      src.skipMandatoryResearcherSubagent,
      d.skipMandatoryResearcherSubagent,
    ),
    includeSkillsInLocalPrompt: asBool(src.includeSkillsInLocalPrompt, d.includeSkillsInLocalPrompt),
    includeKnowledgeCatalogInLocalPrompt: asBool(
      src.includeKnowledgeCatalogInLocalPrompt,
      d.includeKnowledgeCatalogInLocalPrompt,
    ),

    persistStreamDeltasToHub: asBool(src.persistStreamDeltasToHub, d.persistStreamDeltasToHub),
    skipModelRouterWhenExplicit: asBool(src.skipModelRouterWhenExplicit, d.skipModelRouterWhenExplicit),
    hardwareCacheTtlSeconds: clampInt(src.hardwareCacheTtlSeconds, 0, 600, d.hardwareCacheTtlSeconds),
    llamaChecksCacheTtlSeconds: clampInt(src.llamaChecksCacheTtlSeconds, 0, 600, d.llamaChecksCacheTtlSeconds),
    journalPersistDebounceMs: clampInt(src.journalPersistDebounceMs, 0, 5000, d.journalPersistDebounceMs),

    warnOnCpuOrPartialOffload: asBool(src.warnOnCpuOrPartialOffload, d.warnOnCpuOrPartialOffload),
  };
}

export function previewLlamaOptimizationArgs(opt: LlamaOptimizationSettings): string[] {
  const args: string[] = [];
  if (opt.parallelSlots !== null) args.push('--parallel', String(opt.parallelSlots));
  if (opt.flashAttn !== 'default') args.push('--flash-attn', opt.flashAttn);
  if (opt.kvCacheTypeK !== 'default') args.push('--cache-type-k', opt.kvCacheTypeK);
  if (opt.kvCacheTypeV !== 'default') args.push('--cache-type-v', opt.kvCacheTypeV);
  if (opt.batchSize !== null) args.push('--batch-size', String(opt.batchSize));
  if (opt.ubatchSize !== null) args.push('--ubatch-size', String(opt.ubatchSize));
  if (opt.threads !== null) args.push('--threads', String(opt.threads));
  if (opt.reasoningFormat !== 'default') args.push('--reasoning-format', opt.reasoningFormat);
  return args;
}

export function hasLlamaLaunchOptimizationDiff(
  a: LlamaOptimizationSettings,
  b: LlamaOptimizationSettings,
): boolean {
  return (
    a.parallelSlots !== b.parallelSlots ||
    a.flashAttn !== b.flashAttn ||
    a.kvCacheTypeK !== b.kvCacheTypeK ||
    a.kvCacheTypeV !== b.kvCacheTypeV ||
    a.batchSize !== b.batchSize ||
    a.ubatchSize !== b.ubatchSize ||
    a.threads !== b.threads ||
    a.reasoningFormat !== b.reasoningFormat
  );
}

/**
 * Builds anti-repetition sampling fields sent in llama-server /v1/chat/completions requests.
 */
export function buildLlamaSamplingBody(opt: LlamaOptimizationSettings): Record<string, number> {
  const body: Record<string, number> = {};
  if (opt.repeatPenalty > 1.0) body.repeat_penalty = opt.repeatPenalty;
  if (opt.repeatLastN > 0) body.repeat_last_n = opt.repeatLastN;
  if (opt.presencePenalty > 0) body.presence_penalty = opt.presencePenalty;
  if (opt.frequencyPenalty > 0) body.frequency_penalty = opt.frequencyPenalty;
  if (opt.topP !== null && opt.topP < 1.0) body.top_p = opt.topP;
  if (opt.minP !== null && opt.minP > 0) body.min_p = opt.minP;
  return body;
}
