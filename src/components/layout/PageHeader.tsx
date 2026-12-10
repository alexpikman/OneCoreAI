import React, { useEffect, useId, useMemo } from 'react';
import { Loader2, Save } from 'lucide-react';
import { getActiveNavigationGroupId, isNavigationItemActive } from '../../data/appNavigation';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { getUiTokens } from '../../utils/uiStyle';
import { PAGE_CONTAINER_CLASS } from './pageLayout';
import { useDesignerNavigationGroups } from './DesignerNavigationContext';
import { PageSubNavigation, getVisibleSubNavigationItems } from './PageSubNavigation';
import { isNavigationVisibilityEnabled } from '../../data/navigationVisibility';
import { NavTablerIcon } from './NavTablerIcon';
import { PageContextHeaderControls, usePageContextHeader, type PageContextAction } from './PageContextSidebar';

export type PageHeaderAction = PageContextAction;

interface PageHeaderProps {
  children: React.ReactNode;
  actions?: PageHeaderAction[];
  status?: { label: string; variant: 'success' | 'warning' };
  showSave?: boolean;
  showSubNavigation?: boolean;
  contextContent?: React.ReactNode;
}

interface HeaderTitleParts {
  groupLabel: string;
  itemLabel: string;
  itemIcon: string;
}

function replaceHeaderHeading(
  children: React.ReactNode,
  parts: HeaderTitleParts,
  style: { color: string; size: 'sm' | 'md' | 'lg'; textTransform: 'uppercase' | 'capitalize' | 'none' },
): React.ReactNode {
  const fontSize = style.size === 'sm' ? '16px' : style.size === 'lg' ? '24px' : '20px';
  return React.Children.map(children, (child) => {
    if (!React.isValidElement<React.HTMLAttributes<HTMLHeadingElement> & { children?: React.ReactNode }>(child)) return child;
    if (child.type === 'h1') {
      return React.cloneElement(child, {
        className: [child.props.className, 'flex items-center gap-2'].filter(Boolean).join(' '),
        style: { ...child.props.style, color: style.color || undefined, fontSize, textTransform: style.textTransform },
      }, <>
        <span className="truncate">{parts.groupLabel}</span>
        <span className="opacity-60">|</span>
        <NavTablerIcon name={parts.itemIcon} className="h-4 w-4 shrink-0" />
        <span className="truncate">{parts.itemLabel}</span>
      </>);
    }
    if (!('children' in child.props)) return child;
    return React.cloneElement(child, undefined, replaceHeaderHeading(child.props.children, parts, style));
  });
}

/**
 * Shared page heading and subsection navigation.
 * The header remains outside the page's scrolling content.
 */
export const PageHeader: React.FC<PageHeaderProps> = ({
  children,
  actions = [],
  status,
  showSave = true,
  showSubNavigation = true,
  contextContent,
}) => {
  const uiStyle = useOneCoreStore((state) => state.uiStyle);
  const pageHeaderStyle = useOneCoreStore((state) => state.pageHeaderStyle);
  const settingsSaveStatus = useOneCoreStore((state) => state.settingsSaveStatus);
  const settingsError = useOneCoreStore((state) => state.settingsError);
  const saveSettings = useOneCoreStore((state) => state.saveSettings);
  const activeTab = useOneCoreStore((state) => state.activeTab);
  const settingsSection = useOneCoreStore((state) => state.settingsSection);
  const sshGithubSection = useOneCoreStore((state) => state.sshGithubSection);
  const aiSettingsCategory = useOneCoreStore((state) => state.aiSettingsCategory);
  const toolsHooksSection = useOneCoreStore((state) => state.toolsHooksSection);
  const ggufHubTab = useOneCoreStore((state) => state.ggufHubTab);
  const activeCustomPageId = useOneCoreStore((state) => state.activeCustomPageId);
  const navigationVisibility = useOneCoreStore((state) => state.navigationVisibility);
  const navigationGroups = useDesignerNavigationGroups();
  const activeGroupId = getActiveNavigationGroupId(
    activeTab,
    settingsSection,
    navigationGroups,
    sshGithubSection,
    aiSettingsCategory,
    toolsHooksSection,
    ggufHubTab,
    activeCustomPageId,
  );
  const activeGroup = navigationGroups.find((group) => group.id === activeGroupId);
  const activeItem = activeGroup?.items.find((item) =>
    isNavigationItemActive(
      item,
      activeTab,
      settingsSection,
      sshGithubSection,
      aiSettingsCategory,
      toolsHooksSection,
      ggufHubTab,
      activeCustomPageId,
    ),
  );
  const headerChildren = activeGroup && activeItem
    ? replaceHeaderHeading(
        children,
        {
          groupLabel: activeGroup.label,
          itemLabel: activeItem.label,
          itemIcon: activeItem.icon || 'settings',
        },
        pageHeaderStyle,
      )
    : children;
  const pageSurface = getUiTokens(uiStyle).pageSurface;
  // Compact the title row only when the sub-navigation ribbon will render,
  // so pages without a sub-menu (Dashboard, workstation) keep their geometry.
  const hasSubNavigation = showSubNavigation
    && activeTab !== 'workstation'
    && !!activeGroup
    && isNavigationVisibilityEnabled(navigationVisibility, `group.${activeGroup.id}`)
    && getVisibleSubNavigationItems(activeGroup, navigationVisibility).length > 0;

  const headerId = useId();
  const { header: pageContextHeader, registerHeader, clearHeader } = usePageContextHeader();
  const headerActions = useMemo<PageHeaderAction[]>(() => [
    ...(showSave
      ? [{
          id: 'save-settings',
          label: settingsSaveStatus === 'saving' ? 'Сохранение…' : settingsError ? 'Повторить сохранение' : 'Сохранить',
          onClick: () => void saveSettings(),
          icon: settingsSaveStatus === 'saving' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />,
          disabled: settingsSaveStatus === 'saving',
          title: settingsError || 'Сохранить настройки',
          variant: 'primary' as const,
        }]
      : []),
    ...actions,
  ], [showSave, settingsSaveStatus, settingsError, saveSettings, actions]);

  useEffect(() => {
    registerHeader(headerId, {
      actions: headerActions,
      status,
      content: contextContent,
    });
  }, [headerId, registerHeader, headerActions, status, contextContent]);

  useEffect(() => () => clearHeader(headerId), [headerId, clearHeader]);

  return (
    <>
      <header className={`sticky top-0 z-30 w-full shrink-0 ${pageSurface}`}>
        <div className={`${PAGE_CONTAINER_CLASS} flex ${hasSubNavigation ? 'h-8' : 'h-10'} min-w-0 items-center gap-4`}>
          <div className="min-w-0 flex-1 overflow-hidden [&_h1]:truncate [&_h1]:whitespace-nowrap">{headerChildren}</div>
        </div>
        {showSubNavigation && <PageSubNavigation />}
      </header>
      <div className={`${PAGE_CONTAINER_CLASS} lg:hidden`}>
        <PageContextHeaderControls header={pageContextHeader} />
      </div>
    </>
  );
};
