import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { TerminalPage } from '../../../src/pages/workspace/TerminalPage';

export const terminalUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'terminal',
    contributionId: 'terminal-page',
    navId: 'terminal',
    match: ({ tab }) => tab === 'terminal',
    render: () => <TerminalPage />,
  },
];
