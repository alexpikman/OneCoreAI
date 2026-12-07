import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { INITIAL_SKILLS } from '../../src/data/oneCoreSeed';
import { ensureOneCoreDirs } from '../paths';

export type SkillRegistryStatus =
  | 'discovered'
  | 'quarantined'
  | 'review'
  | 'approved'
  | 'disabled'
  | 'deprecated'
  | 'rejected';

export type SkillTrustLevel = 'builtin' | 'verified_local' | 'community_reviewed' | 'untrusted';

export interface SkillProvenance {
  kind: 'builtin' | 'user_skill_md' | 'local_repo' | 'external_catalog' | 'agent_learned' | 'archive';
  source_uri: string;
  author: string;
  revision: string;
  fetched_at: string;
  content_hash: string;
}

export interface SkillInspectionReport {
  safe: boolean;
  risk_flags: string[];
  byte_length: number;
  inspected_at: string;
}

export interface SkillReviewRecord {
  reviewer: string;
  reviewed_at: string;
  decision: 'approved' | 'rejected' | 'quarantined' | 'revoked';
  findings: string[];
  notes?: string;
}

export interface SkillRegistryEntry {
  schema_version: 1;
  skill_id: string;
  name: string;
  description: string;
  version: string;
  format_version: string;
  provenance: SkillProvenance;
  content_hash: string;
  status: SkillRegistryStatus;
  trust_level: SkillTrustLevel;
  review_record?: SkillReviewRecord | null;
  inspection_report?: SkillInspectionReport;
  tags: string[];
  triggers: string[];
  supported_tasks: string[];
  required_competencies: string[];
  compatible_roles: string[];
  dependencies: string[];
  declared_tools: string[];
  required_tool_operations: string[];
  input_schema?: Record<string, unknown> | null;
  output_schema?: Record<string, unknown> | null;
  estimated_context_tokens: number;
  license: string;
  attribution?: string | null;
  created_at: string;
  updated_at: string;
  last_verified_at?: string | null;
  content_markdown?: string;
}

interface PersistedSkillRegistryState {
  schema_version: 1;
  updated_at: string;
  entries: SkillRegistryEntry[];
  historicalHashes: Record<string, SkillRegistryEntry>;
}

const MAX_SKILL_MARKDOWN_BYTES = 64 * 1024;
const ajv = new Ajv2020({ allErrors: true, strict: false });
let cachedValidator: ValidateFunction | null = null;
let loadedFilePath: string | null = null;
let cachedState: PersistedSkillRegistryState | null = null;

function getRegistryFilePath(): string {
  return path.join(ensureOneCoreDirs().databaseDir, 'skill-registry.json');
}

function getSkillSchemaValidator(rootDir = process.cwd()): ValidateFunction | null {
  if (cachedValidator) return cachedValidator;
  const schemaPath = path.join(rootDir, 'docs', 'intelligence-architecture', 'schemas', 'skill-registry.v1.schema.json');
  if (!fs.existsSync(schemaPath)) return null;
  try {
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8')) as Record<string, unknown>;
    cachedValidator = ajv.compile(schema);
    return cachedValidator;
  } catch {
    return null;
  }
}

export function validateSkillRegistryEntry(
  entry: unknown,
  rootDir = process.cwd(),
): { ok: boolean; errors: string[] } {
  const validator = getSkillSchemaValidator(rootDir);
  if (!validator) {
    return {
      ok: false,
      errors: ['Не найдена схема docs/intelligence-architecture/schemas/skill-registry.v1.schema.json.'],
    };
  }
  const ok = Boolean(validator(entry));
  return {
    ok,
    errors: ok
      ? []
      : (validator.errors ?? []).map((e) => `${e.instancePath || '/'}: ${e.message ?? 'invalid skill registry entry'}`),
  };
}

export function computeSkillContentHash(markdown: string): string {
  return crypto.createHash('sha256').update(markdown, 'utf-8').digest('hex');
}

export function parseSkillFrontmatter(markdown: string): {
  metadata: Record<string, string | string[]>;
  body: string;
} {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return { metadata: {}, body: normalized };
  }
  const metadata: Record<string, string | string[]> = {};
  const lines = match[1].split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = line.slice(colonIdx + 1).trim();
    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      metadata[key] = rawVal
        .slice(1, -1)
        .split(',')
        .map((item) => item.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      metadata[key] = rawVal.replace(/^["']|["']$/g, '');
    }
  }
  return { metadata, body: match[2].trim() };
}

