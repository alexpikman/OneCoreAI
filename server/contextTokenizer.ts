function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace('[', '').replace(']', '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

/** Tokenize text with the tokenizer served by the active local llama.cpp runtime. */
export async function tokenizeLlamaCppText(baseUrl: string, content: string): Promise<number | null> {
  if (!content) return 0;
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
    return Array.isArray(payload.tokens) ? payload.tokens.length : null;
  } catch { return null; }
  finally { clearTimeout(timeout); }
}
