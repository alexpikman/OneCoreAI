import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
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
import {
  refreshModuleSystemStatus,
  toggleBuiltinModuleEnabled,
  uninstallModuleEntry,
  useModuleSystemStatus,
  type ClientModuleRuntimeItem,
} from '../../modules/moduleStatusClient';
import { cn } from '../../utils/cn';

const STATUS_BADGES: Record<string, { label: string; className: string }> = {
  active: {
    label: 'active',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300',
  },
  registered: {
    label: 'registered',
    className: 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300',
  },
  disabled: {
    label: 'disabled',
    className: 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  },
  failed: {
    label: 'failed',
    className: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300',
  },
  uninstalled: {
    label: 'uninstalled',
    className: 'border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400',
  },
};

export const SystemModulesView: React.FC = () => {
  const snapshot = useModuleSystemStatus();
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

  const builtinModules = snapshot.modules.filter((mod) => mod.source === 'builtin');
  const externalModules = snapshot.modules.filter((mod) => mod.source === 'external');
  const activeCount = builtinModules.filter((mod) => mod.status === 'active').length;
  const disabledCount = builtinModules.filter((mod) => mod.status === 'disabled').length;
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
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Не удалось выполнить удаление модуля.');
    } finally {
      setBusyModuleId(null);
    }
  };

  const renderModuleCard = (mod: ClientModuleRuntimeItem) => {
    const badge = STATUS_BADGES[mod.status] ?? STATUS_BADGES.disabled;
    const isBusy = busyModuleId === mod.id;
    const moduleContribs = {
      ui: snapshot.contributions.ui.filter((c) => c.moduleId === mod.id),
      server: snapshot.contributions.server.filter((c) => c.moduleId === mod.id),
      tools: snapshot.contributions.tools.filter((c) => c.moduleId === mod.id),
      config: snapshot.contributions.config.filter((c) => c.moduleId === mod.id),
    };

    return (
      <div
        key={mod.id}
        className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {mod.manifest.name}
              </span>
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
              <p className="text-xs text-zinc-600 dark:text-zinc-400">{mod.manifest.description}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {mod.source === 'builtin' && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void handleToggleModule(mod)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50',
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
                {mod.enabled ? 'Отключить' : 'Включить'}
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
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
              title="Управление кодом, конфигурацией и данными модуля"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {mod.source === 'external' ? 'Удалить' : 'Очистка данных'}
            </button>
          </div>
        </div>

        {cleanupTargetId === mod.id && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs dark:border-amber-900/50 dark:bg-amber-950/30">
            <div className="font-medium text-amber-900 dark:text-amber-200">
              Разделение при {mod.source === 'external' ? 'удалении внешнего модуля' : 'деактивации встроенного модуля'}
            </div>
            <p className="mt-1 text-amber-800/90 dark:text-amber-300/90">
              {mod.source === 'external'
                ? 'Код модуля будет удалён из DATA/MODULES/external. Конфигурация и пользовательские данные сохраняются, пока не отмечены ниже.'
                : 'Код встроенного модуля является частью платформы и будет только отключён. Ниже можно выборочно сбросить его конфигурацию или пользовательские данные.'}
            </p>
            <div className="mt-2.5 flex flex-wrap gap-4 text-zinc-800 dark:text-zinc-200">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeConfigFlag}
                  onChange={(e) => setRemoveConfigFlag(e.target.checked)}
                  className="rounded border-zinc-300"
                />
                Удалить конфигурацию модуля
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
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

        <div className="mt-3 grid gap-2 text-xs text-zinc-600 dark:text-zinc-400 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="text-[11px] text-zinc-500 dark:text-zinc-500">Совместимость</div>
            <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
              {mod.compatibility.compatible ? 'compatible' : 'incompatible'} · API v{mod.compatibility.runtimeApiVersion}
            </div>
          </div>
          <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="text-[11px] text-zinc-500 dark:text-zinc-500">Зависимости</div>
            <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
              {mod.dependencies.length === 0
                ? 'нет'
                : mod.dependencies.map((dep) => `${dep.id} (${dep.satisfied ? 'ok' : 'missing'})`).join(', ')}
            </div>
          </div>
          <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="text-[11px] text-zinc-500 dark:text-zinc-500">Разрешения</div>
            <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
              {mod.grantedPermissions.length}/{mod.requestedPermissions.length} выдано
            </div>
          </div>
          <div className="rounded-lg border border-zinc-100 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="text-[11px] text-zinc-500 dark:text-zinc-500">Contributions</div>
            <div className="mt-0.5 font-mono text-zinc-800 dark:text-zinc-200">
              UI:{moduleContribs.ui.length} · API:{moduleContribs.server.length} · Tools:{moduleContribs.tools.length} · Cfg:{moduleContribs.config.length} · Blocks:{mod.manifest.contributions.blocks?.length ?? 0}
            </div>
          </div>
        </div>

        {(mod.grantedPermissions.length > 0 || mod.requestedPermissions.length > 0) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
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
        )}

        {mod.errors.length > 0 && (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50/80 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
            {mod.errors.map((err, index) => (
              <div key={index} className="flex items-start gap-1.5">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{err}</span>
              </div>
            ))}
          </div>
        )}

        {mod.warnings.length > 0 && (
          <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            {mod.warnings.map((warn, index) => (
              <div key={index} className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{warn}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Активные встроенные модули</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {activeCount} / {builtinModules.length}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Отключено</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {disabledCount}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Ошибки модулей</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {failedCount}
          </div>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">Сторонние манифесты</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
            {externalModules.length}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
          <Sliders className="h-4 w-4 text-blue-500" aria-hidden="true" />
          <span>Встроенные модули работают в режиме MIXED; сторонние модули регистрируются без исполнения кода.</span>
        </div>
        <button
          type="button"
          onClick={() => void refreshModuleSystemStatus()}
          disabled={snapshot.loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', snapshot.loading && 'animate-spin')} aria-hidden="true" />
          Обновить статус
        </button>
      </div>

      {actionError && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {actionSuccess && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionSuccess}</span>
        </div>
      )}

      {snapshot.error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{snapshot.error}</span>
        </div>
      )}

      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          <Blocks className="h-4 w-4" aria-hidden="true" />
          <span>Встроенные модули ({builtinModules.length})</span>
        </div>
        {builtinModules.length === 0 ? (
          <div className="rounded-xl border border-zinc-200 bg-white p-4 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            Встроенные модули не обнаружены.
          </div>
        ) : (
          <div className="space-y-3">{builtinModules.map(renderModuleCard)}</div>
        )}
      </div>

      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          <Shield className="h-4 w-4" aria-hidden="true" />
          <span>Обнаруженные сторонние модули ({externalModules.length})</span>
        </div>
        {externalModules.length === 0 ? (
          <div className="rounded-xl border border-zinc-200 bg-white p-4 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            В каталоге сторонних модулей нет зарегистрированных манифестов. Исполнение стороннего кода отключено.
          </div>
        ) : (
          <div className="space-y-3">{externalModules.map(renderModuleCard)}</div>
        )}
      </div>
    </div>
  );
};
