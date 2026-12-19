import React, { useEffect, useState } from 'react';
import { Bot, Eye, Palette, RotateCcw, Shield, Terminal, Wrench } from 'lucide-react';
import {
  CHAT_MODE_COLOR_PRESETS,
  CHAT_MODE_IDS,
  CHAT_MODE_META,
  hexToRgba,
  normalizeHexColor,
  type ChatModeId,
  type ChatModePolicy,
  type ChatModeSlashCommandsPolicy,
  type ChatModeToolsPolicy,
  type ChatModeTriPolicy,
} from '../../../shared/contracts/chatModes';
import { useSystemFacade } from '../../store/facades';
import { cn } from '../../utils/cn';

const TRI_OPTIONS: ReadonlyArray<{ value: ChatModeTriPolicy; label: string; activeClass: string }> = [
  {
    value: 'deny',
    label: 'Запретить',
    activeClass: 'bg-rose-600 text-white shadow-sm',
  },
  {
    value: 'confirm',
    label: 'Подтв.',
    activeClass: 'bg-amber-500 text-white shadow-sm',
  },
  {
    value: 'allow',
    label: 'Разрешить',
    activeClass: 'bg-emerald-600 text-white shadow-sm',
  },
];

const CORE_BEHAVIOR_FIELDS: ReadonlyArray<{
  key: 'textChat' | 'webSearchAndBrowse' | 'projectRouting' | 'autoDowngradeReadOnlyToPlan';
  label: string;
  description: string;
}> = [
  {
    key: 'textChat',
    label: 'Текстовый диалог',
    description: 'Разрешает прямое текстовое общение с выбранной моделью в этом режиме.',
  },
  {
    key: 'webSearchAndBrowse',
    label: 'Веб-поиск и чтение (/web, /browse)',
    description: 'Разрешает поиск в интернете и чтение публичных веб-страниц.',
  },
  {
    key: 'projectRouting',
    label: 'Маршрутизация в проект и терминал',
    description: 'Направляет запросы с контекстом проекта в проектный контур и терминал вместо обычного чата.',
  },
  {
    key: 'autoDowngradeReadOnlyToPlan',
    label: 'Автопонижение read-only запросов в PLAN',
    description: 'Если в ACT запрошен только анализ или отчёт без правок, автоматически запускает ход как PLAN.',
  },
];

const SLASH_COMMAND_FIELDS: ReadonlyArray<{
  key: keyof ChatModeSlashCommandsPolicy;
  command: string;
  label: string;
  description: string;
}> = [
  {
    key: 'search',
    command: '/search',
    label: 'Поиск по коду',
    description: 'Быстрый поиск совпадений по файлам активного проекта.',
  },
  {
    key: 'git',
    command: '/git',
    label: 'Команды Git',
    description: 'Запуск Git-операций через слэш-команду /git.',
  },
  {
    key: 'run',
    command: '/run',
    label: 'Запуск в терминале',
    description: 'Выполнение shell-команд проекта через /run.',
  },
  {
    key: 'undo',
    command: '/undo',
    label: 'Откат к контрольной точке',
    description: 'Возврат файлов проекта к предыдущему чекпоинту.',
  },
  {
    key: 'subagent',
    command: '/subagent',
    label: 'Вызов субагента',
    description: 'Запуск специализированного субагента через /subagent.',
  },
  {
    key: 'memoryAndSkills',
    command: '/memory · /skill · /env · /provider',
    label: 'Память, навыки и среда',
    description: 'Служебные слэш-команды памяти, навыков, окружения и переключения провайдера.',
  },
];

type BooleanToolKey = {
  [K in keyof ChatModeToolsPolicy]: ChatModeToolsPolicy[K] extends boolean ? K : never;
}[keyof ChatModeToolsPolicy];

type TriToolKey = {
  [K in keyof ChatModeToolsPolicy]: ChatModeToolsPolicy[K] extends ChatModeTriPolicy ? K : never;
}[keyof ChatModeToolsPolicy];

