import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const KNOWLEDGE_CATEGORIES = ['architecture', 'roles', 'procedures', 'protocols'] as const;
const VALID_STATUSES = new Set(['draft', 'review', 'approved', 'deprecated']);

export interface AgentDocumentationIssue {
  path: string;
  code: 'utf8-bom' | 'line-endings' | 'missing-final-newline' | 'invalid-utf8' | 'oversized-document' | 'invalid-frontmatter' | 'duplicate-id' | 'unsafe-path';
  detail: string;
  fixed: boolean;
}

export interface AgentDocumentationDiagnosticReport {
  filesScanned: number;
  fixedFiles: string[];
  issues: AgentDocumentationIssue[];
  ok: boolean;
}

interface DocumentMetadata {
  id: string;
  path: string;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return Boolean(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative);
}

function parseMetadata(content: string): { id: string } | null {
  const frontmatter = content.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!frontmatter) return null;

  const readScalar = (key: string) =>
    frontmatter[1].match(new RegExp(`^\\s*${key}:\\s*([^\\r\\n]+)\\s*$`, 'm'))?.[1]?.trim();
  const id = readScalar('id');
  const version = readScalar('version');
  const status = readScalar('status');
  const ownerRole = readScalar('owner_role');
  if (
    !id ||
    !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id) ||
    !version ||
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !status ||
    !VALID_STATUSES.has(status) ||
    !ownerRole
  ) return null;
  return { id };
}

function writeNormalizedFile(filePath: string, content: string): void {
  const temporaryPath = `${filePath}.onecore-${crypto.randomBytes(8).toString('hex')}.tmp`;
  const mode = fs.statSync(filePath).mode;
  try {
    fs.writeFileSync(temporaryPath, content, { encoding: 'utf8', flag: 'wx', mode });
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

export function diagnoseAgentDocumentation(
  rootDir: string,
  options: { fixMinorFormatting?: boolean } = {},
): AgentDocumentationDiagnosticReport {
  const knowledgeRoot = fs.realpathSync(path.join(rootDir, 'docs', 'knowledge'));
  const issues: AgentDocumentationIssue[] = [];
  const fixedFiles = new Set<string>();
  const documents: DocumentMetadata[] = [];
  let filesScanned = 0;

  const recordIssue = (
    relativePath: string,
    code: AgentDocumentationIssue['code'],
    detail: string,
    fixed = false,
  ) => issues.push({ path: relativePath, code, detail, fixed });

  for (const category of KNOWLEDGE_CATEGORIES) {
    const categoryPath = path.join(knowledgeRoot, category);
    if (!fs.existsSync(categoryPath)) continue;
    const categoryStat = fs.lstatSync(categoryPath);
    if (!categoryStat.isDirectory() || categoryStat.isSymbolicLink()) {
      recordIssue(`docs/knowledge/${category}`, 'unsafe-path', 'Каталог категории должен быть обычной папкой.');
      continue;
    }

    for (const entry of fs.readdirSync(categoryPath, { withFileTypes: true })) {
      if (!entry.name.endsWith('.md') || entry.name.toLowerCase() === 'readme.md') continue;
      const relativePath = `docs/knowledge/${category}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        recordIssue(relativePath, 'unsafe-path', 'Символические ссылки не диагностируются и не изменяются.');
        continue;
      }
      if (!entry.isFile()) continue;

      const filePath = path.join(categoryPath, entry.name);
      const realPath = fs.realpathSync(filePath);
      if (!isInsideRoot(knowledgeRoot, realPath)) {
        recordIssue(relativePath, 'unsafe-path', 'Файл выходит за пределы библиотеки знаний.');
        continue;
      }

      filesScanned += 1;
      if (fs.statSync(realPath).size > 64 * 1024) {
        recordIssue(relativePath, 'oversized-document', 'Документ превышает runtime-лимит 64 КБ; автоматическое изменение не выполнялось.');
        continue;
      }
      const originalBytes = fs.readFileSync(realPath);
      let content = originalBytes.toString('utf8');
      if (!Buffer.from(content, 'utf8').equals(originalBytes)) {
        recordIssue(relativePath, 'invalid-utf8', 'Файл содержит некорректную UTF-8 последовательность; автоматическое исправление не выполнялось.');
        continue;
      }

      const formattingIssues: Array<{
        code: AgentDocumentationIssue['code'];
        detail: string;
      }> = [];
      let normalized = content;
      if (normalized.startsWith('\uFEFF')) {
        normalized = normalized.slice(1);
        formattingIssues.push({ code: 'utf8-bom', detail: 'Удалён UTF-8 BOM перед YAML frontmatter.' });
      }
      const hasCrLf = /\r\n/.test(normalized);
      const hasLoneLf = /(?<!\r)\n/.test(normalized);
      const hasBareCr = /\r(?!\n)/.test(normalized);
      if (hasBareCr || (hasCrLf && hasLoneLf)) {
        normalized = normalized.replace(/\r\n?/g, '\n');
        formattingIssues.push({ code: 'line-endings', detail: 'Смешанные переводы строк нормализованы до LF.' });
      }
      if (normalized.length > 0 && !normalized.endsWith('\n')) {
        normalized += '\n';
        formattingIssues.push({ code: 'missing-final-newline', detail: 'Добавлен завершающий перевод строки.' });
      }

      if (formattingIssues.length > 0 && options.fixMinorFormatting) {
        writeNormalizedFile(realPath, normalized);
        fixedFiles.add(relativePath);
      }
      for (const issue of formattingIssues) {
        recordIssue(relativePath, issue.code, issue.detail, options.fixMinorFormatting);
      }

      content = options.fixMinorFormatting
        ? normalized
        : content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      const metadata = parseMetadata(content);
      if (!metadata) {
        recordIssue(
          relativePath,
          'invalid-frontmatter',
          'Не исправлено автоматически: проверьте id, version, status и owner_role вручную.',
        );
        continue;
      }
      documents.push({ id: metadata.id, path: relativePath });
    }
  }

  const documentsById = new Map<string, DocumentMetadata[]>();
  for (const document of documents) {
    const matches = documentsById.get(document.id) ?? [];
    matches.push(document);
    documentsById.set(document.id, matches);
  }
  for (const [id, matches] of documentsById) {
    if (matches.length < 2) continue;
    for (const match of matches) {
      recordIssue(match.path, 'duplicate-id', `Идентификатор «${id}» используется несколькими документами; исправление требует решения владельца.`);
    }
  }

  return {
    filesScanned,
    fixedFiles: [...fixedFiles].sort(),
    issues,
    ok: issues.every((issue) => issue.fixed),
  };
}
