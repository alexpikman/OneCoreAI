import React, { useMemo, useState } from 'react';
import {
  Archive,
  ChevronDown,
  FileText,
  History,
  MessageSquarePlus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { cn } from '../../utils/cn';
import { requestDeleteWarning } from '../../utils/deleteWarning';
import type { ChatSession } from '../../types/onecore';

interface ChatHistoryRightPanelProps {
  onSelectSession?: () => void;
}

function matchesQuery(session: ChatSession, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (session.title.toLowerCase().includes(q)) return true;
  return session.messages.some((message) => message.content.toLowerCase().includes(q));
}

function formatArchivedDate(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('ru-RU');
}

export const ChatHistoryRightPanel: React.FC<ChatHistoryRightPanelProps> = ({
  onSelectSession,
}) => {
  const {
    sessions,
    activeSessionId,
    projects,
    setActiveSession,
    createNewSession,
    archiveSession,
    restoreSession,
    deleteSession,
    setActiveTab,
  } = useOneCoreStore();

  const [sessionQuery, setSessionQuery] = useState('');
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [previewArchivedId, setPreviewArchivedId] = useState<string | null>(null);

  const projectNamesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of projects) {
      map.set(project.id, project.name);
    }
    return map;
  }, [projects]);

  const activeSessions = useMemo(
    () => sessions.filter((session) => !session.archivedAt),
    [sessions],
  );
  const archivedSessions = useMemo(
    () => sessions.filter((session) => Boolean(session.archivedAt)),
    [sessions],
  );

  const filteredActive = useMemo(
    () => activeSessions.filter((session) => matchesQuery(session, sessionQuery)),
    [activeSessions, sessionQuery],
  );
  const filteredArchived = useMemo(
    () => archivedSessions.filter((session) => matchesQuery(session, sessionQuery)),
    [archivedSessions, sessionQuery],
  );

  const effectiveArchivedOpen =
    archivedOpen || (sessionQuery.trim().length > 0 && filteredArchived.length > 0);

  const handleDeleteActive = async (session: ChatSession) => {
    const confirmed = await requestDeleteWarning({
      variant: 'simple',
      title: 'Удалить чат?',
      description: 'Переписка будет удалена без возможности восстановления.',
      itemName: session.title,
    });
    if (confirmed) {
      await deleteSession(session.id);
    }
  };

  const handleDeleteArchived = async (session: ChatSession) => {
    const confirmed = await requestDeleteWarning({
      variant: 'simple',
      title: 'Удалить архивный чат?',
      description: 'Переписка будет удалена без возможности восстановления.',
      itemName: session.title,
    });
    if (confirmed) {
      if (previewArchivedId === session.id) setPreviewArchivedId(null);
      await deleteSession(session.id);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Actions & Search */}
      <div className="shrink-0 space-y-2 border-b border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => {
              createNewSession();
              onSelectSession?.();
            }}
            title="Новый чат"
            aria-label="Новый чат"
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-blue-600 px-2.5 text-[11px] font-medium text-white transition-colors hover:bg-blue-500"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span>Новый чат</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('agent-journal');
              onSelectSession?.();
            }}
            title="Открыть полную историю диалогов"
            className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <FileText className="h-3.5 w-3.5" />
            <span>История</span>
          </button>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={sessionQuery}
            onChange={(event) => setSessionQuery(event.target.value)}
            placeholder="Поиск по чатам..."
            aria-label="Поиск по чатам"
            className="h-8 w-full rounded-lg border border-zinc-200 bg-white pl-8 pr-2 text-xs text-zinc-800 placeholder:text-zinc-400 focus:border-blue-500 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
          />
        </div>
      </div>

      {/* Scrollable Active + Archived Lists */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Active Chats */}
        <div className="border-b border-zinc-200 dark:border-zinc-800/90">
          <div className="flex items-center justify-between gap-2 px-3.5 py-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-800 dark:text-zinc-100">
              <History className="h-3.5 w-3.5 text-blue-500" />
              <span>Чаты</span>
              <span className="font-mono text-[10px] font-normal text-zinc-400">
                ({activeSessions.length})
              </span>
            </span>
          </div>

          <div className="space-y-1 px-2.5 pb-2.5">
            {filteredActive.length === 0 ? (
              <p className="px-2 py-4 text-center text-[11px] text-zinc-500 dark:text-zinc-400">
                {sessionQuery.trim() ? 'Чатов не найдено' : 'Нет активных чатов'}
              </p>
            ) : (
              filteredActive.map((session) => {
                const isActive = session.id === activeSessionId;
                const projectName = session.projectId ? projectNamesById.get(session.projectId) : undefined;
                return (
                  <div
                    key={session.id}
                    className={cn(
                      'group flex items-center gap-1 rounded-xl border px-2 transition-colors',
                      isActive
                        ? 'border-blue-300/80 bg-blue-50/70 dark:border-blue-700/60 dark:bg-blue-950/30'
                        : 'border-transparent hover:bg-zinc-100/80 dark:hover:bg-zinc-800/50',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSession(session.id);
                        onSelectSession?.();
                      }}
                      aria-current={isActive ? 'true' : undefined}
                      className="min-w-0 flex-1 py-2 text-left"
                    >
                      <span className="block truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        {session.title}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">
                        <span>{session.updatedAt}</span>
                        <span>·</span>
                        <span>{session.messages.length} сообщ.</span>
                        <span>·</span>
                        <span className="font-mono uppercase text-[9.5px]">{session.mode}</span>
                      </span>
                      {projectName && (
                        <span className="mt-0.5 block truncate text-[10px] text-zinc-400 dark:text-zinc-500">
                          {projectName}
                        </span>
                      )}
                    </button>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => void archiveSession(session.id)}
                        title="Переместить в архив"
                        aria-label={`Архивировать чат: ${session.title}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-blue-50 hover:text-blue-600 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteActive(session)}
                        title="Удалить чат"
                        aria-label={`Удалить чат: ${session.title}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Archived Chats */}
        <div>
          <button
            type="button"
            onClick={() => setArchivedOpen((open) => !open)}
            aria-expanded={effectiveArchivedOpen}
            className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-zinc-100/70 dark:hover:bg-zinc-800/50"
          >
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-zinc-800 dark:text-zinc-100">
              <Archive className="h-3.5 w-3.5 text-zinc-500" />
              <span>Архив чатов</span>
              <span className="font-mono text-[10px] font-normal text-zinc-400">
                ({archivedSessions.length})
              </span>
            </span>
            <ChevronDown
              className={cn(
                'h-3.5 w-3.5 text-zinc-500 transition-transform',
                effectiveArchivedOpen && 'rotate-180',
              )}
            />
          </button>

          {effectiveArchivedOpen && (
            <div className="space-y-2 px-2.5 pb-3">
              {filteredArchived.length === 0 ? (
                <p className="px-2 py-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {sessionQuery.trim() ? 'В архиве совпадений нет.' : 'Архив пока пуст.'}
                </p>
              ) : (
                filteredArchived.map((session) => {
                  const previewOpen = previewArchivedId === session.id;
                  return (
                    <div
                      key={session.id}
                      className="overflow-hidden rounded-xl border border-zinc-200 bg-white/70 dark:border-zinc-800 dark:bg-zinc-900/60"
                    >
                      <div className="flex items-center gap-1 p-2">
                        <button
                          type="button"
                          onClick={() => setPreviewArchivedId(previewOpen ? null : session.id)}
                          aria-expanded={previewOpen}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className="block truncate text-xs font-medium text-zinc-800 dark:text-zinc-100">
                            {session.title}
                          </span>
                          <span className="mt-0.5 block text-[10px] text-zinc-500 dark:text-zinc-400">
                            {session.messages.length} сообщ.
                            {session.archivedAt ? ` · ${formatArchivedDate(session.archivedAt)}` : ''}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void restoreSession(session.id)}
                          title="Восстановить чат"
                          aria-label={`Восстановить чат: ${session.title}`}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-blue-50 hover:text-blue-600 dark:hover:bg-blue-950/50 dark:hover:text-blue-300"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteArchived(session)}
                          title="Удалить архивный чат"
                          aria-label={`Удалить архивный чат: ${session.title}`}
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {previewOpen && (
                        <div className="space-y-2 border-t border-zinc-200 p-2 dark:border-zinc-800">
                          <div className="max-h-56 space-y-2 overflow-y-auto">
                            {session.messages.length === 0 ? (
                              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                Сообщений нет.
                              </p>
                            ) : (
                              session.messages.map((message) => (
                                <div
                                  key={message.id}
                                  className="rounded-lg bg-zinc-50 p-2 dark:bg-zinc-950/70"
                                >
                                  <div className="mb-1 text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                                    {message.role === 'user'
                                      ? 'Вы'
                                      : message.role === 'assistant'
                                        ? 'ONE CORE AI'
                                        : message.role}
                                  </div>
                                  <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-300">
                                    {message.content}
                                  </p>
                                </div>
                              ))
                            )}
                          </div>
                          <p className="text-[10px] text-zinc-400">
                            Просмотр архива — без возобновления диалога.
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
