# Current Work

**Status snapshot:** 2026-12-04 · **Version:** `1.0.0` · **Roadmap tracker:** [ROADMAP_PROGRESS.md](./ROADMAP_PROGRESS.md) / [ROADMAP_PROGRESS.ru.md](./ROADMAP_PROGRESS.ru.md) · **Source audit:** [IMPLEMENTATION_AUDIT_BY_STAGE.md](../architecture/IMPLEMENTATION_AUDIT_BY_STAGE.md).

## 1. Current version and project state
- Product: OneCoreAI (`ONE CORE AI`) + companion configurator `OneCore Designer`.
- Developer: Александр Пикман (`alexpikman`).
- Repository / Branch: `alexpikman/OneCoreAI` / `main`.
- Version: `1.0.0` (release binary baseline across `package.json`, `src-tauri/`, `designer/src-tauri/`, `src/utils/appUpdates.ts`).
- Stack: React 19, TypeScript, Vite 8, Zustand 5, Express, Tauri 2, `llama.cpp`.

## 2. Last confirmed milestone
- Completed full project, documentation, cross-reference, and menu-by-menu runtime audit for release baseline `1.0.0`.
- Verified 9-group primary navigation (`NAV_GROUPS`) and secondary routes (`dashboard`, `agent-journal`, `permissions`, `error-log`, `debug-flow`) against real backend endpoints and React pages, eliminating stale UI/doc claims.
- Confirmed `Intelligence Library` runtime modules (`Control Layer` disk idempotency, `Playbook Engine` + `playbook.code_audit`, `Delegation Engine v2`, `Skill Registry`, `Task Context Package`, `Decision Trace`, `Model Router`, and `/v1/*` OpenAI API Gateway) and Voice Server runtime (`Piper`/`Kokoro`).

## 3. Implemented capabilities
- **Security & Auth:** Loopback Host/Origin/Fetch Metadata checks, SHA-256 Bearer sessions, Rust CSPRNG 256-bit native IPC token in Tauri, non-production loopback dev bootstrap, OS Keychain / Credential Manager / Secret Service + scrypt Vault v2, one-time Approval Tickets (`server/permissionManager.ts`), canonical path containment, and `proper-lockfile` + `expectedSha256` HTTP 409 concurrency checks.
- **Process & Operation Lifecycle:** `server/operationRegistry.ts` per-operation persistence, startup `interrupted` recovery, parent/child cancellation cascade, `execProjectCommand` env sanitization (`ONECORE_API_TOKEN` stripped) + Windows `taskkill /T -> /F` tree termination, and `VerificationGate`.
- **AI Providers, Models & Voice:** Local (Ollama, LM Studio), Cloud, multi-profile Compatible, managed `llama-server` (Windows CUDA/CPU auto-installer, `/slots` telemetry, benchmark, request history, GGUF Hub), and managed Voice Server (`Piper`/`Kokoro`, local voices, `/v1/audio/*`).
- **Orchestration & External Gateway:** Standard / `GOD` (`pendingConfirmations`) / `GodPro` authority modes, custom subagents (`write_file`), `teamOrchestrator` + `Playbook Engine`, 9 Approved `Intelligence Library` contracts + JSON Schemas, `Model Router`, and external OpenAI-compatible `/v1/models` + `/v1/chat/completions` gateway (`oc_live_*` scoped keys, SSE, JSONL audit).
- **Workspace, Knowledge & UI:** 9-group shell + `One Core Construct` (OCC) + `OneCore Designer`, Projects/Tasks/Processes/Files/Project History/Notes/Terminal/Browser/MCP/Hooks/GitHub Repo Sync/Memory/Operations Log, runtime `knowledgeManager` (11 roles, procedures, protocols), and isolated `«КАК У ДРУГИХ»` store.

## 4. Unfinished work
- Complete full route-by-route permission audit and interactive consent previews for any remaining Class C routes.
- Mandatory OS-level file locking and OS/container sandboxing beyond process env sanitization and path containment.
- Remote SSH and Docker command executors (`Execution Environments` currently keep `/env ssh` and `/env docker` disabled without silent fallback).
- Wire `addDebugStep` or live pause-step control into backend execution for `DebugFlowPage` (currently live tracing resides in `Процессы` and `Decision Trace`).
- Concurrent multi-instance local `llama-server` pooling and full multi-step non-playbook crash-resume across restarts.
- Execute live interactive browser UI matrix and packaged Windows/macOS/Linux installer smoke tests for `1.0.0`.

## 5. Known problems and limitations
- Single active GGUF model per managed `llama-server` process at a time.
- External `MCP` server inspection and `GitHub` repo sync work, while discovered external MCP tools are not auto-injected into autonomous subagent runs yet.
- `DebugFlowPage` `DEBUG` toggle does not pause backend chat/agent execution (`debugSteps` buffer is not populated by runtime yet).
- Parent-directory symlink/swap races remain outside strict handle-relative OS syscalls; fallback vault stays machine-bound.

## 6. Latest verification
- 2026-12-04 (`1.0.0` baseline): `npm test` (`138/138`), `npm run lint` (`tsc --noEmit`), `npm run check:encoding`, `npm run diagnose:agent-docs`, OCC broken-link check (`0` broken refs), `npm run build`, and `npm run designer:build` executed on workspace.

## 7. Next recommended task
- Run Windows Tauri packaging (`npm run tauri:build` / `build-windows.yml`) and smoke-test the `v1.0.0` `.exe`/`.msi` installers on clean Windows x64 hardware.
