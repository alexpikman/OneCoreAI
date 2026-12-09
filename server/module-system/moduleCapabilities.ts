import fs from 'fs';
import path from 'path';
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type {
  BuiltinCoreServices,
  BuiltinModuleConfigService,
  BuiltinModuleDiagnosticsService,
  BuiltinModuleNetworkResponse,
  BuiltinModuleNetworkService,
  BuiltinModuleStorageService,
  ModulePermission,
} from '../../modules/sdk';
import { recordAgentEvent } from '../agentJournal';
import type { ConfigurationObject } from '../configurationEngine';
import type { ModuleContributionAdapters } from './moduleContributionAdapters';
import type { ModuleRegistry } from './moduleRegistry';

const MAX_MODULE_STORAGE_BYTES = 2 * 1024 * 1024;
const DEFAULT_NETWORK_TIMEOUT_MS = 12000;
const DEFAULT_MAX_NETWORK_BYTES = 1024 * 1024;

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export interface ValidatedModuleNetworkTarget {
  url: URL;
  hostname: string;
  addresses: PinnedAddress[];
}

export type ModuleDnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family?: number }>>;

export interface PinnedNetworkFetchOptions {
  allowHttp?: boolean;
  timeoutMs?: number;
  maxBytes?: number;
  unboundedTimeout?: boolean;
  unboundedBytes?: boolean;
  signal?: AbortSignal;
  accept?: string;
  userAgent?: string;
  lookupFn?: ModuleDnsLookup;
}

function assertSafeModuleId(moduleId: string): string {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(moduleId)) {
    throw new Error(`Некорректный идентификатор модуля "${moduleId}".`);
  }
  return moduleId;
}

function isInsideCanonicalDir(realRoot: string, realCandidate: string): boolean {
  const rel = path.relative(realRoot, realCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertNoSymlinkInChain(rootDir: string, targetPath: string): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  if (fs.existsSync(resolvedRoot)) {
    const rootStat = fs.lstatSync(resolvedRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      throw new Error('Корневая папка данных модуля не должна быть символической ссылкой.');
    }
  }

  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Путь выходит за пределы изолированной папки модуля.');
  }
  if (!relative) return;

  const segments = relative.split(path.sep).filter(Boolean);
  let current = resolvedRoot;
  let deepestExisting = fs.existsSync(resolvedRoot) ? resolvedRoot : '';
  for (const segment of segments) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) continue;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) {
      throw new Error('Символические ссылки внутри хранилища модуля запрещены.');
    }
    deepestExisting = current;
  }

  if (deepestExisting && fs.existsSync(resolvedRoot)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realDeepest = fs.realpathSync(deepestExisting);
    if (!isInsideCanonicalDir(realRoot, realDeepest)) {
      throw new Error('Символические ссылки внутри хранилища модуля запрещены.');
    }
  }
}

export function resolveModuleStoragePath(modulesDir: string, moduleId: string, relativePath: string): {
  moduleDataRoot: string;
  targetPath: string;
  normalizedRelativePath: string;
} {
  const safeId = assertSafeModuleId(moduleId);
  const trimmed = relativePath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('/') || /^[a-zA-Z]:/.test(trimmed)) {
    throw new Error('Укажите безопасный относительный путь внутри хранилища модуля.');
  }
  const segments = trimmed.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    throw new Error('Выход за пределы изолированного каталога модуля запрещён.');
  }

  const resolvedModulesDir = path.resolve(modulesDir);
  const dataBaseDir = path.join(resolvedModulesDir, 'data');
  const moduleDataRoot = path.join(dataBaseDir, safeId);
  const targetPath = path.resolve(moduleDataRoot, ...segments);

  if (targetPath !== moduleDataRoot && !targetPath.startsWith(`${moduleDataRoot}${path.sep}`)) {
    throw new Error('Целевой путь выходит за пределы каталога модуля.');
  }

  assertNoSymlinkInChain(resolvedModulesDir, moduleDataRoot);
  assertNoSymlinkInChain(moduleDataRoot, targetPath);

  return {
    moduleDataRoot,
    targetPath,
    normalizedRelativePath: segments.join('/'),
  };
}

export function isPrivateIpAddress(address: string): boolean {
  const mappedIpv4 = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedIpv4) return isPrivateIpAddress(mappedIpv4[1]);

  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && c === 0))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }

  const normalized = address.toLowerCase();
  return (
    normalized === '::' ||
    normalized === '::1' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb') ||
    normalized.startsWith('ff')
  );
}

