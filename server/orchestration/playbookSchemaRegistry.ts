import fs from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';

export interface PlaybookSchemaRef {
  id: string;
  version: string;
}

export interface PlaybookPayloadValidationResult {
  ok: boolean;
  schemaKey: string;
  errors: string[];
}

export interface BuiltinPayloadSchemaDescriptor {
  id: string;
  version: string;
  title: string;
  schema: Record<string, unknown>;
}

const BUILTIN_PAYLOAD_SCHEMAS: BuiltinPayloadSchemaDescriptor[] = [
  {
    id: 'schema.objective',
    version: '1.0.0',
    title: 'Playbook Objective Input',
    schema: {
      type: 'string',
      minLength: 1,
      maxLength: 4000,
    },
  },
  {
    id: 'schema.context_manifest',
    version: '1.0.0',
    title: 'Project Context Manifest',
    schema: {
      type: 'object',
      required: ['inspectedFiles'],
      properties: {
        inspectedFiles: {
          type: 'array',
          items: { type: 'string' },
        },
        projectId: { type: 'string' },
        projectName: { type: 'string' },
        canReadFiles: { type: 'boolean' },
        totalListedFiles: { type: 'integer', minimum: 0 },
        excerpts: { type: 'array' },
        mode: { type: 'string' },
        contextKeys: {
          type: 'array',
          items: { type: 'string' },
        },
        objective: { type: 'string' },
      },
      additionalProperties: true,
    },
  },
  {
    id: 'schema.analysis_summary',
    version: '1.0.0',
    title: 'Analytical Evaluation Summary',
    schema: {
      type: 'object',
      required: ['phaseId', 'roleId', 'observations'],
      properties: {
        phaseId: { type: 'string', minLength: 1 },
        roleId: { type: 'string', minLength: 1 },
        objective: { type: 'string' },
        inspectedFilesCount: { type: 'integer', minimum: 0 },
        inspectedFiles: {
          type: 'array',
          items: { type: 'string' },
        },
        observations: {
          type: 'array',
          items: { type: 'string' },
        },
      },
      additionalProperties: true,
    },
  },
  {
    id: 'schema.final_report',
    version: '1.0.0',
    title: 'Verified Final Report Markdown',
    schema: {
      type: 'string',
      minLength: 1,
    },
  },
  {
    id: 'schema.execution_report',
    version: '1.0.0',
    title: 'Controlled Execution Phase Report',
    schema: {
      type: 'object',
      required: ['phaseId', 'roleId', 'mode', 'status', 'summary', 'appliedActions'],
      properties: {
        phaseId: { type: 'string', minLength: 1 },
        roleId: { type: 'string', minLength: 1 },
        mode: { enum: ['executed', 'dry_run_proposal'] },
        status: { enum: ['completed', 'failed', 'blocked'] },
        summary: { type: 'string', minLength: 1 },
        appliedActions: { type: 'array' },
        proposals: { type: 'array' },
        confirmedWrittenFiles: {
          type: 'array',
          items: { type: 'string' },
        },
        confirmedChecks: { type: 'array' },
      },
      additionalProperties: true,
    },
  },
  {
    id: 'schema.decision_resolution',
    version: '1.0.0',
    title: 'Playbook DecisionPoint Resolution Record',
    schema: {
      type: 'object',
      required: ['decisionPointId', 'phaseId', 'optionId', 'resolvedBy', 'timestamp'],
      properties: {
        decisionPointId: { type: 'string', minLength: 1 },
        phaseId: { type: 'string', minLength: 1 },
        optionId: { type: 'string', minLength: 1 },
        resolvedBy: { enum: ['external_user', 'context', 'default', 'handler', 'auto'] },
        actor: { type: 'string' },
        rationale: { type: 'string' },
        timestamp: { type: 'string', minLength: 1 },
      },
      additionalProperties: true,
    },
  },
  {
    id: 'schema.string',
    version: '1.0.0',
    title: 'Non-empty String',
    schema: { type: 'string', minLength: 1 },
  },
  {
    id: 'schema.number',
    version: '1.0.0',
    title: 'Finite Number',
    schema: { type: 'number' },
  },
  {
    id: 'schema.integer',
    version: '1.0.0',
    title: 'Integer',
    schema: { type: 'integer' },
  },
  {
    id: 'schema.boolean',
    version: '1.0.0',
    title: 'Boolean',
    schema: { type: 'boolean' },
  },
  {
    id: 'schema.object',
    version: '1.0.0',
    title: 'JSON Object',
    schema: { type: 'object' },
  },
  {
    id: 'schema.analysis_report',
    version: '1.0.0',
    title: 'Code Audit Analysis Report',
    schema: {
      type: 'object',
      required: ['phaseId', 'roleId', 'inspectedFilesCount', 'inspectedFiles', 'findings', 'limitations', 'summary'],
      properties: {
        phaseId: { type: 'string', minLength: 1 },
        roleId: { type: 'string', minLength: 1 },
        objective: { type: 'string' },
        inspectedFilesCount: { type: 'integer', minimum: 0 },
        inspectedFiles: { type: 'array', items: { type: 'string' } },
        findings: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'severity', 'title', 'file', 'line', 'evidence', 'impact', 'recommendation'],
            properties: {
              id: { type: 'string', minLength: 1 },
              severity: { enum: ['critical', 'high', 'medium', 'low', 'info'] },
              title: { type: 'string', minLength: 1 },
              file: { type: 'string', minLength: 1 },
              line: { type: 'integer', minimum: 1 },
              evidence: { type: 'string', minLength: 1 },
              impact: { type: 'string', minLength: 1 },
              recommendation: { type: 'string', minLength: 1 },
            },
            additionalProperties: true,
          },
        },
        limitations: { type: 'array', items: { type: 'string' } },
        summary: { type: 'string', minLength: 1 },
      },
      additionalProperties: true,
    },
  },
  {
    id: 'schema.test_report',
    version: '1.0.0',
    title: 'Code Audit Read-Only Test Report',
    schema: {
      type: 'object',
      required: ['phaseId', 'roleId', 'status', 'commands', 'limitations', 'summary'],
      properties: {
        phaseId: { type: 'string', minLength: 1 },
        roleId: { type: 'string', minLength: 1 },
        status: { enum: ['passed', 'failed', 'skipped', 'blocked'] },
        commands: {
          type: 'array',
          items: {
            type: 'object',
            required: ['command', 'status', 'readOnlyVerified'],
            properties: {
              command: { type: 'string', minLength: 1 },
              status: { enum: ['passed', 'failed', 'skipped', 'blocked'] },
              exitCode: { type: ['integer', 'null'] },
              durationMs: { type: ['number', 'null'] },
              output: { type: 'string' },
              readOnlyVerified: { type: 'boolean' },
              reason: { type: 'string' },
            },
            additionalProperties: true,
          },
        },
        limitations: { type: 'array', items: { type: 'string' } },
        summary: { type: 'string', minLength: 1 },
      },
      additionalProperties: true,
    },
  },
  {
    id: 'schema.review_report',
    version: '1.0.0',
    title: 'Code Audit Quality Review Report',
    schema: {
      type: 'object',
      required: [
        'phaseId',
        'roleId',
        'completenessPassed',
        'confirmedDefects',
        'hypothesesAndRisks',
        'falsePositivesFiltered',
        'priorities',
        'residualRisks',
        'summary',
        'finalReport',
      ],
      properties: {
        phaseId: { type: 'string', minLength: 1 },
        roleId: { type: 'string', minLength: 1 },
        completenessPassed: { type: 'boolean' },
        confirmedDefects: { type: 'array' },
        hypothesesAndRisks: { type: 'array', items: { type: 'string' } },
        falsePositivesFiltered: { type: 'array' },
        priorities: { type: 'array', items: { type: 'string' } },
        residualRisks: { type: 'array', items: { type: 'string' } },
        summary: { type: 'string', minLength: 1 },
        finalReport: { type: 'string', minLength: 1 },
      },
      additionalProperties: true,
    },
  },
  {
    id: 'schema.array',
    version: '1.0.0',
    title: 'JSON Array',
    schema: { type: 'array' },
  },
];

