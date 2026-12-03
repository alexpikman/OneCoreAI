import { execFile, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { ensureOneCoreDirs } from './paths';
import { getProjectById, getProjectWorkspaceData, saveProjectTask, type ProjectRecord } from './projectsManager';
import { PROJECT_AGENT_INSTRUCTIONS } from '../src/data/projectAgentInstructions';
import { assertProjectToolAllowed, isProjectToolAllowed } from './permissionManager';
import { recordAgentEvent } from './agentJournal';
import { verifyCommandResult, verifyFileContent, verifyFileRemoved, type VerificationReport } from './verificationGate';

const execFileAsync = promisify(execFile);

export interface RealProjectFileInfo {
  path: string;
  name: string;
  folder: string;
  language: string;
  sizeBytes: number;
  tokensEstimate: number;
  content?: string;
}

export interface ProjectActionLogEntry {
  id: string;
  projectId: string;
  timestamp: string;
  kind: 'file_write' | 'command' | 'git' | 'undo' | 'task' | 'plan';
  summary: string;
  filePath?: string;
  existedBefore?: boolean;
  previousContent?: string | null;
  command?: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  undone?: boolean;
}

export interface ExecCommandResult {
  command: string;
  cwd: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
  verification: VerificationReport;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'target',
  '.next',
  '.turbo',
  '__pycache__',
  '.venv',
]);

function getLogFilePath(projectId: string): string {
  const { logsDir } = ensureOneCoreDirs();
  const safeId = projectId.replace(/[^a-zA-Z0-9._-]+/g, '_');
  return path.join(logsDir, `${safeId}.json`);
}

export function deleteProjectActionLog(projectId: string): void {
  const logPath = getLogFilePath(projectId);
  if (fs.existsSync(logPath)) fs.unlinkSync(logPath);
}

export function readProjectActionLog(projectId: string): ProjectActionLogEntry[] {
  const p = getLogFilePath(projectId);
  if (!fs.existsSync(p)) return [];
  try {
    const raw = fs.readFileSync(p, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ProjectActionLogEntry[]) : [];
  } catch {
    return [];
  }
}

function writeProjectActionLog(projectId: string, entries: ProjectActionLogEntry[]): void {
  const p = getLogFilePath(projectId);
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf-8');
  fs.renameSync(tmp, p);
}

