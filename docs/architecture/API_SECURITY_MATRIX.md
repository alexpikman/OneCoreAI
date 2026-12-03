# API Security Matrix

## 1. Scope and audit method

Source-based inventory of routes registered in **server/app.ts**, checked against:
- **src/store/useOneCoreStore.ts** for first-party store call sites;
- **server/permissionManager.ts** and route handlers for permission/approval checks;
- **server/projectAgent.ts** for project filesystem and execution behavior;
- **tests/integration.test.ts** for observed integration coverage.

Audit baseline: **main**, 2026-11-15. Route inventory below retains the original source-audit context; implementation deltas are recorded in section 3.

**Important:** bearer authentication protects API routes except the method-scoped `GET /api/health`, `GET /api/auth/session`, and `POST /api/designer/session` endpoints. The Designer exchange additionally requires a trusted Tauri origin and valid pairing code. The non-production dev server enables browser session bootstrap by default, binds to `127.0.0.1`, and checks the local same-origin/Fetch Metadata; `ONECORE_ALLOW_BROWSER_DEV_BOOTSTRAP=false` disables it. Production mode and a configured native `ONECORE_API_TOKEN` keep HTTP bootstrap closed. Other methods at those public paths remain authenticated. Tauri desktop/debug uses a native-issued token. The route table's “current controls” column is an earlier baseline and has not yet been rewritten row-by-row; use the implementation delta below for current side-effect approval coverage.

Risk classes:
- **Read** — read-only route; still requires authentication in the target design.
- **A** — bounded event/metadata mutation.
- **B** — application/resource state mutation.
- **C** — execution, destructive, or externally consequential side effect requiring one-time approval.
- **Mixed** — route combines multiple effects and must be split or enforce per-effect policy.

## 2. Route inventory

