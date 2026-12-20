import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { listLocalModels, scanLocalModels } from './modelsManager';
import { detectHardware } from './hardware';
import { readAppSettings } from './settingsManager';
import { getLlamaCppInstallationStatus, type LlamaCppBinaryBackend, type LlamaCppBinaryCapabilities } from './llamaCppInstaller';
import {
  normalizeLlamaOptimizationSettings,
  previewLlamaOptimizationArgs,
  type LlamaFlashAttnMode,
  type LlamaKvCacheType,
  type LlamaOptimizationSettings,
  type LlamaReasoningFormat,
} from '../shared/contracts/llamaOptimization';

export type LlamaCppRuntimeStatus = 'stopped' | 'loading' | 'ready' | 'error';

export interface LlamaCppGpuRuntimeInfo {
  activeBackend: 'cuda' | 'vulkan' | 'rocm' | 'metal' | 'cpu' | 'unknown';
  deviceName: string | null;
  offloadedLayers: number | null;
  totalLayers: number | null;
  vramAllocatedMb: number | null;
  cudaError: string | null;
}

export interface LlamaCppRuntimeSnapshot {
  status: LlamaCppRuntimeStatus;
  pid: number | null;
  modelId: string | null;
  modelPath: string | null;
  baseUrl: string;
  error: string | null;
  output: string;
  requestedGpuBackend?: 'auto' | 'cuda' | 'vulkan' | 'cpu';
  requestedGpuLayers?: number | null;
  requestedOptimization?: Pick<
    LlamaOptimizationSettings,
    'parallelSlots' | 'flashAttn' | 'kvCacheTypeK' | 'kvCacheTypeV' | 'batchSize' | 'ubatchSize' | 'threads' | 'reasoningFormat'
  >;
  requestedArgs?: string[];
  installedBackend?: LlamaCppBinaryBackend;
  gpu?: LlamaCppGpuRuntimeInfo;
}

interface LlamaCppLaunchOptions {
  modelPath: string;
  port: number;
  gpuLayers: number | null;
  contextSize: number;
  parallelSlots?: number | null;
  flashAttn?: LlamaFlashAttnMode;
  kvCacheTypeK?: LlamaKvCacheType;
  kvCacheTypeV?: LlamaKvCacheType;
  batchSize?: number | null;
  ubatchSize?: number | null;
  threads?: number | null;
  reasoningFormat?: LlamaReasoningFormat;
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:8080/v1';
const START_TIMEOUT_MS = 10 * 60 * 1_000;
const HEALTH_TIMEOUT_MS = 1_500;

let child: ChildProcess | null = null;
let startPromise: Promise<LlamaCppRuntimeSnapshot> | null = null;
let startCancellation: AbortController | null = null;
let stopping = false;
let outputTail = '';
let stdoutLineRemainder = '';
let stderrLineRemainder = '';
let latchedGpuTelemetry: LlamaCppGpuRuntimeInfo = {
  activeBackend: 'unknown',
  deviceName: null,
  offloadedLayers: null,
  totalLayers: null,
  vramAllocatedMb: null,
  cudaError: null,
};
let latchedVramBuffers = new Map<string, number>();
let runtime: LlamaCppRuntimeSnapshot = {
  status: 'stopped',
  pid: null,
  modelId: null,
  modelPath: null,
  baseUrl: DEFAULT_BASE_URL,
  error: null,
  output: '',
};

export function normalizeConfiguredGpuLayers(
  value: unknown,
  backend: 'auto' | 'cuda' | 'vulkan' | 'cpu',
): number | null {
  if (backend === 'cpu') return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
  if (value === 99) return null;
  return value;
}

function toNonNegativeSafeIntegerOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function toPositiveFiniteNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

export function normalizeGpuTelemetrySnapshot(info: LlamaCppGpuRuntimeInfo): LlamaCppGpuRuntimeInfo {
  return {
    ...info,
    offloadedLayers: toNonNegativeSafeIntegerOrNull(info.offloadedLayers),
    totalLayers: toNonNegativeSafeIntegerOrNull(info.totalLayers),
    vramAllocatedMb: toPositiveFiniteNumberOrNull(info.vramAllocatedMb),
  };
}

export function buildLlamaCppArgs(options: LlamaCppLaunchOptions): string[] {
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error('Некорректный порт llama-server.');
  }
  if (options.gpuLayers !== null && (!Number.isInteger(options.gpuLayers) || options.gpuLayers < 0 || options.gpuLayers > 999)) {
    throw new Error('Количество GPU Layers должно быть целым числом от 0 до 999 или null для автоматического режима.');
  }
  if (!Number.isInteger(options.contextSize) || options.contextSize < 512 || options.contextSize > 262144) {
    throw new Error('Размер контекста должен быть целым числом от 512 до 262144.');
  }