function appendActionLog(entry: Omit<ProjectActionLogEntry, 'id' | 'timestamp'>): ProjectActionLogEntry {
  const list = readProjectActionLog(entry.projectId);
  const full: ProjectActionLogEntry = {
    ...entry,
    id: `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
  };
  list.unshift(full);
  writeProjectActionLog(entry.projectId, list);
  recordAgentEvent({
    category: entry.kind === 'command' ? 'terminal' : entry.kind === 'git' ? 'git' : 'project',
    level: typeof entry.exitCode === 'number' && entry.exitCode !== 0 ? 'error' : 'info',
    status: typeof entry.exitCode === 'number' && entry.exitCode !== 0 ? 'failed' : 'completed',
    title: entry.kind === 'file_write'
      ? 'Изменение файла проекта'
      : entry.kind === 'command'
        ? 'Команда проекта'
        : entry.kind === 'git'
          ? 'Операция Git'
          : entry.kind === 'undo'
            ? 'Откат изменения'
            : 'Событие проекта',
    summary: entry.kind === 'command'
      ? `Команда завершена с кодом ${entry.exitCode ?? '—'}`
      : entry.kind === 'git'
        ? `Операция Git завершена с кодом ${entry.exitCode ?? '—'}`
        : entry.kind === 'file_write'
          ? 'Файл проекта записан'
          : entry.kind === 'undo'
            ? 'Изменение проекта отменено'
            : 'Обновлено состояние проекта',
    source: 'project-agent',
    projectId: entry.projectId,
    details: {
      projectLogId: full.id,
      kind: entry.kind,
      ...(entry.filePath ? { filePath: entry.filePath } : {}),
      ...(typeof entry.exitCode === 'number' ? { exitCode: entry.exitCode } : {}),
    },
  });
  return full;
}

export function recordProjectMemory(projectId: string, summary: string): void {
  appendActionLog({ projectId, kind: 'task', summary });
}

export function recordProjectPlanMemory(projectId: string, summary: string): void {
  appendActionLog({ projectId, kind: 'plan', summary });
}

export function safeResolveInside(projectRoot: string, relPath: string): string {
  const rawSegments = relPath.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.some((segment) => /[. ]$/.test(segment))) {
    throw new Error(`Недопустимое окончание компонента пути: ${relPath}`);
  }
  const cleanRel = relPath.trim();
  if (
    !cleanRel ||
    cleanRel.includes('\0') ||
    path.isAbsolute(cleanRel) ||
    path.posix.isAbsolute(cleanRel) ||
    path.win32.isAbsolute(cleanRel) ||
    /^[a-zA-Z]:/.test(cleanRel)
  ) {
    throw new Error(`Путь должен быть относительным и находиться внутри проекта: ${relPath}`);
  }

  const windowsSegments = cleanRel.split(/[\\/]+/).filter(Boolean);
  const windowsReservedName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\..*)?$/i;
  for (const segment of windowsSegments) {
    if (
      segment === '.' ||
      segment === '..' ||
      /[<>:"|?*]/.test(segment) ||
      /[. ]$/.test(segment) ||
      windowsReservedName.test(segment)
    ) {
      throw new Error(`Недопустимый компонент пути для Windows: ${segment}`);
    }
  }

  const rootResolved = fs.realpathSync(path.resolve(projectRoot));
  const portableRel = cleanRel.replace(/[\\/]+/g, path.sep);
  const target = path.resolve(rootResolved, portableRel);
  const relative = path.relative(rootResolved, target);

  if (
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Доступ за пределы папки проекта запрещён: ${relPath}`);
  }

  let current = rootResolved;
  const segments = relative.split(path.sep).filter(Boolean);
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }

    if (stat.isSymbolicLink()) {
      throw new Error(`Символические ссылки внутри проекта запрещены: ${relPath}`);
    }
    if (index < segments.length - 1 && !stat.isDirectory()) {
      throw new Error(`Промежуточный компонент пути не является каталогом: ${relPath}`);
    }
  }

  return target;
}

function inferLanguage(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.rs':
      return 'rust';
    case '.ts':
    case '.tsx':
      return 'typescript';
    case '.js':
    case '.jsx':
    case '.mjs':
      return 'javascript';
    case '.py':
      return 'python';
    case '.toml':
      return 'toml';
    case '.json':
      return 'json';
    case '.md':
      return 'markdown';
    case '.sh':
    case '.ps1':
      return 'shell';
    default:
      return 'text';
  }
}

function requireLocalProject(projectId: string): ProjectRecord {
  const project = getProjectById(projectId);
  if (!project) {
    throw new Error(`Проект ${projectId} не найден`);
  }
  if (!project.folderPath || !fs.existsSync(project.folderPath)) {
    throw new Error(`Папка проекта недоступна: ${project.folderPath}`);
  }
  return project;
}

export function listProjectFiles(projectId: string, maxFiles = 200): RealProjectFileInfo[] {
  const project = requireLocalProject(projectId);
  const root = path.resolve(project.folderPath);
  const results: RealProjectFileInfo[] = [];

  function walk(dir: string): void {
    if (results.length >= maxFiles) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    items.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    for (const item of items) {
      if (results.length >= maxFiles) break;
      if (item.isDirectory()) {
        if (IGNORED_DIRS.has(item.name)) continue;
        walk(path.join(dir, item.name));
      } else if (item.isFile()) {
        const full = path.join(dir, item.name);
        const rel = path.relative(root, full).split(path.sep).join('/');
        const folderRel = path.posix.dirname(rel);
        let sizeBytes = 0;
        try {
          sizeBytes = fs.statSync(full).size;
        } catch {
          sizeBytes = 0;
        }
        results.push({
          path: rel,
          name: item.name,
          folder: folderRel === '.' ? '/' : folderRel,
          language: inferLanguage(item.name),
          sizeBytes,
          tokensEstimate: Math.max(1, Math.round(sizeBytes / 4)),
        });
      }
    }
  }

  walk(root);
  return results;
}

function assertReadNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('Запрос отменён до завершения чтения файла.');
}

