import { useCallback, useEffect, useMemo, useState, type FC, type FormEvent } from 'react';
import {
  BookOpen,
  ClipboardList,
  ExternalLink,
  Hash,
  RefreshCw,
  Save,
  Table2,
} from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { apiFetch } from '../../utils/apiFetch';
import { requestDeleteWarning } from '../../utils/deleteWarning';

export type ReferenceStatus = 'unreviewed' | 'reviewed' | 'archived';
export type ReferenceSourceType = 'repository' | 'documentation' | 'article' | 'video' | 'diagram' | 'other';

export interface ExternalReference {
  id: string;
  title: string;
  sourceUrl: string;
  sourceTitle: string;
  sourceType: ReferenceSourceType;
  collectedAt: string;
  summary: string;
  notes: string;
  architecture: string;
  tags: string[];
  status: ReferenceStatus;
  createdAt: string;
  updatedAt: string;
}

export type ReferenceDraft = Omit<ExternalReference, 'id' | 'createdAt' | 'updatedAt'>;

export const EMPTY_DRAFT: ReferenceDraft = {
  title: '',
  sourceUrl: '',
  sourceTitle: '',
  sourceType: 'repository',
  collectedAt: new Date().toISOString().slice(0, 10),
  summary: '',
  notes: '',
  architecture: '',
  tags: [],
  status: 'unreviewed',
};

export const SOURCE_LABELS: Record<ReferenceSourceType, string> = {
  repository: 'Репозиторий',
  documentation: 'Документация',
  article: 'Статья',
  video: 'Видео',
  diagram: 'Схема',
  other: 'Другое',
};

export const STATUS_LABELS: Record<ReferenceStatus, string> = {
  unreviewed: 'Не изучено',
  reviewed: 'Изучено',
  archived: 'В архиве',
};

export interface ReferenceTableRow {
  code: string;
  title: string;
  scope: string;
  notes: string;
}

export interface ReferenceTableItem {
  id: string;
  title: string;
  subtitle: string;
  columns: [string, string, string, string];
  rows: ReferenceTableRow[];
}

export const REFERENCE_TABLES: ReferenceTableItem[] = [
  {
    id: 'roles-contracts',
    title: 'Роли оркестрации и уровни моделей',
    subtitle: 'Каноническое сопоставление ролей, режимов работы и требований к контексту.',
    columns: ['Роль', 'Режим', 'Класс модели', 'Зона ответственности'],
    rows: [
      { code: 'General Agent', title: 'PLAN / ACT', scope: 'standard', notes: 'Базовый универсальный агент при отключённых ролях' },
      { code: 'Manager', title: 'PLAN', scope: 'strong', notes: 'Постановка задачи, ограничение циклов, reconciliation результата' },
      { code: 'Dispatcher', title: 'PLAN', scope: 'lightweight', notes: 'Маршрутизация task-handoff и выбор специалистов' },
      { code: 'Researcher', title: 'PLAN (read-only)', scope: 'lightweight', notes: 'Поиск источников, инспекция файлов и фактов без правки кода' },
      { code: 'Analyst / Architect', title: 'PLAN', scope: 'strong', notes: 'Декомпозиция требований, проектирование модулей и схем' },
      { code: 'Coder / Developer', title: 'ACT', scope: 'standard', notes: 'Внесение правок через diff-патчи с проверкой Guardrails' },
      { code: 'Tester / QA', title: 'ACT (checks)', scope: 'standard', notes: 'Запуск тестовых прогонов, линтинга и верификация контракта v1' },
    ],
  },
  {
    id: 'permission-policies',
    title: 'Матрица политик разрешений (Agent Core)',
    subtitle: 'Три уровня контроля операций перед выполнением инструментом.',
    columns: ['Политика', 'Ключ', 'Поведение', 'Применение'],
    rows: [
      { code: 'Авто', title: 'allow', scope: 'Без паузы', notes: 'Безопасные read-only и явно разрешённые действия' },
      { code: 'Запрос', title: 'ask', scope: 'Подтверждение', notes: 'Требует ручного подтверждения перед записью или терминалом' },
      { code: 'Запрет', title: 'deny', scope: 'Блокировка', notes: 'Жёсткий отказ на уровне Runtime Guard (удаление, внешние команды)' },
    ],
  },
  {
    id: 'gguf-quant-scale',
    title: 'Справочная шкала квантизации GGUF',
    subtitle: 'Ориентиры потребления VRAM и точности вывода для локального llama-server.',
    columns: ['Квантование', 'Бит/вес', 'Точность', 'Рекомендация'],
    rows: [
      { code: 'IQ4_XS', title: '~4.25 bpw', scope: 'Базовая', notes: 'Минимальный объём VRAM; подходит для 4–6 GB GPU' },
      { code: 'Q4_K_M', title: '~4.85 bpw', scope: 'Сбалансированная', notes: 'Стандарт по умолчанию для кода и рассуждений' },
      { code: 'Q5_K_M', title: '~5.68 bpw', scope: 'Высокая', notes: 'Меньше деградации на сложных длинных промптах' },
      { code: 'Q8_0', title: '8.50 bpw', scope: 'Эталонная', notes: 'Максимальная точность локального квантования при запасе VRAM' },
    ],
  },
];

