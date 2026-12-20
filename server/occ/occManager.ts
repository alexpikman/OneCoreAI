import fs from 'node:fs';
import path from 'node:path';
import type {
  OccChangeHistoryEntry,
  OccOrchestrationLimits,
  OccPresentationConfig,
  OccRoleOverride,
  OccRuntimeConfig,
} from '../../src/types/onecore';
import { ensureOneCoreDirs } from '../paths';

const DEFAULT_LIMITS: OccOrchestrationLimits = {
  teamMaxCycles: 4,
  teamMaxTasksPerCycle: 8,
  teamMaxContextRetries: 2,
  playbookDefaultMaxPhases: 24,
  playbookDefaultMaxToolCalls: 25,
  playbookDefaultMaxDurationMs: 120_000,
  godModeConfirmTtlMs: 300_000,
};

const DEFAULT_PRESENTATION: OccPresentationConfig = {
  actionStatusTexts: {
    idle_ready: 'Наблюдает за контекстом',
    idle_generating: 'Пишет ответ и код',
    idle_loading: 'Загружает веса в VRAM',
    idle_stopped: 'Спящий режим',
    idle_error: 'Обнаружена ошибка',
    thinking: 'Обдумывает задачу',
    reading: 'Читает файлы и источники',
    editing: 'Редактирует проект',
    writing: 'Пишет ответ',
    terminal: 'Работает в терминале',
  },
  chatInfoMessages: {
    generating: 'Формирует ответ',
    reading: 'Изучает проект и читает файлы',
    editing: 'Подготавливает изменения',
    writing: 'Записывает изменения',
    terminal: 'Выполняет команду в терминале',
    thinking: 'Обдумывает задачу',
  },
  avatarColors: {
    developer: '#3B82F6',
    architect: '#8B5CF6',
    reviewer: '#F59E0B',
    qa: '#10B981',
    custom: '#06B6D4',
    active: '#3B82F6',
    thinking: '#8B5CF6',
    waiting: '#F59E0B',
    error: '#EF4444',
    sleeping: '#71717A',
  },
  terminalTemplate: {
    showTimestamp: false,
    prefix: '',
    statusPendingLabel: 'Ожидает запуска',
    statusRunningLabel: 'Выполняется...',
    statusSuccessLabel: 'Успешно',
    statusFailedLabel: 'Ошибка',
    logLinePrefix: '',
  },
  journalTemplate: {
    showRoleBadge: true,
    defaultPrefix: '',
  },
};

function getOccConfigPath(): string {
  return path.join(ensureOneCoreDirs().settingsDir, 'occ-config.json');
}

function getOccHistoryPath(): string {
  return path.join(ensureOneCoreDirs().savesDir, 'occ-history.json');
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tempPath, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Windows may ignore POSIX mode bits
  }
}

export function getDefaultOccConfig(): OccRuntimeConfig {
  return {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    roleOverrides: {},
    orchestrationLimits: { ...DEFAULT_LIMITS },
    presentation: structuredClone(DEFAULT_PRESENTATION),
  };
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function normalizeText(value: unknown, fallback: string, maxLen = 140): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, maxLen);
  return trimmed || fallback;
}

function normalizeOptionalText(value: unknown, fallback: string, maxLen = 40): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLen);
}

function normalizeColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed : fallback;
}

const VALID_TIERS = new Set(['lightweight', 'standard', 'strong']);

