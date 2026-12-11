import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import type {
  LocalVoiceModel,
  VoiceEngineAdapterId,
  VoiceRuntimeProbe,
  VoiceSettingsConfig,
} from '../src/types/onecore';
import { normalizeVoiceConfig } from '../src/data/voiceModelsCatalog';
import { ensureOneCoreDirs } from './paths';
import { getVoiceRuntimeSecrets, readCurrentSystemConfig, readVoiceSettingsSnapshot } from './settingsManager';
import { getVoiceModel, listVoiceModels } from './voiceModelsManager';
import { findVoiceBinary } from './voiceInstaller';

const execFileAsync = promisify(execFile);

const MAX_AUDIO_INPUT_BYTES = 20 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 1_500;
const probeInFlight = new Map<string, Promise<VoiceRuntimeProbe>>();
const inferenceQueues: Record<'stt' | 'tts', Promise<void>> = {
  stt: Promise.resolve(),
  tts: Promise.resolve(),
};

function resolveVoiceCpuThreadCount(): number {
  const cpuCount = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(4, Math.floor((cpuCount || 2) / 2) || 1));
}

function withVoiceInferenceSlot<T>(kind: 'stt' | 'tts', task: () => Promise<T>): Promise<T> {
  const prev = inferenceQueues[kind];
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  inferenceQueues[kind] = prev.then(() => next, () => next);
  return prev.then(task, task).finally(() => {
    release();
  });
}

function resolveVoiceRuntimeLimits(): { maxTtsTextChars: number; inferenceTimeoutMs: number | undefined } {
  const cfg = readCurrentSystemConfig();
  return {
    maxTtsTextChars: cfg.unlimited.voiceMaxTtsTextChars ? Number.POSITIVE_INFINITY : cfg.voiceMaxTtsTextChars,
    inferenceTimeoutMs: cfg.unlimited.voiceInferenceTimeoutMs ? undefined : cfg.voiceInferenceTimeoutMs,
  };
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return clean === '127.0.0.1' || clean === 'localhost' || clean === '::1';
}

function isLinkLocalOrUnspecifiedIp(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean === '0.0.0.0' || clean === '::') return true;
  if (net.isIP(clean) === 4) {
    const [a, b] = clean.split('.').map(Number);
    if (a === 169 && b === 254) return true;
  }
  if (net.isIP(clean) === 6 && clean.startsWith('fe80:')) return true;
  return false;
}

export function validateVoiceServiceEndpoint(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Некорректный URL голосового сервиса.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URL голосового сервиса не должен содержать логин или пароль.');
  }
  if (isLinkLocalOrUnspecifiedIp(parsed.hostname)) {
    throw new Error('Адрес голосового сервиса заблокирован политикой безопасности.');
  }
  const loopback = isLoopbackHost(parsed.hostname);
  if (parsed.protocol === 'https:') {
    return parsed;
  }
  if (parsed.protocol === 'http:' && loopback) {
    return parsed;
  }
  throw new Error('Внешний голосовой сервис должен использовать HTTPS (HTTP разрешён только для localhost / 127.0.0.1).');
}

export async function resolveVoiceBinary(
  binaryInput: string,
  kind?: 'stt' | 'tts',
): Promise<{ found: boolean; resolvedPath: string | null }> {
  const configured = binaryInput.trim();
  if (!configured) return { found: false, resolvedPath: null };

  if (kind) {
    return findVoiceBinary(kind, configured);
  }

  const looksLikePath =
    path.isAbsolute(configured) ||
    configured.includes('/') ||
    configured.includes('\\') ||
    configured.startsWith('~') ||
    configured.includes('%');

  if (looksLikePath) {
    return findVoiceBinary('tts', configured);
  }

  // Only allow safe bare command names without shell metacharacters.
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(configured)) {
    return { found: false, resolvedPath: null };
  }

  try {
    const finder = process.platform === 'win32' ? 'where' : 'which';
    const { stdout } = await execFileAsync(finder, [configured], {
      windowsHide: true,
      timeout: 2_000,
    });
    const firstMatch = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (firstMatch && fs.existsSync(firstMatch)) {
      return { found: true, resolvedPath: firstMatch };
    }
  } catch {
    // Binary not in PATH
  }
  return { found: false, resolvedPath: null };
}

