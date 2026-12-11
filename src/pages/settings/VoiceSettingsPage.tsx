import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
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
  Link2,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Volume2,
  Wrench,
} from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { SecondaryTabBar } from '../../components/layout/SecondaryTabBar';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import {
  EXPRESSIVE_VOICE_PROFILES,
  OPEN_VOICE_MODELS_CATALOG,
} from '../../data/voiceModelsCatalog';
import {
  useNavigationFacade,
  useProjectsFacade,
  useSystemFacade,
  useVoiceFacade,
} from '../../store/facades';
import type {
  LocalVoiceModel,
  VoiceCatalogModel,
  VoiceEngineAdapterId,
  VoiceModelKind,
} from '../../types/onecore';
import { apiFetch as fetch } from '../../utils/apiFetch';
import { cn } from '../../utils/cn';
import { getPageUiTokens } from '../../utils/uiStyle';

type VoiceModelsTabId = 'catalog' | 'library';
type CatalogFilterKind = 'all' | 'stt' | 'tts';
export type VoiceSettingsViewMode = 'providers' | 'models' | 'settings';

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

function canonicalVoicePathKey(model: LocalVoiceModel): string {
  const raw = (model.localPath || '').trim();
  if (!raw) return model.id;
  return raw.replace(/[\\/]+$/, '').toLowerCase();
}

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

