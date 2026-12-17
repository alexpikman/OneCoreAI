import {
  getBuiltinGroupZoneId,
  NAV_GROUPS,
  NAVIGATION_ZONE_IDS,
  type NavigationZoneId,
} from './appNavigation';
import {
  BUILTIN_NAVIGATION_ICON_IDS,
  BUILTIN_NAVIGATION_REGISTRY,
  type BuiltinNavigationBinding,
} from './componentRegistry';
import type { AppTab } from './navigationTypes';
import {
  validatePageBlockPlacementList,
  validatePageBlocksMap,
  type PageBlockPlacement,
} from './pageBlocks';

export const NAVIGATION_LAYOUT_SCHEMA_VERSION = 1 as const;

export interface NavigationLayoutSubsection {
  id: string;
  label: string;
  icon?: string;
  visible?: boolean;
  order?: number;
}

export interface CustomModularPageConfig {
  description?: string;
  blocks: PageBlockPlacement[];
}

export interface NavigationLayoutSubItem {
  id: string;
  label?: string;
  visible: boolean;
}

export interface NavigationLayoutItem {
  id: string;
  label: string;
  icon: string;
  visible: boolean;
  kind?: 'builtin' | 'custom' | 'module';
  subsectionId?: string;
  subItems?: NavigationLayoutSubItem[];
  customPage?: CustomModularPageConfig;
}

export interface NavigationLayoutGroup {
  id: string;
  label: string;
  icon: string;
  zoneId?: NavigationZoneId;
  kind?: 'builtin' | 'custom' | 'module';
  visible?: boolean;
  description?: string;
  subsections?: NavigationLayoutSubsection[];
  items: NavigationLayoutItem[];
}

export interface NavigationLayoutConfig {
  schemaVersion: typeof NAVIGATION_LAYOUT_SCHEMA_VERSION;
  groups: NavigationLayoutGroup[];
  pageBlocks?: Record<string, PageBlockPlacement[]>;
}

export interface NavigationLayoutDiagnostic {
  code:
    | 'invalid-layout'
    | 'unsupported-version'
    | 'invalid-groups'
    | 'invalid-group'
    | 'duplicate-group'
    | 'system-locked-group'
    | 'system-locked-slot'
    | 'invalid-subsection'
    | 'duplicate-subsection'
    | 'missing-subsection'
    | 'invalid-item'
    | 'unknown-item'
    | 'duplicate-item'
    | 'missing-item'
    | 'invalid-subitem'
    | 'invalid-page-blocks';
  message: string;
  itemIds: string[];
}

export interface NavigationLayoutValidation {
  valid: boolean;
  diagnostics: NavigationLayoutDiagnostic[];
}

const NAVIGATION_BINDINGS = new Map(
  BUILTIN_NAVIGATION_REGISTRY.map((binding) => [binding.id, binding]),
);
const CANONICAL_SUBITEMS_BY_ITEM_ID = new Map(
  NAV_GROUPS.flatMap((group) =>
    group.items.map((item) => [item.id, item.subItems ?? []] as const),
  ),
);
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SAFE_ICON = /^[a-z0-9-]{1,48}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => !FORBIDDEN_KEYS.has(key) && allowed.includes(key));
}

export function createDefaultNavigationLayout(): NavigationLayoutConfig {
  return {
    schemaVersion: NAVIGATION_LAYOUT_SCHEMA_VERSION,
    groups: NAV_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      icon: group.icon,
      ...(group.zoneId ? { zoneId: group.zoneId } : {}),
      items: group.items.map((item) => ({
        id: item.id,
        label: item.label,
        icon: item.icon,
        visible: true,
      })),
    })),
  };
}