  const args = [
    '--model', options.modelPath,
    '--host', '127.0.0.1',
    '--port', String(options.port),
    ...(options.gpuLayers === null ? ['--n-gpu-layers', 'auto'] : ['--n-gpu-layers', String(options.gpuLayers)]),
    '--ctx-size', String(options.contextSize),
  ];

  if (typeof options.parallelSlots === 'number' && Number.isInteger(options.parallelSlots) && options.parallelSlots >= 1 && options.parallelSlots <= 16) {
    args.push('--parallel', String(options.parallelSlots));
  }
  if (options.flashAttn && options.flashAttn !== 'default') {
    args.push('--flash-attn', options.flashAttn);
  }
  if (options.kvCacheTypeK && options.kvCacheTypeK !== 'default') {
    args.push('--cache-type-k', options.kvCacheTypeK);
  }
  if (options.kvCacheTypeV && options.kvCacheTypeV !== 'default') {
    args.push('--cache-type-v', options.kvCacheTypeV);
  }
  if (typeof options.batchSize === 'number' && Number.isInteger(options.batchSize) && options.batchSize >= 64 && options.batchSize <= 16384) {
    args.push('--batch-size', String(options.batchSize));
  }
  if (typeof options.ubatchSize === 'number' && Number.isInteger(options.ubatchSize) && options.ubatchSize >= 32 && options.ubatchSize <= 8192) {
    args.push('--ubatch-size', String(options.ubatchSize));
  }
  if (typeof options.threads === 'number' && Number.isInteger(options.threads) && options.threads >= 1 && options.threads <= 256) {
    args.push('--threads', String(options.threads));
  }
  if (options.reasoningFormat && options.reasoningFormat !== 'default') {
    args.push('--reasoning-format', options.reasoningFormat);
  }

  return args;
}

export function validateLlamaCppBackendCompatibility(
  requestedGpuBackend: 'auto' | 'cuda' | 'vulkan' | 'cpu',
  installation: Pick<LlamaCppBinaryCapabilities, 'backend' | 'cudaSupported' | 'vulkanSupported'>,
  executable: string,
): void {
  if (requestedGpuBackend === 'cuda' && installation.backend !== 'unknown' && !installation.cudaSupported) {
    throw new Error(
      `Выбран GPU backend CUDA, но установленный бинарник llama-server (${executable}) собран без поддержки CUDA (${installation.backend.toUpperCase()}). Установите CUDA-сборку в настройках LlamaServer.`,
    );
  }
  if (requestedGpuBackend === 'vulkan' && installation.backend !== 'unknown' && !installation.vulkanSupported) {
    throw new Error(
      `Выбран GPU backend Vulkan, но установленный бинарник llama-server (${executable}) собран без поддержки Vulkan (${installation.backend.toUpperCase()}). Укажите путь к Vulkan-сборке llama-server или переключите GPU backend в настройках LlamaServer.`,
    );
  }
}

