import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cpu,
  Database,
  Gauge,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Zap,
} from 'lucide-react';
import {
  LLAMA_OPTIMIZATION_PRESETS,
  previewLlamaOptimizationArgs,
  type LlamaFlashAttnMode,
  type LlamaKvCacheType,
  type LlamaOptimizationSettings,
  type LlamaReasoningFormat,
} from '../../../shared/contracts/llamaOptimization';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

interface LlamaOptimizationSettingsViewProps {
  onForceRefreshChecks?: () => Promise<void>;
}

const sectionClassName =
  'space-y-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/40';
const labelClassName = 'block text-xs text-zinc-600 dark:text-zinc-400 mb-1';
const hintClassName = 'mt-1 text-[10px] leading-4 text-zinc-500 dark:text-zinc-400';

const ToggleRow: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  title: string;
  description: string;
  impact?: 'high' | 'medium';
}> = ({ checked, onChange, title, description, impact }) => (
  <label className="flex items-start gap-2.5 rounded-lg border border-zinc-200/80 bg-white px-3 py-2.5 cursor-pointer hover:bg-zinc-50/80 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:bg-zinc-900">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 accent-blue-600 rounded shrink-0"
    />
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-zinc-900 dark:text-zinc-100">
        <span>{title}</span>
        {impact === 'high' && (
          <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 dark:text-emerald-300">
            Сильный эффект
          </span>
        )}
        {impact === 'medium' && (
          <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-blue-700 dark:text-blue-300">
            Средний эффект
          </span>
        )}
      </div>
      <p className="mt-0.5 text-[10px] leading-4 text-zinc-500 dark:text-zinc-400">{description}</p>
    </div>
  </label>
);