| Route | Target class | Current server-side controls confirmed | First-party caller / execution path | Test evidence |
|---|---|---|---|---|
| POST /api/designer/session | B / session exchange | No bearer required by design; requires trusted Tauri origin and a valid one-time pairing code, applies per-client attempt limits, and issues a scoped Designer session | Designer pairing flow | Designer pairing integration test |
| GET /api/agent-journal | Read | Reads server journal and legacy project logs; excluded from generic API audit middleware | Journal UI; Processes SSE snapshot | No focused access-control test identified |
| GET /api/system-map | Read | Authenticated read-only snapshot of in-memory operation records and persisted journal events; generic API audit middleware applies | Processes → Живая карта | Trace metadata compatibility and system-map API integration tests added; runtime smoke test pending |
| GET /api/knowledge | Read | Authenticated read-only metadata catalog from the four runtime knowledge categories; does not return document bodies | Directories → Знания ONE CORE AI | Existing knowledge-loader tests and catalog route assertion added |
| GET /api/external-references | Read | Authenticated read of local user-data records | Directories → КАК У ДРУГИХ | CRUD list/create/update/delete API integration test added |
| POST /api/external-references | B | Authenticated local record creation; server validates absolute HTTP/HTTPS URL and bounded text; no remote fetch | Directories → КАК У ДРУГИХ | URL validation and store isolation tests added |
| PUT /api/external-references/:id | B | Authenticated local record update; server validation; updates only the matching record | Directories → КАК У ДРУГИХ | CRUD integration coverage pending |
| DELETE /api/external-references/:id | B | Authenticated deletion of the local record only; no remote or arbitrary file deletion | Directories → КАК У ДРУГИХ | Store deletion exercised by isolation test |
| GET /api/agent-journal/stream | Read | SSE subscription; excluded from generic API audit middleware | Journal UI; exact component call site not established in this pass | No focused access-control test identified |
| POST /api/agent-journal/events | A | Basic field/type/length validation; excluded from generic API audit middleware; accepts client-supplied operation metadata | Store agent/subagent journal publishers | No focused trust-boundary test identified |
| GET /api/health | Read / public probe | Returns service status; excluded from generic API audit middleware | Runtime health checks | No focused security test identified |
| GET /api/settings | Read | Calls readAppSettings() | Settings initialization/UI; call site not fully traced in this pass | Existing settings persistence tests do not establish auth |
| PUT /api/settings | B | Authenticated by the shared Bearer middleware; calls `saveAppSettings()` and rejects secret-bearing settings fields; no separate approval ticket | Settings UI/store | Settings persistence and secret-exclusion coverage |
| GET /api/hardware | Read | Optional directory input passed to hardware detection | Model/hardware UI; call site not fully traced | No focused security test identified |
| POST /api/hardware/recommend | A | Computes recommendations from request models/hardware | Model/hardware UI; call site not fully traced | No focused security test identified |
| GET /api/models/local | Read | Reads local model state | Model UI/store; call site not fully traced | No focused security test identified |
| POST /api/models/download | C | Requires an action-bound `model.download` ticket before starting a download; validates URL and optional checksum | Model UI/store | Approval, download lifecycle, and integrity tests |
| POST /api/models/download/:id/pause | B | Requires an action-bound `model.manage` ticket; pauses the identified download | Model UI/store | Model download lifecycle tests |
| POST /api/models/download/:id/resume | B | Requires an action-bound `model.manage` ticket; resumes the identified download | Model UI/store | Model download lifecycle tests |
| POST /api/models/ollama/pull | C | Requires an action-bound `model.download` ticket before contacting the configured Ollama runtime | Model UI/store | Approval and Ollama pull tests |
| POST /api/models/import | C | Requires an action-bound `model.manage` ticket; imports from a validated local path | Model UI/store | Import path and model-manager integration tests |
| POST /api/models/local/:id/activate | B | Requires an action-bound `model.manage` ticket before changing the active local model | Model UI/store | Model activation lifecycle tests |
| DELETE /api/models/local/:id | C | Requires an action-bound `model.manage` ticket before deleting the local model | Model UI/store | Model deletion lifecycle tests |
| POST /api/models/llama-cpp/archive, /install, /uninstall | C | Requires an action-bound `model.manage` ticket; confirmation identifies archive/runtime action | Llama Server settings UI | Approval denial and runtime lifecycle tests |
| POST /api/models/llama-cpp/start, /stop | B | Requires an action-bound `model.manage` ticket; confirmation identifies runtime transition | Model switcher and Llama Server settings via `apiFetch` | Start approval and runtime lifecycle tests |
| POST /api/models/llama-cpp/download, /download/remove | C | Requires an action-bound `model.manage` ticket; confirmation identifies download or removal | Llama Server settings UI | Runtime download lifecycle tests |
| POST /api/models/local-apps/:app/download | C | Requires an action-bound `model.download` ticket; confirmation identifies the selected installer | Model switcher | Approval and installer tests |
| GET /api/hf/models | Read | Server-side Hugging Face proxy and cache | Model search UI; call site not fully traced | No focused security test identified |
| GET /api/hf/model | Read | Validates basic owner/model shape; server-side Hugging Face proxy/cache | Model detail UI; call site not fully traced | No focused security test identified |
| GET /api/fs/browse | Read | Delegates to browseDirectory(); errors mapped to 400 | Folder/project selection UI; call site not fully traced | No focused authorization test identified |
| POST /api/fs/mkdir | C | Requires an action-bound `filesystem.create-directory` ticket; delegates path validation and creation to `createDirectory()` | Folder/project selection UI | Path containment and approval tests |
| POST /api/fs/pick-native | A | Opens native folder picker | Project/folder selection UI; call site not fully traced | No focused security test identified |
| GET /api/projects | Read | Returns project list | Store refreshProjects | Project lifecycle integration coverage |
| POST /api/projects | B | Calls createOrUpdateProject(); records project memory | Store project creation action; exact call site not fully traced | Project creation covered in integration tests |
| PUT /api/projects/:id | B | Calls createOrUpdateProject() with route ID | Store project update action; exact call site not fully traced | No focused authorization test identified |
| POST /api/projects/activate | B | Updates active project ID | Store project selection action; exact call site not fully traced | Project lifecycle integration coverage |
| POST /api/projects/:id/activate | B | Updates active project ID | Store project selection action; exact call site not fully traced | Project lifecycle integration coverage |
| DELETE /api/projects/:id | B | Requires an action-bound `project.delete` ticket; deletes project metadata and app-owned logs/secrets but preserves the user's workspace folder | Store deleteProject | Test explicitly requires workspace directory and user files to remain |
| GET /api/projects/:id/workspace | Read | Reads project workspace data | Store refreshProjectWorkspace | Project workspace integration coverage |
| POST /api/projects/:id/tasks | B | Saves project task and records project memory | Store task actions; exact call site not fully traced | Project task behavior covered |
| PUT /api/projects/:id/tasks/:taskId | B | Saves task by route ID and records project memory | Store task actions; exact call site not fully traced | Project task behavior covered |
| DELETE /api/projects/:id/tasks/:taskId | B | Verifies task exists, deletes it, records memory | Store task actions; exact call site not fully traced | No focused deletion authorization test identified |
| PUT /api/projects/:id/plan | B | Saves project plan | Store saveProjectPlan | No focused authorization test identified |
| DELETE /api/projects/:id/plan | B | Clears project plan | Store saveProjectPlan | No focused authorization test identified |
| GET /api/projects/:id/files | Read | Calls project file listing, with project path checks in project agent | Store refreshProjectFiles | Project path traversal/symlink tests |
| GET /api/projects/:id/file | Read | Calls readProjectFile(); project path containment | Store selectFile | Project path traversal/symlink tests |
| PUT /api/projects/:id/file | C | Requires an action-bound server ticket, write_file allowlist, project path checks, and expected SHA-256 or absent marker | Store file editor and agent diff approval | P0 ticket binding and stale-write conflict coverage |
| GET /api/projects/:id/search | Read | Requires search_code allowlist | Store/project search action; exact call site not fully traced | No focused security test identified |
| POST /api/projects/:id/exec | C | Requires an action-bound `project.terminal` ticket and `run_command` allowlist; executes through `execProjectCommand()` | Store runProjectCommand | Tests reject missing approval, deny disallowed tool, and execute approved command |
| POST /api/projects/:id/git | Mixed | Validates action allowlist and project Git permission; mutating actions require an action-bound `project.git.mutate` ticket | Store runProjectGit | Project integration tests exercise Git/action log behavior; per-action approval matrix not complete |
| GET /api/projects/:id/logs | Read | Reads project action log | Store refreshProjectLogs | Project action log integration coverage |
| POST /api/projects/:id/undo | C | Requires an action-bound `project.undo` ticket and `write_file` allowlist; compares current file bytes to the recorded post-write SHA before restoring/deleting | Store undoProjectAction | Tests reject missing approval, verify creation undo, and ensure stale undo preserves newer external content |
| POST /api/projects/:id/task | Mixed | `/undo` requires an action-bound `project.undo` ticket; ACT model task changes are returned as proposals and do not mutate workspace state | Store project-agent task submission | Integration test verifies proposed task changes remain unapplied |
| POST /api/projects/:id/tasks/apply-agent-proposal | C | Requires an action-bound `project.task.mutate` ticket; validates limits, task ownership, and expected title/status before one manifest write | Task proposal card → explicit confirmation | Integration test verifies atomic apply and task change |
| GET /api/browser/search | Read | Server-side public web search | Store/chat browser tool; exact call site not fully traced | No focused security test identified |
| GET /api/browser/read | Read | Server-side public page read | Store/chat browser tool; exact call site not fully traced | No focused security test identified |
| POST /api/ssh/test | C | Requires an action-bound `ssh.connect` ticket before attempting outbound SSH/path validation | SSH settings UI | SSH failure, path, and approval tests |
| GET /install.ps1 | Read / public artifact | Returns installer script | External/manual installation flow | No focused security test identified |
| POST /api/github/verify | C | Requires an action-bound `github.verify` ticket; uses GitHub PAT resolved from server-side Vault, never from browser payload | GitHub settings UI | Credential isolation, approval, and verification-path tests |
| GET /api/repo-sync/config | Read | Reads saved app/project sync configuration; secret values are represented only by configured-state metadata | UpdatesSettingsPage | Repo-sync integration coverage |
| PUT /api/repo-sync/config | B | Persists validated repository settings and stores credentials in the server-side Vault; secret is not echoed | UpdatesSettingsPage | Integration test checks PAT is never returned |
| POST /api/repo-sync/check | C | Requires `github.verify` ticket before remote diff inspection; confirmation preview shows target, repo, and branch without credentials | UpdatesSettingsPage via `apiFetch` | Approval denial and remote diff tests |
| POST /api/repo-sync/pull | C | Requires `project.git.mutate` ticket before local workspace mutation; preview shows target, repo, branch, strategy, and overwrite warning | UpdatesSettingsPage via `apiFetch` | Approval denial and pull strategy tests |
| POST /api/repo-sync/push | C | Requires `project.git.mutate` ticket before remote push; preview shows target, repo, branch, commit message, and force-push state | UpdatesSettingsPage via `apiFetch` | Approval denial and push tests |
| POST /api/providers/models | A | Resolves provider ID to server-stored base URL and Vault secret; ignores client-supplied URL/key | Store fetchProviderModels | Provider proxy tests; explicit malicious-URL regression assertion still needed |
| POST /api/providers/capabilities | A | Resolves provider ID to server-stored base URL and Vault secret; checks project allowlist when supplied | Store checkModelCapabilities | Model capability reporting tests |
| POST /api/providers/chat | A | Resolves primary/subagent provider ID and role scope to server-stored base URL and Vault secret; request timeouts and disconnect abort | Store chat/subagent requests | Provider forwarding, usage, timeout/disconnect tests |
| POST /api/agents/god-pro/activate | C | Validates the three-stage activation input and requires an action-bound `agent.god-pro` ticket | GodProWarningModal after all three confirmation stages | GodPro activation and approval-ticket integration coverage |
| POST /api/agents/god-pro/deactivate | B | Clears GodPro state and restores a less-privileged authority mode; intentionally does not require approval | GodPro deactivation control | GodPro integration test verifies guard restoration |
| POST /api/gateway/telegram/verify | A | Basic Telegram token shape check and outbound Telegram API call | Store verifyTelegramGateway | No focused security test identified |

