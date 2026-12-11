import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import type { VoiceEngineInstallStatus, VoiceInstallOperationProgress } from '../src/types/onecore';
import { getVoiceRuntimeDir } from './paths';
import { saveVoiceConfigPatch } from './settingsManager';

const execFileAsync = promisify(execFile);

const MAX_RUNTIME_ARCHIVE_BYTES = 512 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 8 * 60 * 1000;
const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);

interface GithubAsset {
  name: string;
  size: number;
  digest?: string | null;
  browser_download_url: string;
}

interface GithubRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  html_url: string;
  assets: GithubAsset[];
}

let operationProgress: VoiceInstallOperationProgress = {
  active: false,
  engine: null,
  phase: 'idle',
  message: 'Ожидание операции',
  percent: null,
  updatedAt: new Date().toISOString(),
};

let activeInstallPromise: Promise<{ engine: 'piper' | 'whisper'; executablePath: string; version: string }> | null = null;

const BINARY_CACHE_TTL_MS = 5_000;
const binaryLookupCache = new Map<
  string,
  { result: { found: boolean; executablePath: string | null; version: string | null }; cachedAt: number }
>();
const binaryLookupInFlight = new Map<
  string,
  Promise<{ found: boolean; executablePath: string | null; version: string | null }>
>();
const installStatusInFlight = new Map<string, Promise<VoiceEngineInstallStatus>>();

export function invalidateVoiceBinaryCache(): void {
  binaryLookupCache.clear();
  binaryLookupInFlight.clear();
  installStatusInFlight.clear();
}

function setOperationProgress(patch: Partial<VoiceInstallOperationProgress>): void {
  operationProgress = {
    ...operationProgress,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
}

export function getVoiceInstallOperationProgress(): VoiceInstallOperationProgress {
  return { ...operationProgress };
}

export function getVoiceRuntimeRoot(): string {
  return getVoiceRuntimeDir();
}

function findExecutableInDir(root: string, candidateNames: Set<string>): string | null {
  if (!fs.existsSync(root)) return null;
  const pending = [root];
  let inspected = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      inspected += 1;
      if (inspected > 10_000) return null;
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(full);
      } else if (entry.isFile() && candidateNames.has(entry.name.toLowerCase())) {
        return full;
      }
    }
  }
  return null;
}

function expandBasicUserPath(input: string): string {
  const home = os.homedir();
  return path.resolve(
    input
      .trim()
      .replace(/^~(?=$|[\\/])/, home)
      .replace(/%USERPROFILE%/gi, home)
      .replace(/%HOME%/gi, home)
      .replace(/%LOCALAPPDATA%/gi, process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'))
      .replaceAll('$HOME', home),
  );
}

async function resolveBinaryCandidateUncached(
  configuredInput: string | undefined,
  managedSubdir: 'piper' | 'whisper',
  binaryNames: string[],
): Promise<{ found: boolean; executablePath: string | null; version: string | null }> {
  const candidates: string[] = [];
  const configured = configuredInput?.trim() || '';

  if (configured) {
    const looksLikePath =
      path.isAbsolute(configured) ||
      configured.includes('/') ||
      configured.includes('\\') ||
      configured.startsWith('~') ||
      configured.includes('%');
    if (looksLikePath) {
      try {
        const expanded = expandBasicUserPath(configured);
        if (fs.existsSync(expanded) && fs.statSync(expanded).isFile()) {
          candidates.push(expanded);
        }
      } catch {
        // ignore invalid configured path
      }
    } else if (/^[a-zA-Z0-9._-]{1,64}$/.test(configured)) {
      candidates.push(configured);
    }
  }

  const managedDir = path.join(getVoiceRuntimeRoot(), managedSubdir);
  const managedHit = findExecutableInDir(managedDir, new Set(binaryNames.map((n) => n.toLowerCase())));
  if (managedHit) candidates.push(managedHit);

  for (const name of binaryNames) {
    candidates.push(path.join(process.cwd(), 'bin', name));
    candidates.push(path.join(process.cwd(), name));
    candidates.push(path.join(path.dirname(process.execPath), name));
    if (process.platform !== 'win32') {
      candidates.push(path.join(os.homedir(), '.local', 'bin', name));
      candidates.push(path.join('/usr/local/bin', name));
      candidates.push(path.join('/usr/bin', name));
    }
  }

  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of binaryNames) {
      candidates.push(path.join(dir, name));
    }
  }

  const unique = Array.from(new Set(candidates.filter(Boolean)));
  for (const candidate of unique) {
    const isBareCommand = !candidate.includes('/') && !candidate.includes('\\') && !path.isAbsolute(candidate);
    if (!isBareCommand) {
      if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
      if (process.platform !== 'win32') {
        try {
          fs.accessSync(candidate, fs.constants.X_OK);
        } catch {
          continue;
        }
      }
      return {
        found: true,
        executablePath: candidate,
        version: null,
      };
    }
    try {
      const finder = process.platform === 'win32' ? 'where' : 'which';
      const { stdout } = await execFileAsync(finder, [candidate], {
        windowsHide: true,
        timeout: 2_000,
      });
      const first = stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
      if (first && fs.existsSync(first)) {
        if (process.platform !== 'win32') {
          try {
            fs.accessSync(first, fs.constants.X_OK);
          } catch {
            continue;
          }
        }
        return {
          found: true,
          executablePath: first,
          version: null,
        };
      }
    } catch {
      // not in PATH
    }
  }

  return { found: false, executablePath: null, version: null };
}