function formatProjectReadError(error: unknown, relPath: string): Error {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return new Error(`Файл не найден в проекте: ${relPath}`);
  if (code === 'EACCES' || code === 'EPERM') return new Error(`Файл недоступен для чтения: ${relPath}`);
  return new Error(`Не удалось прочитать файл проекта ${relPath}: ${error instanceof Error ? error.message : 'неизвестная ошибка'}`);
}

export function readProjectFile(projectId: string, relPath: string, signal?: AbortSignal): { path: string; content: string; sizeBytes: number } {
  assertReadNotAborted(signal);
  const project = requireLocalProject(projectId);
  assertReadNotAborted(signal);
  const full = safeResolveInside(project.folderPath, relPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch (error) {
    throw formatProjectReadError(error, relPath);
  }
  if (!stat.isFile()) throw new Error(`Указанный путь не является файлом проекта: ${relPath}`);
  if (stat.size > 2 * 1024 * 1024) {
    throw new Error(`Файл слишком большой для чтения в контекст (${stat.size} байт)`);
  }
  assertReadNotAborted(signal);
  let content: string;
  try {
    content = fs.readFileSync(full, 'utf-8');
  } catch (error) {
    throw formatProjectReadError(error, relPath);
  }
  assertReadNotAborted(signal);
  const normalizedPath = path.relative(project.folderPath, full).split(path.sep).join('/');
  recordAgentEvent({
    category: 'project',
    level: 'info',
    status: 'completed',
    title: 'Файл прочитан',
    summary: `Прочитан файл ${normalizedPath}`,
    source: 'project-agent',
    projectId,
    details: { filePath: normalizedPath, sizeBytes: stat.size },
  });
  return {
    path: normalizedPath,
    content,
    sizeBytes: stat.size,
  };
}

export function writeProjectFile(
  projectId: string,
  relPath: string,
  newContent: string,
  summary = 'Обновление файла',
): { path: string; existedBefore: boolean; verification: VerificationReport; logEntry: ProjectActionLogEntry } {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'write_file');
  const full = safeResolveInside(project.folderPath, relPath);
  const normalizedRel = path.relative(path.resolve(project.folderPath), full).split(path.sep).join('/');

  const existedBefore = fs.existsSync(full) && fs.statSync(full).isFile();
  const previousContent = existedBefore ? fs.readFileSync(full, 'utf-8') : null;

  fs.mkdirSync(path.dirname(full), { recursive: true });
  const verifiedFull = safeResolveInside(project.folderPath, relPath);
  fs.writeFileSync(verifiedFull, newContent, 'utf-8');
  const verification = verifyFileContent(verifiedFull, newContent);
  if (!verification.verified) {
    throw new Error('Verification Gate: запись файла не прошла проверку содержимого.');
  }

  const logEntry = appendActionLog({
    projectId,
    kind: 'file_write',
    summary: `${summary}: ${normalizedRel}`,
    filePath: normalizedRel,
    existedBefore,
    previousContent,
    undone: false,
  });

  return {
    path: normalizedRel,
    existedBefore,
    verification,
    logEntry,
  };
}

export function undoLastProjectAction(projectId: string): {
  ok: boolean;
  message: string;
  restoredFile?: string;
  action?: 'restored' | 'deleted';
  verification?: VerificationReport;
} {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'write_file');
  const log = readProjectActionLog(projectId);
  const target = log.find((entry) => entry.kind === 'file_write' && !entry.undone && entry.filePath);

  if (!target || !target.filePath) {
    return {
      ok: false,
      message: 'Нет активных изменений файлов для отката (/undo).',
    };
  }

  const full = safeResolveInside(project.folderPath, target.filePath);
  let action: 'restored' | 'deleted';
  let verification: VerificationReport;

  if (target.existedBefore && target.previousContent !== null && target.previousContent !== undefined) {
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const verifiedFull = safeResolveInside(project.folderPath, target.filePath);
    fs.writeFileSync(verifiedFull, target.previousContent, 'utf-8');
    verification = verifyFileContent(verifiedFull, target.previousContent);
    action = 'restored';
  } else {
    if (fs.existsSync(full)) {
      fs.unlinkSync(full);
    }
    verification = verifyFileRemoved(full);
    action = 'deleted';
  }

  if (!verification.verified) {
    throw new Error('Verification Gate: откат файла не прошёл проверку результата.');
  }

  target.undone = true;
  writeProjectActionLog(projectId, log);

  appendActionLog({
    projectId,
    kind: 'undo',
    summary:
      action === 'deleted'
        ? `/undo: удалён созданный файл ${target.filePath}`
        : `/undo: восстановлено прежнее содержимое ${target.filePath}`,
    filePath: target.filePath,
  });

  return {
    ok: true,
    restoredFile: target.filePath,
    action,
    verification,
    message:
      action === 'deleted'
        ? `Откат выполнен: файл ${target.filePath} удалён с диска.`
        : `Откат выполнен: восстановлено прежнее содержимое ${target.filePath}.`,
  };
}

