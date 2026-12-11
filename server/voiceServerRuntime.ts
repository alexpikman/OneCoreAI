import fs from 'node:fs';
import http from 'node:http';
import type { VoiceRuntimeProbe, VoiceServerStatusSnapshot, VoiceSettingsConfig } from '../src/types/onecore';
import { DEFAULT_VOICE_CONFIG, normalizeVoiceConfig } from '../src/data/voiceModelsCatalog';
import { getProjectById, listProjects } from './projectsManager';
import { readVoiceSettingsSnapshot, saveVoiceConfigPatch } from './settingsManager';
import { getVoiceInstallationStatus } from './voiceInstaller';
import { listVoiceModels } from './voiceModelsManager';
import { probeVoiceRuntime, synthesizeSpeechAudio, transcribeAudioBuffer } from './voiceRuntime';

const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const MAX_LOGS = 60;
const READINESS_CACHE_TTL_MS = 1_000;

interface ServerReadinessSnapshot {
  sttReady: boolean;
  ttsReady: boolean;
  sttReason: string;
  ttsReason: string;
  config: VoiceSettingsConfig;
  connectedProjectId: string | null;
  connectedProjectName: string | null;
}

let httpServer: http.Server | null = null;
let startInFlight: Promise<VoiceServerStatusSnapshot> | null = null;
let readinessInFlight: Promise<ServerReadinessSnapshot> | null = null;
let cachedReadiness: { port: number; value: ServerReadinessSnapshot; cachedAt: number } | null = null;
let logs: string[] = [];

function invalidateReadinessCache(): void {
  cachedReadiness = null;
}

let runtimeState: VoiceServerStatusSnapshot = {
  status: 'stopped',
  host: '127.0.0.1',
  port: DEFAULT_VOICE_CONFIG.voiceServerPort ?? 8090,
  baseUrl: `http://127.0.0.1:${DEFAULT_VOICE_CONFIG.voiceServerPort ?? 8090}/v1`,
  startedAt: null,
  sttReady: false,
  ttsReady: false,
  sttReason: 'Голосовой сервер не запущен.',
  ttsReason: 'Голосовой сервер не запущен.',
  connectedProjectId: null,
  connectedProjectName: null,
  logs: [],
  error: null,
};

function appendLog(line: string): void {
  const stamped = `[${new Date().toISOString()}] ${line}`;
  logs = [...logs.slice(-(MAX_LOGS - 1)), stamped];
  runtimeState = { ...runtimeState, logs };
}

function readBodyBuffer(req: http.IncomingMessage, maxBytes = MAX_REQUEST_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        reject(new Error('Превышен максимальный размер запроса (20 MB).'));
        return;
      }
      chunks.push(chunk);
    });
    req.once('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function extractMultipartFile(
  body: Buffer,
  contentType: string,
): { audioBuffer: Buffer; mimeType: string; language?: string } | null {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!boundaryMatch) return null;
  const boundary = boundaryMatch[1] || boundaryMatch[2];
  if (!boundary) return null;

  const delimiter = Buffer.from(`--${boundary}`);
  let pos = body.indexOf(delimiter);
  let audioBuffer: Buffer | null = null;
  let mimeType = 'audio/wav';
  let language: string | undefined;

  while (pos !== -1) {
    const start = pos + delimiter.length;
    if (body.subarray(start, start + 2).equals(Buffer.from('--'))) break;
    const headerStart = body.subarray(start, start + 2).equals(Buffer.from('\r\n')) ? start + 2 : start;
    const headerEnd = body.indexOf(Buffer.from('\r\n\r\n'), headerStart);
    if (headerEnd === -1) break;

    const headerStr = body.subarray(headerStart, headerEnd).toString('utf-8');
    const contentStart = headerEnd + 4;
    const nextBoundary = body.indexOf(delimiter, contentStart);
    if (nextBoundary === -1) break;
    // Strip trailing \r\n before boundary
    const contentEnd =
      nextBoundary >= 2 && body.subarray(nextBoundary - 2, nextBoundary).equals(Buffer.from('\r\n'))
        ? nextBoundary - 2
        : nextBoundary;
    const partData = body.subarray(contentStart, contentEnd);

    const nameMatch = headerStr.match(/name="([^"]+)"/i);
    const fieldName = nameMatch?.[1];
    if (fieldName === 'file') {
      audioBuffer = partData;
      const typeMatch = headerStr.match(/Content-Type:\s*([^\r\n;]+)/i);
      if (typeMatch?.[1]) mimeType = typeMatch[1].trim();
    } else if (fieldName === 'language') {
      const val = partData.toString('utf-8').trim();
      if (val) language = val;
    }
    pos = nextBoundary;
  }

  if (!audioBuffer) return null;
  return { audioBuffer, mimeType, language };
}

