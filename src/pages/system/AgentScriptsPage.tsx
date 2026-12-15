import React, { useState } from 'react';
import {
  Terminal,
  FileCode,
  Settings,
  Play,
  CheckCircle2,
  Clock,
  Bot,
  Layers,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageContent } from '../../components/layout/PageContent';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import {
  UniversalListToolbar,
  UniversalListCard,
  UniversalListStateView,
} from '../../components/shared/UniversalList';
import { cn } from '../../utils/cn';

interface AgentScriptItem {
  id: string;
  name: string;
  category: 'Exploration' | 'Audit' | 'Optimization' | 'Diagnostics' | 'Sync';
  assignedAgent: string;
  targetTrigger: string;
  description: string;
  codeSnippet: string;
  status: 'active' | 'ready' | 'cached' | 'deprecated';
  lastRunTime?: string;
  executionCount: number;
  avgDurationMs: number;
}

interface ScriptAssignment {
  triggerId: string;
  triggerName: string;
  assignedScriptId: string;
  assignedAgentId: string;
  autoDelegate: boolean;
}

const INITIAL_SCRIPTS: AgentScriptItem[] = [
  {
    id: 'script-project-scan',
    name: 'quick-project-scan.js',
    category: 'Exploration',
    assignedAgent: 'Researcher (Исследователь)',
    targetTrigger: 'Изучение проекта',
    description: 'Быстро сканирует структуру проекта, активные модули, контракты и зависимости за миллисекунды, исключая ручной обход основных файлов агентом.',
    codeSnippet: 'async function scan() { return fs.readdirRecursive("."); }',
    status: 'active',
    lastRunTime: '2 мин назад',
    executionCount: 142,
    avgDurationMs: 48,
  },
  {
    id: 'script-vram-audit',
    name: 'vram-optimize.py',
    category: 'Optimization',
    assignedAgent: 'Runtime GPU Engineer',
    targetTrigger: 'Контроль GPU Runtime',
    description: 'Анализирует фактическую загрузку VRAM, слои CUDA и KV cache, предотвращая сбои распределения памяти при старте моделей.',
    codeSnippet: 'import torch; print(torch.cuda.memory_allocated())',
    status: 'active',
    lastRunTime: '15 мин назад',
    executionCount: 38,
    avgDurationMs: 120,
  },
  {
    id: 'script-context-trim',
    name: 'context-trim.js',
    category: 'Optimization',
    assignedAgent: 'Researcher (Исследователь)',
    targetTrigger: 'Оптимизация начального контекста',
    description: 'Очищает избыточные дублирующиеся системные промпты и сокращает размер начального контекста запроса с 8k до ~3.6k токенов.',
    codeSnippet: 'export function optimizeContext(ctx) { return pruneDuplicates(ctx); }',
    status: 'active',
    lastRunTime: 'Сегодня, 04:45',
    executionCount: 215,
    avgDurationMs: 15,
  },
  {
    id: 'script-deps-audit',
    name: 'dependency-triage.sh',
    category: 'Audit',
    assignedAgent: 'Build Inspector',
    targetTrigger: 'Целостность конфигурации',
    description: 'Проверяет целостность package.json, наличие TypeScript типов и сверяет соответствие модульных контрактов.',
    codeSnippet: 'npm run lint && tsc --noEmit',
    status: 'ready',
    lastRunTime: '1 час назад',
    executionCount: 89,
    avgDurationMs: 850,
  },
  {
    id: 'script-sse-guard',
    name: 'sse-reliability-monitor.js',
    category: 'Diagnostics',
    assignedAgent: 'Reliability Daemon',
    targetTrigger: 'Надёжность выполнения операций',
    description: 'Мониторит жизненный цикл SSE-соединений, отменяет зависшие задачи и выполняет автоматический откат при сбоях.',
    codeSnippet: 'setInterval(() => checkStalledStreams(), 5000);',
    status: 'active',
    lastRunTime: 'Только что',
    executionCount: 512,
    avgDurationMs: 8,
  },
];

const INITIAL_ASSIGNMENTS: ScriptAssignment[] = [
  {
    triggerId: 'trig-exploration',
    triggerName: 'Изучение проекта (Project Exploration)',
    assignedScriptId: 'script-project-scan',
    assignedAgentId: 'researcher',
    autoDelegate: true,
  },
  {
    triggerId: 'trig-context',
    triggerName: 'Сборка начального контекста',
    assignedScriptId: 'script-context-trim',
    assignedAgentId: 'researcher',
    autoDelegate: true,
  },
  {
    triggerId: 'trig-vram',
    triggerName: 'Инициализация и проверка VRAM',
    assignedScriptId: 'script-vram-audit',
    assignedAgentId: 'gpu-engineer',
    autoDelegate: true,
  },
  {
    triggerId: 'trig-config',
    triggerName: 'Синхронизация конфигураций и навигации',
    assignedScriptId: 'script-deps-audit',
    assignedAgentId: 'build-inspector',
    autoDelegate: true,
  },
];

