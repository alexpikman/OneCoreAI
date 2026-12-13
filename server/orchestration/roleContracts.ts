import { readOccConfig } from '../occ/occManager';
import { readAgentToolPolicy } from '../agentToolPolicyManager';

export type ModelTier = 'lightweight' | 'standard' | 'strong';

export interface RoleCapabilityContract {
  roleKey: string;
  knowledgeDocId: string;
  uiRoleId: string;
  title: string;
  readOnly: boolean;
  modelTier: ModelTier;
  allowedCapabilities: string[];
}

export const ROLE_CONTRACTS: Record<string, RoleCapabilityContract> = {
  coordinator: {
    roleKey: 'coordinator',
    knowledgeDocId: 'role.coordinator',
    uiRoleId: 'role-architect',
    title: 'Координатор',
    readOnly: true,
    modelTier: 'standard',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge'],
  },
  manager: {
    roleKey: 'manager',
    knowledgeDocId: 'role.manager',
    uiRoleId: 'role-architect',
    title: 'Менеджер',
    readOnly: true,
    modelTier: 'strong',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge', 'approve_graph'],
  },
  dispatcher: {
    roleKey: 'dispatcher',
    knowledgeDocId: 'role.dispatcher',
    uiRoleId: 'role-architect',
    title: 'Диспетчер',
    readOnly: true,
    modelTier: 'lightweight',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge', 'decompose_tasks'],
  },
  researcher: {
    roleKey: 'researcher',
    knowledgeDocId: 'role.researcher',
    uiRoleId: 'role-reviewer',
    title: 'Исследователь',
    readOnly: true,
    modelTier: 'lightweight',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge'],
  },
  analyst: {
    roleKey: 'analyst',
    knowledgeDocId: 'role.analyst',
    uiRoleId: 'role-reviewer',
    title: 'Аналитик',
    readOnly: true,
    modelTier: 'standard',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge'],
  },
  architect: {
    roleKey: 'architect',
    knowledgeDocId: 'role.architect',
    uiRoleId: 'role-architect',
    title: 'Архитектор',
    readOnly: true,
    modelTier: 'strong',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge'],
  },
  developer: {
    roleKey: 'developer',
    knowledgeDocId: 'role.developer',
    uiRoleId: 'role-developer',
    title: 'Разработчик',
    readOnly: false,
    modelTier: 'strong',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge', 'write_file_proposal', 'run_command_proposal'],
  },
  coder: {
    roleKey: 'coder',
    knowledgeDocId: 'role.coder',
    uiRoleId: 'role-developer',
    title: 'Кодер',
    readOnly: false,
    modelTier: 'standard',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge', 'write_file_proposal'],
  },
  tester: {
    roleKey: 'tester',
    knowledgeDocId: 'role.tester',
    uiRoleId: 'role-qa',
    title: 'Тестировщик',
    readOnly: true,
    modelTier: 'standard',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge', 'run_command_proposal'],
  },
  qa: {
    roleKey: 'qa',
    knowledgeDocId: 'role.qa',
    uiRoleId: 'role-qa',
    title: 'QA-инженер',
    readOnly: true,
    modelTier: 'strong',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge', 'run_command_proposal'],
  },
  reviewer: {
    roleKey: 'reviewer',
    knowledgeDocId: 'role.reviewer',
    uiRoleId: 'role-reviewer',
    title: 'Ревьюер',
    readOnly: true,
    modelTier: 'strong',
    allowedCapabilities: ['read_file', 'search_code', 'list_files', 'read_knowledge'],
  },
};

function mergeRoleOverride(base: RoleCapabilityContract): RoleCapabilityContract {
  const occOverride = readOccConfig().roleOverrides?.[base.roleKey];
  const policyOverride = readAgentToolPolicy().roleOverrides?.[base.roleKey];
  if (!occOverride && !policyOverride) return base;

  const allowedCapabilities = Array.isArray(policyOverride?.allowedCapabilities)
    ? [...policyOverride.allowedCapabilities]
    : Array.isArray(occOverride?.allowedCapabilities)
      ? [...occOverride.allowedCapabilities]
      : base.allowedCapabilities;

  const readOnly =
    typeof policyOverride?.readOnly === 'boolean'
      ? policyOverride.readOnly
      : Array.isArray(policyOverride?.allowedCapabilities)
        ? !policyOverride.allowedCapabilities.includes('write_file_proposal')
        : typeof occOverride?.readOnly === 'boolean'
          ? occOverride.readOnly
          : base.readOnly;

  return {
    ...base,
    ...(occOverride?.title ? { title: occOverride.title } : {}),
    readOnly,
    ...(occOverride?.modelTier ? { modelTier: occOverride.modelTier } : {}),
    allowedCapabilities,
  };
}

export function getEffectiveRoleContracts(): Record<string, RoleCapabilityContract> {
  const result: Record<string, RoleCapabilityContract> = {};
  for (const [key, contract] of Object.entries(ROLE_CONTRACTS)) {
    result[key] = mergeRoleOverride(contract);
  }
  return result;
}

export function resolveRoleContract(roleInput: string): RoleCapabilityContract {
  const normalized = roleInput.trim().toLowerCase().replace(/^role[.-]/, '');
  return mergeRoleOverride(ROLE_CONTRACTS[normalized] ?? ROLE_CONTRACTS.analyst);
}

export function intersectCapabilities(projectAllowedTools: string[], contract: RoleCapabilityContract): string[] {
  const projectSet = new Set(projectAllowedTools);
  return contract.allowedCapabilities.filter((cap) => {
    if (cap === 'list_files' || cap === 'read_file') return projectSet.has('read_file');
    if (cap === 'search_code') return projectSet.has('search_code') && projectSet.has('read_file');
    if (cap === 'write_file_proposal') return !contract.readOnly && projectSet.has('write_file');
    if (cap === 'run_command_proposal') return projectSet.has('run_command');
    if (cap === 'read_knowledge' || cap === 'approve_graph' || cap === 'decompose_tasks') return true;
    return projectSet.has(cap);
  });
}
