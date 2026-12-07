import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, PowerOff, Settings2 } from 'lucide-react';
import type { BuiltinUiPageContext } from '../../modules/sdk';
import { PageContent } from '../components/layout/PageContent';
import { PageHeader } from '../components/layout/PageHeader';
import { PageLayout } from '../components/layout/StandardPageLayout';
import { resolveBuiltinModuleMatch } from './uiRegistry';

interface ModuleErrorBoundaryProps {
  moduleId: string;
  onOpenModules?: () => void;
  children: ReactNode;
}

interface ModuleErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ModuleErrorBoundary extends Component<ModuleErrorBoundaryProps, ModuleErrorBoundaryState> {
  constructor(props: ModuleErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ModuleErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Непредвиденная ошибка компонента модуля.',
    };
  }

  componentDidUpdate(prevProps: ModuleErrorBoundaryProps): void {
    if (prevProps.moduleId !== this.props.moduleId && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ModuleUI:${this.props.moduleId}]`, error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <ModuleStatusFallbackCard
          moduleId={this.props.moduleId}
          mode="failed"
          message={this.state.message}
          onOpenModules={this.props.onOpenModules}
        />
      );
    }
    return this.props.children;
  }
}

function ModuleStatusFallbackCard({
  moduleId,
  mode,
  message,
  onOpenModules,
}: {
  moduleId: string;
  mode: 'disabled' | 'failed';
  message?: string;
  onOpenModules?: () => void;
}) {
  const isDisabled = mode === 'disabled';
  return (
    <PageLayout>
      <PageHeader showSave={false}>
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100">
          {isDisabled ? (
            <PowerOff className="h-5 w-5 text-zinc-500" aria-hidden="true" />
          ) : (
            <AlertTriangle className="h-5 w-5 text-amber-500" aria-hidden="true" />
          )}
          <h1 className="text-xl font-semibold">
            {isDisabled ? `Модуль «${moduleId}» отключён` : `Ошибка модуля «${moduleId}»`}
          </h1>
        </div>
      </PageHeader>
      <PageContent contentClassName="py-6">
        <div className="max-w-xl rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70">
          <p className="text-sm text-zinc-700 dark:text-zinc-300">
            {isDisabled
              ? 'Этот встроенный модуль сейчас отключён. Его пользовательские данные сохранены, но интерфейс, маршруты и инструменты временно остановлены.'
              : message || 'Во время работы интерфейса модуля произошёл сбой. Ядро OneCoreAI продолжает работать в штатном режиме.'}
          </p>
          {onOpenModules && (
            <div className="mt-4">
              <button
                type="button"
                onClick={onOpenModules}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
              >
                <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                Открыть управление модулями
              </button>
            </div>
          )}
        </div>
      </PageContent>
    </PageLayout>
  );
}

export const BuiltinModulePageOutlet: React.FC<{
  context: BuiltinUiPageContext;
  onOpenModules?: () => void;
}> = ({ context, onOpenModules }) => {
  const matched = resolveBuiltinModuleMatch(context);
  if (!matched) return null;

  if (matched.status !== 'active') {
    return (
      <ModuleStatusFallbackCard
        moduleId={matched.entry.moduleId}
        mode={matched.status}
        message={matched.error}
        onOpenModules={onOpenModules}
      />
    );
  }

  return (
    <ModuleErrorBoundary moduleId={matched.entry.moduleId} onOpenModules={onOpenModules}>
      {matched.entry.render(context)}
    </ModuleErrorBoundary>
  );
};
