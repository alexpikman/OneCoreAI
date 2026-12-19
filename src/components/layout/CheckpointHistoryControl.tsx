import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, RotateCcw, X } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';

interface CheckpointHistoryControlProps {
  className?: string;
  showIcon?: boolean;
}

export const CheckpointHistoryControl: React.FC<CheckpointHistoryControlProps> = ({
  className,
  showIcon = true,
}) => {
  const { checkpoints, rollbackToCheckpoint, activeProjectId } = useOneCoreStore();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    if (activeProjectId) {
      void apiFetch(`/api/projects/${encodeURIComponent(activeProjectId)}/checkpoints`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data: { checkpoints?: typeof checkpoints } | null) => {
          if (data && Array.isArray(data.checkpoints)) {
            useOneCoreStore.setState({ checkpoints: data.checkpoints });
          }
        })
        .catch(() => undefined);
    } else {
      useOneCoreStore.setState({ checkpoints: [] });
    }
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, activeProjectId]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        title={`История контрольных точек${checkpoints.length ? ` · ${checkpoints.length}` : ''}`}
        aria-label={`Открыть контрольные точки${checkpoints.length ? `, ${checkpoints.length}` : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(
          'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
          className,
        )}
      >
        {showIcon && <History className="h-4 w-4" aria-hidden="true" />}
      </button>

      {open && createPortal(
        <div
          className="fixed inset-0 z-[300] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="checkpoint-history-title"
            className="flex h-[min(680px,calc(100vh-32px))] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white p-5 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
          >
          <div className="mb-5 flex items-center justify-between border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <span id="checkpoint-history-title" className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Контрольные точки <span className="font-mono text-zinc-400">({checkpoints.length})</span>
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Закрыть контрольные точки"
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="min-h-0 space-y-1.5 overflow-y-auto">
            {checkpoints.length === 0 ? (
              <p className="py-2 text-xs text-zinc-500">
                Контрольные точки создаются перед изменениями, которые выполняет агент.
              </p>
            ) : checkpoints.map((checkpoint, index) => (
              <div
                key={checkpoint.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 p-2 text-xs dark:border-zinc-800"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-zinc-900 dark:text-zinc-100">{checkpoint.label}</div>
                  <div className="truncate font-mono text-[10px] text-zinc-500">
                    {checkpoint.id} · {checkpoint.timestamp}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void rollbackToCheckpoint(checkpoint.id);
                    setOpen(false);
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-100 px-2 py-1 text-[10px] text-zinc-700 hover:bg-blue-600 hover:text-white dark:bg-zinc-800 dark:text-zinc-200"
                >
                  <RotateCcw className="h-3 w-3" />
                  {index === 0 ? 'Откат' : 'Восст.'}
                </button>
              </div>
            ))}
          </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
