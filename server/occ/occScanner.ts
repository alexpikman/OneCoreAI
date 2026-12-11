import fs from 'node:fs';
import path from 'node:path';
import type { OccFileImpactAnalysis, OccWorkspaceFileEntry } from '../../src/types/onecore';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.turbo',
  'target',
  '__pycache__',
  '.venv',
]);

const ALLOWED_SCAN_DIRS = ['docs', 'server', 'src', 'shared', 'modules', 'src-tauri', 'designer'] as const;
const ALLOWED_ROOT_EXACT_FILES = new Set([
  'README.md',
  'GO/ContinueDevProject.md',
  'package.json',
  'metadata.json',
]);

const BLOCKED_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|vault(?:\.enc)?\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|[^/]+\.(?:pem|key|pfx|p12|crt)|secrets?\.(?:json|ya?ml|toml))$/i;

const EDITABLE_EXT_RE = /\.(?:md|markdown|ts|tsx|js|jsx|mjs|cjs|json|rs|toml|css|html|yml|yaml)$/i;
const CRITICAL_CORE_FILES = new Set([
  'server/app.ts',
  'server/permissionManager.ts',
  'server/agentOrchestrator.ts',
  'server/projectAgent.ts',
  'server/orchestration/godModeGuard.ts',
  'server/orchestration/roleContracts.ts',
  'server/orchestration/playbookEngine.ts',
  'server/orchestration/playbookValidator.ts',
  'server/orchestration/teamOrchestrator.ts',
  'shared/contracts/appNavigation.ts',
  'shared/contracts/componentRegistry.ts',
  'shared/contracts/navigationLayout.ts',
  'src/data/appNavigation.ts',
  'src/data/componentRegistry.ts',
  'src/data/navigationLayout.ts',
  'src/App.tsx',
]);

const ROOT_ENTRY_DOCS = new Set([
  'README.md',
  'docs/README.md',
  'GO/ContinueDevProject.md',
]);

function toPosix(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function isAllowedWorkspaceRelPath(relPath: string): boolean {
  const normalized = toPosix(relPath.trim());
  if (!normalized || normalized.includes('..') || normalized.startsWith('/')) return false;
  if (BLOCKED_PATH_RE.test(normalized)) return false;

  const segments = normalized.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || IGNORED_DIRS.has(seg))) {
    return false;
  }

  if (ALLOWED_ROOT_EXACT_FILES.has(normalized)) return true;
  if (/^[^/]+\.schema\.json$/i.test(normalized)) return true;

  const topDir = segments[0];
  if ((ALLOWED_SCAN_DIRS as readonly string[]).includes(topDir)) {
    return EDITABLE_EXT_RE.test(normalized);
  }
  return false;
}

