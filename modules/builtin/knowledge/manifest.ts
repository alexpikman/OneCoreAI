import type { ModuleManifest } from '../../sdk';

export const knowledgeModuleManifest: ModuleManifest = {
  id: 'knowledge',
  name: 'Система',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Ядро OneCore AI: вся документация, One Core Construct, диагностика и системные тесты.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Регистрация страниц раздела «Система»', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров раздела «Система»', required: false },
    { id: 'configuration.write', reason: 'Изменение параметров раздела «Система»', required: false },
  ],
  contributions: {
    ui: [
      { id: 'intelligence-library-page', navId: 'intelligence-library', route: '/knowledge/intelligence-library', title: 'Вся документация', sectionId: 'knowledge', order: 20 },
      { id: 'one-core-construct-page', navId: 'one-core-construct', route: '/knowledge/one-core-construct', title: 'One Core Construct', sectionId: 'knowledge', order: 21 },
      { id: 'diagnostics-tests-page', navId: 'diagnostics-tests', route: '/knowledge/diagnostics-tests', title: 'Диагностика и тесты', sectionId: 'knowledge', order: 22 },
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
