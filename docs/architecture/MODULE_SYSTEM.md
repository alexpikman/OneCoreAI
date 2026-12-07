# Internal Modular Architecture (OneCoreAI Module System)

## Architectural Decisions

- **Built-in Modules (`MIXED`)**: Built-in modules (`notes`, `browser`, `terminal`) bundle UI pages (`client.tsx`), server routes (`server.ts`), agent tools, config contributions, and navigation bindings while relying on Core services through explicit `BuiltinCoreServices` contracts (`storage`, `network`, `config`, `diagnostics`).
- **Third-Party / External Modules (`HYBRID`)**: External manifests placed in `<modulesDir>/external/<module-id>/module.manifest.json` undergo discovery, semantic/compatibility/dependency validation, and metadata-only registration. External code execution remains strictly disabled (`pending-renderer`, `pending-handler`, `pending-executor`).
- **Designer (`EXTERNAL`)**: `designer/` remains an independent application with its own Vite build (`npm run designer:build`), token-scoped `/api/designer/*` API access, and framework-agnostic shared contracts in `shared/contracts/`.

## Core vs Module Boundaries (8 Domains)

1. **Chat & Workstation (Core)**: `WorkstationPage`, `CenterAgentPane`, `RightInspectorPane`, `chatHistoryManager`, and `useChatFacade` remain part of Core.
2. **Projects (Core)**: `ProjectsPage`, `TasksPage`, `FilesPage`, `ProcessesPage`, `ProjectHistoryPage`, `projectsManager`, `projectAgent`, and `useProjectsFacade` remain part of Core.
3. **AI Providers & Models (Core)**: `ProvidersPage`, `ModelHubView`, `LlamaServerModelsPage`, `LlamaServerSettingsPage`, `modelsManager`, `modelRouter`, `llamaCppRuntime`, and `useProvidersFacade` remain part of Core.
4. **AI Agents & Orchestration (Core)**: `AgentTeamPage`, `SubAgentsPage`, `OneCoreConstructPage`, `agentOrchestrator`, `teamOrchestrator`, `godModeGuard`, `permissionManager`, `toolsRegistry`, and `useAgentsFacade` remain part of Core (orchestrating built-in module tools through `BuiltinModuleToolAdapter`).
5. **Integrations (Core + Built-in Modules)**: Core retains `SshGithubPage`, `GatewayPage`, `ExecutionEnvPage`, `ToolsHooksPage`, `McpPage`, and `useIntegrationsFacade`. Built-in workspace integrations (`notes`, `browser`, `terminal`) run as MIXED built-in modules.
6. **Voice (Core)**: `VoiceSettingsPage`, `voiceRuntime`, `voiceModelsManager`, `voiceServerRuntime`, and `useVoiceFacade` remain part of Core.
7. **Workspace Tools (Built-in Modules)**:
   - `notes` (`modules/builtin/notes/`): Notes UI (`/api/notes*`), `notes.settings` configuration namespace, and `notes_list` / `notes_create` tools preserving `DATA/DATABASE/notes.json`.
   - `browser` (`modules/builtin/browser/`): Web Browser UI (`/api/browser/*`), `browser.settings` configuration namespace, and SSRF-protected `browser_search` / `browser_read` tools.
   - `terminal` (`modules/builtin/terminal/`): Terminal UI (`navId: 'terminal'`) and `terminal.settings` configuration namespace; command execution security stays strictly in Core (`server/projectAgent.ts`).
8. **System & Diagnostics (Core)**: `SystemPage`, `SystemConfigView`, `SystemTokensView`, `SystemModulesView`, `StorageSettingsPage`, `SecurityPage`, `ErrorRegistryPage`, `OperationsLogPage`, `agentJournal`, `errorRegistryManager`, and `useSystemFacade` remain in Core.

## Unified Lifecycle & Runtime Coordination

`server/module-system/index.ts` coordinates:
1. `ModuleManager.initialize()`: validates manifests, checks compatibility & dependencies (`enabled`, version range), checks permission grants, and builds the complete module inventory (active, disabled, failed).
2. `ModuleContributionAdapters.initialize()`: resolves UI, server, tool, and configuration contributions (`DATA/MODULES/configuration`), validates schemas, detects collisions, and reports adapter statuses (`connected`, `pending-*`, `blocked`, `failed`).
3. Built-in promotion & error isolation: valid built-in modules move to `active` (`initializedAt` recorded via token-gated `ModuleRegistry.updateModuleStatus`); broken optional built-in modules transition to `failed` and are isolated without halting Core startup or other modules.
4. Live Enable / Disable (`POST /api/modules/:id/enable` & `POST /api/modules/:id/disable`): gated by `module.manage` side-effect approval ticket, checks forward & reverse dependencies (`409` on conflict), persists `DATA/MODULES/registry/state.json` atomically (`0o600`, symlink check), and reloads adapters with automatic rollback on failure.

## Capabilities, Security & Route/UI Isolation

- **Storage Capability (`storage.module.read` / `storage.module.write`)**: Confined to `<modulesDir>/data/<moduleId>` with `path.resolve`, boundary separator check, ancestor/target symlink rejection, size cap, and `0o600` atomic writes.
- **Network Capability (`network.http`)**: SSRF guard blocking `localhost`, `.local`, `.internal`, loopback/private/link-local IPv4 & IPv6 literals, DNS-resolved private IPs, manual redirect verification (max 3 hops), response byte caps, and abort timeouts.
- **Server Route Adapter (`moduleRouteAdapter.ts`)**: Mounts each module into its own `express.Router()` with `SERVER_ROUTE_CONFLICT` detection, duplicate-mount guard, runtime active-state gate (`HTTP 503` `module_disabled` when disabled), scoped approval previews, and per-module Express error handler.
- **Built-in Tool Adapter (`moduleToolAdapter.ts`)**: Enforces module active status, permissions, JSON-schema input validation, `mode === 'act'` checks for mutating tools, confirmation hooks via `godModeGuard` when `requiresConfirmation: true`, `AbortSignal` timeouts, and `agentJournal` + `decisionTrace` logging.
- **UI Registry & Navigation (`src/modules/`)**: `uiRegistry.ts` tracks active/disabled/failed module states and supports `unregisterBuiltinModulePage` / `clearBuiltinModulePages`. `BuiltinModulePageOutlet.tsx` isolates runtime crashes via React `ModuleErrorBoundary` and shows a non-destructive disabled/error state. `DesignerNavigationContext.tsx` filters disabled module navigation IDs after resolving user Designer `NavigationLayoutConfig`, preserving all user customizations when modules are toggled.
- **Designer Scope Isolation**: `designer`-scoped sessions remain strictly limited to `/api/designer/*` and `/api/approvals/tickets` and receive HTTP `403` on `/api/modules*`.

## Execution Boundary for External Modules

External manifests in `DATA/MODULES/external/` never execute code: `entry.client` and `entry.server` are validated as safe relative metadata paths only, contributions stay `pending-renderer` / `pending-handler` / `pending-executor`, and external modules cannot be toggled active or executed.
