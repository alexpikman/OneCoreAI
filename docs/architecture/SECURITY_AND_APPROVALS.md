# Security, Permissions, and Approvals

## 1. Purpose and status

This document separates **behavior confirmed in the current source** from **recommended target behavior**. A target safeguard must not be described as implemented until code and tests prove it.

Audit baseline: `main`, 2026-11-15.

Related documents:
- [API security matrix](./API_SECURITY_MATRIX.md)
- [Implementation status](./IMPLEMENTATION_STATUS.md)
- [Test map](./TEST_MAP.md)

## 2. Current source findings

### 2.1 Local API boundary

Confirmed in `server/app.ts`:

- The API accepts only loopback Host values: `localhost`, `127.0.0.1`, and `::1`.
- Browser Origin checks allow the matching loopback host and local port, plus the configured Tauri origins.
- Cross-site Fetch Metadata values are rejected, except for the configured Tauri origins.
- The CORS allow-header list includes `Content-Type`, `Authorization`, `X-OneCore-Approval-Ticket`, and `X-Archive-Name`.
- Bearer authentication protects `/api` routes except the method-scoped `GET /api/health` probe, `GET /api/auth/session` bootstrap, and `POST /api/designer/session` pairing-code exchange. Other methods at those paths remain authenticated and are covered by the integration test.
- `GET /api/auth/session` issues a session only when the non-production browser bootstrap fixture is explicitly enabled and the request has a trusted client origin. The Designer exchange requires a valid, short-lived pairing code and a trusted Tauri origin.
- Packaged Tauri generates a 256-bit token in Rust, passes it to the backend process, and exposes it to the frontend only through a native Tauri command.
- Standalone browser development can obtain an in-memory bearer session only through the non-production dev server. That server binds to `127.0.0.1`; bootstrap still requires a trusted local same-origin request and browser Fetch Metadata checks. Set `ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP=false` to disable it.
- Production mode and a configured native `ONECORE_API_TOKEN` keep HTTP session bootstrap closed. The integration-test harness can explicitly enable its fixture only outside production and when the opt-out is unset.

These controls reduce exposure to remote websites and non-loopback network access. They do not authenticate a local process and are not a substitute for a server-issued session credential.

The approval header is explicitly allowed for browser preflight. Any future custom auth or ticket headers must be added to this list.

### 2.2 Journal endpoints

The generic operation-audit middleware skips journal routes, but the earlier bearer-authentication middleware still protects journal reads, SSE, and event ingestion. `/api/health` is exempt from bearer authentication.

The journal read and SSE endpoints expose operational history. The event-ingestion endpoint accepts client-supplied operation identifiers and event metadata. The journal event-ingestion endpoint remains client-writable by any authenticated local API client and can accept fabricated client-reported events. It must not be treated as server-observed proof.

The journal's persistence queue currently swallows write failures. Journal persistence is therefore best-effort and must not be treated as a durable security audit log.

### 2.3 Project permissions and current approval

Confirmed in `server/permissionManager.ts` and `server/app.ts`:

- The project allowlist supports `read_file`, `write_file`, `run_command`, `git`, and `search_code`.
- `run_command` is the canonical terminal permission ID across the ProjectModal and backend. The UI normalizes the previously used `exec_command` value to `run_command` when loading an existing project; the backend accepts only the canonical ID.
- A missing project is denied.
- Legacy projects without an `allowedTools` array receive the legacy default allowlist.
- `evaluateSideEffectApproval` records actor, scope, resource, decision, and timestamp for approved/denied side-effect requests.
- Guarded Class C routes use server-issued, expiring, single-use Approval Tickets. The challenge and ticket are bound to the authenticated session principal, permission scope, resource, and a server-computed hash of method, path, query, and canonical request body.
- Approval resource text and server-generated preview fields are sanitized before they are shown in the confirmation UI or written to the permission journal: URL user-info, common token/key/password query parameters, bearer values, and common command-line secret flags are redacted. The action hash still binds the original request body. Project command/file, Git, browser, SSH, GitHub, and MCP routes now show route-specific details, labeling unvalidated request values as such and omitting file content and credentials.

