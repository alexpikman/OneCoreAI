import fs from 'fs';
import path from 'path';
import { lookup } from 'node:dns/promises';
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

function assertSafeModuleId(moduleId: string): string {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(moduleId)) {
    throw new Error(`Некорректный идентификатор модуля "${moduleId}".`);
  }
  return moduleId;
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
  for (const segment of segments) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) continue;
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) {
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

function isPrivateIpAddress(address: string): boolean {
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

export async function validateSafeModuleNetworkUrl(
  input: string,
  options: { allowHttp?: boolean } = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Укажите корректный URL для сетевого запроса модуля.');
  }

  const allowedProtocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    !allowedProtocols.includes(url.protocol) ||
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

  const addresses = isIP(host)
    ? [{ address: host }]
    : await lookup(host, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateIpAddress(address))) {
    throw new Error('Сетевой адрес ведёт в локальную или приватную сеть и заблокирован.');
  }

  return url;
}

async function readLimitedResponseText(response: Response, maxBytes: number): Promise<string> {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) {
    throw new Error('Ответ удалённого сервера превышает допустимый размер.');
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let body = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('Ответ удалённого сервера превышает допустимый размер.');
    }
    body += decoder.decode(value, { stream: true });
  }
  return body + decoder.decode();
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
      const allowHttp = fetchOptions.allowHttp === true;
      const timeoutMs = Math.max(1000, Math.min(60000, fetchOptions.timeoutMs ?? DEFAULT_NETWORK_TIMEOUT_MS));
      const maxBytes = Math.max(1024, Math.min(5 * 1024 * 1024, fetchOptions.maxBytes ?? DEFAULT_MAX_NETWORK_BYTES));
      let url = await validateSafeModuleNetworkUrl(input, { allowHttp });

      for (let redirects = 0; redirects <= 3; redirects += 1) {
        const timeoutController = new AbortController();
        const combinedSignal = fetchOptions.signal
          ? AbortSignal.any([fetchOptions.signal, timeoutController.signal])
          : timeoutController.signal;
        const timer = setTimeout(() => timeoutController.abort(new Error('Тайм-аут сетевого запроса модуля.')), timeoutMs);
        try {
          const response = await fetch(url, {
            redirect: 'manual',
            signal: combinedSignal,
            headers: {
              Accept: fetchOptions.accept ?? 'text/html,application/json,text/plain;q=0.9,*/*;q=0.1',
              'User-Agent': fetchOptions.userAgent ?? `OneCoreAI-Module/${safeId}`,
            },
          });
          if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('location');
            await response.body?.cancel();
            if (!location || redirects === 3) {
              throw new Error('Слишком много перенаправлений в сетевом запросе модуля.');
            }
            url = await validateSafeModuleNetworkUrl(new URL(location, url).toString(), { allowHttp });
            continue;
          }
          const body = await readLimitedResponseText(response, maxBytes);
          logCapabilityOperation('info', `Модуль ${safeId} · HTTP ${response.status}`, url.origin, {
            capability: 'network.http',
            host: url.hostname,
            status: response.status,
          });
          return {
            url: url.toString(),
            status: response.status,
            contentType: response.headers.get('content-type') || '',
            body,
          };
        } catch (error) {
          logCapabilityOperation(
            'warning',
            `Модуль ${safeId} · ошибка сети`,
            error instanceof Error ? error.message : String(error),
            { capability: 'network.http', host: url.hostname },
          );
          throw error;
        } finally {
          clearTimeout(timer);
        }
      }
      throw new Error('Не удалось выполнить сетевой запрос модуля.');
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
