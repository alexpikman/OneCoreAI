# ONE CORE AI Knowledge Base

[Русская версия](README.ru.md)

The knowledge base is the versioned source of truth for reusable agent procedures, role contracts, handoff protocols, and validated lessons. The broader document-first architecture and «Справочники» integration are defined in [Documentation-First Knowledge Architecture](../architecture/DOCUMENTATION_FIRST_KNOWLEDGE.md).

The knowledge base is distinct from:
- Project and durable memory: live facts and preferences stored by their owning memory/project services, not chat transcripts.
- Skills: reusable capabilities. Existing skill UI/storage is not yet fully unified with repository-backed knowledge documents; migration to canonical skill documents is a planned integration, not a completed runtime feature.
- Chat history: user/assistant transcripts.
- Agent journal: immutable operational events and execution evidence.

## Language translations

Russian reading translations of the runtime knowledge documents are maintained outside the scanned knowledge categories in [the translation index](../translations/README.md). These files are not runtime entries and must not be moved into `architecture/`, `roles/`, `procedures/`, or `protocols/`.

## Structure

```text
docs/knowledge/
├── README.md
├── README.ru.md
├── architecture/
│   └── multi-agent-runtime.md
├── roles/
│   ├── coordinator.md
│   ├── manager.md
│   ├── dispatcher.md
│   ├── researcher.md
│   ├── analyst.md
│   ├── architect.md
│   ├── developer.md
│   ├── coder.md
│   ├── tester.md
│   ├── qa.md
│   └── reviewer.md
├── procedures/
│   ├── project-discovery.md
│   ├── lightweight-discovery.md
│   ├── team-execution.md
│   └── ui-audit.md
├── protocols/
│   ├── file-content-provisioning.md
│   ├── procedure-lifecycle.md
│   ├── task-handoff.md
│   └── worker-result.md
├── schemas/
│   ├── agent-handoff.v1.schema.json
│   └── worker-result.v1.schema.json
```

## Role boundaries

- **Coordinator** is the application-level primary-agent entry point; **Manager** owns decisions inside a bounded multi-specialist team run.
- **Dispatcher** decomposes a Manager-approved objective; **Researcher** prepares repository context; **Analyst** answers a bounded technical question.
- **Architect** designs system boundaries and procedures; **Developer** implements feature-level or cross-module work; **Coder** handles a narrowly bounded code change.
- **QA** owns the quality assessment and acceptance evidence; **Tester** executes a defined test set and returns reproducible results; **Reviewer** independently verifies findings and evidence in read-only mode.

## Document contract

### Machine-readable metadata

Every runtime-loadable document must start with YAML frontmatter at byte zero containing:
- Stable `id`.
- Semantic `version`.
- `status`: `draft`, `review`, `approved`, or `deprecated`.
- `owner_role`.
- `triggers` where task-based routing is relevant.

IDs remain stable across file renames. Filenames use lowercase kebab-case.

### Content expectations by document type

- **Roles:** mission, responsibilities, workflow, capability/permission boundaries, expected output, and completion/escalation behavior.
- **Procedures:** triggers, required inputs, ordered steps, expected outputs, permission boundaries, verification, and failure/escalation behavior.
- **Protocols:** exact message/result fields, validation rules, version compatibility, and terminal/error behavior.
- **Architecture:** current implementation mapping, target contracts, safety invariants, and explicit gaps between current and target behavior.

These content expectations are authoring rules; the runtime loader validates metadata and approval status, not every Markdown section.

## Current loader boundary

The current `server/knowledgeManager.ts` implementation scans only direct `.md` files in these four directories: `architecture/`, `roles/`, `procedures/`, and `protocols/`. It excludes `README.md` and does not recurse into nested directories.

Each loaded document must start at byte zero with YAML frontmatter containing `id`, semantic `version`, `status`, and `owner_role`. The loader extracts `triggers` when present, enforces a 64 KiB size limit, and rejects paths that escape the knowledge root. Only approved documents can be read through the approved-document retrieval function.

The `schemas/` directory contains repository-managed JSON contracts and is not loaded by this runtime catalog. The `proposals/` and `lessons/` areas are referenced as knowledge lifecycle concepts but are absent from the current repository tree; do not describe them as existing runtime assets. Do not move non-runtime assets into a scanned category without a separately tested loader change.

Run `npm run diagnose:agent-docs` to check runtime-loaded documents for invalid UTF-8, frontmatter problems, duplicate IDs, unsafe symbolic links, oversized documents, and minor formatting issues. Use `npm run diagnose:agent-docs -- --fix` to repair only a leading UTF-8 BOM, mixed line endings, or a missing final newline. Metadata and content errors are reported but never guessed or rewritten automatically.

## Lifecycle and authority

1. Drafts may be proposed by any role, but are not automatically executable.
2. The Architect reviews structure, safety, scope, and consistency.
3. QA validates that instructions are testable and do not claim unavailable capabilities.
4. The project owner/user or another explicitly designated approval authority approves publication; the Coordinator routes the request but does not grant itself approval authority.
5. Only `approved` documents may be selected automatically by runtime routing.
6. Changes to an approved document require a new version and review. Keep the previous version in Git history.
7. A lesson from one task is a candidate, not an approved rule. Repeated evidence or an explicit owner decision is required before promotion.

## Runtime integration target

The runtime should load this repository-backed knowledge through a Knowledge Manager, index metadata, and retrieve only relevant approved documents. Do not inject the entire knowledge base into every model request.

The protocol catalog contains task-handoff, procedure-lifecycle, and worker-result contracts.

Knowledge role IDs (for example, `role.manager`) identify versioned instruction documents. They are distinct from configurable UI model-role profile IDs (for example, `role-developer`) in `src/data/rolesAndRules.ts`; do not merge or rename one namespace based on similar display names.

The runtime integration exposes an approved-document catalog and read-only document retrieval (`server/knowledgeManager.ts`), bounded Manager/Dispatcher/Worker execution (`server/orchestration/teamOrchestrator.ts`, `server/orchestration/delegationEngine.ts`), handoff/worker-result validation (`server/orchestration/contractValidator.ts`), task-aware `Model Router` (`server/orchestration/modelRouter.ts`), and skill quarantine (`server/orchestration/skillRegistry.ts`). UI proposal-review and `proposals/` / `lessons/` automatic promotion workflows remain unimplemented; drafts and lessons stay outside automatic runtime loading.
