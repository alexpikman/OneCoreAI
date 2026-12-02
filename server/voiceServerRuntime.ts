import fs from 'node:fs';
import http from 'node:http';
import type { VoiceRuntimeProbe, VoiceServerStatusSnapshot, VoiceSettingsConfig } from '../src/types/onecore';
import { DEFAULT_VOICE_CONFIG, normalizeVoiceConfig } from '../src/data/voiceModelsCatalog';
import { getProjectById, listProjects } from './projectsManager';
import { readAppSettings, saveVoiceConfigPatch } from './settingsManager';
import { getVoiceInstallationStatus } from './voiceInstaller';
import { listVoiceModels } from './voiceModelsManager';
import { probeVoiceRuntime, synthesizeSpeechAudio, transcribeAudioBuffer } from './voiceRuntime';

const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const MAX_LOGS = 60;

let httpServer: http.Server | null = null;
let startInFlight: Promise<VoiceServerStatusSnapshot> | null = null;
let logs: string[] = [];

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
    return (host === '127.0.0.1' || host === 'localhost' || host === '::1') && parsedPort === port;
  } catch {
    return false;
  }
}

async function computeServerReadiness(port: number): Promise<{
  sttReady: boolean;
  ttsReady: boolean;
  sttReason: string;
  ttsReason: string;
  config: VoiceSettingsConfig;
  connectedProjectId: string | null;
  connectedProjectName: string | null;
}> {
  const manifest = await readAppSettings().catch(() => null);
  const config = normalizeVoiceConfig(manifest?.settings.voiceConfig ?? DEFAULT_VOICE_CONFIG);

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

  if (method === 'GET' && urlPath === '/v1/models') {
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

  if (method === 'POST' && (urlPath === '/v1/audio/transcriptions' || urlPath === '/inference')) {
    try {
      const contentType = String(req.headers['content-type'] || '');
      const rawBody = await readBodyBuffer(req);
      const port = getPort();
      const readiness = await computeServerReadiness(port);
      const useLocal =
        readiness.config.sttProvider === 'local-whisper' ||
        isPointingToManagedServer(readiness.config.sttEndpointUrl, port);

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
      const readiness = await computeServerReadiness(port);
      const useLocal =
        readiness.config.ttsProvider === 'local-piper' ||
        isPointingToManagedServer(readiness.config.ttsEndpointUrl, port);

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
  }
  return { ...runtimeState, logs: [...logs] };
}

export async function startVoiceServer(options?: {
  port?: number;
  projectId?: string;
}): Promise<VoiceServerStatusSnapshot> {
  if (httpServer && runtimeState.status === 'ready') {
    return getVoiceServerStatus();
  }
  if (startInFlight) {
    return startInFlight;
  }

  startInFlight = (async () => {
    const manifest = await readAppSettings().catch(() => null);
    const config = normalizeVoiceConfig(manifest?.settings.voiceConfig ?? DEFAULT_VOICE_CONFIG);
    const requestedPort =
      typeof options?.port === 'number' && Number.isInteger(options.port) && (options.port === 0 || (options.port >= 1024 && options.port <= 65535))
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

    await new Promise<void>((resolve, reject) => {
      server.once('error', (err: NodeJS.ErrnoException) => {
        const msg =
          err.code === 'EADDRINUSE'
            ? `Порт ${requestedPort} уже занят. Выберите другой порт голосового сервера в настройках.`
            : err.message;
        reject(new Error(msg));
      });
      server.listen(requestedPort, '127.0.0.1', () => resolve());
    }).catch((err) => {
      runtimeState = {
        ...runtimeState,
        status: 'error',
        error: err instanceof Error ? err.message : 'Не удалось запустить голосовой сервер.',
      };
      appendLog(`SERVER ERROR: ${runtimeState.error}`);
      throw err;
    });

    httpServer = server;
    const addr = server.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : requestedPort;
    const baseUrl = `http://127.0.0.1:${actualPort}/v1`;
    appendLog(`Голосовой сервер запущен на ${baseUrl}`);

    if (options?.projectId) {
      await saveVoiceConfigPatch({ connectedProjectId: options.projectId, voiceServerPort: actualPort });
    } else if (actualPort !== config.voiceServerPort && requestedPort !== 0) {
      await saveVoiceConfigPatch({ voiceServerPort: actualPort });
    }

    const readiness = await computeServerReadiness(actualPort);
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
  const manifest = await readAppSettings().catch(() => null);
  const currentConfig = normalizeVoiceConfig(manifest?.settings.voiceConfig ?? DEFAULT_VOICE_CONFIG);
  const { models } = listVoiceModels();
  const install = await getVoiceInstallationStatus(currentConfig.sttBinaryPath, currentConfig.ttsBinaryPath);
  const projectsState = listProjects();
  const targetProjectId = options?.projectId?.trim() || projectsState.activeProjectId || currentConfig.connectedProjectId || '';
  const targetProject = targetProjectId ? getProjectById(targetProjectId) : null;

  const readyStt = models.filter((m) => m.kind === 'stt' && m.status === 'ready' && fs.existsSync(m.localPath));
  const readyTts = models.filter((m) => m.kind === 'tts' && m.status === 'ready' && fs.existsSync(m.localPath));

  const chosenStt =
    readyStt.find((m) => m.id === currentConfig.sttModelId) ??
    readyStt.find((m) => m.languages.includes('ru')) ??
    readyStt[0] ??
    null;

  const hasPiperCfg = (m: typeof readyTts[number]) =>
    Boolean((m.configPath && fs.existsSync(m.configPath)) || fs.existsSync(`${m.localPath}.json`));

  const chosenTts =
    readyTts.find((m) => m.id === currentConfig.ttsModelId && (m.engine !== 'piper' || hasPiperCfg(m))) ??
    readyTts.find((m) => m.engine === 'piper' && hasPiperCfg(m) && m.languages.includes('ru')) ??
    readyTts.find((m) => m.engine === 'piper' && hasPiperCfg(m)) ??
    readyTts[0] ??
    null;

  const patch: Partial<VoiceSettingsConfig> = {
    voiceModeEnabled: options?.enableVoiceMode !== false,
    autoSpeakResponses: true,
    autoConnectToProject: true,
    connectedProjectId: targetProject?.id ?? '',
  };

  if (chosenStt) {
    patch.sttModelId = chosenStt.id;
    patch.sttProvider = 'local-whisper';
  }
  if (install.whisper.installed && install.whisper.executablePath) {
    patch.sttBinaryPath = install.whisper.executablePath;
  }

  if (chosenTts) {
    patch.ttsModelId = chosenTts.id;
    if (chosenTts.engine === 'kokoro-http') {
      patch.ttsProvider = 'kokoro-http';
      if (!['af_heart', 'af_bella', 'am_adam'].includes(currentConfig.ttsVoiceId)) {
        patch.ttsVoiceId = 'af_heart';
      }
    } else {
      patch.ttsProvider = 'local-piper';
      patch.ttsVoiceId = chosenTts.filename.replace(/\.onnx$/i, '') || currentConfig.ttsVoiceId;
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
  if (!probe.tts.modelReady) {
    if (chosenTts && chosenTts.engine === 'piper' && !hasPiperCfg(chosenTts)) {
      nextSteps.push(`Рядом с ${chosenTts.filename} отсутствует файл .onnx.json — перекачайте модель во вкладке «Открытые модели».`);
    } else {
      nextSteps.push('Скачайте голосовую модель TTS (например, Piper RU · Ирина) во вкладке «Открытые модели».');
    }
  }
  if (updatedConfig.ttsProvider === 'local-piper' && !probe.tts.binaryFound) {
    nextSteps.push('Установите движок Piper (кнопка «Установить Piper») или подключите Kokoro HTTP сервер.');
  }
  if (!probe.stt.modelReady) {
    nextSteps.push('Для голосового ввода скачайте модель Whisper во вкладке «Открытые модели».');
  }
  if (updatedConfig.sttProvider === 'local-whisper' && !probe.stt.binaryFound) {
    nextSteps.push('Для распознавания с микрофона установите whisper.cpp (кнопка «Установить whisper.cpp») или подключите HTTP Whisper.');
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