export function searchProjectCode(
  projectId: string,
  query: string,
  signal?: AbortSignal,
): Array<{ path: string; line: number; text: string }> {
  const q = query.trim();
  if (!q) return [];
  if (signal?.aborted) throw new Error('Поиск файлов отменён.');
  assertProjectToolAllowed(projectId, 'search_code');
  const files = listProjectFiles(projectId, 250);
  const matches: Array<{ path: string; line: number; text: string }> = [];
  const qLower = q.toLowerCase();

  for (const file of files) {
    if (signal?.aborted) throw new Error('Поиск файлов отменён.');
    if (file.sizeBytes > 512 * 1024) continue;
    try {
      const { content } = readProjectFile(projectId, file.path, signal);
      if (signal?.aborted) throw new Error('Поиск файлов отменён.');
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(qLower)) {
          matches.push({
            path: file.path,
            line: i + 1,
            text: lines[i].trim().slice(0, 180),
          });
          if (matches.length >= 60) return matches;
        }
      }
    } catch (error) {
      if (signal?.aborted) throw new Error('Поиск файлов отменён.');
      // skip binary or unreadable files
    }
  }
  return matches;
}

let cachedHasPython: boolean | null = null;
async function normalizeCommandForPlatform(rawCommand: string): Promise<string> {
  if (os.platform() === 'win32') return rawCommand;
  // On Linux/macOS where `python` may not exist while `python3` does, map leading `python ` -> `python3 `
  if (/^\s*python(?:\s|$)/.test(rawCommand)) {
    if (cachedHasPython === null) {
      try {
        await execFileAsync('which', ['python']);
        cachedHasPython = true;
      } catch {
        cachedHasPython = false;
      }
    }
    if (!cachedHasPython) {
      return rawCommand.replace(/^(\s*)python(?=\s|$)/, '$1python3');
    }
  }
  return rawCommand;
}

const EXPLICIT_SECRET_ENV_VARS = new Set([
  'ONECORE_API_TOKEN',
  'ONECORE_SECRET',
  'ONECORE_MASTER_KEY',
  'ONECORE_VAULT_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'OPENROUTER_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'ANTHROPIC_API_KEY',
  'TELEGRAM_BOT_TOKEN',
  'HF_TOKEN',
  'HUGGINGFACE_HUB_TOKEN',
]);

const SECRET_ENV_KEY_PATTERN =
  /(?:^|_)(?:API_KEY|SECRET|SECRET_KEY|ACCESS_TOKEN|BOT_TOKEN|AUTH_TOKEN|PRIVATE_KEY|PASSWORD|CREDENTIAL|TOKEN)$/i;

