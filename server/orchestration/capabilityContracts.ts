import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { undoLastProjectAction } from '../projectAgent';

export type CapabilityEffectType =
  | 'filesystem.read'
  | 'filesystem.write'
  | 'filesystem.delete'
  | 'process.exec'
  | 'network.request'
  | 'secret.access'
  | 'external.side_effect';

export interface CapabilityEffect {
  type: CapabilityEffectType;
  scope: string;
  conditional?: boolean;
}

export interface CapabilityRequiredAuthorization {
  resource_type: string;
  action: string;
  project_tool?: string;
  capability?: string;
}

export interface CapabilityOperationContract {
  operation_id: string;
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  effects: CapabilityEffect[];
  required_authorization: CapabilityRequiredAuthorization[];
  guardrails: string[];
  confirmation_policy: {
    mode: 'none' | 'risk_based' | 'always';
    risk_threshold: 'low' | 'medium' | 'high' | 'critical';
    approval_scope?: string;
    ticket_ttl_ms?: number;
    bind_args_hash: boolean;
    bind_context_hash: boolean;
  };
  idempotency: {
    supported: boolean;
    idempotent: boolean;
    key_strategy: 'none' | 'args_hash' | 'explicit_key';
    ttl_ms?: number;
  };
  cancellation: {
    supported: boolean;
    rollback_on_cancel: boolean;
    boundary_note: string;
  };
  compensation: {
    supported: boolean;
    compensating_operation?: string;
    preconditions: string[];
    guarantee: 'best_effort' | 'exact_undo' | 'none';
  };
  observability: {
    audit_event: string;
    redact_args: boolean;
    verify_observed_effects: boolean;
  };
}

export interface CapabilityContractDefinition {
  schema_version: 1;
  tool_id: string;
  version: string;
  status: 'draft' | 'review' | 'approved' | 'deprecated';
  operations: CapabilityOperationContract[];
  runtime_requirements: {
    requires_project: boolean;
    sandbox_root_isolation: boolean;
    [key: string]: unknown;
  };
  enforcement_profile: {
    filesystem: string;
    process: string;
    network: string;
    secrets: string;
  };
  observability: {
    trace_source: string;
    retention_days: number;
  };
}

export type ConfirmationTicketState =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'timed_out'
  | 'revoked'
  | 'consumed';

export interface ConfirmationTicketRecord {
  ticketId: string;
  executionAttemptId: string;
  operationId: string;
  argsHash: string;
  contextHash: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  state: ConfirmationTicketState;
  createdAt: string;
  expiresAt: string;
  createdAtMs: number;
  expiresAtMs: number;
  resolvedAt?: string;
  resolvedBy?: string;
  reason?: string;
}

const ajv = new Ajv2020({ allErrors: true, strict: false });
let cachedSchemaValidator: ValidateFunction | null = null;
const compiledSchemaCache = new Map<string, ValidateFunction>();
const customContracts = new Map<string, CapabilityContractDefinition>();
const confirmationTickets = new Map<string, ConfirmationTicketRecord>();

function getCapabilityContractValidator(rootDir = process.cwd()): ValidateFunction | null {
  if (cachedSchemaValidator) return cachedSchemaValidator;
  const schemaPath = path.join(rootDir, 'docs', 'intelligence-architecture', 'schemas', 'capability-contract.v1.schema.json');
  if (!fs.existsSync(schemaPath)) return null;
  try {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>;
    cachedSchemaValidator = ajv.compile(schema);
    return cachedSchemaValidator;
  } catch {
    return null;
  }
}

