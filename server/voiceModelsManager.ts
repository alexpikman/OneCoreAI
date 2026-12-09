import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { Readable } from 'stream';
import type { LocalVoiceModel, VoiceEngineAdapterId, VoiceModelKind } from '../src/types/onecore';
import { ensureOneCoreDirs, expandUserPath, getVoiceModelsManifestPath } from './paths';
import { readCurrentSystemConfig } from './settingsManager';

interface VoiceModelsManifest {
  models: LocalVoiceModel[];
}

function getMaxConcurrentVoiceDownloads(): number {
  const cfg = readCurrentSystemConfig();
  return cfg.unlimited.maxConcurrentDownloads ? Number.POSITIVE_INFINITY : cfg.maxConcurrentDownloads;
}

const ALLOWED_VOICE_MODEL_EXTENSIONS = new Set(['.bin', '.onnx', '.gguf', '.safetensors', '.pth', '.pt']);
const activeControllers = new Map<string, AbortController>();

function isPrivateOrLoopbackHostname(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')) return true;

  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (clean === '::1' || clean === '::') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (clean.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHostname(clean.slice(7));
    }
  }
  return false;
}

export function validateVoiceDownloadUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Некорректный URL для загрузки голосовой модели.');
  }
  const allowTestHttp = process.env.ONECORE_TEST_ALLOW_LOCAL_DOWNLOAD === '1';
  if (parsed.username || parsed.password) {
    throw new Error('URL загрузки не должен содержать учётные данные.');
  }
  if (parsed.protocol !== 'https:' && !(allowTestHttp && parsed.protocol === 'http:')) {
    throw new Error('Для загрузки открытых голосовых моделей разрешён только протокол HTTPS.');
  }
  if (!allowTestHttp && isPrivateOrLoopbackHostname(parsed.hostname)) {
    throw new Error('Загрузка с локальных или приватных адресов заблокирована политикой безопасности.');
  }
  return parsed;
}

async function fetchWithValidatedVoiceRedirects(
  rawUrl: string,
  init: RequestInit,
  maxRedirects = 5,
): Promise<Response> {
  let currentUrl = validateVoiceDownloadUrl(rawUrl).toString();
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const resp = await fetch(currentUrl, { ...init, redirect: 'manual' });
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      try {
        await resp.body?.cancel();
      } catch {
        // ignore unread body on redirect
      }
      if (!location) {
        throw new Error(`Сервер вернул перенаправление HTTP ${resp.status} без заголовка Location.`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = validateVoiceDownloadUrl(nextUrl).toString();
      continue;
    }
    return resp;
  }
  throw new Error('Превышено максимальное число перенаправлений при загрузке модели.');
}

function canonicalVoiceModelPath(filePath: string): string {
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  const resolved = path.resolve(trimmed);
  let canonical = resolved;
  try {
    if (fs.existsSync(resolved)) {
      canonical = fs.realpathSync(resolved);
    } else {
      const parent = path.dirname(resolved);
      if (fs.existsSync(parent)) {
        canonical = path.join(fs.realpathSync(parent), path.basename(resolved));
      }
    }
  } catch {
    canonical = resolved;
  }
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical;
}

function statusScore(status: LocalVoiceModel['status']): number {
  switch (status) {
    case 'ready':
      return 6;
    case 'downloading':
      return 5;
    case 'verifying':
      return 4;
    case 'queued':
      return 3;
    case 'paused':
      return 2;
    case 'missing':
    case 'error':
    case 'corrupt':
      return 1;
    default:
      return 0;
  }
}