function applyGpuTelemetryLine(
  state: LlamaCppGpuRuntimeInfo,
  vramBuffers: Map<string, number>,
  rawLine: string,
  allowUnkeyedSum: boolean,
  unkeyedSumRef: { sum: number; hasSample: boolean },
): void {
  const line = rawLine.trim();
  if (!line) return;

  if (/ggml_cuda_init:\s*found\s+[1-9]\d*\s+CUDA\s+devices?/i.test(line)) {
    state.activeBackend = 'cuda';
  } else if (/ggml_vulkan:\s*Found\s+[1-9]\d*/i.test(line)) {
    if (state.activeBackend === 'unknown' || state.activeBackend === 'cpu') state.activeBackend = 'vulkan';
  } else if (/ggml_metal_init/i.test(line)) {
    if (state.activeBackend === 'unknown' || state.activeBackend === 'cpu') state.activeBackend = 'metal';
  } else if (/ggml_hip_init:\s*found\s+[1-9]\d*/i.test(line)) {
    if (state.activeBackend === 'unknown' || state.activeBackend === 'cpu') state.activeBackend = 'rocm';
  }

  const cudaDeviceMatch = line.match(/^Device\s+\d+:\s*([^,\r\n]+)/i);
  if (cudaDeviceMatch && !state.deviceName) {
    state.deviceName = cudaDeviceMatch[1].trim();
    if (state.activeBackend === 'unknown' || state.activeBackend === 'cpu') state.activeBackend = 'cuda';
  }

  const vulkanIndexedMatch = line.match(/ggml_vulkan:\s*\d+\s*=\s*([^(\r\n]+)/i);
  if (vulkanIndexedMatch && !state.deviceName) {
    state.deviceName = vulkanIndexedMatch[1].trim();
    if (state.activeBackend === 'unknown' || state.activeBackend === 'cpu') state.activeBackend = 'vulkan';
  }

  const usingDeviceMatch = line.match(/\busing\s+device\s+(CUDA|Vulkan|ROCm|HIP|Metal)\d*\s*\(([^)\r\n]+)\)/i);
  if (usingDeviceMatch) {
    const kind = usingDeviceMatch[1].toLowerCase();
    if (!state.deviceName) state.deviceName = usingDeviceMatch[2].trim();
    if (kind === 'cuda') state.activeBackend = 'cuda';
    else if (kind === 'vulkan') state.activeBackend = 'vulkan';
    else if (kind === 'rocm' || kind === 'hip') state.activeBackend = 'rocm';
    else if (kind === 'metal') state.activeBackend = 'metal';
  }

  const assignedDeviceMatch = line.match(/\bassigned\s+to\s+device\s+(CUDA|Vulkan|ROCm|HIP|Metal)\d*/i);
  if (assignedDeviceMatch && (state.activeBackend === 'unknown' || state.activeBackend === 'cpu')) {
    const kind = assignedDeviceMatch[1].toLowerCase();
    if (kind === 'cuda') state.activeBackend = 'cuda';
    else if (kind === 'vulkan') state.activeBackend = 'vulkan';
    else if (kind === 'rocm' || kind === 'hip') state.activeBackend = 'rocm';
    else if (kind === 'metal') state.activeBackend = 'metal';
  }

  const prefixedDeviceMatch = line.match(/^(CUDA|Vulkan|ROCm|HIP|Metal)\d*:\s*([^(\r\n]+)/i);
  if (prefixedDeviceMatch && !state.deviceName) {
    const kind = prefixedDeviceMatch[1].toLowerCase();
    state.deviceName = prefixedDeviceMatch[2].trim();
    if (kind === 'cuda') state.activeBackend = 'cuda';
    else if (kind === 'vulkan') state.activeBackend = 'vulkan';
    else if (kind === 'rocm' || kind === 'hip') state.activeBackend = 'rocm';
    else if (kind === 'metal') state.activeBackend = 'metal';
  }

  const offloadMatch = line.match(/offloaded\s+(\d+)\s*\/\s*(\d+)\s+layers\s+to\s+GPU/i);
  if (offloadMatch) {
    state.offloadedLayers = toNonNegativeSafeIntegerOrNull(Number(offloadMatch[1]));
    state.totalLayers = toNonNegativeSafeIntegerOrNull(Number(offloadMatch[2]));
  }

  const vramMatch = line.match(/((?:CUDA|Vulkan|ROCm|HIP|Metal)\d*)\s+(model|KV|compute|output)\s+buffer\s+size\s*=\s*([\d.]+)\s*MiB/i);
  if (vramMatch) {
    const mb = Number(vramMatch[3]);
    if (Number.isFinite(mb) && mb > 0) {
      if (allowUnkeyedSum) {
        unkeyedSumRef.sum += mb;
        unkeyedSumRef.hasSample = true;
      } else {
        const key = `${vramMatch[1].toUpperCase()}:${vramMatch[2].toLowerCase()}`;
        vramBuffers.set(key, mb);
        let total = 0;
        for (const value of vramBuffers.values()) total += value;
        state.vramAllocatedMb = Number(total.toFixed(1));
      }
      if (state.activeBackend === 'unknown' || state.activeBackend === 'cpu') {
        const dev = vramMatch[1].toLowerCase();
        if (dev.startsWith('cuda')) state.activeBackend = 'cuda';
        else if (dev.startsWith('vulkan')) state.activeBackend = 'vulkan';
        else if (dev.startsWith('rocm') || dev.startsWith('hip')) state.activeBackend = 'rocm';
        else if (dev.startsWith('metal')) state.activeBackend = 'metal';
      }
    }
  }

  if (
    !state.cudaError &&
    /CUDA error|cudaMalloc\s+failed|ggml_cuda_init:.*failed|no CUDA-capable device|out of memory|invalid argument:\s*--n-gpu-layers/i.test(line)
  ) {
    state.cudaError = line.slice(0, 240);
  }
}

export function parseLlamaCppGpuTelemetry(output: string): LlamaCppGpuRuntimeInfo {
  const state: LlamaCppGpuRuntimeInfo = {
    activeBackend: 'unknown',
    deviceName: null,
    offloadedLayers: null,
    totalLayers: null,
    vramAllocatedMb: null,
    cudaError: null,
  };
  const vramBuffers = new Map<string, number>();
  const unkeyedSumRef = { sum: 0, hasSample: false };

  const lines = output.split(/\r?\n/);
  for (const rawLine of lines) {
    applyGpuTelemetryLine(state, vramBuffers, rawLine, true, unkeyedSumRef);
  }

  if (unkeyedSumRef.hasSample) {
    state.vramAllocatedMb = Number(unkeyedSumRef.sum.toFixed(1));
  }
  if (state.offloadedLayers !== null && state.totalLayers !== null && state.totalLayers > 0 && state.offloadedLayers === 0 && state.activeBackend === 'unknown') {
    state.activeBackend = 'cpu';
  }

  return normalizeGpuTelemetrySnapshot(state);
}

function resetLatchedGpuTelemetry(): void {
  stdoutLineRemainder = '';
  stderrLineRemainder = '';
  latchedVramBuffers = new Map<string, number>();
  latchedGpuTelemetry = {
    activeBackend: 'unknown',
    deviceName: null,
    offloadedLayers: null,
    totalLayers: null,
    vramAllocatedMb: null,
    cudaError: null,
  };
}

function finalizeCpuFallbackFlag(): void {
  if (
    latchedGpuTelemetry.offloadedLayers !== null &&
    latchedGpuTelemetry.totalLayers !== null &&
    latchedGpuTelemetry.totalLayers > 0 &&
    latchedGpuTelemetry.offloadedLayers === 0 &&
    latchedGpuTelemetry.activeBackend === 'unknown'
  ) {
    latchedGpuTelemetry.activeBackend = 'cpu';
  }
}

function flushTelemetryRemainders(): void {
  const dummySum = { sum: 0, hasSample: false };
  if (stdoutLineRemainder) {
    applyGpuTelemetryLine(latchedGpuTelemetry, latchedVramBuffers, stdoutLineRemainder, false, dummySum);
    stdoutLineRemainder = '';
  }
  if (stderrLineRemainder) {
    applyGpuTelemetryLine(latchedGpuTelemetry, latchedVramBuffers, stderrLineRemainder, false, dummySum);
    stderrLineRemainder = '';
  }
  finalizeCpuFallbackFlag();
  runtime = {
    ...runtime,
    gpu: { ...latchedGpuTelemetry },
  };
}

function appendOutput(stream: 'stdout' | 'stderr', chunk: unknown): void {
  const text = String(chunk);
  outputTail = (outputTail + text).slice(-8_000);
  const prevRemainder = stream === 'stdout' ? stdoutLineRemainder : stderrLineRemainder;
  const combined = prevRemainder + text;
  const parts = combined.split(/\r?\n/);
  const nextRemainder = parts.pop() ?? '';
  if (stream === 'stdout') {
    stdoutLineRemainder = nextRemainder;
  } else {
    stderrLineRemainder = nextRemainder;
  }
  const dummySum = { sum: 0, hasSample: false };
  for (const line of parts) {
    applyGpuTelemetryLine(latchedGpuTelemetry, latchedVramBuffers, line, false, dummySum);
  }
  finalizeCpuFallbackFlag();
  runtime = {
    ...runtime,
    output: outputTail,
    gpu: { ...latchedGpuTelemetry },
  };
}

function resolveEndpoint(baseUrl: string): { baseUrl: string; healthUrl: string; port: number } {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error('Некорректный Base URL провайдера llama.cpp.');
  }

  if (
    parsed.protocol !== 'http:' ||
    parsed.hostname !== '127.0.0.1' ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error('llama.cpp должен использовать локальный HTTP endpoint на loopback-интерфейсе.');
  }

  if (parsed.pathname.replace(/\/+$/, '') !== '/v1' || parsed.search || parsed.hash) {
    throw new Error('Base URL llama.cpp должен оканчиваться на /v1.');
  }

  const port = parsed.port ? Number(parsed.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Некорректный порт в Base URL llama.cpp.');
  }

  return {
    baseUrl: parsed.toString().replace(/\/+$/, ''),
    healthUrl: `http://127.0.0.1:${port}/health`,
    port,
  };
}

