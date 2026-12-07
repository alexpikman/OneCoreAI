import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, Download, Monitor, Pause, Server, X } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { cn } from '../../utils/cn';

export const SystemTrayControl: React.FC = () => {
  const {
    trayOpen,
    setTrayOpen,
    serverStatus,
    toggleServerPower,
    localModels,
    activeModelId,
    freeProviders,
    activeProviderId,
    notifications,
    markAllNotificationsRead,
    togglePauseDownload,
    latestUpdate,
    openSettingsSection,
  } = useOneCoreStore();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const unreadCount = notifications.filter((notification) => !notification.read).length;
  const activeDownloads = localModels.filter((model) => model.status === 'downloading');
  const activeModel = localModels.find((model) => model.id === activeModelId);
  const activeProvider = freeProviders.find((provider) => provider.id === activeProviderId);

  useEffect(() => {
    if (!trayOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTrayOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [trayOpen, setTrayOpen]);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setTrayOpen(!trayOpen)}
        title={`Уведомления и системный трей${unreadCount > 0 ? ` · непрочитанных: ${unreadCount}` : ''}`}
        aria-label="Открыть системный трей"
        aria-expanded={trayOpen}
        className={cn(
          'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70',
          trayOpen
            ? 'border-blue-500/60 bg-blue-500/10 text-blue-600 dark:text-blue-400'
            : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/70',
        )}
      >
        <Monitor className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 text-[9px] font-semibold leading-none text-white">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {trayOpen && createPortal(
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setTrayOpen(false);
          }}
        >
          <section
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="system-tray-title"
            className="flex h-[min(680px,calc(100vh-32px))] w-full max-w-2xl flex-col overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
          >
          <header className="mb-5 flex items-center justify-between gap-3 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <h2 id="system-tray-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-100">Монитор</h2>
            <button type="button" onClick={() => setTrayOpen(false)} aria-label="Закрыть монитор" className="rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"><X className="h-4 w-4" /></button>
          </header>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-2 text-xs font-medium text-zinc-900 dark:text-zinc-100">
                <Server className="h-3.5 w-3.5 text-zinc-500" />
                llama-server
              </span>
              <button
                type="button"
                onClick={() => void toggleServerPower()}
                disabled={serverStatus === 'loading' || serverStatus === 'generating'}
                className={cn(
                  'rounded border px-2 py-1 text-[10px] font-medium transition-colors disabled:opacity-50',
                  serverStatus === 'stopped' || serverStatus === 'error'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400'
                    : 'border-zinc-200 bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:border-zinc-800 dark:bg-zinc-800/50 dark:text-zinc-300 dark:hover:bg-zinc-800/70',
                )}
              >
                {serverStatus === 'stopped' || serverStatus === 'error' ? 'Запустить' : 'Остановить'}
              </button>
            </div>
            <div className="space-y-1 text-xs text-zinc-500 dark:text-zinc-400">
              <div className="flex justify-between gap-3">
                <span className="text-zinc-600 dark:text-zinc-300">Модель</span>
                <span className="truncate font-mono">{activeModel?.name || '—'}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-zinc-600 dark:text-zinc-300">Провайдер</span>
                <span className="truncate font-mono">{activeProvider?.name || '—'}</span>
              </div>
            </div>

            <div className="border-t border-zinc-100 pt-2 dark:border-zinc-800/60">
              <div className="mb-2 flex items-center justify-between">
                <span className="inline-flex items-center gap-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                  <Bell className="h-3 w-3" />
                  Уведомления ({unreadCount})
                </span>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={markAllNotificationsRead}
                    className="text-[10px] text-blue-600 hover:underline dark:text-blue-400"
                  >
                    Прочитать всё
                  </button>
                )}
              </div>
              <div className="max-h-36 space-y-1.5 overflow-y-auto">
                {notifications.slice(0, 5).map((notification) => (
                  <article
                    key={notification.id}
                    className={cn(
                      'rounded p-1.5 text-xs',
                      notification.read
                        ? 'bg-zinc-50/60 dark:bg-zinc-900/40'
                        : 'border-l-2 border-blue-500 bg-blue-500/10',
                    )}
                  >
                    <div className="mb-0.5 flex items-center justify-between gap-1">
                      <span className="font-medium leading-none text-zinc-900 dark:text-zinc-100">{notification.title}</span>
                      <span className="shrink-0 font-mono text-[9px] tabular-nums text-zinc-400">{notification.timestamp}</span>
                    </div>
                    <p className="text-[10px] leading-tight text-zinc-500 dark:text-zinc-400">{notification.detail}</p>
                  </article>
                ))}
                {notifications.length === 0 && <p className="text-[10px] italic text-zinc-400">Уведомлений пока нет</p>}
              </div>
            </div>

            {activeDownloads.length > 0 && (
              <div className="border-t border-zinc-100 pt-2 dark:border-zinc-800/60">
                <div className="mb-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">Загрузки GGUF</div>
                {activeDownloads.map((download) => (
                  <div key={download.id} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-zinc-800 dark:text-zinc-200">{download.name}</span>
                    <span className="flex shrink-0 items-center gap-1">
                      <span className="font-mono text-[10px] tabular-nums text-zinc-500">{download.progressPct}%</span>
                      <button
                        type="button"
                        onClick={() => togglePauseDownload(download.id)}
                        title="Приостановить загрузку"
                        aria-label={`Приостановить загрузку ${download.name}`}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-800"
                      >
                        <Pause className="h-3 w-3" />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            )}

            {latestUpdate?.isNewer && (
              <button
                type="button"
                onClick={() => {
                  openSettingsSection('updates');
                  setTrayOpen(false);
                }}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
              >
                <Download className="h-3 w-3" />
                Обновление {latestUpdate.version}
              </button>
            )}
          </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
