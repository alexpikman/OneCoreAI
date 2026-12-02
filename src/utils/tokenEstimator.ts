import type { TokenBudgetSettings } from '../types/onecore';

export const DEFAULT_TOKEN_BUDGET: TokenBudgetSettings = {
  responseReserveTokens: 2048,
  maxHistoryMessages: 16,
  maxInitialContextChars: 12000,
  autoCompactOnOverflow: true,
};

export const CONTEXT_WINDOW_PRESETS = [8192, 16384, 32768, 65536, 131072, 262144] as const;

export function normalizeTokenBudget(value: unknown): TokenBudgetSettings {
  const input = value && typeof value === 'object' ? (value as Partial<TokenBudgetSettings>) : {};
  const bounded = (candidate: unknown, fallback: number, min: number, max: number) =>
    typeof candidate === 'number' && Number.isInteger(candidate)
      ? Math.max(min, Math.min(max, candidate))
      : fallback;

  return {
    responseReserveTokens: bounded(
      input.responseReserveTokens,
      DEFAULT_TOKEN_BUDGET.responseReserveTokens,
      512,
      32768,
    ),
    maxHistoryMessages: bounded(
      input.maxHistoryMessages,
      DEFAULT_TOKEN_BUDGET.maxHistoryMessages,
      0,
      40,
    ),
    maxInitialContextChars: bounded(
      input.maxInitialContextChars,
      DEFAULT_TOKEN_BUDGET.maxInitialContextChars,
      1000,
      48000,
    ),
    autoCompactOnOverflow:
      typeof input.autoCompactOnOverflow === 'boolean'
        ? input.autoCompactOnOverflow
        : DEFAULT_TOKEN_BUDGET.autoCompactOnOverflow,
  };
}

/**
 * Estimates BPE token count for mixed Russian/Unicode prose and code/JSON.
 * Cyrillic and Unicode characters tokenize denser (~1.6 chars/token) than ASCII (~3.5 chars/token).
 */
export function estimateTextTokens(text: string | null | undefined): number {
  if (!text) return 0;
  let asciiCount = 0;
  let nonAsciiCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) <= 0x7f) {
      asciiCount += 1;
    } else {
      nonAsciiCount += 1;
    }
  }
  return Math.ceil(asciiCount / 3.5 + nonAsciiCount / 1.6);
}

export function estimateChatMessagesTokens(
  messages: Array<{ role: string; content: string | null | undefined }>,
  toolSchemaTokens = 0,
): number {
  let total = Math.max(0, toolSchemaTokens);
  for (const msg of messages) {
    total += 4;
    if (msg.content) {
      total += estimateTextTokens(msg.content);
    }
  }
  return total;
}

export interface ParsedContextExceededError {
  isContextExceeded: boolean;
  nPromptTokens: number | null;
  nCtx: number | null;
}

export function parseContextExceededError(rawError: string): ParsedContextExceededError {
  if (!rawError) {
    return { isContextExceeded: false, nPromptTokens: null, nCtx: null };
  }

  let nPromptTokens: number | null = null;
  let nCtx: number | null = null;

  try {
    const parsed = JSON.parse(rawError) as {
      error?: {
        type?: unknown;
        code?: unknown;
        message?: unknown;
        n_prompt_tokens?: unknown;
        n_ctx?: unknown;
      };
      n_prompt_tokens?: unknown;
      n_ctx?: unknown;
    };
    const errObj = parsed.error;
    if (typeof errObj?.n_prompt_tokens === 'number' && Number.isFinite(errObj.n_prompt_tokens)) {
      nPromptTokens = errObj.n_prompt_tokens;
    } else if (typeof parsed.n_prompt_tokens === 'number' && Number.isFinite(parsed.n_prompt_tokens)) {
      nPromptTokens = parsed.n_prompt_tokens;
    }
    if (typeof errObj?.n_ctx === 'number' && Number.isFinite(errObj.n_ctx)) {
      nCtx = errObj.n_ctx;
    } else if (typeof parsed.n_ctx === 'number' && Number.isFinite(parsed.n_ctx)) {
      nCtx = parsed.n_ctx;
    }
  } catch {
    // Plain text or partial JSON error; fall through to regex matching.
  }

  const promptMatch =
    rawError.match(/request\s*\((\d+)\s*tokens\)/i) ??
    rawError.match(/"n_prompt_tokens"\s*:\s*(\d+)/i) ??
    rawError.match(/resulted in\s*(\d+)\s*tokens/i);
  if (nPromptTokens === null && promptMatch) {
    nPromptTokens = Number(promptMatch[1]);
  }

  const ctxMatch =
    rawError.match(/available context size\s*\((\d+)\s*tokens\)/i) ??
    rawError.match(/"n_ctx"\s*:\s*(\d+)/i) ??
    rawError.match(/maximum context length is\s*(\d+)\s*tokens/i);
  if (nCtx === null && ctxMatch) {
    nCtx = Number(ctxMatch[1]);
  }

  const isContextExceeded =
    /exceed_context_size_error|exceeds the available context size|context_length_exceeded|maximum context length/i.test(
      rawError,
    ) ||
    (nPromptTokens !== null && nCtx !== null && nPromptTokens > nCtx);

  return {
    isContextExceeded,
    nPromptTokens: nPromptTokens !== null && Number.isFinite(nPromptTokens) ? nPromptTokens : null,
    nCtx: nCtx !== null && Number.isFinite(nCtx) ? nCtx : null,
  };
}

export function recommendContextSize(neededTokens: number): number {
  for (const preset of CONTEXT_WINDOW_PRESETS) {
    if (preset >= neededTokens) return preset;
  }
  return 262144;
}
