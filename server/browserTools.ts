import {
  fetchPinnedModuleNetworkUrl,
  validateSafeModuleNetworkUrl,
} from './module-system/moduleCapabilities';
import { readCurrentSystemConfig } from './settingsManager';

const SEARCH_URL = 'https://html.duckduckgo.com/html/';

export interface PublicSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface PublicPageResult {
  title: string;
  url: string;
  text: string;
}

export async function validatePublicHttpsUrl(input: string): Promise<URL> {
  return validateSafeModuleNetworkUrl(input, { allowHttp: false });
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16)),
    );
}

function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|iframe|nav|footer|header)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<(br|hr|\/p|\/div|\/li|\/h[1-6]|\/section|\/article)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  );
}

function extractTitle(html: string): string {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  return match ? htmlToText(match[1]).slice(0, 200) : '';
}

async function fetchPublicHtml(input: string): Promise<{ url: string; html: string }> {
  const systemConfig = readCurrentSystemConfig();
  const result = await fetchPinnedModuleNetworkUrl(input, {
    allowHttp: false,
    timeoutMs: systemConfig.browserFetchTimeoutMs,
    maxBytes: systemConfig.browserMaxHtmlBytes,
    unboundedTimeout: systemConfig.unlimited.browserFetchTimeoutMs,
    unboundedBytes: systemConfig.unlimited.browserMaxHtmlBytes,
    accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
    userAgent: 'OneCoreAI/1.0 (public read-only web viewer)',
  });
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Веб-страница ответила HTTP ${result.status}.`);
  }
  if (!/text\/html|application\/xhtml\+xml|text\/plain/i.test(result.contentType)) {
    throw new Error('Эта страница не содержит читаемый HTML или обычный текст.');
  }
  return { url: result.url, html: result.body };
}

function parseSearchResults(html: string, maxResults: number): PublicSearchResult[] {
  const anchors = [...html.matchAll(/<a\b([^>]*class=["'][^"']*result__a[^"']*["'][^>]*)>([\s\S]*?)<\/a\s*>/gi)];
  const results: PublicSearchResult[] = [];

  for (let index = 0; index < anchors.length && results.length < maxResults; index++) {
    const match = anchors[index];
    const attributes = match[1];
    const hrefMatch = attributes.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch) continue;

    let url: URL;
    try {
      url = new URL(decodeHtmlEntities(hrefMatch[1]), SEARCH_URL);
      if (url.hostname.endsWith('duckduckgo.com') && url.pathname === '/l/') {
        const destination = url.searchParams.get('uddg');
        if (!destination) continue;
        url = new URL(destination);
      }
    } catch {
      continue;
    }
    if (url.protocol !== 'https:') continue;

    const nextAnchor = anchors[index + 1]?.index ?? html.length;
    const segment = html.slice(match.index, nextAnchor);
    const snippetMatch = segment.match(
      /<[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i,
    );
    results.push({
      title: htmlToText(match[2]).slice(0, 240),
      url: url.toString(),
      snippet: snippetMatch ? htmlToText(snippetMatch[1]).slice(0, 600) : '',
    });
  }

  return results;
}

export async function searchPublicWeb(query: string): Promise<PublicSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 300) {
    throw new Error('Введите поисковый запрос длиной до 300 символов.');
  }

  const systemConfig = readCurrentSystemConfig();
  const maxResults = systemConfig.unlimited.browserMaxSearchResults
    ? Number.POSITIVE_INFINITY
    : systemConfig.browserMaxSearchResults;
  const url = new URL(SEARCH_URL);
  url.searchParams.set('q', trimmed);
  const { html } = await fetchPublicHtml(url.toString());
  return parseSearchResults(html, maxResults);
}

export async function readPublicWebPage(input: string): Promise<PublicPageResult> {
  const systemConfig = readCurrentSystemConfig();
  const { url, html } = await fetchPublicHtml(input);
  const fullText = htmlToText(html);
  const text = systemConfig.unlimited.browserMaxPageTextChars
    ? fullText
    : fullText.slice(0, systemConfig.browserMaxPageTextChars);
  if (!text) throw new Error('На странице не найден читаемый текст.');
  return { title: extractTitle(html) || url, url, text };
}