## 2.1 Current mutation-policy overlay (2026-12-03)

This overlay reflects the current `server/app.ts` handlers, not the older baseline in the route table above. A route is classified by what its handler does, not by whether it uses POST. All routes below require a full bearer session unless they are the explicitly scoped Designer endpoints described in §2.2.

| Policy | Current routes | First-party path, enforcement, and evidence |
|---|---|---|
| **A — bounded event, validation, or diagnostic** | `POST /api/agent-journal/events`; `/api/intelligence/playbook/validate`; `/api/hardware/recommend`; `/api/fs/pick-native`; `/api/designer/navigation/validate`; `/api/designer/appearance/validate`; `/api/designer/configuration/drafts`; `/api/providers/models`; `/api/providers/capabilities`; `GET /api/voice/status`; `POST /api/voice/status/preview` | Processes/Journal, model diagnostics, file picker, Designer, provider and voice settings. Bearer auth; voice status/preview may contact configured endpoints but do not send Vault credentials. `validateVoiceServiceEndpoint` requires HTTPS except loopback HTTP and rejects link-local/unspecified IP literals. Relevant integration coverage includes navigation/config validation, provider forwarding, voice probes, and model checks. |
| **B — authenticated local application state** | `PUT /api/chats`; `POST|PUT|DELETE /api/notes`; `POST|PUT|DELETE /api/external-references`; `DELETE /api/system/token-history`; `POST /api/operations/:id/cancel`; `PUT /api/settings`; `PUT|DELETE /api/security/integrations/:kind/:id`; `PUT|DELETE /api/security/providers/:providerId/key`; `POST /api/projects`; `PUT /api/projects/:id`; `POST /api/projects/activate`; `POST /api/projects/:id/activate`; `POST /api/projects/:id/tasks`; `PUT|DELETE /api/projects/:id/tasks/:taskId`; `PUT|DELETE /api/projects/:id/plan`; `PUT /api/repo-sync/config`; `POST /api/models/llama-cpp/benchmark/history`; `POST /api/voice/models/:id/verify`; `POST /api/agents/god-pro/deactivate` | Settings/Security, Notes, Projects/Tasks, chat history and repo-sync configuration through the app store/UI; voice verification persists the model's integrity/status metadata; deactivation reduces authority and remains available without a ticket. Bearer/session-scope enforcement, handler validation and Vault boundaries apply. Unauthenticated note/reference/settings/model mutation attempts are tested for 401 and unchanged stored state; focused CRUD and settings tests cover the supported operations. |
| **C — execution, destructive, or external side effect** | `POST /api/intelligence/playbook/run`; `/api/intelligence/playbook/runs/:runId/cancel`; `/api/designer/pairing`; `/api/designer/configuration/apply`; `/api/designer/configuration/restore`; `POST /api/models/local-apps/:app/download`; all `POST /api/models/llama-cpp/{archive,start,stop,download,download/remove,uninstall,install}`; `POST /api/models/download` and `/api/models/download/:id/{pause,resume}`; `POST /api/models/ollama/pull`; `POST /api/models/import`; `POST /api/models/local/:id/activate`; `DELETE /api/models/local/:id`; `POST /api/fs/mkdir`; `DELETE /api/projects/:id`; `POST /api/projects/:id/tasks/apply-agent-proposal`; `PUT /api/projects/:id/file`; `POST|DELETE /api/projects/:id/models/memory`; `POST /api/projects/:id/exec`; `POST /api/projects/:id/undo`; guarded Git actions below; `GET /api/browser/{search,read}`; `POST /api/ssh/test`; `POST /api/github/verify`; `POST /api/repo-sync/{check,pull,push}`; `POST /api/agents/{god-pro/activate,team-run}`; `POST /api/mcp/inspect`; `POST /api/gateway/telegram/verify`; `POST /api/voice/status/probe`; `POST /api/voice/models/download`; `POST /api/voice/models/download/:id/{pause,resume}`; `POST /api/voice/models/import`; `DELETE /api/voice/models/:id`; `DELETE /api/voice/secrets/:kind`; `POST /api/voice/{stt,tts}`; `POST /api/voice/runtime/install`; `POST /api/voice/server/{start,stop}`; `POST /api/voice/project/connect` | User actions flow through `apiFetch` and the side-effect confirmation host; the server consumes an action-bound one-time ticket before the operation. Voice credential probes explicitly disclose that configured endpoints may receive Vault credentials; background and preview probes omit those credentials. Tests cover ticket forgery/replay/session binding, denied operations, project/model/voice/repo-sync execution and secret redaction. Route-specific previews now identify the action for project, web, SSH, GitHub, MCP, Designer, Playbook, agent, filesystem, and voice routes; broader validated manifests remain incomplete. |
| **Mixed — per-operation authorization** | `POST /api/projects/:id/git`; `POST /api/projects/:id/task`; `POST /api/agents/chat`; `POST /api/agents/god-confirm`; `POST /api/providers/chat` | Git `status/diff/log` are read operations; `commit/fetch/push/init` require `project.git.mutate`. Project Agent and General Agent model requests may invoke tools; each write/command/network action must pass its own project permission and Approval Ticket. A `god-confirm` confirmation requires a ticket; rejection is a safe cancel. Provider chat is a user-submitted inference request through the configured provider; it does not itself grant tool execution. Tests cover the project tool allowlist, agent proposals, provider proxying and guarded tool side effects. |
| **Approval/session protocol** | `POST /api/approvals/tickets`; `POST /api/designer/session` | Approval tickets are issued only from a confirmed, session-bound challenge. Designer pairing-code exchange is the sole unauthenticated POST exception and requires a trusted Tauri origin plus a valid short-lived pairing code. Alternate methods at public paths and unregistered methods/paths for Designer sessions are denied and tested. |

