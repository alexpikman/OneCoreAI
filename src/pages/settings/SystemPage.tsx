import React from 'react';
import { Activity, Cpu, Download, Palette, Settings2, ShieldCheck } from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { GitHubInstallView } from '../../components/system/GitHubInstallView';
import { SystemChatModesView } from '../../components/system/SystemChatModesView';
import { SystemConfigView } from '../../components/system/SystemConfigView';
import { SystemTestsView } from '../../components/system/SystemTestsView';
import { SystemTokensView } from '../../components/system/SystemTokensView';
import { useSystemFacade } from '../../store/facades';
import type { SystemSectionId } from '../../types/onecore';

export const SystemPage: React.FC = () => {
  const { systemSection, setSystemSection } = useSystemFacade();
  const activeSection: SystemSectionId =
    systemSection === 'installation' ||
    systemSection === 'tokens' ||
    systemSection === 'ai-config' ||
    systemSection === 'tests' ||
    systemSection === 'chat-modes'
      ? systemSection
      : 'installation';

  return (
    <PageLayout>
      <PageHeader showSave={activeSection === 'ai-config' || activeSection === 'tokens' || activeSection === 'chat-modes'}>
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
            <Settings2 className="h-5 w-5 text-blue-600 dark:text-blue-400" aria-hidden="true" />
            <h1 className="text-xl font-semibold">Система</h1>
          </div>
        </div>
      </PageHeader>
      <PageContent contentClassName="pb-6">
        <SecondaryTabBar
          ariaLabel="Разделы системы"
          items={[
            { id: 'installation', label: 'Установка приложения', icon: <Download className="h-3.5 w-3.5" /> },
            { id: 'ai-config', label: 'AI и диагностика', icon: <Activity className="h-3.5 w-3.5" /> },
            { id: 'tokens', label: 'Токены и контекст', icon: <Cpu className="h-3.5 w-3.5" /> },
            { id: 'tests', label: 'Тесты системы', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
            { id: 'chat-modes', label: 'Режимы чата', icon: <Palette className="h-3.5 w-3.5" /> },
          ]}
          selectedId={activeSection}
          onSelect={(id) => setSystemSection(id as SystemSectionId)}
        />

        {activeSection === 'installation' ? (
          <GitHubInstallView />
        ) : activeSection === 'tokens' ? (
          <SystemTokensView />
        ) : activeSection === 'tests' ? (
          <SystemTestsView />
        ) : activeSection === 'chat-modes' ? (
          <SystemChatModesView />
        ) : (
          <SystemConfigView />
        )}
      </PageContent>
    </PageLayout>
  );
};
