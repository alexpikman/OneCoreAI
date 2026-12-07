# Module-system foundation

## Status

Stage 1 established metadata-only discovery and registration. Stage 2A connected contribution declarations to safe adapter registries and the revisioned Configuration Manager. Stage 2B/3 introduces decoupled shared contracts (`shared/contracts/`), domain store facades (`src/store/facades/`), the built-in Express route adapter (`server/module-system/moduleRouteAdapter.ts`), and the built-in UI page registry (`src/modules/uiRegistry.ts`) with `notes` and `browser` extracted as built-in pilot modules. External module code execution remains disabled (`pending-renderer`, `pending-handler`, `pending-executor`).

## Source layout

- `shared/contracts/`: UI-framework-independent navigation, component registry, dashboard layout, and appearance token contracts shared by frontend, backend, and Designer.
- `modules/sdk/manifest.ts`: module manifest and contribution contracts.
- `modules/sdk/contributions.ts`: contribution entries and lifecycle records.
- `modules/sdk/builtin.ts`: runtime-agnostic built-in module descriptor interfaces.
- `modules/builtin/`: built-in app-bundled modules (`notes`, `browser`), separated into manifest/server (`index.ts`) and React UI (`client.tsx`).
- `src/store/facades/`: domain-scoped selector facade hooks delegating to `useOneCoreStore`.
- `src/modules/`: client-side UI page registry (`uiRegistry.ts`) and built-in registration bootstrap (`builtinRegistry.ts`).
- `server/module-system/manifestValidator.ts`: manifest, version, compatibility, permission, contribution, and path validation.
- `server/module-system/moduleRegistry.ts`: in-memory source of truth for registered module metadata and contributions.
- `server/module-system/moduleManager.ts`: built-in and external manifest discovery, dependency/permission checks, and registry writes.
- `server/module-system/moduleRouteAdapter.ts`: mounts validated built-in Express routes inside the authenticated `/api` middleware chain.

## Storage

The module storage root is `modulesDir` in the existing storage configuration. It defaults to `<dataRoot>/MODULES`; `overrides.modulesDir` takes precedence.

```text
DATA/
└── MODULES/
    ├── external/
    │   └── <module-id>/
    │       ├── module.manifest.json
    │       └── ...
    └── registry/
        └── state.json
```

The state file stores each module's enabled flag and granted permission IDs. Missing external state defaults to enabled with no grants. A required permission without a matching grant leaves an external module disabled.

## Validation and lifecycle

The validator checks module IDs, semantic versions, runtime API and minimum app compatibility, dependency range syntax, the permission allowlist, UI/server/tool/config contribution shapes, and safe relative entry paths. Built-in modules (`kind: 'builtin'`) may declare canonical built-in routes (with `/api/` required for server routes); external modules (`kind: 'external'`) remain strictly restricted to `/modules/<module-id>` and `/api/modules/<module-id>`. The manager verifies external folder/manifest ID equality, rejects symbolic-link module directories and manifest/state files, checks installed dependency versions, and enforces required grants.

## Contribution adapters & built-in runtime

The server initializes a contribution adapter snapshot after metadata registration:

- Built-in UI contributions registered in `src/modules/builtinRegistry.ts` and built-in server routes mounted via `mountBuiltinModuleRoutes()` report status `connected`. External UI and server contributions remain `pending-renderer` / `pending-handler` and collide-checked against core navigation IDs.
- Server route declarations for built-ins mount after loopback, CORS, CSRF, authentication, and Designer scope checks via `ServerModuleRouteContext` (including modular side-effect approval previews).
- External agent tool names are namespaced as `<module-id>.<tool-name>` and remain `pending-executor`; they are not added to model function-calling schemas and cannot be invoked.
- Configuration namespaces use the existing revisioned Configuration Manager, stored under `MODULES/configuration`, with a module scope (`moduleId` + `namespace`).
- Module API declarations cannot disable authentication.

The authenticated `GET /api/modules` endpoint exposes module metadata, contribution adapter statuses, and diagnostics without exposing module filesystem roots or configuration values.

## Execution boundary

For `external` modules, `entry.client` and `entry.server` remain declarations only. No external module JavaScript is imported, evaluated, spawned, or executed. The adapter statuses `pending-renderer`, `pending-handler`, and `pending-executor` are explicit gaps, not active runtime capabilities.

This foundation is not a sandbox and is not approval to execute external code. A later runtime stage must define isolated execution, constrained RPC, permission enforcement at each call, and revocation before external module code can run.
