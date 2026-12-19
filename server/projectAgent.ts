import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { lockSync } from 'proper-lockfile';
import { promisify } from 'util';
import { ensureOneCoreDirs } from './paths';
import { getProjectById, getProjectWorkspaceData, type ProjectRecord } from './projectsManager';
import { PROJECT_AGENT_INSTRUCTIONS } from '../src/data/projectAgentInstructions';
import type { Checkpoint, ProjectTaskProposal } from '../src/types/onecore';
import { assertProjectToolAllowed, isProjectToolAllowed } from './permissionManager';
import { recordAgentEvent } from './agentJournal';
import { readCurrentChatModesConfig, readCurrentSystemConfig } from './settingsManager';
import { captureProviderResponseQuota } from './providerQuota';
import { verifyCommandResult, verifyFileContent, verifyFileRemoved, type VerificationReport } from './verificationGate';
import { ENV_SECRET_PATH_RE } from './orchestration/godModeGuard';
import { type ChatModesConfig } from '../shared/contracts/chatModes';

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
  writtenSha256?: string;
  command?: string;
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  undone?: boolean;
  taskId?: string;
  taskExecution?: boolean;
  executionStatus?: 'completed' | 'failed' | 'cancelled' | 'awaiting_approval';
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  contextPackageId?: string;
  contextHash?: string;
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

export class ProjectFileConflictError extends Error {
  constructor(filePath: string) {
    super(`Файл ${filePath} изменился после чтения. Обновите его и повторите запись.`);
    this.name = 'ProjectFileConflictError';
  }
}

export class ProjectFileLockError extends Error {
  constructor() {
    super('Файлы проекта сейчас изменяются другим процессом OneCore. Повторите операцию позже.');
    this.name = 'ProjectFileLockError';
  }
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

function withProjectFileLock<T>(projectId: string, action: () => T): T {
  const logPath = getLogFilePath(projectId);
  let release: (() => void);
  try {
    release = lockSync(logPath, {
      realpath: false,
      lockfilePath: `${logPath}.workspace-lock`,
      stale: 5 * 60_000,
      update: 60_000,
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ELOCKED') {
      throw new ProjectFileLockError();
    }
    throw error;
  }

  try {
    return action();
  } finally {
    release();
  }
}

export function deleteProjectActionLog(projectId: string): void {
  withProjectFileLock(projectId, () => {
    const logPath = getLogFilePath(projectId);
    const checkpointPath = getCheckpointFilePath(projectId);
    if (fs.existsSync(logPath)) fs.unlinkSync(logPath);
    if (fs.existsSync(checkpointPath)) fs.unlinkSync(checkpointPath);
  });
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

function getCheckpointFilePath(projectId: string): string {
  const { logsDir } = ensureOneCoreDirs();
  const safeId = projectId.replace(/[^a-zA-Z0-9._-]+/g, '_');
  return path.join(logsDir, `${safeId}.checkpoints.json`);
}

function readCheckpoints(projectId: string): Checkpoint[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(getCheckpointFilePath(projectId), 'utf-8'));
    return Array.isArray(parsed) ? parsed as Checkpoint[] : [];
  } catch {
    return [];
  }
}

function writeCheckpoints(projectId: string, checkpoints: Checkpoint[]): void {
  const filePath = getCheckpointFilePath(projectId);
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(checkpoints, null, 2), 'utf-8');
  fs.renameSync(temporaryPath, filePath);
}

function createCheckpointLocked(projectId: string, filePath: string, previousContent: string | null): Checkpoint {
  const project = requireLocalProject(projectId);
  const filesSnapshot: Record<string, string | null> = {};
  for (const file of listProjectFiles(projectId)) {
    if (file.path.startsWith('@info-') || file.sizeBytes > 2 * 1024 * 1024) continue;
    try {
      const bytes = fs.readFileSync(safeResolveInside(project.folderPath, file.path));
      if (bytes.includes(0)) continue;
      const content = bytes.toString('utf-8');
      if (Buffer.from(content, 'utf-8').equals(bytes)) filesSnapshot[file.path] = content;
    } catch {
      // Ignore files that become unavailable while the snapshot is being created.
    }
  }
  filesSnapshot[filePath] = previousContent;
  const checkpoint: Checkpoint = {
    id: `checkpoint-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`,
    label: `Перед изменением ${filePath}`,
    timestamp: new Date().toISOString(),
    actionSummary: `Сохранено состояние проекта перед записью агентом: ${filePath}`,
    filesSnapshot,
  };
  writeCheckpoints(projectId, [checkpoint, ...readCheckpoints(projectId)].slice(0, 10));
  return checkpoint;
}

export function listProjectCheckpoints(projectId: string): Checkpoint[] {
  requireLocalProject(projectId);
  return readCheckpoints(projectId).map((checkpoint) => ({
    id: checkpoint.id,
    label: checkpoint.label,
    timestamp: checkpoint.timestamp,
    actionSummary: checkpoint.actionSummary,
    filesSnapshot: {},
  }));
}

export function rollbackProjectCheckpoint(projectId: string, checkpointId: string): { ok: boolean; message: string } {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'write_file');
  return withProjectFileLock(projectId, () => {
    const checkpoint = readCheckpoints(projectId).find((item) => item.id === checkpointId);
    if (!checkpoint) throw new Error('Контрольная точка не найдена.');
    const snapshotPaths = new Set(Object.keys(checkpoint.filesSnapshot));
    for (const file of listProjectFiles(projectId)) {
      if (file.path.startsWith('@info-') || snapshotPaths.has(file.path) || file.sizeBytes > 2 * 1024 * 1024) continue;
      const fullPath = safeResolveInside(project.folderPath, file.path);
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(fullPath);
      } catch {
        continue;
      }
      if (!bytes.includes(0) && Buffer.from(bytes.toString('utf-8'), 'utf-8').equals(bytes)) {
        fs.unlinkSync(fullPath);
        const removalVerification = verifyFileRemoved(fullPath);
        if (!removalVerification.verified) throw new Error(`Не удалось удалить файл ${file.path} при восстановлении контрольной точки.`);
      }
    }
    for (const [relativePath, content] of Object.entries(checkpoint.filesSnapshot)) {
      assertWritableProjectPath(relativePath);
      const fullPath = safeResolveInside(project.folderPath, relativePath);
      if (content === null) {
        if (fs.existsSync(fullPath)) fs.rmSync(fullPath, { force: true });
        const removalVerification = verifyFileRemoved(fullPath);
        if (!removalVerification.verified) throw new Error(`Не удалось удалить созданный файл ${relativePath} при откате.`);
        continue;
      }
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      const verifiedPath = safeResolveInside(project.folderPath, relativePath);
      const temporaryPath = `${verifiedPath}.onecore-${crypto.randomBytes(8).toString('hex')}.tmp`;
      try {
        fs.writeFileSync(temporaryPath, content, { encoding: 'utf-8', flag: 'wx' });
        fs.renameSync(temporaryPath, verifiedPath);
      } finally {
        if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      }
      const verification = verifyFileContent(verifiedPath, content);
      if (!verification.verified) throw new Error(`Проверка восстановления файла ${relativePath} не пройдена.`);
    }
    appendActionLog({
      projectId,
      kind: 'undo',
      summary: `Восстановлена контрольная точка: ${checkpoint.label}`,
    }, true);
    return { ok: true, message: `Контрольная точка восстановлена: ${checkpoint.label}` };
  });
}