export interface TermEntry {
  term: string;
  category: string;
  definition: string;
  source: string;
}

export const DIRECTORY_TERMS: TermEntry[] = [
  {
    term: 'General Agent',
    category: 'Архитектура',
    definition: 'Универсальный контур агента с отдельными инструкциями, схемой поведения и системным промптом, активный по умолчанию или когда узкие роли не включены.',
    source: 'AgentTeamPage / GeneralAgentConfig',
  },
  {
    term: 'Agent Handoff v1',
    category: 'Контракт',
    definition: 'Типизированный JSON-контракт передачи поручения от Manager/Dispatcher конкретному специалисту с критериями приёмки и списком разрешённых возможностей.',
    source: 'agent-handoff.v1.schema.json',
  },
  {
    term: 'Worker Result v1',
    category: 'Контракт',
    definition: 'Стандартизованный отчёт специалиста со списком проверенных файлов, выполненными командами, найденными замечаниями (findings) и открытыми вопросами.',
    source: 'worker-result.v1.schema.json',
  },
  {
    term: 'PLAN / ACT режимы',
    category: 'Исполнение',
    definition: 'PLAN ограничивает агента анализом, проектированием и чтением; ACT разрешает модификацию файлов и запуск команд с учётом политик.',
    source: 'Runtime Guard / AgentMode',
  },
  {
    term: 'Directives (Системные указания)',
    category: 'Поведение',
    definition: 'Модульные правила по категориям (Качество кода, Архитектура, Безопасность, Стиль ответа), добавляемые в системный промпт активной роли.',
    source: 'ModelDirective',
  },
  {
    term: 'SKILL.md (agentskills.io)',
    category: 'Навыки',
    definition: 'Переносимый Markdown-документ с YAML frontmatter (name, trigger, version, trust), описывающий повторяемую методику решения задачи.',
    source: 'Skill Registry',
  },
  {
    term: 'Execution Environment',
    category: 'Изоляция',
    definition: 'Среда исполнения терминальных команд агента: локальная оболочка ОС активна; удалённый SSH-хост и Docker-контейнер пока не подключены к исполнителю команд.',
    source: 'ExecutionEnvConfig',
  },
  {
    term: 'Manager Reconciliation',
    category: 'Контроль',
    definition: 'Финальная сверка результатов всех субагентов с критериями приёмки, проверками терминала и открытыми вопросами перед закрытием задачи.',
    source: 'team-execution v1.0.0',
  },
];

export interface ConstantEntry {
  key: string;
  value: string;
  unit: string;
  description: string;
}

export const PROJECT_CONSTANTS: ConstantEntry[] = [
  { key: 'DEV_SERVER_PORT', value: '3000', unit: 'TCP', description: 'Порт HTTP-сервера Express + Vite / production bundle' },
  { key: 'DEFAULT_LLAMA_SERVER_URL', value: 'http://127.0.0.1:8080/v1', unit: 'URL', description: 'Локальный OpenAI-compatible endpoint для llama-server' },
  { key: 'DEFAULT_OLLAMA_URL', value: 'http://127.0.0.1:11434', unit: 'URL', description: 'Стандартный адрес локального демона Ollama' },
  { key: 'AGENT_HANDOFF_SCHEMA_VERSION', value: '1', unit: 'semver major', description: 'Версия схемы контракта передачи задач (agent-handoff.v1)' },
  { key: 'WORKER_RESULT_SCHEMA_VERSION', value: '1', unit: 'semver major', description: 'Версия схемы отчёта воркера (worker-result.v1)' },
  { key: 'TEAM_MAX_CYCLES_LIMIT', value: '1 – 4', unit: 'cycles', description: 'Ограниченный диапазон итераций командной оркестрации' },
  { key: 'SUBAGENT_MAX_PARALLEL', value: '32', unit: 'workers', description: 'Верхний предел параллельных воркеров в настройках субагентов' },
  { key: 'HOOK_TIMEOUT_RANGE_MS', value: '1 000 – 60 000', unit: 'ms', description: 'Допустимый таймаут выполнения серверных lifecycle hooks' },
  { key: 'CANONICAL_KNOWLEDGE_DIR', value: 'docs/knowledge/', unit: 'path', description: 'Каталог версионируемых регламентов и JSON-схем' },
  { key: 'INTELLIGENCE_ARCH_DIR', value: 'docs/intelligence-architecture/', unit: 'path', description: 'Каталог архитектурных спецификаций General Agent' },
];