export function buildSanitizedChildEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (EXPLICIT_SECRET_ENV_VARS.has(key) || SECRET_ENV_KEY_PATTERN.test(key)) {
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export async function execProjectCommand(
  projectId: string,
  commandInput: string,
  timeoutMs = 30000,
  signal?: AbortSignal,
): Promise<ExecCommandResult> {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'run_command');
  const raw = commandInput.trim();
  if (!raw) {
    throw new Error('Пустая команда для выполнения');
  }

  const command = await normalizeCommandForPlatform(raw);
  const cwd = path.resolve(project.folderPath);
  const start = Date.now();

  return new Promise((resolve) => {
    const isWin = os.platform() === 'win32';
    const shellBin = isWin ? 'powershell.exe' : '/bin/sh';
    const shellArgs = isWin ? ['-NoProfile', '-Command', command] : ['-c', command];

    const childEnv = buildSanitizedChildEnv(process.env);

    const child = spawn(shellBin, shellArgs, {
      cwd,
      env: childEnv,
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    let escalationTimer: NodeJS.Timeout | undefined;

    const terminateProcessTree = (force = false) => {
      const pid = child.pid;
      if (!pid) {
        try {
          child.kill(force ? 'SIGKILL' : 'SIGTERM');
        } catch {
          // ignore
        }
        return;
      }

      if (isWin) {
        execFile('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], () => undefined);
        if (!force && !escalationTimer) {
          escalationTimer = setTimeout(() => terminateProcessTree(true), 1500);
        }
        return;
      }

      try {
        process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
      } catch {
        try {
          child.kill(force ? 'SIGKILL' : 'SIGTERM');
        } catch {
          // ignore
        }
      }
      if (!force && !escalationTimer) {
        escalationTimer = setTimeout(() => terminateProcessTree(true), 1500);
      }
    };

    const onAbort = () => {
      cancelled = true;
      terminateProcessTree();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree();
    }, timeoutMs);

    if (signal?.aborted) onAbort();
    child.once('spawn', () => {
      if (cancelled || timedOut) terminateProcessTree();
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 128 * 1024) stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 128 * 1024) stderr += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (escalationTimer) clearTimeout(escalationTimer);
      signal?.removeEventListener('abort', onAbort);
      const result: ExecCommandResult = {
        command,
        cwd,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        exitCode: 127,
        durationMs: Date.now() - start,
        timedOut,
        cancelled,
        verification: verifyCommandResult({ exitCode: 127, timedOut, cancelled }),
      };
      appendActionLog({
        projectId,
        kind: 'command',
        summary: `Команда завершилась с ошибкой: ${command}`,
        command,
        exitCode: result.exitCode,
        stdout: result.stdout.slice(0, 1000),
        stderr: result.stderr.slice(0, 1000),
      });
      resolve(result);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (escalationTimer) clearTimeout(escalationTimer);
      signal?.removeEventListener('abort', onAbort);
      const exitCode = timedOut ? 124 : cancelled ? 130 : code ?? 1;
      const result: ExecCommandResult = {
        command,
        cwd,
        stdout: stdout.trimEnd(),
        stderr: timedOut ? `${stderr}\nТаймаут выполнения (${timeoutMs} мс)`.trim() : stderr.trimEnd(),
        exitCode,
        durationMs: Date.now() - start,
        timedOut,
        cancelled,
        verification: verifyCommandResult({ exitCode, timedOut, cancelled }),
      };
      appendActionLog({
        projectId,
        kind: 'command',
        summary: `Выполнено (${exitCode}): ${command}`,
        command,
        exitCode,
        stdout: result.stdout.slice(0, 1000),
        stderr: result.stderr.slice(0, 1000),
      });
      resolve(result);
    });
  });
}

export async function runProjectGit(
  projectId: string,
  action: 'status' | 'diff' | 'log' | 'commit' | 'fetch' | 'push' | 'init',
  commitMessage?: string,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'git');
  const cwd = path.resolve(project.folderPath);

  let args: string[] = [];
  if (action === 'init') {
    args = ['init'];
  } else if (action === 'status') {
    args = ['status', '--short', '--branch'];
  } else if (action === 'diff') {
    args = ['diff', '--stat'];
  } else if (action === 'log') {
    args = ['log', '-n', '10', '--oneline'];
  } else if (action === 'fetch') {
    args = ['fetch', '--all'];
  } else if (action === 'push') {
    args = ['push'];
  } else if (action === 'commit') {
    const msg = commitMessage?.trim() || 'ONE CORE AI commit';
    await execFileAsync('git', ['-C', cwd, 'add', '-A']);
    args = ['commit', '-m', msg];
  }

  try {
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], { timeout: 25000 });
    appendActionLog({
      projectId,
      kind: 'git',
      summary: `git ${args[0]}`,
      command: `git ${args.join(' ')}`,
      exitCode: 0,
      stdout: stdout.slice(0, 1000),
      stderr: stderr.slice(0, 1000),
    });
    return { stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), exitCode: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number; message?: string };
    const exitCode = typeof e.code === 'number' ? e.code : 1;
    const stderr = (e.stderr || e.message || 'Ошибка git').trim();
    const stdout = (e.stdout || '').trim();
    appendActionLog({
      projectId,
      kind: 'git',
      summary: `git ${args[0]} (код ${exitCode})`,
      command: `git ${args.join(' ')}`,
      exitCode,
      stdout: stdout.slice(0, 1000),
      stderr: stderr.slice(0, 1000),
    });
    return { stdout, stderr, exitCode };
  }
}

