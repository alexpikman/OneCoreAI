# Module-system foundation

## Status

Stage 1 implements a metadata-only module foundation. It does not implement module code execution, runtime adapters, or a marketplace.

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

## Execution boundary

`entry.client` and `entry.server` are declarations only. Stage 1 never imports, evaluates, spawns, or otherwise executes module code. Contributions are readable from ModuleRegistry but are not connected to the existing UI, server route, agent tool, or configuration systems.

This foundation is not a sandbox and is not approval to execute external code. Stage 2 adapters, execution isolation, module installation/update flows, and the public catalog are not implemented.