export function validateNavigationLayout(value: unknown): NavigationLayoutValidation {
  const diagnostics: NavigationLayoutDiagnostic[] = [];
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'groups', 'pageBlocks'])) {
    return {
      valid: false,
      diagnostics: [{
        code: 'invalid-layout',
        message: 'Макет навигации должен содержать только schemaVersion, groups и (опционально) pageBlocks',
        itemIds: [],
      }],
    };
  }

  if (value.schemaVersion !== NAVIGATION_LAYOUT_SCHEMA_VERSION) {
    diagnostics.push({
      code: 'unsupported-version',
      message: `Версия макета навигации "${String(value.schemaVersion)}" не поддерживается`,
      itemIds: [],
    });
  }

  if (!Array.isArray(value.groups) || value.groups.length < 1 || value.groups.length > 30) {
    diagnostics.push({
      code: 'invalid-groups',
      message: 'Макет должен содержать от 1 до 30 разделов навигации',
      itemIds: [],
    });
    return { valid: false, diagnostics };
  }

  if (value.pageBlocks !== undefined) {
    const blocksCheck = validatePageBlocksMap(value.pageBlocks);
    if (!blocksCheck.valid) {
      for (const err of blocksCheck.diagnostics) {
        diagnostics.push({
          code: 'invalid-page-blocks',
          message: err.message,
          itemIds: err.instanceId ? [err.pageId, err.instanceId] : [err.pageId],
        });
      }
    }
  }

  const groupIds = new Set<string>();
  const itemIds = new Set<string>();

  for (const rawGroup of value.groups) {
    if (
      !isRecord(rawGroup) ||
      !hasOnlyKeys(rawGroup, ['id', 'label', 'icon', 'zoneId', 'kind', 'visible', 'description', 'subsections', 'items']) ||
      typeof rawGroup.id !== 'string' ||
      !SAFE_ID.test(rawGroup.id) ||
      FORBIDDEN_KEYS.has(rawGroup.id) ||
      typeof rawGroup.label !== 'string' ||
      !rawGroup.label.trim() ||
      rawGroup.label.length > 80 ||
      typeof rawGroup.icon !== 'string' ||
      !SAFE_ICON.test(rawGroup.icon) ||
      !BUILTIN_NAVIGATION_ICON_IDS.includes(rawGroup.icon) ||
      (rawGroup.zoneId !== undefined && (typeof rawGroup.zoneId !== 'string' || !NAVIGATION_ZONE_IDS.has(rawGroup.zoneId as NavigationZoneId))) ||
      (rawGroup.kind !== undefined && rawGroup.kind !== 'builtin' && rawGroup.kind !== 'custom' && rawGroup.kind !== 'module') ||
      (rawGroup.visible !== undefined && typeof rawGroup.visible !== 'boolean') ||
      (rawGroup.description !== undefined && (typeof rawGroup.description !== 'string' || rawGroup.description.length > 240)) ||
      !Array.isArray(rawGroup.items)
    ) {
      diagnostics.push({
        code: 'invalid-group',
        message: 'Раздел должен иметь безопасный id, название, иконку, допустимую зону и список пунктов',
        itemIds: [],
      });
      continue;
    }

    if (groupIds.has(rawGroup.id)) {
      diagnostics.push({
        code: 'duplicate-group',
        message: `Раздел "${rawGroup.id}" встречается несколько раз`,
        itemIds: [],
      });
    }
    groupIds.add(rawGroup.id);

    const subsectionIds = new Set<string>();
    if (rawGroup.subsections !== undefined) {
      if (!Array.isArray(rawGroup.subsections) || rawGroup.subsections.length > 24) {
        diagnostics.push({
          code: 'invalid-subsection',
          message: `Список подразделов раздела "${rawGroup.id}" некорректен`,
          itemIds: [rawGroup.id],
        });
      } else {
        for (const rawSub of rawGroup.subsections) {
          if (
            !isRecord(rawSub) ||
            !hasOnlyKeys(rawSub, ['id', 'label', 'icon', 'visible', 'order']) ||
            typeof rawSub.id !== 'string' ||
            !SAFE_ID.test(rawSub.id) ||
            FORBIDDEN_KEYS.has(rawSub.id) ||
            typeof rawSub.label !== 'string' ||
            !rawSub.label.trim() ||
            rawSub.label.length > 80 ||
            (rawSub.icon !== undefined && (typeof rawSub.icon !== 'string' || !SAFE_ICON.test(rawSub.icon) || !BUILTIN_NAVIGATION_ICON_IDS.includes(rawSub.icon))) ||
            (rawSub.visible !== undefined && typeof rawSub.visible !== 'boolean') ||
            (rawSub.order !== undefined && (!Number.isInteger(rawSub.order) || (rawSub.order as number) < 0))
          ) {
            diagnostics.push({
              code: 'invalid-subsection',
              message: `Подраздел в разделе "${rawGroup.id}" содержит некорректные параметры`,
              itemIds: [rawGroup.id],
            });
            continue;
          }
          if (subsectionIds.has(rawSub.id)) {
            diagnostics.push({
              code: 'duplicate-subsection',
              message: `Подраздел "${rawSub.id}" в разделе "${rawGroup.id}" повторяется`,
              itemIds: [rawSub.id],
            });
          }
          subsectionIds.add(rawSub.id);
        }
      }
    }

    for (const rawItem of rawGroup.items) {
      if (
        !isRecord(rawItem) ||
        !hasOnlyKeys(rawItem, ['id', 'label', 'icon', 'visible', 'kind', 'subsectionId', 'subItems', 'customPage']) ||
        typeof rawItem.id !== 'string' ||
        !SAFE_ID.test(rawItem.id) ||
        FORBIDDEN_KEYS.has(rawItem.id) ||
        typeof rawItem.label !== 'string' ||
        !rawItem.label.trim() ||
        rawItem.label.length > 80 ||
        typeof rawItem.icon !== 'string' ||
        !SAFE_ICON.test(rawItem.icon) ||
        !BUILTIN_NAVIGATION_ICON_IDS.includes(rawItem.icon) ||
        typeof rawItem.visible !== 'boolean' ||
        (rawItem.kind !== undefined && rawItem.kind !== 'builtin' && rawItem.kind !== 'custom' && rawItem.kind !== 'module') ||
        (rawItem.subsectionId !== undefined && (typeof rawItem.subsectionId !== 'string' || !SAFE_ID.test(rawItem.subsectionId)))
      ) {
        diagnostics.push({
          code: 'invalid-item',
          message: `Раздел "${rawGroup.id}" содержит некорректный пункт навигации`,
          itemIds: [],
        });
        continue;
      }

      if (rawItem.subsectionId !== undefined && !subsectionIds.has(rawItem.subsectionId)) {
        diagnostics.push({
          code: 'missing-subsection',
          message: `Пункт "${rawItem.id}" ссылается на несуществующий подраздел "${rawItem.subsectionId}"`,
          itemIds: [rawItem.id, rawItem.subsectionId],
        });
      }

      const isCustomPage = rawItem.kind === 'custom';
      if (isCustomPage) {
        if (NAVIGATION_BINDINGS.has(rawItem.id)) {
          diagnostics.push({
            code: 'duplicate-item',
            message: `Пользовательская страница "${rawItem.id}" не может перезаписывать встроенный идентификатор`,
            itemIds: [rawItem.id],
          });
        }
        if (rawItem.customPage !== undefined) {
          if (
            !isRecord(rawItem.customPage) ||
            !hasOnlyKeys(rawItem.customPage, ['description', 'blocks']) ||
            (rawItem.customPage.description !== undefined &&
              (typeof rawItem.customPage.description !== 'string' || rawItem.customPage.description.length > 300)) ||
            !Array.isArray(rawItem.customPage.blocks)
          ) {
            diagnostics.push({
              code: 'invalid-item',
              message: `Пользовательская страница "${rawItem.id}" содержит некорректную структуру блоков`,
              itemIds: [rawItem.id],
            });
          } else {
            const blockErrors = validatePageBlockPlacementList(`custom.${rawItem.id}`, rawItem.customPage.blocks);
            for (const err of blockErrors) {
              diagnostics.push({
                code: 'invalid-page-blocks',
                message: err.message,
                itemIds: [rawItem.id, ...(err.instanceId ? [err.instanceId] : [])],
              });
            }
          }
        }
      } else {
        if (!NAVIGATION_BINDINGS.has(rawItem.id)) {
          diagnostics.push({
            code: 'unknown-item',
            message: `Пункт навигации "${rawItem.id}" отсутствует во встроенном реестре`,
            itemIds: [rawItem.id],
          });
        }
      }

      if (rawItem.subItems !== undefined) {
        const canonicalSubItems = CANONICAL_SUBITEMS_BY_ITEM_ID.get(rawItem.id) ?? [];
        const allowedSubIds = new Set(canonicalSubItems.map((sub) => sub.id));
        if (isCustomPage || !Array.isArray(rawItem.subItems) || rawItem.subItems.length > 32) {
          diagnostics.push({
            code: 'invalid-subitem',
            message: `Список внутренних вкладок пункта "${rawItem.id}" некорректен`,
            itemIds: [rawItem.id],
          });
        } else {
          const seenSubIds = new Set<string>();
          for (const rawSub of rawItem.subItems) {
            if (
              !isRecord(rawSub) ||
              !hasOnlyKeys(rawSub, ['id', 'label', 'visible']) ||
              typeof rawSub.id !== 'string' ||
              !SAFE_ID.test(rawSub.id) ||
              FORBIDDEN_KEYS.has(rawSub.id) ||
              typeof rawSub.visible !== 'boolean' ||
              (rawSub.label !== undefined &&
                (typeof rawSub.label !== 'string' || !rawSub.label.trim() || rawSub.label.length > 80))
            ) {
              diagnostics.push({
                code: 'invalid-subitem',
                message: `Внутренняя вкладка пункта "${rawItem.id}" содержит некорректные параметры`,
                itemIds: [rawItem.id],
              });
              continue;
            }
            if (!allowedSubIds.has(rawSub.id)) {
              diagnostics.push({
                code: 'invalid-subitem',
                message: `Внутренняя вкладка "${rawSub.id}" не зарегистрирована для пункта "${rawItem.id}"`,
                itemIds: [rawItem.id, rawSub.id],
              });
              continue;
            }
            if (seenSubIds.has(rawSub.id)) {
              diagnostics.push({
                code: 'invalid-subitem',
                message: `Внутренняя вкладка "${rawSub.id}" в пункте "${rawItem.id}" дублируется`,
                itemIds: [rawItem.id, rawSub.id],
              });
              continue;
            }
            seenSubIds.add(rawSub.id);
          }
        }
      }

      if (itemIds.has(rawItem.id)) {
        diagnostics.push({
          code: 'duplicate-item',
          message: `Пункт навигации "${rawItem.id}" размещён более одного раза`,
          itemIds: [rawItem.id],
        });
      }
      itemIds.add(rawItem.id);
    }
  }

  for (const binding of BUILTIN_NAVIGATION_REGISTRY) {
    if (!itemIds.has(binding.id)) {
      diagnostics.push({
        code: 'missing-item',
        message: `Пункт "${binding.label}" должен оставаться в макете; его можно скрыть через visible=false`,
        itemIds: [binding.id],
      });
    }
  }

  for (const builtinGroup of NAV_GROUPS) {
    if (!groupIds.has(builtinGroup.id)) {
      diagnostics.push({
        code: 'system-locked-group',
        message: `Встроенный раздел «${builtinGroup.label}» (${builtinGroup.id}) имеет статус SYSTEM и не может быть удалён`,
        itemIds: [builtinGroup.id],
      });
    }
  }

  const chatGroupIndex = value.groups.findIndex(
    (rawGroup) => isRecord(rawGroup) && rawGroup.id === 'chat-group',
  );
  if (chatGroupIndex >= 0) {
    const rawChatGroup = value.groups[chatGroupIndex] as Record<string, unknown>;
    if (chatGroupIndex !== 0) {
      diagnostics.push({
        code: 'system-locked-slot',
        message: 'Раздел «Чат» (chat-group) имеет статус SYSTEM и закреплён в первой позиции меню',
        itemIds: ['chat-group'],
      });
    }
    if (rawChatGroup.visible === false) {
      diagnostics.push({
        code: 'system-locked-slot',
        message: 'Раздел «Чат» (chat-group) имеет статус SYSTEM и не может быть скрыт',
        itemIds: ['chat-group'],
      });
    }
    if (Array.isArray(rawChatGroup.subsections) && rawChatGroup.subsections.length > 0) {
      diagnostics.push({
        code: 'system-locked-slot',
        message: 'Раздел «Чат» (chat-group) имеет статус SYSTEM и не допускает подразделы',
        itemIds: ['chat-group'],
      });
    }
    const chatItems = Array.isArray(rawChatGroup.items) ? rawChatGroup.items : [];
    const onlyChatItem =
      chatItems.length === 1 &&
      isRecord(chatItems[0]) &&
      chatItems[0].id === 'chat' &&
      chatItems[0].visible === true;
    if (!onlyChatItem) {
      diagnostics.push({
        code: 'system-locked-slot',
        message: 'Раздел «Чат» (chat-group) имеет статус SYSTEM и должен содержать ровно один видимый пункт «chat»',
        itemIds: ['chat-group', 'chat'],
      });
    }
  }

  return { valid: diagnostics.length === 0, diagnostics };
}