export function normalizeOccConfig(raw: unknown): OccRuntimeConfig {
  const defaults = getDefaultOccConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaults;
  const obj = raw as Record<string, unknown>;

  const roleOverrides: Record<string, OccRoleOverride> = {};
  if (obj.roleOverrides && typeof obj.roleOverrides === 'object' && !Array.isArray(obj.roleOverrides)) {
    for (const [key, rawOverride] of Object.entries(obj.roleOverrides as Record<string, unknown>)) {
      const roleKey = key.trim().toLowerCase();
      if (!/^[a-z0-9_-]{1,40}$/.test(roleKey) || !rawOverride || typeof rawOverride !== 'object' || Array.isArray(rawOverride)) {
        continue;
      }
      const entry = rawOverride as Record<string, unknown>;
      const cleaned: OccRoleOverride = { roleKey };
      if (typeof entry.title === 'string' && entry.title.trim()) {
        cleaned.title = entry.title.trim().slice(0, 80);
      }
      if (typeof entry.readOnly === 'boolean') {
        cleaned.readOnly = entry.readOnly;
      }
      if (typeof entry.modelTier === 'string' && VALID_TIERS.has(entry.modelTier)) {
        cleaned.modelTier = entry.modelTier as OccRoleOverride['modelTier'];
      }
      if (Array.isArray(entry.allowedCapabilities)) {
        const caps = entry.allowedCapabilities
          .filter((cap): cap is string => typeof cap === 'string' && /^[a-z0-9_:-]{1,64}$/.test(cap.trim()))
          .map((cap) => cap.trim());
        cleaned.allowedCapabilities = Array.from(new Set(caps));
      }
      roleOverrides[roleKey] = cleaned;
    }
  }

  const rawLimits =
    obj.orchestrationLimits && typeof obj.orchestrationLimits === 'object' && !Array.isArray(obj.orchestrationLimits)
      ? (obj.orchestrationLimits as Record<string, unknown>)
      : {};

  const orchestrationLimits: OccOrchestrationLimits = {
    teamMaxCycles: clampInt(rawLimits.teamMaxCycles, DEFAULT_LIMITS.teamMaxCycles, 1, 16),
    teamMaxTasksPerCycle: clampInt(rawLimits.teamMaxTasksPerCycle, DEFAULT_LIMITS.teamMaxTasksPerCycle, 1, 24),
    teamMaxContextRetries: clampInt(rawLimits.teamMaxContextRetries, DEFAULT_LIMITS.teamMaxContextRetries, 0, 10),
    playbookDefaultMaxPhases: clampInt(rawLimits.playbookDefaultMaxPhases, DEFAULT_LIMITS.playbookDefaultMaxPhases, 1, 200),
    playbookDefaultMaxToolCalls: clampInt(rawLimits.playbookDefaultMaxToolCalls, DEFAULT_LIMITS.playbookDefaultMaxToolCalls, 1, 500),
    playbookDefaultMaxDurationMs: clampInt(rawLimits.playbookDefaultMaxDurationMs, DEFAULT_LIMITS.playbookDefaultMaxDurationMs, 5_000, 1_800_000),
    godModeConfirmTtlMs: clampInt(rawLimits.godModeConfirmTtlMs, DEFAULT_LIMITS.godModeConfirmTtlMs, 5_000, 3_600_000),
  };

  const rawPres =
    obj.presentation && typeof obj.presentation === 'object' && !Array.isArray(obj.presentation)
      ? (obj.presentation as Record<string, unknown>)
      : {};
  const rawStatuses =
    rawPres.actionStatusTexts && typeof rawPres.actionStatusTexts === 'object'
      ? (rawPres.actionStatusTexts as Record<string, unknown>)
      : {};
  const rawChat =
    rawPres.chatInfoMessages && typeof rawPres.chatInfoMessages === 'object'
      ? (rawPres.chatInfoMessages as Record<string, unknown>)
      : {};
  const rawColors =
    rawPres.avatarColors && typeof rawPres.avatarColors === 'object'
      ? (rawPres.avatarColors as Record<string, unknown>)
      : {};
  const rawTerm =
    rawPres.terminalTemplate && typeof rawPres.terminalTemplate === 'object'
      ? (rawPres.terminalTemplate as Record<string, unknown>)
      : {};
  const rawJournal =
    rawPres.journalTemplate && typeof rawPres.journalTemplate === 'object'
      ? (rawPres.journalTemplate as Record<string, unknown>)
      : {};

  const presentation: OccPresentationConfig = {
    actionStatusTexts: {
      idle_ready: normalizeText(rawStatuses.idle_ready, DEFAULT_PRESENTATION.actionStatusTexts.idle_ready),
      idle_generating: normalizeText(rawStatuses.idle_generating, DEFAULT_PRESENTATION.actionStatusTexts.idle_generating),
      idle_loading: normalizeText(rawStatuses.idle_loading, DEFAULT_PRESENTATION.actionStatusTexts.idle_loading),
      idle_stopped: normalizeText(rawStatuses.idle_stopped, DEFAULT_PRESENTATION.actionStatusTexts.idle_stopped),
      idle_error: normalizeText(rawStatuses.idle_error, DEFAULT_PRESENTATION.actionStatusTexts.idle_error),
      thinking: normalizeText(rawStatuses.thinking, DEFAULT_PRESENTATION.actionStatusTexts.thinking),
      reading: normalizeText(rawStatuses.reading, DEFAULT_PRESENTATION.actionStatusTexts.reading),
      editing: normalizeText(rawStatuses.editing, DEFAULT_PRESENTATION.actionStatusTexts.editing),
      writing: normalizeText(rawStatuses.writing, DEFAULT_PRESENTATION.actionStatusTexts.writing),
      terminal: normalizeText(rawStatuses.terminal, DEFAULT_PRESENTATION.actionStatusTexts.terminal),
    },
    chatInfoMessages: {
      generating: normalizeText(rawChat.generating, DEFAULT_PRESENTATION.chatInfoMessages.generating),
      reading: normalizeText(rawChat.reading, DEFAULT_PRESENTATION.chatInfoMessages.reading),
      editing: normalizeText(rawChat.editing, DEFAULT_PRESENTATION.chatInfoMessages.editing),
      writing: normalizeText(rawChat.writing, DEFAULT_PRESENTATION.chatInfoMessages.writing),
      terminal: normalizeText(rawChat.terminal, DEFAULT_PRESENTATION.chatInfoMessages.terminal),
      thinking: normalizeText(rawChat.thinking, DEFAULT_PRESENTATION.chatInfoMessages.thinking),
    },
    avatarColors: {
      developer: normalizeColor(rawColors.developer, DEFAULT_PRESENTATION.avatarColors.developer),
      architect: normalizeColor(rawColors.architect, DEFAULT_PRESENTATION.avatarColors.architect),
      reviewer: normalizeColor(rawColors.reviewer, DEFAULT_PRESENTATION.avatarColors.reviewer),
      qa: normalizeColor(rawColors.qa, DEFAULT_PRESENTATION.avatarColors.qa),
      custom: normalizeColor(rawColors.custom, DEFAULT_PRESENTATION.avatarColors.custom),
      active: normalizeColor(rawColors.active, DEFAULT_PRESENTATION.avatarColors.active),
      thinking: normalizeColor(rawColors.thinking, DEFAULT_PRESENTATION.avatarColors.thinking),
      waiting: normalizeColor(rawColors.waiting, DEFAULT_PRESENTATION.avatarColors.waiting),
      error: normalizeColor(rawColors.error, DEFAULT_PRESENTATION.avatarColors.error),
      sleeping: normalizeColor(rawColors.sleeping, DEFAULT_PRESENTATION.avatarColors.sleeping),
    },
    terminalTemplate: {
      showTimestamp: typeof rawTerm.showTimestamp === 'boolean' ? rawTerm.showTimestamp : DEFAULT_PRESENTATION.terminalTemplate.showTimestamp,
      prefix: normalizeOptionalText(rawTerm.prefix, DEFAULT_PRESENTATION.terminalTemplate.prefix, 48),
      statusPendingLabel: normalizeText(rawTerm.statusPendingLabel, DEFAULT_PRESENTATION.terminalTemplate.statusPendingLabel, 64),
      statusRunningLabel: normalizeText(rawTerm.statusRunningLabel, DEFAULT_PRESENTATION.terminalTemplate.statusRunningLabel, 64),
      statusSuccessLabel: normalizeText(rawTerm.statusSuccessLabel, DEFAULT_PRESENTATION.terminalTemplate.statusSuccessLabel, 64),
      statusFailedLabel: normalizeText(rawTerm.statusFailedLabel, DEFAULT_PRESENTATION.terminalTemplate.statusFailedLabel, 64),
      logLinePrefix: normalizeOptionalText(rawTerm.logLinePrefix, DEFAULT_PRESENTATION.terminalTemplate.logLinePrefix, 32),
    },
    journalTemplate: {
      showRoleBadge: typeof rawJournal.showRoleBadge === 'boolean' ? rawJournal.showRoleBadge : DEFAULT_PRESENTATION.journalTemplate.showRoleBadge,
      defaultPrefix: normalizeOptionalText(rawJournal.defaultPrefix, DEFAULT_PRESENTATION.journalTemplate.defaultPrefix, 48),
    },
  };

  return {
    version: 1,
    updatedAt: typeof obj.updatedAt === 'string' && obj.updatedAt ? obj.updatedAt : defaults.updatedAt,
    roleOverrides,
    orchestrationLimits,
    presentation,
  };
}

