import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { DirectoriesPage } from '../../../src/pages/ai-resources/DirectoriesPage';
import { InstructionsCatalogPage } from '../../../src/pages/ai-resources/InstructionsCatalogPage';
import { IntelligenceLibraryPage } from '../../../src/pages/ai-resources/IntelligenceLibraryPage';
import { OneCoreConstructPage } from '../../../src/pages/ai-resources/OneCoreConstructPage';
import { SkillsDirectoryPage } from '../../../src/pages/ai-resources/SkillsDirectoryPage';
import { DiagnosticsTestsPage } from '../../../src/pages/system/DiagnosticsTestsPage';

export const knowledgeUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'knowledge',
    contributionId: 'intelligence-library-page',
    navId: 'intelligence-library',
    match: ({ tab, section }) => tab === 'instructions' && section === 'intelligence-library',
    render: () => <IntelligenceLibraryPage />,
  },
  {
    moduleId: 'knowledge',
    contributionId: 'one-core-construct-page',
    navId: 'one-core-construct',
    match: ({ tab }) => tab === 'one-core-construct',
    render: () => <OneCoreConstructPage />,
  },
  {
    moduleId: 'knowledge',
    contributionId: 'diagnostics-tests-page',
    navId: 'diagnostics-tests',
    match: ({ tab }) => tab === 'diagnostics-tests',
    render: () => <DiagnosticsTestsPage />,
  },
  {
    moduleId: 'knowledge',
    contributionId: 'skills-page',
    navId: 'skills',
    match: ({ tab, section }) => tab === 'skills' || (tab === 'models' && section === 'skills-memory'),
    render: () => <SkillsDirectoryPage />,
  },
  {
    moduleId: 'knowledge',
    contributionId: 'instructions-page',
    navId: 'instructions',
    match: ({ tab, section }) => tab === 'instructions' && section !== 'intelligence-library',
    render: () => <InstructionsCatalogPage defaultTab="knowledge" />,
  },
  {
    moduleId: 'knowledge',
    contributionId: 'directories-page',
    navId: 'directories',
    match: ({ tab }) => tab === 'directories',
    render: () => <DirectoriesPage />,
  },
];
