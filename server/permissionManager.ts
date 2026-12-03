import crypto from 'crypto';
import { getProjectById } from './projectsManager';

export type ProjectTool = 'read_file' | 'write_file' | 'run_command' | 'git' | 'search_code';

const LEGACY_DEFAULT_TOOLS: ProjectTool[] = [
  'read_file',
  'write_file',
  'run_command',
  'git',
  'search_code',
];

export function isProjectToolAllowed(projectId: string, tool: ProjectTool): boolean {
  const project = getProjectById(projectId);
  if (!project) return false;

  const allowedTools = Array.isArray(project.allowedTools)
    ? project.allowedTools
    : LEGACY_DEFAULT_TOOLS;

  return allowedTools.includes(tool);
}

export function assertProjectToolAllowed(projectId: string, tool: ProjectTool): void {
  if (!isProjectToolAllowed(projectId, tool)) {
    throw new Error(`Инструмент ${tool} отключён в разрешениях проекта.`);
  }
}

export function hasExplicitApproval(value: unknown): boolean {
  return value === true;
}

export const SIDE_EFFECT_PERMISSION_SCOPES = [
  'model.download',
  'model.manage',
  'filesystem.create-directory',
  'project.delete',
  'ssh.connect',
  'browser.network',
  'github.verify',
  'gateway.verify',
  'project.file.write',
  'project.terminal',
  'project.git.mutate',
  'project.undo',
  'agent.team-run',
  'agent.playbook-run',
  'agent.god-confirm',
  'agent.god-pro',
  'configuration.apply',
  'configuration.pair',
  'voice.model-download',
  'voice.model-manage',
  'voice.server-manage',
  'voice.audio',
] as const;

export type SideEffectPermissionScope = (typeof SIDE_EFFECT_PERMISSION_SCOPES)[number];

const SIDE_EFFECT_SCOPE_SET = new Set<string>(SIDE_EFFECT_PERMISSION_SCOPES);

export function isSideEffectPermissionScope(value: unknown): value is SideEffectPermissionScope {
  return typeof value === 'string' && SIDE_EFFECT_SCOPE_SET.has(value);
}

export function normalizeApprovalResource(resource: string): string {
  return resource.trim().slice(0, 180);
}

export interface PermissionDecision {
  allowed: boolean;
  actor: 'local-user' | 'unconfirmed';
  scope: SideEffectPermissionScope;
  resource: string;
  decidedAt: string;
}

export function evaluateSideEffectApproval(input: {
  approved: unknown;
  scope: SideEffectPermissionScope;
  resource: string;
}): PermissionDecision {
  const allowed = input.approved === true;
  const decision: PermissionDecision = {
    allowed,
    actor: allowed ? 'local-user' : 'unconfirmed',
    scope: input.scope,
    resource: normalizeApprovalResource(input.resource),
    decidedAt: new Date().toISOString(),
  };
  return decision;
}

export interface ApprovalTicketIssueResult {
  ticket: string;
  scope: SideEffectPermissionScope;
  resource: string;
  expiresAt: string;
}

export type ApprovalTicketRejectReason =
  | 'missing'
  | 'invalid'
  | 'expired'
  | 'replayed'
  | 'session_mismatch'
  | 'scope_mismatch'
  | 'resource_mismatch';

export type ApprovalTicketConsumeResult =
  | {
      ok: true;
      actor: 'local-user';
      scope: SideEffectPermissionScope;
      resource: string;
      issuedAt: string;
      consumedAt: string;
    }
  | {
      ok: false;
      reason: ApprovalTicketRejectReason;
      scope: SideEffectPermissionScope;
      resource: string;
      consumedAt?: string;
    };

interface ApprovalTicketRecord {
  sessionPrincipal: string;
  scope: SideEffectPermissionScope;
  resource: string;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number;
}

function hashApprovalTicket(ticket: string): string {
  return crypto.createHash('sha256').update(ticket).digest('hex');
}

export function createApprovalTicketRegistry(options?: {
  ttlMs?: number;
  replayRetentionMs?: number;
  maxEntries?: number;
  now?: () => number;
}) {
  const ttlMs = options?.ttlMs ?? 120_000;
  const replayRetentionMs = options?.replayRetentionMs ?? 10 * 60_000;
  const maxEntries = options?.maxEntries ?? 512;
  const nowFn = options?.now ?? (() => Date.now());
  const tickets = new Map<string, ApprovalTicketRecord>();

  const prune = (now: number) => {
    for (const [hash, record] of tickets) {
      if (record.consumedAt !== undefined) {
        if (now - record.consumedAt > replayRetentionMs) {
          tickets.delete(hash);
        }
      } else if (record.expiresAt <= now) {
        tickets.delete(hash);
      }
    }
    while (tickets.size > maxEntries) {
      const oldest = tickets.keys().next().value;
      if (!oldest) break;
      tickets.delete(oldest);
    }
  };

  return {
    issue(input: {
      sessionPrincipal: string;
      scope: SideEffectPermissionScope;
      resource: string;
    }): ApprovalTicketIssueResult {
      const now = nowFn();
      prune(now);
      const resource = normalizeApprovalResource(input.resource);
      const ticket = crypto.randomBytes(24).toString('base64url');
      const expiresAt = now + ttlMs;
      tickets.set(hashApprovalTicket(ticket), {
        sessionPrincipal: input.sessionPrincipal,
        scope: input.scope,
        resource,
        createdAt: now,
        expiresAt,
      });
      prune(now);
      return {
        ticket,
        scope: input.scope,
        resource,
        expiresAt: new Date(expiresAt).toISOString(),
      };
    },

    consume(input: {
      ticket: unknown;
      sessionPrincipal: string;
      scope: SideEffectPermissionScope;
      resource: string;
    }): ApprovalTicketConsumeResult {
      const now = nowFn();
      const resource = normalizeApprovalResource(input.resource);
      const rawTicket = typeof input.ticket === 'string' ? input.ticket.trim() : '';
      if (!rawTicket) {
        return { ok: false, reason: 'missing', scope: input.scope, resource };
      }

      const ticketHash = hashApprovalTicket(rawTicket);
      const record = tickets.get(ticketHash);
      if (!record) {
        prune(now);
        return { ok: false, reason: 'invalid', scope: input.scope, resource };
      }

      if (record.consumedAt !== undefined) {
        if (now - record.consumedAt > replayRetentionMs) {
          tickets.delete(ticketHash);
          return { ok: false, reason: 'invalid', scope: input.scope, resource };
        }
        return {
          ok: false,
          reason: 'replayed',
          scope: input.scope,
          resource,
          consumedAt: new Date(record.consumedAt).toISOString(),
        };
      }

      if (record.expiresAt <= now) {
        tickets.delete(ticketHash);
        return { ok: false, reason: 'expired', scope: input.scope, resource };
      }

      if (record.sessionPrincipal !== input.sessionPrincipal) {
        return { ok: false, reason: 'session_mismatch', scope: input.scope, resource };
      }

      if (record.scope !== input.scope) {
        return { ok: false, reason: 'scope_mismatch', scope: input.scope, resource };
      }

      if (record.resource !== resource) {
        return { ok: false, reason: 'resource_mismatch', scope: input.scope, resource };
      }

      record.consumedAt = now;
      tickets.delete(ticketHash);
      tickets.set(ticketHash, record);
      prune(now);

      return {
        ok: true,
        actor: 'local-user',
        scope: record.scope,
        resource: record.resource,
        issuedAt: new Date(record.createdAt).toISOString(),
        consumedAt: new Date(now).toISOString(),
      };
    },
  };
}

