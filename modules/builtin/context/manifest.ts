import type { ModuleManifest } from '../../sdk';

export const contextModuleManifest: ModuleManifest = {
  id: 'context',
  name: 'Контекст и проекты',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Стандартный модуль управления проектами, задачами, процессами, файлами, историей и памятью.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Регистрация страниц раздела «Контекст»', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров модуля контекста', required: false },
    { id: 'configuration.write', reason: 'Изменение параметров модуля контекста', required: false },
  ],
  contributions: {
    ui: [
      { id: 'projects-page', navId: 'projects', route: '/context/projects', title: 'Проекты', sectionId: 'context', order: 10 },
      { id: 'tasks-page', navId: 'tasks', route: '/context/tasks', title: 'Задачи', sectionId: 'context', order: 11 },
      { id: 'processes-page', navId: 'processes', route: '/context/processes', title: 'Процессы', sectionId: 'context', order: 12 },
      { id: 'files-page', navId: 'files', route: '/context/files', title: 'Файлы', sectionId: 'context', order: 13 },
      { id: 'project-history-page', navId: 'project-history', route: '/context/history', title: 'История проекта', sectionId: 'context', order: 14 },
      { id: 'memory-page', navId: 'memory', route: '/context/memory', title: 'Память', sectionId: 'context', order: 15 },
    ],
    blocks: [
      {
        id: 'block.work-activity',
        title: 'Рабочая активность',
        category: 'context',
        portability: 'reusable',
        description: 'Сводка проектов, задач в работе и процессов.',
      },
      {
        id: 'block.active-tasks',
        title: 'Активные задачи проекта',
        category: 'context',
        portability: 'reusable',
        description: 'Карточка задач с общим или независимым фильтром.',
      },
      {
        id: 'block.projects-plan-host',
        title: 'Панель плана проекта',
        category: 'context',
        portability: 'page-bound',
        allowedPageIds: ['page.projects'],
      },
    ],
    config: [
      {
        namespace: 'context.settings',
        schemaVersion: 1,
        defaults: {
          defaultProjectFilter: 'all',
          showArchivedProjects: false,
        },
      },
    ],
  },
};