function isPointingToManagedServer(urlStr: string, port: number): boolean {
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const parsedPort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    const isLocalHost = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '0.0.0.0';
    return isLocalHost && (parsedPort === port || (Boolean(httpServer) && parsedPort === runtimeState.port));
  } catch {
    return false;
  }
}

async function computeServerReadinessUncached(port: number): Promise<ServerReadinessSnapshot> {
  const config = normalizeVoiceConfig(readVoiceSettingsSnapshot());

  // Probe underlying local binaries or external (non-self) endpoints without recursion.
  const override: Partial<VoiceSettingsConfig> = {};
  if (config.sttProvider === 'openai-compatible' && isPointingToManagedServer(config.sttEndpointUrl, port)) {
    override.sttProvider = 'local-whisper';
  }
  if (
    (config.ttsProvider === 'openai-compatible' || config.ttsProvider === 'kokoro-http') &&
    isPointingToManagedServer(config.ttsEndpointUrl, port)
  ) {
    override.ttsProvider = 'local-piper';
  }

  const probe = await probeVoiceRuntime(override);
  const projectsState = listProjects();
  const targetProjectId = config.connectedProjectId || projectsState.activeProjectId || '';
  const project = targetProjectId ? getProjectById(targetProjectId) : null;

  return {
    sttReady: probe.stt.ready,
    ttsReady: probe.tts.ready,
    sttReason: probe.stt.reason,
    ttsReason: probe.tts.reason,
    config,
    connectedProjectId: project?.id ?? (targetProjectId || null),
    connectedProjectName: project?.name ?? null,
  };
}

