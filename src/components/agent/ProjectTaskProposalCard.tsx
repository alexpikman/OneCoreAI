import React from 'react';
import { Check, ListTodo, X } from 'lucide-react';
import type { ProjectTaskProposal, ProjectTaskStatus } from '../../types/onecore';
import { grantScopedSideEffectClickApproval } from '../../utils/sideEffectApproval';

interface ProjectTaskProposalCardProps {
  proposal: ProjectTaskProposal;
  onApply: () => void;
  onReject: () => void;
}

const STATUS_LABELS: Record<ProjectTaskStatus, string> = {
  todo: 'К выполнению',
  'in-progress': 'В работе',
  done: 'Готово',
};

export const ProjectTaskProposalCard: React.FC<ProjectTaskProposalCardProps> = ({
  proposal,
  onApply,
  onReject,
}) => (
  <section className="mt-3 overflow-hidden rounded-xl border border-amber-300/70 bg-amber-50/70 dark:border-amber-900/70 dark:bg-amber-950/20">
    <header className="flex items-center justify-between gap-3 border-b border-amber-200/80 px-3.5 py-2.5 dark:border-amber-900/60">
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
        <ListTodo className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>Предложение по задачам проекта</span>
      </div>
      {proposal.status === 'applied' ? (
        <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">Сохранено</span>
      ) : proposal.status === 'rejected' ? (
        <span className="text-xs text-zinc-500 dark:text-zinc-400">Отклонено</span>
      ) : proposal.status === 'conflicted' ? (
        <span className="text-xs font-medium text-rose-700 dark:text-rose-400">Устарело</span>
      ) : proposal.status === 'applying' ? (
        <span role="status" className="text-xs text-amber-700 dark:text-amber-300">Сохраняется…</span>
      ) : null}
    </header>
    <div className="space-y-2 px-3.5 py-3 text-xs text-zinc-700 dark:text-zinc-300">
      {proposal.error && (
        <p role="alert" className="rounded-md bg-rose-100 px-2.5 py-2 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300">
          Не удалось сохранить: {proposal.error}
        </p>
      )}
      {proposal.createTasks.map((task, index) => (
        <div key={`create-${index}`} className="rounded-lg bg-white/70 px-3 py-2 dark:bg-zinc-900/60">
          <div className="font-medium">{task.title} <span className="font-normal text-zinc-500">· {STATUS_LABELS[task.status]}</span></div>
          {task.description && <p className="mt-1 whitespace-pre-wrap text-zinc-500 dark:text-zinc-400">{task.description}</p>}
          <span className="mt-1 inline-block text-[10px] uppercase tracking-wide text-emerald-700 dark:text-emerald-400">Новая задача</span>
        </div>
      ))}
      {proposal.updateTasks.map((task) => (
        <div key={`update-${task.id}`} className="rounded-lg bg-white/70 px-3 py-2 dark:bg-zinc-900/60">
          <div className="font-medium">{task.expectedTitle}</div>
          <div className="mt-1 text-zinc-500 dark:text-zinc-400">
            {STATUS_LABELS[task.expectedStatus]} <span aria-hidden="true">→</span> {STATUS_LABELS[task.status]}
          </div>
        </div>
      ))}
    </div>
    {proposal.status === 'pending' && (
      <footer className="flex justify-end gap-2 border-t border-amber-200/80 px-3.5 py-2.5 dark:border-amber-900/60">
        <button
          type="button"
          onClick={onReject}
          className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/5"
        >
          <X className="h-3.5 w-3.5" />
          Отклонить
        </button>
        <button
          type="button"
          onClick={() => {
            grantScopedSideEffectClickApproval('project.task.mutate', proposal.projectId);
            onApply();
          }}
          className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
        >
          <Check className="h-3.5 w-3.5" />
          Подтвердить и сохранить
        </button>
      </footer>
    )}
  </section>
);