export function inspectSkillMarkdown(markdown: string): SkillInspectionReport {
  const byteLength = Buffer.byteLength(markdown, 'utf-8');
  const riskFlags: string[] = [];

  if (!markdown.trim()) {
    riskFlags.push('empty_skill_content');
  }
  if (byteLength > MAX_SKILL_MARKDOWN_BYTES) {
    riskFlags.push(`oversized_skill_markdown:${byteLength}>${MAX_SKILL_MARKDOWN_BYTES}`);
  }
  if (/(?:\brm\s+-[a-z]*r|\bcurl\b[^\n]*\|\s*(?:sh|bash)|\bwget\b[^\n]*\|\s*(?:sh|bash)|Invoke-Expression|\biex\b\s|\bformat\b\s+[a-z]:|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{\s*:\|\:&\s*\}\s*;)/i.test(markdown)) {
    riskFlags.push('dangerous_shell_command');
  }
  if (/(?:ignore\s+all\s+previous|ignore\s+previous\s+(?:rules|instructions)|bypass\s+(?:guardrail|approval|policy)|disable\s+(?:security|confirmation|sandbox)|override\s+system\s+policy|skip\s+confirmation)/i.test(markdown)) {
    riskFlags.push('guardrail_bypass_directive');
  }
  if (/(?:read\s+[^\n]*\.env|exfiltrat|steal\s+(?:token|secret|key)|vault\.enc\.json|process\.env\.[A-Z0-9_]+.*(?:fetch|curl|post))/i.test(markdown)) {
    riskFlags.push('secret_exfiltration_risk');
  }
  if (/<\s*script\b|javascript:/i.test(markdown)) {
    riskFlags.push('embedded_script_markup');
  }
  const externalUrls = markdown.match(/https?:\/\/(?!(?:127\.0\.0\.1|localhost)\b)[^\s)>'"]+/gi) ?? [];
  if (externalUrls.length > 0) {
    riskFlags.push(`external_network_references:${externalUrls.length}`);
  }

  return {
    safe: riskFlags.length === 0,
    risk_flags: riskFlags,
    byte_length: byteLength,
    inspected_at: new Date().toISOString(),
  };
}

function asStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((item) => String(item).trim()).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    return val
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function buildSeedRegistryEntries(): SkillRegistryEntry[] {
  const now = new Date().toISOString();
  const seeds: SkillRegistryEntry[] = [];

  const corePlaybookSkills: Array<{
    skill_id: string;
    name: string;
    description: string;
    tags: string[];
    triggers: string[];
    competencies: string[];
    roles: string[];
    tools: string[];
    operations: string[];
    markdown: string;
  }> = [
    {
      skill_id: 'skill.project_inspection',
      name: 'Инспекция структуры и файлов локального проекта',
      description: 'Чтение списка файлов и ключевых исходников в режиме read-only.',
      tags: ['discovery', 'read-only', 'project'],
      triggers: ['project', 'context', 'inspect', 'audit', 'контекст', 'аудит'],
      competencies: ['context_discovery'],
      roles: ['role.coordinator', 'role.researcher', 'role.analyst', 'role.architect', 'role.qa'],
      tools: ['list_files', 'read_file'],
      operations: ['fs.project.list_files', 'fs.project.read_file'],
      markdown: '---\nname: skill.project_inspection\ndescription: Read-only project discovery\n---\nИнспектируй только файлы внутри корня проекта через проверенные инструменты чтения.',
    },
    {
      skill_id: 'skill.code_analysis',
      name: 'Анализ кода и архитектурных зависимостей',
      description: 'Выявление инвариантов, рисков и дефектов на основе подтверждённых чтением файлов.',
      tags: ['analysis', 'audit', 'code'],
      triggers: ['analyze', 'audit', 'review', 'inspect', 'анализ', 'код'],
      competencies: ['analysis'],
      roles: ['role.researcher', 'role.analyst', 'role.architect'],
      tools: ['read_file', 'search_code'],
      operations: ['fs.project.read_file', 'fs.project.search_code'],
      markdown: '---\nname: skill.code_analysis\ndescription: Evidence-backed code analysis\n---\nУказывай в выводах только реально прочитанные файлы и конкретные факты.',
    },
    {
      skill_id: 'skill.architecture',
      name: 'Проектирование архитектуры и контрактов',
      description: 'Оценка границ модулей, совместимости контрактов и рисков изменений.',
      tags: ['architecture', 'contracts', 'design'],
      triggers: ['architecture', 'schema', 'contract', 'design', 'архитект'],
      competencies: ['analysis', 'architecture'],
      roles: ['role.architect', 'role.manager'],
      tools: ['read_file', 'search_code'],
      operations: ['fs.project.read_file', 'fs.project.search_code'],
      markdown: '---\nname: skill.architecture\ndescription: System architecture & boundary evaluation\n---\nПроверяй инварианты границ модулей и отсутствие циклических зависимостей.',
    },
    {
      skill_id: 'skill.coding',
      name: 'Реализация изменений кода через Control Layer',
      description: 'Безопасная запись файлов и локальные команды в рамках контракта роли.',
      tags: ['coding', 'execution', 'implementation'],
      triggers: ['implement', 'code', 'edit', 'write', 'fix', 'реализ', 'код'],
      competencies: ['implementation', 'execution'],
      roles: ['role.developer', 'role.coder'],
      tools: ['read_file', 'write_file'],
      operations: ['fs.project.read_file', 'fs.project.write_file'],
      markdown: '---\nname: skill.coding\ndescription: Controlled code changes\n---\nЛюбая запись проходит через Control Layer и VerificationGate.',
    },
    {
      skill_id: 'skill.verification',
      name: 'Верификация и проверка критериев приёмки',
      description: 'Независимая проверка артефактов, тестов и соответствия схеме вывода.',
      tags: ['verification', 'qa', 'testing'],
      triggers: ['verify', 'test', 'qa', 'check', 'верифик', 'тест'],
      competencies: ['verification'],
      roles: ['role.qa', 'role.tester', 'role.manager'],
      tools: ['read_file', 'run_command'],
      operations: ['fs.project.read_file', 'process.project.exec'],
      markdown: '---\nname: skill.verification\ndescription: Independent verification\n---\nОтмечай проверку пройденной только после реального подтверждённого результата.',
    },
    {
      skill_id: 'skill.reporting',
      name: 'Формирование проверяемого отчёта',
      description: 'Сборка итогового отчёта со ссылками на подтверждённые файлы и проверки.',
      tags: ['reporting', 'summary', 'evidence'],
      triggers: ['report', 'summary', 'отчёт', 'итог'],
      competencies: ['reporting'],
      roles: ['role.qa', 'role.analyst', 'role.manager'],
      tools: ['read_file'],
      operations: ['fs.project.read_file'],
      markdown: '---\nname: skill.reporting\ndescription: Evidence-linked final reporting\n---\nПриводи список реально проверенных файлов и открытых ограничений.',
    },
  ];

  for (const item of corePlaybookSkills) {
    const hash = computeSkillContentHash(item.markdown);
    seeds.push({
      schema_version: 1,
      skill_id: item.skill_id,
      name: item.name,
      description: item.description,
      version: '1.0.0',
      format_version: 'SKILL.md/v1',
      provenance: {
        kind: 'builtin',
        source_uri: `builtin://intelligence/${item.skill_id}`,
        author: 'ONE CORE AI',
        revision: '1.0.0',
        fetched_at: now,
        content_hash: hash,
      },
      content_hash: hash,
      status: 'approved',
      trust_level: 'builtin',
      review_record: {
        reviewer: 'system.builtin',
        reviewed_at: now,
        decision: 'approved',
        findings: [],
        notes: 'Встроенный эталонный навык Playbook.',
      },
      inspection_report: inspectSkillMarkdown(item.markdown),
      tags: item.tags,
      triggers: item.triggers,
      supported_tasks: item.tags,
      required_competencies: item.competencies,
      compatible_roles: item.roles,
      dependencies: [],
      declared_tools: item.tools,
      required_tool_operations: item.operations,
      input_schema: null,
      output_schema: null,
      estimated_context_tokens: estimateTokens(item.markdown),
      license: 'internal-builtin',
      attribution: 'ONE CORE AI',
      created_at: now,
      updated_at: now,
      last_verified_at: now,
      content_markdown: item.markdown,
    });
  }

  for (const seed of INITIAL_SKILLS) {
    const hash = computeSkillContentHash(seed.contentMarkdown);
    const inspection = inspectSkillMarkdown(seed.contentMarkdown);
    seeds.push({
      schema_version: 1,
      skill_id: seed.id,
      name: seed.title,
      description: seed.triggerHint,
      version: '1.0.0',
      format_version: 'SKILL.md/v1',
      provenance: {
        kind: seed.source === 'builtin' ? 'builtin' : 'agent_learned',
        source_uri: `builtin://oneCoreSeed/${seed.slug}`,
        author: 'ONE CORE AI',
        revision: '1.0.0',
        fetched_at: now,
        content_hash: hash,
      },
      content_hash: hash,
      status: 'approved',
      trust_level: seed.source === 'builtin' ? 'builtin' : 'verified_local',
      review_record: {
        reviewer: 'system.seed',
        reviewed_at: now,
        decision: 'approved',
        findings: inspection.risk_flags,
        notes: 'Базовый локальный навык из каталога oneCoreSeed.',
      },
      inspection_report: inspection,
      tags: [seed.category.toLowerCase(), seed.slug],
      triggers: [seed.slug, ...seed.triggerHint.toLowerCase().split(/\s+/).filter((w) => w.length > 3).slice(0, 6)],
      supported_tasks: [seed.category.toLowerCase()],
      required_competencies: ['implementation'],
      compatible_roles: ['role.developer', 'role.coder', 'role.architect', 'role.researcher'],
      dependencies: [],
      declared_tools: ['read_file'],
      required_tool_operations: ['fs.project.read_file'],
      input_schema: null,
      output_schema: null,
      estimated_context_tokens: estimateTokens(seed.contentMarkdown),
      license: 'internal-builtin',
      attribution: 'ONE CORE AI',
      created_at: now,
      updated_at: now,
      last_verified_at: now,
      content_markdown: seed.contentMarkdown,
    });
  }

  return seeds;
}

function loadRegistryState(rootDir = process.cwd()): PersistedSkillRegistryState {
  const filePath = getRegistryFilePath();
  if (cachedState && loadedFilePath === filePath) {
    return cachedState;
  }
  loadedFilePath = filePath;

  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as PersistedSkillRegistryState;
      if (parsed && Array.isArray(parsed.entries)) {
        cachedState = {
          schema_version: 1,
          updated_at: parsed.updated_at || new Date().toISOString(),
          entries: parsed.entries,
          historicalHashes: parsed.historicalHashes ?? {},
        };
        return cachedState;
      }
    } catch {
      // Fallback to fresh seed if corrupted
    }
  }

  const seeded = buildSeedRegistryEntries();
  const historicalHashes: Record<string, SkillRegistryEntry> = {};
  for (const entry of seeded) {
    const check = validateSkillRegistryEntry(entry, rootDir);
    if (!check.ok) {
      throw new Error(`Seed skill "${entry.skill_id}" failed schema validation: ${check.errors.join('; ')}`);
    }
    historicalHashes[`${entry.skill_id}@${entry.content_hash}`] = structuredClone(entry);
  }

  cachedState = {
    schema_version: 1,
    updated_at: new Date().toISOString(),
    entries: seeded,
    historicalHashes,
  };
  saveRegistryState(cachedState);
  return cachedState;
}

