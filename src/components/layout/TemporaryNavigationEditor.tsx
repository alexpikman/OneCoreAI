import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, RefreshCw, Save } from 'lucide-react';
import {
  createDefaultNavigationLayout,
  validateNavigationLayout,
  type NavigationLayoutConfig,
  type NavigationLayoutGroup,
  type NavigationLayoutItem,
} from '../../../shared/contracts/navigationLayout';
import { BUILTIN_NAVIGATION_ICON_IDS } from '../../../shared/contracts/componentRegistry';
import { apiFetch } from '../../utils/apiFetch';

interface ConfigurationApiResponse {
  ok?: boolean;
  error?: string;
  configuration?: {
    revision?: number;
    config?: {
      navigation?: unknown;
    };
  } | null;
}

interface DraftApiResponse {
  ok?: boolean;
  error?: string;
  draft?: unknown;
  analysis?: {
    canApply?: boolean;
    diagnostics?: Array<{ message: string }>;
  };
  navigationValidation?: {
    valid?: boolean;
    diagnostics?: Array<{ message: string }>;
  } | null;
}

function moveItemWithinGroup(
  groups: NavigationLayoutGroup[],
  groupId: string,
  itemId: string,
  direction: -1 | 1,
): NavigationLayoutGroup[] {
  return groups.map((group) => {
    if (group.id !== groupId) return group;
    const items = [...group.items];
    const index = items.findIndex((item) => item.id === itemId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= items.length) return group;
    [items[index], items[target]] = [items[target], items[index]];
    return { ...group, items };
  });
}

function getResponseError(payload: { error?: string } | null, fallback: string): string {
  return typeof payload?.error === 'string' && payload.error.trim() ? payload.error : fallback;
}

