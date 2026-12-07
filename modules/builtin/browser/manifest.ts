import type { ModuleManifest } from '../../sdk';

export const browserModuleManifest: ModuleManifest = {
  id: 'browser',
  name: 'Браузер',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Встроенный модуль публичного веб-поиска и чтения страниц с проверкой разрешений.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Отображение раздела браузера в навигации', required: true },
    { id: 'server.routes', reason: 'Регистрация API /api/browser/search и /api/browser/read', required: true },
    { id: 'network.http', reason: 'Выполнение публичных веб-запросов после подтверждения', required: true },
  ],
  contributions: {
    ui: [
      {
        id: 'browser-page',
        navId: 'browser',
        route: '/browser',
        title: 'Браузер',
        order: 30,
      },
    ],
    server: [
      {
        id: 'browser-search-api',
        basePath: '/api/browser/search',
        methods: ['GET'],
        authRequired: true,
      },
      {
        id: 'browser-read-api',
        basePath: '/api/browser/read',
        methods: ['GET'],
        authRequired: true,
      },
    ],
  },
};
