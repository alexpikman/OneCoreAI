import React, { useEffect, useState } from 'react';
import {
  Activity,
  Blocks,
  FileCode2,
  Loader2,
  Play,
  RefreshCw,
  Sliders,
  Wrench,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar, type SecondaryTabItem } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { OccConstructorTab } from '../../features/occ/OccConstructorTab';
import { OccDiagnosticsTab } from '../../features/occ/OccDiagnosticsTab';
import { OccDocsEditorTab } from '../../features/occ/OccDocsEditorTab';
import { OccModulesMapTab } from '../../features/occ/OccModulesMapTab';
import { OccScenarioPlayerTab } from '../../features/occ/OccScenarioPlayerTab';
import { apiFetch } from '../../utils/apiFetch';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { OccSubPageId, OccWorkspaceState } from '../../types/onecore';

const OCC_TABS: SecondaryTabItem[] = [
  { id: 'player', label: 'Плеер и Потоки', icon: <Play className="h-3.5 w-3.5" /> },
  { id: 'constructor', label: 'Конструктор ядра', icon: <Sliders className="h-3.5 w-3.5" /> },
  { id: 'explorer', label: 'Документы и Код', icon: <FileCode2 className="h-3.5 w-3.5" /> },
  { id: 'diagnostics', label: 'Диагностика и Откат', icon: <Wrench className="h-3.5 w-3.5" /> },
  { id: 'modules', label: 'Модульная карта', icon: <Blocks className="h-3.5 w-3.5" /> },
];

export const OneCoreConstructPage: React.FC = () => {
  const {
    occSubPage,
    setOccSubPage,
    occState,
    setOccState,
  } = useOneCoreStore();

  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedExplorerPath, setSelectedExplorerPath] = useState<string | null>(null);

  const handleRefresh = async () => {
    setRefreshing(true);
    setLoadError(null);
    try {
      const res = await apiFetch('/api/occ/state');
      const data = (await res.json()) as {
        ok?: boolean;
        state?: OccWorkspaceState;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.state) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setOccState(data.state);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Не удалось загрузить состояние One Core Construct',
      );
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!occState) {
      void handleRefresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openFileInExplorer = (filePath: string) => {
    setSelectedExplorerPath(filePath);
    setOccSubPage('explorer');
  };

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        status={
          occState
            ? {
                label: `${occState.files.length} файлов · ${occState.recommendations.length} замеч.`,
                variant: occState.recommendations.some((r) => r.severity === 'critical' || r.severity === 'high')
                  ? 'warning'
                  : 'success',
              }
            : undefined
        }
        actions={[
          {
            id: 'occ-refresh',
            label: refreshing ? 'Сканирование…' : 'Обновить карту ядра',
            onClick: () => void handleRefresh(),
            icon: refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />,
            disabled: refreshing,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2">
          <Activity className="h-5 w-5 text-blue-500 shrink-0" />
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            One Core Construct (OCC)
          </h1>
        </div>
      </PageHeader>

      <PageContent scrollable contentClassName="pb-10">
        <SecondaryTabBar
          items={OCC_TABS}
          selectedId={occSubPage}
          onSelect={(id) => setOccSubPage(id as OccSubPageId)}
          ariaLabel="Разделы One Core Construct"
        />

        <div className="space-y-5">
          {loadError && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              {loadError}
            </div>
          )}

          {!occState ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white py-16 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950">
              <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
              <span>Сканирование репозитория и контрактов ядра ONE CORE AI…</span>
            </div>
          ) : (
            <>
              {/* Compact Live KPI Strip */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="text-[10.5px] font-medium text-zinc-500">Файлов в индексе</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {occState.stats.totalFiles}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Бэкенд: {occState.stats.backendFilesCount} · UI: {occState.stats.frontendFilesCount}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="text-[10.5px] font-medium text-zinc-500">Документы и Схемы</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {occState.stats.docsCount} / {occState.stats.schemasCount}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Approved: {occState.stats.approvedDocsCount} · Draft: {occState.stats.draftDocsCount}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="text-[10.5px] font-medium text-zinc-500">Связи и Сироты</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {occState.stats.brokenLinksCount} / {occState.stats.orphanDocsCount}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Битых ссылок / Без входящих
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="text-[10.5px] font-medium text-zinc-500">Роли и TTL подтверждения</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {occState.effectiveRoles.length} · {Math.round(occState.config.orchestrationLimits.godModeConfirmTtlMs / 1000)}с
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Режим:{' '}
                    {occState.authorityMode === 'god-pro'
                      ? 'PROFI'
                      : occState.authorityMode === 'god'
                        ? 'EXPERT'
                        : 'LITE'}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="text-[10.5px] font-medium text-zinc-500">Диагностика / История</div>
                  <div className="mt-1 font-mono text-lg font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                    {occState.recommendations.length} / {occState.history.length}
                  </div>
                  <div className="mt-0.5 text-[11px] text-zinc-400">
                    Находок / Записей отката
                  </div>
                </div>
              </div>

              {occSubPage === 'player' && (
                <OccScenarioPlayerTab onOpenFileInExplorer={openFileInExplorer} />
              )}
              {occSubPage === 'constructor' && (
                <OccConstructorTab occState={occState} onStateUpdated={setOccState} />
              )}
              {occSubPage === 'explorer' && (
                <OccDocsEditorTab
                  occState={occState}
                  selectedFilePath={selectedExplorerPath}
                  onSelectFilePath={setSelectedExplorerPath}
                  onStateUpdated={setOccState}
                />
              )}
              {occSubPage === 'diagnostics' && (
                <OccDiagnosticsTab
                  occState={occState}
                  onStateUpdated={setOccState}
                  onOpenFileInExplorer={openFileInExplorer}
                />
              )}
              {occSubPage === 'modules' && (
                <OccModulesMapTab onOpenFileInExplorer={openFileInExplorer} />
              )}
            </>
          )}

        </div>
      </PageContent>
    </PageLayout>
  );
};
