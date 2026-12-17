import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  filterDisabledModuleNavigationGroups,
  getBuiltinGroupZoneId,
  NAV_GROUPS,
  type NavigationGroup,
  type NavigationItem,
} from '../../data/appNavigation';
import {
  migrateNavigationLayout,
  resolveNavigationLayout,
  resolveNavigationSubItemsForItem,
  type NavigationLayoutConfig,
  type NavigationLayoutSubItem,
} from '../../data/navigationLayout';
import type { PageBlockPlacement } from '../../../shared/contracts/pageBlocks';
import { useModuleSystemStatus } from '../../modules/moduleStatusClient';
import { apiFetch } from '../../utils/apiFetch';

interface NavigationConfigurationResponse {
  ok: boolean;
  configuration?: {
    revision?: number;
    config?: {
      navigation?: unknown;
    };
  } | null;
}

export interface DesignerNavigationLayoutContextValue {
  groups: readonly NavigationGroup[];
  pageBlocks: Record<string, PageBlockPlacement[]>;
  customPagesById: Record<string, NavigationItem>;
  subItemsByItemId: Record<string, NavigationLayoutSubItem[]>;
  revision: number;
  reloadNavigation: () => Promise<void>;
}

const NavigationGroupsContext = createContext<readonly NavigationGroup[]>(NAV_GROUPS);
const NavigationLayoutContext = createContext<DesignerNavigationLayoutContextValue>({
  groups: NAV_GROUPS,
  pageBlocks: {},
  customPagesById: {},
  subItemsByItemId: {},
  revision: 0,
  reloadNavigation: async () => undefined,
});

function resolveNavigationSnapshot(layout: unknown): {
  groups: NavigationGroup[];
  pageBlocks: Record<string, PageBlockPlacement[]>;
  customPagesById: Record<string, NavigationItem>;
  subItemsByItemId: Record<string, NavigationLayoutSubItem[]>;
} {
  const migrated = migrateNavigationLayout(layout);
  const resolved = resolveNavigationLayout(migrated);
  const originalGroups = new Map(NAV_GROUPS.map((group) => [group.id, group]));
  const originalItems = new Map<string, NavigationItem>(
    NAV_GROUPS.flatMap((group) => group.items.map((item) => [item.id, item] as const)),
  );
  const customPagesById: Record<string, NavigationItem> = {};

  const groups = resolved.map((group) => {
    const originalGroup = originalGroups.get(group.id);
    const items: NavigationItem[] = group.items.map((item) => {
      if (item.kind === 'custom') {
        const customItem: NavigationItem = {
          id: item.id,
          label: item.label,
          icon: item.icon,
          tab: 'custom-page',
          kind: 'custom',
          ...(item.subsectionId ? { subsectionId: item.subsectionId } : {}),
          customPage: item.customPage ?? { blocks: [] },
        };
        customPagesById[item.id] = customItem;
        return customItem;
      }
      const original = originalItems.get(item.id);
      if (!original) throw new Error(`Navigation target "${item.id}" is not registered`);
      const resolvedSubItems = resolveNavigationSubItemsForItem(original.subItems, item.subItems);
      return {
        ...original,
        label: item.label,
        icon: item.icon,
        ...(item.kind ? { kind: item.kind } : {}),
        ...(item.subsectionId ? { subsectionId: item.subsectionId } : {}),
        ...(resolvedSubItems ? { subItems: resolvedSubItems } : {}),
      };
    });

    const resolvedZoneId =
      group.id === 'chat-group'
        ? undefined
        : (group.zoneId ?? originalGroup?.zoneId ?? getBuiltinGroupZoneId(group.id) ?? 'workspace');

    return {
      id: group.id,
      label: group.label,
      icon: group.icon,
      ...(resolvedZoneId ? { zoneId: resolvedZoneId } : {}),
      ...(group.kind ? { kind: group.kind } : {}),
      ...(group.subsections ? { subsections: group.subsections } : {}),
      ...(group.description
        ? { description: group.description }
        : originalGroup?.description && originalGroup.label === group.label
          ? { description: originalGroup.description }
          : {}),
      items,
    };
  });

  const typed = migrated as Partial<NavigationLayoutConfig> | null | undefined;
  const pageBlocks = typed?.pageBlocks && typeof typed.pageBlocks === 'object' ? typed.pageBlocks : {};
  const subItemsByItemId: Record<string, NavigationLayoutSubItem[]> = {};
  for (const rawGroup of typed?.groups ?? []) {
    for (const rawItem of rawGroup.items ?? []) {
      if (Array.isArray(rawItem.subItems) && rawItem.subItems.length > 0) {
        subItemsByItemId[rawItem.id] = rawItem.subItems;
      }
    }
  }

  return { groups, pageBlocks, customPagesById, subItemsByItemId };
}

