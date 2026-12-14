import React, { useMemo, useState } from 'react';
import { Blocks, ExternalLink, Layers, ShieldAlert } from 'lucide-react';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';
import { cn } from '../../utils/cn';
import { OCC_CORE_MODULE_GROUPS, OCC_PLUGIN_POINTS } from './occRegistry';

interface OccModulesMapTabProps {
  onOpenFileInExplorer: (filePath: string) => void;
}

type ModuleMapEntry =
  | {
      kind: 'plugin';
      id: string;
      groupId: 'plugins';
      groupTitle: string;
      title: string;
      subtitle: string;
      path: string;
      statusOrCriticality: 'active' | 'extensible';
    }
  | {
      kind: 'core';
      id: string;
      groupId: string;
      groupTitle: string;
      title: string;
      subtitle: string;
      path: string;
      statusOrCriticality: 'critical' | 'high' | 'medium';
    };

export const OccModulesMapTab: React.FC<OccModulesMapTabProps> = ({
  onOpenFileInExplorer,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [levelFilter, setLevelFilter] = useState<string>('all');

  const allEntries = useMemo<ModuleMapEntry[]>(() => {
    const plugins: ModuleMapEntry[] = OCC_PLUGIN_POINTS.map((point) => ({
      kind: 'plugin',
      id: `plugin:${point.id}`,
      groupId: 'plugins',
      groupTitle: 'Точки расширения OCC',
      title: point.title,
      subtitle: point.description,
      path: point.extensionFile,
      statusOrCriticality: point.status,
    }));

    const core: ModuleMapEntry[] = OCC_CORE_MODULE_GROUPS.flatMap((group) =>
      group.modules.map((mod) => ({
        kind: 'core' as const,
        id: `core:${group.id}:${mod.path}`,
        groupId: group.id,
        groupTitle: group.title,
        title: mod.name,
        subtitle: `${group.subtitle} — ${mod.role}`,
        path: mod.path,
        statusOrCriticality: mod.criticality,
      })),
    );

    return [...plugins, ...core];
  }, []);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allEntries.filter((entry) => {
      if (groupFilter !== 'all' && entry.groupId !== groupFilter) return false;
      if (levelFilter !== 'all' && entry.statusOrCriticality !== levelFilter) return false;
      if (!q) return true;
      return `${entry.title} ${entry.subtitle} ${entry.path} ${entry.groupTitle}`
        .toLowerCase()
        .includes(q);
    });
  }, [allEntries, groupFilter, levelFilter, searchQuery]);

  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div>
          <div className="flex items-center gap-2">
            <Blocks className="h-4 w-4 text-blue-500" />
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Модульная карта и точки расширения ядра OneCore AI
            </h2>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Единый реестр модулей оркестратора, runtime-контрактов, политики и точек расширения. Нажмите на запись, чтобы открыть файл в разделе «Вся документация».
          </p>
        </div>
        <span className="font-mono text-xs text-zinc-500 tabular-nums">
          {filteredEntries.length} / {allEntries.length}
        </span>
      </div>

      <UniversalListToolbar
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Поиск по модулю, пути файла, группе или назначению…"
        searchAriaLabel="Поиск по модульной карте"
        filters={[
          {
            id: 'occ-modules-group-filter',
            ariaLabel: 'Группа модулей',
            value: groupFilter,
            onChange: setGroupFilter,
            options: [
              { value: 'all', label: `Все группы (${allEntries.length})` },
              { value: 'plugins', label: `Точки расширения (${OCC_PLUGIN_POINTS.length})` },
              ...OCC_CORE_MODULE_GROUPS.map((g) => ({
                value: g.id,
                label: `${g.title} (${g.modules.length})`,
              })),
            ],
          },
          {
            id: 'occ-modules-level-filter',
            ariaLabel: 'Критичность или статус',
            value: levelFilter,
            onChange: setLevelFilter,
            options: [
              { value: 'all', label: 'Любой уровень' },
              { value: 'critical', label: 'critical' },
              { value: 'high', label: 'high' },
              { value: 'medium', label: 'medium' },
              { value: 'active', label: 'active (plugin)' },
              { value: 'extensible', label: 'extensible (plugin)' },
            ],
          },
        ]}
      />

      <UniversalListStateView
        totalCount={allEntries.length}
        filteredCount={filteredEntries.length}
        hasSearch={Boolean(searchQuery.trim())}
        hasActiveFilters={groupFilter !== 'all' || levelFilter !== 'all'}
        emptyIcon={<Layers className="h-8 w-8 text-zinc-400" />}
        emptyTitle="Модули не найдены"
        onResetSearch={() => setSearchQuery('')}
        onResetFilters={() => {
          setGroupFilter('all');
          setLevelFilter('all');
        }}
      >
        <div className="space-y-2">
          {filteredEntries.map((entry) => (
            <UniversalListCard
              key={entry.id}
              icon={
                entry.kind === 'plugin' ? (
                  <Blocks className="h-4 w-4 text-blue-500" />
                ) : (
                  <Layers className="h-4 w-4 text-violet-500" />
                )
              }
              title={entry.title}
              badges={
                <>
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {entry.groupTitle}
                  </span>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                      entry.statusOrCriticality === 'critical'
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : entry.statusOrCriticality === 'high'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : entry.statusOrCriticality === 'active'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : entry.statusOrCriticality === 'extensible'
                              ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                              : 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-300',
                    )}
                  >
                    {entry.statusOrCriticality === 'critical' && <ShieldAlert className="h-3 w-3" />}
                    {entry.statusOrCriticality === 'active'
                      ? 'активно'
                      : entry.statusOrCriticality === 'extensible'
                        ? 'расширяемо'
                        : entry.statusOrCriticality}
                  </span>
                </>
              }
              subtitle={entry.subtitle}
              meta={<code className="font-mono text-[10.5px] text-blue-600 dark:text-blue-400">{entry.path}</code>}
              onOpen={() => onOpenFileInExplorer(entry.path)}
              openAriaLabel={`Открыть файл ${entry.path}`}
              actions={
                <span className="inline-flex h-7 w-7 items-center justify-center text-zinc-400">
                  <ExternalLink className="h-3.5 w-3.5" />
                </span>
              }
            />
          ))}
        </div>
      </UniversalListStateView>
    </section>
  );
};
