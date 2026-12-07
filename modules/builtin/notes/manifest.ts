import type { ModuleManifest } from '../../sdk';

export const notesModuleManifest: ModuleManifest = {
  id: 'notes',
  name: 'Заметки',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Встроенный модуль личных заметок с сохранением в локальное хранилище DATA и инструментами агента.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Отображение раздела заметок в навигации', required: true },
    { id: 'server.routes', reason: 'Регистрация CRUD API /api/notes', required: true },
    { id: 'agent.tools', reason: 'Доступ агента к чтению и созданию заметок', required: false },
    { id: 'configuration.read', reason: 'Чтение параметров модуля заметок', required: false },
    { id: 'configuration.write', reason: 'Обновление параметров модуля заметок', required: false },
    { id: 'storage.module.read', reason: 'Чтение изолированных данных модуля заметок', required: false },
    { id: 'storage.module.write', reason: 'Запись изолированных данных модуля заметок', required: false },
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
    tools: [
      {
        name: 'notes_list',
        description: 'List saved user notes with id, title, updatedAt, and a brief preview.',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'integer', description: 'Optional maximum number of notes to return (1-100)' },
          },
          required: [],
          additionalProperties: false,
        },
      },
      {
        name: 'notes_create',
        description: 'Create a new personal note in OneCoreAI notes storage (ACT mode only).',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', maxLength: 160, description: 'Short note title' },
            content: { type: 'string', maxLength: 50000, description: 'Markdown or plain text note body' },
          },
          required: ['title', 'content'],
          additionalProperties: false,
        },
      },
    ],
    config: [
      {
        namespace: 'notes.settings',
        schemaVersion: 1,
        defaults: {
          defaultSort: 'updatedAt',
          maxNotesHint: 500,
        },
      },
    ],
  },
};