export function DesignerNavigationProvider({ children }: { children: ReactNode }) {
  const [baseGroups, setBaseGroups] = useState<readonly NavigationGroup[]>(NAV_GROUPS);
  const [pageBlocks, setPageBlocks] = useState<Record<string, PageBlockPlacement[]>>({});
  const [customPagesById, setCustomPagesById] = useState<Record<string, NavigationItem>>({});
  const [subItemsByItemId, setSubItemsByItemId] = useState<Record<string, NavigationLayoutSubItem[]>>({});
  const [revision, setRevision] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);
  const moduleStatus = useModuleSystemStatus();

  const reloadNavigation = useCallback(async () => {
    setReloadTick((tick) => tick + 1);
  }, []);

  useEffect(() => {
    let active = true;
    let hasLoadedConfiguration = false;
    let requestSequence = 0;
    let themeLink: HTMLLinkElement | null = null;
    let themeObjectUrl: string | null = null;

    const loadNavigation = async () => {
      const sequence = ++requestSequence;
      const [configurationResult, themeResult] = await Promise.allSettled([
        apiFetch('/api/designer/configuration?scope=global'),
        apiFetch('/api/designer/theme.css'),
      ]);

      if (!active || sequence !== requestSequence) return;

      if (configurationResult.status === 'fulfilled' && configurationResult.value.ok) {
        try {
          const responseBody = await configurationResult.value.text();
          if (!responseBody.trim()) throw new Error('API конфигурации навигации вернул пустой ответ');
          const data = JSON.parse(responseBody) as NavigationConfigurationResponse;
          const layout = data.configuration?.config?.navigation;
          const snapshot = layout
            ? resolveNavigationSnapshot(layout)
            : { groups: [...NAV_GROUPS], pageBlocks: {}, customPagesById: {}, subItemsByItemId: {} };
          if (active && sequence === requestSequence) {
            setBaseGroups(snapshot.groups);
            setPageBlocks(snapshot.pageBlocks);
            setCustomPagesById(snapshot.customPagesById);
            setSubItemsByItemId(snapshot.subItemsByItemId);
            setRevision(data.configuration?.revision ?? 0);
            hasLoadedConfiguration = true;
          }
        } catch {
          if (active && sequence === requestSequence && !hasLoadedConfiguration) {
            setBaseGroups(NAV_GROUPS);
            setPageBlocks({});
            setCustomPagesById({});
            setSubItemsByItemId({});
            setRevision(0);
          }
        }
      } else if (!hasLoadedConfiguration) {
        setBaseGroups(NAV_GROUPS);
        setPageBlocks({});
        setCustomPagesById({});
        setSubItemsByItemId({});
        setRevision(0);
      }

      if (themeResult.status !== 'fulfilled' || (!themeResult.value.ok && themeResult.value.status !== 204)) return;
      if (themeResult.value.status === 204) {
        themeLink?.remove();
        themeLink = null;
        if (themeObjectUrl) URL.revokeObjectURL(themeObjectUrl);
        themeObjectUrl = null;
        return;
      }

      const css = await themeResult.value.text();
      if (!active || sequence !== requestSequence) return;
      if (!css.trim()) {
        themeLink?.remove();
        themeLink = null;
        if (themeObjectUrl) URL.revokeObjectURL(themeObjectUrl);
        themeObjectUrl = null;
        return;
      }

      const nextUrl = URL.createObjectURL(new Blob([css], { type: 'text/css' }));
      const nextLink = document.createElement('link');
      nextLink.rel = 'stylesheet';
      nextLink.href = nextUrl;
      nextLink.dataset.onecoreDesignerTheme = 'true';
      document.head.appendChild(nextLink);

      themeLink?.remove();
      if (themeObjectUrl) URL.revokeObjectURL(themeObjectUrl);
      themeLink = nextLink;
      themeObjectUrl = nextUrl;
    };

    void loadNavigation();
    window.addEventListener('focus', loadNavigation);
    window.addEventListener('onecore:navigation-updated', loadNavigation);
    return () => {
      active = false;
      window.removeEventListener('focus', loadNavigation);
      window.removeEventListener('onecore:navigation-updated', loadNavigation);
      themeLink?.remove();
      if (themeObjectUrl) URL.revokeObjectURL(themeObjectUrl);
    };
  }, [reloadTick]);

  const groups = useMemo(
    () => filterDisabledModuleNavigationGroups(baseGroups, moduleStatus.disabledNavIds),
    [baseGroups, moduleStatus.disabledNavIds],
  );

  const layoutValue = useMemo<DesignerNavigationLayoutContextValue>(
    () => ({
      groups,
      pageBlocks,
      customPagesById,
      subItemsByItemId,
      revision,
      reloadNavigation,
    }),
    [groups, pageBlocks, customPagesById, subItemsByItemId, revision, reloadNavigation],
  );

  return (
    <NavigationGroupsContext.Provider value={groups}>
      <NavigationLayoutContext.Provider value={layoutValue}>
        {children}
      </NavigationLayoutContext.Provider>
    </NavigationGroupsContext.Provider>
  );
}

export function useDesignerNavigationGroups(): readonly NavigationGroup[] {
  return useContext(NavigationGroupsContext);
}

export function useDesignerNavigationLayout(): DesignerNavigationLayoutContextValue {
  return useContext(NavigationLayoutContext);
}