export const TemporaryNavigationEditor: React.FC = () => {
  const [layout, setLayout] = useState<NavigationLayoutConfig | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const loadLayout = useCallback(async () => {
    setLoading(true);
    setError('');
    setMessage('');
    try {
      const response = await apiFetch('/api/designer/configuration?scope=global');
      const payload = await response.json() as ConfigurationApiResponse;
      if (!response.ok || !payload.ok) {
        throw new Error(getResponseError(payload, 'Не удалось загрузить конфигурацию меню'));
      }

      const savedLayout = payload.configuration?.config?.navigation;
      if (savedLayout === undefined) {
        setLayout(createDefaultNavigationLayout());
      } else {
        const validation = validateNavigationLayout(savedLayout);
        if (!validation.valid) {
          throw new Error(validation.diagnostics.map((item) => item.message).join('; '));
        }
        setLayout(savedLayout as NavigationLayoutConfig);
      }
      setRevision(payload.configuration?.revision ?? 0);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Не удалось загрузить конфигурацию меню');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLayout();
  }, [loadLayout]);

  const updateGroup = (groupId: string, update: (group: NavigationLayoutGroup) => NavigationLayoutGroup) => {
    setLayout((current) => current
      ? { ...current, groups: current.groups.map((group) => group.id === groupId ? update(group) : group) }
      : current);
    setMessage('');
  };

  const updateItem = (
    itemId: string,
    update: (item: NavigationLayoutItem) => NavigationLayoutItem,
  ) => {
    setLayout((current) => current
      ? {
          ...current,
          groups: current.groups.map((group) => ({
            ...group,
            items: group.items.map((item) => item.id === itemId ? update(item) : item),
          })),
        }
      : current);
    setMessage('');
  };

  const moveItemToGroup = async (itemId: string, targetGroupId: string) => {
    if (!layout || saving) return;
    const sourceGroup = layout.groups.find((group) => group.items.some((item) => item.id === itemId));
    if (!sourceGroup || sourceGroup.id === targetGroupId) return;

    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await apiFetch('/api/designer/navigation/move-item', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId,
          targetGroupId,
          expectedRevision: String(revision),
        }),
      });
      const payload = await response.json() as ConfigurationApiResponse & {
        applied?: boolean;
        revisionId?: string;
        configuration?: {
          revision?: number;
          config?: { navigation?: unknown };
        };
      };
      if (!response.ok || !payload.ok || !payload.applied || !payload.configuration) {
        throw new Error(getResponseError(payload, 'Не удалось переместить пункт меню'));
      }

      const savedLayout = payload.configuration.config?.navigation;
      if (savedLayout !== undefined) {
        const validation = validateNavigationLayout(savedLayout);
        if (!validation.valid) {
          throw new Error(validation.diagnostics.map((item) => item.message).join('; '));
        }
        setLayout((current) => {
          if (!current) return savedLayout as NavigationLayoutConfig;
          const currentSource = current.groups.find((group) => group.items.some((item) => item.id === itemId));
          const currentTarget = current.groups.find((group) => group.id === targetGroupId);
          const currentItem = currentSource?.items.find((item) => item.id === itemId);
          if (!currentSource || !currentTarget || !currentItem) return savedLayout as NavigationLayoutConfig;
          return {
            ...current,
            groups: current.groups.map((group) => {
              if (group.id === currentSource.id) {
                return { ...group, items: group.items.filter((item) => item.id !== itemId) };
              }
              if (group.id === currentTarget.id) {
                return { ...group, items: [...group.items, currentItem] };
              }
              return group;
            }),
          };
        });
      }
      const nextRevision = payload.configuration.revision ?? (Number(payload.revisionId) || revision + 1);
      setRevision(nextRevision);
      setMessage(`Пункт перемещён. Ревизия ${nextRevision}.`);
      window.dispatchEvent(new Event('focus'));
    } catch (moveError) {
      setError(moveError instanceof Error ? moveError.message : 'Не удалось переместить пункт меню');
    } finally {
      setSaving(false);
    }
  };

  const moveGroup = (groupId: string, direction: -1 | 1) => {
    setLayout((current) => {
      if (!current) return current;
      const groups = [...current.groups];
      const index = groups.findIndex((group) => group.id === groupId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= groups.length) return current;
      [groups[index], groups[target]] = [groups[target], groups[index]];
      return { ...current, groups };
    });
    setMessage('');
  };

  const saveLayout = async () => {
    if (!layout || saving) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const validation = validateNavigationLayout(layout);
      if (!validation.valid) {
        throw new Error(validation.diagnostics.map((item) => item.message).join('; '));
      }

      const draftResponse = await apiFetch('/api/designer/configuration/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: { type: 'global' },
          changes: { navigation: layout },
        }),
      });
      const draftPayload = await draftResponse.json() as DraftApiResponse;
      if (!draftResponse.ok || !draftPayload.ok || !draftPayload.draft) {
        throw new Error(getResponseError(draftPayload, 'Не удалось проверить черновик меню'));
      }
      if (
        draftPayload.analysis?.canApply === false ||
        draftPayload.navigationValidation?.valid === false
      ) {
        const diagnostics = [
          ...(draftPayload.analysis?.diagnostics ?? []),
          ...(draftPayload.navigationValidation?.diagnostics ?? []),
        ].map((item) => item.message);
        throw new Error(diagnostics.join('; ') || 'Проверка конфигурации меню не пройдена');
      }

      const applyResponse = await apiFetch('/api/designer/configuration/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ draft: draftPayload.draft }),
      });
      const applyPayload = await applyResponse.json() as ConfigurationApiResponse;
      if (!applyResponse.ok || !applyPayload.ok || !applyPayload.configuration) {
        throw new Error(getResponseError(applyPayload, 'Не удалось применить конфигурацию меню'));
      }

      setRevision(applyPayload.configuration.revision ?? revision + 1);
      setMessage(`Конфигурация применена. Ревизия ${applyPayload.configuration.revision ?? revision + 1}.`);
      window.dispatchEvent(new Event('focus'));
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Не удалось сохранить конфигурацию меню');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-xl border border-amber-300/70 bg-amber-50/40 p-5 space-y-4 dark:border-amber-900/70 dark:bg-amber-950/10">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">Временный редактор структуры меню</h2>
            <span className="rounded-md border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-800 dark:text-amber-300">Временный инструмент</span>
          </div>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            Меняйте порядок и названия, переносите пункты между группами и настраивайте иконки. Переходы и зарегистрированные страницы не изменяются.
          </p>
          <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-500">
            Текущая ревизия: {revision}. Применение создаёт новую ревизию после проверки и подтверждения действия.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadLayout()}
          disabled={loading || saving}
          className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Загрузить
        </button>
      </div>

      {loading && <p className="text-xs text-zinc-500">Загрузка конфигурации меню…</p>}
      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">{error}</p>}
      {message && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">{message}</p>}

      {!loading && layout && (
        <div className="space-y-3">
          {layout.groups.map((group, groupIndex) => (
            <div key={group.id} className="rounded-lg border border-zinc-200 bg-white/70 p-3 space-y-3 dark:border-zinc-800 dark:bg-zinc-950/40">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" aria-label="Переместить группу вверх" title="Вверх" disabled={groupIndex === 0} onClick={() => moveGroup(group.id, -1)} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"><ArrowUp className="h-3.5 w-3.5" /></button>
                  <button type="button" aria-label="Переместить группу вниз" title="Вниз" disabled={groupIndex === layout.groups.length - 1} onClick={() => moveGroup(group.id, 1)} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"><ArrowDown className="h-3.5 w-3.5" /></button>
                </div>
                <input
                  aria-label={`Название группы ${group.label}`}
                  value={group.label}
                  maxLength={80}
                  onChange={(event) => updateGroup(group.id, (current) => ({ ...current, label: event.target.value }))}
                  className="h-8 min-w-[150px] flex-1 rounded-md border border-zinc-200 bg-transparent px-2 text-sm font-semibold text-zinc-800 dark:border-zinc-700 dark:text-zinc-100"
                />
                <select
                  aria-label={`Иконка группы ${group.label}`}
                  value={group.icon}
                  onChange={(event) => updateGroup(group.id, (current) => ({ ...current, icon: event.target.value }))}
                  className="h-8 max-w-36 rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {BUILTIN_NAVIGATION_ICON_IDS.map((iconId) => <option key={iconId} value={iconId}>{iconId}</option>)}
                </select>
              </div>

              <div className="space-y-2">
                {group.items.map((item, itemIndex) => (
                  <div key={item.id} className="flex flex-wrap items-center gap-2 rounded-md border border-zinc-100 px-2 py-2 dark:border-zinc-800/80">
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button type="button" aria-label={`Переместить пункт ${item.label} вверх`} title="Вверх" disabled={itemIndex === 0} onClick={() => setLayout((current) => current ? { ...current, groups: moveItemWithinGroup(current.groups, group.id, item.id, -1) } : current)} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"><ArrowUp className="h-3 w-3" /></button>
                      <button type="button" aria-label={`Переместить пункт ${item.label} вниз`} title="Вниз" disabled={itemIndex === group.items.length - 1} onClick={() => setLayout((current) => current ? { ...current, groups: moveItemWithinGroup(current.groups, group.id, item.id, 1) } : current)} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"><ArrowDown className="h-3 w-3" /></button>
                    </div>
                    <input
                      aria-label={`Название пункта ${item.id}`}
                      value={item.label}
                      maxLength={80}
                      onChange={(event) => updateItem(item.id, (current) => ({ ...current, label: event.target.value }))}
                      className="h-8 min-w-[140px] flex-1 rounded-md border border-zinc-200 bg-transparent px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:text-zinc-100"
                    />
                    <select
                      aria-label={`Иконка пункта ${item.label}`}
                      value={item.icon}
                      onChange={(event) => updateItem(item.id, (current) => ({ ...current, icon: event.target.value }))}
                      className="h-8 max-w-32 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                    >
                      {BUILTIN_NAVIGATION_ICON_IDS.map((iconId) => <option key={iconId} value={iconId}>{iconId}</option>)}
                    </select>
                    <select
                      aria-label={`Группа пункта ${item.label}`}
                      value={group.id === 'chat-group' ? '' : group.id}
                      disabled={saving || group.id === 'chat-group'}
                      onChange={(event) => void moveItemToGroup(item.id, event.target.value)}
                      className="h-8 max-w-36 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 disabled:opacity-50"
                    >
                      {group.id === 'chat-group' && <option value="" disabled>Чат (недоступно)</option>}
                      {layout.groups.filter((targetGroup) => targetGroup.id !== 'chat-group').map((targetGroup) => <option key={targetGroup.id} value={targetGroup.id}>{targetGroup.label}</option>)}
                    </select>
                    <label className="inline-flex shrink-0 items-center gap-1.5 px-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                      <input type="checkbox" checked={item.visible} onChange={(event) => updateItem(item.id, (current) => ({ ...current, visible: event.target.checked }))} className="h-3.5 w-3.5 accent-blue-600" />
                      Видим
                    </label>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <p className="max-w-2xl text-[11px] text-zinc-500">
          Сначала проверяется черновик, затем после подтверждения создаётся новая ревизия. Черновик отдельно не сохраняется.
        </p>
        <button
          type="button"
          onClick={() => void saveLayout()}
          disabled={!layout || loading || saving}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? 'Применение…' : 'Проверить и применить'}
        </button>
      </div>
    </section>
  );
};
