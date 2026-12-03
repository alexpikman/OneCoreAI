import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  PauseCircle,
  Play,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { cn } from '../../utils/cn';
import { OCC_SCENARIOS, type OccScenarioStep } from './occRegistry';

interface OccScenarioPlayerTabProps {
  onOpenFileInExplorer: (filePath: string) => void;
}

const LANE_META: Record<
  OccScenarioStep['lane'],
  { label: string; yBand: number; fillClass: string; badgeClass: string }
> = {
  ui: {
    label: 'UI / Чат и Визуализация',
    yBand: 45,
    fillClass: 'fill-blue-50/70 dark:fill-blue-950/25',
    badgeClass: 'border-blue-300/70 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300',
  },
  orchestration: {
    label: 'Оркестрация и Контекст LLM',
    yBand: 105,
    fillClass: 'fill-violet-50/60 dark:fill-violet-950/20',
    badgeClass: 'border-violet-300/70 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300',
  },
  security: {
    label: 'Права, GOD Guard и Верификация',
    yBand: 165,
    fillClass: 'fill-amber-50/60 dark:fill-amber-950/20',
    badgeClass: 'border-amber-300/70 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300',
  },
  storage: {
    label: 'Диск, Бэкапы и Откат',
    yBand: 225,
    fillClass: 'fill-emerald-50/60 dark:fill-emerald-950/20',
    badgeClass: 'border-emerald-300/70 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
  },
};

