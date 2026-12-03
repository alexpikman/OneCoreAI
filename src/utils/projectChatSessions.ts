import type { AgentMode, ChatSession } from '../types/onecore';

export function createChatSession(mode: AgentMode, projectId?: string): ChatSession {
  return {
    id: `session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: 'Новый чат',
    updatedAt: 'Сейчас',
    mode,
    messages: [],
    ...(projectId ? { projectId } : {}),
  };
}

export function selectChatForProject(
  sessions: ChatSession[],
  activeSessionId: string,
  activeProjectId: string,
  projectId: string,
  mode: AgentMode,
): { sessions: ChatSession[]; activeSessionId: string; agentMode: AgentMode } {
  const activeSession = sessions.find((session) => session.id === activeSessionId && !session.archivedAt);
  let nextSessions = sessions;

  if (activeProjectId && activeSession && !activeSession.projectId) {
    nextSessions = sessions.map((session) =>
      session.id === activeSession.id ? { ...session, projectId: activeProjectId } : session,
    );
  }

  const targetProjectId = projectId || undefined;
  const matchingSession = nextSessions.find((session) =>
    !session.archivedAt && session.projectId === targetProjectId,
  );
  if (matchingSession) {
    return {
      sessions: nextSessions,
      activeSessionId: matchingSession.id,
      agentMode: matchingSession.mode,
    };
  }

  if (!activeProjectId && projectId && activeSession && !activeSession.projectId) {
    nextSessions = nextSessions.map((session) =>
      session.id === activeSession.id ? { ...session, projectId } : session,
    );
    return {
      sessions: nextSessions,
      activeSessionId: activeSession.id,
      agentMode: activeSession.mode,
    };
  }

  const newSession = createChatSession(mode, targetProjectId);
  return {
    sessions: [newSession, ...nextSessions],
    activeSessionId: newSession.id,
    agentMode: newSession.mode,
  };
}