export async function validateAndResolveSafeModuleNetworkUrl(
  input: string,
  options: { allowHttp?: boolean; lookupFn?: ModuleDnsLookup } = {},
): Promise<ValidatedModuleNetworkTarget> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Укажите корректный URL для сетевого запроса модуля.');
  }

  const allowedProtocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(url.protocol)) {
    throw new Error(
      options.allowHttp
        ? 'Запрещённый протокол в сетевом запросе модуля.'
        : 'Запрещённый протокол: разрешены только публичные HTTPS-адреса.',
    );
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    url.username ||
    url.password ||
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Запрещённый протокол или локальный узел в сетевом запросе модуля.');
  }

  const resolvedResult = isIP(host)
    ? [{ address: host, family: isIP(host) === 6 ? 6 : 4 }]
    : options.lookupFn
      ? await options.lookupFn(host, { all: true, verbatim: true })
      : await dnsLookup(host, { all: true, verbatim: true });
  const rawAddresses: Array<{ address: string; family?: number }> = Array.isArray(resolvedResult)
    ? resolvedResult
    : [resolvedResult];

  if (rawAddresses.length === 0 || rawAddresses.some(({ address }) => isPrivateIpAddress(address))) {
    throw new Error('Сетевой адрес ведёт в локальную или приватную сеть и заблокирован.');
  }

  const addresses: PinnedAddress[] = rawAddresses.map((entry) => {
    const ipVersion = isIP(entry.address);
    const family: 4 | 6 = entry.family === 6 || ipVersion === 6 ? 6 : 4;
    return { address: entry.address, family };
  });

  return {
    url,
    hostname: host,
    addresses,
  };
}

export async function validateSafeModuleNetworkUrl(
  input: string,
  options: { allowHttp?: boolean; lookupFn?: ModuleDnsLookup } = {},
): Promise<URL> {
  const target = await validateAndResolveSafeModuleNetworkUrl(input, options);
  return target.url;
}

export function createPinnedDnsLookup(addresses: readonly PinnedAddress[]) {
  return (
    _hostname: string,
    optsOrCb:
      | { all?: boolean; family?: number }
      | ((err: NodeJS.ErrnoException | null, address?: string | PinnedAddress[], family?: number) => void),
    maybeCb?: (err: NodeJS.ErrnoException | null, address?: string | PinnedAddress[], family?: number) => void,
  ): void => {
    const opts = typeof optsOrCb === 'function' ? {} : optsOrCb ?? {};
    const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb;
    if (!cb) return;

    const requestedFamily = opts.family === 4 || opts.family === 6 ? opts.family : undefined;
    const candidates = requestedFamily ? addresses.filter((a) => a.family === requestedFamily) : [...addresses];
    if (candidates.length === 0) {
      const err = Object.assign(new Error('Нет разрешённого публичного IP-адреса заданного семейства.'), {
        code: 'ENOTFOUND',
      });
      cb(err);
      return;
    }
    if (opts.all) {
      cb(null, candidates);
      return;
    }
    cb(null, candidates[0].address, candidates[0].family);
  };
}

