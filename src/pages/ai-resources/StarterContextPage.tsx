import React, { useMemo, useState } from 'react';
import { BookOpen, Brain, FileText, Layers3, Save, ShieldCheck, Sparkles } from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { GENERAL_AGENT_SYSTEM_PROMPT } from '../../data/rolesAndRules';
import { PROJECT_AGENT_INSTRUCTIONS } from '../../data/projectAgentInstructions';
import { buildAgentSystemContext } from '../../utils/agentSystemContext';
import { estimateTextTokens } from '../../utils/tokenEstimator';

export const StarterContextPage: React.FC = () => {
  const generalAgentConfig = useOneCoreStore((state) => state.generalAgentConfig);
  const updateGeneralAgentConfig = useOneCoreStore((state) => state.updateGeneralAgentConfig);
  const roles = useOneCoreStore((state) => state.roles);
  const enabledRoleIds = useOneCoreStore((state) => state.enabledRoleIds);
  const toggleAgentRole = useOneCoreStore((state) => state.toggleAgentRole);
  const directives = useOneCoreStore((state) => state.directives);
  const toggleDirective = useOneCoreStore((state) => state.toggleDirective);
  const memoryDocs = useOneCoreStore((state) => state.memoryDocs);
  const updateMemoryDoc = useOneCoreStore((state) => state.updateMemoryDoc);
  const skills = useOneCoreStore((state) => state.skills);
  const toggleSkill = useOneCoreStore((state) => state.toggleSkill);
  const projects = useOneCoreStore((state) => state.projects);
  const activeProjectId = useOneCoreStore((state) => state.activeProjectId);
  const files = useOneCoreStore((state) => state.files);
  const projectWorkspace = useOneCoreStore((state) => state.projectWorkspace);
  const sessions = useOneCoreStore((state) => state.sessions);
  const activeSessionId = useOneCoreStore((state) => state.activeSessionId);
  const inferenceSettings = useOneCoreStore((state) => state.inferenceSettings);
  const tokenBudget = useOneCoreStore((state) => state.tokenBudget);
  const saveSettings = useOneCoreStore((state) => state.saveSettings);

  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const activeProject = projects.find((project) => project.id === activeProjectId);
  const activeDirectives = directives.filter((directive) => directive.enabled).length;
  const activeSkills = skills.filter((skill) => skill.enabled).length;
  const activeRole = roles.find((role) => enabledRoleIds.includes(role.id));

  const systemContext = useMemo(() => buildAgentSystemContext({
    baseSystemPrompt: GENERAL_AGENT_SYSTEM_PROMPT,
    generalAgentConfig,
    enabledRoles: roles.filter((role) => enabledRoleIds.includes(role.id)),
    directives,
    project: activeProject,
    projectAgentInstructions: PROJECT_AGENT_INSTRUCTIONS,
    projectWorkspace,
    projectFiles: files,
    memoryDocs,
    activeSkills: skills.filter((skill) => skill.enabled),
    useDirectGeneralChat: false,
    useGeneralToolRuntime: Boolean(activeProject),
  }), [
    generalAgentConfig,
    roles,
    enabledRoleIds,
    directives,
    activeProject,
    projectWorkspace,
    files,
    memoryDocs,
    skills,
  ]);
  const systemContextTokens = estimateTextTokens(systemContext);

  const activeSession = sessions.find((session) => session.id === activeSessionId);
  const lastTokenUsage = [...(activeSession?.messages ?? [])].reverse().find((message) => message.tokenUsage)?.tokenUsage;
  const hasProviderPromptUsage = lastTokenUsage?.source === 'provider' && lastTokenUsage.promptTokens !== null;
  const observedPromptTokens = hasProviderPromptUsage
    ? lastTokenUsage?.promptTokens ?? null
    : lastTokenUsage?.estimatedPromptTokens ?? null;
  const observedContextPercent = observedPromptTokens === null
    ? null
    : Math.round((observedPromptTokens / Math.max(1, inferenceSettings.contextSize)) * 100);
  const remainingAfterReserve = observedPromptTokens === null
    ? null
    : Math.max(0, inferenceSettings.contextSize - observedPromptTokens - tokenBudget.responseReserveTokens);

  const handleSave = async () => {
    const result = await saveSettings();
    setSaveStatus(result.ok ? 'Изменения стартового контекста сохранены.' : result.error || 'Не удалось сохранить изменения.');
  };

  const handleToggleDirective = (directiveId: string) => {
    toggleDirective(directiveId);
    setSaveStatus(null);
    void saveSettings();
  };

  return (
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Layers3 className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Стартовый контекст</h1>
        </div>
      </PageHeader>

      <PageContent>
        <div className="space-y-4 pb-6">
          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <BookOpen className="mt-0.5 h-5 w-5 shrink-0 text-blue-600 dark:text-blue-400" />
                <div>
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Базовые инструкции General Agent</h2>
                  <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                    Редактируются существующие настройки General Agent. Новое хранилище для инструкций не создаётся.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSave()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500"
              >
                <Save className="h-3.5 w-3.5" />
                Сохранить
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 xl:grid-cols-3">
              <label className="block min-w-0">
                <span className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Системный промпт</span>
                <textarea
                  rows={12}
                  value={generalAgentConfig.systemPrompt}
                  onChange={(event) => {
                    updateGeneralAgentConfig({ systemPrompt: event.target.value });
                    setSaveStatus(null);
                  }}
                  className="w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </label>
              <label className="block min-w-0">
                <span className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Инструкции</span>
                <textarea
                  rows={12}
                  value={generalAgentConfig.instructions}
                  onChange={(event) => {
                    updateGeneralAgentConfig({ instructions: event.target.value });
                    setSaveStatus(null);
                  }}
                  className="w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </label>
              <label className="block min-w-0">
                <span className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">Схема поведения</span>
                <textarea
                  rows={12}
                  value={generalAgentConfig.behaviorSchema}
                  onChange={(event) => {
                    updateGeneralAgentConfig({ behaviorSchema: event.target.value });
                    setSaveStatus(null);
                  }}
                  className="w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </label>
            </div>
            {saveStatus && <p role="status" className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">{saveStatus}</p>}
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <Layers3 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  Роль запуска
                </h2>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                  Выбор использует существующий механизм переключения роли. Одновременно активна одна роль либо основной агент.
                </p>
              </div>
              <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">{activeRole?.name ?? 'Основной агент'}</span>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                <input
                  type="radio"
                  name="starter-context-role"
                  checked={enabledRoleIds.length === 0}
                  onChange={() => {
                    if (enabledRoleIds.length > 0) toggleAgentRole(enabledRoleIds[0]);
                  }}
                  className="mt-0.5 accent-blue-600"
                />
                <span><strong className="block text-zinc-900 dark:text-zinc-100">Основной агент</strong><span className="text-zinc-500 dark:text-zinc-400">Без узкой роли</span></span>
              </label>
              {roles.map((role) => (
                <label key={role.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                  <input
                    type="radio"
                    name="starter-context-role"
                    checked={enabledRoleIds.includes(role.id)}
                    onChange={() => toggleAgentRole(role.id)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <span className="min-w-0">
                    <strong className="block text-zinc-900 dark:text-zinc-100">{role.name}</strong>
                    <span className="block text-zinc-500 dark:text-zinc-400">{role.tagline}</span>
                  </span>
                </label>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <ShieldCheck className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  Системные указания
                </h2>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">Включённые правила добавляются к системному контексту.</p>
              </div>
              <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">{activeDirectives} / {directives.length}</span>
            </div>
            <div className="mt-3 space-y-2">
              {directives.map((directive) => (
                <label key={directive.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                  <input
                    type="checkbox"
                    checked={directive.enabled}
                    onChange={() => handleToggleDirective(directive.id)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <span className="min-w-0 flex-1">
                    <strong className="block text-zinc-900 dark:text-zinc-100">{directive.title}</strong>
                    <span className="mt-0.5 block text-zinc-500 dark:text-zinc-400">{directive.instruction}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-zinc-500">{directive.category}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <Brain className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  Глобальная память
                </h2>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">Редактирование существующих документов памяти, передаваемых в системный контекст.</p>
              </div>
              <button type="button" onClick={() => void handleSave()} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white hover:bg-blue-500">
                <Save className="h-3.5 w-3.5" />
                Сохранить память
              </button>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-3 xl:grid-cols-3">
              {memoryDocs.map((doc) => (
                <label key={doc.key} className="block min-w-0">
                  <span className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300">{doc.filename} · {doc.title}</span>
                  <textarea
                    rows={9}
                    value={doc.content}
                    onChange={(event) => {
                      updateMemoryDoc(doc.key, event.target.value);
                      setSaveStatus(null);
                    }}
                    className="w-full resize-y rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                </label>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <Sparkles className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  Активные навыки
                </h2>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">Переключатели используют существующий Skill Registry.</p>
              </div>
              <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">{activeSkills} / {skills.length}</span>
            </div>
            <div className="mt-3 grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {skills.map((skill) => (
                <label key={skill.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-zinc-200 p-3 text-xs dark:border-zinc-800">
                  <input type="checkbox" checked={skill.enabled} onChange={() => toggleSkill(skill.id)} className="mt-0.5 accent-blue-600" />
                  <span className="min-w-0">
                    <strong className="block text-zinc-900 dark:text-zinc-100">{skill.title}</strong>
                    <span className="block text-zinc-500 dark:text-zinc-400">{skill.triggerHint}</span>
                  </span>
                </label>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  <Layers3 className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  Предпросмотр клиентского system context
                </h2>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                  Это точная строка systemContext из общей функции, которую вызывает реальный запуск агента. Выбран сценарий проектной задачи при наличии активного проекта.
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{systemContextTokens.toLocaleString('ru-RU')} токенов</div>
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">{systemContext.length.toLocaleString('ru-RU')} символов</div>
              </div>
            </div>
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-medium text-blue-600 dark:text-blue-400">Показать полный собранный контекст</summary>
              <pre className="mt-3 max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-[11px] leading-relaxed text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">{systemContext || 'Стартовый контекст пуст.'}</pre>
            </details>
            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Стартовый контекст · оценка</div>
                <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{systemContextTokens.toLocaleString('ru-RU')} токенов</div>
              </div>
              <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Последний запрос · prompt</div>
                <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{observedPromptTokens === null ? 'Нет данных' : `${observedPromptTokens.toLocaleString('ru-RU')} токенов`}</div>
                <div className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">{hasProviderPromptUsage ? 'Фактическое значение провайдера' : lastTokenUsage ? 'Оценка приложения' : 'Нет завершённого запроса с usage'}</div>
              </div>
              <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Окно модели</div>
                <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{inferenceSettings.contextSize.toLocaleString('ru-RU')} токенов</div>
                <div className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">{observedContextPercent === null ? 'Загрузка не рассчитана' : `Последний запрос: ${observedContextPercent}%`}</div>
              </div>
              <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Остаток после резерва ответа</div>
                <div className="mt-1 font-mono text-sm tabular-nums text-zinc-900 dark:text-zinc-100">{remainingAfterReserve === null ? 'Нет данных' : `${remainingAfterReserve.toLocaleString('ru-RU')} токенов`}</div>
                <div className="mt-1 text-[10px] text-zinc-500 dark:text-zinc-400">Резерв: {tokenBudget.responseReserveTokens.toLocaleString('ru-RU')}</div>
              </div>
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              История диалога, динамическая инструкция под конкретный запрос и схемы инструментов добавляются отдельно.
              При проектном запуске сервер также дополняет system message проверенным инвентарём файлов проекта,
              каталогом утверждённых знаний и инструкциями полномочий/безопасности. Эти динамические серверные слои здесь не имитируются.
            </p>
          </section>

          <section className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 p-4 dark:border-zinc-700 dark:bg-zinc-900/30">
            <h2 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Командная оркестрация</h2>
            <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              Командный runtime получает базовые инструкции General Agent и включённые системные указания.
              Специалисты дополнительно получают собственные ролевые контракты и изолированный контекст задачи.
              Глобальная память и список включённых здесь UI-навыков автоматически всем Worker не копируются.
            </p>
          </section>

          <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-[#111114]">
            <div className="flex items-start gap-3">
              <FileText className="mt-0.5 h-4 w-4 text-blue-600 dark:text-blue-400" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Контекст проекта</h2>
                  <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">{activeProject ? `${files.filter((file) => file.inContext).length} файлов отмечено` : 'Проект не выбран'}</span>
                </div>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                  {activeProject ? `Активный проект: ${activeProject.name}. Проектные сведения и файлы добавляются существующим runtime в зависимости от маршрута выполнения.` : 'Проектные сведения и файлы подключаются только при соответствующем сценарии.'}
                </p>
              </div>
            </div>
          </section>
        </div>
      </PageContent>
    </AIResourcePageLayout>
  );
};
