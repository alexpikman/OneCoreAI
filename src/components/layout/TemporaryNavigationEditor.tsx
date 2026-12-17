import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Blocks,
  FolderPlus,
  History,
  Layers,
  LayoutGrid,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  BUILTIN_MODULE_NAV_BINDINGS,
  getBuiltinGroupZoneId,
  NAV_GROUPS,
  NAVIGATION_ZONES,
  type NavigationZoneId,
} from '../../../shared/contracts/appNavigation';
import {
  BUILTIN_NAVIGATION_ICON_IDS,
  BUILTIN_NAVIGATION_REGISTRY,
  getBuiltinPageComponent,
} from '../../../shared/contracts/componentRegistry';
import {
  createDefaultDashboardCards,
  createDefaultDashboardLayout,
  validateDashboardLayout,
  type DashboardCardLayout,
  type DashboardLayoutConfig,
  type DashboardLayoutElement,
} from '../../../shared/contracts/dashboardLayout';
import {
  createDefaultNavigationLayout,
  migrateNavigationLayout,
  resolveEffectiveSubItemEntries,
  validateNavigationLayout,
  type NavigationLayoutConfig,
  type NavigationLayoutGroup,
  type NavigationLayoutItem,
  type NavigationLayoutSubItem,
  type NavigationLayoutSubsection,
} from '../../../shared/contracts/navigationLayout';
import {
  BUILTIN_PAGE_BLOCKS,
  createDefaultDashboardPageBlocks,
  getPageBlockDefinition,
  isModularBlockTargetPage,
  PROTECTED_TARGET_PAGES,
  type PageBlockInstanceMode,
  type PageBlockPlacement,
} from '../../../shared/contracts/pageBlocks';
import {
  BUILTIN_GROUP_IDS,
  BUILTIN_PAGE_STRUCTURE_CATALOG,
  getBuiltinPageStructureMeta,
  PAGE_BLOCK_ELEMENTS_META,
  STANDALONE_SYSTEM_ROUTES,
  SYSTEM_GROUP_RULES,
  SYSTEM_ITEM_RULES,
} from '../../../shared/contracts/structureCatalog';
import { useModuleSystemStatus } from '../../modules/moduleStatusClient';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { apiFetch } from '../../utils/apiFetch';