This is the current classification of registered route templates. The caller/handler grouping above is not yet a complete per-component call-site trace for every Class A/B route; keep the matrix **Partial** until that mapping and route-specific denial/no-side-effect evidence are complete. Class B means an authenticated local session authorizes a bounded app-state change; it does not imply a Class C approval ticket.

## 3. Original implementation baseline (2026-11-15)

- Bearer sessions protect API routes; Tauri desktop/debug obtains its 256-bit token through native IPC. The non-production browser dev server issues an in-memory session on loopback; production remains closed.
- `X-OneCore-Approval` is allowed by CORS and is used by browser search/read calls.
- `evaluateSideEffectApproval` records actor, scope, resource, decision, and timestamp in the agent journal.
- Explicit approval is now checked for model download/manage, filesystem directory creation, project-record deletion, SSH connection tests, browser network reads/searches, GitHub/Telegram verification, project file writes, terminal execution, mutating Git, and undo.
- First-party UI/store call sites supply affirmative approval after the corresponding user action. This remains a client-controlled boolean/header, not a one-time ticket; a caller with a valid API token can forge it.
- Fallback vault format v2 uses a per-vault random salt and scrypt N=32768. Legacy migration decrypts every entry before atomic rewrite; parse/decryption failures preserve the source file.

### Action-bound approval and stale project-file writes