function deduplicateVoiceModels(models: LocalVoiceModel[]): {
  deduped: LocalVoiceModel[];
  changed: boolean;
} {
  const byPathKey = new Map<string, LocalVoiceModel>();
  const order: string[] = [];
  let changed = false;

  for (const model of models) {
    const key = canonicalVoiceModelPath(model.localPath) || model.id;
    const existing = byPathKey.get(key);
    if (!existing) {
      byPathKey.set(key, model);
      order.push(key);
      continue;
    }

    changed = true;
    const existingBetter =
      statusScore(existing.status) > statusScore(model.status) ||
      (statusScore(existing.status) === statusScore(model.status) &&
        (existing.sourceType !== 'local-import' && model.sourceType === 'local-import'
          ? true
          : existing.updatedAt >= model.updatedAt));

    const winner = existingBetter ? existing : model;
    const loser = existingBetter ? model : existing;
    byPathKey.set(key, {
      ...winner,
      catalogId: winner.catalogId ?? loser.catalogId,
      downloadUrl: winner.downloadUrl ?? loser.downloadUrl,
      companionConfigUrl: winner.companionConfigUrl ?? loser.companionConfigUrl,
      configPath: winner.configPath ?? loser.configPath,
      computedSha256: winner.computedSha256 ?? loser.computedSha256,
      sha256Verified: winner.sha256Verified || loser.sha256Verified,
    });
  }

  return {
    deduped: order.map((k) => byPathKey.get(k)!),
    changed,
  };
}

function readManifest(): VoiceModelsManifest {
  const manifestPath = getVoiceModelsManifestPath();
  if (!fs.existsSync(manifestPath)) {
    return { models: [] };
  }
  try {
    const raw = fs.readFileSync(manifestPath, 'utf-8');
    const parsed = JSON.parse(raw) as VoiceModelsManifest;
    return {
      models: Array.isArray(parsed.models) ? parsed.models : [],
    };
  } catch {
    return { models: [] };
  }
}