export const BUILTIN_CAPABILITY_CONTRACTS: CapabilityContractDefinition[] = [
  {
    schema_version: 1,
    tool_id: 'tool.project_fs',
    version: '1.0.0',
    status: 'approved',
    operations: [
      {
        operation_id: 'fs.project.list_files',
        input_schema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 2000 },
          },
        },
        output_schema: {
          type: 'object',
          required: ['files'],
          properties: {
            files: { type: 'array' },
          },
        },
        effects: [{ type: 'filesystem.read', scope: 'project_workspace' }],
        required_authorization: [
          { resource_type: 'project', action: 'read', project_tool: 'read_file', capability: 'list_files' },
        ],
        guardrails: ['path_containment', 'ignored_dirs_filter'],
        confirmation_policy: {
          mode: 'none',
          risk_threshold: 'low',
          bind_args_hash: false,
          bind_context_hash: false,
        },
        idempotency: { supported: true, idempotent: true, key_strategy: 'args_hash', ttl_ms: 5000 },
        cancellation: {
          supported: false,
          rollback_on_cancel: false,
          boundary_note: 'Синхронное чтение списка файлов завершается немедленно в памяти процесса.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.fs.list_files', redact_args: false, verify_observed_effects: true },
      },
      {
        operation_id: 'fs.project.read_file',
        input_schema: {
          type: 'object',
          required: ['projectId', 'path'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            path: { type: 'string', minLength: 1 },
          },
        },
        output_schema: {
          type: 'object',
          required: ['path', 'content'],
          properties: {
            path: { type: 'string', minLength: 1 },
            content: { type: 'string' },
          },
        },
        effects: [{ type: 'filesystem.read', scope: 'project_workspace' }],
        required_authorization: [
          { resource_type: 'project', action: 'read', project_tool: 'read_file', capability: 'read_file' },
        ],
        guardrails: ['path_containment', 'symlink_rejection', 'max_file_bytes'],
        confirmation_policy: {
          mode: 'risk_based',
          risk_threshold: 'critical',
          approval_scope: 'agent.god-confirm',
          ticket_ttl_ms: 120_000,
          bind_args_hash: true,
          bind_context_hash: true,
        },
        idempotency: { supported: true, idempotent: true, key_strategy: 'args_hash', ttl_ms: 5000 },
        cancellation: {
          supported: true,
          rollback_on_cancel: false,
          boundary_note: 'Проверяет AbortSignal до чтения файла с диска.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.fs.read_file', redact_args: true, verify_observed_effects: true },
      },
      {
        operation_id: 'fs.project.search_code',
        input_schema: {
          type: 'object',
          required: ['projectId', 'query'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            query: { type: 'string', minLength: 1 },
          },
        },
        output_schema: {
          type: 'object',
          required: ['matches'],
          properties: {
            matches: { type: 'array' },
          },
        },
        effects: [{ type: 'filesystem.read', scope: 'project_workspace' }],
        required_authorization: [
          { resource_type: 'project', action: 'read', project_tool: 'search_code', capability: 'search_code' },
        ],
        guardrails: ['path_containment', 'symlink_rejection'],
        confirmation_policy: {
          mode: 'none',
          risk_threshold: 'low',
          bind_args_hash: false,
          bind_context_hash: false,
        },
        idempotency: { supported: true, idempotent: true, key_strategy: 'args_hash', ttl_ms: 5000 },
        cancellation: {
          supported: true,
          rollback_on_cancel: false,
          boundary_note: 'Останавливает обход файлов при срабатывании AbortSignal.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.fs.search_code', redact_args: false, verify_observed_effects: true },
      },
      {
        operation_id: 'fs.project.write_file',
        input_schema: {
          type: 'object',
          required: ['projectId', 'path', 'content'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            path: { type: 'string', minLength: 1 },
            content: { type: 'string' },
            summary: { type: 'string' },
            expectedSha256: { type: ['string', 'null'] },
          },
        },
        output_schema: {
          type: 'object',
          required: ['path', 'verified'],
          properties: {
            path: { type: 'string', minLength: 1 },
            existedBefore: { type: 'boolean' },
            verified: { type: 'boolean' },
          },
        },
        effects: [{ type: 'filesystem.write', scope: 'project_workspace' }],
        required_authorization: [
          { resource_type: 'project', action: 'write', project_tool: 'write_file', capability: 'write_file_proposal' },
        ],
        guardrails: ['path_containment', 'symlink_rejection', 'optimistic_sha256_lock', 'critical_god_guard', 'verification_gate'],
        confirmation_policy: {
          mode: 'risk_based',
          risk_threshold: 'high',
          approval_scope: 'project.file.write',
          ticket_ttl_ms: 120_000,
          bind_args_hash: true,
          bind_context_hash: true,
        },
        idempotency: { supported: true, idempotent: false, key_strategy: 'explicit_key', ttl_ms: 60_000 },
        cancellation: {
          supported: true,
          rollback_on_cancel: false,
          boundary_note: 'AbortSignal проверяется до атомарного renameSync; уже переименованный файл откатывается через fs.project.undo.',
        },
        compensation: {
          supported: true,
          compensating_operation: 'fs.project.undo',
          preconditions: ['expected_written_sha256_matches_current_file', 'write_file_tool_allowed'],
          guarantee: 'exact_undo',
        },
        observability: { audit_event: 'tool.fs.write_file', redact_args: true, verify_observed_effects: true },
      },
      {
        operation_id: 'fs.project.delete_file',
        input_schema: {
          type: 'object',
          required: ['projectId', 'path', 'expectedSha256'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            path: { type: 'string', minLength: 1 },
            expectedSha256: { type: 'string', minLength: 16 },
          },
        },
        output_schema: {
          type: 'object',
          required: ['path', 'verified'],
          properties: {
            path: { type: 'string', minLength: 1 },
            verified: { type: 'boolean' },
          },
        },
        effects: [{ type: 'filesystem.delete', scope: 'project_workspace' }],
        required_authorization: [
          { resource_type: 'project', action: 'delete', project_tool: 'write_file', capability: 'write_file_proposal' },
        ],
        guardrails: ['path_containment', 'symlink_rejection', 'optimistic_sha256_lock', 'critical_god_guard', 'verification_gate'],
        confirmation_policy: {
          mode: 'always',
          risk_threshold: 'high',
          approval_scope: 'agent.god-confirm',
          ticket_ttl_ms: 120_000,
          bind_args_hash: true,
          bind_context_hash: true,
        },
        idempotency: { supported: false, idempotent: false, key_strategy: 'none' },
        cancellation: {
          supported: true,
          rollback_on_cancel: false,
          boundary_note: 'Отмена возможна до unlinkSync; после удаления файл не восстанавливается автоматически.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.fs.delete_file', redact_args: false, verify_observed_effects: true },
      },
      {
        operation_id: 'fs.project.undo',
        input_schema: {
          type: 'object',
          required: ['projectId'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
          },
        },
        output_schema: {
          type: 'object',
          required: ['ok', 'message'],
          properties: {
            ok: { type: 'boolean' },
            message: { type: 'string' },
            restoredFile: { type: 'string' },
          },
        },
        effects: [
          { type: 'filesystem.write', scope: 'project_workspace', conditional: true },
          { type: 'filesystem.delete', scope: 'project_workspace', conditional: true },
        ],
        required_authorization: [
          { resource_type: 'project', action: 'write', project_tool: 'write_file', capability: 'write_file_proposal' },
        ],
        guardrails: ['path_containment', 'optimistic_sha256_lock', 'verification_gate'],
        confirmation_policy: {
          mode: 'risk_based',
          risk_threshold: 'medium',
          approval_scope: 'project.undo',
          ticket_ttl_ms: 120_000,
          bind_args_hash: true,
          bind_context_hash: true,
        },
        idempotency: { supported: true, idempotent: false, key_strategy: 'explicit_key', ttl_ms: 60_000 },
        cancellation: {
          supported: false,
          rollback_on_cancel: false,
          boundary_note: 'Компенсирующая операция выполняется атомарно под lockSync.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.fs.undo', redact_args: false, verify_observed_effects: true },
      },
    ],
    runtime_requirements: { requires_project: true, sandbox_root_isolation: true },
    enforcement_profile: {
      filesystem: 'safeResolveInside + symlink rejection + atomic tmp rename + VerificationGate',
      process: 'not_used',
      network: 'disabled',
      secrets: 'redacted_in_audit_and_traces',
    },
    observability: { trace_source: 'decisionTrace + agentJournal', retention_days: 30 },
  },
  {
    schema_version: 1,
    tool_id: 'tool.project_terminal',
    version: '1.0.0',
    status: 'approved',
    operations: [
      {
        operation_id: 'process.project.exec',
        input_schema: {
          type: 'object',
          required: ['projectId', 'command'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            command: { type: 'string', minLength: 1 },
            timeoutMs: { type: 'integer', minimum: 100, maximum: 300_000 },
          },
        },
        output_schema: {
          type: 'object',
          required: ['command', 'exitCode', 'durationMs'],
          properties: {
            command: { type: 'string' },
            exitCode: { type: 'integer' },
            durationMs: { type: 'number', minimum: 0 },
            timedOut: { type: 'boolean' },
            cancelled: { type: 'boolean' },
          },
        },
        effects: [{ type: 'process.exec', scope: 'project_workspace' }],
        required_authorization: [
          { resource_type: 'project', action: 'exec', project_tool: 'run_command', capability: 'run_command_proposal' },
        ],
        guardrails: ['destructive_shell_guard', 'project_cwd_isolation', 'timeout_kill_tree', 'verification_gate'],
        confirmation_policy: {
          mode: 'risk_based',
          risk_threshold: 'high',
          approval_scope: 'project.terminal',
          ticket_ttl_ms: 120_000,
          bind_args_hash: true,
          bind_context_hash: true,
        },
        idempotency: { supported: true, idempotent: false, key_strategy: 'explicit_key', ttl_ms: 60_000 },
        cancellation: {
          supported: true,
          rollback_on_cancel: false,
          boundary_note: 'AbortSignal завершает дочерний процесс, но побочные эффекты самой shell-команды до сигнала не откатываются автоматически.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.process.exec', redact_args: true, verify_observed_effects: true },
      },
    ],
    runtime_requirements: { requires_project: true, sandbox_root_isolation: true },
    enforcement_profile: {
      filesystem: 'cwd restricted to project.folderPath',
      process: 'spawn with AbortSignal + taskkill/SIGTERM + DESTRUCTIVE_SHELL_RE guardrail',
      network: 'best_effort_process_boundary',
      secrets: 'redacted_in_audit_and_traces',
    },
    observability: { trace_source: 'decisionTrace + agentJournal', retention_days: 30 },
  },
  {
    schema_version: 1,
    tool_id: 'tool.project_vcs',
    version: '1.0.0',
    status: 'approved',
    operations: [
      {
        operation_id: 'vcs.project.git',
        input_schema: {
          type: 'object',
          required: ['projectId', 'action'],
          additionalProperties: true,
          properties: {
            projectId: { type: 'string', minLength: 1 },
            action: { enum: ['status', 'diff', 'log', 'commit', 'fetch', 'push', 'init'] },
            message: { type: 'string' },
          },
        },
        output_schema: {
          type: 'object',
          required: ['exitCode'],
          properties: {
            exitCode: { type: 'integer' },
            stdout: { type: 'string' },
            stderr: { type: 'string' },
          },
        },
        effects: [
          { type: 'process.exec', scope: 'project_git' },
          { type: 'network.request', scope: 'git_remote', conditional: true },
        ],
        required_authorization: [
          { resource_type: 'project', action: 'git', project_tool: 'git' },
        ],
        guardrails: ['git_subcommand_allowlist', 'critical_god_guard', 'project_cwd_isolation'],
        confirmation_policy: {
          mode: 'risk_based',
          risk_threshold: 'high',
          approval_scope: 'project.git.mutate',
          ticket_ttl_ms: 120_000,
          bind_args_hash: true,
          bind_context_hash: true,
        },
        idempotency: { supported: true, idempotent: false, key_strategy: 'explicit_key', ttl_ms: 60_000 },
        cancellation: {
          supported: true,
          rollback_on_cancel: false,
          boundary_note: 'Отмена прерывает процесс git; уже созданный commit или push не откатываются автоматически.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.vcs.git', redact_args: true, verify_observed_effects: true },
      },
    ],
    runtime_requirements: { requires_project: true, sandbox_root_isolation: true },
    enforcement_profile: {
      filesystem: 'cwd restricted to project.folderPath',
      process: 'execFile git with strict subcommand allowlist',
      network: 'only for fetch/push when explicitly confirmed',
      secrets: 'redacted_in_audit_and_traces',
    },
    observability: { trace_source: 'decisionTrace + agentJournal', retention_days: 30 },
  },
  {
    schema_version: 1,
    tool_id: 'tool.knowledge_catalog',
    version: '1.0.0',
    status: 'approved',
    operations: [
      {
        operation_id: 'knowledge.catalog.list',
        input_schema: { type: 'object', additionalProperties: true, properties: {} },
        output_schema: { type: 'object', required: ['documents'], properties: { documents: { type: 'array' } } },
        effects: [{ type: 'filesystem.read', scope: 'docs_knowledge' }],
        required_authorization: [{ resource_type: 'knowledge', action: 'read', capability: 'read_knowledge' }],
        guardrails: ['knowledge_root_containment', 'approved_only_filter'],
        confirmation_policy: { mode: 'none', risk_threshold: 'low', bind_args_hash: false, bind_context_hash: false },
        idempotency: { supported: true, idempotent: true, key_strategy: 'args_hash', ttl_ms: 10_000 },
        cancellation: { supported: false, rollback_on_cancel: false, boundary_note: 'Локальный каталог читается синхронно.' },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.knowledge.list', redact_args: false, verify_observed_effects: true },
      },
      {
        operation_id: 'knowledge.document.read',
        input_schema: {
          type: 'object',
          required: ['docId'],
          additionalProperties: true,
          properties: { docId: { type: 'string', minLength: 1 } },
        },
        output_schema: { type: 'object', required: ['id', 'version', 'content'], properties: { id: { type: 'string' }, version: { type: 'string' }, content: { type: 'string' } } },
        effects: [{ type: 'filesystem.read', scope: 'docs_knowledge' }],
        required_authorization: [{ resource_type: 'knowledge', action: 'read', capability: 'read_knowledge' }],
        guardrails: ['knowledge_root_containment', 'approved_only_enforcement'],
        confirmation_policy: { mode: 'none', risk_threshold: 'low', bind_args_hash: false, bind_context_hash: false },
        idempotency: { supported: true, idempotent: true, key_strategy: 'args_hash', ttl_ms: 10_000 },
        cancellation: { supported: false, rollback_on_cancel: false, boundary_note: 'Синхронное чтение утверждённого документа.' },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.knowledge.read', redact_args: false, verify_observed_effects: true },
      },
    ],
    runtime_requirements: { requires_project: false, sandbox_root_isolation: true },
    enforcement_profile: {
      filesystem: 'read-only inside docs/knowledge and docs/intelligence-architecture',
      process: 'disabled',
      network: 'disabled',
      secrets: 'no_secret_access',
    },
    observability: { trace_source: 'decisionTrace + agentJournal', retention_days: 30 },
  },
  {
    schema_version: 1,
    tool_id: 'tool.orchestration_engine',
    version: '1.0.0',
    status: 'approved',
    operations: [
      {
        operation_id: 'orchestration.graph.approve',
        input_schema: {
          type: 'object',
          required: ['objective'],
          additionalProperties: true,
          properties: { objective: { type: 'string', minLength: 1 } },
        },
        output_schema: { type: 'object', required: ['approved'], properties: { approved: { type: 'boolean' } } },
        effects: [],
        required_authorization: [{ resource_type: 'orchestration', action: 'approve', capability: 'approve_graph' }],
        guardrails: ['manager_role_only'],
        confirmation_policy: { mode: 'none', risk_threshold: 'medium', bind_args_hash: false, bind_context_hash: false },
        idempotency: { supported: true, idempotent: true, key_strategy: 'args_hash', ttl_ms: 10_000 },
        cancellation: { supported: true, rollback_on_cancel: false, boundary_note: 'Логическая проверка в памяти.' },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.orchestration.approve_graph', redact_args: false, verify_observed_effects: true },
      },
      {
        operation_id: 'orchestration.tasks.decompose',
        input_schema: {
          type: 'object',
          required: ['objective'],
          additionalProperties: true,
          properties: { objective: { type: 'string', minLength: 1 } },
        },
        output_schema: { type: 'object', required: ['tasks'], properties: { tasks: { type: 'array' } } },
        effects: [],
        required_authorization: [{ resource_type: 'orchestration', action: 'decompose', capability: 'decompose_tasks' }],
        guardrails: ['dag_acyclic_check', 'max_tasks_bound'],
        confirmation_policy: { mode: 'none', risk_threshold: 'low', bind_args_hash: false, bind_context_hash: false },
        idempotency: { supported: true, idempotent: false, key_strategy: 'explicit_key', ttl_ms: 10_000 },
        cancellation: { supported: true, rollback_on_cancel: false, boundary_note: 'Останавливается до запуска дочерних worker-задач.' },
        compensation: { supported: false, preconditions: [], guarantee: 'none' },
        observability: { audit_event: 'tool.orchestration.decompose_tasks', redact_args: false, verify_observed_effects: true },
      },
      {
        operation_id: 'intelligence.playbook.run',
        input_schema: {
          type: 'object',
          required: ['playbookId'],
          additionalProperties: true,
          properties: { playbookId: { type: 'string', minLength: 1 } },
        },
        output_schema: { type: 'object', required: ['runId', 'status'], properties: { runId: { type: 'string' }, status: { type: 'string' } } },
        effects: [{ type: 'external.side_effect', scope: 'playbook_run', conditional: true }],
        required_authorization: [{ resource_type: 'playbook', action: 'run' }],
        guardrails: ['playbook_schema_validation', 'snapshot_immutability', 'control_layer_mediation', 'budget_bounds'],
        confirmation_policy: {
          mode: 'always',
          risk_threshold: 'medium',
          approval_scope: 'agent.playbook-run',
          ticket_ttl_ms: 120_000,
          bind_args_hash: false,
          bind_context_hash: false,
        },
        idempotency: { supported: false, idempotent: false, key_strategy: 'none' },
        cancellation: {
          supported: true,
          rollback_on_cancel: false,
          boundary_note: 'Отменяет граф фаз, DecisionPoint waiter и активные ветки fan_out по AbortSignal.',
        },
        compensation: { supported: false, preconditions: [], guarantee: 'best_effort' },
        observability: { audit_event: 'tool.orchestration.playbook_run', redact_args: true, verify_observed_effects: true },
      },
    ],
    runtime_requirements: { requires_project: false, sandbox_root_isolation: true },
    enforcement_profile: {
      filesystem: 'delegates only to contracted project tools via Control Layer',
      process: 'delegates only to contracted project terminal via Control Layer',
      network: 'disabled',
      secrets: 'redacted_in_audit_and_traces',
    },
    observability: { trace_source: 'decisionTrace + agentJournal', retention_days: 30 },
  },
];

