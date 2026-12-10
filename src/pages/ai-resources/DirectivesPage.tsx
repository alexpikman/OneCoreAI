import React, { useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { ModelDirective } from '../../types/onecore';

type DirectiveFilter = 'Все' | ModelDirective['category'];

const DIRECTIVE_CATEGORIES: DirectiveFilter[] = [
  'Все',
  'Качество кода',
  'Архитектура',
  'Безопасность',
  'Стиль ответа',
];

export const DirectivesPage: React.FC = () => {
  const { directives, toggleDirective, addCustomDirective } = useOneCoreStore();

  const [query, setQuery] = useState('');
  const [directiveCategoryFilter, setDirectiveCategoryFilter] = useState<DirectiveFilter>('Все');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [createOpen, setCreateOpen] = useState(false);

  const [dirTitle, setDirTitle] = useState('');
  const [dirInstruction, setDirInstruction] = useState('');
  const [dirCategory, setDirCategory] = useState<ModelDirective['category']>('Качество кода');

  const visibleDirectives = useMemo(() => {
    const q = query.trim().toLowerCase();
    return directives.filter((dir) => {
      if (directiveCategoryFilter !== 'Все' && dir.category !== directiveCategoryFilter) return false;
      if (statusFilter === 'enabled' && !dir.enabled) return false;
      if (statusFilter === 'disabled' && dir.enabled) return false;
      if (!q) return true;
      return `${dir.title} ${dir.instruction} ${dir.category}`.toLowerCase().includes(q);
    });
  }, [directiveCategoryFilter, statusFilter, query, directives]);

  const handleAddDirective = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirTitle.trim() || !dirInstruction.trim()) return;
    addCustomDirective({
      category: dirCategory,
      title: dirTitle.trim(),
      instruction: dirInstruction.trim(),
      enabled: true,
    });
    setDirTitle('');
    setDirInstruction('');
    setDirCategory('Качество кода');
    setCreateOpen(false);
  };

  return (
    <section
      id="agent-block-directives"
      className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Системные указания (Directives)
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Фильтруйте директивы по категориям и добавляйте собственные правила в системный промпт.
          </p>
        </div>
        <span className="font-mono text-xs text-zinc-500 tabular-nums">
          {directives.filter((d) => d.enabled).length} / {directives.length} активно
        </span>
      </div>

      <UniversalListToolbar
        searchValue={query}
        onSearchChange={setQuery}
        searchPlaceholder="Поиск по системным указаниям…"
        searchAriaLabel="Поиск по системным указаниям"
        filters={[
          {
            id: 'directive-category-filter',
            ariaLabel: 'Категория указания',
            value: directiveCategoryFilter,
            onChange: (value) => setDirectiveCategoryFilter(value as DirectiveFilter),
            options: DIRECTIVE_CATEGORIES.map((category) => ({ value: category, label: category })),
          },
          {
            id: 'directive-status-filter',
            ariaLabel: 'Статус активности',
            value: statusFilter,
            onChange: (value) => setStatusFilter(value as 'all' | 'enabled' | 'disabled'),
            options: [
              { value: 'all', label: 'Все статусы' },
              { value: 'enabled', label: 'Активные' },
              { value: 'disabled', label: 'Отключённые' },
            ],
          },
        ]}
        addAction={{
          label: 'ДОБАВИТЬ',
          onClick: () => setCreateOpen(true),
          ariaLabel: 'Добавить новое указание',
        }}
      />

      <UniversalListStateView
        totalCount={directives.length}
        filteredCount={visibleDirectives.length}
        hasSearch={Boolean(query.trim())}
        hasActiveFilters={directiveCategoryFilter !== 'Все' || statusFilter !== 'all'}
        emptyIcon={<ShieldCheck className="h-8 w-8 text-zinc-400" />}
        emptyTitle="Системных указаний пока нет"
        emptyDescription="Добавьте первое правило для системного промпта агента."
        onResetSearch={() => setQuery('')}
        onResetFilters={() => {
          setDirectiveCategoryFilter('Все');
          setStatusFilter('all');
        }}
      >
        <div className="space-y-2.5">
          {visibleDirectives.map((dir) => (
            <UniversalListCard
              key={dir.id}
              icon={<ShieldCheck className="h-4 w-4 text-blue-500" />}
              selected={dir.enabled}
              title={dir.title}
              badges={
                <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {dir.category}
                </span>
              }
              subtitle={dir.instruction}
              onOpen={() => toggleDirective(dir.id)}
              openAriaLabel={`Переключить указание «${dir.title}»`}
              actions={
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    checked={dir.enabled}
                    onChange={() => toggleDirective(dir.id)}
                    className="rounded accent-blue-600"
                  />
                  <span>{dir.enabled ? 'Вкл.' : 'Выкл.'}</span>
                </label>
              }
            />
          ))}
        </div>
      </UniversalListStateView>

      <UniversalModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Добавить новое указание"
        subtitle="Пользовательское правило включается в системный промпт агента."
        footer={
          <>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="h-8 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Отмена
            </button>
            <button
              type="submit"
              form="create-directive-modal-form"
              disabled={!dirTitle.trim() || !dirInstruction.trim()}
              className="h-8 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-45 whitespace-nowrap"
            >
              Добавить
            </button>
          </>
        }
      >
        <form id="create-directive-modal-form" onSubmit={handleAddDirective} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">Название правила</label>
              <input
                type="text"
                required
                value={dirTitle}
                onChange={(e) => setDirTitle(e.target.value)}
                placeholder="Название правила"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">Категория</label>
              <select
                value={dirCategory}
                onChange={(e) => setDirCategory(e.target.value as ModelDirective['category'])}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="Качество кода">Качество кода</option>
                <option value="Архитектура">Архитектура</option>
                <option value="Безопасность">Безопасность</option>
                <option value="Стиль ответа">Стиль ответа</option>
              </select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">Текст инструкции для модели</label>
            <textarea
              rows={3}
              required
              value={dirInstruction}
              onChange={(e) => setDirInstruction(e.target.value)}
              placeholder="Текст инструкции для модели..."
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>
        </form>
      </UniversalModal>
    </section>
  );
};