const LEGACY_REMOVED_ITEMS = new Set([
  'permissions',
  'error-log',
  'agent-history',
  'instructions',
  'directories',
  'skills',
]);
const LEGACY_GROUP_IDS = new Set(['tools', 'gguf-center']);
const LEGACY_ITEM_DEFAULT_LABELS: Record<string, readonly { from: string; to: string }[]> = {
  voice: [{ from: 'Голос и модели', to: 'Голос' }],
  'llama-gguf': [{ from: 'Модели', to: 'Модели GGUF' }],
  'llama-models': [{ from: 'LLAMASERVER', to: 'Установленные модели' }],
  'intelligence-library': [{ from: 'Intelligence Library', to: 'Вся документация' }],
};
const LEGACY_GROUP_DEFAULT_LABELS: Record<string, readonly { from: string; to: string }[]> = {
  tools: [{ from: 'Инструменты', to: 'Интеграции' }],
  'gguf-center': [{ from: 'Центр GGUF', to: 'Модели' }],
  'ai-agents': [{ from: 'Агенты OneCore', to: 'Агенты' }],
  knowledge: [
    { from: 'Библиотека знаний', to: 'Система' },
    { from: 'Знания', to: 'Система' },
    { from: 'Система OCAI', to: 'Система' },
  ],
};