async function probeHealth(healthUrl: string): Promise<Response | null> {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    try {
      await response.body?.cancel();
    } catch {
      // The HTTP status is still useful for detecting an occupied port.
    }
    return response;
  } catch {
    return null;
  }
}

function hasExited(process: ChildProcess): boolean {
  return process.exitCode !== null || process.signalCode !== null;
}

function waitForExit(process: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (hasExited(process)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timeout: NodeJS.Timeout;
    const onExit = () => {
      clearTimeout(timeout);
      resolve(true);
    };
    timeout = setTimeout(() => {
      process.removeListener('exit', onExit);
      resolve(hasExited(process));
    }, timeoutMs);
    process.once('exit', onExit);
  });
}

async function terminateChild(process: ChildProcess): Promise<boolean> {
  if (hasExited(process)) return true;
  process.kill();
  if (await waitForExit(process, 5_000)) return true;
  if (hasExited(process)) return true;
  process.kill('SIGKILL');
  return waitForExit(process, 2_000);
}

function resolveExecutable(binaryPath: string): string {
  const configured = binaryPath.trim();
  if (!configured) throw new Error('Укажите путь к исполняемому файлу llama-server.');

  const isPath = path.isAbsolute(configured) || configured.includes('/') || configured.includes('\\');
  if (!isPath) return configured;

  const resolved = path.resolve(configured);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`Исполняемый файл llama-server не найден: ${resolved}`);
  }
  return resolved;
}