function writeManifest(manifest: VoiceModelsManifest): void {
  const manifestPath = getVoiceModelsManifestPath();
  const tmpPath = `${manifestPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2), 'utf-8');
  fs.renameSync(tmpPath, manifestPath);
}

function mutateVoiceModel(
  id: string,
  updater: (model: LocalVoiceModel) => LocalVoiceModel,
): LocalVoiceModel | null {
  const manifest = readManifest();
  const idx = manifest.models.findIndex((m) => m.id === id);
  if (idx === -1) return null;
  const updated = updater({ ...manifest.models[idx], updatedAt: new Date().toISOString() });
  manifest.models[idx] = updated;
  writeManifest(manifest);
  return updated;
}

export async function computeVoiceFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function checkFreeDiskSpaceBytes(dirPath: string): number | null {
  try {
    const stat = fs.statfsSync(dirPath);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

export function listVoiceModels(): { models: LocalVoiceModel[]; voiceModelsDir: string } {
  const { voiceModelsDir } = ensureOneCoreDirs();
  const manifest = readManifest();
  let changed = false;

  const reconciled = manifest.models.map((m) => {
    if ((m.status === 'downloading' || m.status === 'verifying') && !activeControllers.has(m.id)) {
      const targetPart = m.partPath || `${m.localPath}.part`;
      const partBytes = fs.existsSync(targetPart) ? fs.statSync(targetPart).size : m.downloadedBytes;
      const pct = m.totalBytes > 0 ? Math.min(99, Math.round((partBytes / m.totalBytes) * 100)) : m.progressPct;
      changed = true;
      return {
        ...m,
        status: 'paused' as const,
        downloadedBytes: partBytes,
        progressPct: pct,
        speedBps: 0,
        speedMbps: 0,
        etaSeconds: null,
        updatedAt: new Date().toISOString(),
      };
    }

    if (m.status === 'ready' && !fs.existsSync(m.localPath)) {
      changed = true;
      return {
        ...m,
        status: 'missing' as const,
        sha256Verified: false,
        errorMessage: `Файл модели отсутствует на диске: ${m.localPath}`,
        updatedAt: new Date().toISOString(),
      };
    }

    if (m.status === 'ready' && m.engine === 'piper') {
      const candidateConfig = m.configPath && fs.existsSync(m.configPath)
        ? m.configPath
        : fs.existsSync(`${m.localPath}.json`)
          ? `${m.localPath}.json`
          : undefined;
      if (candidateConfig && m.configPath !== candidateConfig) {
        changed = true;
        return {
          ...m,
          configPath: candidateConfig,
          errorMessage: undefined,
          updatedAt: new Date().toISOString(),
        };
      }
      if (!candidateConfig && !m.errorMessage) {
        changed = true;
        return {
          ...m,
          errorMessage: 'Рядом с моделью отсутствует файл конфигурации .onnx.json (необходим для запуска Piper).',
          updatedAt: new Date().toISOString(),
        };
      }
    }

    return m;
  });

  const { deduped, changed: dedupChanged } = deduplicateVoiceModels(reconciled);
  if (dedupChanged) {
    changed = true;
  }

  if (changed) {
    manifest.models = deduped;
    writeManifest(manifest);
  }

  return {
    models: deduped,
    voiceModelsDir,
  };
}

export function getVoiceModel(id: string): LocalVoiceModel | null {
  const { models } = listVoiceModels();
  return models.find((m) => m.id === id) ?? null;
}

function activeDownloadingCount(): number {
  const manifest = readManifest();
  return manifest.models.filter((m) => m.status === 'downloading' && activeControllers.has(m.id)).length;
}

function pumpDownloadQueue(): void {
  if (activeDownloadingCount() >= getMaxConcurrentVoiceDownloads()) return;
  const manifest = readManifest();
  const nextQueued = manifest.models.find((m) => m.status === 'queued');
  if (nextQueued) {
    void executeVoiceHttpDownload(nextQueued.id);
  }
}

async function downloadCompanionConfig(
  companionUrl: string,
  configTargetPath: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const response = await fetchWithValidatedVoiceRedirects(companionUrl, {
    headers: { 'User-Agent': 'ONECOREAI/1.0' },
    signal,
  });
  if (!response.ok) {
    throw new Error(`Не удалось скачать конфиг модели (${response.status}): ${companionUrl}`);
  }
  const text = await response.text();
  if (!text.trim()) {
    throw new Error('Файл конфигурации модели (.onnx.json) пуст.');
  }
  JSON.parse(text);
  fs.mkdirSync(path.dirname(configTargetPath), { recursive: true });
  const tmp = `${configTargetPath}.tmp`;
  fs.writeFileSync(tmp, text, 'utf-8');
  fs.renameSync(tmp, configTargetPath);
  return configTargetPath;
}

async function finalizeVoiceDownload(
  id: string,
  partPath: string,
  finalPath: string,
  expectedSha256: string | null,
  knownTotalBytes?: number,
  companionConfigUrl?: string,
  configPath?: string,
  signal?: AbortSignal,
): Promise<void> {
  const actualBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
  if (actualBytes <= 0) {
    throw new Error('Загруженный файл модели оказался пустым.');
  }

  mutateVoiceModel(id, (m) => ({
    ...m,
    status: 'verifying',
    downloadedBytes: actualBytes,
    totalBytes: knownTotalBytes && knownTotalBytes > 0 ? knownTotalBytes : actualBytes,
    progressPct: 100,
    speedBps: 0,
    speedMbps: 0,
    etaSeconds: 0,
  }));

  const digest = await computeVoiceFileSha256(partPath);
  const hasValidExpected = Boolean(expectedSha256 && /^[a-f0-9]{64}$/i.test(expectedSha256.trim()));

  if (hasValidExpected && digest.toLowerCase() !== expectedSha256!.trim().toLowerCase()) {
    mutateVoiceModel(id, (m) => ({
      ...m,
      status: 'corrupt',
      computedSha256: digest,
      sha256Verified: false,
      errorMessage: `Ошибка целостности SHA256: ожидался ${expectedSha256}, получен ${digest}.`,
    }));
    return;
  }

  let resolvedConfigPath = configPath;
  if (companionConfigUrl && configPath) {
    resolvedConfigPath = await downloadCompanionConfig(
      companionConfigUrl,
      configPath,
      signal ?? AbortSignal.timeout(20_000),
    );
  }

  fs.renameSync(partPath, finalPath);
  mutateVoiceModel(id, (m) => ({
    ...m,
    status: 'ready',
    localPath: finalPath,
    ...(resolvedConfigPath ? { configPath: resolvedConfigPath } : {}),
    computedSha256: digest,
    sha256Verified: true,
    downloadedBytes: actualBytes,
    totalBytes: actualBytes,
    progressPct: 100,
    speedBps: 0,
    speedMbps: 0,
    etaSeconds: 0,
    errorMessage: undefined,
  }));
}

async function executeVoiceHttpDownload(id: string): Promise<void> {
  const record = readManifest().models.find((m) => m.id === id);
  if (!record || !record.downloadUrl) return;

  let safeUrl: URL;
  try {
    safeUrl = validateVoiceDownloadUrl(record.downloadUrl);
  } catch (err) {
    mutateVoiceModel(id, (m) => ({
      ...m,
      status: 'error',
      errorMessage: err instanceof Error ? err.message : 'Недопустимый URL загрузки',
    }));
    pumpDownloadQueue();
    return;
  }

  const partPath = record.partPath || `${record.localPath}.part`;
  fs.mkdirSync(path.dirname(partPath), { recursive: true });
  const existingOffset = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;

  if (record.totalBytes > 0) {
    const freeBytes = checkFreeDiskSpaceBytes(path.dirname(partPath));
    const remainingNeeded = Math.max(0, record.totalBytes - existingOffset);
    if (freeBytes !== null && remainingNeeded > freeBytes) {
      mutateVoiceModel(id, (m) => ({
        ...m,
        status: 'error',
        speedBps: 0,
        speedMbps: 0,
        etaSeconds: null,
        errorMessage: `Недостаточно места на диске: нужно ${(remainingNeeded / 1e6).toFixed(1)} MB, свободно ${(freeBytes / 1e6).toFixed(1)} MB.`,
      }));
      pumpDownloadQueue();
      return;
    }
  }

  const controller = new AbortController();
  activeControllers.set(id, controller);

  mutateVoiceModel(id, (m) => ({
    ...m,
    status: 'downloading',
    downloadedBytes: existingOffset,
    errorMessage: undefined,
  }));

  let writeStream: fs.WriteStream | null = null;
  let abortedByPause = false;

  try {
    const headers: Record<string, string> = { 'User-Agent': 'ONECOREAI/1.0' };
    if (existingOffset > 0) {
      headers.Range = `bytes=${existingOffset}-`;
    }

    const response = await fetchWithValidatedVoiceRedirects(safeUrl.toString(), {
      headers,
      signal: controller.signal,
    });

    if (response.status === 416 && existingOffset > 0) {
      await finalizeVoiceDownload(
        id,
        partPath,
        record.localPath,
        record.expectedSha256,
        record.totalBytes,
        record.companionConfigUrl,
        record.configPath,
        controller.signal,
      );
      return;
    }

    if (!response.ok && response.status !== 206) {
      throw new Error(`HTTP ${response.status} ${response.statusText} (${safeUrl.toString()})`);
    }

    const isPartial = response.status === 206;
    const contentLengthHeader = Number(response.headers.get('content-length') || 0);
    const contentRange = response.headers.get('content-range');
    let totalBytes = record.totalBytes;

    if (contentRange) {
      const m = contentRange.match(/\/(\d+)$/);
      if (m) totalBytes = Number(m[1]);
    } else if (contentLengthHeader > 0) {
      totalBytes = isPartial ? existingOffset + contentLengthHeader : contentLengthHeader;
    }

    const startOffset = isPartial ? existingOffset : 0;
    if (!isPartial && existingOffset > 0 && fs.existsSync(partPath)) {
      fs.truncateSync(partPath, 0);
    }

    if (totalBytes > 0) {
      const freeBytes = checkFreeDiskSpaceBytes(path.dirname(partPath));
      if (freeBytes !== null && totalBytes - startOffset > freeBytes) {
        throw new Error(
          `Недостаточно места на диске: требуется ${((totalBytes - startOffset) / 1e6).toFixed(1)} MB.`,
        );
      }
    }

    writeStream = fs.createWriteStream(partPath, { flags: isPartial ? 'a' : 'w' });
    let downloadedBytes = startOffset;
    let lastTickTs = Date.now();
    let lastTickBytes = downloadedBytes;
    let lastPersistTs = Date.now();

    if (!response.body) {
      throw new Error('Сервер вернул пустой поток данных.');
    }

    const nodeReadable = Readable.fromWeb(response.body as unknown as import('stream/web').ReadableStream);
    for await (const chunk of nodeReadable) {
      if (controller.signal.aborted) {
        abortedByPause = true;
        break;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      await new Promise<void>((resolve, reject) => {
        if (!writeStream) return reject(new Error('Stream closed'));
        const ok = writeStream.write(buf, (err) => {
          if (err) reject(err);
          else resolve();
        });
        if (!ok) {
          writeStream.once('drain', resolve);
        }
      });

      downloadedBytes += buf.length;
      const now = Date.now();
      const dt = (now - lastTickTs) / 1000;
      if (now - lastPersistTs >= 180) {
        const speedBps = dt > 0.05 ? Math.round((downloadedBytes - lastTickBytes) / dt) : 0;
        const speedMbps = Number((speedBps / (1024 * 1024)).toFixed(2));
        const pct = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
        const etaSeconds =
          totalBytes > downloadedBytes && speedBps > 0
            ? Math.ceil((totalBytes - downloadedBytes) / speedBps)
            : null;

        mutateVoiceModel(id, (m) => ({
          ...m,
          status: 'downloading',
          downloadedBytes,
          totalBytes,
          progressPct: pct,
          speedBps,
          speedMbps,
          etaSeconds,
        }));
        lastTickTs = now;
        lastTickBytes = downloadedBytes;
        lastPersistTs = now;
      }
    }

    await new Promise<void>((resolve) => {
      if (!writeStream) return resolve();
      writeStream.end(() => resolve());
    });
    writeStream = null;

    if (controller.signal.aborted || abortedByPause) {
      const currentBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : downloadedBytes;
      const pct = totalBytes > 0 ? Math.min(99, Math.round((currentBytes / totalBytes) * 100)) : 0;
      mutateVoiceModel(id, (m) => ({
        ...m,
        status: 'paused',
        downloadedBytes: currentBytes,
        totalBytes,
        progressPct: pct,
        speedBps: 0,
        speedMbps: 0,
        etaSeconds: null,
      }));
      return;
    }

    await finalizeVoiceDownload(
      id,
      partPath,
      record.localPath,
      record.expectedSha256,
      totalBytes,
      record.companionConfigUrl,
      record.configPath,
      controller.signal,
    );
  } catch (err) {
    if (writeStream) {
      await new Promise<void>((resolve) => writeStream!.end(() => resolve()));
    }
    const isAbort =
      controller.signal.aborted ||
      (err instanceof Error && (err.name === 'AbortError' || err.message.includes('aborted')));
    if (isAbort) {
      const currentBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
      const current = readManifest().models.find((m) => m.id === id);
      if (current && current.status !== 'corrupt') {
        const pct =
          current.totalBytes > 0 ? Math.min(99, Math.round((currentBytes / current.totalBytes) * 100)) : 0;
        mutateVoiceModel(id, (m) => ({
          ...m,
          status: 'paused',
          downloadedBytes: currentBytes,
          progressPct: pct,
          speedBps: 0,
          speedMbps: 0,
          etaSeconds: null,
        }));
      }
    } else {
      mutateVoiceModel(id, (m) => ({
        ...m,
        status: 'error',
        speedBps: 0,
        speedMbps: 0,
        etaSeconds: null,
        errorMessage: err instanceof Error ? err.message : 'Ошибка загрузки голосовой модели',
      }));
    }
  } finally {
    activeControllers.delete(id);
    pumpDownloadQueue();
  }
}

export function startVoiceModelDownload(input: {
  catalogId?: string;
  kind: VoiceModelKind;
  engine: VoiceEngineAdapterId;
  name: string;
  filename: string;
  downloadUrl: string;
  companionConfigUrl?: string;
  languages?: string[];
  license?: string;
  sizeMb?: number;
  expectedSha256?: string | null;
  targetDir?: string;
}): LocalVoiceModel {
  validateVoiceDownloadUrl(input.downloadUrl);
  if (input.companionConfigUrl) {
    validateVoiceDownloadUrl(input.companionConfigUrl);
  }

  const { voiceModelsDir } = ensureOneCoreDirs();
  const requestedDir = input.targetDir?.trim() ? expandUserPath(input.targetDir.trim()) : voiceModelsDir;
  fs.mkdirSync(requestedDir, { recursive: true });
  fs.accessSync(requestedDir, fs.constants.W_OK);
  const baseDir = fs.realpathSync(requestedDir);

  const safeFilename = path.basename(input.filename.trim() || 'voice-model.bin');
  const ext = path.extname(safeFilename).toLowerCase();
  if (!ALLOWED_VOICE_MODEL_EXTENSIONS.has(ext)) {
    throw new Error('Неподдерживаемый формат файла голосовой модели. Допустимы .bin, .onnx, .gguf, .safetensors, .pth, .pt.');
  }

  const finalPath = path.join(baseDir, input.kind, safeFilename);
  const partPath = `${finalPath}.part`;
  const configPath = input.companionConfigUrl ? `${finalPath}.json` : undefined;

  const finalPathKey = canonicalVoiceModelPath(finalPath);
  const manifest = readManifest();
  const existing = manifest.models.find(
    (m) => canonicalVoiceModelPath(m.localPath) === finalPathKey || (input.catalogId && m.catalogId === input.catalogId),
  );
  if (existing) {
    if (existing.status === 'ready' && fs.existsSync(existing.localPath)) {
      const expectedCfgPath = existing.configPath || `${existing.localPath}.json`;
      const hasCfg = fs.existsSync(expectedCfgPath) && fs.statSync(expectedCfgPath).isFile();
      if (!hasCfg && input.companionConfigUrl) {
        const companionUrl = input.companionConfigUrl.trim();
        const repairCtrl = new AbortController();
        activeControllers.set(existing.id, repairCtrl);
        mutateVoiceModel(existing.id, (m) => ({
          ...m,
          status: 'verifying',
          companionConfigUrl: companionUrl,
          errorMessage: undefined,
        }));
        void downloadCompanionConfig(companionUrl, expectedCfgPath, repairCtrl.signal)
          .then((savedCfg) => {
            mutateVoiceModel(existing.id, (m) => ({
              ...m,
              status: 'ready',
              companionConfigUrl: companionUrl,
              configPath: savedCfg ?? expectedCfgPath,
              errorMessage: undefined,
            }));
          })
          .catch((err) => {
            mutateVoiceModel(existing.id, (m) => ({
              ...m,
              status: 'ready',
              errorMessage: err instanceof Error ? err.message : 'Не удалось докачать .onnx.json',
            }));
          })
          .finally(() => {
            activeControllers.delete(existing.id);
          });
      }
      return readManifest().models.find((m) => m.id === existing.id) ?? existing;
    }
    if (existing.status === 'paused' || existing.status === 'error' || existing.status === 'missing') {
      mutateVoiceModel(existing.id, (m) => ({
        ...m,
        downloadUrl: input.downloadUrl.trim(),
        ...(input.companionConfigUrl ? { companionConfigUrl: input.companionConfigUrl.trim() } : {}),
        ...(configPath ? { configPath } : {}),
        errorMessage: undefined,
      }));
      return resumeVoiceModelDownload(existing.id)!;
    }
    return existing;
  }

  const totalBytes = input.sizeMb && input.sizeMb > 0 ? Math.round(input.sizeMb * 1024 * 1024) : 0;
  const id = `vmdl-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const shouldQueue = activeDownloadingCount() >= getMaxConcurrentVoiceDownloads();
  const now = new Date().toISOString();

  const record: LocalVoiceModel = {
    id,
    ...(input.catalogId ? { catalogId: input.catalogId } : {}),
    kind: input.kind,
    engine: input.engine,
    name: input.name.trim() || safeFilename,
    filename: safeFilename,
    sourceType: input.downloadUrl.includes('huggingface.co') ? 'huggingface' : 'direct-url',
    downloadUrl: input.downloadUrl.trim(),
    ...(input.companionConfigUrl ? { companionConfigUrl: input.companionConfigUrl.trim() } : {}),
    localPath: finalPath,
    ...(configPath ? { configPath } : {}),
    partPath,
    languages: input.languages?.length ? input.languages : ['ru'],
    license: input.license || 'open-weights',
    expectedSha256: input.expectedSha256 ?? null,
    computedSha256: null,
    sha256Verified: false,
    status: shouldQueue ? 'queued' : 'downloading',
    progressPct: 0,
    speedBps: 0,
    speedMbps: 0,
    etaSeconds: null,
    downloadedBytes: 0,
    totalBytes,
    createdAt: now,
    updatedAt: now,
  };

  manifest.models.unshift(record);
  writeManifest(manifest);

  if (!shouldQueue) {
    void executeVoiceHttpDownload(id);
  }

  return record;
}

