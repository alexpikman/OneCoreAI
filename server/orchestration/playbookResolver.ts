import {
  getEffectiveRoleContracts,
  intersectCapabilities,
  type ModelTier,
  type RoleCapabilityContract,
} from './roleContracts';
import {
  checkPhaseRoleAdmission,
  DEFAULT_ROLE_ADMISSION_PROFILES,
  resolveStrictRoleContract,
  type PhaseAdmissionResult,
  type PlaybookActivityType,
  type PlaybookDefinition,
  type PlaybookPhase,
  type RoleAdmissionProfile,
} from './playbookValidator';

export interface SnapshotPhaseCandidate {
  roleId: string;
  knowledgeDocId: string;
  specialization: string;
  readOnly: boolean;
  modelTier: ModelTier;
  effectiveCapabilities: string[];
  isDeclaredPhaseRole: boolean;
}

export interface PlaybookExecutionSnapshot {
  snapshotId: string;
  createdAt: string;
  playbookId: string;
  playbookVersion: string;
  intent: { id: string; version: string };
  budgets: PlaybookDefinition['budgets'];
  roleContracts: Record<string, RoleCapabilityContract>;
  roleProfiles: Record<string, RoleAdmissionProfile>;
  candidatesByPhase: Record<string, SnapshotPhaseCandidate[]>;
  rejectedByPhase: Record<string, Array<{ roleId: string; reasons: string[] }>>;
}

export interface RuntimeResolutionRecord {
  snapshotId: string;
  phaseId: string;
  selectionMode: PlaybookPhase['selection'];
  strategy: 'fixed' | 'system_scoring' | 'agent_choice' | 'agent_choice_fallback' | 'denied';
  admitted: boolean;
  selectedRoleId: string | null;
  selectedKnowledgeDocId: string | null;
  selectedSpecialization: string | null;
  selectedScore: number | null;
  candidatesConsidered: Array<{
    roleId: string;
    specialization: string;
    modelTier: ModelTier;
    score: number;
  }>;
  rejectedChoices: Array<{
    roleId: string;
    specialization?: string;
    reason: string;
  }>;
  reason: string;
  timestamp: string;
}

export interface AgentChoiceProposal {
  role?: string;
  specialization?: string;
  reason?: string;
}

function scoreModelTierAffinity(activityType: PlaybookActivityType, tier: ModelTier): number {
  if (activityType === 'analysis') {
    if (tier === 'standard') return 40;
    if (tier === 'strong') return 30;
    return 25;
  }
  if (activityType === 'execution') {
    if (tier === 'strong') return 45;
    if (tier === 'standard') return 30;
    return 10;
  }
  // verification
  if (tier === 'strong') return 45;
  if (tier === 'standard') return 35;
  return 15;
}

function scoreCandidate(
  phase: PlaybookPhase,
  candidate: SnapshotPhaseCandidate,
  context?: Record<string, unknown>,
): number {
  let score = 0;

  // 1. Specialization preference order
  if (phase.selection === 'fixed' && phase.fixed_specialization === candidate.specialization) {
    score += 200;
  } else if (Array.isArray(phase.allowed_specializations) && phase.allowed_specializations.length > 0) {
    const idx = phase.allowed_specializations.indexOf(candidate.specialization);
    if (idx >= 0) {
      score += Math.max(40, 120 - idx * 15);
    }
  }

  // 2. Role hint affinity when phase.role is one of the valid admitted candidates
  if (candidate.isDeclaredPhaseRole) {
    score += 25;
  }

  // 3. Activity type <-> ModelTier affinity
  score += scoreModelTierAffinity(phase.activity_type, candidate.modelTier);

  // 4. Optional context model tier hint without allowing un-admitted roles
  if (typeof context?.preferredModelTier === 'string' && context.preferredModelTier === candidate.modelTier) {
    score += 15;
  }

  // 5. Least privilege preference: prefer tightest capability surface covering requirements
  const excessCapabilities = Math.max(
    0,
    candidate.effectiveCapabilities.length - phase.required_capabilities.length,
  );
  score += Math.max(0, 20 - excessCapabilities * 2);

  return score;
}