export function readOccConfig(): OccRuntimeConfig {
  const filePath = getOccConfigPath();
  if (!fs.existsSync(filePath)) return getDefaultOccConfig();
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return normalizeOccConfig(raw);
  } catch {
    return getDefaultOccConfig();
  }
}

export function readOccHistory(limit = 120): OccChangeHistoryEntry[] {
  const filePath = getOccHistoryPath();
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(raw)) return [];
    return (raw as OccChangeHistoryEntry[]).slice(0, limit);
  } catch {
    return [];
  }
}

export function appendOccHistory(entry: Omit<OccChangeHistoryEntry, 'id' | 'timestamp'>): OccChangeHistoryEntry {
  const current = readOccHistory(250);
  const fullEntry: OccChangeHistoryEntry = {
    id: `occ-chg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  const updated = [fullEntry, ...current].slice(0, 200);
  writeJsonAtomic(getOccHistoryPath(), updated);
  return fullEntry;
}

export function saveOccConfig(
  nextRaw: unknown,
  meta?: { kind?: 'config' | 'recommendation'; title?: string; summary?: string },
): { config: OccRuntimeConfig; historyEntry: OccChangeHistoryEntry } {
  const beforeSnapshot = readOccConfig();
  const normalized = normalizeOccConfig(nextRaw);
  const saved: OccRuntimeConfig = {
    ...normalized,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(getOccConfigPath(), saved);

  const changedRoleCount = Object.keys(saved.roleOverrides).length;
  const historyEntry = appendOccHistory({
    kind: meta?.kind ?? 'config',
    title: meta?.title ?? 'Обновление конфигурации ядра OCC',
    target: 'occ-config.json',
    summary:
      meta?.summary ??
      `Обновлены параметры OCC (переопределений ролей: ${changedRoleCount}, GOD TTL: ${saved.orchestrationLimits.godModeConfirmTtlMs} мс, Team cycles: ${saved.orchestrationLimits.teamMaxCycles})`,
    beforeSnapshot,
    afterSnapshot: saved,
  });

  return { config: saved, historyEntry };
}

export function rollbackOccHistoryEntry(
  entryId: string,
  rootDir: string,
  restoreWorkspaceFile: (root: string, relPath: string, content: string | null, existedBefore: boolean) => void,
): {
  ok: true;
  entry: OccChangeHistoryEntry;
  restoredTarget: string;
  config?: OccRuntimeConfig;
} {
  const entries = readOccHistory(250);
  const idx = entries.findIndex((item) => item.id === entryId);
  if (idx < 0) {
    throw new Error(`Запись истории "${entryId}" не найдена.`);
  }
  const targetEntry = entries[idx];
  if (targetEntry.rolledBack) {
    throw new Error('Для этой записи откат уже выполнен.');
  }

  let restoredConfig: OccRuntimeConfig | undefined;
  let restoredTarget = targetEntry.target;

  if (targetEntry.kind === 'file' && (targetEntry.fileBackups?.length || targetEntry.fileBackup)) {
    const backups = targetEntry.fileBackups?.length ? targetEntry.fileBackups : targetEntry.fileBackup ? [targetEntry.fileBackup] : [];
    const seenPaths = new Set<string>();
    for (const backup of backups) {
      if (!backup.path || seenPaths.has(backup.path) || typeof backup.afterContent !== 'string') {
        throw new Error('Пакетная запись истории содержит некорректные или повторяющиеся резервные копии.');
      }
      seenPaths.add(backup.path);
    }
    const restoredBackups: typeof backups = [];
    try {
      for (const backup of backups) {
        restoreWorkspaceFile(rootDir, backup.path, backup.previousContent, backup.existedBefore);
        restoredBackups.push(backup);
      }
    } catch (restoreError) {
      const compensationErrors: string[] = [];
      for (const backup of [...restoredBackups].reverse()) {
        try {
          restoreWorkspaceFile(rootDir, backup.path, backup.afterContent, true);
        } catch (compensationError) {
          compensationErrors.push(backup.path + ': ' + (compensationError instanceof Error ? compensationError.message : String(compensationError)));
        }
      }
      const reason = restoreError instanceof Error ? restoreError.message : String(restoreError);
      if (compensationErrors.length > 0) {
        throw new Error('Пакетный откат остановлен: ' + reason + '. Не удалось вернуть часть уже восстановленных файлов: ' + compensationErrors.join('; '));
      }
      throw new Error('Пакетный откат не выполнен, исходные файлы сохранены: ' + reason);
    }
    restoredTarget = backups.map((backup) => backup.path).join(', ');
  } else if (targetEntry.beforeSnapshot) {
    restoredConfig = {
      ...normalizeOccConfig(targetEntry.beforeSnapshot),
      updatedAt: new Date().toISOString(),
    };
    writeJsonAtomic(getOccConfigPath(), restoredConfig);
    restoredTarget = 'occ-config.json';
  } else {
    throw new Error('Запись истории не содержит снимка для отката.');
  }

  const nowIso = new Date().toISOString();
  entries[idx] = {
    ...targetEntry,
    rolledBack: true,
    rolledBackAt: nowIso,
  };
  const rollbackAuditEntry: OccChangeHistoryEntry = {
    id: `occ-chg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: nowIso,
    kind: targetEntry.kind === 'file' ? 'file' : 'config',
    title: `Откат: ${targetEntry.title}`,
    target: restoredTarget,
    summary: `Восстановлено состояние до изменения "${targetEntry.id}" (${restoredTarget})`,
  };
  writeJsonAtomic(getOccHistoryPath(), [rollbackAuditEntry, ...entries].slice(0, 200));

  return {
    ok: true,
    entry: entries[idx],
    restoredTarget,
    ...(restoredConfig ? { config: restoredConfig } : {}),
  };
}