Legacy `approved: true` and `X-OneCore-Approval` values are not accepted as approval. `src/utils/apiFetch.ts` handles the challenge/confirmation/ticket retry flow. Repo-sync confirmation includes a route-specific summary of target, repository, branch, strategy, commit message, and force-push state. Local model/runtime operations identify the model, runtime transition, or installer action; credentials and download URLs are excluded. Other guarded routes still generally show scope/resource and method/path rather than a complete validated operation manifest, so exact-action ticket binding should not be confused with a fully informed preview. Route-wide permission coverage remains under audit.

Confirmed approval checks in `server/app.ts`:
- Model download, pause/resume, import, activation, and deletion routes.
- `POST /api/fs/mkdir` and `DELETE /api/projects/:id`.
- SSH connection tests, browser search/read, GitHub verification, and Telegram verification.
- Repo-sync diff inspection, pull, and push; selected local model/runtime operations also show safe route-specific summaries.
- `PUT /api/projects/:id/file`, `POST /api/projects/:id/exec`, `POST /api/projects/:id/undo`, `POST /api/projects/:id/tasks/apply-agent-proposal`, and `POST /api/projects/:id/task` for `/undo`.
- `POST /api/projects/:id/git` for `commit`, `fetch`, `push`, and `init`.
- GodPro activation, after server-side validation of the three-stage confirmation fields.
- Explicit voice endpoint probes that may send stored Vault credentials. Background status checks and configuration previews do not include those credentials.
- Agent-generated task creates/status changes are returned as proposals. They are applied only after the user reviews the task card and confirms through `project.task.mutate`; stale update proposals are rejected without changing project tasks.

Git `status`, `diff`, and `log` do not require approval. The project allowlist and approval checks are separate checks and both must remain enforced.

### 2.4 File integrity and path containment

Confirmed in `server/projectAgent.ts` and `server/app.ts`:

- Project file paths are resolved against the project root.
- Path traversal and existing symlink escapes are checked by the path resolver.
- `writeProjectFile` reads the previous file content for the action log and requires the expected SHA-256 or explicit absent-file marker from every caller.
- `readProjectFile()` returns a SHA-256 fingerprint of the bytes read.
- `PUT /api/projects/:id/file` requires that fingerprint for existing files or an explicit `null` marker for a new file.
- A mismatch returns HTTP 409 before replacing the target. The API writes through a same-directory temporary file and rechecks the expected version before replacement.
- Agent and model-memory writes capture and recheck the expected version; delayed critical-write confirmations retain the original fingerprint. Undo stores the SHA-256 of the written version and refuses to replace/delete a file that has since changed. Same-directory temporary files are used for writes and restores.
- Writes, deletes, undo, and action-log updates acquire a project-scoped `proper-lockfile` lock, serializing cooperating OneCore processes. This is not a mandatory OS lock: external applications that ignore the lock can still race the final check/rename window.

The existing path containment checks must be preserved and tested when adding any new file-integrity layer. A hash check does not replace path validation.

### 2.5 Operation journal

Confirmed in `server/app.ts` and `server/agentJournal.ts`:

- The API middleware starts an agent-journal event for most `/api` requests and completes/fails it based on the HTTP response status.
- The journal supports running, completed, failed, and info statuses.
- The API middleware currently classifies an operation as failed only when the HTTP status is at least 400. A handler that returns HTTP 200 with an application-level `ok: false` can therefore appear completed in this generic API event.
- The journal is bounded to 5,000 events and asynchronously persisted.
- Persistence failures are swallowed, and there is no durable write acknowledgement.

The journal is useful operational telemetry, but the current implementation is not yet a tamper-resistant or guaranteed-durable security audit trail.

### 2.6 Client behavior

Confirmed in `src/store/useOneCoreStore.ts` and `src/utils/apiFetch.ts`:

- Guarded API calls use the `apiFetch` challenge, confirmation, and single-use ticket flow.
- Voice status and configuration-preview probes omit Vault credentials. The explicit `POST /api/voice/status/probe` action uses the same approval flow before the server may send stored voice credentials to configured endpoints.
- File writes include the expected SHA-256 (or `null` when creating a file) so the server can reject stale edits.
- Internal agent/model-memory writes and undo carry expected SHA-256 versions. Extend route-specific previews to remaining guarded actions; internal/non-API writes and the complete route permission matrix still require follow-up.

## 3. Risk classification

Classify by actual effect, not HTTP verb alone.

### Class A — bounded application events

Examples:
- Client-originated journal telemetry.
- Non-destructive task metadata updates where the operation cannot modify files, execute commands, or change external state.

Required controls:
- Local API authentication.
- Strict request schema and size limits.
- Project/session context validation where applicable.
- Rate limits or bounded ingestion for client-originated telemetry.
- Audit metadata that distinguishes client-reported events from server-observed events.

Class A does not mean unauthenticated or trusted.

### Class B — resource and application-state changes

Examples:
- Settings updates.
- Project/task/plan metadata changes.
- Model download, import, activation, and removal.
- Directory creation.
- Project record deletion (the current implementation removes the record; integration tests require the user workspace directory to remain intact).

Required controls:
- Local API authentication.
- Strict input validation.
- Resource existence/state checks.
- Path and destination validation for filesystem operations.
- Explicit, documented deletion semantics.
- Audit start and result.

If an operation has destructive or externally visible consequences, promote it to Class C.

### Class C — execution and destructive side effects

Examples:
- Shell command execution.
- Project file writes.
- File undo/restore.
- Mutating Git operations: commit, fetch, push, init.
- Any project-agent action that can reach one of those executors.

Required controls:
- All Class A/B baseline controls.
- Project tool allowlist and backend permission checks.
- Server-issued, one-time approval bound to the exact operation.
- Context and target validation immediately before execution.
- Optimistic concurrency for file writes and restores where applicable.
- Audit events for approval and execution outcomes.

Read-only Git operations and file reads are not Class C solely because they use a POST or access a project.

## 4. Local Session Token status and remaining design

Tauri desktop/debug has a native-issued bearer-token boundary. Standalone browser development uses a narrower dev-only boundary: the non-production server binds to `127.0.0.1`, issues a process-memory session only for trusted local same-origin requests, and checks Fetch Metadata. `ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP=false` disables this path; production mode and a configured native `ONECORE_API_TOKEN` cannot enable it. This is not process-level authentication: another process running as the same OS user is not distinguished, so this must not be exposed beyond loopback or treated as a production login.

Required properties for the remaining bootstrap work:

- Generate a high-entropy token using Node's cryptographic random generator.
- Keep the token in backend memory; do not store it in ordinary application settings or expose it in URLs.
- Accept it only through a dedicated request header.
- Compare token material safely and reject missing, malformed, or incorrect values without throwing.
- Do not log token values.
- Scope the token to the lifetime of the backend process; restart invalidates old tokens.
- Keep browser bootstrap limited to the non-production loopback-bound dev server; honor the explicit opt-out and keep production/native-token startup closed.
- Do not treat a loopback source address alone as proof that a browser request is trusted.
- Require exact Origin policy and Fetch Metadata checks in addition to authentication for browser-facing requests.
- Preserve a documented path for non-browser local clients and automated integration tests.

A token bootstrap is security-sensitive. It must not become an unauthenticated endpoint that returns the token to any webpage able to reach localhost. The supported browser-development path is restricted to the loopback-bound dev server and same-origin local browser context; it does not authenticate same-user processes. Tauri desktop/debug continues to use native IPC, and production bootstrap remains disabled.

## 5. Recommended Approval Ticket protocol

The existing `approved: true` flag and `X-OneCore-Approval` header are not sufficient for Class C. The target protocol should use a server-issued, single-use approval ticket.

