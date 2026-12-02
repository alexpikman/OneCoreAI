import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  AudioWaveform,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileAudio,
  FolderOpen,
  HardDrive,
  Headphones,
  KeyRound,
  Layers,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import {
  EXPRESSIVE_VOICE_PROFILES,
  OPEN_VOICE_MODELS_CATALOG,
} from '../../data/voiceModelsCatalog';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import type {
  LocalVoiceModel,
  VoiceCatalogModel,
  VoiceEngineAdapterId,
  VoiceModelKind,
} from '../../types/onecore';
import { apiFetch as fetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

type VoiceSettingsTabId = 'contour' | 'catalog' | 'library';
type CatalogFilterKind = 'all' | 'stt' | 'tts';

interface FsBrowseEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

interface FsBrowsePayload {
  ok?: boolean;
  currentPath?: string;
  parentPath?: string | null;
  entries?: FsBrowseEntry[];
  roots?: string[];
  error?: string;
}

const MODEL_STATUS_META: Record<
  LocalVoiceModel['status'],
  { label: string; badgeClass: string }
> = {
  ready: {
    label: 'Готова',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  downloading: {
    label: 'Скачивается',
    badgeClass: 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300',
  },
  queued: {
    label: 'В очереди',
    badgeClass: 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300',
  },
  verifying: {
    label: 'Проверка SHA256',
    badgeClass: 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  },
  paused: {
    label: 'Пауза',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  missing: {
    label: 'Файл отсутствует',
    badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  },
  corrupt: {
    label: 'Повреждена',
    badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  },
  error: {
    label: 'Ошибка',
    badgeClass: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
  },
};

function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 МБ';
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function formatEta(seconds?: number | null): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${seconds} сек`;
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  return `${mins} мин ${rem} сек`;
}

export const VoiceSettingsPage: React.FC = () => {
  const {
    uiStyle,
    voiceConfig,
    localVoiceModels,
    voiceModelsError,
    voiceRuntimeProbe,
    voiceProbeLoading,
    voiceState,
    voiceError,
    settingsSaveStatus,
    updateVoiceConfig,
    saveSettings,
    refreshVoiceModels,
    refreshVoiceRuntimeProbe,
    startVoiceModelDownload,
    pauseVoiceModelDownload,
    resumeVoiceModelDownload,
    verifyVoiceModel,
    importLocalVoiceModel,
    deleteVoiceModel,
    bindVoiceModel,
    clearVoiceSecret,
    speakText,
    stopSpeaking,
  } = useOneCoreStore();

  const tokens = getPageUiTokens(uiStyle);
  const [activeTab, setActiveTab] = useState<VoiceSettingsTabId>('contour');
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilterKind>('all');
  const [showSttKey, setShowSttKey] = useState(false);
  const [showTtsKey, setShowTtsKey] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [previewText, setPreviewText] = useState(
    'Привет! Я голосовой контур ONE CORE AI с нейросетевой озвучкой без системного синтеза Windows.',
  );

  // Local path import state
  const [importPath, setImportPath] = useState('');
  const [importKind, setImportKind] = useState<VoiceModelKind>('tts');
  const [importEngine, setImportEngine] = useState<VoiceEngineAdapterId>('piper');
  const [importName, setImportName] = useState('');
  const [importing, setImporting] = useState(false);

  // Built-in FS file/folder browser for choosing already downloaded model weights
  const [fsBrowserOpen, setFsBrowserOpen] = useState(false);
  const [fsCurrentPath, setFsCurrentPath] = useState('');
  const [fsParentPath, setFsParentPath] = useState<string | null>(null);
  const [fsEntries, setFsEntries] = useState<FsBrowseEntry[]>([]);
  const [fsRoots, setFsRoots] = useState<string[]>([]);
  const [fsLoading, setFsLoading] = useState(false);
  const [fsError, setFsError] = useState<string | null>(null);

  useEffect(() => {
    void refreshVoiceModels();
    void refreshVoiceRuntimeProbe();
  }, [refreshVoiceModels, refreshVoiceRuntimeProbe]);

  const readySttModels = useMemo(
    () => localVoiceModels.filter((m) => m.kind === 'stt' && m.status === 'ready'),
    [localVoiceModels],
  );
  const readyTtsModels = useMemo(
    () => localVoiceModels.filter((m) => m.kind === 'tts' && m.status === 'ready'),
    [localVoiceModels],
  );

  const filteredCatalog = useMemo(
    () =>
      OPEN_VOICE_MODELS_CATALOG.filter((item) =>
        catalogFilter === 'all' ? true : item.kind === catalogFilter,
      ),
    [catalogFilter],
  );

  const localByCatalogOrFilename = useMemo(() => {
    const map = new Map<string, LocalVoiceModel>();
    for (const item of localVoiceModels) {
      if (item.catalogId) map.set(item.catalogId, item);
      map.set(item.filename.toLowerCase(), item);
    }
    return map;
  }, [localVoiceModels]);

  const loadFsDirectory = useCallback(async (targetPath?: string) => {
    setFsLoading(true);
    setFsError(null);
    try {
      const qs = targetPath ? `?path=${encodeURIComponent(targetPath)}` : '';
      const res = await fetch(`/api/fs/browse${qs}`);
      const data = (await res.json()) as FsBrowsePayload;
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setFsCurrentPath(data.currentPath ?? '');
      setFsParentPath(data.parentPath ?? null);
      setFsEntries(data.entries ?? []);
      setFsRoots(data.roots ?? []);
    } catch (err) {
      setFsError(err instanceof Error ? err.message : 'Не удалось открыть файловую систему');
    } finally {
      setFsLoading(false);
    }
  }, []);

  const handleSaveContour = async () => {
    setNotice(null);
    const res = await saveSettings();
    if (res.ok) {
      await refreshVoiceRuntimeProbe();
      setNotice({
        tone: 'success',
        text: 'Настройки голосового контура сохранены. Статус адаптеров обновлён по реальной проверке.',
      });
    } else {
      setNotice({
        tone: 'error',
        text: res.error || 'Не удалось сохранить настройки голосового контура.',
      });
    }
  };

  const handleStartDownload = async (item: VoiceCatalogModel) => {
    setNotice(null);
    const res = await startVoiceModelDownload({
      catalogId: item.id,
      kind: item.kind,
      engine: item.engine,
      name: item.name,
      filename: item.filename,
      downloadUrl: item.downloadUrl,
      companionConfigUrl: item.companionConfigUrl,
      languages: item.languages,
      license: item.license,
      sizeMb: item.sizeMb,
      targetDir: voiceConfig.voiceModelsDir,
    });
    if (!res.ok) {
      setNotice({
        tone: 'error',
        text: res.error || `Не удалось запустить загрузку ${item.name}.`,
      });
    } else {
      setNotice({
        tone: 'success',
        text: `Загрузка «${item.name}» запущена в ${voiceConfig.voiceModelsDir}.`,
      });
    }
  };

  const handleImportModel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importPath.trim()) {
      setNotice({ tone: 'warning', text: 'Укажите полный путь к локальному файлу модели.' });
      return;
    }
    setImporting(true);
    setNotice(null);
    const res = await importLocalVoiceModel({
      filePath: importPath.trim(),
      kind: importKind,
      engine: importEngine,
      name: importName.trim() || undefined,
      languages: importKind === 'stt' ? ['ru', 'en'] : ['ru'],
    });
    setImporting(false);
    if (!res.ok || !res.model) {
      setNotice({
        tone: 'error',
        text: res.error || 'Не удалось подключить локальную модель.',
      });
      return;
    }
    setImportPath('');
    setImportName('');
    setNotice({
      tone: res.model.status === 'ready' ? 'success' : 'warning',
      text:
        res.model.errorMessage
          ? `Модель «${res.model.name}» подключена: ${res.model.errorMessage}`
          : `Модель «${res.model.name}» подключена и проверена (SHA256: ${res.model.computedSha256?.slice(0, 12) ?? 'OK'}).`,
    });
  };

  const handlePreviewSpeak = async () => {
    setNotice(null);
    if (voiceState === 'speaking') {
      stopSpeaking();
      return;
    }
    await saveSettings();
    const res = await speakText(previewText);
    if (!res.ok) {
      setNotice({
        tone: 'error',
        text: res.error || 'Не удалось озвучить тестовую фразу.',
      });
    }
  };

  return (
    <PageLayout>
      <PageHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100 min-w-0">
            <Mic className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
            <h1 className="text-xl font-semibold truncate">Голос и модели</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
              <span>Без Windows SAPI по умолчанию</span>
            </span>
            <button
              type="button"
              disabled={voiceProbeLoading}
              onClick={() => void refreshVoiceRuntimeProbe()}
              className={cn(
                'h-8 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5',
                tokens.inputRadius,
              )}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', voiceProbeLoading && 'animate-spin')} />
              <span>Проверить контур</span>
            </button>
          </div>
        </div>
      </PageHeader>

      <SecondaryTabBar
        ariaLabel="Разделы голосового контура"
        selectedId={activeTab}
        onSelect={(id) => setActiveTab(id as VoiceSettingsTabId)}
        items={[
          { id: 'contour', label: 'Голосовой контур', icon: <AudioWaveform className="h-3.5 w-3.5" /> },
          { id: 'catalog', label: `Открытые модели (${OPEN_VOICE_MODELS_CATALOG.length})`, icon: <Download className="h-3.5 w-3.5" /> },
          { id: 'library', label: `Мои модели и путь (${localVoiceModels.length})`, icon: <HardDrive className="h-3.5 w-3.5" /> },
        ]}
      />

      <PageContent contentClassName="space-y-5 py-6">
        {(notice || voiceError || voiceModelsError) && (
          <div
            role="status"
            className={cn(
              'p-3 border text-xs flex items-start justify-between gap-3',
              tokens.cardRadius,
              (notice?.tone === 'error' || voiceError || voiceModelsError)
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                : notice?.tone === 'warning'
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
            )}
          >
            <div className="flex items-start gap-2 min-w-0">
              {(notice?.tone === 'error' || voiceError || voiceModelsError) ? (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              ) : notice?.tone === 'warning' ? (
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed">
                {notice?.text || voiceError || voiceModelsError}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[11px] underline shrink-0"
            >
              Скрыть
            </button>
          </div>
        )}

        {/* Honest Probe Cards always visible at top */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className={cn('p-4 border space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                <Mic className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <span>Распознавание речи (STT)</span>
              </div>
              <span
                className={cn(
                  'px-2 py-0.5 rounded border text-[10px] font-semibold',
                  voiceRuntimeProbe?.stt.ready
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                )}
              >
                {voiceRuntimeProbe?.stt.ready ? 'Готов к работе' : 'Требует настройки'}
              </span>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
              {voiceRuntimeProbe?.stt.reason || 'Выполняется проверка доступности STT-раннера и весов...'}
            </p>
            <div className="flex flex-wrap gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
              <span>adapter: {voiceRuntimeProbe?.stt.adapter ?? voiceConfig.sttProvider}</span>
              {voiceRuntimeProbe?.stt.binaryPath && <span>· bin: {voiceRuntimeProbe.stt.binaryPath}</span>}
              {voiceRuntimeProbe?.stt.modelPath && <span>· model: {voiceRuntimeProbe.stt.modelPath}</span>}
            </div>
          </div>

          <div className={cn('p-4 border space-y-2', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                <Volume2 className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                <span>Выразительный синтез речи (TTS)</span>
              </div>
              <span
                className={cn(
                  'px-2 py-0.5 rounded border text-[10px] font-semibold',
                  voiceRuntimeProbe?.tts.ready
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                )}
              >
                {voiceRuntimeProbe?.tts.ready ? 'Готов к работе' : 'Требует настройки'}
              </span>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
              {voiceRuntimeProbe?.tts.reason || 'Выполняется проверка доступности TTS-раннера и голосовой модели...'}
            </p>
            <div className="flex flex-wrap gap-2 text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
              <span>adapter: {voiceRuntimeProbe?.tts.adapter ?? voiceConfig.ttsProvider}</span>
              {voiceRuntimeProbe?.tts.binaryPath && <span>· bin: {voiceRuntimeProbe.tts.binaryPath}</span>}
              {voiceRuntimeProbe?.tts.modelPath && <span>· model: {voiceRuntimeProbe.tts.modelPath}</span>}
            </div>
          </div>
        </div>

        {/* TAB 1: Voice Contour & Expressive Voices */}
        {activeTab === 'contour' && (
          <div className="space-y-5">
            {/* Voice Mode Behavior Card */}
            <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Headphones className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Голосовой режим в чате
                  </h2>
                </div>
                <button
                  type="button"
                  disabled={settingsSaveStatus === 'saving'}
                  onClick={() => void handleSaveContour()}
                  className={cn(
                    'h-9 px-3.5 text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50',
                    tokens.inputRadius,
                    tokens.accentButton,
                  )}
                >
                  {settingsSaveStatus === 'saving' ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  <span>Сохранить настройки</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <label className="flex items-start gap-3 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={voiceConfig.voiceModeEnabled}
                    onChange={(e) => updateVoiceConfig({ voiceModeEnabled: e.target.checked })}
                    className="mt-0.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div>
                    <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Голосовой режим активен
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Включает автоматический цикл голосового общения в окне чата.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-3 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={voiceConfig.autoSendTranscript}
                    onChange={(e) => updateVoiceConfig({ autoSendTranscript: e.target.checked })}
                    className="mt-0.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div>
                    <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Автоотправка после речи
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Сразу отправлять распознанный текст в чат; иначе текст вставится в поле ввода.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-3 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={voiceConfig.autoSpeakResponses}
                    onChange={(e) => updateVoiceConfig({ autoSpeakResponses: e.target.checked })}
                    className="mt-0.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                  />
                  <div>
                    <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                      Озвучивать ответы ассистента
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                      Воспроизводить готовые ответы выбранным нейросетевым голосом.
                    </div>
                  </div>
                </label>
              </div>
            </div>

            {/* STT & TTS Config Grid */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
              {/* STT Adapter Card */}
              <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Mic className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                    <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                      Провайдер STT (Микрофон → Текст)
                    </h2>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                      Адаптер распознавания
                    </label>
                    <select
                      value={voiceConfig.sttProvider}
                      onChange={(e) =>
                        updateVoiceConfig({
                          sttProvider: e.target.value as 'local-whisper' | 'openai-compatible',
                        })
                      }
                      className={cn(
                        'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                        tokens.inputRadius,
                      )}
                    >
                      <option value="local-whisper">Локальный whisper.cpp CLI</option>
                      <option value="openai-compatible">HTTP Whisper / OpenAI-compatible</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                      Язык распознавания
                    </label>
                    <select
                      value={voiceConfig.sttLanguage}
                      onChange={(e) =>
                        updateVoiceConfig({
                          sttLanguage: e.target.value as 'ru' | 'en' | 'auto',
                        })
                      }
                      className={cn(
                        'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                        tokens.inputRadius,
                      )}
                    >
                      <option value="ru">Русский (ru)</option>
                      <option value="en">English (en)</option>
                      <option value="auto">Автоопределение (auto)</option>
                    </select>
                  </div>
                </div>

                {voiceConfig.sttProvider === 'local-whisper' ? (
                  <>
                    <div>
                      <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                        Путь к бинарнику whisper-cli
                      </label>
                      <input
                        type="text"
                        value={voiceConfig.sttBinaryPath}
                        onChange={(e) => updateVoiceConfig({ sttBinaryPath: e.target.value })}
                        placeholder="whisper-cli или C:\tools\whisper\whisper-cli.exe"
                        className={cn(
                          'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                          tokens.inputRadius,
                        )}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                        Активная локальная STT-модель
                      </label>
                      <select
                        value={voiceConfig.sttModelId}
                        onChange={(e) => updateVoiceConfig({ sttModelId: e.target.value })}
                        className={cn(
                          'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                          tokens.inputRadius,
                        )}
                      >
                        <option value="">— Не выбрана (скачайте или укажите путь во вкладках выше) —</option>
                        {readySttModels.map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.name} ({model.filename})
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                          Endpoint URL (до /audio/transcriptions)
                        </label>
                        <input
                          type="text"
                          value={voiceConfig.sttEndpointUrl}
                          onChange={(e) => updateVoiceConfig({ sttEndpointUrl: e.target.value })}
                          placeholder="http://127.0.0.1:8085/v1"
                          className={cn(
                            'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                            tokens.inputRadius,
                          )}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                          Имя модели STT
                        </label>
                        <input
                          type="text"
                          value={voiceConfig.sttEndpointModel}
                          onChange={(e) => updateVoiceConfig({ sttEndpointModel: e.target.value })}
                          placeholder="whisper-1"
                          className={cn(
                            'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                            tokens.inputRadius,
                          )}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          API-ключ STT (хранится только в сейфе)
                        </label>
                        {voiceConfig.sttSecretConfigured && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                            <KeyRound className="h-3 w-3" />
                            <span>Сохранён в сейфе</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <input
                            type={showSttKey ? 'text' : 'password'}
                            value={voiceConfig.sttApiKey}
                            onChange={(e) => updateVoiceConfig({ sttApiKey: e.target.value })}
                            placeholder={
                              voiceConfig.sttSecretConfigured
                                ? '•••••• (оставьте пустым для сохранённого ключа)'
                                : 'Необязательно для локального сервера'
                            }
                            className={cn(
                              'w-full h-9 pl-3 pr-9 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                              tokens.inputRadius,
                            )}
                          />
                          <button
                            type="button"
                            onClick={() => setShowSttKey((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                            aria-label="Показать или скрыть ключ STT"
                          >
                            {showSttKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                        {voiceConfig.sttSecretConfigured && (
                          <button
                            type="button"
                            onClick={() => void clearVoiceSecret('stt')}
                            className={cn(
                              'h-9 px-2.5 border border-zinc-200 dark:border-zinc-800 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800',
                              tokens.inputRadius,
                            )}
                          >
                            Очистить
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* TTS Adapter & Expressive Voice Card */}
              <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                    <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                      Нейро-TTS и выразительные голоса
                    </h2>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                      Адаптер синтеза речи
                    </label>
                    <select
                      value={voiceConfig.ttsProvider}
                      onChange={(e) =>
                        updateVoiceConfig({
                          ttsProvider: e.target.value as 'local-piper' | 'kokoro-http' | 'openai-compatible',
                        })
                      }
                      className={cn(
                        'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                        tokens.inputRadius,
                      )}
                    >
                      <option value="local-piper">Локальный Piper ONNX (VITS)</option>
                      <option value="kokoro-http">Kokoro-82M HTTP (FastAPI)</option>
                      <option value="openai-compatible">OpenAI-compatible /audio/speech</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                      Скорость речи ({voiceConfig.ttsSpeed.toFixed(2)}x)
                    </label>
                    <input
                      type="range"
                      min={0.7}
                      max={1.5}
                      step={0.05}
                      value={voiceConfig.ttsSpeed}
                      onChange={(e) => updateVoiceConfig({ ttsSpeed: Number(e.target.value) })}
                      className="w-full h-9 accent-violet-600"
                    />
                  </div>
                </div>

                {voiceConfig.ttsProvider === 'local-piper' ? (
                  <>
                    <div>
                      <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                        Путь к бинарнику piper
                      </label>
                      <input
                        type="text"
                        value={voiceConfig.ttsBinaryPath}
                        onChange={(e) => updateVoiceConfig({ ttsBinaryPath: e.target.value })}
                        placeholder="piper или C:\tools\piper\piper.exe"
                        className={cn(
                          'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                          tokens.inputRadius,
                        )}
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                        Активная локальная TTS-модель (.onnx)
                      </label>
                      <select
                        value={voiceConfig.ttsModelId}
                        onChange={(e) => updateVoiceConfig({ ttsModelId: e.target.value })}
                        className={cn(
                          'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                          tokens.inputRadius,
                        )}
                      >
                        <option value="">— Не выбрана (скачайте Piper ONNX или укажите путь) —</option>
                        {readyTtsModels.map((model) => (
                          <option key={model.id} value={model.id}>
                            {model.name} ({model.filename})
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                          Endpoint URL (до /audio/speech)
                        </label>
                        <input
                          type="text"
                          value={voiceConfig.ttsEndpointUrl}
                          onChange={(e) => updateVoiceConfig({ ttsEndpointUrl: e.target.value })}
                          placeholder="http://127.0.0.1:8880/v1"
                          className={cn(
                            'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                            tokens.inputRadius,
                          )}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                          Модель TTS на сервере
                        </label>
                        <input
                          type="text"
                          value={voiceConfig.ttsEndpointModel}
                          onChange={(e) => updateVoiceConfig({ ttsEndpointModel: e.target.value })}
                          placeholder={voiceConfig.ttsProvider === 'kokoro-http' ? 'kokoro' : 'tts-1-hd'}
                          className={cn(
                            'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                            tokens.inputRadius,
                          )}
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          API-ключ TTS (хранится только в сейфе)
                        </label>
                        {voiceConfig.ttsSecretConfigured && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                            <KeyRound className="h-3 w-3" />
                            <span>Сохранён в сейфе</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                          <input
                            type={showTtsKey ? 'text' : 'password'}
                            value={voiceConfig.ttsApiKey}
                            onChange={(e) => updateVoiceConfig({ ttsApiKey: e.target.value })}
                            placeholder={
                              voiceConfig.ttsSecretConfigured
                                ? '•••••• (оставьте пустым для сохранённого ключа)'
                                : 'Необязательно для локального Kokoro'
                            }
                            className={cn(
                              'w-full h-9 pl-3 pr-9 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                              tokens.inputRadius,
                            )}
                          />
                          <button
                            type="button"
                            onClick={() => setShowTtsKey((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600"
                            aria-label="Показать или скрыть ключ TTS"
                          >
                            {showTtsKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                        {voiceConfig.ttsSecretConfigured && (
                          <button
                            type="button"
                            onClick={() => void clearVoiceSecret('tts')}
                            className={cn(
                              'h-9 px-2.5 border border-zinc-200 dark:border-zinc-800 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800',
                              tokens.inputRadius,
                            )}
                          >
                            Очистить
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}

                <div>
                  <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                    Выразительный голосовой профиль
                  </label>
                  <select
                    value={voiceConfig.ttsVoiceId}
                    onChange={(e) => updateVoiceConfig({ ttsVoiceId: e.target.value })}
                    className={cn(
                      'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                      tokens.inputRadius,
                    )}
                  >
                    {EXPRESSIVE_VOICE_PROFILES.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                    Инструкция интонации и выразительности (для поддерживаемых TTS API)
                  </label>
                  <input
                    type="text"
                    value={voiceConfig.ttsStylePrompt}
                    onChange={(e) => updateVoiceConfig({ ttsStylePrompt: e.target.value })}
                    className={cn(
                      'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                      tokens.inputRadius,
                    )}
                  />
                </div>
              </div>
            </div>

            {/* Expressive Voices Preview Card */}
            <div className={cn('p-5 border space-y-3', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Volume2 className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                  <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Проверка нейросетевого голоса
                  </h2>
                </div>
                <span className="text-[11px] text-zinc-500">
                  Активный голос: <span className="font-mono">{voiceConfig.ttsVoiceId}</span>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={previewText}
                  onChange={(e) => setPreviewText(e.target.value)}
                  className={cn(
                    'flex-1 min-w-[240px] h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                    tokens.inputRadius,
                  )}
                />
                <button
                  type="button"
                  onClick={() => void handlePreviewSpeak()}
                  className={cn(
                    'h-9 px-3.5 border text-xs font-medium inline-flex items-center gap-1.5',
                    tokens.inputRadius,
                    voiceState === 'speaking'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : tokens.accentButton,
                  )}
                >
                  {voiceState === 'speaking' ? (
                    <>
                      <Square className="h-3.5 w-3.5" />
                      <span>Остановить озвучку</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" />
                      <span>Озвучить тест</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Open Voice Models Catalog */}
        {activeTab === 'catalog' && (
          <div className="space-y-4">
            <div className={cn('p-4 border flex flex-wrap items-center justify-between gap-3', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="flex flex-wrap items-center gap-2">
                {(['all', 'stt', 'tts'] as const).map((filter) => (
                  <button
                    key={filter}
                    type="button"
                    onClick={() => setCatalogFilter(filter)}
                    className={cn(
                      'h-8 px-3 border text-xs font-medium transition-colors',
                      tokens.inputRadius,
                      catalogFilter === filter
                        ? tokens.accentButton
                        : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-900',
                    )}
                  >
                    {filter === 'all'
                      ? 'Все модели'
                      : filter === 'stt'
                        ? 'STT · Распознавание (Whisper)'
                        : 'TTS · Синтез (Piper / Kokoro)'}
                  </button>
                ))}
              </div>
              <div className="text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
                Каталог сохранения: {voiceConfig.voiceModelsDir}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredCatalog.map((item) => {
                const local =
                  localByCatalogOrFilename.get(item.id) ??
                  localByCatalogOrFilename.get(item.filename.toLowerCase());
                const isActive =
                  (item.kind === 'stt' && local && voiceConfig.sttModelId === local.id) ||
                  (item.kind === 'tts' && local && voiceConfig.ttsModelId === local.id);

                return (
                  <div
                    key={item.id}
                    className={cn('p-4 border flex flex-col justify-between gap-3', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-zinc-800 font-mono text-[10px] uppercase text-zinc-700 dark:text-zinc-300">
                              {item.kind} · {item.engine}
                            </span>
                            <span className="text-[11px] font-mono text-zinc-500">
                              {item.sizeMb} МБ · {item.license}
                            </span>
                          </div>
                          <h3 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 mt-1">
                            {item.name}
                          </h3>
                        </div>
                        {local && (
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded border text-[10px] font-semibold shrink-0',
                              MODEL_STATUS_META[local.status].badgeClass,
                            )}
                          >
                            {MODEL_STATUS_META[local.status].label}
                          </span>
                        )}
                      </div>

                      <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                        {item.description}
                      </p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {item.requirementsNote}
                      </p>

                      {local && (local.status === 'downloading' || local.status === 'paused' || local.status === 'verifying') && (
                        <div className="space-y-1 pt-1">
                          <div className="h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                            <div
                              className="h-full bg-blue-600 transition-all duration-300"
                              style={{ width: `${local.progressPct}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[11px] font-mono text-zinc-500 tabular-nums">
                            <span>
                              {local.progressPct}% · {formatBytesMb(local.downloadedBytes)} / {formatBytesMb(local.totalBytes)}
                            </span>
                            <span>
                              {local.speedMbps > 0 ? `${local.speedMbps} МБ/с` : ''}{' '}
                              {formatEta(local.etaSeconds)}
                            </span>
                          </div>
                        </div>
                      )}

                      {local?.errorMessage && (
                        <div className="text-[11px] text-rose-600 dark:text-rose-400">
                          {local.errorMessage}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-200/70 dark:border-zinc-800/70">
                      <span className="font-mono text-[11px] text-zinc-500 truncate max-w-[220px]">
                        {item.filename}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {!local && (
                          <button
                            type="button"
                            onClick={() => void handleStartDownload(item)}
                            className={cn(
                              'h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5',
                              tokens.inputRadius,
                              tokens.accentButton,
                            )}
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Скачать</span>
                          </button>
                        )}
                        {local && (local.status === 'downloading' || local.status === 'queued') && (
                          <button
                            type="button"
                            onClick={() => void pauseVoiceModelDownload(local.id)}
                            className={cn(
                              'h-8 px-3 border border-zinc-200 dark:border-zinc-700 text-xs font-medium inline-flex items-center gap-1.5',
                              tokens.inputRadius,
                            )}
                          >
                            <Pause className="h-3.5 w-3.5" />
                            <span>Пауза</span>
                          </button>
                        )}
                        {local && (local.status === 'paused' || local.status === 'error' || local.status === 'missing') && (
                          <button
                            type="button"
                            onClick={() => void resumeVoiceModelDownload(local.id)}
                            className={cn(
                              'h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5',
                              tokens.inputRadius,
                              tokens.accentButton,
                            )}
                          >
                            <Play className="h-3.5 w-3.5" />
                            <span>Докачать</span>
                          </button>
                        )}
                        {local && local.status === 'ready' && (
                          <button
                            type="button"
                            disabled={Boolean(isActive)}
                            onClick={() => void bindVoiceModel(item.kind, local.id)}
                            className={cn(
                              'h-8 px-3 border text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-65',
                              tokens.inputRadius,
                              isActive
                                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                : 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20',
                            )}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>{isActive ? 'Активна в контуре' : 'Использовать'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TAB 3: Local Model Path Import & Installed Models Verification */}
        {activeTab === 'library' && (
          <div className="space-y-5">
            {/* Import local model path */}
            <form
              onSubmit={(e) => void handleImportModel(e)}
              className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderOpen className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                  <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Указать путь к уже скачанной голосовой модели
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const next = !fsBrowserOpen;
                    setFsBrowserOpen(next);
                    if (next && !fsCurrentPath) {
                      void loadFsDirectory();
                    }
                  }}
                  className={cn(
                    'h-8 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-900',
                    tokens.inputRadius,
                  )}
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>{fsBrowserOpen ? 'Скрыть обзор ФС' : 'Выбрать через обзор ФС'}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-6">
                  <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                    Полный путь к файлу весов (.onnx, .bin, .gguf)
                  </label>
                  <input
                    type="text"
                    value={importPath}
                    onChange={(e) => setImportPath(e.target.value)}
                    placeholder="C:\models\voice\ru_RU-irina-medium.onnx или ~/.onecoreai/voice-models/ggml-small-q5_1.bin"
                    className={cn(
                      'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs',
                      tokens.inputRadius,
                    )}
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                    Контур
                  </label>
                  <select
                    value={importKind}
                    onChange={(e) => {
                      const nextKind = e.target.value as VoiceModelKind;
                      setImportKind(nextKind);
                      setImportEngine(nextKind === 'stt' ? 'whisper-cpp' : 'piper');
                    }}
                    className={cn(
                      'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                      tokens.inputRadius,
                    )}
                  >
                    <option value="tts">TTS (Озвучка)</option>
                    <option value="stt">STT (Распознавание)</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                    Движок
                  </label>
                  <select
                    value={importEngine}
                    onChange={(e) => setImportEngine(e.target.value as VoiceEngineAdapterId)}
                    className={cn(
                      'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                      tokens.inputRadius,
                    )}
                  >
                    {importKind === 'stt' ? (
                      <>
                        <option value="whisper-cpp">whisper.cpp</option>
                        <option value="openai-compatible">HTTP Whisper</option>
                      </>
                    ) : (
                      <>
                        <option value="piper">Piper ONNX</option>
                        <option value="kokoro-http">Kokoro ONNX</option>
                      </>
                    )}
                  </select>
                </div>
                <div className="md:col-span-2 flex items-end">
                  <button
                    type="submit"
                    disabled={importing}
                    className={cn(
                      'w-full h-9 px-3 text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-50',
                      tokens.inputRadius,
                      tokens.accentButton,
                    )}
                  >
                    {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileAudio className="h-3.5 w-3.5" />}
                    <span>Подключить</span>
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                  Отображаемое имя (необязательно)
                </label>
                <input
                  type="text"
                  value={importName}
                  onChange={(e) => setImportName(e.target.value)}
                  placeholder="Например: Моя локальная модель Irina RU"
                  className={cn(
                    'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                    tokens.inputRadius,
                  )}
                />
              </div>

              {fsBrowserOpen && (
                <div className="p-3 border border-zinc-200 dark:border-zinc-800 rounded-lg bg-zinc-50/70 dark:bg-zinc-950/60 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-mono text-zinc-700 dark:text-zinc-300 truncate">
                      {fsCurrentPath || 'Загрузка...'}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {fsParentPath && (
                        <button
                          type="button"
                          onClick={() => void loadFsDirectory(fsParentPath)}
                          className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          Вверх
                        </button>
                      )}
                      {fsRoots.map((root) => (
                        <button
                          key={root}
                          type="button"
                          onClick={() => void loadFsDirectory(root)}
                          className="px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 font-mono text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          {root}
                        </button>
                      ))}
                    </div>
                  </div>
                  {fsError && <div className="text-xs text-rose-600 dark:text-rose-400">{fsError}</div>}
                  <div className="max-h-52 overflow-y-auto divide-y divide-zinc-200/70 dark:divide-zinc-800/70 border border-zinc-200 dark:border-zinc-800 rounded bg-white dark:bg-zinc-900">
                    {fsLoading ? (
                      <div className="p-3 text-xs text-zinc-500">Чтение каталога...</div>
                    ) : fsEntries.length === 0 ? (
                      <div className="p-3 text-xs text-zinc-500">Пустой каталог</div>
                    ) : (
                      fsEntries.map((entry) => (
                        <button
                          key={entry.path}
                          type="button"
                          onClick={() => {
                            if (entry.isDirectory) {
                              void loadFsDirectory(entry.path);
                            } else {
                              setImportPath(entry.path);
                              if (/whisper|ggml/i.test(entry.name)) {
                                setImportKind('stt');
                                setImportEngine('whisper-cpp');
                              } else if (/kokoro/i.test(entry.name)) {
                                setImportKind('tts');
                                setImportEngine('kokoro-http');
                              } else if (entry.name.toLowerCase().endsWith('.onnx')) {
                                setImportKind('tts');
                                setImportEngine('piper');
                              }
                            }
                          }}
                          className="w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            {entry.isDirectory ? (
                              <FolderOpen className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                            ) : (
                              <FileAudio className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                            )}
                            <span className="font-mono truncate">{entry.name}</span>
                          </span>
                          <span className="text-[10px] text-zinc-400 shrink-0">
                            {entry.isDirectory ? 'Папка' : 'Выбрать'}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </form>

            {/* Registered / Downloaded Voice Models */}
            <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Локальные и подключённые модели ({localVoiceModels.length})
                </h2>
                <button
                  type="button"
                  onClick={() => void refreshVoiceModels()}
                  className={cn(
                    'h-8 px-2.5 border border-zinc-200 dark:border-zinc-800 text-xs inline-flex items-center gap-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                    tokens.inputRadius,
                  )}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Обновить</span>
                </button>
              </div>

              {localVoiceModels.length === 0 ? (
                <div className="p-6 text-center border border-dashed border-zinc-300 dark:border-zinc-800 rounded-lg text-xs text-zinc-500 dark:text-zinc-400">
                  Локальные голосовые модели пока не добавлены. Скачайте модель во вкладке «Открытые модели» или укажите путь к файлу выше.
                </div>
              ) : (
                <div className="space-y-3">
                  {localVoiceModels.map((model) => {
                    const isBound =
                      (model.kind === 'stt' && voiceConfig.sttModelId === model.id) ||
                      (model.kind === 'tts' && voiceConfig.ttsModelId === model.id);

                    return (
                      <div
                        key={model.id}
                        className="p-4 border border-zinc-200 dark:border-zinc-800 rounded-xl space-y-2.5 bg-zinc-50/60 dark:bg-zinc-950/50"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-sm text-zinc-900 dark:text-zinc-100">
                                {model.name}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-zinc-200/80 dark:bg-zinc-800 font-mono text-[10px] uppercase">
                                {model.kind} · {model.engine}
                              </span>
                              <span
                                className={cn(
                                  'px-2 py-0.5 rounded border text-[10px] font-semibold',
                                  MODEL_STATUS_META[model.status].badgeClass,
                                )}
                              >
                                {MODEL_STATUS_META[model.status].label}
                              </span>
                              {isBound && (
                                <span className="px-2 py-0.5 rounded border border-blue-500/35 bg-blue-500/10 text-[10px] font-semibold text-blue-700 dark:text-blue-300">
                                  Активна в голосовом режиме
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[11px] text-zinc-600 dark:text-zinc-400 break-all">
                              {model.localPath}
                            </div>
                            <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500 font-mono">
                              <span>Источник: {model.sourceType}</span>
                              {model.totalBytes > 0 && <span>Размер: {formatBytesMb(model.totalBytes)}</span>}
                              {model.computedSha256 && (
                                <span>SHA256: {model.computedSha256.slice(0, 16)}…</span>
                              )}
                              {model.configPath && <span>Конфиг: {model.configPath}</span>}
                            </div>
                            {model.errorMessage && (
                              <div className="text-xs text-rose-600 dark:text-rose-400">
                                {model.errorMessage}
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {model.status === 'ready' && !isBound && (
                              <button
                                type="button"
                                onClick={() => void bindVoiceModel(model.kind, model.id)}
                                className={cn(
                                  'h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5',
                                  tokens.inputRadius,
                                  tokens.accentButton,
                                )}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>Назначить активной</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void verifyVoiceModel(model.id)}
                              className={cn(
                                'h-8 px-2.5 border border-zinc-200 dark:border-zinc-700 text-xs inline-flex items-center gap-1 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                                tokens.inputRadius,
                              )}
                            >
                              <ShieldCheck className="h-3.5 w-3.5" />
                              <span>Проверить</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteVoiceModel(model.id)}
                              aria-label={`Удалить ${model.name}`}
                              className={cn(
                                'h-8 px-2.5 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 hover:bg-rose-500/10 inline-flex items-center gap-1',
                                tokens.inputRadius,
                              )}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Удалить</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </PageContent>
    </PageLayout>
  );
};
