import { agentsUiPages } from '../../modules/builtin/agents/client';
import { browserUiPages } from '../../modules/builtin/browser/client';
import { contextUiPages } from '../../modules/builtin/context/client';
import { knowledgeUiPages } from '../../modules/builtin/knowledge/client';
import { logsUiPages } from '../../modules/builtin/logs/client';
import { modelsProvidersUiPages } from '../../modules/builtin/models-providers/client';
import { notesUiPages } from '../../modules/builtin/notes/client';
import { terminalUiPages } from '../../modules/builtin/terminal/client';
import { toolAccessUiPages } from '../../modules/builtin/tool-access/client';
import { registerBuiltinModulePages } from './uiRegistry';

let initialized = false;

export function ensureBuiltinUiModulesRegistered(): void {
  if (initialized) return;
  registerBuiltinModulePages([
    ...notesUiPages,
    ...browserUiPages,
    ...terminalUiPages,
    ...contextUiPages,
    ...knowledgeUiPages,
    ...agentsUiPages,
    ...logsUiPages,
    ...modelsProvidersUiPages,
    ...toolAccessUiPages,
  ]);
  initialized = true;
}
