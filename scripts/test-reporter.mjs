import { Transform } from 'node:stream';
import { inspect } from 'node:util';

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

function formatTestNumber(num) {
  return String(num).padStart(3, '0');
}

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '0.0 ms';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
}

function formatFailureError(error, indent = '    ') {
  if (!error) return '';
  if (error instanceof Error) {
    const causeText = error.cause ? `\n${formatFailureError(error.cause, `${indent}  `)}` : '';
    const detail = (error.stack || error.message || String(error))
      .split('\n')
      .map((line) => `${indent}${line}`)
      .join('\n');
    return `${detail}${causeText}`;
  }
  if (typeof error === 'object') {
    const record = error;
    const message =
      typeof record.message === 'string'
        ? record.message
        : inspect(error, { depth: 3, colors: false });
    const causeText = record.cause
      ? `\n${indent}Cause: ${formatFailureError(record.cause, `${indent}  `).trimStart()}`
      : '';
    return `${message
      .split('\n')
      .map((line) => `${indent}${line}`)
      .join('\n')}${causeText}`;
  }
  return `${indent}${String(error)}`;
}

export default class OneCoreTestReporter extends Transform {
  #isTty;
  #useColor;
  #counter = 0;
  #activeTests = [];
  #spinnerTimer = null;
  #spinnerIndex = 0;
  #spinnerVisible = false;
  #summaryPrinted = false;
  #lastFileSummary = null;

  constructor() {
    super({ writableObjectMode: true });
    this.#isTty = Boolean(process.stdout.isTTY);
    this.#useColor = this.#isTty && !process.env.NO_COLOR;
  }

