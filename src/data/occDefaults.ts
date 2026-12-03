import type { OccPresentationConfig, OccRuntimeConfig } from '../types/onecore';

export const DEFAULT_OCC_PRESENTATION: OccPresentationConfig = {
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

export const DEFAULT_OCC_CONFIG: OccRuntimeConfig = {
  version: 1,
  updatedAt: new Date(0).toISOString(),
  roleOverrides: {},
  orchestrationLimits: {
    teamMaxCycles: 4,
    teamMaxTasksPerCycle: 8,
    teamMaxContextRetries: 2,
    playbookDefaultMaxPhases: 24,
    playbookDefaultMaxToolCalls: 25,
    playbookDefaultMaxDurationMs: 120_000,
    godModeConfirmTtlMs: 300_000,
  },
  presentation: DEFAULT_OCC_PRESENTATION,
};