function resolveLabelUpgrade(
  upgrades: readonly { from: string; to: string }[] | undefined,
  currentLabel: string,
): string {
  if (!upgrades) return currentLabel;
  const matched = upgrades.find((entry) => entry.from === currentLabel);
  return matched ? matched.to : currentLabel;
}

export function migrateNavigationLayout(value: unknown): unknown {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'groups', 'pageBlocks'])) return value;
  if (value.schemaVersion !== NAVIGATION_LAYOUT_SCHEMA_VERSION) return value;
  if (!Array.isArray(value.groups) || value.groups.length < 1 || value.groups.length > 30) return value;

  const groupIds = new Set<string>();
  const itemIds = new Set<string>();
  let hasOutdatedDefaultLabel = false;
  let hasAnyValidZoneId = false;
  let hasMissingZoneIds = false;

  for (const rawGroup of value.groups) {
    if (
      !isRecord(rawGroup) ||
      !hasOnlyKeys(rawGroup, ['id', 'label', 'icon', 'zoneId', 'kind', 'visible', 'description', 'subsections', 'items']) ||
      typeof rawGroup.id !== 'string' ||
      !SAFE_ID.test(rawGroup.id) ||
      typeof rawGroup.label !== 'string' ||
      !rawGroup.label.trim() ||
      rawGroup.label.length > 80 ||
      typeof rawGroup.icon !== 'string' ||
      !SAFE_ICON.test(rawGroup.icon) ||
      (!BUILTIN_NAVIGATION_ICON_IDS.includes(rawGroup.icon) && !LEGACY_GROUP_IDS.has(rawGroup.id)) ||
      (rawGroup.zoneId !== undefined && (typeof rawGroup.zoneId !== 'string' || !NAVIGATION_ZONE_IDS.has(rawGroup.zoneId as NavigationZoneId))) ||
      !Array.isArray(rawGroup.items)
    ) {
      return value;
    }
    if (groupIds.has(rawGroup.id)) return value;
    groupIds.add(rawGroup.id);

    if (typeof rawGroup.zoneId === 'string' && NAVIGATION_ZONE_IDS.has(rawGroup.zoneId as NavigationZoneId)) {
      hasAnyValidZoneId = true;
    } else if (rawGroup.id !== 'chat-group') {
      hasMissingZoneIds = true;
    }

    if (resolveLabelUpgrade(LEGACY_GROUP_DEFAULT_LABELS[rawGroup.id], rawGroup.label) !== rawGroup.label) {
      hasOutdatedDefaultLabel = true;
    }

    for (const rawItem of rawGroup.items) {
      if (
        !isRecord(rawItem) ||
        !hasOnlyKeys(rawItem, ['id', 'label', 'icon', 'visible', 'kind', 'subsectionId', 'subItems', 'customPage']) ||
        typeof rawItem.id !== 'string' ||
        typeof rawItem.label !== 'string' ||
        !rawItem.label.trim() ||
        rawItem.label.length > 80 ||
        typeof rawItem.icon !== 'string' ||
        !SAFE_ICON.test(rawItem.icon) ||
        (!BUILTIN_NAVIGATION_ICON_IDS.includes(rawItem.icon) && !LEGACY_REMOVED_ITEMS.has(rawItem.id)) ||
        typeof rawItem.visible !== 'boolean'
      ) {
        return value;
      }
      if (rawItem.kind !== 'custom' && !NAVIGATION_BINDINGS.has(rawItem.id) && !LEGACY_REMOVED_ITEMS.has(rawItem.id)) {
        return value;
      }
      if (itemIds.has(rawItem.id)) return value;
      itemIds.add(rawItem.id);

      if (resolveLabelUpgrade(LEGACY_ITEM_DEFAULT_LABELS[rawItem.id], rawItem.label) !== rawItem.label) {
        hasOutdatedDefaultLabel = true;
      }
    }
  }

  const hasLegacySignature =
    [...groupIds].some((id) => LEGACY_GROUP_IDS.has(id)) ||
    [...itemIds].some((id) => LEGACY_REMOVED_ITEMS.has(id)) ||
    BUILTIN_NAVIGATION_REGISTRY.some((binding) => !itemIds.has(binding.id)) ||
    !groupIds.has('modules-group') ||
    hasMissingZoneIds ||
    hasOutdatedDefaultLabel;

  if (!hasLegacySignature) return value;

  const inputLayout = value as unknown as NavigationLayoutConfig;
  const inputGroups = inputLayout.groups;
  const legacyVoiceItem = inputGroups.flatMap((g) => g.items).find((i) => i.id === 'voice');
  const voiceVisible = legacyVoiceItem?.visible ?? true;

  const hasCanonicalIntegrationsGroup = inputGroups.some((group) => group.id === 'integrations');
  const hasCanonicalModelsGroup = inputGroups.some((group) => group.id === 'models-group');
  const extractedToolItems: NavigationLayoutItem[] = [];
  const extractedModelItems: NavigationLayoutItem[] = [];
  let extractedMemoryItem: NavigationLayoutItem | null = null;
  let extractedProjectHistoryItem: NavigationLayoutItem | null = null;

  const groups: NavigationLayoutGroup[] = [];
  for (const rawGroup of inputGroups) {
    const nextGroupId = rawGroup.id === 'gguf-center' && !hasCanonicalModelsGroup
      ? 'models-group'
      : rawGroup.id === 'tools' && !hasCanonicalIntegrationsGroup
        ? 'integrations'
        : rawGroup.id;
    const nextGroupLabel = resolveLabelUpgrade(LEGACY_GROUP_DEFAULT_LABELS[rawGroup.id], rawGroup.label);
    const defaultZoneId = nextGroupId === 'chat-group' ? undefined : (getBuiltinGroupZoneId(nextGroupId) ?? 'workspace');
    const nextZoneId = nextGroupId === 'chat-group' ? undefined : (rawGroup.zoneId ?? defaultZoneId);

    const keptItems: NavigationLayoutItem[] = [];
    for (const rawItem of rawGroup.items) {
      if (LEGACY_REMOVED_ITEMS.has(rawItem.id)) continue;
      const normalizedItem: NavigationLayoutItem = {
        ...rawItem,
        label: resolveLabelUpgrade(LEGACY_ITEM_DEFAULT_LABELS[rawItem.id], rawItem.label),
      };
      if (rawGroup.id === 'tools' && ['terminal', 'browser', 'notes'].includes(rawItem.id)) {
        extractedToolItems.push(normalizedItem);
        continue;
      }
      if (rawGroup.id === 'logs' && rawItem.id === 'memory') {
        extractedMemoryItem = normalizedItem;
        continue;
      }
      if (!hasAnyValidZoneId && rawGroup.id === 'context' && rawItem.id === 'project-history') {
        extractedProjectHistoryItem = normalizedItem;
        continue;
      }
      if (rawGroup.id === 'ai-agents' && rawItem.id === 'one-core-construct') {
        continue;
      }
      keptItems.push(normalizedItem);
    }

    if (rawGroup.id === 'tools' && hasCanonicalIntegrationsGroup) {
      extractedToolItems.push(...keptItems);
      continue;
    }
    if (rawGroup.id === 'gguf-center' && hasCanonicalModelsGroup) {
      extractedModelItems.push(...keptItems);
      continue;
    }

    const nextGroupIcon = rawGroup.id === 'tools' && rawGroup.icon === 'wrench'
      ? 'puzzle'
      : rawGroup.icon;
    const existingGroup = groups.find((group) => group.id === nextGroupId);
    if (existingGroup) {
      existingGroup.items.push(...keptItems);
      if (!existingGroup.zoneId && nextZoneId) {
        existingGroup.zoneId = nextZoneId;
      }
    } else {
      groups.push({
        id: nextGroupId,
        label: nextGroupLabel,
        icon: nextGroupIcon,
        ...(nextZoneId ? { zoneId: nextZoneId } : {}),
        ...(rawGroup.kind ? { kind: rawGroup.kind } : {}),
        ...(rawGroup.visible !== undefined ? { visible: rawGroup.visible } : {}),
        ...(rawGroup.description ? { description: rawGroup.description } : {}),
        ...(rawGroup.subsections ? { subsections: rawGroup.subsections } : {}),
        items: keptItems,
      });
    }
  }

  const ensureGroup = (groupId: string): NavigationLayoutGroup => {
    const existing = groups.find((g) => g.id === groupId);
    if (existing) return existing;
    const def = NAV_GROUPS.find((g) => g.id === groupId)!;
    const created: NavigationLayoutGroup = {
      id: def.id,
      label: def.label,
      icon: def.icon,
      ...(def.zoneId ? { zoneId: def.zoneId } : {}),
      items: [],
    };
    groups.push(created);
    return created;
  };

  if (extractedToolItems.length > 0) {
    const integrations = ensureGroup('integrations');
    integrations.items = [...extractedToolItems, ...integrations.items];
  }

  if (extractedModelItems.length > 0) {
    const models = ensureGroup('models-group');
    models.items = [...extractedModelItems, ...models.items];
  }

  const legacyToolsGroup = inputGroups.find((group) => group.id === 'tools');
  const canonicalIntegrationsGroup = inputGroups.find((group) => group.id === 'integrations');
  const migratedIntegrationsGroup = groups.find((group) => group.id === 'integrations');
  if (legacyToolsGroup && canonicalIntegrationsGroup && migratedIntegrationsGroup) {
    if (canonicalIntegrationsGroup.label === 'Интеграции' && legacyToolsGroup.label !== 'Инструменты') {
      migratedIntegrationsGroup.label = legacyToolsGroup.label;
    }
    if (canonicalIntegrationsGroup.icon === 'puzzle' && legacyToolsGroup.icon !== 'wrench') {
      migratedIntegrationsGroup.icon = legacyToolsGroup.icon;
    }
  }

  const legacyModelsGroup = inputGroups.find((group) => group.id === 'gguf-center');
  const canonicalModelsGroup = inputGroups.find((group) => group.id === 'models-group');
  const migratedModelsGroup = groups.find((group) => group.id === 'models-group');
  if (legacyModelsGroup && canonicalModelsGroup && migratedModelsGroup) {
    if (canonicalModelsGroup.label === 'Модели' && legacyModelsGroup.label !== 'Центр GGUF') {
      migratedModelsGroup.label = legacyModelsGroup.label;
    }
    if (canonicalModelsGroup.icon === 'cpu' && legacyModelsGroup.icon !== 'cpu') {
      migratedModelsGroup.icon = legacyModelsGroup.icon;
    }
  }

  if (extractedMemoryItem) {
    const context = ensureGroup('context');
    if (!context.items.some((item) => item.id === 'memory')) {
      context.items.push(extractedMemoryItem);
    }
  }

  if (extractedProjectHistoryItem) {
    const logs = ensureGroup('logs');
    if (!logs.items.some((item) => item.id === 'project-history')) {
      const tasksHistoryIndex = logs.items.findIndex((item) => item.id === 'tasks-history');
      if (tasksHistoryIndex >= 0) {
        logs.items.splice(tasksHistoryIndex + 1, 0, extractedProjectHistoryItem);
      } else {
        logs.items.push(extractedProjectHistoryItem);
      }
    }
  }

  const presentIds = new Set(groups.flatMap((g) => g.items.map((i) => i.id)));
  for (const binding of BUILTIN_NAVIGATION_REGISTRY) {
    if (presentIds.has(binding.id)) continue;
    const targetGroup = ensureGroup(binding.groupId);
    const inheritedVisible =
      binding.id === 'voice-providers' || binding.id === 'voice-models'
        ? voiceVisible
        : true;
    targetGroup.items.push({
      id: binding.id,
      label: binding.label,
      icon: binding.icon,
      visible: inheritedVisible,
    });
    presentIds.add(binding.id);
  }

  const legacyDefaultOrder = [
    'chat-group', 'context', 'tools', 'providers-group', 'gguf-center', 'models-group',
    'ai-agents', 'settings', 'integrations', 'knowledge', 'modules-group', 'logs',
  ];
  const previous10GroupDefaultOrder = [
    'chat-group', 'context', 'providers-group', 'models-group', 'ai-agents',
    'settings', 'integrations', 'modules-group', 'logs', 'knowledge',
  ];
  const isAscendingInOrder = (ids: readonly string[], order: readonly string[]) =>
    ids.every((id) => order.includes(id)) &&
    ids.every((id, index) => index === 0 || order.indexOf(id) > order.indexOf(ids[index - 1]));

  const legacyGroupOrder = inputGroups.map((group) => group.id);
  const preservesStandardOrder =
    isAscendingInOrder(legacyGroupOrder, legacyDefaultOrder) ||
    (!hasAnyValidZoneId && isAscendingInOrder(legacyGroupOrder, previous10GroupDefaultOrder));

  if (preservesStandardOrder) {
    const currentOrder = new Map<string, number>(NAV_GROUPS.map((group, index) => [group.id, index] as const));
    groups.sort((left, right) => (currentOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (currentOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER));
  }

  return {
    schemaVersion: NAVIGATION_LAYOUT_SCHEMA_VERSION,
    groups,
    ...(inputLayout.pageBlocks ? { pageBlocks: inputLayout.pageBlocks } : {}),
  };
}

