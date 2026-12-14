import fs from 'fs';
import type { AgentMessage, ChatSession } from '../src/types/onecore';
import { getChatHistoryPath as getChatHistoryFilePath } from './paths';
import { readCurrentSystemConfig } from './settingsManager';

interface ChatHistoryManifest {
  version: 1;
  activeSessionId: string;
  sessions: ChatSession[];
  savedAt: string;
}

const MAX_HISTORY_BYTES = 4 * 1024 * 1024;
const INTERRUPTED_MESSAGE_SUFFIX = '\n\n[Генерация прервана при завершении приложения.]';

function getChatHistoryPath(): string {
  return getChatHistoryFilePath();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isAgentMessage(value: unknown, maxMessageChars: number): value is AgentMessage {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    (value.role === 'user' || value.role === 'assistant') &&
    (value.mode === 'chat' || value.mode === 'plan' || value.mode === 'act') &&
    typeof value.timestamp === 'string' &&
    typeof value.content === 'string' &&
    (!Number.isFinite(maxMessageChars) || value.content.length <= maxMessageChars)
  );
}

function normalizeSessions(
  value: unknown,
  limits: { maxSessions: number; maxMessagesPerSession: number; maxMessageChars: number },
): ChatSession[] {
  if (!Array.isArray(value) || (Number.isFinite(limits.maxSessions) && value.length > limits.maxSessions)) {
    throw new Error(`История чатов должна содержать не более ${limits.maxSessions} сессий.`);
  }

  const sessionIds = new Set<string>();
  return value.map((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      !entry.id.trim() ||
      entry.id.length > 120 ||
      sessionIds.has(entry.id) ||
      typeof entry.title !== 'string' ||
      entry.title.length > 240 ||
      typeof entry.updatedAt !== 'string' ||
      (entry.mode !== 'chat' && entry.mode !== 'plan' && entry.mode !== 'act') ||
      !Array.isArray(entry.messages) ||
      (Number.isFinite(limits.maxMessagesPerSession) && entry.messages.length > limits.maxMessagesPerSession) ||
      !entry.messages.every((item) => isAgentMessage(item, limits.maxMessageChars))
    ) {
      throw new Error('В истории чатов обнаружена запись с неверным форматом.');
    }

    sessionIds.add(entry.id);
    const messages = (entry.messages as AgentMessage[]).map((message) => ({
      ...message,
      content: message.isStreaming
        ? `${Number.isFinite(limits.maxMessageChars) ? message.content.slice(0, Math.max(0, limits.maxMessageChars - INTERRUPTED_MESSAGE_SUFFIX.length)) : message.content}${INTERRUPTED_MESSAGE_SUFFIX}`
        : message.content,
      isStreaming: false,
      ...(message.subagentRun?.status === 'running'
        ? {
            subagentRun: {
              ...message.subagentRun,
              status: 'failed' as const,
              progressPct: 100,
              resultSummary: 'Работа прервана при завершении приложения.',
            },
          }
        : {}),
    }));
    return { ...entry, messages } as unknown as ChatSession;
  });
}

export function readChatHistory(): ChatHistoryManifest | null {
  const filePath = getChatHistoryPath();
  if (!fs.existsSync(filePath)) return null;

  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    typeof parsed.activeSessionId !== 'string' ||
    typeof parsed.savedAt !== 'string'
  ) {
    throw new Error('Файл истории чатов имеет неверный формат.');
  }

  const cfg = readCurrentSystemConfig();
  const sessions = normalizeSessions(parsed.sessions, {
    maxSessions: cfg.unlimited.maxChatSessions ? Number.POSITIVE_INFINITY : cfg.maxChatSessions,
    maxMessagesPerSession: cfg.unlimited.maxMessagesPerSession ? Number.POSITIVE_INFINITY : cfg.maxMessagesPerSession,
    maxMessageChars: cfg.unlimited.maxChatMessageChars ? Number.POSITIVE_INFINITY : cfg.maxChatMessageChars,
  });
  const activeSessionId = sessions.some((session) => session.id === parsed.activeSessionId)
    ? parsed.activeSessionId
    : sessions[0]?.id ?? '';

  return {
    version: 1,
    activeSessionId,
    sessions,
    savedAt: parsed.savedAt,
  };
}

export function saveChatHistory(input: {
  activeSessionId: string;
  sessions: unknown;
}): ChatHistoryManifest {
  if (typeof input.activeSessionId !== 'string' || input.activeSessionId.length > 120) {
    throw new Error('Некорректный идентификатор активного чата.');
  }

  const cfg = readCurrentSystemConfig();
  const sessions = normalizeSessions(input.sessions, {
    maxSessions: cfg.unlimited.maxChatSessions ? Number.POSITIVE_INFINITY : cfg.maxChatSessions,
    maxMessagesPerSession: cfg.unlimited.maxMessagesPerSession ? Number.POSITIVE_INFINITY : cfg.maxMessagesPerSession,
    maxMessageChars: cfg.unlimited.maxChatMessageChars ? Number.POSITIVE_INFINITY : cfg.maxChatMessageChars,
  });
  const activeSessionId = sessions.some((session) => session.id === input.activeSessionId)
    ? input.activeSessionId
    : sessions[0]?.id ?? '';
  const manifest: ChatHistoryManifest = {
    version: 1,
    activeSessionId,
    sessions,
    savedAt: new Date().toISOString(),
  };
  const serialized = JSON.stringify(manifest, null, 2);
  const unlimitedHistorySize =
    cfg.unlimited.maxChatSessions || cfg.unlimited.maxMessagesPerSession || cfg.unlimited.maxChatMessageChars;
  if (!unlimitedHistorySize && Buffer.byteLength(serialized, 'utf-8') > MAX_HISTORY_BYTES) {
    throw new Error('История чатов превышает допустимый размер 4 МБ. Удалите крупные вложенные результаты или старые сессии.');
  }

  const filePath = getChatHistoryPath();
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, serialized, { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tempPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // chmod may be a no-op on Windows
  }

  return manifest;
}
