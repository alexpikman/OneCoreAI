import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NavigationItem, NavigationGroup, NavigationSubItem } from '../../data/appNavigation';
import { cn } from '../../utils/cn';
import { NavTablerIcon } from './NavTablerIcon';

export interface VisibleNavPopupItem {
  item: NavigationItem;
  active: boolean;
  showIcon: boolean;
  showLabel: boolean;
}

interface NavigationGroupPopupProps {
  group: NavigationGroup | null;
  items: VisibleNavPopupItem[];
  anchorRect: { top: number; left: number; width: number } | null;
  onSelectItem: (item: NavigationItem) => void;
  onSelectSubItem: (sub: NavigationSubItem) => void;
  onClose: () => void;
  agentTeamSection: string;
  generalAgentTab: string;
  subAgentsTab: string;
  settingsSection: string;
  aiSettingsCategory: string;
  activeNavSubItemId: string | null;
  agentTeamFocus: string;
  sshGithubSection: string;
  ggufHubTab: string;
  llamaModelsSection: string;
  projectsSection: string;
  skillsSection: string;
  instructionsSection: string;
  intelligenceSection: string;
  directoriesSection: string;
  gatewayPlatform: string;
  systemSection: string;
  modulesSection?: string;
  occSubPage?: string;
  diagnosticsSection?: string;
  scriptSection?: string;
  errorRegistrySection?: string;
}

