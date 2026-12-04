import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { History, RotateCcw, X } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { cn } from '../../utils/cn';

interface CheckpointHistoryControlProps {
  className?: string;
  showIcon?: boolean;
}

export const CheckpointHistoryControl: React.FC<CheckpointHistoryControlProps> = ({
  className,
  showIcon = true,
}) => {
  const { checkpoints, rollbackToCheckpoint } = useOneCoreStore();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 12, left: 12 });

  useEffect(() => {
    if (!open) return;

    const updatePosition = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const panelWidth = Math.min(320, window.innerWidth - 24);
      const panelHeight = Math.min(panelRef.current?.offsetHeight ?? 360, window.innerHeight - 24);
      const rightPosition = rect.right + 8;
      const left = rightPosition + panelWidth <= window.innerWidth - 12
        ? rightPosition
        : rect.left - panelWidth - 8;
      const preferredTop = rect.top + rect.height / 2 - panelHeight / 2;

      setPosition({
        top: Math.max(12, Math.min(preferredTop, window.innerHeight - panelHeight - 12)),
        left: Math.max(12, Math.min(left, window.innerWidth - panelWidth - 12)),
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);

    const onOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!anchorRef.current?.contains(target) && !panelRef.current?.contains(target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', onOutsideClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('mousedown', onOutsideClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={anchorRef}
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
          ref={panelRef}
          role="dialog"
          aria-label="Контрольные точки"
          className="fixed z-[400] flex max-h-[calc(100vh-24px)] w-[min(320px,calc(100vw-24px))] flex-col rounded-xl border border-zinc-200 bg-white/95 p-3 shadow-2xl backdrop-blur-md dark:border-zinc-800 dark:bg-[#141418]/95"
          style={{ top: position.top, left: position.left }}
        >
          <div className="mb-2 flex items-center justify-between border-b border-zinc-200 pb-2 dark:border-zinc-800">
            <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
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
                Контрольные точки появятся после изменений проекта.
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
        </div>,
        document.body,
      )}
    </>
  );
};