  #c(code, text) {
    return this.#useColor ? `\x1b[${code}m${text}\x1b[0m` : text;
  }

  #clearSpinner() {
    if (this.#isTty && this.#spinnerVisible) {
      this.push('\r\x1b[2K');
      this.#spinnerVisible = false;
    }
  }

  #renderSpinner() {
    if (!this.#isTty || this.#activeTests.length === 0) return;
    const current = this.#activeTests[this.#activeTests.length - 1];
    const frame = SPINNER_FRAMES[this.#spinnerIndex % SPINNER_FRAMES.length];
    this.#spinnerIndex += 1;
    const elapsedSec = ((Date.now() - current.startedAt) / 1000).toFixed(1);
    const label = `Test №${formatTestNumber(current.num)} - ${current.name}`;
    const line = `${this.#c('36', frame)} Выполняется ${label} ${this.#c('90', `(${elapsedSec}s)`)}`;
    this.push(`\r\x1b[2K${line}`);
    this.#spinnerVisible = true;
  }

  #ensureSpinnerRunning() {
    if (!this.#isTty) return;
    if (this.#activeTests.length === 0) {
      this.#stopSpinner();
      return;
    }
    this.#renderSpinner();
    if (!this.#spinnerTimer) {
      this.#spinnerTimer = setInterval(() => {
        this.#renderSpinner();
      }, 90);
      this.#spinnerTimer.unref?.();
    }
  }

  #stopSpinner() {
    if (this.#spinnerTimer) {
      clearInterval(this.#spinnerTimer);
      this.#spinnerTimer = null;
    }
    this.#clearSpinner();
  }

  #takeActiveTest(name, nesting) {
    for (let i = this.#activeTests.length - 1; i >= 0; i -= 1) {
      if (this.#activeTests[i].name === name && this.#activeTests[i].nesting === nesting) {
        const [removed] = this.#activeTests.splice(i, 1);
        return removed;
      }
    }
    return null;
  }

  #pushSummary(data) {
    if (!data || this.#summaryPrinted) return;
    this.#summaryPrinted = true;
    this.#stopSpinner();

    const counts = data.counts ?? {};
    const tests = counts.tests ?? 0;
    const suites = counts.suites ?? 0;
    const passed = counts.passed ?? 0;
    const failed = counts.failed ?? 0;
    const cancelled = counts.cancelled ?? 0;
    const skipped = counts.skipped ?? 0;
    const todo = counts.todo ?? 0;
    const durationMs =
      typeof data.duration_ms === 'number' && Number.isFinite(data.duration_ms)
        ? data.duration_ms.toFixed(4)
        : '0.0000';

    const statusLine =
      failed > 0
        ? this.#c('31', `✖   Tests completed with ${failed} failure(s).`)
        : `${this.#c('36', 'ℹ')}   All test complete.`;

    const infoIcon = this.#c('36', 'ℹ');
    const failIcon = failed > 0 ? this.#c('31', '✖') : infoIcon;

    const lines = [
      '',
      '____________________________________',
      statusLine,
      '-------------------',
      `${infoIcon}    Tests - ${tests}`,
      `${infoIcon}    Suites -  ${suites}`,
      `${infoIcon}    Pass - ${this.#c('32', String(passed))}`,
      '-------------------',
      `${failIcon}    Fail -  ${failed > 0 ? this.#c('31', String(failed)) : String(failed)}`,
      `${infoIcon}    Cancelled - ${cancelled}`,
      `${infoIcon}    Skipped - ${skipped}`,
      `${infoIcon}    Todo - ${todo}`,
      '-------------------',
      `duration_ms ${durationMs}`,
      '',
    ];
    this.push(lines.join('\n'));
  }

  _transform(event, _encoding, callback) {
    try {
      switch (event.type) {
        case 'test:start': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (nesting === 0) {
            this.#counter += 1;
            const entry = {
              num: this.#counter,
              name: data.name ?? `Unnamed test ${this.#counter}`,
              nesting,
              startedAt: Date.now(),
            };
            this.#activeTests.push(entry);
            if (this.#isTty) {
              this.#ensureSpinnerRunning();
            } else {
              this.push(`⏳ Выполняется Test №${formatTestNumber(entry.num)} - ${entry.name}...\n`);
            }
          }
          break;
        }

        case 'test:pass': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (data.details?.type === 'suite') {
            this.#takeActiveTest(data.name, nesting);
            break;
          }
          if (nesting === 0) {
            this.#clearSpinner();
            const active = this.#takeActiveTest(data.name, nesting);
            const num = active ? active.num : ++this.#counter;
            const duration = formatDuration(data.details?.duration_ms);
            let badge;
            if (data.skip !== undefined) {
              badge = this.#c('33', '↷ SKIP');
            } else if (data.todo !== undefined) {
              badge = this.#c('34', '✎ TODO');
            } else {
              badge = this.#c('32', '✔ PASS');
            }
            this.push(
              `Test №${formatTestNumber(num)} - ${data.name} — ${badge} ${this.#c('90', `(${duration})`)}\n`,
            );
            this.#ensureSpinnerRunning();
          }
          break;
        }

        case 'test:fail': {
          const data = event.data ?? {};
          const nesting = typeof data.nesting === 'number' ? data.nesting : 0;
          if (data.details?.type === 'suite') {
            this.#takeActiveTest(data.name, nesting);
            break;
          }
          if (nesting === 0) {
            this.#clearSpinner();
            const active = this.#takeActiveTest(data.name, nesting);
            const num = active ? active.num : ++this.#counter;
            const duration = formatDuration(data.details?.duration_ms);
            const isCancelled = data.details?.error?.failureType === 'cancelledByParent' ||
              data.details?.error?.failureType === 'testCancellation';
            const badge = isCancelled
              ? this.#c('33', '⊘ CANCELLED')
              : this.#c('31', '✖ FAIL');
            this.push(
              `Test №${formatTestNumber(num)} - ${data.name} — ${badge} ${this.#c('90', `(${duration})`)}\n`,
            );
            const errBlock = formatFailureError(data.details?.error);
            if (errBlock) {
              this.push(`${this.#c('31', errBlock)}\n`);
            }
            this.#ensureSpinnerRunning();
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
      this.#stopSpinner();
      callback(err);
    }
  }

  _flush(callback) {
    this.#stopSpinner();
    if (!this.#summaryPrinted && this.#lastFileSummary) {
      this.#pushSummary(this.#lastFileSummary);
    }
    callback();
  }
}
