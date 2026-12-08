import type { AgentJournalEvent } from '../types/onecore';
import { apiFetch } from './apiFetch';

export interface AgentJournalStreamOptions {
  onEvent: (event: AgentJournalEvent) => void;
  onConnectionChange?: (connected: boolean) => void;
  onReconnectSync?: () => void | Promise<void>;
  url?: string;
}

const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function connectAgentJournalStream(options: AgentJournalStreamOptions): () => void {
  const controller = new AbortController();
  const streamUrl = options.url ?? '/api/agent-journal/stream';
  let stopped = false;

  const runLoop = async () => {
    let reconnectAttempt = 0;
    let hasConnectedOnce = false;

    while (!stopped && !controller.signal.aborted) {
      try {
        const response = await apiFetch(streamUrl, { signal: controller.signal });
        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status}`);
        }

        if (stopped || controller.signal.aborted) break;

        options.onConnectionChange?.(true);
        if (hasConnectedOnce && options.onReconnectSync) {
          void Promise.resolve(options.onReconnectSync()).catch(() => undefined);
        }
        hasConnectedOnce = true;
        reconnectAttempt = 0;

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        try {
          while (!stopped && !controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? '';
            for (const block of blocks) {
              const dataLines = block
                .split(/\r?\n/)
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trimStart());
              if (dataLines.length === 0) continue;
              const rawPayload = dataLines.join('\n').trim();
              if (!rawPayload) continue;
              try {
                const parsed = JSON.parse(rawPayload) as AgentJournalEvent;
                if (parsed && typeof parsed.id === 'string') {
                  options.onEvent(parsed);
                }
              } catch {
                // Ignore malformed SSE frames and keep stream alive.
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
      } catch {
        // Fall through to reconnect backoff unless aborted.
      }

      if (stopped || controller.signal.aborted) break;
      options.onConnectionChange?.(false);
      const delayMs =
        RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)] ?? 10000;
      reconnectAttempt += 1;
      await waitWithAbort(delayMs, controller.signal);
    }
  };

  void runLoop();

  return () => {
    stopped = true;
    controller.abort();
  };
}
