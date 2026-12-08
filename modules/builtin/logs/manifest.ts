import type { ModuleManifest } from '../../sdk';

export const logsModuleManifest: ModuleManifest = {
  id: 'logs',
  name: 'Журналы и наблюдаемость',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Стандартный модуль журнала операций, истории задач, реестра ошибок и отладчика трассировки запросов.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Регистрация страниц раздела «Журналы»', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров наблюдаемости', required: false },
    { id: 'configuration.write', reason: 'Изменение параметров наблюдаемости', required: false },
  ],
  contributions: {
    ui: [
      { id: 'operations-log-page', navId: 'operations-log', route: '/logs/operations', title: 'Журнал операций', sectionId: 'logs', order: 40 },
      { id: 'tasks-history-page', navId: 'tasks-history', route: '/logs/tasks-history', title: 'История задач', sectionId: 'logs', order: 41 },
      { id: 'error-registry-page', navId: 'error-registry', route: '/logs/error-registry', title: 'Реестр ошибок', sectionId: 'logs', order: 42 },
      { id: 'debug-flow-page', navId: 'debug-flow', route: '/logs/debug-flow', title: 'Отладчик запросов', sectionId: 'logs', order: 43 },
    ],
    blocks: [
      {
        id: 'block.recent-operations',
        title: 'Последние операции и трассировка',
        category: 'observability',
        portability: 'reusable',
        description: 'Поток операций API и этапов General Agent.',
      },
      {
        id: 'block.attention-issues',
        title: 'Требует внимания',
        category: 'observability',
        portability: 'reusable',
        description: 'Оперативный список предупреждений и ошибок.',
      },
    ],
    config: [
      {
        namespace: 'logs.settings',
        schemaVersion: 1,
        defaults: {
          autoStreamEvents: true,
          maxVisibleEntries: 200,
        },
      },
    ],
  },
};
