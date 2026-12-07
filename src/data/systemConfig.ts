export interface SystemConfig {
  providerRequestTimeoutMs: number;
  providerStreamIdleTimeoutMs: number;
  agentOperationTimeoutMs: number;
  modelFallbackAttempts: number;
  maxToolRounds: number;
  maxToolCalls: number;
  toolExecutionTimeoutMs: number;
  unlimited: {
    providerRequestTimeoutMs: boolean;
    providerStreamIdleTimeoutMs: boolean;
    agentOperationTimeoutMs: boolean;
    modelFallbackAttempts: boolean;
    maxToolRounds: boolean;
    maxToolCalls: boolean;
    toolExecutionTimeoutMs: boolean;
  };
}

export const DEFAULT_SYSTEM_CONFIG: SystemConfig = {
  providerRequestTimeoutMs: 30000,
  providerStreamIdleTimeoutMs: 60000,
  agentOperationTimeoutMs: 300000,
  modelFallbackAttempts: 5,
  maxToolRounds: 6,
  maxToolCalls: 12,
  toolExecutionTimeoutMs: 30000,
  unlimited: {
    providerRequestTimeoutMs: false,
    providerStreamIdleTimeoutMs: false,
    agentOperationTimeoutMs: false,
    modelFallbackAttempts: false,
    maxToolRounds: false,
    maxToolCalls: false,
    toolExecutionTimeoutMs: false,
  },
};

export function normalizeSystemConfig(value: unknown): SystemConfig {
  const input = value && typeof value === 'object' ? value as Partial<SystemConfig> : {};
  const bounded = (candidate: unknown, fallback: number, min: number, max: number) =>
    typeof candidate === 'number' && Number.isInteger(candidate)
      ? Math.max(min, Math.min(max, candidate))
      : fallback;
  return {
    providerRequestTimeoutMs: bounded(input.providerRequestTimeoutMs, DEFAULT_SYSTEM_CONFIG.providerRequestTimeoutMs, 1000, 300000),
    providerStreamIdleTimeoutMs: bounded(input.providerStreamIdleTimeoutMs, DEFAULT_SYSTEM_CONFIG.providerStreamIdleTimeoutMs, 1000, 300000),
    agentOperationTimeoutMs: bounded(input.agentOperationTimeoutMs, DEFAULT_SYSTEM_CONFIG.agentOperationTimeoutMs, 5000, 600000),
    modelFallbackAttempts: bounded(input.modelFallbackAttempts, DEFAULT_SYSTEM_CONFIG.modelFallbackAttempts, 1, 10),
    maxToolRounds: bounded(input.maxToolRounds, DEFAULT_SYSTEM_CONFIG.maxToolRounds, 1, 20),
    maxToolCalls: bounded(input.maxToolCalls, DEFAULT_SYSTEM_CONFIG.maxToolCalls, 1, 100),
    toolExecutionTimeoutMs: bounded(input.toolExecutionTimeoutMs, DEFAULT_SYSTEM_CONFIG.toolExecutionTimeoutMs, 1000, 600000),
    unlimited: {
      providerRequestTimeoutMs: input.unlimited?.providerRequestTimeoutMs === true,
      providerStreamIdleTimeoutMs: input.unlimited?.providerStreamIdleTimeoutMs === true,
      agentOperationTimeoutMs: input.unlimited?.agentOperationTimeoutMs === true,
      modelFallbackAttempts: input.unlimited?.modelFallbackAttempts === true,
      maxToolRounds: input.unlimited?.maxToolRounds === true,
      maxToolCalls: input.unlimited?.maxToolCalls === true,
      toolExecutionTimeoutMs: input.unlimited?.toolExecutionTimeoutMs === true,
    },
  };
}