The current implementation extends the earlier client-controlled approval baseline:

- The approval endpoint consumes a server-issued challenge ID; `approved: true` and `X-OneCore-Approval` do not authorize a protected action.
- The challenge/ticket binds the authenticated session principal, scope, resource, and a server-computed hash of the HTTP method, path, query, and canonical request body.
- CORS allows `X-OneCore-Approval-Ticket`, and `apiFetch` handles confirmation and ticket retry for guarded calls.
- GodPro activation is ticket-protected after the three-stage warning checks; deactivation remains available without approval because it reduces authority.
- Project file reads return the SHA-256 of the bytes read. File writes require that hash, or `null` for a new file, and reject changed targets with HTTP 409 before replacement.
- Internal agent/model-memory writes and delayed confirmations also carry expected file versions; undo checks the logged post-write hash before restore/delete.
- Agent task changes are proposals until accepted through the ticket-gated task proposal route.
- This is not yet a complete API permission policy: full route-to-caller classification and the validated operation preview remain open. Browser development is restricted to the loopback-bound non-production server, but this does not authenticate same-user local processes; Tauri desktop/debug uses native IPC.

## 4. Cross-cutting controls and gaps

| Control | Current status | Evidence / gap |
|---|---|---|
| Loopback Host restriction | Implemented | Global middleware in server/app.ts |
| Origin and Fetch Metadata checks | Implemented | Global middleware in server/app.ts; exact supported launch modes still need verification |
| Local Session Token | Partial, fail-closed | Bearer auth; Tauri desktop/debug token is native-issued; browser-dev API bootstrap is disabled unless an explicit non-production test fixture enables it |
| CORS custom auth headers | Partial | `Content-Type`, `Authorization`, `X-OneCore-Approval-Ticket`, and `X-Archive-Name` are allowed; keep this list synchronized with any new headers |
| Public auth exceptions | Method-scoped | Only `GET /api/health`, `GET /api/auth/session`, and `POST /api/designer/session` bypass bearer auth; wrong methods are covered by a regression test |
| Project tool allowlist | Partial | Enforced for selected project tools; not a universal API policy |
| Explicit approval | Partial | Guarded Class C routes require a server-issued one-time ticket; route-wide permission coverage and operation-preview completeness remain under audit |
| One-time Approval Ticket | Implemented for guarded routes | Server challenge/ticket registry binds authenticated session, scope, resource, and a canonical method/path/query/body hash; tickets expire and reject replay |
| Approval resource redaction and previews | Partial, expanded | URL user-info, common credential query keys, bearer values, and command-line secret flags are redacted before resource/preview display; project, browser, SSH, GitHub, and MCP challenges now identify the requested action without claiming unvalidated inputs are safe; exact action hashing still covers the original request |
| File concurrency | Partial | API, agent, model-memory, delete, and undo operations use expected SHA-256 checks and a project-scoped `proper-lockfile` lock shared by OneCore processes; stale writes/locks return 409. Same-directory atomic replacement remains, but external applications that do not honor this lock can still race the final check/rename window |
| Project path containment | Implemented for project file operations | Keep existing checks; test Windows-specific path/symlink edge cases |
| API request schema validation | Partial | Handlers mostly extract values ad hoc; no common schema layer |
| Server-observed audit | Partial | Permission decisions are recorded in the agent journal; client event ingestion remains spoofable and journal persistence is best-effort |
| Rate limiting | Not confirmed | No common API rate limiter identified in the audited server |
| External URL / SSRF policy | Requires separate audit | Provider URL proxy, browser tools, SSH test, and model import paths need dedicated review |

