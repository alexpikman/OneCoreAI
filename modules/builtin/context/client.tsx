import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { FilesPage } from '../../../src/pages/context/FilesPage';
import { ProcessesPage } from '../../../src/pages/context/ProcessesPage';
import { ProjectHistoryPage } from '../../../src/pages/context/ProjectHistoryPage';
import { ProjectsPage } from '../../../src/pages/context/ProjectsPage';
import { TasksPage } from '../../../src/pages/context/TasksPage';
import { MemoryPage } from '../../../src/pages/logs/MemoryPage';

export const contextUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'context',
    contributionId: 'projects-page',
    navId: 'projects',
    match: ({ tab }) => tab === 'projects',
    render: ({ hostProps }) => (
      <ProjectsPage
        planModalOpen={Boolean(hostProps?.planModalOpen ?? hostProps?.projectPlanModalOpen)}
        onClosePlanModal={
          typeof hostProps?.onClosePlanModal === 'function'
            ? (hostProps.onClosePlanModal as () => void)
            : typeof hostProps?.onCloseProjectPlanModal === 'function'
              ? (hostProps.onCloseProjectPlanModal as () => void)
              : () => {}
        }
      />
    ),
  },
  {
    moduleId: 'context',
    contributionId: 'tasks-page',
    navId: 'tasks',
    match: ({ tab }) => tab === 'tasks',
    render: ({ hostProps }) => (
      <TasksPage
        projectFilterId={typeof hostProps?.projectFilterId === 'string' ? hostProps.projectFilterId : ''}
        onProjectFilterChange={typeof hostProps?.onProjectFilterChange === 'function' ? (hostProps.onProjectFilterChange as (id: string) => void) : () => {}}
        onProjectCountChange={typeof hostProps?.onProjectCountChange === 'function' ? (hostProps.onProjectCountChange as (count: number) => void) : () => {}}
      />
    ),
  },
  {
    moduleId: 'context',
    contributionId: 'processes-page',
    navId: 'processes',
    match: ({ tab }) => tab === 'processes',
    render: ({ hostProps }) => (
      <ProcessesPage
        projectFilterId={typeof hostProps?.projectFilterId === 'string' ? hostProps.projectFilterId : ''}
        onProjectFilterChange={typeof hostProps?.onProjectFilterChange === 'function' ? (hostProps.onProjectFilterChange as (id: string) => void) : () => {}}
        onProjectCountChange={typeof hostProps?.onProjectCountChange === 'function' ? (hostProps.onProjectCountChange as (count: number) => void) : () => {}}
      />
    ),
  },
  {
    moduleId: 'context',
    contributionId: 'files-page',
    navId: 'files',
    match: ({ tab }) => tab === 'files',
    render: () => <FilesPage />,
  },
  {
    moduleId: 'context',
    contributionId: 'project-history-page',
    navId: 'project-history',
    match: ({ tab }) => tab === 'project-history',
    render: ({ hostProps }) => (
      <ProjectHistoryPage
        projectFilterId={typeof hostProps?.projectFilterId === 'string' ? hostProps.projectFilterId : ''}
        onProjectFilterChange={typeof hostProps?.onProjectFilterChange === 'function' ? (hostProps.onProjectFilterChange as (id: string) => void) : () => {}}
        onProjectCountChange={typeof hostProps?.onProjectCountChange === 'function' ? (hostProps.onProjectCountChange as (count: number) => void) : () => {}}
      />
    ),
  },
  {
    moduleId: 'context',
    contributionId: 'memory-page',
    navId: 'memory',
    match: ({ tab }) => tab === 'memory',
    render: () => <MemoryPage />,
  },
];