function readLimitedIncomingMessageText(
  res: http.IncomingMessage,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const lengthHeader = res.headers['content-length'];
    const rawLength = Array.isArray(lengthHeader) ? Number(lengthHeader[0]) : Number(lengthHeader);
    if (Number.isFinite(maxBytes) && Number.isFinite(rawLength) && rawLength > maxBytes) {
      res.destroy();
      reject(new Error('Ответ удалённого сервера превышает допустимый размер.'));
      return;
    }

    const encodingHeader = String(res.headers['content-encoding'] || '')
      .trim()
      .toLowerCase();
    let stream: NodeJS.ReadableStream = res;
    let compressedTotal = 0;

    if (encodingHeader === 'gzip' || encodingHeader === 'x-gzip') {
      const gunzip = zlib.createGunzip();
      res.on('data', (chunk: Buffer) => {
        compressedTotal += chunk.byteLength;
        if (Number.isFinite(maxBytes) && compressedTotal > maxBytes) {
          res.destroy();
          gunzip.destroy(new Error('Ответ удалённого сервера превышает допустимый размер.'));
        }
      });
      res.on('error', (err) => gunzip.destroy(err));
      stream = res.pipe(gunzip);
    } else if (encodingHeader === 'deflate') {
      const inflate = zlib.createInflate();
      res.on('data', (chunk: Buffer) => {
        compressedTotal += chunk.byteLength;
        if (Number.isFinite(maxBytes) && compressedTotal > maxBytes) {
          res.destroy();
          inflate.destroy(new Error('Ответ удалённого сервера превышает допустимый размер.'));
        }
      });
      res.on('error', (err) => inflate.destroy(err));
      stream = res.pipe(inflate);
    } else if (encodingHeader === 'br') {
      const brotli = zlib.createBrotliDecompress();
      res.on('data', (chunk: Buffer) => {
        compressedTotal += chunk.byteLength;
        if (Number.isFinite(maxBytes) && compressedTotal > maxBytes) {
          res.destroy();
          brotli.destroy(new Error('Ответ удалённого сервера превышает допустимый размер.'));
        }
      });
      res.on('error', (err) => brotli.destroy(err));
      stream = res.pipe(brotli);
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      res.destroy();
      reject(err);
    };

    const onAbort = () => {
      const reason = signal.reason instanceof Error ? signal.reason : new Error('Сетевой запрос отменён.');
      finishError(reason);
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    stream.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      total += buf.byteLength;
      if (Number.isFinite(maxBytes) && total > maxBytes) {
        finishError(new Error('Ответ удалённого сервера превышает допустимый размер.'));
        return;
      }
      chunks.push(buf);
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    stream.on('error', (err) => {
      finishError(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

function sendPinnedHttpGet(
  target: ValidatedModuleNetworkTarget,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; response: http.IncomingMessage }> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const pinnedLookup = createPinnedDnsLookup(target.addresses);

    const requestOptions: https.RequestOptions = {
      protocol: target.url.protocol,
      hostname: target.hostname,
      port: target.url.port ? Number(target.url.port) : isHttps ? 443 : 80,
      path: `${target.url.pathname}${target.url.search}` || '/',
      method: 'GET',
      agent: false,
      headers,
      lookup: pinnedLookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps
        ? {
            servername: isIP(target.hostname) ? undefined : target.hostname,
            rejectUnauthorized: true,
          }
        : {}),
    };

    let settled = false;
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };

    const req = transport.request(requestOptions, (res) => {
      if (settled) {
        res.resume();
        return;
      }
      settled = true;
      cleanup();
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        response: res,
      });
    });

    req.on('socket', (socket) => {
      socket.on('connect', () => {
        if (socket.remoteAddress && isPrivateIpAddress(socket.remoteAddress)) {
          req.destroy(new Error('Сетевой адрес ведёт в локальную или приватную сеть и заблокирован.'));
        }
      });
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    });

    const onAbort = () => {
      const reason = signal.reason instanceof Error ? signal.reason : new Error('Сетевой запрос отменён.');
      req.destroy(reason);
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    req.end();
  });
}