function sanitizeRedirectHeaders(
  headersInit: HeadersInit | undefined,
  fromOrigin: string,
  toOrigin: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (headersInit) {
    const headersObj = new Headers(headersInit);
    headersObj.forEach((value, key) => {
      if (fromOrigin !== toOrigin && key.toLowerCase() === 'authorization') {
        return;
      }
      result[key] = value;
    });
  }
  return result;
}

async function fetchWithValidatedServiceRedirects(
  rawUrl: string,
  init: RequestInit,
  maxHops = 4,
): Promise<Response> {
  let currentUrl = validateVoiceServiceEndpoint(rawUrl).toString();
  const method = (init.method || 'GET').toUpperCase();
  let currentHeaders = sanitizeRedirectHeaders(init.headers, '', '');

  for (let hop = 0; hop <= maxHops; hop++) {
    const resp = await fetch(currentUrl, {
      ...init,
      headers: currentHeaders,
      redirect: 'manual',
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      try {
        await resp.body?.cancel();
      } catch {
        // ignore cancel failure
      }
      if (method !== 'GET' && method !== 'HEAD') {
        throw new Error('HTTP-редиректы при передаче аудио запрещены политикой безопасности.');
      }
      if (!location || hop === maxHops) {
        throw new Error('Превышен лимит перенаправлений голосового сервиса.');
      }
      const nextRaw = new URL(location, currentUrl).toString();
      const validatedNext = validateVoiceServiceEndpoint(nextRaw);
      currentHeaders = sanitizeRedirectHeaders(
        currentHeaders,
        new URL(currentUrl).origin,
        validatedNext.origin,
      );
      currentUrl = validatedNext.toString();
      continue;
    }

    return resp;
  }

  throw new Error('Не удалось выполнить запрос к голосовому сервису.');
}

async function probeHttpEndpoint(
  baseUrl: string,
  apiKey?: string | null,
  role?: 'stt' | 'tts',
): Promise<boolean> {
  let safeUrl: URL;
  try {
    safeUrl = validateVoiceServiceEndpoint(baseUrl);
  } catch {
    return false;
  }

  const normalized = safeUrl.toString().replace(/\/+$/, '');
  const candidates = [normalized.replace(/\/v1$/, '') + '/health', `${normalized}/models`, normalized];
  const headers: Record<string, string> = {};
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  for (const url of candidates) {
    try {
      const resp = await fetchWithValidatedServiceRedirects(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (url.endsWith('/health') && resp.ok) {
        const contentType = resp.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
          const payload = (await resp.json().catch(() => null)) as
            | { service?: string; sttReady?: boolean; ttsReady?: boolean }
            | null;
          if (payload?.service === 'onecore-voice-server') {
            return role === 'stt'
              ? Boolean(payload.sttReady)
              : role === 'tts'
                ? Boolean(payload.ttsReady)
                : Boolean(payload.sttReady || payload.ttsReady);
          }
        }
      }
      try {
        await resp.body?.cancel();
      } catch {
        // ignore body drain failure
      }
      if (resp.status < 500 && resp.status !== 404) {
        return true;
      }
    } catch {
      // Stop probing remaining URLs on the same unreachable host/port.
      break;
    }
  }
  return false;
}

async function fetchRemoteTtsVoices(baseUrl: string, apiKey?: string | null): Promise<string[]> {
  let safeUrl: URL;
  try {
    safeUrl = validateVoiceServiceEndpoint(baseUrl);
  } catch {
    return [];
  }

  const normalized = safeUrl.toString().replace(/\/+$/, '');
  const headers: Record<string, string> = {};
  if (apiKey?.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }

  const candidates = [
    `${normalized}/audio/voices`,
    `${normalized}/voices`,
  ];

  for (const url of candidates) {
    try {
      const resp = await fetchWithValidatedServiceRedirects(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => undefined);
        continue;
      }
      const payload = (await resp.json().catch(() => null)) as unknown;
      const rawList = Array.isArray(payload)
        ? payload
        : payload && typeof payload === 'object'
          ? Array.isArray((payload as { voices?: unknown }).voices)
            ? (payload as { voices: unknown[] }).voices
            : Array.isArray((payload as { data?: unknown }).data)
              ? (payload as { data: unknown[] }).data
              : []
          : [];

      const voices = rawList
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          if (item && typeof item === 'object') {
            const obj = item as { id?: unknown; name?: unknown };
            if (typeof obj.id === 'string' && obj.id.trim()) return obj.id.trim();
            if (typeof obj.name === 'string' && obj.name.trim()) return obj.name.trim();
          }
          return '';
        })
        .filter(Boolean);

      if (voices.length > 0) {
        return Array.from(new Set(voices));
      }
    } catch {
      // ignore and try next candidate
    }
  }

  return [];
}