const BOOLEAN_TOOL_FIELDS: ReadonlyArray<{
  key: BooleanToolKey;
  label: string;
  description: string;
}> = [
  {
    key: 'listAndSearchFiles',
    label: 'Список и поиск файлов проекта',
    description: 'Инструменты обзора дерева проекта и поиска по коду.',
  },
  {
    key: 'readProjectFiles',
    label: 'Чтение файлов проекта',
    description: 'Инструмент чтения содержимого файлов в рабочем пространстве.',
  },
  {
    key: 'openProjectFiles',
    label: 'Открытие файлов в редакторе',
    description: 'Инструмент выделения и открытия нужного файла в интерфейсе.',
  },
  {
    key: 'runAgentScripts',
    label: 'Скрипты-исследователи (Pocket Scripts)',
    description: 'Автономный запуск быстрых read-only скриптов анализа структуры и файлов.',
  },
  {
    key: 'readKnowledgeBase',
    label: 'База знаний, Playbook и память',
    description: 'Чтение регламентов, документации и долговременной памяти агента.',
  },
  {
    key: 'gitRead',
    label: 'Чтение Git (status / diff / log)',
    description: 'Просмотр истории, ветки и незафиксированных изменений без мутаций.',
  },
];

const TRI_TOOL_FIELDS: ReadonlyArray<{
  key: TriToolKey;
  label: string;
  description: string;
}> = [
  {
    key: 'writeAndEditFiles',
    label: 'Создание и редактирование файлов',
    description: 'Запись новых файлов и изменение существующего кода.',
  },
  {
    key: 'deleteProjectFiles',
    label: 'Удаление файлов проекта',
    description: 'Безвозвратное удаление файлов из папки проекта.',
  },
  {
    key: 'runTerminalCommands',
    label: 'Запуск команд в терминале',
    description: 'Исполнение команд сборки, тестов, линтеров и утилит в рабочей папке.',
  },
  {
    key: 'gitMutate',
    label: 'Изменяющие Git-операции',
    description: 'Операции commit, fetch, push и инициализация репозитория.',
  },
  {
    key: 'manageProjectTasks',
    label: 'Управление задачами проекта',
    description: 'Создание и обновление задач на доске проекта.',
  },
  {
    key: 'createSubagents',
    label: 'Создание субагентов',
    description: 'Регистрация новых субагентов под конкретные задачи.',
  },
  {
    key: 'delegateSubagents',
    label: 'Делегирование субагентам',
    description: 'Передача подзадач внешним или внутренним субагентам.',
  },
  {
    key: 'teamExecution',
    label: 'Командное выполнение (Team / Dispatcher)',
    description: 'Многоролевая оркестрация команды агентов.',
  },
  {
    key: 'secretsAccess',
    label: 'Доступ к API-ключам и секретам',
    description: 'Передача ключей провайдеров и секретов в ходе выполнения задач.',
  },
  {
    key: 'hostSystemTools',
    label: 'Системные инструменты хоста',
    description: 'Инструменты интеграции с хостом и рабочей средой.',
  },
  {
    key: 'builtinModuleTools',
    label: 'Инструменты встроенных модулей',
    description: 'Вызов инструментов модулей заметок, диагностики и расширений.',
  },
];

const BooleanToggleRow: React.FC<{
  label: string;
  description: string;
  badge?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}> = ({ label, description, badge, checked, onChange }) => (
  <label className="flex cursor-pointer items-start justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-zinc-700">
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">{label}</span>
        {badge && (
          <code className="rounded bg-zinc-200/80 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            {badge}
          </code>
        )}
      </div>
      <p className="mt-1 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">{description}</p>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70',
        checked ? 'bg-blue-600' : 'bg-zinc-300 dark:bg-zinc-700',
      )}
    >
      <span
        className={cn(
          'inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform',
          checked ? 'translate-x-4.5' : 'translate-x-0.5',
        )}
      />
    </button>
  </label>
);