export async function fetchPinnedModuleNetworkUrl(
  input: string,
  fetchOptions: PinnedNetworkFetchOptions = {},
): Promise<BuiltinModuleNetworkResponse> {
  const allowHttp = fetchOptions.allowHttp === true;
  const timeoutMs = fetchOptions.unboundedTimeout
    ? null
    : Math.max(1000, Math.min(300000, fetchOptions.timeoutMs ?? DEFAULT_NETWORK_TIMEOUT_MS));
  const maxBytes = fetchOptions.unboundedBytes
    ? Number.POSITIVE_INFINITY
    : Math.max(1024, Math.min(52428800, fetchOptions.maxBytes ?? DEFAULT_MAX_NETWORK_BYTES));
  let target = await validateAndResolveSafeModuleNetworkUrl(input, {
    allowHttp,
    lookupFn: fetchOptions.lookupFn,
  });

  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const timeoutController = new AbortController();
    const combinedSignal = fetchOptions.signal
      ? AbortSignal.any([fetchOptions.signal, timeoutController.signal])
      : timeoutController.signal;
    const timer = timeoutMs === null
      ? undefined
      : setTimeout(() => timeoutController.abort(new Error('Тайм-аут сетевого запроса модуля.')), timeoutMs);
    try {
      const { status, headers, response } = await sendPinnedHttpGet(
        target,
        {
          Accept: fetchOptions.accept ?? 'text/html,application/json,text/plain;q=0.9,*/*;q=0.1',
          'Accept-Encoding': 'gzip, deflate, br',
          'User-Agent': fetchOptions.userAgent ?? 'OneCoreAI-Module/1.0',
        },
        combinedSignal,
      );

      if (status >= 300 && status < 400) {
        const rawLocation = headers.location;
        const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
        response.resume();
        if (!location || redirects === 3) {
          throw new Error('Слишком много перенаправлений в сетевом запросе модуля.');
        }
        target = await validateAndResolveSafeModuleNetworkUrl(new URL(location, target.url).toString(), {
          allowHttp,
          lookupFn: fetchOptions.lookupFn,
        });
        continue;
      }

      const body = await readLimitedIncomingMessageText(response, maxBytes, combinedSignal);
      const rawContentType = headers['content-type'];
      const contentType = Array.isArray(rawContentType) ? rawContentType[0] || '' : rawContentType || '';
      return {
        url: target.url.toString(),
        status,
        contentType,
        body,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error('Не удалось выполнить сетевой запрос модуля.');
}

export interface ModuleCapabilityOptions {
  moduleId: string;
  modulesDir: string;
  registry: ModuleRegistry;
  getContributionAdapters: () => ModuleContributionAdapters | undefined;
  onDiagnostic?: (moduleId: string, level: 'info' | 'warn' | 'error', code: string, message: string) => void;
}

export function createBuiltinCoreServices(options: ModuleCapabilityOptions): BuiltinCoreServices {
  const safeId = assertSafeModuleId(options.moduleId);

  const assertActiveAndGranted = (permission: ModulePermission) => {
    const record = options.registry.getModule(safeId);
    if (!record || (record.status !== 'active' && record.status !== 'registered')) {
      throw new Error(`Модуль "${safeId}" не активен.`);
    }
    if (!(record.grantedPermissions ?? []).includes(permission)) {
      throw new Error(`Модулю "${safeId}" не выдано разрешение ${permission}.`);
    }
  };

  const logCapabilityOperation = (
    level: 'info' | 'warning' | 'error',
    title: string,
    summary: string,
    details?: Record<string, unknown>,
  ) => {
    try {
      recordAgentEvent({
        category: 'system',
        level,
        status: level === 'error' ? 'failed' : 'completed',
        title,
        summary,
        source: `module:${safeId}`,
        details: { moduleId: safeId, ...details },
      });
    } catch {
      // Non-fatal logging fallback
    }
  };

  const storage: BuiltinModuleStorageService = {
    readText: (relativePath) => {
      assertActiveAndGranted('storage.module.read');
      const resolved = resolveModuleStoragePath(options.modulesDir, safeId, relativePath);
      if (!fs.existsSync(resolved.targetPath)) {
        throw new Error(`Файл "${resolved.normalizedRelativePath}" не найден в хранилище модуля.`);
      }
      const stat = fs.lstatSync(resolved.targetPath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Чтение разрешено только для обычных файлов модуля.');
      }
      if (stat.size > MAX_MODULE_STORAGE_BYTES) {
        throw new Error('Файл модуля превышает допустимый размер для чтения.');
      }
      const content = fs.readFileSync(resolved.targetPath, 'utf8');
      logCapabilityOperation('info', `Модуль ${safeId} · чтение файла`, resolved.normalizedRelativePath, {
        capability: 'storage.module.read',
        relativePath: resolved.normalizedRelativePath,
      });
      return content;
    },

    writeText: (relativePath, content) => {
      assertActiveAndGranted('storage.module.write');
      const byteLength = Buffer.byteLength(content, 'utf8');
      if (byteLength > MAX_MODULE_STORAGE_BYTES) {
        throw new Error('Размер записываемых данных превышает допустимый лимит модуля.');
      }
      const resolved = resolveModuleStoragePath(options.modulesDir, safeId, relativePath);
      const parentDir = path.dirname(resolved.targetPath);
      fs.mkdirSync(parentDir, { recursive: true });
      assertNoSymlinkInChain(resolved.moduleDataRoot, resolved.targetPath);
      const tempPath = `${resolved.targetPath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tempPath, resolved.targetPath);
      try {
        fs.chmodSync(resolved.targetPath, 0o600);
      } catch {
        // Windows fallback
      }
      logCapabilityOperation('info', `Модуль ${safeId} · запись файла`, `${resolved.normalizedRelativePath} (${byteLength} Б)`, {
        capability: 'storage.module.write',
        relativePath: resolved.normalizedRelativePath,
        bytes: byteLength,
      });
      return { relativePath: resolved.normalizedRelativePath, bytes: byteLength };
    },

    deleteFile: (relativePath) => {
      assertActiveAndGranted('storage.module.write');
      const resolved = resolveModuleStoragePath(options.modulesDir, safeId, relativePath);
      if (!fs.existsSync(resolved.targetPath)) return false;
      const stat = fs.lstatSync(resolved.targetPath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error('Удаление разрешено только для обычных файлов модуля.');
      }
      fs.unlinkSync(resolved.targetPath);
      logCapabilityOperation('info', `Модуль ${safeId} · удаление файла`, resolved.normalizedRelativePath, {
        capability: 'storage.module.write',
        relativePath: resolved.normalizedRelativePath,
      });
      return true;
    },

    listFiles: (relativeDir = '') => {
      assertActiveAndGranted('storage.module.read');
      const moduleDataRoot = path.join(path.resolve(options.modulesDir), 'data', safeId);
      if (!fs.existsSync(moduleDataRoot)) return [];
      assertNoSymlinkInChain(path.resolve(options.modulesDir), moduleDataRoot);
      const targetDir = relativeDir.trim()
        ? resolveModuleStoragePath(options.modulesDir, safeId, relativeDir).targetPath
        : moduleDataRoot;
      if (!fs.existsSync(targetDir)) return [];
      const dirStat = fs.lstatSync(targetDir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return [];
      const results: string[] = [];
      for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || !entry.isFile()) continue;
        const full = path.join(targetDir, entry.name);
        results.push(path.relative(moduleDataRoot, full).split(path.sep).join('/'));
      }
      return results.sort();
    },
  };

  const network: BuiltinModuleNetworkService = {
    validateUrl: async (input, urlOptions) => {
      assertActiveAndGranted('network.http');
      return validateSafeModuleNetworkUrl(input, urlOptions);
    },

    fetchText: async (input, fetchOptions = {}): Promise<BuiltinModuleNetworkResponse> => {
      assertActiveAndGranted('network.http');
      let targetHost = '';
      try {
        targetHost = new URL(input).hostname;
      } catch {
        targetHost = '';
      }
      try {
        const result = await fetchPinnedModuleNetworkUrl(input, {
          ...fetchOptions,
          userAgent: fetchOptions.userAgent ?? `OneCoreAI-Module/${safeId}`,
        });
        const finalUrl = new URL(result.url);
        logCapabilityOperation('info', `Модуль ${safeId} · HTTP ${result.status}`, finalUrl.origin, {
          capability: 'network.http',
          host: finalUrl.hostname,
          status: result.status,
        });
        return result;
      } catch (error) {
        logCapabilityOperation(
          'warning',
          `Модуль ${safeId} · ошибка сети`,
          error instanceof Error ? error.message : String(error),
          { capability: 'network.http', host: targetHost },
        );
        throw error;
      }
    },
  };

  const config: BuiltinModuleConfigService = {
    read: (namespace) => {
      const adapters = options.getContributionAdapters();
      if (!adapters) throw new Error('Адаптеры конфигурации модулей не инициализированы.');
      const doc = adapters.readConfiguration(safeId, namespace);
      return doc ? { revision: doc.revision, config: doc.config as Record<string, unknown> } : null;
    },
    write: async (namespace, changes, expectedRevision) => {
      const adapters = options.getContributionAdapters();
      if (!adapters) throw new Error('Адаптеры конфигурации модулей не инициализированы.');
      const doc = await adapters.writeConfiguration(
        safeId,
        namespace,
        changes as ConfigurationObject,
        expectedRevision,
      );
      return { revision: doc.revision, config: doc.config as Record<string, unknown> };
    },
  };

  const diagnostics: BuiltinModuleDiagnosticsService = {
    info: (code, message, details) => {
      options.onDiagnostic?.(safeId, 'info', code, message);
      logCapabilityOperation('info', `Модуль ${safeId}: ${code}`, message, details);
    },
    warn: (code, message, details) => {
      options.onDiagnostic?.(safeId, 'warn', code, message);
      logCapabilityOperation('warning', `Модуль ${safeId}: ${code}`, message, details);
    },
    error: (code, message, details) => {
      options.onDiagnostic?.(safeId, 'error', code, message);
      logCapabilityOperation('error', `Модуль ${safeId}: ${code}`, message, details);
    },
  };

  return {
    moduleId: safeId,
    hasPermission: (permission) => {
      const record = options.registry.getModule(safeId);
      return Boolean(record && (record.grantedPermissions ?? []).includes(permission));
    },
    storage,
    network,
    config,
    diagnostics,
  };
}