export function pauseVoiceModelDownload(id: string): LocalVoiceModel | null {
  const record = readManifest().models.find((m) => m.id === id);
  if (!record) return null;

  const ctrl = activeControllers.get(id);
  if (ctrl) ctrl.abort();

  const partPath = record.partPath || `${record.localPath}.part`;
  const bytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : record.downloadedBytes;
  const pct = record.totalBytes > 0 ? Math.min(99, Math.round((bytes / record.totalBytes) * 100)) : record.progressPct;

  return mutateVoiceModel(id, (m) => ({
    ...m,
    status: 'paused',
    downloadedBytes: bytes,
    progressPct: pct,
    speedBps: 0,
    speedMbps: 0,
    etaSeconds: null,
  }));
}

export function resumeVoiceModelDownload(id: string): LocalVoiceModel | null {
  const record = readManifest().models.find((m) => m.id === id);
  if (!record) return null;
  if (record.status === 'ready' && fs.existsSync(record.localPath)) return record;
  if (activeControllers.has(id)) return record;
  if (!record.downloadUrl) return record;

  if (activeDownloadingCount() >= getMaxConcurrentVoiceDownloads()) {
    return mutateVoiceModel(id, (m) => ({ ...m, status: 'queued', errorMessage: undefined }));
  }

  void executeVoiceHttpDownload(id);
  return readManifest().models.find((m) => m.id === id) ?? null;
}