async function resolveBinaryCandidate(
  configuredInput: string | undefined,
  managedSubdir: 'piper' | 'whisper',
  binaryNames: string[],
): Promise<{ found: boolean; executablePath: string | null; version: string | null }> {
  const key = `${getVoiceRuntimeRoot()}|${managedSubdir}|${configuredInput?.trim() ?? ''}|${binaryNames.join(',')}`;
  const cached = binaryLookupCache.get(key);
  if (cached && Date.now() - cached.cachedAt < BINARY_CACHE_TTL_MS) {
    if (!cached.result.found || (cached.result.executablePath && fs.existsSync(cached.result.executablePath))) {
      return cached.result;
    }
    binaryLookupCache.delete(key);
  }
  const existing = binaryLookupInFlight.get(key);
  if (existing) {
    return existing;
  }
  const pending = resolveBinaryCandidateUncached(configuredInput, managedSubdir, binaryNames)
    .then((result) => {
      binaryLookupCache.set(key, { result, cachedAt: Date.now() });
      return result;
    })
    .finally(() => {
      if (binaryLookupInFlight.get(key) === pending) {
        binaryLookupInFlight.delete(key);
      }
    });
  binaryLookupInFlight.set(key, pending);
  return pending;
}

export async function findVoiceBinary(
  kind: 'stt' | 'tts',
  configuredInput?: string,
): Promise<{ found: boolean; resolvedPath: string | null }> {
  const names = kind === 'tts'
    ? (process.platform === 'win32' ? ['piper.exe', 'piper'] : ['piper'])
    : (process.platform === 'win32'
        ? ['whisper-cli.exe', 'main.exe', 'whisper-cli', 'whisper']
        : ['whisper-cli', 'main', 'whisper']);
  const hit = await resolveBinaryCandidate(configuredInput, kind === 'tts' ? 'piper' : 'whisper', names);
  return { found: hit.found, resolvedPath: hit.executablePath };
}