interface ConfigurationApiResponse {
  ok?: boolean;
  code?: string;
  error?: string;
  configuration?: {
    revision?: number;
    config?: {
      navigation?: unknown;
      layout?: unknown;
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
  layoutValidation?: {
    valid?: boolean;
    diagnostics?: string[];
  } | null;
}

interface RevisionHistoryEntry {
  revision: number;
  createdAt?: string;
  config?: {
    navigation?: NavigationLayoutConfig;
    layout?: DashboardLayoutConfig;
  };
}

type EditorTabId = 'structure' | 'blocks' | 'history';

const CYRILLIC_TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

const BUILTIN_GROUP_SET = new Set<string>(BUILTIN_GROUP_IDS);
const NAV_COMPONENT_BY_ITEM_ID = new Map(
  BUILTIN_NAVIGATION_REGISTRY.map((entry) => [entry.id, entry.componentId] as const),
);
const NAV_SUBITEMS_BY_ITEM_ID = new Map(
  NAV_GROUPS.flatMap((group) =>
    group.items.map((item) => [item.id, item.subItems ?? []] as const),
  ),
);
const MODULE_BY_NAV_ID = new Map(
  BUILTIN_MODULE_NAV_BINDINGS.map((binding) => [binding.navId, binding.moduleId] as const),
);
const ZONE_META_BY_ID = new Map(NAVIGATION_ZONES.map((zone) => [zone.id, zone] as const));

function resolveGroupZoneId(group: Pick<NavigationLayoutGroup, 'id' | 'zoneId'>): NavigationZoneId {
  return group.zoneId ?? getBuiltinGroupZoneId(group.id) ?? 'workspace';
}

function findZoneInsertIndex(groups: readonly NavigationLayoutGroup[], targetZoneId: NavigationZoneId): number {
  const targetZoneOrder = ZONE_META_BY_ID.get(targetZoneId)?.order ?? 1;
  let lastSameZoneIdx = -1;
  let firstLaterZoneIdx = -1;
  groups.forEach((group, index) => {
    if (group.id === 'chat-group') return;
    const zId = resolveGroupZoneId(group);
    const zOrder = ZONE_META_BY_ID.get(zId)?.order ?? 1;
    if (zId === targetZoneId) {
      lastSameZoneIdx = index;
    } else if (firstLaterZoneIdx === -1 && zOrder > targetZoneOrder) {
      firstLaterZoneIdx = index;
    }
  });
  if (lastSameZoneIdx >= 0) return lastSameZoneIdx + 1;
  if (firstLaterZoneIdx >= 0) return firstLaterZoneIdx;
  return groups.length;
}
const DASHBOARD_BUILTIN_BLOCK_BY_SECTION: Record<string, string> = {
  'dashboard-system': 'block.system-health',
  'dashboard-ai': 'block.ai-infrastructure',
  'dashboard-activity': 'block.work-activity',
  'dashboard-issues': 'block.attention-issues',
};

function normalizeDashboardLayout(raw: unknown): DashboardLayoutConfig {
  if (raw && validateDashboardLayout(raw).valid) {
    const typed = raw as DashboardLayoutConfig;
    return {
      schemaVersion: 1,
      grid: { ...typed.grid },
      elements: typed.elements.map((el) => ({ ...el })),
      cards: (typed.cards ?? createDefaultDashboardCards()).map((card) => ({
        appearance: 'default',
        density: 'normal',
        ...card,
      })),
    };
  }
  return createDefaultDashboardLayout();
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

const SystemBadge: React.FC<{ reason: string; label?: string }> = ({ reason }) => (
  <span
    title={reason}
    aria-label={reason}
    className="inline-flex shrink-0 items-center justify-center rounded border border-rose-300 bg-rose-50 p-1 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
  >
    <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
  </span>
);

export const TemporaryNavigationEditor: React.FC = () => {
  const [layout, setLayout] = useState<NavigationLayoutConfig | null>(null);
  const [dashboardLayout, setDashboardLayout] = useState<DashboardLayoutConfig>(() => createDefaultDashboardLayout());
  const [savedLayoutSnapshot, setSavedLayoutSnapshot] = useState('');
  const [savedDashboardSnapshot, setSavedDashboardSnapshot] = useState('');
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
  const [newSectionZoneId, setNewSectionZoneId] = useState<NavigationZoneId>('workspace');

  // Create subsection state per group
  const [newSubsectionLabels, setNewSubsectionLabels] = useState<Record<string, string>>({});

  // Create custom page state
  const [newPageLabel, setNewPageLabel] = useState('');
  const [newPageGroupId, setNewPageGroupId] = useState('context');
  const [newPageSubsectionId, setNewPageSubsectionId] = useState('');
  const [newPageIcon, setNewPageIcon] = useState('files');
  const [newPageDescription, setNewPageDescription] = useState('');

  // Block & Element editor state
  const [selectedTargetPageId, setSelectedTargetPageId] = useState('page.dashboard');
  const [selectedCatalogBlockId, setSelectedCatalogBlockId] = useState('block.recent-operations');
  const [selectedInstanceMode, setSelectedInstanceMode] = useState<PageBlockInstanceMode>('shared-data');
  const [blockValidationNotice, setBlockValidationNotice] = useState<string>('');

  // History state
  const [historyEntries, setHistoryEntries] = useState<RevisionHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const moduleStatus = useModuleSystemStatus();
  const chatVisibility = useOneCoreStore((s) => s.chatVisibility);

  const isDirty = useMemo(
    () =>
      Boolean(
        layout &&
          ((savedLayoutSnapshot && JSON.stringify(layout) !== savedLayoutSnapshot) ||
            (savedDashboardSnapshot && JSON.stringify(dashboardLayout) !== savedDashboardSnapshot)),
      ),
    [layout, savedLayoutSnapshot, dashboardLayout, savedDashboardSnapshot],
  );

  const dashboardValidation = useMemo(() => validateDashboardLayout(dashboardLayout), [dashboardLayout]);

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
        throw new Error(getResponseError(payload, 'Не удалось загрузить конфигурацию структуры'));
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

      const resolvedDashboard = normalizeDashboardLayout(payload.configuration?.config?.layout);
      setLayout(resolvedLayout);
      setDashboardLayout(resolvedDashboard);
      setSavedLayoutSnapshot(JSON.stringify(resolvedLayout));
      setSavedDashboardSnapshot(JSON.stringify(resolvedDashboard));
      reconcileSelections(resolvedLayout);
      setRevision(payload.configuration?.revision ?? 0);
      void loadHistory();
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Не удалось загрузить конфигурацию структуры');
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

  const moveSubItemWithinItem = (itemId: string, subId: string, direction: -1 | 1) => {
    const canonical = NAV_SUBITEMS_BY_ITEM_ID.get(itemId) ?? [];
    if (canonical.length < 2) return;
    updateItem(itemId, (current) => {
      const entries = resolveEffectiveSubItemEntries(canonical, current.subItems);
      const index = entries.findIndex((sub) => sub.id === subId);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= entries.length) return current;
      [entries[index], entries[target]] = [entries[target], entries[index]];
      const existingById = new Map((current.subItems ?? []).map((sub) => [sub.id, sub] as const));
      const nextSubItems: NavigationLayoutSubItem[] = entries.map((entry) => {
        const prev = existingById.get(entry.id);
        return {
          id: entry.id,
          ...(prev?.label ? { label: prev.label } : {}),
          visible: entry.visible,
        };
      });
      return { ...current, subItems: nextSubItems };
    });
  };

  const toggleSubItemVisibility = (itemId: string, subId: string, visible: boolean) => {
    const canonical = NAV_SUBITEMS_BY_ITEM_ID.get(itemId) ?? [];
    if (canonical.length === 0) return;
    updateItem(itemId, (current) => {
      const entries = resolveEffectiveSubItemEntries(canonical, current.subItems);
      const existingById = new Map((current.subItems ?? []).map((sub) => [sub.id, sub] as const));
      const nextSubItems: NavigationLayoutSubItem[] = entries.map((entry) => {
        const prev = existingById.get(entry.id);
        return {
          id: entry.id,
          ...(prev?.label ? { label: prev.label } : {}),
          visible: entry.id === subId ? visible : entry.visible,
        };
      });
      return { ...current, subItems: nextSubItems };
    });
  };

  const addCustomSection = () => {
    if (!layout || !newSectionLabel.trim()) return;
    const existingGroupIds = new Set(layout.groups.map((g) => g.id));
    const id = slugifyId('section', newSectionLabel, existingGroupIds);
    const created: NavigationLayoutGroup = {
      id,
      label: newSectionLabel.trim().slice(0, 80),
      icon: newSectionIcon,
      zoneId: newSectionZoneId,
      kind: 'custom',
      visible: true,
      items: [],
      subsections: [],
    };
    const nextGroups = [...layout.groups];
    const insertAt = findZoneInsertIndex(nextGroups, newSectionZoneId);
    nextGroups.splice(insertAt, 0, created);
    setLayout({ ...layout, groups: nextGroups });
    setNewSectionLabel('');
    setNewPageGroupId(id);
    setNewPageSubsectionId('');
    setError('');
    setMessage(
      `Раздел «${created.label}» добавлен в зону «${ZONE_META_BY_ID.get(newSectionZoneId)?.shortLabel ?? newSectionZoneId}». Нажмите «Проверить и применить».`,
    );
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
    if (!layout || groupId === 'chat-group') return;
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
    if (itemId === 'chat') return;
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

  const changeGroupZone = (groupId: string, nextZoneId: NavigationZoneId) => {
    if (groupId === 'chat-group' || !layout) return;
    const targetGroup = layout.groups.find((group) => group.id === groupId);
    if (!targetGroup) return;
    const remainingGroups = layout.groups.filter((group) => group.id !== groupId);
    const insertAt = findZoneInsertIndex(remainingGroups, nextZoneId);
    const updatedGroup: NavigationLayoutGroup = { ...targetGroup, zoneId: nextZoneId };
    remainingGroups.splice(insertAt, 0, updatedGroup);
    setLayout({ ...layout, groups: remainingGroups });
    setError('');
    setMessage(
      `Раздел «${targetGroup.label}» перенесён в зону «${ZONE_META_BY_ID.get(nextZoneId)?.shortLabel ?? nextZoneId}». Нажмите «Проверить и применить».`,
    );
  };

  const moveGroup = (groupId: string, direction: -1 | 1) => {
    if (groupId === 'chat-group') return;
    setLayout((current) => {
      if (!current) return current;
      const groups = [...current.groups];
      const index = groups.findIndex((group) => group.id === groupId);
      const target = index + direction;
      if (index < 0 || target < 1 || target >= groups.length) return current;
      const sourceZoneId = resolveGroupZoneId(groups[index]);
      const targetZoneId = resolveGroupZoneId(groups[target]);
      const movedGroup: NavigationLayoutGroup = sourceZoneId !== targetZoneId
        ? { ...groups[index], zoneId: targetZoneId }
        : groups[index];
      groups[index] = groups[target];
      groups[target] = movedGroup;
      return { ...current, groups };
    });
    setError('');
    setMessage('');
  };

  const jumpToPageBlocks = (componentId: string) => {
    setSelectedTargetPageId(componentId);
    setBlockValidationNotice('');
    setActiveTab('blocks');
  };

  // --- Level 4 & 5: Target Pages, Modular Blocks & Elements ---
  const modularTargetOptions = useMemo(() => {
    const customPages = (layout?.groups ?? []).flatMap((g) =>
      g.items
        .filter((item) => item.kind === 'custom')
        .map((item) => ({
          id: `custom.${item.id}`,
          label: `Пользовательская: ${item.label}`,
        })),
    );
    return [
      { id: 'page.dashboard', label: 'Дашборд (page.dashboard) — секции, карточки и блоки' },
      ...customPages,
    ];
  }, [layout]);

  const builtinInspectableOptions = useMemo(
    () =>
      BUILTIN_PAGE_STRUCTURE_CATALOG.filter((entry) => entry.pageId !== 'page.dashboard').map((entry) => ({
        id: entry.pageId,
        label: `${entry.title} (${entry.pageId})${entry.protectedTarget ? ' [SYSTEM: защищена]' : ' [SYSTEM: встроенная]'}`,
      })),
    [],
  );

  const selectedCustomItem = useMemo(() => {
    if (!layout || !selectedTargetPageId.startsWith('custom.')) return null;
    const itemId = selectedTargetPageId.slice('custom.'.length);
    return layout.groups.flatMap((g) => g.items).find((i) => i.id === itemId && i.kind === 'custom') ?? null;
  }, [layout, selectedTargetPageId]);

  const selectedBuiltinMeta = useMemo(
    () => (selectedTargetPageId.startsWith('custom.') ? undefined : getBuiltinPageStructureMeta(selectedTargetPageId)),
    [selectedTargetPageId],
  );

  const isSelectedModularTarget = isModularBlockTargetPage(selectedTargetPageId);

  const activeTargetBlocks: PageBlockPlacement[] = useMemo(() => {
    if (!layout) return [];
    if (selectedTargetPageId.startsWith('custom.')) {
      return selectedCustomItem?.customPage?.blocks ?? [];
    }
    if (layout.pageBlocks?.[selectedTargetPageId]) {
      return layout.pageBlocks[selectedTargetPageId];
    }
    if (selectedTargetPageId === 'page.dashboard') {
      return createDefaultDashboardPageBlocks();
    }
    return [];
  }, [layout, selectedTargetPageId, selectedCustomItem]);

  const updateTargetBlocks = (updater: (current: PageBlockPlacement[]) => PageBlockPlacement[]) => {
    if (!layout || !isSelectedModularTarget) return;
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

  // Dashboard Level 4–5 mutators
  const updateDashboardGrid = (patch: Partial<DashboardLayoutConfig['grid']>) => {
    setDashboardLayout((current) => ({
      ...current,
      grid: { ...current.grid, ...patch },
    }));
    setError('');
    setMessage('');
  };

  const updateDashboardElement = (sectionId: string, patch: Partial<DashboardLayoutElement>) => {
    setDashboardLayout((current) => ({
      ...current,
      elements: current.elements.map((el) => (el.id === sectionId ? { ...el, ...patch } : el)),
    }));
    setError('');
    setMessage('');
  };

  const updateDashboardCard = (cardId: string, patch: Partial<DashboardCardLayout>) => {
    setDashboardLayout((current) => ({
      ...current,
      cards: (current.cards ?? createDefaultDashboardCards()).map((card) =>
        card.id === cardId ? { ...card, ...patch } : card,
      ),
    }));
    setError('');
    setMessage('');
  };

  const moveDashboardCardWithinSection = (
    sectionId: DashboardCardLayout['sectionId'],
    cardId: string,
    direction: -1 | 1,
  ) => {
    setDashboardLayout((current) => {
      const cards = [...(current.cards ?? createDefaultDashboardCards())];
      const sectionCards = cards
        .filter((c) => c.sectionId === sectionId)
        .sort((a, b) => a.order - b.order);
      const index = sectionCards.findIndex((c) => c.id === cardId);
      const targetIndex = index + direction;
      if (index < 0 || targetIndex < 0 || targetIndex >= sectionCards.length) return current;
      const currentCard = sectionCards[index];
      const swapCard = sectionCards[targetIndex];
      const nextCards = cards.map((card) => {
        if (card.id === currentCard.id) return { ...card, order: swapCard.order };
        if (card.id === swapCard.id) return { ...card, order: currentCard.order };
        return card;
      });
      return { ...current, cards: nextCards };
    });
    setError('');
    setMessage('');
  };

  const isDashboardSectionVisible = (sectionId: string): boolean => {
    const blockId = DASHBOARD_BUILTIN_BLOCK_BY_SECTION[sectionId];
    if (!blockId) return true;
    const match = activeTargetBlocks.find((item) => item.blockId === blockId);
    return match ? match.visible : false;
  };

  const toggleDashboardSectionVisibility = (sectionId: string, visible: boolean) => {
    const blockId = DASHBOARD_BUILTIN_BLOCK_BY_SECTION[sectionId];
    if (!blockId) return;
    updateTargetBlocks((current) => {
      const hasMatch = current.some((item) => item.blockId === blockId);
      if (hasMatch) {
        return current.map((item) => (item.blockId === blockId ? { ...item, visible } : item));
      }
      const def = getPageBlockDefinition(blockId);
      if (!def) return current;
      const existingIds = new Set(current.map((b) => b.instanceId));
      const instanceId = slugifyId('dash', blockId.replace(/^block\./, ''), existingIds);
      return [
        ...current,
        {
          instanceId,
          blockId,
          visible,
          order: current.length + 1,
          span: def.defaultSpan,
          instanceMode: def.defaultInstanceMode,
        },
      ];
    });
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
        setBlockValidationNotice(payload.validation.reasons.join(' ') || 'Размещение блока заблокировано контрактом SYSTEM.');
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
      const navValidation = validateNavigationLayout(layout);
      if (!navValidation.valid) {
        throw new Error(navValidation.diagnostics.map((item) => item.message).join('; '));
      }
      const dashValidation = validateDashboardLayout(dashboardLayout);
      if (!dashValidation.valid) {
        throw new Error(dashValidation.diagnostics.join('; '));
      }

      const draftResponse = await apiFetch('/api/designer/configuration/drafts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: { type: 'global' },
          changes: { navigation: layout, layout: dashboardLayout },
        }),
      });
      const draftPayload = (await draftResponse.json()) as DraftApiResponse;
      if (!draftResponse.ok || !draftPayload.ok || !draftPayload.draft) {
        throw new Error(getResponseError(draftPayload, 'Не удалось проверить черновик структуры'));
      }
      if (
        draftPayload.analysis?.canApply === false ||
        draftPayload.navigationValidation?.valid === false ||
        draftPayload.layoutValidation?.valid === false
      ) {
        const diagnostics = [
          ...(draftPayload.analysis?.diagnostics ?? []).map((item) => item.message),
          ...(draftPayload.navigationValidation?.diagnostics ?? []).map((item) => item.message),
          ...(draftPayload.layoutValidation?.diagnostics ?? []),
        ];
        throw new Error(diagnostics.join('; ') || 'Проверка конфигурации структуры не пройдена');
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
        throw new Error(getResponseError(applyPayload, 'Не удалось применить конфигурацию структуры'));
      }

      const appliedNav = applyPayload.configuration.config?.navigation;
      if (appliedNav && validateNavigationLayout(appliedNav).valid) {
        const syncedLayout = appliedNav as NavigationLayoutConfig;
        setLayout(syncedLayout);
        setSavedLayoutSnapshot(JSON.stringify(syncedLayout));
      } else {
        setSavedLayoutSnapshot(JSON.stringify(layout));
      }

      const appliedDash = normalizeDashboardLayout(applyPayload.configuration.config?.layout);
      setDashboardLayout(appliedDash);
      setSavedDashboardSnapshot(JSON.stringify(appliedDash));

      const nextRev = applyPayload.configuration.revision ?? revision + 1;
      setRevision(nextRev);
      setMessage(`Конфигурация структуры применена. Ревизия ${nextRev}.`);
      notifyNavigationUpdated();
      void loadHistory();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Не удалось сохранить конфигурацию структуры');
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
      const restoredDash = normalizeDashboardLayout(payload.configuration.config?.layout);
      setLayout(nextLayout);
      setDashboardLayout(restoredDash);
      setSavedLayoutSnapshot(JSON.stringify(nextLayout));
      setSavedDashboardSnapshot(JSON.stringify(restoredDash));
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
  const disabledNavSet = moduleStatus.disabledNavIds;
  const dashboardCards = dashboardLayout.cards ?? createDefaultDashboardCards();
  const extraDashboardBlocks = selectedTargetPageId === 'page.dashboard'
    ? activeTargetBlocks.filter((item) => !Object.values(DASHBOARD_BUILTIN_BLOCK_BY_SECTION).includes(item.blockId))
    : activeTargetBlocks;

  return (
    <section className="rounded-xl border border-amber-300/70 bg-amber-50/40 p-5 space-y-4 dark:border-amber-900/70 dark:bg-amber-950/10">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">Редактор структуры</h2>
            <span className="rounded-md border border-amber-300 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-800 dark:text-amber-300">
              5 уровней
            </span>
            {isDirty && (
              <span className="rounded-md border border-blue-300 bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300">
                Есть неприменённые изменения
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            Управляйте 5-уровневой структурой (Зоны меню и разделители → Раздел → Подраздел → Страница → Блоки → Элементы блоков). Заблокированные элементы помечены красным замочком.
          </p>
          <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-500">
            Текущая ревизия: {revision}. Изменения применяются атомарно через Configuration Engine (navigation + layout).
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

      {/* Mode Switch Tabs */}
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
          1–3. Разделы, подразделы и страницы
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
          4–5. Блоки и элементы блоков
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

      {loading && <p className="text-xs text-zinc-500">Загрузка конфигурации структуры…</p>}
      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">{error}</p>}
      {message && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">{message}</p>}

      {!loading && layout && activeTab === 'structure' && (
        <div className="space-y-4">
          {/* Standalone System Routes outside left NAV_GROUPS */}
          <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-2 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <LayoutGrid className="h-3.5 w-3.5 text-blue-600" />
                <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                  Системные корневые маршруты (вне левых разделов меню)
                </span>
                <SystemBadge reason="Корневые маршруты App.tsx и PageContextSidebar; нельзя удалить или перенести в произвольную левую группу." />
              </div>
              <button
                type="button"
                onClick={() => jumpToPageBlocks('page.dashboard')}
                className="inline-flex h-7 items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2.5 text-[11px] font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
              >
                <Blocks className="h-3 w-3" />
                Дашборд: блоки и карточки (Уровень 4–5)
              </button>
            </div>
            <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
              {STANDALONE_SYSTEM_ROUTES.map((route) => (
                <div
                  key={route.pageId}
                  className="flex items-start justify-between gap-2 rounded-md border border-zinc-200/70 bg-zinc-50/70 px-2.5 py-1.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-900/40"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium text-zinc-800 dark:text-zinc-200">
                      <span>{route.title}</span>
                      <code className="text-[10px] text-zinc-500">tab:{route.tab}</code>
                      <SystemBadge reason={route.systemReason} />
                    </div>
                    <p className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">{route.entryPoint}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Creation Panel: Custom Sections & Custom Pages */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-2 dark:border-zinc-800 dark:bg-zinc-950/40">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                <FolderPlus className="h-3.5 w-3.5 text-blue-600" />
                Новый пользовательский раздел (Уровень 1)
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
                <select
                  aria-label="Зона нового раздела"
                  value={newSectionZoneId}
                  onChange={(e) => setNewSectionZoneId(e.target.value as NavigationZoneId)}
                  className="h-8 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  {NAVIGATION_ZONES.map((zone) => (
                    <option key={zone.id} value={zone.id}>{zone.label}</option>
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
                Новая пользовательская страница (Уровень 3)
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

          {/* Groups -> Subsections -> Pages */}
          <div className="space-y-3">
            {layout.groups.map((group, groupIndex) => {
              const subsections = group.subsections ?? [];
              const isChatGroup = group.id === 'chat-group';
              const isBuiltinGroup = BUILTIN_GROUP_SET.has(group.id) || group.kind !== 'custom';
              const chatRules = SYSTEM_GROUP_RULES[group.id];
              const canMoveUp = !isChatGroup && groupIndex > (layout.groups[0]?.id === 'chat-group' ? 1 : 0);
              const canMoveDown = !isChatGroup && groupIndex < layout.groups.length - 1;
              const currentZoneId = !isChatGroup ? resolveGroupZoneId(group) : null;
              const prevGroup = groupIndex > 0 ? layout.groups[groupIndex - 1] : null;
              const prevNonChatZoneId = prevGroup && prevGroup.id !== 'chat-group'
                ? resolveGroupZoneId(prevGroup)
                : null;
              const showZoneHeader = Boolean(currentZoneId && currentZoneId !== prevNonChatZoneId);
              const zoneMeta = currentZoneId ? ZONE_META_BY_ID.get(currentZoneId) : undefined;

              return (
                <React.Fragment key={group.id}>
                  {showZoneHeader && zoneMeta && (
                    <div className="pt-1">
                      {prevNonChatZoneId && (
                        <div className="mb-2 h-px bg-zinc-200 dark:bg-zinc-800" aria-hidden="true" />
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200/80 bg-zinc-100/80 px-3 py-1.5 dark:border-zinc-800 dark:bg-zinc-900/70">
                        <span className="text-[11px] font-semibold text-zinc-800 dark:text-zinc-200">
                          {zoneMeta.label}
                        </span>
                        <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                          {zoneMeta.description}
                        </span>
                      </div>
                    </div>
                  )}
                <div className="rounded-lg border border-zinc-200 bg-white/70 p-3 space-y-3 dark:border-zinc-800 dark:bg-zinc-950/40">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label="Переместить группу вверх"
                        title={isChatGroup ? chatRules?.reorderLocked?.reason : 'Вверх'}
                        disabled={!canMoveUp}
                        onClick={() => moveGroup(group.id, -1)}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Переместить группу вниз"
                        title={isChatGroup ? chatRules?.reorderLocked?.reason : 'Вниз'}
                        disabled={!canMoveDown}
                        onClick={() => moveGroup(group.id, 1)}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <input
                      aria-label={`Название группы ${group.label}`}
                      value={group.label}
                      maxLength={80}
                      onChange={(event) => updateGroup(group.id, (current) => ({ ...current, label: event.target.value }))}
                      className="h-8 min-w-[150px] flex-1 rounded-md border border-zinc-200 bg-transparent px-2 text-sm font-semibold text-zinc-800 dark:border-zinc-700 dark:text-zinc-100"
                    />
                    {group.kind === 'custom' ? (
                      <span className="rounded border border-blue-300 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:border-blue-800 dark:text-blue-300">
                        Пользовательский раздел
                      </span>
                    ) : isChatGroup ? (
                      <SystemBadge reason={chatRules?.reorderLocked?.reason ?? 'Системный слот чата'} label="SYSTEM · слот" />
                    ) : (
                      isBuiltinGroup && (
                        <SystemBadge reason="Встроенный раздел: удаление заблокировано, переименование/зона/порядок/видимость/подразделы разрешены." label="SYSTEM · раздел" />
                      )
                    )}
                    {!isChatGroup && currentZoneId && (
                      <select
                        aria-label={`Зона группы ${group.label}`}
                        value={currentZoneId}
                        onChange={(event) => changeGroupZone(group.id, event.target.value as NavigationZoneId)}
                        className="h-8 max-w-48 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                      >
                        {NAVIGATION_ZONES.map((zone) => (
                          <option key={zone.id} value={zone.id}>{zone.shortLabel}</option>
                        ))}
                      </select>
                    )}
                    <select
                      aria-label={`Иконка группы ${group.label}`}
                      value={group.icon}
                      onChange={(event) => updateGroup(group.id, (current) => ({ ...current, icon: event.target.value }))}
                      className="h-8 max-w-36 rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                    >
                      {BUILTIN_NAVIGATION_ICON_IDS.map((iconId) => <option key={iconId} value={iconId}>{iconId}</option>)}
                    </select>
                    {!isChatGroup ? (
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
                    ) : (
                      <span
                        title={chatRules?.visibilityLocked?.reason}
                        className="text-[10px] font-medium text-rose-700 dark:text-rose-300"
                      >
                        Видим всегда
                      </span>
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

                  {isChatGroup && (
                    <div className="rounded-md border border-rose-200/80 bg-rose-50/50 px-2.5 py-1.5 text-[11px] text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/20 dark:text-rose-200">
                      <strong>SYSTEM:</strong> верхний слот «Чат» закреплён в <code>AppNavigation.tsx</code>. Скрытие, перенос слота, добавление подразделов и перенос пункта заблокированы; разрешено изменять название и иконку.
                    </div>
                  )}

                  {/* Level 2: Subsections */}
                  {!isChatGroup && (
                    <div className="rounded-md border border-zinc-200/70 bg-zinc-50/70 px-2.5 py-2 space-y-2 dark:border-zinc-800 dark:bg-zinc-900/40">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-zinc-500">Уровень 2 · Подразделы раздела:</span>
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

                  {/* Level 3: Pages */}
                  <div className="space-y-2">
                    {group.items.map((item, itemIndex) => {
                      const isCustomItem = item.kind === 'custom';
                      const componentId = isCustomItem
                        ? `custom.${item.id}`
                        : NAV_COMPONENT_BY_ITEM_ID.get(item.id);
                      const componentMeta = componentId ? getBuiltinPageComponent(componentId) : undefined;
                      const itemSystemRules = SYSTEM_ITEM_RULES[item.id];
                      const isChatItem = item.id === 'chat';
                      const moduleId = !isCustomItem ? MODULE_BY_NAV_ID.get(item.id) : undefined;
                      const isModuleDisabled = Boolean(moduleId && disabledNavSet.has(item.id));
                      const canonicalSubItems = !isCustomItem ? (NAV_SUBITEMS_BY_ITEM_ID.get(item.id) ?? []) : [];
                      const effectiveSubItems = resolveEffectiveSubItemEntries(canonicalSubItems, item.subItems);

                      return (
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
                            {isCustomItem ? (
                              <span className="rounded border border-blue-200 px-1.5 py-0.5 text-[10px] text-blue-700 dark:border-blue-900 dark:text-blue-300">
                                Своя страница
                              </span>
                            ) : isChatItem ? (
                              <SystemBadge
                                reason={itemSystemRules?.groupMoveLocked?.reason ?? 'Закреплена в верхнем слоте chat-group'}
                                label="SYSTEM"
                              />
                            ) : componentMeta?.protected ? (
                              <SystemBadge
                                reason={componentMeta.protectedReason || itemSystemRules?.directMoveApiLocked?.reason || 'Защищённый составной контракт'}
                                label="SYSTEM · контракт"
                              />
                            ) : (
                              <SystemBadge
                                reason="Встроенная страница зарегистрирована в appNavigation/componentRegistry: удаление заблокировано (можно скрыть через Видим)."
                                label="SYSTEM · не удал."
                              />
                            )}
                            {moduleId && (
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[10px] ${
                                  isModuleDisabled
                                    ? 'border-zinc-300 bg-zinc-100 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400'
                                    : 'border-emerald-200 bg-emerald-50/70 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300'
                                }`}
                              >
                                Модуль: {moduleId}{isModuleDisabled ? ' (откл.)' : ''}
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
                            {!isChatGroup && subsections.length > 0 && (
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
                              value={isChatGroup || isChatItem ? '' : group.id}
                              disabled={saving || isChatGroup || isChatItem}
                              title={isChatItem ? itemSystemRules?.groupMoveLocked?.reason : 'Выбрать раздел меню'}
                              onChange={(event) => moveItemToGroup(item.id, event.target.value)}
                              className="h-8 max-w-36 rounded-md border border-zinc-200 bg-white px-2 text-[11px] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 disabled:opacity-50"
                            >
                              {(isChatGroup || isChatItem) && <option value="" disabled>Чат</option>}
                              {layout.groups.filter((targetGroup) => targetGroup.id !== 'chat-group').map((targetGroup) => (
                                <option key={targetGroup.id} value={targetGroup.id}>{targetGroup.label}</option>
                              ))}
                            </select>
                            {!isChatItem ? (
                              <label className="inline-flex shrink-0 items-center gap-1.5 px-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                                <input
                                  type="checkbox"
                                  checked={item.visible}
                                  onChange={(event) => updateItem(item.id, (current) => ({ ...current, visible: event.target.checked }))}
                                  className="h-3.5 w-3.5 accent-blue-600"
                                />
                                Видим
                              </label>
                            ) : (
                              <span className="text-[10px] font-medium text-rose-700 dark:text-rose-300">Видим всегда</span>
                            )}
                            {componentId && (
                              <button
                                type="button"
                                onClick={() => jumpToPageBlocks(componentId)}
                                title="Открыть блоки (Уровень 4) и элементы (Уровень 5) этой страницы"
                                className="inline-flex h-7 items-center gap-1 rounded border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                              >
                                <Blocks className="h-3 w-3 text-blue-600" />
                                {isCustomItem
                                  ? `Блоки (${item.customPage?.blocks?.length ?? 0})`
                                  : `Блоки (${getBuiltinPageStructureMeta(componentId)?.blocks.length ?? 0})`}
                              </button>
                            )}
                            {isCustomItem && (
                              <button
                                type="button"
                                onClick={() => removeCustomPage(item.id)}
                                title="Удалить пользовательскую страницу"
                                aria-label={`Удалить страницу ${item.label}`}
                                className="rounded p-1 text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>

                          {isCustomItem && (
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

                          {effectiveSubItems.length > 0 && (
                            <div className="ml-8 space-y-1.5 rounded-md border border-zinc-200/70 bg-zinc-50 px-2.5 py-2 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
                              <div className="flex flex-wrap items-center gap-2">
                                <SystemBadge
                                  reason="Внутренние вкладки привязаны к своей странице: перенос в другой раздел и удаление заблокированы; можно менять порядок и скрывать."
                                />
                                <span className="text-[10px] font-medium text-zinc-500">
                                  Внутренние вкладки ({effectiveSubItems.length})
                                </span>
                              </div>
                              <div className="space-y-1">
                                {effectiveSubItems.map((sub, subIdx) => (
                                  <div
                                    key={sub.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-zinc-200/80 bg-white px-2 py-1 text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
                                  >
                                    <div className="flex min-w-0 items-center gap-1.5">
                                      <button
                                        type="button"
                                        aria-label={`Переместить вкладку ${sub.label} вверх`}
                                        title="Вверх"
                                        disabled={subIdx === 0}
                                        onClick={() => moveSubItemWithinItem(item.id, sub.id, -1)}
                                        className="rounded p-0.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                                      >
                                        <ArrowUp className="h-3 w-3" />
                                      </button>
                                      <button
                                        type="button"
                                        aria-label={`Переместить вкладку ${sub.label} вниз`}
                                        title="Вниз"
                                        disabled={subIdx === effectiveSubItems.length - 1}
                                        onClick={() => moveSubItemWithinItem(item.id, sub.id, 1)}
                                        className="rounded p-0.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                                      >
                                        <ArrowDown className="h-3 w-3" />
                                      </button>
                                      <span className={sub.visible ? 'truncate font-medium' : 'truncate line-through opacity-55'}>
                                        {sub.label}
                                      </span>
                                    </div>
                                    <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                                      <input
                                        type="checkbox"
                                        aria-label={`Видимость вкладки ${sub.label}`}
                                        checked={sub.visible}
                                        onChange={(event) =>
                                          toggleSubItemVisibility(item.id, sub.id, event.target.checked)
                                        }
                                        className="h-3.5 w-3.5 accent-blue-600"
                                      />
                                      Видим
                                    </label>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
                </React.Fragment>
              );
            })}
          </div>
        </div>
      )}

      {!loading && layout && activeTab === 'blocks' && (
        <div className="space-y-4">
          {/* Target Page Selector + Block Addition */}
          <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-3 dark:border-zinc-800 dark:bg-zinc-950/40">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="block text-[11px] font-medium text-zinc-500 mb-1">Целевая страница (Уровень 3)</label>
                <select
                  aria-label="Целевая страница"
                  value={selectedTargetPageId}
                  onChange={(e) => {
                    setSelectedTargetPageId(e.target.value);
                    setBlockValidationNotice('');
                  }}
                  className="h-8 w-full rounded-md border border-zinc-200 bg-white px-2 text-xs dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                >
                  <optgroup label="Конфигурируемые и пользовательские">
                    {modularTargetOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </optgroup>
                  <optgroup label="Системные и встроенные страницы (просмотр + SYSTEM)">
                    {builtinInspectableOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </optgroup>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-500 mb-1">Блок из каталога (Уровень 4)</label>
                <select
                  aria-label="Блок из каталога"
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
                <label className="block text-[11px] font-medium text-zinc-500 mb-1">Режим экземпляра и проверка</label>
                <div className="flex items-center gap-2">
                  <select
                    aria-label="Режим экземпляра"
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
                    className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-3 text-xs font-medium text-white disabled:opacity-50 ${
                      isSelectedModularTarget
                        ? 'bg-blue-600 hover:bg-blue-700'
                        : 'bg-rose-600 hover:bg-rose-700'
                    }`}
                  >
                    {isSelectedModularTarget ? <Plus className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
                    {blockValidating ? 'Проверка…' : isSelectedModularTarget ? 'Добавить' : 'Проверить SYSTEM'}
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
                  {selectedBlockDef.portability === 'page-bound' && (
                    <SystemBadge reason={selectedBlockDef.boundReason || 'Блок жёстко привязан к конкретной странице'} label="SYSTEM · page-bound" />
                  )}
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

            {!isSelectedModularTarget && selectedBuiltinMeta && (
              <div className="rounded-lg border border-rose-300 bg-rose-50/70 px-3 py-2 text-xs text-rose-800 space-y-1 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
                <div className="flex flex-wrap items-center gap-2 font-semibold">
                  <SystemBadge
                    reason={selectedBuiltinMeta.systemLock?.reason || 'Добавление внешних блоков заблокировано'}
                    label={PROTECTED_TARGET_PAGES.has(selectedTargetPageId) ? 'SYSTEM · защищённая страница' : 'SYSTEM · статичная страница'}
                  />
                  <span>{selectedBuiltinMeta.title} ({selectedBuiltinMeta.renderer})</span>
                </div>
                <p className="text-[11px]">
                  {selectedBuiltinMeta.systemLock?.reason}
                </p>
              </div>
            )}

            {blockValidationNotice && (
              <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                {blockValidationNotice}
              </div>
            )}
          </div>

          {/* CASE A: page.dashboard — Full Level 4 (Sections + Grid + Extra Modular Blocks) & Level 5 (12 Cards + Config Elements) */}
          {selectedTargetPageId === 'page.dashboard' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-3 dark:border-zinc-800 dark:bg-zinc-950/40">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                      Уровень 4–5 · Секции Дашборда и 12 карточек метрик (DashboardLayoutConfig)
                    </h3>
                    <p className="text-[11px] text-zinc-500">
                      Редактируйте заголовки и геометрию 4 секций, их видимость, а также порядок, оформление, плотность и названия вложенных карточек.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                      Отступ сетки:
                      <select
                        aria-label="Отступ сетки Дашборда"
                        value={dashboardLayout.grid.gap}
                        onChange={(e) => updateDashboardGrid({ gap: Number(e.target.value) })}
                        className="h-7 rounded border border-zinc-200 bg-white px-1.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900"
                      >
                        {[1, 2, 3, 4, 5, 6].map((gap) => (
                          <option key={gap} value={gap}>{gap}</option>
                        ))}
                      </select>
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-400">
                      Строк сетки:
                      <input
                        type="number"
                        aria-label="Строк сетки Дашборда"
                        min={4}
                        max={12}
                        value={dashboardLayout.grid.rows}
                        onChange={(e) =>
                          updateDashboardGrid({
                            rows: Math.max(4, Math.min(12, Math.round(Number(e.target.value) || 4))),
                          })
                        }
                        className="h-7 w-14 rounded border border-zinc-200 bg-transparent px-1.5 text-[11px] dark:border-zinc-700"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setDashboardLayout(createDefaultDashboardLayout());
                        setMessage('Сетка и карточки Дашборда сброшены в черновике.');
                      }}
                      className="inline-flex h-7 items-center gap-1 rounded border border-zinc-200 bg-white px-2 text-[11px] text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Сбросить сетку
                    </button>
                  </div>
                </div>

                {!dashboardValidation.valid && (
                  <div role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                    {dashboardValidation.diagnostics.join('; ')}
                  </div>
                )}

                <div className="space-y-3">
                  {dashboardLayout.elements.map((section) => {
                    const sectionCards = dashboardCards
                      .filter((c) => c.sectionId === section.id)
                      .sort((a, b) => a.order - b.order);
                    const sectionVisible = isDashboardSectionVisible(section.id);

                    return (
                      <div key={section.id} className="rounded-lg border border-zinc-200/80 p-3 space-y-2.5 dark:border-zinc-800">
                        <div className="flex flex-wrap items-center gap-2">
                          <SystemBadge
                            reason={`Обязательная секция Дашборда (${section.id}): удаление и пересечение с другими секциями заблокированы контрактом REQUIRED_DASHBOARD_SECTION_IDS.`}
                            label="SYSTEM · блок"
                          />
                          <input
                            aria-label={`Заголовок секции Дашборда ${section.id}`}
                            value={section.title ?? ''}
                            maxLength={120}
                            onChange={(e) => updateDashboardElement(section.id, { title: e.target.value })}
                            placeholder={section.id}
                            className="h-7 min-w-[160px] flex-1 rounded border border-zinc-200 bg-transparent px-2 text-xs font-semibold dark:border-zinc-700"
                          />
                          <label className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                            Ряд:
                            <input
                              type="number"
                              aria-label={`Ряд секции ${section.id}`}
                              min={1}
                              max={dashboardLayout.grid.rows}
                              value={section.row}
                              onChange={(e) => updateDashboardElement(section.id, { row: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
                              className="h-7 w-12 rounded border border-zinc-200 bg-transparent px-1.5 text-[11px] dark:border-zinc-700"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                            Кол:
                            <input
                              type="number"
                              aria-label={`Колонка секции ${section.id}`}
                              min={1}
                              max={dashboardLayout.grid.columns}
                              value={section.column}
                              onChange={(e) => updateDashboardElement(section.id, { column: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
                              className="h-7 w-12 rounded border border-zinc-200 bg-transparent px-1.5 text-[11px] dark:border-zinc-700"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                            Шир:
                            <input
                              type="number"
                              aria-label={`Ширина колонок секции ${section.id}`}
                              min={1}
                              max={dashboardLayout.grid.columns}
                              value={section.columnSpan}
                              onChange={(e) => updateDashboardElement(section.id, { columnSpan: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
                              className="h-7 w-12 rounded border border-zinc-200 bg-transparent px-1.5 text-[11px] dark:border-zinc-700"
                            />
                          </label>
                          <label className="inline-flex items-center gap-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                            <input
                              type="checkbox"
                              checked={sectionVisible}
                              onChange={(e) => toggleDashboardSectionVisibility(section.id, e.target.checked)}
                              className="h-3.5 w-3.5 accent-blue-600"
                            />
                            Видим
                          </label>
                        </div>

                        {/* Level 5: Child Elements (Cards or Issue Controls) */}
                        {sectionCards.length > 0 ? (
                          <div className="space-y-1.5 border-l-2 border-zinc-200 pl-3 dark:border-zinc-800">
                            <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-500">
                              <span className="font-medium">Уровень 5 · Карточки-элементы блока ({sectionCards.length}):</span>
                              <SystemBadge
                                reason={`Карточки привязаны к телеметрии секции ${section.id}: перенос между секциями и удаление заблокированы; разрешены порядок внутри секции, название, вид и плотность.`}
                                label="SYSTEM · секция и удаление"
                              />
                            </div>
                            {sectionCards.map((card, cardIdx) => (
                              <div
                                key={card.id}
                                className="flex flex-wrap items-center gap-1.5 rounded border border-zinc-200/70 bg-zinc-50/70 px-2 py-1.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-900/40"
                              >
                                <button
                                  type="button"
                                  aria-label={`Переместить карточку ${card.title} вверх`}
                                  disabled={cardIdx === 0}
                                  onClick={() => moveDashboardCardWithinSection(card.sectionId, card.id, -1)}
                                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                                >
                                  <ArrowUp className="h-3 w-3" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Переместить карточку ${card.title} вниз`}
                                  disabled={cardIdx === sectionCards.length - 1}
                                  onClick={() => moveDashboardCardWithinSection(card.sectionId, card.id, 1)}
                                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                                >
                                  <ArrowDown className="h-3 w-3" />
                                </button>
                                <code className="text-[10px] text-zinc-400">{card.id}</code>
                                <input
                                  aria-label={`Название карточки ${card.id}`}
                                  value={card.title}
                                  maxLength={80}
                                  onChange={(e) => updateDashboardCard(card.id, { title: e.target.value })}
                                  className="h-6 min-w-[130px] flex-1 rounded border border-zinc-200 bg-white px-1.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-950"
                                />
                                <select
                                  aria-label={`Оформление карточки ${card.id}`}
                                  value={card.appearance ?? 'default'}
                                  onChange={(e) =>
                                    updateDashboardCard(card.id, {
                                      appearance: e.target.value as DashboardCardLayout['appearance'],
                                    })
                                  }
                                  className="h-6 rounded border border-zinc-200 bg-white px-1.5 text-[10px] dark:border-zinc-700 dark:bg-zinc-950"
                                >
                                  <option value="default">Оформление: стандарт</option>
                                  <option value="muted">Оформление: спокойное</option>
                                  <option value="accent">Оформление: акцент</option>
                                </select>
                                <select
                                  aria-label={`Плотность карточки ${card.id}`}
                                  value={card.density ?? 'normal'}
                                  onChange={(e) =>
                                    updateDashboardCard(card.id, {
                                      density: e.target.value as DashboardCardLayout['density'],
                                    })
                                  }
                                  className="h-6 rounded border border-zinc-200 bg-white px-1.5 text-[10px] dark:border-zinc-700 dark:bg-zinc-950"
                                >
                                  <option value="compact">Плотность: компактная</option>
                                  <option value="normal">Плотность: обычная</option>
                                  <option value="spacious">Плотность: просторная</option>
                                </select>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="space-y-1 border-l-2 border-zinc-200 pl-3 text-[11px] text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[10px] font-medium text-zinc-500">Уровень 5 · Элементы секции внимания:</span>
                              <SystemBadge reason="Элементы диагностики связаны с runtime ошибками и журналом операций" />
                            </div>
                            {(PAGE_BLOCK_ELEMENTS_META['block.attention-issues'] ?? []).map((el) => (
                              <div key={el.id} className="flex items-center gap-2 text-[10px]">
                                <span>• {el.label}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* CASE A2 & CASE B: Modular PageBlockPlacement list + Level 5 elements (custom.* and extra blocks on page.dashboard) */}
          {isSelectedModularTarget && (
            <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                  {selectedTargetPageId === 'page.dashboard'
                    ? `Дополнительные модульные блоки на Дашборде (${extraDashboardBlocks.length})`
                    : `Уровень 4–5 · Модульные блоки и элементы страницы (${activeTargetBlocks.length})`}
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
              {(selectedTargetPageId === 'page.dashboard' ? extraDashboardBlocks : activeTargetBlocks).length === 0 ? (
                <p className="text-xs text-zinc-500">
                  {selectedTargetPageId === 'page.dashboard'
                    ? 'Дополнительных модульных блоков пока не добавлено. Выберите блок выше и нажмите «Добавить».'
                    : 'На выбранной странице пока нет блоков. Выберите блок из каталога выше и нажмите «Добавить».'}
                </p>
              ) : (
                <div className="space-y-2">
                  {(selectedTargetPageId === 'page.dashboard' ? extraDashboardBlocks : activeTargetBlocks).map((placement) => {
                    const actualIndex = activeTargetBlocks.findIndex((b) => b.instanceId === placement.instanceId);
                    const def = getPageBlockDefinition(placement.blockId);
                    const configShape = placement.config ?? def?.defaultConfig ?? {};
                    const effectiveMode = placement.instanceMode ?? def?.defaultInstanceMode ?? 'shared-data';
                    const supportsMultipleModes = (def?.allowedInstanceModes.length ?? 0) > 1;
                    const showInstanceConfig =
                      effectiveMode === 'independent' || placement.blockId === 'block.workspace-banner';
                    const innerElements = PAGE_BLOCK_ELEMENTS_META[placement.blockId] ?? [];

                    return (
                      <div key={placement.instanceId} className="rounded-md border border-zinc-200/80 p-2.5 space-y-2 dark:border-zinc-800">
                        <div className="flex flex-wrap items-center gap-2">
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              aria-label="Переместить блок вверх"
                              disabled={actualIndex <= 0}
                              onClick={() => updateTargetBlocks((curr) => {
                                const next = [...curr];
                                [next[actualIndex - 1], next[actualIndex]] = [next[actualIndex], next[actualIndex - 1]];
                                return next;
                              })}
                              className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800"
                            >
                              <ArrowUp className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              aria-label="Переместить блок вниз"
                              disabled={actualIndex < 0 || actualIndex >= activeTargetBlocks.length - 1}
                              onClick={() => updateTargetBlocks((curr) => {
                                const next = [...curr];
                                [next[actualIndex], next[actualIndex + 1]] = [next[actualIndex + 1], next[actualIndex]];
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

                        {innerElements.length > 0 && (
                          <div className="space-y-1 border-l-2 border-zinc-200 pl-2.5 text-[10px] dark:border-zinc-800">
                            <span className="font-medium text-zinc-500">Уровень 5 · Состав элементов блока:</span>
                            <div className="flex flex-wrap gap-1.5">
                              {innerElements.map((elem) => (
                                <span
                                  key={elem.id}
                                  title={elem.systemReason || elem.allowedOperations.join(', ')}
                                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${
                                    elem.systemLocked
                                      ? 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300'
                                      : 'border-blue-200 bg-blue-50/70 text-blue-700 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-300'
                                  }`}
                                >
                                  {elem.label}
                                  {elem.systemLocked && (
                                    <Lock
                                      className="h-2.5 w-2.5 shrink-0 text-rose-600 dark:text-rose-400"
                                      aria-label={elem.systemReason || 'Системный элемент'}
                                    />
                                  )}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* CASE C: Built-in non-modular pages (Level 4 Blocks & Level 5 Elements with SYSTEM locks + reasons) */}
          {!isSelectedModularTarget && selectedBuiltinMeta && (
            <div className="rounded-lg border border-zinc-200 bg-white/80 p-3 space-y-3 dark:border-zinc-800 dark:bg-zinc-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                  Уровень 4–5 · Внутренние блоки и элементы страницы «{selectedBuiltinMeta.title}» ({selectedBuiltinMeta.blocks.length})
                </h3>
                {selectedTargetPageId === 'page.workstation' && (
                  <span className="text-[11px] text-zinc-500">
                    Активный инспектор в store: {chatVisibility.showRightInspector ? 'Видим' : 'Скрыт'}
                  </span>
                )}
              </div>

              {selectedBuiltinMeta.blocks.length === 0 ? (
                <p className="text-xs text-zinc-500">Для этой страницы не зарегистрированы отдельные внутренние блоки.</p>
              ) : (
                <div className="space-y-2.5">
                  {selectedBuiltinMeta.blocks.map((block) => (
                    <div key={block.id} className="rounded-md border border-zinc-200/80 p-2.5 space-y-2 dark:border-zinc-800">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">{block.title}</span>
                          {block.systemLocked && (
                            <SystemBadge
                              reason={block.systemReason || 'Блок привязан к логике страницы'}
                              label="SYSTEM · блок"
                            />
                          )}
                        </div>
                        <span className="text-[10px] text-zinc-500">
                          Разрешено: {block.allowedOperations.join(', ')}
                        </span>
                      </div>
                      {block.systemReason && (
                        <p className="text-[11px] text-zinc-600 dark:text-zinc-400">{block.systemReason}</p>
                      )}
                      {block.elements.length > 0 && (
                        <div className="space-y-1 border-l-2 border-zinc-200 pl-3 dark:border-zinc-800">
                          <div className="text-[10px] font-medium text-zinc-500">
                            Уровень 5 · Элементы блока ({block.elements.length}):
                          </div>
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {block.elements.map((elem) => (
                              <div
                                key={elem.id}
                                className="flex items-start justify-between gap-2 rounded border border-zinc-200/70 bg-zinc-50/70 px-2 py-1 text-[11px] dark:border-zinc-800 dark:bg-zinc-900/40"
                              >
                                <div className="min-w-0">
                                  <div className="font-medium text-zinc-800 dark:text-zinc-200">{elem.label}</div>
                                  {elem.systemReason && (
                                    <div className="text-[10px] text-zinc-500 dark:text-zinc-400">{elem.systemReason}</div>
                                  )}
                                </div>
                                {elem.systemLocked && (
                                  <SystemBadge reason={elem.systemReason || 'Системный элемент'} />
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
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
              const dash = entry.config?.layout;
              const groupsCount = Array.isArray(nav?.groups) ? nav.groups.length : 0;
              const customPagesCount = Array.isArray(nav?.groups)
                ? nav.groups.reduce(
                    (sum, grp) => sum + grp.items.filter((item) => item.kind === 'custom').length,
                    0,
                  )
                : 0;
              const dashSectionsCount = Array.isArray(dash?.elements) ? dash.elements.length : 0;
              const dashCardsCount = Array.isArray(dash?.cards) ? dash.cards.length : 0;
              return (
                <div key={entry.revision} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-200 bg-white/80 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950/40">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-zinc-800 dark:text-zinc-200">Ревизия #{entry.revision}</span>
                    {entry.revision === revision && (
                      <span className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                        Текущая
                      </span>
                    )}
                    <span className="text-[11px] text-zinc-500">
                      {nav ? `Разделов: ${groupsCount} · Своих страниц: ${customPagesCount}` : 'Без макета меню'}
                      {dash ? ` · Дашборд: ${dashSectionsCount} секц. / ${dashCardsCount} карт.` : ''}
                    </span>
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
          Сначала проверяются контракты всех 5 уровней, затем после подтверждения создаётся новая ревизия. Черновик отдельно не сохраняется.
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
            disabled={!layout || loading || saving || !dashboardValidation.valid}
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