export function validateCapabilityContract(
  contract: unknown,
  rootDir = process.cwd(),
): { ok: boolean; errors: string[] } {
  const validator = getCapabilityContractValidator(rootDir);
  if (!validator) {
    return {
      ok: false,
      errors: ['Не найдена схема docs/intelligence-architecture/schemas/capability-contract.v1.schema.json.'],
    };
  }
  const valid = validator(contract);
  if (valid) return { ok: true, errors: [] };
  const errors = (validator.errors ?? []).map((err) => `${err.instancePath || '/'}: ${err.message ?? 'schema error'}`);
  return { ok: false, errors };
}

export function registerCustomCapabilityContract(
  contract: CapabilityContractDefinition,
  rootDir = process.cwd(),
): { ok: boolean; errors: string[] } {
  const check = validateCapabilityContract(contract, rootDir);
  if (!check.ok) return check;
  customContracts.set(contract.tool_id, structuredClone(contract));
  return { ok: true, errors: [] };
}

export function listCapabilityContracts(rootDir = process.cwd()): {
  contracts: CapabilityContractDefinition[];
  validationByToolId: Record<string, { ok: boolean; errors: string[] }>;
} {
  const merged = [...BUILTIN_CAPABILITY_CONTRACTS, ...customContracts.values()];
  const validationByToolId: Record<string, { ok: boolean; errors: string[] }> = {};
  for (const contract of merged) {
    validationByToolId[contract.tool_id] = validateCapabilityContract(contract, rootDir);
  }
  return {
    contracts: structuredClone(merged),
    validationByToolId,
  };
}

