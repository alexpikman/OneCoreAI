import React, { useMemo, useState } from 'react';
import { Bot } from 'lucide-react';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { AgentMode, ModelRole } from '../../types/onecore';
import { requestDeleteWarning } from '../../utils/deleteWarning';

export const AgentRolesPage: React.FC = () => {
  const {
    roles,
    enabledRoleIds,
    toggleAgentRole,
    setActiveRole,
    addCustomRole,
    deleteCustomRole,
    localModels,
    activeModelId,
  } = useOneCoreStore();

  const [query, setQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<'all' | AgentMode>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [viewingRole, setViewingRole] = useState<ModelRole | null>(null);

  const [roleName, setRoleName] = useState('');
  const [roleTagline, setRoleTagline] = useState('');
  const [rolePrompt, setRolePrompt] = useState('');
  const [roleMode, setRoleMode] = useState<AgentMode>('act');
  const [roleTemp, setRoleTemp] = useState(0.2);

  const activeModel = localModels.find((m) => m.id === activeModelId);

  const visibleRoles = useMemo(() => {
    const q = query.trim().toLowerCase();
    return roles.filter((role) => {
      const isActive = enabledRoleIds.includes(role.id);
      if (modeFilter !== 'all' && role.defaultMode !== modeFilter) return false;
      if (statusFilter === 'active' && !isActive) return false;
      if (statusFilter === 'inactive' && isActive) return false;
      if (!q) return true;
      return `${role.name} ${role.tagline} ${role.systemPrompt} ${role.defaultMode}`
        .toLowerCase()
        .includes(q);
    });
  }, [roles, enabledRoleIds, modeFilter, statusFilter, query]);

  const handleCreateRole = (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleName.trim() || !rolePrompt.trim()) return;
    addCustomRole({
      name: roleName.trim(),
      persona: 'custom',
      tagline: roleTagline.trim() || 'Пользовательская системная роль',
      systemPrompt: rolePrompt.trim(),
      defaultMode: roleMode,
      recommendedTemp: roleTemp,
      accentHex: '#06B6D4',
    });
    setRoleName('');
    setRoleTagline('');
    setRolePrompt('');
    setRoleMode('act');
    setRoleTemp(0.2);
    setCreateOpen(false);
  };

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Доступные роли {activeModel ? `для модели ${activeModel.name}` : ''}
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Каталог специализаций, промптов, режимов PLAN/ACT, температуры и активности ролей в чате.
          </p>
        </div>
        <span className="font-mono text-xs text-zinc-500 tabular-nums">
          {enabledRoleIds.length} / {roles.length} активны
        </span>
      </div>

      <UniversalListToolbar
        searchValue={query}
        onSearchChange={setQuery}
        searchPlaceholder="Поиск по названию, специализации или промпту роли…"
        searchAriaLabel="Поиск по ролям агента"
        filters={[
          {
            id: 'role-mode-filter',
            ariaLabel: 'Режим роли',
            value: modeFilter,
            onChange: (value) => setModeFilter(value as 'all' | AgentMode),
            options: [
              { value: 'all', label: 'Все режимы' },
              { value: 'act', label: 'ACT' },
              { value: 'plan', label: 'PLAN' },
            ],
          },
          {
            id: 'role-status-filter',
            ariaLabel: 'Статус роли',
            value: statusFilter,
            onChange: (value) => setStatusFilter(value as 'all' | 'active' | 'inactive'),
            options: [
              { value: 'all', label: 'Все статусы' },
              { value: 'active', label: 'Активные' },
              { value: 'inactive', label: 'Выкл.' },
            ],
          },
        ]}
        addAction={{
          label: 'ДОБАВИТЬ',
          onClick: () => setCreateOpen(true),
          ariaLabel: 'Создать новую роль агента',
        }}
      />

      <UniversalListStateView
        totalCount={roles.length}
        filteredCount={visibleRoles.length}
        hasSearch={Boolean(query.trim())}
        hasActiveFilters={modeFilter !== 'all' || statusFilter !== 'all'}
        emptyIcon={<Bot className="h-8 w-8 text-zinc-400" />}
        emptyTitle="Роли агента не добавлены"
        emptyDescription="Создайте первую пользовательскую роль агента с помощью кнопки «+ ДОБАВИТЬ»."
        onResetSearch={() => setQuery('')}
        onResetFilters={() => {
          setModeFilter('all');
          setStatusFilter('all');
        }}
      >
        <div className="space-y-2.5">
          {visibleRoles.map((r) => {
            const active = enabledRoleIds.includes(r.id);
            return (
              <UniversalListCard
                key={r.id}
                icon={<Bot className="h-4 w-4 text-blue-500" />}
                selected={active}
                title={r.name}
                badges={
                  <>
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {r.defaultMode.toUpperCase()}
                    </span>
                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 tabular-nums dark:bg-zinc-800 dark:text-zinc-400">
                      temp {r.recommendedTemp.toFixed(2)}
                    </span>
                    {r.isCustom && (
                      <span className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-700 dark:text-cyan-300">
                        Пользовательская
                      </span>
                    )}
                  </>
                }
                subtitle={
                  <div className="space-y-1">
                    <div>{r.tagline}</div>
                    <p className="line-clamp-2 text-[11px] text-zinc-500 dark:text-zinc-400">{r.systemPrompt}</p>
                  </div>
                }
                onOpen={() => setViewingRole(r)}
                openAriaLabel={`Открыть роль «${r.name}»`}
                actions={
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                      <input
                        type="checkbox"
                        checked={active}
                        onChange={() => toggleAgentRole(r.id)}
                        className="accent-blue-600"
                      />
                      <span className={active ? 'text-blue-600 dark:text-blue-400' : ''}>
                        {active ? 'Активна' : 'Выкл.'}
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setActiveRole(r.id)}
                      className="h-7 rounded-lg border border-zinc-200 px-2.5 text-[11px] font-medium text-blue-600 hover:bg-blue-50 dark:border-zinc-700 dark:text-blue-400 dark:hover:bg-blue-950/30 whitespace-nowrap"
                    >
                      Сделать основной в чате
                    </button>
                  </div>
                }
                onDelete={
                  r.isCustom
                    ? async () => {
                        const confirmed = await requestDeleteWarning({
                          variant: 'simple',
                          title: 'Удалить роль агента?',
                          description: 'Пользовательская роль будет удалена.',
                          itemName: r.name,
                        });
                        if (confirmed) deleteCustomRole(r.id);
                      }
                    : undefined
                }
                deleteAriaLabel={`Удалить роль «${r.name}»`}
                deleteTitle="Удалить роль"
              />
            );
          })}
        </div>
      </UniversalListStateView>

      <UniversalModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Создание новой роли"
        subtitle="Создайте и активируйте специализированную роль (например, Rust Performance Tuner или Security Auditor)."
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
              form="create-role-modal-form"
              disabled={!roleName.trim() || !rolePrompt.trim()}
              className="h-8 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
            >
              Создать и активировать роль
            </button>
          </>
        }
      >
        <form id="create-role-modal-form" onSubmit={handleCreateRole} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">Название роли</label>
              <input
                type="text"
                required
                value={roleName}
                onChange={(e) => setRoleName(e.target.value)}
                placeholder="Например: Системный оптимизатор"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">Краткая специализация</label>
              <input
                type="text"
                value={roleTagline}
                onChange={(e) => setRoleTagline(e.target.value)}
                placeholder="Профилирование памяти, SIMD и асинхронный Tokio"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">Системный промпт роли</label>
            <textarea
              rows={4}
              required
              value={rolePrompt}
              onChange={(e) => setRolePrompt(e.target.value)}
              placeholder="Опишите стиль мышления, формат ответов и приоритеты проверки кода..."
              className="w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400">Режим по умолчанию</label>
              <select
                value={roleMode}
                onChange={(e) => setRoleMode(e.target.value as AgentMode)}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              >
                <option value="act">Act (Диффы и терминал)</option>
                <option value="plan">Plan (Только анализ)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-600 tabular-nums dark:text-zinc-400">
                Temperature ({roleTemp.toFixed(2)})
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={roleTemp}
                onChange={(e) => setRoleTemp(parseFloat(e.target.value))}
                className="mt-2 w-full accent-blue-600"
              />
            </div>
          </div>
        </form>
      </UniversalModal>

      <UniversalModal
        open={Boolean(viewingRole)}
        onClose={() => setViewingRole(null)}
        title={viewingRole?.name ?? ''}
        subtitle={viewingRole?.tagline}
        footer={
          viewingRole ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setActiveRole(viewingRole.id);
                  setViewingRole(null);
                }}
                className="h-8 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500"
              >
                Сделать основной в чате
              </button>
              <button
                type="button"
                onClick={() => setViewingRole(null)}
                className="h-8 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Закрыть
              </button>
            </>
          ) : undefined
        }
      >
        {viewingRole && (
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-2 font-mono text-[11px] text-zinc-500">
              <span>Режим: {viewingRole.defaultMode.toUpperCase()}</span>
              <span>·</span>
              <span>Temperature: {viewingRole.recommendedTemp.toFixed(2)}</span>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-medium text-zinc-500">Системный промпт роли</div>
              <pre className="whitespace-pre-wrap rounded-xl border border-zinc-200 bg-zinc-50 p-3 font-mono text-xs leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                {viewingRole.systemPrompt}
              </pre>
            </div>
          </div>
        )}
      </UniversalModal>
    </div>
  );
};
