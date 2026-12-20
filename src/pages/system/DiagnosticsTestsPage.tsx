import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Blocks,
  History,
  RefreshCw,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { PlaybookRuntimeLab } from '../../components/ai-resources/PlaybookRuntimeLab';
import { AIResourcePageLayout } from '../../components/layout/AIResourcePageLayout';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { HubReadinessPanel } from '../../components/system/HubReadinessPanel';
import { SystemTestsView } from '../../components/system/SystemTestsView';
import { OccDiagnosticsTab } from '../../features/occ/OccDiagnosticsTab';
import { OccModulesMapTab } from '../../features/occ/OccModulesMapTab';
import { OccScenarioPlayerTab } from '../../features/occ/OccScenarioPlayerTab';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { DiagnosticsSectionId, OccWorkspaceState } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';

const DIAGNOSTICS_TABS: Array<{
  id: DiagnosticsSectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'flows', label: 'Плеер и потоки', icon: Workflow },
  { id: 'playbook', label: 'Playbook и схемы', icon: Activity },
  { id: 'modules', label: 'Модульная карта', icon: Blocks },
  { id: 'diagnostics', label: 'Диагностика и откат', icon: History },
  { id: 'tests', label: 'Системные тесты', icon: ShieldCheck },
];

export const DiagnosticsTestsPage: React.FC = () => {
  const {
    diagnosticsSection,
    setDiagnosticsSection,
    setActiveTab,
    setSettingsSection,
    setActiveNavSubItemId,
  } = useOneCoreStore();

  const [occState, setOccState] = useState<OccWorkspaceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOccState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch('/api/occ/state');
      const data = (await response.json()) as {
        ok?: boolean;
        error?: string;
        state?: OccWorkspaceState;
      };
      if (!response.ok || !data.ok || !data.state) {
        throw new Error(data.error || `HTTP ${response.status}`);
      }
      setOccState(data.state);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить состояние диагностики OCC.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOccState();
  }, [loadOccState]);

  const handleOpenFileInDocs = (filePath: string) => {
    setActiveTab('instructions');
    setSettingsSection('intelligence-library');
    setActiveNavSubItemId('intelligence-library');
    try {
      window.sessionStorage.setItem('onecore:pending-doc-path', filePath);
    } catch {
      // ignore storage availability errors
    }
  };

  return (
    <AIResourcePageLayout>
      <PageHeader
        showSave={false}
        actions={[
          {
            id: 'refresh-diagnostics-tests',
            label: 'Обновить',
            icon: <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />,
            onClick: () => void loadOccState(),
            disabled: loading,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          <Activity className="h-5 w-5 text-blue-600 dark:text-blue-400" />
          <h1 className="text-xl font-semibold">Диагностика и тесты</h1>
        </div>
      </PageHeader>

      <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <SecondaryTabBar
            ariaLabel="Разделы диагностики и тестов"
            navItemId="diagnostics-tests"
            items={DIAGNOSTICS_TABS.map(({ id, label, icon: Icon }) => ({
              id,
              label,
              icon: <Icon className="h-3.5 w-3.5" />,
            }))}
            selectedId={diagnosticsSection}
            onSelect={(id) => {
              const nextSection = id as DiagnosticsSectionId;
              setDiagnosticsSection(nextSection);
              const subMap: Record<DiagnosticsSectionId, string> = {
                flows: 'sub-diag-flows',
                playbook: 'sub-diag-playbook',
                modules: 'sub-diag-modules',
                diagnostics: 'sub-diag-diagnostics',
                tests: 'sub-diag-tests',
              };
              setActiveNavSubItemId(subMap[nextSection]);
            }}
          />

          <div className="min-h-0 flex-1 overflow-y-auto pb-5">
            {error && (diagnosticsSection === 'diagnostics') && (
              <div
                role="alert"
                className="mb-4 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200"
              >
                {error}
              </div>
            )}

            {diagnosticsSection === 'flows' && (
              <OccScenarioPlayerTab onOpenFileInExplorer={handleOpenFileInDocs} />
            )}

            {diagnosticsSection === 'playbook' && (
              <PlaybookRuntimeLab onOpenFileInExplorer={handleOpenFileInDocs} />
            )}

            {diagnosticsSection === 'modules' && (
              <OccModulesMapTab onOpenFileInExplorer={handleOpenFileInDocs} />
            )}

            {diagnosticsSection === 'diagnostics' && (
              <>
                <HubReadinessPanel />
                {occState ? (
                  <OccDiagnosticsTab
                    occState={occState}
                    onStateUpdated={setOccState}
                    onOpenFileInExplorer={handleOpenFileInDocs}
                  />
                ) : (
                  <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950">
                    {loading ? 'Загрузка живой диагностики расхождений и истории отката…' : 'Нет данных диагностики.'}
                  </div>
                )}
              </>
            )}

            {diagnosticsSection === 'tests' && <SystemTestsView />}
          </div>
        </div>
      </PageContent>
    </AIResourcePageLayout>
  );
};
