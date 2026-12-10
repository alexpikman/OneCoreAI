import React, { useMemo, useState } from 'react';
import { Brain, CheckCircle2, ShieldAlert } from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import {
  UniversalListCard,
  UniversalListStateView,
  UniversalListToolbar,
  UniversalModal,
} from '../../components/shared/UniversalList';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { AgentSkill } from '../../types/onecore';
import { cn } from '../../utils/cn';
import { requestDeleteWarning } from '../../utils/deleteWarning';
import { getPageUiTokens } from '../../utils/uiStyle';

function formatSkillTimestamp(value?: string): string {
  if (!value) return 'Не применялся';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('ru-RU');
}

function parseSkillMeta(skill: AgentSkill) {
  const versionMatch = skill.contentMarkdown.match(/^version:\s*([^\r\n]+)/m);
  const version = versionMatch?.[1]?.trim() || '1.0.0';
  const hasFrontmatter = /^---\s*[\r\n]+[\s\S]*?name:/m.test(skill.contentMarkdown);
  const trustLabel =
    skill.source === 'builtin'
      ? 'Доверенный (builtin)'
      : skill.source === 'learned'
        ? 'Автообученный (learned)'
        : 'Локальный (custom)';
  return {
    version,
    hasFrontmatter,
    verificationLabel: hasFrontmatter ? 'SKILL.md проверен' : 'Нужен frontmatter',
    trustLabel,
  };
}

