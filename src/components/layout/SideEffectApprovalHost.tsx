import React, { useEffect, useState } from 'react';
import { ShieldAlert, X } from 'lucide-react';
import {
  describeSideEffectScope,
  registerSideEffectApprovalHost,
  SIDE_EFFECT_APPROVAL_EVENT,
  type SideEffectApprovalRequest,
} from '../../utils/sideEffectApproval';

export const SideEffectApprovalHost: React.FC = () => {
  const [queue, setQueue] = useState<SideEffectApprovalRequest[]>([]);
  const pending = queue[0] ?? null;

  useEffect(() => {
    const unregister = registerSideEffectApprovalHost();
    const handleRequest = (event: Event) => {
      const request = (event as CustomEvent<SideEffectApprovalRequest>).detail;
      setQueue((current) => [...current, request]);
    };

    window.addEventListener(SIDE_EFFECT_APPROVAL_EVENT, handleRequest);
    return () => {
      window.removeEventListener(SIDE_EFFECT_APPROVAL_EVENT, handleRequest);
      unregister();
      setQueue((current) => {
        for (const item of current) {
          item.resolve(false);
        }
        return [];
      });
    };
  }, []);

  const decide = (confirmed: boolean) => {
    if (!pending) return;
    pending.resolve(confirmed);
    setQueue((current) => current.slice(1));
  };

  useEffect(() => {
    if (!pending) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        pending.resolve(false);
        setQueue((current) => current.slice(1));
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pending]);

  if (!pending) return null;

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) decide(false);
      }}
    >
      <section
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="side-effect-approval-title"
        aria-describedby="side-effect-approval-description"
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
      >
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-amber-500/15 p-2 text-amber-600 dark:text-amber-400">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="side-effect-approval-title" className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Подтверждение действия
            </h2>
            <p id="side-effect-approval-description" className="mt-1 text-xs leading-5 text-slate-600 dark:text-zinc-300">
              {describeSideEffectScope(pending.scope)}
            </p>
            <div className="mt-2.5 space-y-1 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
              {pending.preview && (
                <div className="mb-2 border-b border-slate-200 pb-2 dark:border-zinc-800">
                  <div className="font-sans text-xs font-semibold text-slate-800 dark:text-zinc-100">
                    {pending.preview.title}
                  </div>
                  {pending.preview.details.map((detail, index) => (
                    <div key={`${index}-${detail}`} className="mt-1 break-words font-sans text-[11px]">
                      {detail}
                    </div>
                  ))}
                </div>
              )}
              <div className="truncate">
                <span className="text-slate-400">scope: </span>
                <span>{pending.scope}</span>
              </div>
              <div className="break-all">
                <span className="text-slate-400">ресурс: </span>
                <span>{pending.resource}</span>
              </div>
              {pending.path && (
                <div className="truncate text-[10px] text-slate-500 dark:text-zinc-400">
                  {pending.method ? `${pending.method.toUpperCase()} ` : ''}
                  {pending.path}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => decide(false)}
            aria-label="Закрыть"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => decide(false)}
            className="h-9 rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={() => decide(true)}
            className="h-9 rounded-lg bg-blue-600 px-3.5 text-xs font-medium text-white transition hover:bg-blue-500"
          >
            Подтвердить и выполнить
          </button>
        </div>
      </section>
    </div>
  );
};
