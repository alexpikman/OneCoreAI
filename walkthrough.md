# Security Summary

## Scope Reviewed
Full end-to-end audit of the **Голос и модели** (Voice & Models) subsystem across engine installation, model downloading/importing, runtime STT/TTS inference, managed local voice server lifecycle, project binding, and React settings/chat UI:
- `server/voiceModelsManager.ts`
- `server/voiceInstaller.ts`
- `server/voiceRuntime.ts`
- `server/voiceServerRuntime.ts`
- `server/app.ts` (`/api/voice/*` routes)
- `src/data/voiceModelsCatalog.ts`, `src/store/useOneCoreStore.ts`, `src/pages/settings/VoiceSettingsPage.tsx`, `src/components/workstation/CenterAgentPane.tsx`

## Vulnerabilities & Weaknesses Fixed
1. **Unvalidated HTTP Redirects on Downloads & Voice Service Calls (Server-Side Request Forgery Protection)**
   - Model downloads (`voiceModelsManager.ts`), runtime engine archive downloads (`voiceInstaller.ts`), and external STT/TTS probes and requests (`voiceRuntime.ts`) previously followed HTTP redirects automatically, bypassing host allowlists and endpoint validation after the initial hop.
   - Added manual redirect loops (`redirect: 'manual'`, hop limit capped) that validate every `Location` target against allowed hosts or safe endpoint rules, strip `Authorization` headers across origin changes, and forbid redirects on `POST` audio requests.
2. **Duplicate Model Manifest Entries & Symlink Path Aliasing**
   - Re-importing or downloading models pointing to the same physical file on disk (including case differences on Windows or symbolic links) could register duplicate records in `voice-models.json`.
   - Added `canonicalVoiceModelPath` (`fs.realpathSync` + case normalization on Windows) and `deduplicateVoiceModels` in `voiceModelsManager.ts` plus defensive deduplication in Zustand store and `VoiceSettingsPage.tsx`.
3. **Engine / Model Type Confusion & Executable Permission Check**
   - `local-piper` fallback previously allowed selecting non-Piper ONNX weights (such as Kokoro ONNX), causing runtime `.onnx.json` errors, and POSIX binary discovery checked file existence without execute permission (`X_OK`).
   - Added engine-scoped filtering in `selectActiveVoiceModel`, POSIX `X_OK` verification, runtime `cwd`/`LD_LIBRARY_PATH` setup, and platform-accurate `canAutoInstall` reporting.
4. **Ephemeral Port Persistence & Cross-Project State Hygiene**
   - Starting the managed voice server with ephemeral port `0` during testing or programmatic restarts could persist `0` into settings or fail to restart when switching ports. Now ephemeral port `0` never overwrites `voiceServerPort`, and switching to a different port triggers a clean stop-and-restart.

## Dependency Audit
- Executed `bun audit` against `bun.lock`: 4 moderate advisories exist only in transitive dev/build dependencies (`glob` / `minimatch` via `@storybook/react-vite` and `vite-plugin-pwa`); no runtime voice dependencies carry critical or high advisories.

## PoC Verification
1. **Duplicate / Symlink Model Import Test**: Importing `ru_RU-irina-medium.onnx` and an alias symlink `ru_RU-irina-alias.onnx` returns the same canonical model ID and leaves exactly one record in `GET /api/voice/models`.
2. **Engine Isolation Probe**: With only Kokoro ONNX imported, `POST /api/voice/status/probe` for `local-piper` reports `modelReady: false` and `modelPath: null` instead of misbinding Kokoro weights to Piper.
3. **Auth, Side-Effect Approval & SSRF Rejection**: Unauthenticated requests to `/api/voice/models` and `/api/voice/runtime/checks` return `401`; unapproved state-changing `/api/voice/*` calls return `403`; private/link-local model download URLs (`169.254.169.254`, `127.0.0.1`) return `400`.
4. **Managed Server & Voice Discovery**: Starting the managed voice server serves `GET /health`, `GET /v1/models`, and `GET /v1/audio/voices` (listing only installed Piper voices on disk) without overwriting persisted ports on `port: 0`.
5. **UI Profile Gating**: `VoiceSettingsPage.tsx` restricts «Выразительный голосовой профиль» exclusively to voices backed by installed local Piper files or reachable HTTP server endpoints, disabling selection when none exist in the system.
