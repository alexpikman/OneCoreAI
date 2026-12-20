# Documentation system audit and navigation

## Purpose

This document describes the documentation quality controls and interactive maps that already exist in OneCoreAI, their actual boundaries, and the safe path toward a complete documentation graph. It is an audit/navigation contract, not a claim that every check below is already automated.

## Audit baseline

Static repository inspection at commit `04be743a8454b10de52d76a2171e85f3ded4476c` found 84 files under `docs/`, including 75 Markdown files, within a 458-file repository tree. The audit inspected the repository tree, the documentation entry points, the knowledge loader/diagnostics, and the OCC and workflow-map scanner implementations.

This is a source-level review. It does not claim that the application was launched, that the OCC scanner was executed against a live local checkout, or that every Markdown file was exhaustively parsed by an independent link checker.

## Existing documentation tools

### 1. OCC workspace scanner

Implementation: `server/occ/occScanner.ts`

The scanner enumerates an allowlisted set of repository files, classifies them, extracts a subset of Markdown links and inline repository-path references, records incoming/outgoing references, detects broken references, and marks documentation without incoming references as orphan candidates. It also provides safe file access and file-impact analysis for OCC.

Current limits that must be kept visible:

- Markdown extraction is regex-based and covers ordinary inline links, not the complete CommonMark grammar.
- Reference-style links, reference definitions, HTML links, and all embedded Markdown variants are not comprehensively resolved.
- Fragment identifiers are stripped from link targets; heading/anchor existence is not checked.
- The extraction pass does not consistently distinguish prose from fenced code examples, so path-like examples can become graph edges.
- A file that exists outside the scanner's allowlist can satisfy the current existence check without becoming a scanned graph node.
- Orphan status is a navigation heuristic, not proof that a document is unused or obsolete.

Therefore OCC's current broken-reference and orphan indicators are useful diagnostics, not a zero-gap proof of documentation integrity.

### 2. OCC diagnostics

Implementation: `server/occ/occDiagnostics.ts`

The diagnostics layer consumes OCC scan results and reports broken cross-links, orphan candidates, draft documents, and other system/configuration findings. It can propose adding links for orphan candidates to the documentation index, with a preview.

The proposed index patch is a convenience, not a semantic repair. Do not automatically publish every orphan as a top-level index entry: first determine whether it belongs under a topic index, is a translation, is an intentionally standalone record, or is obsolete.

### 3. Runtime knowledge diagnostics

Implementation: `server/agentDocumentationDiagnostics.ts`; command: `npm run diagnose:agent-docs`.

This is a deliberately narrower validator for runtime-loaded knowledge documents. It checks metadata and file hygiene such as frontmatter, stable IDs, duplicate IDs, encoding, size, symbolic-link safety, and limited formatting issues. It must not be presented as a validator for all files under `docs/`.

The knowledge loader boundary is defined in `server/knowledgeManager.ts` and `docs/knowledge/README.md`. Runtime documents are loaded only from the supported direct category directories. Translation files and schema files are not runtime knowledge entries. Keep that boundary unchanged unless the loader and its tests are deliberately changed together.

### 4. Workflow / system graph scanner

Implementation: `server/orchestration/workflowGraphScanner.ts`; graph contracts: `src/types/systemGraph.ts`; interactive views include `src/components/processes/SystemEventGraphView.tsx` and OCC's modules-map view.

The workflow scanner gathers evidence about system components such as API routes, server modules, UI pages/components, Tauri commands, knowledge entries, and their documented bindings. The graph view presents process/system relationships and runtime observations.

This is a system/workflow map, not a complete documentation graph. Some macro workflows, nodes, layout, and relationships are curated specifications. A curated relationship must not be mistaken for an automatically discovered source-code dependency or observed runtime event. The live map's evidence and privacy boundaries remain defined in `LIVE_SYSTEM_MAP_AND_EXTERNAL_REFERENCES.md`.

### 5. Documentation and knowledge UI

- `src/features/occ/OccDocsEditorTab.tsx` provides OCC document/code browsing and editing.
- `src/features/occ/OccModulesMapTab.tsx` presents the module-map surface.
- `src/pages/ai-resources/IntelligenceLibraryPage.tsx` provides the user-facing library/catalog surface.

These are interfaces over different data sources; they are not yet one authoritative, automatically reconciled documentation catalog.

## Source-of-truth boundaries

| Concern | Authoritative owner |
|---|---|
| Engineering rules for AI-assisted changes | `docs/governance/AI_WORKING_RULES.md` and maintained Russian translation |
| General Agent runtime identity/default instructions | `src/data/rolesAndRules.ts` |
| Active project context instructions | `src/data/projectAgentInstructions.ts` |
| Runtime knowledge roles/procedures/protocols | Approved documents in `docs/knowledge/`, loaded by `server/knowledgeManager.ts` |
| Knowledge document lifecycle and loader boundary | `docs/knowledge/README.md` plus loader implementation |
| Intelligence architecture contracts and schemas | `docs/intelligence-architecture/` and their executable schemas |
| Current application behavior | Source code, types, executable schemas, tests, and observed runtime evidence |
| Architecture intent and known gaps | Relevant documents under `docs/architecture/` |
| Documentation composition/navigation | `docs/README.md` and this audit/navigation document |
| Graph generation | Scanner implementations; graph presentation must preserve evidence provenance |