function appendActionLog(
  entry: Omit<ProjectActionLogEntry, 'id' | 'timestamp'>,
  lockAlreadyHeld = false,
): ProjectActionLogEntry {
  const append = () => {
    const list = readProjectActionLog(entry.projectId);
    const full: ProjectActionLogEntry = {
      ...entry,
      id: `act-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
    };
    list.unshift(full);
    writeProjectActionLog(entry.projectId, list);
    const isTaskExecution = entry.taskExecution === true;
    const executionStatus = entry.executionStatus;
    recordAgentEvent({
      category: isTaskExecution ? 'agent' : entry.kind === 'command' ? 'terminal' : entry.kind === 'git' ? 'git' : 'project',
      level: isTaskExecution
        ? executionStatus === 'failed' ? 'error' : executionStatus === 'completed' ? 'info' : 'warning'
        : typeof entry.exitCode === 'number' && entry.exitCode !== 0 ? 'error' : 'info',
      status: isTaskExecution
        ? executionStatus === 'completed' ? 'completed' : executionStatus === 'failed' ? 'failed' : executionStatus === 'cancelled' ? 'cancelled' : 'info'
        : typeof entry.exitCode === 'number' && entry.exitCode !== 0 ? 'failed' : 'completed',
      title: isTaskExecution
        ? 'Выполнение задачи проекта'
        : entry.kind === 'file_write'
          ? 'Изменение файла проекта'
          : entry.kind === 'command'
            ? 'Команда проекта'
            : entry.kind === 'git'
              ? 'Операция Git'
              : entry.kind === 'undo'
                ? 'Откат изменения'
                : 'Событие проекта',
      summary: entry.summary,
      source: isTaskExecution ? 'project-task-runner' : 'project-agent',
      projectId: entry.projectId,
      ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
      details: {
        projectLogId: full.id,
        kind: entry.kind,
        ...(entry.filePath ? { filePath: entry.filePath } : {}),
        ...(typeof entry.exitCode === 'number' ? { exitCode: entry.exitCode } : {}),
        ...(isTaskExecution ? {
          taskExecution: true,
          taskId: entry.taskId ?? null,
          executionStatus: executionStatus ?? 'failed',
          startedAt: entry.startedAt ?? null,
          finishedAt: entry.finishedAt ?? null,
          durationMs: entry.durationMs ?? null,
          contextPackageId: entry.contextPackageId ?? null,
          contextHash: entry.contextHash ?? null,
        } : {}),
      },
      ...(isTaskExecution ? {
        trace: {
          stageId: 'project-task-execution',
          stageLabel: 'Выполнение задачи проекта',
          actorType: 'agent' as const,
          actorId: 'project-task-runner',
          operationKind: 'agent' as const,
          stepKind: executionStatus === 'completed'
            ? 'completed'
            : executionStatus === 'awaiting_approval'
              ? 'request-received'
              : 'error',
          outputSummary: entry.summary,
        },
      } : {}),
    });
    return full;
  };
  return lockAlreadyHeld ? append() : withProjectFileLock(entry.projectId, append);
}

export function recordProjectMemory(projectId: string, summary: string): void {
  appendActionLog({ projectId, kind: 'task', summary });
}

export function recordProjectTaskExecution(input: {
  projectId: string;
  taskId: string;
  taskTitle: string;
  executionStatus: 'completed' | 'failed' | 'cancelled' | 'awaiting_approval';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  contextPackageId: string;
  contextHash: string;
}): ProjectActionLogEntry {
  const statusLabel = input.executionStatus === 'completed'
    ? 'выполнена'
    : input.executionStatus === 'awaiting_approval'
      ? 'ожидает подтверждения'
      : input.executionStatus === 'cancelled'
        ? 'отменена'
        : 'завершилась с ошибкой';
  return appendActionLog({
    projectId: input.projectId,
    kind: 'task',
    summary: `Задача «${input.taskTitle}» ${statusLabel}`,
    taskId: input.taskId,
    taskExecution: true,
    executionStatus: input.executionStatus,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    durationMs: input.durationMs,
    contextPackageId: input.contextPackageId,
    contextHash: input.contextHash,
  });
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

function resolveProjectReadTarget(project: ProjectRecord, relPath: string): { fullPath: string; displayPath: string } {
  const portablePath = relPath.replaceAll('\\', '/');
  const infoMatch = /^@info-(\d+)::(.+)$/i.exec(portablePath);
  if (infoMatch) {
    const folderIndex = Number(infoMatch[1]) - 1;
    const infoRoot = project.folderPathinfo?.[folderIndex];
    if (!infoRoot) throw new Error(`Информационная папка @info-${folderIndex + 1} не подключена`);
    return { fullPath: safeResolveInside(infoRoot, infoMatch[2]), displayPath: `@info-${folderIndex + 1}::${infoMatch[2]}` };
  }
  if (/^@info-\d+::/i.test(portablePath)) throw new Error(`Некорректный путь информационной папки: ${relPath}`);
  const fullPath = safeResolveInside(project.folderPath, relPath);
  return { fullPath, displayPath: path.relative(project.folderPath, fullPath).split(path.sep).join('/') };
}

function assertWritableProjectPath(relPath: string): void {
  if (/^@info-\d+::/i.test(relPath.replaceAll('\\', '/'))) {
    throw new Error('Информационные папки доступны только для чтения. Запись разрешена только в рабочую папку проекта.');
  }
}
export function listProjectFiles(projectId: string): RealProjectFileInfo[] {
  const project = requireLocalProject(projectId);
  const roots = [{ root: path.resolve(project.folderPath), prefix: '' }, ...(project.folderPathinfo ?? []).map((folder, index) => ({ root: path.resolve(folder), prefix: `@info-${index + 1}::` }))];
  const results: RealProjectFileInfo[] = [];

  function walk(root: string, dir: string, prefix: string): void {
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
      if (item.isDirectory()) {
        if (IGNORED_DIRS.has(item.name)) continue;
        walk(root, path.join(dir, item.name), prefix);
      } else if (item.isFile()) {
        const full = path.join(dir, item.name);
        const rel = path.relative(root, full).split(path.sep).join('/');
        const displayPath = `${prefix}${rel}`;
        const folderRel = path.posix.dirname(displayPath);
        let sizeBytes = 0;
        try {
          sizeBytes = fs.statSync(full).size;
        } catch {
          sizeBytes = 0;
        }
        results.push({
          path: displayPath,
          name: item.name,
          folder: folderRel === '.' ? '/' : folderRel,
          language: inferLanguage(item.name),
          sizeBytes,
          tokensEstimate: Math.max(1, Math.round(sizeBytes / 4)),
        });
      }
    }
  }

  for (const entry of roots) {
    walk(entry.root, entry.root, entry.prefix);
  }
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

export function readProjectFile(projectId: string, relPath: string, signal?: AbortSignal): {
  path: string;
  content: string;
  sizeBytes: number;
  sha256: string;
} {
  assertReadNotAborted(signal);
  const project = requireLocalProject(projectId);
  assertReadNotAborted(signal);
  const resolvedTarget = resolveProjectReadTarget(project, relPath);
  const full = resolvedTarget.fullPath;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(full);
  } catch (error) {
    throw formatProjectReadError(error, relPath);
  }
  if (!stat.isFile()) throw new Error(`Указанный путь не является файлом проекта: ${relPath}`);
  const sysCfg = readCurrentSystemConfig();
  if (!sysCfg.unlimited.maxProjectReadFileBytes && stat.size > sysCfg.maxProjectReadFileBytes) {
    throw new Error(`Файл слишком большой для чтения в контекст (${stat.size} байт)`);
  }
  assertReadNotAborted(signal);
  let fileBytes: Buffer;
  try {
    fileBytes = fs.readFileSync(full);
  } catch (error) {
    throw formatProjectReadError(error, relPath);
  }
  const content = fileBytes.toString('utf-8');
  assertReadNotAborted(signal);
  const normalizedPath = resolvedTarget.displayPath;
  recordAgentEvent({
    category: 'project',
    level: 'info',
    status: 'completed',
    title: 'Файл прочитан',
    summary: `Прочитан файл ${normalizedPath}`,
    source: 'project-agent',
    projectId,
    details: { event: 'FILE_READ', filePath: normalizedPath, sizeBytes: stat.size },
  });
  return {
    path: normalizedPath,
    content,
    sizeBytes: fileBytes.length,
    sha256: crypto.createHash('sha256').update(fileBytes).digest('hex'),
  };
}

export function getProjectFileSha256(projectId: string, relPath: string): string | null {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'write_file');
  assertWritableProjectPath(relPath);
  const full = safeResolveInside(project.folderPath, relPath);
  try {
    const stats = fs.lstatSync(full);
    if (!stats.isFile()) throw new ProjectFileConflictError(relPath);
    return crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function writeProjectFile(
  projectId: string,
  relPath: string,
  newContent: string,
  summary: string,
  expectedSha256: string | null,
  createCheckpoint = false,
): { path: string; existedBefore: boolean; verification: VerificationReport; logEntry: ProjectActionLogEntry; checkpoint?: Checkpoint } {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'write_file');
  assertWritableProjectPath(relPath);
  return withProjectFileLock(projectId, () => {
    const full = safeResolveInside(project.folderPath, relPath);
    const normalizedRel = path.relative(path.resolve(project.folderPath), full).split(path.sep).join('/');

    const getCurrentFile = (): { bytes: Buffer; content: string } | null => {
      try {
        const currentPath = safeResolveInside(project.folderPath, relPath);
        const stats = fs.lstatSync(currentPath);
        if (!stats.isFile()) throw new ProjectFileConflictError(normalizedRel);
        const bytes = fs.readFileSync(currentPath);
        return { bytes, content: bytes.toString('utf-8') };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    };
    const assertExpectedVersion = () => {
      if (expectedSha256 !== null && !/^[a-f0-9]{64}$/i.test(expectedSha256)) {
        throw new Error('Ожидаемый SHA-256 файла имеет неверный формат.');
      }
      const current = getCurrentFile();
      const currentSha256 = current
        ? crypto.createHash('sha256').update(current.bytes).digest('hex')
        : null;
      if (currentSha256 !== (expectedSha256?.toLowerCase() ?? null)) {
        throw new ProjectFileConflictError(normalizedRel);
      }
    };

    assertExpectedVersion();
    const previousFile = getCurrentFile();
    if ((previousFile
      ? crypto.createHash('sha256').update(previousFile.bytes).digest('hex')
      : null) !== (expectedSha256?.toLowerCase() ?? null)) {
      throw new ProjectFileConflictError(normalizedRel);
    }
    const existedBefore = previousFile !== null;
    const previousContent = previousFile?.content ?? null;
    const checkpoint = createCheckpoint ? createCheckpointLocked(projectId, normalizedRel, previousContent) : undefined;

    fs.mkdirSync(path.dirname(full), { recursive: true });
    const verifiedFull = safeResolveInside(project.folderPath, relPath);
    assertExpectedVersion();
    const temporaryPath = `${verifiedFull}.onecore-${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, newContent, { encoding: 'utf-8', flag: 'wx' });
      assertExpectedVersion();
      fs.renameSync(temporaryPath, verifiedFull);
    } finally {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    }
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
      writtenSha256: crypto.createHash('sha256').update(Buffer.from(newContent, 'utf-8')).digest('hex'),
      undone: false,
    }, true);

    return {
      path: normalizedRel,
      existedBefore,
      verification,
      logEntry,
      ...(checkpoint ? { checkpoint } : {}),
    };
  });
}

