# Architecture Implementation Status

For the detailed source-to-stage register and current gaps, see [Source Audit by Implementation Stage](./IMPLEMENTATION_AUDIT_BY_STAGE.md) (2026-12-03). That audit reflects the current worktree and supersedes older status notes where explicitly stated.

Source-verified snapshot on `main` (updated 2026-12-02). This document is not a promise of completeness and separates **Implemented**, **Partial / In Progress**, and **Planned / Target Architecture** based strictly on current repository code, schemas, and tests.

## Implemented (Реализовано)

- **UI & Shell:** React 19 + TypeScript + Vite 8 + Tailwind CSS 4 frontend with Zustand 5 state, Express local API, and Tauri 2 desktop shell (`src-tauri/`). Companion `OneCore Designer` (`designer/`) runs as a separate Tauri 2 configurator using one-time 2-minute pairing codes and revisioned navigation/appearance configs.
- **Provider Registry & Managed LlamaServer:** Four provider categories (**Local**: Ollama, LM Studio; **Cloud**; **Compatible** multi-profile OpenAI-compatible endpoints; **LlamaServer** managed `llama.cpp`). Includes Windows x64 CUDA/CPU auto-installer (`server/llamaCppInstaller.ts`), GGUF magic-byte validation, `/slots` telemetry, request history, and benchmark history (`server/app.ts`).
- **General Agent Authority Modes & Subagent Delegation (`server/agentOrchestrator.ts`, `server/orchestration/godModeGuard.ts`):**
  - **Standard** (PLAN read-only / ACT with project tool allowlist and `Permissions Library` rules), **GOD** (project-wide general tools + 6 crash-risk stop-guards pausing execution until explicit confirmation), and **GodPro** (3-stage RU+EN confirmation with manual no-paste control phrase and liability waiver persisted in `settings.json`).
  - Dynamic custom subagent creation (`create_custom_subagent`) and real-time delegation (`delegate_subagent_task`) supporting `write_file` (`readOnly: false`).
  - **GOD Confirmation Integrity:** `POST /api/agents/god-confirm` (`executeConfirmedCriticalAction`) executes strictly from server-stored `pendingConfirmations` records; client-supplied fallback `projectId`/`toolName`/`toolArgs` are rejected with HTTP 400, and `delete_project_file` enforces `assertProjectToolAllowed(projectId, 'write_file')`.
- **Context & Token Telemetry (`server/tokenHistory.ts`, `src/components/system/SystemTokensView.tsx`, `src/components/workstation/ContextBudgetModal.tsx`):**
  - `Система → Токены и контекст` page for runtime `contextSize` (`llama-server` restart prompt when changed), token budget parameters, and persisted token-usage history (`/api/system/token-history`).
  - Real-time chat metrics (`tok/s`, prompt/context %) with visual thresholds at **75%** (orange), **90%** (red alert), and **95%** (interactive `ContextBudgetModal` slider reduction or context-limit increase + `exceed_context_size_error` recovery).
- **Local API & Process Isolation (`server/app.ts`, `server/projectAgent.ts`, `server/vault.ts`):**
  - Loopback-only Host/Origin/Fetch Metadata guards, 12-hour SHA-256 hashed Bearer sessions, and Rust-generated CSPRNG 256-bit API token in packaged Tauri.
  - `execProjectCommand` strips `ONECORE_API_TOKEN` from child shell `env` and performs tree-aware process termination (`detached: !isWin`, Unix `-pid`, Windows `taskkill /T` -> `/F`) with 1.5s escalation (`SIGTERM` -> `SIGKILL`).
  - OS Credential Manager / Keychain / Secret Service integration + encrypted fallback Vault v2 (random salt + `scrypt N=32768`).
  - Canonical project-root path containment, symlink rejection, and Windows reserved-name/ADS/invalid-character guards.
- **Project Workspace, Knowledge & Live System Map:** Project records, single project plan, project-scoped tasks/action logs, global aggregation views (`/api/tasks`, `/api/project-history`), runtime knowledge loader (`server/knowledgeManager.ts`), isolated external research library (`«КАК У ДРУГИХ»`, `server/externalReferences.ts`), SSE-backed agent journal, and repository workflow graph scanner (`SystemEventGraphView`).
- **Verification & Quality Gates:** `npm run check:encoding` (including `knownValidCyrillicWords = new Set(['БЕРЁТЕ'])` false-positive fix in `scripts/check-encoding.mjs`), `npm run lint` (`tsc --noEmit`), `npm test` (`103/103` integration tests), and `npm run build` (`vite build` + `esbuild server.ts`).

