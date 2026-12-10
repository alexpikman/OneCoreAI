import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Folder, Loader2, RotateCcw, Save } from 'lucide-react';
import { PageContent } from '../../components/layout/PageContent';
import { PageHeader } from '../../components/layout/PageHeader';
import { PageLayout } from '../../components/layout/StandardPageLayout';
import { apiFetch } from '../../utils/apiFetch';

type StoragePathKey =
  | 'settingsDir' | 'savesDir' | 'modelsDir' | 'voiceDir' | 'voiceModelsDir'
  | 'projectsDir' | 'reposDir' | 'workspacesDir' | 'logsDir' | 'databaseDir'
  | 'operationsDir' | 'runtimesDir' | 'voiceRuntimeDir' | 'llamaCppRuntimeDir'
  | 'installersDir' | 'binDir' | 'cacheDir' | 'tempDir' | 'chatsDir';

type StorageOverrides = Partial<Record<StoragePathKey, string>>;

const PATH_ITEMS: { key: StoragePathKey; label: string; description: string }[] = [
  { key: 'settingsDir', label: 'SETTINGS', description: 'Настройки приложения, ключи и конфигурации интерфейса' },
  { key: 'savesDir', label: 'SAVES', description: 'Сохранения и архивы рабочих данных' },
  { key: 'modelsDir', label: 'MODELS', description: 'Локальные AI-модели' },
  { key: 'voiceDir', label: 'VOICE', description: 'Данные голосовой подсистемы' },
  { key: 'voiceModelsDir', label: 'VOICE / models', description: 'Голосовые модели' },
  { key: 'projectsDir', label: 'PROJECTS', description: 'Локальные каталоги проектов OneCoreAI' },
  { key: 'reposDir', label: 'PROJECTS / repos', description: 'Клонированные Git-репозитории' },
  { key: 'workspacesDir', label: 'PROJECTS / workspaces', description: 'Рабочие пространства проектов' },
  { key: 'logsDir', label: 'LOGS', description: 'Журналы, история токенов и запросов' },
  { key: 'databaseDir', label: 'DATABASE', description: 'Манифесты, реестры и база данных приложения' },
  { key: 'operationsDir', label: 'DATABASE / operations', description: 'Реестр операций' },
  { key: 'runtimesDir', label: 'RUNTIMES', description: 'Установленные локальные среды выполнения' },
  { key: 'voiceRuntimeDir', label: 'RUNTIMES / voice', description: 'Исполняемые файлы голосового runtime' },
  { key: 'llamaCppRuntimeDir', label: 'RUNTIMES / llama.cpp', description: 'Исполняемые файлы llama.cpp' },
  { key: 'installersDir', label: 'INSTALLERS', description: 'Загруженные установочные пакеты' },
  { key: 'binDir', label: 'BIN', description: 'Управляемые исполняемые файлы и утилиты' },
  { key: 'cacheDir', label: 'CACHE', description: 'Временный кэш приложения' },
  { key: 'tempDir', label: 'TEMP', description: 'Временные файлы и промежуточные результаты' },
  { key: 'chatsDir', label: 'CHATS', description: 'История чатов' },
];

function joinPath(parent: string, child: string): string {
  const separator = parent.includes('\\\\') ? '\\\\' : '/';
  return `${parent.replace(/[\\\\/]+$/, '')}${separator}${child}`;
}

function resolvePaths(dataRoot: string, overrides: StorageOverrides): Record<StoragePathKey, string> {
  const root = dataRoot.trim();
  const resolve = (key: StoragePathKey, parent: string, name: string) => overrides[key]?.trim() || joinPath(parent, name);
  const settingsDir = resolve('settingsDir', root, 'SETTINGS');
  const savesDir = resolve('savesDir', root, 'SAVES');
  const modelsDir = resolve('modelsDir', root, 'MODELS');
  const voiceDir = resolve('voiceDir', root, 'VOICE');
  const voiceModelsDir = resolve('voiceModelsDir', voiceDir, 'models');
  const projectsDir = resolve('projectsDir', root, 'PROJECTS');
  const reposDir = resolve('reposDir', projectsDir, 'repos');
  const workspacesDir = resolve('workspacesDir', projectsDir, 'workspaces');
  const logsDir = resolve('logsDir', root, 'LOGS');
  const databaseDir = resolve('databaseDir', root, 'DATABASE');
  const operationsDir = resolve('operationsDir', databaseDir, 'operations');
  const runtimesDir = resolve('runtimesDir', root, 'RUNTIMES');
  const voiceRuntimeDir = resolve('voiceRuntimeDir', runtimesDir, 'voice');
  const llamaCppRuntimeDir = resolve('llamaCppRuntimeDir', runtimesDir, 'llama.cpp');
  const installersDir = resolve('installersDir', root, 'INSTALLERS');
  const binDir = resolve('binDir', root, 'BIN');
  const cacheDir = resolve('cacheDir', root, 'CACHE');
  const tempDir = resolve('tempDir', root, 'TEMP');
  const chatsDir = resolve('chatsDir', root, 'CHATS');
  return {
    settingsDir, savesDir, modelsDir, voiceDir, voiceModelsDir, projectsDir, reposDir,
    workspacesDir, logsDir, databaseDir, operationsDir, runtimesDir, voiceRuntimeDir,
    llamaCppRuntimeDir, installersDir, binDir, cacheDir, tempDir, chatsDir,
  };
}

