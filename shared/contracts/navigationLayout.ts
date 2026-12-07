import { NAV_GROUPS } from './appNavigation';
import {
  BUILTIN_NAVIGATION_ICON_IDS,
  BUILTIN_NAVIGATION_REGISTRY,
  type BuiltinNavigationBinding,
} from './componentRegistry';

export const NAVIGATION_LAYOUT_SCHEMA_VERSION = 1 as const;

export interface NavigationLayoutItem {
  id: string;
  label: string;
  icon: string;
  visible: boolean;
}

export interface NavigationLayoutGroup {
  id: string;
  label: string;
  icon: string;
  items: NavigationLayoutItem[];
}

export interface NavigationLayoutConfig {
  schemaVersion: typeof NAVIGATION_LAYOUT_SCHEMA_VERSION;
  groups: NavigationLayoutGroup[];
}

export interface NavigationLayoutDiagnostic {
  code:
    | 'invalid-layout'
    | 'unsupported-version'
    | 'invalid-groups'
    | 'invalid-group'
    | 'duplicate-group'
    | 'invalid-item'
    | 'unknown-item'
    | 'duplicate-item'
    | 'missing-item';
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
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SAFE_ICON = /^[a-z0-9-]{1,48}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export function createDefaultNavigationLayout(): NavigationLayoutConfig {
  return {
    schemaVersion: NAVIGATION_LAYOUT_SCHEMA_VERSION,
    groups: NAV_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      icon: group.icon,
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
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'groups'])) {
    return {
      valid: false,
      diagnostics: [{
        code: 'invalid-layout',
        message: 'Макет навигации должен содержать только schemaVersion и groups',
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

  if (!Array.isArray(value.groups) || value.groups.length < 1 || value.groups.length > 20) {
    diagnostics.push({
      code: 'invalid-groups',
      message: 'Макет должен содержать от 1 до 20 групп навигации',
      itemIds: [],
    });
    return { valid: false, diagnostics };
  }

  const groupIds = new Set<string>();
  const itemIds = new Set<string>();

  for (const rawGroup of value.groups) {
    if (
      !isRecord(rawGroup) ||
      !hasOnlyKeys(rawGroup, ['id', 'label', 'icon', 'items']) ||
      typeof rawGroup.id !== 'string' ||
      !SAFE_ID.test(rawGroup.id) ||
      typeof rawGroup.label !== 'string' ||
      !rawGroup.label.trim() ||
      rawGroup.label.length > 80 ||
      typeof rawGroup.icon !== 'string' ||
      !SAFE_ICON.test(rawGroup.icon) ||
      !BUILTIN_NAVIGATION_ICON_IDS.includes(rawGroup.icon) ||
      !Array.isArray(rawGroup.items)
    ) {
      diagnostics.push({
        code: 'invalid-group',
        message: 'Группа должна иметь безопасный id, название, иконку и список пунктов',
        itemIds: [],
      });
      continue;
    }

    if (groupIds.has(rawGroup.id)) {
      diagnostics.push({
        code: 'duplicate-group',
        message: `Группа "${rawGroup.id}" встречается несколько раз`,
        itemIds: [],
      });
    }
    groupIds.add(rawGroup.id);

    for (const rawItem of rawGroup.items) {
      if (
        !isRecord(rawItem) ||
        !hasOnlyKeys(rawItem, ['id', 'label', 'icon', 'visible']) ||
        typeof rawItem.id !== 'string' ||
        typeof rawItem.label !== 'string' ||
        !rawItem.label.trim() ||
        rawItem.label.length > 80 ||
        typeof rawItem.icon !== 'string' ||
        !SAFE_ICON.test(rawItem.icon) ||
        !BUILTIN_NAVIGATION_ICON_IDS.includes(rawItem.icon) ||
        typeof rawItem.visible !== 'boolean'
      ) {
        diagnostics.push({
          code: 'invalid-item',
          message: `Группа "${rawGroup.id}" содержит некорректный пункт навигации`,
          itemIds: [],
        });
        continue;
      }

      if (!NAVIGATION_BINDINGS.has(rawItem.id)) {
        diagnostics.push({
          code: 'unknown-item',
          message: `Пункт навигации "${rawItem.id}" отсутствует во встроенном реестре`,
          itemIds: [rawItem.id],
        });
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

  return { valid: diagnostics.length === 0, diagnostics };
}

const LEGACY_REMOVED_ITEMS = new Set(['permissions', 'error-log', 'agent-history']);
const LEGACY_GROUP_IDS = new Set(['tools', 'gguf-center']);
const LEGACY_ITEM_DEFAULT_LABELS: Record<string, { from: string; to: string }> = {
  voice: { from: 'Голос и модели', to: 'Голос' },
  'llama-gguf': { from: 'Модели', to: 'Модели GGUF' },
  'llama-models': { from: 'LLAMASERVER', to: 'Установленные модели' },
};
const LEGACY_GROUP_DEFAULT_LABELS: Record<string, { from: string; to: string }> = {
  tools: { from: 'Инструменты', to: 'Интеграции' },
  'gguf-center': { from: 'Центр GGUF', to: 'Модели' },
  'ai-agents': { from: 'Агенты OneCore', to: 'Агенты' },
  knowledge: { from: 'Библиотека знаний', to: 'Знания' },
};

export function migrateNavigationLayout(value: unknown): unknown {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'groups'])) return value;
  if (value.schemaVersion !== NAVIGATION_LAYOUT_SCHEMA_VERSION) return value;
  if (!Array.isArray(value.groups) || value.groups.length < 1 || value.groups.length > 20) return value;

  const groupIds = new Set<string>();
  const itemIds = new Set<string>();

  for (const rawGroup of value.groups) {
    if (
      !isRecord(rawGroup) ||
      !hasOnlyKeys(rawGroup, ['id', 'label', 'icon', 'items']) ||
      typeof rawGroup.id !== 'string' ||
      !SAFE_ID.test(rawGroup.id) ||
      typeof rawGroup.label !== 'string' ||
      !rawGroup.label.trim() ||
      rawGroup.label.length > 80 ||
      typeof rawGroup.icon !== 'string' ||
      !SAFE_ICON.test(rawGroup.icon) ||
      (!BUILTIN_NAVIGATION_ICON_IDS.includes(rawGroup.icon) && !LEGACY_GROUP_IDS.has(rawGroup.id)) ||
      !Array.isArray(rawGroup.items)
    ) {
      return value;
    }
    if (groupIds.has(rawGroup.id)) return value;
    groupIds.add(rawGroup.id);

    for (const rawItem of rawGroup.items) {
      if (
        !isRecord(rawItem) ||
        !hasOnlyKeys(rawItem, ['id', 'label', 'icon', 'visible']) ||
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
      if (!NAVIGATION_BINDINGS.has(rawItem.id) && !LEGACY_REMOVED_ITEMS.has(rawItem.id)) {
        return value;
      }
      if (itemIds.has(rawItem.id)) return value;
      itemIds.add(rawItem.id);
    }
  }

  const hasLegacySignature =
    [...groupIds].some((id) => LEGACY_GROUP_IDS.has(id)) ||
    [...itemIds].some((id) => LEGACY_REMOVED_ITEMS.has(id)) ||
    !itemIds.has('voice-providers') ||
    !itemIds.has('voice-models') ||
    !itemIds.has('one-core-construct') ||
    !itemIds.has('error-registry');

  if (!hasLegacySignature) return value;

  const inputGroups = (value as unknown as NavigationLayoutConfig).groups;
  const legacyVoiceItem = inputGroups.flatMap((g) => g.items).find((i) => i.id === 'voice');
  const voiceVisible = legacyVoiceItem?.visible ?? true;

  const hasCanonicalIntegrationsGroup = inputGroups.some((group) => group.id === 'integrations');
  const hasCanonicalModelsGroup = inputGroups.some((group) => group.id === 'models-group');
  const extractedToolItems: NavigationLayoutItem[] = [];
  const extractedModelItems: NavigationLayoutItem[] = [];
  let extractedMemoryItem: NavigationLayoutItem | null = null;

  const groups: NavigationLayoutGroup[] = [];
  for (const rawGroup of inputGroups) {
    const nextGroupId = rawGroup.id === 'gguf-center' && !hasCanonicalModelsGroup
      ? 'models-group'
      : rawGroup.id === 'tools' && !hasCanonicalIntegrationsGroup
        ? 'integrations'
        : rawGroup.id;
    const defaultLabelUpgrade = LEGACY_GROUP_DEFAULT_LABELS[rawGroup.id];
    const nextGroupLabel =
      defaultLabelUpgrade && rawGroup.label === defaultLabelUpgrade.from
        ? defaultLabelUpgrade.to
        : rawGroup.label;

    const keptItems: NavigationLayoutItem[] = [];
    for (const rawItem of rawGroup.items) {
      if (LEGACY_REMOVED_ITEMS.has(rawItem.id)) continue;
      const itemLabelUpgrade = LEGACY_ITEM_DEFAULT_LABELS[rawItem.id];
      const normalizedItem: NavigationLayoutItem = {
        ...rawItem,
        label:
          itemLabelUpgrade && rawItem.label === itemLabelUpgrade.from
            ? itemLabelUpgrade.to
            : rawItem.label,
      };
      if (rawGroup.id === 'tools' && ['terminal', 'browser', 'notes'].includes(rawItem.id)) {
        extractedToolItems.push(normalizedItem);
        continue;
      }
      if (rawGroup.id === 'logs' && rawItem.id === 'memory') {
        extractedMemoryItem = normalizedItem;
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
    } else {
      groups.push({
        id: nextGroupId,
        label: nextGroupLabel,
        icon: nextGroupIcon,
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
    'chat-group', 'context', 'tools', 'providers-group', 'gguf-center',
    'ai-agents', 'settings', 'integrations', 'knowledge', 'logs',
  ];
  const legacyGroupOrder = inputGroups.map((group) => group.id);
  const preservesStandardOrder = legacyGroupOrder.every((id) => legacyDefaultOrder.includes(id)) &&
    legacyGroupOrder.every((id, index) => index === 0 || legacyDefaultOrder.indexOf(id) > legacyDefaultOrder.indexOf(legacyGroupOrder[index - 1]));

  if (preservesStandardOrder) {
    const currentOrder = new Map<string, number>(NAV_GROUPS.map((group, index) => [group.id, index] as const));
    groups.sort((left, right) => (currentOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (currentOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER));
  }

  return {
    schemaVersion: NAVIGATION_LAYOUT_SCHEMA_VERSION,
    groups,
  };
}

export interface ResolvedNavigationLayoutGroup {
  id: string;
  label: string;
  icon: string;
  items: Array<NavigationLayoutItem & { binding: BuiltinNavigationBinding }>;
}

export function resolveNavigationLayout(value: unknown): ResolvedNavigationLayoutGroup[] {
  const validation = validateNavigationLayout(value);
  if (!validation.valid) {
    throw new Error(validation.diagnostics.map((item) => item.message).join('; '));
  }

  const layout = value as NavigationLayoutConfig;
  return layout.groups.map((group) => ({
    id: group.id,
    label: group.label,
    icon: group.icon,
    items: group.items
      .filter((item) => item.visible)
      .map((item) => ({
        ...item,
        binding: NAVIGATION_BINDINGS.get(item.id)!,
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
    .filter((group) => group.items.length > 0);
}