function getSnapshot(): LlamaCppRuntimeSnapshot {
  return {
    ...runtime,
    output: outputTail,
    ...(runtime.gpu ? { gpu: normalizeGpuTelemetrySnapshot(runtime.gpu) } : {}),
  };
}

async function startInternal(signal: AbortSignal, autoStart = false): Promise<LlamaCppRuntimeSnapshot> {
  const models = autoStart ? listLocalModels() : await scanLocalModels();
  const manifest = await readAppSettings();
  const settings = manifest?.settings;
  const provider = autoStart
    ? settings?.freeProviders.find((item) => item.id === settings?.activeProviderId && item.kind === 'llama-cpp')
    : settings?.freeProviders.find((item) => item.kind === 'llama-cpp');
  const selectedModelPath = provider?.selectedModel?.trim();
  const availableModels = models.models.filter((model) =>
    model.status === 'ready'
    && path.extname(model.localPath).toLowerCase() === '.gguf'
    && fs.existsSync(model.localPath),
  );
  const selected = availableModels.find((model) => {
    const relativePath = path.relative(models.modelsDir, model.localPath).split(path.sep).join('/');
    return relativePath === selectedModelPath
      || model.filename === selectedModelPath
      || model.name === selectedModelPath;
  }) ?? (autoStart ? undefined : availableModels.find((model) => model.id === models.activeModelId));

  if (!selected) {
    throw new Error('В папке моделей не найден подходящий GGUF-файл. Проверьте выбор модели в настройках llama.cpp.');
  }
  if (selected.sourceType === 'ollama' || path.extname(selected.localPath).toLowerCase() !== '.gguf') {
    throw new Error('llama.cpp запускает GGUF-файлы. Выбранная модель относится к другому формату или runtime.');
  }
  if (!fs.existsSync(selected.localPath) || !fs.statSync(selected.localPath).isFile()) {
    throw new Error(`Файл GGUF не найден: ${selected.localPath}`);
  }
  const modelFd = fs.openSync(selected.localPath, 'r');
  const magic = Buffer.alloc(4);
  try {
    fs.readSync(modelFd, magic, 0, magic.length, 0);
  } finally {
    fs.closeSync(modelFd);
  }
  if (magic.toString('ascii') !== 'GGUF') {
    throw new Error('Файл выбранной модели не содержит сигнатуру GGUF и не может быть запущен через llama.cpp.');
  }
  const endpoint = resolveEndpoint(provider?.baseUrl?.trim() || DEFAULT_BASE_URL);
  const configuredExecutable = settings?.appSettings?.llamaServerPath?.trim() || 'llama-server';
  const installation = await getLlamaCppInstallationStatus(configuredExecutable);
  if (!installation.installed || !installation.executablePath) {
    throw new Error('llama-server не найден. Укажите путь к бинарнику, установите runtime или загрузите архив в настройках LlamaServer.');
  }
  const executable = resolveExecutable(installation.executablePath);
  if (signal.aborted) throw new Error('Запуск llama-server отменён.');
  const inference = settings?.inferenceSettings;
  const requestedGpuBackend = inference?.gpuBackend ?? 'auto';
  validateLlamaCppBackendCompatibility(requestedGpuBackend, installation, executable);
  const gpuLayers = normalizeConfiguredGpuLayers(inference?.gpuLayers, requestedGpuBackend);
  const requestedContextSize = typeof inference?.contextSize === 'number' && Number.isInteger(inference.contextSize)
    ? inference.contextSize
    : 16384;
  let contextSize = requestedContextSize;
  let launchGpuLayers = gpuLayers;
  if (autoStart) {
    const hardware = await detectHardware();
    const requiredRamGb = Math.max(selected.minRamGb, selected.sizeGb * 1.2 + 1.2);
    const reservedRamGb = 2;
    // Let llama.cpp auto-fit layers to available VRAM. A model larger than VRAM
    // can still run with partial GPU offload; forcing zero layers here disables CUDA.
    const availableContextRamGb = hardware.ram.freeGb - requiredRamGb - reservedRamGb;
    const maxContextSize = Math.floor(availableContextRamGb / 0.25) * 8192;
    if (maxContextSize < 2048) {
      throw new Error(`Автозапуск llama.cpp отменён: недостаточно свободной RAM. Модели требуется около ${requiredRamGb} GB, свободно ${hardware.ram.freeGb} GB; дополнительно резервируется ${reservedRamGb} GB.`);
    }
    contextSize = Math.min(requestedContextSize, maxContextSize);
  }
  const optimization = normalizeLlamaOptimizationSettings(settings?.llamaOptimization);
  const args = buildLlamaCppArgs({
    modelPath: selected.localPath,
    port: endpoint.port,
    gpuLayers: launchGpuLayers,
    contextSize,
    parallelSlots: optimization.parallelSlots,
    flashAttn: optimization.flashAttn,
    kvCacheTypeK: optimization.kvCacheTypeK,
    kvCacheTypeV: optimization.kvCacheTypeV,
    batchSize: optimization.batchSize,
    ubatchSize: optimization.ubatchSize,
    threads: optimization.threads,
    reasoningFormat: optimization.reasoningFormat,
  });

  const occupied = await probeHealth(endpoint.healthUrl);
  if (occupied) {
    throw new Error(`Порт ${endpoint.port} уже отвечает по HTTP. Остановка чужого процесса запрещена; проверьте локальный endpoint.`);
  }

  outputTail = '';
  resetLatchedGpuTelemetry();
  runtime = {
    status: 'loading',
    pid: null,
    modelId: selected.id,
    modelPath: selected.localPath,
    baseUrl: endpoint.baseUrl,
    error: null,
    output: '',
    requestedGpuBackend,
    requestedGpuLayers: launchGpuLayers,
    requestedOptimization: {
      parallelSlots: optimization.parallelSlots,
      flashAttn: optimization.flashAttn,
      kvCacheTypeK: optimization.kvCacheTypeK,
      kvCacheTypeV: optimization.kvCacheTypeV,
      batchSize: optimization.batchSize,
      ubatchSize: optimization.ubatchSize,
      threads: optimization.threads,
      reasoningFormat: optimization.reasoningFormat,
    },
    requestedArgs: [
      '--host', '127.0.0.1',
      '--port', String(endpoint.port),
      '--n-gpu-layers', launchGpuLayers === null ? 'auto' : String(launchGpuLayers),
      '--ctx-size', String(contextSize),
      ...previewLlamaOptimizationArgs(optimization),
    ],
    installedBackend: installation.backend,
    gpu: { ...latchedGpuTelemetry },
  };

  const executableHasDir = executable.includes('/') || executable.includes('\\') || path.isAbsolute(executable);
  const executableDir = executableHasDir ? path.dirname(path.resolve(executable)) : '';
  const spawnEnv: NodeJS.ProcessEnv = executableDir
    ? {
        ...process.env,
        PATH: [executableDir, process.env.PATH || ''].filter(Boolean).join(path.delimiter),
        ...(process.platform === 'linux'
          ? { LD_LIBRARY_PATH: [executableDir, process.env.LD_LIBRARY_PATH || ''].filter(Boolean).join(path.delimiter) }
          : {}),
        ...(process.platform === 'darwin'
          ? { DYLD_LIBRARY_PATH: [executableDir, process.env.DYLD_LIBRARY_PATH || ''].filter(Boolean).join(path.delimiter) }
          : {}),
      }
    : process.env;

  const spawned = spawn(executable, args, {
    cwd: executableDir || path.dirname(selected.localPath),
    env: spawnEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child = spawned;
  runtime = { ...runtime, pid: spawned.pid ?? null };

  let spawnError: Error | null = null;
  spawned.stdout?.on('data', (chunk) => appendOutput('stdout', chunk));
  spawned.stderr?.on('data', (chunk) => appendOutput('stderr', chunk));
  spawned.on('error', (error) => {
    spawnError = error;
    if (spawned.pid === undefined && child === spawned) child = null;
  });
  spawned.on('exit', (code, signal) => {
    if (child !== spawned) return;
    child = null;
    flushTelemetryRemainders();
    runtime = {
      ...runtime,
      status: stopping ? 'stopped' : 'error',
      pid: null,
      error: stopping ? null : `llama-server завершился (код: ${code ?? '—'}, сигнал: ${signal ?? '—'}).${outputTail ? `\n${outputTail.slice(-2_000)}` : ''}`,
      output: outputTail,
      gpu: { ...latchedGpuTelemetry },
    };
  });

  try {
    const startupDeadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < startupDeadline) {
      if (signal.aborted) throw new Error('Запуск llama-server отменён.');
      if (spawnError) throw spawnError;
      if (spawned.exitCode !== null || spawned.signalCode !== null) {
        throw new Error(runtime.error || 'Процесс llama-server завершился до готовности API.');
      }
      const health = await probeHealth(endpoint.healthUrl);
      if (health?.ok) {
        flushTelemetryRemainders();
        runtime = { ...runtime, status: 'ready', error: null, gpu: { ...latchedGpuTelemetry } };
        return getSnapshot();
      }
      const remainingMs = startupDeadline - Date.now();
      if (remainingMs > 0) await delay(Math.min(500, remainingMs));
    }
    throw new Error(`llama-server не стал готов за ${Math.round(START_TIMEOUT_MS / 1000)} секунд.`);
  } catch (error) {
    if (child === spawned) {
      stopping = true;
      const exited = await terminateChild(spawned);
      stopping = false;
      if (exited && child === spawned) child = null;
    }
    const message = error instanceof Error ? error.message : 'Не удалось запустить llama-server.';
    runtime = { ...runtime, status: 'error', pid: null, error: outputTail ? `${message}\n${outputTail.slice(-2_000)}` : message };
    throw new Error(runtime.error ?? message);
  }
}

export function getLlamaCppStatus(): LlamaCppRuntimeSnapshot {
  return getSnapshot();
}

function startLlamaCppServerInternal(autoStart: boolean): Promise<LlamaCppRuntimeSnapshot> {
  if (runtime.status === 'ready' && child && !hasExited(child)) {
    return Promise.resolve(getSnapshot());
  }
  if (startPromise) return startPromise;
  if (child && !hasExited(child)) {
    return Promise.reject(new Error('Процесс llama-server уже работает; дождитесь его остановки.'));
  }

  const controller = new AbortController();
  startCancellation = controller;
  startPromise = startInternal(controller.signal, autoStart).catch((error) => {
    const message = error instanceof Error ? error.message : 'Не удалось запустить llama-server.';
    runtime = { ...runtime, status: 'error', pid: child?.pid ?? null, error: message };
    throw error;
  }).finally(() => {
    startPromise = null;
    if (startCancellation === controller) startCancellation = null;
  });
  return startPromise;
}

export function startLlamaCppServer(): Promise<LlamaCppRuntimeSnapshot> {
  return startLlamaCppServerInternal(false);
}

export async function autoStartLlamaCppServer(): Promise<LlamaCppRuntimeSnapshot | null> {
  const manifest = await readAppSettings();
  const settings = manifest?.settings;
  const provider = settings?.freeProviders.find((item) => item.id === settings?.activeProviderId);
  const selectedModelPath = provider?.kind === 'llama-cpp' && provider.enabled !== false ? provider.selectedModel?.trim() : '';
  if (!selectedModelPath) return null;

  const models = listLocalModels();
  const selected = models.models.find((model) => {
    if (model.id !== models.activeModelId || model.status !== 'ready' || model.sourceType === 'ollama' ||
      path.extname(model.localPath).toLowerCase() !== '.gguf') return false;
    const relativePath = path.relative(models.modelsDir, model.localPath).split(path.sep).join('/');
    return relativePath === selectedModelPath || model.filename === selectedModelPath || model.name === selectedModelPath;
  });
  if (!selected) return null;

  const relativePath = path.relative(models.modelsDir, selected.localPath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath) ||
    !fs.existsSync(selected.localPath) || !fs.statSync(selected.localPath).isFile()) return null;

  return startLlamaCppServerInternal(true);
}

export async function stopLlamaCppServer(): Promise<LlamaCppRuntimeSnapshot> {
  if (startCancellation) {
    startCancellation.abort();
    try {
      await startPromise;
    } catch {
      // A cancelled startup is an expected path when the user stops the runtime.
    }
  }

  const current = child;
  if (!current) {
    stopping = false;
    runtime = { ...runtime, status: 'stopped', pid: null, error: null };
    return getSnapshot();
  }

  stopping = true;
  const exited = await terminateChild(current);
  stopping = false;
  if (!exited) {
    const error = 'Не удалось подтвердить остановку процесса llama-server.';
    runtime = { ...runtime, status: 'error', error };
    throw new Error(error);
  }

  if (child === current) child = null;
  runtime = { ...runtime, status: 'stopped', pid: null, error: null };
  return getSnapshot();
}