type ReferenceEntryType = 'table' | 'term' | 'constant' | 'external';

type UnifiedReferenceEntry =
  | { kind: 'table'; id: string; item: ReferenceTableItem }
  | { kind: 'term'; id: string; item: TermEntry }
  | { kind: 'constant'; id: string; item: ConstantEntry }
  | { kind: 'external'; id: string; item: ExternalReference };

const KIND_LABELS: Record<ReferenceEntryType, string> = {
  table: 'Таблица',
  term: 'Термин',
  constant: 'Константа',
  external: 'Внешний источник',
};

export const DirectoriesPage: FC = () => {
  const [references, setReferences] = useState<ExternalReference[]>([]);
  const [draft, setDraft] = useState<ReferenceDraft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [externalModalOpen, setExternalModalOpen] = useState(false);
  const [tagsText, setTagsText] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | ReferenceEntryType>('all');
  const [secondaryFilter, setSecondaryFilter] = useState<string>('all');

  const [viewingItem, setViewingItem] = useState<Exclude<UnifiedReferenceEntry, { kind: 'external' }> | null>(null);

  const refreshReferences = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch('/api/external-references');
      const data = (await response.json()) as {
        ok?: boolean;
        references?: ExternalReference[];
        error?: string;
      };
      if (!response.ok || !data.ok || !Array.isArray(data.references)) {
        throw new Error(data.error || 'Не удалось загрузить внешние справочные материалы.');
      }
      setReferences(data.references);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить справочники.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshReferences();
  }, [refreshReferences]);

  const openCreateModal = () => {
    setDraft(EMPTY_DRAFT);
    setTagsText('');
    setEditingId(null);
    setExternalModalOpen(true);
  };

  const openEditModal = (reference: ExternalReference) => {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...values } = reference;
    setDraft(values);
    setTagsText(values.tags.join(', '));
    setEditingId(reference.id);
    setExternalModalOpen(true);
  };

  const submitReference = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const payload = {
        ...draft,
        tags: tagsText
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
      };
      const response = await apiFetch(
        editingId ? `/api/external-references/${encodeURIComponent(editingId)}` : '/api/external-references',
        {
          method: editingId ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось сохранить материал.');
      setExternalModalOpen(false);
      setDraft(EMPTY_DRAFT);
      setTagsText('');
      setEditingId(null);
      await refreshReferences();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить материал.');
    } finally {
      setSaving(false);
    }
  };

  const removeReference = async (id: string, title: string) => {
    const confirmed = await requestDeleteWarning({
      variant: 'simple',
      title: 'Удалить запись из справочника?',
      description: 'Внешний исследовательский материал будет удалён из локального каталога.',
      itemName: title,
    });
    if (!confirmed) return;
    try {
      const response = await apiFetch(`/api/external-references/${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || 'Не удалось удалить материал.');
      if (editingId === id) {
        setExternalModalOpen(false);
        setEditingId(null);
      }
      await refreshReferences();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось удалить материал.');
    }
  };

  const secondaryFilterOptions = useMemo(() => {
    const termCats = Array.from(new Set(DIRECTORY_TERMS.map((t) => t.category)));
    return [
      { value: 'all', label: 'Все статусы/темы' },
      { value: 'status:unreviewed', label: 'Внешние: Не изучено' },
      { value: 'status:reviewed', label: 'Внешние: Изучено' },
      { value: 'status:archived', label: 'Внешние: В архиве' },
      ...termCats.map((cat) => ({ value: `cat:${cat}`, label: `Термин: ${cat}` })),
    ];
  }, []);

  const allUnifiedItems = useMemo<UnifiedReferenceEntry[]>(() => {
    const tables: UnifiedReferenceEntry[] = REFERENCE_TABLES.map((item) => ({
      kind: 'table',
      id: `table:${item.id}`,
      item,
    }));
    const terms: UnifiedReferenceEntry[] = DIRECTORY_TERMS.map((item) => ({
      kind: 'term',
      id: `term:${item.term}`,
      item,
    }));
    const constants: UnifiedReferenceEntry[] = PROJECT_CONSTANTS.map((item) => ({
      kind: 'constant',
      id: `constant:${item.key}`,
      item,
    }));
    const externals: UnifiedReferenceEntry[] = references.map((item) => ({
      kind: 'external',
      id: `external:${item.id}`,
      item,
    }));
    return [...tables, ...terms, ...constants, ...externals];
  }, [references]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('ru-RU');
    return allUnifiedItems.filter((entry) => {
      if (typeFilter !== 'all' && entry.kind !== typeFilter) return false;
      if (secondaryFilter.startsWith('status:')) {
        const expectedStatus = secondaryFilter.slice('status:'.length);
        if (entry.kind !== 'external' || entry.item.status !== expectedStatus) return false;
      } else if (secondaryFilter.startsWith('cat:')) {
        const expectedCat = secondaryFilter.slice('cat:'.length);
        if (entry.kind !== 'term' || entry.item.category !== expectedCat) return false;
      }
      if (!q) return true;

      if (entry.kind === 'table') {
        const hay = [
          entry.item.title,
          entry.item.subtitle,
          ...entry.item.rows.map((r) => `${r.code} ${r.title} ${r.scope} ${r.notes}`),
        ]
          .join(' ')
          .toLocaleLowerCase('ru-RU');
        return hay.includes(q);
      }
      if (entry.kind === 'term') {
        return [entry.item.term, entry.item.category, entry.item.definition, entry.item.source]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      if (entry.kind === 'constant') {
        return [entry.item.key, entry.item.value, entry.item.unit, entry.item.description]
          .join(' ')
          .toLocaleLowerCase('ru-RU')
          .includes(q);
      }
      return [
        entry.item.title,
        entry.item.sourceTitle,
        entry.item.sourceUrl,
        entry.item.summary,
        entry.item.tags.join(' '),
      ]
        .join(' ')
        .toLocaleLowerCase('ru-RU')
        .includes(q);
    });
  }, [allUnifiedItems, searchQuery, secondaryFilter, typeFilter]);

  return (
    <AIResourcePageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'refresh-directories',
            label: 'Обновить',
            icon: <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />,
            onClick: () => void refreshReferences(),
            disabled: loading,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <ClipboardList className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">References</h1>
        </div>
      </PageHeader>
      <PageContent scrollable contentClassName="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              Таблиц: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{REFERENCE_TABLES.length}</strong>
            </span>
            <span>
              Терминов: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{DIRECTORY_TERMS.length}</strong>
            </span>
            <span>
              Констант: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{PROJECT_CONSTANTS.length}</strong>
            </span>
            <span>
              Внешних материалов:{' '}
              <strong className="font-medium text-zinc-700 dark:text-zinc-200">{references.length}</strong>
            </span>
          </div>
          <span>Показано: {filteredItems.length}</span>
        </div>

        <UniversalListToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Поиск по таблицам, терминам, константам и внешним источникам…"
          searchAriaLabel="Поиск по справочникам"
          filters={[
            {
              id: 'references-type',
              ariaLabel: 'Фильтр по типу записи',
              value: typeFilter,
              onChange: (val) => setTypeFilter(val as typeof typeFilter),
              options: [
                { value: 'all', label: 'Все типы' },
                { value: 'table', label: 'Таблицы' },
                { value: 'term', label: 'Термины' },
                { value: 'constant', label: 'Константы' },
                { value: 'external', label: 'Внешние источники' },
              ],
            },
            {
              id: 'references-secondary',
              ariaLabel: 'Фильтр по категории или статусу',
              value: secondaryFilter,
              onChange: setSecondaryFilter,
              options: secondaryFilterOptions,
            },
          ]}
          addAction={{
            label: 'ДОБАВИТЬ',
            onClick: openCreateModal,
            ariaLabel: 'Добавить внешний материал',
          }}
        />

        <UniversalListStateView
          loading={loading && typeFilter === 'external'}
          loadingText="Загрузка внешних справочных материалов…"
          error={error}
          onRetry={() => void refreshReferences()}
          totalCount={typeFilter === 'external' ? references.length : allUnifiedItems.length}
          filteredCount={filteredItems.length}
          hasSearch={Boolean(searchQuery.trim())}
          hasActiveFilters={typeFilter !== 'all' || secondaryFilter !== 'all'}
          onResetSearch={() => setSearchQuery('')}
          onResetFilters={() => {
            setTypeFilter('all');
            setSecondaryFilter('all');
          }}
          emptyIcon={<ClipboardList className="h-8 w-8 text-zinc-400" />}
          emptyTitle="Записей пока нет"
          emptyDescription="Добавьте внешний исследовательский материал в справочник или сбросьте фильтр."
        >
          {filteredItems.map((entry) => {
            if (entry.kind === 'table') {
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<Table2 className="h-4 w-4" aria-hidden="true" />}
                  title={entry.item.title}
                  badges={
                    <>
                      <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:border-blue-900/50 dark:bg-blue-950/40 dark:text-blue-300">
                        {KIND_LABELS.table}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400 tabular-nums">
                        {entry.item.rows.length} поз.
                      </span>
                    </>
                  }
                  subtitle={entry.item.subtitle}
                  meta={<span className="font-mono">{entry.item.columns.join(' · ')}</span>}
                  onOpen={() => setViewingItem(entry)}
                  openAriaLabel={`Открыть таблицу ${entry.item.title}`}
                  actions={
                    <button
                      type="button"
                      onClick={() => setViewingItem(entry)}
                      className="h-7 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                    >
                      Таблица
                    </button>
                  }
                />
              );
            }

            if (entry.kind === 'term') {
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<BookOpen className="h-4 w-4" aria-hidden="true" />}
                  title={entry.item.term}
                  badges={
                    <>
                      <span className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[10px] font-medium text-violet-700 dark:border-violet-900/50 dark:bg-violet-950/40 dark:text-violet-300">
                        {KIND_LABELS.term}
                      </span>
                      <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        {entry.item.category}
                      </span>
                    </>
                  }
                  subtitle={entry.item.definition}
                  meta={<span className="font-mono">{entry.item.source}</span>}
                  onOpen={() => setViewingItem(entry)}
                  openAriaLabel={`Открыть термин ${entry.item.term}`}
                />
              );
            }

            if (entry.kind === 'constant') {
              return (
                <UniversalListCard
                  key={entry.id}
                  icon={<Hash className="h-4 w-4" aria-hidden="true" />}
                  title={entry.item.key}
                  badges={
                    <>
                      <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
                        {KIND_LABELS.constant}
                      </span>
                      <span className="font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                        {entry.item.value}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400">{entry.item.unit}</span>
                    </>
                  }
                  subtitle={entry.item.description}
                  onOpen={() => setViewingItem(entry)}
                  openAriaLabel={`Открыть константу ${entry.item.key}`}
                />
              );
            }

            const reference = entry.item;
            return (
              <UniversalListCard
                key={entry.id}
                icon={<ExternalLink className="h-4 w-4" aria-hidden="true" />}
                title={reference.title}
                badges={
                  <>
                    <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                      {SOURCE_LABELS[reference.sourceType]}
                    </span>
                    <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300">
                      {STATUS_LABELS[reference.status]}
                    </span>
                  </>
                }
                subtitle={reference.summary || reference.sourceTitle || reference.sourceUrl}
                meta={
                  <>
                    <span className="tabular-nums">{reference.collectedAt.slice(0, 10)}</span>
                    <span className="truncate font-mono">{reference.sourceUrl}</span>
                    {reference.tags.map((tag) => (
                      <span key={tag} className="font-mono">
                        #{tag}
                      </span>
                    ))}
                  </>
                }
                onOpen={() => openEditModal(reference)}
                openAriaLabel={`Редактировать источник ${reference.title}`}
                actions={
                  <div className="flex items-center gap-1.5">
                    <a
                      href={reference.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40 whitespace-nowrap"
                    >
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      Источник
                    </a>
                    <button
                      type="button"
                      onClick={() => openEditModal(reference)}
                      className="h-7 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                    >
                      Изменить
                    </button>
                  </div>
                }
                onDelete={() => void removeReference(reference.id, reference.title)}
                deleteAriaLabel={`Удалить материал ${reference.title}`}
                deleteTitle="Удалить материал"
              />
            );
          })}
        </UniversalListStateView>
      </PageContent>

      {/* Модальное окно просмотра таблиц / терминов / констант */}
      <UniversalModal
        open={Boolean(viewingItem)}
        onClose={() => setViewingItem(null)}
        title={
          viewingItem?.kind === 'table'
            ? viewingItem.item.title
            : viewingItem?.kind === 'term'
              ? viewingItem.item.term
              : viewingItem?.kind === 'constant'
                ? viewingItem.item.key
                : ''
        }
        subtitle={
          viewingItem?.kind === 'table'
            ? viewingItem.item.subtitle
            : viewingItem?.kind === 'term'
              ? `${viewingItem.item.category} · ${viewingItem.item.source}`
              : viewingItem?.kind === 'constant'
                ? `Единица измерения: ${viewingItem.item.unit}`
                : undefined
        }
        maxWidthClass={viewingItem?.kind === 'table' ? 'max-w-4xl' : 'max-w-lg'}
      >
        {viewingItem?.kind === 'table' && (
          <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
            <table className="w-full min-w-[600px] text-left text-xs">
              <thead className="bg-zinc-50 text-[11px] uppercase tracking-wide text-zinc-500 dark:bg-zinc-900/70 dark:text-zinc-400">
                <tr>
                  {viewingItem.item.columns.map((col) => (
                    <th key={col} className="px-3 py-2 font-semibold">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                {viewingItem.item.rows.map((row) => (
                  <tr key={row.code}>
                    <td className="px-3 py-2.5 font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                      {row.code}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-blue-700 dark:text-blue-400 whitespace-nowrap tabular-nums">
                      {row.title}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-600 dark:text-zinc-300 whitespace-nowrap">
                      {row.scope}
                    </td>
                    <td className="px-3 py-2.5 text-zinc-600 dark:text-zinc-400">{row.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {viewingItem?.kind === 'term' && (
          <p className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            {viewingItem.item.definition}
          </p>
        )}
        {viewingItem?.kind === 'constant' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 font-mono text-sm font-semibold text-emerald-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-emerald-400">
              {viewingItem.item.value}
            </div>
            <p className="text-zinc-600 dark:text-zinc-300">{viewingItem.item.description}</p>
          </div>
        )}
      </UniversalModal>

      {/* Модальное окно создания / редактирования внешнего справочника */}
      <UniversalModal
        open={externalModalOpen}
        onClose={() => {
          setExternalModalOpen(false);
          setEditingId(null);
        }}
        title={editingId ? 'Редактирование внешнего материала' : 'Добавить внешний материал'}
        subtitle="Исследовательские источники («КАК У ДРУГИХ») не входят в исполняемые регламенты."
        maxWidthClass="max-w-2xl"
      >
        <form onSubmit={submitReference} className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Название проекта / системы *
              <input
                required
                maxLength={200}
                value={draft.title}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 outline-none focus:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Ссылка на источник *
              <input
                required
                type="url"
                maxLength={2048}
                value={draft.sourceUrl}
                onChange={(event) => setDraft({ ...draft, sourceUrl: event.target.value })}
                placeholder="https://…"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 outline-none focus:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Источник
              <input
                maxLength={200}
                value={draft.sourceTitle}
                onChange={(event) => setDraft({ ...draft, sourceTitle: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 outline-none focus:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Тип источника
              <select
                value={draft.sourceType}
                onChange={(event) => setDraft({ ...draft, sourceType: event.target.value as ReferenceSourceType })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              >
                {Object.entries(SOURCE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Дата сбора
              <input
                type="date"
                value={draft.collectedAt.slice(0, 10)}
                onChange={(event) => setDraft({ ...draft, collectedAt: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Статус изучения
              <select
                value={draft.status}
                onChange={(event) => setDraft({ ...draft, status: event.target.value as ReferenceStatus })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              >
                {Object.entries(STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            Краткое описание
            <textarea
              rows={3}
              maxLength={20000}
              value={draft.summary}
              onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
              className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
            />
          </label>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Теги через запятую
              <input
                value={tagsText}
                onChange={(event) => setTagsText(event.target.value)}
                placeholder="agents, workflow, tools"
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              Заметки
              <input
                value={draft.notes}
                onChange={(event) => setDraft({ ...draft, notes: event.target.value })}
                className="h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setExternalModalOpen(false)}
              className="h-9 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              {saving ? 'Сохранение…' : editingId ? 'Сохранить изменения' : 'Добавить в справочник'}
            </button>
          </div>
        </form>
      </UniversalModal>
    </AIResourcePageLayout>
  );
};