export function createPlaybookExecutionSnapshot(
  playbook: PlaybookDefinition,
  options?: {
    projectAllowedTools?: string[];
    roleProfiles?: Record<string, RoleAdmissionProfile>;
  },
): PlaybookExecutionSnapshot {
  const effectiveContracts = structuredClone(getEffectiveRoleContracts());
  const roleProfiles: Record<string, RoleAdmissionProfile> = structuredClone({
    ...DEFAULT_ROLE_ADMISSION_PROFILES,
    ...(options?.roleProfiles ?? {}),
  });

  const candidatesByPhase: Record<string, SnapshotPhaseCandidate[]> = {};
  const rejectedByPhase: Record<string, Array<{ roleId: string; reasons: string[] }>> = {};

  for (const phase of playbook.phases) {
    const candidates: SnapshotPhaseCandidate[] = [];
    const rejected: Array<{ roleId: string; reasons: string[] }> = [];
    const declaredRoleKey = resolveStrictRoleContract(phase.role)?.roleKey ?? phase.role;

    const rolesToEvaluate =
      phase.selection === 'fixed'
        ? [declaredRoleKey]
        : Object.keys(effectiveContracts);

    for (const roleKey of rolesToEvaluate) {
      const contract = effectiveContracts[roleKey];
      if (!contract) {
        rejected.push({
          roleId: roleKey,
          reasons: [`Роль "${roleKey}" не найдена в ROLE_CONTRACTS.`],
        });
        continue;
      }

      const candidateAdmission = checkPhaseRoleAdmission(
        { ...phase, role: roleKey },
        {
          projectAllowedTools: options?.projectAllowedTools,
          roleProfiles,
        },
      );

      if (!candidateAdmission.admitted) {
        rejected.push({ roleId: roleKey, reasons: candidateAdmission.reasons });
        continue;
      }

      const profile = roleProfiles[roleKey];
      const allowedSet =
        Array.isArray(phase.allowed_specializations) && phase.allowed_specializations.length > 0
          ? new Set(phase.allowed_specializations)
          : null;

      const matchingSpecializations = (profile?.specializations ?? []).filter((spec) => {
        if (phase.selection === 'fixed') return spec === phase.fixed_specialization;
        if (allowedSet) return allowedSet.has(spec);
        return true;
      });

      for (const spec of matchingSpecializations) {
        candidates.push({
          roleId: contract.roleKey,
          knowledgeDocId: contract.knowledgeDocId,
          specialization: spec,
          readOnly: contract.readOnly,
          modelTier: contract.modelTier,
          effectiveCapabilities: [...candidateAdmission.effectiveCapabilities],
          isDeclaredPhaseRole: contract.roleKey === declaredRoleKey,
        });
      }
    }

    candidatesByPhase[phase.id] = candidates;
    rejectedByPhase[phase.id] = rejected;
  }

  return Object.freeze({
    snapshotId: `snap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: new Date().toISOString(),
    playbookId: playbook.id,
    playbookVersion: playbook.version,
    intent: structuredClone(playbook.intent),
    budgets: structuredClone(playbook.budgets),
    roleContracts: effectiveContracts,
    roleProfiles,
    candidatesByPhase,
    rejectedByPhase,
  });
}

export function resolvePhaseRuntimeCandidate(params: {
  snapshot: PlaybookExecutionSnapshot;
  phase: PlaybookPhase;
  projectAllowedTools?: string[];
  agentChoice?: AgentChoiceProposal | null;
  context?: Record<string, unknown>;
  strictAgentChoice?: boolean;
}): {
  admitted: boolean;
  candidate: SnapshotPhaseCandidate | null;
  admission: PhaseAdmissionResult;
  resolution: RuntimeResolutionRecord;
} {
  const { snapshot, phase, projectAllowedTools, agentChoice, context } = params;
  const rawCandidates = snapshot.candidatesByPhase[phase.id] ?? [];
  const rejectedChoices: RuntimeResolutionRecord['rejectedChoices'] = [];

  // Re-verify live constraints (e.g., live projectAllowedTools cannot be bypassed by older snapshot)
  const liveAdmitted: Array<{ candidate: SnapshotPhaseCandidate; liveCapabilities: string[]; score: number }> = [];

  for (const candidate of rawCandidates) {
    const contract = snapshot.roleContracts[candidate.roleId];
    if (!contract) {
      rejectedChoices.push({
        roleId: candidate.roleId,
        specialization: candidate.specialization,
        reason: 'Роль отсутствует в Snapshot contracts.',
      });
      continue;
    }

    const liveCaps = Array.isArray(projectAllowedTools)
      ? intersectCapabilities(projectAllowedTools, contract).filter((cap) =>
          candidate.effectiveCapabilities.includes(cap),
        )
      : [...candidate.effectiveCapabilities];

    const liveCheck = checkPhaseRoleAdmission(
      {
        ...phase,
        role: candidate.roleId,
        ...(phase.selection !== 'fixed'
          ? { allowed_specializations: [candidate.specialization] }
          : {}),
      },
      {
        projectAllowedTools,
        roleProfiles: snapshot.roleProfiles,
      },
    );

    if (!liveCheck.admitted) {
      rejectedChoices.push({
        roleId: candidate.roleId,
        specialization: candidate.specialization,
        reason: liveCheck.reasons.join('; '),
      });
      continue;
    }

    const liveCandidate: SnapshotPhaseCandidate = {
      ...candidate,
      effectiveCapabilities: liveCaps,
    };
    liveAdmitted.push({
      candidate: liveCandidate,
      liveCapabilities: liveCaps,
      score: scoreCandidate(phase, liveCandidate, context),
    });
  }

  liveAdmitted.sort(
    (a, b) =>
      b.score - a.score ||
      a.candidate.roleId.localeCompare(b.candidate.roleId) ||
      a.candidate.specialization.localeCompare(b.candidate.specialization),
  );

  const consideredSummary = liveAdmitted.map((item) => ({
    roleId: item.candidate.roleId,
    specialization: item.candidate.specialization,
    modelTier: item.candidate.modelTier,
    score: item.score,
  }));

  if (liveAdmitted.length === 0) {
    const fallbackReasons =
      rejectedChoices.length > 0
        ? rejectedChoices.map((r) => `${r.roleId}: ${r.reason}`)
        : (snapshot.rejectedByPhase[phase.id] ?? []).flatMap((r) => r.reasons);
    const reason =
      fallbackReasons.length > 0
        ? fallbackReasons.join('; ')
        : `Нет допущенных кандидатов для фазы "${phase.id}" (${phase.selection}).`;

    return {
      admitted: false,
      candidate: null,
      admission: {
        phaseId: phase.id,
        roleId: phase.role,
        admitted: false,
        contract: snapshot.roleContracts[resolveStrictRoleContract(phase.role)?.roleKey ?? ''] ?? null,
        effectiveCapabilities: [],
        reasons: [reason],
      },
      resolution: {
        snapshotId: snapshot.snapshotId,
        phaseId: phase.id,
        selectionMode: phase.selection,
        strategy: 'denied',
        admitted: false,
        selectedRoleId: null,
        selectedKnowledgeDocId: null,
        selectedSpecialization: null,
        selectedScore: null,
        candidatesConsidered: consideredSummary,
        rejectedChoices,
        reason,
        timestamp: new Date().toISOString(),
      },
    };
  }

  let chosen = liveAdmitted[0];
  let strategy: RuntimeResolutionRecord['strategy'] =
    phase.selection === 'fixed' ? 'fixed' : 'system_scoring';
  let reason =
    phase.selection === 'fixed'
      ? `Фиксированная специализация ${chosen.candidate.specialization} (${chosen.candidate.roleId}).`
      : `Динамический Runtime Resolver (system_choice) выбрал ${chosen.candidate.roleId}/${chosen.candidate.specialization} (score=${chosen.score}).`;

  if (phase.selection === 'agent_choice' && agentChoice && (agentChoice.role || agentChoice.specialization)) {
    const requestedRoleKey = agentChoice.role
      ? resolveStrictRoleContract(agentChoice.role)?.roleKey ?? agentChoice.role
      : undefined;
    const requestedSpec = agentChoice.specialization?.trim();

    const matched = liveAdmitted.find((item) => {
      const roleMatch = !requestedRoleKey || item.candidate.roleId === requestedRoleKey;
      const specMatch = !requestedSpec || item.candidate.specialization === requestedSpec;
      return roleMatch && specMatch;
    });

    if (matched) {
      chosen = matched;
      strategy = 'agent_choice';
      reason =
        agentChoice.reason?.trim() ||
        `Runtime Resolver принял выбор агента (agent_choice): ${chosen.candidate.roleId}/${chosen.candidate.specialization}.`;
    } else {
      const rejectLabel = `${requestedRoleKey || '*'}${requestedSpec ? `/${requestedSpec}` : ''}`;
      const rejectReason = `Предложенный агентом кандидат "${rejectLabel}" не входит в допущенный пул Snapshot или нарушает ограничения фазы.`;
      rejectedChoices.push({
        roleId: requestedRoleKey || '*',
        ...(requestedSpec ? { specialization: requestedSpec } : {}),
        reason: rejectReason,
      });

      if (params.strictAgentChoice) {
        return {
          admitted: false,
          candidate: null,
          admission: {
            phaseId: phase.id,
            roleId: requestedRoleKey || phase.role,
            admitted: false,
            contract: null,
            effectiveCapabilities: [],
            reasons: [rejectReason],
          },
          resolution: {
            snapshotId: snapshot.snapshotId,
            phaseId: phase.id,
            selectionMode: phase.selection,
            strategy: 'denied',
            admitted: false,
            selectedRoleId: null,
            selectedKnowledgeDocId: null,
            selectedSpecialization: null,
            selectedScore: null,
            candidatesConsidered: consideredSummary,
            rejectedChoices,
            reason: rejectReason,
            timestamp: new Date().toISOString(),
          },
        };
      }

      strategy = 'agent_choice_fallback';
      reason = `${rejectReason} Выполнен безопасный fallback на ${chosen.candidate.roleId}/${chosen.candidate.specialization}.`;
    }
  } else if (phase.selection === 'agent_choice') {
    reason = `Runtime Resolver (agent_choice -> автовыбор из Snapshot) назначил ${chosen.candidate.roleId}/${chosen.candidate.specialization} (score=${chosen.score}).`;
  }

  const contract = snapshot.roleContracts[chosen.candidate.roleId] ?? null;

  return {
    admitted: true,
    candidate: chosen.candidate,
    admission: {
      phaseId: phase.id,
      roleId: chosen.candidate.roleId,
      admitted: true,
      contract,
      effectiveCapabilities: [...chosen.liveCapabilities],
      reasons: [],
    },
    resolution: {
      snapshotId: snapshot.snapshotId,
      phaseId: phase.id,
      selectionMode: phase.selection,
      strategy,
      admitted: true,
      selectedRoleId: chosen.candidate.roleId,
      selectedKnowledgeDocId: chosen.candidate.knowledgeDocId,
      selectedSpecialization: chosen.candidate.specialization,
      selectedScore: chosen.score,
      candidatesConsidered: consideredSummary,
      rejectedChoices,
      reason,
      timestamp: new Date().toISOString(),
    },
  };
}
