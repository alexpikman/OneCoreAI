import fs from 'node:fs';
import path from 'node:path';
import { ensureOneCoreDirs } from './paths';
import { getProjectById, listProjects } from './projectsManager';
import { listProjectFiles, readProjectFile, searchProjectCode } from './projectAgent';
import { getEffectiveRoleContracts } from './orchestration/roleContracts';
import { readCurrentCustomSubagents } from './settingsManager';
import type {
  AgentScriptCategory,
  AgentScriptDefinition,
  AgentScriptExecutionMode,
  AgentScriptRunResult,
  AgentScriptsSettings,
  AgentScriptsStoreState,
  AgentScriptTargetOption,
} from '../shared/contracts/agentScripts';

const DEFAULT_EXCLUDES = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'dev-dist',
  '.next',
  'coverage',
  '.turbo',
];

function nowIso(): string {
  return new Date().toISOString();
}

export function createDefaultAgentScriptsSettings(): AgentScriptsSettings {
  return {
    autoDelegateDiscoveryToResearcher: true,
    defaultResearcherAgentId: 'researcher',
    autoInjectIntoSubagent: true,
    readOnlyStrict: true,
    maxOutputChars: 8000,
  };
}

export function createDefaultAgentScripts(): AgentScriptDefinition[] {
  const ts = nowIso();
  return [
    {
      id: 'script-project-discovery',
      name: 'Быстрое сканирование проекта',
      category: 'discovery',
      description:
        'Детерминированная инвентаризация дерева проекта: исключает node_modules/dist/кэши, классифицирует файлы по доменам (UI, API, контракты, тесты, документация) и определяет точки входа без лишних раундов LLM.',
      assignedAgentId: 'researcher',
      trigger: 'Изучение проекта',
      triggerKeywords: ['изучение проекта', 'структура', 'discovery', 'inventory', 'обзор', 'файлы'],
      mode: 'project-inventory',
      patternOrQuery: '',
      excludeGlobs: [...DEFAULT_EXCLUDES],
      maxItems: 140,
      readOnly: true,
      enabled: true,
      autoDelegate: true,
      builtin: true,
      executionCount: 0,
      avgDurationMs: 0,
      lastRunAt: null,
      lastRunStatus: 'idle',
      lastRunSummary: null,
      updatedAt: ts,
    },
    {
      id: 'script-symbol-map',
      name: 'Поиск символов, маршрутов и импортов',
      category: 'discovery',
      description:
        'Мгновенный поиск совпадений по коду, API-маршрутам, компонентам и зависимостям для субагента-исследователя с фильтрацией нерелевантных путей.',
      assignedAgentId: 'researcher',
      trigger: 'Поиск по коду и роутам',
      triggerKeywords: ['поиск', 'символ', 'маршрут', 'route', 'import', 'grep', 'где'],
      mode: 'symbol-search',
      patternOrQuery: 'export ',
      excludeGlobs: [...DEFAULT_EXCLUDES],
      maxItems: 80,
      readOnly: true,
      enabled: true,
      autoDelegate: true,
      builtin: true,
      executionCount: 0,
      avgDurationMs: 0,
      lastRunAt: null,
      lastRunStatus: 'idle',
      lastRunSummary: null,
      updatedAt: ts,
    },
    {
      id: 'script-context-pack',
      name: 'Компактная сборка контекста задачи',
      category: 'optimization',
      description:
        'Формирует сжатый контекстный пакет (package.json, README, ключевые entry-points и релевантные файлы по задаче), чтобы исследователь отфильтровал данные и сэкономил токены основного агента.',
      assignedAgentId: 'researcher',
      trigger: 'Сборка стартового контекста',
      triggerKeywords: ['контекст', 'context', 'токены', 'сводка', 'manifest'],
      mode: 'context-pack',
      patternOrQuery: '',
      excludeGlobs: [...DEFAULT_EXCLUDES],
      maxItems: 40,
      readOnly: true,
      enabled: true,
      autoDelegate: true,
      builtin: true,
      executionCount: 0,
      avgDurationMs: 0,
      lastRunAt: null,
      lastRunStatus: 'idle',
      lastRunSummary: null,
      updatedAt: ts,
    },
    {
      id: 'script-config-audit',
      name: 'Аудит конфигураций и политик ядра',
      category: 'audit',
      description:
        'Быстро собирает сводку конфигурационных файлов (package.json, tsconfig, navigation.json, agent-tool-policy.json) и проверяет наличие обязательных контрактов.',
      assignedAgentId: 'analyst',
      trigger: 'Аудит конфигурации',
      triggerKeywords: ['конфигурац', 'config', 'navigation', 'policy', 'аудит'],
      mode: 'config-audit',
      patternOrQuery: '',
      excludeGlobs: [...DEFAULT_EXCLUDES],
      maxItems: 50,
      readOnly: true,
      enabled: true,
      autoDelegate: false,
      builtin: true,
      executionCount: 0,
      avgDurationMs: 0,
      lastRunAt: null,
      lastRunStatus: 'idle',
      lastRunSummary: null,
      updatedAt: ts,
    },
    {
      id: 'script-runtime-diagnostics',
      name: 'Снимок runtime и тестов проекта',
      category: 'diagnostics',
      description:
        'Проверяет тестовые скрипты, доступность конфигов и активные файлы сборки для быстрой диагностики сбоев без ручного обхода каталога.',
      assignedAgentId: 'tester',
      trigger: 'Диагностика сбоев и тестов',
      triggerKeywords: ['тест', 'ошибк', 'runtime', 'сбой', 'диагностик'],
      mode: 'runtime-diagnostics',
      patternOrQuery: '',
      excludeGlobs: [...DEFAULT_EXCLUDES],
      maxItems: 50,
      readOnly: true,
      enabled: true,
      autoDelegate: false,
      builtin: true,
      executionCount: 0,
      avgDurationMs: 0,
      lastRunAt: null,
      lastRunStatus: 'idle',
      lastRunSummary: null,
      updatedAt: ts,
    },
  ];
}