interface StorageResponse {
  ok?: boolean;
  dataRoot: string;
  paths: Record<StoragePathKey, string>;
  overrides: StorageOverrides;
  restartRequired?: boolean;
  error?: string;
}

export const StorageSettingsPage: React.FC = () => {
  const [dataRoot, setDataRoot] = useState('');
  const [overrides, setOverrides] = useState<StorageOverrides>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const paths = useMemo(() => resolvePaths(dataRoot, overrides), [dataRoot, overrides]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await apiFetch('/api/storage/paths');
        const data = (await response.json()) as StorageResponse;
        if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
        if (!cancelled) {
          setDataRoot(data.dataRoot);
          setOverrides(data.overrides ?? {});
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Не удалось загрузить пути хранения');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, []);

  const pickDirectory = async (onSelected: (value: string) => void) => {
    try {
      const response = await apiFetch('/api/fs/pick-native', { method: 'POST' });
      const result = (await response.json()) as { supported?: boolean; selectedPath?: string; cancelled?: boolean; reason?: string };
      if (result.selectedPath) onSelected(result.selectedPath);
      else if (!result.cancelled) setError(result.reason || 'Не удалось открыть выбор папки');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось открыть выбор папки');
    }
  };

  const updatePath = (key: StoragePathKey, value: string) => {
    setOverrides((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };

  const resetPath = (key: StoragePathKey) => {
    setOverrides((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const response = await apiFetch('/api/storage/paths', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataRoot, overrides }),
      });
      const data = (await response.json()) as StorageResponse;
      if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
      setDataRoot(data.dataRoot);
      setOverrides(data.overrides ?? {});
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось сохранить пути хранения');
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageLayout>
      <PageHeader
        contextContent={
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Настройте расположение каждой папки данных OneCoreAI
          </p>
        }
      >
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-zinc-900 dark:text-zinc-100">Хранение данных</h1>
        </div>
      </PageHeader>
      <PageContent contentClassName="space-y-5 pb-6">
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-sm text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" /> Загрузка путей...</div>
        ) : (
          <>
            <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="mb-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">Корневая папка DATA</div>
              <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">Базовое расположение. Папки без индивидуального пути будут создаваться внутри неё.</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  value={dataRoot}
                  onChange={(event) => { setDataRoot(event.target.value); setSaved(false); }}
                  className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-sm text-zinc-900 outline-none focus:border-blue-500 dark:border-zinc-700 dark:text-zinc-100"
                  spellCheck={false}
                />
                <button type="button" onClick={() => void pickDirectory(setDataRoot)} className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                  <Folder className="h-4 w-4" /> Выбрать
                </button>
              </div>
            </section>

            <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
              <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
                <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Каталоги данных</div>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">Каждую папку можно вынести отдельно. Вложенные папки следуют за родительской, пока для них не задан собственный путь.</p>
              </div>
              <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {PATH_ITEMS.map((item) => (
                  <div key={item.key} className="space-y-2 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-medium text-zinc-800 dark:text-zinc-100">{item.label}</div>
                      {overrides[item.key] ? (
                        <button type="button" onClick={() => resetPath(item.key)} className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">
                          <RotateCcw className="h-3 w-3" /> По умолчанию
                        </button>
                      ) : (
                        <span className="text-xs text-zinc-400">По умолчанию</span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">{item.description}</p>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <input
                        value={paths[item.key] ?? ''}
                        onChange={(event) => updatePath(item.key, event.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-transparent px-3 py-2 text-xs text-zinc-700 outline-none focus:border-blue-500 dark:border-zinc-700 dark:text-zinc-200"
                        spellCheck={false}
                      />
                      <button type="button" onClick={() => void pickDirectory((value) => updatePath(item.key, value))} className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-xs text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                        <Folder className="h-3.5 w-3.5" /> Выбрать
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
                {saved && <p className="text-sm text-emerald-600 dark:text-emerald-400">Пути сохранены. Перезапустите OneCoreAI для применения.</p>}
              </div>
              <button type="button" onClick={() => void save()} disabled={saving || !dataRoot.trim()} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Сохранить пути
              </button>
            </div>

            <div className="flex items-start gap-2 rounded-lg border border-amber-300/70 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>Изменение путей не перемещает и не копирует существующие файлы. Перед сменой расположения вручную закройте приложение и при необходимости скопируйте данные в новые папки. Для применения настроек требуется перезапуск.</p>
            </div>
          </>
        )}
      </PageContent>
    </PageLayout>
  );
};