const ajvInstance = new Ajv2020({ allErrors: true, strict: false });
const compiledBuiltinValidators = new Map<string, ValidateFunction>();
const builtinDescriptorMap = new Map<string, BuiltinPayloadSchemaDescriptor>();

for (const desc of BUILTIN_PAYLOAD_SCHEMAS) {
  const key = `${desc.id}@${desc.version}`;
  builtinDescriptorMap.set(key, desc);
  compiledBuiltinValidators.set(key, ajvInstance.compile(desc.schema));
}

function loadOptionalKnowledgeSchema(rootDir: string, _id: string, fileName: string): Record<string, unknown> | null {
  const filePath = path.join(rootDir, 'docs', 'knowledge', 'schemas', fileName);
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Record<string, unknown>;
    return parsed;
  } catch {
    return null;
  }
}

export function formatSchemaRefKey(ref: PlaybookSchemaRef): string {
  return `${ref.id}@${ref.version}`;
}

export function listBuiltinPayloadSchemaIds(): Array<{ id: string; version: string; title: string }> {
  return [
    ...BUILTIN_PAYLOAD_SCHEMAS.map((d) => ({ id: d.id, version: d.version, title: d.title })),
    { id: 'schema.agent_handoff', version: '1.0.0', title: 'Agent Handoff v1' },
    { id: 'schema.worker_result', version: '1.0.0', title: 'Worker Result v1' },
  ];
}