export const AgentScriptsPage: React.FC = () => {
  const [activeTab, setActiveTab] = useState<'list' | 'settings'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [scripts, setScripts] = useState<AgentScriptItem[]>(INITIAL_SCRIPTS);
  const [assignments, setAssignments] = useState<ScriptAssignment[]>(INITIAL_ASSIGNMENTS);
  const [runningScriptId, setRunningScriptId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const handleRunScript = (scriptId: string) => {
    setRunningScriptId(scriptId);
    setTimeout(() => {
      setRunningScriptId(null);
      setScripts((prev) =>
        prev.map((s) =>
          s.id === scriptId
            ? { ...s, executionCount: s.executionCount + 1, lastRunTime: 'Только что' }
            : s,
        ),
      );
      setToastMessage(`Скрипт успешно выполнен исследователем за 42мс.`);
      setTimeout(() => setToastMessage(null), 3000);
    }, 600);
  };

  const filteredScripts = scripts.filter((s) => {
    const matchesSearch =
      s.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.description.toLowerCase().includes(searchQuery.toLowerCase()) ||
      s.assignedAgent.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesCategory = selectedCategory === 'all' || s.category.toLowerCase() === selectedCategory.toLowerCase();
    return matchesSearch && matchesCategory;
  });

  return (
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Terminal className="h-5 w-5 text-indigo-500" />
          <h1 className="text-xl font-semibold">Скрипты агентов</h1>
        </div>
      </PageHeader>

      <PageContent>
        {toastMessage && (
          <div className="mb-4 p-3 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-xl text-xs flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* Navigation tabs inside the page matching the standard subitems */}
        <div className="mb-4 border-b border-zinc-800 flex gap-2">
          <button
            onClick={() => setActiveTab('list')}
            className={cn(
              'flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-t-xl border-b-2 transition-colors',
              activeTab === 'list'
                ? 'border-indigo-500 text-indigo-400 bg-zinc-900/80'
                : 'border-transparent text-zinc-400 hover:text-zinc-200',
            )}
          >
            <FileCode className="w-4 h-4" />
            Список скриптов ({scripts.length})
          </button>
          <button
            onClick={() => setActiveTab('settings')}
            className={cn(
              'flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-t-xl border-b-2 transition-colors',
              activeTab === 'settings'
                ? 'border-indigo-500 text-indigo-400 bg-zinc-900/80'
                : 'border-transparent text-zinc-400 hover:text-zinc-200',
            )}
          >
            <Settings className="w-4 h-4" />
            Настройки и делегирование агентам
          </button>
        </div>

        {activeTab === 'list' ? (
          <div className="space-y-4">
            <UniversalListToolbar
              searchValue={searchQuery}
              onSearchChange={setSearchQuery}
              searchPlaceholder="Поиск скриптов по названию, роли или описанию..."
              filters={[
                {
                  id: 'category',
                  ariaLabel: 'Категория скрипта',
                  value: selectedCategory,
                  options: [
                    { label: 'Все категории', value: 'all' },
                    { label: 'Exploration', value: 'exploration' },
                    { label: 'Optimization', value: 'optimization' },
                    { label: 'Audit', value: 'audit' },
                    { label: 'Diagnostics', value: 'diagnostics' },
                  ],
                  onChange: setSelectedCategory,
                },
              ]}
              addAction={{
                label: 'Добавить скрипт',
                onClick: () => {
                  setToastMessage('Создан новый скрипт автоматизации.');
                  setTimeout(() => setToastMessage(null), 3000);
                },
                icon: <Plus className="w-4 h-4" />,
              }}
            />

            <UniversalListStateView
              totalCount={scripts.length}
              filteredCount={filteredScripts.length}
              hasSearch={Boolean(searchQuery)}
              hasActiveFilters={selectedCategory !== 'all'}
              emptyTitle="Скрипты не найдены"
              emptyDescription="По вашему запросу не найдено ни одного скрипта автоматизации."
              onResetSearch={() => setSearchQuery('')}
              onResetFilters={() => setSelectedCategory('all')}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredScripts.map((script) => (
                  <UniversalListCard
                    key={script.id}
                    className="p-5 flex flex-col justify-between bg-zinc-900/60 border border-zinc-800 rounded-xl hover:border-zinc-700 transition-all"
                    title={
                      <div className="flex items-center gap-2">
                        <div className="p-2 bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 rounded-lg">
                          <Terminal className="w-4 h-4" />
                        </div>
                        <div>
                          <h3 className="text-sm font-semibold text-zinc-200">{script.name}</h3>
                          <span className="text-[10px] text-indigo-400 font-mono bg-indigo-500/10 px-1.5 py-0.5 rounded">
                            {script.category}
                          </span>
                        </div>
                      </div>
                    }
                    badges={
                      <span className={cn(
                        'px-2 py-0.5 text-[10px] font-medium rounded-full',
                        script.status === 'active' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'bg-amber-500/10 text-amber-400 border border-amber-500/20',
                      )}>
                        {script.status}
                      </span>
                    }
                    subtitle={
                      <p className="text-xs text-zinc-400 mt-2 mb-3 leading-relaxed">
                        {script.description}
                      </p>
                    }
                    meta={
                      <div className="space-y-3">
                        <div className="bg-zinc-950 p-2.5 rounded-lg border border-zinc-800/80 font-mono text-[11px] text-zinc-300 overflow-x-auto">
                          <code>{script.codeSnippet}</code>
                        </div>

                        <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-400 pt-2 border-t border-zinc-800/60">
                          <div className="flex items-center gap-1.5">
                            <Bot className="w-3.5 h-3.5 text-indigo-400" />
                            <span>Агент: <strong className="text-zinc-300">{script.assignedAgent}</strong></span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Layers className="w-3.5 h-3.5 text-zinc-500" />
                            <span>Триггер: <strong className="text-zinc-300">{script.targetTrigger}</strong></span>
                          </div>
                        </div>
                      </div>
                    }
                    actions={
                      <div className="flex items-center justify-between pt-4 mt-4 border-t border-zinc-800/60 w-full">
                        <div className="flex items-center gap-3 text-[11px] text-zinc-500">
                          <span className="flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5" />
                            {script.lastRunTime ?? 'Не запущен'}
                          </span>
                          <span>•</span>
                          <span>{script.executionCount} вызовов (~{script.avgDurationMs}мс)</span>
                        </div>
                        <button
                          onClick={() => handleRunScript(script.id)}
                          disabled={runningScriptId === script.id}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 active:bg-zinc-600 text-zinc-200 text-xs font-medium rounded-lg transition-colors disabled:opacity-50"
                        >
                          {runningScriptId === script.id ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                          ) : (
                            <Play className="w-3.5 h-3.5 text-indigo-400" />
                          )}
                          <span>{runningScriptId === script.id ? 'Запуск...' : 'Тест / Запуск'}</span>
                        </button>
                      </div>
                    }
                  />
                ))}
              </div>
            </UniversalListStateView>
          </div>
        ) : (
          <div className="space-y-6 max-w-4xl mx-auto py-4">
            <div className="p-5 bg-zinc-900/60 border border-zinc-800 rounded-2xl">
              <h3 className="text-sm font-semibold text-zinc-200 mb-2 flex items-center gap-2">
                <Bot className="w-4 h-4 text-indigo-400" />
                Архитектура делегирования рутинных задач
              </h3>
              <p className="text-xs text-zinc-400 leading-relaxed mb-4">
                Чтобы основной агент не тратил время и токены на длительное первичное «Изучение проекта», система автоматически перехватывает триггеры задач и делегирует их специализированному субагенту-исследователю («Researcher»), у которого в кармане находятся детерминированные скрипты быстрой индексации. Исследователь мгновенно выполняет скрипт, фильтрует полученные данные и передает компактный отчёт основному агенту.
              </p>

              <div className="space-y-3">
                <h4 className="text-xs font-medium text-zinc-300 uppercase tracking-wider">Привязка скриптов к триггерам и агентам:</h4>
                {assignments.map((assignment) => (
                  <div key={assignment.triggerId} className="p-4 bg-zinc-950 border border-zinc-800 rounded-xl flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs font-semibold text-zinc-200 mb-1">{assignment.triggerName}</div>
                      <div className="flex items-center gap-2 text-[11px] text-zinc-400">
                        <span>Назначенный скрипт: <strong className="text-indigo-400 font-mono">{assignment.assignedScriptId}</strong></span>
                        <span>•</span>
                        <span>Субагент: <strong className="text-zinc-300">{assignment.assignedAgentId}</strong></span>
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-2 cursor-pointer text-xs text-zinc-300">
                        <input
                          type="checkbox"
                          checked={assignment.autoDelegate}
                          onChange={(e) => {
                            const val = e.target.checked;
                            setAssignments((prev) =>
                              prev.map((a) => (a.triggerId === assignment.triggerId ? { ...a, autoDelegate: val } : a)),
                            );
                          }}
                          className="w-4 h-4 rounded border-zinc-700 bg-zinc-900 text-indigo-600 focus:ring-indigo-500 focus:ring-offset-zinc-950"
                        />
                        <span>Автоделегация</span>
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </PageContent>
    </AIResourcePageLayout>
  );
};