export const SkillsDirectoryPage: React.FC = () => {
  const {
    uiStyle,
    skills,
    toggleSkill,
    addSkill,
    updateSkill,
    deleteSkill,
    incrementSkillUsage,
  } = useOneCoreStore();

  const tokens = getPageUiTokens(uiStyle);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | AgentSkill['category']>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'enabled' | AgentSkill['source']>('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [skillTitle, setSkillTitle] = useState('');
  const [skillCategory, setSkillCategory] = useState<AgentSkill['category']>('Разработка');
  const [skillTrigger, setSkillTrigger] = useState('');
  const [skillBody, setSkillBody] = useState('');

  const [activeSkillId, setActiveSkillId] = useState<string | null>(null);

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('ru-RU');
    return skills.filter((sk) => {
      if (categoryFilter !== 'all' && sk.category !== categoryFilter) return false;
      if (sourceFilter === 'enabled' && !sk.enabled) return false;
      if (
        sourceFilter !== 'all' &&
        sourceFilter !== 'enabled' &&
        sk.source !== sourceFilter
      ) {
        return false;
      }
      if (!q) return true;
      return [sk.title, sk.slug, sk.triggerHint, sk.contentMarkdown, sk.category]
        .join(' ')
        .toLocaleLowerCase('ru-RU')
        .includes(q);
    });
  }, [categoryFilter, searchQuery, skills, sourceFilter]);

  const activeSkill = useMemo(
    () => (activeSkillId ? skills.find((s) => s.id === activeSkillId) ?? null : null),
    [activeSkillId, skills],
  );
  const activeMeta = activeSkill ? parseSkillMeta(activeSkill) : null;

  const handleCreateSkill = (e: React.FormEvent) => {
    e.preventDefault();
    if (!skillTitle.trim()) return;
    addSkill({
      title: skillTitle.trim(),
      category: skillCategory,
      triggerHint: skillTrigger.trim() || 'Активируется при совпадении контекста задачи',
      contentMarkdown:
        skillBody.trim() ||
        `---\nname: ${skillTitle.trim().toLowerCase().replace(/[^a-z0-9]+/gi, '-')}\nversion: 1.0.0\n---\nИнструкция навыка: ${skillTitle.trim()}`,
      source: 'custom',
    });
    setSkillTitle('');
    setSkillTrigger('');
    setSkillBody('');
    setCreateOpen(false);
  };

  const handleDeleteSkill = async (skill: AgentSkill) => {
    const confirmed = await requestDeleteWarning({
      variant: 'simple',
      title: 'Удалить навык?',
      description: 'Навык будет удалён из пользовательской библиотеки.',
      itemName: skill.title,
    });
    if (confirmed) {
      deleteSkill(skill.id);
      if (activeSkillId === skill.id) {
        setActiveSkillId(null);
      }
    }
  };

  return (
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="min-w-0 flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Brain className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          <h1 className="text-xl font-semibold">Skills</h1>
        </div>
      </PageHeader>
      <PageContent scrollable contentClassName="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              Всего навыков: <strong className="font-medium text-zinc-700 dark:text-zinc-200">{skills.length}</strong>
            </span>
            <span>
              Подключено:{' '}
              <strong className="font-medium text-zinc-700 dark:text-zinc-200">
                {skills.filter((s) => s.enabled).length}
              </strong>
            </span>
            <span>
              Проверено:{' '}
              <strong className="font-medium text-zinc-700 dark:text-zinc-200">
                {skills.filter((s) => parseSkillMeta(s).hasFrontmatter).length}
              </strong>
            </span>
          </div>
          <span>Показано: {filteredSkills.length}</span>
        </div>

        <UniversalListToolbar
          searchValue={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Поиск навыков SKILL.md по названию, slug, триггеру или содержимому…"
          searchAriaLabel="Поиск навыков"
          filters={[
            {
              id: 'skills-category',
              ariaLabel: 'Фильтр категории навыка',
              value: categoryFilter,
              onChange: (val) => setCategoryFilter(val as typeof categoryFilter),
              options: [
                { value: 'all', label: 'Все категории' },
                { value: 'Разработка', label: 'Разработка' },
                { value: 'DevOps', label: 'DevOps' },
                { value: 'Исследование', label: 'Исследование' },
                { value: 'Автоматизация', label: 'Автоматизация' },
              ],
            },
            {
              id: 'skills-source',
              ariaLabel: 'Фильтр источника и активности навыка',
              value: sourceFilter,
              onChange: (val) => setSourceFilter(val as typeof sourceFilter),
              options: [
                { value: 'all', label: 'Все навыки' },
                { value: 'enabled', label: 'Только активные' },
                { value: 'builtin', label: 'Встроенные (builtin)' },
                { value: 'learned', label: 'Автообучение (learned)' },
                { value: 'custom', label: 'Пользовательские (custom)' },
              ],
            },
          ]}
          addAction={{
            label: 'ДОБАВИТЬ',
            onClick: () => setCreateOpen(true),
            ariaLabel: 'Создать навык',
          }}
        />

        <UniversalListStateView
          totalCount={skills.length}
          filteredCount={filteredSkills.length}
          hasSearch={Boolean(searchQuery.trim())}
          hasActiveFilters={categoryFilter !== 'all' || sourceFilter !== 'all'}
          onResetSearch={() => setSearchQuery('')}
          onResetFilters={() => {
            setCategoryFilter('all');
            setSourceFilter('all');
          }}
          emptyIcon={<Brain className="h-8 w-8 text-zinc-400" />}
          emptyTitle="Навыков пока нет"
          emptyDescription="Создайте новый навык SKILL.md, чтобы агенты применяли его в повторяющихся сценариях."
        >
          {filteredSkills.map((sk) => {
            const meta = parseSkillMeta(sk);
            return (
              <UniversalListCard
                key={sk.id}
                selected={activeSkillId === sk.id}
                icon={
                  meta.hasFrontmatter ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="h-4 w-4 text-amber-500" aria-hidden="true" />
                  )
                }
                title={sk.title}
                badges={
                  <>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {sk.slug}/SKILL.md · v{meta.version}
                    </span>
                    <span className="rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                      {sk.category}
                    </span>
                    <span
                      className={cn(
                        'rounded border px-1.5 py-0.5 text-[10px] font-medium',
                        meta.hasFrontmatter
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
                          : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300',
                      )}
                    >
                      {meta.verificationLabel}
                    </span>
                  </>
                }
                subtitle={sk.triggerHint}
                meta={
                  <>
                    <span>{meta.trustLabel}</span>
                    <span className="tabular-nums">Применений: {sk.usageCount}x</span>
                    <span className="tabular-nums">{formatSkillTimestamp(sk.updatedAt)}</span>
                  </>
                }
                onOpen={() => setActiveSkillId(sk.id)}
                openAriaLabel={`Открыть навык ${sk.title}`}
                actions={
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => toggleSkill(sk.id)}
                      aria-pressed={sk.enabled}
                      className={cn(
                        'h-7 rounded-md px-2.5 text-[11px] font-medium transition-colors whitespace-nowrap',
                        sk.enabled
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'bg-zinc-100 text-zinc-600 hover:bg-blue-100 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-300',
                      )}
                    >
                      {sk.enabled ? 'Вкл' : 'Выкл'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveSkillId(sk.id)}
                      className="h-7 rounded-md bg-zinc-100 px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-blue-50 hover:text-blue-700 dark:bg-zinc-800 dark:text-zinc-200 whitespace-nowrap"
                    >
                      Открыть
                    </button>
                  </div>
                }
                onDelete={sk.source !== 'builtin' ? () => void handleDeleteSkill(sk) : undefined}
                deleteAriaLabel={`Удалить навык ${sk.title}`}
                deleteTitle="Удалить навык"
              />
            );
          })}
        </UniversalListStateView>
      </PageContent>

      {/* Модальное окно создания навыка */}
      <UniversalModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Создать навык SKILL.md"
        subtitle="Формат YAML frontmatter (name, version) проверяется автоматически."
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleCreateSkill} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="sm:col-span-2 block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              <span>Название навыка *</span>
              <input
                type="text"
                required
                value={skillTitle}
                onChange={(e) => setSkillTitle(e.target.value)}
                placeholder="Например: Аудит API маршрутов"
                className={cn(
                  'h-9 w-full border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                  tokens.inputRadius,
                )}
              />
            </label>
            <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              <span>Категория</span>
              <select
                value={skillCategory}
                onChange={(e) => setSkillCategory(e.target.value as AgentSkill['category'])}
                className={cn(
                  'h-9 w-full border border-zinc-200 bg-white px-2 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                  tokens.inputRadius,
                )}
              >
                <option value="Разработка">Разработка</option>
                <option value="DevOps">DevOps</option>
                <option value="Исследование">Исследование</option>
                <option value="Автоматизация">Автоматизация</option>
              </select>
            </label>
          </div>
          <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            <span>Когда применять (триггер)</span>
            <input
              type="text"
              value={skillTrigger}
              onChange={(e) => setSkillTrigger(e.target.value)}
              placeholder="Когда пользователь просит проверить API…"
              className={cn(
                'h-9 w-full border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                tokens.inputRadius,
              )}
            />
          </label>
          <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
            <span>Содержимое SKILL.md</span>
            <textarea
              rows={7}
              value={skillBody}
              onChange={(e) => setSkillBody(e.target.value)}
              placeholder="Markdown-инструкция SKILL.md с YAML frontmatter…"
              className={cn(
                'w-full border border-zinc-200 bg-white p-2.5 font-mono text-xs text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                tokens.inputRadius,
              )}
            />
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className={cn('h-8 border border-zinc-200 px-3 text-xs dark:border-zinc-800', tokens.inputRadius)}
            >
              Отмена
            </button>
            <button
              type="submit"
              className={cn('h-8 px-4 text-xs font-medium', tokens.inputRadius, tokens.accentButton)}
            >
              Сохранить в библиотеку
            </button>
          </div>
        </form>
      </UniversalModal>

      {/* Модальное окно просмотра / проверки / редактирования навыка */}
      <UniversalModal
        open={Boolean(activeSkill && activeMeta)}
        onClose={() => setActiveSkillId(null)}
        title={activeSkill?.title ?? 'Навык'}
        subtitle={
          activeSkill && activeMeta
            ? `${activeSkill.slug}/SKILL.md · v${activeMeta.version} · ${activeMeta.trustLabel}`
            : undefined
        }
        maxWidthClass="max-w-3xl"
        footer={
          activeSkill && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleSkill(activeSkill.id)}
                  className={cn(
                    'h-8 rounded-lg border px-3 text-xs font-medium whitespace-nowrap transition-colors',
                    activeSkill.enabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-zinc-200 text-zinc-700 dark:border-zinc-700 dark:text-zinc-300',
                  )}
                >
                  {activeSkill.enabled ? 'Подключён к контексту' : 'Подключить навык'}
                </button>
                <button
                  type="button"
                  onClick={() => incrementSkillUsage(activeSkill.id)}
                  className="h-8 rounded-lg border border-zinc-200 px-3 text-xs text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
                >
                  Отметить применение ({activeSkill.usageCount}x)
                </button>
              </div>
              {activeSkill.source !== 'builtin' && (
                <button
                  type="button"
                  onClick={() => void handleDeleteSkill(activeSkill)}
                  className="h-8 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300 whitespace-nowrap"
                >
                  Удалить навык
                </button>
              )}
            </div>
          )
        }
      >
        {activeSkill && activeMeta && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="text-[10px] text-zinc-500">Frontmatter (name:)</div>
                <div
                  className={
                    activeMeta.hasFrontmatter
                      ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                      : 'font-semibold text-amber-600 dark:text-amber-400'
                  }
                >
                  {activeMeta.hasFrontmatter ? 'Валиден' : 'Отсутствует'}
                </div>
              </div>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="text-[10px] text-zinc-500">Категория и доверие</div>
                <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                  {activeSkill.category} · {activeMeta.trustLabel}
                </div>
              </div>
              <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="text-[10px] text-zinc-500">Последнее применение</div>
                <div className="font-medium text-zinc-800 dark:text-zinc-200">
                  {formatSkillTimestamp(activeSkill.updatedAt)}
                </div>
              </div>
            </div>

            <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              <span>Триггер активации</span>
              <input
                type="text"
                value={activeSkill.triggerHint}
                onChange={(e) => updateSkill(activeSkill.id, { triggerHint: e.target.value })}
                className={cn(
                  'h-9 w-full border border-zinc-200 bg-zinc-50 px-3 text-xs text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
                  tokens.inputRadius,
                )}
              />
            </label>

            <label className="block space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
              <span>Инструкция SKILL.md</span>
              <textarea
                rows={12}
                value={activeSkill.contentMarkdown}
                onChange={(e) => updateSkill(activeSkill.id, { contentMarkdown: e.target.value })}
                className={cn(
                  'w-full border border-zinc-200 bg-zinc-50 p-3 font-mono text-xs leading-relaxed text-zinc-800 outline-none focus:border-blue-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200',
                  tokens.inputRadius,
                )}
              />
            </label>
          </div>
        )}
      </UniversalModal>
    </AIResourcePageLayout>
  );
};
