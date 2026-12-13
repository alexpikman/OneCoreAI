import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { AgentToolAccessPage } from '../../../src/pages/ai-resources/AgentToolAccessPage';

export const toolAccessUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'tool-access',
    contributionId: 'tool-access-page',
    navId: 'agent-tool-access',
    match: ({ tab }) => tab === 'agent-tool-access',
    render: () => <AgentToolAccessPage />,
  },
];
