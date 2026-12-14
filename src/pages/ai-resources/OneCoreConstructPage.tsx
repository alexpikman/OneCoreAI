import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  GitBranch,
  Layers3,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sliders,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar, type SecondaryTabItem } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { OccConstructorTab } from '../../features/occ/OccConstructorTab';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type { OccSubPageId, OccWorkspaceState } from '../../types/onecore';
import { apiFetch } from '../../utils/apiFetch';
import { AgentTeamPage } from './AgentTeamPage';
import { AgentToolAccessPage } from './AgentToolAccessPage';
import { StarterContextPage } from './StarterContextPage';
import { SubAgentsPage } from './SubAgentsPage';

type ConstructTabId =
  | 'constructor'
  | 'general-agent'
  | 'sub-agents'
  | 'tool-access'
  | 'starter-context';

const OCC_TABS: SecondaryTabItem[] = [
  { id: 'constructor', label: 'Конструктор ядра', icon: <Sliders className="h-3.5 w-3.5" /> },
  { id: 'general-agent', label: 'General Agent', icon: <Bot className="h-3.5 w-3.5" /> },
  { id: 'sub-agents', label: 'SUB Agents', icon: <GitBranch className="h-3.5 w-3.5" /> },
  { id: 'tool-access', label: 'Доступ инструментов', icon: <ShieldCheck className="h-3.5 w-3.5" /> },
  { id: 'starter-context', label: 'Стартовый контекст', icon: <Layers3 className="h-3.5 w-3.5" /> },
];

const NAV_SUBITEM_BY_TAB: Record<ConstructTabId, string> = {
  constructor: 'sub-occ-constructor',
  'general-agent': 'sub-occ-general-agent',
  'sub-agents': 'sub-occ-subagents',
  'tool-access': 'sub-occ-tool-access',
  'starter-context': 'sub-occ-starter-context',
};

function resolveConstructTab(subPage: OccSubPageId): ConstructTabId {
  if (
    subPage === 'constructor' ||
    subPage === 'general-agent' ||
    subPage === 'sub-agents' ||
    subPage === 'tool-access' ||
    subPage === 'starter-context'
  ) {
    return subPage;
  }
  return 'constructor';
}

export const OneCoreConstructPage: React.FC = () => {
  const {
    occSubPage,
    setOccSubPage,
    occState,
    setOccState,
    setActiveNavSubItemId,
  } = useOneCoreStore();

  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const activeTab = resolveConstructTab(occSubPage);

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

  const handleSelectTab = (id: string) => {
    const nextTab = resolveConstructTab(id as OccSubPageId);
    setOccSubPage(nextTab);
    setActiveNavSubItemId(NAV_SUBITEM_BY_TAB[nextTab]);
  };

  return (
    <PageLayout>
      <PageHeader
        showSave={false}
        status={
          occState
            ? {
                label: `${occState.effectiveRoles.length} ролей · режим ${
                  occState.authorityMode === 'profi'
                    ? 'PROFI'
                    : occState.authorityMode === 'god'
                      ? 'EXPERT'
                      : 'LITE'
                }`,
                variant: occState.recommendations.some(
                  (r) => r.severity === 'critical' || r.severity === 'high',
                )
                  ? 'warning'
                  : 'success',
              }
            : undefined
        }
        actions={[
          {
            id: 'occ-refresh',
            label: refreshing ? 'Сканирование…' : 'Обновить ядро',
            onClick: () => void handleRefresh(),
            icon: refreshing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            ),
            disabled: refreshing,
            variant: 'secondary',
          },
        ]}
      >
        <div className="flex items-center gap-2">
          <Activity className="h-5 w-5 shrink-0 text-blue-500" />
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">
            One Core Construct
          </h1>
        </div>
      </PageHeader>

      <PageContent scrollable contentClassName="pb-10">
        <SecondaryTabBar
          items={OCC_TABS}
          selectedId={activeTab}
          onSelect={handleSelectTab}
          ariaLabel="Разделы One Core Construct"
          navItemId="one-core-construct"
          footer={
            occState ? (
              <div className="mt-2 pb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-zinc-500 dark:text-zinc-400">
                <span>
                  Файлов ядра:{' '}
                  <strong className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                    {occState.stats.totalFiles}
                  </strong>
                </span>
                <span>
                  Документов / схем:{' '}
                  <strong className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                    {occState.stats.docsCount} / {occState.stats.schemasCount}
                  </strong>
                </span>
                <span>
                  Ролей и TTL EXPERT:{' '}
                  <strong className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                    {occState.effectiveRoles.length} ·{' '}
                    {Math.round(occState.config.orchestrationLimits.godModeConfirmTtlMs / 1000)}с
                  </strong>
                </span>
                <span>
                  Рекомендаций / откатов:{' '}
                  <strong className="font-medium tabular-nums text-zinc-700 dark:text-zinc-200">
                    {occState.recommendations.length} / {occState.history.length}
                  </strong>
                </span>
              </div>
            ) : undefined
          }
        />

        <div className="space-y-5">
          {loadError && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
              {loadError}
            </div>
          )}

          {activeTab === 'constructor' && (
            occState ? (
              <OccConstructorTab occState={occState} onStateUpdated={setOccState} />
            ) : (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white py-16 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-950">
                <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
                <span>Загрузка конфигурации и контрактов ядра OneCore AI…</span>
              </div>
            )
          )}

          {activeTab === 'general-agent' && <AgentTeamPage embedded />}
          {activeTab === 'sub-agents' && <SubAgentsPage embedded />}
          {activeTab === 'tool-access' && <AgentToolAccessPage embedded />}
          {activeTab === 'starter-context' && <StarterContextPage embedded />}
        </div>
      </PageContent>
    </PageLayout>
  );
};
