import React from 'react';
import { BookOpen, Brain, FileText, Layers3, ShieldCheck, Sparkles } from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { useOneCoreStore } from '../../store/useOneCoreStore';

interface ContextSourceCardProps {
  icon: React.ReactNode;
  title: string;
  description: string;
  value: string;
  detail: string;
}

const ContextSourceCard: React.FC<ContextSourceCardProps> = ({
  icon,
  title,
  description,
  value,
  detail,
}) => (
  <article className="min-w-0 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-[#111114]">
    <div className="flex items-start gap-3">
      <span className="mt-0.5 text-blue-600 dark:text-blue-400">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{title}</h2>
          <span className="font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">{value}</span>
        </div>
        <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">{description}</p>
        <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-500">{detail}</p>
      </div>
    </div>
  </article>
);

export const StarterContextPage: React.FC = () => {
  const generalAgentConfig = useOneCoreStore((state) => state.generalAgentConfig);
  const roles = useOneCoreStore((state) => state.roles);
  const enabledRoleIds = useOneCoreStore((state) => state.enabledRoleIds);
  const directives = useOneCoreStore((state) => state.directives);
  const memoryDocs = useOneCoreStore((state) => state.memoryDocs);
  const skills = useOneCoreStore((state) => state.skills);
  const projects = useOneCoreStore((state) => state.projects);
  const activeProjectId = useOneCoreStore((state) => state.activeProjectId);
  const files = useOneCoreStore((state) => state.files);

  const activeProject = projects.find((project) => project.id === activeProjectId);
  const activeDirectives = directives.filter((directive) => directive.enabled).length;
  const activeSkills = skills.filter((skill) => skill.enabled).length;
  const configuredInstructionParts = [
    generalAgentConfig.systemPrompt,
    generalAgentConfig.instructions,
    generalAgentConfig.behaviorSchema,
  ].filter((value) => value.trim().length > 0).length;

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
            <div className="flex items-start gap-3">
              <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-blue-600 dark:text-blue-400" />
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Источники стартового контекста</h2>
                <p className="mt-1 max-w-3xl text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  Здесь собраны существующие источники, из которых OneCoreAI формирует инструкции агента.
                  Страница пока показывает их фактическое состояние, не создавая отдельного хранилища или копий настроек.
                </p>
              </div>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <ContextSourceCard
              icon={<BookOpen className="h-4 w-4" />}
              title="Инструкции General Agent"
              description="Системный промпт, инструкции и схема поведения основного агента."
              value={`${configuredInstructionParts} / 3`}
              detail="Источник: generalAgentConfig. Настройки сохраняются в общих параметрах приложения."
            />
            <ContextSourceCard
              icon={<Layers3 className="h-4 w-4" />}
              title="Роли"
              description="Системные промпты ролей, включённых для текущего запуска."
              value={`${enabledRoleIds.length} / ${roles.length}`}
              detail="Источник: roles и enabledRoleIds."
            />
            <ContextSourceCard
              icon={<ShieldCheck className="h-4 w-4" />}
              title="Системные указания"
              description="Дополнительные правила, включаемые в системный контекст."
              value={`${activeDirectives} / ${directives.length}`}
              detail="Источник: directives. Учитываются только включённые правила."
            />
            <ContextSourceCard
              icon={<Brain className="h-4 w-4" />}
              title="Память"
              description="Документы памяти, доступные текущей сборке контекста."
              value={String(memoryDocs.length)}
              detail="Источник: memoryDocs."
            />
            <ContextSourceCard
              icon={<Sparkles className="h-4 w-4" />}
              title="Навыки"
              description="Содержимое активных навыков, добавляемое в системный контекст."
              value={`${activeSkills} / ${skills.length}`}
              detail="Источник: существующий каталог навыков."
            />
            <ContextSourceCard
              icon={<FileText className="h-4 w-4" />}
              title="Контекст проекта"
              description={activeProject ? `Активный проект: ${activeProject.name}.` : 'Проект сейчас не выбран.'}
              value={activeProject ? String(files.filter((file) => file.inContext).length) : '—'}
              detail={activeProject ? 'Число файлов, отмеченных для включения в контекст. Автоматическая загрузка файлов зависит от маршрута выполнения.' : 'Проектные сведения и файлы подключаются только при соответствующем сценарии.'}
            />
          </div>

          <section className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/70 p-4 dark:border-zinc-700 dark:bg-zinc-900/30">
            <h2 className="text-xs font-semibold text-zinc-800 dark:text-zinc-200">Следующий шаг: единый предпросмотр</h2>
            <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
              Предпросмотр будет подключён к той же функции сборки, которую использует реальный запуск агента.
              Пока здесь отображается инвентаризация источников, а не имитация итогового системного промпта.
            </p>
          </section>
        </div>
      </PageContent>
    </AIResourcePageLayout>
  );
};
