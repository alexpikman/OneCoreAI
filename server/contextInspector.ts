export interface ContextInspectorMessageSnapshot {
  role: string;
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: string;
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  estimatedTokens: number;
  contentChars: number;
}

export interface ContextInspectorSnapshot {
  version: 1;
  capturedAt: string;
  status: 'submitted' | 'response-received' | 'failed';
  operationId: string | null;
  sessionId: string | null;
  messageId: string | null;
  round: number;
  providerId: string | null;
  model: string;
  endpoint: string;
  requestBodyBytes: number;
  request: Record<string, unknown>;
  messages: ContextInspectorMessageSnapshot[];
  toolCount: number;
  counts: {
    messageTokensEstimate: number;
    toolSchemaTokensEstimate: number;
    promptTokensEstimate: number;
    promptTokensExact: number | null;
    exactTokenSource: 'provider-usage' | 'llama-timings' | null;
  };
  chatTemplate: {
    status: 'provider-managed';
    renderedPromptAvailable: false;
    note: string;
  };
  response?: {
    httpStatus?: number;
    promptTokens?: number | null;
    requestId?: string | null;
  };
}

let latestSnapshot: ContextInspectorSnapshot | null = null;

export function recordLatestContextInspectorSnapshot(snapshot: ContextInspectorSnapshot): void {
  latestSnapshot = snapshot;
}

export function getLatestContextInspectorSnapshot(): ContextInspectorSnapshot | null {
  return latestSnapshot;
}
