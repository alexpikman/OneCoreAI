import { invoke } from '@tauri-apps/api/core';
import {
  consumeScopedSideEffectClickApproval,
  requestSideEffectApproval,
} from './sideEffectApproval';

let backendUrl: Promise<string> | undefined;
let sessionToken: Promise<string> | undefined;

function isTauriRuntime(): boolean {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return false;
  return window.location.protocol === 'tauri:' || window.location.hostname === 'tauri.localhost';
}

async function getBackendUrl(): Promise<string> {
  if (!backendUrl) {
    backendUrl = invoke<string>('get_backend_url').catch((error: unknown) => {
      backendUrl = undefined;
      throw new Error(`Не удалось подключиться к локальному API: ${String(error)}`);
    });
  }
  return backendUrl;
}

async function getSessionToken(apiBaseUrl?: string): Promise<string> {
  if (!sessionToken) {
    sessionToken = (async () => {
      if (isTauriRuntime()) {
        const nativeToken = await invoke<string | null>('get_backend_session_token');
        if (nativeToken) return nativeToken;
      }

      const sessionUrl = apiBaseUrl ? new URL('/api/auth/session', apiBaseUrl) : '/api/auth/session';
      const response = await fetch(sessionUrl, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const responseBody = await response.text();
      let payload: { ok?: boolean; token?: string; error?: string };
      try {
        payload = responseBody.trim()
          ? JSON.parse(responseBody) as { ok?: boolean; token?: string; error?: string }
          : {};
      } catch {
        const preview = responseBody.slice(0, 240).replace(/\s+/g, ' ');
        throw new Error(
          `API-сессия вернула некорректный JSON (HTTP ${response.status}): ${preview || 'пустое тело ответа'}`,
        );
      }
      if (!response.ok || !payload.ok || typeof payload.token !== 'string') {
        const detail = payload.error || (responseBody.trim() ? responseBody.slice(0, 240) : 'API вернул пустое тело ответа');
        throw new Error(`Не удалось создать API-сессию: HTTP ${response.status}. ${detail}`);
      }
      return payload.token;
    })().catch((error: unknown) => {
      sessionToken = undefined;
      throw error;
    });
  }
  return sessionToken;
}

async function requestOneTimeApprovalTicket(
  apiBaseUrl: string | undefined,
  challengeId: string,
): Promise<string | null> {
  const ticketEndpoint = apiBaseUrl ? new URL('/api/approvals/tickets', apiBaseUrl) : '/api/approvals/tickets';
  const postTicket = async (): Promise<Response> => {
    const token = await getSessionToken(apiBaseUrl);
    return fetch(ticketEndpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ challengeId, confirmed: true }),
    });
  };

  let ticketResponse = await postTicket();
  if (ticketResponse.status === 401) {
    sessionToken = undefined;
    ticketResponse = await postTicket();
  }
  if (!ticketResponse.ok) return null;
  const payload = (await ticketResponse.json().catch(() => null)) as { ok?: boolean; ticket?: string } | null;
  return payload?.ok && typeof payload.ticket === 'string' && payload.ticket ? payload.ticket : null;
}

function encodeNonLatin1HeaderValue(value: string): string {
  return /[^\u0000-\u00ff]/.test(value) ? encodeURIComponent(value) : value;
}

export function buildSafeHeaders(initHeaders?: HeadersInit): Headers {
  if (!initHeaders) return new Headers();
  if (initHeaders instanceof Headers) {
    return new Headers(initHeaders);
  }
  const headers = new Headers();
  if (Array.isArray(initHeaders)) {
    for (const [key, value] of initHeaders) {
      headers.append(key, encodeNonLatin1HeaderValue(String(value)));
    }
    return headers;
  }
  for (const [key, value] of Object.entries(initHeaders)) {
    if (value !== undefined) {
      headers.set(key, encodeNonLatin1HeaderValue(String(value)));
    }
  }
  return headers;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const isApiPath = typeof input === 'string' && input.startsWith('/api/');
  if (!isApiPath) return fetch(input, init);

  const tauri = isTauriRuntime();
  const apiBaseUrl = tauri ? await getBackendUrl() : undefined;
  const requestInput = tauri ? new URL(input as string, apiBaseUrl) : input;

  const send = async (approvalTicket?: string): Promise<Response> => {
    const token = await getSessionToken(apiBaseUrl);
    const headers = buildSafeHeaders(init?.headers);
    headers.set('Authorization', `Bearer ${token}`);
    headers.delete('X-OneCore-Approval');
    if (approvalTicket) {
      headers.set('X-OneCore-Approval-Ticket', approvalTicket);
    }
    return fetch(requestInput, { ...init, headers });
  };

  let response = await send();
  if (response.status === 401) {
    sessionToken = undefined;
    response = await send();
  }

  if (response.status === 403 && !init?.signal?.aborted) {
    const payload = (await response.clone().json().catch(() => null)) as {
      code?: string;
      challenge?: {
        scope?: string;
        resource?: string;
        challengeId?: string;
        preview?: { title?: string; details?: unknown };
      };
    } | null;
    const scope = typeof payload?.challenge?.scope === 'string' ? payload.challenge.scope : '';
    const resource = typeof payload?.challenge?.resource === 'string' ? payload.challenge.resource : '';
    const challengeId = typeof payload?.challenge?.challengeId === 'string' ? payload.challenge.challengeId : '';
    const previewDetails = payload?.challenge?.preview?.details;
    const preview =
      typeof payload?.challenge?.preview?.title === 'string' &&
      Array.isArray(previewDetails) &&
      previewDetails.every((detail): detail is string => typeof detail === 'string')
        ? { title: payload.challenge.preview.title, details: previewDetails }
        : undefined;
    if (payload?.code === 'approval_required' && scope && resource && challengeId) {
      const confirmed =
        consumeScopedSideEffectClickApproval(scope, resource) ||
        (await requestSideEffectApproval({
          scope,
          resource,
          method: init?.method || 'GET',
          path: typeof input === 'string' ? input : undefined,
          preview,
        }));
      if (confirmed) {
        const ticket = await requestOneTimeApprovalTicket(apiBaseUrl, challengeId);
        if (ticket) {
          response = await send(ticket);
        }
      }
    }
  }

  return response;
}

