import type { AppTab, SettingsSectionId } from '../../shared/contracts/navigationTypes';
import type { ModuleManifest } from './manifest';

export interface BuiltinApprovalPreview {
  title: string;
  details: string[];
}

export interface BuiltinServerModuleDefinition<TContext = unknown> {
  manifest: ModuleManifest;
  registerRoutes?: (context: TContext) => void;
}

export interface BuiltinUiPageContext {
  tab: AppTab;
  section?: SettingsSectionId;
}

export interface BuiltinUiPageRegistration<TElement = unknown> {
  moduleId: string;
  contributionId: string;
  navId: string;
  match: (context: BuiltinUiPageContext) => boolean;
  render: (context: BuiltinUiPageContext) => TElement;
}
