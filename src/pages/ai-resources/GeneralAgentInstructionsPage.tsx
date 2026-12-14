import React, { useMemo, useState } from 'react';
import { Bot, Flame, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import {
  CRITICAL_GOD_MODE_RULES,
  GENERAL_AGENT_AUTHORITY_META,
} from '../../data/generalAgentModes';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { GeneralAgentAuthorityMode } from '../../types/onecore';
import { cn } from '../../utils/cn';

const AVAILABLE_CAPABILITIES = [
  'list_files',
  'read_file',
  'search_code',
  'read_knowledge',
  'write_file',
] as const;

type RiskFilter = 'all' | 'critical' | 'high';
type SubagentFilter = 'all' | 'readonly' | 'writable' | 'agent' | 'manual';

export const GeneralAgentInstructionsPage: React.FC = () => {
  const {
    generalAgentConfig,
    setGeneralAgentAuthorityMode,
    openProfiModal,
    deactivateProfiMode,
    createCustomSubagent,
    deleteCustomSubagent,
  } = useOneCoreStore();

  const [generalAgentSaveStatus, setGeneralAgentSaveStatus] = useState<string | null>(null);
  const [ruleSearch, setRuleSearch] = useState('');
  const [riskFilter, setRiskFilter] = useState<RiskFilter>('all');

  const [subSearch, setSubSearch] = useState('');
  const [subFilter, setSubFilter] = useState<SubagentFilter>('all');
  const [createOpen, setCreateOpen] = useState(false);

  const [subName, setSubName] = useState('');
  const [subPurpose, setSubPurpose] = useState('');
  const [subInstructions, setSubInstructions] = useState('');
  const [subCaps, setSubCaps] = useState<string[]>([
    'list_files',
    'read_file',
    'search_code',
    'read_knowledge',
  ]);
  const [subReadOnly, setSubReadOnly] = useState(true);

  const authorityMode: GeneralAgentAuthorityMode = generalAgentConfig.authorityMode ?? 'god';
  const customSubagents = generalAgentConfig.customSubagents ?? [];

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    return CRITICAL_GOD_MODE_RULES.filter((rule) => {
      if (riskFilter !== 'all' && rule.riskLevel !== riskFilter) return false;
      if (!q) return true;
      return `${rule.titleRu} ${rule.descriptionRu} ${rule.examples.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [ruleSearch, riskFilter]);

  const filteredSubagents = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    return customSubagents.filter((item) => {
      if (subFilter === 'readonly' && !item.readOnly) return false;
      if (subFilter === 'writable' && item.readOnly) return false;
      if (subFilter === 'agent' && item.createdBy !== 'general-agent') return false;
      if (subFilter === 'manual' && item.createdBy === 'general-agent') return false;
      if (!q) return true;
      return `${item.name} ${item.purpose} ${item.instructions} ${item.allowedCapabilities.join(' ')}`
        .toLowerCase()
        .includes(q);
    });
  }, [customSubagents, subSearch, subFilter]);

  const handleAuthoritySelect = async (mode: GeneralAgentAuthorityMode) => {
    if (mode === 'profi') {
      if (authorityMode === 'profi') return;
      openProfiModal();
      return;
    }
    const result = await setGeneralAgentAuthorityMode(mode);
    setGeneralAgentSaveStatus(
      result.ok
        ? `Активен режим ${GENERAL_AGENT_AUTHORITY_META[mode].shortLabel}.`
        : result.error || 'Не удалось переключить режим.',
    );
  };

  const handleToggleCap = (cap: string) => {
    setSubCaps((prev) =>
      prev.includes(cap) ? prev.filter((item) => item !== cap) : [...prev, cap],
    );
  };

  const handleCreateSubagent = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!subName.trim() || !subPurpose.trim() || !subInstructions.trim()) return;
    await createCustomSubagent({
      name: subName,
      purpose: subPurpose,
      instructions: subInstructions,
      allowedCapabilities: subCaps,
      readOnly: subReadOnly,
    });
    setSubName('');
    setSubPurpose('');
    setSubInstructions('');
    setCreateOpen(false);
    setGeneralAgentSaveStatus('Кастомный субагент создан и сохранён.');
  };

  return (
    <div className="space-y-4">
      <section
        id="agent-authority-modes"
        className="min-w-0 space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Режим полномочий основного агента
            </h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Основной агент работает без навязанной роли: свободно открывает и читает файлы, конструирует субагентов с правами и задачами. В режиме EXPERT любое действие из списка краха ставится на паузу до вашего подтверждения.
            </p>
          </div>
          {authorityMode === 'profi' && (
            <button
              type="button"
              onClick={() => void deactivateProfiMode('god')}
              className="h-8 rounded-lg border border-rose-500/50 bg-rose-500/10 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 dark:text-rose-300 whitespace-nowrap"
            >
              Отключить PROFI (вернуть EXPERT)
            </button>
          )}
        </div>

        {generalAgentSaveStatus && (
          <p role="status" className="text-xs text-zinc-600 dark:text-zinc-400">
            {generalAgentSaveStatus}
          </p>
        )}

        <div className="space-y-2">
          {(['standard', 'god', 'profi'] as const).map((mode) => {
            const meta = GENERAL_AGENT_AUTHORITY_META[mode];
            const active = authorityMode === mode;
            return (
              <UniversalListCard
                key={mode}
                icon={
                  mode === 'profi' ? (
                    <Flame className="h-4 w-4 text-rose-500" />
                  ) : mode === 'god' ? (
                    <ShieldAlert className="h-4 w-4 text-amber-500" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 text-blue-500" />
                  )
                }
                selected={active}
                title={meta.label}
                badges={
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold',
                      active
                        ? 'bg-blue-600 text-white'
                        : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400',
                    )}
                  >
                    {active ? 'АКТИВЕН' : 'ВЫБРАТЬ'}
                  </span>
                }
                subtitle={meta.summaryRu}
                onOpen={() => void handleAuthoritySelect(mode)}
                openAriaLabel={`Выбрать режим ${meta.label}`}
              />
            );
          })}
        </div>

        {authorityMode === 'profi' && generalAgentConfig.profiActivation && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-800 dark:text-rose-200">
            PROFI активирован: {new Date(generalAgentConfig.profiActivation.activatedAt).toLocaleString('ru-RU')} · контрольная фраза и отказ от ответственности разработчика подтверждены.
          </div>
        )}

        <div className="space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Список угроз краха (Стоп-контроль режима EXPERT)
            </h3>
            <span className="font-mono text-[10px] text-zinc-500">
              {CRITICAL_GOD_MODE_RULES.length} правил
            </span>
          </div>

          <UniversalListToolbar
            searchValue={ruleSearch}
            onSearchChange={setRuleSearch}
            searchPlaceholder="Поиск по правилам стоп-контроля и примерам…"
            searchAriaLabel="Поиск по списку угроз краха"
            filters={[
              {
                id: 'god-mode-risk-filter',
                ariaLabel: 'Уровень риска',
                value: riskFilter,
                onChange: (val) => setRiskFilter(val as RiskFilter),
                options: [
                  { value: 'all', label: 'Все уровни риска' },
                  { value: 'critical', label: 'Critical' },
                  { value: 'high', label: 'High' },
                ],
              },
            ]}
          />

          <UniversalListStateView
            totalCount={CRITICAL_GOD_MODE_RULES.length}
            filteredCount={filteredRules.length}
            hasSearch={Boolean(ruleSearch.trim())}
            hasActiveFilters={riskFilter !== 'all'}
            emptyIcon={<ShieldAlert className="h-7 w-7 text-zinc-400" />}
            emptyTitle="Правила стоп-контроля не заданы"
            onResetSearch={() => setRuleSearch('')}
            onResetFilters={() => setRiskFilter('all')}
          >
            <div className="space-y-2">
              {filteredRules.map((rule) => (
                <UniversalListCard
                  key={rule.id}
                  icon={
                    <ShieldAlert
                      className={cn(
                        'h-4 w-4',
                        rule.riskLevel === 'critical' ? 'text-rose-500' : 'text-amber-500',
                      )}
                    />
                  }
                  title={rule.titleRu}
                  badges={
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase',
                        rule.riskLevel === 'critical'
                          ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                          : 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
                      )}
                    >
                      {rule.riskLevel}
                    </span>
                  }
                  subtitle={rule.descriptionRu}
                  meta={
                    <div className="flex flex-wrap gap-1">
                      {rule.examples.slice(0, 4).map((ex) => (
                        <code
                          key={ex}
                          className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                        >
                          {ex}
                        </code>
                      ))}
                    </div>
                  }
                />
              ))}
            </div>
          </UniversalListStateView>
        </div>
      </section>

      <section
        id="agent-custom-subagents"
        className="min-w-0 space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              <Bot className="h-4 w-4 text-blue-500" />
              Кастомные субагенты Основного агента ({customSubagents.length})
            </h2>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Субагенты, созданные самим Основным агентом через create_custom_subagent или добавленные вручную с точными правами и инструкциями.
            </p>
          </div>
        </div>

        <UniversalListToolbar
          searchValue={subSearch}
          onSearchChange={setSubSearch}
          searchPlaceholder="Поиск по имени, назначению, инструкциям и правам…"
          searchAriaLabel="Поиск по кастомным субагентам"
          filters={[
            {
              id: 'custom-subagent-filter',
              ariaLabel: 'Фильтр субагентов',
              value: subFilter,
              onChange: (val) => setSubFilter(val as SubagentFilter),
              options: [
                { value: 'all', label: 'Все субагенты' },
                { value: 'readonly', label: 'Только чтение' },
                { value: 'writable', label: 'С записью файлов' },
                { value: 'agent', label: 'Создан агентом' },
                { value: 'manual', label: 'Создан вручную' },
              ],
            },
          ]}
          addAction={{
            label: 'ДОБАВИТЬ',
            onClick: () => setCreateOpen(true),
            ariaLabel: 'Создать кастомного субагента',
          }}
        />

        <UniversalListStateView
          totalCount={customSubagents.length}
          filteredCount={filteredSubagents.length}
          hasSearch={Boolean(subSearch.trim())}
          hasActiveFilters={subFilter !== 'all'}
          emptyIcon={<Bot className="h-8 w-8 text-zinc-400" />}
          emptyTitle="Пока нет кастомных субагентов"
          emptyDescription="Основной агент может создать их автоматически под задачу в чате или вы можете добавить нового субагента кнопкой «+ ДОБАВИТЬ»."
          onResetSearch={() => setSubSearch('')}
          onResetFilters={() => setSubFilter('all')}
        >
          <div className="space-y-2.5">
            {filteredSubagents.map((item) => (
              <UniversalListCard
                key={item.id}
                icon={<Bot className="h-4 w-4 text-blue-500" />}
                title={item.name}
                badges={
                  <>
                    <span className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                      {item.createdBy === 'general-agent' ? 'создан агентом' : 'создан вручную'}
                    </span>
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[10px]',
                        item.readOnly
                          ? 'bg-zinc-200/60 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                          : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
                      )}
                    >
                      {item.readOnly ? 'read-only' : 'запись файлов'}
                    </span>
                  </>
                }
                subtitle={
                  <div className="space-y-1">
                    <div>{item.purpose}</div>
                    <p className="rounded border border-zinc-200/70 bg-zinc-50 p-2 text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
                      {item.instructions}
                    </p>
                  </div>
                }
                meta={
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.allowedCapabilities.map((cap) => (
                      <code
                        key={cap}
                        className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300"
                      >
                        {cap}
                      </code>
                    ))}
                    {item.lastResultSummary && (
                      <span className="text-[10.5px] text-zinc-500">
                        · Итог: {item.lastResultSummary}
                      </span>
                    )}
                  </div>
                }
                onDelete={() => void deleteCustomSubagent(item.id)}
                deleteAriaLabel={`Удалить субагента ${item.name}`}
              />
            ))}
          </div>
        </UniversalListStateView>

        <UniversalModal
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          title="Добавить кастомного субагента"
          subtitle="Укажите специализацию, инструкции и точный набор разрешений."
          footer={
            <>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="h-8 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Отмена
              </button>
              <button
                type="submit"
                form="create-custom-subagent-form"
                disabled={!subName.trim() || !subPurpose.trim() || !subInstructions.trim()}
                className="h-8 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-45"
              >
                Добавить субагента
              </button>
            </>
          }
        >
          <form
            id="create-custom-subagent-form"
            onSubmit={(e) => void handleCreateSubagent(e)}
            className="space-y-3"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                value={subName}
                onChange={(e) => setSubName(e.target.value)}
                placeholder="Имя субагента (например, RouteAuditor)"
                className="h-9 rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
              <input
                value={subPurpose}
                onChange={(e) => setSubPurpose(e.target.value)}
                placeholder="Назначение и зона ответственности"
                className="h-9 rounded-lg border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>
            <textarea
              rows={3}
              value={subInstructions}
              onChange={(e) => setSubInstructions(e.target.value)}
              placeholder="Точные указания, что и как должен проверить/выполнить субагент"
              className="w-full rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
            />
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Права:</span>
              {AVAILABLE_CAPABILITIES.map((cap) => (
                <label
                  key={cap}
                  className="inline-flex items-center gap-1 rounded border border-zinc-200 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
                >
                  <input
                    type="checkbox"
                    checked={subCaps.includes(cap)}
                    onChange={() => handleToggleCap(cap)}
                  />
                  <code className="font-mono text-[10px]">{cap}</code>
                </label>
              ))}
              <label className="ml-auto inline-flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={subReadOnly}
                  onChange={(e) => setSubReadOnly(e.target.checked)}
                />
                <span>Read-only</span>
              </label>
            </div>
          </form>
        </UniversalModal>
      </section>
    </div>
  );
};
