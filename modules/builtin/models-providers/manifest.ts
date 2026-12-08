import type { ModuleManifest } from '../../sdk';

export const modelsProvidersModuleManifest: ModuleManifest = {
  id: 'models-providers',
  name: 'Провайдеры и модели',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Стандартный модуль локальных и облачных провайдеров, LlamaServer, GGUF-хаба и голосовых моделей.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Регистрация страниц разделов «Провайдеры» и «Модели»', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров моделей и провайдеров', required: false },
    { id: 'configuration.write', reason: 'Изменение параметров моделей и провайдеров', required: false },
  ],
  contributions: {
    ui: [
      { id: 'providers-page', navId: 'provider-local', route: '/models/providers', title: 'Провайдеры', sectionId: 'providers-group', order: 50 },
      { id: 'llama-settings-page', navId: 'llama-settings', route: '/models/llama-settings', title: 'LlamaServer', sectionId: 'providers-group', order: 51 },
      { id: 'voice-providers-page', navId: 'voice-providers', route: '/models/voice-providers', title: 'Голосовой сервер', sectionId: 'providers-group', order: 52 },
      { id: 'llama-gguf-page', navId: 'llama-gguf', route: '/models/llama-gguf', title: 'Модели GGUF', sectionId: 'models-group', order: 53 },
      { id: 'llama-models-page', navId: 'llama-models', route: '/models/llama-models', title: 'Установленные модели', sectionId: 'models-group', order: 54 },
      { id: 'voice-models-page', navId: 'voice-models', route: '/models/voice-models', title: 'Голосовые модели', sectionId: 'models-group', order: 55 },
    ],
    blocks: [
      {
        id: 'block.ai-infrastructure',
        title: 'AI-инфраструктура',
        category: 'ai',
        portability: 'portable',
        description: 'Активные провайдеры, модели и локальный рантайм.',
      },
    ],
    config: [
      {
        namespace: 'models.settings',
        schemaVersion: 1,
        defaults: {
          preferredProviderCategory: 'local',
          autoRefreshModels: true,
        },
      },
    ],
  },
};