export function safeResolveOccWorkspaceFile(rootDir: string, rawRelPath: string): {
  absPath: string;
  relPath: string;
} {
  const resolvedRoot = path.resolve(rootDir);
  const relPath = toPosix(rawRelPath.trim().replace(/^\.\//, ''));
  if (!isAllowedWorkspaceRelPath(relPath)) {
    throw new Error(`Путь "${rawRelPath}" запрещён или не входит в рабочую область One Core Construct.`);
  }

  const absPath = path.resolve(resolvedRoot, relPath);
  const relativeFromRoot = toPosix(path.relative(resolvedRoot, absPath));
  if (!relativeFromRoot || relativeFromRoot.startsWith('..') || path.isAbsolute(relativeFromRoot)) {
    throw new Error('Выход за пределы корня репозитория запрещён.');
  }

  // Verify every existing parent segment and target is not a symlink
  const parts = relativeFromRoot.split('/');
  let cursor = resolvedRoot;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    if (fs.existsSync(cursor)) {
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Символическая ссылка "${relativeFromRoot}" заблокирована политикой безопасности OCC.`);
      }
    }
  }

  return { absPath, relPath: relativeFromRoot };
}

function classifyCategory(relPath: string): OccWorkspaceFileEntry['category'] {
  if (relPath.endsWith('.schema.json')) return 'schema';
  if (relPath.startsWith('docs/') || relPath === 'README.md' || relPath === 'GO/ContinueDevProject.md') return 'doc';
  if (relPath.startsWith('server/')) return 'backend';
  if (relPath.startsWith('src-tauri/')) return 'tauri';
  if (relPath.startsWith('designer/')) return 'designer';
  if (relPath.startsWith('src/')) return 'frontend';
  return 'config';
}

function classifyImportance(relPath: string): 'critical' | 'high' | 'medium' {
  if (CRITICAL_CORE_FILES.has(relPath) || relPath.startsWith('server/orchestration/')) return 'critical';
  if (relPath.endsWith('.schema.json') || relPath.startsWith('docs/knowledge/') || relPath.startsWith('docs/intelligence-architecture/')) {
    return 'high';
  }
  return 'medium';
}

function parseMarkdownFrontmatter(content: string): OccWorkspaceFileEntry['frontmatter'] | undefined {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return undefined;
  const block = match[1];
  const fm: NonNullable<OccWorkspaceFileEntry['frontmatter']> = {};
  const lines = block.split(/\r?\n/);
  let currentListKey: string | null = null;
  for (const line of lines) {
    const listItem = line.match(/^\s*-\s+(.+)$/);
    if (listItem && currentListKey === 'triggers') {
      fm.triggers = [...(fm.triggers ?? []), listItem[1].trim().replace(/^["']|["']$/g, '')];
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      currentListKey = null;
      continue;
    }
    const key = kv[1].trim();
    const val = kv[2].trim().replace(/^["']|["']$/g, '');
    currentListKey = val === '' ? key : null;
    if (key === 'id' && val) fm.id = val;
    else if (key === 'version' && val) fm.version = val;
    else if (key === 'status' && val) fm.status = val;
    else if (key === 'owner_role' && val) fm.ownerRole = val;
  }
  return Object.keys(fm).length > 0 ? fm : undefined;
}

function extractDocumentReferences(relPath: string, content: string): string[] {
  const refs = new Set<string>();

  // 1) Markdown links [label](target)
  for (const match of content.matchAll(/\[[^\]]+\]\(([^)#\s]+)(?:#[^)]+)?\)/g)) {
    const rawTarget = match[1].trim();
    if (!rawTarget || /^https?:\/\//i.test(rawTarget) || rawTarget.startsWith('mailto:')) continue;
    const baseDir = path.posix.dirname(relPath);
    const resolved = toPosix(path.posix.normalize(baseDir === '.' ? rawTarget : path.posix.join(baseDir, rawTarget)));
    if (resolved && !resolved.startsWith('..')) refs.add(resolved);
  }

  // 2) Inline code or quoted repo paths (`docs/...`, `server/...`, `src/...`, `src-tauri/...`, `designer/...`, `*.schema.json`)
  for (const match of content.matchAll(/`((?:docs|server|src|src-tauri|designer|GO)\/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+|[A-Za-z0-9_.-]+\.schema\.json|README\.md)`/g)) {
    const candidate = toPosix(match[1].trim());
    if (candidate && candidate !== relPath) refs.add(candidate);
  }

  return [...refs];
}

function walkDirectory(rootDir: string, currentRelDir: string, outRelPaths: string[]): void {
  const absDir = path.join(rootDir, currentRelDir);
  if (!fs.existsSync(absDir)) return;
  const dirStat = fs.lstatSync(absDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;

  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (IGNORED_DIRS.has(entry.name)) continue;
    const nextRel = currentRelDir ? `${currentRelDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walkDirectory(rootDir, nextRel, outRelPaths);
    } else if (entry.isFile() && isAllowedWorkspaceRelPath(nextRel)) {
      outRelPaths.push(toPosix(nextRel));
    }
  }
}

export function scanOccWorkspace(rootDir: string): OccWorkspaceFileEntry[] {
  const resolvedRoot = path.resolve(rootDir);
  const relPaths: string[] = [];

  // Root-level allowed exact files & schemas
  for (const exact of ALLOWED_ROOT_EXACT_FILES) {
    const abs = path.join(resolvedRoot, exact);
    if (fs.existsSync(abs)) {
      try {
        const stat = fs.lstatSync(abs);
        if (!stat.isSymbolicLink() && stat.isFile()) {
          relPaths.push(exact);
        }
      } catch {
        // skip
      }
    }
  }

  try {
    for (const entry of fs.readdirSync(resolvedRoot, { withFileTypes: true })) {
      if (!entry.isSymbolicLink() && entry.isFile() && /\.schema\.json$/i.test(entry.name)) {
        relPaths.push(entry.name);
      }
    }
  } catch {
    // skip
  }

  for (const dir of ALLOWED_SCAN_DIRS) {
    walkDirectory(resolvedRoot, dir, relPaths);
  }

  const uniqueRelPaths = Array.from(new Set(relPaths)).sort((a, b) => a.localeCompare(b));
  const existingPathSet = new Set(uniqueRelPaths);
  // Also allow references to files outside editable extensions if they actually exist in repo
  const fileExistsInRepo = (candidateRel: string): boolean => {
    if (existingPathSet.has(candidateRel)) return true;
    try {
      const candidateAbs = path.resolve(resolvedRoot, candidateRel);
      const rel = toPosix(path.relative(resolvedRoot, candidateAbs));
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
      return fs.existsSync(candidateAbs);
    } catch {
      return false;
    }
  };

  interface DraftEntry {
    path: string;
    name: string;
    folder: string;
    category: OccWorkspaceFileEntry['category'];
    sizeBytes: number;
    lineCount: number;
    editable: boolean;
    importanceLevel: OccWorkspaceFileEntry['importanceLevel'];
    frontmatter?: OccWorkspaceFileEntry['frontmatter'];
    outgoingRefs: string[];
    brokenRefs: string[];
  }

  const incomingMap = new Map<string, Set<string>>();
  const draftEntries: DraftEntry[] = [];

  for (const relPath of uniqueRelPaths) {
    const absPath = path.join(resolvedRoot, relPath);
    let content = '';
    let sizeBytes = 0;
    try {
      const stat = fs.statSync(absPath);
      sizeBytes = stat.size;
      if (sizeBytes <= 1_000_000) {
        content = fs.readFileSync(absPath, 'utf-8');
      }
    } catch {
      continue;
    }

    const lineCount = content ? content.split(/\r?\n/).length : 0;
    const category = classifyCategory(relPath);
    const frontmatter = relPath.endsWith('.md') ? parseMarkdownFrontmatter(content) : undefined;
    const rawRefs =
      category === 'doc' || category === 'schema'
        ? extractDocumentReferences(relPath, content)
        : [];
    const outgoingRefs: string[] = [];
    const brokenRefs: string[] = [];

    for (const ref of rawRefs) {
      if (fileExistsInRepo(ref)) {
        outgoingRefs.push(ref);
        if (!incomingMap.has(ref)) incomingMap.set(ref, new Set());
        incomingMap.get(ref)!.add(relPath);
      } else {
        brokenRefs.push(ref);
      }
    }

    // Also link server/src references to docs if doc file path is mentioned in code
    if (category === 'backend' || category === 'frontend') {
      for (const match of content.matchAll(/['"]((?:docs|GO)\/[A-Za-z0-9_./-]+\.md)['"]/g)) {
        const docRef = toPosix(match[1]);
        if (fileExistsInRepo(docRef)) {
          if (!incomingMap.has(docRef)) incomingMap.set(docRef, new Set());
          incomingMap.get(docRef)!.add(relPath);
        }
      }
      // Match docs/knowledge join style references like 'protocol.worker-result' or 'role.developer'
      for (const doc of draftEntries) {
        if (doc.frontmatter?.id && content.includes(doc.frontmatter.id)) {
          if (!incomingMap.has(doc.path)) incomingMap.set(doc.path, new Set());
          incomingMap.get(doc.path)!.add(relPath);
        }
      }
    }

    const folder = path.posix.dirname(relPath) === '.' ? '/' : path.posix.dirname(relPath);
    draftEntries.push({
      path: relPath,
      name: path.posix.basename(relPath),
      folder,
      category,
      sizeBytes,
      lineCount,
      editable: !BLOCKED_PATH_RE.test(relPath),
      importanceLevel: classifyImportance(relPath),
      ...(frontmatter ? { frontmatter } : {}),
      outgoingRefs,
      brokenRefs,
    });
  }

  // Second pass: capture code->doc references by frontmatter.id across all entries regardless of sort order
  const docsWithId = draftEntries.filter((entry) => entry.frontmatter?.id);
  if (docsWithId.length > 0) {
    for (const entry of draftEntries) {
      if (entry.category !== 'backend' && entry.category !== 'frontend') continue;
      let content = '';
      try {
        content = fs.readFileSync(path.join(resolvedRoot, entry.path), 'utf-8');
      } catch {
        continue;
      }
      for (const docEntry of docsWithId) {
        const docId = docEntry.frontmatter?.id;
        if (docId && content.includes(docId)) {
          if (!incomingMap.has(docEntry.path)) incomingMap.set(docEntry.path, new Set());
          incomingMap.get(docEntry.path)!.add(entry.path);
        }
      }
    }
  }

  return draftEntries.map((entry) => {
    const incomingRefs = Array.from(incomingMap.get(entry.path) ?? []).sort((a, b) => a.localeCompare(b));
    const isOrphan =
      entry.category === 'doc' &&
      !ROOT_ENTRY_DOCS.has(entry.path) &&
      !entry.path.endsWith('/README.md') &&
      incomingRefs.length === 0;
    return {
      ...entry,
      incomingRefs,
      isOrphan,
    };
  });
}

export function analyzeOccFileImpact(
  rootDir: string,
  relPathInput: string,
  scannedFiles?: OccWorkspaceFileEntry[],
): OccFileImpactAnalysis {
  const { relPath } = safeResolveOccWorkspaceFile(rootDir, relPathInput);
  const files = scannedFiles ?? scanOccWorkspace(rootDir);
  const entry = files.find((item) => item.path === relPath);

  const affectedModules = new Set<string>();
  const affectedRoles = new Set<string>();
  const contractsAtRisk = new Set<string>();

  if (relPath.startsWith('server/orchestration/')) {
    affectedModules.add('Ядро оркестрации (Playbook / Team / Contracts / Guard)');
    contractsAtRisk.add('AgentHandoffContract / WorkerResultContract');
  }
  if (relPath.includes('roleContracts') || relPath.includes('roles/')) {
    affectedRoles.add('coordinator, manager, dispatcher, researcher, analyst, architect, developer, coder, tester, reviewer, qa');
    contractsAtRisk.add('ROLE_CONTRACTS & Admission Control');
  }
  if (relPath.includes('godModeGuard')) {
    affectedModules.add('Система безопасности EXPERT / PROFI');
    contractsAtRisk.add('3-этапная верификация PROFI и критические подтверждения');
  }
  if (relPath.includes('playbook')) {
    affectedModules.add('Playbook Engine & Validator');
    contractsAtRisk.add('playbook.v1.schema.json');
  }
  if (relPath.includes('appNavigation') || relPath.includes('componentRegistry') || relPath.includes('navigationLayout') || relPath === 'src/App.tsx') {
    affectedModules.add('Навигация, реестр компонентов и маршрутизация UI');
    contractsAtRisk.add('NavigationLayoutConfig & BuiltInComponentRegistry');
  }
  if (relPath.endsWith('.schema.json')) {
    affectedModules.add('Валидаторы JSON Schema (runtime/Ajv)');
    contractsAtRisk.add(path.posix.basename(relPath));
  }
  if (entry?.frontmatter?.id) {
    contractsAtRisk.add(`Документ знаний ${entry.frontmatter.id} (v${entry.frontmatter.version ?? '?'})`);
  }
  for (const incoming of entry?.incomingRefs ?? []) {
    affectedModules.add(incoming);
  }

  const riskLevel = entry?.importanceLevel ?? classifyImportance(relPath);
  const isCriticalCoreFile = riskLevel === 'critical';
  const incomingRefCount = entry?.incomingRefs.length ?? 0;

  const warningSummary = isCriticalCoreFile
    ? `Файл "${relPath}" относится к критическому ядру системы. Некорректная правка может нарушить безопасность, маршрутизацию, контракты ролей или сборку приложения.`
    : riskLevel === 'high'
      ? `Файл "${relPath}" участвует в схемах, регламентах или контрактах (входящих ссылок: ${incomingRefCount}). Перед сохранением убедитесь в целостности связей.`
      : `Файл "${relPath}" будет перезаписан на диске с созданием резервной копии в истории изменений OCC (доступен откат).`;

  return {
    path: relPath,
    riskLevel,
    isCriticalCoreFile,
    affectedModules: Array.from(affectedModules),
    affectedRoles: Array.from(affectedRoles),
    contractsAtRisk: Array.from(contractsAtRisk),
    incomingRefCount,
    warningSummary,
  };
}

export function readOccWorkspaceFile(rootDir: string, relPathInput: string): {
  path: string;
  content: string;
  sizeBytes: number;
  lineCount: number;
  impact: OccFileImpactAnalysis;
} {
  const { absPath, relPath } = safeResolveOccWorkspaceFile(rootDir, relPathInput);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Файл "${relPath}" не найден.`);
  }
  const stat = fs.statSync(absPath);
  if (!stat.isFile()) {
    throw new Error(`"${relPath}" не является обычным файлом.`);
  }
  if (stat.size > 1_500_000) {
    throw new Error(`Файл "${relPath}" превышает лимит чтения OCC (1.5 МБ).`);
  }
  const content = fs.readFileSync(absPath, 'utf-8');
  return {
    path: relPath,
    content,
    sizeBytes: stat.size,
    lineCount: content.split(/\r?\n/).length,
    impact: analyzeOccFileImpact(rootDir, relPath),
  };
}

export function writeOccWorkspaceFile(
  rootDir: string,
  relPathInput: string,
  nextContent: string,
): {
  path: string;
  existedBefore: boolean;
  previousContent: string | null;
  sizeBytes: number;
  lineCount: number;
} {
  const { absPath, relPath } = safeResolveOccWorkspaceFile(rootDir, relPathInput);
  if (typeof nextContent !== 'string') {
    throw new Error('Содержимое файла должно быть строкой.');
  }
  if (Buffer.byteLength(nextContent, 'utf-8') > 1_500_000) {
    throw new Error('Размер записываемого файла превышает лимит OCC (1.5 МБ).');
  }
  if (relPath.endsWith('.json')) {
    try {
      JSON.parse(nextContent);
    } catch (err) {
      throw new Error(`Некорректный JSON в файле "${relPath}": ${err instanceof Error ? err.message : 'ошибка разбора'}`);
    }
  }

  const existedBefore = fs.existsSync(absPath);
  const previousContent = existedBefore ? fs.readFileSync(absPath, 'utf-8') : null;

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tempPath = `${absPath}.occ-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, nextContent, 'utf-8');
  fs.renameSync(tempPath, absPath);

  const stat = fs.statSync(absPath);
  return {
    path: relPath,
    existedBefore,
    previousContent,
    sizeBytes: stat.size,
    lineCount: nextContent.split(/\r?\n/).length,
  };
}

export function restoreOccWorkspaceFile(
  rootDir: string,
  relPathInput: string,
  previousContent: string | null,
  existedBefore: boolean,
): void {
  const { absPath } = safeResolveOccWorkspaceFile(rootDir, relPathInput);
  if (!existedBefore) {
    if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    return;
  }
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tempPath = `${absPath}.occ-rb-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, previousContent ?? '', 'utf-8');
  fs.renameSync(tempPath, absPath);
}