export async function getVoiceInstallationStatus(
  sttBinaryPath = 'whisper-cli',
  ttsBinaryPath = 'piper',
): Promise<VoiceEngineInstallStatus> {
  const statusKey = `${getVoiceRuntimeRoot()}|${sttBinaryPath}|${ttsBinaryPath}`;
  const inFlight = installStatusInFlight.get(statusKey);
  if (inFlight) {
    const snapshot = await inFlight;
    return { ...snapshot, operation: getVoiceInstallOperationProgress() };
  }

  const pending = (async (): Promise<VoiceEngineInstallStatus> => {
    const piperNames = process.platform === 'win32' ? ['piper.exe', 'piper'] : ['piper'];
    const whisperCliNames = process.platform === 'win32'
      ? ['whisper-cli.exe', 'main.exe', 'whisper-cli']
      : ['whisper-cli', 'main', 'whisper'];
    const whisperSrvNames = process.platform === 'win32'
      ? ['whisper-server.exe', 'server.exe']
      : ['whisper-server'];

    const [piperHit, whisperCliHit, whisperSrvHit] = await Promise.all([
      resolveBinaryCandidate(ttsBinaryPath, 'piper', piperNames),
      resolveBinaryCandidate(sttBinaryPath, 'whisper', whisperCliNames),
      resolveBinaryCandidate(undefined, 'whisper', whisperSrvNames),
    ]);

  const plat = process.platform;
  const arch = process.arch;
  const piperCanAutoInstall =
    (plat === 'win32' && arch === 'x64') ||
    (plat === 'linux' && (arch === 'x64' || arch === 'arm64')) ||
    (plat === 'darwin' && (arch === 'x64' || arch === 'arm64'));
  const whisperCanAutoInstall = plat === 'win32' && (arch === 'x64' || arch === 'ia32');

  return {
    runtimeRoot: getVoiceRuntimeRoot(),
    piper: {
      installed: piperHit.found,
      executablePath: piperHit.executablePath,
      version: piperHit.version,
      canAutoInstall: piperCanAutoInstall,
      installNote: piperCanAutoInstall
        ? 'Доступна автоустановка официального релиза rhasspy/piper.'
        : `Готовые сборки Piper для ${plat}/${arch} не публикуются — укажите путь к piper вручную или используйте HTTP TTS.`,
    },
      whisper: {
        installed: whisperCliHit.found,
        executablePath: whisperCliHit.executablePath,
        serverExecutablePath: whisperSrvHit.executablePath,
        version: whisperCliHit.version,
        canAutoInstall: whisperCanAutoInstall,
        installNote: whisperCanAutoInstall
          ? 'Доступна автоустановка официального релиза ggml-org/whisper.cpp.'
          : `Официальные бинарники whisper.cpp на GitHub собираются только для Windows. На ${plat}/${arch} установите whisper-cli через пакетный менеджер или используйте HTTP Whisper.`,
      },
      operation: getVoiceInstallOperationProgress(),
    };
  })().finally(() => {
    if (installStatusInFlight.get(statusKey) === pending) {
      installStatusInFlight.delete(statusKey);
    }
  });

  installStatusInFlight.set(statusKey, pending);
  return pending;
}