const TriPolicyRow: React.FC<{
  label: string;
  description: string;
  value: ChatModeTriPolicy;
  onChange: (next: ChatModeTriPolicy) => void;
}> = ({ label, description, value, onChange }) => (
  <div className="flex flex-col gap-2.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-zinc-950/60">
    <div className="min-w-0">
      <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">{label}</div>
      <p className="mt-0.5 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">{description}</p>
    </div>
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex shrink-0 items-center rounded-lg border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-900"
    >
      {TRI_OPTIONS.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
              selected
                ? option.activeClass
                : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  </div>
);

export const SystemChatModesView: React.FC = () => {
  const { chatModesConfig, updateChatModePolicy, resetChatModesConfig } = useSystemFacade();
  const [selectedMode, setSelectedMode] = useState<ChatModeId>('chat');
  const policy: ChatModePolicy = chatModesConfig.modes[selectedMode];
  const [hexDraft, setHexDraft] = useState(policy.accentHex);

  useEffect(() => {
    setHexDraft(policy.accentHex);
  }, [policy.accentHex, selectedMode]);

  const meta = CHAT_MODE_META[selectedMode];

  const handleCoreToggle = (
    key: 'textChat' | 'webSearchAndBrowse' | 'projectRouting' | 'autoDowngradeReadOnlyToPlan',
    next: boolean,
  ) => {
    updateChatModePolicy(selectedMode, { [key]: next });
  };

  const handleSlashToggle = (key: keyof ChatModeSlashCommandsPolicy, next: boolean) => {
    updateChatModePolicy(selectedMode, {
      slashCommands: {
        ...policy.slashCommands,
        [key]: next,
      },
    });
  };

  const handleToolChange = <K extends keyof ChatModeToolsPolicy>(
    key: K,
    next: ChatModeToolsPolicy[K],
  ) => {
    updateChatModePolicy(selectedMode, {
      tools: {
        ...policy.tools,
        [key]: next,
      },
    });
  };

  const applyHexColor = (candidate: string) => {
    const normalized = normalizeHexColor(candidate, policy.accentHex);
    setHexDraft(normalized);
    if (normalized !== policy.accentHex) {
      updateChatModePolicy(selectedMode, { accentHex: normalized });
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Режимы чата (CHAT / PLAN / ACT)
            </h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Детальная настройка доступных команд, инструментов, подтверждений и цветового оформления окна ответа агента для каждого режима работы.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => resetChatModesConfig(selectedMode)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Сбросить {meta.code}</span>
            </button>
            <button
              type="button"
              onClick={() => resetChatModesConfig()}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Сбросить все режимы</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-2 sm:grid-cols-3" role="tablist" aria-label="Выбор режима чата">
          {CHAT_MODE_IDS.map((modeId) => {
            const itemMeta = CHAT_MODE_META[modeId];
            const itemPolicy = chatModesConfig.modes[modeId];
            const active = selectedMode === modeId;
            return (
              <button
                key={modeId}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedMode(modeId)}
                style={
                  active
                    ? {
                        borderColor: itemPolicy.accentHex,
                        backgroundColor: hexToRgba(itemPolicy.accentHex, 0.1),
                      }
                    : undefined
                }
                className={cn(
                  'rounded-xl border p-3 text-left transition-all',
                  active
                    ? 'shadow-sm'
                    : 'border-zinc-200 bg-zinc-50/70 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-zinc-700',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: itemPolicy.accentHex }}
                    />
                    {itemMeta.title}
                  </span>
                  <span className="font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                    {itemPolicy.accentHex}
                  </span>
                </div>
                <div className="mt-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                  {itemMeta.subtitle}
                </div>
              </button>
            );
          })}
        </div>

        <div className="mt-3 rounded-lg border border-zinc-200/80 bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/70 dark:text-zinc-300">
          {meta.summary}
        </div>
      </div>

      {/* Color & Assistant Response Bubble Preview */}
      <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Palette className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <span>Цвет режима и оформление ответа агента</span>
        </div>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          Выбранный цвет применяется к переключателю режима, индикатору статуса, акцентной рамке и (при включении) к фону окна ответа агента в чате.
        </p>

        <div className="mt-3 grid gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {CHAT_MODE_COLOR_PRESETS.map((preset) => {
                const isSelected = policy.accentHex.toUpperCase() === preset.hex.toUpperCase();
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    title={`${preset.label} (${preset.hex})`}
                    aria-label={`Выбрать цвет ${preset.label}`}
                    onClick={() => applyHexColor(preset.hex)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-all',
                      isSelected
                        ? 'border-zinc-900 bg-zinc-100 font-semibold text-zinc-900 dark:border-white dark:bg-zinc-800 dark:text-zinc-100'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300',
                    )}
                  >
                    <span
                      className="h-3.5 w-3.5 rounded-full shrink-0 border border-black/10"
                      style={{ backgroundColor: preset.hex }}
                    />
                    <span>{preset.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                <span>Свой цвет:</span>
                <input
                  type="color"
                  aria-label="Палитра цвета режима"
                  value={policy.accentHex}
                  onChange={(e) => applyHexColor(e.target.value)}
                  className="h-8 w-10 cursor-pointer rounded border border-zinc-200 bg-transparent p-0.5 dark:border-zinc-700"
                />
              </label>
              <input
                type="text"
                aria-label="HEX код цвета режима"
                value={hexDraft}
                onChange={(e) => setHexDraft(e.target.value)}
                onBlur={() => applyHexColor(hexDraft)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyHexColor(hexDraft);
                }}
                placeholder="#3B82F6"
                className="h-8 w-28 rounded-lg border border-zinc-200 bg-white px-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            <BooleanToggleRow
              label="Окрашивать фон окна ответа агента"
              description="Добавляет мягкий оттенок цвета режима к окну ответа агента в чате вместе с левой акцентной полосой."
              checked={policy.applyTintToResponse}
              onChange={(next) => updateChatModePolicy(selectedMode, { applyTintToResponse: next })}
            />
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
              Предпросмотр окна ответа агента
            </div>
            <div
              className="rounded-xl border border-l-[3px] p-4 shadow-sm transition-colors"
              style={{
                borderColor: hexToRgba(policy.accentHex, 0.35),
                borderLeftColor: policy.accentHex,
                backgroundColor: policy.applyTintToResponse
                  ? hexToRgba(policy.accentHex, 0.08)
                  : undefined,
              }}
            >
              <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                  <Bot className="h-3.5 w-3.5" style={{ color: policy.accentHex }} />
                  <span>ONE CORE AI · Основной агент</span>
                </span>
                <span
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold"
                  style={{
                    backgroundColor: hexToRgba(policy.accentHex, 0.16),
                    color: policy.accentHex,
                  }}
                >
                  {meta.code}
                </span>
              </div>
              <p className="text-xs leading-5 text-zinc-700 dark:text-zinc-300">
                Так будет выглядеть окно ответа агента, выполненного в режиме <strong>{meta.code}</strong> с активным акцентом{' '}
                <code className="font-mono">{policy.accentHex}</code>.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Core Routing & Mode Behavior */}
      <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Eye className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <span>Базовые возможности и маршрутизация</span>
        </div>
        <div className="grid gap-2.5 md:grid-cols-2">
          {CORE_BEHAVIOR_FIELDS.map((field) => (
            <BooleanToggleRow
              key={field.key}
              label={field.label}
              description={field.description}
              checked={policy[field.key]}
              onChange={(next) => handleCoreToggle(field.key, next)}
            />
          ))}
        </div>
      </div>

      {/* Slash Commands */}
      <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Terminal className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <span>Разрешённые слэш-команды чата</span>
        </div>
        <div className="grid gap-2.5 md:grid-cols-2">
          {SLASH_COMMAND_FIELDS.map((field) => (
            <BooleanToggleRow
              key={field.key}
              label={field.label}
              badge={field.command}
              description={field.description}
              checked={policy.slashCommands[field.key]}
              onChange={(next) => handleSlashToggle(field.key, next)}
            />
          ))}
        </div>
      </div>

      {/* Read/Inspection Boolean Tools */}
      <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Wrench className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <span>Инструменты чтения, поиска и анализа</span>
        </div>
        <div className="grid gap-2.5 md:grid-cols-2">
          {BOOLEAN_TOOL_FIELDS.map((field) => (
            <BooleanToggleRow
              key={field.key}
              label={field.label}
              description={field.description}
              checked={policy.tools[field.key]}
              onChange={(next) => handleToolChange(field.key, next)}
            />
          ))}
        </div>
      </div>

      {/* Mutating & Privileged Tri-State Policies */}
      <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          <Shield className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <span>Действия, изменения и системные полномочия</span>
        </div>
        <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
          Для каждой категории можно выбрать полный запрет, выполнение с подтверждением пользователя (включая предложения диффа/команды) или прямое разрешение в пределах полномочий агента.
        </p>
        <div className="space-y-2">
          {TRI_TOOL_FIELDS.map((field) => (
            <TriPolicyRow
              key={field.key}
              label={field.label}
              description={field.description}
              value={policy.tools[field.key]}
              onChange={(next) => handleToolChange(field.key, next)}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
