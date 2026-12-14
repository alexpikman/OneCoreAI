import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { AgentToolAccessManager } from '../../components/agent/AgentToolAccessManager';
import { AIResourcePageLayout as PageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';

export const AgentToolAccessPage: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  if (embedded) {
    return <AgentToolAccessManager />;
  }

  return (
    <PageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <ShieldCheck className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Доступ инструментов</h1>
        </div>
      </PageHeader>
      <PageContent contentClassName="py-5">
        <AgentToolAccessManager />
      </PageContent>
    </PageLayout>
  );
};