### 3.1 Project terminal permission identifier

The canonical project tool ID for terminal execution is `run_command`, as defined by `server/permissionManager.ts` and enforced by `server/app.ts` / `server/projectAgent.ts`. The ProjectModal previously persisted the UI-only alias `exec_command`, so the visible terminal toggle did not match backend authorization. The UI now uses `run_command` and normalizes the legacy `exec_command` value when loading an existing project. No backend alias was added: unknown IDs remain ineffective, and server authorization continues to check only `run_command`.

Regression coverage in `tests/integration.test.ts` asserts the canonical UI identifier and legacy-value normalization.

## 4. High-priority findings

1. **Browser-development bootstrap is dev-only:** the non-production server binds to loopback and checks same-origin/Fetch Metadata, but does not distinguish another process running as the same user. Keep production and native-token bootstrap closed and do not widen the bind/origin policy.
2. **Route coverage and operation preview remain incomplete:** guarded Class C routes use action-bound tickets, but not every mutating route has an explicit, reviewed policy and the confirmation UI does not show a complete validated operation manifest.
3. **Agent task writes now require confirmation:** `executeProjectTask()` returns create/update proposals without persisting them. The user reviews the proposal card; the apply route requires an action-bound `project.task.mutate` ticket and rejects stale task state. Direct task CRUD routes remain authenticated Class B operations initiated by the project/task UI.
4. **Journal trust boundary:** client-submitted journal events must not be treated as authoritative security evidence.
5. **Cross-process file locking remains incomplete:** internal writers and undo now use expected versions and atomic replacement, but there is no OS lock against an unrelated process racing the final check/rename window.
6. **Deletion semantics differ:** deleting a project record intentionally preserves the workspace directory; this behavior is asserted by integration tests and must not be changed accidentally.
7. **Approval coverage is not uniform yet:** settings credential mutation is authenticated and explicitly user-triggered; project metadata/task mutations and remaining outbound actions still need a complete route-to-caller audit.

