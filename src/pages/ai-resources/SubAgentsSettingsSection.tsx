import React from 'react';
import { Bot, Plus, Trash2 } from 'lucide-react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { AiProviderCategory, FreeProviderProfile } from '../../types/onecore';
import { cn } from '../../utils/cn';
import { requestDeleteWarning } from '../../utils/deleteWarning';
import { getProviderCategory } from '../../utils/providerCategories';
import { getPageUiTokens } from '../../utils/uiStyle';

export const SubAgentsSettingsSection: React.FC = () => {
  const { uiStyle, subagentConfig, updateSubagentConfig, roles } = useOneCoreStore();
  const tokens = getPageUiTokens(uiStyle);

  const subagentProviderSettings =
    subagentConfig.providerProfilesByRole[subagentConfig.defaultRoleId] ?? subagentConfig;
  const subagentProvider =
    subagentProviderSettings.providers.find(
      (provider) =>
        provider.id === subagentProviderSettings.providerSelectionByCategory[subagentProviderSettings.providerCategory],
    ) ?? subagentProviderSettings.providers[0];

  const updateSubagentProvider = (providerId: string, patch: Partial<FreeProviderProfile>) =>
    updateSubagentConfig({
      providerProfilesByRole: {
        ...subagentConfig.providerProfilesByRole,
        [subagentConfig.defaultRoleId]: {
          ...subagentProviderSettings,
          providers: subagentProviderSettings.providers.map((provider) =>
            provider.id === providerId ? { ...provider, ...patch } : provider,
          ),
        },
      },
    });

  const selectSubagentCategory = (category: AiProviderCategory) =>
    updateSubagentConfig({
      providerProfilesByRole: {
        ...subagentConfig.providerProfilesByRole,
        [subagentConfig.defaultRoleId]: {
          ...subagentProviderSettings,
          providerCategory: category,
        },
      },
    });

  const providersForSubagentCategory = (category: AiProviderCategory) =>
    subagentProviderSettings.providers.filter((provider) => getProviderCategory(provider.kind) === category);

  return (
    <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <Bot className="w-4 h-4 text-blue-500" aria-hidden="true" />
            <span>Параметры субагентов и правила делегирования</span>
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            Изолированные воркеры с отдельными профилями, настраиваемыми правилами делегирования и привязкой к плану проекта.
          </p>
        </div>
        <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={subagentConfig.enabled}
            onChange={(e) => updateSubagentConfig({ enabled: e.target.checked })}
            className="accent-blue-600"
          />
          <span>Включено</span>
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] text-zinc-500 mb-1">Параллельных воркеров</label>
          <input
            type="number"
            min={1}
            max={32}
            value={subagentConfig.maxParallel}
            onChange={(e) =>
              updateSubagentConfig({ maxParallel: Math.max(1, Number(e.target.value) || 4) })
            }
            className={cn(
              'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 font-mono text-xs tabular-nums',
              tokens.inputRadius,
            )}
          />
        </div>
        <div>
          <label className="block text-[11px] text-zinc-500 mb-1">Лимит шагов (итераций)</label>
          <input
            type="number"
            min={1}
            max={100}
            value={subagentConfig.maxIterations}
            onChange={(e) =>
              updateSubagentConfig({ maxIterations: Math.max(1, Number(e.target.value) || 12) })
            }
            className={cn(
              'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 font-mono text-xs tabular-nums',
              tokens.inputRadius,
            )}
          />
        </div>
        <div>
          <label className="block text-[11px] text-zinc-500 mb-1">Роль по умолчанию</label>
          <select
            value={subagentConfig.defaultRoleId}
            onChange={(e) => updateSubagentConfig({ defaultRoleId: e.target.value })}
            className={cn(
              'w-full h-9 px-2.5 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs',
              tokens.inputRadius,
            )}
          >
            {roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:col-span-2 space-y-2.5">
          <label className="block text-[11px] text-zinc-500">
            Отдельное подключение субагента ·{' '}
            {roles.find((role) => role.id === subagentConfig.defaultRoleId)?.name ?? 'Выбранная роль'}
          </label>
          <div className="flex flex-wrap gap-1.5">
            {(['local', 'cloud', 'compatible', 'llama-server'] as const).map((category) => (
              <button
                key={category}
                type="button"
                onClick={() => selectSubagentCategory(category)}
                aria-pressed={subagentProviderSettings.providerCategory === category}
                className={cn(
                  'h-8 px-3 border text-[11px] font-semibold tracking-wide whitespace-nowrap',
                  tokens.inputRadius,
                  subagentProviderSettings.providerCategory === category
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300',
                )}
              >
                {category === 'llama-server' ? 'LLAMASERVER' : category.toUpperCase()}
              </button>
            ))}
          </div>
          <select
            value={subagentProvider?.id ?? ''}
            onChange={(event) => {
              const providerId = event.target.value;
              updateSubagentConfig({
                providerProfilesByRole: {
                  ...subagentConfig.providerProfilesByRole,
                  [subagentConfig.defaultRoleId]: {
                    ...subagentProviderSettings,
                    providerSelectionByCategory: {
                      ...subagentProviderSettings.providerSelectionByCategory,
                      [subagentProviderSettings.providerCategory]: providerId,
                    },
                  },
                },
              });
            }}
            className={cn(
              'w-full h-9 px-2.5 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs',
              tokens.inputRadius,
            )}
          >
            {providersForSubagentCategory(subagentProviderSettings.providerCategory).map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </select>
          {subagentProvider && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="block">
                <span className="mb-1 block text-[10px] text-zinc-500">Base URL субагента</span>
                <input
                  value={subagentProvider.baseUrl}
                  onChange={(event) => updateSubagentProvider(subagentProvider.id, { baseUrl: event.target.value })}
                  className={cn(
                    'h-9 w-full px-2.5 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs font-mono',
                    tokens.inputRadius,
                  )}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[10px] text-zinc-500">API Key субагента</span>
                <input
                  type="password"
                  value={subagentProvider.apiKey}
                  onChange={(event) => updateSubagentProvider(subagentProvider.id, { apiKey: event.target.value })}
                  className={cn(
                    'h-9 w-full px-2.5 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs',
                    tokens.inputRadius,
                  )}
                  placeholder="Ключ хранится отдельно от основного агента"
                />
              </label>
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-[10px] text-zinc-500">Модель субагента</span>
                <select
                  value={subagentProvider.selectedModel}
                  onChange={(event) =>
                    updateSubagentProvider(subagentProvider.id, { selectedModel: event.target.value })
                  }
                  className={cn(
                    'h-9 w-full px-2.5 border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-xs font-mono',
                    tokens.inputRadius,
                  )}
                >
                  {subagentProvider.availableModels.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>
      </div>

      <section className="space-y-2.5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Правила запуска субагентов</h3>
            <p className="text-[10px] text-zinc-500">
              Правила добавляются к каждому поручению. Привязанные к плану получают актуальный план активного проекта.
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              updateSubagentConfig({
                rules: [
                  ...(subagentConfig.rules ?? []),
                  {
                    id: `sub-rule-${Date.now()}`,
                    title: 'Новое правило',
                    instruction: 'Опишите ожидаемое поведение субагента.',
                    enabled: true,
                    locked: false,
                    bindToPlan: true,
                  },
                ],
              })
            }
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-zinc-200 px-2.5 text-[10px] font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 whitespace-nowrap"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Добавить правило
          </button>
        </div>
        <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
          <table className="w-full min-w-[680px] text-left text-[10px]">
            <thead className="bg-zinc-50 text-zinc-500 dark:bg-zinc-900/70">
              <tr>
                <th className="px-2.5 py-2 font-medium">Правило / инструкция</th>
                <th className="px-2 py-2 text-center font-medium">Вкл.</th>
                <th className="px-2 py-2 text-center font-medium">Фикс.</th>
                <th className="px-2 py-2 text-center font-medium">План</th>
                <th className="px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {(subagentConfig.rules ?? []).map((rule) => (
                <tr key={rule.id} className="border-t border-zinc-100 align-top dark:border-zinc-800/80">
                  <td className="space-y-1.5 px-2.5 py-2">
                    <input
                      value={rule.title}
                      disabled={rule.locked}
                      aria-label="Название правила"
                      onChange={(event) =>
                        updateSubagentConfig({
                          rules: (subagentConfig.rules ?? []).map((item) =>
                            item.id === rule.id ? { ...item, title: event.target.value } : item,
                          ),
                        })
                      }
                      className="h-7 w-full rounded-md border border-zinc-200 bg-white px-2 text-[10px] font-semibold disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950"
                    />
                    <textarea
                      rows={2}
                      value={rule.instruction}
                      disabled={rule.locked}
                      aria-label="Инструкция правила"
                      onChange={(event) =>
                        updateSubagentConfig({
                          rules: (subagentConfig.rules ?? []).map((item) =>
                            item.id === rule.id ? { ...item, instruction: event.target.value } : item,
                          ),
                        })
                      }
                      className="w-full resize-y rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-[10px] leading-relaxed disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950"
                    />
                  </td>
                  <td className="px-2 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      aria-label="Включить правило"
                      onChange={(event) =>
                        updateSubagentConfig({
                          rules: (subagentConfig.rules ?? []).map((item) =>
                            item.id === rule.id ? { ...item, enabled: event.target.checked } : item,
                          ),
                        })
                      }
                      className="accent-blue-600"
                    />
                  </td>
                  <td className="px-2 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={rule.locked}
                      aria-label="Зафиксировать правило"
                      onChange={(event) =>
                        updateSubagentConfig({
                          rules: (subagentConfig.rules ?? []).map((item) =>
                            item.id === rule.id ? { ...item, locked: event.target.checked } : item,
                          ),
                        })
                      }
                      className="accent-blue-600"
                    />
                  </td>
                  <td className="px-2 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={rule.bindToPlan}
                      aria-label="Связать с планом проекта"
                      onChange={(event) =>
                        updateSubagentConfig({
                          rules: (subagentConfig.rules ?? []).map((item) =>
                            item.id === rule.id ? { ...item, bindToPlan: event.target.checked } : item,
                          ),
                        })
                      }
                      className="accent-blue-600"
                    />
                  </td>
                  <td className="px-2 py-3 text-center">
                    {!rule.locked && (
                      <button
                        type="button"
                        onClick={async () => {
                          const confirmed = await requestDeleteWarning({
                            variant: 'simple',
                            title: 'Удалить правило?',
                            description: 'Правило будет удалено из настроек субагентов.',
                            itemName: rule.title,
                          });
                          if (confirmed) {
                            updateSubagentConfig({
                              rules: (subagentConfig.rules ?? []).filter((item) => item.id !== rule.id),
                            });
                          }
                        }}
                        title="Удалить правило"
                        aria-label="Удалить правило"
                        className="rounded p-1 text-rose-500 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
