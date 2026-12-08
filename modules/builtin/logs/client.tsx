import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { DebugFlowPage } from '../../../src/pages/context/DebugFlowPage';
import { ErrorRegistryPage } from '../../../src/pages/logs/ErrorRegistryPage';
import { OperationsLogPage } from '../../../src/pages/logs/OperationsLogPage';
import { TasksHistoryPage } from '../../../src/pages/logs/TasksHistoryPage';

export const logsUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'logs',
    contributionId: 'operations-log-page',
    navId: 'operations-log',
    match: ({ tab }) => tab === 'operations-log' || tab === 'permissions' || tab === 'error-log',
    render: ({ tab }) => (
      <OperationsLogPage
        initialView={tab === 'permissions' ? 'permissions' : tab === 'error-log' ? 'errors' : undefined}
      />
    ),
  },
  {
    moduleId: 'logs',
    contributionId: 'tasks-history-page',
    navId: 'tasks-history',
    match: ({ tab }) => tab === 'tasks-history',
    render: () => <TasksHistoryPage />,
  },
  {
    moduleId: 'logs',
    contributionId: 'error-registry-page',
    navId: 'error-registry',
    match: ({ tab }) => tab === 'error-registry',
    render: () => <ErrorRegistryPage />,
  },
  {
    moduleId: 'logs',
    contributionId: 'debug-flow-page',
    navId: 'debug-flow',
    match: ({ tab }) => tab === 'debug-flow',
    render: () => <DebugFlowPage />,
  },
];
