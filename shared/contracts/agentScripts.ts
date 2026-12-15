export type AgentScriptCategory =
  | 'discovery'
  | 'optimization'
  | 'audit'
  | 'diagnostics'
  | 'custom';

export type AgentScriptExecutionMode =
  | 'project-inventory'
  | 'symbol-search'
  | 'context-pack'
  | 'config-audit'
  | 'runtime-diagnostics';

export interface AgentScriptDefinition {
  id: string;
  name: string;
  category: AgentScriptCategory;
  description: string;
  assignedAgentId: string;
  trigger: string;
  triggerKeywords: string[];
  mode: AgentScriptExecutionMode;
  patternOrQuery: string;
  excludeGlobs: string[];
  maxItems: number;
  readOnly: boolean;
  enabled: boolean;
  autoDelegate: boolean;
  builtin: boolean;
  executionCount: number;
  avgDurationMs: number;
  lastRunAt: string | null;
  lastRunStatus: 'idle' | 'success' | 'error';
  lastRunSummary: string | null;
  updatedAt: string;
}

export interface AgentScriptsSettings {
  autoDelegateDiscoveryToResearcher: boolean;
  defaultResearcherAgentId: string;
  autoInjectIntoSubagent: boolean;
  readOnlyStrict: boolean;
  maxOutputChars: number;
}

export interface AgentScriptsStoreState {
  version: 1;
  settings: AgentScriptsSettings;
  scripts: AgentScriptDefinition[];
  updatedAt: string;
}

export interface AgentScriptTargetOption {
  id: string;
  label: string;
  kind: 'role' | 'custom-subagent';
  readOnly: boolean;
}

export interface AgentScriptRunResult {
  ok: boolean;
  scriptId: string;
  scriptName: string;
  assignedAgentId: string;
  projectId: string | null;
  durationMs: number;
  summary: string;
  output: string;
  matchedFiles: string[];
  truncated: boolean;
  executedAt: string;
}

export const AGENT_SCRIPT_CATEGORY_LABELS: Record<AgentScriptCategory, string> = {
  discovery: 'Исследование проекта',
  optimization: 'Оптимизация контекста',
  audit: 'Аудит и проверка',
  diagnostics: 'Диагностика',
  custom: 'Пользовательский',
};

export const AGENT_SCRIPT_MODE_LABELS: Record<AgentScriptExecutionMode, string> = {
  'project-inventory': 'Инвентаризация и карта файлов проекта',
  'symbol-search': 'Поиск символов, маршрутов и импортов',
  'context-pack': 'Компактная сборка контекста задачи',
  'config-audit': 'Проверка конфигов и точек входа',
  'runtime-diagnostics': 'Снимок runtime и ошибок',
};