async function computeServerReadiness(port: number, bypassCache = false): Promise<ServerReadinessSnapshot> {
  if (!bypassCache && cachedReadiness && cachedReadiness.port === port && Date.now() - cachedReadiness.cachedAt < READINESS_CACHE_TTL_MS) {
    return cachedReadiness.value;
  }
  if (readinessInFlight) {
    return readinessInFlight;
  }
  const pending = computeServerReadinessUncached(port)
    .then((value) => {
      cachedReadiness = { port, value, cachedAt: Date.now() };
      return value;
    })
    .finally(() => {
      if (readinessInFlight === pending) {
        readinessInFlight = null;
      }
    });
  readinessInFlight = pending;
  return pending;
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function handleVoiceServerRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  getPort: () => number,
): Promise<void> {
  try {
    const urlPath = (req.url || '/').split('?')[0];
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'GET' && (urlPath === '/health' || urlPath === '/v1/health')) {
      const port = getPort();
      const readiness = await computeServerReadiness(port);
    runtimeState = {
      ...runtimeState,
      sttReady: readiness.sttReady,
      ttsReady: readiness.ttsReady,
      sttReason: readiness.sttReason,
      ttsReason: readiness.ttsReason,
      connectedProjectId: readiness.connectedProjectId,
      connectedProjectName: readiness.connectedProjectName,
    };
    sendJson(res, 200, {
      ok: true,
      service: 'onecore-voice-server',
      port,
      sttReady: readiness.sttReady,
      ttsReady: readiness.ttsReady,
      sttReason: readiness.sttReason,
      ttsReason: readiness.ttsReason,
      connectedProjectId: readiness.connectedProjectId,
      connectedProjectName: readiness.connectedProjectName,
    });
    return;
  }

  if (method === 'GET' && (urlPath === '/v1/models' || urlPath === '/models')) {
    const { models } = listVoiceModels();
    const ready = models.filter((m) => m.status === 'ready');
    sendJson(res, 200, {
      object: 'list',
      data: ready.map((m) => ({
        id: m.id,
        name: m.name,
        kind: m.kind,
        engine: m.engine,
        object: 'model',
      })),
    });
    return;
  }

  if (method === 'GET' && (urlPath === '/v1/audio/voices' || urlPath === '/audio/voices')) {
    const { models } = listVoiceModels();
    const readyVoices = models
      .filter(
        (m) =>
          m.kind === 'tts' &&
          m.engine === 'piper' &&
          m.status === 'ready' &&
          fs.existsSync(m.localPath) &&
          Boolean((m.configPath && fs.existsSync(m.configPath)) || fs.existsSync(`${m.localPath}.json`)),
      )
      .map((m) => ({
        id: m.filename.replace(/\.onnx$/i, ''),
        name: m.name,
        engine: m.engine,
        languages: m.languages,
      }));
    sendJson(res, 200, {
      object: 'list',
      voices: readyVoices,
    });
    return;
  }

  if (method === 'POST' && (urlPath === '/v1/audio/transcriptions' || urlPath === '/inference')) {
    try {
      const contentType = String(req.headers['content-type'] || '');
      const rawBody = await readBodyBuffer(req);
      const port = getPort();
      const config = normalizeVoiceConfig(readVoiceSettingsSnapshot());
      const useLocal =
        config.sttProvider === 'local-whisper' ||
        isPointingToManagedServer(config.sttEndpointUrl, port);

      let audioBuffer: Buffer;
      let mimeType = contentType || 'audio/wav';
      let language: string | undefined;

      if (contentType.toLowerCase().includes('multipart/form-data')) {
        const parsed = extractMultipartFile(rawBody, contentType);
        if (!parsed) {
          sendJson(res, 400, { ok: false, error: 'Не найден файл аудио (file) в multipart-запросе.' });
          return;
        }
        audioBuffer = parsed.audioBuffer;
        mimeType = parsed.mimeType;
        language = parsed.language;
      } else if (contentType.toLowerCase().includes('application/json')) {
        const json = JSON.parse(rawBody.toString('utf-8')) as { audioBase64?: string; mimeType?: string; language?: string };
        if (!json.audioBase64) {
          sendJson(res, 400, { ok: false, error: 'Передайте audioBase64 или multipart audio file.' });
          return;
        }
        audioBuffer = Buffer.from(json.audioBase64, 'base64');
        mimeType = json.mimeType || 'audio/wav';
        language = json.language;
      } else {
        audioBuffer = rawBody;
      }

      const result = await transcribeAudioBuffer({
        audioBuffer,
        mimeType,
        language,
        forceLocal: useLocal,
      });
      appendLog(`STT OK (${result.adapter}): ${result.text.slice(0, 60) || '<пусто>'}`);
      sendJson(res, 200, { text: result.text, model: result.model, adapter: result.adapter });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка STT на голосовом сервере';
      appendLog(`STT ERROR: ${msg}`);
      sendJson(res, 409, { ok: false, error: msg });
    }
    return;
  }

  if (method === 'POST' && urlPath === '/v1/audio/speech') {
    try {
      const rawBody = await readBodyBuffer(req, 1024 * 1024);
      const payload = JSON.parse(rawBody.toString('utf-8')) as {
        input?: string;
        text?: string;
        voice?: string;
        speed?: number;
        instructions?: string;
      };
      const text = typeof payload.input === 'string' ? payload.input : typeof payload.text === 'string' ? payload.text : '';
      const port = getPort();
      const config = normalizeVoiceConfig(readVoiceSettingsSnapshot());
      const useLocal =
        config.ttsProvider === 'local-piper' ||
        isPointingToManagedServer(config.ttsEndpointUrl, port);

      const result = await synthesizeSpeechAudio({
        text,
        voiceId: payload.voice,
        speed: payload.speed,
        stylePrompt: payload.instructions,
        forceLocal: useLocal,
      });
      appendLog(`TTS OK (${result.adapter}, ${result.audioBuffer.length} bytes)`);
      res.writeHead(200, {
        'Content-Type': result.contentType,
        'Content-Length': String(result.audioBuffer.length),
        'Cache-Control': 'no-store',
      });
      res.end(result.audioBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ошибка TTS на голосовом сервере';
      appendLog(`TTS ERROR: ${msg}`);
      sendJson(res, 409, { ok: false, error: msg });
    }
    return;
  }

    sendJson(res, 404, { ok: false, error: 'Неизвестный маршрут голосового сервера.' });
  } catch (err) {
    if (!res.headersSent && !res.writableEnded) {
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : 'Внутренняя ошибка голосового сервера.',
      });
    }
  }
}