async function loadEffectiveVoiceConfig(includeSecrets = false): Promise<{
  config: VoiceSettingsConfig;
  sttApiKey: string | null;
  ttsApiKey: string | null;
}> {
  const config = normalizeVoiceConfig(readVoiceSettingsSnapshot());
  if (!includeSecrets) {
    return { config, sttApiKey: null, ttsApiKey: null };
  }
  const secrets = await getVoiceRuntimeSecrets().catch(() => ({ sttApiKey: null, ttsApiKey: null }));
  return {
    config,
    sttApiKey: secrets.sttApiKey,
    ttsApiKey: secrets.ttsApiKey,
  };
}

export function selectActiveVoiceModel(
  kind: 'stt' | 'tts',
  configuredModelId: string,
  models: LocalVoiceModel[],
  preferredEngine?: VoiceEngineAdapterId,
): LocalVoiceModel | null {
  const matchesEngine = (m: LocalVoiceModel) => !preferredEngine || m.engine === preferredEngine;
  if (configuredModelId) {
    const explicit = models.find(
      (m) => m.id === configuredModelId && m.kind === kind && matchesEngine(m),
    );
    if (explicit && explicit.status === 'ready' && fs.existsSync(explicit.localPath)) {
      return explicit;
    }
  }
  return (
    models.find(
      (m) => m.kind === kind && matchesEngine(m) && m.status === 'ready' && fs.existsSync(m.localPath),
    ) ?? null
  );
}

function buildVoiceBinaryEnv(binaryPath: string): NodeJS.ProcessEnv {
  const binaryDir = path.dirname(binaryPath);
  const threads = String(resolveVoiceCpuThreadCount());
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || threads,
    ORT_INTRA_OP_NUM_THREADS: process.env.ORT_INTRA_OP_NUM_THREADS || threads,
    ONNXRUNTIME_INTRA_OP_NUM_THREADS: process.env.ONNXRUNTIME_INTRA_OP_NUM_THREADS || threads,
    MKL_NUM_THREADS: process.env.MKL_NUM_THREADS || threads,
    OPENBLAS_NUM_THREADS: process.env.OPENBLAS_NUM_THREADS || threads,
  };
  if (process.platform === 'linux') {
    const prevLd = process.env.LD_LIBRARY_PATH || '';
    baseEnv.LD_LIBRARY_PATH = prevLd ? `${binaryDir}:${prevLd}` : binaryDir;
  }
  return baseEnv;
}

export async function probeVoiceRuntime(
  overrideConfig?: Partial<VoiceSettingsConfig>,
  options: { includeVaultCredentials?: boolean } = {},
): Promise<VoiceRuntimeProbe> {
  const includeCredentials = options.includeVaultCredentials === true;
  const inFlightKey = `${includeCredentials ? '1' : '0'}:${JSON.stringify(overrideConfig ?? null)}`;
  const existing = probeInFlight.get(inFlightKey);
  if (existing) {
    return existing;
  }

  const pending = probeVoiceRuntimeInternal(overrideConfig, includeCredentials).finally(() => {
    if (probeInFlight.get(inFlightKey) === pending) {
      probeInFlight.delete(inFlightKey);
    }
  });
  probeInFlight.set(inFlightKey, pending);
  return pending;
}

