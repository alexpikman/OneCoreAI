import type { ModuleManifest } from '../../sdk';

export const notesModuleManifest: ModuleManifest = {
  id: 'notes',
  name: 'Заметки',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Встроенный модуль личных заметок с сохранением в локальное хранилище DATA.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Отображение раздела заметок в навигации', required: true },
    { id: 'server.routes', reason: 'Регистрация CRUD API /api/notes', required: true },
  ],
  contributions: {
    ui: [
      {
        id: 'notes-page',
        navId: 'notes',
        route: '/notes',
        title: 'Заметки',
        order: 20,
      },
    ],
    server: [
      {
        id: 'notes-api',
        basePath: '/api/notes',
        methods: ['GET', 'POST', 'PUT', 'DELETE'],
        authRequired: true,
      },
    ],
  },
};