export async function getVoiceServerStatus(): Promise<VoiceServerStatusSnapshot> {
  if (httpServer && runtimeState.status === 'ready') {
    const readiness = await computeServerReadiness(runtimeState.port).catch(() => null);
    if (readiness) {
      runtimeState = {
        ...runtimeState,
        sttReady: readiness.sttReady,
        ttsReady: readiness.ttsReady,
        sttReason: readiness.sttReason,
        ttsReason: readiness.ttsReason,
        connectedProjectId: readiness.connectedProjectId,
        connectedProjectName: readiness.connectedProjectName,
      };
    }
  } else {
    const readiness = await computeServerReadiness(runtimeState.port).catch(() => null);
    if (readiness) {
      const stoppedPort = readiness.config.voiceServerPort ?? DEFAULT_VOICE_CONFIG.voiceServerPort ?? 8090;
      runtimeState = {
        ...runtimeState,
        port: stoppedPort,
        baseUrl: `http://127.0.0.1:${stoppedPort}/v1`,
        sttReady: readiness.sttReady,
        ttsReady: readiness.ttsReady,
        sttReason: readiness.sttReason,
        ttsReason: readiness.ttsReason,
        connectedProjectId: readiness.connectedProjectId,
        connectedProjectName: readiness.connectedProjectName,
      };
    }
  }
  return { ...runtimeState, logs: [...logs] };
}

export async function startVoiceServer(options?: {
  port?: number;
  projectId?: string;
}): Promise<VoiceServerStatusSnapshot> {
  if (startInFlight) {
    return startInFlight;
  }

  const configBefore = normalizeVoiceConfig(readVoiceSettingsSnapshot());
  const targetRequestedPort =
    typeof options?.port === 'number' &&
    Number.isInteger(options.port) &&
    (options.port === 0 || (options.port >= 1024 && options.port <= 65535))
      ? options.port
      : configBefore.voiceServerPort ?? 8090;

  if (httpServer && runtimeState.status === 'ready') {
    if (targetRequestedPort !== 0 && targetRequestedPort !== runtimeState.port) {
      appendLog(`Перезапуск голосового сервера на порт ${targetRequestedPort}…`);
      await stopVoiceServer();
    } else {
      return getVoiceServerStatus();
    }
  }

  invalidateReadinessCache();

  startInFlight = (async () => {
    const config = normalizeVoiceConfig(readVoiceSettingsSnapshot());
    const requestedPort =
      typeof options?.port === 'number' &&
      Number.isInteger(options.port) &&
      (options.port === 0 || (options.port >= 1024 && options.port <= 65535))
        ? options.port
        : config.voiceServerPort ?? 8090;

    runtimeState = {
      ...runtimeState,
      status: 'starting',
      port: requestedPort,
      error: null,
    };

    const server = http.createServer((req, res) => {
      void handleVoiceServerRequest(req, res, () => runtimeState.port);
    });
    server.keepAliveTimeout = 2_000;
    server.headersTimeout = 5_000;

    await new Promise<void>((resolve, reject) => {
      const onListenError = (err: NodeJS.ErrnoException) => {
        const msg =
          err.code === 'EADDRINUSE'
            ? `Порт ${requestedPort} уже занят. Выберите другой порт голосового сервера в настройках.`
            : err.message;
        reject(new Error(msg));
      };
      server.once('error', onListenError);
      server.listen(requestedPort, '127.0.0.1', () => {
        server.off('error', onListenError);
        resolve();
      });
    }).catch((err) => {
      runtimeState = {
        ...runtimeState,
        status: 'error',
        error: err instanceof Error ? err.message : 'Не удалось запустить голосовой сервер.',
      };
      appendLog(`SERVER ERROR: ${runtimeState.error}`);
      throw err;
    });

    server.on('error', (err) => {
      appendLog(`SERVER ERROR: ${err.message}`);
    });

    httpServer = server;
    const addr = server.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : requestedPort;
    const baseUrl = `http://127.0.0.1:${actualPort}/v1`;
    appendLog(`Голосовой сервер запущен на ${baseUrl}`);

    const settingsPatch: Partial<VoiceSettingsConfig> = {};
    if (options?.projectId) {
      settingsPatch.connectedProjectId = options.projectId;
    }
    if (requestedPort !== 0 && actualPort !== config.voiceServerPort) {
      settingsPatch.voiceServerPort = actualPort;
    }
    if (Object.keys(settingsPatch).length > 0) {
      await saveVoiceConfigPatch(settingsPatch);
    }

    const readiness = await computeServerReadiness(actualPort, true);
    runtimeState = {
      status: 'ready',
      host: '127.0.0.1',
      port: actualPort,
      baseUrl,
      startedAt: new Date().toISOString(),
      sttReady: readiness.sttReady,
      ttsReady: readiness.ttsReady,
      sttReason: readiness.sttReason,
      ttsReason: readiness.ttsReason,
      connectedProjectId: readiness.connectedProjectId,
      connectedProjectName: readiness.connectedProjectName,
      logs: [...logs],
      error: null,
    };
    return { ...runtimeState };
  })().finally(() => {
    startInFlight = null;
  });

  return startInFlight;
}