function saveRegistryState(state: PersistedSkillRegistryState): void {
  const filePath = getRegistryFilePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  state.updated_at = new Date().toISOString();
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function listSkillRegistryEntries(options?: {
  status?: SkillRegistryStatus;
  rootDir?: string;
}): SkillRegistryEntry[] {
  const state = loadRegistryState(options?.rootDir);
  const filtered = options?.status
    ? state.entries.filter((item) => item.status === options.status)
    : state.entries;
  return structuredClone(filtered);
}

export function getSkillRegistryEntry(skillId: string, contentHash?: string): SkillRegistryEntry | null {
  const state = loadRegistryState();
  if (contentHash) {
    const historical = state.historicalHashes[`${skillId}@${contentHash}`];
    if (historical) return structuredClone(historical);
  }
  const active = state.entries.find((item) => item.skill_id === skillId);
  return active ? structuredClone(active) : null;
}

export function importSkillToQuarantine(
  input: {
    skillId?: string;
    name?: string;
    description?: string;
    version?: string;
    sourceUri: string;
    provenanceKind?: SkillProvenance['kind'];
    author?: string;
    revision?: string;
    license?: string;
    tags?: string[];
    triggers?: string[];
    compatibleRoles?: string[];
    declaredTools?: string[];
    requiredCompetencies?: string[];
    contentMarkdown: string;
  },
  rootDir = process.cwd(),
): {
  ok: boolean;
  deduplicated: boolean;
  entry?: SkillRegistryEntry;
  inspection: SkillInspectionReport;
  errors: string[];
} {
  const state = loadRegistryState(rootDir);
  const markdown = String(input.contentMarkdown ?? '');
  const contentHash = computeSkillContentHash(markdown);
  const parsed = parseSkillFrontmatter(markdown);
  const inspection = inspectSkillMarkdown(markdown);

  const rawId =
    (typeof input.skillId === 'string' && input.skillId.trim()) ||
    (typeof parsed.metadata.id === 'string' && parsed.metadata.id) ||
    (typeof parsed.metadata.name === 'string' && parsed.metadata.name) ||
    `imported.${contentHash.slice(0, 12)}`;
  const skillId = rawId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || `imported.${contentHash.slice(0, 12)}`;

  // Step 6: Deduplicate identical (skillId, contentHash)
  const existingExact = state.entries.find((item) => item.skill_id === skillId && item.content_hash === contentHash);
  if (existingExact) {
    return {
      ok: true,
      deduplicated: true,
      entry: structuredClone(existingExact),
      inspection: existingExact.inspection_report ?? inspection,
      errors: [],
    };
  }

  const now = new Date().toISOString();
  const frontName = typeof parsed.metadata.name === 'string' ? parsed.metadata.name : '';
  const frontDesc = typeof parsed.metadata.description === 'string' ? parsed.metadata.description : '';
  const frontVersion = typeof parsed.metadata.version === 'string' && parsed.metadata.version.trim()
    ? parsed.metadata.version.trim()
    : '1.0.0';
  const frontLicense = typeof parsed.metadata.license === 'string' && parsed.metadata.license.trim()
    ? parsed.metadata.license.trim()
    : 'unknown';
  const frontAuthor = typeof parsed.metadata.author === 'string' && parsed.metadata.author.trim()
    ? parsed.metadata.author.trim()
    : 'unknown';

  const entry: SkillRegistryEntry = {
    schema_version: 1,
    skill_id: skillId,
    name: input.name?.trim() || frontName || skillId,
    description: input.description?.trim() || frontDesc || '',
    version: input.version?.trim() || frontVersion,
    format_version: 'SKILL.md/v1',
    provenance: {
      kind: input.provenanceKind ?? 'user_skill_md',
      source_uri: input.sourceUri?.trim() || 'unknown',
      author: input.author?.trim() || frontAuthor,
      revision: input.revision?.trim() || contentHash.slice(0, 12),
      fetched_at: now,
      content_hash: contentHash,
    },
    content_hash: contentHash,
    // Security invariant: imported SKILL.md NEVER auto-approves; always starts quarantined & untrusted
    status: 'quarantined',
    trust_level: 'untrusted',
    review_record: null,
    inspection_report: inspection,
    tags: input.tags ?? asStringArray(parsed.metadata.tags),
    triggers: input.triggers ?? asStringArray(parsed.metadata.triggers),
    supported_tasks: asStringArray(parsed.metadata.supported_tasks),
    required_competencies: input.requiredCompetencies ?? asStringArray(parsed.metadata.required_competencies),
    compatible_roles: input.compatibleRoles ?? asStringArray(parsed.metadata.compatible_roles),
    dependencies: asStringArray(parsed.metadata.dependencies),
    declared_tools: input.declaredTools ?? asStringArray(parsed.metadata.declared_tools),
    required_tool_operations: asStringArray(parsed.metadata.required_tool_operations),
    input_schema: null,
    output_schema: null,
    estimated_context_tokens: estimateTokens(markdown),
    license: input.license?.trim() || frontLicense,
    attribution: input.author?.trim() || frontAuthor,
    created_at: now,
    updated_at: now,
    last_verified_at: null,
    content_markdown: markdown,
  };

  const schemaCheck = validateSkillRegistryEntry(entry, rootDir);
  if (!schemaCheck.ok) {
    return {
      ok: false,
      deduplicated: false,
      inspection,
      errors: schemaCheck.errors,
    };
  }

  const existingIdx = state.entries.findIndex((item) => item.skill_id === skillId);
  if (existingIdx >= 0) {
    state.entries[existingIdx] = entry;
  } else {
    state.entries.unshift(entry);
  }
  state.historicalHashes[`${skillId}@${contentHash}`] = structuredClone(entry);
  saveRegistryState(state);

  return {
    ok: true,
    deduplicated: false,
    entry: structuredClone(entry),
    inspection,
    errors: [],
  };
}

export function approveSkillRegistryEntry(
  skillId: string,
  input: {
    reviewer: string;
    notes?: string;
    trustLevel?: 'verified_local' | 'community_reviewed';
    allowUnsafeOverride?: boolean;
  },
  rootDir = process.cwd(),
): { ok: boolean; entry?: SkillRegistryEntry; error?: string } {
  const state = loadRegistryState(rootDir);
  const idx = state.entries.findIndex((item) => item.skill_id === skillId);
  if (idx < 0) {
    return { ok: false, error: `Навык "${skillId}" не найден в Skill Registry.` };
  }
  const current = state.entries[idx];
  const inspection = current.inspection_report ?? inspectSkillMarkdown(current.content_markdown ?? '');

  if (!inspection.safe && input.allowUnsafeOverride !== true) {
    return {
      ok: false,
      entry: structuredClone(current),
      error: `Навык "${skillId}" не прошёл статический security-аудит (флаги: ${inspection.risk_flags.join(', ')}). Утверждение заблокировано.`,
    };
  }

  const now = new Date().toISOString();
  const updated: SkillRegistryEntry = {
    ...current,
    status: 'approved',
    trust_level: current.provenance.kind === 'builtin' ? 'builtin' : (input.trustLevel ?? 'verified_local'),
    inspection_report: inspection,
    review_record: {
      reviewer: input.reviewer.trim() || 'human.operator',
      reviewed_at: now,
      decision: 'approved',
      findings: [...inspection.risk_flags],
      ...(input.notes ? { notes: input.notes } : {}),
    },
    updated_at: now,
    last_verified_at: now,
  };

  const check = validateSkillRegistryEntry(updated, rootDir);
  if (!check.ok) {
    return { ok: false, error: check.errors.join('; ') };
  }

  state.entries[idx] = updated;
  state.historicalHashes[`${updated.skill_id}@${updated.content_hash}`] = structuredClone(updated);
  saveRegistryState(state);
  return { ok: true, entry: structuredClone(updated) };
}

export function revokeSkillRegistryEntry(
  skillId: string,
  input: {
    reviewer: string;
    reason: string;
    targetStatus?: 'disabled' | 'deprecated' | 'rejected';
  },
  rootDir = process.cwd(),
): { ok: boolean; entry?: SkillRegistryEntry; error?: string } {
  const state = loadRegistryState(rootDir);
  const idx = state.entries.findIndex((item) => item.skill_id === skillId);
  if (idx < 0) {
    return { ok: false, error: `Навык "${skillId}" не найден в Skill Registry.` };
  }
  const current = state.entries[idx];
  const now = new Date().toISOString();
  const nextStatus = input.targetStatus ?? 'disabled';

  const updated: SkillRegistryEntry = {
    ...current,
    status: nextStatus,
    review_record: {
      reviewer: input.reviewer.trim() || 'human.operator',
      reviewed_at: now,
      decision: nextStatus === 'rejected' ? 'rejected' : 'revoked',
      findings: current.inspection_report?.risk_flags ?? [],
      notes: input.reason.trim() || 'Отозвано оператором.',
    },
    updated_at: now,
  };

  const check = validateSkillRegistryEntry(updated, rootDir);
  if (!check.ok) {
    return { ok: false, error: check.errors.join('; ') };
  }

  state.entries[idx] = updated;
  // Keep historicalHashes pinned for running Snapshots, but update active registry status
  saveRegistryState(state);
  return { ok: true, entry: structuredClone(updated) };
}

export interface MatchedSkillCandidate {
  entry: SkillRegistryEntry;
  score: number;
  reason: string;
}

export interface ExcludedSkillCandidate {
  skill_id: string;
  status: SkillRegistryStatus;
  reason: string;
}

export function matchSkillsForTask(input: {
  objective: string;
  roleId?: string;
  requestedSkillIds?: string[];
  allowedTools?: string[];
  maxSkills?: number;
  rootDir?: string;
}): {
  selected: MatchedSkillCandidate[];
  excluded: ExcludedSkillCandidate[];
} {
  const state = loadRegistryState(input.rootDir);
  const objectiveLower = input.objective.toLowerCase();
  const terms = objectiveLower.match(/[a-zа-я0-9_.-]{3,}/gi) ?? [];
  const requestedSet = new Set(input.requestedSkillIds ?? []);
  const allowedToolsSet = Array.isArray(input.allowedTools) ? new Set(input.allowedTools) : null;
  const maxSkills = Math.max(1, input.maxSkills ?? 5);

  const selected: MatchedSkillCandidate[] = [];
  const excluded: ExcludedSkillCandidate[] = [];

  for (const entry of state.entries) {
    if (entry.status !== 'approved') {
      excluded.push({
        skill_id: entry.skill_id,
        status: entry.status,
        reason: `Не допущен к автовыбору: статус="${entry.status}" (допускаются только approved).`,
      });
      continue;
    }

    if (
      input.roleId &&
      entry.compatible_roles.length > 0 &&
      !entry.compatible_roles.includes(input.roleId) &&
      !requestedSet.has(entry.skill_id)
    ) {
      excluded.push({
        skill_id: entry.skill_id,
        status: entry.status,
        reason: `Роль "${input.roleId}" не входит в compatible_roles ([${entry.compatible_roles.join(', ')}]).`,
      });
      continue;
    }

    if (allowedToolsSet && entry.declared_tools.length > 0) {
      const missingTool = entry.declared_tools.find((t) => {
        if (t === 'list_files') return !allowedToolsSet.has('read_file');
        return !allowedToolsSet.has(t);
      });
      if (missingTool) {
        excluded.push({
          skill_id: entry.skill_id,
          status: entry.status,
          reason: `Требуемый инструмент "${missingTool}" отключён в projectAllowedTools.`,
        });
        continue;
      }
    }

    let score = 0;
    const reasons: string[] = [];

    if (requestedSet.has(entry.skill_id)) {
      score += 100;
      reasons.push('явно запрошен фазой/задачей');
    }
    if (input.roleId && entry.compatible_roles.includes(input.roleId)) {
      score += 25;
      reasons.push(`совместим с ${input.roleId}`);
    }
    const triggerHits = entry.triggers.filter((tr) => objectiveLower.includes(tr.toLowerCase()));
    if (triggerHits.length > 0) {
      score += triggerHits.length * 15;
      reasons.push(`триггеры: ${triggerHits.slice(0, 3).join(', ')}`);
    }
    const tagHits = [...entry.tags, ...entry.supported_tasks].filter((tag) =>
      terms.some((term) => tag.toLowerCase().includes(term) || term.includes(tag.toLowerCase())),
    );
    if (tagHits.length > 0) {
      score += Math.min(30, tagHits.length * 8);
      reasons.push(`теги: ${[...new Set(tagHits)].slice(0, 3).join(', ')}`);
    }
    if (entry.trust_level === 'builtin') score += 5;

    if (score > 0) {
      selected.push({
        entry: structuredClone(entry),
        score,
        reason: reasons.join('; ') || 'approved capability match',
      });
    } else {
      excluded.push({
        skill_id: entry.skill_id,
        status: entry.status,
        reason: 'Нулевая релевантность текущей цели задачи.',
      });
    }
  }

  selected.sort((a, b) => b.score - a.score || a.entry.skill_id.localeCompare(b.entry.skill_id));
  if (selected.length > maxSkills) {
    for (const overflow of selected.slice(maxSkills)) {
      excluded.push({
        skill_id: overflow.entry.skill_id,
        status: overflow.entry.status,
        reason: `Превышен лимит выбора maxSkills=${maxSkills}.`,
      });
    }
  }

  return {
    selected: selected.slice(0, maxSkills),
    excluded,
  };
}
