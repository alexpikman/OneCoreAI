import type { ModuleManifest } from '../../sdk';

export const browserModuleManifest: ModuleManifest = {
  id: 'browser',
  name: 'Браузер',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Встроенный модуль публичного веб-поиска и чтения страниц с проверкой разрешений и защитой от SSRF.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Отображение раздела браузера в навигации', required: true },
    { id: 'server.routes', reason: 'Регистрация API /api/browser/search и /api/browser/read', required: true },
    { id: 'network.http', reason: 'Выполнение публичных веб-запросов после подтверждения', required: true },
    { id: 'agent.tools', reason: 'Публичный веб-поиск и чтение страниц агентом после подтверждения', required: false },
    { id: 'configuration.read', reason: 'Чтение параметров модуля браузера', required: false },
    { id: 'configuration.write', reason: 'Обновление параметров модуля браузера', required: false },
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
    tools: [
      {
        name: 'browser_search',
        description: 'Search public web pages using DuckDuckGo HTML search (requires network.http permission and user confirmation).',
        permissionKey: 'network.http',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', maxLength: 300, description: 'Public web search query' },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
      {
        name: 'browser_read',
        description: 'Read clean text from a public HTTPS webpage with SSRF validation (requires network.http permission and user confirmation).',
        permissionKey: 'network.http',
        inputSchema: {
          type: 'object',
          properties: {
            url: { type: 'string', maxLength: 1024, description: 'Public HTTPS URL to read' },
          },
          required: ['url'],
          additionalProperties: false,
        },
      },
    ],
    config: [
      {
        namespace: 'browser.settings',
        schemaVersion: 1,
        defaults: {
          maxSearchResults: 6,
          timeoutMs: 12000,
        },
      },
    ],
  },
};
