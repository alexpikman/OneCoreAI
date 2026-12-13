import type { ModuleManifest } from '../../sdk';

export const toolAccessModuleManifest: ModuleManifest = {
  id: 'tool-access',
  name: 'Матрица доступа инструментов',
  version: '1.0.0',
  kind: 'builtin',
  description:
    'Подключаемый модуль управления 3-режимными правами инструментов (LITE / STANDARD / PROFI) и capability-матрицей ролей с записью в ядро проекта config/agent-tool-policy.json.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    {
      id: 'ui.navigation',
      reason: 'Отображение отдельного раздела «Доступ инструментов» и панели управления в реестре инструментов',
      required: true,
    },
    {
      id: 'server.routes',
      reason: 'Чтение и запись 3-режимной политики доступа в ядро проекта через /api/modules/tool-access/*',
      required: true,
    },
    {
      id: 'configuration.read',
      reason: 'Чтение настроек интерфейса модуля матрицы доступа',
      required: false,
    },
    {
      id: 'configuration.write',
      reason: 'Сохранение настроек и политики доступа в config/agent-tool-policy.json',
      required: false,
    },
  ],
  contributions: {
    ui: [
      {
        id: 'tool-access-page',
        navId: 'agent-tool-access',
        route: '/agents/tool-access',
        title: 'Доступ инструментов',
        sectionId: 'ai-agents',
        order: 33,
      },
    ],
    server: [
      {
        id: 'tool-access-api',
        basePath: '/api/modules/tool-access',
        methods: ['GET', 'PUT', 'POST'],
        authRequired: true,
      },
    ],
    config: [
      {
        namespace: 'tool-access.settings',
        schemaVersion: 1,
        defaults: {
          showHostTools: true,
          confirmBeforeCoreSave: true,
        },
      },
    ],
  },
};