## 5. Required regression coverage

### Authentication
- Missing, malformed, expired, and incorrect token.
- Token is not accepted from query parameters.
- Allowed and disallowed Origin/Fetch Metadata combinations.
- Tauri desktop/debug native-token startup, browser-development bootstrap denial in production, and explicit opt-out coverage.
- Wrong HTTP methods at public auth/health paths remain authenticated.
- Journal read, SSE, and event ingestion access policy.
- No token value in logs, settings files, or URLs.

### Approval Ticket
- Pre-flight creates a ticket and produces no side effect.
- Exact same action with valid ticket executes once.
- Missing, expired, unknown, consumed, wrong-session, wrong-route, wrong-project, and changed-payload tickets are rejected.
- Concurrent replay attempts result in at most one execution.
- Permission revocation or target state change between pre-flight and execution is rechecked.
- A failed/interrupted operation does not restore the ticket.

### File integrity
- Existing file unchanged: write succeeds.
- Existing file changed: HTTP 409, no overwrite.
- Missing file remains missing: create succeeds only with explicit absent fingerprint.
- File appears after pre-flight: conflict.
- Symlink/path traversal protections remain effective.
- Windows path and case behavior are tested.

### Side effects and journal
- Every rejected Class C operation has no side effect.
- Server records approval and execution outcomes.
- Client-injected journal events cannot impersonate server-observed operation results.
- Persistence failures are observable and do not silently claim durable audit success.

## 6. Classification notes

This matrix is a working source audit, not a permanent policy by HTTP method. In particular:
- POST /api/projects/:id/git must classify each Git action separately.
- POST /api/projects/:id/task is mixed because it can read files, call a model, return task/file/command proposals, and perform `/undo`; accepted task proposals use the separate ticket-gated apply route.
- Provider and verification routes make outbound network requests but are not automatically Class C local-destructive operations. They still require authentication, input validation, SSRF controls, and secret handling.
- Project record deletion is currently metadata deletion, not workspace deletion.

Update this matrix only after tracing the actual handler, caller, and tests. Do not infer implementation from UI labels or model capability descriptions.
