# Module-system foundation

## Status

Stage 1 established metadata-only discovery and registration. Stage 2A connects contribution declarations to safe adapter registries and connects module configuration namespaces to the existing revisioned Configuration Manager. Module code is still not executed. UI renderers, server handlers, and agent-tool executors remain pending runtime contracts.

## Source layout

- `modules/sdk/manifest.ts`: module manifest and contribution contracts.
- `modules/sdk/contributions.ts`: contribution entries and lifecycle records.
- `modules/builtin/`: reserved source location for built-in module packages; built-ins are not copied to user data.
- `server/module-system/manifestValidator.ts`: manifest, version, compatibility, permission, contribution, and path validation.
- `server/module-system/moduleRegistry.ts`: in-memory source of truth for registered module metadata and contributions.
- `server/module-system/moduleManager.ts`: external manifest discovery, dependency/permission checks, and registry writes.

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

The state file stores each module's enabled flag and granted permission IDs. Missing state defaults to enabled with no grants. A required permission without a matching grant leaves the module disabled.

## Validation and lifecycle

The validator checks module IDs, semantic versions, runtime API and minimum app compatibility, dependency range syntax, the Stage 1 permission allowlist, UI/server/tool/config contribution shapes, and safe relative entry paths. The manager additionally verifies external folder/manifest ID equality, rejects symbolic-link module directories and manifest/state files, checks installed dependency versions, and enforces required grants.

A valid module progresses through discovery and validation before registration. Successfully loaded records end Stage 1 with status `registered`. Disabled and failed modules are reported as diagnostics and are not exposed as registered contributions. Duplicate IDs return a typed error. Registry mutation requires an internal token held by ModuleManager and not exported from the SDK barrel.

## Stage 2A contribution adapters

The server initializes a contribution adapter snapshot after metadata registration:

- UI contributions are checked against the built-in navigation IDs and other module navigation IDs. A granted contribution is recorded as `pending-renderer`; it is not inserted into the React navigation or rendered because an external page renderer is not available yet.
- Server route declarations must stay under `/api/modules/<module-id>`. Method/path collisions are rejected. A granted declaration is recorded as `pending-handler`; no Express route is mounted.
- Agent tool names are namespaced as `<module-id>.<tool-name>`. A granted declaration is recorded as `pending-executor`; it is not added to model function-calling schemas and cannot be invoked. A tool-specific `permissionKey` is enforced in addition to `agent.tools`.
- Configuration namespaces use the existing revisioned Configuration Manager, stored under `MODULES/configuration`, with a module scope (`moduleId` + `namespace`). Defaults initialize a namespace only when no saved document exists. The module namespace schema version is checked on every access. Reads require `configuration.read`; writes require both `configuration.read` and `configuration.write`. Existing revisions and optimistic concurrency checks are retained.
- Module API declarations cannot disable authentication.

The authenticated `GET /api/modules` endpoint exposes module metadata, contribution adapter statuses, and diagnostics without exposing module filesystem roots or configuration values.

## Execution boundary

`entry.client` and `entry.server` remain declarations only. No module JavaScript is imported, evaluated, spawned, or executed. The adapter statuses `pending-renderer`, `pending-handler`, and `pending-executor` are explicit gaps, not active runtime capabilities.

This foundation is not a sandbox and is not approval to execute external code. A later runtime stage must define isolated execution, constrained RPC, permission enforcement at each call, and revocation before module code can run.
