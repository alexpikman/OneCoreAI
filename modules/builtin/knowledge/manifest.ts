import type { ModuleManifest } from '../../sdk';

export const knowledgeModuleManifest: ModuleManifest = {
  id: 'knowledge',
  name: 'Знания и регламенты',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Стандартный модуль навыков, регламентов, схем поведения, Intelligence Library и справочников.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Регистрация страниц раздела «Знания»', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров библиотеки знаний', required: false },
    { id: 'configuration.write', reason: 'Изменение параметров библиотеки знаний', required: false },
  ],
  contributions: {
    ui: [
      { id: 'skills-page', navId: 'skills', route: '/knowledge/skills', title: 'Библиотека навыков', sectionId: 'knowledge', order: 20 },
      { id: 'instructions-page', navId: 'instructions', route: '/knowledge/instructions', title: 'Регламенты и схемы', sectionId: 'knowledge', order: 21 },
      { id: 'intelligence-library-page', navId: 'intelligence-library', route: '/knowledge/intelligence-library', title: 'Intelligence Library', sectionId: 'knowledge', order: 22 },
      { id: 'directories-page', navId: 'directories', route: '/knowledge/directories', title: 'Справочники', sectionId: 'knowledge', order: 23 },
    ],
    agent: [
      {
        id: 'knowledge-capabilities',
        summary: 'Подключает каталог навыков, регламентов и архитектурных схем для работы агентов.',
        skills: ['skills-directory', 'instructions-catalog', 'intelligence-library'],
        instructions: ['agent-handoff-schema', 'execution-playbooks'],
      },
    ],
    config: [
      {
        namespace: 'knowledge.settings',
        schemaVersion: 1,
        defaults: {
          defaultTab: 'catalog',
          compactCards: false,
        },
      },
    ],
  },
};
