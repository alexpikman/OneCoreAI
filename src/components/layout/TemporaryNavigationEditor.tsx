import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Blocks,
  FolderPlus,
  History,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import {
  createDefaultNavigationLayout,
  migrateNavigationLayout,
  validateNavigationLayout,
  type NavigationLayoutConfig,
  type NavigationLayoutGroup,
  type NavigationLayoutItem,
  type NavigationLayoutSubsection,
} from '../../../shared/contracts/navigationLayout';
import { BUILTIN_NAVIGATION_ICON_IDS } from '../../../shared/contracts/componentRegistry';
import {
  BUILTIN_PAGE_BLOCKS,
  createDefaultDashboardPageBlocks,
  getPageBlockDefinition,
  type PageBlockInstanceMode,
  type PageBlockPlacement,
} from '../../../shared/contracts/pageBlocks';
import { apiFetch } from '../../utils/apiFetch';

interface ConfigurationApiResponse {
  ok?: boolean;
  code?: string;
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

interface RevisionHistoryEntry {
  revision: number;
  createdAt?: string;
  config?: {
    navigation?: NavigationLayoutConfig;
  };
}

type EditorTabId = 'structure' | 'blocks' | 'history';

const CYRILLIC_TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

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

function slugifyId(prefix: string, raw: string, existingIds: Set<string>): string {
  const transliterated = Array.from(raw.trim().toLowerCase())
    .map((ch) => CYRILLIC_TRANSLIT[ch] ?? ch)
    .join('');
  const normalized = transliterated
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const base = `${prefix}-${normalized || 'item'}`;
  let candidate = base;
  let counter = 2;
  while (existingIds.has(candidate)) {
    candidate = `${base}-${counter++}`;
  }
  return candidate;
}

function notifyNavigationUpdated(): void {
  window.dispatchEvent(new CustomEvent('onecore:navigation-updated'));
}

function clampBlockLimit(value: number): number {
  if (!Number.isFinite(value)) return 5;
  return Math.max(1, Math.min(20, Math.round(value)));
}

const PORTABILITY_LABELS: Record<string, string> = {
  portable: 'Переносимый',
  reusable: 'Переиспользуемый',
  'page-bound': 'Привязан к странице',
};

export const TemporaryNavigationEditor: React.FC = () => {
  const [layout, setLayout] = useState<NavigationLayoutConfig | null>(null);
  const [savedLayoutSnapshot, setSavedLayoutSnapshot] = useState('');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [blockValidating, setBlockValidating] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [activeTab, setActiveTab] = useState<EditorTabId>('structure');

  // Create section state
  const [newSectionLabel, setNewSectionLabel] = useState('');
  const [newSectionIcon, setNewSectionIcon] = useState('folder');

  // Create subsection state per group
  const [newSubsectionLabels, setNewSubsectionLabels] = useState<Record<string, string>>({});

  // Create custom page state
  const [newPageLabel, setNewPageLabel] = useState('');
  const [newPageGroupId, setNewPageGroupId] = useState('context');
  const [newPageSubsectionId, setNewPageSubsectionId] = useState('');
  const [newPageIcon, setNewPageIcon] = useState('files');
  const [newPageDescription, setNewPageDescription] = useState('');

  // Block placement editor state
  const [selectedTargetPageId, setSelectedTargetPageId] = useState('page.dashboard');
  const [selectedCatalogBlockId, setSelectedCatalogBlockId] = useState('block.recent-operations');
  const [selectedInstanceMode, setSelectedInstanceMode] = useState<PageBlockInstanceMode>('shared-data');
  const [blockValidationNotice, setBlockValidationNotice] = useState<string>('');

  // History state
  const [historyEntries, setHistoryEntries] = useState<RevisionHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const isDirty = useMemo(
    () => Boolean(layout && savedLayoutSnapshot && JSON.stringify(layout) !== savedLayoutSnapshot),
    [layout, savedLayoutSnapshot],
  );

  const reconcileSelections = useCallback((nextLayout: NavigationLayoutConfig) => {
    const validTargetGroups = nextLayout.groups.filter((g) => g.id !== 'chat-group');
    setNewPageGroupId((currentGroupId) => {
      if (validTargetGroups.some((g) => g.id === currentGroupId)) {
        return currentGroupId;
      }
      setNewPageSubsectionId('');
      return validTargetGroups[0]?.id ?? '';
    });
    setSelectedTargetPageId((currentTargetId) => {
      if (!currentTargetId.startsWith('custom.')) return currentTargetId;
      const customId = currentTargetId.slice('custom.'.length);
      const exists = nextLayout.groups.some((g) =>
        g.items.some((item) => item.id === customId && item.kind === 'custom'),
      );
      if (!exists) {
        setBlockValidationNotice('');
        return 'page.dashboard';
      }
      return currentTargetId;
    });
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const response = await apiFetch('/api/designer/configuration/history?scope=global');
      if (!response.ok) return;
      const payload = (await response.json()) as { ok?: boolean; revisions?: RevisionHistoryEntry[] };
      if (payload.ok && Array.isArray(payload.revisions)) {
        setHistoryEntries(payload.revisions);
      }
    } catch {
      // ignore optional history failure
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const loadLayout = useCallback(async () => {
    setLoading(true);
    setError('');
    setMessage('');
    setBlockValidationNotice('');
    try {
      const response = await apiFetch('/api/designer/configuration?scope=global');
      const payload = (await response.json()) as ConfigurationApiResponse;
      if (!response.ok || !payload.ok) {
        throw new Error(getResponseError(payload, 'Не удалось загрузить конфигурацию меню'));
      }

      const savedLayout = payload.configuration?.config?.navigation;
      let resolvedLayout: NavigationLayoutConfig;
      if (savedLayout === undefined) {
        resolvedLayout = createDefaultNavigationLayout();
      } else {
        const migratedLayout = migrateNavigationLayout(savedLayout);
        const validation = validateNavigationLayout(migratedLayout);
        if (!validation.valid) {
          throw new Error(validation.diagnostics.map((item) => item.message).join('; '));
        }
        resolvedLayout = migratedLayout as NavigationLayoutConfig;
      }
      setLayout(resolvedLayout);
      setSavedLayoutSnapshot(JSON.stringify(resolvedLayout));
      reconcileSelections(resolvedLayout);
      setRevision(payload.configuration?.revision ?? 0);
      void loadHistory();
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Не удалось загрузить конфигурацию меню');
    } finally {
      setLoading(false);
    }
  }, [loadHistory, reconcileSelections]);

  useEffect(() => {
    void loadLayout();
  }, [loadLayout]);

  const updateGroup = (groupId: string, update: (group: NavigationLayoutGroup) => NavigationLayoutGroup) => {
    setLayout((current) =>
      current
        ? { ...current, groups: current.groups.map((group) => (group.id === groupId ? update(group) : group)) }
        : current,
    );
    setError('');
    setMessage('');
  };

  const updateItem = (itemId: string, update: (item: NavigationLayoutItem) => NavigationLayoutItem) => {
    setLayout((current) =>
      current
        ? {
            ...current,
            groups: current.groups.map((group) => ({
              ...group,
              items: group.items.map((item) => (item.id === itemId ? update(item) : item)),
            })),
          }
        : current,
    );
    setError('');
    setMessage('');
  };

  const addCustomSection = () => {
    if (!layout || !newSectionLabel.trim()) return;
    const existingGroupIds = new Set(layout.groups.map((g) => g.id));
    const id = slugifyId('section', newSectionLabel, existingGroupIds);
    const created: NavigationLayoutGroup = {
      id,
      label: newSectionLabel.trim().slice(0, 80),
      icon: newSectionIcon,
      kind: 'custom',
      visible: true,
      items: [],
      subsections: [],
    };
    setLayout({ ...layout, groups: [...layout.groups, created] });
    setNewSectionLabel('');
    setNewPageGroupId(id);
    setNewPageSubsectionId('');
    setError('');
    setMessage(`Раздел «${created.label}» добавлен в черновик. Нажмите «Проверить и применить».`);
  };

  const removeCustomSection = (groupId: string) => {
    if (!layout) return;
    const target = layout.groups.find((g) => g.id === groupId);
    if (!target || target.kind !== 'custom') return;
    const hasBuiltinItems = target.items.some((i) => i.kind !== 'custom');
    if (hasBuiltinItems) {
      setError('Переместите встроенные пункты в другой раздел перед удалением пользовательского раздела.');
      return;
    }
    const nextGroups = layout.groups.filter((g) => g.id !== groupId);
    setLayout({
      ...layout,
      groups: nextGroups,
    });
    if (newPageGroupId === groupId) {
      const fallbackGroup = nextGroups.find((g) => g.id !== 'chat-group');
      setNewPageGroupId(fallbackGroup?.id ?? '');
      setNewPageSubsectionId('');
    }
    if (
      selectedTargetPageId.startsWith('custom.') &&
      target.items.some((item) => `custom.${item.id}` === selectedTargetPageId)
    ) {
      setSelectedTargetPageId('page.dashboard');
      setBlockValidationNotice('');
    }
    setError('');
    setMessage(`Пользовательский раздел «${target.label}» удалён из черновика.`);
  };

  const addSubsection = (groupId: string) => {
    if (!layout) return;
    const label = (newSubsectionLabels[groupId] ?? '').trim();
    if (!label) return;
    updateGroup(groupId, (group) => {
      const existing = group.subsections ?? [];
      const existingIds = new Set(existing.map((sub) => sub.id));
      const subId = slugifyId('sub', label, existingIds);
      const nextSub: NavigationLayoutSubsection = {
        id: subId,
        label: label.slice(0, 80),
        visible: true,
        order: existing.length + 1,
      };
      return { ...group, subsections: [...existing, nextSub] };
    });
    setNewSubsectionLabels((prev) => ({ ...prev, [groupId]: '' }));
    setMessage(`Подраздел «${label.slice(0, 80)}» добавлен в черновик.`);
  };

  const updateSubsection = (
    groupId: string,
    subId: string,
    updater: (sub: NavigationLayoutSubsection) => NavigationLayoutSubsection,
  ) => {
    updateGroup(groupId, (group) => ({
      ...group,
      subsections: (group.subsections ?? []).map((sub) => (sub.id === subId ? updater(sub) : sub)),
    }));
  };

  const moveSubsection = (groupId: string, subId: string, direction: -1 | 1) => {
    updateGroup(groupId, (group) => {
      const subs = [...(group.subsections ?? [])];
      const index = subs.findIndex((sub) => sub.id === subId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= subs.length) return group;
      [subs[index], subs[target]] = [subs[target], subs[index]];
      return {
        ...group,
        subsections: subs.map((sub, idx) => ({ ...sub, order: idx + 1 })),
      };
    });
  };

  const removeSubsection = (groupId: string, subId: string) => {
    if (!layout) return;
    updateGroup(groupId, (group) => ({
      ...group,
      subsections: (group.subsections ?? [])
        .filter((sub) => sub.id !== subId)
        .map((sub, idx) => ({ ...sub, order: idx + 1 })),
      items: group.items.map((item) => {
        if (item.subsectionId !== subId) return item;
        const { subsectionId: _drop, ...rest } = item;
        return rest;
      }),
    }));
    if (newPageGroupId === groupId && newPageSubsectionId === subId) {
      setNewPageSubsectionId('');
    }
    setMessage('Подраздел удалён из черновика.');
  };

  const addCustomPage = () => {
    if (!layout || !newPageLabel.trim()) return;
    const existingItemIds = new Set(layout.groups.flatMap((g) => g.items.map((i) => i.id)));
    const pageItemId = slugifyId('page', newPageLabel, existingItemIds);
    const targetGroup =
      layout.groups.find((g) => g.id === newPageGroupId && g.id !== 'chat-group') ??
      layout.groups.find((g) => g.id !== 'chat-group');
    if (!targetGroup) return;

    const validSubId =
      newPageSubsectionId && (targetGroup.subsections ?? []).some((s) => s.id === newPageSubsectionId)
        ? newPageSubsectionId
        : undefined;

    const newItem: NavigationLayoutItem = {
      id: pageItemId,
      label: newPageLabel.trim().slice(0, 80),
      icon: newPageIcon,
      visible: true,
      kind: 'custom',
      ...(validSubId ? { subsectionId: validSubId } : {}),
      customPage: {
        ...(newPageDescription.trim() ? { description: newPageDescription.trim().slice(0, 300) } : {}),
        blocks: [
          {
            instanceId: `blk-${pageItemId}-intro`,
            blockId: 'block.workspace-banner',
            visible: true,
            order: 1,
            span: 2,
            instanceMode: 'independent',
            config: {
              heading: newPageLabel.trim().slice(0, 80),
              body: newPageDescription.trim() || 'Пользовательская модульная страница OneCoreAI.',
            },
          },
        ],
      },
    };

    updateGroup(targetGroup.id, (group) => ({
      ...group,
      items: [...group.items, newItem],
    }));
    setNewPageLabel('');
    setNewPageDescription('');
    setNewPageSubsectionId('');
    setSelectedTargetPageId(`custom.${pageItemId}`);
    setBlockValidationNotice('');
    setMessage(`Страница «${newItem.label}» добавлена в черновик.`);
  };

  const removeCustomPage = (itemId: string) => {
    if (!layout) return;
    const targetItem = layout.groups.flatMap((g) => g.items).find((i) => i.id === itemId && i.kind === 'custom');
    setLayout({
      ...layout,
      groups: layout.groups.map((group) => ({
        ...group,
        items: group.items.filter((item) => !(item.id === itemId && item.kind === 'custom')),
      })),
    });
    if (selectedTargetPageId === `custom.${itemId}`) {
      setSelectedTargetPageId('page.dashboard');
      setBlockValidationNotice('');
    }
    setError('');
    setMessage(`Страница «${targetItem?.label ?? itemId}» удалена из черновика.`);
  };

  const moveItemToGroup = (itemId: string, targetGroupId: string) => {
    if (!layout || saving) return;
    const sourceGroup = layout.groups.find((group) => group.items.some((item) => item.id === itemId));
    if (!sourceGroup || sourceGroup.id === targetGroupId) return;
    if (sourceGroup.id === 'chat-group' || targetGroupId === 'chat-group') return;

    const sourceItem = sourceGroup.items.find((item) => item.id === itemId);
    const targetGroupObj = layout.groups.find((group) => group.id === targetGroupId);
    if (!sourceItem || !targetGroupObj) return;

    const { subsectionId: _drop, ...itemWithoutSub } = sourceItem;
    setLayout({
      ...layout,
      groups: layout.groups.map((group) => {
        if (group.id === sourceGroup.id) {
          return { ...group, items: group.items.filter((item) => item.id !== itemId) };
        }
        if (group.id === targetGroupId) {
          return { ...group, items: [...group.items, itemWithoutSub] };
        }
        return group;
      }),
    });
    setError('');
    setMessage(
      `Пункт «${sourceItem.label}» перемещён в черновике в раздел «${targetGroupObj.label}». Нажмите «Проверить и применить».`,
    );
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
    setError('');
    setMessage('');
  };

  // --- Page Blocks Management ---
  const targetPageOptions = useMemo(() => {
    if (!layout) return [{ id: 'page.dashboard', label: 'Дашборд (конфигурируемая)' }];
    const customPages = layout.groups.flatMap((g) =>
      g.items
        .filter((item) => item.kind === 'custom')
        .map((item) => ({
          id: `custom.${item.id}`,
          label: `Страница: ${item.label}`,
        })),
    );
    return [
      { id: 'page.dashboard', label: 'Дашборд (конфигурируемая)' },
      ...customPages,
      { id: 'page.workstation', label: 'Рабочая станция (защищена)' },
      { id: 'page.projects', label: 'Проекты (защищена)' },
    ];
  }, [layout]);

  const activeTargetBlocks: PageBlockPlacement[] = useMemo(() => {
    if (!layout) return [];
    if (selectedTargetPageId.startsWith('custom.')) {
      const itemId = selectedTargetPageId.slice('custom.'.length);
      const item = layout.groups.flatMap((g) => g.items).find((i) => i.id === itemId && i.kind === 'custom');
      return item?.customPage?.blocks ?? [];
    }
    if (layout.pageBlocks?.[selectedTargetPageId]) {
      return layout.pageBlocks[selectedTargetPageId];
    }
    if (selectedTargetPageId === 'page.dashboard') {
      return createDefaultDashboardPageBlocks();
    }
    return [];
  }, [layout, selectedTargetPageId]);

  const updateTargetBlocks = (updater: (current: PageBlockPlacement[]) => PageBlockPlacement[]) => {
    if (!layout) return;
    const nextBlocks = updater(activeTargetBlocks).map((item, idx) => ({ ...item, order: idx + 1 }));
    if (selectedTargetPageId.startsWith('custom.')) {
      const itemId = selectedTargetPageId.slice('custom.'.length);
      updateItem(itemId, (item) => ({
        ...item,
        customPage: {
          ...(item.customPage ?? {}),
          blocks: nextBlocks,
        },
      }));
    } else {
      setLayout({
        ...layout,
        pageBlocks: {
          ...(layout.pageBlocks ?? {}),
          [selectedTargetPageId]: nextBlocks,
        },
      });
    }
    setError('');
    setMessage('');
  };

  const selectedBlockDef = getPageBlockDefinition(selectedCatalogBlockId);

  useEffect(() => {
    if (selectedBlockDef) {
      setSelectedInstanceMode(selectedBlockDef.defaultInstanceMode);
    }
  }, [selectedBlockDef]);

  const validateAndAddBlock = async () => {
    if (!layout || !selectedBlockDef || blockValidating) return;
    setBlockValidating(true);
    setBlockValidationNotice('');
    setError('');
    try {
      const response = await apiFetch('/api/designer/blocks/validate-move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blockId: selectedCatalogBlockId,
          targetPageId: selectedTargetPageId,
          instanceMode: selectedInstanceMode,
          existingPlacements: activeTargetBlocks,
        }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        validation?: { allowed: boolean; code?: string; reasons: string[] };
      };
      if (!response.ok || !payload.ok || !payload.validation) {
        throw new Error(getResponseError(payload, 'Не удалось проверить переносимость блока'));
      }
      if (!payload.validation.allowed) {
        setBlockValidationNotice(payload.validation.reasons.join(' ') || 'Перемещение блока запрещено контрактом.');
        return;
      }

      const existingIds = new Set(activeTargetBlocks.map((b) => b.instanceId));
      const instanceId = slugifyId('blk', selectedBlockDef.id.replace(/^block\./, ''), existingIds);
      const nextPlacement: PageBlockPlacement = {
        instanceId,
        blockId: selectedBlockDef.id,
        visible: true,
        order: activeTargetBlocks.length + 1,
        span: selectedBlockDef.defaultSpan,
        instanceMode: selectedInstanceMode,
        ...(selectedBlockDef.defaultConfig ? { config: { ...selectedBlockDef.defaultConfig } } : {}),
      };
      updateTargetBlocks((current) => [...current, nextPlacement]);
      setBlockValidationNotice('');
      setMessage(`Блок «${selectedBlockDef.title}» добавлен на страницу в черновике.`);
    } catch (err) {
      setBlockValidationNotice(err instanceof Error ? err.message : 'Ошибка проверки блока');
    } finally {
      setBlockValidating(false);
    }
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
      const draftPayload = (await draftResponse.json()) as DraftApiResponse;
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
      const applyPayload = (await applyResponse.json()) as ConfigurationApiResponse;
      if (applyResponse.status === 403 && applyPayload?.code === 'approval_required') {
        setMessage('Применение изменений отменено пользователем.');
        return;
      }
      if (applyResponse.status === 409) {
        throw new Error('Конфигурация изменилась на сервере. Нажмите «Загрузить», чтобы обновить черновик.');
      }
      if (!applyResponse.ok || !applyPayload.ok || !applyPayload.configuration) {
        throw new Error(getResponseError(applyPayload, 'Не удалось применить конфигурацию меню'));
      }

      const appliedNav = applyPayload.configuration.config?.navigation;
      if (appliedNav && validateNavigationLayout(appliedNav).valid) {
        const syncedLayout = appliedNav as NavigationLayoutConfig;
        setLayout(syncedLayout);
        setSavedLayoutSnapshot(JSON.stringify(syncedLayout));
      } else {
        setSavedLayoutSnapshot(JSON.stringify(layout));
      }
      const nextRev = applyPayload.configuration.revision ?? revision + 1;
      setRevision(nextRev);
      setMessage(`Конфигурация применена. Ревизия ${nextRev}.`);
      notifyNavigationUpdated();
      void loadHistory();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Не удалось сохранить конфигурацию меню');
    } finally {
      setSaving(false);
    }
  };

  const restoreRevision = async (targetRevision: number) => {
    if (saving) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const response = await apiFetch('/api/designer/configuration/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: { type: 'global' },
          targetRevision,
          expectedCurrentRevision: revision,
        }),
      });
      const payload = (await response.json()) as ConfigurationApiResponse;
      if (response.status === 403 && payload?.code === 'approval_required') {
        setMessage('Восстановление ревизии отменено пользователем.');
        return;
      }
      if (response.status === 409) {
        throw new Error('Конфигурация изменилась на сервере. Нажмите «Загрузить», чтобы обновить ревизию.');
      }
      if (!response.ok || !payload.ok || !payload.configuration) {
        throw new Error(getResponseError(payload, 'Не удалось восстановить ревизию'));
      }
      const restoredNav = payload.configuration.config?.navigation;
      let nextLayout: NavigationLayoutConfig;
      if (restoredNav === undefined) {
        nextLayout = createDefaultNavigationLayout();
      } else {
        const migrated = migrateNavigationLayout(restoredNav);
        nextLayout = validateNavigationLayout(migrated).valid
          ? (migrated as NavigationLayoutConfig)
          : createDefaultNavigationLayout();
      }
      setLayout(nextLayout);
      setSavedLayoutSnapshot(JSON.stringify(nextLayout));
      reconcileSelections(nextLayout);
      const nextRev = payload.configuration.revision ?? revision + 1;
      setRevision(nextRev);
      setMessage(`Восстановлена конфигурация из ревизии ${targetRevision}. Создана ревизия ${nextRev}.`);
      notifyNavigationUpdated();
      void loadHistory();
    } catch (restoreErr) {
      setError(restoreErr instanceof Error ? restoreErr.message : 'Не удалось восстановить ревизию');
    } finally {
      setSaving(false);
    }
  };

  const sectionForNewPage = layout?.groups.find((g) => g.id === newPageGroupId);

  return (
    <section className="rounded-xl border border-amber-300/70 bg-amber-50/40 p-5 space-y-4 dark:border-amber-900/70 dark:bg-amber-950/10">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">Временный редактор структуры меню</h2>
            <span className="rounded-md border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-800 dark:text-amber-300">Временный инструмент</span>
            {isDirty && (
              <span className="rounded-md border border-blue-300 bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300">
                Есть неприменённые изменения
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            Управляйте 4-уровневой структурой (раздел → подраздел → страница → блоки), создавайте пользовательские разделы и страницы и проверяйте переносимость блоков до применения в ядро.
          </p>
          <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-500">
            Текущая ревизия: {revision}. Ядро работает полностью независимо от редактора: все изменения проходят проверку и подтверждение.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLayout()}
            disabled={loading || saving}
            title="Сбросить несохранённый локальный черновик и загрузить текущую ревизию из ядра"
            className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Загрузить
          </button>
        </div>
      </div>

      {/* Mode Switch Tabs inside Temporary Tool */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-amber-200/70 pb-2 dark:border-amber-900/50">
        <button
          type="button"
          onClick={() => setActiveTab('structure')}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
            activeTab === 'structure'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
              : 'bg-white/70 text-zinc-700 hover:bg-zinc-100 dark:bg-zinc-900/60 dark:text-zinc-300 dark:hover:bg-zinc-800'
          }`}
        >
          <Layers className="h-3.5 w-3.5" />
          Разделы, подразделы и страницы
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('blocks')}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
            activeTab === 'blocks'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
              : 'bg-white/70 text-zinc-700 hover:bg-zinc-100 dark:bg-zinc-900/60 dark:text-zinc-300 dark:hover:bg-zinc-800'
          }`}
        >
          <Blocks className="h-3.5 w-3.5" />
          Блоки страниц и переносимость
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('history');
            void loadHistory();
          }}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
            activeTab === 'history'
              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
              : 'bg-white/70 text-zinc-700 hover:bg-zinc-100 dark:bg-zinc-900/60 dark:text-zinc-300 dark:hover:bg-zinc-800'
          }`}
        >
          <History className="h-3.5 w-3.5" />
          История ревизий ({historyEntries.length})
        </button>
      </div>

      {loading && <p className="text-xs text-zinc-500">Загрузка конфигурации меню…</p>}
      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">{error}</p>}
      {message && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">{message}</p>}

      {!loading && layout && activeTab === 'structure' && (
        <div className="space-y-4">
          {/* Creation Panel: Custom Sections & Custom Pages */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-2 dark:border-zinc-800 dark:bg-zinc-950/40">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <FolderPlus className="h-3.5 w-3.5 text-blue-600" />
                Новый пользовательский раздел
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={newSectionLabel}
                  onChange={(e) => setNewSectionLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newSectionLabel.trim()) {
                      e.preventDefault();
                      addCustomSection();
                    }
                  }}
                  placeholder="Название раздела…"
                  maxLength={80}
                  className="h-8 min-w-[140px] flex-1 rounded-md border border-zinc-200 bg-transparent px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:text-zinc-100"
                />
                <select
                  value={newSectionIcon}
                  onChange={(e) => setNewSectionIcon(e.target.value)}
                  className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {BUILTIN_NAVIGATION_ICON_IDS.map((iconId) => (
                    <option key={iconId} value={iconId}>{iconId}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={addCustomSection}
                  disabled={!newSectionLabel.trim()}
                  className="inline-flex h-8 items-center gap-1 rounded-md bg-zinc-900 px-2.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Добавить
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-2 dark:border-zinc-800 dark:bg-zinc-950/40">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <Plus className="h-3.5 w-3.5 text-blue-600" />
                Новая пользовательская страница
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  value={newPageLabel}
                  onChange={(e) => setNewPageLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newPageLabel.trim()) {
                      e.preventDefault();
                      addCustomPage();
                    }
                  }}
                  placeholder="Название страницы…"
                  maxLength={80}
                  className="h-8 rounded-md border border-zinc-200 bg-transparent px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:text-zinc-100"
                />
                <select
                  value={newPageGroupId}
                  onChange={(e) => {
                    setNewPageGroupId(e.target.value);
                    setNewPageSubsectionId('');
                  }}
                  className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {layout.groups.filter((g) => g.id !== 'chat-group').map((group) => (
                    <option key={group.id} value={group.id}>{group.label}</option>
                  ))}
                </select>
                {(sectionForNewPage?.subsections?.length ?? 0) > 0 && (
                  <select
                    value={newPageSubsectionId}
                    onChange={(e) => setNewPageSubsectionId(e.target.value)}
                    className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <option value="">Без подраздела</option>
                    {sectionForNewPage!.subsections!.map((sub) => (
                      <option key={sub.id} value={sub.id}>Подраздел: {sub.label}</option>
                    ))}
                  </select>
                )}
                <select
                  value={newPageIcon}
                  onChange={(e) => setNewPageIcon(e.target.value)}
                  className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {BUILTIN_NAVIGATION_ICON_IDS.map((iconId) => (
                    <option key={iconId} value={iconId}>{iconId}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <input
                  value={newPageDescription}
                  onChange={(e) => setNewPageDescription(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newPageLabel.trim()) {
                      e.preventDefault();
                      addCustomPage();
                    }
                  }}
                  placeholder="Назначение страницы (опционально)…"
                  maxLength={300}
                  className="h-8 flex-1 rounded-md border border-zinc-200 bg-transparent px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:text-zinc-100"
                />
                <button
                  type="button"
                  onClick={addCustomPage}
                  disabled={!newPageLabel.trim()}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Создать
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            {layout.groups.map((group, groupIndex) => {
              const subsections = group.subsections ?? [];
              return (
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
                    {group.kind === 'custom' && (
                      <span className="rounded border border-blue-300 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:border-blue-800 dark:text-blue-300">
                        Пользовательский раздел
                      </span>
                    )}
                    <select
                      aria-label={`Иконка группы ${group.label}`}
                      value={group.icon}
                      onChange={(event) => updateGroup(group.id, (current) => ({ ...current, icon: event.target.value }))}
                      className="h-8 max-w-36 rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                    >
                      {BUILTIN_NAVIGATION_ICON_IDS.map((iconId) => <option key={iconId} value={iconId}>{iconId}</option>)}
                    </select>
                    {group.id !== 'chat-group' && (
                      <label className="inline-flex shrink-0 items-center gap-1.5 px-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <input
                          type="checkbox"
                          checked={group.visible !== false}
                          onChange={(event) =>
                            updateGroup(group.id, (current) => ({ ...current, visible: event.target.checked }))
                          }
                          className="h-3.5 w-3.5 accent-blue-600"
                        />
                        Видим
                      </label>
                    )}
                    {group.kind === 'custom' && (
                      <button
                        type="button"
                        onClick={() => removeCustomSection(group.id)}
                        title="Удалить пользовательский раздел"
                        aria-label={`Удалить раздел ${group.label}`}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-rose-200 px-2 text-[11px] text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Level 2: Subsections */}
                  {group.id !== 'chat-group' && (
                    <div className="rounded-md border border-zinc-200/70 bg-zinc-50/70 px-2.5 py-2 space-y-2 dark:border-zinc-800 dark:bg-zinc-900/40">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-zinc-500">Подразделы раздела:</span>
                        <div className="flex items-center gap-1.5">
                          <input
                            value={newSubsectionLabels[group.id] ?? ''}
                            onChange={(e) => setNewSubsectionLabels((prev) => ({ ...prev, [group.id]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && (newSubsectionLabels[group.id] ?? '').trim()) {
                                e.preventDefault();
                                addSubsection(group.id);
                              }
                            }}
                            placeholder="Новый подраздел…"
                            maxLength={80}
                            className="h-7 w-40 rounded border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-950"
                          />
                          <button
                            type="button"
                            onClick={() => addSubsection(group.id)}
                            disabled={!(newSubsectionLabels[group.id] ?? '').trim()}
                            className="inline-flex h-7 items-center gap-1 rounded border border-zinc-300 bg-white px-2 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                          >
                            <Plus className="h-3 w-3" />
                            Добавить
                          </button>
                        </div>
                      </div>
                      {subsections.length > 0 && (
                        <div className="space-y-1.5">
                          {subsections.map((sub, subIndex) => (
                            <div
                              key={sub.id}
                              className="flex flex-wrap items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                            >
                              <button
                                type="button"
                                aria-label={`Переместить подраздел ${sub.label} вверх`}
                                title="Выше"
                                disabled={subIndex === 0}
                                onClick={() => moveSubsection(group.id, sub.id, -1)}
                                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                aria-label={`Переместить подраздел ${sub.label} вниз`}
                                title="Ниже"
                                disabled={subIndex === subsections.length - 1}
                                onClick={() => moveSubsection(group.id, sub.id, 1)}
                                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                              <input
                                aria-label={`Название подраздела ${sub.id}`}
                                value={sub.label}
                                maxLength={80}
                                onChange={(e) =>
                                  updateSubsection(group.id, sub.id, (curr) => ({ ...curr, label: e.target.value }))
                                }
                                className="h-6 min-w-[120px] flex-1 rounded border border-zinc-200 bg-transparent px-1.5 text-[11px] dark:border-zinc-700"
                              />
                              <label className="inline-flex shrink-0 items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                                <input
                                  type="checkbox"
                                  checked={sub.visible !== false}
                                  onChange={(e) =>
                                    updateSubsection(group.id, sub.id, (curr) => ({
                                      ...curr,
                                      visible: e.target.checked,
                                    }))
                                  }
                                  className="h-3 w-3 accent-blue-600"
                                />
                                Видим
                              </label>
                              <button
                                type="button"
                                onClick={() => removeSubsection(group.id, sub.id)}
                                title="Удалить подраздел"
                                aria-label={`Удалить подраздел ${sub.label}`}
                                className="rounded p-0.5 text-zinc-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/30"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-2">
                    {group.items.map((item, itemIndex) => (
                      <div key={item.id} className="space-y-1.5 rounded-md border border-zinc-100 px-2 py-2 dark:border-zinc-800/80">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              aria-label={`Переместить пункт ${item.label} вверх`}
                              title="Вверх"
                              disabled={itemIndex === 0}
                              onClick={() => {
                                setLayout((current) =>
                                  current ? { ...current, groups: moveItemWithinGroup(current.groups, group.id, item.id, -1) } : current,
                                );
                                setError('');
                                setMessage('');
                              }}
                              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Переместить пункт ${item.label} вниз`}
                              title="Вниз"
                              disabled={itemIndex === group.items.length - 1}
                              onClick={() => {
                                setLayout((current) =>
                                  current ? { ...current, groups: moveItemWithinGroup(current.groups, group.id, item.id, 1) } : current,
                                );
                                setError('');
                                setMessage('');
                              }}
                              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                            >
                              <ArrowDown className="h-3 w-3" />
                            </button>
                          </div>
                          <input
                            aria-label={`Название пункта ${item.id}`}
                            value={item.label}
                            maxLength={80}
                            onChange={(event) => updateItem(item.id, (current) => ({ ...current, label: event.target.value }))}
                            className="h-8 min-w-[140px] flex-1 rounded-md border border-zinc-200 bg-transparent px-2 text-xs text-zinc-800 dark:border-zinc-700 dark:text-zinc-100"
                          />
                          {item.kind === 'custom' && (
                            <span className="rounded border border-blue-200 px-1.5 py-0.5 text-[10px] text-blue-700 dark:border-blue-900 dark:text-blue-300">
                              Своя страница
                            </span>
                          )}
                          <select
                            aria-label={`Иконка пункта ${item.label}`}
                            value={item.icon}
                            onChange={(event) => updateItem(item.id, (current) => ({ ...current, icon: event.target.value }))}
                            className="h-8 max-w-32 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                          >
                            {BUILTIN_NAVIGATION_ICON_IDS.map((iconId) => <option key={iconId} value={iconId}>{iconId}</option>)}
                          </select>
                          {subsections.length > 0 && (
                            <select
                              aria-label={`Подраздел пункта ${item.label}`}
                              value={item.subsectionId ?? ''}
                              onChange={(event) => {
                                const nextSubId = event.target.value;
                                updateItem(item.id, (current) => {
                                  if (!nextSubId) {
                                    const { subsectionId: _drop, ...rest } = current;
                                    return rest;
                                  }
                                  return { ...current, subsectionId: nextSubId };
                                });
                              }}
                              className="h-8 max-w-36 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                            >
                              <option value="">Без подраздела</option>
                              {subsections.map((sub) => (
                                <option key={sub.id} value={sub.id}>{sub.label}</option>
                              ))}
                            </select>
                          )}
                          <select
                            aria-label={`Группа пункта ${item.label}`}
                            value={group.id === 'chat-group' ? '' : group.id}
                            disabled={saving || group.id === 'chat-group'}
                            onChange={(event) => moveItemToGroup(item.id, event.target.value)}
                            className="h-8 max-w-36 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 disabled:opacity-50"
                          >
                            {group.id === 'chat-group' && <option value="" disabled>Чат (недоступно)</option>}
                            {layout.groups.filter((targetGroup) => targetGroup.id !== 'chat-group').map((targetGroup) => <option key={targetGroup.id} value={targetGroup.id}>{targetGroup.label}</option>)}
                          </select>
                          <label className="inline-flex shrink-0 items-center gap-1.5 px-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                            <input type="checkbox" checked={item.visible} onChange={(event) => updateItem(item.id, (current) => ({ ...current, visible: event.target.checked }))} className="h-3.5 w-3.5 accent-blue-600" />
                            Видим
                          </label>
                          {item.kind === 'custom' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedTargetPageId(`custom.${item.id}`);
                                  setBlockValidationNotice('');
                                  setActiveTab('blocks');
                                }}
                                title="Настроить блоки этой страницы"
                                className="inline-flex h-7 items-center gap-1 rounded border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                              >
                                <Blocks className="h-3 w-3 text-blue-600" />
                                Блоки ({item.customPage?.blocks?.length ?? 0})
                              </button>
                              <button
                                type="button"
                                onClick={() => removeCustomPage(item.id)}
                                title="Удалить пользовательскую страницу"
                                aria-label={`Удалить страницу ${item.label}`}
                                className="rounded p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                        {item.kind === 'custom' && (
                          <div className="pl-12">
                            <input
                              aria-label={`Описание страницы ${item.label}`}
                              value={item.customPage?.description ?? ''}
                              maxLength={300}
                              onChange={(event) => {
                                const description = event.target.value;
                                updateItem(item.id, (current) => {
                                  const blocks = current.customPage?.blocks ?? [];
                                  return {
                                    ...current,
                                    customPage: description.trim()
                                      ? { blocks, description }
                                      : { blocks },
                                  };
                                });
                              }}
                              placeholder="Назначение страницы (опционально)…"
                              className="h-7 w-full rounded border border-zinc-200/80 bg-transparent px-2 text-[11px] text-zinc-600 dark:border-zinc-800 dark:text-zinc-300"
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!loading && layout && activeTab === 'blocks' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-3 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="block text-[11px] font-medium text-zinc-500 mb-1">Целевая страница</label>
                <select
                  value={selectedTargetPageId}
                  onChange={(e) => {
                    setSelectedTargetPageId(e.target.value);
                    setBlockValidationNotice('');
                  }}
                  className="h-8 w-full rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {targetPageOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-500 mb-1">Блок из каталога</label>
                <select
                  value={selectedCatalogBlockId}
                  onChange={(e) => {
                    setSelectedCatalogBlockId(e.target.value);
                    setBlockValidationNotice('');
                  }}
                  className="h-8 w-full rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {BUILTIN_PAGE_BLOCKS.map((blk) => (
                    <option key={blk.id} value={blk.id}>
                      {blk.title} ({PORTABILITY_LABELS[blk.portability] ?? blk.portability})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-500 mb-1">Режим экземпляра</label>
                <div className="flex items-center gap-2">
                  <select
                    value={selectedInstanceMode}
                    onChange={(e) => setSelectedInstanceMode(e.target.value as PageBlockInstanceMode)}
                    className="h-8 flex-1 rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <option value="shared-data">Общие данные (shared-data)</option>
                    <option value="independent">Независимые параметры (independent)</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => void validateAndAddBlock()}
                    disabled={blockValidating}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {blockValidating ? 'Проверка…' : 'Добавить'}
                  </button>
                </div>
              </div>
            </div>

            {selectedBlockDef && (
              <div className="rounded-md border border-zinc-200/70 bg-zinc-50/70 p-2.5 text-[11px] text-zinc-600 space-y-1 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
                <div className="flex flex-wrap items-center gap-2 font-medium text-zinc-800 dark:text-zinc-200">
                  <span>{selectedBlockDef.title}</span>
                  <span className="rounded border border-zinc-300 px-1.5 py-0.5 text-[10px] dark:border-zinc-700">
                    {PORTABILITY_LABELS[selectedBlockDef.portability] ?? selectedBlockDef.portability}
                  </span>
                  {selectedBlockDef.requiredModuleId && (
                    <span className="rounded border border-blue-200 px-1.5 py-0.5 text-[10px] text-blue-700 dark:border-blue-800 dark:text-blue-300">
                      Модуль: {selectedBlockDef.requiredModuleId}
                    </span>
                  )}
                </div>
                <p>{selectedBlockDef.description}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-zinc-500">
                  <span>Входы: {selectedBlockDef.inputs.join(', ') || '—'}</span>
                  <span>Выходы: {selectedBlockDef.outputs.join(', ') || '—'}</span>
                  <span>Зависимости: {selectedBlockDef.dependencies.join(', ') || '—'}</span>
                  <span>Права: {selectedBlockDef.permissions.join(', ') || '—'}</span>
                </div>
              </div>
            )}

            {blockValidationNotice && (
              <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                {blockValidationNotice}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Размещённые блоки на странице ({activeTargetBlocks.length})
              </h3>
              {selectedTargetPageId === 'page.dashboard' && layout.pageBlocks?.['page.dashboard'] && (
                <button
                  type="button"
                  onClick={() => updateTargetBlocks(() => createDefaultDashboardPageBlocks())}
                  className="inline-flex h-7 items-center gap-1 rounded border border-zinc-200 bg-white px-2 text-[11px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  <RotateCcw className="h-3 w-3" />
                  Сбросить блоки Дашборда
                </button>
              )}
            </div>
            {activeTargetBlocks.length === 0 ? (
              <p className="text-xs text-zinc-500">На выбранной странице нет настраиваемых блоков.</p>
            ) : (
              <div className="space-y-2">
                {activeTargetBlocks.map((placement, index) => {
                  const def = getPageBlockDefinition(placement.blockId);
                  const configShape = placement.config ?? def?.defaultConfig ?? {};
                  const effectiveMode = placement.instanceMode ?? def?.defaultInstanceMode ?? 'shared-data';
                  const supportsMultipleModes = (def?.allowedInstanceModes.length ?? 0) > 1;
                  const showInstanceConfig =
                    effectiveMode === 'independent' || placement.blockId === 'block.workspace-banner';
                  return (
                    <div key={placement.instanceId} className="rounded-md border border-zinc-200/80 p-2.5 space-y-2 dark:border-zinc-800">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            aria-label="Переместить блок вверх"
                            disabled={index === 0}
                            onClick={() => updateTargetBlocks((curr) => {
                              const next = [...curr];
                              [next[index - 1], next[index]] = [next[index], next[index - 1]];
                              return next;
                            })}
                            className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label="Переместить блок вниз"
                            disabled={index === activeTargetBlocks.length - 1}
                            onClick={() => updateTargetBlocks((curr) => {
                              const next = [...curr];
                              [next[index], next[index + 1]] = [next[index + 1], next[index]];
                              return next;
                            })}
                            className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </div>
                        <input
                          aria-label={`Заголовок блока ${placement.instanceId}`}
                          value={placement.title ?? def?.title ?? placement.blockId}
                          maxLength={100}
                          onChange={(e) => updateTargetBlocks((curr) =>
                            curr.map((b) => (b.instanceId === placement.instanceId ? { ...b, title: e.target.value } : b)),
                          )}
                          className="h-7 min-w-[150px] flex-1 rounded border border-zinc-200 bg-transparent px-2 text-xs dark:border-zinc-700"
                        />
                        {supportsMultipleModes ? (
                          <select
                            aria-label={`Режим экземпляра ${placement.instanceId}`}
                            value={effectiveMode}
                            onChange={(e) => {
                              const nextMode = e.target.value as PageBlockInstanceMode;
                              updateTargetBlocks((curr) =>
                                curr.map((b) =>
                                  b.instanceId === placement.instanceId
                                    ? {
                                        ...b,
                                        instanceMode: nextMode,
                                        ...(nextMode === 'independent' && !b.config && def?.defaultConfig
                                          ? { config: { ...def.defaultConfig } }
                                          : {}),
                                      }
                                    : b,
                                ),
                              );
                            }}
                            className="h-7 rounded border border-zinc-200 bg-white px-1.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900"
                          >
                            {def!.allowedInstanceModes.map((mode) => (
                              <option key={mode} value={mode}>{mode}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                            {effectiveMode}
                          </span>
                        )}
                        <select
                          aria-label={`Ширина блока ${placement.instanceId}`}
                          value={placement.span ?? def?.defaultSpan ?? 2}
                          onChange={(e) => updateTargetBlocks((curr) =>
                            curr.map((b) => (b.instanceId === placement.instanceId ? { ...b, span: Number(e.target.value) as 1 | 2 | 3 } : b)),
                          )}
                          className="h-7 rounded border border-zinc-200 bg-white px-1.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900"
                        >
                          <option value={1}>Ширина: 1/3</option>
                          <option value={2}>Ширина: 2/3</option>
                          <option value={3}>Ширина: 3/3</option>
                        </select>
                        <label className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                          <input
                            type="checkbox"
                            checked={placement.visible}
                            onChange={(e) => updateTargetBlocks((curr) =>
                              curr.map((b) => (b.instanceId === placement.instanceId ? { ...b, visible: e.target.checked } : b)),
                            )}
                          />
                          Видим
                        </label>
                        <button
                          type="button"
                          onClick={() => updateTargetBlocks((curr) => curr.filter((b) => b.instanceId !== placement.instanceId))}
                          title="Удалить блок со страницы"
                          aria-label={`Удалить блок ${placement.title ?? def?.title ?? placement.blockId}`}
                          className="rounded p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      {showInstanceConfig && (
                        <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-zinc-200/60 dark:border-zinc-800">
                          {'heading' in configShape && (
                            <input
                              aria-label="Заголовок экземпляра"
                              value={String(placement.config?.heading ?? def?.defaultConfig?.heading ?? '')}
                              maxLength={120}
                              onChange={(e) => updateTargetBlocks((curr) =>
                                curr.map((b) => (b.instanceId === placement.instanceId
                                  ? { ...b, config: { ...(b.config ?? {}), heading: e.target.value } }
                                  : b)),
                              )}
                              placeholder="Заголовок экземпляра"
                              className="h-7 min-w-[160px] flex-1 rounded border border-zinc-200 bg-transparent px-2 text-[11px] dark:border-zinc-700"
                            />
                          )}
                          {'body' in configShape && (
                            <input
                              aria-label="Текст памятки экземпляра"
                              value={String(placement.config?.body ?? def?.defaultConfig?.body ?? '')}
                              maxLength={500}
                              onChange={(e) => updateTargetBlocks((curr) =>
                                curr.map((b) => (b.instanceId === placement.instanceId
                                  ? { ...b, config: { ...(b.config ?? {}), body: e.target.value } }
                                  : b)),
                              )}
                              placeholder="Текст памятки экземпляра"
                              className="h-7 min-w-[200px] flex-1 rounded border border-zinc-200 bg-transparent px-2 text-[11px] dark:border-zinc-700"
                            />
                          )}
                          {'limit' in configShape && (
                            <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                              Лимит:
                              <input
                                type="number"
                                min={1}
                                max={20}
                                value={Number(placement.config?.limit ?? def?.defaultConfig?.limit ?? 5)}
                                onChange={(e) => updateTargetBlocks((curr) =>
                                  curr.map((b) => (b.instanceId === placement.instanceId
                                    ? { ...b, config: { ...(b.config ?? {}), limit: clampBlockLimit(Number(e.target.value)) } }
                                    : b)),
                                )}
                                className="h-7 w-16 rounded border border-zinc-200 bg-transparent px-2 text-[11px] dark:border-zinc-700"
                              />
                            </label>
                          )}
                          {'onlyErrors' in configShape && (
                            <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                              <input
                                type="checkbox"
                                checked={Boolean(placement.config?.onlyErrors ?? def?.defaultConfig?.onlyErrors ?? false)}
                                onChange={(e) => updateTargetBlocks((curr) =>
                                  curr.map((b) => (b.instanceId === placement.instanceId
                                    ? { ...b, config: { ...(b.config ?? {}), onlyErrors: e.target.checked } }
                                    : b)),
                                )}
                                className="h-3.5 w-3.5 accent-blue-600"
                              />
                              Только ошибки
                            </label>
                          )}
                          {'showCompleted' in configShape && (
                            <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                              <input
                                type="checkbox"
                                checked={Boolean(placement.config?.showCompleted ?? def?.defaultConfig?.showCompleted ?? false)}
                                onChange={(e) => updateTargetBlocks((curr) =>
                                  curr.map((b) => (b.instanceId === placement.instanceId
                                    ? { ...b, config: { ...(b.config ?? {}), showCompleted: e.target.checked } }
                                    : b)),
                                )}
                                className="h-3.5 w-3.5 accent-blue-600"
                              />
                              Показывать выполненные
                            </label>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {!loading && activeTab === 'history' && (
        <div className="space-y-2.5">
          {historyLoading ? (
            <p className="text-xs text-zinc-500">Загрузка истории ревизий…</p>
          ) : historyEntries.length === 0 ? (
            <p className="text-xs text-zinc-500">Сохранённых прошлых ревизий пока нет. После первого применения конфигурации они появятся здесь.</p>
          ) : (
            historyEntries.map((entry) => {
              const nav = entry.config?.navigation;
              const groupsCount = Array.isArray(nav?.groups) ? nav.groups.length : 0;
              const customPagesCount = Array.isArray(nav?.groups)
                ? nav.groups.reduce(
                    (sum, grp) => sum + grp.items.filter((item) => item.kind === 'custom').length,
                    0,
                  )
                : 0;
              return (
                <div key={entry.revision} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white/80 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950/40">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-zinc-800 dark:text-zinc-200">Ревизия #{entry.revision}</span>
                    {entry.revision === revision && (
                      <span className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                        Текущая
                      </span>
                    )}
                    {nav ? (
                      <span className="text-[11px] text-zinc-500">
                        Разделов: {groupsCount} · Своих страниц: {customPagesCount}
                      </span>
                    ) : (
                      <span className="text-[11px] text-zinc-500">Конфигурация без макета меню</span>
                    )}
                    {entry.createdAt && (
                      <span className="text-[11px] text-zinc-500">{new Date(entry.createdAt).toLocaleString('ru-RU')}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={saving || entry.revision === revision}
                    onClick={() => void restoreRevision(entry.revision)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-zinc-300 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Восстановить
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <p className="max-w-2xl text-[11px] text-zinc-500">
          Сначала проверяется черновик, затем после подтверждения создаётся новая ревизия. Черновик отдельно не сохраняется.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLayout()}
            disabled={!layout || loading || saving}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-zinc-300 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Сбросить локальный черновик
          </button>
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
      </div>
    </section>
  );
};