function resolvePayloadValidator(
  ref: PlaybookSchemaRef,
  rootDir: string,
  customSchemas?: Record<string, Record<string, unknown>>,
): { validate: ValidateFunction; schemaKey: string } | null {
  const key = formatSchemaRefKey(ref);

  if (customSchemas) {
    const customSchema = customSchemas[key] ?? customSchemas[ref.id];
    if (customSchema && typeof customSchema === 'object' && !Array.isArray(customSchema)) {
      return {
        validate: ajvInstance.compile(customSchema),
        schemaKey: key,
      };
    }
  }

  const builtin = compiledBuiltinValidators.get(key);
  if (builtin) {
    return { validate: builtin, schemaKey: key };
  }

  if (key === 'schema.agent_handoff@1.0.0' || key === 'schema.worker_result@1.0.0') {
    const fileName =
      key === 'schema.agent_handoff@1.0.0'
        ? 'agent-handoff.v1.schema.json'
        : 'worker-result.v1.schema.json';
    const loaded = loadOptionalKnowledgeSchema(rootDir, ref.id, fileName);
    if (loaded) {
      return {
        validate: ajvInstance.compile(loaded),
        schemaKey: key,
      };
    }
  }

  return null;
}

export function hasPayloadSchemaRef(
  ref: PlaybookSchemaRef,
  options?: {
    rootDir?: string;
    customSchemas?: Record<string, Record<string, unknown>>;
  },
): boolean {
  const rootDir = options?.rootDir ?? process.cwd();
  return resolvePayloadValidator(ref, rootDir, options?.customSchemas) !== null;
}

function checkDeclaredInputType(expectedType: string, value: unknown): string | null {
  const normalized = expectedType.trim().toLowerCase();
  if (!normalized || normalized === 'json' || normalized === 'any') return null;

  if (normalized === 'string') {
    return typeof value === 'string' ? null : `ожидалась строка (string), получено ${Array.isArray(value) ? 'array' : typeof value}`;
  }
  if (normalized === 'number') {
    return typeof value === 'number' && Number.isFinite(value)
      ? null
      : `ожидалось число (number), получено ${typeof value}`;
  }
  if (normalized === 'integer') {
    return typeof value === 'number' && Number.isInteger(value)
      ? null
      : `ожидалось целое число (integer), получено ${typeof value}`;
  }
  if (normalized === 'boolean') {
    return typeof value === 'boolean' ? null : `ожидалось boolean, получено ${typeof value}`;
  }
  if (normalized === 'array') {
    return Array.isArray(value) ? null : `ожидался массив (array), получено ${typeof value}`;
  }
  if (normalized === 'object') {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
      ? null
      : `ожидался объект (object), получено ${Array.isArray(value) ? 'array' : typeof value}`;
  }
  return null;
}

export function validatePayloadAgainstSchemaRef(params: {
  label: string;
  value: unknown;
  schemaRef: PlaybookSchemaRef;
  declaredType?: string;
  rootDir?: string;
  customSchemas?: Record<string, Record<string, unknown>>;
  allowUnknownSchemaRef?: boolean;
}): PlaybookPayloadValidationResult {
  const rootDir = params.rootDir ?? process.cwd();
  const schemaKey = formatSchemaRefKey(params.schemaRef);
  const errors: string[] = [];

  if (params.declaredType) {
    const typeError = checkDeclaredInputType(params.declaredType, params.value);
    if (typeError) {
      errors.push(`${params.label}: ${typeError}.`);
    }
  }

  const resolved = resolvePayloadValidator(params.schemaRef, rootDir, params.customSchemas);
  if (!resolved) {
    if (!params.allowUnknownSchemaRef) {
      errors.push(
        `${params.label}: схема schema_ref "${schemaKey}" не зарегистрирована в реестре схем Playbook.`,
      );
    }
    return {
      ok: errors.length === 0,
      schemaKey,
      errors,
    };
  }

  const valid = resolved.validate(params.value);
  if (!valid && Array.isArray(resolved.validate.errors)) {
    for (const err of resolved.validate.errors.slice(0, 10)) {
      const pathPart = err.instancePath ? `${params.label}${err.instancePath}` : params.label;
      errors.push(`${pathPart} (${schemaKey}): ${err.message ?? 'не соответствует схеме'}.`);
    }
  }

  return {
    ok: errors.length === 0,
    schemaKey,
    errors,
  };
}
