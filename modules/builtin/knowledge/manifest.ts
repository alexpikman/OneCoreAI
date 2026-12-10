import type { ModuleManifest } from '../../sdk';

export const knowledgeModuleManifest: ModuleManifest = {
  id: 'knowledge',
  name: 'Система OCAI',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Модуль интеллектуальной библиотеки, регламентов, навыков и справочников платформы.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Регистрация страниц раздела «Система OCAI»', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров раздела «Система OCAI»', required: false },
    { id: 'configuration.write', reason: 'Изменение параметров раздела «Система OCAI»', required: false },
  ],
  contributions: {
    ui: [
      { id: 'skills-page', navId: 'skills', route: '/knowledge/skills', title: 'Skills', sectionId: 'knowledge', order: 20 },
      { id: 'instructions-page', navId: 'instructions', route: '/knowledge/instructions', title: 'Regulations', sectionId: 'knowledge', order: 21 },
      { id: 'intelligence-library-page', navId: 'intelligence-library', route: '/knowledge/intelligence-library', title: 'Intelligence Library', sectionId: 'knowledge', order: 22 },
      { id: 'directories-page', navId: 'directories', route: '/knowledge/directories', title: 'References', sectionId: 'knowledge', order: 23 },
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