export const VoiceSettingsPage: React.FC<{ view?: VoiceSettingsViewMode }> = ({ view = 'settings' }) => {
  const {
    voiceConfig,
    localVoiceModels,
    voiceModelsError,
    voiceRuntimeProbe,
    voiceProbeLoading,
    voiceServerStatus,
    voiceInstallStatus,
    voiceServerBusy,
    voiceState,
    voiceError,
    updateVoiceConfig,
    refreshVoiceModels,
    refreshVoiceRuntimeProbe,
    refreshVoiceServerStatus,
    startVoiceServer,
    stopVoiceServer,
    installVoiceEngine,
    connectVoiceToProject,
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
  } = useVoiceFacade();
  const { projects, activeProjectId } = useProjectsFacade();
  const { settingsSaveStatus, saveSettings } = useSystemFacade();
  const {
    uiStyle,
    setActiveTab: setAppTab,
    setSettingsSection,
    setActiveNavSubItemId,
  } = useNavigationFacade();

  const tokens = getPageUiTokens(uiStyle);
  const [modelsTab, setModelsTab] = useState<VoiceModelsTabId>('catalog');
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilterKind>('all');
  const [showSttKey, setShowSttKey] = useState(false);
  const [showTtsKey, setShowTtsKey] = useState(false);
  const [showServerLogs, setShowServerLogs] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [previewText, setPreviewText] = useState(
    'Привет! Я голосовой контур ONE CORE AI с нейросетевой озвучкой без системного синтеза Windows.',
  );

  const openVoiceProviders = () => {
    setActiveNavSubItemId(null);
    setSettingsSection('voice-providers');
    setAppTab('models');
  };

  const openVoiceModels = (tab: VoiceModelsTabId = 'catalog', filter?: CatalogFilterKind) => {
    if (filter) setCatalogFilter(filter);
    setModelsTab(tab);
    setActiveNavSubItemId(null);
    setSettingsSection('voice-models');
    setAppTab('models');
  };

  const openVoiceSettings = () => {
    setActiveNavSubItemId(null);
    setSettingsSection('voice');
    setAppTab('settings');
  };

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
    void refreshVoiceServerStatus();
  }, [refreshVoiceModels, refreshVoiceRuntimeProbe, refreshVoiceServerStatus]);

  useEffect(() => {
    if (!voiceServerBusy) return;
    const timer = window.setInterval(() => {
      void refreshVoiceServerStatus();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [voiceServerBusy, refreshVoiceServerStatus]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );

  const dedupedLocalModels = useMemo(() => {
    const map = new Map<string, LocalVoiceModel>();
    for (const item of localVoiceModels) {
      const key = canonicalVoicePathKey(item);
      if (!map.has(key)) {
        map.set(key, item);
      }
    }
    return Array.from(map.values());
  }, [localVoiceModels]);

  const readySttModels = useMemo(
    () => dedupedLocalModels.filter((m) => m.kind === 'stt' && m.status === 'ready'),
    [dedupedLocalModels],
  );
  const readyTtsModels = useMemo(
    () => dedupedLocalModels.filter((m) => m.kind === 'tts' && m.status === 'ready'),
    [dedupedLocalModels],
  );
  const readyPiperModels = useMemo(
    () => readyTtsModels.filter((m) => m.engine === 'piper'),
    [readyTtsModels],
  );
  const readyKokoroModels = useMemo(
    () => readyTtsModels.filter((m) => m.engine === 'kokoro-http'),
    [readyTtsModels],
  );
  const activeDownloading = useMemo(
    () => dedupedLocalModels.some((m) => m.status === 'downloading' || m.status === 'queued' || m.status === 'verifying'),
    [dedupedLocalModels],
  );

  // Expressive voice profiles strictly limited to voices actually installed on disk (Piper)
  // or genuinely reachable on an external/managed HTTP TTS server.
  const availableVoiceProfiles = useMemo(() => {
    if (voiceConfig.ttsProvider === 'local-piper') {
      const seen = new Set<string>();
      const list: Array<{
        id: string;
        label: string;
        modelId: string;
        defaultSpeed?: number;
        hasConfig: boolean;
      }> = [];
      for (const m of readyPiperModels) {
        const stem = m.filename.replace(/\.onnx$/i, '');
        if (!stem || seen.has(stem.toLowerCase())) continue;
        seen.add(stem.toLowerCase());
        const preset = EXPRESSIVE_VOICE_PROFILES.find(
          (p) => p.engine === 'piper' && p.id.toLowerCase() === stem.toLowerCase(),
        );
        const hasConfig = !m.errorMessage?.includes('.onnx.json');
        list.push({
          id: preset?.id ?? stem,
          label: preset
            ? hasConfig
              ? preset.label
              : `${preset.label} [нет .onnx.json]`
            : `${m.name} (${m.filename})${hasConfig ? '' : ' [нет .onnx.json]'}`,
          modelId: m.id,
          defaultSpeed: preset?.defaultSpeed ?? 1.0,
          hasConfig,
        });
      }
      return list;
    }

    // kokoro-http or openai-compatible: only expose voices when the HTTP server is actually reachable
    if (!voiceRuntimeProbe?.tts.endpointReachable) {
      return [];
    }

    const remoteIds = voiceRuntimeProbe.tts.remoteVoices ?? [];
    if (remoteIds.length > 0) {
      return remoteIds.map((id) => {
        const preset = EXPRESSIVE_VOICE_PROFILES.find((p) => p.id.toLowerCase() === id.toLowerCase());
        return {
          id,
          label: preset ? preset.label : `${id} (HTTP-сервер)`,
          modelId: '',
          defaultSpeed: preset?.defaultSpeed ?? 1.0,
          hasConfig: true,
        };
      });
    }

    return EXPRESSIVE_VOICE_PROFILES.filter((p) => p.engine === voiceConfig.ttsProvider).map((p) => ({
      id: p.id,
      label: p.label,
      modelId: '',
      defaultSpeed: p.defaultSpeed ?? 1.0,
      hasConfig: true,
    }));
  }, [
    readyPiperModels,
    voiceConfig.ttsProvider,
    voiceRuntimeProbe?.tts.endpointReachable,
    voiceRuntimeProbe?.tts.remoteVoices,
  ]);

  const effectiveSelectedVoiceId = useMemo(
    () =>
      availableVoiceProfiles.some((v) => v.id === voiceConfig.ttsVoiceId)
        ? voiceConfig.ttsVoiceId
        : '',
    [availableVoiceProfiles, voiceConfig.ttsVoiceId],
  );

  const selectedPiperModel = useMemo(
    () => readyPiperModels.find((m) => m.id === voiceConfig.ttsModelId) ?? null,
    [readyPiperModels, voiceConfig.ttsModelId],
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
    for (const item of dedupedLocalModels) {
      if (item.catalogId) map.set(item.catalogId, item);
      map.set(item.filename.toLowerCase(), item);
    }
    return map;
  }, [dedupedLocalModels]);

  // Self-guiding readiness evaluation
  const readinessGuide = useMemo(() => {
    const hasReadyTts = voiceConfig.ttsProvider === 'local-piper'
      ? readyPiperModels.length > 0
      : readyTtsModels.length > 0;
    const hasReadyStt = readySttModels.length > 0;
    const boundTts = (voiceConfig.ttsProvider === 'local-piper' ? readyPiperModels : readyTtsModels)
      .find((m) => m.id === voiceConfig.ttsModelId) ?? null;
    const boundStt = readySttModels.find((m) => m.id === voiceConfig.sttModelId) ?? null;
    const piperMissingConfig = readyPiperModels.find(
      (m) => m.errorMessage && m.errorMessage.includes('.onnx.json'),
    );

    const ttsReady = Boolean(voiceRuntimeProbe?.tts.ready);
    const sttReady = Boolean(voiceRuntimeProbe?.stt.ready);
    const ttsBinaryOk = voiceConfig.ttsProvider !== 'local-piper'
      ? Boolean(voiceRuntimeProbe?.tts.endpointReachable)
      : Boolean(voiceRuntimeProbe?.tts.binaryFound || voiceInstallStatus?.piper.installed);
    const sttBinaryOk = voiceConfig.sttProvider !== 'local-whisper'
      ? Boolean(voiceRuntimeProbe?.stt.endpointReachable)
      : Boolean(voiceRuntimeProbe?.stt.binaryFound || voiceInstallStatus?.whisper.installed);
    const piperCanAutoInstall = voiceInstallStatus?.piper.canAutoInstall !== false;
    const whisperCanAutoInstall = voiceInstallStatus?.whisper.canAutoInstall !== false;
    const serverRunning = voiceServerStatus?.status === 'ready';
    const projectConnected = Boolean(
      voiceConfig.voiceModeEnabled &&
      (!activeProject || voiceConfig.connectedProjectId === activeProject.id),
    );

    let nextActionHeadline = 'Голосовой контур полностью настроен и готов к работе в чате.';
    let nextActionDetail = 'Можно проверять озвучку ниже или нажать значок микрофона в окне чата.';
    let primaryFix: 'download' | 'repair-config' | 'bind' | 'install-piper' | 'install-whisper' | 'start-server' | 'connect-project' | 'ready' = 'ready';

    if (activeDownloading) {
      nextActionHeadline = 'Идёт загрузка голосовой модели…';
      nextActionDetail = 'Дождитесь завершения скачивания и проверки SHA256. При включённом автоподключении модель привяжется к проекту автоматически.';
    } else if (voiceConfig.ttsProvider === 'local-piper' && readyPiperModels.length === 0 && readySttModels.length === 0) {
      nextActionHeadline = 'Шаг 1: Скачайте голосовые модели (TTS и/или STT)';
      nextActionDetail = 'Сейчас не загружена ни одна модель. Откройте вкладку «Открытые модели» и скачайте русский голос Piper RU · Ирина и модель распознавания Whisper Small.';
      primaryFix = 'download';
    } else if (voiceConfig.ttsProvider === 'local-piper' && readyPiperModels.length === 0 && readyKokoroModels.length > 0) {
      nextActionHeadline = 'Скачаны веса Kokoro-82M, но выбран адаптер Piper ONNX';
      nextActionDetail = 'Скачайте русскую модель Piper ONNX во вкладке «Открытые модели» или переключите адаптер синтеза ниже на Kokoro-82M HTTP.';
      primaryFix = 'download';
    } else if (piperMissingConfig) {
      nextActionHeadline = `Шаг 1: Рядом с ${piperMissingConfig.filename} не хватает файла .onnx.json`;
      nextActionDetail = 'Для работы Piper обязательно нужен JSON-конфиг голоса. Нажмите кнопку ниже, чтобы автоматически докачать .onnx.json.';
      primaryFix = 'repair-config';
    } else if ((readyPiperModels.length > 0 && !boundTts && voiceConfig.ttsProvider === 'local-piper') || (hasReadyStt && !boundStt && voiceConfig.sttProvider === 'local-whisper')) {
      nextActionHeadline = 'Шаг 2: Назначьте скачанную модель активной';
      nextActionDetail = 'Модель уже есть на диске, но ещё не выбрана в контуре. Нажмите «Подключить к проекту автоматически» — система привяжет модели и включит голосовой режим.';
      primaryFix = 'bind';
    } else if (readyPiperModels.length > 0 && voiceConfig.ttsProvider === 'local-piper' && !ttsBinaryOk) {
      nextActionHeadline = 'Шаг 2: Установите локальный движок озвучки Piper';
      nextActionDetail = piperCanAutoInstall
        ? `Модель «${boundTts?.name ?? readyPiperModels[0].name}» скачана, но в системе не найден бинарник piper. Нажмите «Установить Piper» — OneCoreAI скачает официальный релиз и пропишет путь автоматически.`
        : (voiceInstallStatus?.piper.installNote || `Укажите путь к piper вручную.`);
      primaryFix = 'install-piper';
    } else if (hasReadyStt && voiceConfig.sttProvider === 'local-whisper' && !sttBinaryOk) {
      nextActionHeadline = 'Шаг 2: Подключите раннер распознавания whisper.cpp';
      nextActionDetail = whisperCanAutoInstall
        ? `Модель «${boundStt?.name ?? readySttModels[0].name}» скачана, но не найден бинарник whisper-cli. Нажмите «Установить whisper.cpp» или переключитесь на HTTP Whisper endpoint.`
        : (voiceInstallStatus?.whisper.installNote || 'Укажите путь к whisper-cli вручную или переключитесь на HTTP Whisper endpoint.');
      primaryFix = 'install-whisper';
    } else if (!serverRunning) {
      nextActionHeadline = 'Шаг 3: Запустите локальный голосовой сервер';
      nextActionDetail = 'Движки и модели готовы. Запустите встроенный голосовой сервер (127.0.0.1) и подключите контур к активному проекту.';
      primaryFix = 'start-server';
    } else if (!projectConnected) {
      nextActionHeadline = 'Шаг 4: Подключите голосовой контур к проекту';
      nextActionDetail = 'Сервер запущен, осталось включить голосовой режим для текущего проекта и чата.';
      primaryFix = 'connect-project';
    } else if (!ttsReady && !sttReady) {
      nextActionHeadline = 'Проверьте настройки адаптеров STT / TTS';
      nextActionDetail = voiceRuntimeProbe?.tts.reason || voiceRuntimeProbe?.stt.reason || 'Один из адаптеров требует дополнительной настройки.';
      primaryFix = 'connect-project';
    }

    return {
      hasReadyTts,
      hasReadyStt,
      boundTts,
      boundStt,
      piperMissingConfig,
      ttsReady,
      sttReady,
      ttsBinaryOk,
      sttBinaryOk,
      piperCanAutoInstall,
      whisperCanAutoInstall,
      serverRunning,
      projectConnected,
      nextActionHeadline,
      nextActionDetail,
      primaryFix,
      allReady: ttsReady && sttReady && serverRunning && projectConnected,
    };
  }, [
    activeDownloading,
    activeProject,
    readyKokoroModels.length,
    readyPiperModels,
    readySttModels,
    readyTtsModels,
    voiceConfig.connectedProjectId,
    voiceConfig.sttModelId,
    voiceConfig.sttProvider,
    voiceConfig.ttsModelId,
    voiceConfig.ttsProvider,
    voiceConfig.voiceModeEnabled,
    voiceInstallStatus,
    voiceRuntimeProbe,
    voiceServerStatus,
  ]);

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
      await Promise.all([refreshVoiceRuntimeProbe(), refreshVoiceServerStatus()]);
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
        text: `Загрузка «${item.name}» запущена в ${voiceConfig.voiceModelsDir}. После завершения она автоматически привяжется к контуру.`,
      });
    }
  };

  const handleRepairCompanionConfig = async (model: LocalVoiceModel) => {
    setNotice(null);
    const catalogItem = OPEN_VOICE_MODELS_CATALOG.find(
      (c) => c.id === model.catalogId || c.filename.toLowerCase() === model.filename.toLowerCase(),
    );
    const companionUrl = model.companionConfigUrl || catalogItem?.companionConfigUrl;
    if (!companionUrl) {
      setNotice({
        tone: 'warning',
        text: `Для модели ${model.filename} нет URL автозагрузки .onnx.json. Поместите ${model.filename}.json рядом с файлом модели вручную.`,
      });
      return;
    }
    const res = await startVoiceModelDownload({
      catalogId: catalogItem?.id ?? model.catalogId,
      kind: model.kind,
      engine: model.engine,
      name: model.name,
      filename: model.filename,
      downloadUrl: model.downloadUrl || catalogItem?.downloadUrl || '',
      companionConfigUrl: companionUrl,
      languages: model.languages,
      license: model.license,
      targetDir: voiceConfig.voiceModelsDir,
    });
    if (!res.ok) {
      setNotice({ tone: 'error', text: res.error || 'Не удалось докачать .onnx.json.' });
      return;
    }
    setNotice({ tone: 'success', text: `Запущена докачка конфига .onnx.json для «${model.name}».` });
  };

  const handleInstallEngine = async (engine: 'piper' | 'whisper') => {
    setNotice(null);
    const res = await installVoiceEngine(engine);
    if (!res.ok) {
      setNotice({
        tone: 'error',
        text: res.error || `Не удалось установить ${engine}.`,
      });
      return;
    }
    await refreshVoiceRuntimeProbe();
    setNotice({
      tone: 'success',
      text: res.message || `Движок ${engine} установлен и подключён.`,
    });
  };

  const handleSttProviderChange = (nextProvider: 'local-whisper' | 'openai-compatible') => {
    const patch: Partial<typeof voiceConfig> = { sttProvider: nextProvider };
    if (nextProvider === 'local-whisper') {
      const currentOk = readySttModels.some((m) => m.id === voiceConfig.sttModelId);
      if (!currentOk && readySttModels[0]) {
        patch.sttModelId = readySttModels[0].id;
      }
    }
    updateVoiceConfig(patch);
    void refreshVoiceRuntimeProbe({ ...voiceConfig, ...patch });
  };

  const handleSttModelChange = (nextModelId: string) => {
    updateVoiceConfig({ sttModelId: nextModelId });
    void refreshVoiceRuntimeProbe({ ...voiceConfig, sttModelId: nextModelId });
  };

  const handleTtsProviderChange = (nextProvider: 'local-piper' | 'kokoro-http' | 'openai-compatible') => {
    const patch: Partial<typeof voiceConfig> = { ttsProvider: nextProvider };
    if (nextProvider === 'local-piper') {
      const picked =
        readyPiperModels.find((m) => m.id === voiceConfig.ttsModelId) ??
        readyPiperModels.find((m) => !m.errorMessage?.includes('.onnx.json')) ??
        readyPiperModels[0] ??
        null;
      patch.ttsModelId = picked ? picked.id : '';
      patch.ttsVoiceId = picked ? picked.filename.replace(/\.onnx$/i, '') : '';
      if (picked) {
        const preset = EXPRESSIVE_VOICE_PROFILES.find(
          (p) => p.id.toLowerCase() === patch.ttsVoiceId!.toLowerCase(),
        );
        if (preset?.defaultSpeed) patch.ttsSpeed = preset.defaultSpeed;
      }
    } else if (nextProvider === 'kokoro-http') {
      const pickedKokoro = readyKokoroModels[0] ?? null;
      patch.ttsModelId = pickedKokoro ? pickedKokoro.id : '';
      if (!voiceConfig.ttsEndpointModel || voiceConfig.ttsEndpointModel === 'tts-1-hd') {
        patch.ttsEndpointModel = 'kokoro';
      }
      if (!['af_heart', 'af_bella', 'am_adam'].includes(voiceConfig.ttsVoiceId)) {
        patch.ttsVoiceId = 'af_heart';
      }
    } else {
      patch.ttsModelId = '';
      if (!voiceConfig.ttsEndpointModel || voiceConfig.ttsEndpointModel === 'kokoro') {
        patch.ttsEndpointModel = 'tts-1-hd';
      }
      if (!['nova', 'onyx', 'alloy'].includes(voiceConfig.ttsVoiceId)) {
        patch.ttsVoiceId = 'nova';
      }
    }
    updateVoiceConfig(patch);
    void refreshVoiceRuntimeProbe({ ...voiceConfig, ...patch });
  };

  const handleTtsModelChange = (nextModelId: string) => {
    const picked = readyPiperModels.find((m) => m.id === nextModelId) ?? null;
    if (!picked) {
      const patch = { ttsModelId: '', ttsVoiceId: '' };
      updateVoiceConfig(patch);
      void refreshVoiceRuntimeProbe({ ...voiceConfig, ...patch });
      return;
    }
    const stem = picked.filename.replace(/\.onnx$/i, '');
    const preset = EXPRESSIVE_VOICE_PROFILES.find((p) => p.id.toLowerCase() === stem.toLowerCase());
    const patch = {
      ttsModelId: picked.id,
      ttsVoiceId: stem,
      ...(preset?.defaultSpeed ? { ttsSpeed: preset.defaultSpeed } : {}),
    };
    updateVoiceConfig(patch);
    void refreshVoiceRuntimeProbe({ ...voiceConfig, ...patch });
  };

  const handleTtsVoiceProfileChange = (nextVoiceId: string) => {
    const profile = availableVoiceProfiles.find((v) => v.id === nextVoiceId);
    const patch: Partial<typeof voiceConfig> = {
      ttsVoiceId: nextVoiceId,
      ...(profile?.defaultSpeed ? { ttsSpeed: profile.defaultSpeed } : {}),
    };
    if (voiceConfig.ttsProvider === 'local-piper') {
      const matchingModel =
        (profile?.modelId ? readyPiperModels.find((m) => m.id === profile.modelId) : undefined) ??
        readyPiperModels.find(
          (m) => m.filename.replace(/\.onnx$/i, '').toLowerCase() === nextVoiceId.toLowerCase(),
        );
      if (matchingModel) {
        patch.ttsModelId = matchingModel.id;
      }
    }
    updateVoiceConfig(patch);
    void refreshVoiceRuntimeProbe({ ...voiceConfig, ...patch });
  };

  const handleToggleVoiceServer = async () => {
    setNotice(null);
    if (voiceServerStatus?.status === 'ready') {
      const res = await stopVoiceServer();
      setNotice(
        res.ok
          ? { tone: 'warning', text: 'Голосовой сервер остановлен.' }
          : { tone: 'error', text: res.error || 'Не удалось остановить голосовой сервер.' },
      );
    } else {
      await saveSettings();
      const res = await startVoiceServer({ port: voiceConfig.voiceServerPort });
      if (res.ok && res.server) {
        setNotice({
          tone: res.server.sttReady || res.server.ttsReady ? 'success' : 'warning',
          text:
            res.server.sttReady || res.server.ttsReady
              ? `Голосовой сервер запущен на ${res.server.baseUrl}.`
              : `Голосовой сервер запущен на ${res.server.baseUrl}, но ещё не готовы модели/движки (см. подсказки ниже).`,
        });
      } else {
        setNotice({ tone: 'error', text: res.error || 'Не удалось запустить голосовой сервер.' });
      }
    }
  };

  const handleAutoConnectProject = async () => {
    setNotice(null);
    const res = await connectVoiceToProject({ startServer: true, enableVoiceMode: true });
    if (!res.ok) {
      setNotice({ tone: 'error', text: res.error || 'Не удалось подключить голос к проекту.' });
      return;
    }
    const projLabel = res.connectedProject ? `проекту «${res.connectedProject.name}»` : 'чату';
    if (res.nextSteps && res.nextSteps.length > 0) {
      setNotice({
        tone: 'warning',
        text: `Контур подключён к ${projLabel} и сервер запущен, но требуется ещё шаг: ${res.nextSteps[0]}`,
      });
    } else {
      setNotice({
        tone: 'success',
        text: `Голосовой контур подключён к ${projLabel}, голосовой сервер запущен и готов к работе!`,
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

  const pageTitle =
    view === 'providers'
      ? 'Голосовой сервер'
      : view === 'models'
        ? 'Голосовые модели'
        : 'Голос';

  const pageIcon =
    view === 'providers' ? (
      <Server className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
    ) : view === 'models' ? (
      <AudioWaveform className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
    ) : (
      <Volume2 className="h-5 w-5 text-blue-600 dark:text-blue-400 shrink-0" />
    );

  const noticeBanner = (notice || voiceError || voiceModelsError) ? (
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
  ) : null;

  return (
    <PageLayout>
      <PageHeader
        showSave={view === 'providers' || view === 'settings'}
        actions={[
          {
            id: 'probe-voice',
            label: voiceProbeLoading ? 'Проверка…' : 'Проверить контур',
            variant: 'secondary',
            loading: voiceProbeLoading,
            icon: <RefreshCw className={cn('h-3.5 w-3.5', voiceProbeLoading && 'animate-spin')} />,
            onClick: () => {
              void Promise.all([
                refreshVoiceRuntimeProbe(undefined, { includeVaultCredentials: true }),
                refreshVoiceServerStatus(),
              ]);
            },
          },
        ]}
      >
        <div className="flex items-center gap-2 text-zinc-900 dark:text-zinc-100 min-w-0">
          {pageIcon}
          <h1 className="text-xl font-semibold truncate">{pageTitle}</h1>
        </div>
      </PageHeader>

      {view === 'models' ? (
        <PageContent scrollable={false} contentClassName="flex min-h-0 flex-1 flex-col">
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            <SecondaryTabBar
              ariaLabel="Разделы голосовых моделей"
              selectedId={modelsTab}
              onSelect={(id) => setModelsTab(id as VoiceModelsTabId)}
              items={[
                { id: 'catalog', label: `Открытые модели (${OPEN_VOICE_MODELS_CATALOG.length})`, icon: <Download className="h-3.5 w-3.5" /> },
                { id: 'library', label: `Мои модели и путь (${dedupedLocalModels.length})`, icon: <HardDrive className="h-3.5 w-3.5" /> },
              ]}
              rightSlot={
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={openVoiceProviders}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400 whitespace-nowrap"
                  >
                    <span>Голосовой сервер</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                    <span>Без Windows SAPI</span>
                  </span>
                </div>
              }
            />

            <div className="min-h-0 flex-1 overflow-y-auto pb-5 space-y-5">
              {noticeBanner}

              {modelsTab === 'catalog' && (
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
                      const needsBinaryInstall =
                        local?.status === 'ready' &&
                        ((item.engine === 'piper' && !readinessGuide.ttsBinaryOk) ||
                          (item.engine === 'whisper-cpp' && !readinessGuide.sttBinaryOk));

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
                                  <span className="text-[11px] font-mono text-zinc-500 tabular-nums">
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
                              <div className="text-[11px] text-rose-600 dark:text-rose-400 flex items-center justify-between gap-2">
                                <span>{local.errorMessage}</span>
                                {local.errorMessage.includes('.onnx.json') && (
                                  <button
                                    type="button"
                                    onClick={() => void handleRepairCompanionConfig(local)}
                                    className="underline font-medium shrink-0"
                                  >
                                    Докачать конфиг
                                  </button>
                                )}
                              </div>
                            )}

                            {needsBinaryInstall && (
                              <div className="text-[11px] text-amber-700 dark:text-amber-300 flex items-center justify-between gap-2">
                                <span>
                                  Веса скачаны, но движок {item.engine === 'piper' ? 'Piper' : 'whisper.cpp'} ещё не установлен.
                                </span>
                                <button
                                  type="button"
                                  onClick={openVoiceProviders}
                                  className="inline-flex items-center gap-1 font-medium underline shrink-0"
                                >
                                  <span>Настроить</span>
                                  <ArrowRight className="h-3 w-3" />
                                </button>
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

              {modelsTab === 'library' && (
                <div className="space-y-5">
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

                  <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100 tabular-nums">
                        Локальные и подключённые модели ({dedupedLocalModels.length})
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

                    {dedupedLocalModels.length === 0 ? (
                      <div className="p-6 text-center border border-dashed border-zinc-300 dark:border-zinc-800 rounded-lg text-xs text-zinc-500 dark:text-zinc-400">
                        Локальные голосовые модели пока не добавлены. Скачайте модель во вкладке «Открытые модели» или укажите путь к файлу выше.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {dedupedLocalModels.map((model) => {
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
                                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500 font-mono tabular-nums">
                                    <span>Источник: {model.sourceType}</span>
                                    {model.totalBytes > 0 && <span>Размер: {formatBytesMb(model.totalBytes)}</span>}
                                    {model.computedSha256 && (
                                      <span>SHA256: {model.computedSha256.slice(0, 16)}…</span>
                                    )}
                                    {model.configPath && <span>Конфиг: {model.configPath}</span>}
                                  </div>
                                  {model.errorMessage && (
                                    <div className="text-xs text-rose-600 dark:text-rose-400 flex items-center gap-2">
                                      <span>{model.errorMessage}</span>
                                      {model.errorMessage.includes('.onnx.json') && (
                                        <button
                                          type="button"
                                          onClick={() => void handleRepairCompanionConfig(model)}
                                          className="underline font-medium shrink-0"
                                        >
                                          Докачать .onnx.json
                                        </button>
                                      )}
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
            </div>
          </div>
        </PageContent>
      ) : view === 'providers' ? (
        <PageContent contentClassName="space-y-5 pb-6">
          {noticeBanner}

          {/* Guided Next-Step Assistant Banner */}
          <div
            className={cn(
              'p-4 border space-y-3',
              tokens.cardRadius,
              readinessGuide.allReady
                ? 'border-emerald-500/30 bg-emerald-500/5'
                : 'border-blue-500/30 bg-blue-500/5',
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  {readinessGuide.allReady ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <Wrench className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  )}
                  <span>{readinessGuide.nextActionHeadline}</span>
                </div>
                <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                  {readinessGuide.nextActionDetail}
                </p>
                {voiceInstallStatus?.operation.active && (
                  <div className="text-[11px] font-mono text-blue-700 dark:text-blue-300 flex items-center gap-1.5 pt-1">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    <span>
                      {voiceInstallStatus.operation.message}
                      {typeof voiceInstallStatus.operation.percent === 'number'
                        ? ` (${voiceInstallStatus.operation.percent}%)`
                        : ''}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {readinessGuide.primaryFix === 'download' && (
                  <button
                    type="button"
                    onClick={() => openVoiceModels('catalog')}
                    className={cn('h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5', tokens.inputRadius, tokens.accentButton)}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Открыть голосовые модели</span>
                  </button>
                )}
                {readinessGuide.primaryFix === 'repair-config' && readinessGuide.piperMissingConfig && (
                  <button
                    type="button"
                    onClick={() => void handleRepairCompanionConfig(readinessGuide.piperMissingConfig!)}
                    className={cn('h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5', tokens.inputRadius, tokens.accentButton)}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Докачать .onnx.json</span>
                  </button>
                )}
                {readinessGuide.primaryFix === 'install-piper' && readinessGuide.piperCanAutoInstall && (
                  <button
                    type="button"
                    disabled={voiceServerBusy}
                    onClick={() => void handleInstallEngine('piper')}
                    className={cn('h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50', tokens.inputRadius, tokens.accentButton)}
                  >
                    {voiceServerBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    <span>Установить Piper</span>
                  </button>
                )}
                {readinessGuide.primaryFix === 'install-whisper' && readinessGuide.whisperCanAutoInstall && (
                  <button
                    type="button"
                    disabled={voiceServerBusy}
                    onClick={() => void handleInstallEngine('whisper')}
                    className={cn('h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50', tokens.inputRadius, tokens.accentButton)}
                  >
                    {voiceServerBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    <span>Установить whisper.cpp</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={voiceServerBusy}
                  onClick={() => void handleAutoConnectProject()}
                  className={cn(
                    'h-8 px-3 text-xs font-medium inline-flex items-center gap-1.5 border disabled:opacity-50',
                    tokens.inputRadius,
                    readinessGuide.primaryFix === 'bind' || readinessGuide.primaryFix === 'start-server' || readinessGuide.primaryFix === 'connect-project'
                      ? tokens.accentButton
                      : 'border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                  )}
                >
                  {voiceServerBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
                  <span>Подключить к проекту автоматически</span>
                </button>
              </div>
            </div>

            {/* 4-step compact diagnostic strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => openVoiceModels('catalog')}
                className="text-left p-2.5 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-950/60 hover:border-blue-500/40 transition-colors"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                  <span>1. Модели</span>
                  <span className={cn('tabular-nums', readinessGuide.hasReadyTts || readinessGuide.hasReadyStt ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')}>
                    {readySttModels.length} STT · {readyPiperModels.length} Piper
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 truncate">
                  {readinessGuide.piperMissingConfig
                    ? 'Не хватает .onnx.json'
                    : readinessGuide.hasReadyTts
                      ? readinessGuide.boundTts?.name ?? 'Готовы к подключению'
                      : 'Нажмите, чтобы скачать'}
                </div>
              </button>

              <div className="p-2.5 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-950/60">
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                  <span>2. Движки</span>
                  <span className={cn(readinessGuide.ttsBinaryOk ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')}>
                    {readinessGuide.ttsBinaryOk ? 'Piper OK' : 'Нет Piper'} · {readinessGuide.sttBinaryOk ? 'Whisper OK' : 'Нет Whisper'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2 mt-1">
                  {!readinessGuide.ttsBinaryOk && (
                    readinessGuide.piperCanAutoInstall ? (
                      <button
                        type="button"
                        disabled={voiceServerBusy}
                        onClick={() => void handleInstallEngine('piper')}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
                      >
                        Установить Piper
                      </button>
                    ) : (
                      <span className="text-[11px] text-zinc-500" title={voiceInstallStatus?.piper.installNote}>
                        Piper вручную
                      </span>
                    )
                  )}
                  {!readinessGuide.sttBinaryOk && (
                    readinessGuide.whisperCanAutoInstall ? (
                      <button
                        type="button"
                        disabled={voiceServerBusy}
                        onClick={() => void handleInstallEngine('whisper')}
                        className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
                      >
                        Установить Whisper
                      </button>
                    ) : (
                      <span className="text-[11px] text-zinc-500" title={voiceInstallStatus?.whisper.installNote}>
                        Whisper: укажите путь / HTTP
                      </span>
                    )
                  )}
                  {readinessGuide.ttsBinaryOk && readinessGuide.sttBinaryOk && (
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">Оба раннера найдены</span>
                  )}
                </div>
              </div>

              <div className="p-2.5 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-950/60">
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                  <span>3. Голосовой сервер</span>
                  <span className={cn(readinessGuide.serverRunning ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')}>
                    {readinessGuide.serverRunning ? 'Запущен' : 'Остановлен'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 mt-1">
                  <span className="font-mono text-[10px] text-zinc-500 truncate">
                    {voiceServerStatus?.baseUrl ?? `http://127.0.0.1:${voiceConfig.voiceServerPort ?? 8090}/v1`}
                  </span>
                  <button
                    type="button"
                    disabled={voiceServerBusy}
                    onClick={() => void handleToggleVoiceServer()}
                    className="text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline shrink-0 disabled:opacity-50"
                  >
                    {readinessGuide.serverRunning ? 'Стоп' : 'Запустить'}
                  </button>
                </div>
              </div>

              <div className="p-2.5 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-950/60">
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
                  <span>4. Проект и чат</span>
                  <span className={cn(readinessGuide.projectConnected ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400')}>
                    {readinessGuide.projectConnected ? 'Подключён' : 'Не подключён'}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 truncate">
                  {activeProject ? `Проект: ${activeProject.name}` : 'Глобальный чат'}
                </div>
              </div>
            </div>
          </div>

          {/* Honest Probe Cards */}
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

          {/* Managed Voice Server & Project Connection Card */}
          <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 text-blue-600 dark:text-blue-400" />
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Локальный голосовой сервер и автоподключение к проекту
                </h2>
              </div>
              <span
                className={cn(
                  'px-2.5 py-0.5 rounded border text-[11px] font-semibold',
                  voiceServerStatus?.status === 'ready'
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : voiceServerStatus?.status === 'error'
                      ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : 'border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300',
                )}
              >
                {voiceServerStatus?.status === 'ready'
                  ? `Сервер активен · ${voiceServerStatus.baseUrl}`
                  : voiceServerStatus?.status === 'starting'
                    ? 'Запускается…'
                    : voiceServerStatus?.status === 'error'
                      ? 'Ошибка сервера'
                      : 'Остановлен'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-3">
                <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                  Порт голосового сервера (127.0.0.1)
                </label>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={voiceConfig.voiceServerPort ?? 8090}
                  onChange={(e) => updateVoiceConfig({ voiceServerPort: Number(e.target.value) || 8090 })}
                  className={cn(
                    'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 font-mono text-xs tabular-nums',
                    tokens.inputRadius,
                  )}
                />
              </div>
              <div className="md:col-span-9 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={voiceServerBusy}
                  onClick={() => void handleToggleVoiceServer()}
                  className={cn(
                    'h-9 px-3.5 text-xs font-medium inline-flex items-center gap-1.5 border disabled:opacity-50',
                    tokens.inputRadius,
                    voiceServerStatus?.status === 'ready'
                      ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20'
                      : tokens.accentButton,
                  )}
                >
                  {voiceServerBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : voiceServerStatus?.status === 'ready' ? (
                    <Square className="h-3.5 w-3.5" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {voiceServerStatus?.status === 'ready'
                      ? 'Остановить голосовой сервер'
                      : 'Запустить голосовой сервер'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={voiceServerBusy}
                  onClick={() => void handleAutoConnectProject()}
                  className={cn(
                    'h-9 px-3.5 border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50',
                    tokens.inputRadius,
                  )}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>Подключить к проекту и запустить</span>
                </button>

                {!voiceInstallStatus?.piper.installed && readinessGuide.piperCanAutoInstall && (
                  <button
                    type="button"
                    disabled={voiceServerBusy}
                    onClick={() => void handleInstallEngine('piper')}
                    className={cn(
                      'h-9 px-3 border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50',
                      tokens.inputRadius,
                    )}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Установить Piper</span>
                  </button>
                )}

                {!voiceInstallStatus?.whisper.installed && readinessGuide.whisperCanAutoInstall && (
                  <button
                    type="button"
                    disabled={voiceServerBusy}
                    onClick={() => void handleInstallEngine('whisper')}
                    className={cn(
                      'h-9 px-3 border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50',
                      tokens.inputRadius,
                    )}
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Установить whisper.cpp</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowServerLogs((v) => !v)}
                  className={cn(
                    'h-9 px-3 border border-zinc-200 dark:border-zinc-800 text-xs inline-flex items-center gap-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                    tokens.inputRadius,
                  )}
                >
                  <Terminal className="h-3.5 w-3.5" />
                  <span>{showServerLogs ? 'Скрыть журнал' : 'Журнал сервера'}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span className="font-mono">
                Runtime root: {voiceInstallStatus?.runtimeRoot ?? '~/.onecoreai/runtimes/voice'}
              </span>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => openVoiceModels('catalog')}
                  className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                >
                  Голосовые модели →
                </button>
                <button
                  type="button"
                  onClick={openVoiceSettings}
                  className="text-blue-600 dark:text-blue-400 hover:underline font-medium"
                >
                  Настройки голоса и тест →
                </button>
              </div>
            </div>

            {voiceServerStatus?.error && (
              <div className="text-xs text-rose-600 dark:text-rose-400">
                {voiceServerStatus.error}
              </div>
            )}

            {showServerLogs && (
              <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-950 text-zinc-200 font-mono text-[11px] max-h-40 overflow-y-auto space-y-1">
                {voiceServerStatus?.logs?.length ? (
                  voiceServerStatus.logs.map((line, i) => <div key={i}>{line}</div>)
                ) : (
                  <div className="text-zinc-500">Событий голосового сервера пока нет.</div>
                )}
              </div>
            )}
          </div>

          {/* STT & TTS Adapter Config Grid */}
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
                      handleSttProviderChange(e.target.value as 'local-whisper' | 'openai-compatible')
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
                      onChange={(e) => handleSttModelChange(e.target.value)}
                      className={cn(
                        'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                        tokens.inputRadius,
                      )}
                    >
                      <option value="">— Не выбрана (скачайте в разделе «Голосовые модели») —</option>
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
                        placeholder="http://127.0.0.1:8090/v1"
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

            {/* TTS Adapter Card */}
            <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                  <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                    Нейро-TTS провайдер и движок
                  </h2>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                  Адаптер синтеза речи
                </label>
                <select
                  value={voiceConfig.ttsProvider}
                  onChange={(e) =>
                    handleTtsProviderChange(
                      e.target.value as 'local-piper' | 'kokoro-http' | 'openai-compatible',
                    )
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
                      Активная локальная TTS-модель (.onnx Piper)
                    </label>
                    <select
                      value={readyPiperModels.some((m) => m.id === voiceConfig.ttsModelId) ? voiceConfig.ttsModelId : ''}
                      onChange={(e) => handleTtsModelChange(e.target.value)}
                      className={cn(
                        'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs',
                        tokens.inputRadius,
                      )}
                    >
                      <option value="">— Не выбрана (скачайте в разделе «Голосовые модели») —</option>
                      {readyPiperModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.name} ({model.filename})
                          {model.errorMessage?.includes('.onnx.json') ? ' — нет .onnx.json' : ''}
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
                        onBlur={() => void refreshVoiceRuntimeProbe()}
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

              {/* Inline TTS Dependencies Checklist */}
              <div className="p-3 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60 space-y-1.5 text-[11px]">
                <div className="font-semibold text-zinc-700 dark:text-zinc-200">
                  Зависимости выбранного адаптера TTS
                </div>
                {voiceConfig.ttsProvider === 'local-piper' ? (
                  <div className="space-y-1 text-zinc-600 dark:text-zinc-400">
                    <div className="flex items-center justify-between gap-2">
                      <span>1. Движок Piper (бинарник)</span>
                      <span className={readinessGuide.ttsBinaryOk ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                        {readinessGuide.ttsBinaryOk ? 'Найден' : 'Отсутствует'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>2. Веса голоса (.onnx)</span>
                      <span className={selectedPiperModel ? 'text-emerald-600 dark:text-emerald-400 font-medium truncate max-w-[200px]' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                        {selectedPiperModel ? selectedPiperModel.filename : 'Не выбрана'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>3. Конфигурация (.onnx.json)</span>
                      {selectedPiperModel && selectedPiperModel.errorMessage?.includes('.onnx.json') ? (
                        <button
                          type="button"
                          onClick={() => void handleRepairCompanionConfig(selectedPiperModel)}
                          className="text-rose-600 dark:text-rose-400 underline font-medium"
                        >
                          Докачать .onnx.json
                        </button>
                      ) : (
                        <span className={selectedPiperModel ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-zinc-400'}>
                          {selectedPiperModel ? 'Проверен' : 'Ожидает модель'}
                        </span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1 text-zinc-600 dark:text-zinc-400">
                    <div className="flex items-center justify-between gap-2">
                      <span>1. HTTP-сервер ({voiceConfig.ttsProvider})</span>
                      <span className={voiceRuntimeProbe?.tts.endpointReachable ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-amber-600 dark:text-amber-400 font-medium'}>
                        {voiceRuntimeProbe?.tts.endpointReachable ? 'Отвечает' : 'Недоступен'}
                      </span>
                    </div>
                    {voiceConfig.ttsProvider === 'kokoro-http' && (
                      <div className="flex items-center justify-between gap-2">
                        <span>2. Локальные веса Kokoro-82M (.onnx)</span>
                        <span className={readyKokoroModels.length > 0 ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-zinc-500'}>
                          {readyKokoroModels.length > 0 ? 'Скачаны на диск' : 'Необязательно при внешнем сервере'}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex justify-end">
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
                  <span>Сохранить конфигурацию сервера</span>
                </button>
              </div>
            </div>
          </div>
        </PageContent>
      ) : (
        /* view === 'settings' -> Настройки → Голос (User Preferences, Voice Profile, Live Audio Preview) */
        <PageContent contentClassName="space-y-5 pb-6">
          {noticeBanner}

          <div className={cn('p-4 border flex flex-wrap items-center justify-between gap-3', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                <span>Состояние голосового контура:</span>
                <span className={readinessGuide.sttReady ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                  STT {readinessGuide.sttReady ? 'готов' : 'не настроен'}
                </span>
                <span>·</span>
                <span className={readinessGuide.ttsReady ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                  TTS {readinessGuide.ttsReady ? 'готов' : 'не настроен'}
                </span>
                <span>·</span>
                <span className={readinessGuide.serverRunning ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500'}>
                  Сервер {readinessGuide.serverRunning ? 'запущен' : 'остановлен'}
                </span>
              </div>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Управление движками и сервером — в «Провайдеры → Голосовой сервер», загрузка моделей — в «Модели → Голосовые модели».
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={openVoiceProviders}
                className={cn(
                  'h-8 px-3 border border-zinc-200 dark:border-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-900',
                  tokens.inputRadius,
                )}
              >
                <Server className="h-3.5 w-3.5" />
                <span>Голосовой сервер</span>
              </button>
              <button
                type="button"
                onClick={() => openVoiceModels('catalog')}
                className={cn(
                  'h-8 px-3 border border-zinc-200 dark:border-zinc-800 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-zinc-100 dark:hover:bg-zinc-900',
                  tokens.inputRadius,
                )}
              >
                <Download className="h-3.5 w-3.5" />
                <span>Голосовые модели</span>
              </button>
              <button
                type="button"
                disabled={voiceServerBusy}
                onClick={() => void handleAutoConnectProject()}
                className={cn(
                  'h-8 px-3 border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50',
                  tokens.inputRadius,
                )}
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>Подключить к проекту</span>
              </button>
            </div>
          </div>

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

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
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

              <label className="flex items-start gap-3 p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={voiceConfig.autoConnectToProject !== false}
                  onChange={(e) => updateVoiceConfig({ autoConnectToProject: e.target.checked })}
                  className="mt-0.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500"
                />
                <div>
                  <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    Автопривязка к проекту
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
                    Автоматически привязывать скачанные модели к активному проекту.
                  </div>
                </div>
              </label>
            </div>
          </div>

          {/* Expressive Voice Profile & Speech Parameters */}
          <div className={cn('p-5 border space-y-4', tokens.cardRadius, tokens.cardBg, tokens.cardBorder)}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  Нейро-TTS и выразительные голоса
                </h2>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Без Windows SAPI</span>
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    Выразительный голосовой профиль
                  </label>
                  <span className="text-[10px] font-mono text-zinc-500 tabular-nums">
                    Доступно в системе: {availableVoiceProfiles.length}
                  </span>
                </div>
                <select
                  value={effectiveSelectedVoiceId}
                  disabled={availableVoiceProfiles.length === 0}
                  onChange={(e) => handleTtsVoiceProfileChange(e.target.value)}
                  className={cn(
                    'w-full h-9 px-3 border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-xs disabled:opacity-60',
                    tokens.inputRadius,
                  )}
                >
                  {availableVoiceProfiles.length === 0 ? (
                    <option value="">
                      {voiceConfig.ttsProvider === 'local-piper'
                        ? '— В системе нет скачанных голосов Piper (скачайте в «Голосовые модели») —'
                        : '— Сервер синтеза недоступен — проверьте «Голосовой сервер» —'}
                    </option>
                  ) : (
                    availableVoiceProfiles.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.label}
                      </option>
                    ))
                  )}
                </select>
                {availableVoiceProfiles.length === 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-700 dark:text-amber-300">
                    <span>
                      {voiceConfig.ttsProvider === 'local-piper'
                        ? 'Выбор профиля заблокирован, пока модель .onnx не загружена на диск.'
                        : `Не удалось подключиться к ${voiceConfig.ttsEndpointUrl}.`}
                    </span>
                    {voiceConfig.ttsProvider === 'local-piper' ? (
                      <button
                        type="button"
                        onClick={() => openVoiceModels('catalog', 'tts')}
                        className="font-medium underline"
                      >
                        Скачать голос →
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void refreshVoiceRuntimeProbe(undefined, { includeVaultCredentials: true })}
                        className="font-medium underline"
                      >
                        Проверить endpoint
                      </button>
                    )}
                  </div>
                )}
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
                Активный голос: <span className="font-mono">{effectiveSelectedVoiceId || 'не выбран'}</span>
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
                disabled={voiceState !== 'speaking' && !readinessGuide.ttsReady}
                onClick={() => void handlePreviewSpeak()}
                title={readinessGuide.ttsReady ? 'Озвучить фразу выбранным голосом' : 'Сначала подготовьте TTS в «Голосовом сервере» и «Голосовых моделях»'}
                className={cn(
                  'h-9 px-3.5 border text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50',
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
        </PageContent>
      )}
    </PageLayout>
  );
};
