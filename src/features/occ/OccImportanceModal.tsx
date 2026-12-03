import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, X } from 'lucide-react';
import type { OccFileImpactAnalysis } from '../../types/onecore';
import { cn } from '../../utils/cn';

export interface OccImportanceModalProps {
  open: boolean;
  title: string;
  description: string;
  riskLevel: 'critical' | 'high' | 'medium';
  impact?: OccFileImpactAnalysis | null;
  previewDiff?: string;
  confirmLabel?: string;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

const RISK_META: Record<
  'critical' | 'high' | 'medium',
  { badge: string; border: string; iconClass: string; headerBg: string }
> = {
  critical: {
    badge: 'КРИТИЧЕСКИЙ РИСК ЯДРА',
    border: 'border-rose-300 dark:border-rose-800/80',
    iconClass: 'text-rose-600 dark:text-rose-400',
    headerBg: 'bg-rose-50/80 dark:bg-rose-950/40',
  },
  high: {
    badge: 'ПОВЫШЕННАЯ ВАЖНОСТЬ',
    border: 'border-amber-300 dark:border-amber-800/80',
    iconClass: 'text-amber-600 dark:text-amber-400',
    headerBg: 'bg-amber-50/80 dark:bg-amber-950/40',
  },
  medium: {
    badge: 'СТАНДАРТНОЕ ИЗМЕНЕНИЕ С БЭКАПОМ',
    border: 'border-blue-300 dark:border-blue-800/80',
    iconClass: 'text-blue-600 dark:text-blue-400',
    headerBg: 'bg-blue-50/80 dark:bg-blue-950/40',
  },
};

export const OccImportanceModal: React.FC<OccImportanceModalProps> = ({
  open,
  title,
  description,
  riskLevel,
  impact,
  previewDiff,
  confirmLabel = 'Подтвердить и применить',
  busy = false,
  onConfirm,
  onCancel,
}) => {
  const [criticalChecked, setCriticalChecked] = useState(false);

  useEffect(() => {
    if (!open) {
      setCriticalChecked(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const meta = RISK_META[riskLevel];
  const needsExplicitAck = riskLevel === 'critical';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="occ-importance-modal-title"
    >
      <div
        className={cn(
          'w-full max-w-2xl overflow-hidden rounded-2xl border bg-white shadow-2xl dark:bg-zinc-950',
          meta.border,
        )}
      >
        <div className={cn('flex items-start justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-zinc-800', meta.headerBg)}>
          <div className="flex items-start gap-3">
            {riskLevel === 'critical' ? (
              <ShieldAlert className={cn('mt-0.5 h-5 w-5 shrink-0', meta.iconClass)} />
            ) : (
              <AlertTriangle className={cn('mt-0.5 h-5 w-5 shrink-0', meta.iconClass)} />
            )}
            <div className="min-w-0">
              <div className={cn('text-[10.5px] font-bold tracking-wider uppercase', meta.iconClass)}>
                {meta.badge}
              </div>
              <h2
                id="occ-importance-modal-title"
                className="mt-0.5 text-sm font-semibold text-zinc-900 dark:text-zinc-100"
              >
                {title}
              </h2>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Закрыть предупреждение"
            className="rounded-lg p-1 text-zinc-500 transition hover:bg-zinc-200/60 hover:text-zinc-900 disabled:opacity-50 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto px-5 py-4 text-xs text-zinc-700 dark:text-zinc-300">
          <p className="leading-5">{description}</p>

          {impact && (
            <div className="space-y-2.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                Анализ влияния: <code className="font-mono text-[11px]">{impact.path}</code>
              </div>
              <p className="text-[11.5px] leading-5 text-zinc-600 dark:text-zinc-400">
                {impact.warningSummary}
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                    Затронутые модули ({impact.affectedModules.length})
                  </div>
                  <ul className="mt-1 space-y-0.5 text-[11px] text-zinc-700 dark:text-zinc-300">
                    {impact.affectedModules.length > 0 ? (
                      impact.affectedModules.slice(0, 6).map((mod) => (
                        <li key={mod} className="truncate font-mono">• {mod}</li>
                      ))
                    ) : (
                      <li className="text-zinc-500">Прямых зависимостей модулей не найдено</li>
                    )}
                  </ul>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-zinc-500">
                    Контракты и роли ({impact.contractsAtRisk.length + impact.affectedRoles.length})
                  </div>
                  <ul className="mt-1 space-y-0.5 text-[11px] text-zinc-700 dark:text-zinc-300">
                    {impact.contractsAtRisk.map((contract) => (
                      <li key={contract} className="truncate font-mono">• {contract}</li>
                    ))}
                    {impact.affectedRoles.map((role) => (
                      <li key={role} className="truncate font-mono">• Роли: {role}</li>
                    ))}
                    {impact.contractsAtRisk.length === 0 && impact.affectedRoles.length === 0 && (
                      <li className="text-zinc-500">Контракты ролей напрямую не затронуты</li>
                    )}
                  </ul>
                </div>
              </div>
              <div className="text-[11px] text-zinc-500">
                Входящих перекрёстных ссылок на файл: <strong className="text-zinc-800 dark:text-zinc-200">{impact.incomingRefCount}</strong>
              </div>
            </div>
          )}

          {previewDiff && (
            <div className="space-y-1.5">
              <div className="text-[10.5px] font-semibold uppercase tracking-wide text-zinc-500">
                Предпросмотр изменений
              </div>
              <pre className="max-h-48 overflow-auto rounded-xl border border-zinc-200 bg-zinc-950 p-3 font-mono text-[11px] leading-5 text-zinc-200 dark:border-zinc-800">
                {previewDiff}
              </pre>
            </div>
          )}

          <div className="flex items-start gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/70 p-3 text-[11.5px] text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              Перед записью One Core Construct автоматически сохранит точку отката в истории изменений и запросит одноразовый серверный тикет подтверждения (Class C).
            </span>
          </div>

          {needsExplicitAck && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50/60 p-3 text-[11.5px] font-medium text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/25 dark:text-rose-200">
              <input
                type="checkbox"
                checked={criticalChecked}
                onChange={(event) => setCriticalChecked(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-rose-400 accent-rose-600"
              />
              <span>
                Я понимаю, что изменение затрагивает критические настройки/модули ядра ONE CORE AI, и подтверждаю применение с созданием резервной копии.
              </span>
            </label>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50/70 px-5 py-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="h-9 rounded-lg border border-zinc-200 bg-white px-4 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={busy || (needsExplicitAck && !criticalChecked)}
            onClick={() => void onConfirm()}
            className={cn(
              'inline-flex h-9 items-center gap-2 rounded-lg px-4 text-xs font-semibold text-white transition disabled:cursor-not-allowed disabled:opacity-50',
              riskLevel === 'critical'
                ? 'bg-rose-600 hover:bg-rose-500'
                : 'bg-blue-600 hover:bg-blue-500',
            )}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