export interface ResolvedNavigationLayoutGroup {
  id: string;
  label: string;
  icon: string;
  zoneId?: NavigationZoneId;
  kind?: 'builtin' | 'custom' | 'module';
  visible?: boolean;
  description?: string;
  subsections?: NavigationLayoutSubsection[];
  items: Array<NavigationLayoutItem & { binding: BuiltinNavigationBinding }>;
}

function buildCustomItemBinding(
  group: NavigationLayoutGroup,
  item: NavigationLayoutItem,
): BuiltinNavigationBinding {
  return {
    id: item.id,
    groupId: group.id,
    groupLabel: group.label,
    label: item.label,
    icon: item.icon,
    componentId: `custom.${item.id}`,
    target: {
      tab: 'custom-page' as AppTab,
    },
    supportsGroupMove: true as const,
    supportsItemReorder: true as const,
  };
}

export function resolveNavigationLayout(value: unknown): ResolvedNavigationLayoutGroup[] {
  const validation = validateNavigationLayout(value);
  if (!validation.valid) {
    throw new Error(validation.diagnostics.map((item) => item.message).join('; '));
  }

  const layout = value as NavigationLayoutConfig;
  return layout.groups
    .filter((group) => group.visible !== false)
    .map((group) => ({
      id: group.id,
      label: group.label,
      icon: group.icon,
      ...(group.zoneId ? { zoneId: group.zoneId } : {}),
      ...(group.kind ? { kind: group.kind } : {}),
      ...(group.description ? { description: group.description } : {}),
      ...(group.subsections ? { subsections: group.subsections.filter((sub) => sub.visible !== false) } : {}),
      items: group.items
        .filter((item) => item.visible)
        .map((item) => ({
          ...item,
          binding:
            item.kind === 'custom'
              ? buildCustomItemBinding(group, item)
              : NAVIGATION_BINDINGS.get(item.id)!,
        })),
    }));
}