export function deleteProjectFile(
  projectId: string,
  relPath: string,
  expectedSha256: string,
): { path: string; verification: VerificationReport } {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'write_file');
  assertWritableProjectPath(relPath);
  return withProjectFileLock(projectId, () => {
    const full = safeResolveInside(project.folderPath, relPath);
    const current = fs.readFileSync(full);
    const currentSha256 = crypto.createHash('sha256').update(current).digest('hex');
    if (currentSha256 !== expectedSha256) {
      throw new ProjectFileConflictError(relPath);
    }
    fs.unlinkSync(full);
    const verification = verifyFileRemoved(full);
    if (!verification.verified) {
      throw new Error('Verification Gate: удаление файла не прошло проверку результата.');
    }
    return {
      path: path.relative(path.resolve(project.folderPath), full).split(path.sep).join('/'),
      verification,
    };
  });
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
  return withProjectFileLock(projectId, () => {
    const log = readProjectActionLog(projectId);
    const target = log.find((entry) => entry.kind === 'file_write' && !entry.undone && entry.filePath);

    if (!target || !target.filePath) {
      return {
        ok: false,
        message: 'Нет активных изменений файлов для отката (/undo).',
      };
    }

    if (!target.writtenSha256 || getProjectFileSha256(projectId, target.filePath) !== target.writtenSha256) {
      throw new ProjectFileConflictError(target.filePath);
    }

    const full = safeResolveInside(project.folderPath, target.filePath);
    let action: 'restored' | 'deleted';
    let verification: VerificationReport;

    if (target.existedBefore && target.previousContent !== null && target.previousContent !== undefined) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const verifiedFull = safeResolveInside(project.folderPath, target.filePath);
      const currentBytes = fs.readFileSync(verifiedFull);
      const currentSha256 = crypto.createHash('sha256').update(currentBytes).digest('hex');
      if (currentSha256 !== target.writtenSha256) {
        throw new ProjectFileConflictError(target.filePath);
      }
      const temporaryPath = `${verifiedFull}.onecore-${crypto.randomBytes(8).toString('hex')}.tmp`;
      try {
        fs.writeFileSync(temporaryPath, target.previousContent, { encoding: 'utf-8', flag: 'wx' });
        if (getProjectFileSha256(projectId, target.filePath) !== target.writtenSha256) {
          throw new ProjectFileConflictError(target.filePath);
        }
        fs.renameSync(temporaryPath, verifiedFull);
      } finally {
        if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      }
      verification = verifyFileContent(verifiedFull, target.previousContent);
      action = 'restored';
    } else {
      if (getProjectFileSha256(projectId, target.filePath) !== target.writtenSha256) {
        throw new ProjectFileConflictError(target.filePath);
      }
      fs.unlinkSync(full);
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
    }, true);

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
  });
}

