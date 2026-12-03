import React from 'react';
import { Blocks, ExternalLink, Layers, ShieldAlert } from 'lucide-react';
import { cn } from '../../utils/cn';
import { OCC_CORE_MODULE_GROUPS, OCC_PLUGIN_POINTS } from './occRegistry';

interface OccModulesMapTabProps {
  onOpenFileInExplorer: (filePath: string) => void;
}

export const OccModulesMapTab: React.FC<OccModulesMapTabProps> = ({
  onOpenFileInExplorer,
}) => {
  return (
    <div className="space-y-5">
      {/* Extensible OCC Registries */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex items-center gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
          <Blocks className="h-4 w-4 text-blue-500" />
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Точки расширения One Core Construct (OCC)
          </h2>
        </div>
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          Модульные реестры позволяют подключать новые сценарии, контракты ролей, диагностические проверки и токены оформления без переписывания ядра.
        </p>

        <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {OCC_PLUGIN_POINTS.map((point) => (
            <div
              key={point.id}
              className="flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    {point.title}
                  </span>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 font-mono text-[10px] font-medium',
                      point.status === 'active'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
                    )}
                  >
                    {point.status === 'active' ? 'активно' : 'расширяемо'}
                  </span>
                </div>
                <p className="mt-1.5 text-[11.5px] leading-5 text-zinc-600 dark:text-zinc-400">
                  {point.description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onOpenFileInExplorer(point.extensionFile)}
                className="mt-3 inline-flex items-center gap-1.5 self-start rounded-md border border-zinc-200 bg-white px-2.5 py-1 font-mono text-[11px] text-blue-600 transition hover:border-blue-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-blue-400"
              >
                <ExternalLink className="h-3 w-3" />
                {point.extensionFile}
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Core Module Categorized Directory */}
      <div className="grid gap-4 lg:grid-cols-2">
        {OCC_CORE_MODULE_GROUPS.map((group) => (
          <section
            key={group.id}
            className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950"
          >
            <div className="flex items-start justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
              <div>
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-violet-500" />
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{group.title}</h3>
                </div>
                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{group.subtitle}</p>
              </div>
              <span className="font-mono text-[11px] text-zinc-500">{group.modules.length}</span>
            </div>

            <div className="mt-3 space-y-2">
              {group.modules.map((mod) => (
                <button
                  key={mod.path}
                  type="button"
                  onClick={() => onOpenFileInExplorer(mod.path)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-zinc-200/80 bg-zinc-50/60 px-3 py-2.5 text-left transition hover:border-blue-400 hover:bg-blue-50/40 dark:border-zinc-800 dark:bg-zinc-900/40 dark:hover:border-blue-500/60 dark:hover:bg-blue-950/20"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {mod.name}
                      </span>
                      <span className="truncate font-mono text-[10.5px] text-zinc-400">{mod.path}</span>
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-zinc-600 dark:text-zinc-400">{mod.role}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[10px] font-semibold',
                        mod.criticality === 'critical'
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          : mod.criticality === 'high'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : 'bg-zinc-500/15 text-zinc-600 dark:text-zinc-300',
                      )}
                    >
                      {mod.criticality === 'critical' && <ShieldAlert className="h-3 w-3" />}
                      {mod.criticality}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
                  </div>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
};