export function resolveModuleAwareNavigationLayout(
  value: unknown,
  disabledNavIds: ReadonlySet<string>,
): ResolvedNavigationLayoutGroup[] {
  const resolved = resolveNavigationLayout(value);
  if (disabledNavIds.size === 0) return resolved;
  return resolved
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !disabledNavIds.has(item.id)),
    }))
    .filter((group) => group.items.length > 0 || group.kind === 'custom');
}

export interface EffectiveSubItemEntry {
  id: string;
  label: string;
  visible: boolean;
}

export function resolveEffectiveSubItemEntries<T extends { id: string; label: string }>(
  canonicalSubItems: readonly T[],
  configuredSubItems?: readonly NavigationLayoutSubItem[],
): EffectiveSubItemEntry[] {
  if (canonicalSubItems.length === 0) return [];
  if (!configuredSubItems || configuredSubItems.length === 0) {
    return canonicalSubItems.map((sub) => ({ id: sub.id, label: sub.label, visible: true }));
  }

  const canonicalById = new Map(canonicalSubItems.map((sub) => [sub.id, sub] as const));
  const seenIds = new Set<string>();
  const entries: EffectiveSubItemEntry[] = [];

  for (const configured of configuredSubItems) {
    const canonical = canonicalById.get(configured.id);
    if (!canonical || seenIds.has(configured.id)) continue;
    seenIds.add(configured.id);
    entries.push({
      id: canonical.id,
      label: configured.label?.trim() ? configured.label.trim() : canonical.label,
      visible: configured.visible,
    });
  }

  for (const canonical of canonicalSubItems) {
    if (seenIds.has(canonical.id)) continue;
    entries.push({ id: canonical.id, label: canonical.label, visible: true });
  }

  return entries;
}