## Partial / In Progress (В развитии / Частично реализовано)

- **Multi-Agent Team Orchestrator (`server/orchestration/teamOrchestrator.ts`):** Implements bounded Manager/Dispatcher/Worker JSON handoff and `contractValidator` checks over read-only/inspected project files with operation parent/child IDs and up to 2 `needs_more_context` retries. Full `intelligence-architecture` enforcement (compensation contracts, skill ingestion quarantine, universal developer write/patch loops) is not complete.
- **Permissions & Approval Protocol:** Server-issued one-time Approval Tickets now protect many side-effect routes and reject legacy `approved: true` / `X-OneCore-Approval` bypasses. Tickets bind session principal, permission scope, and resource, but not yet HTTP method, route, or canonical request payload; route coverage is not universal. `god-confirm` continues to execute from server-stored `pendingConfirmations`.
- **Local Session Bootstrap:** Packaged Tauri uses a native Rust-issued bearer token; browser dev and Tauri debug mode still rely on Origin-trusted `/api/auth/session` bootstrap.
- **Verification Gate (`server/verificationGate.ts`):** Verifies written/deleted file outcomes and command exit/timeout/cancellation states; does not yet universally verify Git post-state, runtime/model state transitions, pipeline output artifacts, or project-task acceptance criteria.
- **Process & Operation Registry (`server/operationRegistry.ts`, `server/agentJournal.ts`):** Supports per-request abort controllers, parent/child operation IDs, and standard chat/agent cancellation. Journal persistence remains best-effort async (max 5,000 events) without crash-restart reconciliation.
- **System Shell Process Boundary (`server/agentOrchestrator.ts`):** `execSystemCommandDirect` and `execProjectCommand` both use `buildSanitizedChildEnv` and tree-aware cancellation. This is process-level environment/termination isolation, not an OS sandbox; GodPro retains broad host filesystem and command authority.
- **Execution Environments & Remotes:** SSH host connection/path checks exist (`verifySshConnectionAndPath`); `/env ssh` and `/env docker` do not yet dispatch commands to real remote SSH/Docker command executors.

## Planned / Target Architecture (Запланировано)

- **Approval Ticket Completion:** Bind the existing session/scope/resource-bound tickets to the exact method, route, target, and canonical payload; complete a route-by-route permission audit (`docs/architecture/SECURITY_AND_APPROVALS.md` §5; see [stage audit](./IMPLEMENTATION_AUDIT_BY_STAGE.md)).
- **Optimistic File Locking:** SHA-256 expected-content fingerprints and explicit absent-file markers returning HTTP 409 on stale writes.
- **Hybrid Execution Sandbox & OS Containerization:** Isolated container/sandbox execution beyond current path containment and `GOD` stop-rules.
- **External ONE CORE OpenAI-Compatible API Gateway:** Dedicated server-side `/v1/models` and `/v1/chat/completions` gateway for third-party local/LAN clients (`docs/architecture/AI_PROVIDER_AND_SERVER_ARCHITECTURE.md` §5; currently only a UI planning section `llama-openai-api` exists).
- **Model Router:** Task-aware, fallback-aware, concurrency- and VRAM-aware routing across multiple concurrent local/cloud runtimes (currently managed `llama-server` runs one GGUF model at a time).
- **Process-Authenticated Dev Bootstrap & Audit Hardening:** Removing Origin-trusted dev bootstrap, adding durable journal error surfacing, crash recovery, and idempotency keys.
- **Dependency Lockfile Alignment (`package-lock.json`):** Maintain `vite-plugin-pwa` on `^2.0.0` (no downgrade to `1.1.0`), resolve `cross-spawn@7.0.6 -> >=7.1.0` inside `workbox-build@7.4.1 -> glob@11.1.0 -> foreground-child@3.3.1` in `package-lock.json` via real `npm` + CI `npm audit`. (In this AI Studio copy, `package-lock.json` is absent; `bun.lock` already resolves `cross-spawn@7.1.2`.)
