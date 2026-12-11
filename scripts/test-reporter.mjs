import { Transform } from 'node:stream';
import {
  formatSystemTestCode,
  resolveSystemTestDescriptor,
} from '../shared/contracts/systemTestsCatalog.ts';

const NAME_WIDTH = 70;
const STATUS_WIDTH = 8;
const DURATION_WIDTH = 9;

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '0.0 ms';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
}

function fitText(value, width) {
  const chars = Array.from(String(value ?? ''));
  if (chars.length > width) {
    return `${chars.slice(0, width - 1).join('')}…`;
  }
  return chars.join('');
}

function pad(value, width) {
  return String(value).padEnd(width, ' ');
}

function getFailureReason(error) {
  if (!error) return 'Причина не передана тестовым раннером';

  let source = error;
  for (let depth = 0; depth < 3; depth += 1) {
    if (source?.cause && typeof source.cause.message === 'string' && source.cause.message.trim()) {
      source = source.cause;
    } else {
      break;
    }
  }

  let message = typeof source?.message === 'string' ? source.message : '';
  if (!message && typeof error === 'string') message = error;
  message = message
    .replace(/\s+Input:[\s\S]*$/i, '')
    .replace(/\s+Actual:[\s\S]*$/i, '')
    .replace(/\s+Expected:[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const code = typeof error?.code === 'string' && error.code !== 'ERR_TEST_FAILURE'
    ? ` (${error.code})`
    : '';
  if (!message) return code ? `Ошибка теста${code}` : 'Тест завершился без текстового описания';

  const maxLength = 220;
  const concise = message.length > maxLength ? `${message.slice(0, maxLength - 1)}…` : message;
  return `${concise}${code}`;
}

function wrapText(value, width) {
  const words = String(value ?? '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';

  for (let word of words) {
    while (word.length > width) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (!word) continue;
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }

  if (line) lines.push(line);
  return lines.length ? lines : ['Причина не указана'];
}

function border(left, middle, right) {
  return `${left}${'─'.repeat(5)}${middle}${'─'.repeat(NAME_WIDTH + 2)}${middle}${'─'.repeat(STATUS_WIDTH + 2)}${middle}${'─'.repeat(DURATION_WIDTH + 2)}${right}\n`;
}

export default class OneCoreTestReporter extends Transform {
  #useColor;
  #counter = 0;
  #activeTests = [];
  #tablePrinted = false;
  #summaryPrinted = false;
  #lastFileSummary = null;
  #failedTests = [];

  constructor() {
    super({ writableObjectMode: true });
    this.#useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  }

  #c(code, text) {
    return this.#useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  }

  #resolveDisplayName(rawName) {
    return resolveSystemTestDescriptor(rawName).titleRu;
  }

  #printTableHeader() {
    if (this.#tablePrinted) return;
    this.#tablePrinted = true;

    this.push('\n');
    this.push(border('┌', '┬', '┐'));
    this.push(
      `│ ${pad('№', 3)} │ ${pad('Тест', NAME_WIDTH)} │ ${pad('Статус', STATUS_WIDTH)} │ ${pad('Время', DURATION_WIDTH)} │\n`,
    );
    this.push(border('├', '┼', '┤'));
  }

  #printTestRow(num, name, status, duration) {
    this.#printTableHeader();

    const statusColor = status === 'PASS'
      ? '32'
      : status === 'CANCEL'
        ? '33'
        : '36';
    const displayName = this.#resolveDisplayName(name);
    const numberText = pad(formatSystemTestCode(num), 3);
    const nameText = pad(fitText(displayName, NAME_WIDTH), NAME_WIDTH);
    const statusText = pad(status, STATUS_WIDTH);
    const durationText = pad(duration, DURATION_WIDTH);

    if (status === 'FAIL') {
      this.push(this.#c('31', `│ ${numberText} │ ${nameText} │ ${statusText} │ ${durationText} │\n`));
      return;
    }

    this.push(
      `│ ${numberText} │ ${nameText} │ ${this.#c(statusColor, statusText)} │ ${durationText} │\n`,
    );
  }

  #takeActiveTest(name) {
    for (let i = this.#activeTests.length - 1; i >= 0; i -= 1) {
      if (this.#activeTests[i].name === name) {
        const [removed] = this.#activeTests.splice(i, 1);
        return removed;
      }
    }
    return null;
  }

  #pushSummary(data) {
    if (!data || this.#summaryPrinted) return;
    this.#summaryPrinted = true;

    const counts = data.counts ?? {};
    const tests = counts.tests ?? 0;
    const passed = counts.passed ?? 0;
    const failed = counts.failed ?? 0;
    const cancelled = counts.cancelled ?? 0;
    const skipped = counts.skipped ?? 0;
    const todo = counts.todo ?? 0;
    const duration = typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms)
      ? formatDuration(data.duration_ms)
      : '0.0 ms';

    if (this.#tablePrinted) {
      this.push(border('└', '┴', '┘'));
    }

    const summary = [
      `ИТОГО: ${tests}`,
      this.#c('32', `PASS: ${passed}`),
      failed > 0 ? this.#c('31', `FAIL: ${failed}`) : `FAIL: ${failed}`,
      `SKIP: ${skipped}`,
      `CANCEL: ${cancelled}`,
      `TODO: ${todo}`,
      `ВРЕМЯ: ${duration}`,
    ];
    this.push(`\n${summary.join('  │  ')}\n`);

    if (this.#failedTests.length) {
      this.push(`\nПРИЧИНЫ ПАДЕНИЯ (${this.#failedTests.length})\n`);
      this.push(`${'─'.repeat(24)}\n`);

      for (let failureIndex = 0; failureIndex < this.#failedTests.length; failureIndex += 1) {
        const failure = this.#failedTests[failureIndex];
        const name = fitText(failure.name, NAME_WIDTH);
        const reasonLines = wrapText(failure.reason, 96);

        this.push(`${failure.num}  ${name}\n`);
        this.push(`    Причина: ${reasonLines[0]}\n`);
        for (const reasonLine of reasonLines.slice(1)) {
          this.push(`             ${reasonLine}\n`);
        }
        if (failureIndex < this.#failedTests.length - 1) this.push('\n');
      }
    }

    this.push('\n');
  }

  _transform(event, _encoding, callback) {
    try {
      switch (event.type) {
        case 'test:start': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0) {
            this.#counter += 1;
            const name = data.name ?? `Unnamed test ${this.#counter}`;
            this.#activeTests.push({ num: this.#counter, name });
            this.push(`▶ ${formatSystemTestCode(this.#counter)}\n`);
          }
          break;
        }

        case 'test:pass': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0 && data.details?.type !== 'suite') {
            const active = this.#takeActiveTest(data.name);
            const num = active ? active.num : ++this.#counter;
            const status = data.skip !== undefined ? 'SKIP' : data.todo !== undefined ? 'TODO' : 'PASS';
            this.#printTestRow(num, data.name, status, formatDuration(data.details?.duration_ms));
          } else if (data.details?.type === 'suite') {
            this.#takeActiveTest(data.name);
          }
          break;
        }

        case 'test:fail': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0 && data.details?.type !== 'suite') {
            const active = this.#takeActiveTest(data.name);
            const num = active ? active.num : ++this.#counter;
            const failureType = data.details?.error?.failureType;
            const status = failureType === 'cancelledByParent' || failureType === 'testCancellation'
              ? 'CANCEL'
              : 'FAIL';
            this.#printTestRow(num, data.name, status, formatDuration(data.details?.duration_ms));
            if (status === 'FAIL') {
              this.#failedTests.push({
                num: formatSystemTestCode(num),
                name: this.#resolveDisplayName(data.name) ?? `Тест ${num}`,
                reason: getFailureReason(data.details?.error),
              });
            }
          } else if (data.details?.type === 'suite') {
            this.#takeActiveTest(data.name);
          }
          break;
        }

        case 'test:diagnostic': {
          const message = event.data?.message;
          if (typeof message === 'string' && message.trim()) {
            this.push(`\n${message.trim()}\n`);
          }
          break;
        }

        case 'test:summary': {
          const data = event.data;
          if (data && data.file === undefined) {
            this.#pushSummary(data);
          } else if (data) {
            this.#lastFileSummary = data;
          }
          break;
        }

        default:
          break;
      }
      callback();
    } catch (err) {
      callback(err);
    }
  }

  _flush(callback) {
    if (!this.#summaryPrinted && this.#lastFileSummary) {
      this.#pushSummary(this.#lastFileSummary);
    }
    callback();
  }
}
