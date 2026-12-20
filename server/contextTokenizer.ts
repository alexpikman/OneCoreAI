function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace('[', '').replace(']', '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

export async function tokenizeLlamaCppTokens(baseUrl: string, content: string): Promise<number[] | null> {
  if (!content) return [];
  let endpoint: string;
  try {
    const parsed = new URL(baseUrl);
    if (!isLoopbackHostname(parsed.hostname)) return null;
    let basePath = parsed.pathname;
    while (basePath.endsWith('/')) basePath = basePath.slice(0, -1);
    if (basePath.toLowerCase().endsWith('/v1')) basePath = basePath.slice(0, -3);
    endpoint = `${parsed.origin}${basePath}/tokenize`;
  } catch { return null; }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, add_special: false, parse_special: true }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json() as { tokens?: unknown };
    if (!Array.isArray(payload.tokens) || !payload.tokens.every((token) => Number.isInteger(token))) return null;
    return payload.tokens as number[];
  } catch { return null; }
  finally { clearTimeout(timeout); }
}

export async function tokenizeLlamaCppText(baseUrl: string, content: string): Promise<number | null> {
  const tokens = await tokenizeLlamaCppTokens(baseUrl, content);
  return tokens === null ? null : tokens.length;
}

export interface CumulativeTokenBoundary { segmentIndex: number | null; startChar: number; endChar: number; }
export interface CumulativeContextTokenAllocation {
  totalTokens: number | null;
  segmentTokens: number[] | null;
  unattributedTokens: number | null;
}

/** Allocate token IDs from successive final-prompt prefixes. Changed BPE suffixes move to the section that finalizes them. */
export async function allocateCumulativeContextTokens(
  text: string,
  segmentCount: number,
  boundaries: CumulativeTokenBoundary[],
  tokenize: (content: string) => Promise<number[] | null>,
): Promise<CumulativeContextTokenAllocation> {
  const ordered = [...boundaries].filter((b) =>
    Number.isInteger(b.startChar) && Number.isInteger(b.endChar) &&
    b.startChar >= 0 && b.endChar >= b.startChar && b.endChar <= text.length &&
    (b.segmentIndex === null || (Number.isInteger(b.segmentIndex) && b.segmentIndex >= 0 && b.segmentIndex < segmentCount)),
  ).sort((a, b) => a.endChar - b.endChar || a.startChar - b.startChar);
  const steps: Array<{ endChar: number; segmentIndex: number | null }> = [];
  let coveredThrough = 0;
  for (const boundary of ordered) {
    if (boundary.startChar > coveredThrough) steps.push({ endChar: boundary.startChar, segmentIndex: null });
    if (boundary.endChar > coveredThrough) {
      steps.push({ endChar: boundary.endChar, segmentIndex: boundary.segmentIndex });
      coveredThrough = boundary.endChar;
    }
  }
  if (coveredThrough < text.length || steps.length === 0) steps.push({ endChar: text.length, segmentIndex: null });

  const prefixes: Array<number[] | null> = [];
  for (let offset = 0; offset < steps.length; offset += 4) {
    const batch = steps.slice(offset, offset + 4);
    prefixes.push(...await Promise.all(batch.map((step) => tokenize(text.slice(0, step.endChar)))));
  }
  const fullIsLast = steps.length > 0 && steps[steps.length - 1].endChar === text.length;
  const last = prefixes[prefixes.length - 1];
  const totalTokens = fullIsLast
    ? (last === null || last === undefined ? null : last.length)
    : await tokenize(text).then((tokens) => tokens === null ? null : tokens.length);
  if (prefixes.some((tokens) => tokens === null)) return { totalTokens, segmentTokens: null, unattributedTokens: null };

  let previous: number[] = [];
  let owners: Array<number | null> = [];
  for (let i = 0; i < steps.length; i += 1) {
    const next = prefixes[i] as number[];
    let common = 0;
    while (common < previous.length && common < next.length && previous[common] === next[common]) common += 1;
    owners = owners.slice(0, common);
    for (let token = common; token < next.length; token += 1) owners.push(steps[i].segmentIndex);
    previous = next;
  }
  const segmentTokens = Array.from({ length: segmentCount }, () => 0);
  let unattributedTokens = 0;
  for (const owner of owners) {
    if (owner === null) unattributedTokens += 1;
    else segmentTokens[owner] += 1;
  }
  const allocated = segmentTokens.reduce((sum, count) => sum + count, unattributedTokens);
  if (totalTokens === null || allocated !== totalTokens) return { totalTokens, segmentTokens: null, unattributedTokens: null };
  return { totalTokens, segmentTokens, unattributedTokens };
}
