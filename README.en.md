# OneCoreAI

[Русская версия](README.md) · **English**

![OneCoreAI](public/onecore-ai-banner.png)

A local AI agent for Windows 10/11. OneCoreAI combines model chat, project and file work, Git, and the PowerShell terminal in a Tauri 2 desktop application. Local GGUF models run through `llama.cpp`; Ollama, LM Studio, and compatible cloud APIs are also supported.

- **ONE CORE AI developer:** Alexander Pikman
- **Development started:** November 2026

## Install on Windows

Open PowerShell and run the installer:

```powershell
irm https://raw.githubusercontent.com/alexpikman/OneCoreAI/main/scripts/install.ps1 | iex
```

The script checks for WebView2 and available OneCoreAI installers. If a ready-to-use `.exe` or `.msi` is not available yet, it deploys the web version of the application locally. Cloud AI providers require an API key; local models and the public GGUF catalog can be used without one.

## Run locally for development

Node.js 22 or newer is required. In PowerShell, run:

```powershell
git clone https://github.com/alexpikman/OneCoreAI.git
cd OneCoreAI
npm install --legacy-peer-deps
npm run dev
```

The application opens at [http://localhost:3000](http://localhost:3000). To run the Tauri desktop shell, install Rust and Visual Studio C++ Build Tools, then run:

```powershell
npm run tauri:dev
```

The Projects section supports separate tasks, progress-tracked plans, and a complete action history for each workspace. Settings changes are persisted with the “Save settings” action; provider keys are stored separately in local encrypted storage.

## User data

By default, each OneCoreAI copy uses its own `DATA` directory: usually next to the project folder, and for a project named `OneCoreAI` located directly in the home directory, `OneCore_AI/DATA` is used. The root directory can be overridden with the `ONECORE_DATA_DIR` environment variable (or the compatible `ONECORE_HOME` variable). Individual directory paths are configured through `.onecoreai-storage.json` in the application root; it stores `dataRoot` and per-directory `overrides`.

The modular infrastructure uses `DATA/MODULES`:
- `MODULES/external/<module-id>/module.manifest.json` — external module manifest.
- `MODULES/registry/state.json` — module state and granted permissions.
- `MODULES/configuration/` — revisions of module configuration spaces.
- `modulesDir` supports both a shared `dataRoot` and an individual user override.

The `modules/builtin` directory is reserved for built-in module source code; these files are not copied into `DATA`. In the first stage, the system discovers external manifests, validates them, and registers metadata and contribution declarations. Module JavaScript is not loaded or executed, and the UI, API routes, agent tools, and configurations are not connected to the existing subsystems.

## Documentation

- [Documentation index](docs/README.md) — canonical map of governance, project records, architecture, and agent knowledge.
- [Russian documentation index](docs/README.ru.md).
- [System Map](docs/architecture/SYSTEM_MAP.md) — system map, subsystem boundaries, operation lifecycle, security/approvals, implementation status, and test map.
- [Knowledge base](docs/knowledge/README.md) — versioned roles, procedures, protocols, and schemas.
- [Russian knowledge base guide](docs/knowledge/README.ru.md).
- [Agent knowledge translations](docs/translations/README.md) — Russian reading translations kept outside the runtime knowledge loader.

### Runtime lifecycle and context protocols

- [Operation Lifecycle](docs/architecture/OPERATION_LIFECYCLE.md) — operation identity, parent/child execution, cancellation, and verification; separates implemented behavior from remaining targets.
- [File Content Provisioning Protocol](docs/knowledge/protocols/file-content-provisioning.md) — approved Worker file-context budgets, Evidence Registry isolation, fragment cache, retries, and cancellation behavior.
- [Procedure Lifecycle](docs/knowledge/protocols/procedure-lifecycle.md) — review and approval lifecycle for knowledge-base procedures and protocols.

## Development documentation

- [AI Working Rules (English)](docs/governance/AI_WORKING_RULES.md)
- [AI Working Rules (Russian)](docs/governance/AI_WORKING_RULES.ru.md)
- [Agent instructions (Russian)](AGENTS.md)
- [Agent instructions (English)](AGENTS.en.md)
- [Current Work](docs/project/CURRENT_WORK.md)