function getAgentScriptsStorePath(): string {
  const { settingsDir } = ensureOneCoreDirs();
  return path.join(settingsDir, 'agent-scripts.json');
}

function writeAtomicJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

function normalizeCategory(raw: unknown): AgentScriptCategory {
  if (raw === 'discovery' || raw === 'optimization' || raw === 'audit' || raw === 'diagnostics' || raw === 'custom') {
    return raw;
  }
  return 'custom';
}

function normalizeMode(raw: unknown): AgentScriptExecutionMode {
  if (
    raw === 'project-inventory' ||
    raw === 'symbol-search' ||
    raw === 'context-pack' ||
    raw === 'config-audit' ||
    raw === 'runtime-diagnostics'
  ) {
    return raw;
  }
  return 'project-inventory';
}

function normalizeScript(raw: Partial<AgentScriptDefinition>, fallback?: AgentScriptDefinition): AgentScriptDefinition {
  const ts = nowIso();
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : fallback?.id ?? `script-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const keywords = Array.isArray(raw.triggerKeywords)
    ? raw.triggerKeywords.map((item) => String(item).trim()).filter(Boolean)
    : fallback?.triggerKeywords ?? [];
  const excludes = Array.isArray(raw.excludeGlobs)
    ? raw.excludeGlobs.map((item) => String(item).trim()).filter(Boolean)
    : fallback?.excludeGlobs ?? [...DEFAULT_EXCLUDES];

  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : fallback?.name ?? 'Новый скрипт',
    category: normalizeCategory(raw.category ?? fallback?.category),
    description: typeof raw.description === 'string' ? raw.description.trim().slice(0, 1000) : fallback?.description ?? '',
    assignedAgentId:
      typeof raw.assignedAgentId === 'string' && raw.assignedAgentId.trim()
        ? raw.assignedAgentId.trim()
        : fallback?.assignedAgentId ?? 'researcher',
    trigger: typeof raw.trigger === 'string' ? raw.trigger.trim().slice(0, 160) : fallback?.trigger ?? 'Ручной запуск',
    triggerKeywords: keywords,
    mode: normalizeMode(raw.mode ?? fallback?.mode),
    patternOrQuery: typeof raw.patternOrQuery === 'string' ? raw.patternOrQuery.slice(0, 500) : fallback?.patternOrQuery ?? '',
    excludeGlobs: excludes,
    maxItems: Number.isFinite(Number(raw.maxItems)) ? Math.max(5, Math.min(500, Number(raw.maxItems))) : fallback?.maxItems ?? 100,
    readOnly: typeof raw.readOnly === 'boolean' ? raw.readOnly : fallback?.readOnly ?? true,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : fallback?.enabled ?? true,
    autoDelegate: typeof raw.autoDelegate === 'boolean' ? raw.autoDelegate : fallback?.autoDelegate ?? false,
    builtin: fallback?.builtin ?? Boolean(raw.builtin),
    executionCount: Number.isFinite(Number(raw.executionCount)) ? Math.max(0, Number(raw.executionCount)) : fallback?.executionCount ?? 0,
    avgDurationMs: Number.isFinite(Number(raw.avgDurationMs)) ? Math.max(0, Number(raw.avgDurationMs)) : fallback?.avgDurationMs ?? 0,
    lastRunAt: raw.lastRunAt !== undefined ? raw.lastRunAt : fallback?.lastRunAt ?? null,
    lastRunStatus:
      raw.lastRunStatus === 'success' || raw.lastRunStatus === 'error' || raw.lastRunStatus === 'idle'
        ? raw.lastRunStatus
        : fallback?.lastRunStatus ?? 'idle',
    lastRunSummary: raw.lastRunSummary !== undefined ? raw.lastRunSummary : fallback?.lastRunSummary ?? null,
    updatedAt: ts,
  };
}

interface ScriptsCacheEntry {
  storePath: string;
  mtimeMs: number;
  size: number;
  state: AgentScriptsStoreState;
}

let scriptsStateCache: ScriptsCacheEntry | null = null;

function setScriptsStateCache(storePath: string, state: AgentScriptsStoreState): void {
  try {
    const stat = fs.statSync(storePath);
    scriptsStateCache = {
      storePath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      state: structuredClone(state),
    };
  } catch {
    scriptsStateCache = null;
  }
}

export function readAgentScriptsState(): AgentScriptsStoreState {
  const storePath = getAgentScriptsStorePath();
  const defaults = createDefaultAgentScripts();
  const defaultSettings = createDefaultAgentScriptsSettings();

  let stat: fs.Stats | null = null;
  try {
    stat = fs.statSync(storePath);
  } catch {
    scriptsStateCache = null;
  }

  if (!stat) {
    const initial: AgentScriptsStoreState = {
      version: 1,
      settings: defaultSettings,
      scripts: defaults,
      updatedAt: nowIso(),
    };
    writeAtomicJson(storePath, initial);
    setScriptsStateCache(storePath, initial);
    return initial;
  }

  if (
    scriptsStateCache &&
    scriptsStateCache.storePath === storePath &&
    scriptsStateCache.mtimeMs === stat.mtimeMs &&
    scriptsStateCache.size === stat.size
  ) {
    return structuredClone(scriptsStateCache.state);
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as Partial<AgentScriptsStoreState>;
    const rawScripts = Array.isArray(parsed.scripts) ? parsed.scripts : [];
    const defaultsById = new Map(defaults.map((item) => [item.id, item]));
    const normalizedMap = new Map<string, AgentScriptDefinition>();

    for (const rawItem of rawScripts) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const fallback = typeof rawItem.id === 'string' ? defaultsById.get(rawItem.id) : undefined;
      const item = normalizeScript(rawItem, fallback);
      normalizedMap.set(item.id, item);
    }
    for (const def of defaults) {
      if (!normalizedMap.has(def.id)) {
        normalizedMap.set(def.id, def);
      }
    }

    const rawSettings = (parsed.settings ?? {}) as Partial<AgentScriptsSettings>;
    const settings: AgentScriptsSettings = {
      autoDelegateDiscoveryToResearcher:
        typeof rawSettings.autoDelegateDiscoveryToResearcher === 'boolean'
          ? rawSettings.autoDelegateDiscoveryToResearcher
          : defaultSettings.autoDelegateDiscoveryToResearcher,
      defaultResearcherAgentId:
        typeof rawSettings.defaultResearcherAgentId === 'string' && rawSettings.defaultResearcherAgentId.trim()
          ? rawSettings.defaultResearcherAgentId.trim()
          : defaultSettings.defaultResearcherAgentId,
      autoInjectIntoSubagent:
        typeof rawSettings.autoInjectIntoSubagent === 'boolean'
          ? rawSettings.autoInjectIntoSubagent
          : defaultSettings.autoInjectIntoSubagent,
      readOnlyStrict:
        typeof rawSettings.readOnlyStrict === 'boolean'
          ? rawSettings.readOnlyStrict
          : defaultSettings.readOnlyStrict,
      maxOutputChars:
        Number.isFinite(Number(rawSettings.maxOutputChars))
          ? Math.max(1000, Math.min(32000, Number(rawSettings.maxOutputChars)))
          : defaultSettings.maxOutputChars,
    };

    const resolved: AgentScriptsStoreState = {
      version: 1,
      settings,
      scripts: Array.from(normalizedMap.values()),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : nowIso(),
    };
    scriptsStateCache = {
      storePath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      state: structuredClone(resolved),
    };
    return resolved;
  } catch {
    const fallbackState: AgentScriptsStoreState = {
      version: 1,
      settings: defaultSettings,
      scripts: defaults,
      updatedAt: nowIso(),
    };
    writeAtomicJson(storePath, fallbackState);
    setScriptsStateCache(storePath, fallbackState);
    return fallbackState;
  }
}

export function saveAgentScriptsState(state: AgentScriptsStoreState): AgentScriptsStoreState {
  const storePath = getAgentScriptsStorePath();
  const next: AgentScriptsStoreState = {
    version: 1,
    settings: state.settings,
    scripts: state.scripts,
    updatedAt: nowIso(),
  };
  writeAtomicJson(storePath, next);
  setScriptsStateCache(storePath, next);
  return next;
}

export async function listAvailableScriptAgents(): Promise<AgentScriptTargetOption[]> {
  const contracts = Object.values(getEffectiveRoleContracts());
  const options: AgentScriptTargetOption[] = contracts.map((role) => ({
    id: role.roleKey,
    label: `${role.title} (${role.roleKey})`,
    kind: 'role',
    readOnly: role.readOnly,
  }));

  try {
    const customSubagents = readCurrentCustomSubagents();
    for (const sub of customSubagents) {
      if (!sub || typeof sub.id !== 'string' || typeof sub.name !== 'string') continue;
      if (options.some((item) => item.id === sub.id)) continue;
      options.push({
        id: sub.id,
        label: `${sub.name} (субагент)`,
        kind: 'custom-subagent',
        readOnly: Boolean(sub.readOnly),
      });
    }
  } catch {
    // ignore settings read failures when listing roles
  }

  return options;
}

export function createAgentScript(input: Partial<AgentScriptDefinition>): AgentScriptDefinition {
  const state = readAgentScriptsState();
  const created = normalizeScript({
    ...input,
    id: input.id?.trim() || `script-custom-${Date.now().toString(36)}`,
    builtin: false,
    executionCount: 0,
    avgDurationMs: 0,
    lastRunAt: null,
    lastRunStatus: 'idle',
    lastRunSummary: null,
  });
  state.scripts.push(created);
  saveAgentScriptsState(state);
  return created;
}

export function updateAgentScript(id: string, patch: Partial<AgentScriptDefinition>): AgentScriptDefinition {
  const state = readAgentScriptsState();
  const idx = state.scripts.findIndex((item) => item.id === id);
  if (idx < 0) {
    throw new Error(`Скрипт «${id}» не найден.`);
  }
  const existing = state.scripts[idx];
  const updated = normalizeScript(
    {
      ...patch,
      id: existing.id,
      builtin: existing.builtin,
      executionCount: existing.executionCount,
      avgDurationMs: existing.avgDurationMs,
      lastRunAt: existing.lastRunAt,
      lastRunStatus: existing.lastRunStatus,
      lastRunSummary: existing.lastRunSummary,
    },
    existing,
  );
  state.scripts[idx] = updated;
  saveAgentScriptsState(state);
  return updated;
}

export function deleteAgentScript(id: string): void {
  const state = readAgentScriptsState();
  const target = state.scripts.find((item) => item.id === id);
  if (!target) {
    throw new Error(`Скрипт «${id}» не найден.`);
  }
  if (target.builtin) {
    throw new Error('Встроенный системный скрипт нельзя удалить — вы можете отключить его в настройках.');
  }
  state.scripts = state.scripts.filter((item) => item.id !== id);
  saveAgentScriptsState(state);
}

export function updateAgentScriptsSettings(input: {
  settings?: Partial<AgentScriptsSettings>;
  assignments?: Array<{ scriptId: string; assignedAgentId?: string; autoDelegate?: boolean; enabled?: boolean }>;
}): AgentScriptsStoreState {
  const state = readAgentScriptsState();
  if (input.settings) {
    state.settings = {
      ...state.settings,
      ...input.settings,
      maxOutputChars: Number.isFinite(Number(input.settings.maxOutputChars))
        ? Math.max(1000, Math.min(32000, Number(input.settings.maxOutputChars)))
        : state.settings.maxOutputChars,
    };
  }
  if (Array.isArray(input.assignments)) {
    const byId = new Map(input.assignments.map((a) => [a.scriptId, a]));
    state.scripts = state.scripts.map((script) => {
      const patch = byId.get(script.id);
      if (!patch) return script;
      return {
        ...script,
        assignedAgentId:
          typeof patch.assignedAgentId === 'string' && patch.assignedAgentId.trim()
            ? patch.assignedAgentId.trim()
            : script.assignedAgentId,
        autoDelegate: typeof patch.autoDelegate === 'boolean' ? patch.autoDelegate : script.autoDelegate,
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : script.enabled,
        updatedAt: nowIso(),
      };
    });
  }
  return saveAgentScriptsState(state);
}

function shouldExcludePath(relPath: string, excludeGlobs: string[]): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  const parts = normalized.split('/');
  for (const glob of excludeGlobs) {
    const clean = glob.trim().replace(/^\/+|\/+$/g, '');
    if (!clean) continue;
    if (parts.includes(clean) || normalized.includes(`/${clean}/`) || normalized.startsWith(`${clean}/`)) {
      return true;
    }
  }
  return false;
}

function classifyProjectDomain(relPath: string): string {
  const p = relPath.toLowerCase();
  if (p.startsWith('src/pages/') || p.startsWith('src/components/') || p.startsWith('src/features/')) return 'ui';
  if (p.startsWith('src/')) return 'frontend';
  if (p.startsWith('server/')) return 'backend';
  if (p.startsWith('shared/')) return 'contracts';
  if (p.startsWith('tests/') || p.includes('.test.')) return 'tests';
  if (p.startsWith('docs/') || p.endsWith('.md')) return 'docs';
  if (p.startsWith('config/') || p.endsWith('.json')) return 'config';
  return 'other';
}

export function executeAgentScript(input: {
  scriptId: string;
  projectId?: string;
  query?: string;
  signal?: AbortSignal;
}): AgentScriptRunResult {
  const startedAt = Date.now();
  const state = readAgentScriptsState();
  const script = state.scripts.find((item) => item.id === input.scriptId);
  if (!script) {
    throw new Error(`Скрипт «${input.scriptId}» не найден.`);
  }
  if (!script.enabled) {
    throw new Error(`Скрипт «${script.name}» отключён.`);
  }

  const projectsOverview = listProjects();
  const resolvedProjectId = input.projectId?.trim() || projectsOverview.activeProjectId || '';
  const project = resolvedProjectId ? getProjectById(resolvedProjectId) : null;
  const maxChars = state.settings.maxOutputChars;

  try {
    if (!project || !project.folderPath || !fs.existsSync(project.folderPath)) {
      throw new Error('Активный проект не выбран или папка проекта недоступна на диске.');
    }

    const effectiveQuery = (input.query?.trim() || script.patternOrQuery.trim());
    const needsFileList = script.mode !== 'symbol-search';
    const allFiles = needsFileList ? listProjectFiles(project.id) : [];
    const filteredFiles = needsFileList
      ? allFiles.filter((file) => !shouldExcludePath(file.path, script.excludeGlobs))
      : [];
    let outputLines: string[] = [];
    let matchedFiles: string[] = [];
    let summary = '';

    const stripJsonc = (raw: string): string =>
      raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,\s*([}\]])/g, '$1');

    if (script.mode === 'project-inventory') {
      const domainCounts: Record<string, number> = {};
      for (const file of filteredFiles) {
        const domain = classifyProjectDomain(file.path);
        domainCounts[domain] = (domainCounts[domain] ?? 0) + 1;
      }

      const keywords = effectiveQuery
        ? effectiveQuery.toLowerCase().split(/\s+/).filter((w) => w.length >= 3)
        : [];
      const ranked = [...filteredFiles].sort((a, b) => {
        const score = (p: string) => {
          let s = 0;
          const lower = p.toLowerCase();
          for (const kw of keywords) {
            if (lower.includes(kw)) s += 10;
          }
          if (/^(package\.json|readme\.md|server\.ts|src\/app\.tsx|vite\.config)/i.test(lower)) s += 5;
          return s;
        };
        return score(b.path) - score(a.path);
      });

      const selected = ranked.slice(0, script.maxItems);
      matchedFiles = selected.map((f) => f.path);
      summary = `Проиндексировано ${filteredFiles.length} файлов (${Object.entries(domainCounts).map(([k, v]) => `${k}: ${v}`).join(', ')}), отобрано ${selected.length}.`;
      outputLines = [
        `Проект: ${project.name} (${project.folderPath})`,
        `Всего файлов (после исключений): ${filteredFiles.length} (скрыто по исключениям: ${allFiles.length - filteredFiles.length})`,
        `Домены: ${JSON.stringify(domainCounts)}`,
        effectiveQuery ? `Ключевые слова запроса: ${effectiveQuery}` : 'Ключевые слова запроса: не заданы',
        'Ключевые файлы:',
        ...selected.map((f) => `- ${f.path} (${f.sizeBytes} B)`),
      ];
    } else if (script.mode === 'symbol-search') {
      const tokens = effectiveQuery
        .split(/[\s,;]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2);
      const searchTerms = tokens.length > 0 ? tokens.slice(0, 4) : ['export '];
      const matches: Array<{ path: string; line: number; text: string }> = [];
      for (const term of searchTerms) {
        if (input.signal?.aborted) break;
        for (const hit of searchProjectCode(project.id, term, input.signal)) {
          if (input.signal?.aborted) break;
          if (shouldExcludePath(hit.path, script.excludeGlobs)) continue;
          matches.push(hit);
          if (matches.length >= script.maxItems) break;
        }
        if (matches.length >= script.maxItems) break;
      }
      matchedFiles = Array.from(new Set(matches.map((m) => m.path)));
      summary = `Найдено ${matches.length} совпадений по ${matchedFiles.length} файлам для запроса «${searchTerms.join(', ')}».`;
      outputLines = [
        `Поиск символов [${searchTerms.join(', ')}] в проекте «${project.name}»:`,
        ...matches.map((m) => `- ${m.path}:${m.line} | ${m.text.trim().slice(0, 140)}`),
      ];
    } else if (script.mode === 'context-pack') {
      const importantPaths = filteredFiles
        .filter((f) =>
          /^(package\.json|tsconfig\.json|readme\.md|server\.ts|src\/app\.tsx|shared\/contracts\/|config\/)/i.test(f.path),
        )
        .slice(0, script.maxItems);
      matchedFiles = importantPaths.map((f) => f.path);
      const excerpts: string[] = [];
      for (const file of importantPaths.slice(0, 4)) {
        if (input.signal?.aborted) break;
        try {
          const read = readProjectFile(project.id, file.path, input.signal);
          excerpts.push(`### ${read.path}\n${read.content.slice(0, 800)}`);
        } catch {
          // skip unreadable file
        }
      }
      summary = `Собран компактный пакет контекста: ${matchedFiles.length} ключевых путей, ${excerpts.length} фрагментов.`;
      outputLines = [
        `Компактный контекст проекта «${project.name}»:`,
        `Точки входа и контракты (${matchedFiles.length}):`,
        ...matchedFiles.map((p) => `- ${p}`),
        '',
        ...excerpts,
      ];
    } else if (script.mode === 'config-audit') {
      const configFiles = filteredFiles
        .filter((f) => f.path.startsWith('config/') || f.path.endsWith('.json') || f.path.includes('tsconfig'))
        .slice(0, script.maxItems);
      matchedFiles = configFiles.map((f) => f.path);
      const findings: string[] = [];
      let jsonChecked = 0;
      let issuesCount = 0;

      for (const file of configFiles) {
        if (input.signal?.aborted) break;
        const lower = file.path.toLowerCase();
        if (!lower.endsWith('.json')) {
          findings.push(`- [file] ${file.path} (${file.sizeBytes} B)`);
          continue;
        }
        if (file.sizeBytes === 0) {
          issuesCount += 1;
          findings.push(`- [ERROR] ${file.path}: пустой JSON-файл`);
          continue;
        }
        if (file.sizeBytes > 256 * 1024) {
          findings.push(`- [skip] ${file.path}: размер ${file.sizeBytes} B превышает лимит быстрой проверки`);
          continue;
        }
        try {
          const read = readProjectFile(project.id, file.path, input.signal);
          jsonChecked += 1;
          const isTsConfig = path.posix.basename(lower).startsWith('tsconfig');
          const parsed = JSON.parse(isTsConfig ? stripJsonc(read.content) : read.content) as Record<string, unknown>;
          const missingKeys: string[] = [];
          if (lower === 'package.json') {
            if (!parsed.name) missingKeys.push('name');
            if (!parsed.scripts || typeof parsed.scripts !== 'object') missingKeys.push('scripts');
          } else if (isTsConfig && !parsed.compilerOptions && !parsed.references) {
            missingKeys.push('compilerOptions/references');
          }
          if (missingKeys.length > 0) {
            issuesCount += 1;
            findings.push(`- [WARN] ${file.path}: отсутствуют ключи ${missingKeys.join(', ')}`);
          } else {
            findings.push(`- [OK] ${file.path} (${file.sizeBytes} B)`);
          }
        } catch (parseErr) {
          issuesCount += 1;
          const reason = parseErr instanceof Error ? parseErr.message : String(parseErr);
          findings.push(`- [ERROR] ${file.path}: ошибка JSON — ${reason.slice(0, 120)}`);
        }
      }

      summary = issuesCount > 0
        ? `Проверено ${configFiles.length} конфигов (JSON: ${jsonChecked}), найдено проблем: ${issuesCount}.`
        : `Проверено ${configFiles.length} конфигов (JSON: ${jsonChecked}), синтаксических и структурных проблем не обнаружено.`;
      outputLines = [
        `Аудит конфигураций проекта «${project.name}» (JSON проверено: ${jsonChecked}, проблем: ${issuesCount}):`,
        ...findings,
      ];
    } else {
      const checks: string[] = [];
      let issuesCount = 0;
      const fileSet = new Set(filteredFiles.map((f) => f.path));
      const hasPackageJson = fileSet.has('package.json');
      const hasTsConfig = fileSet.has('tsconfig.json');
      const hasLockfile = fileSet.has('package-lock.json') || fileSet.has('pnpm-lock.yaml') || fileSet.has('yarn.lock');
      const serverFiles = filteredFiles.filter((f) => f.path.startsWith('server/'));
      const testFiles = filteredFiles.filter((f) => f.path.startsWith('tests/') || /\.(test|spec)\.[cm]?[jt]sx?$/.test(f.path));

      if (hasPackageJson && !input.signal?.aborted) {
        try {
          const pkgRead = readProjectFile(project.id, 'package.json', input.signal);
          const pkg = JSON.parse(pkgRead.content) as { name?: string; scripts?: Record<string, string> };
          const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
          const expectedScripts = ['dev', 'build', 'lint', 'test'].filter((name) => Boolean(scripts[name]));
          const missingScripts = ['build', 'lint', 'test'].filter((name) => !scripts[name]);
          checks.push(`- [OK] package.json (${pkg.name || 'без имени'}), скрипты: ${expectedScripts.join(', ') || 'нет'}`);
          if (missingScripts.length > 0) {
            issuesCount += 1;
            checks.push(`- [WARN] В package.json отсутствуют скрипты: ${missingScripts.join(', ')}`);
          }
        } catch (err) {
          issuesCount += 1;
          checks.push(`- [ERROR] Не удалось разобрать package.json: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (!hasPackageJson) {
        checks.push('- [INFO] package.json в корне проекта не найден');
      }

      checks.push(hasTsConfig ? '- [OK] tsconfig.json присутствует' : '- [WARN] tsconfig.json отсутствует');
      if (!hasTsConfig) issuesCount += 1;
      checks.push(hasLockfile ? '- [OK] lockfile зависимостей найден' : '- [WARN] lockfile зависимостей не найден');
      if (!hasLockfile) issuesCount += 1;
      checks.push(`- [INFO] Серверных модулей: ${serverFiles.length}, тестовых файлов: ${testFiles.length}`);
      if (testFiles.length === 0) {
        issuesCount += 1;
        checks.push('- [WARN] Тестовые файлы не обнаружены');
      }

      const highlightedFiles = [...testFiles, ...serverFiles]
        .filter((f) => f.path.includes('Error') || f.path.includes('diagnostic') || f.path.includes('test'))
        .slice(0, script.maxItems);
      matchedFiles = [
        ...(hasPackageJson ? ['package.json'] : []),
        ...(hasTsConfig ? ['tsconfig.json'] : []),
        ...highlightedFiles.map((f) => f.path),
      ].slice(0, script.maxItems);

      summary = issuesCount > 0
        ? `Диагностика проекта: серверных модулей ${serverFiles.length}, тестов ${testFiles.length}, замечаний: ${issuesCount}.`
        : `Диагностика проекта: серверных модулей ${serverFiles.length}, тестов ${testFiles.length}, базовые проверки пройдены.`;
      outputLines = [
        `Диагностический срез проекта «${project.name}»:`,
        ...checks,
        ...(highlightedFiles.length > 0
          ? ['', 'Ключевые файлы диагностики и тестов:', ...highlightedFiles.map((f) => `- ${f.path}`)]
          : []),
      ];
    }

    const durationMs = Math.max(1, Date.now() - startedAt);
    let rawOutput = outputLines.join('\n');
    const truncated = rawOutput.length > maxChars;
    if (truncated) {
      rawOutput = `${rawOutput.slice(0, maxChars)}\n... [обрезано до ${maxChars} символов по лимиту настроек скриптов]`;
    }

    const executedAt = nowIso();
    const nextCount = script.executionCount + 1;
    const nextAvg = Math.round(((script.avgDurationMs * script.executionCount) + durationMs) / nextCount);
    const idx = state.scripts.findIndex((item) => item.id === script.id);
    if (idx >= 0) {
      state.scripts[idx] = {
        ...state.scripts[idx],
        executionCount: nextCount,
        avgDurationMs: nextAvg,
        lastRunAt: executedAt,
        lastRunStatus: 'success',
        lastRunSummary: summary,
        updatedAt: executedAt,
      };
      saveAgentScriptsState(state);
    }

    return {
      ok: true,
      scriptId: script.id,
      scriptName: script.name,
      assignedAgentId: script.assignedAgentId,
      projectId: project.id,
      durationMs,
      summary,
      output: rawOutput,
      matchedFiles,
      truncated,
      executedAt,
    };
  } catch (err) {
    const durationMs = Math.max(1, Date.now() - startedAt);
    const message = err instanceof Error ? err.message : String(err);
    const executedAt = nowIso();
    const idx = state.scripts.findIndex((item) => item.id === script.id);
    if (idx >= 0) {
      state.scripts[idx] = {
        ...state.scripts[idx],
        lastRunAt: executedAt,
        lastRunStatus: 'error',
        lastRunSummary: message,
        updatedAt: executedAt,
      };
      saveAgentScriptsState(state);
    }
    return {
      ok: false,
      scriptId: script.id,
      scriptName: script.name,
      assignedAgentId: script.assignedAgentId,
      projectId: project?.id ?? null,
      durationMs,
      summary: message,
      output: `Ошибка выполнения скрипта: ${message}`,
      matchedFiles: [],
      truncated: false,
      executedAt,
    };
  }
}

export function runAutoScriptForSubagent(input: {
  agentRoleOrName: string;
  agentAliases?: string[];
  objective: string;
  projectId?: string;
  signal?: AbortSignal;
}): AgentScriptRunResult | null {
  const state = readAgentScriptsState();
  if (!state.settings.autoInjectIntoSubagent) {
    return null;
  }
  if (!input.projectId) return null;

  const normalizedAgent = input.agentRoleOrName.trim().toLowerCase();
  const tokens = new Set(
    [normalizedAgent, ...(input.agentAliases ?? []).map((a) => a.trim().toLowerCase())]
      .flatMap((text) => text.split(/[\s,;|/()]+/))
      .filter(Boolean),
  );
  const isResearcherMatch =
    normalizedAgent === state.settings.defaultResearcherAgentId.toLowerCase() ||
    tokens.has('researcher') ||
    normalizedAgent.includes('research') ||
    normalizedAgent.includes('исследоват');

  const candidateScripts = state.scripts.filter((script) => {
    if (!script.enabled || !script.autoDelegate) return false;
    const assigned = script.assignedAgentId.toLowerCase();
    if (assigned === normalizedAgent || tokens.has(assigned)) return true;
    if (
      state.settings.autoDelegateDiscoveryToResearcher &&
      isResearcherMatch &&
      assigned === state.settings.defaultResearcherAgentId.toLowerCase()
    ) {
      return true;
    }
    return false;
  });

  if (candidateScripts.length === 0) return null;

  const objLower = input.objective.toLowerCase();
  const bestScript =
    candidateScripts.find((s) =>
      s.triggerKeywords.some((kw) => objLower.includes(kw.toLowerCase())),
    ) ?? candidateScripts[0];

  return executeAgentScript({
    scriptId: bestScript.id,
    projectId: input.projectId,
    query: input.objective.slice(0, 160),
    signal: input.signal,
  });
}
