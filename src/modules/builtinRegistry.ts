import { browserUiPages } from '../../modules/builtin/browser/client';
import { notesUiPages } from '../../modules/builtin/notes/client';
import { terminalUiPages } from '../../modules/builtin/terminal/client';
import { registerBuiltinModulePages } from './uiRegistry';

let initialized = false;

export function ensureBuiltinUiModulesRegistered(): void {
  if (initialized) return;
  registerBuiltinModulePages([...notesUiPages, ...browserUiPages, ...terminalUiPages]);
  initialized = true;
}
