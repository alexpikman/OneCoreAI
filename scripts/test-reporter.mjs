import { Transform } from 'node:stream';

const NAME_WIDTH = 30;
const STATUS_WIDTH = 8;
const DURATION_WIDTH = 9;

function formatTestNumber(num) {
  return String(num).padStart(3, '0');
}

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

  constructor() {
    super({ writableObjectMode: true });
    this.#useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
  }

  #c(code, text) {
    return this.#useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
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
      : status === 'FAIL'
        ? '31'
        : status === 'CANCEL'
          ? '33'
          : '36';
    const coloredStatus = this.#c(statusColor, pad(status, STATUS_WIDTH));

    this.push(
      `│ ${pad(formatTestNumber(num), 3)} │ ${pad(fitText(name, NAME_WIDTH), NAME_WIDTH)} │ ${coloredStatus} │ ${pad(duration, DURATION_WIDTH)} │\n`,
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
    this.push(`\n${summary.join('  │  ')}\n\n`);
  }

  _transform(event, _encoding, callback) {
    try {
      switch (event.type) {
        case 'test:start': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0) {
            this.#counter += 1;
            this.#activeTests.push({
              num: this.#counter,
              name: data.name ?? `Unnamed test ${this.#counter}`,
            });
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
          } else if (data.details?.type === 'suite') {
            this.#takeActiveTest(data.name);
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
