import React from 'react';
import { Activity, Cpu, Download, Settings2 } from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { GitHubInstallView } from '../../components/system/GitHubInstallView';
import { SystemConfigView } from '../../components/system/SystemConfigView';
import { SystemTokensView } from '../../components/system/SystemTokensView';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { SystemSectionId } from '../../types/onecore';

export const SystemPage: React.FC = () => {
  const systemSection = useOneCoreStore((state) => state.systemSection);
  const setSystemSection = useOneCoreStore((state) => state.setSystemSection);
  const activeSection: SystemSectionId =
    systemSection === 'installation' || systemSection === 'tokens' || systemSection === 'ai-config'
      ? systemSection
      : 'installation';

  return (
    <PageLayout>
      <PageHeader showSave={activeSection === 'ai-config' || activeSection === 'tokens'}>
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
            <Settings2 className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <h1 className="text-xl font-semibold">Система</h1>
          </div>
        </div>
      </PageHeader>
      <PageContent contentClassName="space-y-5 pb-6">
        <SecondaryTabBar
          ariaLabel="Разделы системы"
          items={[
            { id: 'installation', label: 'Установка приложения', icon: <Download className="h-3.5 w-3.5" /> },
            { id: 'ai-config', label: 'AI и диагностика', icon: <Activity className="h-3.5 w-3.5" /> },
            { id: 'tokens', label: 'Токены и контекст', icon: <Cpu className="h-3.5 w-3.5" /> },
          ]}
          selectedId={activeSection}
          onSelect={(id) => setSystemSection(id as SystemSectionId)}
        />

        {activeSection === 'installation' ? (
          <GitHubInstallView />
        ) : activeSection === 'tokens' ? (
          <SystemTokensView />
        ) : (
          <SystemConfigView />
        )}
      </PageContent>
    </PageLayout>
  );
};
