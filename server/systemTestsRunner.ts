import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatSystemTestCode,
  resolveSystemTestDescriptor,
  SYSTEM_TEST_CATEGORIES,
  type SystemTestCatalogEntry,
  type SystemTestCategoryId,
  type SystemTestResultEntry,
  type SystemTestRunSnapshot,
} from '../shared/contracts/systemTestsCatalog';

const EVENT_PREFIX = '__ONECORE_TEST_EVENT__:';
const MAX_CONSOLE_LINES = 250;

const VALID_CATEGORY_IDS = new Set<SystemTestCategoryId>(
  SYSTEM_TEST_CATEGORIES.map((category) => category.id),
);

function createEmptyRunSnapshot(): SystemTestRunSnapshot {
  return {
    runId: null,
    status: 'idle',
    scope: 'all',
    categoryId: null,
    targetNumbers: [],
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    totalExpected: 0,
    completedCount: 0,
    passedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    currentTestNumber: null,
    resultsByNumber: {},
    error: null,
    logs: [],
  };
}

let activeProcess: ChildProcess | null = null;
let cancelRequested = false;
let currentSnapshot: SystemTestRunSnapshot = createEmptyRunSnapshot();

interface CatalogCacheEntry {
  filePath: string;
  mtimeMs: number;
  size: number;
  entries: SystemTestCatalogEntry[];
}

let catalogCache: CatalogCacheEntry | null = null;

