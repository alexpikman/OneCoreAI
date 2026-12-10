import React from 'react';
import { LayoutGrid, Settings2 } from 'lucide-react';
import { PageBlockGrid } from '../../components/blocks/PageBlockRenderer';
import { useDesignerNavigationLayout } from '../../components/layout/DesignerNavigationContext';
import { NavTablerIcon } from '../../components/layout/NavTablerIcon';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { useNavigationFacade } from '../../store/facades';

export const CustomModularPage: React.FC = () => {
  const { activeCustomPageId, setActiveTab, setSettingsSection } = useNavigationFacade();
  const { customPagesById } = useDesignerNavigationLayout();

  const customPage =
    (activeCustomPageId && customPagesById[activeCustomPageId]) ||
    Object.values(customPagesById)[0] ||
    null;

  const blocks = customPage?.customPage?.blocks ?? [];

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'open-nav-editor',
            label: 'Настроить блоки',
            icon: <Settings2 className="h-3.5 w-3.5" />,
            variant: 'secondary',
            onClick: () => {
              setSettingsSection('ui-chat');
              setActiveTab('settings');
            },
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          {customPage ? (
            <NavTablerIcon name={customPage.icon} className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          ) : (
            <LayoutGrid className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          )}
          <h1 className="text-xl font-semibold">{customPage?.label ?? 'Пользовательская страница'}</h1>
        </div>
      </PageHeader>

      <PageContent contentClassName="pb-5 space-y-4">
        {!customPage ? (
          <div className="rounded-2xl border border-zinc-200 bg-white/80 p-6 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-300">
            Пользовательская страница не найдена или была удалена из конфигурации навигации.
          </div>
        ) : (
          <>
            {customPage.customPage?.description && (
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-4 py-3 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-300">
                {customPage.customPage.description}
              </div>
            )}
            {blocks.filter((block) => block.visible).length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/60 p-8 text-center dark:border-zinc-700 dark:bg-zinc-900/40">
                <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  На этой странице пока нет активных блоков
                </p>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Добавьте переносимые или независимые блоки в редакторе структуры (Настройки → Интерфейс).
                </p>
              </div>
            ) : (
              <PageBlockGrid placements={blocks} />
            )}
          </>
        )}
      </PageContent>
    </PageLayout>
  );
};
