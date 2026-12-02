// Browser microphone capture (16kHz mono PCM WAV) and neural TTS audio playback.
// Intentionally does NOT fall back to window.speechSynthesis (Windows SAPI).

export interface MicCaptureSession {
  stop: () => Promise<Blob>;
  cancel: () => void;
}

const TARGET_SAMPLE_RATE = 16000;

function downsampleBuffer(buffer: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (inputRate === outputRate) return buffer;
  if (inputRate < outputRate) return buffer;
  const ratio = inputRate / outputRate;
  const newLength = Math.max(1, Math.round(buffer.length / ratio));
  const result = new Float32Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.min(buffer.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += buffer[i];
      count++;
    }
    result[offsetResult] = count > 0 ? accum / count : 0;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function encodeWav16BitPcm(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export function mapMicrophoneError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Доступ к микрофону отклонён браузером или системой. Разрешите использование микрофона.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Микрофон не обнаружен. Подключите устройство ввода звука.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Микрофон занят другим приложением или недоступен.';
  }
  if (msg) return msg;
  return 'Не удалось запустить запись с микрофона.';
}

export async function startMicCapture(options?: {
  onLevel?: (level: number) => void;
}): Promise<MicCaptureSession> {
  if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('В текущей среде браузера/iframe запись с микрофона недоступна (MediaDevices API отсутствует).');
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    throw new Error(mapMicrophoneError(err));
  }

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('Web Audio API не поддерживается в этом окружении.');
  }

  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => undefined);
  }

  const source = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 512;

  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  const chunks: Float32Array[] = [];
  let totalSamples = 0;
  let closed = false;

  processor.onaudioprocess = (event) => {
    if (closed) return;
    const channelData = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(channelData.length);
    copy.set(channelData);
    chunks.push(copy);
    totalSamples += copy.length;
  };

  source.connect(analyser);
  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  let rafId = 0;
  const freqData = new Uint8Array(analyser.frequencyBinCount);
  const tickLevel = () => {
    if (closed) return;
    analyser.getByteTimeDomainData(freqData);
    let sumSq = 0;
    for (let i = 0; i < freqData.length; i++) {
      const norm = (freqData[i] - 128) / 128;
      sumSq += norm * norm;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, freqData.length));
    const normalized = Math.min(1, Number((rms * 4.2).toFixed(3)));
    options?.onLevel?.(normalized);
    rafId = window.requestAnimationFrame(tickLevel);
  };
  rafId = window.requestAnimationFrame(tickLevel);

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    if (rafId) window.cancelAnimationFrame(rafId);
    options?.onLevel?.(0);
    try {
      processor.disconnect();
      analyser.disconnect();
      source.disconnect();
      silentGain.disconnect();
    } catch {
      // ignore disconnect issues
    }
    stream.getTracks().forEach((t) => t.stop());
    if (audioCtx.state !== 'closed') {
      await audioCtx.close().catch(() => undefined);
    }
  };

  return {
    stop: async () => {
      const inputRate = audioCtx.sampleRate || 48000;
      await cleanup();
      const merged = new Float32Array(totalSamples);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      const downsampled = downsampleBuffer(merged, inputRate, Math.min(inputRate, TARGET_SAMPLE_RATE));
      return encodeWav16BitPcm(downsampled, Math.min(inputRate, TARGET_SAMPLE_RATE));
    },
    cancel: () => {
      void cleanup();
    },
  };
}

let activeAudioEl: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let activePlaybackAbort: (() => void) | null = null;

export function stopVoicePlayback(): void {
  if (activePlaybackAbort) {
    const abortFn = activePlaybackAbort;
    activePlaybackAbort = null;
    abortFn();
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.src = '';
    } catch {
      // ignore
    }
    activeAudioEl = null;
  }
  if (activeAudioUrl) {
    URL.revokeObjectURL(activeAudioUrl);
    activeAudioUrl = null;
  }
}

export function playAudioBlob(blob: Blob): Promise<void> {
  stopVoicePlayback();
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    activeAudioEl = audio;
    activeAudioUrl = url;

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      activePlaybackAbort = null;
      if (activeAudioEl === audio) activeAudioEl = null;
      if (activeAudioUrl === url) {
        URL.revokeObjectURL(url);
        activeAudioUrl = null;
      }
      if (err) reject(err);
      else resolve();
    };

    activePlaybackAbort = () => finish();
    audio.onended = () => finish();
    audio.onerror = () => finish(new Error('Не удалось воспроизвести синтезированную речь.'));

    void audio.play().catch((err) => {
      finish(err instanceof Error ? err : new Error('Воспроизведение аудио заблокировано браузером.'));
    });
  });
}