export function getSystemTestsCatalog(appRoot: string): SystemTestCatalogEntry[] {
  const testFilePath = path.resolve(appRoot, 'tests', 'integration.test.ts');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(testFilePath);
  } catch {
    catalogCache = null;
    return [];
  }

  if (
    catalogCache &&
    catalogCache.filePath === testFilePath &&
    catalogCache.mtimeMs === stat.mtimeMs &&
    catalogCache.size === stat.size
  ) {
    return catalogCache.entries.map((entry) => ({ ...entry }));
  }

  const source = fs.readFileSync(testFilePath, 'utf-8');
  const lines = source.split(/\r?\n/);
  const entries: SystemTestCatalogEntry[] = [];
  let number = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^test\(\s*(['"`])(.+?)\1\s*,/);
    if (!match) continue;
    number += 1;
    const rawName = match[2];
    const descriptor = resolveSystemTestDescriptor(rawName);
    entries.push({
      number,
      code: formatSystemTestCode(number),
      rawName,
      titleRu: descriptor.titleRu,
      descriptionRu: descriptor.descriptionRu,
      category: descriptor.category,
      lineNumber: index + 1,
    });
  }

  catalogCache = {
    filePath: testFilePath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    entries,
  };

  return entries.map((entry) => ({ ...entry }));
}

export function getSystemTestsSnapshot(): SystemTestRunSnapshot {
  const resultsCopy: Record<number, SystemTestResultEntry> = {};
  for (const [key, value] of Object.entries(currentSnapshot.resultsByNumber)) {
    resultsCopy[Number(key)] = { ...value };
  }
  return {
    ...currentSnapshot,
    targetNumbers: [...currentSnapshot.targetNumbers],
    resultsByNumber: resultsCopy,
    logs: [...currentSnapshot.logs],
  };
}

function appendRunLog(line: string) {
  const cleaned = line.replace(/\x1b\[[0-9;]*m/g, '').trimEnd();
  if (!cleaned) return;
  currentSnapshot.logs.push(cleaned);
  if (currentSnapshot.logs.length > MAX_CONSOLE_LINES) {
    currentSnapshot.logs.splice(0, currentSnapshot.logs.length - MAX_CONSOLE_LINES);
  }
}

export interface StartSystemTestsRunOptions {
  scope?: unknown;
  categoryId?: unknown;
  numbers?: unknown;
}

export type StartSystemTestsRunResult =
  | { ok: true; run: SystemTestRunSnapshot }
  | { ok: false; statusCode: number; error: string };

export function startSystemTestsRun(
  appRoot: string,
  options: StartSystemTestsRunOptions,
): StartSystemTestsRunResult {
  if (activeProcess) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Тестирование уже выполняется. Дождитесь завершения или остановите текущий запуск.',
    };
  }

  const catalog = getSystemTestsCatalog(appRoot);
  if (catalog.length === 0) {
    return {
      ok: false,
      statusCode: 404,
      error: 'Файл интеграционных тестов не найден или не содержит тестов.',
    };
  }

  const scope = options.scope === 'category' || options.scope === 'selected' ? options.scope : 'all';
  if (options.scope !== undefined && options.scope !== 'all' && options.scope !== 'category' && options.scope !== 'selected') {
    return {
      ok: false,
      statusCode: 400,
      error: 'Недопустимый режим запуска тестов. Доступны all, category или selected.',
    };
  }

  let selectedEntries: SystemTestCatalogEntry[] = [];
  let resolvedCategoryId: SystemTestCategoryId | null = null;

  if (scope === 'all') {
    selectedEntries = catalog;
  } else if (scope === 'category') {
    if (typeof options.categoryId !== 'string' || !VALID_CATEGORY_IDS.has(options.categoryId as SystemTestCategoryId)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Укажите корректный идентификатор категории тестов.',
      };
    }
    resolvedCategoryId = options.categoryId as SystemTestCategoryId;
    selectedEntries = catalog.filter((entry) => entry.category === resolvedCategoryId);
    if (selectedEntries.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'В выбранной категории нет тестов для запуска.',
      };
    }
  } else {
    if (!Array.isArray(options.numbers) || options.numbers.length === 0) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Укажите хотя бы один номер теста для запуска.',
      };
    }
    const byNumber = new Map<number, SystemTestCatalogEntry>(catalog.map((entry) => [entry.number, entry]));
    const uniqueNumbers = new Set<number>();
    for (const item of options.numbers) {
      if (typeof item !== 'number' || !Number.isInteger(item) || !byNumber.has(item)) {
        return {
          ok: false,
          statusCode: 400,
          error: `Некорректный или несуществующий номер теста: ${String(item)}`,
        };
      }
      uniqueNumbers.add(item);
    }
    selectedEntries = [...uniqueNumbers]
      .sort((a, b) => a - b)
      .map((num) => byNumber.get(num)!);
  }

  const runnerScriptPath = path.resolve(appRoot, 'scripts', 'run-tests.ts');
  const tsxCliPath = path.resolve(appRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!fs.existsSync(runnerScriptPath) || !fs.existsSync(tsxCliPath)) {
    return {
      ok: false,
      statusCode: 500,
      error: 'Раннер тестов или среда tsx недоступны в текущем окружении.',
    };
  }

  let tempNamesFile: string | null = null;
  const spawnArgs = [tsxCliPath, runnerScriptPath, '--json-events'];
  if (scope !== 'all') {
    tempNamesFile = path.join(os.tmpdir(), `onecore-test-names-${Date.now()}-${process.pid}.json`);
    fs.writeFileSync(
      tempNamesFile,
      JSON.stringify(selectedEntries.map((entry) => entry.rawName)),
      'utf-8',
    );
    spawnArgs.push(`--names-file=${tempNamesFile}`);
  }

  const entryByRawName = new Map<string, SystemTestCatalogEntry>(
    selectedEntries.map((entry) => [entry.rawName, entry]),
  );

  const initialResults: Record<number, SystemTestResultEntry> = {};
  for (const entry of selectedEntries) {
    initialResults[entry.number] = {
      number: entry.number,
      code: entry.code,
      status: 'queued',
      durationMs: null,
      reason: null,
    };
  }

  cancelRequested = false;
  const startTimeMs = Date.now();
  currentSnapshot = {
    runId: `test-run-${startTimeMs.toString(36)}`,
    status: 'running',
    scope,
    categoryId: resolvedCategoryId,
    targetNumbers: selectedEntries.map((entry) => entry.number),
    startedAt: new Date(startTimeMs).toISOString(),
    finishedAt: null,
    durationMs: null,
    totalExpected: selectedEntries.length,
    completedCount: 0,
    passedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    currentTestNumber: null,
    resultsByNumber: initialResults,
    error: null,
    logs: [],
  };

  const cleanupTempNamesFile = () => {
    if (tempNamesFile) {
      try {
        fs.rmSync(tempNamesFile, { force: true });
      } catch {
        // Ignore cleanup failure
      }
      tempNamesFile = null;
    }
  };

  const child = spawn(process.execPath, spawnArgs, {
    cwd: appRoot,
    shell: false,
    env: {
      ...process.env,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  activeProcess = child;

  let stdoutBuffer = '';
  let stderrBuffer = '';

  const processStdoutLine = (line: string) => {
    if (!line.startsWith(EVENT_PREFIX)) {
      appendRunLog(line);
      return;
    }
    try {
      const payload = JSON.parse(line.slice(EVENT_PREFIX.length)) as {
        type?: string;
        name?: string;
        status?: string;
        durationMs?: number | null;
        reason?: string | null;
      };

      if (payload.type === 'summary') {
        if (typeof payload.durationMs === 'number') {
          currentSnapshot.durationMs = payload.durationMs;
        }
        return;
      }

      if (typeof payload.name !== 'string') return;
      const catalogEntry = entryByRawName.get(payload.name);
      if (!catalogEntry) return;

      const existing = currentSnapshot.resultsByNumber[catalogEntry.number] ?? {
        number: catalogEntry.number,
        code: catalogEntry.code,
        status: 'queued',
        durationMs: null,
        reason: null,
      };

      if (payload.type === 'start') {
        currentSnapshot.currentTestNumber = catalogEntry.number;
        currentSnapshot.resultsByNumber[catalogEntry.number] = {
          ...existing,
          status: 'running',
        };
        return;
      }

      if (payload.type === 'pass') {
        const nextStatus = payload.status === 'skipped' ? 'skipped' : 'passed';
        currentSnapshot.resultsByNumber[catalogEntry.number] = {
          ...existing,
          status: nextStatus,
          durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : null,
          reason: null,
        };
        currentSnapshot.completedCount += 1;
        if (nextStatus === 'skipped') currentSnapshot.skippedCount += 1;
        else currentSnapshot.passedCount += 1;
        if (currentSnapshot.currentTestNumber === catalogEntry.number) {
          currentSnapshot.currentTestNumber = null;
        }
        return;
      }

      if (payload.type === 'fail') {
        const nextStatus = payload.status === 'cancelled' ? 'cancelled' : 'failed';
        currentSnapshot.resultsByNumber[catalogEntry.number] = {
          ...existing,
          status: nextStatus,
          durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : null,
          reason: typeof payload.reason === 'string' ? payload.reason : 'Тест завершился с ошибкой',
        };
        currentSnapshot.completedCount += 1;
        if (nextStatus === 'failed') currentSnapshot.failedCount += 1;
        if (currentSnapshot.currentTestNumber === catalogEntry.number) {
          currentSnapshot.currentTestNumber = null;
        }
      }
    } catch {
      appendRunLog(line);
    }
  };

  child.stdout.setEncoding('utf-8');
  child.stdout.on('data', (chunk: string) => {
    stdoutBuffer += chunk;
    let newlineIndex = stdoutBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      processStdoutLine(line);
      newlineIndex = stdoutBuffer.indexOf('\n');
    }
  });

  child.stderr.setEncoding('utf-8');
  child.stderr.on('data', (chunk: string) => {
    stderrBuffer += chunk;
    let newlineIndex = stderrBuffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = stderrBuffer.slice(0, newlineIndex).replace(/\r$/, '');
      stderrBuffer = stderrBuffer.slice(newlineIndex + 1);
      appendRunLog(line);
      newlineIndex = stderrBuffer.indexOf('\n');
    }
  });

  child.on('error', (err) => {
    if (activeProcess === child) activeProcess = null;
    cleanupTempNamesFile();
    currentSnapshot.status = cancelRequested ? 'cancelled' : 'failed';
    currentSnapshot.finishedAt = new Date().toISOString();
    currentSnapshot.durationMs = currentSnapshot.durationMs ?? Date.now() - startTimeMs;
    currentSnapshot.currentTestNumber = null;
    currentSnapshot.error = err.message;
  });

  child.on('close', (code) => {
    if (stdoutBuffer.trim()) processStdoutLine(stdoutBuffer.replace(/\r$/, ''));
    if (stderrBuffer.trim()) appendRunLog(stderrBuffer.replace(/\r$/, ''));
    if (activeProcess === child) activeProcess = null;
    cleanupTempNamesFile();

    currentSnapshot.finishedAt = new Date().toISOString();
    currentSnapshot.durationMs = currentSnapshot.durationMs ?? Date.now() - startTimeMs;
    currentSnapshot.currentTestNumber = null;

    if (cancelRequested) {
      for (const num of currentSnapshot.targetNumbers) {
        const entry = currentSnapshot.resultsByNumber[num];
        if (entry && (entry.status === 'queued' || entry.status === 'running')) {
          entry.status = 'cancelled';
        }
      }
      currentSnapshot.status = 'cancelled';
      return;
    }

    if (currentSnapshot.failedCount > 0 || (code !== null && code !== 0)) {
      currentSnapshot.status = 'failed';
      if (currentSnapshot.failedCount === 0 && code !== null && code !== 0) {
        currentSnapshot.error = `Процесс тестирования завершился с кодом ${code}`;
      }
      return;
    }

    currentSnapshot.status = 'completed';
  });

  return { ok: true, run: getSystemTestsSnapshot() };
}

export function cancelSystemTestsRun(): SystemTestRunSnapshot {
  if (!activeProcess) {
    return getSystemTestsSnapshot();
  }
  cancelRequested = true;
  const proc = activeProcess;
  try {
    proc.kill('SIGTERM');
    setTimeout(() => {
      if (activeProcess === proc && !proc.killed) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // Ignore kill error
        }
      }
    }, 1500).unref();
  } catch {
    // Ignore kill error
  }
  return getSystemTestsSnapshot();
}