export function getCapabilityContractByOperation(operationId: string): {
  contract: CapabilityContractDefinition;
  operation: CapabilityOperationContract;
} | null {
  for (const contract of [...customContracts.values(), ...BUILTIN_CAPABILITY_CONTRACTS]) {
    const operation = contract.operations.find((op) => op.operation_id === operationId);
    if (operation) return { contract, operation };
  }
  return null;
}

const ACTION_TO_OPERATION_MAP: Record<string, string> = {
  list_files: 'fs.project.list_files',
  read_file: 'fs.project.read_file',
  read_project_file: 'fs.project.read_file',
  search_code: 'fs.project.search_code',
  write_file: 'fs.project.write_file',
  write_project_file: 'fs.project.write_file',
  delete_file: 'fs.project.delete_file',
  delete_project_file: 'fs.project.delete_file',
  undo: 'fs.project.undo',
  run_command: 'process.project.exec',
  run_project_command: 'process.project.exec',
  git: 'vcs.project.git',
  run_project_git: 'vcs.project.git',
  read_knowledge: 'knowledge.document.read',
  approve_graph: 'orchestration.graph.approve',
  decompose_tasks: 'orchestration.tasks.decompose',
  playbook_run: 'intelligence.playbook.run',
};

export function mapActionToOperationId(actionType: string): string | null {
  return ACTION_TO_OPERATION_MAP[actionType.trim()] ?? null;
}

