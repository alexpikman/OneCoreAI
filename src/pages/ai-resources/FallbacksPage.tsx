import React from 'react';
import { Shield } from 'lucide-react';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { FallbacksWorkspace } from '../../components/settings/FallbacksWorkspace';

export const FallbacksPage: React.FC = () => {
  return (
    <AIResourcePageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Shield className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Fallback цепочки и квоты</h1>
        </div>
      </PageHeader>
      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto pb-6 space-y-5 px-1">
            <FallbacksWorkspace />
          </div>
        </div>
      </PageContent>
    </AIResourcePageLayout>
  );
};
