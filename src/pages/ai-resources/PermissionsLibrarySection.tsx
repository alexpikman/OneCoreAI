import React, { useMemo, useState } from 'react';
import { Shield } from 'lucide-react';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { PermissionPolicy } from '../../types/onecore';
import { cn } from '../../utils/cn';

type PolicyFilter = 'all' | PermissionPolicy;

export const PermissionsLibrarySection: React.FC = () => {
  const { permissions, setPermissionPolicy, settingsSaveStatus } = useOneCoreStore();
  const [searchQuery, setSearchQuery] = useState('');
  const [policyFilter, setPolicyFilter] = useState<PolicyFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const categories = useMemo(
    () => Array.from(new Set(permissions.map((rule) => rule.category))),
    [permissions],
  );

  const visiblePermissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return permissions.filter((rule) => {
      if (policyFilter !== 'all' && rule.policy !== policyFilter) return false;
      if (categoryFilter !== 'all' && rule.category !== categoryFilter) return false;
      if (!q) return true;
      return `${rule.title} ${rule.description} ${rule.category} ${rule.id}`
        .toLowerCase()
        .includes(q);
    });
  }, [permissions, searchQuery, policyFilter, categoryFilter]);

  return (
    <section
      id="agent-block-permissions"
      className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Библиотека разрешений
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Политики Авто, Запрос и Запрет сохраняются на сервер автоматически и применяются ядром перед выполнением каждого действия.
          </p>
        </div>
        <div className="flex items-center gap-2 font-mono text-xs text-zinc-500 tabular-nums">
          <span
            className={cn(
              'rounded px-1.5 py-0.5 text-[10px]',
              settingsSaveStatus === 'saving'
                ? 'bg-blue-500/10 text-blue-600 dark:text-blue-400'
                : settingsSaveStatus === 'error'
                  ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                  : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
            )}
          >
            {settingsSaveStatus === 'saving'
              ? 'Сохранение…'
              : settingsSaveStatus === 'error'
                ? 'Ошибка синхронизации'
                : 'Синхронизировано'}
          </span>
          <span>{permissions.length} правил</span>
        </div>
      </div>

      <UniversalListToolbar
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Поиск по правилам, описанию и категориям разрешений…"
        searchAriaLabel="Поиск по библиотеке разрешений"
        filters={[
          {
            id: 'permissions-category-filter',
            ariaLabel: 'Категория разрешения',
            value: categoryFilter,
            onChange: setCategoryFilter,
            options: [
              { value: 'all', label: 'Все категории' },
              ...categories.map((cat) => ({ value: cat, label: cat })),
            ],
          },
          {
            id: 'permissions-policy-filter',
            ariaLabel: 'Политика разрешения',
            value: policyFilter,
            onChange: (val) => setPolicyFilter(val as PolicyFilter),
            options: [
              { value: 'all', label: 'Все политики' },
              { value: 'allow', label: 'Авто' },
              { value: 'ask', label: 'Запрос' },
              { value: 'deny', label: 'Запрет' },
            ],
          },
        ]}
      />

      <UniversalListStateView
        totalCount={permissions.length}
        filteredCount={visiblePermissions.length}
        hasSearch={Boolean(searchQuery.trim())}
        hasActiveFilters={policyFilter !== 'all' || categoryFilter !== 'all'}
        emptyIcon={<Shield className="h-8 w-8 text-zinc-400" />}
        emptyTitle="Правила разрешений не настроены"
        onResetSearch={() => setSearchQuery('')}
        onResetFilters={() => {
          setCategoryFilter('all');
          setPolicyFilter('all');
        }}
      >
        <div className="space-y-2">
          {visiblePermissions.map((rule) => (
            <UniversalListCard
              key={rule.id}
              icon={<Shield className="h-4 w-4 text-blue-500" />}
              title={rule.title}
              badges={
                <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {rule.category}
                </span>
              }
              subtitle={rule.description}
              actions={
                <div className="inline-flex shrink-0 items-center rounded-lg bg-zinc-200/80 p-0.5 dark:bg-zinc-800">
                  {(
                    [
                      { val: 'allow', label: 'Авто' },
                      { val: 'ask', label: 'Запрос' },
                      { val: 'deny', label: 'Запрет' },
                    ] as { val: PermissionPolicy; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => setPermissionPolicy(rule.id, opt.val)}
                      className={cn(
                        'rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap',
                        rule.policy === opt.val
                          ? opt.val === 'deny'
                            ? 'bg-rose-600 text-white'
                            : opt.val === 'ask'
                              ? 'bg-amber-600 text-white'
                              : 'bg-emerald-600 text-white'
                          : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200',
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              }
            />
          ))}
        </div>
      </UniversalListStateView>
    </section>
  );
};
