import type { ModuleManifest } from '../../sdk';

export const terminalModuleManifest: ModuleManifest = {
  id: 'terminal',
  name: 'Терминал',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Встроенный модуль интерактивного терминала проектов (исполнение команд выполняется через защищённое ядро).',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Отображение раздела терминала в навигации', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров отображения терминала', required: false },
    { id: 'configuration.write', reason: 'Обновление параметров отображения терминала', required: false },
  ],
  contributions: {
    ui: [
      {
        id: 'terminal-page',
        navId: 'terminal',
        route: '/terminal',
        title: 'Терминал',
        order: 10,
      },
    ],
    config: [
      {
        namespace: 'terminal.settings',
        schemaVersion: 1,
        defaults: {
          maxHistoryEntries: 100,
        },
      },
    ],
  },
};