export const OccScenarioPlayerTab: React.FC<OccScenarioPlayerTabProps> = ({
  onOpenFileInExplorer,
}) => {
  const [scenarioId, setScenarioId] = useState<string>(OCC_SCENARIOS[0].id);
  const [stepIndex, setStepIndex] = useState<number>(0);

  const scenario = useMemo(
    () => OCC_SCENARIOS.find((item) => item.id === scenarioId) ?? OCC_SCENARIOS[0],
    [scenarioId],
  );

  const safeIndex = Math.min(stepIndex, scenario.steps.length - 1);
  const currentStep = scenario.steps[safeIndex];

  const handleSelectScenario = (nextId: string) => {
    setScenarioId(nextId);
    setStepIndex(0);
  };

  return (
    <div className="space-y-5">
      {/* Scenario switcher */}
      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-200 dark:border-zinc-800">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Интерактивный плеер потоков ядра ONE CORE AI
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Выберите сценарий выполнения и пройдите путь от ввода запроса до проверки, журнала и диска.
            </p>
          </div>
          <span className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 font-mono text-[11px] font-medium text-blue-700 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300">
            {scenario.badge}
          </span>
        </div>

        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {OCC_SCENARIOS.map((item) => {
            const active = item.id === scenario.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectScenario(item.id)}
                className={cn(
                  'rounded-lg border p-3 text-left transition',
                  active
                    ? 'border-blue-500 bg-blue-50/70 dark:border-blue-500 dark:bg-blue-950/30'
                    : 'border-zinc-200 bg-zinc-50/50 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/40 dark:hover:border-zinc-700',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    {item.shortLabel}
                  </span>
                  <span className="font-mono text-[10px] text-zinc-500">{item.steps.length} шагов</span>
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-zinc-500 dark:text-zinc-400">
                  {item.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Interactive SVG Flow Map */}
      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200 dark:border-zinc-800">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{scenario.title}</h3>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{scenario.description}</p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
              disabled={safeIndex === 0}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Назад
            </button>
            <span className="px-2 font-mono text-xs text-zinc-600 dark:text-zinc-300 tabular-nums">
              {safeIndex + 1} / {scenario.steps.length}
            </span>
            <button
              type="button"
              onClick={() => setStepIndex((prev) => Math.min(scenario.steps.length - 1, prev + 1))}
              disabled={safeIndex >= scenario.steps.length - 1}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-medium text-white transition hover:bg-blue-500 disabled:opacity-40"
            >
              Далее
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setStepIndex(0)}
              title="Сбросить к шагу 1"
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Сброс
            </button>
          </div>
        </div>

        {/* SVG Architectural Pipeline Canvas */}
        <div className="mt-4 overflow-x-auto rounded-xl border border-zinc-200 bg-zinc-50/70 p-2 dark:border-zinc-800 dark:bg-zinc-900/50">
          <svg
            viewBox="0 0 1060 280"
            className="w-full min-w-[780px] h-[250px] select-none"
            role="img"
            aria-label={`Архитектурный граф сценария ${scenario.shortLabel}`}
          >
            <defs>
              <marker
                id="occ-flow-arrow"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" className="fill-zinc-400 dark:fill-zinc-500" />
              </marker>
              <marker
                id="occ-flow-arrow-active"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" className="fill-blue-600 dark:fill-blue-400" />
              </marker>
            </defs>

            {/* Horizontal Architectural Lanes */}
            {(Object.entries(LANE_META) as Array<[OccScenarioStep['lane'], typeof LANE_META['ui']]>).map(
              ([laneKey, lane]) => (
                <g key={laneKey}>
                  <rect
                    x={8}
                    y={lane.yBand - 24}
                    width={1044}
                    height={52}
                    rx={8}
                    className={cn(lane.fillClass, 'stroke-zinc-200/70 dark:stroke-zinc-800/70')}
                    strokeWidth={1}
                  />
                  <text
                    x={18}
                    y={lane.yBand - 8}
                    className="fill-zinc-500 dark:fill-zinc-400 text-[9.5px] font-mono uppercase"
                  >
                    {lane.label}
                  </text>
                </g>
              ),
            )}

            {/* Directed Connections */}
            {scenario.steps.map((step, idx) => {
              if (idx >= scenario.steps.length - 1) return null;
              const next = scenario.steps[idx + 1];
              const y1 = LANE_META[step.lane].yBand + 6;
              const y2 = LANE_META[next.lane].yBand + 6;
              const passed = idx < safeIndex;
              return (
                <path
                  key={`${step.id}->${next.id}`}
                  d={`M ${step.x + 22} ${y1} C ${(step.x + next.x) / 2} ${y1}, ${(step.x + next.x) / 2} ${y2}, ${next.x - 24} ${y2}`}
                  fill="none"
                  strokeWidth={passed ? 2.4 : 1.6}
                  strokeDasharray={passed ? undefined : '4 3'}
                  className={
                    passed
                      ? 'stroke-blue-500 dark:stroke-blue-400'
                      : 'stroke-zinc-300 dark:stroke-zinc-700'
                  }
                  markerEnd={passed ? 'url(#occ-flow-arrow-active)' : 'url(#occ-flow-arrow)'}
                />
              );
            })}

            {/* Clickable Nodes */}
            {scenario.steps.map((step, idx) => {
              const cy = LANE_META[step.lane].yBand + 6;
              const isActive = idx === safeIndex;
              const isDone = idx < safeIndex;
              const isGate = step.statusTag === 'gate';
              const isError = step.statusTag === 'error';
              const nodeStroke = isActive
                ? 'stroke-blue-600 dark:stroke-blue-400'
                : isDone
                  ? 'stroke-emerald-500'
                  : isError
                    ? 'stroke-rose-400'
                    : isGate
                      ? 'stroke-amber-400'
                      : 'stroke-zinc-300 dark:stroke-zinc-700';

              return (
                <g
                  key={step.id}
                  onClick={() => setStepIndex(idx)}
                  className="cursor-pointer"
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setStepIndex(idx);
                    }
                  }}
                >
                  {isActive && (
                    <circle
                      cx={step.x}
                      cy={cy}
                      r={24}
                      className="fill-blue-500/15 stroke-blue-500/40"
                      strokeWidth={1.5}
                    />
                  )}
                  <circle
                    cx={step.x}
                    cy={cy}
                    r={18}
                    strokeWidth={isActive ? 2.5 : 1.8}
                    className={cn(
                      isActive
                        ? 'fill-blue-600 text-white'
                        : isDone
                          ? 'fill-emerald-50 dark:fill-emerald-950/60'
                          : 'fill-white dark:fill-zinc-950',
                      nodeStroke,
                    )}
                  />
                  <text
                    x={step.x}
                    y={cy + 4}
                    textAnchor="middle"
                    className={cn(
                      'text-[11px] font-mono font-bold',
                      isActive
                        ? 'fill-white'
                        : isDone
                          ? 'fill-emerald-700 dark:fill-emerald-300'
                          : 'fill-zinc-700 dark:fill-zinc-200',
                    )}
                  >
                    {step.order}
                  </text>
                  <text
                    x={step.x}
                    y={cy + 31}
                    textAnchor="middle"
                    className={cn(
                      'text-[9.5px] font-medium',
                      isActive
                        ? 'fill-blue-700 dark:fill-blue-300 font-semibold'
                        : 'fill-zinc-600 dark:fill-zinc-400',
                    )}
                  >
                    {step.title.length > 21 ? `${step.title.slice(0, 19)}…` : step.title}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Step strip selector */}
        <div className="mt-3 grid gap-1.5 sm:grid-cols-4 lg:grid-cols-8">
          {scenario.steps.map((step, idx) => {
            const active = idx === safeIndex;
            const passed = idx < safeIndex;
            return (
              <button
                key={step.id}
                type="button"
                onClick={() => setStepIndex(idx)}
                className={cn(
                  'rounded-lg border px-2.5 py-2 text-left transition',
                  active
                    ? 'border-blue-500 bg-blue-50/80 dark:border-blue-500 dark:bg-blue-950/40'
                    : passed
                      ? 'border-emerald-300/70 bg-emerald-50/50 dark:border-emerald-900 dark:bg-emerald-950/20'
                      : 'border-zinc-200 bg-white hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:bg-zinc-900',
                )}
              >
                <div className="flex items-center justify-between text-[10px] font-mono">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-200">Шаг {step.order}</span>
                  {passed && <CheckCircle2 className="h-3 w-3 text-emerald-500" />}
                  {active && <Play className="h-3 w-3 text-blue-500" />}
                </div>
                <div className="mt-0.5 truncate text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                  {step.title}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Detailed Active Step Card */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 pb-4 dark:border-zinc-800">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-blue-600 px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                Шаг {currentStep.order}
              </span>
              <span className={cn('rounded-md border px-2 py-0.5 text-[10.5px] font-medium', LANE_META[currentStep.lane].badgeClass)}>
                {LANE_META[currentStep.lane].label}
              </span>
            </div>
            <h3 className="mt-2 text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {currentStep.title}
            </h3>
          </div>

          <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900">
            <span className="font-medium text-zinc-700 dark:text-zinc-200">{currentStep.actor}</span>
            <ArrowRight className="h-3.5 w-3.5 text-blue-500 shrink-0" />
            <span className="font-semibold text-blue-700 dark:text-blue-300">{currentStep.receiver}</span>
          </div>
        </div>

        <p className="mt-4 text-sm leading-6 text-zinc-700 dark:text-zinc-200">
          {currentStep.plainExplanation}
        </p>

        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-zinc-500">Входные данные</div>
            <div className="mt-1 font-mono text-xs text-zinc-800 dark:text-zinc-200">{currentStep.inputs}</div>
          </div>
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-zinc-500">Результат / Выход</div>
            <div className="mt-1 font-mono text-xs text-zinc-800 dark:text-zinc-200">{currentStep.outputs}</div>
          </div>
        </div>

        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              Контракты и проверки на шаге
            </div>
            <ul className="mt-2 space-y-1 text-xs text-zinc-600 dark:text-zinc-300">
              {currentStep.contractsAndRules.map((rule) => (
                <li key={rule} className="font-mono text-[11px]">
                  • {rule}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              <FileCode2 className="h-4 w-4 text-blue-500" />
              Задействованные файлы ядра (открыть в редакторе)
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {currentStep.files.map((filePath) => (
                <button
                  key={filePath}
                  type="button"
                  onClick={() => onOpenFileInExplorer(filePath)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50/70 px-2.5 py-1 font-mono text-[11px] text-blue-700 transition hover:border-blue-400 hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-950/70"
                >
                  <FileCode2 className="h-3 w-3" />
                  {filePath}
                </button>
              ))}
            </div>
          </div>
        </div>

        {(currentStep.pauseOrConfirmPoint || currentStep.failurePath) && (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {currentStep.pauseOrConfirmPoint && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                <PauseCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div>
                  <div className="font-semibold">Точка паузы / подтверждения</div>
                  <div className="mt-0.5 leading-5">{currentStep.pauseOrConfirmPoint}</div>
                </div>
              </div>
            )}
            {currentStep.failurePath && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-xs text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <div>
                  <div className="font-semibold">Сценарий отказа / блокировки</div>
                  <div className="mt-0.5 leading-5">{currentStep.failurePath}</div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
};