### Phase 1 — prepare

1. The client submits the proposed operation without a ticket.
2. The server authenticates the session and checks project permissions.
3. The server validates the complete request schema and target context.
4. The server canonicalizes method, path, query, and request body and computes its cryptographic hash.
5. The server stores a short-lived challenge with the hash and session/scope/resource binding.
6. The server returns a structured `APPROVAL_REQUIRED` response. No side effect may begin in this phase.

### Phase 2 — user consent

1. The UI displays the operation description returned by the server.
2. The user explicitly confirms or rejects it.
3. The UI must not infer consent from PLAN/ACT mode, model output, or a pre-existing boolean.

### Phase 3 — execute

1. The client repeats the operation with the approval ticket in a dedicated header.
2. The server re-authenticates the session and revalidates permissions and current resource context.
3. The server verifies ticket existence, expiry, single-use state, session binding, scope, resource, and the canonical action hash.
4. The server atomically consumes the ticket before handing the operation to the executor.
5. The executor runs the original validated operation; a consumed ticket is never restored after failure or interruption.

### Ticket lifecycle and storage

An in-memory ticket registry is a reasonable first implementation for a single backend process:

- Process restart invalidates every pending ticket.
- Ticket expiration is enforced by the server, not the client.
- Ticket consumption must be atomic within the process so concurrent replays cannot both execute.
- Expired and consumed records must be cleaned up without allowing ticket reuse.
- The ticket must be bound to the authenticated session and exact action scope.

The current registry uses a 120-second ticket TTL and a bounded in-memory registry. Revisit this duration after measuring the UI confirmation flow; keep it short.

### Canonical payload requirements

Do not hash raw JSON text: key ordering and equivalent encodings can differ. Hash a deterministic, validated representation of the operation, including at minimum:

- HTTP method and normalized route/action.
- Project/resource identifier.
- Validated operation parameters.
- Target relative path for file operations.
- Content or command bytes as interpreted by the executor.
- Relevant execution options that materially change the effect.

The UI summary should be derived from the same validated operation description that is bound to the ticket. The current prompt does not yet expose a complete operation manifest. A hash supplied by the client is never authoritative.

### Response semantics

Use a stable machine-readable error code such as `APPROVAL_REQUIRED`, separate from the human-readable message. The final HTTP status should be chosen consistently across all Class C routes and documented in the API contract. The pre-flight response must never be mistaken for a successful execution.

## 6. File optimistic concurrency

For file writes and restores:

1. Read the current target state on the server after path containment validation.
2. Compute SHA-256 from the actual current bytes.
3. Represent a missing file explicitly (for example, a distinct `absent` state), rather than treating it as an empty file.
4. Compare the server-computed fingerprint with the fingerprint reviewed by the user.
5. Return HTTP 409 on mismatch and do not write.
6. Bind the expected fingerprint and proposed new content to the Approval Ticket.
7. Recheck the target state immediately before the atomic replacement; undo must compare against the recorded post-write fingerprint before restoring or deleting.

A simple read-hash-then-write sequence still has a time-of-check/time-of-use race against external processes. Current code uses same-directory temporary files, expected-version rechecks, and a cooperative project-scoped lock shared by OneCore processes. It does not claim a mandatory OS lock; the residual race against non-cooperating applications remains documented.

## 7. Audit event requirements

The security audit trail should distinguish server-observed facts from client-reported telemetry.

For protected operations, record:
- Server-generated operation ID.
- Authenticated session identifier (never the token).
- Risk class and action type.
- Project/resource and normalized target.
- Approval ticket lifecycle result (do not log the ticket secret).
- Start and finish timestamps.
- Outcome: rejected, completed, failed, timed out, or interrupted.
- HTTP status and structured failure code.
- Executor result sufficient for diagnosis, with secrets and sensitive payloads redacted.

A client-submitted journal event must never be accepted as proof that a protected operation actually occurred or succeeded. Server-side operation events are authoritative.

## 8. Implementation order