export async function verifyVoiceModelIntegrity(id: string): Promise<LocalVoiceModel | null> {
  const record = readManifest().models.find((m) => m.id === id);
  if (!record) return null;

  if (!fs.existsSync(record.localPath) || !fs.statSync(record.localPath).isFile()) {
    return mutateVoiceModel(id, (m) => ({
      ...m,
      status: 'missing',
      sha256Verified: false,
      errorMessage: `Файл не найден по пути: ${m.localPath}`,
    }));
  }

  const stat = fs.statSync(record.localPath);
  if (stat.size <= 0) {
    return mutateVoiceModel(id, (m) => ({
      ...m,
      status: 'corrupt',
      sha256Verified: false,
      errorMessage: 'Файл модели пуст (0 байт).',
    }));
  }

  const digest = await computeVoiceFileSha256(record.localPath);
  const hasValidExpected = Boolean(record.expectedSha256 && /^[a-f0-9]{64}$/i.test(record.expectedSha256.trim()));
  const matches = !hasValidExpected || digest.toLowerCase() === record.expectedSha256!.trim().toLowerCase();

  const expectedConfig = record.engine === 'piper' ? `${record.localPath}.json` : undefined;
  const configExists = Boolean(expectedConfig && fs.existsSync(expectedConfig) && fs.statSync(expectedConfig).isFile());

  return mutateVoiceModel(id, (m) => ({
    ...m,
    status: matches ? 'ready' : 'corrupt',
    ...(configExists ? { configPath: expectedConfig } : {}),
    computedSha256: digest,
    sha256Verified: matches,
    downloadedBytes: stat.size,
    totalBytes: stat.size,
    progressPct: matches ? 100 : m.progressPct,
    errorMessage: matches
      ? (m.engine === 'piper' && !configExists
          ? 'Модель проверена, но рядом отсутствует конфиг .onnx.json (требуется для Piper).'
          : undefined)
      : `SHA256 не совпал: ожидался ${m.expectedSha256}, вычислен ${digest}.`,
  }));
}