export const LlamaOptimizationSettingsView: React.FC<LlamaOptimizationSettingsViewProps> = ({
  onForceRefreshChecks,
}) => {
  const {
    uiStyle,
    inferenceSettings,
    llamaOptimization,
    updateLlamaOptimization,
    resetLlamaOptimization,
    applyLlamaOptimizationAndRestartIfNeeded,
    saveSettings,
    llamaGpuInfo,
    serverStatus,
    hardwareProfile,
  } = useOneCoreStore();

  const tokens = getPageUiTokens(uiStyle);
  const inputClassName = cn(
    'w-full h-9 px-2.5 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-blue-500 disabled:opacity-50',
    tokens.inputRadius,
  );

  const [applying, setApplying] = useState(false);
  const [refreshingChecks, setRefreshingChecks] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const launchArgsPreview = useMemo(() => {
    const base = [
      '--host', '127.0.0.1',
      '--n-gpu-layers', inferenceSettings.gpuBackend === 'cpu' ? '0' : String(inferenceSettings.gpuLayers ?? 'auto'),
      '--ctx-size', String(inferenceSettings.contextSize),
    ];
    return [...base, ...previewLlamaOptimizationArgs(llamaOptimization)].join(' ');
  }, [inferenceSettings.contextSize, inferenceSettings.gpuBackend, inferenceSettings.gpuLayers, llamaOptimization]);

  const isCpuFallback =
    llamaGpuInfo?.activeBackend === 'cpu' ||
    (llamaGpuInfo?.offloadedLayers === 0 && (llamaGpuInfo?.totalLayers ?? 0) > 0);
  const isPartialOffload =
    llamaGpuInfo?.offloadedLayers !== null &&
    llamaGpuInfo?.offloadedLayers !== undefined &&
    llamaGpuInfo?.totalLayers !== null &&
    llamaGpuInfo?.totalLayers !== undefined &&
    llamaGpuInfo.totalLayers > 0 &&
    llamaGpuInfo.offloadedLayers > 0 &&
    llamaGpuInfo.offloadedLayers < llamaGpuInfo.totalLayers;
  const kvQuantizedWithoutFa =
    llamaOptimization.flashAttn === 'off' &&
    (llamaOptimization.kvCacheTypeK !== 'default' && llamaOptimization.kvCacheTypeK !== 'f16' ||
      llamaOptimization.kvCacheTypeV !== 'default' && llamaOptimization.kvCacheTypeV !== 'f16');

  const updateNumberOrNull = (
    key: keyof LlamaOptimizationSettings,
    raw: string,
    min: number,
    max: number,
  ) => {
    if (!raw.trim()) {
      updateLlamaOptimization({ [key]: null } as Partial<LlamaOptimizationSettings>);
      return;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      updateLlamaOptimization({
        [key]: Math.max(min, Math.min(max, Math.round(parsed))),
      } as Partial<LlamaOptimizationSettings>);
    }
  };

  const handleSaveOnly = async () => {
    setApplying(true);
    setNotice(null);
    const res = await saveSettings();
    setApplying(false);
    if (!res.ok) {
      setNotice({ kind: 'error', text: res.error || 'Не удалось сохранить настройки оптимизации.' });
      return;
    }
    setNotice({
      kind: 'success',
      text: 'Настройки сохранены. Изменения запросов, промпта и I/O применяются сразу; флаги запуска — при следующем запуске llama-server.',
    });
  };

  const handleApplyAndRestart = async () => {
    setApplying(true);
    setNotice(null);
    const res = await applyLlamaOptimizationAndRestartIfNeeded(undefined, { forceRestart: true });
    setApplying(false);
    if (!res.ok) {
      setNotice({ kind: 'error', text: res.error || 'Не удалось применить настройки оптимизации.' });
      return;
    }
    setNotice({
      kind: 'success',
      text: res.restarted
        ? 'Настройки сохранены, llama-server перезапущен с новыми флагами запуска.'
        : 'Настройки сохранены и будут использованы при следующем запуске llama-server.',
    });
    if (onForceRefreshChecks) {
      await onForceRefreshChecks();
    }
  };

  const applyPreset = (presetKey: keyof typeof LLAMA_OPTIMIZATION_PRESETS) => {
    updateLlamaOptimization(LLAMA_OPTIMIZATION_PRESETS[presetKey].patch);
    setNotice({
      kind: 'success',
      text: `Применён профиль «${LLAMA_OPTIMIZATION_PRESETS[presetKey].label}». Нажмите «Сохранить», чтобы зафиксировать настройки.`,
    });
  };

  const handleForceRefresh = async () => {
    if (!onForceRefreshChecks) return;
    setRefreshingChecks(true);
    try {
      await onForceRefreshChecks();
      setNotice({ kind: 'success', text: 'Кэш проверки llama-server принудительно обновлён.' });
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Не удалось обновить состояние llama-server.',
      });
    } finally {
      setRefreshingChecks(false);
    }
  };

  return (
    <div className={cn('p-5 border space-y-5', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
            <Gauge className="h-4 w-4 text-blue-500" />
            Оптимизация скорости и отклика llama-server
          </h2>
          <p className="mt-1 max-w-2xl text-[11px] leading-5 text-zinc-500 dark:text-zinc-400">
            Все параметры, выявленные в аудите: флаги запуска, кэширование промпта, reasoning-модели,
            тайм-ауты, размер системного промпта, маршрутизация и устранение лишнего дискового I/O.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={applying}
            onClick={() => {
              resetLlamaOptimization();
              setNotice({ kind: 'success', text: 'Восстановлены значения по умолчанию (профиль «Баланс»). Нажмите «Сохранить».' });
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            По умолчанию
          </button>
          <button
            type="button"
            disabled={applying}
            onClick={() => void handleSaveOnly()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800 whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5" />
            Сохранить
          </button>
          <button
            type="button"
            disabled={applying}
            onClick={() => void handleApplyAndRestart()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', applying && 'animate-spin')} />
            {serverStatus === 'ready' || serverStatus === 'loading'
              ? 'Сохранить и перезапустить'
              : 'Сохранить флаги'}
          </button>
        </div>
      </div>

      {notice && (
        <p
          role="status"
          className={cn(
            'rounded-lg border px-3 py-2 text-xs',
            notice.kind === 'error'
              ? 'border-rose-500/30 bg-rose-500/5 text-rose-700 dark:text-rose-300'
              : 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300',
          )}
        >
          {notice.text}
        </p>
      )}

      {llamaOptimization.warnOnCpuOrPartialOffload && serverStatus !== 'stopped' && (isCpuFallback || isPartialOffload) && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-0.5">
            <div className="font-semibold">
              {isCpuFallback
                ? 'Обнаружена работа на CPU (0 слоёв на GPU)'
                : `Частичный offload на GPU: ${llamaGpuInfo?.offloadedLayers}/${llamaGpuInfo?.totalLayers} слоёв`}
            </div>
            <p className="text-[11px] leading-4">
              {isCpuFallback
                ? 'Генерация и обработка промпта на CPU значительно медленнее. Проверьте GPU-сборку llama-server и настройки VRAM.'
                : 'Часть слоёв модели выгружена в RAM/CPU. Уменьшите контекст (--ctx-size), задайте 1 слот (--parallel 1) или включите квантизацию KV-кэша (q8_0), чтобы освободить VRAM.'}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {(Object.keys(LLAMA_OPTIMIZATION_PRESETS) as Array<keyof typeof LLAMA_OPTIMIZATION_PRESETS>).map((key) => {
          const preset = LLAMA_OPTIMIZATION_PRESETS[key];
          return (
            <button
              key={key}
              type="button"
              onClick={() => applyPreset(key)}
              className="flex flex-col items-start gap-1 rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-left transition hover:border-blue-400 hover:bg-blue-50/40 dark:border-zinc-800 dark:bg-zinc-900/60 dark:hover:border-blue-700 dark:hover:bg-blue-950/20"
            >
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                <Zap className={cn('h-3.5 w-3.5', key === 'speed' ? 'text-emerald-500' : key === 'balanced' ? 'text-blue-500' : 'text-zinc-500')} />
                {preset.label}
              </span>
              <span className="text-[10px] leading-4 text-zinc-500 dark:text-zinc-400">
                {preset.description}
              </span>
            </button>
          );
        })}
      </div>

      {/* 1. CLI launch arguments */}
      <section className={sectionClassName}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-blue-500" />
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              1. Параметры запуска llama-server (CLI)
            </h3>
          </div>
          {hardwareProfile && (
            <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
              CPU: {hardwareProfile.cpu.cores} ядер · RAM: {hardwareProfile.ram.freeGb}/{hardwareProfile.ram.totalGb} GB · VRAM: {hardwareProfile.freeVramGb}/{hardwareProfile.totalVramGb} GB
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className={labelClassName}>Параллельные слоты (--parallel)</label>
            <input
              type="number"
              min={1}
              max={16}
              step={1}
              placeholder="По умолчанию"
              value={llamaOptimization.parallelSlots ?? ''}
              onChange={(e) => updateNumberOrNull('parallelSlots', e.target.value, 1, 16)}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>1 слот экономит VRAM и ускоряет работу для одного пользователя.</p>
          </div>

          <div>
            <label className={labelClassName}>Flash Attention (--flash-attn)</label>
            <select
              value={llamaOptimization.flashAttn}
              onChange={(e) => updateLlamaOptimization({ flashAttn: e.target.value as LlamaFlashAttnMode })}
              className={inputClassName}
            >
              <option value="default">Не передавать (совместимость)</option>
              <option value="auto">auto (рекомендуется в новых сборках)</option>
              <option value="on">on (принудительно включить)</option>
              <option value="off">off (отключить)</option>
            </select>
            <p className={hintClassName}>Ускоряет attention и снижает расход VRAM на длинном контексте.</p>
          </div>

          <div>
            <label className={labelClassName}>KV-кэш K (--cache-type-k)</label>
            <select
              value={llamaOptimization.kvCacheTypeK}
              onChange={(e) => updateLlamaOptimization({ kvCacheTypeK: e.target.value as LlamaKvCacheType })}
              className={inputClassName}
            >
              <option value="default">По умолчанию</option>
              <option value="f16">f16 (макс. точность)</option>
              <option value="q8_0">q8_0 (баланс VRAM/качества)</option>
              <option value="q4_0">q4_0 (мин. VRAM)</option>
            </select>
            <p className={hintClassName}>Квантизация K-кэша уменьшает объём VRAM для контекста.</p>
          </div>

          <div>
            <label className={labelClassName}>KV-кэш V (--cache-type-v)</label>
            <select
              value={llamaOptimization.kvCacheTypeV}
              onChange={(e) => updateLlamaOptimization({ kvCacheTypeV: e.target.value as LlamaKvCacheType })}
              className={inputClassName}
            >
              <option value="default">По умолчанию</option>
              <option value="f16">f16 (макс. точность)</option>
              <option value="q8_0">q8_0 (баланс VRAM/качества)</option>
              <option value="q4_0">q4_0 (мин. VRAM)</option>
            </select>
            <p className={hintClassName}>В большинстве сборок требует включённого Flash Attention.</p>
          </div>

          <div>
            <label className={labelClassName}>Batch size (--batch-size)</label>
            <input
              type="number"
              min={64}
              max={16384}
              step={64}
              placeholder="По умолчанию"
              value={llamaOptimization.batchSize ?? ''}
              onChange={(e) => updateNumberOrNull('batchSize', e.target.value, 64, 16384)}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Размер логического батча prefill (например, 512–2048).</p>
          </div>

          <div>
            <label className={labelClassName}>Micro-batch (--ubatch-size)</label>
            <input
              type="number"
              min={32}
              max={8192}
              step={32}
              placeholder="По умолчанию"
              value={llamaOptimization.ubatchSize ?? ''}
              onChange={(e) => updateNumberOrNull('ubatchSize', e.target.value, 32, 8192)}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Физический батч для GPU/CPU (обычно 256–512).</p>
          </div>

          <div>
            <label className={labelClassName}>Потоки CPU (--threads)</label>
            <input
              type="number"
              min={1}
              max={256}
              step={1}
              placeholder="Авто"
              value={llamaOptimization.threads ?? ''}
              onChange={(e) => updateNumberOrNull('threads', e.target.value, 1, 256)}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Пусто — автоматический подбор llama-server.</p>
          </div>

          <div>
            <label className={labelClassName}>Reasoning (--reasoning-format)</label>
            <select
              value={llamaOptimization.reasoningFormat}
              onChange={(e) => updateLlamaOptimization({ reasoningFormat: e.target.value as LlamaReasoningFormat })}
              className={inputClassName}
            >
              <option value="default">По умолчанию</option>
              <option value="none">none (без выделения thinking)</option>
              <option value="deepseek">deepseek (reasoning_content)</option>
            </select>
            <p className={hintClassName}>Для Qwen3/DeepSeek-моделей с блоком рассуждений.</p>
          </div>
        </div>

        {kvQuantizedWithoutFa && (
          <p className="text-[11px] text-amber-700 dark:text-amber-300" role="alert">
            Квантизация KV-кэша (q8_0/q4_0) выбрана при отключённом Flash Attention — некоторые сборки llama-server не запустятся с такой комбинацией. Рекомендуется выбрать «auto» или «on».
          </p>
        )}

        <div className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
          <div className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Предпросмотр флагов запуска</div>
          <code className="mt-1 block break-all font-mono text-[11px] text-zinc-900 dark:text-zinc-100">
            llama-server --model &lt;model.gguf&gt; {launchArgsPreview}
          </code>
        </div>
      </section>

      {/* 2. Request & generation settings */}
      <section className={sectionClassName}>
        <div className="flex items-center gap-2">
          <Sliders className="h-4 w-4 text-blue-500" />
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            2. Генерация, тайм-ауты и запросы
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <ToggleRow
            checked={llamaOptimization.cachePrompt}
            onChange={(cachePrompt) => updateLlamaOptimization({ cachePrompt })}
            title="Переиспользовать KV-кэш промпта (cache_prompt: true)"
            description="Ускоряет повторные раунды и сообщения за счёт кэширования неизменённого системного префикса."
            impact="high"
          />
          <ToggleRow
            checked={llamaOptimization.disableThinking}
            onChange={(disableThinking) => updateLlamaOptimization({ disableThinking })}
            title="Отключать режим thinking (enable_thinking: false)"
            description="Передаёт chat_template_kwargs для Qwen3/reasoning-моделей — значительно сокращает задержку до ответа."
            impact="high"
          />
          <ToggleRow
            checked={llamaOptimization.showReasoningProgress}
            onChange={(showReasoningProgress) => updateLlamaOptimization({ showReasoningProgress })}
            title="Учитывать reasoning_content в потоке"
            description="Фиксирует TTFT и не даёт потоку выглядеть зависшим, пока модель генерирует скрытые рассуждения."
          />
          <ToggleRow
            checked={llamaOptimization.enableFallbackOnTimeout}
            onChange={(enableFallbackOnTimeout) => updateLlamaOptimization({ enableFallbackOnTimeout })}
            title="Переключаться на fallback при тайм-ауте"
            description="Если выключено, тайм-аут локального llama-server сразу завершается ошибкой вместо ожидания другого провайдера."
          />
          <ToggleRow
            checked={llamaOptimization.sampleSlotsPerRequest}
            onChange={(sampleSlotsPerRequest) => updateLlamaOptimization({ sampleSlotsPerRequest })}
            title="Опрашивать /slots до и после каждого запроса"
            description="Отключайте для ускорения: каждый опрос добавляет 2 лишних HTTP-вызова к llama-server на каждый ответ."
          />
          <ToggleRow
            checked={llamaOptimization.antiLoopEnabled}
            onChange={(antiLoopEnabled) => updateLlamaOptimization({ antiLoopEnabled })}
            title="Защита от зацикливания ответа (anti-loop)"
            description="Определяет повторяющиеся абзацы/строки в ответе llama-server, останавливает генерацию и убирает повторы."
            impact="high"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className={labelClassName}>repeat_penalty</label>
            <input
              type="number"
              min={1}
              max={2}
              step={0.02}
              value={llamaOptimization.repeatPenalty}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ repeatPenalty: Math.round(Math.max(1, Math.min(2, parsed)) * 1000) / 1000 });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>1.0 — выключено. 1.08–1.15 надёжно убирает повторы строк и фраз.</p>
          </div>
          <div>
            <label className={labelClassName}>repeat_last_n</label>
            <input
              type="number"
              min={0}
              max={2048}
              step={32}
              value={llamaOptimization.repeatLastN}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ repeatLastN: Math.max(0, Math.min(2048, Math.round(parsed))) });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Окно токенов для штрафа за повторы (0 — выключено, обычно 128–512).</p>
          </div>
          <div>
            <label className={labelClassName}>presence_penalty</label>
            <input
              type="number"
              min={0}
              max={2}
              step={0.05}
              value={llamaOptimization.presencePenalty}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ presencePenalty: Math.round(Math.max(0, Math.min(2, parsed)) * 1000) / 1000 });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Штраф за повторное появление уже использованных токенов (рекомендуется 0.1–0.2).</p>
          </div>
          <div>
            <label className={labelClassName}>frequency_penalty</label>
            <input
              type="number"
              min={0}
              max={2}
              step={0.05}
              value={llamaOptimization.frequencyPenalty}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ frequencyPenalty: Math.round(Math.max(0, Math.min(2, parsed)) * 1000) / 1000 });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Нарастающий штраф за частые повторы (рекомендуется 0.05–0.15).</p>
          </div>
          <div>
            <label className={labelClassName}>top_p</label>
            <input
              type="number"
              min={0.1}
              max={1}
              step={0.05}
              placeholder="По умолчанию"
              value={llamaOptimization.topP ?? ''}
              onChange={(e) => {
                if (!e.target.value.trim()) {
                  updateLlamaOptimization({ topP: null });
                  return;
                }
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ topP: Math.round(Math.max(0.1, Math.min(1, parsed)) * 1000) / 1000 });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Ограничивает выбор токенов ядром вероятности (обычно 0.9).</p>
          </div>
          <div>
            <label className={labelClassName}>min_p</label>
            <input
              type="number"
              min={0}
              max={0.5}
              step={0.01}
              placeholder="Выключено"
              value={llamaOptimization.minP ?? ''}
              onChange={(e) => {
                if (!e.target.value.trim()) {
                  updateLlamaOptimization({ minP: null });
                  return;
                }
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ minP: Math.round(Math.max(0, Math.min(0.5, parsed)) * 1000) / 1000 });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Отсекает маловероятные токены (0 — выключено, обычно 0.05).</p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className={labelClassName}>Лимит max_tokens для llama-server</label>
            <input
              type="number"
              min={128}
              max={65536}
              step={128}
              placeholder="Без ограничения"
              value={llamaOptimization.maxOutputTokensCap ?? ''}
              onChange={(e) => updateNumberOrNull('maxOutputTokensCap', e.target.value, 128, 65536)}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Ограничивает завышенный max_tokens в агентском цикле и субагентах (рекомендуется 1024–2048).</p>
          </div>
          <div>
            <label className={labelClassName}>Тайм-аут локального запроса (мс)</label>
            <input
              type="number"
              min={5000}
              max={600000}
              step={5000}
              value={llamaOptimization.requestTimeoutMs}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ requestTimeoutMs: Math.max(5000, Math.min(600_000, Math.round(parsed))) });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>Отдельный тайм-аут для llama-server вместо общего облачного (30 с).</p>
          </div>
        </div>
      </section>

      {/* 3. Prompt, context & routing */}
      <section className={sectionClassName}>
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-blue-500" />
          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            3. Контекст, системный промпт и маршрутизация
          </h3>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <ToggleRow
            checked={llamaOptimization.compactPromptForLocal}
            onChange={(compactPromptForLocal) => updateLlamaOptimization({ compactPromptForLocal })}
            title="Компактный системный промпт для локальных моделей"
            description="Сокращает длинные регламенты, список файлов (50 → 20), задачи (15 → 5) и фрагменты памяти (800 → 300 симв.)."
            impact="high"
          />
          <ToggleRow
            checked={llamaOptimization.preferDirectChatForGeneralQuestions}
            onChange={(preferDirectChatForGeneralQuestions) => updateLlamaOptimization({ preferDirectChatForGeneralQuestions })}
            title="Прямой чат для обычных вопросов"
            description="Направляет сообщения без явного запроса к проекту/файлам в быстрый /api/providers/chat без схем инструментов."
            impact="high"
          />
          <ToggleRow
            checked={llamaOptimization.skipMandatoryResearcherSubagent}
            onChange={(skipMandatoryResearcherSubagent) => updateLlamaOptimization({ skipMandatoryResearcherSubagent })}
            title="Не требовать обязательного субагента-исследователя"
            description="Убирает инструкцию запускать отдельный не-потоковый цикл субагента researcher перед чтением файлов."
            impact="high"
          />
          <ToggleRow
            checked={llamaOptimization.includeSkillsInLocalPrompt}
            onChange={(includeSkillsInLocalPrompt) => updateLlamaOptimization({ includeSkillsInLocalPrompt })}
            title="Передавать полный текст навыков в локальный промпт"
            description="Отключено по умолчанию: включённые навыки могут добавлять тысячи токенов к каждому раунду prefill."
          />
          <ToggleRow
            checked={llamaOptimization.includeKnowledgeCatalogInLocalPrompt}
            onChange={(includeKnowledgeCatalogInLocalPrompt) => updateLlamaOptimization({ includeKnowledgeCatalogInLocalPrompt })}
            title="Включать каталог знаний и регламенты (coordinator/team)"
            description="Отключение убирает большой JSON каталога и тексты процедур из системного промпта для локального llama-server."
          />
        </div>
      </section>

      {/* 4. Backend & I/O performance */}
      <section className={sectionClassName}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-blue-500" />
            <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              4. Производительность backend и I/O
            </h3>
          </div>
          {onForceRefreshChecks && (
            <button
              type="button"
              disabled={refreshingChecks}
              onClick={() => void handleForceRefresh()}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 whitespace-nowrap"
            >
              <RefreshCw className={cn('h-3 w-3', refreshingChecks && 'animate-spin')} />
              Обновить кэш проверки
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <ToggleRow
            checked={llamaOptimization.persistStreamDeltasToHub}
            onChange={(persistStreamDeltasToHub) => updateLlamaOptimization({ persistStreamDeltasToHub })}
            title="Записывать каждый токен (content-delta) в HUB"
            description="Критично: при включении каждый токен отправляет HTTP RPC + fsync в общую очередь, тормозя поток и чекпоинты."
            impact="high"
          />
          <ToggleRow
            checked={llamaOptimization.skipModelRouterWhenExplicit}
            onChange={(skipModelRouterWhenExplicit) => updateLlamaOptimization({ skipModelRouterWhenExplicit })}
            title="Пропускать modelRouter при явном провайдере"
            description="Не вызывает detectHardware() и расшифровку всех секретов перед запросом; маршрутизатор запускается только при fallback."
            impact="medium"
          />
          <ToggleRow
            checked={llamaOptimization.warnOnCpuOrPartialOffload}
            onChange={(warnOnCpuOrPartialOffload) => updateLlamaOptimization({ warnOnCpuOrPartialOffload })}
            title="Предупреждать о работе на CPU / частичном offload"
            description="Показывает предупреждение в этой вкладке и в трассировке агента при 0 или неполных слоях на GPU."
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label className={labelClassName}>TTL кэша detectHardware() (сек)</label>
            <input
              type="number"
              min={0}
              max={600}
              step={5}
              value={llamaOptimization.hardwareCacheTtlSeconds}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ hardwareCacheTtlSeconds: Math.max(0, Math.min(600, Math.round(parsed))) });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>0 — без кэша. Снижает вызовы nvidia-smi / nvcc / system_profiler.</p>
          </div>
          <div>
            <label className={labelClassName}>TTL кэша проверки бинарника (сек)</label>
            <input
              type="number"
              min={0}
              max={600}
              step={5}
              value={llamaOptimization.llamaChecksCacheTtlSeconds}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ llamaChecksCacheTtlSeconds: Math.max(0, Math.min(600, Math.round(parsed))) });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>0 — без кэша. Убирает лишние запуски --version и --list-devices.</p>
          </div>
          <div>
            <label className={labelClassName}>Debounce записи журнала (мс)</label>
            <input
              type="number"
              min={0}
              max={5000}
              step={50}
              value={llamaOptimization.journalPersistDebounceMs}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) {
                  updateLlamaOptimization({ journalPersistDebounceMs: Math.max(0, Math.min(5000, Math.round(parsed))) });
                }
              }}
              className={cn(inputClassName, 'font-mono tabular-nums')}
            />
            <p className={hintClassName}>0 — немедленно. Объединяет частые перезаписи agent-journal.json.</p>
          </div>
        </div>
      </section>
    </div>
  );
};