async function probeVoiceRuntimeInternal(
  overrideConfig: Partial<VoiceSettingsConfig> | undefined,
  includeVaultCredentials: boolean,
): Promise<VoiceRuntimeProbe> {
  const { voiceModelsDir } = ensureOneCoreDirs();
  const { config: persistedConfig, sttApiKey, ttsApiKey } = await loadEffectiveVoiceConfig(includeVaultCredentials);
  const config = overrideConfig ? normalizeVoiceConfig({ ...persistedConfig, ...overrideConfig }) : persistedConfig;
  const { models } = listVoiceModels();
  const sttProbeKey = includeVaultCredentials ? sttApiKey : null;
  const ttsProbeKey = includeVaultCredentials ? ttsApiKey : null;

  // Probe STT
  const sttModel = selectActiveVoiceModel(
    'stt',
    config.sttModelId,
    models,
    config.sttProvider === 'local-whisper' ? 'whisper-cpp' : undefined,
  );
  const sttModelReady = Boolean(sttModel && sttModel.status === 'ready' && fs.existsSync(sttModel.localPath));
  const sttBinary = await resolveVoiceBinary(config.sttBinaryPath, 'stt');
  const sttEndpointReachable =
    config.sttProvider === 'openai-compatible'
      ? await probeHttpEndpoint(config.sttEndpointUrl, sttProbeKey, 'stt')
      : false;

  let sttReady = false;
  let sttReason = '';
  if (config.sttProvider === 'openai-compatible') {
    sttReady = sttEndpointReachable;
    sttReason = sttEndpointReachable
      ? `HTTP-сервис распознавания речи отвечает: ${config.sttEndpointUrl}`
      : `HTTP-сервис STT (${config.sttEndpointUrl}) недоступен или не настроен. Запустите локальный голосовой сервер или укажите рабочий HTTPS endpoint.`;
  } else {
    sttReady = sttBinary.found && sttModelReady;
    if (!sttBinary.found && !sttModelReady) {
      sttReason = `Не найден бинарник «${config.sttBinaryPath}» и не загружена локальная модель STT.`;
    } else if (!sttBinary.found) {
      sttReason = `Модель STT найдена (${sttModel!.filename}), но в системе отсутствует раннер «${config.sttBinaryPath}» (whisper.cpp). Установите whisper.cpp или подключите HTTP Whisper сервер.`;
    } else if (!sttModelReady) {
      sttReason = 'Раннер whisper.cpp найден, но не скачана и не привязана готовая модель STT.';
    } else {
      sttReason = `Готов локальный контур whisper.cpp (${sttModel!.filename}).`;
    }
  }

  // Probe TTS (NEVER uses Windows system speech synthesis as default)
  const ttsPreferredEngine: VoiceEngineAdapterId | undefined =
    config.ttsProvider === 'local-piper'
      ? 'piper'
      : config.ttsProvider === 'kokoro-http'
        ? 'kokoro-http'
        : undefined;
  const ttsModel = selectActiveVoiceModel('tts', config.ttsModelId, models, ttsPreferredEngine);
  const ttsModelExists = Boolean(ttsModel && ttsModel.status === 'ready' && fs.existsSync(ttsModel.localPath));
  const piperConfigExists = Boolean(
    ttsModel &&
    ((ttsModel.configPath && fs.existsSync(ttsModel.configPath)) || fs.existsSync(`${ttsModel.localPath}.json`)),
  );
  const ttsModelReady = config.ttsProvider === 'local-piper' ? ttsModelExists && piperConfigExists : ttsModelExists;
  const ttsBinary = await resolveVoiceBinary(config.ttsBinaryPath, 'tts');
  const ttsEndpointReachable =
    config.ttsProvider === 'kokoro-http' || config.ttsProvider === 'openai-compatible'
      ? await probeHttpEndpoint(config.ttsEndpointUrl, ttsProbeKey, 'tts')
      : false;
  const remoteVoices = ttsEndpointReachable
    ? await fetchRemoteTtsVoices(config.ttsEndpointUrl, ttsProbeKey)
    : [];

  let ttsReady = false;
  let ttsReason = '';
  if (config.ttsProvider === 'kokoro-http' || config.ttsProvider === 'openai-compatible') {
    ttsReady = ttsEndpointReachable;
    ttsReason = ttsEndpointReachable
      ? `Выразительный нейросинтез (${config.ttsProvider}) отвечает: ${config.ttsEndpointUrl}`
      : `Нейро-TTS сервер (${config.ttsEndpointUrl}) недоступен. Запустите Kokoro-FastAPI или совместимый сервер синтеза; системный голос Windows не используется.`;
  } else {
    ttsReady = ttsBinary.found && ttsModelReady;
    if (!ttsBinary.found && !ttsModelExists) {
      ttsReason = `Не найден бинарник «${config.ttsBinaryPath}» (Piper) и не загружена ONNX-модель голоса.`;
    } else if (!ttsBinary.found) {
      ttsReason = `Голосовая ONNX-модель найдена, но в системе не установлен бинарник «${config.ttsBinaryPath}». Системный голос Windows по умолчанию отключён.`;
    } else if (!ttsModelExists) {
      ttsReason = 'Раннер Piper найден, но не выбрана и не загружена модель голоса (.onnx).';
    } else if (!piperConfigExists) {
      ttsReason = `Рядом с ${ttsModel!.filename} отсутствует обязательный файл конфигурации .onnx.json.`;
    } else {
      ttsReason = `Готов локальный нейросинтез Piper (${ttsModel!.name}).`;
    }
  }

  return {
    checkedAt: new Date().toISOString(),
    voiceModelsDir,
    usesWindowsSystemTts: false,
    stt: {
      ready: sttReady,
      adapter: config.sttProvider,
      reason: sttReason,
      binaryFound: sttBinary.found,
      binaryPath: sttBinary.resolvedPath,
      modelReady: sttModelReady,
      modelPath: sttModel?.localPath ?? null,
      endpointReachable: sttEndpointReachable,
    },
    tts: {
      ready: ttsReady,
      adapter: config.ttsProvider,
      reason: ttsReason,
      binaryFound: ttsBinary.found,
      binaryPath: ttsBinary.resolvedPath,
      modelReady: ttsModelReady,
      modelPath: ttsModel?.localPath ?? null,
      endpointReachable: ttsEndpointReachable,
      ...(remoteVoices.length > 0 ? { remoteVoices } : {}),
    },
  };
}

