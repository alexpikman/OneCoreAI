import { ModelHubView } from '../../../src/components/models/ModelHubView';
import type { BuiltinReactPageRegistration } from '../../../src/modules/uiRegistry';
import { LlamaServerModelsPage } from '../../../src/pages/ai-resources/LlamaServerModelsPage';
import { LlamaServerSettingsPage } from '../../../src/pages/ai-resources/LlamaServerSettingsPage';
import { ProvidersPage } from '../../../src/pages/ai-resources/ProvidersPage';
import { VoiceSettingsPage } from '../../../src/pages/settings/VoiceSettingsPage';

const LLAMA_SETTINGS_SECTIONS = new Set([
  'engine-paths',
  'llama-launch',
  'llama-paged-attention',
  'llama-openai-api',
  'llama-benchmark',
]);

export const modelsProvidersUiPages: BuiltinReactPageRegistration[] = [
  {
    moduleId: 'models-providers',
    contributionId: 'providers-page',
    navId: 'provider-local',
    match: ({ tab, section }) => tab === 'models' && (section === 'providers' || section === 'model-manager' || !section),
    render: () => <ProvidersPage />,
  },
  {
    moduleId: 'models-providers',
    contributionId: 'llama-settings-page',
    navId: 'llama-settings',
    match: ({ tab, section }) =>
      (tab === 'models' || tab === 'settings') && Boolean(section && LLAMA_SETTINGS_SECTIONS.has(section)),
    render: () => <LlamaServerSettingsPage />,
  },
  {
    moduleId: 'models-providers',
    contributionId: 'voice-providers-page',
    navId: 'voice-providers',
    match: ({ tab, section }) => tab === 'models' && section === 'voice-providers',
    render: () => <VoiceSettingsPage view="providers" />,
  },
  {
    moduleId: 'models-providers',
    contributionId: 'llama-gguf-page',
    navId: 'llama-gguf',
    match: ({ tab, section }) => tab === 'models' && (section === 'llama-gguf' || section === 'model-search'),
    render: ({ section }) => section === 'model-search' ? <ModelHubView /> : <ModelHubView title="Модели GGUF" />,
  },
  {
    moduleId: 'models-providers',
    contributionId: 'llama-models-page',
    navId: 'llama-models',
    match: ({ tab, section }) => tab === 'models' && section === 'llama-models',
    render: () => <LlamaServerModelsPage />,
  },
  {
    moduleId: 'models-providers',
    contributionId: 'voice-models-page',
    navId: 'voice-models',
    match: ({ tab, section }) => tab === 'models' && section === 'voice-models',
    render: () => <VoiceSettingsPage view="models" />,
  },
];
