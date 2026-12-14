import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { AgentTeamPage } from '../../../src/pages/ai-resources/AgentTeamPage';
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
];