function readProjectFileTextForSearch(
  projectId: string,
  relPath: string,
  signal?: AbortSignal,
): string {
  assertReadNotAborted(signal);
  const project = requireLocalProject(projectId);
  const full = resolveProjectReadTarget(project, relPath).fullPath;
  const stat = fs.statSync(full);
  if (!stat.isFile()) {
    throw new Error(`Указанный путь не является файлом проекта: ${relPath}`);
  }
  const sysCfg = readCurrentSystemConfig();
  if (!sysCfg.unlimited.maxSearchFileBytes && stat.size > sysCfg.maxSearchFileBytes) {
    throw new Error(`Файл слишком большой для поиска (${stat.size} байт)`);
  }
  assertReadNotAborted(signal);
  return fs.readFileSync(full, 'utf-8');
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
  const sysCfg = readCurrentSystemConfig();
  const maxSearchFileBytes = sysCfg.unlimited.maxSearchFileBytes
    ? Number.POSITIVE_INFINITY
    : sysCfg.maxSearchFileBytes;
  const maxSearchMatches = sysCfg.unlimited.maxSearchMatches
    ? Number.POSITIVE_INFINITY
    : sysCfg.maxSearchMatches;
  const files = listProjectFiles(projectId);
  const matches: Array<{ path: string; line: number; text: string }> = [];
  const qLower = q.toLowerCase();

  for (const file of files) {
    if (signal?.aborted) throw new Error('Поиск файлов отменён.');
    if (file.sizeBytes > maxSearchFileBytes) continue;
    try {
      const content = readProjectFileTextForSearch(projectId, file.path, signal);
      if (signal?.aborted) throw new Error('Поиск файлов отменён.');
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (matches.length < maxSearchMatches && lines[i].toLowerCase().includes(qLower)) {
          matches.push({
            path: file.path,
            line: i + 1,
            text: lines[i].trim().slice(0, 180),
          });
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

const APPLICATION_RESTART_COMMAND_PATTERNS = [
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:restart|start|dev|tauri:dev)\b/i,
  /\b(?:pm2|systemctl)\s+restart\b/i,
  /\bservice\s+[\w.-]+\s+restart\b/i,
  /\bdocker(?:-compose|\s+compose)\s+restart\b/i,
  /\b(?:taskkill|Stop-Process|Restart-Service)\b(?=[^\r\n;]*(?:node(?:\.exe)?|onecore|OneCoreAI))/i,
  /\b(?:pkill|killall)\b(?=[^\r\n;]*(?:node|onecore|OneCoreAI))/i,
  /\bGet-Process\b(?=[^\r\n;]*(?:node|onecore|OneCoreAI))[^\r\n;]*\|\s*Stop-Process\b/i,
  /\bkill\b(?=[^\r\n;]*(?:node|onecore|OneCoreAI|pgrep))/i,
  /\b(?:shutdown|reboot)\b/i,
  /\b(?:npx|pnpm\s+dlx)\s+kill-port\b/i,
];

export function isApplicationRestartCommand(command: string): boolean {
  return APPLICATION_RESTART_COMMAND_PATTERNS.some((pattern) => pattern.test(command));
}

export async function execProjectCommand(
  projectId: string,
  commandInput: string,
  timeoutMs: number | null = 30000,
  signal?: AbortSignal,
  options: { allowApplicationRestart?: boolean } = {},
): Promise<ExecCommandResult> {
  const project = requireLocalProject(projectId);
  assertProjectToolAllowed(projectId, 'run_command');
  const raw = commandInput.trim();
  if (!raw) {
    throw new Error('Пустая команда для выполнения');
  }
  if (!options.allowApplicationRestart && isApplicationRestartCommand(raw)) {
    throw new Error(
      'Перезапуск или остановка приложения запрещены из текущей задачи агента: это оборвёт активную генерацию. Заверши работу и сообщи пользователю; если перезапуск действительно нужен, пользователь может выполнить его отдельно через Терминал.',
    );
  }

  const command = await normalizeCommandForPlatform(raw);
  const cwd = path.resolve(project.folderPath);
  const start = Date.now();

  return new Promise((resolve, reject) => {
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

    const timer = timeoutMs === null ? undefined : setTimeout(() => {
      timedOut = true;
      terminateProcessTree();
    }, timeoutMs);

    if (signal?.aborted) onAbort();
    child.once('spawn', () => {
      if (cancelled || timedOut) terminateProcessTree();
    });

    const sysCfg = readCurrentSystemConfig();
    const maxOutputBuffer = sysCfg.unlimited.maxCommandOutputChars
      ? Number.POSITIVE_INFINITY
      : Math.max(128 * 1024, sysCfg.maxCommandOutputChars * 2);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < maxOutputBuffer) stdout += chunk.toString('utf-8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < maxOutputBuffer) stderr += chunk.toString('utf-8');
    });

    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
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
      try {
        appendActionLog({
          projectId,
          kind: 'command',
          summary: `Команда завершилась с ошибкой: ${command}`,
          command,
          exitCode: result.exitCode,
          stdout: result.stdout.slice(0, 1000),
          stderr: result.stderr.slice(0, 1000),
        });
      } catch (error) {
        reject(error);
        return;
      }
      resolve(result);
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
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
      try {
        appendActionLog({
          projectId,
          kind: 'command',
          summary: `Выполнено (${exitCode}): ${command}`,
          command,
          exitCode,
          stdout: result.stdout.slice(0, 1000),
          stderr: result.stderr.slice(0, 1000),
        });
      } catch (error) {
        reject(error);
        return;
      }
      resolve(result);
    });
  });
}

