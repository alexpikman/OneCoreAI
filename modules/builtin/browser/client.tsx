import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { BrowserPage } from '../../../src/pages/workspace/BrowserPage';

export const browserUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'browser',
    contributionId: 'browser-page',
    navId: 'browser',
    match: ({ tab }) => tab === 'browser',
    render: () => <BrowserPage />,
  },
];