export async function transcribeAudioBuffer(input: {
  audioBuffer: Buffer;
  mimeType?: string;
  language?: string;
  forceLocal?: boolean;
}): Promise<{ text: string; adapter: string; model: string }> {
  if (!Buffer.isBuffer(input.audioBuffer) || input.audioBuffer.length < 44) {
    throw new Error('Аудиозапись слишком короткая или пустая.');
  }
  if (input.audioBuffer.length > MAX_AUDIO_INPUT_BYTES) {
    throw new Error('Размер аудиозаписи превышает допустимый лимит 20 MB.');
  }

  const needsRemoteCredentials = !input.forceLocal && readVoiceSettingsSnapshot().sttProvider === 'openai-compatible';
  const { config, sttApiKey } = await loadEffectiveVoiceConfig(needsRemoteCredentials);
  const language = (input.language?.trim() || config.sttLanguage || 'ru').toLowerCase();

  if (!input.forceLocal && config.sttProvider === 'openai-compatible') {
    const endpoint = validateVoiceServiceEndpoint(config.sttEndpointUrl);
    const normalizedBase = endpoint.toString().replace(/\/+$/, '');
    const targetUrl = normalizedBase.endsWith('/inference')
      ? normalizedBase
      : `${normalizedBase}/audio/transcriptions`;

    const mime = input.mimeType?.trim() || 'audio/wav';
    const ext = mime.includes('webm') ? 'webm' : mime.includes('ogg') ? 'ogg' : 'wav';
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(input.audioBuffer)], { type: mime }), `speech.${ext}`);
    form.append('model', config.sttEndpointModel || 'whisper-1');
    if (language !== 'auto') {
      form.append('language', language);
    }

    const headers: Record<string, string> = {};
    if (sttApiKey?.trim()) {
      headers.Authorization = `Bearer ${sttApiKey.trim()}`;
    }

    const { inferenceTimeoutMs } = resolveVoiceRuntimeLimits();
    let response: Response;
    try {
      response = await fetchWithValidatedServiceRedirects(targetUrl, {
        method: 'POST',
        headers,
        body: form,
        ...(inferenceTimeoutMs !== undefined ? { signal: AbortSignal.timeout(inferenceTimeoutMs) } : {}),
      });
    } catch (err) {
      throw new Error(
        `Не удалось подключиться к STT-сервису (${targetUrl}): ${err instanceof Error ? err.message : 'сеть недоступна'}`,
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`STT-сервис вернул HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`);
    }

    const payload = (await response.json()) as { text?: string };
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    return {
      text,
      adapter: 'openai-compatible',
      model: config.sttEndpointModel || 'whisper-1',
    };
  }

  // Local whisper.cpp CLI execution
  const { models } = listVoiceModels();
  const model = selectActiveVoiceModel('stt', config.sttModelId, models, 'whisper-cpp');
  if (!model || model.status !== 'ready' || !fs.existsSync(model.localPath)) {
    throw new Error('Локальная модель распознавания речи не загружена или отсутствует на диске. Откройте Модели → Голосовые модели.');
  }

  const binary = await resolveVoiceBinary(config.sttBinaryPath, 'stt');
  if (!binary.found || !binary.resolvedPath) {
    throw new Error(
      `Не найден локальный раннер «${config.sttBinaryPath}» (whisper.cpp). Установите whisper-cli или переключитесь на HTTP STT-endpoint в Провайдеры → Голосовой сервер.`,
    );
  }

  return withVoiceInferenceSlot('stt', async () => {
    const tempDir = fs.mkdtempSync(path.join(ensureOneCoreDirs().tempDir, 'onecore-stt-'));
    const audioPath = path.join(tempDir, `input-${crypto.randomBytes(4).toString('hex')}.wav`);
    try {
      fs.writeFileSync(audioPath, input.audioBuffer);
      const args = [
        '-m',
        model.localPath,
        '-f',
        audioPath,
        '-t',
        String(resolveVoiceCpuThreadCount()),
        '-nt',
        '--no-prints',
      ];
      if (language && language !== 'auto') {
        args.push('-l', language);
      } else {
        args.push('-l', 'auto');
      }

      const { inferenceTimeoutMs } = resolveVoiceRuntimeLimits();
      const { stdout } = await execFileAsync(binary.resolvedPath!, args, {
        cwd: path.dirname(binary.resolvedPath!),
        env: buildVoiceBinaryEnv(binary.resolvedPath!),
        windowsHide: true,
        ...(inferenceTimeoutMs !== undefined ? { timeout: inferenceTimeoutMs } : {}),
        maxBuffer: 2 * 1024 * 1024,
      });
      const text = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('['))
        .join(' ')
        .trim();

      return {
        text,
        adapter: 'whisper-cpp',
        model: model.filename,
      };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
}

function sanitizeTextForSpeech(rawText: string): string {
  const { maxTtsTextChars } = resolveVoiceRuntimeLimits();
  const normalized = rawText
    .replace(/```[\s\S]*?```/g, ' (блок кода опущен) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*_~|-]+/g, ' ')
    .replace(/\/[\s\S]*?\//g, ' ')
    .replace(/\[[\s\S]*?\]/g, ' ')
    .replace(/[\u0250-\u02AF\u02B0-\u02FF\u1D00-\u1D7F\u1D80-\u1DBF\u0300-\u036F]/g, '')
    .replace(/\baɪ\b/gi, 'ай')
    .replace(/\beɪ\b/gi, 'эй')
    .replace(/\boʊ\b/gi, 'оу')
    .replace(/\baʊ\b/gi, 'ау')
    .replace(/\bɔɪ\b/gi, 'ой')
    .replace(/\s+/g, ' ')
    .trim();
  return Number.isFinite(maxTtsTextChars) ? normalized.slice(0, maxTtsTextChars) : normalized;
}

export async function synthesizeSpeechAudio(input: {
  text: string;
  voiceId?: string;
  speed?: number;
  stylePrompt?: string;
  forceLocal?: boolean;
}): Promise<{ audioBuffer: Buffer; contentType: string; adapter: string; voiceId: string }> {
  const cleanText = sanitizeTextForSpeech(input.text);
  if (!cleanText) {
    throw new Error('Нет текста для синтеза речи.');
  }

  const snapshotCfg = readVoiceSettingsSnapshot();
  const needsRemoteCredentials = !input.forceLocal && (snapshotCfg.ttsProvider === 'kokoro-http' || snapshotCfg.ttsProvider === 'openai-compatible');
  const { config, ttsApiKey } = await loadEffectiveVoiceConfig(needsRemoteCredentials);
  const speed = typeof input.speed === 'number' && Number.isFinite(input.speed)
    ? Math.max(0.7, Math.min(1.5, input.speed))
    : config.ttsSpeed;
  const voiceId = input.voiceId?.trim() || config.ttsVoiceId || 'ru_RU-irina-medium';
  const stylePrompt = input.stylePrompt?.trim() || config.ttsStylePrompt;

  if (!input.forceLocal && (config.ttsProvider === 'kokoro-http' || config.ttsProvider === 'openai-compatible')) {
    const endpoint = validateVoiceServiceEndpoint(config.ttsEndpointUrl);
    const targetUrl = `${endpoint.toString().replace(/\/+$/, '')}/audio/speech`;
    const format = config.ttsFormat || 'wav';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (ttsApiKey?.trim()) {
      headers.Authorization = `Bearer ${ttsApiKey.trim()}`;
    }

    const { inferenceTimeoutMs } = resolveVoiceRuntimeLimits();
    let response: Response;
    try {
      response = await fetchWithValidatedServiceRedirects(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: config.ttsEndpointModel || (config.ttsProvider === 'kokoro-http' ? 'kokoro' : 'tts-1-hd'),
          input: cleanText,
          voice: voiceId,
          speed,
          response_format: format,
          ...(stylePrompt && config.ttsProvider === 'openai-compatible' ? { instructions: stylePrompt } : {}),
        }),
        ...(inferenceTimeoutMs !== undefined ? { signal: AbortSignal.timeout(inferenceTimeoutMs) } : {}),
      });
    } catch (err) {
      throw new Error(
        `Нейро-TTS сервис (${targetUrl}) недоступен: ${err instanceof Error ? err.message : 'сеть недоступна'}. Системный синтез Windows по умолчанию не используется.`,
      );
    }

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`TTS-сервис вернул HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = Buffer.from(arrayBuffer);
    if (audioBuffer.length === 0) {
      throw new Error('TTS-сервис вернул пустой аудиопоток.');
    }

    const contentType =
      response.headers.get('content-type') ||
      (format === 'mp3' ? 'audio/mpeg' : format === 'opus' ? 'audio/opus' : 'audio/wav');

    return {
      audioBuffer,
      contentType,
      adapter: config.ttsProvider,
      voiceId,
    };
  }

  // Local Piper ONNX execution (NO Windows system SAPI fallback)
  const { models } = listVoiceModels();
  const model = selectActiveVoiceModel('tts', config.ttsModelId, models, 'piper');
  if (!model || model.status !== 'ready' || !fs.existsSync(model.localPath)) {
    throw new Error(
      'Локальная модель нейроголоса (Piper ONNX) не загружена или отсутствует на диске. Откройте Модели → Голосовые модели.',
    );
  }
  const configPath = model.configPath && fs.existsSync(model.configPath)
    ? model.configPath
    : fs.existsSync(`${model.localPath}.json`)
      ? `${model.localPath}.json`
      : null;
  if (!configPath) {
    throw new Error(`Рядом с моделью ${model.filename} не найден файл конфигурации .onnx.json для Piper.`);
  }

  const binary = await resolveVoiceBinary(config.ttsBinaryPath, 'tts');
  if (!binary.found || !binary.resolvedPath) {
    throw new Error(
      `Локальный движок «${config.ttsBinaryPath}» (Piper) не установлен. Нажмите «Установить Piper» в разделе «Провайдеры → Голосовой сервер» или подключите Kokoro-FastAPI / HTTP TTS-endpoint.`,
    );
  }

  return withVoiceInferenceSlot('tts', async () => {
    const tempDir = fs.mkdtempSync(path.join(ensureOneCoreDirs().tempDir, 'onecore-tts-'));
    const outputPath = path.join(tempDir, `speech-${crypto.randomBytes(4).toString('hex')}.wav`);
    try {
      const lengthScale = Number((1 / Math.max(0.7, Math.min(1.5, speed))).toFixed(2));
      const args = [
        '--model',
        model.localPath,
        '--config',
        configPath,
        '--output_file',
        outputPath,
        '--length_scale',
        String(lengthScale),
      ];

      await new Promise<void>((resolve, reject) => {
        const { inferenceTimeoutMs } = resolveVoiceRuntimeLimits();
        const proc = execFile(
          binary.resolvedPath!,
          args,
          {
            cwd: path.dirname(binary.resolvedPath!),
            env: buildVoiceBinaryEnv(binary.resolvedPath!),
            windowsHide: true,
            ...(inferenceTimeoutMs !== undefined ? { timeout: inferenceTimeoutMs } : {}),
          },
          (error, _stdout, stderr) => {
            if (error) {
              reject(new Error(stderr?.trim() || error.message));
            } else {
              resolve();
            }
          },
        );
        proc.stdin?.on('error', () => undefined);
        proc.stdin?.end(`${cleanText}\n`);
      });

      if (!fs.existsSync(outputPath)) {
        throw new Error('Piper завершился без создания WAV-файла.');
      }
      const audioBuffer = fs.readFileSync(outputPath);
      return {
        audioBuffer,
        contentType: 'audio/wav',
        adapter: 'piper',
        voiceId: model.name,
      };
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
}

export function getVoiceModelForBinding(modelId: string): LocalVoiceModel | null {
  return getVoiceModel(modelId);
}
