import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Blocks,
  CheckCircle2,
  Loader2,
  Power,
  PowerOff,
  RefreshCw,
  Shield,
  Sliders,
  Trash2,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
} from '../../components/shared/UniversalList';
import {
  refreshModuleSystemStatus,
  toggleBuiltinModuleEnabled,
  uninstallModuleEntry,
  useModuleSystemStatus,
  type ClientModuleRuntimeItem,
} from '../../modules/moduleStatusClient';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { ModulesSectionId } from '../../types/onecore';
import { cn } from '../../utils/cn';

const STATUS_BADGES: Record<string, { label: string; className: string }> = {
  active: {
    label: 'active',
    className:
      'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300',
  },
  registered: {
    label: 'registered',
    className:
      'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300',
  },
  disabled: {
    label: 'disabled',
    className:
      'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  },
  failed: {
    label: 'failed',
    className:
      'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300',
  },
  uninstalled: {
    label: 'uninstalled',
    className:
      'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
  },
};

export const ModulesPage: React.FC = () => {
  const { modulesSection, setModulesSection, setActiveTab } = useOneCoreStore();
  const snapshot = useModuleSystemStatus();

  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled' | 'failed'>('all');
  const [busyModuleId, setBusyModuleId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [cleanupTargetId, setCleanupTargetId] = useState<string | null>(null);
  const [removeConfigFlag, setRemoveConfigFlag] = useState(false);
  const [removeDataFlag, setRemoveDataFlag] = useState(false);

  useEffect(() => {
    if (!snapshot.loaded && !snapshot.loading) {
      void refreshModuleSystemStatus();
    }
  }, [snapshot.loaded, snapshot.loading]);

  const builtinModules = useMemo(
    () => snapshot.modules.filter((mod) => mod.source === 'builtin'),
    [snapshot.modules],
  );
  const externalModules = useMemo(
    () => snapshot.modules.filter((mod) => mod.source === 'external'),
    [snapshot.modules],
  );
  const connectedModules = useMemo(
    () => snapshot.modules.filter((mod) => mod.enabled && mod.status === 'active'),
    [snapshot.modules],
  );

  const sectionModules = useMemo(() => {
    if (modulesSection === 'external') return externalModules;
    if (modulesSection === 'connected') return connectedModules;
    return builtinModules;
  }, [builtinModules, connectedModules, externalModules, modulesSection]);

  const filteredModules = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('ru-RU');
    return sectionModules.filter((mod) => {
      if (statusFilter !== 'all' && mod.status !== statusFilter) return false;
      if (!q) return true;
      return [mod.id, mod.manifest.name, mod.manifest.description ?? '', mod.manifest.version, mod.status]
        .join(' ')
        .toLocaleLowerCase('ru-RU')
        .includes(q);
    });
  }, [searchQuery, sectionModules, statusFilter]);

  const selectedModule = useMemo(
    () => (selectedModuleId ? snapshot.modules.find((mod) => mod.id === selectedModuleId) ?? null : null),
    [selectedModuleId, snapshot.modules],
  );

  const activeCount = connectedModules.length;
  const disabledCount = snapshot.modules.filter((mod) => mod.status === 'disabled').length;
  const failedCount = snapshot.modules.filter((mod) => mod.status === 'failed').length;

  const handleToggleModule = async (mod: ClientModuleRuntimeItem) => {
    const nextEnabled = !mod.enabled;
    setBusyModuleId(mod.id);
    setActionError(null);
    setActionSuccess(null);
    try {
      await toggleBuiltinModuleEnabled(mod.id, nextEnabled);
      setActionSuccess(
        nextEnabled
          ? `Модуль «${mod.manifest.name}» включён.`
          : `Модуль «${mod.manifest.name}» отключён. Пользовательские данные сохранены.`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось изменить состояние модуля.');
    } finally {
      setBusyModuleId(null);
    }
  };

  const handleUninstallOrCleanup = async (mod: ClientModuleRuntimeItem) => {
    setBusyModuleId(mod.id);
    setActionError(null);
    setActionSuccess(null);
    try {
      const { uninstallResult } = await uninstallModuleEntry(mod.id, {
        removeConfig: removeConfigFlag,
        removeData: removeDataFlag,
      });
      setCleanupTargetId(null);
      setRemoveConfigFlag(false);
      setRemoveDataFlag(false);
      setActionSuccess(
        `Модуль «${mod.manifest.name}»: ${uninstallResult.codeRemoved ? 'код удалён' : 'модуль отключён (код ядра сохранён)'}; конфигурация ${uninstallResult.configRemoved ? 'удалена' : 'сохранена'}; данные ${uninstallResult.dataRemoved ? 'удалены' : 'сохранены'}.`,
      );
      if (mod.source === 'external' && uninstallResult.codeRemoved) {
        setSelectedModuleId(null);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось выполнить удаление модуля.');
    } finally {
      setBusyModuleId(null);
    }
  };

  const renderModuleDetail = (mod: ClientModuleRuntimeItem) => {
    const badge = STATUS_BADGES[mod.status] ?? STATUS_BADGES.disabled;
    const isBusy = busyModuleId === mod.id;
    const moduleContribs = {
      ui: snapshot.contributions.ui.filter((c) => c.moduleId === mod.id),
      server: snapshot.contributions.server.filter((c) => c.moduleId === mod.id),
      tools: snapshot.contributions.tools.filter((c) => c.moduleId === mod.id),
      config: snapshot.contributions.config.filter((c) => c.moduleId === mod.id),
      blocks: mod.manifest.contributions.blocks ?? [],
    };

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setSelectedModuleId(null);
              setCleanupTargetId(null);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            ← Назад к списку
          </button>

          <div className="flex flex-wrap items-center gap-2">
            {mod.source === 'builtin' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleToggleModule(mod)}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap',
                  mod.enabled
                    ? 'border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200 dark:hover:bg-emerald-900/60',
                )}
              >
                {isBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : mod.enabled ? (
                  <PowerOff className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Power className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {mod.enabled ? 'Отключить модуль' : 'Включить модуль'}
              </button>
            )}
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                setCleanupTargetId((prev) => (prev === mod.id ? null : mod.id));
                setRemoveConfigFlag(false);
                setRemoveDataFlag(false);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {mod.source === 'external' ? 'Удалить модуль' : 'Очистка данных'}
            </button>
          </div>
        </div>

        <section className="rounded-xl border border-zinc-200 bg-white p-5 space-y-4 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {mod.manifest.name}
                </h2>
                <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
                  {mod.id}@{mod.manifest.version}
                </span>
                <span className={cn('rounded-md border px-2 py-0.5 text-xs font-medium', badge.className)}>
                  {badge.label}
                </span>
                <span className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-xs text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  {mod.source === 'builtin' ? 'builtin' : 'external (metadata-only)'}
                </span>
              </div>
              {mod.manifest.description && (
                <p className="text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {mod.manifest.description}
                </p>
              )}
            </div>
          </div>

          {cleanupTargetId === mod.id && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs dark:border-amber-900/50 dark:bg-amber-950/30">
              <div className="font-medium text-amber-900 dark:text-amber-200">
                Разделение при{' '}
                {mod.source === 'external' ? 'удалении внешнего модуля' : 'деактивации встроенного модуля'}
              </div>
              <p className="mt-1 text-amber-800/90 dark:text-amber-300/90">
                {mod.source === 'external'
                  ? 'Код модуля будет удалён из DATA/MODULES/external. Конфигурация и пользовательские данные сохраняются, пока не отмечены ниже.'
                  : 'Код встроенного модуля является частью платформы и будет только отключён. Ниже можно выборочно сбросить его конфигурацию или пользовательские данные.'}
              </p>
              <div className="mt-2.5 flex flex-wrap gap-4 text-zinc-800 dark:text-zinc-200">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={removeConfigFlag}
                    onChange={(e) => setRemoveConfigFlag(e.target.checked)}
                    className="rounded border-zinc-300"
                  />
                  Удалить конфигурацию модуля
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={removeDataFlag}
                    onChange={(e) => setRemoveDataFlag(e.target.checked)}
                    className="rounded border-zinc-300"
                  />
                  Удалить пользовательские данные
                </label>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleUninstallOrCleanup(mod)}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  Подтвердить
                </button>
                <button
                  type="button"
                  onClick={() => setCleanupTargetId(null)}
                  className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          <div className="grid gap-3 text-xs text-zinc-600 dark:text-zinc-400 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500">Совместимость</div>
              <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
                {mod.compatibility.compatible ? 'compatible' : 'incompatible'} · API v{mod.compatibility.runtimeApiVersion}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500">Зависимости</div>
              <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
                {mod.dependencies.length === 0
                  ? 'нет'
                  : mod.dependencies.map((dep) => `${dep.id} (${dep.satisfied ? 'ok' : 'missing'})`).join(', ')}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500">Разрешения</div>
              <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
                {mod.grantedPermissions.length}/{mod.requestedPermissions.length} выдано
              </div>
            </div>
            <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-3 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500">Contributions</div>
              <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
                UI:{moduleContribs.ui.length} · API:{moduleContribs.server.length} · Tools:{moduleContribs.tools.length} · Blocks:{moduleContribs.blocks.length}
              </div>
            </div>
          </div>

          {mod.requestedPermissions.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-zinc-500">Запрашиваемые разрешения</div>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <Shield className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                {mod.requestedPermissions.map((perm) => {
                  const granted = mod.grantedPermissions.includes(perm);
                  return (
                    <span
                      key={perm}
                      className={cn(
                        'rounded border px-1.5 py-0.5 font-mono',
                        granted
                          ? 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                          : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-300',
                      )}
                    >
                      {perm}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {mod.errors.length > 0 && (
            <div className="rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200 space-y-1">
              {mod.errors.map((err, index) => (
                <div key={index} className="flex items-start gap-1.5">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{err}</span>
                </div>
              ))}
            </div>
          )}

          {mod.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200 space-y-1">
              {mod.warnings.map((warn, index) => (
                <div key={index} className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{warn}</span>
                </div>
              ))}
            </div>
          )}

          <div className="grid gap-3 pt-1 lg:grid-cols-2">
            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800 space-y-2">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                UI-вкладки и маршруты ({moduleContribs.ui.length})
              </div>
              {moduleContribs.ui.length === 0 ? (
                <p className="text-xs text-zinc-500">Нет зарегистрированных UI-вкладок.</p>
              ) : (
                <div className="space-y-1.5">
                  {moduleContribs.ui.map((uiItem) => (
                    <div
                      key={uiItem.contributionId}
                      className="flex items-center justify-between gap-2 rounded-lg border border-zinc-100 bg-zinc-50 px-2.5 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/50"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-zinc-800 dark:text-zinc-200">{uiItem.contributionId}</div>
                        <div className="font-mono text-[10px] text-zinc-500">runtime: {uiItem.runtimeKey}</div>
                      </div>
                      {mod.enabled && mod.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('modules' as never)}
                          className="shrink-0 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-blue-600 hover:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-blue-400"
                        >
                          Открыть
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-zinc-200 p-3 dark:border-zinc-800 space-y-2">
              <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                Серверные маршруты и инструменты ({moduleContribs.server.length + moduleContribs.tools.length})
              </div>
              {moduleContribs.server.length === 0 && moduleContribs.tools.length === 0 ? (
                <p className="text-xs text-zinc-500">Дополнительные серверные маршруты и tools отсутствуют.</p>
              ) : (
                <div className="space-y-1.5 font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                  {moduleContribs.server.map((srv) => (
                    <div key={srv.contributionId} className="rounded-md bg-zinc-50 px-2.5 py-1.5 dark:bg-zinc-900/50">
                      API: {srv.runtimeKey}
                    </div>
                  ))}
                  {moduleContribs.tools.map((tool) => (
                    <div key={tool.contributionId} className="rounded-md bg-zinc-50 px-2.5 py-1.5 dark:bg-zinc-900/50">
                      Tool: {tool.runtimeKey} ({tool.contributionId})
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    );
  };

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'refresh-modules',
            label: 'Обновить статус',
            icon: <RefreshCw className={snapshot.loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />,
            onClick: () => void refreshModuleSystemStatus(),
            disabled: snapshot.loading,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Blocks className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Модули</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Разделы модулей"
            selectedId={modulesSection}
            onSelect={(id) => {
              setModulesSection(id as ModulesSectionId);
              setSelectedModuleId(null);
            }}
            items={[
              { id: 'builtin', label: 'Встроенные', icon: <Blocks className="h-3.5 w-3.5" /> },
              { id: 'external', label: 'Сторонние', icon: <Shield className="h-3.5 w-3.5" /> },
              { id: 'connected', label: 'Подключённые', icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
            ]}
            footer={
              <div className="mt-2 pb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    Встроенных: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{builtinModules.length}</strong>
                  </span>
                  <span>
                    Сторонних: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{externalModules.length}</strong>
                  </span>
                  <span>
                    Подключённых: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{activeCount}</strong>
                  </span>
                  <span>
                    Отключено: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{disabledCount}</strong>
                  </span>
                  {failedCount > 0 && (
                    <span className="text-rose-600 dark:text-rose-400">
                      Ошибок: <strong className="font-medium">{failedCount}</strong>
                    </span>
                  )}
                </div>
                <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500">
                  <Sliders className="h-3 w-3 text-blue-500" aria-hidden="true" />
                  Встроенные модули работают в режиме MIXED; сторонние регистрируются как metadata-only
                </span>
              </div>
            }
          />

          <div className="min-h-0 flex-1 overflow-y-auto pb-5 space-y-4">
            {actionError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200"
              >
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{actionError}</span>
              </div>
            )}

            {actionSuccess && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{actionSuccess}</span>
              </div>
            )}

            {selectedModule ? (
              renderModuleDetail(selectedModule)
            ) : (
              <div>
                <UniversalListToolbar
                  searchValue={searchQuery}
                  onSearchChange={setSearchQuery}
                  searchPlaceholder="Поиск модулей по названию, идентификатору, версии или описанию…"
                  searchAriaLabel="Поиск модулей"
                  filters={[
                    {
                      id: 'module-status',
                      ariaLabel: 'Фильтр по статусу модуля',
                      value: statusFilter,
                      onChange: (val) => setStatusFilter(val as typeof statusFilter),
                      options: [
                        { value: 'all', label: 'Все статусы' },
                        { value: 'active', label: 'Активные' },
                        { value: 'disabled', label: 'Отключённые' },
                        { value: 'failed', label: 'С ошибкой' },
                      ],
                    },
                  ]}
                />

                <UniversalListStateView
                  loading={snapshot.loading}
                  loadingText="Загрузка состояния модулей…"
                  error={snapshot.error}
                  onRetry={() => void refreshModuleSystemStatus()}
                  totalCount={sectionModules.length}
                  filteredCount={filteredModules.length}
                  hasSearch={Boolean(searchQuery.trim())}
                  hasActiveFilters={statusFilter !== 'all'}
                  onResetSearch={() => setSearchQuery('')}
                  onResetFilters={() => setStatusFilter('all')}
                  emptyIcon={
                    modulesSection === 'external' ? (
                      <Shield className="h-8 w-8 text-zinc-400" aria-hidden="true" />
                    ) : (
                      <Blocks className="h-8 w-8 text-zinc-400" aria-hidden="true" />
                    )
                  }
                  emptyTitle={
                    modulesSection === 'external'
                      ? 'Сторонние модули не найдены'
                      : modulesSection === 'connected'
                        ? 'Нет подключённых модулей'
                        : 'Встроенные модули не обнаружены'
                  }
                  emptyDescription={
                    modulesSection === 'external'
                      ? 'В каталоге сторонних модулей нет зарегистрированных манифестов. Исполнение стороннего кода отключено.'
                      : modulesSection === 'connected'
                        ? 'Включите встроенные модули во вкладке «Встроенные», чтобы они отобразились здесь.'
                        : 'Модульная система ещё не зарегистрировала встроенные модули.'
                  }
                >
                  {filteredModules.map((mod) => {
                    const badge = STATUS_BADGES[mod.status] ?? STATUS_BADGES.disabled;
                    const isBusy = busyModuleId === mod.id;
                    const uiCount = snapshot.contributions.ui.filter((c) => c.moduleId === mod.id).length;
                    const srvCount = snapshot.contributions.server.filter((c) => c.moduleId === mod.id).length;
                    const toolsCount = snapshot.contributions.tools.filter((c) => c.moduleId === mod.id).length;

                    return (
                      <UniversalListCard
                        key={mod.id}
                        icon={
                          mod.source === 'external' ? (
                            <Shield className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Blocks className="h-4 w-4" aria-hidden="true" />
                          )
                        }
                        title={mod.manifest.name}
                        badges={
                          <>
                            <span className="font-mono text-[10px] text-zinc-400">
                              {mod.id}@{mod.manifest.version}
                            </span>
                            <span className={cn('rounded border px-1.5 py-0.5 text-[10px] font-medium', badge.className)}>
                              {badge.label}
                            </span>
                            <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                              {mod.source === 'builtin' ? 'builtin' : 'external'}
                            </span>
                          </>
                        }
                        subtitle={mod.manifest.description || 'Описание модуля не задано'}
                        meta={
                          <>
                            <span className="font-mono">
                              UI: {uiCount} · API: {srvCount} · Tools: {toolsCount}
                            </span>
                            <span className="font-mono">
                              Разрешения: {mod.grantedPermissions.length}/{mod.requestedPermissions.length}
                            </span>
                            {mod.errors.length > 0 && (
                              <span className="font-medium text-rose-600 dark:text-rose-400">
                                Ошибок: {mod.errors.length}
                              </span>
                            )}
                          </>
                        }
                        onOpen={() => setSelectedModuleId(mod.id)}
                        openAriaLabel={`Открыть карточку модуля ${mod.manifest.name}`}
                        actions={
                          <div className="flex items-center gap-1.5">
                            {mod.source === 'builtin' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleModule(mod)}
                                className={cn(
                                  'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap',
                                  mod.enabled
                                    ? 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                                    : 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
                                )}
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : mod.enabled ? (
                                  <PowerOff className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <Power className="h-3 w-3" aria-hidden="true" />
                                )}
                                {mod.enabled ? 'Отключить' : 'Включить'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setSelectedModuleId(mod.id)}
                              className="inline-flex h-7 items-center rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-blue-950/40 dark:hover:text-blue-300 whitespace-nowrap"
                            >
                              Открыть
                            </button>
                          </div>
                        }
                        onDelete={
                          mod.source === 'external'
                            ? () => {
                                setSelectedModuleId(mod.id);
                                setCleanupTargetId(mod.id);
                              }
                            : undefined
                        }
                        deleteAriaLabel={`Удалить модуль ${mod.manifest.name}`}
                        deleteTitle="Удалить внешний модуль"
                      />
                    );
                  })}
                </UniversalListStateView>
              </div>
            )}
          </div>
        </div>
      </PageContent>
    </PageLayout>
  );
};