export function getCapabilityContractForAction(actionType: string): {
  contract: CapabilityContractDefinition;
  operation: CapabilityOperationContract;
} | null {
  const direct = getCapabilityContractByOperation(actionType.trim());
  if (direct) return direct;
  const opId = mapActionToOperationId(actionType);
  return opId ? getCapabilityContractByOperation(opId) : null;
}

export function validateOperationInput(
  operation: CapabilityOperationContract,
  args: unknown,
): { ok: boolean; errors: string[] } {
  const cacheKey = `in:${operation.operation_id}:${JSON.stringify(operation.input_schema)}`;
  let validator = compiledSchemaCache.get(cacheKey);
  if (!validator) {
    validator = ajv.compile(operation.input_schema);
    compiledSchemaCache.set(cacheKey, validator);
  }
  const ok = Boolean(validator(args));
  const errors = ok
    ? []
    : (validator.errors ?? []).map((e) => `${operation.operation_id}.input${e.instancePath || ''}: ${e.message ?? 'invalid'}`);
  return { ok, errors };
}

export function validateOperationOutput(
  operation: CapabilityOperationContract,
  output: unknown,
): { ok: boolean; errors: string[] } {
  const cacheKey = `out:${operation.operation_id}:${JSON.stringify(operation.output_schema)}`;
  let validator = compiledSchemaCache.get(cacheKey);
  if (!validator) {
    validator = ajv.compile(operation.output_schema);
    compiledSchemaCache.set(cacheKey, validator);
  }
  const ok = Boolean(validator(output));
  const errors = ok
    ? []
    : (validator.errors ?? []).map((e) => `${operation.operation_id}.output${e.instancePath || ''}: ${e.message ?? 'invalid'}`);
  return { ok, errors };
}

