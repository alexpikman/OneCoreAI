import fs from 'node:fs';
import path from 'node:path';
import {
  AGENT_TOOL_POLICY_BASELINE,
  authorityModeToPolicyTier,
  canonicalizePolicyToolId,
  createDefaultAgentToolPolicy,
  normalizeAgentToolPolicy,
  type AgentToolPolicyDocument,
  type AgentToolPolicyOverride,
  type AgentToolPolicyTier,
  type ToolAccessDecision,
} from '../shared/contracts/agentToolPolicy';

const POLICY_REL_PATH = path.join('config', 'agent-tool-policy.json');

export interface EffectiveToolTierResolution {
  toolId: string;
  tier: AgentToolPolicyTier;
  decision: ToolAccessDecision;
  baselineDecision: ToolAccessDecision;
  overridden: boolean;
  allowInPlan: boolean | null;
  allowInPlanOverridden: boolean;
  inheritedFromGroup: boolean;
}

export interface EffectiveToolPolicySnapshot {
  lite: ToolAccessDecision;
  standard: ToolAccessDecision;
  profi: ToolAccessDecision;
  allowInPlan: boolean;
  overriddenTiers: AgentToolPolicyTier[];
  allowInPlanOverridden: boolean;
  hasAnyOverride: boolean;
}

export function resolveAgentToolPolicyPath(rootDir = process.env.ONECORE_APP_ROOT || process.cwd()): string {
  const base = path.resolve(rootDir);
  const explicitPolicyPath = process.env.ONECORE_TOOL_POLICY_PATH?.trim();
  const appRoot = path.resolve(process.env.ONECORE_APP_ROOT || process.cwd());
  if (explicitPolicyPath && (base === appRoot || base === path.resolve(process.cwd()))) {
    return path.resolve(explicitPolicyPath);
  }
  const target = path.resolve(base, POLICY_REL_PATH);
  const rel = path.relative(base, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Недопустимый путь файла политики инструментов ядра.');
  }
  return target;
}

export function readAgentToolPolicy(rootDir?: string): AgentToolPolicyDocument {
  const policyPath = resolveAgentToolPolicyPath(rootDir);
  try {
    if (!fs.existsSync(policyPath)) {
      return createDefaultAgentToolPolicy();
    }
    const raw = fs.readFileSync(policyPath, 'utf-8');
    if (!raw.trim()) return createDefaultAgentToolPolicy();
    return normalizeAgentToolPolicy(JSON.parse(raw));
  } catch {
    return createDefaultAgentToolPolicy();
  }
}

function writeAtomicJsonFile(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}`;
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    if (fs.existsSync(tempPath)) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }
}

export function writeAgentToolPolicy(
  input: unknown,
  options?: { rootDir?: string; updatedBy?: string },
): AgentToolPolicyDocument {
  const normalized = normalizeAgentToolPolicy(input);
  const doc: AgentToolPolicyDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    updatedBy: options?.updatedBy ?? normalized.updatedBy ?? 'tool-access-module',
    toolOverrides: normalized.toolOverrides,
    roleOverrides: normalized.roleOverrides,
  };
  const policyPath = resolveAgentToolPolicyPath(options?.rootDir);
  writeAtomicJsonFile(policyPath, doc);
  return doc;
}

export function resetAgentToolPolicy(options?: { rootDir?: string; updatedBy?: string }): AgentToolPolicyDocument {
  const clean: AgentToolPolicyDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    updatedBy: options?.updatedBy ?? 'tool-access-reset',
    toolOverrides: {},
    roleOverrides: {},
  };
  const policyPath = resolveAgentToolPolicyPath(options?.rootDir);
  writeAtomicJsonFile(policyPath, clean);
  return clean;
}

export function resolveToolAccessInMode(
  rawToolId: string,
  authorityMode: unknown,
  options?: { policy?: AgentToolPolicyDocument; rootDir?: string; moduleToolReadOnly?: boolean; moduleToolRequiresConfirmation?: boolean },
): EffectiveToolTierResolution {
  const toolId = canonicalizePolicyToolId(rawToolId);
  const tier = authorityModeToPolicyTier(authorityMode);
  const policy = options?.policy ?? readAgentToolPolicy(options?.rootDir);
  const baseline = AGENT_TOOL_POLICY_BASELINE[toolId];

  const defaultDecisionForTier = (): ToolAccessDecision => {
    if (baseline) return baseline[tier];
    if (options?.moduleToolRequiresConfirmation && tier !== 'profi') return 'confirm';
    return 'allow';
  };

  const baselineDecision = defaultDecisionForTier();
  const directOverride: AgentToolPolicyOverride | undefined = policy.toolOverrides[toolId];
  const parentOverride: AgentToolPolicyOverride | undefined =
    baseline?.parentGroupId ? policy.toolOverrides[baseline.parentGroupId] : undefined;

  let decision = baselineDecision;
  let overridden = false;
  let inheritedFromGroup = false;

  if (directOverride?.[tier] !== undefined) {
    decision = directOverride[tier]!;
    overridden = true;
  } else if (parentOverride?.[tier] !== undefined) {
    decision = parentOverride[tier]!;
    overridden = true;
    inheritedFromGroup = true;
  }

  let allowInPlan: boolean | null = null;
  let allowInPlanOverridden = false;
  if (typeof directOverride?.allowInPlan === 'boolean') {
    allowInPlan = directOverride.allowInPlan;
    allowInPlanOverridden = true;
  } else if (typeof parentOverride?.allowInPlan === 'boolean') {
    allowInPlan = parentOverride.allowInPlan;
    allowInPlanOverridden = true;
  } else if (baseline) {
    allowInPlan = baseline.allowInPlan;
  } else if (typeof options?.moduleToolReadOnly === 'boolean') {
    allowInPlan = options.moduleToolReadOnly;
  }

  return {
    toolId,
    tier,
    decision,
    baselineDecision,
    overridden,
    allowInPlan,
    allowInPlanOverridden,
    inheritedFromGroup,
  };
}

export function resolveToolAllTiersSnapshot(
  rawToolId: string,
  options?: { policy?: AgentToolPolicyDocument; rootDir?: string; moduleToolReadOnly?: boolean; moduleToolRequiresConfirmation?: boolean },
): EffectiveToolPolicySnapshot {
  const policy = options?.policy ?? readAgentToolPolicy(options?.rootDir);
  const liteRes = resolveToolAccessInMode(rawToolId, 'standard', { ...options, policy });
  const stdRes = resolveToolAccessInMode(rawToolId, 'god', { ...options, policy });
  const profiRes = resolveToolAccessInMode(rawToolId, 'profi', { ...options, policy });
  const overriddenTiers: AgentToolPolicyTier[] = [];
  if (liteRes.overridden) overriddenTiers.push('lite');
  if (stdRes.overridden) overriddenTiers.push('standard');
  if (profiRes.overridden) overriddenTiers.push('profi');

  return {
    lite: liteRes.decision,
    standard: stdRes.decision,
    profi: profiRes.decision,
    allowInPlan: Boolean(liteRes.allowInPlan),
    overriddenTiers,
    allowInPlanOverridden: liteRes.allowInPlanOverridden,
    hasAnyOverride: overriddenTiers.length > 0 || liteRes.allowInPlanOverridden,
  };
}
