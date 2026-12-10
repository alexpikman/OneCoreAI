import React, { useState } from 'react';
import { Check, Cpu, HardDrive, Play, Search, Users } from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { LlamaServerWorkspace, type LlamaModelsFilter } from '../../components/settings/LlamaServerWorkspace';
import { useOneCoreStore } from '../../store/useOneCoreStore';

export const LlamaServerModelsPage: React.FC = () => {
  const {
    localModels,
    roles,
    activeRoleId,
    setSettingsSection,
    setGgufHubTab,
    setActiveNavSubItemId,
    setActiveTab,
    serverStatus,
  } = useOneCoreStore();

  const [filter, setFilter] = useState<LlamaModelsFilter>('all');

  return (
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Cpu className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Установленные модели</h1>
        </div>
      </PageHeader>
      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Фильтры установленных моделей"
            selectedId={filter}
            onSelect={(id) => setFilter(id as LlamaModelsFilter)}
            items={[
              { id: 'all', label: 'Все модели', icon: <HardDrive className="h-3.5 w-3.5" /> },
              { id: 'ready', label: 'Готовые', icon: <Check className="h-3.5 w-3.5" /> },
              { id: 'assigned', label: 'Назначенные', icon: <Users className="h-3.5 w-3.5" /> },
            ]}
            rightSlot={
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setSettingsSection('llama-launch');
                    setActiveNavSubItemId('sub-llama-launch');
                    setActiveTab('models');
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
                >
                  <Play className="h-3 w-3" />
                  <span>Управление запуском</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsSection('llama-gguf');
                    setGgufHubTab('search');
                    setActiveNavSubItemId('sub-gguf-catalog');
                    setActiveTab('models');
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-600 hover:text-blue-600 hover:underline dark:text-zinc-300 dark:hover:text-blue-400 whitespace-nowrap"
                >
                  <Search className="h-3 w-3" />
                  <span>Модели GGUF</span>
                </button>
              </div>
            }
            footer={
              <div className="mt-2 pb-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>
                    Установлено моделей:{' '}
                    <strong className="font-medium text-zinc-700 dark:text-zinc-200">{localModels.length}</strong>
                  </span>
                  <span>
                    Статус llama-server:{' '}
                    <strong className="font-medium text-zinc-700 dark:text-zinc-200">{serverStatus}</strong>
                  </span>
                  <span>
                    Текущая роль:{' '}
                    <strong className="font-medium text-zinc-700 dark:text-zinc-200">
                      {roles.find((r) => r.id === activeRoleId)?.name ?? activeRoleId}
                    </strong>
                  </span>
                </div>
              </div>
            }
          />

          <div className="min-h-0 flex-1 overflow-y-auto pb-5">
            <LlamaServerWorkspace mode="models" filter={filter} embedded />
          </div>
        </div>
      </PageContent>
    </AIResourcePageLayout>
  );
};