export function formatEffectsList(effects: CapabilityEffect[]): string[] {
  return effects.map((eff) => `${eff.type}:${eff.scope}`);
}

export function verifyObservedEffects(
  declaredEffects: CapabilityEffect[],
  observedEffects: CapabilityEffect[],
): {
  ok: boolean;
  unexpectedEffects: CapabilityEffect[];
  declaredEffectKeys: string[];
  observedEffectKeys: string[];
} {
  const declaredKeys = new Set(formatEffectsList(declaredEffects));
  const unexpectedEffects: CapabilityEffect[] = [];

  for (const observed of observedEffects) {
    const exactKey = `${observed.type}:${observed.scope}`;
    const wildcardKey = `${observed.type}:*`;
    if (declaredKeys.has(exactKey) || declaredKeys.has(wildcardKey)) {
      continue;
    }
    const prefixMatched = declaredEffects.some(
      (decl) => decl.type === observed.type && (observed.scope.startsWith(`${decl.scope}/`) || decl.scope === 'project_workspace'),
    );
    if (!prefixMatched) {
      unexpectedEffects.push(observed);
    }
  }

  return {
    ok: unexpectedEffects.length === 0,
    unexpectedEffects,
    declaredEffectKeys: formatEffectsList(declaredEffects),
    observedEffectKeys: formatEffectsList(observedEffects),
  };
}