export async function stopVoiceServer(): Promise<VoiceServerStatusSnapshot> {
  if (startInFlight) {
    await startInFlight.catch(() => undefined);
  }
  invalidateReadinessCache();
  const active = httpServer;
  httpServer = null;
  if (active) {
    await new Promise<void>((resolve) => {
      active.close(() => resolve());
      active.closeAllConnections?.();
    });
    appendLog('Голосовой сервер остановлен.');
  }
  runtimeState = {
    ...runtimeState,
    status: 'stopped',
    startedAt: null,
    error: null,
    logs: [...logs],
  };
  return getVoiceServerStatus();
}

export async function connectVoiceToProject(options?: {
  projectId?: string;
  startServer?: boolean;
  enableVoiceMode?: boolean;
  port?: number;
}): Promise<{
  voiceConfig: VoiceSettingsConfig;
  server: VoiceServerStatusSnapshot;
  probe: VoiceRuntimeProbe;
  connectedProject: { id: string; name: string } | null;
  nextSteps: string[];
}> {
  invalidateReadinessCache();
  const currentConfig = normalizeVoiceConfig(readVoiceSettingsSnapshot());
  const { models } = listVoiceModels();
  const [install, initialProbe] = await Promise.all([
    getVoiceInstallationStatus(currentConfig.sttBinaryPath, currentConfig.ttsBinaryPath),
    probeVoiceRuntime(currentConfig),
  ]);
  const projectsState = listProjects();
  const targetProjectId = options?.projectId?.trim() || projectsState.activeProjectId || currentConfig.connectedProjectId || '';
  const targetProject = targetProjectId ? getProjectById(targetProjectId) : null;

  const readyStt = models.filter(
    (m) => m.kind === 'stt' && m.engine === 'whisper-cpp' && m.status === 'ready' && fs.existsSync(m.localPath),
  );
  const readyTts = models.filter(
    (m) => m.kind === 'tts' && m.status === 'ready' && fs.existsSync(m.localPath),
  );

  const chosenStt =
    readyStt.find((m) => m.id === currentConfig.sttModelId) ??
    readyStt.find((m) => m.languages.includes('ru')) ??
    readyStt[0] ??
    null;

  const hasPiperCfg = (m: typeof readyTts[number]) =>
    Boolean((m.configPath && fs.existsSync(m.configPath)) || fs.existsSync(`${m.localPath}.json`));

  const readyPiper = readyTts.filter((m) => m.engine === 'piper' && hasPiperCfg(m));
  const chosenPiper =
    readyPiper.find((m) => m.id === currentConfig.ttsModelId) ??
    readyPiper.find((m) => m.languages.includes('ru')) ??
    readyPiper[0] ??
    null;
  const chosenKokoro = readyTts.find((m) => m.engine === 'kokoro-http') ?? null;

  const keepExternalStt =
    currentConfig.sttProvider === 'openai-compatible' &&
    initialProbe.stt.endpointReachable &&
    !isPointingToManagedServer(currentConfig.sttEndpointUrl, currentConfig.voiceServerPort ?? 8090);

  const keepExternalTts =
    (currentConfig.ttsProvider === 'kokoro-http' || currentConfig.ttsProvider === 'openai-compatible') &&
    initialProbe.tts.endpointReachable &&
    !isPointingToManagedServer(currentConfig.ttsEndpointUrl, currentConfig.voiceServerPort ?? 8090);

  const patch: Partial<VoiceSettingsConfig> = {
    voiceModeEnabled: options?.enableVoiceMode !== false,
    autoSpeakResponses: true,
    autoConnectToProject: true,
    connectedProjectId: targetProject?.id ?? '',
  };

  if (!keepExternalStt && chosenStt) {
    patch.sttModelId = chosenStt.id;
    patch.sttProvider = 'local-whisper';
  }
  if (install.whisper.installed && install.whisper.executablePath) {
    patch.sttBinaryPath = install.whisper.executablePath;
  }

  if (!keepExternalTts) {
    if (chosenPiper) {
      patch.ttsModelId = chosenPiper.id;
      patch.ttsProvider = 'local-piper';
      patch.ttsVoiceId = chosenPiper.filename.replace(/\.onnx$/i, '') || currentConfig.ttsVoiceId;
    } else if (chosenKokoro && currentConfig.ttsProvider === 'kokoro-http') {
      patch.ttsModelId = chosenKokoro.id;
      if (!['af_heart', 'af_bella', 'am_adam'].includes(currentConfig.ttsVoiceId)) {
        patch.ttsVoiceId = 'af_heart';
      }
    }
  }
  if (install.piper.installed && install.piper.executablePath) {
    patch.ttsBinaryPath = install.piper.executablePath;
  }

  const saved = await saveVoiceConfigPatch(patch);
  const updatedConfig = normalizeVoiceConfig(saved.settings.voiceConfig);

  let server: VoiceServerStatusSnapshot;
  if (options?.startServer !== false) {
    server = await startVoiceServer({
      port: options?.port,
      projectId: targetProject?.id,
    });
  } else {
    server = await getVoiceServerStatus();
  }

  const probe = await probeVoiceRuntime(updatedConfig);
  const nextSteps: string[] = [];
  if (updatedConfig.ttsProvider === 'local-piper') {
    const anyPiperModel = readyTts.find((m) => m.engine === 'piper');
    if (!probe.tts.modelReady) {
      if (anyPiperModel && !hasPiperCfg(anyPiperModel)) {
        nextSteps.push(`Рядом с ${anyPiperModel.filename} отсутствует файл .onnx.json — перекачайте конфиг во вкладке «Открытые модели».`);
      } else {
        nextSteps.push('Скачайте голосовую модель Piper (например, Piper RU · Ирина) во вкладке «Открытые модели».');
      }
    }
    if (!probe.tts.binaryFound) {
      nextSteps.push('Установите движок Piper (кнопка «Установить Piper») или подключите Kokoro HTTP сервер.');
    }
  } else if (!probe.tts.endpointReachable) {
    nextSteps.push(`Запустите внешний TTS-сервер (${updatedConfig.ttsEndpointUrl}) или переключитесь на локальный Piper ONNX.`);
  }

  if (updatedConfig.sttProvider === 'local-whisper') {
    if (!probe.stt.modelReady) {
      nextSteps.push('Для голосового ввода скачайте модель Whisper во вкладке «Открытые модели».');
    }
    if (!probe.stt.binaryFound) {
      nextSteps.push('Для распознавания с микрофона установите whisper.cpp (кнопка «Установить whisper.cpp») или подключите HTTP Whisper.');
    }
  } else if (!probe.stt.endpointReachable) {
    nextSteps.push(`Запустите внешний STT-сервер (${updatedConfig.sttEndpointUrl}) или переключитесь на локальный whisper.cpp.`);
  }

  appendLog(
    `Автоподключение к проекту ${targetProject ? `«${targetProject.name}»` : '(глобальный чат)'}: STT=${probe.stt.ready ? 'OK' : 'WAIT'}, TTS=${probe.tts.ready ? 'OK' : 'WAIT'}`,
  );

  return {
    voiceConfig: updatedConfig,
    server,
    probe,
    connectedProject: targetProject ? { id: targetProject.id, name: targetProject.name } : null,
    nextSteps,
  };
}