function selectAssetForPlatform(engine: 'piper' | 'whisper', releases: GithubRelease[]): { release: GithubRelease; asset: GithubAsset } {
  const plat = process.platform;
  const arch = process.arch;

  for (const release of releases) {
    if (release.draft) continue;
    const assets = Array.isArray(release.assets) ? release.assets : [];

    let match: GithubAsset | undefined;
    if (engine === 'piper') {
      if (plat === 'win32' && arch === 'x64') {
        match = assets.find((a) => /^piper_windows_amd64\.zip$/i.test(a.name));
      } else if (plat === 'linux' && arch === 'x64') {
        match = assets.find((a) => /^piper_linux_x86_64\.tar\.gz$/i.test(a.name));
      } else if (plat === 'linux' && arch === 'arm64') {
        match = assets.find((a) => /^piper_linux_aarch64\.tar\.gz$/i.test(a.name));
      } else if (plat === 'darwin' && arch === 'arm64') {
        match = assets.find((a) => /^piper_macos_aarch64\.tar\.gz$/i.test(a.name));
      } else if (plat === 'darwin' && arch === 'x64') {
        match = assets.find((a) => /^piper_macos_x64\.tar\.gz$/i.test(a.name));
      }
    } else {
      if (plat === 'win32' && arch === 'x64') {
        match = assets.find((a) => /^whisper-bin-x64\.zip$/i.test(a.name));
      } else if (plat === 'win32' && arch === 'ia32') {
        match = assets.find((a) => /^whisper-bin-Win32\.zip$/i.test(a.name));
      }
    }

    if (match && match.size > 0 && match.size <= MAX_RUNTIME_ARCHIVE_BYTES) {
      let parsed: URL;
      try {
        parsed = new URL(match.browser_download_url);
      } catch {
        continue;
      }
      if (parsed.protocol === 'https:' && TRUSTED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())) {
        return { release, asset: match };
      }
    }
  }

  if (engine === 'whisper' && plat !== 'win32') {
    throw new Error(
      `Официальные готовые бинарники whisper.cpp на GitHub публикуются только для Windows. На ${plat} установите whisper-cli через пакетный менеджер (например brew install whisper-cpp или сборку из исходников) и укажите путь к бинарнику, либо используйте HTTP Whisper сервер.`,
    );
  }
  throw new Error(`Подходящий официальный релиз ${engine} для ${plat}/${arch} не найден на GitHub Releases.`);
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function extractArchiveSafely(archivePath: string, destination: string): Promise<void> {
  const lower = archivePath.toLowerCase();
  fs.mkdirSync(destination, { recursive: true });

  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    const { stdout: listOut } = await execFileAsync('tar', ['-tzf', archivePath], {
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
    });
    const destRoot = path.resolve(destination);
    for (const entry of listOut.split(/\r?\n/)) {
      const clean = entry.trim();
      if (!clean) continue;
      if (path.isAbsolute(clean) || clean.split(/[\\/]/).includes('..')) {
        throw new Error('Архив содержит небезопасный путь и отклонён.');
      }
      const target = path.resolve(destRoot, clean);
      if (target !== destRoot && !target.startsWith(`${destRoot}${path.sep}`)) {
        throw new Error('Архив выходит за пределы каталога назначения.');
      }
    }
    await execFileAsync('tar', ['-xzf', archivePath, '--no-same-owner', '-C', destRoot], {
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return;
  }

  if (lower.endsWith('.zip')) {
    if (process.platform === 'win32') {
      const script = [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        '$archivePath = $env:ONECORE_VOICE_ARCHIVE',
        '$destination = [System.IO.Path]::GetFullPath($env:ONECORE_VOICE_DESTINATION)',
        '$root = $destination.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar',
        '$zip = [System.IO.Compression.ZipFile]::OpenRead($archivePath)',
        'try {',
        '  foreach ($entry in $zip.Entries) {',
        '    $target = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($destination, $entry.FullName))',
        '    if (!$target.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase) -and $target -ne $destination) { throw "Unsafe ZIP entry path" }',
        '  }',
        '} finally {',
        '  $zip.Dispose()',
        '}',
        '[System.IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $destination)',
      ].join('\r\n');
      const encodedScript = Buffer.from(script, 'utf16le').toString('base64');
      await execFileAsync('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy', 'Bypass',
        '-EncodedCommand', encodedScript,
      ], {
        windowsHide: true,
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          ONECORE_VOICE_ARCHIVE: archivePath,
          ONECORE_VOICE_DESTINATION: destination,
        },
      });
      return;
    }

    const pyScript = [
      'import os, sys, zipfile',
      'archive, dest = sys.argv[1], os.path.realpath(sys.argv[2])',
      'with zipfile.ZipFile(archive, "r") as zf:',
      '    for info in zf.infolist():',
      '        target = os.path.realpath(os.path.join(dest, info.filename))',
      '        if target != dest and not target.startswith(dest + os.sep):',
      '            raise ValueError("Unsafe ZIP entry path")',
      '    zf.extractall(dest)',
    ].join('\n');
    await execFileAsync('python3', ['-c', pyScript, archivePath, destination], {
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return;
  }

  throw new Error(`Неподдерживаемый формат архива: ${path.basename(archivePath)}`);
}

async function installVoiceEngineInternal(engine: 'piper' | 'whisper'): Promise<{
  engine: 'piper' | 'whisper';
  executablePath: string;
  version: string;
}> {
  const apiUrl = engine === 'piper'
    ? 'https://api.github.com/repos/rhasspy/piper/releases?per_page=5'
    : 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=8';

  setOperationProgress({
    active: true,
    engine,
    phase: 'searching',
    message: `Поиск официального релиза ${engine} на GitHub…`,
    percent: null,
  });

  const relResp = await fetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'OneCoreAI-voice-installer',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!relResp.ok) {
    throw new Error(`GitHub Releases API вернул HTTP ${relResp.status} для ${engine}.`);
  }
  const releases = (await relResp.json()) as GithubRelease[];
  if (!Array.isArray(releases)) {
    throw new Error(`Некорректный ответ GitHub Releases для ${engine}.`);
  }

  const { release, asset } = selectAssetForPlatform(engine, releases);
  const runtimeRoot = getVoiceRuntimeRoot();
  const targetDir = path.join(runtimeRoot, engine);
  const stagingDir = path.join(runtimeRoot, `.staging-${engine}-${crypto.randomBytes(6).toString('hex')}`);
  const archivePath = path.join(stagingDir, path.basename(asset.name));
  const extractDir = path.join(stagingDir, 'extracted');
  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    setOperationProgress({
      phase: 'downloading',
      message: `Скачивается ${asset.name} (${release.tag_name})…`,
      percent: 0,
    });

    let currentDownloadUrl = asset.browser_download_url;
    let dlResp: Response | null = null;
    for (let hop = 0; hop <= 6; hop += 1) {
      const parsedHop = new URL(currentDownloadUrl);
      if (parsedHop.protocol !== 'https:' || !TRUSTED_DOWNLOAD_HOSTS.has(parsedHop.hostname.toLowerCase())) {
        throw new Error('Загрузка перенаправлена на недоверенный хост.');
      }
      const resp = await fetch(currentDownloadUrl, {
        headers: { 'User-Agent': 'OneCoreAI-voice-installer' },
        redirect: 'manual',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
        if (!location) {
          throw new Error(`Перенаправление HTTP ${resp.status} без заголовка Location.`);
        }
        currentDownloadUrl = new URL(location, currentDownloadUrl).toString();
        continue;
      }
      dlResp = resp;
      break;
    }
    if (!dlResp || !dlResp.ok || !dlResp.body) {
      throw new Error(`Не удалось скачать ${asset.name}: HTTP ${dlResp?.status ?? 'ERR'}.`);
    }

    let downloaded = 0;
    let lastReport = 0;
    const sizeGuard = new Transform({
      transform(chunk, _enc, cb) {
        downloaded += chunk.length;
        if (downloaded > MAX_RUNTIME_ARCHIVE_BYTES) {
          cb(new Error('Размер архива превышает допустимый лимит 512 MB.'));
          return;
        }
        const now = Date.now();
        if (now - lastReport >= 250 || downloaded >= asset.size) {
          lastReport = now;
          const pct = asset.size > 0 ? Math.min(100, Math.round((downloaded / asset.size) * 100)) : null;
          setOperationProgress({
            phase: 'downloading',
            message: `Скачивается ${asset.name} (${Math.round(downloaded / (1024 * 1024))} МБ)…`,
            percent: pct,
          });
        }
        cb(null, chunk);
      },
    });

    await pipeline(
      Readable.fromWeb(dlResp.body as never),
      sizeGuard,
      fs.createWriteStream(archivePath, { flags: 'wx' }),
    );

    if (typeof asset.digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
      setOperationProgress({ phase: 'verifying', message: 'Проверка SHA256 контрольной суммы…', percent: 100 });
      const actualDigest = await sha256File(archivePath);
      const expectedDigest = asset.digest.slice('sha256:'.length).toLowerCase();
      if (actualDigest !== expectedDigest) {
        throw new Error(`SHA256 архива ${asset.name} не совпал.`);
      }
    }

    setOperationProgress({ phase: 'extracting', message: `Распаковка ${asset.name}…`, percent: 100 });
    await extractArchiveSafely(archivePath, extractDir);

    const expectedNames = engine === 'piper'
      ? new Set(process.platform === 'win32' ? ['piper.exe'] : ['piper'])
      : new Set(process.platform === 'win32' ? ['whisper-cli.exe', 'main.exe'] : ['whisper-cli', 'main']);

    const extractedExe = findExecutableInDir(extractDir, expectedNames);
    if (!extractedExe) {
      throw new Error(`В распакованном архиве ${asset.name} не найден исполняемый файл ${engine}.`);
    }

    try {
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(targetDir), { recursive: true });
      try {
        fs.renameSync(extractDir, targetDir);
      } catch (renameErr) {
        const code = (renameErr as NodeJS.ErrnoException)?.code;
        if (code === 'EXDEV') {
          fs.cpSync(extractDir, targetDir, { recursive: true, verbatimSymlinks: true });
          fs.rmSync(extractDir, { recursive: true, force: true });
        } else {
          throw renameErr;
        }
      }
    } catch (moveErr) {
      const code = (moveErr as NodeJS.ErrnoException)?.code;
      if (code === 'EBUSY' || code === 'EPERM') {
        throw new Error(`Каталог ${targetDir} занят работающим процессом. Остановите голосовой сервер и повторите установку.`);
      }
      throw moveErr;
    }

    const finalExe = findExecutableInDir(targetDir, expectedNames);
    if (!finalExe) {
      throw new Error(`Не удалось подтвердить установку ${engine} в ${targetDir}.`);
    }

    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(finalExe, 0o755);
      } catch {
        // ignore chmod errors
      }
    }

    setOperationProgress({ phase: 'verifying', message: `Проверка запуска ${path.basename(finalExe)}…` });
    const exeDir = path.dirname(finalExe);
    const verifyEnv: NodeJS.ProcessEnv = { ...process.env };
    if (process.platform === 'linux') {
      verifyEnv.LD_LIBRARY_PATH = verifyEnv.LD_LIBRARY_PATH ? `${exeDir}:${verifyEnv.LD_LIBRARY_PATH}` : exeDir;
    }
    try {
      await execFileAsync(finalExe, ['--help'], {
        windowsHide: true,
        timeout: 10_000,
        cwd: exeDir,
        env: verifyEnv,
      });
    } catch (err) {
      const e = err as { code?: string | number; stderr?: string; stdout?: string; message?: string };
      if (e.code === 'ENOENT' || e.code === 'EACCES' || e.code === 'ENOEXEC') {
        throw new Error(`Исполняемый файл ${finalExe} не может быть запущен (${e.code}).`);
      }
      const combined = `${e.stderr ?? ''}\n${e.stdout ?? ''}\n${e.message ?? ''}`.toLowerCase();
      if (
        combined.includes('cannot open shared object') ||
        combined.includes('error while loading shared libraries') ||
        combined.includes('status_dll_not_found') ||
        combined.includes('was not found')
      ) {
        throw new Error(`Бинарник ${path.basename(finalExe)} не прошёл проверку зависимостей: ${(e.stderr || e.message || '').slice(0, 200)}`);
      }
    }

    if (engine === 'piper') {
      await saveVoiceConfigPatch({ ttsBinaryPath: finalExe, ttsProvider: 'local-piper' });
    } else {
      await saveVoiceConfigPatch({ sttBinaryPath: finalExe, sttProvider: 'local-whisper' });
    }
    invalidateVoiceBinaryCache();

    setOperationProgress({
      active: false,
      engine,
      phase: 'completed',
      message: `${engine === 'piper' ? 'Piper TTS' : 'whisper.cpp STT'} (${release.tag_name}) установлен: ${finalExe}`,
      percent: 100,
    });

    return {
      engine,
      executablePath: finalExe,
      version: release.tag_name,
    };
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function installVoiceEngineRuntime(engine: 'piper' | 'whisper'): Promise<{
  engine: 'piper' | 'whisper';
  executablePath: string;
  version: string;
}> {
  if (activeInstallPromise) return activeInstallPromise;
  activeInstallPromise = installVoiceEngineInternal(engine)
    .catch((err) => {
      setOperationProgress({
        active: false,
        engine,
        phase: 'error',
        message: err instanceof Error ? err.message : `Ошибка установки ${engine}`,
      });
      throw err;
    })
    .finally(() => {
      activeInstallPromise = null;
    });
  return activeInstallPromise;
}
