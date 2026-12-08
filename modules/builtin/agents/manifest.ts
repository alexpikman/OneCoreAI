import type { ModuleManifest } from '../../sdk';

export const agentsModuleManifest: ModuleManifest = {
  id: 'agents',
  name: 'Агенты и оркестрация',
  version: '1.0.0',
  kind: 'builtin',
  description: 'Стандартный модуль настройки General Agent, SUB Agents и конструктора One Core Construct.',
  compatibility: {
    runtimeApiVersion: '1.0.0',
    minAppVersion: '1.0.0',
  },
  permissions: [
    { id: 'ui.navigation', reason: 'Регистрация страниц раздела «Агенты»', required: true },
    { id: 'configuration.read', reason: 'Чтение параметров модуля агентов', required: false },
    { id: 'configuration.write', reason: 'Изменение параметров модуля агентов', required: false },
  ],
  contributions: {
    ui: [
      { id: 'general-agent-page', navId: 'agent-roles', route: '/agents/general', title: 'General Agent', sectionId: 'ai-agents', order: 30 },
      { id: 'subagents-page', navId: 'subagents-delegation', route: '/agents/subagents', title: 'SUB Agents', sectionId: 'ai-agents', order: 31 },
      { id: 'one-core-construct-page', navId: 'one-core-construct', route: '/agents/one-core-construct', title: 'One Core Construct', sectionId: 'ai-agents', order: 32 },
    ],
    agent: [
      {
        id: 'agent-orchestration-roles',
        summary: 'Управляет ролями, системными указаниями, разрешениями и командным выполнением субагентов.',
        roles: ['general-agent', 'planner', 'implementer', 'reviewer'],
        instructions: ['plan-act-separation', 'subagent-delegation'],
      },
    ],
    config: [
      {
        namespace: 'agents.settings',
        schemaVersion: 1,
        defaults: {
          showPipelineOverview: true,
          defaultRoleTab: 'permissions',
        },
      },
    ],
  },
};
