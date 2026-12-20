export interface RepetitionLoopDetection {
  loopDetected: boolean;
  trimmedText: string;
  reason?: 'multi-line-cycle' | 'single-line-repeat' | 'inline-repeat';
  repeats?: number;
  periodLines?: number;
}

interface LineSpan {
  trimmed: string;
  start: number;
  end: number;
}

const SEPARATOR_ONLY_RE = /^[\s\-_=*~`|+:.,;()[\]{}]+$/;

function isSeparatorOnly(value: string): boolean {
  return SEPARATOR_ONLY_RE.test(value);
}

/**
 * Detects degenerate consecutive repetition loops produced by local LLMs
 * (single-line repeats, multi-line block cycles, or inline suffix repeats)
 * and returns text trimmed cleanly to the end of the first occurrence.
 */
export function detectTrailingRepetitionLoop(text: string): RepetitionLoopDetection {
  if (!text || text.length < 60) {
    return { loopDetected: false, trimmedText: text };
  }

  const windowSize = 12_000;
  const sliceStart = Math.max(0, text.length - windowSize);
  const tailText = sliceStart > 0 ? text.slice(sliceStart) : text;

  const lines: LineSpan[] = [];
  const lineRe = /[^\r\n]+/g;
  let match: RegExpExecArray | null;
  while ((match = lineRe.exec(tailText)) !== null) {
    const trimmed = match[0].trim();
    if (!trimmed) continue;
    lines.push({
      trimmed,
      start: sliceStart + match.index,
      end: sliceStart + match.index + match[0].length,
    });
  }

  const lineCount = lines.length;

  // 1. Multi-line block cycle (e.g. 2-12 non-empty lines repeated >= 3 times consecutively).
  const maxPeriod = Math.min(12, Math.floor(lineCount / 3));
  for (let period = 2; period <= maxPeriod; period += 1) {
    let blockChars = 0;
    let nonSeparatorLines = 0;
    for (let j = 0; j < period; j += 1) {
      const line = lines[lineCount - period + j].trimmed;
      blockChars += line.length;
      if (!isSeparatorOnly(line)) nonSeparatorLines += 1;
    }
    if (blockChars < 35 || nonSeparatorLines === 0) continue;

    let repeats = 1;
    while (lineCount - (repeats + 1) * period >= 0) {
      let equal = true;
      const baseOffset = lineCount - (repeats + 1) * period;
      for (let j = 0; j < period; j += 1) {
        if (lines[baseOffset + j].trimmed !== lines[lineCount - period + j].trimmed) {
          equal = false;
          break;
        }
      }
      if (!equal) break;
      repeats += 1;
    }

    if (repeats >= 3) {
      const firstBlockEndLine = lines[lineCount - repeats * period + period - 1];
      return {
        loopDetected: true,
        trimmedText: text.slice(0, firstBlockEndLine.end),
        reason: 'multi-line-cycle',
        repeats,
        periodLines: period,
      };
    }
  }

  // 2. Single-line repeat (same non-trivial line repeated >= 4 times consecutively).
  if (lineCount >= 4) {
    const lastLine = lines[lineCount - 1].trimmed;
    if (lastLine.length >= 20 && !isSeparatorOnly(lastLine)) {
      let repeats = 1;
      while (lineCount - 1 - repeats >= 0 && lines[lineCount - 1 - repeats].trimmed === lastLine) {
        repeats += 1;
      }
      if (repeats >= 4) {
        const firstLine = lines[lineCount - repeats];
        return {
          loopDetected: true,
          trimmedText: text.slice(0, firstLine.end),
          reason: 'single-line-repeat',
          repeats,
          periodLines: 1,
        };
      }
    }
  }

  // 3. Inline/no-newline suffix repeat (substring of 25-400 chars repeated >= 4 times).
  const trimmedRight = text.trimEnd();
  const inlineSliceStart = Math.max(0, trimmedRight.length - 2_000);
  const inlineTail = inlineSliceStart > 0 ? trimmedRight.slice(inlineSliceStart) : trimmedRight;
  const maxUnitLen = Math.min(400, Math.floor(inlineTail.length / 4));
  for (let unitLen = 25; unitLen <= maxUnitLen; unitLen += 1) {
    const unit = inlineTail.slice(inlineTail.length - unitLen);
    if (unit.trim().length < 20 || isSeparatorOnly(unit)) continue;

    let repeats = 1;
    while (inlineTail.length - (repeats + 1) * unitLen >= 0) {
      const start = inlineTail.length - (repeats + 1) * unitLen;
      if (inlineTail.slice(start, start + unitLen) !== unit) break;
      repeats += 1;
    }
    if (repeats >= 4) {
      const cutOffset = trimmedRight.length - (repeats - 1) * unitLen;
      return {
        loopDetected: true,
        trimmedText: text.slice(0, cutOffset),
        reason: 'inline-repeat',
        repeats,
      };
    }
  }

  return { loopDetected: false, trimmedText: text };
}