export async function executeProjectTask(input: {
  projectId: string;
  prompt: string;
  mode: 'plan' | 'act';
  signal?: AbortSignal;
  provider?: {
    baseUrl: string;
    apiKey?: string;
    model: string;
    temperature?: number;
    systemPrompt?: string;
  };
}): Promise<{
  replyText: string;
  readFiles: string[];
  commandResult?: ExecCommandResult;
  proposedCommand?: string;
  diff?: { filePath: string; oldContent: string; newContent: string; summary: string };
  createdTasks?: Array<{ id: string; title: string }>;
  updatedTasks?: Array<{ id: string; status: string }>;
  usage?: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null };
  usedLiveLlm: boolean;
}> {
  const project = requireLocalProject(input.projectId);
  const prompt = input.prompt.trim();

  if (prompt === '/undo') {
    const undone = undoLastProjectAction(project.id);
    return {
      replyText: undone.message,
      readFiles: undone.restoredFile ? [undone.restoredFile] : [],
      usedLiveLlm: false,
    };
  }

  const workspace = getProjectWorkspaceData(project.id);
  const canReadProjectFiles = isProjectToolAllowed(project.id, 'read_file');
  const projectFiles = canReadProjectFiles ? listProjectFiles(project.id, 60) : [];
  const promptTerms = prompt.toLowerCase().match(/[a-zа-я0-9_./-]{3,}/gi) ?? [];
  const projectFilesForContext = [...projectFiles].sort((left, right) => {
    const score = (file: RealProjectFileInfo) => {
      const filePath = file.path.toLowerCase();
      const keywordScore = promptTerms.reduce((total, term) => total + (filePath.includes(term) ? Math.min(term.length, 8) : 0), 0);
      const entryPointScore = /(^|\/)(readme|package\.json|pyproject\.toml|cargo\.toml|tsconfig\.json)(\.|$)/i.test(file.path) ? 4 : 0;
      return keywordScore + entryPointScore;
    };
    return score(right) - score(left) || left.path.localeCompare(right.path);
  });
  const readFilesList: string[] = [];
  const snippets: string[] = [];
  for (const file of projectFilesForContext.slice(0, 8)) {
    try {
      const f = readProjectFile(project.id, file.path);
      snippets.push(`### ${f.path}\n\`\`\`\n${f.content.slice(0, 1600)}\n\`\`\``);
      readFilesList.push(f.path);
    } catch {
      // A file is reported to the chat only after its content was read successfully.
    }
  }

  // Handle explicit terminal execution prefix: /run <cmd>
  if (prompt.startsWith('/run ')) {
    assertProjectToolAllowed(project.id, 'run_command');
    const cmd = prompt.slice(5).trim();
    return {
      replyText: `Команда ${cmd} подготовлена, но не запускалась. Нажмите «Выполнить» для явного подтверждения.`,
      readFiles: readFilesList,
      proposedCommand: cmd,
      usedLiveLlm: false,
    };
  }

  // Handle explicit /git <status|diff|log|fetch>
  if (prompt.startsWith('/git')) {
    const sub = prompt.slice(4).trim().split(/\s+/)[0] || 'status';
    if (sub === 'fetch' || sub === 'push') {
      return {
        replyText: `Операция \x60git ${sub}\x60 не запускалась автоматически. Используйте действие Git в панели проекта и подтвердите его отдельно.`,
        readFiles: [],
        usedLiveLlm: false,
      };
    }
    const valid = ['status', 'diff', 'log'].includes(sub)
      ? (sub as 'status' | 'diff' | 'log')
      : 'status';
    const gitRes = await runProjectGit(project.id, valid);
    return {
      replyText: `Результат \`git ${valid}\` (код ${gitRes.exitCode}):\n\`\`\`\n${gitRes.stdout || gitRes.stderr || '(пустой вывод)'}\n\`\`\``,
      readFiles: [],
      usedLiveLlm: false,
    };
  }

  // Handle explicit /search <query>
  if (prompt.startsWith('/search ')) {
    const q = prompt.slice(8).trim();
    const hits = searchProjectCode(project.id, q);
    const body =
      hits.length === 0
        ? `Совпадений для \`${q}\` в папке \`${project.folderPath}\` не найдено.`
        : hits
            .slice(0, 15)
            .map((h) => `- \`${h.path}:${h.line}\` — ${h.text}`)
            .join('\n');
    return {
      replyText: `Поиск по коду (\`${q}\`, найдено: ${hits.length}):\n${body}`,
      readFiles: Array.from(new Set(hits.map((h) => h.path))),
      usedLiveLlm: false,
    };
  }

  // Try live LLM provider when configured with a reachable endpoint / API key
  if (input.provider?.baseUrl && input.provider?.model) {
    const base = input.provider.baseUrl.replace(/\/+$/, '');
    const sys = [
      input.provider.systemPrompt || 'Ты основной инженерный агент ONE CORE AI.',
      PROJECT_AGENT_INSTRUCTIONS,
      `Текущий проект: ${project.name} (${project.folderPath}). Источник: ${project.folderSource}. Режим: ${input.mode.toUpperCase()}.`,
      `Описание проекта: ${project.description || 'не задано'}`,
      `Разрешённые инструменты проекта: ${project.allowedTools.join(', ') || 'нет'}.`,
      `План проекта:\n${workspace.plan?.content ?? 'План пока не создан.'}\nПрогресс: ${workspace.plan?.progress ?? 0}%.`,
      `Задачи проекта:\n${workspace.tasks.map((task) => `- [${task.status}] ${task.id} | ${task.title}: ${task.description}`).join('\n') || 'Задач пока нет.'}`,
      `Файлы в папке проекта (${projectFiles.length}): ${projectFiles.map((f) => f.path).join(', ') || '(папка пуста)'}.`,
      snippets.length > 0 ? `Содержимое первых файлов:\n${snippets.join('\n\n')}` : '',
      input.mode === 'act'
        ? 'ACT JSON contract: {"reply":"...","writeFile":{"path":"relative/path","content":"...","summary":"..."},"runCommand":"...","createTasks":[{"title":"...","description":"...","status":"todo"}],"updateTasks":[{"id":"existing-task-id","status":"in-progress|done"}]}. Only create/update tasks when the user requested it or it is an explicit part of the task. File edits and commands are proposals requiring approval. Never delete files automatically.'
        : 'PLAN is read-only: inspect, analyze and plan. Do not modify files, tasks, plan, task statuses, run commands or mutate Git state.',
    ]
      .filter(Boolean)
      .join('\n\n');

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (input.provider.apiKey?.trim()) {
        headers.Authorization = `Bearer ${input.provider.apiKey.trim()}`;
      }

      const resp = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: input.provider.model,
          temperature: input.provider.temperature ?? 0.2,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content: prompt },
          ],
          stream: false,
        }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);

      if (resp.ok) {
        const json = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const rawContent = json.choices?.[0]?.message?.content?.trim() || '';
        if (rawContent) {
          // Check if LLM returned structured onecore-action
          const actionMatch = rawContent.match(/```onecore-action\s*([\s\S]*?)```/);
          const jsonCandidate = actionMatch ? actionMatch[1].trim() : rawContent.startsWith('{') ? rawContent : null;

          let diff: { filePath: string; oldContent: string; newContent: string; summary: string } | undefined;
          let proposedCommand: string | undefined;
          let createdTasks: Array<{ id: string; title: string }> = [];
          let updatedTasks: Array<{ id: string; status: string }> = [];
          let replyText = rawContent;

          if (jsonCandidate && input.mode === 'act') {
            try {
              const parsed = JSON.parse(jsonCandidate) as {
                reply?: string;
                writeFile?: { path: string; content: string; summary?: string };
                runCommand?: string;
                createTasks?: Array<{ title: string; description?: string; status?: 'todo' | 'in-progress' | 'done' }>;
                updateTasks?: Array<{ id: string; status: 'todo' | 'in-progress' | 'done' }>;
              };
              if (parsed.reply) replyText = parsed.reply;
              if (parsed.writeFile?.path && typeof parsed.writeFile.content === 'string') {
                assertProjectToolAllowed(project.id, 'write_file');
                const full = safeResolveInside(project.folderPath, parsed.writeFile.path);
                const oldContent = fs.existsSync(full) ? fs.readFileSync(full, 'utf-8') : '';
                diff = {
                  filePath: parsed.writeFile.path,
                  oldContent,
                  newContent: parsed.writeFile.content,
                  summary: parsed.writeFile.summary || 'Правка от ИИ-агента',
                };
              }
              if (parsed.runCommand?.trim() && isProjectToolAllowed(project.id, 'run_command')) proposedCommand = parsed.runCommand.trim();
              if (Array.isArray(parsed.createTasks) && input.mode === 'act') {
                createdTasks = parsed.createTasks.filter((task) => typeof task.title === 'string' && task.title.trim()).slice(0, 10).map((task) => {
                  const saved = saveProjectTask(project.id, { title: task.title, description: task.description ?? '', status: task.status ?? 'todo' });
                  recordProjectMemory(project.id, `Агент добавил задачу: ${saved.title}`);
                  return { id: saved.id, title: saved.title };
                });
              }
              if (Array.isArray(parsed.updateTasks) && input.mode === 'act') {
                const currentTasks = getProjectWorkspaceData(project.id).tasks;
                updatedTasks = parsed.updateTasks.filter((task) => currentTasks.some((item) => item.id === task.id)).slice(0, 20).map((task) => {
                  const current = currentTasks.find((item) => item.id === task.id)!;
                  const saved = saveProjectTask(project.id, { title: current.title, description: current.description, status: task.status, id: current.id });
                  recordProjectMemory(project.id, `Агент обновил статус задачи «${saved.title}»: ${saved.status}`);
                  return { id: saved.id, status: saved.status };
                });
              }
            } catch {
              // keep raw markdown reply
            }
          }

          return {
            replyText,
            readFiles: readFilesList,
            diff,
            proposedCommand,
            createdTasks,
            updatedTasks,
            usage: { promptTokens: typeof json.usage?.prompt_tokens === 'number' ? json.usage.prompt_tokens : null, completionTokens: typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : null, totalTokens: typeof json.usage?.total_tokens === 'number' ? json.usage.total_tokens : null },
            usedLiveLlm: true,
          };
        }
      }
    } catch {
      // Fall through to deterministic local inspection report (honest reporting, no fake LLM output)
    }
  }

  // Without a running LLM server, inspect the REAL project directory honestly and report what exists + real commands
  const filesSummary =
    projectFiles.length === 0
      ? `Папка проекта \`${project.folderPath}\` сейчас пуста.`
      : `В папке проекта \`${project.folderPath}\` обнаружено файлов: **${projectFiles.length}** (${projectFiles
          .slice(0, 8)
          .map((f) => `\`${f.path}\``)
          .join(', ')}${projectFiles.length > 8 ? '…' : ''}).`;

  return {
    replyText:
      `${filesSummary}\n\n` +
      `Ни локальный \`llama-server\` / \`Ollama\`, ни облачный API-ключ бесплатного провайдера сейчас не подключены к инференсу, поэтому генерация свободного текста модели недоступна.\n\n` +
      `Доступны реальные прямые операции над проектом:\n` +
      `- \`/run <команда>\` — реальный запуск команды в \`${project.folderPath}\` (например, \`/run python3 hello.py\` или \`/run ls -la\`)\n` +
      `- \`/git status\` | \`/git diff\` | \`/git log\` — реальный Git в папке проекта\n` +
      `- \`/search <текст>\` — поиск по коду проекта\n` +
      `- \`/undo\` — откат последнего изменения файла на диске`,
    readFiles: readFilesList,
    usedLiveLlm: false,
  };
}