export function createConfirmationTicket(input: {
  executionAttemptId: string;
  operationId: string;
  argsHash: string;
  contextHash: string;
  riskLevel?: 'low' | 'medium' | 'high' | 'critical';
  ttlMs?: number;
}): ConfirmationTicketRecord {
  const nowMs = Date.now();
  const ttlMs = Math.max(1000, input.ttlMs ?? 120_000);
  const ticketId = `conf-${nowMs.toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  const record: ConfirmationTicketRecord = {
    ticketId,
    executionAttemptId: input.executionAttemptId,
    operationId: input.operationId,
    argsHash: input.argsHash,
    contextHash: input.contextHash,
    riskLevel: input.riskLevel ?? 'high',
    state: 'pending',
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs,
  };
  confirmationTickets.set(ticketId, record);
  while (confirmationTickets.size > 512) {
    const oldest = confirmationTickets.keys().next().value;
    if (!oldest) break;
    confirmationTickets.delete(oldest);
  }
  return structuredClone(record);
}

export function getConfirmationTicket(ticketId: string): ConfirmationTicketRecord | null {
  const existing = confirmationTickets.get(ticketId);
  if (!existing) return null;
  if (existing.state === 'pending' && Date.now() >= existing.expiresAtMs) {
    existing.state = 'timed_out';
    existing.resolvedAt = new Date().toISOString();
    existing.reason = 'Confirmation ticket TTL expired.';
  }
  return structuredClone(existing);
}

export function resolveConfirmationTicket(
  ticketId: string,
  input: {
    decision: 'approved' | 'denied' | 'revoked';
    actor?: string;
    reason?: string;
  },
): { ok: boolean; ticket?: ConfirmationTicketRecord; error?: string } {
  const record = confirmationTickets.get(ticketId);
  if (!record) {
    return { ok: false, error: `Тикет подтверждения "${ticketId}" не найден.` };
  }
  if (record.state === 'pending' && Date.now() >= record.expiresAtMs) {
    record.state = 'timed_out';
    record.resolvedAt = new Date().toISOString();
    return { ok: false, ticket: structuredClone(record), error: 'Срок действия тикета подтверждения истёк (timed_out).' };
  }
  if (record.state === 'consumed') {
    return { ok: false, ticket: structuredClone(record), error: 'Тикет подтверждения уже использован (consumed).' };
  }
  if (record.state === 'revoked' || record.state === 'denied' || record.state === 'timed_out') {
    return { ok: false, ticket: structuredClone(record), error: `Тикет уже в терминальном состоянии: ${record.state}.` };
  }
  record.state = input.decision;
  record.resolvedAt = new Date().toISOString();
  record.resolvedBy = input.actor ?? 'human.operator';
  if (input.reason) record.reason = input.reason;
  return { ok: true, ticket: structuredClone(record) };
}

export function consumeConfirmationTicket(
  ticketId: string,
  binding: {
    operationId: string;
    argsHash: string;
    contextHash: string;
    bindArgsHash?: boolean;
    bindContextHash?: boolean;
  },
): {
  ok: boolean;
  state: ConfirmationTicketState | 'missing' | 'mismatch';
  reason: string;
} {
  const record = confirmationTickets.get(ticketId);
  if (!record) {
    return { ok: false, state: 'missing', reason: `Тикет подтверждения "${ticketId}" не найден.` };
  }
  if (record.state !== 'consumed' && record.state !== 'revoked' && record.state !== 'denied' && Date.now() >= record.expiresAtMs) {
    record.state = 'timed_out';
    record.resolvedAt = new Date().toISOString();
    return { ok: false, state: 'timed_out', reason: 'Срок действия тикета подтверждения истёк (timed_out).' };
  }
  if (record.state === 'pending') {
    return { ok: false, state: 'pending', reason: 'Операция ожидает подтверждения пользователя (pending).' };
  }
  if (record.state === 'denied') {
    return { ok: false, state: 'denied', reason: record.reason || 'Пользователь отклонил подтверждение (denied).' };
  }
  if (record.state === 'timed_out') {
    return { ok: false, state: 'timed_out', reason: 'Таймаут подтверждения (timed_out).' };
  }
  if (record.state === 'revoked') {
    return { ok: false, state: 'revoked', reason: record.reason || 'Подтверждение отозвано (revoked).' };
  }
  if (record.state === 'consumed') {
    return { ok: false, state: 'consumed', reason: 'Повторное использование тикета подтверждения запрещено (consumed).' };
  }
  if (record.operationId !== binding.operationId) {
    return { ok: false, state: 'mismatch', reason: `Тикет привязан к операции "${record.operationId}", а запрошена "${binding.operationId}".` };
  }
  if (binding.bindArgsHash !== false && record.argsHash !== binding.argsHash) {
    return { ok: false, state: 'mismatch', reason: 'Нарушена привязка confirmation_ticket к args_hash: параметры изменились.' };
  }
  if (binding.bindContextHash !== false && record.contextHash !== binding.contextHash) {
    return { ok: false, state: 'mismatch', reason: 'Нарушена привязка confirmation_ticket к context_hash: контекст изменился.' };
  }

  record.state = 'consumed';
  return { ok: true, state: 'consumed', reason: 'Confirmation ticket verified and consumed.' };
}

export function invokeOperationCompensation(input: {
  projectId: string;
  operationId: string;
}): {
  ok: boolean;
  compensatingOperation: string | null;
  message: string;
  restoredFile?: string;
} {
  const entry = getCapabilityContractByOperation(input.operationId);
  if (!entry || !entry.operation.compensation.supported) {
    return {
      ok: false,
      compensatingOperation: null,
      message: `Операция "${input.operationId}" не поддерживает автоматическую компенсацию.`,
    };
  }
  if (entry.operation.compensation.compensating_operation === 'fs.project.undo') {
    const undoRes = undoLastProjectAction(input.projectId);
    return {
      ok: undoRes.ok,
      compensatingOperation: 'fs.project.undo',
      message: undoRes.message,
      ...(undoRes.restoredFile ? { restoredFile: undoRes.restoredFile } : {}),
    };
  }
  return {
    ok: false,
    compensatingOperation: entry.operation.compensation.compensating_operation ?? null,
    message: `Компенсирующая операция "${entry.operation.compensation.compensating_operation ?? 'unknown'}" не реализована.`,
  };
}
