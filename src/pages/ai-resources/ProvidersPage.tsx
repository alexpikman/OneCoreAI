import React from 'react';
import { ArrowDown, ArrowUp, Cloud, Cpu, Plug, Sparkles } from 'lucide-react';
import { AIResourcePageLayout as PageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { ProviderCategoryWorkspace } from '../../components/settings/ProviderCategoryWorkspace';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { AiProviderCategory } from '../../types/onecore';
import { cn } from '../../utils/cn';
import { getProviderCategory } from '../../utils/providerCategories';

type ProviderTabCategory = Exclude<AiProviderCategory, 'llama-server'>;

const CATEGORY_LABELS: Record<AiProviderCategory, string> = {
  local: 'LOCAL',
  cloud: 'CLOUD',
  compatible: 'COMPATIBLE',
  'llama-server': 'LLAMASERVER',
};

const CATEGORY_ICONS: Record<ProviderTabCategory, React.ReactNode> = {
  local: <Cpu className="h-3.5 w-3.5" />,
  cloud: <Cloud className="h-3.5 w-3.5" />,
  compatible: <Plug className="h-3.5 w-3.5" />,
};

const CATEGORY_ORDER: ProviderTabCategory[] = ['local', 'cloud', 'compatible'];

export const ProvidersPage: React.FC = () => {
  const {
    aiSettingsCategory,
    setAiSettingsCategory,
    freeProviders,
    subagentConfig,
    providerFallbackOrder,
    setProviderFallbackOrder,
    saveSettings,
    activeProviderId,
    serverStatus,
  } = useOneCoreStore();

  const selectedCategory: ProviderTabCategory =
    aiSettingsCategory === 'llama-server' ? 'local' : aiSettingsCategory;
  const [selectedTab, setSelectedTab] = React.useState<ProviderTabCategory | 'fallbacks'>(selectedCategory);

  const allFallbackProviders = [...new Map([
    ...freeProviders,
    ...(subagentConfig.providers ?? []),
    ...Object.values(subagentConfig.providerProfilesByRole ?? {}).flatMap((profile) => profile.providers ?? []),
  ].map((provider) => [provider.id, provider])).values()];
  const orderedFallbackProviders = [
    ...providerFallbackOrder.flatMap((id) => {
      const provider = allFallbackProviders.find((item) => item.id === id);
      return provider ? [provider] : [];
    }),
    ...allFallbackProviders.filter((provider) => !providerFallbackOrder.includes(provider.id)),
  ];
  const moveFallbackProvider = async (providerId: string, direction: -1 | 1) => {
    const currentIndex = orderedFallbackProviders.findIndex((provider) => provider.id === providerId);
    const nextIndex = currentIndex + direction;
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= orderedFallbackProviders.length) return;
    const nextOrder = orderedFallbackProviders.map((provider) => provider.id);
    [nextOrder[currentIndex], nextOrder[nextIndex]] = [nextOrder[nextIndex], nextOrder[currentIndex]];
    setProviderFallbackOrder(nextOrder);
    await saveSettings();
  };

  const activeProvider = freeProviders.find((provider) => provider.id === activeProviderId) ?? null;
  const activeProviderCategory = activeProvider ? getProviderCategory(activeProvider.kind) : null;
  const activeProviderStatus = !activeProvider
    ? 'Не выбран'
    : activeProvider.enabled === false
      ? 'Выключен'
      : activeProvider.kind === 'llama-cpp'
        ? serverStatus === 'ready' || serverStatus === 'generating'
          ? 'Подключено'
          : serverStatus === 'loading'
            ? 'Подключение…'
            : serverStatus === 'error'
              ? 'Ошибка'
              : 'Не подключено'
        : activeProvider.status === 'connected'
          ? 'Подключено'
          : activeProvider.status === 'checking'
            ? 'Проверка…'
            : activeProvider.status === 'error'
              ? 'Ошибка'
              : 'Не подключено';

  return (
    <PageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Sparkles className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          <h1 className="text-xl font-semibold">Провайдеры</h1>
        </div>
      </PageHeader>
      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <SecondaryTabBar
              ariaLabel="Категории провайдеров ИИ"
              items={[
                ...CATEGORY_ORDER.map((category) => ({
                  id: category,
                  label: CATEGORY_LABELS[category],
                  icon: CATEGORY_ICONS[category],
                })),
                { id: 'fallbacks', label: 'FALLBACKS' },
              ]}
              selectedId={selectedTab}
              onSelect={(id) => {
                setSelectedTab(id as ProviderTabCategory | 'fallbacks');
                if (id !== 'fallbacks') setAiSettingsCategory(id as ProviderTabCategory);
              }}
              footer={
                <div className="mt-2 pb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                  <span>
                    Активный провайдер:{' '}
                    <strong className="font-medium text-zinc-700 dark:text-zinc-200">
                      {activeProvider?.name ?? 'Не выбран'}
                    </strong>
                  </span>
                  <span>
                    Режим:{' '}
                    <strong className="font-medium text-zinc-700 dark:text-zinc-200">
                      {activeProviderCategory ? CATEGORY_LABELS[activeProviderCategory] : '—'}
                    </strong>
                  </span>
                  <span>
                    Подключение:{' '}
                    <strong
                      className={cn(
                        'font-medium',
                        activeProviderStatus === 'Подключено'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : activeProviderStatus === 'Ошибка'
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-zinc-700 dark:text-zinc-200',
                      )}
                    >
                      {activeProviderStatus}
                    </strong>
                  </span>
                </div>
              }
            />

          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-5 lg:overflow-hidden">
            {selectedTab === 'fallbacks' ? (
              <section className="shrink-0 border-b border-zinc-200 px-1 pb-3 dark:border-zinc-800">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">Порядок резервных провайдеров</h2>
                    <p className="mt-0.5 text-[10px] text-zinc-500 dark:text-zinc-400">После выбранного провайдера маршрутизатор проверяет доступные профили в этом порядке.</p>
                  </div>
                  <span className="shrink-0 text-[10px] text-zinc-500 dark:text-zinc-400">{orderedFallbackProviders.length} пров.</span>
                </div>
                {orderedFallbackProviders.length ? (
                  <div className="flex flex-col gap-2">
                    {orderedFallbackProviders.map((provider, index) => (
                      <div key={provider.id} className="flex w-full items-start justify-between gap-3 rounded-lg border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900">
                        <div className="flex min-w-0 items-start gap-2">
                          <span className="pt-0.5 text-[10px] tabular-nums text-zinc-400">{index + 1}.</span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200">{provider.name}</span>
                              <span className="text-[10px] text-zinc-500 dark:text-zinc-400">{provider.badgeText || provider.kind}</span>
                              <span className={cn(
                                'text-[10px]',
                                provider.enabled === false || provider.status === 'error'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : provider.status === 'connected'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-zinc-500 dark:text-zinc-400',
                              )}>
                                {provider.enabled === false
                                  ? 'Выключен'
                                  : provider.status === 'connected'
                                    ? 'Подключён'
                                    : provider.status === 'checking'
                                      ? 'Проверка…'
                                      : provider.status === 'error'
                                        ? 'Ошибка подключения'
                                        : 'Статус не проверен'}
                              </span>
                            </div>
                            <p className="mt-0.5 truncate text-[10px] text-zinc-500 dark:text-zinc-400">
                              Модель: {provider.selectedModel || 'Не выбрана'}
                            </p>
                            {provider.lastCheckMessage && (
                              <p className="mt-1 break-words text-[10px] text-zinc-500 dark:text-zinc-400">
                                {provider.lastCheckMessage}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button type="button" aria-label={'Поднять ' + provider.name} disabled={index === 0} onClick={() => void moveFallbackProvider(provider.id, -1)} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800">
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button type="button" aria-label={'Опустить ' + provider.name} disabled={index === orderedFallbackProviders.length - 1} onClick={() => void moveFallbackProvider(provider.id, 1)} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800">
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10px] text-zinc-500 dark:text-zinc-400">Добавьте провайдеры, чтобы настроить резервный порядок.</p>
                )}
              </section>
            ) : (
              <ProviderCategoryWorkspace category={selectedTab} />
            )}
          </div>
        </div>
      </PageContent>
    </PageLayout>
  );
};