export const NavigationGroupPopup: React.FC<NavigationGroupPopupProps> = ({
  group,
  items,
  anchorRect,
  onSelectItem,
  onSelectSubItem,
  onClose,
  agentTeamSection,
  generalAgentTab,
  subAgentsTab,
  settingsSection,
  aiSettingsCategory,
  activeNavSubItemId,
  agentTeamFocus,
  sshGithubSection,
  ggufHubTab,
  llamaModelsSection,
  projectsSection,
  skillsSection,
  instructionsSection,
  intelligenceSection,
  directoriesSection,
  gatewayPlatform,
  systemSection,
  modulesSection = 'builtin',
  occSubPage = 'constructor',
  diagnosticsSection = 'flows',
  scriptSection = 'list',
  errorRegistrySection = 'errors',
}) => {
  const panelRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({ left: 280, top: 80 });

  useLayoutEffect(() => {
    if (!group || (items.length === 0 && group.kind !== 'custom')) return;

    const updatePosition = () => {
      const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
      const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 768;
      const panelRect = panelRef.current?.getBoundingClientRect();
      const panelWidth = panelRect?.width || 288;
      const panelHeight = panelRect?.height || 360;

      const rawLeft = anchorRect ? anchorRect.left + anchorRect.width + 10 : 280;
      const rawTop = anchorRect ? anchorRect.top - 8 : 80;

      const left = Math.max(12, Math.min(rawLeft, viewportWidth - panelWidth - 12));
      const top = Math.max(16, Math.min(rawTop, viewportHeight - panelHeight - 16));
      setPosition({ left, top });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [group, items.length, anchorRect]);

  useEffect(() => {
    if (!group) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (panelRef.current?.contains(target)) return;
      if (target?.closest('[data-nav-group-trigger]')) return;
      onClose();
    };
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && panelRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [group, onClose]);

  if (!group || (items.length === 0 && group.kind !== 'custom')) return null;

  const suppressSubTree = group.id === 'knowledge';

  const renderItemBlock = ({ item, active, showIcon, showLabel }: VisibleNavPopupItem) => {
    const hasSubItems = item.subItems && item.subItems.length > 0;
    return (
      <div key={item.id} className="space-y-1">
        <button
          type="button"
          onClick={() => {
            onSelectItem(item);
            if (!hasSubItems || suppressSubTree) onClose();
          }}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'relative w-full h-9 px-3 inline-flex items-center gap-2.5 rounded-xl text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/70',
            active
              ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300'
              : 'text-zinc-700 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800/80 dark:hover:text-zinc-50',
          )}
        >
          {active && (
            <span
              className="absolute bottom-2 left-0 top-2 w-1 rounded-r-full bg-blue-600 dark:bg-blue-400"
              aria-hidden="true"
            />
          )}
          {showIcon && (
            <NavTablerIcon
              name={item.icon}
              className={cn('h-4 w-4 shrink-0', active ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-400')}
            />
          )}
          {showLabel && <span className="min-w-0 flex-1 truncate">{item.label}</span>}
        </button>

        {hasSubItems && !suppressSubTree && (
          <div className="ml-5 pl-3 border-l border-zinc-200 dark:border-zinc-800 space-y-1 my-1">
            {item.subItems!.map((sub) => {
              const subActive =
                sub.errorRegistrySection
                  ? active && errorRegistrySection === sub.errorRegistrySection
                  : sub.diagnosticsSection
                    ? active && diagnosticsSection === sub.diagnosticsSection
                    : sub.scriptSection
                      ? active && scriptSection === sub.scriptSection
                      : sub.occSubPage
                      ? active && occSubPage === sub.occSubPage
                  : sub.generalAgentTab
                    ? active && generalAgentTab === sub.generalAgentTab
                    : sub.subAgentsTab
                      ? active && subAgentsTab === sub.subAgentsTab
                    : sub.agentFocus
                      ? active && agentTeamSection === sub.initialSection && agentTeamFocus === sub.agentFocus
                      : sub.initialSection
                        ? active && agentTeamSection === sub.initialSection
                        : sub.sshGithubSection
                          ? active && sshGithubSection === sub.sshGithubSection
                          : sub.gatewayPlatform
                            ? active && gatewayPlatform === sub.gatewayPlatform
                            : sub.ggufTab
                              ? active && (settingsSection === 'llama-gguf' || settingsSection === 'model-search') && ggufHubTab === sub.ggufTab
                              : sub.llamaModelsSection
                                ? active && settingsSection === 'llama-models' && llamaModelsSection === sub.llamaModelsSection
                                : sub.projectsSection
                                  ? active && projectsSection === sub.projectsSection
                                  : sub.skillsSection
                                    ? active && skillsSection === sub.skillsSection
                                    : sub.instructionsSection
                                      ? active && settingsSection !== 'intelligence-library' && instructionsSection === sub.instructionsSection
                                      : sub.intelligenceSection
                                        ? active && settingsSection === 'intelligence-library' && intelligenceSection === sub.intelligenceSection
                                        : sub.directoriesSection
                                          ? active && directoriesSection === sub.directoriesSection
                                          : sub.systemSection
                                            ? active && systemSection === sub.systemSection
                                            : sub.modulesSection
                                              ? active && modulesSection === sub.modulesSection
                                              : sub.providerCategory
                                                ? active && aiSettingsCategory === sub.providerCategory
                                                : sub.section
                                                  ? active && settingsSection === sub.section
                                                  : active && activeNavSubItemId === sub.id;
              return (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => {
                    onSelectSubItem(sub);
                    onClose();
                  }}
                  aria-current={subActive ? 'page' : undefined}
                  className={cn(
                    'w-full h-8 px-2.5 inline-flex items-center gap-2 rounded-lg text-left text-xs transition-colors',
                    subActive
                      ? 'bg-blue-50/80 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 font-semibold'
                      : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-200',
                  )}
                >
                  {sub.icon ? (
                    <NavTablerIcon name={sub.icon} className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-zinc-400 dark:bg-zinc-600 shrink-0" />
                  )}
                  <span className="truncate">{sub.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const subsections = (group.subsections ?? []).filter((sub) => sub.visible !== false);
  const hasSubsections = subsections.length > 0;
  const knownSubsectionIds = new Set(subsections.map((sub) => sub.id));
  const unassignedItems = hasSubsections
    ? items.filter(({ item }) => !item.subsectionId || !knownSubsectionIds.has(item.subsectionId))
    : items;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={`Подразделы: ${group.label}`}
      style={{
        left: `${position.left}px`,
        top: `${position.top}px`,
      }}
      className="fixed z-50 w-72 max-h-[calc(100vh-32px)] flex flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white/95 backdrop-blur-md shadow-xl dark:border-zinc-800 dark:bg-zinc-950/95 p-2"
    >
      <div className="flex-1 overflow-y-auto space-y-2">
        {items.length === 0 ? (
          <p className="px-3 py-2 text-xs text-zinc-500 dark:text-zinc-400">
            В пользовательском разделе пока нет страниц.
          </p>
        ) : !hasSubsections ? (
          <div className="space-y-1">{items.map(renderItemBlock)}</div>
        ) : (
          <>
            {unassignedItems.length > 0 && (
              <div className="space-y-1">{unassignedItems.map(renderItemBlock)}</div>
            )}
            {subsections.map((sub) => {
              const subItems = items.filter(({ item }) => item.subsectionId === sub.id);
              if (subItems.length === 0) return null;
              return (
                <div key={sub.id} className="space-y-1 pt-1 border-t border-zinc-200/70 dark:border-zinc-800/70 first:border-t-0 first:pt-0">
                  <div className="flex items-center gap-1.5 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    {sub.icon && <NavTablerIcon name={sub.icon} className="h-3 w-3 shrink-0" />}
                    <span className="truncate">{sub.label}</span>
                  </div>
                  <div className="space-y-1">{subItems.map(renderItemBlock)}</div>
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
};
