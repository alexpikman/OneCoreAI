import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { AgentTeamPage } from '../../../src/pages/ai-resources/AgentTeamPage';
import { OneCoreConstructPage } from '../../../src/pages/ai-resources/OneCoreConstructPage';
import { SubAgentsPage } from '../../../src/pages/ai-resources/SubAgentsPage';

export const agentsUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'agents',
    contributionId: 'general-agent-page',
    navId: 'agent-roles',
    match: ({ tab, section }) => tab === 'models' && section === 'roles-pipeline',
    render: () => <AgentTeamPage />,
  },
  {
    moduleId: 'agents',
    contributionId: 'subagents-page',
    navId: 'subagents-delegation',
    match: ({ tab, section }) => tab === 'models' && section === 'subagents-delegation',
    render: () => <SubAgentsPage />,
  },
  {
    moduleId: 'agents',
    contributionId: 'one-core-construct-page',
    navId: 'one-core-construct',
    match: ({ tab }) => tab === 'one-core-construct',
    render: () => <OneCoreConstructPage />,
  },
];