export async function importLocalVoiceModelFile(input: {
  filePath: string;
  kind: VoiceModelKind;
  engine: VoiceEngineAdapterId;
  name?: string;
  languages?: string[];
}): Promise<LocalVoiceModel> {
  const rawPath = input.filePath.trim();
  if (!rawPath) {
    throw new Error('Укажите путь к файлу голосовой модели.');
  }
  const resolved = expandUserPath(rawPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Файл голосовой модели не найден: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`Указанный путь не является файлом: ${resolved}`);
  }
  if (stat.size <= 0) {
    throw new Error('Указанный файл модели пуст (0 байт).');
  }

  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_VOICE_MODEL_EXTENSIONS.has(ext)) {
    throw new Error('Допустимые форматы голосовых моделей: .bin, .onnx, .gguf, .safetensors, .pth, .pt.');
  }

  const digest = await computeVoiceFileSha256(resolved);
  const filename = path.basename(resolved);
  const candidateConfigPath = ext === '.onnx' ? `${resolved}.json` : undefined;
  const hasCompanionConfig = Boolean(
    candidateConfigPath && fs.existsSync(candidateConfigPath) && fs.statSync(candidateConfigPath).isFile(),
  );

  const warningNote =
    input.engine === 'piper' && !hasCompanionConfig
      ? 'Рядом не найден файл конфигурации .onnx.json (необходим для запуска Piper).'
      : undefined;

  const resolvedKey = canonicalVoiceModelPath(resolved);
  const manifest = readManifest();
  const existing = manifest.models.find((m) => canonicalVoiceModelPath(m.localPath) === resolvedKey);
  if (existing) {
    return mutateVoiceModel(existing.id, (m) => ({
      ...m,
      kind: input.kind,
      engine: input.engine,
      name: input.name?.trim() || m.name,
      localPath: resolved,
      ...(hasCompanionConfig ? { configPath: candidateConfigPath } : {}),
      computedSha256: digest,
      sha256Verified: true,
      status: 'ready',
      downloadedBytes: stat.size,
      totalBytes: stat.size,
      progressPct: 100,
      errorMessage: warningNote,
    }))!;
  }

  const now = new Date().toISOString();
  const record: LocalVoiceModel = {
    id: `vimp-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
    kind: input.kind,
    engine: input.engine,
    name: input.name?.trim() || filename.replace(/\.(bin|onnx|gguf|safetensors|pth|pt)$/i, ''),
    filename,
    sourceType: 'local-import',
    localPath: resolved,
    ...(hasCompanionConfig ? { configPath: candidateConfigPath } : {}),
    languages: input.languages?.length ? input.languages : ['ru'],
    license: 'local-file',
    expectedSha256: digest,
    computedSha256: digest,
    sha256Verified: true,
    status: 'ready',
    progressPct: 100,
    speedBps: 0,
    speedMbps: 0,
    etaSeconds: 0,
    downloadedBytes: stat.size,
    totalBytes: stat.size,
    ...(warningNote ? { errorMessage: warningNote } : {}),
    createdAt: now,
    updatedAt: now,
  };

  manifest.models.unshift(record);
  writeManifest(manifest);
  return record;
}

export function deleteVoiceModel(id: string): { deleted: boolean; freedBytes: number } {
  const ctrl = activeControllers.get(id);
  if (ctrl) {
    ctrl.abort();
    activeControllers.delete(id);
  }

  const manifest = readManifest();
  const target = manifest.models.find((m) => m.id === id);
  if (!target) {
    return { deleted: false, freedBytes: 0 };
  }

  let freedBytes = 0;
  // Never delete user's imported external files outside voiceModelsDir; only delete downloaded artifacts inside voiceModelsDir.
  const { voiceModelsDir } = ensureOneCoreDirs();
  const resolvedRoot = path.resolve(voiceModelsDir);
  if (target.sourceType !== 'local-import') {
    for (const p of [target.localPath, target.configPath, target.partPath, `${target.localPath}.part`]) {
      if (!p) continue;
      const resolvedFile = path.resolve(p);
      if (resolvedFile !== resolvedRoot && !resolvedFile.startsWith(`${resolvedRoot}${path.sep}`)) {
        continue;
      }
      try {
        if (fs.existsSync(resolvedFile) && fs.statSync(resolvedFile).isFile()) {
          freedBytes += fs.statSync(resolvedFile).size;
          fs.unlinkSync(resolvedFile);
        }
      } catch {
        // ignore individual unlink failure
      }
    }
  }

  manifest.models = manifest.models.filter((m) => m.id !== id);
  writeManifest(manifest);
  pumpDownloadQueue();

  return { deleted: true, freedBytes };
}