export async function runProjectGit(
  projectId: string,
  action: 'status' | 'diff' | 'log' | 'commit' | 'fetch' | 'push' | 'init',
  commitMessage?: string,
  timeoutMs: number | null = 25000,
  signal?: AbortSignal,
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
    args = ['commit', '-m', msg];
  }

  const execOptions = { timeout: timeoutMs ?? undefined, ...(signal ? { signal } : {}) };
  try {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Git-операция отменена.');
    if (action === 'commit') await execFileAsync('git', ['-C', cwd, 'add', '-A'], execOptions);
    const { stdout, stderr } = await execFileAsync('git', ['-C', cwd, ...args], execOptions);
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
    if (err instanceof ProjectFileLockError) throw err;
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : err;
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
  mode: 'chat' | 'plan' | 'act';
  chatModesConfig?: ChatModesConfig;
  operationId?: string;
  parentOperationId?: string;
  correlationId?: string;
  sessionId?: string;
  messageId?: string;
  signal?: AbortSignal;
  providerRequestTimeoutMs?: number;
  providerRequestTimeoutUnlimited?: boolean;
  toolExecutionTimeoutMs?: number;
  toolExecutionTimeoutUnlimited?: boolean;
  provider?: {
    providerId?: string;
    baseUrl: string;
    apiKey?: string;
    model: string;
    temperature?: number;
    systemPrompt?: string;
  };
  providerFallbacks?: Array<{ providerId: string; baseUrl: string; apiKey: string; model: string; temperature?: number }>;
}): Promise<{
  replyText: string;
  readFiles: string[];
  commandResult?: ExecCommandResult;
  proposedCommand?: string;
  diff?: {
    filePath: string;
    oldContent: string;
    expectedSha256: string | null;
    newContent: string;
    summary: string;
  };
  taskProposal?: Omit<ProjectTaskProposal, 'status'>;
  usage?: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null };
  usedLiveLlm: boolean;
}> {
  const project = requireLocalProject(input.projectId);
  const prompt = input.prompt.trim();
  const chatModesConfig = input.chatModesConfig ?? readCurrentChatModesConfig();
  const modePolicy = chatModesConfig.modes[input.mode];

  if (prompt === '/undo') {
    if (!modePolicy.slashCommands.undo) {
      throw new Error(`Команда /undo отключена настройками режима ${input.mode.toUpperCase()}.`);
    }
    const undone = undoLastProjectAction(project.id);
    return {
      replyText: undone.message,
      readFiles: undone.restoredFile ? [undone.restoredFile] : [],
      usedLiveLlm: false,
    };
  }

  const contextStart = Date.now();
  const workspace = getProjectWorkspaceData(project.id);
  const canReadProjectFiles = modePolicy.tools.readProjectFiles && isProjectToolAllowed(project.id, 'read_file');
  const projectFiles = (modePolicy.tools.listAndSearchFiles || canReadProjectFiles) ? listProjectFiles(project.id) : [];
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
  if (canReadProjectFiles) {
    for (const file of projectFilesForContext.slice(0, 8)) {
      if (modePolicy.tools.secretsAccess !== 'allow' && ENV_SECRET_PATH_RE.test(file.path)) {
        continue;
      }
      try {
        const f = readProjectFile(project.id, file.path);
        snippets.push(`### ${f.path}\n\`\`\`\n${f.content.slice(0, 1600)}\n\`\`\``);
        readFilesList.push(f.path);
      } catch {
        // A file is reported to the chat only after its content was read successfully.
      }
    }
  }
  const contextDurationMs = Math.max(0, Date.now() - contextStart);

  // Handle explicit terminal execution prefix: /run <cmd>
  if (prompt.startsWith('/run ')) {
    if (!modePolicy.slashCommands.run || modePolicy.tools.runTerminalCommands === 'deny') {
      throw new Error(`Команда /run отключена настройками режима ${input.mode.toUpperCase()}.`);
    }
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
    if (!modePolicy.slashCommands.git) {
      throw new Error(`Команда /git отключена настройками режима ${input.mode.toUpperCase()}.`);
    }
    const sub = prompt.slice(4).trim().split(/\s+/)[0] || 'status';
    if (sub === 'fetch' || sub === 'push') {
      if (modePolicy.tools.gitMutate === 'deny') {
        throw new Error(`Мутирующие операции Git отключены настройками режима ${input.mode.toUpperCase()}.`);
      }
      return {
        replyText: `Операция \`git ${sub}\` не запускалась автоматически. Используйте действие Git в панели проекта и подтвердите его отдельно.`,
        readFiles: [],
        usedLiveLlm: false,
      };
    }
    if (!modePolicy.tools.gitRead) {
      throw new Error(`Чтение состояния Git отключено настройками режима ${input.mode.toUpperCase()}.`);
    }
    const valid = ['status', 'diff', 'log'].includes(sub)
      ? (sub as 'status' | 'diff' | 'log')
      : 'status';
    const gitRes = await runProjectGit(project.id, valid, undefined, input.toolExecutionTimeoutUnlimited ? null : input.toolExecutionTimeoutMs ?? 25000, input.signal);
    return {
      replyText: `Результат \`git ${valid}\` (код ${gitRes.exitCode}):\n\`\`\`\n${gitRes.stdout || gitRes.stderr || '(пустой вывод)'}\n\`\`\``,
      readFiles: [],
      usedLiveLlm: false,
    };
  }

  // Handle explicit /search <query>
  if (prompt.startsWith('/search ')) {
    if (!modePolicy.slashCommands.search && !modePolicy.tools.listAndSearchFiles) {
      throw new Error(`Команда /search отключена настройками режима ${input.mode.toUpperCase()}.`);
    }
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
    recordAgentEvent({
      category: 'project',
      level: 'info',
      status: 'completed',
      title: 'Подготовка контекста задачи проекта',
      summary: `Файлов в проекте: ${projectFiles.length}; прочитано: ${readFilesList.length}; режим: ${input.mode}`,
      source: 'project-agent',
      projectId: project.id,
      operationId: input.operationId,
      parentOperationId: input.parentOperationId,
      correlationId: input.correlationId ?? input.operationId,
      sessionId: input.sessionId,
      messageId: input.messageId,
      durationMs: contextDurationMs,
      trace: {
        stageId: 'project-context',
        stageLabel: 'Подготовка контекста проекта',
        actorType: 'runtime',
        actorId: 'project-agent',
        operationKind: 'agent',
        stepKind: 'context-project',
        modelId: input.provider.model,
        outputSummary: `Прочитано файлов: ${readFilesList.length} (${contextDurationMs} мс)`,
      },
    });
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
      modePolicy.tools.writeAndEditFiles !== 'deny'
        ? 'ACT JSON contract: {"reply":"...","writeFile":{"path":"relative/path","content":"...","summary":"..."},"runCommand":"...","createTasks":[{"title":"...","description":"...","status":"todo"}],"updateTasks":[{"id":"existing-task-id","status":"in-progress|done"}]}. Only create/update tasks when the user requested it or it is an explicit part of the task. File edits and commands are proposals requiring approval. Never delete files automatically.'
        : 'PLAN is read-only: inspect, analyze and plan. Do not modify files, tasks, plan, task statuses, run commands or mutate Git state.',
    ]
      .filter(Boolean)
      .join('\n\n');

    let ctrl = new AbortController();
    let requestSignal = input.signal ? AbortSignal.any([ctrl.signal, input.signal]) : ctrl.signal;
    let timer: ReturnType<typeof setTimeout> | undefined = input.providerRequestTimeoutUnlimited
      ? undefined
      : setTimeout(
          () => ctrl.abort(new Error('Тайм-аут ожидания ответа провайдера.')),
          input.providerRequestTimeoutMs ?? 25000,
        );
    const llmStartedAt = Date.now();
    let lastAttemptStartedAt = llmStartedAt;
    let activeProviderForTrace: { providerId: string; model: string; temperature?: number } = {
      providerId: input.provider.providerId ?? '',
      model: input.provider.model,
      temperature: input.provider.temperature,
    };
    let fallbackAttemptsUsed = 0;
    recordAgentEvent({
      category: 'model',
      level: 'info',
      status: 'running',
      title: `Запрос модели проекта (${input.provider.model})`,
      summary: `Режим: ${input.mode.toUpperCase()}`,
      source: 'project-agent',
      projectId: project.id,
      operationId: input.operationId,
      parentOperationId: input.parentOperationId,
      correlationId: input.correlationId ?? input.operationId,
      sessionId: input.sessionId,
      messageId: input.messageId,
      trace: {
        stageId: 'project-llm-request',
        stageLabel: 'Запрос модели проекта',
        actorType: 'model',
        actorId: input.provider.model,
        providerId: input.provider.providerId,
        operationKind: 'model',
        stepKind: 'model-round',
        round: 1,
        modelId: input.provider.model,
        effectiveConfig: {
          executionPath: 'project-agent',
          temperature: typeof input.provider.temperature === 'number' ? input.provider.temperature : null,
          contextLimit: null,
          stream: false,
          requestTimeoutMs: input.providerRequestTimeoutUnlimited ? null : input.providerRequestTimeoutMs ?? 25000,
          fallbackEnabled: (input.providerFallbacks?.length ?? 0) > 0,
          fallbackAttempts: input.providerFallbacks?.length ?? 0,
        },
      },
    });
    try {
      const providerCandidates = [
        {
          providerId: input.provider.providerId ?? '',
          baseUrl: base,
          apiKey: input.provider.apiKey ?? '',
          model: input.provider.model,
          temperature: input.provider.temperature,
        },
        ...(input.providerFallbacks ?? []),
      ];
      let activeProvider = providerCandidates[0];
      let resp: Response | null = null;
      for (let candidateIndex = 0; candidateIndex < providerCandidates.length; candidateIndex += 1) {
        const candidate = providerCandidates[candidateIndex];
        const attemptStartedAt = Date.now();
        lastAttemptStartedAt = attemptStartedAt;
        activeProvider = candidate;
        activeProviderForTrace = candidate;
        fallbackAttemptsUsed = candidateIndex;
        const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
        if (candidate.apiKey.trim()) headers.Authorization = `Bearer ${candidate.apiKey.trim()}`;
        try {
          resp = await fetch(`${candidate.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: candidate.model,
              temperature: candidate.temperature ?? 0.2,
              messages: [
                { role: 'system', content: sys },
                { role: 'user', content: prompt },
              ],
              stream: false,
            }),
            signal: requestSignal,
          });
        } catch (error) {
          const requestTimedOut = requestSignal.aborted && !input.signal?.aborted;
          const networkFailure = requestTimedOut || error instanceof TypeError || /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|socket hang up|network/i.test(error instanceof Error ? error.message : String(error));
          if (networkFailure && candidateIndex < providerCandidates.length - 1 && !input.signal?.aborted) {
            const attemptDurationMs = Math.max(0, Date.now() - attemptStartedAt);
            recordAgentEvent({
              category: 'model',
              level: 'error',
              status: 'failed',
              title: `Запрос модели проекта (${candidate.model})`,
              summary: error instanceof Error ? error.message : 'Сетевой сбой провайдера',
              source: 'project-agent',
              projectId: project.id,
              operationId: input.operationId,
              parentOperationId: input.parentOperationId,
              correlationId: input.correlationId ?? input.operationId,
              sessionId: input.sessionId,
              messageId: input.messageId,
              durationMs: attemptDurationMs,
              trace: {
                stageId: `project-llm-attempt-${candidateIndex + 1}`,
                stageLabel: 'Попытка запроса модели проекта',
                actorType: 'model',
                actorId: candidate.model,
                providerId: candidate.providerId,
                modelId: candidate.model,
                operationKind: 'model',
                stepKind: 'error',
                round: candidateIndex + 1,
                effectiveConfig: {
                  executionPath: 'project-agent',
                  temperature: typeof candidate.temperature === 'number' ? candidate.temperature : null,
                  contextLimit: null,
                  stream: false,
                  requestTimeoutMs: input.providerRequestTimeoutUnlimited ? null : input.providerRequestTimeoutMs ?? 25000,
                  fallbackEnabled: providerCandidates.length > 1,
                  fallbackAttempts: providerCandidates.length - candidateIndex - 1,
                },
                outputSummary: (error instanceof Error ? error.message : 'Сетевой сбой').slice(0, 180),
              },
            });
            if (requestTimedOut) {
              if (timer) clearTimeout(timer);
              ctrl = new AbortController();
              requestSignal = input.signal ? AbortSignal.any([ctrl.signal, input.signal]) : ctrl.signal;
              timer = input.providerRequestTimeoutUnlimited
                ? undefined
                : setTimeout(
                    () => ctrl.abort(new Error('Тайм-аут ожидания ответа провайдера.')),
                    input.providerRequestTimeoutMs ?? 25000,
                  );
            }
            recordAgentEvent({
              category: 'model',
              level: 'warning',
              status: 'info',
              title: `Сетевой сбой. Переключение на ${providerCandidates[candidateIndex + 1].providerId}`,
              summary: `Не удалось подключиться к ${candidate.providerId || 'исходному провайдеру'}; запрос повторяется на резервном маршруте.`,
              source: 'project-agent',
              projectId: project.id,
              operationId: input.operationId,
              parentOperationId: input.parentOperationId,
              correlationId: input.correlationId ?? input.operationId,
              sessionId: input.sessionId,
              messageId: input.messageId,
            });
            continue;
          }
          throw error;
        }
        void captureProviderResponseQuota({
          providerId: candidate.providerId || '',
          model: candidate.model,
          headers: resp.headers,
          status: resp.status,
        });
        if (resp.ok || (resp.status !== 429 && resp.status < 500) || candidateIndex === providerCandidates.length - 1) break;
        const attemptDurationMs = Math.max(0, Date.now() - attemptStartedAt);
        recordAgentEvent({
          category: 'model',
          level: 'warning',
          status: 'failed',
          title: `Запрос модели проекта (${candidate.model})`,
          summary: `HTTP ${resp.status}. Переключение на ${providerCandidates[candidateIndex + 1].providerId}`,
          source: 'project-agent',
          projectId: project.id,
          operationId: input.operationId,
          parentOperationId: input.parentOperationId,
          correlationId: input.correlationId ?? input.operationId,
          sessionId: input.sessionId,
          messageId: input.messageId,
          durationMs: attemptDurationMs,
          trace: {
            stageId: `project-llm-attempt-${candidateIndex + 1}`,
            stageLabel: 'Попытка запроса модели проекта',
            actorType: 'model',
            actorId: candidate.model,
            providerId: candidate.providerId,
            modelId: candidate.model,
            operationKind: 'model',
            stepKind: 'error',
            round: candidateIndex + 1,
            statusCode: resp.status,
            effectiveConfig: {
              executionPath: 'project-agent',
              temperature: typeof candidate.temperature === 'number' ? candidate.temperature : null,
              contextLimit: null,
              stream: false,
              requestTimeoutMs: input.providerRequestTimeoutUnlimited ? null : input.providerRequestTimeoutMs ?? 25000,
              fallbackEnabled: providerCandidates.length > 1,
              fallbackAttempts: providerCandidates.length - candidateIndex - 1,
            },
            outputSummary: `HTTP ${resp.status}`,
          },
        });
      }
      if (!resp) throw new Error('Не удалось получить ответ ни от одного провайдера.');
      if (resp.ok) {
        const json = (await resp.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const llmDurationMs = Math.max(0, Date.now() - lastAttemptStartedAt);
        if (timer) clearTimeout(timer);
        const rawContent = json.choices?.[0]?.message?.content?.trim() || '';
        recordAgentEvent({
          category: 'model',
          level: 'info',
          status: 'completed',
          title: `Запрос модели проекта (${activeProvider.model})`,
          summary: `HTTP ${resp.status} · ответ ${rawContent.length} симв.`,
          source: 'project-agent',
          projectId: project.id,
          operationId: input.operationId,
          parentOperationId: input.parentOperationId,
          correlationId: input.correlationId ?? input.operationId,
          sessionId: input.sessionId,
          messageId: input.messageId,
          durationMs: llmDurationMs,
          trace: {
            stageId: 'project-llm-request',
            stageLabel: 'Запрос модели проекта',
            actorType: 'model',
            actorId: activeProvider.model,
            providerId: activeProvider.providerId,
            operationKind: 'model',
            stepKind: 'model-round',
            round: 1,
            modelId: activeProvider.model,
            effectiveConfig: {
              executionPath: 'project-agent',
              temperature: typeof activeProvider.temperature === 'number' ? activeProvider.temperature : null,
              contextLimit: null,
              stream: false,
              requestTimeoutMs: input.providerRequestTimeoutUnlimited ? null : input.providerRequestTimeoutMs ?? 25000,
              fallbackEnabled: providerCandidates.length > 1,
              fallbackAttempts: fallbackAttemptsUsed,
            },
            promptTokens: typeof json.usage?.prompt_tokens === 'number' ? json.usage.prompt_tokens : null,
            completionTokens: typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : null,
            totalTokens: typeof json.usage?.total_tokens === 'number' ? json.usage.total_tokens : null,
            outputSummary: `HTTP ${resp.status} · ${rawContent.length} симв. (${llmDurationMs} мс)`,
          },
        });
        if (rawContent) {
          // Check if LLM returned structured onecore-action
          const actionMatch = rawContent.match(/```onecore-action\s*([\s\S]*?)```/);
          const jsonCandidate = actionMatch ? actionMatch[1].trim() : rawContent.startsWith('{') ? rawContent : null;

          let diff: {
            filePath: string;
            oldContent: string;
            expectedSha256: string | null;
            newContent: string;
            summary: string;
          } | undefined;
          let proposedCommand: string | undefined;
          let taskProposal: Omit<ProjectTaskProposal, 'status'> | undefined;
          let replyText = rawContent;

          if (
            jsonCandidate &&
            (modePolicy.tools.writeAndEditFiles !== 'deny' ||
              modePolicy.tools.runTerminalCommands !== 'deny' ||
              modePolicy.tools.manageProjectTasks !== 'deny')
          ) {
            try {
              const parsed = JSON.parse(jsonCandidate) as {
                reply?: string;
                writeFile?: { path: string; content: string; summary?: string };
                runCommand?: string;
                createTasks?: Array<{ title: string; description?: string; status?: 'todo' | 'in-progress' | 'done' }>;
                updateTasks?: Array<{ id: string; status: 'todo' | 'in-progress' | 'done' }>;
              };
              if (parsed.reply) replyText = parsed.reply;
              if (
                modePolicy.tools.writeAndEditFiles !== 'deny' &&
                parsed.writeFile?.path &&
                typeof parsed.writeFile.content === 'string' &&
                !(modePolicy.tools.secretsAccess === 'deny' && ENV_SECRET_PATH_RE.test(parsed.writeFile.path))
              ) {
                assertProjectToolAllowed(project.id, 'write_file');
                const full = safeResolveInside(project.folderPath, parsed.writeFile.path);
                const existingBytes = fs.existsSync(full) ? fs.readFileSync(full) : null;
                const oldContent = existingBytes?.toString('utf-8') ?? '';
                diff = {
                  filePath: parsed.writeFile.path,
                  oldContent,
                  expectedSha256: existingBytes
                    ? crypto.createHash('sha256').update(existingBytes).digest('hex')
                    : null,
                  newContent: parsed.writeFile.content,
                  summary: parsed.writeFile.summary || 'Правка от ИИ-агента',
                };
              }
              if (
                modePolicy.tools.runTerminalCommands !== 'deny' &&
                parsed.runCommand?.trim() &&
                isProjectToolAllowed(project.id, 'run_command')
              ) {
                proposedCommand = parsed.runCommand.trim();
              }
              if (Array.isArray(parsed.createTasks) && modePolicy.tools.manageProjectTasks !== 'deny') {
                const createTasks = parsed.createTasks
                  .filter((task) =>
                    typeof task.title === 'string' &&
                    task.title.trim() &&
                    task.title.trim().length <= 160 &&
                    (task.description === undefined ||
                      (typeof task.description === 'string' && task.description.trim().length <= 10000)) &&
                    (task.status === undefined || ['todo', 'in-progress', 'done'].includes(task.status)),
                  )
                  .slice(0, 10)
                  .map((task) => ({
                    title: task.title.trim(),
                    description: typeof task.description === 'string' ? task.description.trim() : '',
                    status: task.status ?? 'todo',
                  }));
                taskProposal = {
                  projectId: project.id,
                  createTasks,
                  updateTasks: [],
                };
              }
              if (Array.isArray(parsed.updateTasks) && modePolicy.tools.manageProjectTasks !== 'deny') {
                const currentTasks = getProjectWorkspaceData(project.id).tasks;
                const updateTasks = parsed.updateTasks
                  .filter((task) =>
                    currentTasks.some((item) => item.id === task.id) &&
                    ['todo', 'in-progress', 'done'].includes(task.status),
                  )
                  .slice(0, 20)
                  .flatMap((task) => {
                    const current = currentTasks.find((item) => item.id === task.id);
                    return current
                      ? [{
                          id: current.id,
                          expectedTitle: current.title,
                          expectedStatus: current.status,
                          status: task.status,
                        }]
                      : [];
                  });
                taskProposal = {
                  projectId: project.id,
                  createTasks: taskProposal?.createTasks ?? [],
                  updateTasks,
                };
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
            ...(taskProposal && (taskProposal.createTasks.length > 0 || taskProposal.updateTasks.length > 0)
              ? { taskProposal }
              : {}),
            usage: { promptTokens: typeof json.usage?.prompt_tokens === 'number' ? json.usage.prompt_tokens : null, completionTokens: typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : null, totalTokens: typeof json.usage?.total_tokens === 'number' ? json.usage.total_tokens : null },
            usedLiveLlm: true,
          };
        }
      } else {
        const llmDurationMs = Math.max(0, Date.now() - lastAttemptStartedAt);
        recordAgentEvent({
          category: 'model',
          level: 'warning',
          status: 'failed',
          title: `Запрос модели проекта (${activeProvider.model})`,
          summary: `HTTP ${resp.status}`,
          source: 'project-agent',
          projectId: project.id,
          operationId: input.operationId,
          parentOperationId: input.parentOperationId,
          correlationId: input.correlationId ?? input.operationId,
          sessionId: input.sessionId,
          messageId: input.messageId,
          durationMs: llmDurationMs,
          trace: {
            stageId: 'project-llm-request',
            stageLabel: 'Запрос модели проекта',
            actorType: 'model',
            actorId: activeProvider.model,
            providerId: activeProvider.providerId,
            operationKind: 'model',
            stepKind: 'model-round',
            round: 1,
            modelId: activeProvider.model,
            effectiveConfig: {
              executionPath: 'project-agent',
              temperature: typeof activeProvider.temperature === 'number' ? activeProvider.temperature : null,
              contextLimit: null,
              stream: false,
              requestTimeoutMs: input.providerRequestTimeoutUnlimited ? null : input.providerRequestTimeoutMs ?? 25000,
              fallbackEnabled: providerCandidates.length > 1,
              fallbackAttempts: fallbackAttemptsUsed,
            },
            statusCode: resp.status,
            outputSummary: `HTTP ${resp.status}`,
          },
        });
      }
      if (timer) clearTimeout(timer);
    } catch (error) {
      if (timer) clearTimeout(timer);
      const llmDurationMs = Math.max(0, Date.now() - lastAttemptStartedAt);
      recordAgentEvent({
        category: 'model',
        level: input.signal?.aborted ? 'warning' : 'error',
        status: input.signal?.aborted ? 'cancelled' : 'failed',
        title: `Запрос модели проекта (${activeProviderForTrace.model})`,
        summary: error instanceof Error ? error.message : 'Ошибка запроса модели проекта',
        source: 'project-agent',
        projectId: project.id,
        operationId: input.operationId,
        parentOperationId: input.parentOperationId,
        correlationId: input.correlationId ?? input.operationId,
        sessionId: input.sessionId,
        messageId: input.messageId,
        durationMs: llmDurationMs,
        trace: {
          stageId: 'project-llm-request',
          stageLabel: 'Запрос модели проекта',
          actorType: 'model',
          actorId: activeProviderForTrace.model,
          providerId: activeProviderForTrace.providerId,
          operationKind: 'model',
          stepKind: 'error',
          round: 1,
          modelId: activeProviderForTrace.model,
          effectiveConfig: {
            executionPath: 'project-agent',
            temperature: typeof activeProviderForTrace.temperature === 'number' ? activeProviderForTrace.temperature : null,
            contextLimit: null,
            stream: false,
            requestTimeoutMs: input.providerRequestTimeoutUnlimited ? null : input.providerRequestTimeoutMs ?? 25000,
            fallbackEnabled: (input.providerFallbacks?.length ?? 0) > 0,
            fallbackAttempts: fallbackAttemptsUsed,
          },
          outputSummary: error instanceof Error ? error.message.slice(0, 180) : 'Ошибка запроса',
        },
      });
      if (requestSignal.aborted) {
        const reason = requestSignal.reason;
        throw reason instanceof Error ? reason : new Error('Запрос к провайдеру был прерван.');
      }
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