export function resolveNavigationSubItemsForItem<T extends { id: string; label: string }>(
  canonicalSubItems: readonly T[] | undefined,
  configuredSubItems?: readonly NavigationLayoutSubItem[],
): T[] | undefined {
  if (!canonicalSubItems) return undefined;
  if (canonicalSubItems.length === 0) return [];
  if (!configuredSubItems || configuredSubItems.length === 0) {
    return [...canonicalSubItems];
  }

  const canonicalById = new Map(canonicalSubItems.map((sub) => [sub.id, sub] as const));
  const seenIds = new Set<string>();
  const result: T[] = [];

  for (const configured of configuredSubItems) {
    const canonical = canonicalById.get(configured.id);
    if (!canonical || seenIds.has(configured.id)) continue;
    seenIds.add(configured.id);
    if (!configured.visible) continue;
    result.push(
      configured.label?.trim()
        ? { ...canonical, label: configured.label.trim() }
        : canonical,
    );
  }

  for (const canonical of canonicalSubItems) {
    if (seenIds.has(canonical.id)) continue;
    result.push(canonical);
  }

  return result;
}

export function getNavigationSubItemSectionKey(sub: {
  section?: string;
  providerCategory?: string;
  sshGithubSection?: string;
  ggufTab?: string;
  projectsSection?: string;
  generalAgentTab?: string;
  subAgentsTab?: string;
  occSubPage?: string;
  diagnosticsSection?: string;
  scriptSection?: string;
  systemSection?: string;
  gatewayPlatform?: string;
  intelligenceSection?: string;
  instructionsSection?: string;
  modulesSection?: string;
  errorRegistrySection?: string;
}): string | null {
  if (sub.projectsSection) return sub.projectsSection;
  if (sub.providerCategory) return sub.providerCategory;
  if (sub.ggufTab) return sub.ggufTab;
  if (sub.generalAgentTab) return sub.generalAgentTab;
  if (sub.subAgentsTab) return sub.subAgentsTab;
  if (sub.occSubPage) return sub.occSubPage;
  if (sub.diagnosticsSection) return sub.diagnosticsSection;
  if (sub.scriptSection) return sub.scriptSection;
  if (sub.systemSection) return sub.systemSection;
  if (sub.sshGithubSection) return sub.sshGithubSection;
  if (sub.gatewayPlatform) return sub.gatewayPlatform;
  if (sub.intelligenceSection) return sub.intelligenceSection;
  if (sub.instructionsSection) return sub.instructionsSection;
  if (sub.modulesSection) return sub.modulesSection;
  if (sub.errorRegistrySection) return sub.errorRegistrySection;
  if (sub.section) return sub.section;
  return null;
}

