import fs from 'node:fs';
import path from 'node:path';
import { run } from 'node:test';
import Reporter from './test-reporter.mjs';

const EVENT_PREFIX = '__ONECORE_TEST_EVENT__:';

function extractFailureReason(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return typeof error === 'string' && error.trim() ? error.trim() : 'Причина не передана тестовым раннером';
  }
  let source = error as { cause?: unknown; message?: unknown; code?: unknown };
  for (let depth = 0; depth < 3; depth += 1) {
    if (source.cause && typeof source.cause === 'object' && typeof (source.cause as { message?: unknown }).message === 'string') {
      source = source.cause as { cause?: unknown; message?: unknown; code?: unknown };
    } else {
      break;
    }
  }
  const rawMessage = typeof source.message === 'string' ? source.message : '';
  const cleaned = rawMessage
    .replace(/\s+Input:[\s\S]*$/i, '')
    .replace(/\s+Actual:[\s\S]*$/i, '')
    .replace(/\s+Expected:[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const code = typeof (error as { code?: unknown }).code === 'string' && (error as { code?: string }).code !== 'ERR_TEST_FAILURE'
    ? ` (${(error as { code: string }).code})`
    : '';
  if (!cleaned) return code ? `Ошибка теста${code}` : 'Тест завершился без текстового описания';
  return cleaned.length > 260 ? `${cleaned.slice(0, 259)}…${code}` : `${cleaned}${code}`;
}

const args = process.argv.slice(2);
const jsonEventsMode = args.includes('--json-events');
const namesFileArg = args.find((arg) => arg.startsWith('--names-file='));
const patternArg = args.find((arg) => arg.startsWith('--pattern='));

delete process.env.ONECORE_TEST_NAMES_FILE;
delete process.env.ONECORE_TEST_PATTERN;

if (namesFileArg) {
  const namesFilePath = path.resolve(namesFileArg.slice('--names-file='.length));
  const rawList = JSON.parse(fs.readFileSync(namesFilePath, 'utf-8')) as unknown;
  if (!Array.isArray(rawList) || rawList.length === 0) {
    throw new Error('Список имён тестов в --names-file пуст.');
  }
  const validNames = rawList.filter((item): item is string => typeof item === 'string' && item.length > 0);
  if (validNames.length === 0) {
    throw new Error('Не найдено ни одного корректного имени теста в --names-file.');
  }
  process.env.ONECORE_TEST_NAMES_FILE = namesFilePath;
} else if (patternArg) {
  const pattern = patternArg.slice('--pattern='.length);
  if (!pattern) {
    throw new Error('Параметр --pattern не может быть пустым.');
  }
  new RegExp(pattern);
  process.env.ONECORE_TEST_PATTERN = pattern;
}

const testStream = run({
  files: [path.resolve(process.cwd(), 'tests', 'integration.test.ts')],
  isolation: 'none',
});

let hasFailure = false;

testStream.on('test:fail', (data) => {
  if (data.details?.type !== 'suite') {
    hasFailure = true;
  }
});

if (jsonEventsMode) {
  testStream.on('data', (event: { type?: string; data?: Record<string, unknown> }) => {
    const type = event?.type;
    const data = (event?.data ?? {}) as Record<string, unknown>;
    const nesting = typeof data.nesting === 'number' ? data.nesting : 0;

    if (type === 'test:start' && nesting === 0 && typeof data.name === 'string') {
      process.stdout.write(`${EVENT_PREFIX}${JSON.stringify({ type: 'start', name: data.name })}\n`);
      return;
    }

    if (type === 'test:pass' && nesting === 0) {
      const details = (data.details ?? {}) as Record<string, unknown>;
      if (details.type === 'suite' || typeof data.name !== 'string') return;
      const status = data.skip !== undefined ? 'skipped' : data.todo !== undefined ? 'skipped' : 'passed';
      const durationMs = typeof details.duration_ms === 'number' ? details.duration_ms : null;
      process.stdout.write(`${EVENT_PREFIX}${JSON.stringify({ type: 'pass', name: data.name, status, durationMs })}\n`);
      return;
    }

    if (type === 'test:fail' && nesting === 0) {
      const details = (data.details ?? {}) as Record<string, unknown>;
      if (details.type === 'suite' || typeof data.name !== 'string') return;
      const errObj = details.error as { failureType?: unknown } | undefined;
      const failureType = errObj?.failureType;
      const status = failureType === 'cancelledByParent' || failureType === 'testCancellation' ? 'cancelled' : 'failed';
      const durationMs = typeof details.duration_ms === 'number' ? details.duration_ms : null;
      const reason = status === 'failed' ? extractFailureReason(details.error) : 'Выполнение отменено';
      process.stdout.write(`${EVENT_PREFIX}${JSON.stringify({ type: 'fail', name: data.name, status, durationMs, reason })}\n`);
      return;
    }

    if (type === 'test:summary' && data.file === undefined) {
      const counts = (data.counts ?? {}) as Record<string, unknown>;
      process.stdout.write(`${EVENT_PREFIX}${JSON.stringify({
        type: 'summary',
        counts: {
          tests: typeof counts.tests === 'number' ? counts.tests : 0,
          passed: typeof counts.passed === 'number' ? counts.passed : 0,
          failed: typeof counts.failed === 'number' ? counts.failed : 0,
          skipped: typeof counts.skipped === 'number' ? counts.skipped : 0,
          cancelled: typeof counts.cancelled === 'number' ? counts.cancelled : 0,
        },
        durationMs: typeof data.duration_ms === 'number' ? data.duration_ms : null,
      })}\n`);
    }
  });

  testStream.once('end', () => {
    process.exitCode = hasFailure ? 1 : 0;
    setImmediate(() => process.exit(hasFailure ? 1 : 0));
  });
} else {
  const reporter = new Reporter();
  testStream.compose(reporter).pipe(process.stdout);
  reporter.once('finish', () => {
    process.exitCode = hasFailure ? 1 : 0;
    setImmediate(() => process.exit(hasFailure ? 1 : 0));
  });
}