1. Complete the route-to-caller-to-handler-to-test matrix in `API_SECURITY_MATRIX.md`.
2. Inspect server startup, Vite, and Tauri launch paths; design the Local Session Token bootstrap without breaking supported modes.
3. Add Local Session Token authentication and migrate all first-party API callers.
4. Define and enforce request schemas for protected routes.
5. Implement the Approval Ticket service and migrate Class C routes and UI confirmation flow together.
6. Add server-computed file fingerprints and conflict handling.
7. Harden journal trust boundaries and persistence/error reporting.
8. Add regression tests for authentication, origin handling, ticket expiry/replay/scope mismatch/concurrency, stale writes, and no-side-effect-on-rejection.

Do not combine these stages into one large change. Each stage must be independently testable and preserve existing application behavior unless a behavior change is explicitly approved.

## 10. Performance and responsiveness requirements

Security controls must not introduce avoidable latency into normal UI interactions or project operations. Performance is a correctness requirement, but it must not be achieved by weakening authorization, integrity checks, or durability guarantees.

### 10.1 Measure before optimizing

For each changed path, measure and record:
- Client action to server response latency.
- Server processing time, split by authentication, permission checks, payload hashing, approval-ticket lookup/consume, executor, and journal.
- Disk persistence latency where applicable.
- Streaming time-to-first-byte and inter-chunk idle behavior for streaming endpoints.
- UI time from receiving a response to rendering the resulting state.

Use existing test and runtime infrastructure where possible. Do not add a heavyweight telemetry dependency solely for this work.

### 10.2 Keep the critical path short

- Use in-memory lookup for active session and approval-ticket state; avoid disk reads on every request.
- Compute canonical payload hashes once per validated request and reuse the result.
- Keep approval-ticket consume atomic and constant-time where applicable; do not introduce avoidable network round trips.
- Avoid serializing unrelated journal writes or full-state persistence on the request critical path.
- Do not block the Node.js event loop with synchronous filesystem operations, large JSON transformations, or CPU-heavy work in request handlers.
- Use bounded concurrency and backpressure for background persistence and external operations.
- Avoid repeated project scans or file reads when the validated result can safely be reused within the same request.
- Preserve current provider response timeout, stream idle timeout, and downstream disconnect cancellation behavior.

### 10.3 Save and apply semantics

- A successful save response must mean the required persistence operation has completed according to the documented durability contract.
- If persistence is moved to a background queue, the API must distinguish accepted/queued from durably saved; never report completion before the required guarantee is met.
- Batch independent journal snapshot writes where safe, but do not drop events or hide persistence failures.
- Use atomic file replacement or an equivalent platform-safe approach where required for integrity; do not trade correctness for a faster but unsafe direct write.
- UI state updates should be optimistic only where rollback/error handling already exists or is added and tested in the same change.
- Prevent duplicate submissions while an identical mutation is in flight; do not silently discard distinct user actions.

### 10.4 Performance regression gates

For every security or persistence change:
- Compare before/after timings on representative local operations.
- Add tests for bounded latency only where deterministic and non-flaky; use benchmarks or diagnostic measurements for variable disk/process operations.
- Verify that token validation and ticket validation do not perform synchronous disk/network I/O.
- Verify that journal persistence does not block unrelated API requests.
- Verify that file hashing and conflict checks do not read the same file repeatedly without need.
- Record any intentional latency added by stronger guarantees and explain why it is necessary.

The objective is to reduce avoidable overhead and perceived waiting time while preserving the required security and durability guarantees. No fixed latency target should be invented before measuring the current baseline on supported Windows hardware.

## 9. Non-goals and safety constraints

- Do not create a second Express application or duplicate the API server.
- Do not replace existing executors with mock handlers.
- Do not weaken project allowlists, path containment, Origin checks, or existing cancellation behavior.
- Do not delete project workspaces when deleting project records unless that behavior is separately specified and approved.
- Do not mark a safeguard implemented based only on documentation or a client-side UI.