export function inferNavItemIdForPageTabs(tabs: readonly { id: string }[]): string | undefined {
  if (tabs.length === 0) return undefined;
  const tabIds = new Set(tabs.map((tab) => tab.id));
  let bestMatchId: string | undefined;
  let bestMatchSize = 0;

  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (!item.subItems?.length) continue;
      const keys = item.subItems
        .map((sub) => getNavigationSubItemSectionKey(sub))
        .filter((key): key is string => Boolean(key));
      if (keys.length === 0) continue;
      if (keys.every((key) => tabIds.has(key)) && keys.length > bestMatchSize) {
        bestMatchId = item.id;
        bestMatchSize = keys.length;
      }
    }
  }

  return bestMatchId;
}

export function applySubItemLayoutToPageTabs<T extends { id: string }>(
  tabs: readonly T[],
  navItemId: string | undefined,
  subItemsByItemId: Record<string, NavigationLayoutSubItem[] | undefined>,
): T[] {
  if (tabs.length === 0) return [];
  const resolvedItemId = navItemId ?? inferNavItemIdForPageTabs(tabs);
  const targetItem = resolvedItemId
    ? NAV_GROUPS.flatMap((group) => group.items).find((item) => item.id === resolvedItemId)
    : undefined;
  if (!targetItem?.subItems?.length) return [...tabs];

  const configuredSubItems = subItemsByItemId[targetItem.id];
  if (!configuredSubItems || configuredSubItems.length === 0) return [...tabs];

  const tabBySectionKey = new Map(tabs.map((tab) => [tab.id, tab] as const));
  const subIdToTab = new Map<string, T>();
  for (const canonicalSub of targetItem.subItems) {
    const key = getNavigationSubItemSectionKey(canonicalSub);
    if (!key) continue;
    const matchedTab = tabBySectionKey.get(key);
    if (matchedTab) subIdToTab.set(canonicalSub.id, matchedTab);
  }

  const effectiveEntries = resolveEffectiveSubItemEntries(targetItem.subItems, configuredSubItems);
  const mappedTabIds = new Set(Array.from(subIdToTab.values(), (tab) => tab.id));

  const orderedMappedTabs: T[] = [];
  for (const entry of effectiveEntries) {
    const tab = subIdToTab.get(entry.id);
    if (!tab) continue;
    if (!entry.visible) continue;
    orderedMappedTabs.push(tab);
  }

  const unmappedPrefixTabs: T[] = [];
  const unmappedSuffixTabs: T[] = [];
  let seenMapped = false;
  for (const tab of tabs) {
    if (mappedTabIds.has(tab.id)) {
      seenMapped = true;
    } else if (!seenMapped) {
      unmappedPrefixTabs.push(tab);
    } else {
      unmappedSuffixTabs.push(tab);
    }
  }

  return [...unmappedPrefixTabs, ...orderedMappedTabs, ...unmappedSuffixTabs];
}

