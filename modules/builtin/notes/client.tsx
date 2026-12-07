import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { NotesPage } from '../../../src/pages/workspace/NotesPage';

export const notesUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'notes',
    contributionId: 'notes-page',
    navId: 'notes',
    match: ({ tab }) => tab === 'notes',
    render: () => <NotesPage />,
  },
];