A translation is a language rendering of its canonical source, not a second authority. A file path, title, or graph edge is not a stable knowledge identity. Runtime knowledge IDs must remain stable across file renames.

## Required quality dimensions

A complete documentation audit must check all of the following separately:

1. **Inventory:** every in-scope Markdown, schema, and important root instruction file is catalogued with owner, category, language, status, and canonical/translation relationship.
2. **Local links:** inline links, reference-style links, images, relative paths, URL-encoded paths, directory indexes, and fragments resolve correctly.
3. **External links:** HTTP(S) links are checked separately with timeout/retry and an allowlist for known transient or authentication-required destinations. Network failure is not automatically proof that a source is invalid.
4. **Structure:** headings, duplicate anchors, empty sections, placeholder text, TODO markers, and missing required sections are reported without silently rewriting content.
5. **Identity:** runtime knowledge IDs are unique; filenames and titles are clear; translations map to exactly one canonical source.
6. **Authority:** duplicate or conflicting rules are identified and assigned a single owner; project status claims are checked against implementation evidence.
7. **Coverage:** important modules, APIs, contracts, workflows, roles, and user-facing features have current documentation or an explicit documented gap.
8. **Traceability:** document-to-code, document-to-schema, document-to-test, and document-to-document edges include the edge type and evidence source.
9. **Freshness:** generated/verified timestamps and source commit are recorded; stale claims are marked for review.
10. **Safety:** secrets, private data, generated artifacts, and untrusted external content are not copied into public documentation or runtime instructions.

## Target documentation graph

The future documentation graph should be a distinct graph from the workflow graph, while reusing compatible scanner evidence.

Minimum node kinds:

- document, translation, schema, source file, test, API route, UI feature, runtime role, procedure, protocol, and external reference.

Minimum edge kinds:

- links-to, translates, defines, implements, validates, tested-by, uses, supersedes, owned-by, and observed-in.

Every edge must carry provenance: explicit source reference, scanner rule, or manually reviewed assertion. The UI must distinguish **discovered**, **curated**, **verified**, and **runtime-observed** relationships. Missing evidence must remain missing; never infer an implementation edge from a title or a loose text mention alone.

A selected node should show its canonical path, title, language/status, owner, incoming/outgoing relations, evidence, and unresolved findings. Provide list/tree fallback, search, filters, keyboard navigation, and a way to open the source file.

## Safe implementation sequence

1. Preserve the current directory layout and collect a complete inventory before renaming or moving anything.
2. Extend link parsing and anchor validation in a dedicated, tested audit layer; do not silently change the semantics of OCC file editing or permissions.
3. Add deterministic machine-readable JSON output and human-readable summaries.
4. Add unit fixtures for inline/reference links, fragments, code fences, Windows path separators, Unicode names, URL encoding, missing targets, and duplicate anchors.
5. Integrate the checks into CI in stages: local-link and metadata checks first; external URL checks as a separately configurable job.
6. Reconcile canonical/translation pairs and source-of-truth ownership before renaming files.
7. Extend the documentation graph using typed evidence edges, then connect it to the existing interactive map without conflating planned architecture with observed runtime.
8. Run type-check, integration tests, production build, encoding checks, knowledge diagnostics, and the documentation audit. Review the final diff and CI result before claiming completion.

## Naming and migration policy

Do not rename runtime knowledge files solely for visual consistency. Before any rename, search for path references in source, tests, documentation, navigation data, saved settings/migrations, and generated indexes. Keep frontmatter IDs stable. Update canonical and translated indexes in the same commit. A move is complete only when old paths have no live references and the new path resolves in every supported consumer.

Use descriptive lowercase kebab-case for new Markdown filenames. Keep established acronyms and product terms when they are part of stable contracts. Do not rename a document when its current name is already referenced by stable IDs or public workflows unless there is a clear semantic benefit.

## Known index issue

The English and Russian documentation indexes link to `archive/legacy/`, but the current repository tree has no `docs/archive/` directory. This audit adds a real landing page at `docs/archive/legacy/README.md` so the navigation target exists and clearly states the archive's current contents. This does not invent or fabricate historical snapshots.

## Completion standard

The documentation system is not considered gap-free merely because a scanner reports zero errors. Completion requires: full inventory coverage, tested link/anchor parsing, reviewed exceptions, source-of-truth ownership, translation parity, implementation traceability, and a CI gate that prevents regressions. Findings that cannot be proven automatically must remain explicit review items.
